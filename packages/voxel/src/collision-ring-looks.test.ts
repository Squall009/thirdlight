/**
 * When the collision ring looks through the chunks round a focus: once it has gone some cells, not in every step, and
 * at every step in between each chunk within the add bounds has its body all the same. Bodies and stream are stand-ins:
 * every chunk has something to collide.
 */
import { describe, expect, it } from 'vitest';
import { chunkNearFoci, COLLISION_RING_LOOK_CELLS, CollisionRing, collisionRingBounds } from './collision-ring';
import { chunkGrid, chunkKey } from './coords';
import type { Focus } from './stream-ring';

const grid = chunkGrid(16);
const E = grid.edge;
const RADIUS = 64;
const HEIGHT = 24;
/** The chunks there are: a square of columns three rows high. */
const SPAN = 24;
const all = Array.from({ length: SPAN * SPAN * 3 }, (_, i) => ({ cx: (i % SPAN) - SPAN / 2, cz: (Math.floor(i / SPAN) % SPAN) - SPAN / 2, cy: Math.floor(i / (SPAN * SPAN)) - 1 }));

function ringOf(hysteresis = 16): { ring: CollisionRing<true>; resident: Set<number>; bodies: Set<number>; asked: { count: number }; key(c: { cx: number; cy: number; cz: number }): number } {
  const key = (c: { cx: number; cy: number; cz: number }): number => chunkKey(grid, c.cx, c.cy, c.cz);
  const resident = new Set(all.map(key));
  const bodies = new Set<number>();
  const asked = { count: 0 };
  const ring = new CollisionRing<true>({
    grid,
    bodies: { set: (k) => (bodies.add(k), 100), remove: (k) => void bodies.delete(k) },
    feed: { isResident: (cx, cy, cz) => (asked.count++, resident.has(chunkKey(grid, cx, cy, cz))), collisionOf: () => true, setPart: () => true },
    bounds: collisionRingBounds({ radius: RADIUS, height: HEIGHT }, hysteresis),
    addMsPerUpdate: Infinity,
  });
  return { ring, resident, bodies, asked, key };
}

/** What must have a body with the foci there, and what may. */
function check(r: ReturnType<typeof ringOf>, foci: readonly Focus[], what: string): void {
  const b = r.ring.bounds;
  for (const c of all) {
    const near = (past: number, height: number): boolean => chunkNearFoci(grid, foci, c.cx, c.cy, c.cz, past, height);
    if (near(b.radius, b.height) && r.resident.has(r.key(c))) expect(r.bodies.has(r.key(c)), `${what}: ${c.cx},${c.cy},${c.cz} has a body`).toBe(true);
    if (!near(b.keepRadius + COLLISION_RING_LOOK_CELLS, b.keepHeight + COLLISION_RING_LOOK_CELLS)) expect(r.bodies.has(r.key(c)), `${what}: ${c.cx},${c.cy},${c.cz} has none`).toBe(false);
  }
}

describe('the collision ring\'s looks', () => {
  it('come once a focus has gone some cells, and every chunk within the add bounds has its body at every step', () => {
    const r = ringOf();
    const at = (i: number): Focus => ({ x: i, y: 4 + i / 16, z: i / 2 });
    for (let i = 0; i <= 96; i++) {
      r.ring.setFoci([at(i)]);
      r.ring.update();
      check(r, [at(i)], `step ${i}`);
    }
    // 107 cells of way: a look each time it has gone the look's distance, and the first.
    expect(r.ring.looks).toBeLessThanOrEqual(1 + Math.ceil(Math.hypot(96, 48) / COLLISION_RING_LOOK_CELLS));
    // Standing, nothing is asked at all.
    const asked = r.asked.count;
    for (let i = 0; i < 100; i++) r.ring.update();
    expect(r.asked.count).toBe(asked);
  });

  it('come at every move where the bounds have no hysteresis to spare', () => {
    const r = ringOf(0);
    for (let i = 0; i < 20; i++) {
      r.ring.setFoci([{ x: i, y: 0, z: 0 }]);
      r.ring.update();
    }
    expect(r.ring.looks).toBe(20);
  });

  it('are not waited for by a chunk that comes in: it has its body with the next update, one out of reach or gone again has none', () => {
    const r = ringOf();
    const late = { cx: 2, cy: 0, cz: 0 };
    const gone = { cx: -2, cy: 0, cz: 0 };
    const far = { cx: 11, cy: 0, cz: 0 };
    for (const c of [late, gone, far]) r.resident.delete(r.key(c));
    const foci = [{ x: 8, y: 4, z: 8 }];
    r.ring.setFoci(foci);
    r.ring.update();
    expect(r.bodies.has(r.key(late))).toBe(false);
    for (const c of [late, gone, far]) {
      r.resident.add(r.key(c));
      r.ring.loaded(c.cx, c.cy, c.cz);
    }
    r.resident.delete(r.key(gone));
    r.ring.unloaded(gone.cx, gone.cy, gone.cz);
    r.ring.update();
    expect([late, gone, far].map((c) => r.bodies.has(r.key(c)))).toEqual([true, false, false]);
    expect(r.ring.looks).toBe(1);
    check(r, foci, 'after');
  });

  it('come for a focus that joins, leaves, jumps and comes back', () => {
    const r = ringOf();
    const a = { x: -120, y: 4, z: -120 };
    const b = { x: 120, y: 4, z: 120 };
    for (const [i, foci] of [[a], [a, b], [b, a], [b], [a], [b, a], [a]].entries()) {
      r.ring.setFoci(foci);
      r.ring.update();
      check(r, foci, `foci ${i}`);
    }
    // New bounds are looked round again, wherever the focus is.
    const looks = r.ring.looks;
    r.ring.setBounds(collisionRingBounds({ radius: RADIUS + 2 * E, height: HEIGHT }, 16));
    r.ring.update();
    expect(r.ring.looks).toBe(looks + 1);
    check(r, [a], 'wider');
  });
});
