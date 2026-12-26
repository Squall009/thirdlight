/** The street's things: a barrel and a ball that roll, and a market stall. */
import { MADE_BY, Model, PAINTED, rings, type Row } from './mesh.mts';
import { CLOTH, LID, STAVES, TIMBER } from './pictures.mts';
import type { Vec3 } from '../../starter-motion/tools/math.mts';

/** A barrel standing upright, its middle at the origin: `radius` at its belly, `high` from lid to lid. */
export function barrelModel(radius: number, high: number): Uint8Array {
  const steps = 9;
  const staves = Array.from({ length: steps }, (_, i): Row => {
    const v = (2 * i) / (steps - 1) - 1;
    const r = radius * (1 - 0.12 * v * v);
    return [0, (v * high) / 2, 0, r, r];
  });
  return new Model('Barrel').tube(rings(staves), { paint: STAVES, around: 24, lids: LID }).glb(PAINTED, MADE_BY);
}

/** A ball round the origin. */
export function ballModel(radius: number): Uint8Array {
  const steps = 14;
  return new Model('Ball')
    .tube(rings(Array.from({ length: steps + 1 }, (_, i): Row => {
      const a = (i / steps) * Math.PI;
      const r = i === 0 || i === steps ? 0 : radius * Math.sin(a);
      return [0, -radius * Math.cos(a), 0, r, r];
    })), { paint: { from: [0, 0.01], to: [1, 0.99] }, around: 24 })
    .glb(PAINTED, MADE_BY);
}

/** A market stall, its middle on the ground and its counter toward +Z: a table under a striped roof on four posts. */
export function stall(): Uint8Array {
  const m = new Model('Stall');
  const [wide, deep, table] = [1.2, 0.5, 0.9];
  const bar = (at: Vec3, x: number, y: number, z: number): void => void m.block(at, [x, 0, 0], [0, y, 0], [0, 0, z], TIMBER);
  bar([0, table - 0.03, 0], wide, 0.03, deep);
  bar([0, table - 0.22, deep - 0.04], wide - 0.05, 0.16, 0.02);
  for (const x of [-1, 1]) {
    bar([x * (wide - 0.06), 1.02, deep - 0.06], 0.04, 1.02, 0.04);
    bar([x * (wide - 0.06), 1.17, -deep + 0.06], 0.04, 1.17, 0.04);
  }
  // The cloth falls to the front and hangs over its edge there.
  const [back, front, x] = [2.42, 1.98, wide + 0.12];
  const cloth = (corners: readonly [Vec3, Vec3, Vec3, Vec3]): void => {
    m.flat(corners, CLOTH);
    m.flat([corners[1], corners[0], corners[3], corners[2]], CLOTH);
  };
  cloth([[-x, front, deep + 0.3], [x, front, deep + 0.3], [x, back, -deep - 0.05], [-x, back, -deep - 0.05]]);
  cloth([[-x, front - 0.2, deep + 0.32], [x, front - 0.2, deep + 0.32], [x, front, deep + 0.3], [-x, front, deep + 0.3]]);
  return m.glb(PAINTED, MADE_BY);
}
