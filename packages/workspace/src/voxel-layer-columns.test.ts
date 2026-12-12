/**
 * Column strokes (`editLayer`) on a layered world's height and paint layers and their masks, through the voxel worlds'
 * one command path, with real files: flat ground made a stack by `addVoxelLayer` (Hills, a height layer; Paths, a
 * paint layer over it). A paint follows a raised hill; a flatten holds its target over ground dug or piled below it; a
 * mask at half weight keeps about half the columns' paint; swapping two paint layers swaps the winner; a smooth evens
 * a step; a stroke over more columns than 341 chunks is not refused; undo and redo give the grid files and the world
 * grid back, a mask the stroke switched on with them. And a stroke whose compile cannot write keeps its undo step:
 * the grid follows once it can, or at the next open.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, dabCoverage, fillLevel, LAYER_HEIGHT_STEPS, readValue, recordValue, SHAPE_FULL, valueMaterial, valueOf, valueRole, valueShape, VOXEL_ROLE, type PaletteStore, type VoxelRecord, type VoxelStoreCandidate } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { RegionWorld } from './voxel-world-files';
import { readVoxelWorldManifest, worldOptions, writeVoxelWorld } from './voxel-world-manifest';
import type { VoxelLayer } from './voxel-world-layers';
import type { VoxelCommandResult } from './voxel-world-answers';
import { VoxelWorlds } from './voxel-worlds';
import { defaultOps, type WriteOps } from './write';

const grid = chunkGrid(32);
const WORLD_ID = 'b1223344556677889900aabbccddeeff';
const root = join(tmpdir(), `tl-voxel-columns-${process.pid}-${Date.now().toString(36)}`);
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

const S = LAYER_HEIGHT_STEPS;
/** The added layers' ids: the stack is made with Hand edits 1, Hand paint 2 and the props row 3. */
const HILLS = 4;
const PATHS = 5;
const ROCK = recordValue(2, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
const SAND = 8;
const CLAY = 11;
const GRAVEL = 12;
const air: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
/** The ground's top: rows 0 … 3 whole, so 4 cells high. */
const GROUND = 4 * S;

function ground(): PaletteStore {
  const s = createWorldStore(grid);
  const r: VoxelRecord = { ...air };
  for (let x = -64; x < 64; x++) for (let z = -64; z < 64; z++) for (let y = 0; y < 4; y++) s.setVoxel(x, y, z, readValue(ROCK, r));
  return s;
}

interface World {
  worlds: VoxelWorlds;
  projectDir: string;
  worldDir: string;
  fault: { ops: Partial<WriteOps> | null };
  send(op: string, args: Record<string, unknown>): Promise<VoxelCommandResult>;
  stroke(layer: number, op: string, fields: Record<string, unknown>): Promise<VoxelCommandResult>;
  step(op: 'undo' | 'redo'): Promise<VoxelCommandResult>;
}

/** A world made a stack, its Hills (height) and Paths (paint) layers added: ids 4 and 5 over Hand edits 1 and Hand paint 2, under the props row (3). */
async function newWorld(): Promise<World> {
  const projectDir = join(root, `p${++n}`);
  const worldDir = join(projectDir, 'voxels', 'w');
  mkdirSync(worldDir, { recursive: true });
  writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, ground());
  const fault: { ops: Partial<WriteOps> | null } = { ops: null };
  const ops = Object.fromEntries(Object.keys(defaultOps).map((k) => [k, (...a: unknown[]) => ((fault.ops?.[k as keyof WriteOps] ?? defaultOps[k as keyof WriteOps]) as (...b: unknown[]) => unknown)(...a)])) as unknown as WriteOps;
  const worlds = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? projectDir : null), writeOps: ops });
  const send = (op: string, args: Record<string, unknown>): Promise<VoxelCommandResult> => worlds.command('p', { op, projectId: 'p', args: { world: 'w', ...args } });
  const w: World = {
    worlds,
    projectDir,
    worldDir,
    fault,
    send,
    stroke: (layer, op, fields) => send('editLayer', { command: { v: 1, world: 'w', layer, op, rim: 0, ...fields } }),
    step: (op) => worlds.step('p', 'w', op, worlds.newestStroke('p', 'w', op) ?? -1, null),
  };
  expect((await send('addVoxelLayer', { kind: 'height', name: 'Hills' })).ok).toBe(true);
  expect((await send('addVoxelLayer', { kind: 'paint', name: 'Paths' })).ok).toBe(true);
  expect(readVoxelWorldManifest(worldDir).layers!.map((l) => `${l.id}:${l.kind}`)).toEqual(['0:base', '1:sculpt', '2:paint', '4:height', '5:paint', '3:props']);
  return w;
}

const ok = (r: VoxelCommandResult): Extract<VoxelCommandResult, { ok: true }> => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r as Extract<VoxelCommandResult, { ok: true }>;
};
const code = (r: VoxelCommandResult): string | null => (r.ok ? null : r.error.code);

async function compiled(worldDir: string): Promise<VoxelStoreCandidate> {
  const m = readVoxelWorldManifest(worldDir);
  return (await RegionWorld.open(join(worldDir, 'grid-0'), worldOptions(m, 0), m.regions)).world.store;
}
const valueAt = (s: VoxelStoreCandidate, x: number, y: number, z: number): number => valueOf(s.voxelAt(x, y, z, { ...air }));
/** A column's top cell (row and value; row −99: none) over rows −8 … 24. */
function topOf(s: VoxelStoreCandidate, x: number, z: number): { y: number; v: number } {
  for (let y = 24; y >= -8; y--) {
    const v = valueAt(s, x, y, z);
    if (v !== 0) return { y, v };
  }
  return { y: -99, v: 0 };
}
/** A column's height in height steps (its top row and the top cell's fill). */
function heightOf(s: VoxelStoreCandidate, x: number, z: number): number {
  const t = topOf(s, x, z);
  return t.y * S + fillLevel(valueRole(t.v), valueShape(t.v));
}
/** The columns a dab covers at all (rim 0): its circle's. */
function covered(x: number, z: number, radius: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const t of dabCoverage({ dabs: [x, z], radius, rim: 0 }, 32).values()) for (let i = 0; i < 32 * 32; i++) if (t.cover[i]! > 0) out.push([t.cx * 32 + (i % 32), t.cz * 32 + Math.floor(i / 32)]);
  return out;
}
/** Every file under a folder of the world, by path. */
function bytesOf(worldDir: string, folder: string): Map<string, string> {
  const out = new Map<string, string>();
  const dir = join(worldDir, folder);
  for (const name of readdirSync(dir)) if (!name.startsWith('.')) out.set(name, readFileSync(join(dir, name)).toString('base64'));
  return out;
}

describe('a height and a paint layer under column strokes', () => {
  it('a paint follows a raised hill; a flatten holds its target over ground dug and piled below it', async () => {
    const w = await newWorld();
    const area = covered(0, 0, 4);
    const painted = ok(await w.stroke(PATHS, 'paint', { dabs: [0, 0], radius: 4, material: SAND }));
    expect(painted.layers).toMatchObject({ layer: PATHS, samples: area.length * 2, queued: 0 });
    let g = await compiled(w.worldDir);
    expect(area.filter(([x, z]) => topOf(g, x, z).y === 3 && valueMaterial(topOf(g, x, z).v) === SAND)).toHaveLength(area.length);
    // Hills raised 3 cells under the paint: the paint is on the hill's top, where it was on the flat.
    ok(await w.stroke(HILLS, 'raise', { dabs: [0, 0], radius: 10, strength: 3 * S }));
    g = await compiled(w.worldDir);
    expect(area.filter(([x, z]) => topOf(g, x, z).y === 6 && valueMaterial(topOf(g, x, z).v) === SAND)).toHaveLength(area.length);
    expect(valueMaterial(topOf(g, 8, 0).v)).toBe(2);
    expect(topOf(g, 8, 0).y).toBe(6);
    expect(heightOf(g, 20, 20)).toBe(GROUND);

    // A whole flatten to 6 cells high round (24, −24), off the hill: its target holds whatever the ground under it does.
    const flat = covered(24, -24, 3);
    ok(await w.stroke(HILLS, 'flatten', { dabs: [24, -24], radius: 3, target: 6 * S }));
    g = await compiled(w.worldDir);
    expect(flat.filter(([x, z]) => heightOf(g, x, z) === 6 * S)).toHaveLength(flat.length);
    // Dug 2 cells into Hand edits (under Hills): the flatten fills it back to its target.
    ok(await w.send('editVoxels', { command: { v: 8, grid: 0, kind: 'fill', min: [18, 2, -30], max: [30, 3, -18], mode: 'dig' } }));
    g = await compiled(w.worldDir);
    expect(flat.filter(([x, z]) => heightOf(g, x, z) === 6 * S)).toHaveLength(flat.length);
    expect(heightOf(g, 30, -30)).toBe(2 * S);
    // Piled 6 cells high there: the flatten cuts it down to its target.
    ok(await w.send('editVoxels', { command: { v: 8, grid: 0, kind: 'fill', min: [18, 2, -30], max: [30, 9, -18], mode: 'add', voxel: { material: 2, role: VOXEL_ROLE.terrain, wetness: 0 } } }));
    g = await compiled(w.worldDir);
    expect(flat.filter(([x, z]) => heightOf(g, x, z) === 6 * S)).toHaveLength(flat.length);
    expect(heightOf(g, 30, -30)).toBe(10 * S);
  });

  it('a mask at half weight keeps about half the columns\' paint; a swap of two paint layers swaps the winner', async () => {
    const w = await newWorld();
    const area = covered(-20, 20, 12);
    ok(await w.stroke(PATHS, 'paint', { dabs: [-20, 20], radius: 12, material: GRAVEL }));
    let g = await compiled(w.worldDir);
    const gravel = (): number => area.filter(([x, z]) => valueMaterial(topOf(g, x, z).v) === GRAVEL).length;
    expect(gravel()).toBe(area.length);
    // The mask lowered to half: the layer had none, so it is switched on; about half the columns keep the paint.
    const masked = ok(await w.stroke(PATHS, 'maskErase', { dabs: [-20, 20], radius: 12, strength: 0.5 }));
    expect(masked.layers!.samples).toBe(area.length);
    const paths = (): VoxelLayer => readVoxelWorldManifest(w.worldDir).layers!.find((l) => l.id === PATHS)!;
    expect(paths().mask).toEqual({ on: true, files: ['m.-1.0.vxc'] });
    g = await compiled(w.worldDir);
    const kept = gravel();
    console.info(`[layer columns] half mask: ${kept} of ${area.length} columns keep the paint`);
    expect(kept / area.length).toBeGreaterThan(0.4);
    expect(kept / area.length).toBeLessThan(0.6);
    // Its undo takes the mask off again (no file of it left), the grid as before it; its redo puts it back.
    ok(await w.step('undo'));
    expect(paths().mask).toBeUndefined();
    g = await compiled(w.worldDir);
    expect(gravel()).toBe(area.length);
    ok(await w.step('redo'));
    expect(paths().mask?.on).toBe(true);
    g = await compiled(w.worldDir);
    expect(gravel()).toBe(kept);

    // Hand paint (under Paths) paints clay over the same columns: Paths wins where it keeps its paint.
    ok(await w.stroke(2, 'paint', { dabs: [-20, 20], radius: 12, material: CLAY }));
    g = await compiled(w.worldDir);
    expect(gravel()).toBe(kept);
    expect(area.filter(([x, z]) => valueMaterial(topOf(g, x, z).v) === CLAY)).toHaveLength(area.length - kept);
    // Swapped (Paths under Hand paint): clay wins everywhere.
    const m = readVoxelWorldManifest(w.worldDir);
    const [base, hand, handPaint, hills, pathsLayer] = m.layers!;
    const swapped = await w.worlds.layers.change('p', 'w', { layers: [base!, hand!, pathsLayer!, handPaint!, hills!], from: 2, boxes: [{ minX: -40, minY: -16, minZ: 0, maxX: 0, maxY: 16, maxZ: 40 }] });
    expect(swapped.ok, JSON.stringify(swapped)).toBe(true);
    await w.worlds.layers.settled('p', 'w');
    g = await compiled(w.worldDir);
    expect(area.filter(([x, z]) => valueMaterial(topOf(g, x, z).v) === CLAY)).toHaveLength(area.length);
  });

  it('a smooth evens a step; undo and redo give the grid files and the world grid back', async () => {
    const w = await newWorld();
    // A step 4 cells high over x [0, 8), z [-16, 16), dabs along a line.
    const dabs: number[] = [];
    for (let z = -16; z <= 16; z++) dabs.push(4, z);
    ok(await w.stroke(HILLS, 'raise', { dabs, radius: 4, strength: 4 * S }));
    let g = await compiled(w.worldDir);
    expect(heightOf(g, 6, 0)).toBe(GROUND + 4 * S);
    expect(heightOf(g, 9, 0)).toBe(GROUND);
    const before = { grid: bytesOf(w.worldDir, 'grid-0'), layer: bytesOf(w.worldDir, `layers/${HILLS}`), list: readVoxelWorldManifest(w.worldDir).layers!.find((l) => l.id === HILLS)!.files };
    const smoothed = ok(await w.stroke(HILLS, 'smooth', { dabs: [8, 0], radius: 3 }));
    expect(smoothed.layers!.samples).toBeGreaterThan(0);
    g = await compiled(w.worldDir);
    // Either side of the step's edge moves toward the other.
    expect(heightOf(g, 7, 0)).toBeLessThan(GROUND + 4 * S);
    expect(heightOf(g, 8, 0)).toBeGreaterThan(GROUND);
    expect(heightOf(g, 7, 0)).toBeGreaterThan(heightOf(g, 8, 0));
    const after = { grid: bytesOf(w.worldDir, 'grid-0'), layer: bytesOf(w.worldDir, `layers/${HILLS}`) };
    ok(await w.step('undo'));
    expect(bytesOf(w.worldDir, 'grid-0')).toEqual(before.grid);
    expect(bytesOf(w.worldDir, `layers/${HILLS}`)).toEqual(before.layer);
    expect(readVoxelWorldManifest(w.worldDir).layers!.find((l) => l.id === HILLS)!.files).toEqual(before.list);
    ok(await w.step('redo'));
    expect(bytesOf(w.worldDir, 'grid-0')).toEqual(after.grid);
    expect(bytesOf(w.worldDir, `layers/${HILLS}`)).toEqual(after.layer);
  });

  it('a stroke over more columns than 341 chunks hold is not refused: compiled in batches after it', async () => {
    const w = await newWorld();
    const out = ok(await w.stroke(PATHS, 'paint', { dabs: [0, 0], radius: 330, material: SAND }));
    const tiles = dabCoverage({ dabs: [0, 0], radius: 330, rim: 0 }, 32).size;
    expect(tiles).toBeGreaterThan(341);
    expect(out.layers!.queued).toBeGreaterThan(341);
    expect(readVoxelWorldManifest(w.worldDir).layers!.find((l) => l.id === PATHS)!.files).toEqual(['c.-1.-1.vxc', 'c.-1.0.vxc', 'c.0.-1.vxc', 'c.0.0.vxc']);
    const settled = await w.worlds.layers.settled('p', 'w');
    expect(settled!.pending).toEqual({ columns: 0, regions: 0 });
    const g = await compiled(w.worldDir);
    expect(valueMaterial(topOf(g, -60, 60).v)).toBe(SAND);
    expect(valueMaterial(topOf(g, 63, -64).v)).toBe(SAND);
  });

  it('refuses a stroke on a generated layer, a sculpt layer, a world that is no stack, or one that changes nothing', async () => {
    const w = await newWorld();
    expect(code(await w.stroke(0, 'raise', { dabs: [0, 0], radius: 2, strength: 4 }))).toBe('layer_not_manual');
    expect(code(await w.stroke(1, 'raise', { dabs: [0, 0], radius: 2, strength: 4 }))).toBe('layer_wrong_kind');
    expect(code(await w.stroke(HILLS, 'paint', { dabs: [0, 0], radius: 2, material: SAND }))).toBe('layer_wrong_kind');
    expect(code(await w.stroke(9, 'raise', { dabs: [0, 0], radius: 2, strength: 4 }))).toBe('layer_not_found');
    expect(code(await w.stroke(PATHS, 'erase', { dabs: [0, 0], radius: 2 }))).toBe('no_change');
    expect(code(await w.send('editLayer', { command: { v: 1, world: 'other', layer: PATHS, op: 'erase', dabs: [0, 0], radius: 2, rim: 0 } }))).toBe('invalid_args');
    const plain = join(root, `plain${++n}`);
    mkdirSync(join(plain, 'voxels', 'w'), { recursive: true });
    writeVoxelWorld(join(plain, 'voxels', 'w'), { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, ground());
    const other = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? plain : null) });
    const r = await other.command('p', { op: 'editLayer', projectId: 'p', args: { world: 'w', command: { v: 1, world: 'w', layer: HILLS, op: 'raise', dabs: [0, 0], radius: 2, rim: 0, strength: 4 } } });
    expect(code(r)).toBe('layer_not_found');
  });
});

describe('a layer stroke whose compile cannot write', () => {
  it('keeps its undo step; the grid follows once it can, or at the next open', async () => {
    const w = await newWorld();
    const grid0 = bytesOf(w.worldDir, 'grid-0');
    // Every write into the world grid's folder fails; the layer's files and the manifest are written.
    const failGrid = (): void => {
      w.fault.ops = {
        renameFile: (from: string, to: string) => {
          if (to.includes(`${join('w', 'grid-0')}`)) throw new Error('EIO (test)');
          defaultOps.renameFile(from, to);
        },
      };
    };
    failGrid();
    const dug = ok(await w.send('editVoxels', { command: { v: 8, grid: 0, kind: 'fill', min: [0, 2, 0], max: [3, 3, 3], mode: 'dig' } }));
    expect(dug.layers!.queued).toBeGreaterThan(0);
    expect(w.worlds.newestStroke('p', 'w')).toBe(dug.stroke);
    const stuck = await w.worlds.layers.settled('p', 'w');
    expect(stuck!.stats!.failedWrites).toBeGreaterThan(0);
    expect(stuck!.stats!.stopped).toMatch(/compile's write failed/);
    expect(bytesOf(w.worldDir, 'grid-0')).toEqual(grid0);
    expect(readVoxelWorldManifest(w.worldDir).layers!.find((l) => l.id === 1)!.files.length).toBeGreaterThan(0);
    // Writable again: the stroke undoes (its layer emptied, the grid as it was) and redoes (the pit compiled).
    w.fault.ops = null;
    ok(await w.step('undo'));
    expect(readVoxelWorldManifest(w.worldDir).layers!.find((l) => l.id === 1)!.files).toEqual([]);
    expect(bytesOf(w.worldDir, 'grid-0')).toEqual(grid0);
    ok(await w.step('redo'));
    expect(heightOf(await compiled(w.worldDir), 1, 1)).toBe(2 * S);
    // A column stroke under the same fault, then the world opened again by a new backend: the open compiles it.
    failGrid();
    ok(await w.stroke(PATHS, 'paint', { dabs: [20, 20], radius: 2, material: SAND }));
    expect(valueMaterial(topOf(await compiled(w.worldDir), 20, 20).v)).toBe(2);
    w.fault.ops = null;
    const again = new VoxelWorlds({ projectDir: (id) => (id === 'p' ? w.projectDir : null) });
    const opened = await again.layers.settled('p', 'w');
    expect(opened!.stats!.columns).toBeGreaterThan(0);
    expect(valueMaterial(topOf(await compiled(w.worldDir), 20, 20).v)).toBe(SAND);
  });
});
