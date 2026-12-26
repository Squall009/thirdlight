/** What stops a look from one point to another, and what does not. */
import { describe, expect, it } from 'vitest';

import type { PhysicsPort3D, PhysicsQueryFilter3D, PhysicsVec3 } from './ports';
import { Sight } from './sight';

const A = { x: 0, y: 1, z: 0 };
const B = { x: 10, y: 1, z: 0 };

/** A line with these things on it, by how far along they stand (m), and what the game says of them. */
function line(things: readonly (readonly [string, number])[], says: { glass?: readonly string[]; parents?: Record<string, string>; lit?: (world: string) => boolean | null } = {}) {
  const asked: string[] = [];
  const port = {
    raycast: (_o: PhysicsVec3, d: PhysicsVec3, most: number, filter?: PhysicsQueryFilter3D) => {
      expect(filter?.holds).toBe(true);
      expect(Math.hypot(d.x, d.y, d.z)).toBeCloseTo(10, 6);
      const hit = things.find(([id, at]) => at <= most && filter?.accept?.(id) !== false);
      return hit === undefined ? null : { entityId: hit[0], distance: hit[1], normal: { x: -1, y: 0, z: 0 } };
    },
  } as unknown as PhysicsPort3D;
  const sight = new Sight({
    physics3d: port,
    seenThrough: (id) => says.glass?.includes(id) === true,
    parentOf: (id) => says.parents?.[id] ?? null,
    lit: (world) => {
      asked.push(world);
      return says.lit?.(world) ?? null;
    },
  });
  return { sight, asked, clear: (of?: string, to?: string) => sight.clear(A, B, of, to) };
}

describe('a look', () => {
  it('is stopped by a wall, and not by what stands behind the point one looks at', () => {
    expect(line([]).clear()).toBe(true);
    expect(line([['wall', 5]]).clear()).toBe(false);
    expect(line([['wall', 12]]).clear()).toBe(true);
    // The floor somebody lies on, or the wall a picture hangs on.
    expect(line([['wall', 9.99]]).clear()).toBe(true);
    const { sight } = line([['wall', 0]]);
    expect(sight.clear(A, A)).toBe(true);
    expect(sight.rays).toBe(0);
  });

  it('goes through what one sees through, but not through a wall behind it, nor through everything there is', () => {
    const glass = ['a', 'b', 'c', 'd', 'e'];
    expect(line([['a', 3]], { glass }).clear()).toBe(true);
    expect(line([['a', 3], ['b', 4]], { glass }).clear()).toBe(true);
    expect(line([['a', 3], ['wall', 4]], { glass }).clear()).toBe(false);
    expect(line(glass.map((id, i) => [id, i + 1]), { glass }).clear()).toBe(false);
    const { sight, clear } = line([['a', 3]], { glass });
    clear();
    expect(sight.rays).toBe(2);
  });

  it('goes through what belongs to one of the two: what they carry, what they sit in', () => {
    const parents = { shield: 'guard', door: 'car', car: 'driver' };
    expect(line([['shield', 1]], { parents }).clear()).toBe(false);
    expect(line([['shield', 1]], { parents }).clear('guard', 'player')).toBe(true);
    expect(line([['door', 9]], { parents }).clear('guard', 'driver')).toBe(true);
    expect(line([['shield', 1], ['wall', 5]], { parents }).clear('guard')).toBe(false);
  });

  it('goes through a voxel world where light does, and through its cells that nothing draws', () => {
    const cell = (x: number): readonly [string, number] => [`voxel:town:${x},0,0`, x];
    const dark = line([cell(2), cell(3)], { lit: () => false });
    expect(dark.clear()).toBe(false);
    const lit = line([cell(2), cell(3)], { lit: (w) => w === 'town' });
    expect(lit.clear()).toBe(true);
    // The world is asked once for the whole way.
    expect(lit.asked).toEqual(['town']);
    expect(line([['voxel:town:undrawn:0,0,0', 2]]).clear()).toBe(true);
    expect(line([['voxel:gone:0,0,0', 2]]).clear()).toBe(false);
  });

  it('sees everything where there is no physics world', () => {
    expect(new Sight({ physics3d: undefined, seenThrough: () => false, parentOf: () => null, lit: () => null }).clear(A, B)).toBe(true);
  });
});
