/**
 * The body a controller's matching states move: where its object is and
 * where it is going (`motion-path.ts`), what plays (`motion-match.ts`), and the
 * bones that are put in their place after the clips:
 *
 * - the one that carries the clips over the ground: the clip's own way there
 *   is taken out and the body stands where its feet have brought it, close to
 *   the object. While the state fades to or from another, or a layer plays
 *   over it, that bone is mixed as the clips are;
 * - the legs whose feet stand (`planted-feet.ts`), unless another state or a
 *   layer has the feet.
 *
 * One for each object whose controller has such states, moved and placed once a
 * step around its machine's step.
 */
import { mat4, type Mat4 } from '@thirdlight/shared';

import type { AnimatorMatch, AnimatorMatchLike, AnimatorMatchStage, AnimatorPlacedBone, AnimatorPose } from './animator';
import { angleDelta } from './character-moves';
import type { MotionFrames } from './motion-frames';
import { MotionMatch } from './motion-match';
import { MotionPath, ONLY_SEEN, type Going } from './motion-path';
import { ROUND } from './near-players';
import { PlantedFeet } from './planted-feet';
import { poseAhead } from './pose-ahead';
import type { RigPoser } from './rig-pose';

/** What a matched body reads of its object. */
export interface MatchedBodyHost {
  /** The rig of the object's model, or null. */
  rig(): RigPoser | null;
  /** The frames of a motion on a rig, or null when it cannot be matched there. */
  framesOf(rig: RigPoser, motion: AnimatorMatchLike): MotionFrames | null;
  /** The object's world matrix; false while it is not loaded. */
  worldMatrix(out: Mat4): boolean;
  /** 0–1: when in an interval its states look for a clip, so a crowd does not look in the same step. */
  readonly phase: number;
}

type Matches = readonly { readonly match: AnimatorMatch; readonly weight: number }[];

export class MatchedBody implements AnimatorMatchStage {
  private readonly path = new MotionPath();
  /** The feet of each motion that has begun (null: it does not hold them, or they are on no legs), and by their names. */
  private readonly feetOf = new Map<AnimatorMatchLike, PlantedFeet | null>();
  private readonly feet = new Map<string, PlantedFeet | null>();
  /** As the last step left them (null: none has been). */
  private bones: readonly AnimatorPlacedBone[] | null = null;
  private readonly world = mat4();

  constructor(private readonly host: MatchedBodyHost) {}

  begin(motion: AnimatorMatchLike): AnimatorMatch | null {
    const rig = this.host.rig();
    const frames = rig === null ? null : this.host.framesOf(rig, motion);
    if (rig === null || frames === null) return null;
    if (!this.path.seen) this.see(ONLY_SEEN, 1);
    this.feetOf.set(motion, motion.plantFeet === false ? null : this.feetNamed(rig, frames.feet));
    return new MotionMatch(motion, frames, this.path, this.host.phase);
  }

  private feetNamed(rig: RigPoser, names: readonly [string, string]): PlantedFeet | null {
    const key = names.join('\n');
    let feet = this.feet.get(key);
    if (feet === undefined) this.feet.set(key, (feet = PlantedFeet.of(rig, names)));
    return feet;
  }

  private see({ steering, turned }: Going, dt: number): void {
    const m = this.world;
    if (this.host.worldMatrix(m)) this.path.move(m[12]!, m[14]!, angleDelta(0, Math.atan2(m[8]!, m[10]!) + turned), Math.hypot(m[8]!, m[9]!, m[10]!), steering, dt);
  }

  /** A step begins: the object has moved, and goes about like this. */
  move(playing: Matches, going: Going, dt: number): void {
    const [x, , z] = going.carry;
    if (x !== 0 || z !== 0) {
      this.path.carry(x, z);
      for (const p of playing) p.match.carry(x, z);
      for (const feet of this.feet.values()) feet?.carry(x, z);
    }
    // It begins where its first step finds it: only who drew it before that knows where it was until then.
    if (this.bones === null) this.path.seen = false;
    this.see(going, dt);
    this.path.does = going.does;
    if (this.path.placed) for (const feet of this.feet.values()) feet?.reset();
  }

  /**
   * The pose `next` of somebody far from everybody who plays, which follows what is `shown` and is played on
   * (`pose-ahead.ts`): with the bone that carries its clips on its way from where it shows to where it has to be when
   * their next turn comes. That goes for the bone of clips that are fading out, too. (Whether a foot slides cannot be
   * seen from there.)
   */
  carried(next: AnimatorPose, shown: AnimatorPose, playing: Matches): AnimatorPose {
    for (const feet of this.feet.values()) feet?.reset();
    this.bones = [];
    const rig = this.host.rig();
    if (rig === null) return next;
    const roots = playing.map(({ match, weight }) => ({ ...match.root(ROUND), weight }));
    const leaves = shown.clips.some((c) => c.weight > 0 && !next.clips.some((n) => n.clip === c.clip && n.assetId === c.assetId));
    const nodes = new Set([...roots.map((r) => r.node), ...(leaves ? (shown.placed ?? []).flatMap((b) => (b.translation === undefined ? [] : [b.node])) : [])]);
    if (nodes.size === 0) return next;
    const later = withoutMatched(poseAhead(next, ROUND));
    const placed = [...nodes].map((node): AnimatorPlacedBone => {
      const now = shown.placed?.find((b) => b.node === node && b.translation !== undefined) ?? { node, ...mixed(rig, node, shown, []) };
      return { ...now, then: { in: ROUND, ...mixed(rig, node, later, roots.filter((r) => r.node === node)) } };
    });
    this.bones = placed.map(({ then: _then, ...now }) => now);
    return { ...next, placed };
  }

  /** The machine has stepped: put the bones of its pose in their place. */
  place(pose: AnimatorPose, playing: Matches, dt: number): void {
    const rig = this.host.rig();
    if (rig === null || playing.length === 0) {
      for (const feet of this.feet.values()) feet?.reset();
      this.bones = [];
      return;
    }
    const roots = this.roots(rig, pose, playing);
    const { match, weight } = playing.reduce((a, b) => (b.weight > a.weight ? b : a));
    const feet = this.feetOf.get(match.motion) ?? null;
    if (feet === null) {
      this.bones = roots;
      return;
    }
    const [left, right] = match.standing();
    const holds = (foot: 0 | 1): boolean => weight * rig.baseShare(feet.nodes[foot], pose) > 0.5;
    const { now, scale } = this.path;
    this.bones = [...roots, ...feet.step({ ...pose, placed: roots }, { x: now.x, z: now.z, yaw: now.yaw, scale }, [left && holds(0), right && holds(1)], dt, match.rests)];
  }

  /** A pose of its machine with the bones in their place: as the last step left them, and before the first where they start. */
  posed(pose: AnimatorPose, playing: Matches): AnimatorPose {
    const rig = this.bones === null && playing.length > 0 ? this.host.rig() : null;
    const placed = this.bones ?? (rig === null ? [] : this.roots(rig, pose, playing));
    return placed.length === 0 ? pose : { ...pose, placed };
  }

  /** The bones that carry the playing motions (one, unless two motions name different ones). */
  private roots(rig: RigPoser, pose: AnimatorPose, playing: Matches): AnimatorPlacedBone[] {
    const others = withoutMatched(pose);
    const by = new Map<string, Weighed[]>();
    for (const { match, weight } of playing) {
      const root = match.root();
      const list = by.get(root.node) ?? [];
      list.push({ weight, translation: root.translation, rotation: root.rotation });
      by.set(root.node, list);
    }
    return [...by].map(([node, roots]) => ({ node, ...mixed(rig, node, others, roots) }));
  }
}

/** A place of a bone in its parent, and how much it counts. */
interface Weighed {
  readonly weight: number;
  readonly translation: readonly number[];
  readonly rotation: readonly number[];
}

/** A pose without the matched clips: they have the bone that carries them all over the ground, and only the others' place for it counts. */
const withoutMatched = (pose: AnimatorPose): AnimatorPose => ({ ...pose, clips: pose.clips.filter((c) => c.part === undefined) });

/** A bone in its parent as a pose has it, mixed with the places others have for it. */
function mixed(rig: RigPoser, node: string, pose: AnimatorPose, also: readonly Weighed[]): { translation: [number, number, number]; rotation: [number, number, number, number] } {
  const translation: [number, number, number] = [0, 0, 0];
  const rotation: [number, number, number, number] = [0, 0, 0, 1];
  rig.localWith(rig.nodeIndex(node), pose, also, translation, rotation);
  return { translation, rotation };
}
