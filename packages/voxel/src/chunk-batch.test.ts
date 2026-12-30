/**
 * The draw batcher's budget bookkeeping: what the page reports for a chunk
 * it draws is the chunk's mesh part, and a draw taken away from a chunk that
 * stays resident takes its part with it.
 */
import { describe, expect, it } from 'vitest';
import { ChunkDrawBatcher, chunkDrawBatchTransfer, MESH_PART, type ChunkDrawBatch, type ChunkDrawFeed } from './chunk-batch';
import { joinChangedSurfaces, type JoinedDraw } from './chunk-join';
import { chunkGrid } from './coords';
import { MESH_CHANGED } from './derived-changes';
import type { DerivedData } from './derived-data';
import { ALL_DERIVED_PARTS, DERIVED_PART } from './record';
import type { StreamEvent } from './voxel-streamer';
import type { FarEvent } from './far-field';
import { NEAR_COVER_EDGE, NEAR_COVER_HIDDEN, NEAR_LEVEL_NONE } from './near-cover';
import { packSeeThroughFocus } from './see-through-cells';
import type { GridPlaceWire } from './grid-place';

function feed(): { feed: ChunkDrawFeed; emit(e: StreamEvent): void; parts: Map<string, number>; joins: Map<string, JoinedDraw | null> } {
  const grid = chunkGrid(32);
  let listener: ((e: StreamEvent) => void) | null = null;
  const parts = new Map<string, number>();
  const joins = new Map<string, JoinedDraw | null>();
  return {
    parts,
    joins,
    emit: (e) => listener?.(e),
    feed: {
      grid,
      pieces: { gpuBytes: 0 },
      on: (l) => void (listener = l),
      joinedChunk: (cx, cy, cz) => joins.get(`${cx},${cy},${cz}`) ?? null,
      setPart: (cx, cy, cz, part, bytes) => {
        const k = `${cx},${cy},${cz}:${part}`;
        if (bytes > 0) parts.set(k, bytes);
        else parts.delete(k);
        return true;
      },
    },
  };
}

/** What a chunk's event says when `changed` (DERIVED_PART bits) is another than it was, somewhere in it. */
const news = (changed: number) => ({ shaderOnly: (changed & DERIVED_PART.mesh) === 0, reliefOnly: false, parts: changed, changed, within: { minX: 0, minY: 0, minZ: 0, maxX: 31, maxY: 31, maxZ: 31 }, surfaces: new Map<number, number>() });

const surface = { vertexCount: 3, vertices: new Uint8Array(36), indices: new Uint32Array([0, 1, 2]) };
const draw = { edge: 32, ground: surface, base: surface, instances: { count: 0, data: new Uint32Array(0) }, solid: 1, side: 34, liquid: null, gas: null } as unknown as JoinedDraw;

describe('ChunkDrawBatcher', () => {
  it("sets a resident chunk's mesh part to 0 when its draw is removed (nothing derived with assembly any more)", () => {
    const f = feed();
    const sent: ChunkDrawBatch[] = [];
    let flush: () => void = () => {};
    const b = new ChunkDrawBatcher('w', f.feed, 16, (x) => sent.push(x), (fn) => (flush = fn));
    f.joins.set('1,0,2', draw);
    f.emit({ type: 'chunk', cx: 1, cy: 0, cz: 2, ...news(ALL_DERIVED_PARTS) });
    flush();
    expect(sent.at(-1)!.chunks.map((c) => c.kind)).toEqual(['draw']);
    b.drawn([1, 0, 2, 4096], 0, 5000);
    expect(f.parts.get(`1,0,2:${MESH_PART}`)).toBe(4096);
    // The kit meshes' bytes the page reports with its draws go to the streamer's budget.
    expect(f.feed.pieces!.gpuBytes).toBe(5000);
    // Its sections no longer join to anything: the page drops the draw and the budget its bytes.
    f.joins.set('1,0,2', null);
    f.emit({ type: 'chunk', cx: 1, cy: 0, cz: 2, ...news(ALL_DERIVED_PARTS) });
    flush();
    expect(sent.at(-1)!.chunks.map((c) => c.kind)).toEqual(['remove']);
    expect(f.parts.has(`1,0,2:${MESH_PART}`)).toBe(false);
    // A late report for the removed draw counts nothing.
    b.drawn([1, 0, 2, 4096], 0);
    expect(f.parts.has(`1,0,2:${MESH_PART}`)).toBe(false);
  });

  it('hands on where in a chunk the surfaces of its materials lie, with its draw and with a repaint', () => {
    const f = feed();
    const sent: ChunkDrawBatch[] = [];
    let flush: () => void = () => {};
    const b = new ChunkDrawBatcher('w', f.feed, 16, (x) => sent.push(x), (fn) => (flush = fn));
    f.joins.set('1,0,2', { ...draw, materials: Uint16Array.of(3, 9), boxes: Uint8Array.of(1, 0, 0, 0, 0, 4, 4, 4) });
    f.emit({ type: 'chunk', cx: 1, cy: 0, cz: 2, ...news(ALL_DERIVED_PARTS) });
    flush();
    f.joins.set('1,0,2', { ...draw, materials: Uint16Array.of(3, 9), boxes: Uint8Array.of(1, 0, 0, 0, 0, 5, 5, 5) });
    f.emit({ type: 'chunk', cx: 1, cy: 0, cz: 2, ...news(DERIVED_PART.shader) });
    flush();
    expect(sent.flatMap((x) => x.chunks).map((c) => [c.kind, [...('boxes' in c ? c.boxes! : [])]])).toEqual([['draw', [1, 0, 0, 0, 0, 4, 4, 4]], ['shader', [1, 0, 0, 0, 0, 5, 5, 5]]]);
    b.close();
  });

  it('sends of a chunk derived again what came out another: nothing, some sections’ surfaces, a part, or all of it', () => {
    const f = feed();
    const asked: Array<number | undefined> = [];
    const bare = { vertexCount: 0, vertices: new Uint8Array(0), indices: new Uint16Array(0) };
    const sections = [0, 1, 2, 3, 4, 5, 6, 7].map((id) => (id === 3 ? ({ edge: 16, ground: surface, base: bare } as unknown as DerivedData) : null));
    const ground = { shaderOnly: false, surfaces: new Map([[3, MESH_CHANGED.ground]]) };
    const patch = joinChangedSurfaces(sections, ground.surfaces)!;
    expect(patch.map((s) => [s.id, s.ground?.vertexCount, s.base])).toEqual([[3, 3, undefined]]);
    let tellsApart = true;
    const from: ChunkDrawFeed = {
      ...f.feed,
      joinedChunk: (cx, cy, cz, _times, _cells, parts) => {
        asked.push(parts);
        return f.joins.get(`${cx},${cy},${cz}`) ?? null;
      },
      sectionResults: () => (tellsApart ? sections : null),
    };
    const sent: ChunkDrawBatch[] = [];
    let flush: () => void = () => {};
    const b = new ChunkDrawBatcher('w', from, 16, (x) => sent.push(x), (fn) => (flush = fn));
    const after = (changed: number, more: Partial<ReturnType<typeof news>> = {}): ChunkDrawBatch['chunks'] => {
      const before = sent.length;
      asked.length = 0;
      f.emit({ type: 'chunk', cx: 1, cy: 0, cz: 2, ...news(changed), ...more });
      flush();
      return sent.length === before ? [] : sent.at(-1)!.chunks;
    };
    const { mesh, shader, liquid, collision, nav } = DERIVED_PART;
    f.joins.set('1,0,2', { ...draw, sections: new Uint32Array(32).fill(3) });
    // Its first draw is all of it, by its sections.
    expect(after(ALL_DERIVED_PARTS).map((c) => [c.kind, c.sections?.length, c.within])).toEqual([['draw', 32, undefined]]);
    // What is not drawn is not sent.
    expect(after(collision | nav, { shaderOnly: false })).toEqual([]);
    expect(asked).toEqual([]);
    // A surface of one section, with the shader data and the liquid where they are others too; nothing else is joined.
    expect(after(mesh | MESH_CHANGED.ground | collision, ground)).toEqual([{ cx: 1, cy: 0, cz: 2, kind: 'surface', within: news(0).within, surfaces: patch }]);
    expect(after(mesh | MESH_CHANGED.ground | shader | liquid, ground).map((c) => [c.kind, c.solid, c.surfaces])).toEqual([['surface', 1, patch], ['liquid', undefined, undefined]]);
    expect(asked).toEqual([shader | liquid]);
    // Its buffers go with the message.
    const went = sent.at(-1)!.chunks[0]!.surfaces![0]!.ground!;
    expect(chunkDrawBatchTransfer(sent.at(-1)!)).toEqual(expect.arrayContaining([went.vertices.buffer, went.indices.buffer]));
    // A repaint leaves the pieces' kits until the chunk is derived, which may come out as it was: then the page is told.
    expect(after(shader).map((c) => c.kind)).toEqual(['shader']);
    expect(after(0, { shaderOnly: false }).map((c) => [c.kind, c.solid, c.surfaces])).toEqual([['surface', 1, []]]);
    expect(after(0, { shaderOnly: false })).toEqual([]);
    // Other pieces, or sections that cannot stand in, make it another draw, which is told where it differs.
    expect(after(mesh | MESH_CHANGED.ground | MESH_CHANGED.pieces, ground).map((c) => [c.kind, c.within])).toEqual([['draw', news(0).within]]);
    tellsApart = false;
    expect(after(mesh | MESH_CHANGED.ground, ground).map((c) => c.kind)).toEqual(['draw']);
    // One that came without its sections has none to put others in.
    tellsApart = true;
    f.joins.set('1,0,2', draw);
    expect(after(mesh | MESH_CHANGED.pieces, ground).map((c) => c.kind)).toEqual(['draw']);
    expect(after(mesh | MESH_CHANGED.ground, ground).map((c) => c.kind)).toEqual(['draw']);
    b.close();
  });

  it('sends where the near field draws, by chunk and eroded by one, with the far field, and only when it changed', () => {
    const f = feed();
    const drawn: Array<{ level: number; nx: number; ny: number; nz: number }> = [];
    const farListeners: Array<(e: FarEvent) => void> = [];
    const levels = { lod: { drawn: { drawn: () => true, nodes: () => drawn } }, derivedOf: () => null, seams: { seamOf: () => null }, gpuBytes: 0 };
    const withFar: ChunkDrawFeed = { ...f.feed, mips: levels, far: { on: (l) => void farListeners.push(l), gpuBytes: 0 } };
    const sent: ChunkDrawBatch[] = [];
    let flush: () => void = () => {};
    new ChunkDrawBatcher('w', withFar, 16, (x) => sent.push(x), (fn) => (flush = fn));
    // A 4 × 4 × 4 block of chunks at level 0 and one level-1 node (2 chunks a side) beside it on x.
    for (let x = 0; x < 4; x++) for (let y = 0; y < 4; y++) for (let z = 0; z < 4; z++) drawn.push({ level: 0, nx: x, ny: y, nz: z });
    drawn.push({ level: 1, nx: 2, ny: 0, nz: 0 });
    f.emit({ type: 'levels', reason: 'swap', added: drawn, removed: [] });
    flush();
    const c = sent.at(-1)!.nearCover!;
    expect(c.min).toEqual([0, 0, 0]);
    expect(c.size).toEqual([6, 4, 4]);
    const at = (x: number, y: number, z: number): number => c.cells[x + c.size[0] * (y + c.size[1] * z)]!;
    // Only chunks drawn with every chunk round them drawn too: the edge ring is the far field's to overlap.
    const inner: string[] = [];
    const edge: string[] = [];
    for (let x = 0; x < 6; x++) for (let y = 0; y < 4; y++) for (let z = 0; z < 4; z++) {
      if (at(x, y, z) === NEAR_COVER_HIDDEN) inner.push(`${x},${y},${z}`);
      else if (at(x, y, z) === NEAR_COVER_EDGE) edge.push(`${x},${y},${z}`);
      else expect(at(x, y, z), `${x},${y},${z} not drawn`).toBe(0);
    }
    // The level-1 node's chunks are only two high, so the block's x = 3 layer has undrawn chunks round it.
    expect(inner).toEqual(['1,1,1', '1,1,2', '1,2,1', '1,2,2', '2,1,1', '2,1,2', '2,2,1', '2,2,2']);
    // The rest of the drawn chunks are the edge ring, where the far field draws behind the near field: the block's
    // 64 and the node's 8, less the 8 inside.
    expect(edge.length).toBe(64 + 8 - 8);
    expect(edge).toContain('5,1,1');
    expect(edge).not.toContain('5,2,1');
    // Nothing changed: no cover again; a far event goes out in a batch of its own.
    f.emit({ type: 'levels', reason: 'swap', added: [], removed: [] });
    const mesh = { vertexCount: 0, vertices: new Uint8Array(0), indices: new Uint16Array(0), skirtTriangles: 0 };
    for (const l of farListeners) l({ type: 'far', seq: 1, added: [{ level: 2, nx: 5, ny: 0, nz: 0, mesh }], removed: [] });
    flush();
    expect(sent.at(-1)!.nearCover).toBeUndefined();
    expect(sent.at(-1)!.far!.added.map((a) => [a.level, a.nx])).toEqual([[2, 5]]);
  });
  it('carries the level each chunk is drawn at (the one mask), with or without a far field', () => {
    const f = feed();
    const drawn: Array<{ level: number; nx: number; ny: number; nz: number }> = [{ level: 0, nx: 0, ny: 0, nz: 0 }, { level: 0, nx: 1, ny: 0, nz: 0 }, { level: 1, nx: 1, ny: 0, nz: 0 }, { level: 2, nx: 1, ny: 0, nz: 0 }];
    const levels = { lod: { drawn: { drawn: () => true, nodes: () => drawn } }, derivedOf: () => null, seams: { seamOf: () => null }, gpuBytes: 0 };
    const sent: ChunkDrawBatch[] = [];
    let flush: () => void = () => {};
    // No far field: the stamped models' cut reads the mask all the same.
    new ChunkDrawBatcher('w', { ...f.feed, mips: levels }, 16, (x) => sent.push(x), (fn) => (flush = fn));
    f.emit({ type: 'levels', reason: 'swap', added: drawn, removed: [] });
    flush();
    const c = sent.at(-1)!.nearCover!;
    expect([c.min, c.size]).toEqual([[0, 0, 0], [8, 4, 4]]);
    const at = (x: number, y: number, z: number): number => c.levels[x + c.size[0] * (y + c.size[1] * z)]!;
    expect([at(0, 0, 0), at(1, 0, 0), at(2, 1, 1), at(3, 0, 1), at(4, 3, 3), at(7, 0, 0), at(0, 1, 0), at(2, 2, 0)]).toEqual([0, 0, 1, 1, 2, 2, NEAR_LEVEL_NONE, NEAR_LEVEL_NONE]);
  });

  it("says each view's part of the near field and where that draws, once several look, and tells a view that comes back again", () => {
    const f = feed();
    const drawn = [0, 1, 2, 3, 20, 21, 22].flatMap((nx) => [0, 1, 2].flatMap((ny) => [0, 1, 2].map((nz) => ({ level: 0, nx, ny, nz }))));
    const levels = { lod: { drawn: { drawn: () => true, nodes: () => drawn } }, derivedOf: () => null, seams: { seamOf: () => null }, gpuBytes: 0 };
    const sent: ChunkDrawBatch[] = [];
    let flush: () => void = () => {};
    const b = new ChunkDrawBatcher('w', { ...f.feed, mips: levels }, 16, (x) => sent.push(x), (fn) => (flush = fn));
    const after = (e: StreamEvent): ChunkDrawBatch => (f.emit(e), flush(), sent.at(-1)!);
    const swap: StreamEvent = { type: 'levels', reason: 'swap', added: [], removed: [] };
    // One view: the whole near field's, as ever.
    const one = after(swap);
    expect([one.nearCover!.size, one.parts]).toEqual([[23, 3, 3], undefined]);
    // Two of them: each its own box, whatever lies between.
    const main = { view: 'main', at: [48, 48], reach: 60 } as const;
    const second = { view: 'player-2', at: [688, 48], reach: 60 } as const;
    const two = after({ type: 'parts', parts: [main, second] });
    expect([two.nearCover, two.parts!.map((p) => [p.view, p.at, p.reach, p.nearCover?.min, p.nearCover?.size])]).toEqual([undefined, [['main', [48, 48], 60, [0, 0, 0], [4, 3, 3]], ['player-2', [688, 48], 60, [20, 0, 0], [3, 3, 3]]]]);
    // Nothing of them changed: nothing said. One changed: all the parts, with its cover alone.
    f.emit(swap);
    const before = sent.length;
    flush();
    expect(sent.length).toBe(before);
    drawn.push({ level: 0, nx: 23, ny: 0, nz: 0 });
    expect(after(swap).parts!.map((p) => [p.view, p.nearCover?.size])).toEqual([['main', undefined], ['player-2', [4, 3, 3]]]);
    // A view steps: told where, and its cover only where that changed.
    expect(after({ type: 'parts', parts: [{ ...main, at: [32, 48] }, second] }).parts!.map((p) => [p.at, p.nearCover?.size])).toEqual([[[32, 48], [3, 3, 3]], [[688, 48], undefined]]);
    // The other leaves, and comes back where it was: its new picture knows nothing.
    expect(after({ type: 'parts', parts: [main] }).parts!.map((p) => [p.view, p.nearCover?.size])).toEqual([['main', [4, 3, 3]]]);
    expect(after({ type: 'parts', parts: [main, second] }).parts!.map((p) => [p.view, p.nearCover?.size])).toEqual([['main', undefined], ['player-2', [4, 3, 3]]]);
    // A page that lost its graphics device is told all of it again.
    const buffers = new Set(chunkDrawBatchTransfer(sent.at(-1)!));
    expect([...buffers].length).toBe(2);
    b.again();
    flush();
    expect(sent.at(-1)!.parts!.map((p) => [p.view, p.nearCover?.size])).toEqual([['main', [4, 3, 3]], ['player-2', [4, 3, 3]]]);
  });

  it("answers the rooms of the page's focus points from the regions as kept: once a change, again after the regions moved, never for nothing", () => {
    const f = feed();
    const sent: ChunkDrawBatch[] = [];
    let flush: () => void = () => undefined;
    // A room (id 7, two parts) at x < 10, the outdoors past it; `changes` as the stitch bumps it.
    let changes = 1;
    let roomOpen = false;
    const updated: Array<() => void> = [];
    let summaries = 0;
    const rooms = {
      get changes() {
        return changes;
      },
      regionAt: (x: number) => (summaries++, x < 10 ? { id: 7, enclosed: !roomOpen, min: [0, 0, 0], max: [9, 4, 9], cells: 300 } : { id: 1, enclosed: false, min: [10, 0, 0], max: [99, 9, 99], cells: 9000 }) as never,
      boxesOf: () => [[0, 0, 0, 4, 4, 9] as const, [5, 0, 0, 9, 4, 4] as const],
      onUpdate: (u: () => void) => void updated.push(u),
      // Every cell open: no see-through cells (see-through-cells.test.ts tests them).
      solidAt: () => false,
      regionIdAt: () => 0,
      region: () => null,
      changedIn: () => true,
    };
    const pts = (...cells: [number, number, number][]): number[] => {
      const out: number[] = [];
      for (const [x, y, z] of cells) packSeeThroughFocus({ eye: [x * 0.5, 10, z * 0.5 - 10], centre: [(x + 0.5) * 0.5, (y + 0.5) * 0.5, (z + 0.5) * 0.5], feet: y * 0.5, height: 0.5, radius: 0.2, circle: 1, padding: 0.3, perspective: true, cut: false, forward: [0, -0.7, 0.7] }, out);
      return out;
    };
    const roomsOf = (x: ChunkDrawBatch): unknown => (x.rooms === undefined ? undefined : { focus: x.rooms.focus, rooms: x.rooms.rooms });
    const b = new ChunkDrawBatcher('w', f.feed, 16, (x) => sent.push(x), { schedule: (fn) => (flush = fn), rooms });
    b.setFocus(1, pts([2, 1, 2], [20, 1, 2]));
    flush();
    expect(sent.map(roomsOf)).toEqual([{ focus: 1, rooms: [{ id: 7, boxes: [0, 0, 0, 4, 4, 9, 5, 0, 0, 9, 4, 4] }, null] }]);
    expect(sent[0]!.rooms!.cells.map((c) => [c.see.length, c.cut])).toEqual([[0, null], [0, null]]);
    // The subject moved within the room: the same answer, nothing sent.
    b.setFocus(2, pts([3, 1, 2], [20, 1, 2]));
    flush();
    expect(sent.length).toBe(1);
    // The regions updated with no change for the room: read again, nothing sent; then the room opened (a wall dug).
    changes++;
    for (const u of updated) u();
    flush();
    expect(sent.length).toBe(1);
    roomOpen = true;
    changes++;
    for (const u of updated) u();
    flush();
    expect(roomsOf(sent.at(-1)!)).toEqual({ focus: 2, rooms: [null, null] });
    // With nothing changed, a flush reads nothing.
    const read = summaries;
    flush();
    expect(summaries).toBe(read);
  });
  it('chooses again only the focus points whose cells a region update reached (a count, not a time)', () => {
    const f = feed();
    let flush: () => void = () => undefined;
    // Two subjects 100 m apart in the open; the regions' log of changed chunks as the stitch keeps it.
    let changes = 1;
    const log: { c: number[]; at: number }[] = [];
    const updated: Array<() => void> = [];
    const rooms = {
      get changes() {
        return changes;
      },
      regionAt: () => ({ id: 1, enclosed: false, min: [-999, 0, -999], max: [999, 99, 999], cells: 1e6 }) as never,
      boxesOf: () => [],
      onUpdate: (u: () => void) => void updated.push(u),
      solidAt: (_x: number, y: number) => y < 0,
      regionIdAt: () => 1,
      region: () => null,
      changedIn: (lo: readonly number[], hi: readonly number[], since: number) => log.some((e) => e.at >= since && e.c.every((v, a) => v >= lo[a]! && v <= hi[a]!)),
    };
    const at = (x: number): number[] => {
      const out: number[] = [];
      packSeeThroughFocus({ eye: [x, 10, -10], centre: [x, 0.9, 0], feet: 0, height: 1.8, radius: 0.3, circle: 1, padding: 0.3, perspective: true, cut: false, forward: [0, -0.7, 0.7] }, out);
      return out;
    };
    const b = new ChunkDrawBatcher('w', f.feed, 16, () => undefined, { schedule: (fn) => (flush = fn), rooms });
    const update = (chunk: number[] | null): void => {
      if (chunk !== null) log.push({ c: chunk, at: changes });
      changes++;
      for (const u of updated) u();
      flush();
    };
    b.setFocus(1, [...at(0), ...at(100)]);
    flush();
    expect(b.subjectsChosen).toBe(2);
    // Chunks streamed in far from both: neither chosen again.
    update([40, 0, 40]);
    update(null);
    expect(b.subjectsChosen).toBe(2);
    // A chunk beside the first subject: it alone.
    update([0, 0, 0]);
    expect(b.subjectsChosen).toBe(3);
    // A chunk beside the second (x 100 m: cell 200).
    update([200 >> f.feed.grid.shift, 0, 0]);
    expect(b.subjectsChosen).toBe(4);
    // One subject moved: it alone.
    b.setFocus(2, [...at(0.5), ...at(100)]);
    flush();
    expect(b.subjectsChosen).toBe(5);
  });

  it("sends a grid's shut openings that stop light as a whole set when it changes, and never the same set twice", () => {
    const f = feed();
    const sent: ChunkDrawBatch[] = [];
    let flush: () => void = () => undefined;
    const b = new ChunkDrawBatcher('w#1', f.feed, 16, (x) => sent.push(x), { schedule: (fn) => (flush = fn) });
    b.setShut([{ id: 'b', cells: [1, 1, 0] }, { id: 'a', cells: [5, 1, 0, 5, 2, 0] }]);
    flush();
    expect(sent.map((x) => x.shut)).toEqual([[{ id: 'a', cells: [5, 1, 0, 5, 2, 0] }, { id: 'b', cells: [1, 1, 0] }]]);
    // The same set (in another order): nothing sent.
    b.setShut([{ id: 'a', cells: [5, 1, 0, 5, 2, 0] }, { id: 'b', cells: [1, 1, 0] }]);
    flush();
    expect(sent.length).toBe(1);
    // Every door opened: the empty set goes, and a later batch carries none.
    b.setShut([]);
    flush();
    expect(sent.at(-1)!.shut).toEqual([]);
    b.setShut([]);
    flush();
    expect(sent.length).toBe(2);
  });
});

describe('a page that lost its graphics device', () => {
  /** A world with mip levels, a far field and sky heights, its batches flushed by hand. */
  function world(place?: GridPlaceWire): { f: ReturnType<typeof feed>; b: ChunkDrawBatcher; sent: ChunkDrawBatch[]; flush(): void; waiting(): boolean; drawn: Set<string>; log: string[] } {
    const f = feed();
    const drawn = new Set<string>();
    const log: string[] = [];
    const node = { ground: surface, base: surface, instances: { count: 0, data: new Uint32Array(0) }, shader: { palette: new Uint16Array([0]), bits: 0, data: new Uint32Array(0) } };
    const seam = { pieces: [{ origin: [0, 0, 0], ground: surface, base: surface }] };
    const levels = {
      lod: {
        drawn: {
          drawn: (l: number, x: number, y: number, z: number) => drawn.has(`${l},${x},${y},${z}`),
          nodes: () => [...drawn].map((k) => k.split(',').map(Number)).map(([level, nx, ny, nz]) => ({ level: level!, nx: nx!, ny: ny!, nz: nz! })),
        },
      },
      derivedOf: () => node,
      seams: { seamOf: () => seam },
      gpuBytes: 0,
    } as unknown as NonNullable<ChunkDrawFeed['mips']>;
    const sent: ChunkDrawBatch[] = [];
    let due: (() => void) | null = null;
    const b = new ChunkDrawBatcher('w', { ...f.feed, mips: levels, far: { on: () => undefined, gpuBytes: 0, again: () => log.push('far') } }, 16, (x) => sent.push(x), {
      schedule: (fn) => (due = fn),
      sky: { onSky: () => undefined, takeSky: () => (log.splice(0).includes('sky') ? [{ cx: 1, cz: 2 }] : []), skyAgain: () => void log.push('sky') },
      cover: { drawn: (cx, cy, cz) => void log.push(`+${cx},${cy},${cz}`), removed: (cx, cy, cz) => void log.push(`-${cx},${cy},${cz}`) },
      ...(place !== undefined ? { place } : {}),
    });
    return {
      f, b, sent, drawn, log,
      waiting: () => due !== null,
      flush: () => {
        const fn = due;
        due = null;
        fn?.();
      },
    };
  }
  const show = (w: ReturnType<typeof world>, nodes: readonly (readonly [number, number, number, number])[]): void => {
    for (const [level, nx, ny, nz] of nodes) {
      w.drawn.add(`${level},${nx},${ny},${nz}`);
      if (level === 0) w.f.joins.set(`${nx},${ny},${nz}`, draw);
    }
    w.f.emit({ type: 'levels', reason: 'swap', added: nodes.map(([level, nx, ny, nz]) => ({ level, nx, ny, nz })), removed: [] });
  };
  const keys = (list: readonly ChunkDrawBatch[]): string[] => list.flatMap((x) => x.chunks.map((c) => `${c.kind} ${c.level ?? 0},${c.cx},${c.cy},${c.cz}`)).sort();

  it('is sent every draw again as it stands: chunks, nodes, seams, the ring, the shut doors, the sky, and the cover of the near field last', () => {
    const place = { world: 'w', grid: 1, position: [0, 0, 0], yawRad: 0, box: { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 } } as const;
    const w = world(place);
    show(w, [[0, 0, 0, 0], [0, 1, 0, 0], [1, 1, 0, 0]]);
    w.f.emit({ type: 'seams', built: [{ level: 1, nx: 1, ny: 0, nz: 0, face: 3 }], removed: [] } as unknown as StreamEvent);
    w.f.emit({ type: 'relief', n: 2, radius: 40 });
    w.b.setShut([{ id: 'door', cells: [1, 1, 0] }]);
    w.flush();
    const first = w.sent.splice(0);
    expect(keys(first)).toEqual(['draw 0,0,0,0', 'draw 0,1,0,0', 'draw 1,1,0,0']);
    w.b.drawn([0, 0, 0, 10, 1, 0, 0, 10], 0);
    expect(w.b.pageDrew(0, 0, 0)).toBe(true);
    w.log.length = 0;

    w.b.again();
    // Its ground cover is grown again with it, and nothing counts as drawn until the page says so again.
    expect(w.log).toEqual(['-0,0,0', '-1,0,0', 'sky', 'far']);
    while (w.waiting()) w.flush();
    const again = w.sent.splice(0);
    expect(keys(again)).toEqual(keys(first));
    expect(again.flatMap((x) => x.seams ?? []).map((s) => [s.kind, s.level, s.nx, s.face])).toEqual([['draw', 1, 1, 3]]);
    expect(again.flatMap((x) => (x.relief === undefined ? [] : [x.relief]))).toEqual([{ n: 2, radius: 40 }]);
    expect(again.flatMap((x) => (x.shut === undefined ? [] : [x.shut]))).toEqual([[{ id: 'door', cells: [1, 1, 0] }]]);
    expect(again.flatMap((x) => x.sky ?? [])).toEqual([{ cx: 1, cz: 2 }]);
    expect(again.every((x) => x.place === place)).toBe(true);
    const covers = again.map((x) => x.nearCover !== undefined);
    expect(covers.indexOf(true)).toBe(covers.length - 1);
    expect(w.b.pageDrew(0, 0, 0)).toBe(false);
  });

  it('is sent nothing twice and nothing gone meanwhile, and a second loss before the end begins again with all of it', () => {
    const w = world();
    show(w, [[0, 0, 0, 0], [0, 1, 0, 0], [0, 2, 0, 0], [1, 5, 0, 0]]);
    w.flush();
    w.b.drawn([0, 0, 0, 10, 1, 0, 0, 10, 2, 0, 0, 10], 0);
    w.sent.length = 0;
    w.b.again();
    // Before its turn: one chunk changed (sent for that), one is no longer drawn, and the node went.
    w.f.emit({ type: 'chunk', cx: 0, cy: 0, cz: 0, ...news(DERIVED_PART.shader) });
    for (const k of ['0,1,0,0', '1,5,0,0']) w.drawn.delete(k);
    w.f.emit({ type: 'levels', reason: 'swap', added: [], removed: [{ level: 0, nx: 1, ny: 0, nz: 0 }, { level: 1, nx: 5, ny: 0, nz: 0 }] });
    while (w.waiting()) w.flush();
    // A whole draw of the changed one (the page holds none its shader data could go to), and no part left of the other.
    expect(keys(w.sent.splice(0))).toEqual(['draw 0,0,0,0', 'draw 0,2,0,0']);
    expect(w.f.parts.has(`1,0,0:${MESH_PART}`)).toBe(false);
    // Lost again with nothing of the last asking sent yet.
    w.b.again();
    w.b.again();
    while (w.waiting()) w.flush();
    expect(keys(w.sent.splice(0))).toEqual(['draw 0,0,0,0', 'draw 0,2,0,0']);
    w.b.close();
    w.b.again();
    expect(w.sent.map((x) => x.closed)).toEqual([true]);
  });
});
