/**
 * The Layers panel's commands on a layered world, through the voxel worlds' one command path, with real files: two
 * paint layers painted over the same columns, one moved above the other (the winner swaps, undo and redo swap it
 * back), the top one deleted (its folder moved aside into the project's cache, the lower one's paint shows; undo puts
 * the folder back byte for byte and the paint with it), the refusals of each, a stroke under a layer that writes
 * where it lands naming that layer, and the stack with its compile's progress as the panel reads it.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, readValue, recordValue, SHAPE_FULL, valueMaterial, valueOf, VOXEL_ROLE, type PaletteStore, type VoxelRecord, type VoxelStoreCandidate } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { RegionWorld } from './voxel-world-files';
import { readVoxelWorldManifest, worldOptions, writeVoxelWorld } from './voxel-world-manifest';
import type { VoxelCommandResult } from './voxel-world-answers';
import { LAYER_TRASH_SEGMENTS } from './voxel-layer-files';
import { reorderedLayers } from './voxel-layer-strokes';
import type { VoxelLayer } from './voxel-world-layers';
import { VoxelWorlds } from './voxel-worlds';

const grid = chunkGrid(32);
const WORLD_ID = 'c1223344556677889900aabbccddeeff';
const root = join(tmpdir(), `tl-voxel-layer-ops-${process.pid}-${Date.now().toString(36)}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

const ROCK = recordValue(2, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
const SAND = 8;
const CLAY = 11;
const air: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
/** Ids: the stack is made with Hand edits 1, Hand paint 2 and the props row 3; Paths 4 and Clay 5 are added. */
const HAND = 1;
const PATHS = 4;
const CLAYS = 5;

function ground(): PaletteStore {
  const s = createWorldStore(grid);
  const r: VoxelRecord = { ...air };
  for (let x = -32; x < 32; x++) for (let z = -32; z < 32; z++) for (let y = 0; y < 4; y++) s.setVoxel(x, y, z, readValue(ROCK, r));
  return s;
}

const ok = (r: VoxelCommandResult): Extract<VoxelCommandResult, { ok: true }> => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r as Extract<VoxelCommandResult, { ok: true }>;
};
const code = (r: VoxelCommandResult): string | null => (r.ok ? null : r.error.code);

async function topMaterial(worlds: VoxelWorlds, worldDir: string, x: number, z: number): Promise<number> {
  // A layer op compiles the regions its layer holds anything in: in batches after its answer.
  await worlds.layers.settled('p', 'w');
  const m = readVoxelWorldManifest(worldDir);
  const s: VoxelStoreCandidate = (await RegionWorld.open(join(worldDir, 'grid-0'), worldOptions(m, 0), m.regions)).world.store;
  return valueMaterial(valueOf(s.voxelAt(x, 3, z, { ...air })));
}

function filesOf(dir: string): Map<string, string> {
  return new Map(readdirSync(dir).map((f) => [f, readFileSync(join(dir, f)).toString('base64')]));
}

describe('the Layers panel commands (moveVoxelLayer, deleteVoxelLayer)', () => {
  it('a move swaps the winner and undoes; a delete moves the folder aside and undoes it back; each refused by name', async () => {
    const projectDir = join(root, `p${++n}`);
    const worldDir = join(projectDir, 'voxels', 'w');
    mkdirSync(worldDir, { recursive: true });
    writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, ground());
    const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null) });
    const send = (op: string, args: Record<string, unknown>): Promise<VoxelCommandResult> => worlds.command('p', { op, projectId: 'p', args: { world: 'w', ...args } });
    const step = (op: 'undo' | 'redo'): Promise<VoxelCommandResult> => worlds.step('p', 'w', op, worlds.newestStroke('p', 'w', op) ?? -1, null);
    const paint = (layer: number, material: number) => send('editLayer', { command: { v: 1, world: 'w', layer, op: 'paint', dabs: [0, 0], radius: 4, rim: 0, material } });
    const order = (): number[] => readVoxelWorldManifest(worldDir).layers!.map((l) => l.id);

    // The panel's stack read on a world that is no stack yet: none, nothing pending.
    const before = await worlds.layers.stack('p', 'w');
    expect(before).toMatchObject({ ok: true, layers: null, pending: { columns: 0, regions: 0, ring: 0 } });

    ok(await send('addVoxelLayer', { kind: 'paint', name: 'Paths' }));
    ok(await send('addVoxelLayer', { kind: 'paint', name: 'Clay' }));
    expect(order()).toEqual([0, HAND, 2, PATHS, CLAYS, 3]);
    ok(await paint(CLAYS, CLAY));
    // A stroke under a layer that writes where it lands names it (at the grain of its tiles: a chunk column); one
    // in a chunk column the layers above hold nothing in names none.
    const under = ok(await paint(PATHS, SAND));
    expect(under.layers?.over).toEqual([CLAYS]);
    expect(await topMaterial(worlds, worldDir, 0, 0)).toBe(CLAY);
    const lone = ok(await send('editLayer', { command: { v: 1, world: 'w', layer: PATHS, op: 'paint', dabs: [48, 48], radius: 2, rim: 0, material: SAND } }));
    expect(lone.layers?.over).toBeUndefined();
    const dig = ok(await send('editVoxels', { command: { v: 8, grid: 0, kind: 'dig', cells: [0, 3, 0] } }));
    expect(dig.layers).toMatchObject({ layer: HAND, over: [PATHS, CLAYS] });
    ok(await step('undo'));

    // Paths moved above Clay (under the props row): Paths wins; undo puts Clay back on top, redo again.
    const moved = ok(await send('moveVoxelLayer', { layer: PATHS }));
    expect(moved.layers?.layer).toBe(PATHS);
    expect(order()).toEqual([0, HAND, 2, CLAYS, PATHS, 3]);
    expect(await topMaterial(worlds, worldDir, 0, 0)).toBe(SAND);
    ok(await step('undo'));
    expect(order()).toEqual([0, HAND, 2, PATHS, CLAYS, 3]);
    expect(await topMaterial(worlds, worldDir, 0, 0)).toBe(CLAY);
    ok(await step('redo'));
    expect(await topMaterial(worlds, worldDir, 0, 0)).toBe(SAND);
    // Under a named layer: Paths under Hand paint (2).
    ok(await send('moveVoxelLayer', { layer: PATHS, below: 2 }));
    expect(order()).toEqual([0, HAND, PATHS, 2, CLAYS, 3]);
    expect(await topMaterial(worlds, worldDir, 0, 0)).toBe(CLAY);
    expect(code(await send('moveVoxelLayer', { layer: PATHS, below: 2 }))).toBe('no_change');
    expect(code(await send('moveVoxelLayer', { layer: 0 }))).toBe('invalid_args');
    expect(code(await send('moveVoxelLayer', { layer: 3, below: 2 }))).toBe('invalid_args');
    expect(code(await send('moveVoxelLayer', { layer: PATHS, below: 0 }))).toBe('invalid_args');
    expect(code(await send('moveVoxelLayer', { layer: PATHS, below: PATHS }))).toBe('invalid_args');
    expect(code(await send('moveVoxelLayer', { layer: PATHS, below: 99 }))).toBe('layer_not_found');

    // Clay deleted: its folder goes aside into the project's cache, Paths' sand shows; undo brings both back.
    const folder = join(worldDir, 'layers', String(CLAYS));
    const held = filesOf(folder);
    expect(held.size).toBeGreaterThan(0);
    ok(await send('deleteVoxelLayer', { layer: CLAYS }));
    expect(existsSync(folder)).toBe(false);
    expect(order()).toEqual([0, HAND, PATHS, 2, 3]);
    expect(await topMaterial(worlds, worldDir, 0, 0)).toBe(SAND);
    const trash = join(projectDir, ...LAYER_TRASH_SEGMENTS);
    expect(readdirSync(trash)).toHaveLength(1);
    ok(await step('undo'));
    expect(filesOf(folder)).toEqual(held);
    expect(order()).toEqual([0, HAND, PATHS, 2, CLAYS, 3]);
    expect(await topMaterial(worlds, worldDir, 0, 0)).toBe(CLAY);
    ok(await step('redo'));
    expect(existsSync(folder)).toBe(false);
    expect(await topMaterial(worlds, worldDir, 0, 0)).toBe(SAND);
    ok(await step('undo'));
    expect(filesOf(folder)).toEqual(held);
    // Generated layers and the only sculpt layer stay.
    expect(code(await send('deleteVoxelLayer', { layer: 0 }))).toBe('layer_not_manual');
    expect(code(await send('deleteVoxelLayer', { layer: 3 }))).toBe('layer_not_manual');
    expect(code(await send('deleteVoxelLayer', { layer: HAND }))).toBe('invalid_args');
    expect(code(await send('deleteVoxelLayer', { layer: 99 }))).toBe('layer_not_found');

    // The panel's read: the stack as the manifest lists it, the compile settled.
    await worlds.layers.settled('p', 'w');
    const view = await worlds.layers.stack('p', 'w');
    expect(view.ok && view.layers?.map((l) => `${l.id}:${l.kind}:${l.name}`)).toEqual(['0:base:Base', '1:sculpt:Hand edits', '4:paint:Paths', '2:paint:Hand paint', '5:paint:Clay', '3:props:Props']);
    expect(view.ok && view.pending).toEqual({ columns: 0, regions: 0, ring: 0 });
  });

  it('names the one layer a move explains, else every layer whose place changed', () => {
    const l = (id: number): VoxelLayer => ({ id, kind: 'sculpt', name: String(id), on: true, files: [], settings: {} }) as VoxelLayer;
    const ids = (xs: number[]): VoxelLayer[] => xs.map(l);
    expect(reorderedLayers(ids([0, 1, 2, 3]), ids([0, 1, 2, 3]))).toEqual([]);
    expect(reorderedLayers(ids([0, 1, 2, 3, 4]), ids([0, 2, 3, 1, 4]))).toEqual([1]);
    expect(reorderedLayers(ids([0, 1, 2, 3, 4]), ids([0, 3, 1, 2, 4]))).toEqual([3]);
    // A layer gone is no move.
    expect(reorderedLayers(ids([0, 1, 2, 3]), ids([0, 1, 3]))).toEqual([]);
    expect(reorderedLayers(ids([0, 1, 2, 3, 4]), ids([0, 2, 1, 4, 3]))).toEqual([1, 2, 3, 4]);
  });
});
