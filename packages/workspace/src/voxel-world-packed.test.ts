/**
 * Chunks given to a world's region files as a thread packed them (a layer
 * compile's), over real files opened on demand: the files come out byte for
 * byte as when the same chunks go through memory, a file is not loaded for
 * them, one loaded already shows them, and a save that fails leaves nothing
 * of them behind.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chunkGrid, createWorldStore, recordValue, SHAPE_FULL, valueOf, VOXEL_ROLE, type PaletteStore, type RegionEntry, type VoxelRecord } from '@thirdlight/voxel';
import { afterAll, describe, expect, it } from 'vitest';
import { RegionWorld, storeEntry, type WorldDirOptions } from './voxel-world-files';
import { defaultOps } from './write';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
const grid = chunkGrid(32);
const OPTS: WorldDirOptions = { grid, worldId: new Uint8Array(16).fill(5), layout: 'stacked', footprint: 512 };
const cell = (material: number): VoxelRecord => ({ material, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 });
const ground = (material: number): number => recordValue(material, VOXEL_ROLE.terrain, SHAPE_FULL, 0);
const rec: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
const at = (s: PaletteStore, x: number, y: number, z: number): number => valueOf(s.voxelAt(x, y, z, rec));

/** One chunk of `material` up to row `top`, with a step in it. */
function slab(s: PaletteStore, cx: number, cy: number, cz: number, material: number, top: number): void {
  for (let x = 0; x < 32; x++) for (let z = 0; z < 32; z++) for (let y = 0; y < top + (x > 15 ? 2 : 0); y++) s.setVoxel(cx * 32 + x, cy * 32 + y, cz * 32 + z, cell(material));
}

/** A world of two region files (chunks 0 … 2 of the first, one of the second), opened on demand. */
function world(): { dir: string; names: string[]; open: () => RegionWorld } {
  const dir = mkdtempSync(join(tmpdir(), 'tl-packed-'));
  roots.push(dir);
  const s = createWorldStore(grid);
  for (const cx of [0, 1, 2, 16]) slab(s, cx, 0, 0, 1, 4);
  const names = RegionWorld.create(dir, OPTS, s).listedRegions();
  expect(names).toEqual(['r.0.0.0.vxr', 'r.1.0.0.vxr']);
  return { dir, names, open: () => RegionWorld.scan(dir, OPTS, names) };
}

/** What a thread answers for the chunks of a store: each packed as its region file holds it. */
function packed(chunks: ReadonlyArray<readonly [number, number, number]>, fill: (s: PaletteStore) => void): { at: { cx: number; cy: number; cz: number }; entry: RegionEntry | null }[] {
  const s = createWorldStore(grid);
  fill(s);
  return chunks.map(([cx, cy, cz]) => ({ at: { cx, cy, cz }, entry: storeEntry(s, { cx, cy, cz }) }));
}

const bytesOf = (dir: string, names: readonly string[]): Record<string, string | null> => Object.fromEntries(names.map((n) => [n, existsSync(join(dir, n)) ? readFileSync(join(dir, n)).toString('base64') : null]));

describe('chunks put into region files as they were packed', () => {
  it('make the files the same edits through memory make, the other chunks carried over, and load none', async () => {
    const ALL = ['r.0.0.0.vxr', 'r.1.0.0.vxr', 'r.2.0.0.vxr'];
    // A chunk changed, one gone, one new in a file there; the second file's only chunk gone; a third file made.
    const fill = (s: PaletteStore): void => {
      slab(s, 0, 0, 0, 3, 9);
      slab(s, 5, 0, 1, 2, 6);
      slab(s, 32, 0, 0, 4, 3);
    };
    const chunks = [[0, 0, 0], [1, 0, 0], [5, 0, 1], [16, 0, 0], [32, 0, 0]] as const;
    const a = world();
    const given = a.open();
    for (const c of packed(chunks, fill)) expect(given.putPacked(c.at, c.entry)).toBeNull();
    given.save();
    expect(given.counters.loads).toBe(0);

    const b = world();
    const edited = b.open();
    await edited.ensure(chunks.map(([cx, cy, cz]) => ({ cx, cy, cz })));
    for (const [cx, cy, cz] of chunks) edited.store.dropChunk(cx, cy, cz);
    fill(edited.store);
    edited.markEdited(chunks.map(([cx, cy, cz]) => ({ cx, cy, cz })));
    edited.save();
    expect(edited.counters.loads).toBe(2);

    expect(bytesOf(a.dir, ALL)).toEqual(bytesOf(b.dir, ALL));
    expect(given.listedRegions()).toEqual(['r.0.0.0.vxr', 'r.2.0.0.vxr']);
    // Read when asked for: the new file and the changed one as any other.
    await given.ensure([{ cx: 0, cy: 0, cz: 0 }, { cx: 32, cy: 0, cz: 0 }]);
    expect([at(given.store, 3, 8, 3), at(given.store, 40, 0, 3), at(given.store, 70, 3, 3), at(given.store, 1030, 2, 3)]).toEqual([ground(3), 0, ground(1), ground(4)]);
    // Nothing is left to write.
    expect(given.save()).toEqual({ files: 0, bytes: 0, repacked: 0 });
  });

  it('show at once in a file loaded already, and in a new one whose cells are read before the save; an edit of one takes its place', async () => {
    const w = world().open();
    await w.ensure([{ cx: 0, cy: 0, cz: 0 }]);
    const [near, far] = packed([[1, 0, 0], [32, 0, 0]], (s) => (slab(s, 1, 0, 0, 3, 9), slab(s, 32, 0, 0, 4, 3)));
    const back = w.putPacked(near!.at, near!.entry, true);
    const none = w.putPacked(far!.at, far!.entry, true);
    expect([at(w.store, 40, 8, 3), at(w.store, 1030, 2, 3), w.loaded(0, 32, 0, 0)]).toEqual([ground(3), ground(4), true]);
    w.edit({ v: 8, grid: 0, kind: 'fill', min: [40, 8, 3], max: [40, 8, 3], mode: 'dig' } as Parameters<RegionWorld['edit']>[0]);
    w.save();
    const read = (await RegionWorld.open(w.dir, OPTS, w.listedRegions())).world;
    expect([at(read.store, 40, 8, 3), at(read.store, 41, 8, 3), at(read.store, 1030, 2, 3)]).toEqual([0, ground(3), ground(4)]);
    // What each answered puts the cells before back.
    w.undo([back!, none!]);
    expect([at(w.store, 40, 3, 3), at(w.store, 40, 8, 3), at(w.store, 1030, 2, 3)]).toEqual([ground(1), 0, 0]);
  });

  it('leave nothing behind when their save fails: the files, what is read of them and what the next save writes', async () => {
    const { dir, names, open } = world();
    const w = open();
    const was = bytesOf(dir, names);
    const chunks = packed([[0, 0, 0], [32, 0, 0], [33, 0, 0]], (s) => (slab(s, 0, 0, 0, 3, 9), slab(s, 32, 0, 0, 4, 3), slab(s, 33, 0, 0, 4, 3)));
    for (const c of chunks) w.putPacked(c.at, c.entry);
    const full = { ...defaultOps, openTempFile: () => { throw Object.assign(new Error('no space left'), { code: 'ENOSPC' }); } };
    expect(w.commitAll(w.prepareSaves(), [], full).ok).toBe(false);
    w.dropPacked(chunks.map((c) => c.at));
    expect(w.save()).toEqual({ files: 0, bytes: 0, repacked: 0 });
    expect([bytesOf(dir, names), w.listedRegions(), w.tracker.dirty().length]).toEqual([was, names, 0]);
    await w.ensure([{ cx: 0, cy: 0, cz: 0 }, { cx: 32, cy: 0, cz: 0 }]);
    expect([at(w.store, 3, 3, 3), at(w.store, 3, 8, 3), at(w.store, 1030, 2, 3), w.damagedRegions.size]).toEqual([ground(1), 0, 0, 0]);
    // Given again, they are written.
    for (const c of chunks) w.putPacked(c.at, c.entry);
    w.save();
    expect(w.listedRegions()).toEqual([...names, 'r.2.0.0.vxr']);
  });
});
