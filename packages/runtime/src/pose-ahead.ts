/**
 * Poses that are played on.
 *
 * An animator far from everybody who plays runs a few times a second
 * (`animator-turns.ts`). Its pose says how its clips go on from there, and
 * whoever reads it in between has it play on (`poseAhead`): the page that draws
 * it, and the simulation for what it holds.
 *
 * When it has run again something else may play. What was shown goes on and
 * fades out then (`poseAfter`), so nobody jumps from one pose into another; and
 * where all goes on as was said, nothing new is said.
 *
 * Pure: the page, the simulation and a replay have the same pose at the same
 * time.
 */
import { sameData } from '@thirdlight/shared';

import type { AnimatorPlacedBone, AnimatorPose, AnimatorPoseClip } from './animator';
import { slerpFlat } from './rig-pose';

/** s: how long what plays from now on takes to replace what did, at least. */
const FADE = 0.2;
/** How far a clip may be from what was said of it, and still count as going on as it was: in its seconds, in what goes by of it in one, and in weight. */
const SAME = { time: 0.03, rate: 0.02, weight: 0.02 } as const;

type Clips = readonly AnimatorPoseClip[];

/** A layer's part of a pose. */
interface Part {
  readonly clips: Clips;
  readonly settles?: number;
}

const comesTo = ({ weight, becomes = weight }: AnimatorPoseClip): number => becomes;
const apart = (a: number, b: number, most: number): boolean => Math.abs(a - b) > most;

/** Where a clip is `ahead` seconds after its pose. */
function timeAhead({ time, rate = 0, length = Infinity, loops }: AnimatorPoseClip, ahead: number): number {
  const at = time + rate * ahead;
  return loops === true ? at - Math.floor(at / length) * length : Math.min(length, Math.max(0, at));
}

function partAhead<P extends Part>(part: P, ahead: number): P {
  const { settles = 0 } = part;
  const share = ahead < settles ? Math.max(0, ahead / settles) : 1;
  const clips = part.clips.map((c) => (c.rate === undefined && c.becomes === undefined ? c : { ...c, time: timeAhead(c, ahead), weight: c.weight + (comesTo(c) - c.weight) * share }));
  return { ...part, clips };
}

/** Where a bone that is on its way has come to. */
function boneAhead(bone: AnimatorPlacedBone, ahead: number): AnimatorPlacedBone {
  const { node, then, translation: from, rotation: was } = bone;
  if (then === undefined) return bone;
  const k = Math.min(1, Math.max(0, ahead / then.in));
  const [x, y, z] = from ?? then.translation;
  const [tx, ty, tz] = then.translation;
  const rotation: [number, number, number, number] = [0, 0, 0, 1];
  slerpFlat(rotation, 0, was, 0, then.rotation, 0, k);
  return { node, translation: [x + (tx - x) * k, y + (ty - y) * k, z + (tz - z) * k], rotation };
}

/** What a pose has come to `ahead` seconds after it was made (before it: less than 0). */
export function poseAhead(pose: AnimatorPose, ahead: number): AnimatorPose {
  if (pose.since === undefined) return pose;
  const { layers, placed } = pose;
  return {
    ...partAhead(pose, ahead),
    ...(layers !== undefined ? { layers: layers.map((l) => partAhead(l, ahead)) } : {}),
    ...(placed !== undefined ? { placed: placed.map((b) => boneAhead(b, ahead)) } : {}),
  };
}

/** The same clip, about where it is. */
function samePlace(a: AnimatorPoseClip, b: AnimatorPoseClip): boolean {
  if (a.assetId !== b.assetId || a.clip !== b.clip) return false;
  const between = Math.abs(a.time - b.time);
  return between <= SAME.time || (b.loops === true && b.length !== undefined && b.length - between <= SAME.time);
}

/** `next`, come to from what `last` shows `ahead` seconds after it was made; `news`: that is not what `last` says itself. */
function partAfter(last: Part, ahead: number, next: Part): { readonly part: Part; readonly news: boolean } {
  const left = partAhead(last, ahead).clips.filter((c) => c.weight > 0);
  /** Something else comes to play than was said, or the same goes on in another way. */
  let other = false;
  let news = false;
  const clips = next.clips.map((c): AnimatorPoseClip => {
    const at = left.findIndex((o) => samePlace(o, c));
    const was = at < 0 ? undefined : left.splice(at, 1)[0]!;
    if (was === undefined || apart(comesTo(was), c.weight, SAME.weight)) other = true;
    else if (apart(was.rate ?? 0, c.rate ?? 0, SAME.rate)) news = true;
    const weight = was?.weight ?? 0;
    return apart(weight, c.weight, SAME.weight) ? { ...c, weight, becomes: c.weight } : c;
  });
  // Each by itself, also where the same clip plays on elsewhere in it.
  let part = Math.max(0, ...next.clips.map((c) => c.part ?? 0));
  for (const c of left) {
    if (comesTo(c) > 0) other = true;
    clips.push({ ...c, part: (part += 1), becomes: 0 });
  }
  // (Who is on their way already is there when they would have been.)
  const settles = other ? Math.max(FADE, next.settles ?? 0) : Math.max(0, (last.settles ?? 0) - ahead);
  return { part: { clips, settles }, news: news || other };
}

/** What a pose says besides its clips and when it was made. */
function rest({ since: _since, clips: _clips, settles: _settles, layers, placed, ...more }: AnimatorPose): unknown {
  return { ...more, layers: layers?.map(({ clips: _of, settles: _by, ...layer }) => layer), placed: placed?.map(({ node, then, ...now }) => [node, then ?? now]) };
}

const NOTHING: Part = { clips: [] };

/**
 * The pose to show after `last`, `ahead` seconds after that one was made: `next`, which an animator far from everybody who
 * plays has come to, with what was shown until now fading out. `last` itself, where `next` is what that comes to.
 */
export function poseAfter(last: AnimatorPose, ahead: number, next: AnimatorPose): AnimatorPose {
  const base = partAfter(last, ahead, next);
  // (A controller's layers are always the same ones.)
  const layers = next.layers?.map((l, i) => partAfter(last.layers?.[i] ?? NOTHING, ahead, l));
  if (last.since !== undefined && !base.news && (layers === undefined || layers.every((l) => !l.news)) && sameData(rest(last), rest(next))) return last;
  return { ...next, ...base.part, ...(layers !== undefined ? { layers: next.layers!.map((l, i) => ({ ...l, ...layers[i]!.part })) } : {}) };
}
