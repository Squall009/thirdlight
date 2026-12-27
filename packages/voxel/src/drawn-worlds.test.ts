/**
 * The worlds' draws as a page holds them for a picture that comes later: given to draws that hold nothing, they leave
 * what the batches from the start would have left.
 */
import { describe, expect, it } from 'vitest';

import { chunkDrawBatchTransfer, type ChunkDrawBatch, type ChunkDrawWire, type SeamDrawWire } from './chunk-batch';
import type { FarNodeDraw } from './far-field';
import { DrawnWorlds, type PictureWorlds } from './drawn-worlds';
import { inViewPart, type ViewPart } from './view-parts';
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

/** What a picture of the only view is given of them. */
const given = (h: DrawnWorlds): Pick<PictureWorlds, 'whole' | 'walks'> => {
  const p = h.picture('main');
  return { whole: (eye, feed) => p.whole(eye, feed), walks: (feed) => p.walks(feed) };
};

describe("the worlds' draws held for a later picture", () => {
  it('are, given to draws that hold nothing, what the batches from the start leave', () => {
    const h = worldsOf(GAME);
    expect(h.worlds()).toEqual(['w', 'w#1']);
    const { whole } = given(h);
    expect(drawn(whole([0, 0, 0], 6))).toEqual(drawn(GAME));
    // The buffers are the batches' own: none is copied.
    const own = new Set(GAME.flatMap(chunkDrawBatchTransfer));
    expect(whole([0, 0, 0], 6).flatMap(chunkDrawBatchTransfer).every((b) => own.has(b))).toBe(true);
  });

  it('come far field first, then nearest the eye outwards, and the near cover with the last of the near field', () => {
    const chunks = Array.from({ length: 60 }, (_, i) => chunk(i, 0, 0));
    const h = worldsOf([batch({ chunks, nearCover: cover(1), far: { added: [far(3, 0)], removed: [], seq: 1 } })]);
    const all = given(h).whole([(45 + 0.5) * 16, 0, 0], 0);
    const order = all.flatMap((b) => b.chunks.map((c) => c.cx));
    expect(order.slice(0, 5)).toEqual([45, 44, 46, 43, 47]);
    expect(Math.max(...all.map((b) => b.chunks.length))).toBeLessThan(20);
    const at = (has: (b: ChunkDrawBatch) => boolean): number => all.map(has).lastIndexOf(true);
    expect(at((b) => b.far !== undefined)).toBeLessThan(all.findIndex((b) => b.chunks.length > 0));
    expect(at((b) => b.nearCover !== undefined)).toBeGreaterThan(at((b) => b.chunks.length > 0));
  });

  it("carry the walk's blocks only for draws that read them, by those draws' own feed", () => {
    const h = worldsOf(GAME);
    const { whole, walks } = given(h);
    expect(whole([0, 0, 0], 0).some((b) => b.walk !== undefined)).toBe(false);
    expect(walks(2).map((b) => [b.world, b.walkFeed, b.walk?.length])).toEqual([['w', 2, 1]]);
    // Asked for by another feed the page gets every block again: those of the last one are gone.
    h.take(batch({ walk: [{ level: 1, bx: 4, by: 0, bz: 0, packed }], walkFeed: 7 }));
    expect(walks(2).flatMap((b) => b.walk ?? []).map((k) => [k.level, k.bx])).toEqual([[1, 4]]);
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
    expect(given(h).whole([0, 0, 0], 1)).toEqual([]);
  });
});

/** A seeded sequence (0 to 1): the same world every run. */
function sequence(seed: number): () => number {
  let a = seed;
  return () => {
    a = (Math.imul(a, 1664525) + 1013904223) >>> 0;
    return a / 2 ** 32;
  };
}

/** What stands in a part of what draws hold (`drawn`'s): the near field's by where it is, the rest whatever that is. */
function within(all: Record<string, unknown>, part: ViewPart | null): unknown {
  const { w } = all as Record<string, { chunks: [string, { level?: number; cx: number; cz: number }][]; seams: [string, SeamDrawWire][]; far: unknown; columns: [string, Record<string, number>][]; rest: Record<string, unknown> }>;
  if (w === undefined) return undefined;
  const there = (x: number, z: number, side: number): boolean => inViewPart(part, x * side, z * side, side);
  return {
    chunks: w.chunks.filter(([, c]) => there(c.cx, c.cz, 32 * 2 ** (c.level ?? 0))),
    seams: w.seams.filter(([, c]) => there(c.nx, c.nz, 32 * 2 ** c.level)),
    far: w.far,
    columns: w.columns.filter(([key, c]) => key.startsWith('sky') || (key.startsWith('walk') ? there(c['bx']!, c['bz']!, 32 * 2 ** c['level']!) : there(c['cx']!, c['cz']!, 32))),
    rest: Object.fromEntries(Object.entries(w.rest).filter(([k]) => k !== 'nearCover' && k !== 'walkFeed')),
  };
}

describe("each picture's part of them", () => {
  const part = (view: string, x: number, z: number, reach: number): ViewPart => ({ view, at: [x, z], reach });

  it('is every batch as it came while one view looks', () => {
    const h = new DrawnWorlds();
    const p = h.picture('main');
    for (const b of GAME) {
      h.take(b);
      expect(p.of(b)).toBe(b);
    }
  });

  it("is what of the worlds stands in its view's part, whatever comes, changes and goes as the views walk", () => {
    const next = sequence(7);
    const any = (n: number): number => Math.floor(next() * n);
    const h = new DrawnWorlds();
    const all: ChunkDrawBatch[] = [];
    const pictures = new Map(['main', 'player-2'].map((v) => [v, { worlds: h.picture(v), sent: [] as ChunkDrawBatch[] }]));
    const parts = new Map<string, ViewPart>();
    const check = (note: string): void => {
      for (const [view, p] of pictures) expect(within(drawn(p.sent), null), `${note}, ${view}`).toEqual(within(drawn(all), parts.size === 0 ? null : (parts.get(view) ?? part(view, 1e9, 0, 0))));
    };
    for (let step = 0; step < 240; step++) {
      const level = any(3);
      const at = (): [number, number] => [any(24 >> level), any(24 >> level)];
      const chunks = Array.from({ length: any(12) }, (): ChunkDrawWire => {
        const [cx, cz] = at();
        const kind = (['draw', 'draw', 'draw', 'remove', 'shader', 'liquid', 'gas'] as const)[any(7)]!;
        if (kind === 'draw') return chunk(cx, 0, cz, { level, solid: step });
        return { level, cx, cy: 0, cz, kind, ...(kind === 'shader' ? { solid: step } : kind === 'liquid' ? { liquid: { rects: step } as never } : kind === 'gas' ? { gas: { runCount: step } as never } : {}) };
      });
      const some = <T>(make: (x: number, z: number) => T): T[] => Array.from({ length: any(4) }, () => make(...at()));
      // The views come after a while, one walks, one jumps, and the second leaves and comes back.
      const told = step >= 20 && next() < 0.4;
      if (told) {
        parts.set('main', part('main', step * 4, any(3) * 16, 200));
        if (step < 120 || step > 160) parts.set('player-2', part('player-2', any(768), 384, 32 + any(6) * 32));
        else parts.delete('player-2');
      }
      const b = batch({
        chunks,
        seams: some((nx, nz) => ({ level: level + 1, nx: nx >> 1, ny: 0, nz: nz >> 1, face: any(6) as never, kind: next() < 0.6 ? 'draw' : 'remove', ...{ pieces: [] } })),
        walk: some((bx, bz) => ({ level, bx, by: 0, bz, ...(next() < 0.6 ? { packed: { ...packed, solid: step } } : {}) })),
        walkFeed: 1,
        cover: some((cx, cz) => ({ cx, cz, ...(next() < 0.6 ? { sets: [{ n: step } as never] } : {}) })),
        sky: some((cx, cz) => ({ cx, cz, ...(next() < 0.6 ? { heights: new Int16Array(1).fill(step) } : {}) })),
        far: { added: [far(3, any(8), { sky: step } as never)], removed: [], seq: step },
        ...(told ? { parts: [...parts.values()].map((p) => ({ ...p })) } : {}),
      });
      h.take(b);
      all.push(b);
      for (const p of pictures.values()) p.sent.push(p.worlds.of(b));
      check(`step ${step}`);
      // The second player's picture is made anew with them at the end of their absence, from what there is then.
      if (step === 160) pictures.set('player-2', { worlds: h.picture('player-2'), sent: [] });
      if (step === 160) pictures.get('player-2')!.sent.push(...pictures.get('player-2')!.worlds.whole([0, 0, 0], 1));
    }
  });

  it('is given where its own near field draws, with a later picture the last of it, and counts as whole from then on', () => {
    const h = new DrawnWorlds();
    const p = h.picture('player-2');
    const send = (b: ChunkDrawBatch): ChunkDrawBatch => (h.take(b), p.of(b));
    send(batch({ chunks: [chunk(0, 0, 0), chunk(20, 0, 0)], nearCover: cover(1) }));
    expect(p.covered()).toEqual(['w']);
    // The parts are told, their covers when the draws are all there.
    const parts = [part('main', 0, 0, 100), part('player-2', 640, 0, 100)];
    const split = send(batch({ parts }));
    expect([split.chunks.map((c) => [c.kind, c.cx]), split.nearCover, split.parts]).toEqual([[['remove', 0]], undefined, undefined]);
    expect(p.covered()).toEqual([]);
    expect(send(batch({ parts: [{ ...parts[0]!, nearCover: cover(3)! }, { ...parts[1]!, nearCover: cover(4)! }] })).nearCover).toEqual(cover(4));
    expect(send(batch({ parts: [{ ...parts[0]!, nearCover: cover(5)! }, parts[1]!] })).nearCover).toBeUndefined();
    expect(p.covered()).toEqual(['w']);
    const later = h.picture('main').whole([0, 0, 0], 0);
    expect([later.flatMap((b) => b.chunks).map((c) => c.cx), later.at(-1)!.nearCover]).toEqual([[0], cover(5)]);
    // A picture whose view no part names yet draws nothing near.
    const early = h.picture('player-3');
    expect([early.whole([0, 0, 0], 0).flatMap((b) => b.chunks), early.covered()]).toEqual([[], []]);
    h.take(batch({ parts: [...parts, part('player-3', 640, 0, 40)] }));
    expect(early.of(batch({ parts: [...parts, part('player-3', 640, 0, 40)] })).chunks.map((c) => [c.kind, c.cx])).toEqual([['draw', 20]]);
  });

  it('starts again with the worlds when the page lost what it drew', () => {
    const h = new DrawnWorlds();
    const p = h.picture('main');
    const parts = [part('main', 0, 0, 100), part('player-2', 640, 0, 100)];
    const all = batch({ chunks: [chunk(0, 0, 0), chunk(20, 0, 0)], parts });
    const send = (b: ChunkDrawBatch): number[] => (h.take(b), p.of(b).chunks.map((c) => c.cx));
    expect(send(all)).toEqual([0]);
    h.clear();
    expect(send(all)).toEqual([0]);
  });
});
