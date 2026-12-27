/**
 * What makes a guard of the character: a vest and a helmet with a lit visor,
 * each a model that rides on one of its bones. They are made round the
 * character as it stands at rest, their origin where its is, so its bones'
 * places at rest are all it takes to hang them.
 */
import type { BodyRig } from '../../../templates/starter-climb/tools/body.mts';
import type { Vec3 } from '../../../templates/starter-motion/tools/math.mts';
import { bonesOf, onBone, type Hung } from '../../../templates/starter-shooter/tools/figure.mts';
import { SIZES, type Piece } from '../../../templates/starter-shooter/tools/kit.mts';
import { skinned } from '../../../templates/starter-shooter/tools/model.mts';
import { lighter, rounded as roundedRod, surface, together, without, worn, type Shape } from '../../../templates/starter-shooter/tools/soft.mts';
import { block, placed, plate, rod, rounded, type Solid } from '../../../templates/starter-shooter/tools/solids.mts';

const flat = (...solids: Solid[]): Solid => solids.flat();

// ---- where things hang -----------------------------------------------------------------------

/** Where the vest and the helmet ride: the bone, and their place on it. */
export function hangs(rig: BodyRig): Readonly<Record<'vest' | 'helmet', Hung & { readonly bone: string }>> {
  const rest = bonesOf(rig);
  const middle: Hung = { at: [0, 0, 0], turn: [0, 0, 0, 1] };
  return {
    vest: { bone: 'chest', ...onBone(rest.get('chest')!, middle) },
    helmet: { bone: 'head', ...onBone(rest.get('head')!, middle) },
  };
}

// ---- the vest and the helmet -------------------------------------------------------------------

/** Half the character's width and depth at a few heights over its middle. */
const TRUNK: readonly (readonly [y: number, wide: number, deep: number])[] = [
  [0.1, 0.112, 0.1], [0.16, 0.131, 0.094], [0.26, 0.131, 0.093], [0.32, 0.155, 0.106], [0.38, 0.166, 0.117], [0.44, 0.16, 0.115], [0.5, 0.152, 0.1], [0.56, 0.14, 0.066],
];
/** How far a point is from the character's trunk. */
const trunk: Shape = ([x, y, z]) => {
  let i = 0;
  while (i < TRUNK.length - 2 && y > TRUNK[i + 1]![0]) i += 1;
  const [a, b] = [TRUNK[i]!, TRUNK[i + 1]!];
  const k = Math.max(0, Math.min(1, (y - a[0]) / (b[0] - a[0])));
  const [w, d] = [a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
  const r = Math.hypot(x / w, z / d);
  return r < 1e-6 ? -d : ((r - 1) * r) / Math.hypot(x / (w * w), z / (d * d));
};
/** What is in all of them, the edges between them rounded over `soft`. */
const all = (soft: number, ...shapes: readonly Shape[]): Shape => {
  const outside = together(soft, ...shapes.map((s): Shape => (p) => -s(p)));
  return (p) => -outside(p);
};
const within = (low: number, high: number): Shape => ([, y]) => Math.max(low - y, y - high);
const ahead = (from: number): Shape => ([, , z]) => from - z;
const behind = (from: number): Shape => ([, , z]) => z - from;
const sidesOf = (s: Shape): Shape => (p) => s([Math.abs(p[0]), p[1], p[2]]);

async function vest(): Promise<Piece> {
  const cloth = all(0.012, (p) => trunk(p) - 0.014, within(0.13, 0.475));
  const strap = together(0.02, roundedRod([0.082, 0.44, 0.115], [0.088, 0.545, 0.055], 0.021), roundedRod([0.088, 0.545, 0.055], [0.088, 0.55, -0.045], 0.021), roundedRod([0.088, 0.55, -0.045], [0.08, 0.44, -0.115], 0.021));
  const under = await lighter(surface(together(0.012, cloth, sidesOf(strap)), [-0.21, 0.1, -0.17], [0.21, 0.6, 0.17], 0.011), 0.06, 0.003);
  // Plates that follow the trunk: a chest, a belly, a back.
  const plate = (off: number, low: number, high: number, side: Shape): Shape => all(0.016, (p) => trunk(p) - off, within(low, high), side);
  const plates = [plate(0.038, 0.303, 0.464, ahead(0.033)), plate(0.032, 0.163, 0.287, ahead(0.043)), plate(0.038, 0.198, 0.47, behind(-0.028))];
  const hard = await lighter(surface((p) => Math.min(...plates.map((s) => s(p))), [-0.23, 0.12, -0.2], [0.23, 0.51, 0.2], 0.0085), 0.07, 0.0022);
  const details = flat(
    // Three pouches on the belly, a buckle on each strap, a mark on the chest and a number plate on the back.
    ...[-0.072, 0, 0.072].map((x) => placed(block([0.056, 0.07, 0.03], 'dark', 0.006), [x, 0.205, 0.142 - Math.abs(x) * 0.22], [0, (x / 0.072) * 22, 0])),
    ...[-1, 1].map((s) => placed(block([0.03, 0.03, 0.012], 'mark', 0.003), [s * 0.083, 0.476, 0.128], [-24, 0, 0])),
    placed(block([0.13, 0.016, 0.006], 'mark', 0.002), [0, 0.42, 0.1535], [-6, 0, 0]),
    placed(block([0.13, 0.05, 0.008], 'dark', 0.003), [0, 0.4, -0.1555], [4, 0, 0]),
  );
  return { name: '', skins: [...worn(under, () => 'dark'), ...worn(hard, () => 'paint'), ...skinned(details, SIZES)], boxes: [] };
}

/** The middle of the character's head, and how far it reaches from there. */
const HEAD: Vec3 = [0, 0.762, 0];
const REACH: Vec3 = [0.087, 0.119, 0.104];
const skull = (off: number): Shape => ([x, y, z]) => {
  const q: Vec3 = [(x - HEAD[0]) / (REACH[0] + off), (y - HEAD[1]) / (REACH[1] + off), (z - HEAD[2]) / (REACH[2] + off)];
  const r = Math.hypot(...q);
  return r < 1e-6 ? -REACH[0] : ((r - 1) * r) / Math.hypot(q[0] / (REACH[0] + off), q[1] / (REACH[1] + off), q[2] / (REACH[2] + off));
};
async function helmet(): Promise<Piece> {
  // Over the brow in front, down to the neck behind and at the ears.
  const edge: Shape = ([, y, z]) => (z > 0.02 ? 0.79 : 0.79 - Math.min(0.075, (0.02 - z) * 1.5)) - y;
  const shell = without(0.006, all(0.008, skull(0.019), edge), skull(0.003));
  const brim = all(0.006, skull(0.034), (p) => Math.abs(p[1] - 0.797 + p[2] * 0.04) - 0.0075, ahead(0.03));
  const net = await lighter(surface(together(0.008, shell, brim), [-0.13, 0.67, -0.15], [0.13, 0.92, 0.17], 0.0068), 0.09, 0.0018);
  const details = flat(
    placed(plate(rounded([[-0.052, -0.03], [-0.046, 0.013], [0.03, 0.013], [0.04, -0.03]], [0.004, 0.01, 0.01, 0.004]), 0.024, 'dark', { bevel: 0.004 }), [0, 0.893, 0]),
    ...[-1, 1].flatMap((s) => [
      placed(rod([[0, 0.031], [0.016, 0.033], [0.024, 0.026]], 14, 'dark'), [s * 0.092, 0.748, -0.012], [0, s * 90, 0]),
      placed(rod([[0.023, 0.017], [0.027, 0.015]], 12, 'mark'), [s * 0.092, 0.748, -0.012], [0, s * 90, 0]),
    ]),
  );
  return { name: '', skins: [...worn(net, () => 'paint'), ...skinned(details, SIZES)], boxes: [] };
}

/** The strip of light over the character's eyes; its colour says what the guard is about to do. */
async function visor(): Promise<Piece> {
  const strip = without(0.002, all(0.004, skull(0.01), (p) => Math.abs(p[1] - 0.762) - 0.0105, ahead(0.052)), skull(0));
  return { name: '', skins: worn(await lighter(surface(strip, [-0.11, 0.73, 0.03], [0.11, 0.79, 0.13], 0.004), 0.08, 0.0012), () => 'lamp'), boxes: [] };
}

/** The streak of a bullet that flies along +Z. Its size is 1: the effect says how large. */
const streak = (): Piece => ({ name: '', skins: skinned(rod([[-1, 0.001], [-0.2, 0.006], [0, 0.003]], 5, 'streak'), SIZES), boxes: [] });

/** Every piece by the name of its file. */
export const outfit = async (): Promise<Record<string, Piece>> => ({
  vest: { ...(await vest()), name: 'Guard vest' },
  helmet: { ...(await helmet()), name: 'Guard helmet' },
  visor: { ...(await visor()), name: 'Guard visor' },
  streak: { ...streak(), name: 'Streak of light' },
});
