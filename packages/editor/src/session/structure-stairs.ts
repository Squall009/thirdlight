/**
 * The structure mode's stairs, as maths the Stairs tool and its panel share:
 * the flight a drag on a storey's floor draws, the flight a cell belongs to,
 * a flight moved by whole cells, its cells as a box (the ghost), and the
 * reason one is refused.
 *
 * A flight is the record the definition already holds (`stairs[]`: id,
 * polygon, from, at, facing; `@thirdlight/voxel` structures/definition.ts).
 * A drag from its foot toward its head gives `at` (the cell pressed),
 * `facing` (the drag's longer axis and its sense) and `polygon` (the one the
 * foot stands in); its length only shows which way: every flight climbs the
 * storey's height in steps of a cell, so its run is the generator's, not the
 * drag's. Whether a flight may stand is the building generator's own check
 * of the definition with it (`structureProblem`), never a second rule here.
 *
 * Pure (no DOM, no three.js).
 */
import { buildingPlan, STAIR_WIDTH_CELLS, VOXEL_SIZE_M, type StairFacing, type StructureDefinition, type StructureStair } from '@thirdlight/voxel';

import { structureProblem, type CellPoint } from './structure-shape';

/** The way a drag from `foot` to `head` climbs (null: it did not leave the foot's cell). */
export function facingOf(foot: CellPoint, head: CellPoint): StairFacing | null {
  const dx = head[0] - foot[0];
  const dz = head[1] - foot[1];
  if (dx === 0 && dz === 0) return null;
  if (Math.abs(dx) >= Math.abs(dz)) return dx > 0 ? '+x' : '-x';
  return dz > 0 ? '+z' : '-z';
}

/** The polygon whose cells hold a cell (the first in the footprint's order; null: none, or the definition is not one the generator takes). */
export function polygonAtCell(def: StructureDefinition, cell: CellPoint): string | null {
  let p: ReturnType<typeof buildingPlan>;
  try {
    p = buildingPlan(def);
  } catch {
    return null;
  }
  const ix = cell[0] - p.x0;
  const iz = cell[1] - p.z0;
  if (ix < 0 || iz < 0 || ix >= p.w || iz >= p.d) return null;
  const k = p.polygons.findIndex((m) => m[ix * p.d + iz] === 1);
  return k < 0 ? null : def.footprint[k]!.id;
}

/** The next free id for a flight (`stair-1`, `stair-2`, …). */
export function nextStairId(def: StructureDefinition): string {
  const taken = new Set(def.stairs.map((s) => s.id));
  let n = 1;
  while (taken.has(`stair-${n}`)) n++;
  return `stair-${n}`;
}

/**
 * The flight a drag on storey `storey`'s floor draws: its foot at the cell pressed, climbing the way the drag went
 * (null: the drag stayed in the foot's cell). A foot outside every polygon names the first one, so the generator's
 * check says where it is wrong.
 */
export function stairFromDrag(def: StructureDefinition, storey: number, foot: CellPoint, head: CellPoint, id = nextStairId(def)): StructureStair | null {
  const facing = facingOf(foot, head);
  if (facing === null) return null;
  const polygon = polygonAtCell(def, foot) ?? def.footprint[0]?.id ?? '';
  return { id, polygon, from: storey, at: [foot[0], foot[1]], facing };
}

/** The columns a flight covers (its steps and its landing), [x, z] cells, from its foot up. */
export function stairColumns(def: Pick<StructureDefinition, 'storeyHeight'>, s: Pick<StructureStair, 'at' | 'facing'>): [number, number][] {
  const alongX = s.facing === '+x' || s.facing === '-x';
  const dir = s.facing[0] === '+' ? 1 : -1;
  const out: [number, number][] = [];
  for (let j = 0; j < def.storeyHeight; j++) for (let c = 0; c < STAIR_WIDTH_CELLS; c++) out.push([s.at[0] + (alongX ? dir * j : c), s.at[1] + (alongX ? c : dir * j)]);
  return out;
}

/** A flight's cells as a box in its structure's grid (metres): its columns, from over its storey's floor to the landing's top. */
export function stairBox(def: Pick<StructureDefinition, 'storeyHeight'>, s: Pick<StructureStair, 'at' | 'facing' | 'from'>): { min: [number, number, number]; max: [number, number, number] } {
  const cols = stairColumns(def, s);
  const xs = cols.map((c) => c[0]);
  const zs = cols.map((c) => c[1]);
  const m = VOXEL_SIZE_M;
  const h = def.storeyHeight;
  return { min: [Math.min(...xs) * m, (s.from * h + 1) * m, Math.min(...zs) * m], max: [(Math.max(...xs) + 1) * m, ((s.from + 1) * h + 1) * m, (Math.max(...zs) + 1) * m] };
}

/** The flight climbing from `storey` whose columns hold a cell (null: none). */
export function stairAtCell(def: StructureDefinition, storey: number, cell: CellPoint): StructureStair | null {
  for (const s of def.stairs) {
    if (s.from !== storey) continue;
    if (stairColumns(def, s).some((c) => c[0] === cell[0] && c[1] === cell[1])) return s;
  }
  return null;
}

/** The definition with a flight added, or put in place of the one of its id. */
export function withStair(def: StructureDefinition, s: StructureStair): StructureDefinition {
  const i = def.stairs.findIndex((x) => x.id === s.id);
  const stairs = i < 0 ? [...def.stairs, s] : def.stairs.map((x, k) => (k === i ? s : x));
  return { ...def, stairs };
}

/** The definition without a flight. */
export function withoutStair(def: StructureDefinition, id: string): StructureDefinition {
  return { ...def, stairs: def.stairs.filter((s) => s.id !== id) };
}

/** Flight `id` moved by whole cells (its polygon the one its new foot stands in; null: no such flight). */
export function movedStair(def: StructureDefinition, id: string, dx: number, dz: number): StructureStair | null {
  const s = def.stairs.find((x) => x.id === id);
  if (s === undefined) return null;
  const at: [number, number] = [s.at[0] + dx, s.at[1] + dz];
  return { ...s, at, polygon: polygonAtCell(def, at) ?? s.polygon };
}

/** Why the structure mode does not send a flight (null: it may): the building generator's check of the definition with it. */
export function stairProblem(def: StructureDefinition, s: StructureStair): string | null {
  return structureProblem(withStair(def, s));
}

/** A flight as the list and the status line say it: "stair-1: storey 0 to 1, climbing +x from (3, 3)". */
export function stairWords(s: Pick<StructureStair, 'id' | 'from' | 'facing' | 'at'>): string {
  return `${s.id}: storey ${s.from} to ${s.from + 1}, climbing ${s.facing} from (${s.at[0]}, ${s.at[1]})`;
}
