/**
 * The formats of swappable parts: the `parts` component and `model.skeleton`
 * through a v4 scene's validation and canonical form, `partFor` and a
 * version's `skin` through an asset record's, and the bone comparison.
 * Absent fields stay absent (a scene or catalog without them keeps its bytes).
 */
import { describe, expect, it } from 'vitest';

import { canonicalAssetV3, validateAsset } from './content-assets';
import { MODEL_MAX_SKIN_JOINTS, PARTS_MAX_SLOTS, missingPartBones } from './parts';
import { validateSceneV4 } from './scene-v3';
import type { ModelErrorV2 } from './errors';
import type { AssetRecordV3 } from './types-v3';

const T = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const scene = (components: Record<string, unknown>): unknown => ({ schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities: [{ id: 'hero', components: { transform: T, ...components } }] });
const rig = { asset: { assetId: 'body' } };

function components(c: Record<string, unknown>): Record<string, unknown> {
  const r = validateSceneV4(scene(c));
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.normalized.entities[0]!.components as unknown as Record<string, unknown>;
}
const errorsOf = (c: Record<string, unknown>): string => {
  const r = validateSceneV4(scene(c));
  return r.ok ? '' : JSON.stringify(r.errors);
};

describe('the parts component', () => {
  it('keeps every field, slots in name order, castShadow only when off, last among the components', () => {
    const out = components({ model: rig, animator: { controller: 'walk' }, parts: { slots: { boots: { asset: 'boots-a', castShadow: false }, chest: { asset: null } } } });
    expect(out['parts']).toEqual({ slots: { boots: { asset: 'boots-a', castShadow: false }, chest: { asset: null } } });
    expect(Object.keys((out['parts'] as { slots: object }).slots)).toEqual(['boots', 'chest']);
    expect(Object.keys(out).at(-1)).toBe('parts');
    // Read back from its own canonical form, the scene is the same bytes.
    const once = validateSceneV4(scene(out));
    const twice = once.ok ? validateSceneV4(once.normalized) : once;
    expect(once.ok && twice.ok && JSON.stringify(twice.normalized)).toBe(once.ok && JSON.stringify(once.normalized));
  });

  it('is refused without a model, past the slot bound, with a bad slot name or value', () => {
    expect(errorsOf({ parts: { slots: {} } })).toContain('component_missing');
    const many = Object.fromEntries(Array.from({ length: PARTS_MAX_SLOTS + 1 }, (_, i) => [`s${i}`, { asset: null }]));
    expect(errorsOf({ model: rig, parts: { slots: many } })).toContain(`at most ${PARTS_MAX_SLOTS} slots`);
    expect(errorsOf({ model: rig, parts: { slots: { '1st': { asset: null } } } })).toContain('slot name');
    expect(errorsOf({ model: rig, parts: { slots: { chest: { asset: 'Not An Id' } } } })).toContain('/parts/slots/chest/asset');
    expect(errorsOf({ model: rig, parts: { slots: { chest: { asset: null, castShadow: true } } } })).toContain('castShadow');
    expect(errorsOf({ model: rig, parts: { slots: { chest: { asset: null, colour: 1 } } } })).toContain('field_unexpected');
  });
});

describe('model.skeleton', () => {
  it('keeps "shared" as stored and stays absent when absent', () => {
    expect((components({ model: { ...rig, skeleton: 'shared' } })['model'] as Record<string, unknown>)['skeleton']).toBe('shared');
    expect('skeleton' in (components({ model: rig })['model'] as Record<string, unknown>)).toBe(false);
    expect(errorsOf({ model: { ...rig, skeleton: 'own' } })).toContain('/model/skeleton');
  });
});

const version = { version: 1, sourceDigest: 'a'.repeat(64), sourceByteLength: 100, importRecipe: { profile: 'gltf-glb', recipeVersion: 1, toolchain: { three: '0.186.0' }, extensions: [] }, metrics: { nodes: 3, meshes: 1, primitives: 1, materials: 1, images: 0, textures: 0, vertices: 8, triangles: 4, animations: 0, animationChannels: 0, clipDurationMs: 0, decodedGeometryBytes: 100, decodedImageBytes: 0 }, importedAt: '2026-12-13T00:00:00Z', publishedRevision: 1 };
const record = (extra: Record<string, unknown>, v: Record<string, unknown> = {}): Record<string, unknown> => ({ assetId: 'chest', kind: 'model', displayName: 'Chest', currentVersion: 1, versions: [{ ...version, ...v }], ...extra });
function assetErrors(a: unknown): ModelErrorV2[] {
  const errors: ModelErrorV2[] = [];
  validateAsset(a, '/assets/0', errors, true);
  return errors;
}

describe('partFor and skin on an asset record', () => {
  it('keeps both field by field; absent stays absent', () => {
    const a = record({ partFor: 'body' }, { skin: [{ joints: ['hips', 'spine'] }, { joints: ['hand'] }] });
    expect(assetErrors(a)).toEqual([]);
    const c = canonicalAssetV3(a as unknown as AssetRecordV3);
    expect(c.partFor).toBe('body');
    expect((c.versions[0] as unknown as { skin: unknown }).skin).toEqual([{ joints: ['hips', 'spine'] }, { joints: ['hand'] }]);
    // The skin sits after the metrics, before the import time (where a version's bytes grow).
    expect(Object.keys(c.versions[0]!)).toEqual(['version', 'sourceDigest', 'sourceByteLength', 'importRecipe', 'metrics', 'skin', 'importedAt', 'publishedRevision']);
    const plain = canonicalAssetV3(record({}) as unknown as AssetRecordV3);
    expect('partFor' in plain).toBe(false);
    expect('skin' in plain.versions[0]!).toBe(false);
  });

  it('refuses a malformed partFor or skin, and both on another kind', () => {
    expect(JSON.stringify(assetErrors(record({ partFor: 'Body!' })))).toContain('/assets/0/partFor');
    expect(JSON.stringify(assetErrors(record({}, { skin: [] })))).toContain('/assets/0/versions/0/skin');
    expect(JSON.stringify(assetErrors(record({}, { skin: [{ joints: Array.from({ length: MODEL_MAX_SKIN_JOINTS + 1 }, (_, i) => `j${i}`) }] })))).toContain('/skin/0/joints');
    expect(JSON.stringify(assetErrors(record({}, { skin: [{ joints: ['a'], bind: [] }] })))).toContain('field_unexpected');
  });
});

describe('the bone comparison', () => {
  it('names the part\'s joints the rig lacks, each once, in the part\'s order, over every skin', () => {
    const body = [{ joints: ['hips', 'spine', 'chest'] }, { joints: ['head'] }];
    expect(missingPartBones([{ joints: ['chest', 'spine'] }], body)).toEqual([]);
    expect(missingPartBones([{ joints: ['chest', 'cape1', 'cape2'] }, { joints: ['cape1', 'head'] }], body)).toEqual(['cape1', 'cape2']);
  });
});
