/**
 * The worlds' draws as a page holds them for a picture that comes later: given to draws that hold nothing, they leave
 * what the batches from the start would have left.
 */
import { describe, expect, it } from 'vitest';

import { chunkDrawBatchTransfer, type ChunkDrawBatch, type ChunkDrawWire, type SeamDrawWire } from './chunk-batch';
import type { FarNodeDraw } from './far-field';
import { DrawnWorlds } from './drawn-worlds';
import { mipNodeKey } from './voxel-mips';
import type { WalkPacked } from './walk-pages';

const surface = (n: number): NonNullable<ChunkDrawWire['ground']> => ({ vertexCount: n, vertices: new Uint8Array(12 * n), indices: new Uint32Array(3 * n) });
const chunk = (cx: number, cy: number, cz: number, more: Partial<ChunkDrawWire> = {}): ChunkDrawWire => ({ cx, cy, cz, kind: 'draw', ground: surface(2), base: surface(1), instances: { count: 0, data: new Uint32Array(0) } as never, solid: -1, cells: new Uint16Array(8).fill(cx), materials: new Uint16Array([1, 2]), ...more });
const batch = (more: Partial<ChunkDrawBatch>): ChunkDrawBatch => ({ world: 'w', edge: 32, chunks: [], swaps: [], sentAt: 0, joinMs: 0, ...more });
const far = (level: number, nx: number, more: Partial<FarNodeDraw> = {}): FarNodeDraw => ({ level, nx, ny: 0, nz: 0, bricks: { bricks: new Uint8Array(4) } as never, ...more });
const packed: WalkPacked = { solid: 0, light: 0, page: new Uint32Array(4) };

/** What draws hold after `batches`, applied in their order as a page's views apply them. */
function drawn(batches: readonly ChunkDrawBatch[]): Record<string, unknown> {
  type Drawn = { chunks: Map<string, Omit<ChunkDrawWire, 'kind'>>; seams: Map<string, SeamDrawWire>; far: Map<string, FarNodeDraw>; rest: Record<string, unknown>; columns: Map<string, unknown> };
  const worlds = new Map<string, Drawn>();
  for (const b of batches) {
    if (b.closed === true) {
      worlds.delete(b.world);
      continue;
    }
    const w: Drawn = worlds.get(b.world) ?? { chunks: new Map(), seams: new Map(), far: new Map(), rest: {}, columns: new Map() };
    worlds.set(b.world, w);
    for (const { kind, ...c } of b.chunks) {
      const key = `${c.level ?? 0}:${c.cx},${c.cy},${c.cz}`;
      const was = w.chunks.get(key);
      if (kind === 'remove') w.chunks.delete(key);
      else if (kind === 'draw') w.chunks.set(key, c);
      else if (was !== undefined) {
        const parts = { shader: ['solid', 'cells', 'materials'], liquid: ['liquid'], gas: ['gas'] }[kind];
        const now = { ...was, ...c } as Record<string, unknown>;
        for (const p of parts) if (!(p in c) && p !== 'materials') delete now[p];
        w.chunks.set(key, now as never);
      }
    }
    for (const s of b.seams ?? []) (s.kind === 'draw' ? w.seams.set(`${s.level}:${s.nx},${s.ny},${s.nz}:${s.face}`, s) : w.seams.delete(`${s.level}:${s.nx},${s.ny},${s.nz}:${s.face}`));
    for (const n of b.far?.removed ?? []) w.far.delete(mipNodeKey(n));
    for (const n of b.far?.added ?? []) w.far.set(mipNodeKey(n), n);
    for (const [name, list, gone] of [['walk', b.walk, 'packed'], ['sky', b.sky, 'heights'], ['cover', b.cover, 'sets']] as const) {
      for (const e of list ?? []) {
        const { [gone]: data, ...at } = e as unknown as Record<string, unknown>;
        const key = `${name}:${Object.values(at).join(',')}`;
        if (data === undefined) w.columns.delete(key);
        else w.columns.set(key, e);
      }
    }
    for (const k of ['place', 'relief', 'nearCover', 'shut', 'walkFeed'] as const) if (b[k] !== undefined) w.rest[k] = b[k];
    for (const k of ['seq', 'fineFade', 'sea'] as const) if (b.far?.[k] !== undefined && b.far[k] !== null) w.rest[k] = b.far[k];
  }
  const sorted = (m: ReadonlyMap<string, unknown>): unknown[] => [...m].sort(([a], [b]) => (a < b ? -1 : 1));
  return Object.fromEntries([...worlds].map(([name, w]) => [name, { chunks: sorted(w.chunks), seams: sorted(w.seams), far: sorted(w.far), columns: sorted(w.columns), rest: w.rest }]));
}

const seam = (kind: 'draw' | 'remove', nx = 0): SeamDrawWire => ({ level: 1, nx, ny: 0, nz: 0, face: 0 as never, kind, ...(kind === 'draw' ? { pieces: [{ origin: [0, 0, 0], ground: surface(1), base: surface(1) }] } : {}) });
const cover = (n: number): ChunkDrawBatch['nearCover'] => ({ min: [0, 0, 0], size: [1, 1, 1], cells: new Uint8Array([n]), levels: new Uint8Array(1) });

/** A game's batches: chunks that come, change in part, are drawn again and go; far nodes, seams, columns and what is told whole. */
const GAME: readonly ChunkDrawBatch[] = [
  batch({ chunks: [chunk(0, 0, 0), chunk(1, 0, 0), chunk(2, 0, 0, { level: 1 }), chunk(5, 0, 0)], relief: { n: 2, radius: 8, foci: [[0, 0, 0]] }, sky: [{ cx: 0, cz: 0, heights: new Int16Array(4) }, { cx: 1, cz: 0, heights: new Int16Array(4).fill(3) }] }),
  batch({ far: { added: [far(3, 0), far(3, 1), far(1, 4, { fine: { cells: new Uint16Array(10) } as never })], removed: [], seq: 1, fineFade: [1, 2], sea: { material: 7, levelM: 0, box: [0, 0, 1, 1], gaps: new Uint16Array(0) } }, nearCover: cover(1) }),
  batch({ chunks: [{ cx: 1, cy: 0, cz: 0, kind: 'shader', solid: 4, materials: new Uint16Array([4]) }, { cx: 0, cy: 0, cz: 0, kind: 'liquid', liquid: { rects: 1 } as never }, { cx: 0, cy: 0, cz: 0, kind: 'gas', gas: { runCount: 1 } as never }, { cx: 9, cy: 0, cz: 0, kind: 'liquid', liquid: { rects: 2 } as never }], seams: [seam('draw'), seam('draw', 3)], walk: [{ level: 0, bx: 0, by: 0, bz: 0, packed }, { level: 0, bx: 1, by: 0, bz: 0, packed }], walkFeed: 6 }),
  batch({ world: 'w#1', chunks: [chunk(0, 0, 0)], place: { world: 'w', grid: 1, position: [10, 0, 0], yawRad: 0.5, box: { minX: 0, minY: 0, minZ: 0, maxX: 3, maxY: 3, maxZ: 3 } } as never, shut: [{ id: 'door', cells: [0, 0, 0] }] }),
  batch({ chunks: [{ cx: 0, cy: 0, cz: 0, kind: 'liquid' }, { cx: 5, cy: 0, cz: 0, kind: 'remove' }, { level: 1, cx: 2, cy: 0, cz: 0, kind: 'remove' }, chunk(2, 0, 0, { level: 1, solid: 3 })], seams: [seam('remove', 3)], far: { added: [far(3, 1)], removed: [{ level: 3, nx: 0, ny: 0, nz: 0 }], seq: 2 }, nearCover: cover(2), cover: [{ cx: 0, cz: 0, sets: [{ points: { count: 1, data: new Float32Array(4) } } as never] }, { cx: 1, cz: 0, sets: [{ points: { count: 1, data: new Float32Array(4) } } as never] }] }),
  batch({ cover: [{ cx: 1, cz: 0 }], sky: [{ cx: 1, cz: 0 }], walk: [{ level: 0, bx: 1, by: 0, bz: 0 }], walkFeed: 6 }),
  batch({ world: 'gone', chunks: [chunk(0, 0, 0)] }),
  batch({ world: 'gone', closed: true }),
];

const worldsOf = (batches: readonly ChunkDrawBatch[]): DrawnWorlds => {
  const h = new DrawnWorlds();
  for (const b of batches) h.take(b);
  return h;
};

describe("the worlds' draws held for a later picture", () => {
  it('are, given to draws that hold nothing, what the batches from the start leave', () => {
    const h = worldsOf(GAME);
    expect(h.worlds()).toEqual(['w', 'w#1']);
    expect(drawn(h.batches([0, 0, 0], 6))).toEqual(drawn(GAME));
    // The buffers are the batches' own: none is copied.
    const own = new Set(GAME.flatMap(chunkDrawBatchTransfer));
    expect(h.batches([0, 0, 0], 6).flatMap(chunkDrawBatchTransfer).every((b) => own.has(b))).toBe(true);
  });

  it('come far field first, then nearest the eye outwards, and the near cover with the last of the near field', () => {
    const chunks = Array.from({ length: 60 }, (_, i) => chunk(i, 0, 0));
    const h = worldsOf([batch({ chunks, nearCover: cover(1), far: { added: [far(3, 0)], removed: [], seq: 1 } })]);
    const given = h.batches([(45 + 0.5) * 16, 0, 0], 0);
    const order = given.flatMap((b) => b.chunks.map((c) => c.cx));
    expect(order.slice(0, 5)).toEqual([45, 44, 46, 43, 47]);
    expect(Math.max(...given.map((b) => b.chunks.length))).toBeLessThan(20);
    const at = (has: (b: ChunkDrawBatch) => boolean): number => given.map(has).lastIndexOf(true);
    expect(at((b) => b.far !== undefined)).toBeLessThan(given.findIndex((b) => b.chunks.length > 0));
    expect(at((b) => b.nearCover !== undefined)).toBeGreaterThan(at((b) => b.chunks.length > 0));
  });

  it("carry the walk's blocks only for draws that read them, by those draws' own feed", () => {
    const h = worldsOf(GAME);
    expect(h.batches([0, 0, 0], 0).some((b) => b.walk !== undefined)).toBe(false);
    expect(h.walks(2).map((b) => [b.world, b.walkFeed, b.walk?.length])).toEqual([['w', 2, 1]]);
    // Asked for by another feed the page gets every block again: those of the last one are gone.
    h.take(batch({ walk: [{ level: 1, bx: 4, by: 0, bz: 0, packed }], walkFeed: 7 }));
    expect(h.walks(2).flatMap((b) => b.walk ?? []).map((k) => [k.level, k.bx])).toEqual([[1, 4]]);
  });

  it('count what only they keep, down to nothing when the worlds close', () => {
    const h = worldsOf(GAME);
    const before = h.bytes;
    expect(before).toBeGreaterThan(0);
    h.take(batch({ chunks: [chunk(7, 0, 0)] }));
    expect(h.bytes - before).toBe(24 + 24 + 12 + 12 + 16);
    h.take(batch({ chunks: [{ cx: 7, cy: 0, cz: 0, kind: 'remove' }] }));
    expect(h.bytes).toBe(before);
    for (const world of h.worlds()) h.take(batch({ world, closed: true }));
    expect(h.bytes).toBe(0);
    expect(h.batches([0, 0, 0], 1)).toEqual([]);
  });
});
