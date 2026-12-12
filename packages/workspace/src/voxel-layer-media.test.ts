/**
 * The media tail of a layered world's compile, through the voxel worlds' one command path with real files: rock
 * ground with a pit holding a lake (a water body) and a fog body over the ground, made a stack by `addVoxelLayer`
 * (Hills, a height layer). A raise under the lake's shore and a channel lowered beside it are followed as a stroke's
 * are, round the moved columns only; a world-wide raise compiled in batches never lands a batch whose files hold the
 * lake without its water; a fog body is written again where a dig under it was compiled; a paint (materials only)
 * writes no body; and a body made in a layered world is written, kept by later compiles, and undone.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fogBodyPlacement, sceneFogBodies, sceneWaterBodies } from '@thirdlight/project-model';
import { chunkGrid, createWorldStore, isGasRole, isLiquidRole, LAYER_HEIGHT_STEPS, readValue, recordValue, SHAPE_FULL, valueMaterial, valueOf, valueRole, VOXEL_ROLE, type PaletteStore, type VoxelRecord, type VoxelStoreCandidate } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { placeFogBody } from './voxel-fog';
import { RegionWorld } from './voxel-world-files';
import { readVoxelWorldManifest, worldOptions, writeVoxelWorld } from './voxel-world-manifest';
import type { VoxelCommandApplied, VoxelCommandResult } from './voxel-world-answers';
import { VoxelWorlds } from './voxel-worlds';

const grid = chunkGrid(32);
const WORLD_ID = 'c1223344556677889900aabbccddeeff';
const root = join(tmpdir(), `tl-voxel-media-${process.pid}-${Date.now().toString(36)}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const S = LAYER_HEIGHT_STEPS;
const ROCK = recordValue(2, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
const WATER = 5;
const MIST = 20;
const SAND = 8;
const air: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
/** The ground: rock rows 0 … 3 over x, z [-128, 128) cells (64 chunk columns); the pit: rows 1 … 3 dug over x [-40, -9], z [-16, 15]. */
const PIT = { minX: -40, maxX: -9, minZ: -16, maxZ: 15 };

function ground(): PaletteStore {
  const s = createWorldStore(grid);
  const r: VoxelRecord = { ...air };
  for (let x = -128; x < 128; x++) {
    for (let z = -128; z < 128; z++) {
      const pit = x >= PIT.minX && x <= PIT.maxX && z >= PIT.minZ && z <= PIT.maxZ;
      for (let y = 0; y < (pit ? 1 : 4); y++) s.setVoxel(x, y, z, readValue(ROCK, r));
    }
  }
  return s;
}

/** The scenes: the world's object, the lake (seed cell (-24, 2, 0), level 3 cells, reach 24 cells), the mist over (16, 16) m; `extra` more objects. */
const scenesOf = (extra: unknown[] = []): unknown[] => [
  {
    entities: [
      { id: 'world-000001', components: { voxelWorld: { world: 'w' } } },
      { id: 'lake-000001', components: { transform: { position: [-11.75, 1.25, 0.25] }, waterBody: { world: 'w', level: 1.5, material: WATER, reach: 12 } } },
      { id: 'mist-000001', components: { transform: { position: [16, 1.5, 16] }, fogBody: { world: 'w', size: [4, 2, 4], material: MIST, density: 10, fade: 0 } } },
      ...extra,
    ],
  },
];

const ok = (r: VoxelCommandResult): VoxelCommandApplied => {
  expect(r.ok, JSON.stringify(r).slice(0, 400)).toBe(true);
  return r as VoxelCommandApplied;
};

async function compiled(worldDir: string): Promise<VoxelStoreCandidate> {
  const m = readVoxelWorldManifest(worldDir);
  return (await RegionWorld.open(join(worldDir, 'grid-0'), worldOptions(m, 0), m.regions)).world.store;
}
const valueAt = (s: VoxelStoreCandidate, x: number, y: number, z: number): number => valueOf(s.voxelAt(x, y, z, { ...air }));
const isWater = (v: number): boolean => v !== 0 && isLiquidRole(valueRole(v)) && valueMaterial(v) === WATER;
const isGas = (v: number): boolean => v !== 0 && isGasRole(valueRole(v));
/** Cells of the pit (rows 1 … 2, under the level) that are water, and that are air (a hole in the lake). */
function lake(s: VoxelStoreCandidate): { water: number; holes: number } {
  let water = 0;
  let holes = 0;
  for (let x = PIT.minX; x <= PIT.maxX; x++) {
    for (let z = PIT.minZ; z <= PIT.maxZ; z++) {
      for (let y = 1; y <= 2; y++) {
        const v = valueAt(s, x, y, z);
        if (isWater(v)) water++;
        else if (v === 0) holes++;
      }
    }
  }
  return { water, holes };
}
/** The gas cells over x, z [16, 48) rows 0 … 8. */
function gas(s: VoxelStoreCandidate): number {
  let n = 0;
  for (let x = 16; x < 48; x++) for (let z = 16; z < 48; z++) for (let y = 0; y <= 8; y++) if (isGas(valueAt(s, x, y, z))) n++;
  return n;
}

describe('the media tail of a layered compile', () => {
  it('follows the lake and the fog round the moved columns, never publishes the lake without its water, and skips the bodies for a paint', async () => {
    const projectDir = join(root, 'p1');
    const worldDir = join(projectDir, 'voxels', 'w');
    mkdirSync(worldDir, { recursive: true });
    writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, ground());
    let scenes = scenesOf();
    /** Told of each batch the runner writes, before it goes on (its answer awaited). */
    let onBatch: (() => Promise<unknown>) | null = null;
    const worlds = new VoxelWorlds({
      projectDir: (id) => (id === 'p' ? projectDir : null),
      scenes: () => scenes,
      onLayersCompiled: () => void (onBatch === null ? undefined : seen.push(onBatch())),
    });
    const seen: Promise<unknown>[] = [];
    const send = (op: string, args: Record<string, unknown>): Promise<VoxelCommandResult> => worlds.command('p', { op, projectId: 'p', args: { world: 'w', ...args } });
    const stroke = (layer: number, op: string, fields: Record<string, unknown>): Promise<VoxelCommandResult> => send('editLayer', { command: { v: 1, world: 'w', layer, op, rim: 0, ...fields } });
    const stats = async () => (await worlds.layers.settled('p', 'w'))!.stats!;

    // The bodies written into the world before it is a stack.
    const body = sceneWaterBodies(scenes)[0]!;
    ok(await worlds.writeWater('p', 'w', [{ before: null, after: body }], [], null));
    const mist = placeFogBody(sceneFogBodies(scenes)[0]!, new Map())!;
    ok(await worlds.writeFog('p', 'w', [{ before: null, after: mist }], [], new Map(), null));
    const at0 = await compiled(worldDir);
    expect(lake(at0)).toEqual({ water: 32 * 32 * 2, holes: 0 });
    const gas0 = gas(at0);
    expect(gas0).toBeGreaterThan(0);

    // Made a stack (Hills over the Hand edits layers, the props row on top): the grid as it was, bodies and all.
    ok(await send('addVoxelLayer', { kind: 'height', name: 'Hills' }));
    const layers = readVoxelWorldManifest(worldDir).layers!;
    expect(layers.map((l) => `${l.id}:${l.kind}`)).toEqual(['0:base', '1:sculpt', '2:paint', '4:height', '3:props']);
    expect(lake(await compiled(worldDir))).toEqual({ water: 2048, holes: 0 });

    // A raise of 2 cells under the lake's west shore (x -44 … -36): ground takes the water it covers, the rest of the
    // lake stands, no hole; followed round the moved chunk columns (x -64 … -33) only, never written whole.
    const raised = ok(await stroke(4, 'raise', { dabs: [-40, 0], radius: 4, strength: 2 * S }));
    expect((raised as { layers?: { queued: number } }).layers?.queued).toBe(0);
    let st = await stats();
    expect(st.tailRuns).toBe(1);
    expect(st.tailWhole).toBe(0);
    // The fill read the moved columns inside the lake's reach (x -49 … -32, z -24 … 24, one past the box) and its seed's
    // column: under the 1,024 columns the lake stands in.
    expect(st.tailRead!.minX).toBeGreaterThanOrEqual(-49);
    expect(st.tailRead!.maxX).toBe(-24);
    expect(st.tailColumns).toBeLessThanOrEqual(18 * 49 + 1);
    expect(st.tailColumns).toBeLessThan(32 * 32);
    const a1 = await compiled(worldDir);
    const l1 = lake(a1);
    expect(l1.holes).toBe(0);
    expect(l1.water).toBeLessThan(2048);
    expect(isWater(valueAt(a1, -38, 1, 0))).toBe(false);
    expect(valueAt(a1, -38, 1, 0)).not.toBe(0);
    expect(isWater(valueAt(a1, -30, 2, 0))).toBe(true);

    // A channel lowered 3 cells beside the east shore (x -8 … -4): the lake runs into it under its level, as a dig does.
    ok(await stroke(4, 'lower', { dabs: [-6, 0], radius: 2, strength: 3 * S }));
    st = await stats();
    expect(st.tailWhole).toBe(0);
    const a2 = await compiled(worldDir);
    expect(isWater(valueAt(a2, -6, 1, 0))).toBe(true);
    expect(isWater(valueAt(a2, -6, 2, 0))).toBe(true);
    expect(valueAt(a2, -6, 3, 0)).toBe(0);
    const l2 = lake(a2);
    expect(l2).toEqual(l1);

    // A fog body's floor dug (the Hand edits layer, rows 2 … 3 under the mist): the dug cells inside its box take its gas.
    const spec = fogBodyPlacement(sceneFogBodies(scenes)[0]!, new Map())!.spec;
    const fx = Math.floor((spec.minX + spec.maxX) / 2);
    const fz = Math.floor((spec.minZ + spec.maxZ) / 2);
    expect(spec.minY).toBeLessThanOrEqual(3);
    ok(await send('editVoxels', { command: { v: 8, grid: 0, kind: 'fill', min: [fx, 2, fz], max: [fx + 1, 3, fz + 1], mode: 'dig' } }));
    const a3 = await compiled(worldDir);
    for (let y = 2; y <= 3; y++) expect(isGas(valueAt(a3, fx, y, fz)), `row ${y}`).toBe(y >= spec.minY);
    expect(gas(a3)).toBeGreaterThan(gas0);
    st = await stats();
    expect(st.tailRuns).toBe(3);

    // A paint over the whole ground (materials only), compiled in batches: no body written, every body as it stood.
    const runs = st.tailRuns;
    const painted = ok(await stroke(2, 'paint', { dabs: [0, 0], radius: 200, material: SAND }));
    expect((painted as { layers?: { queued: number } }).layers?.queued).toBeGreaterThan(16);
    st = await stats();
    expect(st.tailRuns).toBe(runs);
    expect(st.tailSkipped).toBeGreaterThan(0);
    const a4 = await compiled(worldDir);
    expect(valueMaterial(valueAt(a4, 100, 3, 100))).toBe(SAND);
    expect(lake(a4)).toEqual(l2);
    expect(gas(a4)).toBe(gas(a3));

    // A raise of 1 cell over the whole ground, in batches: each landed batch's files hold the lake, its top row water
    // and no hole (the floor's row taken by the raise, the row over it kept).
    const check = async (): Promise<{ water: number; holes: number }> => {
      const s = await compiled(worldDir);
      let top = 0;
      let holes = 0;
      for (let x = PIT.minX + 8; x <= PIT.maxX - 8; x++) {
        for (let z = PIT.minZ; z <= PIT.maxZ; z++) {
          if (isWater(valueAt(s, x, 2, z))) top++;
          for (let y = 1; y <= 2; y++) if (valueAt(s, x, y, z) === 0) holes++;
        }
      }
      return { water: top, holes };
    };
    // Each batch's files read as it lands (the read starts before the next batch is written).
    onBatch = check;
    const wide = ok(await stroke(4, 'raise', { dabs: [0, 0], radius: 200, strength: S }));
    expect((wide as { layers?: { queued: number } }).layers?.queued).toBeGreaterThan(16);
    st = await stats();
    expect(st.tailWhole).toBe(0);
    onBatch = null;
    const batches = await Promise.all(seen);
    expect(batches.length).toBeGreaterThan(1);
    for (const b of batches) expect(b).toEqual({ water: 16 * 32, holes: 0 });
    const a5 = await compiled(worldDir);
    expect(isWater(valueAt(a5, -24, 1, 0))).toBe(false);
    expect(valueAt(a5, -24, 1, 0)).not.toBe(0);
    expect(isWater(valueAt(a5, -24, 2, 0))).toBe(true);

    // A pond made in the layered world: written over the compiled grid, kept by a later compile, undone.
    const pond = { id: 'pond-000001', components: { transform: { position: [40.25, 1.25, -40.25] }, waterBody: { world: 'w', level: 2, material: WATER, reach: 3 } } };
    ok(await stroke(4, 'lower', { dabs: [81, -81], radius: 3, strength: 4 * S }));
    scenes = scenesOf([pond]);
    const pondBody = sceneWaterBodies(scenes).find((b) => b.entityId === 'pond-000001')!;
    const wrote = ok(await worlds.writeWater('p', 'w', [{ before: null, after: pondBody }], [], null));
    expect(wrote.cells).toBeGreaterThan(0);
    const a6 = await compiled(worldDir);
    expect(isWater(valueAt(a6, 81, 2, -81))).toBe(true);
    // A paint over it (materials only) keeps it; a raise near it follows it.
    ok(await stroke(2, 'paint', { dabs: [81, -81], radius: 8, material: 11 }));
    expect(isWater(valueAt(await compiled(worldDir), 81, 2, -81))).toBe(true);
    const step = ok(await worlds.step('p', 'w', 'undo', worlds.newestStroke('p', 'w', 'undo')!, null));
    expect(step.ok).toBe(true);
    // The paint's undo: the pond stands.
    expect(isWater(valueAt(await compiled(worldDir), 81, 2, -81))).toBe(true);
    scenes = scenesOf();
    ok(await worlds.step('p', 'w', 'undo', worlds.newestStroke('p', 'w', 'undo')!, null));
    await worlds.layers.settled('p', 'w');
    expect(isWater(valueAt(await compiled(worldDir), 81, 2, -81))).toBe(false);
  }, 240_000);
});
