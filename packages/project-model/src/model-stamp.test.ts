/**
 * A model component's `stampNoCollide` through the scene's validation and canonical form: kept as stored when set,
 * absent when absent (the canonical bytes of a scene without it do not move), refused unless a boolean; and which
 * objects it names (`stampCellsPass`: stamped objects with it on, nothing else).
 */
import { describe, expect, it } from 'vitest';
import { isStampedObject, stampCellsPass, stampedObjects } from './model-stamp';
import { validateSceneV3 } from './scene-v3';

const T = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const deck = (model: Record<string, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id: 'deck', static: true, components: { transform: T, model: { asset: { assetId: 'model-deck' }, ...model } }, ...extra });
const camera = { id: 'cam', components: { transform: T, camera: { type: 'perspective', fovY: 60, near: 0.1, far: 100 } } };
const scene = (e: Record<string, unknown>): unknown => ({ schemaVersion: 3, sceneId: 'scene-main', revision: 1, entities: [e, camera] });

function normalized(e: Record<string, unknown>): Record<string, unknown> {
  const r = validateSceneV3(scene(e));
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return (r.normalized.entities[0]!.components as unknown as { model: Record<string, unknown> }).model;
}

describe('a model component\'s stampNoCollide', () => {
  it('round-trips as stored, and stays absent when absent', () => {
    expect(normalized(deck({ stampNoCollide: true }))).toEqual({ asset: { assetId: 'model-deck' }, stampNoCollide: true });
    expect(normalized(deck({ stampNoCollide: false }))).toEqual({ asset: { assetId: 'model-deck' }, stampNoCollide: false });
    const plain = normalized(deck({}));
    expect('stampNoCollide' in plain).toBe(false);
    // Read back from its own canonical form, the scene is the same bytes.
    const once = validateSceneV3(scene(deck({ stampNoCollide: true })));
    if (!once.ok) throw new Error(JSON.stringify(once.errors));
    const twice = validateSceneV3(once.normalized);
    expect(twice.ok && JSON.stringify(twice.normalized)).toBe(JSON.stringify(once.normalized));
  });

  it('is refused unless a boolean', () => {
    const r = validateSceneV3(scene(deck({ stampNoCollide: 'yes' })));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(JSON.stringify(r.errors)).toContain('stampNoCollide');
  });

  it('names only stamped objects with it on', () => {
    const on = deck({ stampNoCollide: true });
    expect(isStampedObject(on)).toBe(true);
    expect(stampCellsPass(on)).toBe(true);
    expect(stampCellsPass(deck({}))).toBe(false);
    expect(stampCellsPass(deck({ stampNoCollide: false }))).toBe(false);
    // Not stamped (not Static, or `stamp: false`): its cells are none, so nothing passes.
    expect(stampCellsPass(deck({ stampNoCollide: true }, { static: false }))).toBe(false);
    expect(stampCellsPass(deck({ stampNoCollide: true, stamp: false }))).toBe(false);
  });
});

describe('a stamped object under a structure', () => {
  it('carries its nearest structure ancestor\'s grid (through a child object; none for a root prop), the lattice it takes first where boxes overlap', () => {
    const t = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
    const prop = (id: string, parentId?: string): Record<string, unknown> => ({ id, ...(parentId !== undefined ? { parentId } : {}), static: true, components: { transform: t, model: { asset: { assetId: 'crate' } } } });
    const scene = { sceneId: 's', entities: [
      { id: 'w', components: { voxelWorld: { world: 'street' } } },
      { id: 'house', components: { transform: t, voxelStructure: { world: 'street', grid: 7 } } },
      { id: 'table', parentId: 'house', components: { transform: t } },
      prop('a', 'house'),
      prop('b', 'table'),
      prop('c'),
    ] };
    expect(stampedObjects([scene]).map((o) => [o.entityId, o.grid])).toEqual([['a', 7], ['b', 7], ['c', null]]);
  });
});
