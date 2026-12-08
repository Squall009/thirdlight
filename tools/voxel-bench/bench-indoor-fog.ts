/**
 * The bench's indoor fog (the `fog-indoor` cameras of light-shots): a generated house standing on an empty lot west
 * of the room camera's house, its rooms filled with a warm smoke painted into the house's own grid, and a pale mist
 * lying round it in the world grid — two gases of different colours, so a picture shows which grid's gas the density
 * window draws where (the house's inside its box, the world's outside). Written through the commands a designer's
 * tools send: the smoke's material (`setMaterial`), the house (`createEntity` with a `voxelStructure`), the smoke
 * (one `editVoxels` gas stroke naming the house's grid) and the mist (`fogBody` objects round the house, each middle
 * outside its box, so world gas). Taken out by
 * the project's undo, a step each (the smoke's material too), so the world's files are what they were.
 *
 * Engine-owned test data for pictures, not a product feature.
 */
import { latticeAt, VOXEL_ROLE, WORLD_GRID_ID, type CellBox } from '@thirdlight/voxel';
import { BENCH_FOG_MATERIAL } from './bench-fog';
import { BENCH_INDOOR_FOG } from './lighting-cameras';

/** The house's smoke: a gas with a voxel id the world and the other bench data do not use, warm orange. */
export const BENCH_SMOKE_MATERIAL = Object.freeze({ materialId: 'bench-smoke', name: 'Bench smoke', shader: 'standard', params: {}, textures: {}, voxel: { id: 4014, use: 'gas', gas: { color: '#e0843a' } } });

/** The house's definition: one storey on its footprint, a gable roof, a window and a door in its south wall (edge 0). */
export function indoorHouse(world: string): Record<string, unknown> {
  const [w, d] = BENCH_INDOOR_FOG.footprint;
  return {
    world,
    footprint: [{ id: 'main', points: [[1, 1], [w + 1, 1], [w + 1, d + 1], [1, d + 1]] }],
    storeys: 1,
    storeyHeight: 6,
    foundationDepth: 2,
    roof: { shape: 'gable', overhang: 1, axis: 'x' },
    materials: { wall: 15, floor: 10, roof: 13, foundation: 10, stair: 10 },
    openings: [BENCH_INDOOR_FOG.window, BENCH_INDOOR_FOG.door].map((o) => ({ ...o, polygon: 'main', edge: 0, storey: 0 })),
    stairs: [],
  };
}

/** The smoke as one gas stroke in the house's grid: a box filling the rooms (the stroke fills open cells only). */
export function indoorSmokeStroke(grid: number): Record<string, unknown> {
  const [w, d] = BENCH_INDOOR_FOG.footprint;
  const h = BENCH_INDOOR_FOG.smokeRows;
  return { v: 3, grid, kind: 'brush', shape: 'box', size: [w / 2 - 1, h / 2, d / 2 - 1], points: [1 + w / 2, 0.5 + h / 2, 1 + d / 2], mode: 'gas', voxel: { material: BENCH_SMOKE_MATERIAL.voxel.id, role: VOXEL_ROLE.gas, wetness: 0 }, density: BENCH_INDOOR_FOG.smokeDensity, smooth: false };
}

/** What the bench's backend calls answer: a raw call (the answer as it is) and the world's route. */
export interface BenchIndoorFogApi {
  raw(op: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** The world's route (`GET voxels/<world>`): its structure grids with their places. */
  route(world: string): Promise<Record<string, unknown>>;
  settleFar?(): Promise<unknown>;
}

/**
 * Places the house, its smoke and the mist round it in `world` (the bench mist's material set by the bench fog,
 * placed before this); returns what was written and the undo. Placed after the bench fog and taken out before it:
 * its steps are then the project's newest when it is taken out.
 */
export async function placeBenchIndoorFog(b: BenchIndoorFogApi, world: string, log: (s: string) => void = console.log): Promise<{ readonly facts: Record<string, unknown>; undo(): Promise<void> }> {
  const F = BENCH_INDOOR_FOG;
  // The smoke's material is the first of this call's steps on the project's undo line, so the undo takes it out too
  // (a deleteMaterial would be a step of its own, above the bench fog's strokes). Answered `no_change` (a run that did
  // not finish left it), it is no step and is left as found.
  const set = await b.raw('setMaterial', { material: BENCH_SMOKE_MATERIAL });
  const setCode = (set['error'] as { code?: string } | undefined)?.code;
  if (set['ok'] !== true && setCode !== 'no_change') throw new Error(`the smoke's material: ${JSON.stringify(set).slice(0, 400)}`);
  let steps = set['ok'] === true ? 1 : 0;
  const facts: Record<string, unknown> = { smoke: BENCH_SMOKE_MATERIAL.voxel, mist: BENCH_FOG_MATERIAL.voxel, house: F };
  const undo = async (): Promise<void> => {
    for (let k = 0; k < steps; k++) {
      const r = await b.raw('undo', {});
      if (r['ok'] !== true) {
        log(`bench indoor fog: NOT TAKEN OUT: undo ${k + 1} of ${steps} refused (${JSON.stringify(r).slice(0, 300)})`);
        break;
      }
      log(`bench indoor fog: undo ${k + 1} of ${steps} (${String((r['change'] as { type?: string } | undefined)?.type ?? (r['voxels'] !== undefined ? 'voxels' : '?'))})`);
    }
    await b.settleFar?.().catch((e: unknown) => log(`bench indoor fog: the far cache was not read after the undo: ${String(e)}`));
  };
  try {
    const made = await b.raw('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: F.name, transform: { position: [...F.position] }, components: { voxelStructure: indoorHouse(world) } });
    if (made['ok'] !== true) throw new Error(`the house: ${JSON.stringify(made).slice(0, 400)}`);
    steps++;
    const grids = (await b.route(world))['grids'] as Array<{ id: number; place?: { position: number[]; yawRad: number; box?: unknown } }> | undefined;
    const g = grids?.find((x) => x.place !== undefined && Math.abs(x.place.position[0]! - F.position[0]) < 1e-6 && Math.abs(x.place.position[2]! - F.position[2]) < 1e-6);
    if (g === undefined) throw new Error(`the house's grid is not in the route (${JSON.stringify(grids).slice(0, 300)})`);
    facts['grid'] = { id: g.id, place: g.place };
    log(`bench indoor fog: house placed, grid ${g.id}, box ${JSON.stringify(g.place?.box)}`);
    const smoke = await b.raw('editVoxels', { world, command: indoorSmokeStroke(g.id) });
    if (smoke['ok'] !== true) throw new Error(`the smoke: ${JSON.stringify(smoke).slice(0, 400)}`);
    steps++;
    facts['smokeStroke'] = { cells: smoke['cells'] ?? null, parts: smoke['parts'] ?? null };
    log(`bench indoor fog: smoke written, ${String(smoke['cells'] ?? '?')} cells`);
    // Each mist body's middle checked against the house's box by the lattice rule before it is placed: a middle in
    // the box would make it the house's fog, clipped to the box, not the world's mist round it.
    const lattice = new Map([[g.id, { place: { gridId: g.id, position: g.place!.position as [number, number, number], yawRad: g.place!.yawRad }, box: g.place!.box as CellBox }]]);
    for (const m of F.mists) {
      const middle: [number, number, number] = [m.position[0], m.position[1] + m.size[1] / 2, m.position[2]];
      if (latticeAt(lattice, middle) !== WORLD_GRID_ID) throw new Error(`the mist body ${m.name}'s middle ${JSON.stringify(middle)} is in the house's box`);
      const mist = await b.raw('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: m.name, transform: { position: [...m.position] }, components: { fogBody: { world, size: [...m.size], material: BENCH_FOG_MATERIAL.voxel.id, density: F.mist.density, fade: F.mist.fade, patchiness: 0, patchMetres: 8 } } });
      if (mist['ok'] !== true) throw new Error(`the mist ${m.name}: ${JSON.stringify(mist).slice(0, 400)}`);
      steps++;
    }
    log(`bench indoor fog: mist placed round the house, ${F.mists.length} bodies in the world grid`);
  } catch (err) {
    await undo();
    throw err;
  }
  return { facts, undo };
}
