/**
 * When the coarse floors round the bodies are looked at: all of them every few steps, at once where a focus came or
 * went far, and one alone in the step after its fine ground changed; and that a body far over the ground asks for none.
 * The physics port and the coarse ground are stand-ins.
 */
import { chunkGrid, type FarGround } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';
import type { PhysicsPort3D } from './ports';
import { FLOOR_BELOW_M, FLOOR_LOOK_STEPS, VoxelFloors, type FloorFocus } from './voxel-floor';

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
  /** How often a column was asked whether its fine ground is in, and its coarse ground was read. */
  asked: { count: number; read: number };
  /** The changes of the port's world: how many colliders each took out and put in. */
  changes: [number, number][];
  /** How high the coarse ground of a column lies (metres; not named: 3). */
  tops: Map<string, number>;
  step(...foci: FloorFocus[]): void;
} {
  const colliders = new Set<string>();
  const fine = new Set<string>();
  const asked = { count: 0, read: 0 };
  const changes: [number, number][] = [];
  const tops = new Map<string, number>();
  const change = (ids: readonly string[], list: readonly { entityId: string }[]): void => {
    changes.push([ids.length, list.length]);
    ids.forEach((id) => colliders.delete(id));
    list.forEach((c) => colliders.add(c.entityId));
  };
  const port = { addStaticColliders: (list: never) => change([], list), removeStaticColliders: (ids: never) => change(ids, []), replaceStaticColliders: change } as unknown as PhysicsPort3D;
  const field = (cx: number, cz: number) => {
    const top = tops.get(`${cx},${cz}`) ?? 3;
    asked.read++;
    return { cells: 1, cellM: E / 2, heights: new Float32Array(4).fill(top), min: top, max: top };
  };
  const f = new VoxelFloors(port, grid, 'voxel:w:', { field } as unknown as FarGround);
  return { floors: f, colliders, fine, asked, changes, tops, step: (...foci) => f.step(foci, RADIUS, KEEP, (cx, cz) => (asked.count++, fine.has(`${cx},${cz}`))) };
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

  it('go and come as one change of the physics engine\'s world a look', () => {
    const w = floors();
    w.step(AT);
    const columns = w.floors.count;
    expect(w.changes).toEqual([[0, columns]]);
    // A column on: some are left behind, some lie ahead, and the fine ground of two is in.
    w.fine.add('0,0').add('1,0');
    w.changes.length = 0;
    w.step({ x: AT.x + E, z: AT.z });
    const [gone, come] = w.changes[0]!;
    expect(w.changes.length).toBe(1);
    expect([gone > 2, come > 2, w.colliders.size]).toEqual([true, true, columns - gone + come]);
    expect(w.floors.count).toBe(w.colliders.size);
    expect(w.floors.counters).toMatchObject({ added: columns + come, removed: gone, handedOver: 2 });
    // Nothing to change changes nothing.
    w.changes.length = 0;
    for (let i = 0; i < 2 * FLOOR_LOOK_STEPS; i++) w.step({ x: AT.x + E, z: AT.z });
    expect(w.changes).toEqual([]);
  });

  /** A body over {@link AT}, `m` metres high. */
  const over = (m: number): FloorFocus => ({ ...AT, y: m * 2 });
  const HIGH = 3 + FLOOR_BELOW_M;

  it('are not made under a body far over them, which counts as held', () => {
    const w = floors();
    for (let i = 0; i < 40; i++) w.step({ x: AT.x + i * E, z: AT.z, y: 500 });
    expect([w.colliders.size, w.changes]).toEqual([0, []]);
    const at = AT.x / 2 + 39 * (E / 2);
    expect([w.floors.holds(at, AT.z / 2, 250), w.floors.holds(at, AT.z / 2, HIGH), w.floors.holds(at, AT.z / 2)]).toEqual([true, false, false]);
    // A column nobody is near is not known: it holds nothing, however high.
    expect(w.floors.holds(AT.x / 2, AT.z / 2, 250)).toBe(false);
    // Their heights are, and are read once.
    expect(w.floors.band(39, 0)).toEqual([3, 3]);
    const read = w.asked.read;
    for (let i = 0; i < 4 * FLOOR_LOOK_STEPS; i++) w.step({ x: AT.x + 39 * E, z: AT.z, y: 500 });
    expect(w.asked.read).toBe(read);
  });

  it('are there before a body comes down to them, and stay until it is well over them again', () => {
    const w = floors();
    w.step(over(HIGH + 6));
    expect(w.floors.count).toBe(0);
    // In the step after it fell four metres, whenever the last look was.
    w.step(over(HIGH + 3));
    expect(w.floors.count).toBe(0);
    w.step(over(HIGH - 1));
    const columns = w.floors.count;
    expect(columns).toBeGreaterThan(60);
    expect(w.floors.holds(AT.x / 2, AT.z / 2, HIGH - 1)).toBe(true);
    w.step(over(HIGH + 6));
    expect(w.floors.count).toBe(columns);
    w.step(over(HIGH + 12));
    expect([w.floors.count, w.colliders.size]).toEqual([0, 0]);
    // Another body below them asks for them, and keeps them.
    w.step(over(HIGH + 12), over(5));
    expect(w.floors.count).toBe(columns);
    w.step(over(5), over(HIGH + 12));
    expect(w.floors.count).toBe(columns);
  });

  it('are made where the ground is high enough, and everywhere round a view', () => {
    const w = floors();
    w.tops.set('2,1', 200).set('1,1', -200);
    w.step(over(220));
    expect([...w.colliders]).toEqual(['voxel:w:floor:2,1']);
    w.step(over(220), AT);
    expect(w.floors.count).toBeGreaterThan(60);
    expect(w.colliders.has('voxel:w:floor:1,1')).toBe(true);
  });
});
