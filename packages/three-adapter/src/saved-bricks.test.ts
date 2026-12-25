import { DEFAULT_PROBE_SPACING } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { brickSide, PROBE_BRICK_SIDE } from './probe-bricks';
import { emptyPackedProbeTile, PROBE_BRICK_HALVES } from './probe-pack';
import { SavedBricks } from './saved-bricks';
import type { SavedProbeTile, SavedSurfaceLight } from './surface-bake-file';
import { liveProbeTileKey } from './surface-probes';

const SIDE = brickSide(DEFAULT_PROBE_SPACING, 0);
const POINTS = PROBE_BRICK_SIDE ** 3;
const SLICE = PROBE_BRICK_SIDE * PROBE_BRICK_SIDE * 4;

function brick(x: number, light: number, off = 0): SavedProbeTile {
  const min: [number, number, number] = [x * SIDE + off, 0, 0];
  return { key: liveProbeTileKey({ key: `b0:${x},0,0` }), min, max: [min[0] + SIDE, SIDE, SIDE], resolution: [PROBE_BRICK_SIDE, PROBE_BRICK_SIDE, PROBE_BRICK_SIDE], brick: true, validity: new Float32Array(POINTS).fill(1), data: Uint16Array.from({ length: PROBE_BRICK_HALVES }, (_, i) => (light + i) % 65536) };
}
const scene = (...probes: SavedProbeTile[]): SavedSurfaceLight => ({ level: 0, pages: 0, texels: new Uint16Array(0), tiles: [], probes });
const told = (s: SavedBricks): string[] => {
  const out: string[] = [];
  s.changed((i) => out.push(s.bricks[i]!.key));
  return out.sort();
};

describe("the bricks of the followed scenes' bakes", () => {
  it('are told once each, and again only where a bake read since has another at their place', () => {
    const s = new SavedBricks();
    expect(s.waiting).toBe(false);
    const a = scene(brick(0, 1), brick(1, 2));
    s.set([['a', a]]);
    expect(s.bricks.map((b) => b.key)).toEqual(['b0:0,0,0', 'b0:1,0,0']);
    expect(s.waiting).toBe(true);
    expect(told(s)).toEqual(['b0:0,0,0', 'b0:1,0,0']);
    expect([s.waiting, told(s)]).toEqual([false, []]);
    // Another scene joins, of two bricks at one place the later's is drawn; then the first goes.
    const b = scene(brick(1, 50), brick(2, 60));
    const before = s.bricks;
    s.set([['a', a], ['b', b]]);
    expect(s.bricks).not.toBe(before);
    expect(s.bricks.length).toBe(3);
    expect(told(s)).toEqual(['b0:1,0,0', 'b0:2,0,0']);
    s.set([['b', b]]);
    expect(told(s)).toEqual([]);
    // Two changes before the next telling: what it told last is what counts.
    s.set([['a', a], ['b', b]]);
    s.set([['a', a]]);
    expect(told(s)).toEqual(['b0:0,0,0', 'b0:1,0,0']);
  });

  it('are put where they go as the file has them', () => {
    const s = new SavedBricks();
    const t = brick(3, 7);
    s.set([['a', scene(brick(0, 1), t)]]);
    const out = new Uint16Array(2 * PROBE_BRICK_HALVES);
    const validity = new Float32Array(POINTS);
    expect(s.lit()).toBe(true);
    expect(s.pack(1, out, SLICE, 2 * SLICE, validity)).toBe(true);
    for (let z = 0; z < PROBE_BRICK_HALVES / SLICE; z += 1) {
      expect(out.subarray(z * 2 * SLICE, z * 2 * SLICE + SLICE)).toEqual(new Uint16Array(SLICE));
      expect(out.subarray(z * 2 * SLICE + SLICE, (z + 1) * 2 * SLICE)).toEqual(t.data.subarray(z * SLICE, (z + 1) * SLICE));
    }
    expect(validity).toEqual(t.validity);
    expect(s.pack(1, out, 0, SLICE, validity)).toBe(false);
  });

  it('a tile that is no brick of the live probes stands as a tile of its own', () => {
    const s = new SavedBricks();
    const room: SavedProbeTile = { key: 'live:room', min: [0, 0, 0], max: [8, 3, 5], resolution: [5, 3, 4], brick: false, validity: new Float32Array(60), data: emptyPackedProbeTile([5, 3, 4]).data };
    s.set([['a', scene(room, brick(0, 1), brick(4, 1, 0.5))]]);
    expect(s.bricks.map((b) => b.key)).toEqual(['b0:0,0,0']);
    expect(s.others.map((t) => [t.key, t.packed.nx, t.packed.ny, t.packed.depth * t.packed.nx * t.packed.ny * 4])).toEqual([['saved:a:live:room', 5, 3, room.data.length], ['saved:a:live:b0:4,0,0', 4, 4, PROBE_BRICK_HALVES]]);
    expect(s.count).toBe(3);
  });

  it('are another list with every scene that comes or goes, though none of its bricks is another', () => {
    const s = new SavedBricks();
    const a = scene(brick(0, 1));
    const { key, ...room } = brick(9, 4);
    const b = scene({ ...room, key: `${key} of a room`, brick: false });
    s.set([['a', a]]);
    expect(told(s)).toEqual(['b0:0,0,0']);
    const before = s.bricks;
    // What draws them looks at the other tiles only when it takes a list over.
    s.set([['a', a], ['b', b]]);
    expect(s.bricks).not.toBe(before);
    expect([s.bricks.length, s.others.length, told(s)]).toEqual([1, 1, []]);
    s.set([['a', a], ['b', scene()]]);
    expect(s.bricks).not.toBe(before);
    expect([s.bricks.length, s.others.length, told(s)]).toEqual([1, 0, []]);
  });
});
