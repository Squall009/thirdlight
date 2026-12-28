/**
 * When the coarse floors round the bodies are looked at: all of them every few steps, at once where a focus came or
 * went far, and one alone in the step after its fine ground changed. The physics port and the coarse ground are
 * stand-ins.
 */
import { chunkGrid, type FarGround } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import type { PhysicsPort3D } from './ports';
import { FLOOR_LOOK_STEPS, VoxelFloors } from './voxel-floor';

const grid = chunkGrid(32);
const E = grid.edge;
const RADIUS = 5 * E;
const KEEP = RADIUS + 16;

function floors(): {
  floors: VoxelFloors;
  /** The colliders in the port. */
  colliders: Set<string>;
  /** Chunk columns whose fine ground is in. */
  fine: Set<string>;
  /** How often a column was asked whether its fine ground is in. */
  asked: { count: number };
  step(...foci: { x: number; z: number }[]): void;
} {
  const colliders = new Set<string>();
  const fine = new Set<string>();
  const asked = { count: 0 };
  const port = {
    addStaticColliders: (list: readonly { entityId: string }[]) => list.forEach((c) => colliders.add(c.entityId)),
    removeStaticColliders: (ids: readonly string[]) => ids.forEach((id) => colliders.delete(id)),
  } as unknown as PhysicsPort3D;
  const ground = { field: () => ({ cells: 1, cellM: E / 2, heights: new Float32Array(4).fill(3), min: 3, max: 3 }) } as unknown as FarGround;
  const f = new VoxelFloors(port, grid, 'voxel:w:', ground);
  return { floors: f, colliders, fine, asked, step: (...foci) => f.step(foci, RADIUS, KEEP, (cx, cz) => (asked.count++, fine.has(`${cx},${cz}`))) };
}

const AT = { x: 16, z: 16 };

describe('the coarse floors round the bodies', () => {
  it('are all looked at every few steps, not in each', () => {
    const w = floors();
    w.step(AT);
    const columns = w.floors.count;
    expect(columns).toBeGreaterThan(60);
    expect(w.colliders.size).toBe(columns);
    w.asked.count = 0;
    for (let i = 0; i < 10 * FLOOR_LOOK_STEPS; i++) w.step({ x: AT.x + (i % 4), z: AT.z });
    expect(w.asked.count).toBe(10 * columns);
  });

  it('go in the step after their column\'s fine ground came, and only then are handed over', () => {
    const w = floors();
    w.step(AT);
    const columns = w.floors.count;
    w.asked.count = 0;
    w.fine.add('0,0');
    w.floors.groundChanged(0, 0);
    // Another column's change leaves its floor as it was; one where no floor stands is not asked about.
    w.floors.groundChanged(1, 0);
    w.floors.groundChanged(1000, 0);
    w.step(AT);
    expect(w.asked.count).toBe(2);
    expect(w.floors.handsOver).toBe(true);
    expect(w.colliders.has('voxel:w:floor:0,0')).toBe(false);
    expect(w.floors.count).toBe(columns - 1);
    expect(w.floors.counters.handedOver).toBe(1);
    // The heights its column's collision is asked for are kept.
    expect(w.floors.band(0, 0)).toEqual([3, 3]);
    w.step(AT);
    expect(w.floors.handsOver).toBe(false);
    expect(w.asked.count).toBe(2);
  });

  it('go within a look where nobody told, and come back when the fine ground went', () => {
    const w = floors();
    w.step(AT);
    const columns = w.floors.count;
    w.fine.add('1,1');
    for (let i = 0; i < FLOOR_LOOK_STEPS; i++) w.step(AT);
    expect(w.floors.count).toBe(columns - 1);
    w.fine.delete('1,1');
    for (let i = 0; i < FLOOR_LOOK_STEPS; i++) w.step(AT);
    expect(w.floors.count).toBe(columns);
  });

  it('follow a focus that jumps, comes or goes in the same step', () => {
    const w = floors();
    w.step(AT);
    const far = { x: AT.x + 100 * E, z: AT.z };
    w.step(far);
    expect(w.floors.holds(far.x / 2, far.z / 2)).toBe(true);
    expect(w.floors.holds(AT.x / 2, AT.z / 2)).toBe(false);
    w.step(far, AT);
    expect(w.floors.holds(AT.x / 2, AT.z / 2)).toBe(true);
    w.step(far);
    expect(w.floors.holds(AT.x / 2, AT.z / 2)).toBe(false);
  });
});
