/**
 * The bench water (the water cameras of light-shots and the wading screen): on the 8 km world, written through the
 * commands a designer's tools send, before Play, and taken out after by the project's undo, a step at a time newest
 * first, so the world's files end as they were.
 *
 * - **The lake**: a bowl dug into the flat ground east of the town (three overlapping balls, one dig stroke, 3 m deep
 *   in its middle, shelving to its rim) and a water body seeded in it at half a metre under the rim, in the worlds'
 *   own water material (voxel id 5, the record the bench gives staging's project).
 * - **The river**: a river spline over the flat ground south of the lake, curving, its liquid written down its bed.
 * - **The fall**: a river spline laid down the steep face of the slope east of the town (about 0.8 m a metre), so its
 *   liquid steps down the slope.
 * - **The lava**: a liquid material made from the lava preset (glowing orange), filled by
 *   one flood stroke into a trench dug beside the reference house's north wall.
 * - **The sea**: the world's sea (`voxelWorld.sea`) set on its object at `BENCH_SEA`'s level in the bench's water,
 *   where a valley meets the world's west edge with its floor under the level; the sea cameras frame that place. The
 *   backend floods its mask from the world's edge and every reader composes its cells (none is written).
 *
 * A run cut midway (its undo never ran) leaves these in the world; the next run takes them out first
 * ({@link takeOutBenchWater}) and builds on the world as generated, never on what the cut run left.
 *
 * Engine-owned test data for pictures, not a product feature.
 */
import { fluidPreset, liquidPresetMaterial } from '@thirdlight/project-model';
import { applyEdit, canonicalEditCommand, chunkGrid, createDenseChunk, createWorldStore, valueMaterial, valueRole, valueShape, valueWetness, VOXEL_ROLE, VOXEL_SIZE_M, type DenseChunk, type VoxelEditCommand, type VoxelRecord } from '@thirdlight/voxel';
import { FAR_WORLD_GRID, farWorldChunks } from './far-world';
import { MAT } from './world-kit';

/** The worlds' water: its material record is the bench's (textures-cli.ts `--water`), never placed or taken out here. */
export const BENCH_WATER_ID = MAT.water;

/**
 * The bench's lava: the engine's lava preset (its block, its colour and its glow: thick, rough, no bend, barely a
 * ripple, slow, orange under the default tone curve) on a liquid with a voxel id the world does not use.
 */
export const BENCH_LAVA_MATERIAL = Object.freeze(liquidPresetMaterial(fluidPreset('lava')!, 'bench-lava-liquid', 4012, 'Bench lava (liquid)') as { materialId: string; name: string; voxel: { id: number; use: 'liquid' } });

/** The lake (metres): the dig's ball centres and radius, the body's seed (its object's place) and level. */
export const WATER_LAKE = Object.freeze({
  // 11 m apart, so the three bowls run into one another under the level (6.6 m across each there).
  dabs: Object.freeze([[164, 7, 0], [175, 7, 2], [186, 7, -1]] as const),
  radius: 10,
  seed: Object.freeze([175, -2, 1] as const),
  level: -0.5,
  reach: 48,
});

/** A spline laid by the bench: its object's place and its points relative to it (metres), its width. */
interface BenchSpline {
  readonly name: string;
  readonly at: readonly [number, number, number];
  readonly points: ReadonlyArray<readonly [number, number, number]>;
  readonly width: number;
}

/** The river over the flat ground south of the lake (the ground's top is at 0 there). */
export const WATER_RIVER: BenchSpline = Object.freeze({ name: 'Bench river', at: Object.freeze([150, 0, -110] as const), points: Object.freeze([[-10, 0, -10], [15, 0, 20], [10, 0, 50], [35, 0, 75]] as const), width: 4 });

/** The fall: down the slope's steep face at z = −40 (the points on its surface, read from the world). */
export const WATER_FALL: BenchSpline = Object.freeze({ name: 'Bench fall', at: Object.freeze([840, 170, -40] as const), points: Object.freeze([[60, 49, 0], [30, 24, 0], [0, 0, 0], [-30, -21, 0], [-60, -41, 0]] as const), width: 3 });

/** The lava trench beside the reference house's north wall: a box dug (centre and half extents, metres) and its fill. */
export const WATER_LAVA = Object.freeze({
  centre: Object.freeze([61, -1, -8] as const),
  half: Object.freeze([4, 1, 1.5] as const),
  seed: Object.freeze([61, -1.5, -8] as const),
  level: -0.5,
  reach: 8,
});

/**
 * The lava picture's lamp: a point lamp 2.5 m up in the yard between the trench and the camera, about 5 m from the
 * lava and 6 m from the house wall north of it, so at night (no liquid glows until the fluid shader) the trench, its
 * lava and the wall are lit and in the frame. Placed with the street lamps (the night preset sets every point lamp's
 * strength) only when the lava camera is named, and deleted with them after.
 */
export const LAVA_LAMP = Object.freeze({ name: 'Bench lava lamp', position: Object.freeze([56, 2.5, -10] as const) });

/** Where the sea stands: the world's west edge, where a valley floor runs out of the world 15–22 m up (z 2,660 … 2,780 m). */
export const BENCH_SEA = Object.freeze({ level: 24, edge: 'west', bay: Object.freeze({ x: -4096, z0: 2660, z1: 2780 }) });

/** Where the wading screen's walker stands: the lake's west shallows, about 0.6 m deep. */
export const WADER_AT = Object.freeze([157.5, 0.5, 0] as const);

const cells = (m: number): number => Math.round(m / VOXEL_SIZE_M);
const cell = (m: number): number => Math.floor(m / VOXEL_SIZE_M);

/** The lake's bowl as one dig stroke: its balls, hard-rimmed (a brush's size is its half extents). */
export function lakeBowlStroke(): Record<string, unknown> {
  const r = cells(WATER_LAKE.radius);
  return { v: 3, grid: 0, kind: 'brush', shape: 'sphere', size: [r, r, r], points: WATER_LAKE.dabs.flatMap((p) => p.map(cells)), mode: 'dig', smooth: false };
}

/** The lava trench as one dig stroke: a box. */
export function lavaTrenchStroke(): Record<string, unknown> {
  return { v: 3, grid: 0, kind: 'brush', shape: 'box', size: WATER_LAVA.half.map(cells), points: WATER_LAVA.centre.map(cells), mode: 'dig', smooth: false };
}

/** The lava's fill as one flood stroke of the bench's lava. */
export function lavaFloodStroke(): Record<string, unknown> {
  return { v: 3, grid: 0, kind: 'flood', seed: WATER_LAVA.seed.map(cell), level: cells(WATER_LAVA.level), value: { material: BENCH_LAVA_MATERIAL.voxel.id, role: VOXEL_ROLE.liquid }, reach: cells(WATER_LAVA.reach) };
}

/** `createEntity`'s args for the lake's body. */
export function lakeBodyEntity(world: string): Record<string, unknown> {
  return { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Bench lake', transform: { position: [...WATER_LAKE.seed] }, components: { waterBody: { world, level: WATER_LAKE.level, material: BENCH_WATER_ID, reach: WATER_LAKE.reach } } };
}

/** `createEntity`'s args for a river spline. */
export function riverEntity(s: BenchSpline): Record<string, unknown> {
  return { sceneId: 'scene-main', parentId: null, kind: 'group', name: s.name, transform: { position: [...s.at] }, components: { spline: { points: s.points.map((p) => ({ at: [...p] })), width: s.width, voxels: { kind: 'river', material: BENCH_WATER_ID } } } };
}

/** What the bench water calls on the backend: a command (throws when refused) and a raw call (the answer as it is). */
export interface BenchWaterApi {
  command(op: string, args: Record<string, unknown>): Promise<unknown>;
  /** A voxel stroke, a command or an undo, sent with the project's revision where it needs one: the JSON answered. */
  raw(op: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** Reads the world's far cache (its route), so the backend builds what the undo left before it is stopped. */
  settleFar?(): Promise<unknown>;
  /** A query (`op`, `projectId` and `args` alone: a query takes no revision or request id): the JSON answered. */
  query(op: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

/** The bench water's parts: the wading screen needs the lake alone. */
export type BenchWaterPart = 'lake' | 'river' | 'fall' | 'lava' | 'sea';
export const BENCH_WATER_PARTS: readonly BenchWaterPart[] = Object.freeze(['lake', 'river', 'fall', 'lava', 'sea']);

/** Objects a page of the bench water's object query reads. */
const SEA_QUERY_PAGE = 500;

/** `setComponent`'s args for the world's object with the bench's sea set on its `voxelWorld` (the rest as it is). */
async function seaComponent(b: BenchWaterApi, world: string): Promise<Record<string, unknown>> {
  const { worldObject } = await benchObjects(b, world);
  if (worldObject === null) throw new Error(`the bench sea: no object brings voxel world ${world}`);
  return { entityId: worldObject.id, component: 'voxelWorld', value: { ...worldObject.voxelWorld, sea: { level: BENCH_SEA.level, material: BENCH_WATER_ID } } };
}

/** The bench water's objects by name: what a take-out deletes. */
const BENCH_WATER_OBJECTS: readonly string[] = Object.freeze(['Bench lake', WATER_RIVER.name, WATER_FALL.name]);

/** Cells set back to one value (x y z flat, cells), as a `set` stroke carries them. */
export interface GroundPatch {
  readonly voxel: { readonly material: number; readonly role: number; readonly shape: number; readonly wetness: number };
  readonly cells: number[];
}

/** A brush stroke's cell box (inclusive), from its points and half extents. */
function strokeBox(stroke: Record<string, unknown>): { lo: number[]; hi: number[] } {
  const p = stroke['points'] as number[];
  const size = stroke['size'] as number[];
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) for (let a = 0; a < 3; a++) {
    lo[a] = Math.min(lo[a]!, p[i + a]! - size[a]! - 1);
    hi[a] = Math.max(hi[a]!, p[i + a]! + size[a]! + 1);
  }
  return { lo, hi };
}

/**
 * The ground the bench's digs take (the lake's bowl, the lava trench) as the 8 km world's generator writes it
 * (far-world.ts, the one generator behind its region files): every cell a dig empties, grouped by its generated
 * value. Setting them back puts the world's cells there as generated, whatever a cut run left (the dug air, the lake's
 * water, the lava).
 */
export function benchWaterGround(parts: readonly BenchWaterPart[] = BENCH_WATER_PARTS): GroundPatch[] {
  const key = parts.join(',');
  let held = groundHeld.get(key);
  if (held === undefined) groundHeld.set(key, (held = generatedGround(parts)));
  return held;
}

/** The ground patches made once a process (the generator takes seconds over the bowl's chunks). */
const groundHeld = new Map<string, GroundPatch[]>();

function generatedGround(parts: readonly BenchWaterPart[]): GroundPatch[] {
  const strokes = [...(parts.includes('lake') ? [lakeBowlStroke()] : []), ...(parts.includes('lava') ? [lavaTrenchStroke()] : [])];
  if (strokes.length === 0) return [];
  const grid = FAR_WORLD_GRID;
  const boxes = strokes.map(strokeBox);
  const chunks: Array<[number, number, number]> = [];
  const seen = new Set<string>();
  for (const { lo, hi } of boxes) {
    for (let cx = lo[0]! >> grid.shift; cx <= hi[0]! >> grid.shift; cx++) for (let cy = lo[1]! >> grid.shift; cy <= hi[1]! >> grid.shift; cy++) for (let cz = lo[2]! >> grid.shift; cz <= hi[2]! >> grid.shift; cz++) {
      const k = `${cx},${cy},${cz}`;
      if (!seen.has(k)) chunks.push([cx, cy, cz]);
      seen.add(k);
    }
  }
  const generated = createWorldStore(chunkGrid(grid.edge));
  const dug = createWorldStore(chunkGrid(grid.edge));
  for (const [k, cells] of farWorldChunks(chunks)) {
    const [cx, cy, cz] = k.split(',').map(Number) as [number, number, number];
    const dense: DenseChunk = typeof cells === 'number' ? uniformChunk(cells) : cells;
    generated.importChunk(cx, cy, cz, dense);
    dug.importChunk(cx, cy, cz, dense);
  }
  for (const stroke of strokes) applyEdit({ store: () => dug }, canonicalEditCommand(stroke as never) as VoxelEditCommand);
  const byValue = new Map<string, GroundPatch>();
  const a: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  const d: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  const done = new Set<string>();
  for (const { lo, hi } of boxes) {
    for (let x = lo[0]!; x <= hi[0]!; x++) for (let y = lo[1]!; y <= hi[1]!; y++) for (let z = lo[2]!; z <= hi[2]!; z++) {
      generated.voxelAt(x, y, z, a);
      dug.voxelAt(x, y, z, d);
      if (a.material === d.material && a.role === d.role && a.shape === d.shape && a.wetness === d.wetness) continue;
      const at = `${x},${y},${z}`;
      if (done.has(at)) continue;
      done.add(at);
      const key = `${a.material},${a.role},${a.shape},${a.wetness}`;
      let patch = byValue.get(key);
      if (patch === undefined) byValue.set(key, (patch = { voxel: { material: a.material, role: a.role, shape: a.shape, wetness: a.wetness }, cells: [] }));
      patch.cells.push(x, y, z);
    }
  }
  return [...byValue.values()];
}

/** A chunk of one value. */
function uniformChunk(v: number): DenseChunk {
  const c = createDenseChunk(FAR_WORLD_GRID);
  c.material.fill(valueMaterial(v));
  c.role.fill(valueRole(v));
  c.shape.fill(valueShape(v));
  c.wetness.fill(valueWetness(v));
  return c;
}

/** The world's object (the one bringing voxel world `world`) and its `voxelWorld` component, a page of objects at a time. */
async function benchObjects(b: BenchWaterApi, world: string): Promise<{ worldObject: { id: string; voxelWorld: Record<string, unknown> } | null; benchIds: string[] }> {
  let worldObject: { id: string; voxelWorld: Record<string, unknown> } | null = null;
  const benchIds: string[] = [];
  // The query filters by no voxel component: every object is read a page at a time.
  for (let offset = 0; ; offset += SEA_QUERY_PAGE) {
    const q = await b.query('queryEntities', { limit: SEA_QUERY_PAGE, offset });
    const rows = (q['entities'] ?? []) as Array<{ id: string; name?: string; components?: Record<string, unknown> }>;
    for (const e of rows) {
      const v = e.components?.['voxelWorld'] as Record<string, unknown> | undefined;
      if (v?.['world'] === world && worldObject === null) worldObject = { id: e.id, voxelWorld: v };
      if (e.name !== undefined && BENCH_WATER_OBJECTS.includes(e.name)) benchIds.push(e.id);
    }
    if (rows.length < SEA_QUERY_PAGE || offset + rows.length >= Number(q['total'] ?? 0)) break;
  }
  return { worldObject, benchIds };
}

/**
 * Takes out whatever of the bench water is in `world` (a cut run's leftovers; nothing when the world is as generated):
 * its objects (the lake's body, the river, the fall) deleted, the bench's sea taken off the world's object, the ground
 * of the lake's bowl and the lava trench set back to the generated world's cells (a `set` stroke a value, each
 * refused `no_change` where nothing is left), then the bench lava's material deleted. Every step is a command; the far
 * cache is read once after, so the backend builds what changed. Returns what it took out.
 */
export async function takeOutBenchWater(b: BenchWaterApi, world: string, log: (s: string) => void = console.log): Promise<{ readonly objects: number; readonly sea: boolean; readonly cells: number; readonly lava: boolean }> {
  const { worldObject, benchIds } = await benchObjects(b, world);
  for (const id of benchIds) await b.command('deleteEntity', { entityId: id });
  const sea = worldObject?.voxelWorld['sea'] as { level?: number; material?: number } | undefined;
  const benchSea = sea !== undefined && sea.level === BENCH_SEA.level && sea.material === BENCH_WATER_ID;
  if (benchSea) {
    const { sea: _bench, ...rest } = worldObject!.voxelWorld;
    await b.command('setComponent', { entityId: worldObject!.id, component: 'voxelWorld', value: rest });
  }
  let cells = 0;
  for (const patch of benchWaterGround()) {
    const r = await b.raw('editVoxels', { world, command: { v: 3, grid: 0, kind: 'set', cells: patch.cells, voxel: patch.voxel } });
    const code = (r['error'] as { code?: string } | undefined)?.code;
    if (r['ok'] !== true && code !== 'no_change') throw new Error(`the bench water's ground: ${JSON.stringify(r).slice(0, 400)}`);
    if (r['ok'] === true) cells += Number(r['cells'] ?? patch.cells.length / 3);
  }
  const lava = await b.raw('deleteMaterial', { materialId: BENCH_LAVA_MATERIAL.materialId });
  const took = { objects: benchIds.length, sea: benchSea, cells, lava: lava['ok'] === true };
  if (took.objects > 0 || took.sea || took.cells > 0 || took.lava) {
    log(`bench water: a run before this one left ${JSON.stringify(took)}: taken out`);
    await b.settleFar?.().catch((e: unknown) => log(`bench water: the far cache was not read after the take-out: ${String(e)}`));
  }
  return took;
}

/**
 * Places the bench water's `parts` in `world`; returns what was written and the undo. What a cut run left is taken
 * out first ({@link takeOutBenchWater}), so every step is written here and the undo takes all of them out.
 */
export async function placeBenchWater(b: BenchWaterApi, world: string, parts: readonly BenchWaterPart[] = BENCH_WATER_PARTS, log: (s: string) => void = console.log): Promise<{ readonly facts: Record<string, unknown>; undo(): Promise<void> }> {
  await takeOutBenchWater(b, world, log);
  const lava = parts.includes('lava');
  if (lava) await b.command('setMaterial', { material: BENCH_LAVA_MATERIAL });
  const steps: Array<[string, string, Record<string, unknown>]> = [];
  if (parts.includes('lake')) steps.push(['lake bowl', 'editVoxels', { world, command: lakeBowlStroke() }], ['lake body', 'createEntity', lakeBodyEntity(world)]);
  if (parts.includes('river')) steps.push(['river', 'createEntity', riverEntity(WATER_RIVER)]);
  if (parts.includes('fall')) steps.push(['fall', 'createEntity', riverEntity(WATER_FALL)]);
  if (lava) steps.push(['lava trench', 'editVoxels', { world, command: lavaTrenchStroke() }], ['lava fill', 'editVoxels', { world, command: lavaFloodStroke() }]);
  if (parts.includes('sea')) steps.push(['sea', 'setComponent', await seaComponent(b, world)]);
  let written = 0;
  const facts: Record<string, unknown> = { water: BENCH_WATER_ID, ...(lava ? { lava: BENCH_LAVA_MATERIAL.voxel } : {}), lake: WATER_LAKE, river: WATER_RIVER, fall: WATER_FALL, lavaTrench: WATER_LAVA, sea: { ...BENCH_SEA, placed: parts.includes('sea') } };
  for (const [name, op, args] of steps) {
    const r = await b.raw(op, args);
    const code = (r['error'] as { code?: string } | undefined)?.code;
    if (r['ok'] !== true) {
      // What this call wrote is taken out again before it says why it stopped.
      for (let k = 0; k < written; k++) await b.raw('undo', {});
      throw new Error(`the bench water's ${name}${code === 'no_change' ? ' is there after the take-out' : ''}: ${JSON.stringify(r).slice(0, 400)}`);
    }
    written++;
    facts[`${name} written`] = { cells: r['cells'] ?? null, parts: r['parts'] ?? null, createdId: r['createdId'] ?? null, voxels: (r['voxels'] ?? null) as unknown };
    log(`bench water: ${name} written`);
  }
  return {
    facts,
    undo: async () => {
      // The steps written here are the project's newest (the bench water is placed last and taken out first).
      for (let k = 0; k < written; k++) {
        const r = await b.raw('undo', {});
        if (r['ok'] !== true) {
          log(`bench water: NOT TAKEN OUT: undo ${k + 1} of ${written} answered ${JSON.stringify(r).slice(0, 300)}; the rest is still in ${world}`);
          break;
        }
        log(`bench water: undo ${k + 1} of ${written}`);
      }
      if (lava) await b.command('deleteMaterial', { materialId: BENCH_LAVA_MATERIAL.materialId }).catch((e: unknown) => log(`bench water: the lava material was not deleted: ${String(e)}`));
      await b.settleFar?.().catch((e: unknown) => log(`bench water: the far cache was not read after the undo: ${String(e)}`));
    },
  };
}
