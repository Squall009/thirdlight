/**
 * Voxel ground a character climbs and jumps over: a real runtime with a voxel
 * world (region files on disk, streamed and meshed by a worker thread, its
 * chunk bodies in Rapier) whose materials say what may be held. It climbs a
 * smooth rock face over its rounded foot and rounded top and all the way
 * round it, jumps up a building's wall to its edge, goes over a low wall, over
 * a smooth mound two cells high and onto a wide one; what no material says
 * stays a wall. A structure turned 30° on the ground is held where its
 * object is marked.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { VoxelWorldConnection, VoxelWorldPorts } from '@thirdlight/runtime';
import { boxChunks, BUILDING_GENERATOR, BUILDING_GENERATOR_VERSION, chunkGrid, createDenseChunk, createWorldStore, gridChunkExtent, GridFrame, parseStructureDefinition, VOXEL_ROLE, WorkerPool, type PaletteStore } from '@thirdlight/voxel';

import { RegionSet } from '../../../tools/voxel-bench/regions';
import { flatGround, putVoxel } from '../../../tools/voxel-bench/scenes';
import { MAT } from '../../../tools/voxel-bench/world-kit';
import { bundleWorker, DiskRegions, nodePoolWorker, REPO, TEST_WORLD_ID } from '../../../tools/voxel-bench/stream-node';
import { DT, MODULES_3D, SETTINGS } from '../3d/character-kit';
import { startHarness } from '../m22-worker/harness';
import { firstOf, movesOf, sceneOf, STAND_Y, T, type Any, type Pressed, type Step } from './kit';

const grid = chunkGrid(32);
let dir = '';
let workerFile = '';

/** A shed of 6 × 3 × 4 m, a structure of its own turned 30°: the middle of its front stands at z 14. */
const SHED = {
  footprint: [{ id: 'main', points: [[0, 0], [12, 0], [12, 8], [0, 8]] }],
  storeys: 1,
  storeyHeight: 5,
  foundationDepth: 0,
  roof: { shape: 'flat', overhang: 0, axis: 'x' },
  materials: { wall: MAT.brick, floor: MAT.brick, roof: MAT.brick, foundation: MAT.brick, stair: MAT.brick },
  openings: [],
  stairs: [],
  generator: BUILDING_GENERATOR_VERSION,
};
const SHED_TOP = 3;
const YAW = Math.PI / 6;
const FRONT = new GridFrame({ gridId: 1, position: [0, 0, 0], yawRad: YAW }).toWorld(3, 0, 4);
const SHED_AT = [-FRONT[0], 0, 14 - FRONT[2]] as const;
let shedFiles: string[] = [];

/** Writes a store's region files into a folder. */
function writeFiles(store: PaletteStore, folder: string, gridId: number): string[] {
  mkdirSync(folder, { recursive: true });
  return [...new RegionSet(store, 'stacked', 512, TEST_WORLD_ID, gridId).allFiles()].map(([file, bytes]) => {
    writeFileSync(join(folder, file), bytes);
    return file;
  });
}

/** Ground at 0 m and, in cells of 0.5 m: a rock 4.5 m high, a building 2.5 m high, a low wall, a mound and a wide one of 1 m, and a rock no material mark is on. */
beforeAll(async () => {
  const out = join(REPO, 'dist', 'voxel-bench');
  mkdirSync(out, { recursive: true });
  dir = mkdtempSync(join(out, 'parkour-'));
  workerFile = await bundleWorker('stream-worker-node', join(out, `parkour-worker-${process.pid}.mjs`));
  const s = createWorldStore(grid);
  flatGround(s, -48, 48, -48, 48, 3, 0);
  const fill = (x: readonly [number, number], z: readonly [number, number], h: number, m: number, role: number): void => {
    for (let i = x[0]; i < x[1]; i++) for (let k = z[0]; k < z[1]; k++) for (let y = 0; y < h; y++) putVoxel(s, i, y, k, m, role);
  };
  fill([-6, 6], [-16, -8], 9, MAT.rock, VOXEL_ROLE.terrain);
  fill([14, 26], [-16, -8], 5, MAT.stone, VOXEL_ROLE.wall);
  fill([-26, -14], [-9, -8], 2, MAT.stone, VOXEL_ROLE.wall);
  fill([-26, -14], [8, 10], 2, MAT.rock, VOXEL_ROLE.terrain);
  fill([-26, -14], [20, 26], 2, MAT.rock, VOXEL_ROLE.terrain);
  fill([14, 26], [8, 16], 5, MAT.brick, VOXEL_ROLE.wall);
  writeFiles(s, join(dir, 'world'), 0);
  const shed = createWorldStore(grid);
  const def = parseStructureDefinition(SHED);
  const chunk = createDenseChunk(grid);
  for (const c of boxChunks(grid, BUILDING_GENERATOR.box(def))) if (BUILDING_GENERATOR.chunk(def, grid, c.cx, c.cy, c.cz, chunk)) shed.importChunk(c.cx, c.cy, c.cz, chunk);
  shedFiles = writeFiles(shed, join(dir, 'shed'), 1);
}, 120_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(workerFile, { force: true });
});

const material = (id: number, use: string, climb?: Any): Any => ({ materialId: `mat-${id}`, name: `mat-${id}`, shader: 'standard', voxel: { id, use, ...(climb !== undefined ? { climb } : {}) } });
const MATERIALS = [material(MAT.grass, 'terrain'), material(MAT.rock, 'terrain', { walls: true }), material(MAT.stone, 'wall', {}), material(MAT.brick, 'wall')];

/** Plays `steps` steps of the script from when the character stands on the ground that has streamed in; `shed`: what the shed's object says of it. */
async function playGround(start: number[], script: (s: number) => Pressed, steps: number, shed: Any = {}): Promise<Step[]> {
  const scene = sceneOf({}, start, [{ id: 'shed-0001', components: { transform: T([...SHED_AT], [0, Math.sin(YAW / 2), 0, Math.cos(YAW / 2)]), voxelStructure: { world: 'ground', grid: 1, ...SHED }, ...shed } }]);
  const world = { id: 'world-0001', components: { transform: T([0, 0, 0]), voxelWorld: { world: 'ground', ring: { loadRadius: 32, loadHeight: 32 }, collision: { radius: 16, height: 16 } } } };
  const entities = [...scene.entities.filter((e) => e.id !== 'floor-0001'), world];
  let pool: WorkerPool | null = null;
  const disks = { world: new DiskRegions(join(dir, 'world')), shed: new DiskRegions(join(dir, 'shed')) };
  const voxels: VoxelWorldPorts = {
    materials: MATERIALS,
    open: async (): Promise<VoxelWorldConnection> => {
      pool = new WorkerPool({ size: 1, create: () => nodePoolWorker(workerFile), timeoutMs: 30_000, maxQueued: 256 });
      const source = disks.shed.source(grid, 'stacked', 512, 64, 1);
      const place = { gridId: 1, position: SHED_AT, yawRad: YAW, box: BUILDING_GENERATOR.box(parseStructureDefinition(SHED)) };
      const grids = [{ place, source, extent: await gridChunkExtent(source, 'stacked', shedFiles) }];
      return { grid, worldId: TEST_WORLD_ID, source: disks.world.source(grid, 'stacked', 512), pool, grids };
    },
  };
  let from = -1;
  let jumping = false;
  const input = {
    sample: (stepIndex: number) => {
      const p = from < 0 ? {} : script(stepIndex - from);
      const was = jumping;
      jumping = p.jump === true;
      return { stepIndex, actions: { move: { v: p.x ?? 0, x: p.x ?? 0, y: p.y ?? 0, p: 'none' }, jump: { v: jumping ? 1 : 0, p: jumping ? (was ? 'held' : 'pressed') : was ? 'released' : 'none' } } };
    },
    sampleMenu: () => ({ confirm: false, mute: false, confirmNeedsRelease: false }),
    markConfirmConsumed: () => undefined,
    dispose: () => undefined,
  };
  const h = await startHarness('single', { snapshot: { ...scene.snapshot, scene: { ...scene.snapshot.scene, entities } }, settings: SETTINGS, physics: scene.physics, modules: MODULES_3D, input, host: { buildId: 'b', voxels } });
  const rt = h.rt as Any;
  const out: Step[] = [];
  let stood = 0;
  rt.setStepWatcher?.((step: number) => {
    const c = rt.controllers.characterState('player-0001');
    if (from >= 0) out.push({ x: c.position.x, y: c.position.y, z: c.position.z, grounded: c.grounded, facing: c.facing, move: c.parkour?.move ?? null, object: c.parkour?.object ?? null, progress: c.parkour?.progress ?? 0, along: c.parkour?.along ?? 0, up: c.parkour?.up ?? 0, height: c.height });
    // The ground streams in on its own time: the script starts once the character has stood on it for a while.
    else if ((stood = c?.grounded === true && c.position.y < start[1]! + 0.1 ? stood + 1 : 0) > 60) from = step + 1;
    return false;
  });
  try {
    for (let now = 10, i = 0; out.length < steps; i += 1) {
      if (i > 60_000) throw new Error('the ground never came');
      now += DT;
      await h.tick(now);
      if (from < 0) await new Promise((r) => setTimeout(r, 1));
    }
    expect(rt.getDiagnostics().diagnostics.errors).toEqual([]);
    return out.slice(0, steps);
  } finally {
    await h.dispose();
    pool?.close();
    await Promise.all([disks.world.close(), disks.shed.close()]);
  }
}

const between = (s: number, a: number, b: number): boolean => s >= a && s < b;
const last = (steps: readonly Step[]): Step => steps[steps.length - 1]!;

describe('voxel rock whose material may be climbed', () => {
  it('is climbed from its rounded foot over its rounded top', async () => {
    const steps = await playGround([0, STAND_Y, -2.5], (s) => ({ y: s < 330 ? 1 : 0 }), 380);
    expect(movesOf(steps)).toEqual(['grab', 'wall', 'climbUp']);
    expect(last(steps)).toMatchObject({ grounded: true });
    expect(last(steps).y).toBeCloseTo(4.5 + STAND_Y, 1);
  });

  it('is gone round on its side, over the seams of its chunks', async () => {
    const steps = await playGround([0, STAND_Y, -2.5], (s) => ({ y: s < 150 ? 1 : 0, x: between(s, 180, 1150) ? 1 : 0 }), 1150);
    expect(movesOf(steps)).toEqual(['grab', 'wall']);
    expect(new Set(steps.map((s) => s.object).filter((o) => o !== null)).size).toBeGreaterThan(1);
    // Off its faces and rounded corners: never inside, never away from it.
    for (const s of steps.slice(180)) {
      const out = Math.hypot(Math.max(0, Math.abs(s.x) - 3), Math.max(0, Math.abs(s.z + 6) - 2));
      expect(out).toBeLessThan(0.36);
    }
    expect(new Set(steps.slice(180).map((s) => Math.round(s.facing / 90) & 3)).size).toBe(4);
  });
});

describe('what stands on voxel ground', () => {
  it('a building\'s edge is reached with a jump up its wall, held, and climbed onto', async () => {
    const steps = await playGround([10, STAND_Y, -2.8], (s) => ({ y: s < 100 || between(s, 160, 165) ? 1 : 0, jump: between(s, 40, 48) }), 300);
    expect(movesOf(steps)).toEqual(['jumpUp', 'hang', 'climbUp']);
    expect(steps[150]!.y).toBeCloseTo(2.5 - 1.15, 2);
    expect(last(steps).y).toBeCloseTo(2.5 + STAND_Y, 1);
  });

  it('a building whose material says nothing is a wall', async () => {
    const steps = await playGround([10, STAND_Y, 2.8], (s) => ({ y: s < 100 ? -1 : 0, jump: between(s, 40, 48) }), 160);
    expect(movesOf(steps)).toEqual([]);
    expect(last(steps).z).toBeLessThan(4);
  });

  it('a structure is held where its object is marked, however it is turned', async () => {
    const out = [Math.sin(YAW), Math.cos(YAW)] as const;
    const start = [out[0] * 1.2, STAND_Y, 14 + out[1] * 1.2];
    // Straight at its front, whose material says nothing.
    const script = (s: number): Pressed => ({ x: s < 100 ? -out[0] : 0, y: s < 100 ? out[1] : 0, jump: between(s, 40, 48) });
    const steps = await playGround(start, script, 160, { climbable: {} });
    expect(movesOf(steps)).toEqual(['jumpUp', 'hang']);
    expect(last(steps).object).toBe('voxel:ground:grid-1');
    expect(last(steps).y).toBeCloseTo(SHED_TOP - 1.15, 2);
    expect(Math.hypot(last(steps).x, last(steps).z - 14)).toBeCloseTo(0.33, 2);
    expect((last(steps).facing + 360) % 360).toBeCloseTo(210, 0);
    expect(movesOf(await playGround(start, script, 160))).toEqual([]);
  });

  it('a low wall and a smooth mound are jumped over, a wide mound is jumped onto', async () => {
    const wall = await playGround([-10, STAND_Y, -1.5], (s) => ({ y: s < 230 ? 1 : 0, jump: between(s, 92, 100) }), 250);
    expect(movesOf(wall)).toEqual(['vault']);
    expect(last(wall).z).toBeLessThan(-5);
    expect(last(wall).y).toBeCloseTo(STAND_Y, 1);
    const mound = await playGround([-10, STAND_Y, 2], (s) => ({ y: s < 240 ? -1 : 0, jump: between(s, 91, 99) }), 260);
    expect(movesOf(mound)).toEqual(['vault']);
    expect(mound[firstOf(mound, 'vault')]!.object).toMatch(/^voxel:ground:/);
    expect(last(mound).z).toBeGreaterThan(5.5);
    const wide = await playGround([-10, STAND_Y, 8], (s) => ({ y: s < 190 ? -1 : 0, jump: between(s, 91, 99) }), 220);
    expect(movesOf(wide)).toEqual(['vault']);
    expect(last(wide)).toMatchObject({ grounded: true });
    expect(last(wide).y).toBeCloseTo(1 + STAND_Y, 1);
  });
});
