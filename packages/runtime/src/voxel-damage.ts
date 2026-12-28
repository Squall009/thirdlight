/**
 * A hit on what is built (`ctx.voxels.damage`): what it takes from the cells
 * it reaches, what shows round those it breaks, and their rubble.
 *
 * - **What it takes.** A built cell's shape is its integrity (15 intact, air
 *   broken). A hit takes its amount from every built cell of its region, less
 *   toward a ball's rim. Ground, liquids, openings and objects lose nothing.
 * - **The rim of a break.** Each of the 26 cells round one that breaks wears
 *   at least its material's last look, however weak the hit was: a hole is
 *   never cut out of a whole wall. A material that names no looks has none to
 *   wear and keeps its integrity.
 * - **Rubble.** A share of what breaks falls and lies as ground
 *   (voxel-rubble.ts). Rubble that lay on what breaks falls on with it.
 *
 * A hit is worked out once, and what it leaves is told as cells and the
 * values they take: a hit made twice takes twice, those cells written twice
 * are the same, and machines that play together hear of a change more than
 * once. Nothing is written here; the grids are only read.
 */
import type { VoxelDamageInfo, VoxelMaterialInfo } from '@thirdlight/project-model';
import { cellInWorld, checkRecordValue, isFillRole, isIntegrityRole, recordValue, SHAPE_FULL, valueMaterial, valueRole, valueShape, valueWetness, VOXEL_SIZE_M } from '@thirdlight/voxel';

import { refused, REGION_IS, regionCells, type VoxelHit, type VoxelRefused, type VoxelRegion } from './voxel-api';
import { GridAfter, RubbleFall, type GridWrites, type HitGrid } from './voxel-rubble';

/** What the materials of a build do when they break. */
export interface BreakRules {
  damageOf(material: number): VoxelDamageInfo | null;
  /** Whether some material leaves this one as its rubble. */
  isRubble(material: number): boolean;
}

export function breakRules(materials: ReadonlyMap<number, VoxelMaterialInfo>): BreakRules {
  const rubble = new Set([...materials.values()].flatMap((m) => m.damage?.rubble?.material ?? []));
  return { damageOf: (material) => materials.get(material)?.damage ?? null, isRubble: (material) => rubble.has(material) };
}

/** What is wrong with a hit (null: nothing). */
export function hitProblem(hit: VoxelHit): string | null {
  const share = (v: unknown): boolean => v === undefined || (typeof v === 'number' && v >= 0 && v <= 1);
  if (typeof hit !== 'object' || hit === null || typeof hit.amount !== 'number' || !Number.isFinite(hit.amount) || hit.amount <= 0) return 'a hit is { amount, falloff?, rubble? }: how much integrity it takes, more than 0 (15 breaks a whole cell)';
  if (!share(hit.falloff)) return 'a hit\'s falloff is 0 (as strong at the rim) to 1 (nothing left there)';
  return hit.rubble === undefined || typeof hit.rubble === 'boolean' ? null : 'a hit\'s rubble is true or false';
}

/** Why a hit cannot be made anywhere (null: it can), where the world itself is another machine's to change. */
export function hitRefused(region: unknown, hit: unknown): VoxelRefused | null {
  const message = regionCells(region as VoxelRegion) === null ? REGION_IS : hitProblem(hit as VoxelHit);
  return message === null ? null : refused('invalid', message);
}

/** What a hit takes from a cell by its middle (world metres): the whole amount, but in a ball, where it falls to its rim. */
export function lossOf(region: VoxelRegion, hit: VoxelHit): (x: number, y: number, z: number) => number {
  if (!('center' in region) || !(region.radius > 0)) return () => hit.amount;
  const [cx, cy, cz] = region.center;
  const falloff = hit.falloff ?? 1;
  return (x, y, z) => hit.amount * (1 - falloff * Math.min(1, Math.hypot(x - cx, y - cy, z - cz) / region.radius));
}

/** A grid near a hit and the cells of it (x, y, z flat) the hit reaches (none: its rubble may fall there). */
export interface HitTarget {
  readonly grid: HitGrid;
  readonly cells: readonly number[];
}

/** What a hit leaves. */
export interface HitOutcome {
  /** The built cells it changed (those that broke: air), a grid each, and apart from them the cells its rubble lies in. */
  readonly built: readonly GridWrites[];
  readonly rubble: readonly GridWrites[];
  /** Built cells that lost integrity and stand, and those that broke. */
  readonly damaged: number;
  readonly broken: number;
}

interface Broken {
  readonly on: GridAfter;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly material: number;
  /** What falls of it, in grains (fifteenths of a cell). */
  readonly grains: number;
}

/** Works out a hit: `loss` from a cell by its middle in world metres, `rubble`: whether what breaks falls. */
export function hitCells(targets: readonly HitTarget[], loss: (x: number, y: number, z: number) => number, rules: BreakRules, rubble: boolean): HitOutcome {
  const grids = targets.map((t) => new GridAfter(t.grid));
  const broken: Broken[] = [];
  let damaged = 0;
  const lower = (on: GridAfter, x: number, y: number, z: number, value: number, to: number): void => {
    if (!on.changed(x, y, z)) damaged += 1;
    on.set(x, y, z, recordValue(valueMaterial(value), valueRole(value), to, valueWetness(value)));
  };
  targets.forEach(({ grid, cells }, i) => {
    const on = grids[i]!;
    for (let k = 0; k < cells.length; k += 3) {
      const [x, y, z] = [cells[k]!, cells[k + 1]!, cells[k + 2]!];
      const v = on.at(x, y, z);
      if (!isBuilt(v)) continue;
      const w = grid.toWorld(x + 0.5, y + 0.5, z + 0.5);
      const lost = Math.round(loss(w[0] * VOXEL_SIZE_M, w[1] * VOXEL_SIZE_M, w[2] * VOXEL_SIZE_M));
      if (lost <= 0) continue;
      const left = valueShape(v) - lost;
      if (left > 0) lower(on, x, y, z, v, left);
      else {
        on.set(x, y, z, 0);
        const material = valueMaterial(v);
        broken.push({ on, x, y, z, material: rules.damageOf(material)?.rubble?.material ?? 0, grains: (rules.damageOf(material)?.rubble?.share ?? 0) * SHAPE_FULL });
      }
    }
  });
  for (const { on, x, y, z } of broken) {
    for (let dx = -1; dx <= 1; dx += 1) for (let dy = -1; dy <= 1; dy += 1) for (let dz = -1; dz <= 1; dz += 1) {
      const v = on.at(x + dx, y + dy, z + dz);
      if (!isBuilt(v)) continue;
      const worn = rules.damageOf(valueMaterial(v))?.looks.at(-1)?.from ?? SHAPE_FULL;
      if (valueShape(v) > worn) lower(on, x + dx, y + dy, z + dz, v, worn);
    }
  }
  if (rubble) fallen(grids, broken, rules);
  const written = (fell: boolean): GridWrites[] => grids.map((g) => g.writes(fell)).filter((w) => w.values.length > 0);
  return { built: written(false), rubble: written(true), damaged, broken: broken.length };
}

const isBuilt = (v: number): boolean => v > 0 && isIntegrityRole(valueRole(v)) && valueShape(v) > 0;

/** What broke falls, and the rubble that lay on it. */
function fallen(grids: readonly GridAfter[], broken: readonly Broken[], rules: BreakRules): void {
  const loose: Broken[] = [];
  for (const { on, x, y, z } of broken) for (let up = y + 1; ; up += 1) {
    const v = on.at(x, up, z);
    if (v <= 0 || !isFillRole(valueRole(v)) || !rules.isRubble(valueMaterial(v))) break;
    on.set(x, up, z, 0);
    loose.push({ on, x, y: up, z, material: valueMaterial(v), grains: valueShape(v) });
  }
  const fall = new RubbleFall(grids);
  // From below: what lies there first bears the rest.
  let part = 0;
  const lying = new Set(loose);
  for (const b of [...broken, ...loose].filter((c) => c.material !== 0).sort((a, c) => a.y - c.y)) {
    const grains = Math.floor(part + b.grains);
    part += b.grains - grains;
    fall.drop(b.on, b.x, b.y, b.z, b.material, grains, !lying.has(b));
  }
  fall.settle();
}

/** The box of world metres that holds the cells written in grids (the region they are waited for by). */
function boxOf(writes: readonly GridWrites[], grids: readonly HitGrid[]): VoxelRegion {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const w of writes) {
    const g = grids.find((h) => h.id === w.grid)!;
    for (let i = 0; i < w.cells.length; i += 3) g.toWorld(w.cells[i]! + 0.5, w.cells[i + 1]! + 0.5, w.cells[i + 2]! + 0.5).forEach((v, a) => {
      min[a] = Math.min(min[a]!, v * VOXEL_SIZE_M);
      max[a] = Math.max(max[a]!, v * VOXEL_SIZE_M);
    });
  }
  return { min, max };
}

// ---- As it travels ---------------------------------------------------------------------

/**
 * Cells of a grid that take one value, as numbers: the grid, the value, the
 * box's low corner and its cells along y and z, then each cell's place in the
 * box (y first, then z, then x) as its distance from the one before.
 */
export type ToldCells = readonly number[];

/** What a hit left, told to other machines: in two parts, for what breaks high up may lie where a machine has not loaded the world yet. */
export interface ToldHit {
  readonly region: VoxelRegion;
  readonly cells: readonly ToldCells[];
}

export function tellHit(hit: HitOutcome, grids: readonly HitGrid[]): ToldHit[] {
  return [hit.built, hit.rubble].filter((w) => w.length > 0).map((writes) => ({ region: boxOf(writes, grids), cells: writes.flatMap(toldCells) }));
}

function toldCells(w: GridWrites): ToldCells[] {
  const byValue = new Map<number, number[]>();
  w.values.forEach((v, i) => {
    const list = byValue.get(v);
    if (list === undefined) byValue.set(v, [i]);
    else list.push(i);
  });
  return [...byValue].map(([value, list]) => {
    const along = (a: number): number[] => list.map((i) => w.cells[3 * i + a]!);
    const low = [0, 1, 2].map((a) => along(a).reduce((m, v) => Math.min(m, v)));
    const [ny, nz] = [1, 2].map((a) => along(a).reduce((m, v) => Math.max(m, v)) - low[a]! + 1) as [number, number];
    const places = list.map((i) => ((w.cells[3 * i]! - low[0]!) * nz + (w.cells[3 * i + 2]! - low[2]!)) * ny + (w.cells[3 * i + 1]! - low[1]!)).sort((a, b) => a - b);
    return [w.grid, value, ...low, ny, nz, ...places.map((p, i) => p - (places[i - 1] ?? 0))];
  });
}

/** The told cells of a grid each (null: that is not what they are; they come from another machine). */
export function heardCells(told: unknown): GridWrites[] | null {
  if (!Array.isArray(told)) return null;
  const byGrid = new Map<number, { cells: number[]; values: number[] }>();
  for (const t of told as unknown[]) {
    if (!Array.isArray(t) || t.length < 8 || !t.every((v) => Number.isSafeInteger(v))) return null;
    const [grid, value, x0, y0, z0, ny, nz, ...steps] = t as number[];
    if (grid! < 0 || ny! < 1 || nz! < 1) return null;
    try {
      checkRecordValue(value!);
    } catch {
      return null;
    }
    let to = byGrid.get(grid!);
    if (to === undefined) byGrid.set(grid!, (to = { cells: [], values: [] }));
    let place = 0;
    for (const step of steps) {
      if (step < 0) return null;
      place += step;
      const row = Math.floor(place / ny!);
      to.cells.push(x0! + Math.floor(row / nz!), y0! + (place % ny!), z0! + (row % nz!));
      to.values.push(value!);
    }
  }
  const out = [...byGrid].map(([grid, w]) => ({ grid, cells: Int32Array.from(w.cells), values: Uint32Array.from(w.values) }));
  return out.every((w) => w.values.every((_, i) => cellInWorld(w.cells[3 * i]!, w.cells[3 * i + 1]!, w.cells[3 * i + 2]!))) ? out : null;
}
