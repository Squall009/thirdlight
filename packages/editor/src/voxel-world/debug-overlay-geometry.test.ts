/**
 * The Roles view's tints come from the role traits table (a row drawn as a body near gets one, any other none, a
 * row added to the table gets one with no code changed), its faces are those of a tinted cell against an untinted
 * one in its cell's tint; the Barriers view's faces are those of the rows drawn nowhere that block walkers; and the
 * Scene view's page side shows a view's overlay while it is on and hides it off.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { chunkGrid, createDenseChunk, localIndex, packSeeThroughFocus, ROLE_TRAITS, VOXEL_ROLE, type DenseChunk, type RoleTraits, type SeeThroughFocus } from '@thirdlight/voxel';
import { BARRIER_TINT, barrierOverlayGeometry, barrierTints, roleOverlayGeometry, roleTintLegend, roleTints } from './debug-overlay-geometry';
import { SceneVoxelViews } from '../viewport/scene-voxel-views';
import type { SceneVoxelsIn } from './scene-voxels-wire';

describe('the Roles view\'s tints', () => {
  it('one a row of the table drawn as a body near, none for any other row; hues apart', () => {
    const tints = roleTints();
    expect(tints.length).toBe(ROLE_TRAITS.length);
    ROLE_TRAITS.forEach((t, i) => expect(tints[i] !== null, `row ${i} (${t.name})`).toBe(t.name !== null && t.nearBody));
    const keys = tints.filter((c) => c !== null).map((c) => c!.map((v) => v.toFixed(3)).join(','));
    expect(new Set(keys).size).toBe(keys.length);
    expect(roleTintLegend().map((l) => l.name)).toEqual(ROLE_TRAITS.filter((t) => t.name !== null && t.nearBody).map((t) => t.name));
  });

  it('follows the table: a row added there is tinted, a row no longer drawn near is not', () => {
    const wall = ROLE_TRAITS[VOXEL_ROLE.wall]!;
    const table: RoleTraits[] = [...ROLE_TRAITS];
    table[13] = { ...wall, name: 'beam' };
    table[VOXEL_ROLE.wall] = { ...wall, nearBody: false };
    const tints = roleTints(table);
    expect(tints[13]).not.toBeNull();
    expect(tints[VOXEL_ROLE.wall]).toBeNull();
    expect(roleTintLegend(table).map((l) => l.name)).toContain('beam');
  });

  it('tints each face of a tinted cell against an untinted one, in its cell\'s tint; a face against a chunk not read is left out', () => {
    const grid = chunkGrid(32);
    const chunk = createDenseChunk(grid);
    // Two wall cells side by side on one floor cell, in air.
    const set = (c: DenseChunk, x: number, y: number, z: number, role: number): void => {
      const i = localIndex(grid, x, y, z);
      c.material[i] = 9;
      c.role[i] = role;
      c.shape[i] = 15;
    };
    set(chunk, 4, 4, 4, VOXEL_ROLE.floor);
    set(chunk, 4, 5, 4, VOXEL_ROLE.wall);
    set(chunk, 5, 5, 4, VOXEL_ROLE.wall);
    // A wall cell on the chunk's own face: its neighbour lies in a chunk not read.
    set(chunk, 31, 10, 10, VOXEL_ROLE.wall);
    const src = { grid, chunk: (cx: number, cy: number, cz: number, out: DenseChunk): boolean => (cx === 0 && cy === 0 && cz === 0 ? (out.material.set(chunk.material), out.role.set(chunk.role), out.shape.set(chunk.shape), out.wetness.set(chunk.wetness), true) : false) };
    const g = roleOverlayGeometry(src, [0, 0, 0], [1, 0, 0], { x: 0, y: 0, z: 0 });
    // The floor: five faces (its top under a wall); the wall on it four (the face the walls share and its foot on the
    // floor left out), the other five (its foot over air); the edge wall five (its face toward the chunk not read left out).
    expect(g.counts).toEqual({ floor: 5, wall: 14 });
    expect(g.positions.length).toBe(19 * 6 * 3);
    // Each vertex in its cell's tint.
    const tints = roleTints();
    const floor = tints[VOXEL_ROLE.floor]!;
    const firstFloor = [...g.colours.slice(0, 3)];
    expect(firstFloor.map((v) => v.toFixed(4))).toEqual(floor.map((v) => v.toFixed(4)));
  });
});

describe('the Barriers view', () => {
  it('tints the rows drawn neither near nor far that block walkers (the barrier), and draws the faces round its cells', () => {
    const tints = barrierTints();
    ROLE_TRAITS.forEach((t, i) => expect(tints[i] !== null, `row ${i} (${t.name})`).toBe(t.name !== null && !t.nearBody && !t.farBody && t.blocksWalkers !== false));
    expect(tints[VOXEL_ROLE.barrier]).toEqual(BARRIER_TINT);
    expect(tints.filter((c) => c !== null)).toHaveLength(1);
    const grid = chunkGrid(32);
    const chunk = createDenseChunk(grid);
    const set = (x: number, y: number, z: number, role: number): void => {
      const i = localIndex(grid, x, y, z);
      chunk.material[i] = 9;
      chunk.role[i] = role;
      chunk.shape[i] = 15;
    };
    // A barrier two cells tall on a wall cell, and a prop cell beside it (drawn by its model: not a barrier).
    set(6, 4, 6, VOXEL_ROLE.wall);
    set(6, 5, 6, VOXEL_ROLE.barrier);
    set(6, 6, 6, VOXEL_ROLE.barrier);
    set(7, 5, 6, VOXEL_ROLE.prop);
    const src = { grid, chunk: (cx: number, cy: number, cz: number, out: DenseChunk): boolean => (cx === 0 && cy === 0 && cz === 0 ? (out.material.set(chunk.material), out.role.set(chunk.role), out.shape.set(chunk.shape), out.wetness.set(chunk.wetness), true) : false) };
    const g = barrierOverlayGeometry(src, [0, 0, 0], [0, 0, 0], { x: 0, y: 0, z: 0 });
    // Ten faces: each cell's four sides (the prop's side among them), the upper one's top and the lower one's bottom on the wall.
    expect(g.counts).toEqual({ barrier: 10 });
    expect(g.positions.length).toBe(10 * 6 * 3);
    expect([...g.colours.slice(0, 3)].map((v) => v.toFixed(4))).toEqual(BARRIER_TINT.map((v) => v.toFixed(4)));
    // The Roles view draws none of them.
    expect(roleOverlayGeometry(src, [0, 0, 0], [0, 0, 0], { x: 0, y: 0, z: 0 }).counts).toEqual({ wall: 6 });
  });
});

describe('the Scene view\'s voxel views on the page', () => {
  it('draws a view\'s overlay while it is on, hides it off, tells the worker each switch, and drops a closed world\'s', () => {
    const parent = new THREE.Group();
    const posted: SceneVoxelsIn[] = [];
    const views = new SceneVoxelViews(() => parent, (m) => posted.push(m), () => undefined);
    expect(views.set({ regions: true, walk: false, roles: false, barriers: false })).toBe(true);
    expect(posted.at(-1)).toEqual({ t: 'views', views: { regions: true, walk: false, roles: false, barriers: false } });
    const quad = new Float32Array(18);
    views.received({ t: 'overlay', world: 'a', kind: 'regions', positions: quad, colours: quad, counts: { enclosed: 1 } });
    expect(views.drawn().worlds).toEqual({ a: { regions: { faces: 1, counts: { enclosed: 1 } } } });
    expect(parent.children.some((c) => c.visible)).toBe(true);
    expect(views.set({ regions: false, walk: false, roles: false, barriers: false })).toBe(true);
    expect(views.drawn().worlds).toEqual({});
    expect(parent.children.every((c) => !c.visible)).toBe(true);
    // The same views again: nothing told.
    const n = posted.length;
    expect(views.set({ regions: false, walk: false, roles: false, barriers: false })).toBe(false);
    expect(posted.length).toBe(n);
    views.drop('a');
    expect(parent.children.length).toBe(0);
    // A worker started later is told the views on and where the subjects stand.
    views.set({ regions: false, walk: true, roles: true, barriers: false });
    const focus: SeeThroughFocus = { eye: [1, 12, -7], centre: [1, 2, 3], feet: 1.125, height: 1.75, radius: 0.25, circle: 2.5, padding: 0.25, perspective: true, cut: true, forward: [0, -0.75, 0.75] };
    views.rooms.focus([focus, null]);
    const later: SceneVoxelsIn[] = [];
    views.started((m) => later.push(m));
    const cells: number[] = [];
    packSeeThroughFocus(focus, cells);
    expect(cells.slice(0, 3)).toEqual([2, 4, 6]);
    expect(later).toEqual([{ t: 'views', views: { regions: false, walk: true, roles: true, barriers: false } }, { t: 'roomFocus', n: 1, cells }]);
  });
});
