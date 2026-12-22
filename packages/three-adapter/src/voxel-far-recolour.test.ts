/** A far palette change's recolour steps: nodes visited a step within the caller's slice, at least one, in order. */
import { describe, expect, it } from 'vitest';

import { FAR_PALETTE_STALE_FRAMES, FarRecolourQueue, holdsChangedLook, settleFarPalette, type FarPaletteState } from './voxel-far-recolour';

describe('the far recolour queue', () => {
  it('asks a node for the words it holds, the first time and after', () => {
    const a = Uint16Array.from({ length: 5000 }, (_, i) => (i % 3 === 0 ? 7 : 65535));
    const b = Uint16Array.of(9, 9, 7);
    const changed = (...words: number[]): Uint8Array => {
      const c = new Uint8Array(65536);
      for (const w of words) c[w] = 1;
      return c;
    };
    for (let round = 0; round < 2; round++) {
      expect(holdsChangedLook(a, changed(9))).toBe(false);
      expect(holdsChangedLook(b, changed(9))).toBe(true);
      expect(holdsChangedLook(a, changed(65535))).toBe(true);
      expect(holdsChangedLook(b, changed(65535))).toBe(false);
      expect(holdsChangedLook(b, changed())).toBe(false);
    }
  });

  it('visits at least one node a step and stops where the slice ends, in order, until none is left', () => {
    const q = new FarRecolourQueue<string>();
    const seen: string[] = [];
    q.start(['a', 'b', 'c', 'd', 'e']);
    // A slice already spent: one node.
    expect(q.step(() => false, (k) => seen.push(k))).toBe(false);
    expect(seen).toEqual(['a']);
    // A slice that lasts two more visits after the first: three nodes.
    let left = 2;
    expect(q.step(() => left-- > 0, (k) => seen.push(k))).toBe(false);
    expect(seen).toEqual(['a', 'b', 'c', 'd']);
    expect(q.pending).toBe(1);
    expect(q.step(() => true, (k) => seen.push(k))).toBe(true);
    expect(seen).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect([q.steps, q.visited, q.pending]).toEqual([3, 5, 0]);
    // Nothing left: a step visits nothing and is not counted.
    expect(q.step(() => true, (k) => seen.push(k))).toBe(true);
    expect(q.steps).toBe(3);
  });

  it('a new change replaces what an earlier one left, and a clear drops it', () => {
    const q = new FarRecolourQueue<number>();
    const seen: number[] = [];
    q.start([1, 2, 3]);
    q.step(() => false, (k) => seen.push(k));
    q.start([7, 8]);
    expect(q.pending).toBe(2);
    q.step(() => false, (k) => seen.push(k));
    q.clear();
    expect(q.pending).toBe(0);
    expect(seen).toEqual([1, 7]);
  });

  it('visits the node nearest the eye first, one node a step past a spent slice; no eye: in the order given', () => {
    const q = new FarRecolourQueue<string>();
    const at: Record<string, readonly number[]> = { a: [40, 0, 0], b: [0, 5, 0], c: [-90, 10, 3], d: [8, 8, 2] };
    const seen: string[] = [];
    q.start(['a', 'b', 'c', 'd'], (k) => at[k]!);
    while (!q.step(() => false, (k) => seen.push(k)));
    expect(seen).toEqual(['a', 'b', 'c', 'd']);
    seen.length = 0;
    q.eye = [0, 0, 0];
    q.start(['a', 'b', 'c', 'd'], (k) => at[k]!);
    while (!q.step(() => false, (k) => seen.push(k)));
    expect(seen).toEqual(['b', 'd', 'a', 'c']);
    expect([q.steps, q.visited]).toEqual([8, 8]);
  });
});

/** A fake far view's palette states, one read a frame; the frames the settle waited. */
async function settle(states: FarPaletteState[], last: FarPaletteState): Promise<{ frames: number; counted: number }> {
  let counted = 0;
  const frames = await settleFarPalette(() => states[counted] ?? last, async () => void counted++);
  return { frames, counted };
}

describe('the settle on the far palette', () => {
  it('waits for a stale palette\'s redraw and every node baked again, frame by frame, then goes on', async () => {
    // Stale for three frames, then drawn and baked again over five, then current: eight frames.
    expect(await settle(['stale', 'stale', 'stale', 'working', 'working', 'working', 'working', 'working'], 'drawn')).toEqual({ frames: 8, counted: 8 });
    // Working for longer than the stale bound: still waited out (it ends by itself).
    const long = Array<FarPaletteState>(FAR_PALETTE_STALE_FRAMES * 3).fill('working');
    expect((await settle(long, 'drawn')).frames).toBe(FAR_PALETTE_STALE_FRAMES * 3);
  });

  it('goes on at the bound when a stale palette is never drawn (a page looking away), and waits no frame when nothing is pending', async () => {
    expect(await settle([], 'stale')).toEqual({ frames: FAR_PALETTE_STALE_FRAMES, counted: FAR_PALETTE_STALE_FRAMES });
    expect(await settle([], 'drawn')).toEqual({ frames: 0, counted: 0 });
  });
});
