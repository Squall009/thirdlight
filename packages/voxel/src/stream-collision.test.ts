/**
 * Which job a body's ground comes by: the chunk's full derive, sent before the streaming work, wherever full derives
 * go out, so that no chunk is derived twice; a job of the collision alone only for chunks none is coming for. The
 * stream round it is a stand-in: chunks of air over stone that are resident from the start.
 */
import { describe, expect, it } from 'vitest';
import { chunkGrid, chunkKey } from './coords';
import { DirtyTracker } from './dirty-tracker';
import { createWorldStore } from './palette-store';
import { CollisionDerives, type CollisionDeriveHost } from './stream-collision';
import { TERRAIN_RULES } from './terrain-rules';
import type { WorkerPool } from './worker-pool';

const grid = chunkGrid(32);
const E = grid.edge;
const RADIUS = 160;
const HEIGHT = 40;
const FOCUS = { x: 0.5 * E, y: 0.5 * E, z: 0.5 * E };

function groundOf(coming: (cx: number, cy: number, cz: number) => boolean): {
  collision: CollisionDerives;
  /** Full derives asked for first, and the chunks of collision-only jobs, in order. */
  first: string[];
  alone: string[];
  derived: Set<number>;
  looked: { count: number };
  state: { coming: typeof coming; derivable: boolean };
} {
  const store = createWorldStore(grid);
  const first: string[] = [];
  const alone: string[] = [];
  const derived = new Set<number>();
  const looked = { count: 0 };
  const state = { coming, derivable: true };
  const pool = {
    room: () => 1000,
    cancel: () => undefined,
    submit: (r: { input: { chunk: { cx: number; cy: number; cz: number } } }) => {
      alone.push(`${r.input.chunk.cx},${r.input.chunk.cy},${r.input.chunk.cz}`);
      return new Promise(() => undefined);
    },
  } as unknown as WorkerPool;
  const has = (cx: number, cy: number, cz: number): boolean => derived.has(chunkKey(grid, cx, cy, cz));
  const host: CollisionDeriveHost = {
    store: {
      grid,
      voxelAt: store.voxelAt.bind(store),
      chunkForm: () => 'stored',
      chunkPayload: store.chunkPayload.bind(store),
    },
    grid,
    gridId: 0,
    pool,
    tracker: new DirtyTracker(),
    radius: 1,
    rules: TERRAIN_RULES,
    sectionEdge: 16,
    pieceTable: () => null,
    isResident: () => (looked.count++, true),
    fullReady: has,
    fullDerived: has,
    fullComing: (cx, cy, cz) => state.coming(cx, cy, cz),
    fullComingRound: () => state.coming(0, 0, 0) && state.coming(9, 0, 9),
    fullFirst: (cx, cy, cz) => (first.push(`${cx},${cy},${cz}`), true),
    fullCurrent: has,
    stamps: () => [0],
    derivable: () => state.derivable,
    setPart: () => true,
    emit: () => undefined,
    poke: () => undefined,
    counters: { collisionDerives: 0, collisionAir: 0, collisionRefused: 0 },
  };
  const collision = new CollisionDerives(host);
  collision.bounds = { radius: RADIUS, height: HEIGHT };
  collision.setFoci([FOCUS]);
  return { collision, first, alone, derived, looked, state };
}

/** Cells from the focus to a chunk's box along the ground. */
const off = (key: string): number => {
  const [cx, , cz] = key.split(',').map(Number) as [number, number, number];
  const gap = (v: number, c: number): number => Math.max(0, c * E - v, v - c * E - E);
  return Math.hypot(gap(FOCUS.x, cx), gap(FOCUS.z, cz));
};

const round = (g: ReturnType<typeof groundOf>): void => {
  g.collision.look();
  g.collision.request(Infinity);
};

describe('the ground of bodies', () => {
  it('is the full derive\'s, sent first near a body and once, where full derives go out', () => {
    const g = groundOf(() => true);
    round(g);
    expect(g.alone).toEqual([]);
    expect(g.first.length).toBeGreaterThan(9);
    expect(new Set(g.first).size).toBe(g.first.length);
    // Near ones alone, the nearest first, the body's own chunk among the first
    expect(Math.max(...g.first.map(off))).toBeLessThan(64);
    // (what lies over a body counts as farther than the ground beside it).
    const under = g.first.filter((k) => Number(k.split(',')[1]) <= 0).map(off);
    expect(under).toEqual([...under].sort((a, b) => a - b));
    expect(g.first.slice(0, 3)).toContain('0,0,0');
    const asked = g.first.length;
    for (let i = 0; i < 10; i++) round(g);
    expect(g.first.length).toBe(asked);
    expect(g.alone).toEqual([]);
  });

  it('comes by a job of its own where none goes out, and for a chunk whose full derive stopped coming', () => {
    const g = groundOf(() => false);
    round(g);
    expect(g.first).toEqual([]);
    // All within the ring, not the near ones only.
    expect(Math.max(...g.alone.map(off))).toBeGreaterThan(RADIUS - E);
    const late = groundOf(() => true);
    round(late);
    const near = [...late.first];
    late.state.coming = () => false;
    round(late);
    for (const k of near) expect(late.alone).toContain(k);
  });

  it('goes first again where the full derives were held back meanwhile', () => {
    const g = groundOf(() => true);
    round(g);
    const near = [...g.first];
    // Held back, and nothing of its own can go out either (a chunk beside it is on its way).
    g.state.coming = () => false;
    g.state.derivable = false;
    round(g);
    expect(g.alone).toEqual([]);
    g.state.coming = () => true;
    g.state.derivable = true;
    g.first.length = 0;
    round(g);
    expect(g.first).toEqual(near);
  });

  it('asks nothing more about a chunk that has had its full result', () => {
    const g = groundOf(() => false);
    for (let cx = -6; cx <= 7; cx++) for (let cz = -6; cz <= 7; cz++) for (let cy = -2; cy <= 3; cy++) g.derived.add(chunkKey(grid, cx, cy, cz));
    round(g);
    expect(g.alone).toEqual([]);
    const asked = g.looked.count;
    expect(asked).toBeGreaterThan(0);
    for (let i = 0; i < 10; i++) round(g);
    expect(g.looked.count).toBe(asked);
    // One that left the stream and came back is asked about again.
    g.derived.delete(chunkKey(grid, 1, 0, 0));
    g.collision.dropped(1, 0, 0);
    round(g);
    expect(g.alone).toEqual(['1,0,0']);
  });
});
