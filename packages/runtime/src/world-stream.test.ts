/**
 * World streaming in the simulation: a streamed terrain's tile colliders
 * follow its collision ring around the sources, the page is told which tiles
 * the ring wants, and data the page lets go of keeps the colliders it built.
 */
import { describe, expect, it } from 'vitest';
import { type EntityV3, type TerrainComponent } from '@thirdlight/project-model';

import type { PhysicsPort3D, StaticColliderSpec3D } from './ports';
import { RuntimeLevel } from './level-sim';

const T = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
function port(): PhysicsPort3D & { live: Set<string>; adds: number[] } {
  const live = new Set<string>();
  const adds: number[] = [];
  return {
    live,
    adds,
    stageCharacterMove: () => undefined,
    step: () => ({}) as never,
    addStaticColliders: (specs: readonly StaticColliderSpec3D[]) => {
      adds.push(specs.length);
      for (const s of specs) live.add(s.entityId);
    },
    removeStaticColliders: (ids: readonly string[]) => {
      for (const id of ids) live.delete(id);
    },
    dispose: () => undefined,
  } as PhysicsPort3D & { live: Set<string>; adds: number[] };
}

describe('world streaming in the simulation', () => {

  it('a streamed terrain builds the tiles in its collision ring from the data the page sent, tells the page which it wants, and lets data go', () => {
    const at = [[6, 0, 6]];
    const D = (n: number): string => String(n).repeat(64);
    const tiles = [];
    for (let z = 0; z < 4; z++) for (let x = 0; x < 4; x++) tiles.push({ x, z, data: D((z * 4 + x) % 10) });
    // 4 × 4 tiles of 32 m (17 samples, 2 m), collision ring 20 m.
    const c: TerrainComponent = { tileSamples: 17, spacing: 2, heightRange: [0, 100], tiles: tiles.slice(0, 10), streaming: { render: 200, collision: 20, hysteresis: 4 } };
    const grid = new RuntimeLevel(true, undefined, () => at);
    const p = port();
    grid.add([{ id: 't', components: { transform: T, terrain: c } } as unknown as EntityV3]);
    grid.addTerrainData(c.tiles.map((t) => ({ digest: t.data!, samples: 17, heights: new Uint16Array(17 * 17), holes: null })));
    grid.beginStep(1);
    grid.flushCollision(p);
    const built = (): string[] => [...new Set([...p.live].map((id) => id.split(':')[1]!))].sort();
    // Within 24 m of (6, 6): tile 0,0; the tiles starting 32 m away are 26 m off.
    expect(built()).toEqual(['0,0']);
    // The page is told which tiles the ring wants (it reads them wherever its camera is), and again when that changes.
    const rings = (): unknown[] => grid.takeRenderChanges().filter((ch) => 'collisionRing' in ch);
    expect(rings()).toEqual([{ collisionRing: 't', tiles: ['0,0'] }]);
    grid.beginStep(2);
    expect(rings()).toEqual([]);
    at[0] = [31, 0, 31];
    grid.beginStep(2);
    grid.flushCollision(p);
    grid.beginStep(3);
    grid.flushCollision(p);
    expect(built()).toEqual(['0,0', '0,1', '1,0', '1,1']);
    expect(rings()).toEqual([{ collisionRing: 't', tiles: ['0,0', '0,1', '1,0', '1,1'] }]);
    // The page lets go of a tile's data: its collider stays while the tile is in the ring.
    grid.addTerrainData([{ digest: D(5), dropped: true }]);
    grid.flushCollision(p);
    expect(built()).toContain('1,1');
    expect(grid.terrain.memory()!.waiting).toBe(0);
  });

});
