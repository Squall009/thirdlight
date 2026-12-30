/**
 * Material groups: a painted material broken up with others in natural
 * patches, each covering the share asked for. A group names the material it
 * breaks up (the one painted, stamped or imported) and its members, each with
 * a percentage and a patch size; what the members leave is the painted
 * material's own.
 *
 * **The placement** is a pure function of the cell and the seed, so the same
 * ground comes back in any order, on any thread and for every player. Each
 * member has a field of its own, smooth noise at its patch's size with four
 * more scales on it: one five times as large (whole stretches of a map hold
 * more or less of it, as ground does), two finer (ragged edges, small
 * outliers beside a patch), and one of the same metres for every patch size,
 * so the rim of a wide patch still breaks into tufts. The members are asked in turn, smallest patches
 * first, and a member takes a cell where its field lies in the top `q` of the
 * field's values, `q` its share of what the members before it left. The
 * fields are independent, so every member covers its percentage for any
 * number of members, small patches lie on large ones, and a change of one
 * percentage grows or shrinks that member's patches where they are.
 *
 * The noise is 3D, on a lattice turned against the world's axes: a slope, a
 * cliff and a wall take patches as the ground does, and none lines up with
 * the cells. Only +, −, ×, ÷, square roots, floor and integer hashes: the
 * same cells in every JavaScript engine.
 *
 * Only cells near the open are changed ({@link MATERIAL_GROUP_DEPTH_CELLS}):
 * a chunk deep in the ground stays one value.
 */
import { latticeHash, latticeHash4 } from '@thirdlight/shared';
import { VOXEL_SIZE_M } from '../coords';
import { MATERIAL_ID_MAX, recordValue, valueMaterial, valueRole, valueShape, valueWetness } from '../record';
import { isBodyRole } from '../role-traits';
import type { FoldBox } from './column-writer';

/** One material of a group: how much of the group's surface it covers, in patches of what size. */
export interface MaterialGroupMember {
  readonly material: number;
  /** Percent of the group's surface (above 0; a group's members add up to 100 at most). */
  readonly percent: number;
  /** Metres: about how wide its patches are. */
  readonly patchM: number;
}

/** A material broken up with others wherever it lies. */
export interface MaterialGroup {
  /** The material it breaks up: painted, stamped or imported as always. It keeps what the members leave. */
  readonly material: number;
  readonly members: readonly MaterialGroupMember[];
}

/** A list of groups and the seed their patches are drawn from. */
export interface MaterialGroups {
  readonly seed: number;
  readonly groups: readonly MaterialGroup[];
}

/** A member's patch size: its bounds and what one that names none takes (metres). */
export const MATERIAL_GROUP_LIMITS = Object.freeze({ patchMin: 1, patchMax: 512, patchDefault: 12 });

/** Cells from the open a group changes (1 m, as deep as a paint layer reaches). */
export const MATERIAL_GROUP_DEPTH_CELLS = 2;

/** Groups the format refuses: `path` names the field (JSON pointer). */
export class MaterialGroupError extends Error {
  override readonly name = 'MaterialGroupError';
  constructor(
    readonly path: string,
    readonly why: string,
  ) {
    super(`${path}: ${why}`);
  }
}

function fields(v: unknown, path: string, names: readonly string[]): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new MaterialGroupError(path, `expected { ${names.join(', ')} }`);
  for (const k of Object.keys(v)) if (!names.includes(k)) throw new MaterialGroupError(`${path}/${k}`, `unknown field (known: ${names.join(', ')})`);
  return v as Record<string, unknown>;
}

function materialId(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > MATERIAL_ID_MAX) throw new MaterialGroupError(path, `expected a voxel material id (1 … ${MATERIAL_ID_MAX})`);
  return v;
}

/** Rounding a sum of percentages may carry (33.3 + 33.3 + 33.4). */
const PERCENT_SLACK = 1e-6;

/**
 * A group list rebuilt field by field: groups by their material, members in
 * the order given (the order among equal patch sizes is which lies on top).
 */
export function canonicalMaterialGroups(input: unknown, path = ''): MaterialGroup[] {
  if (!Array.isArray(input)) throw new MaterialGroupError(path, 'expected a list of groups');
  const L = MATERIAL_GROUP_LIMITS;
  const out = input.map((g: unknown, i): MaterialGroup => {
    const at = `${path}/${i}`;
    const o = fields(g, at, ['material', 'members']);
    const material = materialId(o.material, `${at}/material`);
    if (!Array.isArray(o.members) || o.members.length === 0) throw new MaterialGroupError(`${at}/members`, 'a group has at least one member { material, percent, patchM? }');
    const seen = new Set<number>();
    let sum = 0;
    const members = o.members.map((m: unknown, k): MaterialGroupMember => {
      const mp = `${at}/members/${k}`;
      const f = fields(m, mp, ['material', 'percent', 'patchM']);
      const id = materialId(f.material, `${mp}/material`);
      if (id === material) throw new MaterialGroupError(`${mp}/material`, `material ${id} is the one the group breaks up: it keeps what the members leave, so leave it out`);
      if (seen.has(id)) throw new MaterialGroupError(`${mp}/material`, `material ${id} is in the group twice`);
      seen.add(id);
      const percent = f.percent;
      if (typeof percent !== 'number' || !(percent > 0) || percent > 100) throw new MaterialGroupError(`${mp}/percent`, 'percent is above 0 and at most 100');
      sum += percent;
      const patchM = f.patchM ?? L.patchDefault;
      if (typeof patchM !== 'number' || !(patchM >= L.patchMin && patchM <= L.patchMax)) throw new MaterialGroupError(`${mp}/patchM`, `patchM is metres, ${L.patchMin} … ${L.patchMax}`);
      return { material: id, percent, patchM };
    });
    if (sum > 100 + PERCENT_SLACK) throw new MaterialGroupError(`${at}/members`, `the members' percentages add up to ${Math.round(sum * 100) / 100}: at most 100 (what they leave is material ${material}'s)`);
    return { material, members };
  });
  out.sort((a, b) => a.material - b.material);
  for (let i = 1; i < out.length; i++) if (out[i]!.material === out[i - 1]!.material) throw new MaterialGroupError(path, `material ${out[i]!.material} has two groups: put their members in one`);
  return out;
}

/** A seed (absent: 0), or {@link MaterialGroupError}. */
export function canonicalGroupSeed(v: unknown, path: string): number {
  if (v === undefined) return 0;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 0xffffffff) throw new MaterialGroupError(path, 'seed is a whole number 0 … 4294967295');
  return v;
}

/** The field's scales, heaviest first: lattice steps a patch, and each one's weight. 0 steps: {@link TUFT_M}'s. */
const SCALES: readonly (readonly [number, number])[] = [
  [1, 1],
  [0.2, 0.55],
  [2.13, 0.5],
  [0, 0.32],
  [4.47, 0.27],
];

/** The tufts a patch's rim breaks into (metres): three to four cells, the finest that still draws as a shape. */
const TUFT_M = 1.7;

/** What the scales from one on can add at most: a cell whose sum is further than that from the threshold is settled. */
const REST: readonly number[] = SCALES.map((_, i) => SCALES.slice(i + 1).reduce((a, [, w]) => a + w * 1.1, 0));

/** Gradient noise at a lattice-space point, about −1 … 1 (Perlin's, the 12 edge directions). */
function gradientNoise(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const sx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const sz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  let sum = 0;
  for (let k = 0; k < 8; k++) {
    const a = k & 1;
    const b = (k >> 1) & 1;
    const c = k >> 2;
    const w = (a === 1 ? sx : 1 - sx) * (b === 1 ? sy : 1 - sy) * (c === 1 ? sz : 1 - sz);
    if (w === 0) continue;
    const dx = fx - a;
    const dy = fy - b;
    const dz = fz - c;
    const h = (latticeHash4(ix + a, iy + b, iz + c, seed) >>> 8) % 12;
    const u = h < 8 ? dx : dy;
    const v = h < 4 ? dy : dz;
    sum += w * ((h & 1) === 0 ? u : -u) + w * ((h & 2) === 0 ? v : -v);
  }
  return sum;
}

/** The lattice's turn against the world: three unit rows square to each other, none near an axis. */
const TURN = ((): readonly (readonly [number, number, number])[] => {
  const r2 = Math.sqrt(2);
  const r3 = Math.sqrt(3);
  const r6 = Math.sqrt(6);
  // The (1, 1, 1) frame turned a second time about its own axis by a 3-4-5 angle.
  const a = [1 / r2, 0, -1 / r2] as const;
  const b = [1 / r6, -2 / r6, 1 / r6] as const;
  const c = [1 / r3, 1 / r3, 1 / r3] as const;
  const mixed = (p: number, q: number): [number, number, number] => [a[0] * p + b[0] * q, a[1] * p + b[1] * q, a[2] * p + b[2] * q];
  return [mixed(0.8, 0.6), [c[0], c[1], c[2]], mixed(-0.6, 0.8)];
})();

/**
 * A member's field at a point (metres). With `above`, only which side of it
 * the field lies on is exact: the scales that cannot change that are not read.
 */
function fieldAt(x: number, y: number, z: number, patchM: number, seed: number, above?: number): number {
  const px = (TURN[0]![0] * x + TURN[0]![1] * y + TURN[0]![2] * z) / patchM;
  const py = (TURN[1]![0] * x + TURN[1]![1] * y + TURN[1]![2] * z) / patchM;
  const pz = (TURN[2]![0] * x + TURN[2]![1] * y + TURN[2]![2] * z) / patchM;
  let sum = 0;
  for (let i = 0; i < SCALES.length; i++) {
    const w = SCALES[i]![1];
    const f = SCALES[i]![0] === 0 ? patchM / TUFT_M : SCALES[i]![0];
    sum += w * gradientNoise(px * f, py * f, pz * f, (seed + i) | 0);
    if (above !== undefined && Math.abs(sum - above) > REST[i]!) break;
  }
  return sum;
}

/** Points the field's distribution is measured at. */
const QUANTILE_SAMPLES = 1 << 15;
let quantiles: Float64Array | null = null;

/** The value a share `q` of the field lies above: read from the field itself, sampled once far apart. */
function fieldAbove(q: number): number {
  if (quantiles === null) {
    quantiles = new Float64Array(QUANTILE_SAMPLES);
    // Far apart against the largest scale (5 patches of 1 m), on a skewed walk: independent samples of every scale.
    for (let i = 0; i < QUANTILE_SAMPLES; i++) quantiles[i] = fieldAt((i % 181) * 37.17, Math.floor(i / 32761) * 41.3, Math.floor(i / 181) * 39.43, 1, latticeHash(i >> 9, 0, 1));
    quantiles.sort();
  }
  if (q >= 1) return -Infinity;
  const at = (1 - q) * (QUANTILE_SAMPLES - 1);
  const i = Math.floor(at);
  const lo = quantiles[i]!;
  return lo + (quantiles[Math.min(i + 1, QUANTILE_SAMPLES - 1)]! - lo) * (at - i);
}

interface ReadyMember {
  readonly material: number;
  readonly patchM: number;
  readonly seed: number;
  /** Its field's value it takes a cell above. */
  readonly above: number;
}

/** Groups made ready to be asked cell by cell: the material a cell painted `material` takes. */
export interface MaterialPicker {
  /** Whether a material is broken up by a group. */
  has(material: number): boolean;
  /** The material a cell of `material` (one {@link has} names) takes at cell (x, y, z): itself or a member. */
  pick(material: number, x: number, y: number, z: number): number;
}

/** The picker of a group list; `salt` tells two places apart that share a list (a layer's world, a structure). */
export function materialPicker(g: MaterialGroups, salt = 0): MaterialPicker {
  const table = new Map<number, readonly ReadyMember[]>();
  for (const group of g.groups) {
    // Small patches lie on large ones: asked first. A stable sort, so equal sizes keep the list's order.
    const order = [...group.members].sort((a, b) => a.patchM - b.patchM);
    let left = 1;
    const ready = order.map((m): ReadyMember => {
      const share = m.percent / 100;
      const q = left <= share + PERCENT_SLACK ? 1 : share / left;
      left -= share;
      // Its seed names the pair alone: another member added or taken leaves its patches where they are.
      return { material: m.material, patchM: m.patchM, seed: latticeHash4(group.material, m.material, salt, g.seed) | 0, above: fieldAbove(q) };
    });
    table.set(group.material, ready);
  }
  return {
    has: (material) => table.has(material),
    pick: (material, x, y, z) => {
      const xm = (x + 0.5) * VOXEL_SIZE_M;
      const ym = (y + 0.5) * VOXEL_SIZE_M;
      const zm = (z + 0.5) * VOXEL_SIZE_M;
      for (const m of table.get(material)!) if (m.above === -Infinity || fieldAt(xm, ym, zm, m.patchM, m.seed, m.above) > m.above) return m.material;
      return material;
    },
  };
}

/**
 * Marks the cells of a box within {@link MATERIAL_GROUP_DEPTH_CELLS} of a
 * cell that is no body (air, water, fog), on each axis; over the box's top is
 * open, past its other sides is not known and counts as closed.
 */
function nearOpen(box: FoldBox): Uint8Array {
  const { sx, sy, sz, values } = box;
  const D = MATERIAL_GROUP_DEPTH_CELLS;
  let from: Uint8Array = new Uint8Array(values.length);
  let last = -1;
  let lastOpen = 1;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (v !== last) {
      last = v;
      lastOpen = v === 0 || !isBodyRole(valueRole(v)) ? 1 : 0;
    }
    from[i] = lastOpen;
  }
  // Grown along each axis in turn: how many cells ago the last open one was, both ways.
  const grow = (count: number, stride: number, lineStart: (l: number) => number, lines: number, openEnd: boolean): void => {
    const to = new Uint8Array(from.length);
    for (let l = 0; l < lines; l++) {
      const s = lineStart(l);
      let since = D + 1;
      for (let k = 0, i = s; k < count; k++, i += stride) {
        since = from[i] === 1 ? 0 : since + 1;
        if (since <= D) to[i] = 1;
      }
      since = openEnd ? 0 : D + 1;
      for (let k = count - 1, i = s + (count - 1) * stride; k >= 0; k--, i -= stride) {
        since = from[i] === 1 ? 0 : since + 1;
        if (since <= D) to[i] = 1;
      }
    }
    from = to;
  };
  grow(sy, 1, (l) => l * sy, sx * sz, true);
  grow(sz, sy, (l) => Math.floor(l / sy) * sz * sy + (l % sy), sx * sy, false);
  grow(sx, sz * sy, (l) => l, sz * sy, false);
  return from;
}

/** A groups layer folded over a box, in place: each grouped material's cells near the open take what its group picks there. Returns the cells changed. */
export function foldMaterialGroups(box: FoldBox, g: MaterialGroups, worldSeed: number): number {
  const picker = materialPicker(g, worldSeed);
  const vs = box.values;
  // Most columns of a large map may hold no grouped material: found before anything is worked out.
  const grouped = new Uint8Array(MATERIAL_ID_MAX + 1);
  for (const group of g.groups) grouped[group.material] = 1;
  if (!vs.some((v) => grouped[valueMaterial(v)] === 1)) return 0;
  const near = nearOpen(box);
  let changed = 0;
  for (let i = 0; i < vs.length; i++) {
    if (near[i] === 0) continue;
    const v = vs[i]!;
    const m = valueMaterial(v);
    if (grouped[m] === 0 || !isBodyRole(valueRole(v))) continue;
    const c = Math.floor(i / box.sy);
    const to = picker.pick(m, box.ox + Math.floor(c / box.sz), box.oy + (i % box.sy), box.oz + (c % box.sz));
    if (to === m) continue;
    vs[i] = recordValue(to, valueRole(v), valueShape(v), valueWetness(v));
    changed++;
  }
  return changed;
}
