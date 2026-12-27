/**
 * The collider system: a collider on a child stays static where its parents
 * put it until one of them is moved — by a script that owns it, a timeline,
 * a mover — and is then re-added as a kinematic body and posed from its
 * world transform every step; a mesh collider stays static (one warning).
 */
import { describe, expect, it } from 'vitest';

import { ColliderSystem } from './collider-system';
import type { PhysicsPort3D, StaticColliderSpec3D } from './ports';
import type { TransformState } from './types-simulation';

type Ent = { id: string; parentId?: string; components: Record<string, unknown> };
const T = (position: number[]): { position: number[]; rotation: number[]; scale: number[] } => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

function world(entities: Ent[]) {
  const curr = new Map<string, TransformState>(entities.map((e) => [e.id, structuredClone(e.components['transform']) as TransformState]));
  const added: StaticColliderSpec3D[] = [];
  const removed: string[] = [];
  const warnings: string[] = [];
  let owned: string[] = [];
  const off = new Set<string>();
  const port = {
    addStaticColliders: (specs: readonly StaticColliderSpec3D[]) => void added.push(...specs),
    removeStaticColliders: (ids: readonly string[]) => void removed.push(...ids),
    setKinematicPoses: () => undefined,
  } as unknown as PhysicsPort3D;
  const byId = new Map(entities.map((e) => [e.id, e]));
  const system = new ColliderSystem({
    physics3d: port,
    curr: () => curr,
    parentOf: (id) => (byId.has(id) ? (byId.get(id)!.parentId ?? null) : undefined),
    inactive: () => off,
    ownedIds: () => owned,
    componentsOf: (id) => byId.get(id)?.components,
    warn: (m) => void warnings.push(m),
  });
  system.track(entities);
  return { system, curr, added, removed, warnings, off, own: (ids: string[]) => void (owned = ids) };
}

const box = { shape: { type: 'box', hx: 0.5, hy: 0.5, hz: 0.5 } };

describe('the collider system', () => {
  it('a child collider follows a parent a script moves: kinematic, posed where the parent took it', () => {
    const w = world([
      { id: 'cart', components: { transform: T([0, 0, 0]) } },
      { id: 'side', parentId: 'cart', components: { transform: T([1, 0, 0]), collider: box } },
      { id: 'rock', components: { transform: T([5, 0, 0]), collider: box } },
    ]);
    expect(w.system.sync()).toBeNull();
    expect(w.added).toEqual([]);
    w.own(['cart']);
    w.system.markDirty();
    expect(w.system.sync()).toBeNull();
    expect(w.removed).toEqual(['side']);
    expect(w.added.map((s) => [s.entityId, s.kinematic, s.position])).toEqual([['side', true, { x: 1, y: 0, z: 0 }]]);
    w.curr.get('cart')!.position[0] = 3;
    expect(w.system.poses().map((p) => [p.entityId, p.position])).toEqual([['side', [4, 0, 0]]]);
    expect(w.system.poses()[0]!.aabb).toEqual({ min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] });
  });

  it('a timeline\'s move and a mover parent make it follow too; a mesh stays static with one warning', () => {
    const mesh = { shape: { type: 'mesh', vertices: [[0, 0, 0], [1, 0, 0], [0, 0, 1]], triangles: [[0, 2, 1]] } };
    const w = world([
      { id: 'door', components: { transform: T([0, 0, 0]) } },
      { id: 'panel', parentId: 'door', components: { transform: T([0, 1, 0]), collider: box } },
      { id: 'lift', components: { transform: T([0, 0, 9]), mover: { waypoints: [[0, 3, 0]], speed: 1 }, collider: box } },
      { id: 'rail', parentId: 'lift', components: { transform: T([1, 0, 0]), collider: box } },
      { id: 'ramp', parentId: 'door', components: { transform: T([0, 0, 1]), collider: mesh } },
    ]);
    w.system.timelineMove('door');
    expect(w.system.needsSync).toBe(true);
    expect(w.system.sync()).toBeNull();
    // The mover's own collider is the mover's; its child's and the door's child's follow; the mesh does not.
    expect(w.added.map((s) => s.entityId).sort()).toEqual(['panel', 'rail']);
    expect(w.warnings).toHaveLength(1);
    w.system.markDirty();
    w.system.sync();
    expect(w.warnings).toHaveLength(1);
  });

  describe('somebody who lies on the ground', () => {
    /** A guard with a collider, a shield it holds and a ball it dribbles; what came into the world and left it since the last look. */
    function lying() {
      const w = world([
        { id: 'guard', components: { transform: T([2, 0, 0]), characterBody: {}, collider: { shape: { type: 'capsule', radius: 0.3, halfHeight: 0.6 } } } },
        { id: 'shield', parentId: 'guard', components: { transform: T([0, 0, 0.5]), collider: box } },
        { id: 'ball', parentId: 'guard', components: { transform: T([0, 0, 2]), collider: box, physicsBody: {} } },
        { id: 'rock', components: { transform: T([5, 0, 0]), collider: box } },
      ]);
      const turned = (): { came: string[]; went: string[] } => {
        expect(w.system.sync()).toBeNull();
        return { came: w.added.splice(0).map((s) => `${s.entityId}${s.kinematic === true ? ' moves' : ''}`), went: w.removed.splice(0) };
      };
      // Whoever may walk about has colliders that go with them.
      expect(turned()).toEqual({ came: ['guard moves', 'shield moves'], went: ['guard', 'shield'] });
      const posed = (): string[] => w.system.poses().map((p) => p.entityId);
      return { ...w, turned, posed };
    }

    it('has no collider in the world until they stand again, where they are then', () => {
      const w = lying();
      w.system.lies('guard', true);
      expect(w.system.needsSync).toBe(true);
      expect(w.turned()).toEqual({ came: [], went: ['guard', 'shield'] });
      expect(w.posed()).toEqual([]);
      w.system.markDirty();
      expect(w.turned()).toEqual({ came: [], went: [] });
      w.curr.get('guard')!.position[0] = 7;
      w.system.lies('guard', false);
      expect(w.turned()).toEqual({ came: ['guard', 'shield', 'guard moves', 'shield moves'], went: ['guard', 'shield'] });
      expect(w.system.poses().map((p) => [p.entityId, p.position])).toEqual([['guard', [7, 0, 0]], ['shield', [7, 0, 0.5]]]);
    });

    it('gets it back when a new run starts, and none by being switched off and on', () => {
      const w = lying();
      w.system.lies('guard', true);
      w.turned();
      w.off.add('guard').add('shield').add('ball');
      expect(w.system.activeChanged(['guard', 'shield', 'ball'], [])).toBeNull();
      expect(w.removed.splice(0)).toEqual(['ball']);
      w.off.clear();
      expect(w.system.activeChanged([], ['guard', 'shield', 'ball'])).toBeNull();
      expect(w.turned()).toEqual({ came: ['ball'], went: [] });
      expect(w.system.startRun()).toBeNull();
      expect(w.posed()).toEqual(['guard', 'shield']);
      // One who was switched off while they got up has it once they are back.
      w.system.lies('guard', true);
      w.turned();
      w.off.add('guard').add('shield');
      w.system.activeChanged(['guard', 'shield'], []);
      w.system.lies('guard', false);
      expect(w.turned()).toEqual({ came: [], went: [] });
      w.off.clear();
      w.system.activeChanged([], ['guard', 'shield']);
      w.turned();
      expect(w.posed()).toEqual(['guard', 'shield']);
    });
  });
});
