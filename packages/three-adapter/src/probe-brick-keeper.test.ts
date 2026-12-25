import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { ProbeTileStore, type ProbeTileForGpu } from './probe-atlas';
import { coarsestSide } from './probe-brick-cells';
import { ProbeBrickKeeper, type BrickSource, type SourceBrick } from './probe-brick-keeper';
import { brickSide, PROBE_BRICK_SIDE } from './probe-bricks';
import { probeRowAt } from './probe-index';
import { emptyPackedProbeTile, packedProbeDepth, PROBE_BRICK_HALVES } from './probe-pack';
import { halvesAt, placeOfRow, probeRenderer, shaderBrickAt, tableNumbers } from './probe-tables-fixture';

const SPACING = 2;
const SLICE = PROBE_BRICK_SIDE * PROBE_BRICK_SIDE * 4;
const SLICES = PROBE_BRICK_HALVES / SLICE;
const ALL = (): boolean => true;
const NONE = (): boolean => false;

const brickAt = (level: number, ...at: number[]): SourceBrick => {
  const side = brickSide(SPACING, level);
  const min = at.map((v) => v * side);
  return { key: `b${level}:${at.join()}`, min, max: min.map((v) => v + side) };
};

/** Bricks whose light is one number each (none: not lit yet), told of as it changes. */
class Numbers implements BrickSource {
  readonly coarsest = coarsestSide(SPACING);
  bricks: readonly SourceBrick[] = [];
  others: readonly ProbeTileForGpu[] = [];
  readonly light = new Map<string, number>();
  private dirty = new Set<string>();
  packed = 0;

  give(b: SourceBrick, light: number): void {
    this.light.set(b.key, light);
    this.dirty.add(b.key);
  }

  get waiting(): boolean {
    return this.dirty.size > 0;
  }

  changed(tell: (brick: number) => void): void {
    this.bricks.forEach((b, i) => {
      if (this.dirty.has(b.key)) tell(i);
    });
    this.dirty.clear();
  }

  lit(i: number): boolean {
    return this.light.has(this.bricks[i]!.key);
  }

  pack(i: number, out: Uint16Array, at: number, slice: number, validity: Float32Array): boolean {
    this.packed += 1;
    const v = this.light.get(this.bricks[i]!.key)!;
    // Each slice another number, so a brick written across another's rows or slices shows.
    for (let z = 0; z < SLICES; z += 1) out.fill(v * 64 + z, at + z * slice, at + z * slice + SLICE);
    const was = validity[0];
    validity.fill(v);
    return was !== v;
  }
}

/** A keeper on a store whose textures can be looked at. */
function page(budget = Infinity, store = new ProbeTileStore()) {
  const gpu = probeRenderer();
  const keeper = new ProbeBrickKeeper(store, budget);
  /** The light the shader reads at `p` (null: no brick there). */
  const read = (p: readonly number[]): number | null => {
    const numbers = tableNumbers(gpu, store.tables.texture);
    const row = shaderBrickAt(numbers, store.tables.map, p);
    if (row < 0) return null;
    const { scale, offset, at, size } = placeOfRow(store, numbers, row);
    expect(size).toEqual([PROBE_BRICK_SIDE, PROBE_BRICK_SIDE, PROBE_BRICK_SIDE]);
    // The place is within the brick's own probes, but for one held at the map's edge.
    const f = p.map((v, a) => v * scale[a]! + offset[a]!);
    const halves = halvesAt(gpu, store.atlas, at, PROBE_BRICK_SIDE, PROBE_BRICK_SIDE, SLICES);
    const v = Math.floor(halves[0]! / 64);
    for (let z = 0; z < SLICES; z += 1) expect(new Set(halves.subarray(z * SLICE, (z + 1) * SLICE))).toEqual(new Set([v * 64 + z]));
    return f.every((c) => c >= -1e-3 && c <= PROBE_BRICK_SIDE - 1 + 1e-3) ? v : null;
  };
  /** Frames until nothing is left to send. */
  const finish = (more: () => boolean = ALL): number => {
    for (let n = 1; n < 10_000; n += 1) {
      keeper.send(gpu, more);
      if (!keeper.behind) return n;
    }
    throw new Error('the bricks never all came');
  };
  return { gpu, store, keeper, read, finish };
}

const middle = (b: SourceBrick): number[] => b.min.map((v, a) => (v + b.max[a]!) / 2 + 0.1);

/** The light of the finest of `bricks` at `p` that has any. */
function finest(source: Numbers, bricks: readonly SourceBrick[], p: readonly number[]): number | null {
  let best: SourceBrick | null = null;
  for (const b of bricks) {
    if (!source.light.has(b.key) || !p.every((v, a) => v >= b.min[a]! && v < b.max[a]!)) continue;
    if (best === null || b.max[0]! - b.min[0]! < best.max[0]! - best.min[0]!) best = b;
  }
  return best === null ? null : source.light.get(best.key)!;
}

describe('bricks of probes put where materials read them, a part a frame', () => {
  it('each place reads the finest brick there that has light, with its light as it is now, through every change', () => {
    const r = mulberry32(12);
    const { keeper, read, finish, store, gpu } = page();
    const source = new Numbers();
    const every = [brickAt(2, 0, 0, 0), brickAt(2, -1, 0, 0)];
    for (let x = -3; x < 3; x += 1) for (let z = 0; z < 3; z += 1) every.push(brickAt(1, x, 0, z));
    for (let k = 0; k < 90; k += 1) every.push(brickAt(0, Math.floor((r() - 0.5) * 18), Math.floor(r() * 3), Math.floor(r() * 9)));
    const all = [...new Map(every.map((b) => [b.key, b])).values()];
    keeper.follow(source);
    let cutShort = 0;
    for (let round = 0; round < 18; round += 1) {
      // Other bricks, some of them where there were some before, in another order; some take light, some other light.
      source.bricks = all.filter(() => r() < 0.7).sort(() => r() - 0.5);
      for (const b of source.bricks) if (r() < 0.5) source.give(b, 1 + Math.floor(r() * 900));
      if (round % 3 === 1) {
        // The next list comes while some of this one's still wait.
        for (let k = 0; k < 3; k += 1) keeper.send(gpu, NONE);
        cutShort += keeper.behind ? 1 : 0;
        continue;
      }
      finish(round % 2 === 0 ? ALL : NONE);
      for (let k = 0; k < 120; k += 1) {
        const p = [(r() - 0.5) * 107, r() * 53, r() * 53];
        expect(read(p)).toBe(finest(source, source.bricks, p));
      }
      expect(store.count).toBe(source.bricks.filter((b) => source.light.has(b.key)).length);
    }
    expect(cutShort).toBeGreaterThan(2);
  });

  it('does at least one step in every frame, however little time there is, and no more than there is time for', () => {
    const { keeper, finish, gpu, store } = page();
    const source = new Numbers();
    source.bricks = Array.from({ length: 300 }, (_, i) => brickAt(0, i % 20, 0, Math.floor(i / 20)));
    source.bricks.forEach((b, i) => source.give(b, i + 1));
    keeper.follow(source);
    const frames = finish(NONE);
    expect(frames).toBeGreaterThan(300 / 16);
    expect(store.count).toBe(300);
    // One of them changes: only that one is made and sent.
    source.packed = 0;
    const writes = gpu.writes;
    source.give(source.bricks[70]!, 7);
    expect(keeper.behind).toBe(true);
    expect(finish()).toBe(1);
    expect(source.packed).toBe(1);
    expect(gpu.writes - writes).toBe(1);
    keeper.send(gpu, ALL);
    expect(gpu.writes - writes).toBe(1);
  });

  it('writes bricks one below the other as one', () => {
    const { keeper, gpu, finish } = page();
    const source = new Numbers();
    source.bricks = Array.from({ length: 160 }, (_, i) => brickAt(0, i % 20, 0, Math.floor(i / 20)));
    source.bricks.forEach((b, i) => source.give(b, i + 1));
    keeper.follow(source);
    finish();
    // The probes' texture in runs, and the tables.
    expect(gpu.writes).toBeLessThan(30);
  });

  it('a brick that waits for light leaves its place to the coarser one round it, and is not read before all its probes have some', () => {
    const { keeper, read, finish } = page();
    const source = new Numbers();
    const [coarse, fine] = [brickAt(1, 0, 0, 0), brickAt(0, 1, 1, 1)];
    source.bricks = [fine, coarse];
    keeper.follow(source);
    finish();
    expect(read(middle(fine))).toBeNull();
    source.give(coarse, 5);
    finish();
    expect(read(middle(fine))).toBe(5);
    source.give(fine, 9);
    finish();
    expect([read(middle(fine)), read([1, 1, 1])]).toEqual([9, 5]);
  });

  it('another list keeps what stands at the same places, untouched, and lets the others go', () => {
    const { keeper, read, finish, gpu, store } = page();
    const source = new Numbers();
    const list = Array.from({ length: 40 }, (_, i) => brickAt(0, i, 0, 0));
    source.bricks = list;
    list.forEach((b, i) => source.give(b, i + 1));
    keeper.follow(source);
    finish();
    const placed = new Map(store.tiles.map((t) => [t.key, t]));
    const { revision } = store;
    source.packed = 0;
    source.bricks = [...list.slice(10)].reverse();
    finish(NONE);
    expect(source.packed).toBe(0);
    expect(store.count).toBe(30);
    for (const t of store.tiles) expect(placed.get(t.key)).toBe(t);
    expect(list.map((b) => read(middle(b)))).toEqual(list.map((_, i) => (i < 10 ? null : i + 1)));
    // Nothing lit has to be bound again for it.
    expect(store.revision).toBe(revision);
    // The places given up are taken before the texture grows.
    const { height } = store.atlas.image as { height: number };
    source.bricks = [...source.bricks, ...Array.from({ length: 10 }, (_, i) => brickAt(0, i, 1, 0))];
    source.bricks.slice(30).forEach((b) => source.give(b, 77));
    finish();
    expect((store.atlas.image as { height: number }).height).toBe(height);
    expect(read(middle(brickAt(0, 3, 1, 0)))).toBe(77);
  });

  it('another source: its bricks replace the ones shown at their places as they get their light, not before', () => {
    const { keeper, read, finish, store } = page();
    const [saved, live] = [new Numbers(), new Numbers()];
    const list = [brickAt(0, 0, 0, 0), brickAt(0, 1, 0, 0), brickAt(0, 2, 0, 0)];
    saved.bricks = list;
    list.forEach((b, i) => saved.give(b, i + 1));
    keeper.follow(saved);
    finish();
    live.bricks = [list[2]!, list[1]!, brickAt(0, 5, 0, 0)];
    keeper.follow(live);
    finish();
    expect([...list, live.bricks[2]!].map((b) => read(middle(b)))).toEqual([null, 2, 3, null]);
    live.give(list[1]!, 20);
    live.give(live.bricks[2]!, 50);
    finish();
    expect([...list, live.bricks[2]!].map((b) => read(middle(b)))).toEqual([null, 20, 3, 50]);
    expect(store.count).toBe(3);
    // Back to the first, which has nothing new to tell of: its light all the same.
    keeper.follow(saved);
    finish();
    expect([...list, live.bricks[2]!].map((b) => read(middle(b)))).toEqual([1, 2, 3, null]);
  });

  it('the texture grows under the bricks there: they keep their light and are not made again', () => {
    const { keeper, read, finish, store } = page();
    const source = new Numbers();
    const list = Array.from({ length: 400 }, (_, i) => brickAt(0, i % 20, 0, Math.floor(i / 20)));
    list.forEach((b, i) => source.give(b, i + 1));
    keeper.follow(source);
    const sizes: number[] = [];
    for (const n of [20, 60, 400]) {
      source.bricks = list.slice(0, n);
      finish();
      const { width, height } = store.atlas.image as { width: number; height: number };
      sizes.push(width * height);
      for (let i = 0; i < n; i += 7) expect(read(middle(list[i]!))).toBe(i + 1);
    }
    expect(new Set(sizes).size).toBe(3);
    expect(source.packed).toBe(400);
  });

  it('what another way put there goes; tiles that are no bricks stand beside them, found by their boxes', () => {
    const { keeper, read, finish, gpu, store } = page();
    const roomOf = (key: string, x: number, width: number): ProbeTileForGpu => {
      const resolution: [number, number, number] = [width, 3, 5];
      return { key, sceneId: 's', grid: { min: [x, 0, 100], max: [x + 4, 4, 108], resolution, asset: '' }, packed: emptyPackedProbeTile(resolution), validity: new Float32Array(width * 15) };
    };
    const old = roomOf('old', 0, 3);
    store.sync([old], new Set(['old']), gpu, Infinity);
    const source = new Numbers();
    source.bricks = [brickAt(0, 0, 0, 0), brickAt(0, 1, 0, 0)];
    source.bricks.forEach((b, i) => source.give(b, i + 1));
    keeper.follow(source);
    finish();
    expect(store.tiles.map((t) => t.key).sort()).toEqual(source.bricks.map((b) => b.key).sort());
    // A room wider than a brick's columns starts the texture again: the bricks come back with their light.
    source.bricks = [...source.bricks];
    source.others = [roomOf('room', 0, 9)];
    finish();
    expect(source.bricks.map((b) => read(middle(b)))).toEqual([1, 2]);
    const room = store.tiles.find((t) => t.key === 'room')!;
    expect(room.brick).toBe(false);
    expect(probeRowAt(store.indexOf, store.boxes, { x: 2, y: 2, z: 104 })).toBe(room.row);
    expect(placeOfRow(store, tableNumbers(gpu, store.tables.texture), room.row).size).toEqual([9, 3, 5]);
    source.bricks = [...source.bricks];
    source.others = [];
    finish();
    expect(store.count).toBe(2);
    expect(store.indexOf.cells).toBe(0);
    source.bricks = [];
    finish();
    expect([store.count, (store.atlas.image as { width: number }).width]).toEqual([0, 1]);
  });

  it('another renderer (the graphics device was lost) has every brick and room again, each with its light', () => {
    const lost = page();
    const { store } = lost;
    const source = new Numbers();
    source.bricks = Array.from({ length: 40 }, (_, i) => brickAt(0, i % 20, 0, Math.floor(i / 20)));
    source.bricks.forEach((b, i) => source.give(b, i + 1));
    const resolution: [number, number, number] = [3, 3, 5];
    source.others = [{ key: 'room', sceneId: 's', grid: { min: [0, 0, 100], max: [4, 4, 108], resolution, asset: '' }, packed: emptyPackedProbeTile(resolution), validity: new Float32Array(45) }];
    lost.keeper.follow(source);
    lost.finish();
    store.anew();
    expect([store.count, store.indexOf.cells]).toEqual([0, 0]);
    const next = page(Infinity, store);
    next.keeper.follow(source);
    next.finish();
    expect(source.bricks.map((b) => next.read(middle(b)))).toEqual(source.bricks.map((_, i) => i + 1));
    const room = store.tiles.find((t) => t.key === 'room')!;
    expect(placeOfRow(store, tableNumbers(next.gpu, store.tables.texture), room.row).size).toEqual([3, 3, 5]);
  });

  it('keeps within its memory: bricks past it are left out, and come once others go', () => {
    const depth = packedProbeDepth([PROBE_BRICK_SIDE, PROBE_BRICK_SIDE, PROBE_BRICK_SIDE]);
    // Two columns of 64 rows: 32 bricks.
    const { keeper, finish, store, read } = page(8 * 64 * depth * 8);
    const source = new Numbers();
    const list = Array.from({ length: 50 }, (_, i) => brickAt(0, i, 0, 0));
    source.bricks = list;
    list.forEach((b, i) => source.give(b, i + 1));
    keeper.follow(source);
    finish();
    expect(store.count).toBe(32);
    source.bricks = list.slice(20);
    finish();
    expect(store.count).toBe(30);
    expect(list.slice(20).map((b) => read(middle(b)))).toEqual(list.slice(20).map((_, i) => i + 21));
  });
});
