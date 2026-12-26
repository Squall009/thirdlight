/**
 * The recordings the movement is made from, each read into one shape: joints
 * under the same names, places and turns frame by frame, thirty frames a
 * second. None of them is kept here; each is one download.
 *
 * - `walks`: the "Male 2" set of the Open Motion Project of ACCAD, The Ohio
 *   State University (CC BY 3.0), https://accad.osu.edu/research/motion-lab/system-data:
 *   one actor walks, runs, turns, starts, stops, goes sideways and backwards.
 * - `jumps`: the data of "Environment-aware Motion Matching" by Jose Luis
 *   Ponton et al. (CC BY 4.0), https://zenodo.org/records/17220516: another
 *   one jumps, from standing and from a run.
 * - `pushes`: the DeCIMo experiment by Thomas Chatagnon et al., INRIA (CC BY
 *   4.0), https://zenodo.org/records/10512652: people pushed at a shoulder
 *   with a pole, harder and softer, from five sides.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import type { Quat } from '@thirdlight/shared';

import { readBvh, type BvhMotion } from './bvh.mts';
import { readC3d } from './c3d.mts';
import { skeletonOf } from './markers.mts';
import { length, mix, sub, type Vec3 } from './math.mts';

export type Source = 'walks' | 'jumps' | 'pushes';

/** What the licence of each asks a game that ships it to say. */
export const CREDIT: Readonly<Record<Source, string>> = {
  walks: 'Motion data: Open Motion Project by ACCAD/The Ohio State University, CC BY 3.0',
  jumps: 'Jumps: Environment-aware Motion Matching by J. L. Ponton et al., CC BY 4.0',
  pushes: 'Pushes: DeCIMo by T. Chatagnon et al., INRIA, CC BY 4.0',
};

/** Frames a second of what is made. */
const RATE = 30;

/** What the joints of the jumps' files are called in the others. */
const JUMPS_NAMES: Readonly<Record<string, string>> = {
  Hips: 'Hips', Chest: 'Spine', Chest3: 'Spine1', Neck: 'Neck', Head: 'Head',
  ...Object.fromEntries((['Left', 'Right'] as const).flatMap((s) => [
    [`${s}Collar`, `${s}Shoulder`], [`${s}Shoulder`, `${s}Arm`], [`${s}Elbow`, `${s}ForeArm`], [`${s}Wrist`, `${s}Hand`], [`${s}WristEnd`, `${s}HandEnd`],
    [`${s}Hip`, `${s}UpLeg`], [`${s}Knee`, `${s}Leg`], [`${s}Ankle`, `${s}Foot`], [`${s}Toe`, `${s}ToeBase`],
  ])),
};

function renamed(m: BvhMotion, names: Readonly<Record<string, string>>): BvhMotion {
  const pick = <T,>(of: ReadonlyMap<string, T>): Map<string, T> => new Map(Object.entries(names).map(([theirs, ours]) => [ours, of.get(theirs)!]));
  return { ...m, position: pick(m.position), rotation: pick(m.rotation) };
}

/** The same capture with left and right changed. */
export function mirrored(m: BvhMotion): BvhMotion {
  const other = (joint: string): string => (joint.startsWith('Left') ? `Right${joint.slice(4)}` : joint.startsWith('Right') ? `Left${joint.slice(5)}` : joint);
  const pick = <T,>(of: ReadonlyMap<string, readonly T[]>, flip: (v: T) => T): Map<string, T[]> => new Map([...of].map(([joint, all]) => [other(joint), all.map(flip)]));
  return { ...m, position: pick<Vec3>(m.position, ([x, y, z]) => [-x, y, z]), rotation: pick<Quat>(m.rotation, ([x, y, z, w]) => [x, -y, -z, w]) };
}

/** A capture at {@link RATE} frames a second. */
function resampled(m: BvhMotion): BvhMotion {
  const frames = Math.floor((m.frames - 1) * m.frameTime * RATE) + 1;
  const at = <T,>(of: readonly T[], between: (a: T, b: T, k: number) => T): T[] => Array.from({ length: frames }, (_, f) => {
    const x = f / RATE / m.frameTime;
    const i = Math.min(of.length - 1, Math.floor(x + 1e-6));
    return between(of[i]!, of[Math.min(of.length - 1, i + 1)]!, Math.max(0, x - i));
  });
  const turned = (a: Quat, b: Quat, k: number): Quat => {
    const same = a.reduce((s, v, i) => s + v * b[i]!, 0) < 0 ? -1 : 1;
    const q = a.map((v, i) => v * (1 - k) + same * b[i]! * k) as Quat;
    const n = 1 / Math.hypot(...q);
    return q.map((v) => v * n) as Quat;
  };
  return { frameTime: 1 / RATE, frames, position: new Map([...m.position].map(([n, p]) => [n, at<Vec3>(p, mix)])), rotation: new Map([...m.rotation].map(([n, r]) => [n, at<Quat>(r, turned)])) };
}

/** Where each source's files are, and how one is read. */
export class Captures {
  private readonly files: readonly string[];
  private readonly read = new Map<string, BvhMotion>();

  /** `folder`: everything unpacked, in any order. */
  constructor(private readonly folder: string) {
    this.files = readdirSync(folder, { recursive: true }).map(String);
  }

  of(source: Source, name: string): BvhMotion {
    const key = `${source}/${name}`;
    let m = this.read.get(key);
    if (m === undefined) {
      const file = source === 'walks' ? `Male2_${name}.bvh` : source === 'jumps' ? `${name}.bvh` : `${name}.c3d`;
      const found = this.files.find((f) => `/${f.replaceAll('\\', '/')}`.endsWith(`/${file}`));
      if (found === undefined) throw new Error(`no capture ${file} in ${this.folder}`);
      const bytes = readFileSync(join(this.folder, found));
      m = resampled(source === 'pushes' ? skeletonOf(readC3d(bytes)) : source === 'jumps' ? renamed(readBvh(bytes.toString('utf8')), JUMPS_NAMES) : readBvh(bytes.toString('utf8')));
      this.read.set(key, m);
    }
    return m;
  }
}

/** m/s: slower than this the body stands (its hips; a foot). */
const STILL = 0.06;
const FOOT_STILL = 0.12;
/** s kept before a push and after it. */
const BEFORE = 0.1;
const AFTER = 0.3;

/** From just before somebody is pushed until they stand again (frames). */
export function aroundPush(m: BvhMotion): [from: number, to: number] {
  const speed = (joint: string, f: number): number => {
    const at = m.position.get(joint)!;
    const [a, b] = [Math.max(0, f - 1), Math.min(m.frames - 1, f + 1)];
    const way = sub(at[b]!, at[a]!);
    return length(joint === 'Hips' ? [way[0], 0, way[2]] : way) / ((b - a) * m.frameTime);
  };
  const hips = Array.from({ length: m.frames }, (_, f) => speed('Hips', f));
  const peak = hips.indexOf(Math.max(...hips));
  let from = peak;
  while (from > 0 && hips[from]! > STILL) from -= 1;
  const busy = (f: number): boolean => hips[f]! > STILL || speed('LeftToeBase', f) > FOOT_STILL || speed('RightToeBase', f) > FOOT_STILL;
  let to = m.frames - 1;
  while (to > peak && !busy(to)) to -= 1;
  // What they do long after it is no part of it.
  for (let f = peak, quiet = 0; f < to; f += 1) {
    quiet = busy(f) ? 0 : quiet + 1;
    if (quiet * m.frameTime > AFTER) to = f - quiet;
  }
  return [Math.max(0, from - Math.round(BEFORE / m.frameTime)), Math.min(m.frames - 1, to + Math.round(AFTER / m.frameTime))];
}
