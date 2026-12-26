/**
 * What of the loaded objects and cells may be held: the nearest mark from a
 * collider's object up its parents, a structure object's mark for its whole
 * grid, else the voxel material behind the surface; and the placed ledges
 * where their objects stand now, moved, turned or upside down.
 */
import type { EntityV3, VoxelMaterialInfo } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { ClimbMarks, voxelClimbOf } from './climb-marks';
import { gridBodyId } from './voxel-grid-host';

import type { TransformState } from './types';

type V3 = [number, number, number];
type Q = [number, number, number, number];
const at = (position: V3, rotation: Q = [0, 0, 0, 1]): TransformState => ({ position, rotation, scale: [1, 1, 1] });
const entity = (id: string, components: Record<string, unknown>): EntityV3 => ({ id, components: { transform: at([0, 0, 0]), ...components } }) as unknown as EntityV3;
const UP = { x: 0, y: 1, z: 0 };
const P = { x: 0, y: 0, z: 0 };
const ALL = { ledges: true, walls: true, vault: true };
const EDGES = { ledges: true, walls: false, vault: true };

/** A game of `entities` with these parents and transforms; cells of `stone` (climbed) under y 0 for x < 0, of `mud` (unmarked) for x ≥ 0, a skin of air 0.3 m thick over them. */
function game(entities: EntityV3[], parents: Record<string, string> = {}, transforms: Record<string, TransformState> = {}) {
  const material = (id: number, climb: VoxelMaterialInfo['climb']): VoxelMaterialInfo => ({ id, climb }) as unknown as VoxelMaterialInfo;
  const stone = material(1, ALL);
  const mud = material(2, null);
  const curr = new Map(Object.entries(transforms));
  const off = new Set<string>();
  // Two worlds are loaded: the second is of mud all over.
  const cells = (name: string) => ({ materialAt: (x: number, y: number) => (y > -0.3 ? null : name === 'w1' && x < 0 ? stone : mud) });
  const voxels = voxelClimbOf({ materials: new Map([[1, stone], [2, mud]]), api: { world: (name) => (name === 'w1' || name === 'w2' ? cells(name) : null) } });
  const marks = new ClimbMarks({ curr, parentOf: (id) => parents[id], inactive: () => off, voxels });
  for (const e of entities) marks.add(e);
  return { marks, curr, off };
}

describe('what is said of a surface', () => {
  it('comes from the nearest mark up its object\'s parents', () => {
    const { marks } = game([entity('house', { climbable: { walls: true } }), entity('sill', { climbable: {} }), entity('glass', { climbable: { ledges: false } }), entity('tree', {})], { door: 'house', sill: 'house', glass: 'sill' });
    expect(marks.of('door', P, UP)).toEqual(ALL);
    expect(marks.of('sill', P, UP)).toEqual(EDGES);
    expect(marks.of('glass', P, UP)).toEqual({ ledges: false, walls: false, vault: true });
    expect(marks.of('tree', P, UP)).toBeNull();
  });

  it('for voxel cells comes from the material behind the surface, a rounded one\'s too; for a structure\'s from its object first', () => {
    const { marks } = game([entity('tower', { climbable: {}, voxelStructure: { world: 'w1', grid: 3 } }), entity('shed', { voxelStructure: { world: 'w1', grid: 4 } })]);
    expect(marks.of('voxel:w1:0,0,0', { x: -1, y: 0, z: 0 }, UP)).toEqual(ALL);
    expect(marks.of('voxel:w1:0,0,0', { x: 1, y: 0, z: 0 }, UP)).toBeNull();
    // Each body's own world is asked, and one that has been unloaded says nothing.
    expect(marks.of('voxel:w2:0,0,0', { x: -1, y: 0, z: 0 }, UP)).toBeNull();
    expect(marks.of('voxel:gone:0,0,0', { x: -1, y: 0, z: 0 }, UP)).toBeNull();
    expect(marks.of(gridBodyId('w1', 3), { x: -1, y: 0, z: 0 }, UP)).toEqual(EDGES);
    expect(marks.of(gridBodyId('w1', 4), { x: -1, y: 0, z: 0 }, UP)).toEqual(ALL);
    expect(marks.of('crate', { x: -1, y: 0, z: 0 }, UP)).toBeNull();
    marks.remove('tower');
    expect(marks.of(gridBodyId('w1', 3), { x: -1, y: 0, z: 0 }, UP)).toEqual(ALL);
  });

  it('is asked for at all only while something in the game says it', () => {
    const bare = new ClimbMarks({ curr: new Map(), parentOf: () => undefined, inactive: () => new Set() });
    expect([bare.any('ledges'), bare.any('walls'), bare.any('vault')]).toEqual([false, false, false]);
    bare.add(entity('crate', { climbable: {} }));
    expect([bare.any('ledges'), bare.any('walls'), bare.any('vault')]).toEqual([true, false, true]);
    bare.remove('crate');
    bare.add(entity('pipe', { ledge: { length: 2 } }));
    expect([bare.any('ledges'), bare.any('walls'), bare.any('vault')]).toEqual([true, false, false]);
  });
});

describe('a placed ledge', () => {
  const pipe = entity('pipe', { ledge: { length: 2 } });

  it('lies along its object\'s X, held from its front, and moves with what carries it', () => {
    const { marks, curr } = game([pipe], { pipe: 'lift' }, { lift: at([0, 1, 0]), pipe: at([3, 2, 0]) });
    const [l] = marks.ledgesNear({ x: 3, y: 3, z: 1 }, 1.5);
    expect(l).toMatchObject({ id: 'pipe', at: { x: 3, y: 3, z: 0 }, out: { z: 1 }, along: { x: 1 }, half: 1 });
    curr.set('lift', at([0, 5, 0]));
    expect(marks.ledgesNear({ x: 3, y: 3, z: 1 }, 1.5)).toEqual([]);
    expect(marks.ledgesNear({ x: 3, y: 7, z: 1 }, 1.5)[0]!.at.y).toBe(7);
  });

  it('turned about has its front there, upside down keeps it, and standing on end is none', () => {
    const r = Math.SQRT1_2;
    const seen = (rotation: Q) => game([pipe], {}, { pipe: at([0, 0, 0], rotation) }).marks.ledgesNear(P, 1)[0];
    const right = seen([0, r, 0, r])!;
    expect(right.out.x).toBeCloseTo(1, 6);
    expect(right.along.z).toBeCloseTo(-1, 6);
    // Turned half round about its front: the same edge, held from the same side; its along runs the other way, to the right of who faces it still.
    const over = seen([0, 0, 1, 0])!;
    expect(over.out.z).toBeCloseTo(1, 6);
    expect(over.along.x).toBeCloseTo(1, 6);
    expect(seen([0, 0, r, r])).toBeUndefined();
  });

  it('is gone while its object is switched off, or where its own mark says no', () => {
    const { marks, off } = game([pipe], {}, { pipe: at([0, 0, 0]) });
    expect(marks.ledgesNear(P, 1).length).toBe(1);
    off.add('pipe');
    expect(marks.ledgesNear(P, 1)).toEqual([]);
    const no = game([entity('pipe', { ledge: { length: 2 }, climbable: { ledges: false } })], {}, { pipe: at([0, 0, 0]) });
    expect(no.marks.ledgesNear(P, 1)).toEqual([]);
  });
});
