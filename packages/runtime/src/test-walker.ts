/**
 * A walking figure for the matching tests: a rig of hips and two legs under a
 * root bone, and clips made from a path over the ground and the spots its feet
 * stand on, so every test knows where a foot should be.
 */
import { packRigChannels, type ModelRig, type ModelRigClip } from '@thirdlight/project-model';
import { quatMultiply, type Quat } from '@thirdlight/shared';

import type { AnimatorClipLike } from './animator';
import type { PathPoint } from './path-point';

/** The hips' height as the figure goes (its knees a little bent), half their width, the length of a thigh (and of a shin), and the ankle's height. */
const HIP = 0.92;
const HALF_WIDTH = 0.1;
const BONE = 0.45;
const ANKLE = 0.08;
/** The toes' joint in front of the ankle. */
const TOE = 0.12;
const FPS = 60;

export const WALKER_NODES: ModelRig['nodes'] = [
  { name: 'root', parent: -1, t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  { name: 'hips', parent: 0, t: [0, 2 * BONE + ANKLE, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  { name: 'thigh_L', parent: 1, t: [HALF_WIDTH, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  { name: 'shin_L', parent: 2, t: [0, -BONE, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  { name: 'foot_L', parent: 3, t: [0, -BONE, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  { name: 'toe_L', parent: 4, t: [0, 0, TOE], r: [0, 0, 0, 1], s: [1, 1, 1] },
  { name: 'thigh_R', parent: 1, t: [-HALF_WIDTH, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  { name: 'shin_R', parent: 6, t: [0, -BONE, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  { name: 'foot_R', parent: 7, t: [0, -BONE, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
  { name: 'toe_R', parent: 8, t: [0, 0, TOE], r: [0, 0, 0, 1], s: [1, 1, 1] },
];

/** A place on the ground. */
type OnGround = Omit<PathPoint, 'y'>;

/** A foot stands from `from` to `to` (seconds) where the path has it at `at`. */
export interface Stand {
  readonly from: number;
  readonly to: number;
  readonly at: number;
}

export interface WalkerClip {
  readonly name: string;
  readonly duration: number;
  path(t: number): OnGround;
  /** The left foot's stands and the right one's, in order; between two it swings. */
  readonly stands: readonly [readonly Stand[], readonly Stand[]];
}

const aboutX = (a: number): Quat => [Math.sin(a / 2), 0, 0, Math.cos(a / 2)];
const aboutY = (a: number): Quat => [0, Math.sin(a / 2), 0, Math.cos(a / 2)];
const aboutZ = (a: number): Quat => [0, 0, Math.sin(a / 2), Math.cos(a / 2)];

/** The rotations of a thigh, a shin and a foot that put the ankle at (x, y, z) from the hip joint, the knee to the front. */
function leg(x: number, y: number, z: number): [Quat, Quat, Quat] {
  const far = Math.min(2 * BONE * 0.9999, Math.hypot(x, y, z));
  const bend = Math.acos(far / (2 * BONE));
  // Down turned to the ankle: forward about X, then sideways about Z.
  const side = Math.asin(Math.max(-1, Math.min(1, x / Math.hypot(x, y, z))));
  const forward = Math.atan2(-z, -y);
  const thigh = quatMultiply(aboutX(forward), quatMultiply(aboutZ(side), aboutX(-bend)));
  const shin = aboutX(2 * bend);
  const all = quatMultiply(thigh, shin);
  return [thigh, shin, [-all[0], -all[1], -all[2], all[3]]];
}

/** Where the path puts a foot that stands beside it at `at`: its spot on the ground. */
export function spotOf(clip: WalkerClip, side: 0 | 1, stand: Stand): { x: number; z: number } {
  const p = clip.path(stand.at);
  const x = side === 0 ? HALF_WIDTH : -HALF_WIDTH;
  return { x: p.x + x * Math.cos(p.yaw), z: p.z - x * Math.sin(p.yaw) };
}

function footAt(clip: WalkerClip, side: 0 | 1, t: number): { x: number; y: number; z: number } {
  const stands = clip.stands[side];
  const on = stands.find((s) => t >= s.from && t <= s.to);
  if (on !== undefined) return { ...spotOf(clip, side, on), y: 0 };
  const before = [...stands].reverse().find((s) => s.to < t) ?? stands[0]!;
  const after = stands.find((s) => s.from > t) ?? stands[stands.length - 1]!;
  const [a, b] = [spotOf(clip, side, before), spotOf(clip, side, after)];
  const k = after.from > before.to ? (t - before.to) / (after.from - before.to) : 0;
  const soft = k * k * (3 - 2 * k);
  return { x: a.x + (b.x - a.x) * soft, y: 0.12 * Math.sin(Math.PI * k) ** 2, z: a.z + (b.z - a.z) * soft };
}

/** A clip's tracks; `carrier`: the bone that takes the path (the root bone, or the hips as in a rig without one). */
export function walkerClip(clip: WalkerClip, assetId: string, carrier: 'root' | 'hips' = 'root'): ModelRigClip {
  const count = Math.round(clip.duration * FPS) + 1;
  const times = Array.from({ length: count }, (_, i) => (i * clip.duration) / (count - 1));
  const rows = new Map<string, { path: 'translation' | 'rotation'; values: number[] }>();
  const put = (node: string, path: 'translation' | 'rotation', value: readonly number[]): void => {
    const row = rows.get(`${node} ${path}`) ?? { path, values: [] };
    row.values.push(...value);
    rows.set(`${node} ${path}`, row);
  };
  for (const t of times) {
    const p = clip.path(t);
    const place: number[] = [p.x, 0, p.z];
    put('root', 'translation', carrier === 'root' ? place : [0, 0, 0]);
    put('root', 'rotation', carrier === 'root' ? aboutY(p.yaw) : [0, 0, 0, 1]);
    put('hips', 'translation', carrier === 'root' ? [0, HIP, 0] : [p.x, HIP, p.z]);
    put('hips', 'rotation', carrier === 'root' ? [0, 0, 0, 1] : aboutY(p.yaw));
    for (const side of [0, 1] as const) {
      const foot = footAt(clip, side, t);
      const [dx, dz] = [foot.x - p.x, foot.z - p.z];
      const [c, s] = [Math.cos(p.yaw), Math.sin(p.yaw)];
      const turned = leg(dx * c - dz * s - (side === 0 ? HALF_WIDTH : -HALF_WIDTH), foot.y + ANKLE - HIP, dx * s + dz * c);
      ['thigh', 'shin', 'foot'].forEach((bone, i) => put(`${bone}_${side === 0 ? 'L' : 'R'}`, 'rotation', turned[i]!));
    }
  }
  const packed = packRigChannels([...rows].map(([key, row]) => ({ node: key.split(' ')[0]!, path: row.path, interpolation: 'LINEAR' as const, times, values: row.values })));
  return { assetId, name: clip.name, duration: clip.duration, nodes: packed.nodes, keys: packed.keys };
}

export const clipRef = (clip: WalkerClip, assetId: string): AnimatorClipLike => ({ assetId, clip: clip.name, duration: clip.duration });

/** Steps of `half` seconds each on a path: a foot stands while the other one swings. */
export function strides(duration: number, half: number): WalkerClip['stands'] {
  const of = (first: number): Stand[] => {
    const out: Stand[] = [];
    for (let from = first; from <= duration + half; from += 2 * half) out.push({ from, to: from + half, at: from + half / 2 });
    return out;
  };
  return [of(0), of(-half)];
}

const still = { from: -1, to: 100, at: 0 };
const straight = (z: (t: number) => number): ((t: number) => OnGround) => (t) => ({ x: 0, z: z(t), yaw: 0 });

/** Standing, walking at 1 m/s, running at 3, starting and stopping, and a walk that turns a quarter to the left and to the right. */
export const WALKER_CLIPS: readonly WalkerClip[] = [
  { name: 'Stand', duration: 1, path: straight(() => 0), stands: [[still], [still]] },
  { name: 'Walk', duration: 1, path: straight((t) => t), stands: strides(1, 0.5) },
  { name: 'Run', duration: 0.6, path: straight((t) => 3 * t), stands: [[{ from: 0, to: 0.2, at: 0.1 }, { from: 0.6, to: 0.8, at: 0.7 }], [{ from: -0.3, to: -0.1, at: -0.2 }, { from: 0.3, to: 0.5, at: 0.4 }, { from: 0.9, to: 1.1, at: 1 }]] },
  { name: 'Start', duration: 2, path: straight((t) => (t < 1 ? (t * t) / 2 : t - 0.5)), stands: strides(2, 0.5) },
  { name: 'Stop', duration: 2, path: straight((t) => (t < 1 ? t - (t * t) / 2 : 0.5)), stands: [[{ from: 0, to: 0.5, at: 0.25 }, { from: 1, to: 9, at: 1 }], [{ from: -0.5, to: 0, at: -0.25 }, { from: 0.5, to: 9, at: 1 }]] },
  { name: 'Left', duration: 3, path: (t) => bend(t, 1), stands: strides(3, 0.5) },
  { name: 'Right', duration: 3, path: (t) => bend(t, -1), stands: strides(3, 0.5) },
];

/** A second straight on at 1 m/s, a quarter turn in the next one, and straight on. */
function bend(t: number, side: number): OnGround {
  const w = Math.PI / 2;
  const turned = Math.min(1, Math.max(0, t - 1));
  const [x, z] = [(1 - Math.cos(turned * w)) / w, Math.min(1, t) + Math.sin(turned * w) / w];
  const on = Math.max(0, t - 2);
  return { x: side * (x + on), z, yaw: side * turned * w };
}

/** The figure's rig with these clips in it. */
export function walkerRig(clips: readonly WalkerClip[] = WALKER_CLIPS, assetId = 'walker', carrier: 'root' | 'hips' = 'root'): ModelRig {
  return { nodes: WALKER_NODES, clips: clips.map((c) => walkerClip(c, assetId, carrier)) };
}
