/**
 * Clips from a few poses: each part of a model has its places at some times,
 * and goes from one to the next with a soft start and stop. Baked to even
 * keys, so what plays them draws straight lines between close points.
 */
import type { Quat } from '@thirdlight/shared';

import { about, mix, turns, type Vec3 } from '../../starter-motion/tools/math.mts';
import type { Clip, Move } from './model.mts';

/** Where a part is, from its place at rest: moved, turned about its own X, Y and Z (degrees; Z first, then X, then Y), and whether it shows. */
export interface Pose {
  readonly at?: Vec3;
  readonly turn?: Vec3;
  readonly show?: boolean;
  /** How it leaves for the next pose: soft at both ends (`flow`), at once (`dash`), slowing down (`land`). */
  readonly go?: 'flow' | 'dash' | 'land';
}
export type Poses = Readonly<Record<number, Pose>>;

const RATE = 30;
const RAD = Math.PI / 180;
/** How small a part is that does not show. */
export const HIDDEN = 0.0001;

const EASE = { flow: (t: number): number => t * t * (3 - 2 * t), dash: (t: number): number => t * t, land: (t: number): number => 1 - (1 - t) * (1 - t) };
export const turned = ([x, y, z]: Vec3): Quat => turns(about([0, 1, 0], y * RAD), about([1, 0, 0], x * RAD), about([0, 0, 1], z * RAD));

/** A clip of `length` seconds: for each part its poses by time. `rest`: where a part is at rest, when that is not its parent's origin. */
export function clip(name: string, length: number, parts: Readonly<Record<string, Poses>>, rest: Readonly<Record<string, Vec3>> = {}): Clip {
  const moves: Move[] = [];
  for (const [node, poses] of Object.entries(parts)) {
    const at = Object.keys(poses).map(Number).sort((a, b) => a - b);
    const full = at.map((time) => ({ time, at: [0, 0, 0] as Vec3, turn: [0, 0, 0] as Vec3, go: 'flow' as const, ...poses[time]! }));
    const count = Math.max(2, Math.round(length * RATE) + 1);
    const times = Array.from({ length: count }, (_, i) => Number(Math.min(length, i / RATE).toFixed(5)));
    const sample = (time: number): { at: Vec3; turn: Vec3 } => {
      const next = full.findIndex((p) => p.time > time);
      if (next === 0) return full[0]!;
      if (next < 0) return full[full.length - 1]!;
      const [a, b] = [full[next - 1]!, full[next]!];
      const k = EASE[a.go]((time - a.time) / (b.time - a.time));
      return { at: mix(a.at, b.at, k), turn: mix(a.turn, b.turn, k) };
    };
    const place = rest[node] ?? [0, 0, 0];
    const round = (v: readonly number[]): number[] => v.map((x) => Number(x.toFixed(6)));
    if (full.some((p) => p.at.some((v) => v !== 0))) moves.push({ node, path: 'translation', times, values: times.map((t) => round(sample(t).at.map((v, i) => v + place[i]!))) });
    if (full.some((p) => p.turn.some((v) => v !== 0))) moves.push({ node, path: 'rotation', times, values: times.map((t) => round(turned(sample(t).turn))) });
    // Shown or not changes at once: two keys side by side.
    const shows = full.filter((p) => p.show !== undefined);
    if (shows.length > 0) {
      const keys: [number, number][] = [];
      for (const p of shows) {
        const size = p.show === true ? 1 : HIDDEN;
        const last = keys[keys.length - 1];
        if (last !== undefined && last[1] !== size) keys.push([Number((p.time - 0.001).toFixed(5)), last[1]]);
        keys.push([p.time, size]);
      }
      if (keys[0]![0] > 0) keys.unshift([0, keys[0]![1]]);
      if (keys[keys.length - 1]![0] < length) keys.push([length, keys[keys.length - 1]![1]]);
      moves.push({ node, path: 'scale', times: keys.map(([t]) => t), values: keys.map(([, s]) => [s, s, s]) });
    }
  }
  return { name, moves };
}
