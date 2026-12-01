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
 * - **The lava**: a liquid material in a glowing orange (its emissive colour; nothing draws the glow yet), filled by
 *   one flood stroke into a trench dug beside the reference house's north wall.
 * - **The sea**: the world's sea (`voxelWorld.sea`) set on its object at `BENCH_SEA`'s level in the bench's water,
 *   where a valley meets the world's west edge with its floor under the level; the sea cameras frame that place. The
 *   backend floods its mask from the world's edge and every reader composes its cells (none is written).
 *
 * Engine-owned test data for pictures, not a product feature.
 */
import { VOXEL_ROLE, VOXEL_SIZE_M } from '@thirdlight/voxel';
import { MAT } from './world-kit';

/** The worlds' water: its material record is the bench's (textures-cli.ts `--water`), never placed or taken out here. */
export const BENCH_WATER_ID = MAT.water;

/**
 * The bench's lava: a liquid with a voxel id the world does not use, orange with an emissive glow colour, and a fluid
 * block that makes it lava rather than orange water: thick (nothing seen through it past a few centimetres), rough,
 * no bend, barely a ripple, slow.
 */
export const BENCH_LAVA_MATERIAL = Object.freeze({
  materialId: 'bench-lava-liquid',
  name: 'Bench lava (liquid)',
  shader: 'standard',
  params: { color: '#ff6a1a', emissive: '#ff5a14', emissiveIntensity: 4 },
  textures: {},
  voxel: { id: 4012, use: 'liquid', fluid: { look: { deepColor: '#ff6a1a', shallowColor: '#ffb040', absorption: 40, scattering: 20, roughness: 0.7, refraction: 0, normalScale: 0.3 }, waves: { amplitude: 0.01 }, flow: { flowRate: 0.05 }, foam: { shoreWidth: 0 } } },
});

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

/** `setComponent`'s args for the world's object with the bench's sea set on its `voxelWorld` (the rest as it is). */
/** Objects a page of the bench sea's query reads. */
const SEA_QUERY_PAGE = 500;

async function seaComponent(b: BenchWaterApi, world: string): Promise<Record<string, unknown>> {
  // The query filters by no voxel component: every object is read a page at a time.
  for (let offset = 0; ; offset += SEA_QUERY_PAGE) {
    const q = await b.query('queryEntities', { limit: SEA_QUERY_PAGE, offset });
    const rows = (q['entities'] ?? []) as Array<{ id: string; components?: Record<string, unknown> }>;
    for (const e of rows) {
      const v = e.components?.['voxelWorld'] as Record<string, unknown> | undefined;
      if (v?.['world'] === world) return { entityId: e.id, component: 'voxelWorld', value: { ...v, sea: { level: BENCH_SEA.level, material: BENCH_WATER_ID } } };
    }
    if (rows.length < SEA_QUERY_PAGE || offset + rows.length >= Number(q['total'] ?? 0)) break;
  }
  throw new Error(`the bench sea: no object brings voxel world ${world}`);
}

/**
 * Places the bench water's `parts` in `world`; returns what was written and the undo. A step refused `no_change`
 * (a run that did not finish left it) is said and left; only the steps this call wrote are undone.
 */
export async function placeBenchWater(b: BenchWaterApi, world: string, parts: readonly BenchWaterPart[] = BENCH_WATER_PARTS, log: (s: string) => void = console.log): Promise<{ readonly facts: Record<string, unknown>; undo(): Promise<void> }> {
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
    if (r['ok'] === true) written++;
    else if (code !== 'no_change') throw new Error(`the bench water's ${name}: ${JSON.stringify(r).slice(0, 400)}`);
    const voxels = (r['voxels'] ?? null) as unknown;
    facts[`${name} written`] = r['ok'] === true ? { cells: r['cells'] ?? null, parts: r['parts'] ?? null, createdId: r['createdId'] ?? null, voxels } : 'there already (a run before this one left it)';
    log(`bench water: ${name} ${r['ok'] === true ? 'written' : 'there already'}`);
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
