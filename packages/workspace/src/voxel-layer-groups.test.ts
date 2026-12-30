/**
 * `setMaterialGroups` through the voxel worlds' one command path, with real
 * files: one call breaks up the ground of a world that was no stack, near its
 * percentages; ground painted after it follows; new layers go under it; its
 * switch and undo give the painted ground back; taking a group away too; a
 * paint `only` of the painted material still finds it under the patches.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, readValue, recordValue, SHAPE_FULL, valueMaterial, valueOf, VOXEL_ROLE, type VoxelRecord, type VoxelStoreCandidate } from '@thirdlight/voxel';
import { afterAll, expect, it } from 'vitest';
import type { VoxelCommandResult } from './voxel-world-answers';
import { RegionWorld } from './voxel-world-files';
import { readVoxelWorldManifest, worldOptions, writeVoxelWorld } from './voxel-world-manifest';
import { VoxelWorlds } from './voxel-worlds';

const grid = chunkGrid(32);
const root = join(tmpdir(), `tl-voxel-layer-groups-${process.pid}-${Date.now().toString(36)}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const GRASS = 2;
const DIRT = 3;
const SAND = 8;
const HALF = 96;
const air: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };

it('breaks up a whole world in one undoable call, and what is painted later with it', async () => {
  const projectDir = join(root, 'p');
  const worldDir = join(projectDir, 'voxels', 'w');
  mkdirSync(worldDir, { recursive: true });
  const s = createWorldStore(grid);
  const r: VoxelRecord = { ...air };
  for (let x = -HALF; x < HALF; x++) for (let z = -HALF; z < HALF; z++) for (let y = 0; y < 4; y++) s.setVoxel(x, y, z, readValue(recordValue(x < 0 ? GRASS : SAND, VOXEL_ROLE.terrain, SHAPE_FULL, 0), r));
  writeVoxelWorld(worldDir, { worldId: 'c1223344556677889900aabbccddeeff', edge: 32, layout: 'stacked', footprint: 512 }, s);
  const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null) });
  const send = (op: string, args: Record<string, unknown>): Promise<VoxelCommandResult> => worlds.command('p', { op, projectId: 'p', args: { world: 'w', ...args } });
  const ok = async (p: Promise<VoxelCommandResult>): Promise<void> => {
    const a = await p;
    expect(a.ok, JSON.stringify(a)).toBe(true);
    await worlds.layers.settled('p', 'w');
  };
  const refused = async (p: Promise<VoxelCommandResult>): Promise<string> => {
    const a = await p;
    return a.ok ? 'taken' : `${a.error.code} ${a.error.path ?? ''}`;
  };
  /** Percent of the top cells of half a world by material, and of the row four cells under it. */
  const half = async (east: boolean, y = 3): Promise<Record<number, number>> => {
    const store: VoxelStoreCandidate = (await RegionWorld.open(join(worldDir, 'grid-0'), worldOptions(readVoxelWorldManifest(worldDir), 0), readVoxelWorldManifest(worldDir).regions)).world.store;
    const out: Record<number, number> = {};
    for (let x = east ? 0 : -HALF; x < (east ? HALF : 0); x++) {
      for (let z = -HALF; z < HALF; z++) {
        const m = valueMaterial(valueOf(store.voxelAt(x, y, z, { ...air })));
        out[m] = (out[m] ?? 0) + 100 / (HALF * HALF * 2);
      }
    }
    return out;
  };
  const kinds = (): string[] => readVoxelWorldManifest(worldDir).layers!.map((l) => l.kind);
  const groups = [{ material: GRASS, members: [{ material: DIRT, percent: 40, patchM: 3 }] }];

  await ok(send('setMaterialGroups', { groups }));
  expect(kinds().slice(-2)).toEqual(['groups', 'props']);
  const west = await half(false);
  expect(Object.keys(west).map(Number).sort()).toEqual([GRASS, DIRT]);
  expect(Math.abs(west[DIRT]! - 40)).toBeLessThan(8);
  expect(await half(true)).toEqual({ [SAND]: expect.closeTo(100, 6) });
  // Under a metre the ground stays whole, but at the world's cut sides.
  expect((await half(false, 0))[GRASS]).toBeGreaterThan(97);
  expect(await refused(send('setMaterialGroups', { groups }))).toBe('no_change ');
  expect(await refused(send('setMaterialGroups', { groups: [{ material: GRASS, members: [{ material: DIRT, percent: 140 }] }] }))).toBe('invalid_args /args/groups/0/members/0/percent');

  // Grass painted over the sand is broken up as it lands; a new layer goes under the groups.
  await ok(send('editVoxels', { command: { v: 9, grid: 0, kind: 'fill', min: [0, 0, -HALF], max: [HALF - 1, 3, HALF - 1], mode: 'paint', voxel: { material: GRASS, wetness: 0 }, only: [SAND] } }));
  expect(Math.abs((await half(true))[DIRT]! - 40)).toBeLessThan(8);
  await ok(send('addVoxelLayer', { kind: 'sculpt' }));
  expect(kinds().slice(-3)).toEqual(['sculpt', 'groups', 'props']);
  const last = readVoxelWorldManifest(worldDir).layers!;
  expect(await refused(send('moveVoxelLayer', { layer: last.at(-2)!.id }))).toBe('invalid_args /args/layer');
  expect(await refused(send('moveVoxelLayer', { layer: last.at(-3)!.id, below: last.at(-1)!.id }))).toBe('invalid_args /args/below');

  // Every cell painted grass is still grass to a stroke: a repaint of it leaves no dirt.
  await ok(send('editVoxels', { command: { v: 9, grid: 0, kind: 'fill', min: [0, 0, -HALF], max: [HALF - 1, 3, HALF - 1], mode: 'paint', voxel: { material: SAND, wetness: 0 }, only: [GRASS] } }));
  expect(await half(true)).toEqual({ [SAND]: expect.closeTo(100, 6) });

  // Switched off and on, taken away, undone.
  await ok(send('setVoxelLayer', { layer: last.at(-2)!.id, on: false }));
  expect(await half(false)).toEqual({ [GRASS]: expect.closeTo(100, 6) });
  await ok(send('setVoxelLayer', { layer: last.at(-2)!.id, on: true }));
  expect(await half(false)).toEqual(west);
  await ok(send('setMaterialGroups', { groups: [] }));
  expect(await half(false)).toEqual({ [GRASS]: expect.closeTo(100, 6) });
  await ok(worlds.step('p', 'w', 'undo', worlds.newestStroke('p', 'w', 'undo') ?? -1, null));
  expect(await half(false)).toEqual(west);
});
