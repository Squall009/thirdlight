/**
 * Gloved hands with their sleeves, shut round what they hold: each finger is
 * the line of its joints, the rest grows between them. In the space of what
 * is held (+Z ahead, +Y up, +X left).
 */
import { add, between, cross, dot, fromAxes, length, mix, rotate, scale, sub, unit, type Vec3 } from '../../starter-motion/tools/math.mts';
import { moved, skinned, type Skin } from './model.mts';
import { bent, cushion, egg, lighter, rounded, surface, together, without, worn, type Shape } from './soft.mts';
import { rod } from './solids.mts';

export interface HandShape {
  /** Knuckle to tip, index finger first: the joints of each. */
  readonly fingers: readonly (readonly Vec3[])[];
  readonly thumb: readonly Vec3[];
  /** The palm, in blocks: each one's middle, and its size. */
  readonly palm: readonly { readonly at: Vec3; readonly size: Vec3 }[];
  /** Which way the back of the hand faces. */
  readonly back: Vec3;
  readonly wrist: Vec3;
  readonly elbow: Vec3;
}

const FINGER = [0.0112, 0.0104, 0.0096, 0.0088, 0.008];
const THUMB = [0.0145, 0.0125, 0.0108, 0.0092];
/** How far a glove reaches up the arm from the wrist (m). */
const GLOVE = 0.034;

/** The glove: palm, fingers and thumb grown together, a pad on its back and one on each knuckle. */
async function glove(h: HandShape, up: Vec3, cell: number): Promise<Skin[]> {
  const cuff = add(h.wrist, scale(up, GLOVE));
  const palm = together(
    0.009,
    ...h.palm.map((p) => cushion(p.at, scale(p.size, 0.5), Math.min(...p.size) * 0.42)),
    rounded(mix(h.palm[0]!.at, h.wrist, 0.35), cuff, 0.026, 0.0285),
  );
  const hand = together(0.0045, palm, together(0.0025, ...h.fingers.map((f) => bent(f, FINGER))), bent(h.thumb, THUMB), ...h.fingers.map((f) => egg(f[0]!, [0.0132, 0.0124, 0.0132])));
  const points = [...h.fingers.flat(), ...h.thumb, ...h.palm.map((p) => p.at), h.wrist, cuff];
  const edge = (of: (...v: number[]) => number, more: number): Vec3 => [0, 1, 2].map((a) => of(...points.map((p) => p[a]!)) + more) as Vec3;
  const net = await lighter(surface(hand, edge(Math.min, -0.034), edge(Math.max, 0.034), cell), 0.12, 0.0008);
  const pads = await lighter(surface(padsOf(h, hand), edge(Math.min, -0.034), edge(Math.max, 0.034), cell), 0.25, 0.0006);
  return [...worn(net, () => 'glove'), ...worn(pads, () => 'pad')];
}

/** What stands a little out of the glove: a plate over the back of the hand, a cap on each knuckle and on each finger's first bone. */
function padsOf(h: HandShape, hand: Shape): Shape {
  const back = unit(h.back);
  const line = unit(sub(h.fingers[3]![0]!, h.fingers[0]![0]!));
  const middle = scale(h.fingers.map((f) => f[0]!).reduce(add), 1 / 4);
  const way = unit(cross(back, line));
  const turn = fromAxes(line, back, way);
  const toWrist = dot(sub(h.wrist, middle), way) < 0 ? -1 : 1;
  const plate = cushion(add(middle, scale(way, toWrist * 0.036)), [0.029, 0.04, 0.0185], 0.006, turn);
  const caps = h.fingers.map((f) => cushion(mix(f[0]!, f[1]!, 0.06), [0.0082, 0.04, 0.0088], 0.004, turn));
  const bones = h.fingers.map((f) => {
    const y = unit(sub(f[1]!, f[0]!));
    const out = unit(sub(back, scale(y, dot(back, y))));
    return cushion(mix(f[0]!, f[1]!, 0.66), [0.0058, 0.03, 0.0075], 0.0035, fromAxes(unit(cross(out, y)), out, y));
  });
  const marked = together(0.002, plate, ...caps, ...bones);
  const bare: Shape = (p) => -marked(p);
  // The pads are on the outside only: nothing of them comes through to the palm.
  const palmSide: Shape = (p) => dot(sub(p, middle), back) + 0.004;
  return without(0.0028, (p) => hand(p) - 0.0024, bare, palmSide);
}

export async function handSkins(h: HandShape, cell = 0.0024): Promise<Skin[]> {
  const arm = sub(h.elbow, h.wrist);
  const up = unit(arm);
  const far = length(arm);
  const turn = between([0, 0, 1], up);
  const round = (profile: readonly (readonly [number, number])[], paint: string, n = 24): Skin[] => skinned(rod(profile, n, paint)).map((s) => moved(s, h.wrist, (v) => rotate(turn, v)));
  return [
    ...(await glove(h, up, cell)),
    ...round([[GLOVE - 0.012, 0.0255], [GLOVE - 0.0105, 0.0318], [GLOVE + 0.0035, 0.0326], [GLOVE + 0.005, 0.03]], 'strap'),
    ...round([[GLOVE + 0.0045, 0.03], [GLOVE + 0.006, 0.0362], [GLOVE + 0.0155, 0.0368], [GLOVE + 0.017, 0.034]], 'trim'),
    ...round([[GLOVE + 0.0165, 0.0345], [GLOVE + 0.019, 0.0355], [mixed(GLOVE, far, 0.3), 0.0395], [mixed(GLOVE, far, 0.62), 0.045], [far, 0.05]], 'sleeve'),
  ];
}
const mixed = (a: number, b: number, k: number): number => a + (b - a) * k;

/** Round a grip that stands behind the trigger: three fingers round its front, one at the trigger, the thumb along the other side. */
export const ON_GRIP: HandShape = {
  fingers: [
    [[-0.031, -0.006, -0.046], [-0.0345, -0.01, -0.012], [-0.029, -0.016, 0.014], [-0.012, -0.019, 0.026], [0.003, -0.02, 0.024]],
    [[-0.032, -0.028, -0.052], [-0.036, -0.032, -0.022], [-0.024, -0.036, 0.0], [0.002, -0.038, 0.004], [0.021, -0.038, -0.012]],
    [[-0.031, -0.05, -0.058], [-0.0355, -0.054, -0.029], [-0.023, -0.057, -0.006], [0.002, -0.059, -0.002], [0.021, -0.059, -0.018]],
    [[-0.029, -0.071, -0.064], [-0.033, -0.074, -0.037], [-0.021, -0.077, -0.015], [0.001, -0.078, -0.011], [0.018, -0.078, -0.025]],
  ],
  thumb: [[-0.004, -0.012, -0.072], [0.021, -0.006, -0.054], [0.0275, -0.01, -0.026], [0.0265, -0.014, 0.0]],
  palm: [
    { at: [-0.018, -0.044, -0.07], size: [0.05, 0.088, 0.036] },
    { at: [0.004, -0.03, -0.074], size: [0.044, 0.056, 0.03] },
  ],
  back: [-1, 0.1, -0.35],
  wrist: [-0.022, -0.066, -0.108],
  elbow: [-0.13, -0.2, -0.33],
};

/** Under a fore-end, from the left: the fingers come up on the far side, the thumb on the near one. `z`: where along it. */
export const underFore = (z: number, low = 0.004, wide = 0.026): HandShape => ({
  fingers: [0.026, 0.0045, -0.017, -0.038].map((d, i): Vec3[] => {
    const at = z + d;
    const y = low - 0.012;
    return [[0.024, y - 0.006, at - 0.006], [-0.004, y - 0.013, at], [-(wide + 0.006), y - 0.002, at + 0.002], [-(wide + 0.011), y + 0.022, at + 0.003], [-(wide + 0.004), y + 0.038 - 0.003 * i, at + 0.003]];
  }),
  thumb: [[0.034, low - 0.012, z - 0.032], [0.0375, low + 0.008, z - 0.008], [0.035, low + 0.025, z + 0.012], [0.029, low + 0.036, z + 0.026]],
  palm: [
    { at: [0.017, low - 0.021, z - 0.008], size: [0.05, 0.032, 0.086] },
    { at: [0.027, low - 0.018, z - 0.034], size: [0.042, 0.04, 0.05] },
  ],
  back: [0.55, -1, 0],
  wrist: [0.045, low - 0.044, z - 0.068],
  elbow: [0.19, low - 0.22, z - 0.27],
});

/** Round the front of the other hand on a short grip: it steadies a pistol. */
export const ROUND_HAND: HandShape = {
  fingers: [
    [[0.03, -0.026, -0.03], [0.036, -0.03, -0.006], [0.024, -0.035, 0.018], [-0.006, -0.038, 0.0225], [-0.032, -0.038, 0.012]],
    [[0.0325, -0.046, -0.036], [0.038, -0.051, -0.012], [0.025, -0.0565, 0.0115], [-0.006, -0.059, 0.0155], [-0.032, -0.059, 0.005]],
    [[0.0325, -0.066, -0.043], [0.0375, -0.072, -0.019], [0.0245, -0.078, 0.004], [-0.006, -0.08, 0.0075], [-0.03, -0.08, -0.002]],
    [[0.031, -0.085, -0.05], [0.035, -0.092, -0.028], [0.0225, -0.098, -0.007], [-0.005, -0.1, -0.004], [-0.026, -0.1, -0.012]],
  ],
  thumb: [[0.02, -0.02, -0.058], [0.032, -0.008, -0.036], [0.033, -0.004, -0.008], [0.0305, -0.005, 0.016]],
  palm: [
    { at: [0.03, -0.054, -0.052], size: [0.036, 0.082, 0.056] },
    { at: [0.032, -0.036, -0.06], size: [0.034, 0.052, 0.05] },
  ],
  back: [1, -0.1, -0.1],
  wrist: [0.044, -0.082, -0.092],
  elbow: [0.17, -0.22, -0.3],
};

/** Round a handle that lies along the arm: the thumb ahead on top of it. */
export const ON_HANDLE: HandShape = {
  fingers: [-0.02, -0.042, -0.0635, -0.084].map((z, i): Vec3[] => [[-0.025, 0.009 - i * 0.001, z - 0.013], [-0.03, -0.014, z - 0.002], [-0.011, -0.03, z + 0.002], [0.014, -0.025, z], [0.0215, -0.004, z - 0.003]]),
  thumb: [[-0.018, 0.017, -0.082], [-0.006, 0.0265, -0.054], [0.003, 0.0245, -0.026], [0.0045, 0.021, -0.004]],
  palm: [
    { at: [-0.021, 0.0, -0.078], size: [0.034, 0.052, 0.086] },
    { at: [-0.018, 0.008, -0.1], size: [0.04, 0.046, 0.05] },
  ],
  back: [-1, 0.55, 0],
  wrist: [-0.023, -0.003, -0.142],
  elbow: [-0.1, -0.12, -0.38],
};
