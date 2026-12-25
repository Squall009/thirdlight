import { describe, it, expect } from 'vitest';
import { Projection, type FullState, type MutationApplied } from './projection';
import type { EntityV3 as Entity, Vec3, Quat } from '@thirdlight/project-model';

function ent(id: string, parentId: string | null = null, pos: Vec3 = [0, 0, 0]): Entity {
  return {
    id,
    name: id,
    parentId: parentId ?? undefined,
    components: {
      transform: { position: pos, rotation: [0, 0, 0, 1] as Quat, scale: [1, 1, 1] as Vec3 },
      box: { size: [1, 1, 1] as Vec3, material: { color: '#ffffff' } },
    },
  };
}

function full(revision: number, entities: Entity[]): FullState {
  return { revision, entities };
}

describe('Projection — hydration + document order', () => {
  it('hydrates from full state and lists in document order', () => {
    const p = new Projection();
    p.hydrate(full(2, [ent('a'), ent('b', 'a'), ent('c')]));
    expect(p.revision).toBe(2);
    expect(p.entityOrder).toEqual(['a', 'b', 'c']);
    expect(p.listEntities().map((e) => e.id)).toEqual(['a', 'b', 'c']);
    expect(p.stale).toBe(false);
  });

  it('re-hydration replaces the prior state (authoritative resync)', () => {
    const p = new Projection();
    p.hydrate(full(1, [ent('a')]));
    p.hydrate(full(3, [ent('x'), ent('y')]));
    expect(p.revision).toBe(3);
    expect(p.entityOrder).toEqual(['x', 'y']);
  });
});

describe('Projection — applyMutationApplied (dedup + gap rule)', () => {
  it('applies a createEntity change and advances the revision', () => {
    const p = new Projection();
    p.hydrate(full(1, [ent('a')]));
    const r = p.applyMutationApplied({
      requestId: 'req-1',
      revision: 2,
      change: { type: 'createEntity', id: 'b', entity: ent('b', 'a') },
    } satisfies MutationApplied);
    expect(r).toEqual({ deduped: false, gap: false, applied: true });
    expect(p.entityOrder).toEqual(['a', 'b']);
    expect(p.revision).toBe(2);
  });

  it('applies an edit of several objects to each: they follow the first one, or stand in an updateEntity\'s own list', () => {
    const p = new Projection();
    p.hydrate(full(1, [ent('a'), ent('b'), ent('c')]));
    let revision = 1;
    const apply = (change: unknown): void => {
      revision += 1;
      expect(p.applyMutationApplied({ requestId: `req-${revision}`, revision, change } as MutationApplied).applied).toBe(true);
    };
    const place = (x: number) => ({ position: [x, 1, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
    apply({ type: 'setTransform', id: 'a', previous: place(0), next: place(5), follows: [{ entityId: 'b', component: 'transform', previous: place(0), next: place(6) }] });
    apply({ type: 'setBehaviorProperties', id: 'a', previous: null, next: { behaviorId: 'spin', values: { speed: 2 } }, follows: [{ entityId: 'b', component: 'behavior', previous: null, next: { behaviorId: 'spin', values: { speed: 2 } } }] });
    apply({ type: 'setComponent', id: 'a', component: 'light', previous: null, next: { type: 'point' }, changedFields: ['type'], follows: [{ entityId: 'b', component: 'light', previous: null, next: { type: 'point' } }] });
    const fields = (name: string) => ({ name, parentId: null, static: true });
    apply({ type: 'updateEntity', id: 'a', previous: { name: 'a', parentId: null }, next: fields('a'), order: null, others: [{ id: 'b', previous: { name: 'b', parentId: null }, next: fields('b') }] });
    const [a, b, c] = p.listEntities();
    expect([a!.position, b!.position, c!.position]).toEqual([[5, 1, 0], [6, 1, 0], [0, 0, 0]]);
    expect([a, b, c].map((e) => e!.components['behavior'])).toEqual([{ behaviorId: 'spin', values: { speed: 2 } }, { behaviorId: 'spin', values: { speed: 2 } }, undefined]);
    expect([a, b, c].map((e) => e!.components['light'])).toEqual([{ type: 'point' }, { type: 'point' }, undefined]);
    expect([a, b, c].map((e) => e!.static)).toEqual([true, true, false]);
  });

  it('dedups a repeated requestId (our own command echoed back)', () => {
    const p = new Projection();
    p.hydrate(full(1, [ent('a')]));
    p.applyMutationApplied({ requestId: 'req-9', revision: 2, change: { type: 'createEntity', id: 'b', entity: ent('b') } });
    const again = p.applyMutationApplied({ requestId: 'req-9', revision: 2, change: { type: 'createEntity', id: 'b', entity: ent('b') } });
    expect(again.deduped).toBe(true);
    expect(again.applied).toBe(false);
    // no double-apply: b appears once
    expect(p.entityOrder).toEqual(['a', 'b']);
  });

  it('the gap rule: a revision jump past lastSeen+1 flags stale and does NOT apply', () => {
    const p = new Projection();
    p.hydrate(full(1, [ent('a')]));
    // revision 3 arrives while we are at 1 (we missed revision 2)
    const r = p.applyMutationApplied({ requestId: 'req-x', revision: 3, change: { type: 'createEntity', id: 'z', entity: ent('z') } });
    expect(r.gap).toBe(true);
    expect(r.applied).toBe(false);
    expect(p.stale).toBe(true);
    // the missed change is NOT applied
    expect(p.entityOrder).toEqual(['a']);
    expect(p.revision).toBe(1);
  });

  it('a consecutive revision (lastSeen+1) applies without a gap', () => {
    const p = new Projection();
    p.hydrate(full(1, [ent('a')]));
    const r = p.applyMutationApplied({ requestId: 'r1', revision: 2, change: { type: 'setTransform', id: 'a', previous: { position: [0,0,0], rotation: [0,0,0,1], scale: [1,1,1] }, next: { position: [1,0,0], rotation: [0,0,0,1], scale: [1,1,1] }, changedFields: ['position'] } });
    expect(r.gap).toBe(false);
    expect(r.applied).toBe(true);
    expect(p.getEntity('a')?.position).toEqual([1, 0, 0]);
    expect(p.stale).toBe(false);
  });

  it('deleteEntity removes the subtree; restoreSubtree re-adds it', () => {
    const p = new Projection();
    p.hydrate(full(1, [ent('a'), ent('b', 'a')]));
    p.applyMutationApplied({ requestId: 'd1', revision: 2, change: { type: 'deleteEntity', rootId: 'a', deletedIds: ['a', 'b'] } });
    expect(p.entityOrder).toEqual([]);
    p.applyMutationApplied({
      requestId: 'r1',
      revision: 3,
      change: { type: 'restoreSubtree', rootId: 'a', entities: [ent('a'), ent('b', 'a')] },
    });
    expect(p.entityOrder).toContain('a');
    expect(p.entityOrder).toContain('b');
  });
});

describe('Projection — conflict explanation (never silently lost)', () => {
  it('describeConflict carries currentRevision + expectedRevision + message', () => {
    const p = new Projection();
    p.hydrate(full(1, [ent('a')]));
    const c = p.describeConflict(1, 4, 'expected revision 1, current is 4');
    expect(c.code).toBe('revision_conflict');
    expect(c.currentRevision).toBe(4);
    expect(c.expectedRevision).toBe(1);
    expect(c.message).toBeTruthy();
    // the projection is still valid (not corrupted)
    expect(p.getEntity('a')?.id).toBe('a');
  });
});
// ---------------------------------------------------------------------------
// v3 gameplay components — hydration + change convergence
// ---------------------------------------------------------------------------

function entV3(id: string, components: Record<string, unknown>, pos: [number, number, number] = [0, 0, 0]): Entity {
  return {
    id,
    name: id,
    components: {
      transform: { position: pos, rotation: [0, 0, 0, 1] as Quat, scale: [1, 1, 1] as Vec3 },
      ...components,
    },
  };
}

describe('Projection — v3 gameplay components (playerSpawn)', () => {
  it('hydrates the spawn marker from the full-state entities', () => {
    const p = new Projection();
    p.hydrate(full(1, [
      entV3('spawn-0001', { playerSpawn: {} }, [0, 2, 0]),
      entV3('box-0001', {}, [3, 1, 0]),
    ]));
    expect(p.getEntity('spawn-0001')?.playerSpawn).toBe(true);
    expect(p.getEntity('box-0001')?.playerSpawn).toBeUndefined();
  });

  it('playerSpawn add + remove converge', () => {
    const p = new Projection();
    p.hydrate(full(1, [entV3('spawn-0001', {})]));
    p.applyMutationApplied({
      requestId: 's1', revision: 2,
      change: { type: 'setComponent', id: 'spawn-0001', component: 'playerSpawn', previous: null, next: {}, changedFields: [] },
    });
    expect(p.getEntity('spawn-0001')?.playerSpawn).toBe(true);
    p.applyMutationApplied({
      requestId: 's2', revision: 3,
      change: { type: 'setComponent', id: 'spawn-0001', component: 'playerSpawn', previous: {}, next: null, changedFields: [] },
    });
    expect(p.getEntity('spawn-0001')?.playerSpawn).toBeUndefined();
  });

  it('content-only changes (settings) and applySurfacePreset are consumed', () => {
    const p = new Projection();
    p.hydrate(full(1, [ent('a')]));
    expect(p.applyMutationApplied({ requestId: 'g1', revision: 2, change: { type: 'setSettings', previous: {}, next: { 'engine.gravity': -20 }, changedKeys: ['engine.gravity'] } }).applied).toBe(true);
    expect(p.revision).toBe(2);
    expect(p.stale).toBe(false);
    expect(p.applyMutationApplied({ requestId: 'g2', revision: 3, change: { type: 'setSettings', previous: { 'engine.gravity': -20 }, next: {}, changedKeys: ['engine.gravity'] } }).applied).toBe(true);
    expect(p.revision).toBe(3);
    expect(p.applyMutationApplied({ requestId: 's1', revision: 4, change: { type: 'applySurfacePreset', id: 'a', preset: 'matte-ground', previous: null, next: { color: '#888888', roughness: 0.9, metalness: 0, emissive: '#000000', emissiveIntensity: 0 }, changedFields: ['color', 'roughness', 'metalness', 'emissive', 'emissiveIntensity'] } }).applied).toBe(true);
    expect(p.revision).toBe(4);
    expect(p.stale).toBe(false);
  });
});
