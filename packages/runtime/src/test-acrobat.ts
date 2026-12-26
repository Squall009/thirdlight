/**
 * A figure with hands for the tests of jumps, of holding on and of moves made
 * once: its hips, feet and hands are each a bone that is put where a clip says
 * it is (its limbs only stretch), so every test knows where a hand should be.
 */
import { packRigChannels, type MatchUse, type ModelRig, type ModelRigClip } from '@thirdlight/project-model';

import type { AnimatorMatchClipLike } from './animator';
import { goOn, seen, type PathPoint } from './path-point';

type Vec3 = readonly [number, number, number];
type Pair = readonly [Vec3, Vec3];

/** Where the joints of the standing figure are. */
export const STANDS: { readonly hips: Vec3; readonly feet: Pair; readonly hands: Pair } = { hips: [0, 0.95, 0], feet: [[0.1, 0.08, 0], [-0.1, 0.08, 0]], hands: [[0.25, 0.9, 0], [-0.25, 0.9, 0]] };
/** The bones between the hips and the ends of its limbs: they stay at rest. */
const THIGH = 0.4;
const SHIN: Vec3 = [0, 0, 0.02];
const TOE: Vec3 = [0, -0.06, 0.12];
const FPS = 60;

const NODES: readonly { name: string; parent: string | null; t: Vec3 }[] = [
  { name: 'root', parent: null, t: [0, 0, 0] },
  { name: 'hips', parent: 'root', t: STANDS.hips },
  ...(['L', 'R'] as const).flatMap((side, i) => [
    { name: `thigh_${side}`, parent: 'hips', t: [i === 0 ? 0.1 : -0.1, 0, 0] as Vec3 },
    { name: `shin_${side}`, parent: `thigh_${side}`, t: [0, -THIGH, 0] as Vec3 },
    { name: `foot_${side}`, parent: `shin_${side}`, t: [0, THIGH + STANDS.feet[0][1] - STANDS.hips[1], 0] as Vec3 },
    { name: `toe_${side}`, parent: `foot_${side}`, t: TOE },
    { name: `upperarm_${side}`, parent: 'hips', t: [i === 0 ? 0.25 : -0.25, 0.4, 0] as Vec3 },
    { name: `forearm_${side}`, parent: `upperarm_${side}`, t: SHIN },
    { name: `hand_${side}`, parent: `forearm_${side}`, t: [0, STANDS.hands[0][1] - STANDS.hips[1] - 0.4, -0.02] as Vec3 },
  ]),
];

/** A moment of a clip: where the object is (its root bone), and the joints as it sees them. */
export interface Moment {
  readonly at?: Partial<PathPoint>;
  readonly hips?: Vec3;
  readonly feet?: Pair;
  readonly hands?: Pair;
}

export interface AcrobatClip {
  readonly name: string;
  readonly duration: number;
  readonly use?: MatchUse;
  moment(t: number): Moment;
}

/** A point of the clip's space as the object at `at` sees it. */
export function heldAt(point: Vec3, at: Partial<PathPoint>): Vec3 {
  const [x, z] = seen(at.yaw ?? 0, point[0] - (at.x ?? 0), point[2] - (at.z ?? 0));
  return [x, point[1] - (at.y ?? 0), z];
}

/** A clip's tracks; `carrier`: the bone that goes its way (the root bone, or the hips as in a rig whose root bone stays). */
function tracksOf(clip: AcrobatClip, assetId: string, carrier: 'root' | 'hips'): ModelRigClip {
  const count = Math.round(clip.duration * FPS) + 1;
  const times = Array.from({ length: count }, (_, i) => (i * clip.duration) / (count - 1));
  const rows = new Map<string, { path: 'translation' | 'rotation'; values: number[] }>();
  const put = (node: string, path: 'translation' | 'rotation', value: readonly number[]): void => {
    const row = rows.get(`${node} ${path}`) ?? { path, values: [] };
    row.values.push(...value);
    rows.set(`${node} ${path}`, row);
  };
  for (const t of times) {
    const m = clip.moment(t);
    const at: PathPoint = { x: 0, y: 0, z: 0, yaw: 0, ...m.at };
    const hips = m.hips ?? STANDS.hips;
    const turned = [0, Math.sin(at.yaw / 2), 0, Math.cos(at.yaw / 2)];
    const carried = goOn(at, { x: hips[0], y: hips[1], z: hips[2], yaw: 0 });
    put('root', 'translation', carrier === 'root' ? [at.x, at.y, at.z] : [0, 0, 0]);
    put('root', 'rotation', carrier === 'root' ? turned : [0, 0, 0, 1]);
    put('hips', 'translation', carrier === 'root' ? hips : [carried.x, carried.y, carried.z]);
    put('hips', 'rotation', carrier === 'root' ? [0, 0, 0, 1] : turned);
    (['L', 'R'] as const).forEach((side, i) => {
      const [foot, hand] = [(m.feet ?? STANDS.feet)[i]!, (m.hands ?? STANDS.hands)[i]!];
      const x = i === 0 ? 1 : -1;
      put(`foot_${side}`, 'translation', [foot[0] - hips[0] - 0.1 * x, foot[1] - hips[1] + THIGH, foot[2] - hips[2]]);
      put(`hand_${side}`, 'translation', [hand[0] - hips[0] - 0.25 * x, hand[1] - hips[1] - 0.4, hand[2] - hips[2] - 0.02]);
    });
  }
  const packed = packRigChannels([...rows].map(([key, row]) => ({ node: key.split(' ')[0]!, path: row.path, interpolation: 'LINEAR' as const, times, values: row.values })));
  return { assetId, name: clip.name, duration: clip.duration, nodes: packed.nodes, keys: packed.keys };
}

export const acrobatRef = (clip: AcrobatClip, assetId = 'acrobat'): AnimatorMatchClipLike => ({ assetId, clip: clip.name, duration: clip.duration, ...(clip.use !== undefined ? { use: clip.use } : {}) });

/** The figure's rig with these clips in it. */
export function acrobatRig(clips: readonly AcrobatClip[], carrier: 'root' | 'hips' = 'root', assetId = 'acrobat'): ModelRig {
  return {
    nodes: NODES.map((n) => ({ name: n.name, parent: NODES.findIndex((p) => p.name === n.parent), t: [...n.t], r: [0, 0, 0, 1], s: [1, 1, 1] })),
    clips: clips.map((c) => tracksOf(c, assetId, carrier)),
  };
}
