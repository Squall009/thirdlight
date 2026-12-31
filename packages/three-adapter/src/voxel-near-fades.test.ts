/**
 * Chunks that come and go at the near field's edge: what the far field's share of each is over the fade, that a draw
 * stays for as long as it fades and no longer, and what does not fade.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid, FloatingOrigin, NEAR_COVER_EDGE, NEAR_COVER_HIDDEN, NEAR_LEVEL_NONE, VOXEL_SIZE_M, type NearCoverWire } from '@thirdlight/voxel';

import type { RegionUploadRenderer } from './region-texture';
import { COVER_TEXEL_BYTES, FarCover } from './voxel-far-common';
import { chunkAtKey, ChunkFades, FADE_TICKS, FADE_TICKS_PER_S, fadeClock, fadeStamp, voxelFadeFromUrl } from './voxel-near-fades';
import { NearShown } from './voxel-near-parts';

const grid = chunkGrid(32);
const CHUNK_M = grid.edge * VOXEL_SIZE_M;
const FADE_S = new ChunkFades().fadeS;

/** A row of chunks from `x`, all drawn at `level`: its ends are its edge ring. */
const row = (x: number, n: number, level = 0): NearCoverWire => ({
  min: [x, 0, 0],
  size: [n, 1, 1],
  cells: Uint8Array.from({ length: n }, (_, i) => (i === 0 || i === n - 1 ? NEAR_COVER_EDGE : NEAR_COVER_HIDDEN)),
  levels: new Uint8Array(n).fill(level),
});

/** A cover's last write: each chunk's four bytes, by its place in the row. */
function setup(whole: readonly number[] = [], fading = true): { shown: NearShown; cover: FarCover; drawn: Set<number>; at: (s: number) => void; texel: (x: number) => number[]; writes: () => number; pass(to: NearCoverWire, removed: readonly number[]): void } {
  let now = 10;
  let last: { data: Uint8Array; row: number } | null = null;
  let writes = 0;
  const renderer = {
    backend: { device: { queue: { writeTexture: (_d: unknown, data: Uint8Array, layout: { bytesPerRow: number }) => void ((last = { data: data.slice(), row: layout.bytesPerRow }), writes++) } }, get: () => ({ texture: {} }) },
    initTexture: () => undefined,
  } as unknown as RegionUploadRenderer;
  const cover = new FarCover(grid, new FloatingOrigin({ grid }), renderer, undefined, fading, () => now);
  const drawn = new Set<number>();
  const shown: NearShown = new NearShown(grid.edge, () => cover, () => undefined, {
    has: ([x]) => drawn.has(x),
    whole: ([x]) => whole.includes(x),
    remove: (chunks) => {
      for (const at of chunks) {
        drawn.delete(at[0]);
        shown.gone(...at);
      }
    },
  });
  return {
    shown,
    cover,
    drawn,
    at: (s) => void (now = 10 + s),
    texel: (x) => [...last!.data.subarray((x - cover.state.min[0]!) * COVER_TEXEL_BYTES, (x - cover.state.min[0]! + 1) * COVER_TEXEL_BYTES)],
    writes: () => writes,
    // A batch: what goes, then what the near field draws now.
    pass(to, removed) {
      for (const x of removed) if (!shown.leave([x, 0, 0], to)) (drawn.delete(x), shown.gone(x, 0, 0));
      for (let i = 0; i < to.size[0]; i++) if (to.levels[i] !== NEAR_LEVEL_NONE) (drawn.add(to.min[0] + i), shown.gone(to.min[0] + i, 0, 0));
      shown.tell(to, undefined);
    },
  };
}

describe('chunks fading in and out', () => {
  it('a chunk that comes gives the far field a share from all to none, one that goes from none to all', () => {
    const f = new ChunkFades();
    f.change(row(0, 3), row(1, 3), [[0, 0, 0]], () => false, 5);
    const share = (x: number, t: number): number | null => f.farShare(chunkAtKey(x, 0, 0), 5 + t * FADE_S);
    expect([0, 0.25, 1, 2].map((t) => share(3, t))).toEqual([1, 0.75, 0, 0].map((v) => expect.closeTo(v, 6) as number));
    expect([0, 0.25, 1, 2].map((t) => share(0, t))).toEqual([0, 0.25, 1, 1].map((v) => expect.closeTo(v, 6) as number));
    expect([share(1, 0), share(2, 0)]).toEqual([null, null]);
    expect([f.finish(5 + FADE_S * 0.9), f.size, f.finish(5 + FADE_S * 1.1), f.size]).toEqual([false, 2, true, 0]);
  });

  it('one that turns round goes on from where it had come', () => {
    const f = new ChunkFades();
    const key = chunkAtKey(3, 0, 0);
    f.change(row(0, 3), row(0, 4), [], () => false, 5);
    const t = 5 + 0.25 * FADE_S;
    f.change(row(0, 4), row(0, 3), [[3, 0, 0]], () => false, t);
    expect([f.leaves(key), f.farShare(key, t)]).toEqual([true, expect.closeTo(0.75, 6)]);
    f.change(row(0, 3), row(0, 4), [], () => false, t + 0.1 * FADE_S);
    expect([f.leaves(key), f.farShare(key, t + 0.1 * FADE_S)]).toEqual([false, expect.closeTo(0.85, 6)]);
  });

  it('a stamp and the clock tell the shader the age of a fade, whenever the page began and across the clock\'s turn', () => {
    for (const since of [0, 0.01, 2.1, 2.124, 999.99, 86_400.5])
      for (const age of [0, 0.05, 0.12, FADE_S]) {
        const stamp = fadeStamp(since);
        expect(stamp).toBeGreaterThanOrEqual(1);
        expect(stamp).toBeLessThanOrEqual(FADE_TICKS);
        // As the shader works it out.
        const told = ((fadeClock(since + age) - (stamp - 1) + FADE_TICKS) % FADE_TICKS) / FADE_TICKS_PER_S;
        expect(Math.abs(told - age)).toBeLessThanOrEqual(1 / FADE_TICKS_PER_S + 1e-6);
      }
  });

  it('keeps the draw of a chunk that goes while it fades, tells the far field where, and takes it away after', () => {
    const s = setup();
    s.pass(row(0, 4), []);
    // The world opens: nothing fades.
    expect([s.texel(0)[2], s.shown.fadeFrame()]).toEqual([0, false]);
    s.pass(row(1, 4), [0]);
    expect([...s.drawn].sort()).toEqual([0, 1, 2, 3, 4]);
    // Both draw in the edge ring's way, the one that goes past the message's own box.
    expect([s.texel(0)[0], s.texel(0)[1], s.texel(0)[3]]).toEqual([128, 0, 255]);
    expect([s.texel(4)[0], s.texel(4)[1], s.texel(4)[3]]).toEqual([128, 255, 0]);
    expect([s.texel(0)[2]! > 0, s.texel(4)[2]! > 0, s.texel(2)[2]]).toEqual([true, true, 0]);
    // Its models and its water are the far field's already.
    expect(s.cover.levelAt(1, 1, 1)).toBeNull();
    const { writes } = s;
    const before = writes();
    s.at(FADE_S / 2);
    expect([s.shown.fadeFrame(), s.drawn.has(0), writes() - before]).toEqual([true, true, 0]);
    s.at(FADE_S * 1.01);
    expect([s.shown.fadeFrame(), s.drawn.has(0), writes() - before, s.cover.state.min[0], s.texel(4)[2]]).toEqual([false, false, 1, 1, 0]);
    expect([s.shown.fadeFrame(), writes() - before]).toEqual([false, 1]);
  });

  it('makes its texture larger for a chunk that fades out past the message\'s box', () => {
    const s = setup();
    s.pass(row(0, 8), []);
    const { revision } = s.cover;
    // Eight chunks still, and the one that goes beside them: nine wide.
    s.pass(row(1, 8), [0]);
    expect([s.cover.state.size[0], s.cover.revision > revision, s.texel(8)[3], s.texel(0)[3]]).toEqual([9, true, 0, 255]);
  });

  it('a far node under a chunk that comes in is not left out until it has', () => {
    const s = setup();
    s.pass(row(0, 3), []);
    s.pass(row(0, 6), []);
    const box = (x: number): [number[], number[]] => [[x * CHUNK_M, 0, 0], [(x + 1) * CHUNK_M, CHUNK_M, CHUNK_M]];
    expect([1, 3, 4].map((x) => s.cover.hides(...box(x)) !== 0)).toEqual([true, false, false]);
    const { version } = s.cover;
    s.at(FADE_S * 1.01);
    s.shown.fadeFrame();
    expect([1, 3, 4].map((x) => s.cover.hides(...box(x)) !== 0)).toEqual([true, true, true]);
    expect(s.cover.version).toBeGreaterThan(version);
  });

  it('swaps at once: a chunk with water, a change between two near levels, a chunk drawn anew, and everything when it is off', () => {
    const water = setup([0, 4]);
    water.pass(row(0, 4), []);
    water.pass(row(1, 4), [0]);
    expect([water.drawn.has(0), water.shown.fadeFrame()]).toEqual([false, false]);
    const level = setup();
    level.pass(row(0, 4), []);
    level.pass(row(0, 4, 1), [0, 1]);
    expect(level.shown.fadeFrame()).toBe(false);
    const back = setup();
    back.pass(row(0, 4), []);
    back.pass(row(1, 4), [0]);
    back.pass(row(0, 5), []);
    back.at(FADE_S * 1.01);
    back.shown.fadeFrame();
    expect(back.drawn.has(0)).toBe(true);
    const off = setup([], false);
    off.pass(row(0, 4), []);
    off.pass(row(1, 4), [0]);
    expect([off.drawn.has(0), off.texel(4)[2], off.shown.fadeFrame()]).toEqual([false, 0, false]);
    expect([voxelFadeFromUrl('?voxelFade=off'), voxelFadeFromUrl('')]).toEqual([false, true]);
  });

  it('views with parts of their own end every fade, and a draw kept for one goes', () => {
    const s = setup();
    s.pass(row(0, 4), []);
    s.pass(row(1, 4), [0]);
    s.shown.tell(undefined, [{ view: 'main', at: [0, 0], reach: 100, nearCover: row(1, 4) }]);
    expect([s.drawn.has(0), s.shown.fadeFrame()]).toEqual([false, false]);
  });
});
