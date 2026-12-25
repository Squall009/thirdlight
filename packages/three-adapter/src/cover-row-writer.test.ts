/** A cover rule's points written out as rows: so many a frame, only what changed, and copied when their places are others. */
import { describe, expect, it } from 'vitest';
import { COVER_POINT_FLOATS, COVER_POINT_STEPS, type CoverPointSet } from '@thirdlight/project-model';

import { COPY_ROW_FLOATS } from './copy-rows-rule';
import { COVER_POINT_BLOCK, CoverPointAtlas } from './cover-points-gpu';
import { blockSlice, referenceRow } from './cover-row-fixture';
import { CoverRowWriter } from './cover-row-writer';

const RULE = { scale: [0.8, 1.3] as [number, number], align: 0.5, yaw: 360, sink: 0.05 };

let made = 0;
/** A chunk's set of `n` points at (cx, cz), another one each time. */
function pointSet(n: number, cx: number, cz: number): CoverPointSet {
  const data = new Float32Array(n * COVER_POINT_FLOATS);
  made += 1;
  for (let i = 0; i < n; i += 1) {
    const v = i * 7 + made * 13;
    data.set([(v * 977) % COVER_POINT_STEPS + ((v * 1499) % COVER_POINT_STEPS) * COVER_POINT_STEPS, made + (i % 7) * 0.1, Math.floor((i * 255) / n) + ((v * 37) % 256) * 256 + ((v * 91) % 256) * 65536, 120 + (v % 20) + (118 + (v % 19)) * 256], i * COVER_POINT_FLOATS);
  }
  return { x0: cx * 16, z0: cz * 16, w: 16, d: 16, low: 0, high: made + 1, count: n, data };
}

/** What the table's places say of a copy: a point of a set by its place (null: no copy). */
const sizeAt = (t: Float32Array, copy: number): number => t[copy * COPY_ROW_FLOATS + 12]!;

/** Every point of `atlas` stands at its place from copy `at` of `t` on, the free places in use hold none. */
function expectSettled(w: CoverRowWriter, atlas: CoverPointAtlas, t: Float32Array, at: number): void {
  expect([w.waiting, w.used]).toEqual([0, atlas.usedEnd * COVER_POINT_BLOCK]);
  for (let b = 0; b < atlas.usedEnd; b += 1) {
    const set = atlas.owners[b]?.set ?? null;
    for (const k of [0, 1, 127, 254, 255]) {
      const row = t.subarray((at + b * COVER_POINT_BLOCK + k) * COPY_ROW_FLOATS, (at + b * COVER_POINT_BLOCK + k + 1) * COPY_ROW_FLOATS);
      const i = atlas.firsts[b]! + k;
      if (set === null || i >= set.count) expect(row[12], `block ${b}, place ${k}`).toBe(0);
      else expect([...row], `block ${b}, point ${i}`).toEqual([...referenceRow(set, i, RULE)]);
    }
  }
}

describe('a cover rule\'s points written out as rows', () => {
  it('as many blocks a frame as it has time for; the table looks at no place past the written ones, and nothing is sent for them', () => {
    const atlas = new CoverPointAtlas();
    for (let k = 0; k < 6; k += 1) atlas.store(atlas.entry(k, 0, 0), pointSet(600, k, 0));
    // The one block an atlas begins with is free (the first set needed three at once): written as none, for nothing.
    expect([atlas.used, atlas.capacity, atlas.owners[0]]).toEqual([18, 32, null]);
    const slice = blockSlice(5);
    const w = new CoverRowWriter(atlas, RULE, slice);
    const t = new Float32Array((atlas.capacity * COVER_POINT_BLOCK + 512) * COPY_ROW_FLOATS).fill(77);
    const seen: unknown[] = [];
    for (let frame = 0; frame < 5; frame += 1) {
      slice.left = 5;
      seen.push([...w.write(t, 512, frame === 0)], w.used / COVER_POINT_BLOCK, w.waiting);
      // Nothing outside the written places was touched.
      expect(t.subarray(0, 512 * COPY_ROW_FLOATS).every((v) => v === 77)).toBe(true);
      expect(t.subarray((512 + w.used) * COPY_ROW_FLOATS).every((v) => v === 77)).toBe(true);
    }
    const B = COVER_POINT_BLOCK;
    expect(seen).toEqual([[0, 6 * B], 6, 13, [6 * B, 11 * B], 11, 8, [11 * B, 16 * B], 16, 3, [16 * B, 19 * B], 19, 0, [], 19, 0]);
    expectSettled(w, atlas, t, 512);
    // A set that comes, one that goes: only their blocks.
    atlas.store(atlas.entry(9, 0, 0), pointSet(100, 9, 0));
    const gone = [...atlas.entries.get('2,0')!.slots];
    atlas.drop(2, 0);
    slice.left = 5;
    slice.written = 0;
    const wrote = w.write(t, 512, false);
    expect(slice.written).toBe(1);
    expect(wrote).toEqual([Math.min(...gone) * B, (Math.max(...gone) + 1) * B, 19 * B, 20 * B]);
    expectSettled(w, atlas, t, 512);
  });

  it('a chunk made again keeps its points until the new ones are written; a place another chunk takes holds none meanwhile', () => {
    const atlas = new CoverPointAtlas();
    for (let k = 0; k < 4; k += 1) atlas.store(atlas.entry(k, 0, 0), pointSet(500, k, 0));
    const slice = blockSlice();
    const w = new CoverRowWriter(atlas, RULE, slice);
    const t = new Float32Array(atlas.capacity * COVER_POINT_BLOCK * COPY_ROW_FLOATS);
    w.write(t, 0, true);
    const again = atlas.entries.get('1,0')!;
    const was = t.slice();
    const slots = [...again.slots];
    atlas.store(again, pointSet(480, 1, 0));
    // The blocks it had, each the same part of it.
    expect(again.slots).toEqual(slots);
    const left = atlas.entries.get('3,0')!.slots;
    atlas.drop(3, 0);
    const other = atlas.entry(7, 7, 0);
    atlas.store(other, pointSet(400, 7, 7));
    expect([...other.slots].sort()).toEqual([...left].sort());
    slice.left = 0;
    w.write(t, 0, false);
    expect(w.waiting).toBe(4);
    for (const s of slots) expect(t.subarray(s * COVER_POINT_BLOCK * 16, (s + 1) * COVER_POINT_BLOCK * 16)).toEqual(was.subarray(s * COVER_POINT_BLOCK * 16, (s + 1) * COVER_POINT_BLOCK * 16));
    for (const s of other.slots) for (let k = 0; k < COVER_POINT_BLOCK; k += 1) expect(sizeAt(t, s * COVER_POINT_BLOCK + k)).toBe(0);
    slice.left = Infinity;
    w.write(t, 0, false);
    expectSettled(w, atlas, t, 0);
    // The same set handed over again (a share of it asked for and the same): nothing to write.
    atlas.store(again, again.set);
    expect(w.write(t, 0, false)).toEqual([]);
  });

  it('takes its points along to other places, grown or packed down: none is written out again', () => {
    const atlas = new CoverPointAtlas();
    const slice = blockSlice();
    const w = new CoverRowWriter(atlas, RULE, slice);
    const t = new Float32Array(64 * 1024 * COPY_ROW_FLOATS).fill(77);
    for (let k = 0; k < 8; k += 1) atlas.store(atlas.entry(k, 0, 0), pointSet(500, k, 0));
    w.write(t, 0, true);
    expect(slice.written).toBe(16);
    // Grown for one more: that one is written, the others copied.
    const small = atlas.capacity;
    atlas.store(atlas.entry(0, 5, 0), pointSet(700, 0, 5));
    expect(atlas.capacity).toBeGreaterThan(small);
    slice.written = 0;
    w.write(t, 20_000, true, 0);
    expect(slice.written).toBe(3);
    expectSettled(w, atlas, t, 20_000);
    // Packed down: all copied, block by block, to where the atlas has them now.
    for (let k = 0; k < 8; k += 1) if (k !== 3) atlas.drop(k, 0);
    expect(atlas.capacity).toBeLessThan(small);
    slice.asked = 0;
    w.write(t, 40_000, true, 20_000);
    expect(slice.asked).toBe(0);
    expectSettled(w, atlas, t, 40_000);
    // Its last places are gone (the pools let the set go): written out again.
    w.write(t, 0, true);
    expect(slice.written).toBeGreaterThan(0);
    expectSettled(w, atlas, t, 0);
  });

  it('whatever comes and goes, however little time a frame has: no place in use holds a point of a chunk that is gone, and all are right in the end', () => {
    let seed = 3;
    const rnd = (n: number): number => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 12) % n;
    const atlas = new CoverPointAtlas();
    const slice = blockSlice();
    const w = new CoverRowWriter(atlas, RULE, slice);
    const t = new Float32Array(2 * 80_000 * COPY_ROW_FLOATS).fill(77);
    let at = 0;
    let capacity = 0;
    let moves = 0;
    const height = (copy: number): number => t[copy * COPY_ROW_FLOATS + 1]!;
    for (let frame = 0; frame < 400; frame += 1) {
      for (let k = rnd(4); k > 0; k -= 1) {
        const [cx, cz] = [rnd(9), rnd(9)];
        if (rnd(frame % 200 < 120 ? 5 : 2) !== 0) atlas.store(atlas.entry(cx, cz, 0), pointSet(rnd(900), cx, cz));
        else atlas.drop(cx, cz);
      }
      const anew = capacity !== atlas.capacity;
      const before = capacity === 0 || rnd(12) === 0 ? undefined : at;
      if (anew) {
        at = at === 0 ? 80_000 : 0;
        capacity = atlas.capacity;
        moves += 1;
      }
      slice.left = rnd(5);
      w.write(t, at, anew, anew ? before : undefined);
      // The chunks that have points now: a copy in use lies in one of them.
      const chunks = new Set<string>();
      for (const e of atlas.entries.values()) if ((e.set?.count ?? 0) > 0) chunks.add(`${e.cx},${e.cz}`);
      for (let copy = at; copy < at + w.used; copy += 17) {
        if (sizeAt(t, copy) === 0) continue;
        expect(height(copy)).not.toBe(77);
        const o = copy * COPY_ROW_FLOATS;
        expect(chunks.has(`${Math.floor(t[o]! / 16.0001)},${Math.floor(t[o + 2]! / 16.0001)}`), `frame ${frame}, copy ${copy}`).toBe(true);
      }
    }
    expect(moves).toBeGreaterThan(4);
    slice.left = Infinity;
    w.write(t, at, false);
    expectSettled(w, atlas, t, at);
  });
});
