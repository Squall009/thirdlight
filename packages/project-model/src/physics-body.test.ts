/**
 * The `physicsBody` component and the controller's weight and push strength:
 * the values an empty one stands for, what is refused and where, the stored
 * form, and the rules about what a physics body may be.
 */
import { describe, expect, it } from 'vitest';

import { collectAssetRefsV3 } from './capture';
import { canonicalController, validateControllerComponent } from './components';
import { controllerPushOf, DEFAULT_CONTROLLER_PUSH, pushForceOf } from './controller-push';
import type { ModelErrorV2, ModelErrorV3 } from './errors';
import { impactSoundOf } from './impact-fields';
import { canonicalPhysicsBody, physicsBodyOf, PHYSICS_BODY_FIELDS, validatePhysicsBodyComponent } from './physics-body';
import { physicsBodyErrors, validateProjectV4 } from './project-v4';
import { validateSceneV4 } from './scene-v3';

const T = { position: [0, 1, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const BOX = { shape: { type: 'box', hx: 0.5, hy: 0.5, hz: 0.5 } };

function problems(value: unknown): string[] {
  const errors: ModelErrorV2[] = [];
  validatePhysicsBodyComponent(value, '/b', errors);
  return errors.map((e) => `${e.code} ${e.path}`);
}

function sceneProblems(components: Record<string, unknown>): string[] {
  const r = validateSceneV4({ schemaVersion: 4, sceneId: 'main', revision: 1, entities: [{ id: 'crate-0001', components: { transform: T, ...components } }] });
  return r.ok ? [] : r.errors.map((e) => `${e.code} ${e.path}`);
}

describe('physicsBody', () => {
  it('stands for a hollow wooden box of its size when nothing is set', () => {
    expect(problems({})).toEqual([]);
    expect(physicsBodyOf({})).toEqual({ mass: null, density: 100, friction: 0.5, bounce: 0.1, drag: 0.05, spinDrag: 0.5, buoyancy: 1, fluidDrag: 1, gravityScale: 1, turn: 'free', startAsleep: false, impactSpeed: 1 });
    expect(physicsBodyOf({ mass: 12, turn: 'upright', startAsleep: true })).toMatchObject({ mass: 12, density: 100, turn: 'upright', startAsleep: true });
  });

  it('names each field that is not what it should be', () => {
    expect(problems(3)).toEqual(['field_type /b']);
    expect(problems({ mass: 0, density: -1, friction: 3, bounce: 1.5, drag: 'much', spinDrag: -1, buoyancy: 11, fluidDrag: -1, gravityScale: 11, turn: 'sideways', startAsleep: 1, impactSpeed: Infinity, impactSound: '', impactVolume: 2, impactFullSpeed: 0, impactRange: 'far', weight: 5 }).sort()).toEqual([
      'field_type /b/startAsleep',
      'field_unexpected /b/weight',
      'field_value /b/bounce',
      'field_value /b/buoyancy',
      'field_value /b/density',
      'field_value /b/drag',
      'field_value /b/fluidDrag',
      'field_value /b/friction',
      'field_value /b/gravityScale',
      'field_value /b/impactFullSpeed',
      'field_value /b/impactRange',
      'field_value /b/impactSound',
      'field_value /b/impactSpeed',
      'field_value /b/impactVolume',
      'field_value /b/mass',
      'field_value /b/spinDrag',
      'field_value /b/turn',
    ]);
  });

  it('is stored field by field in one order, and only what was set', () => {
    const all = { impactRange: 5, impactFullSpeed: 4, impactVolume: 0, impactSound: 'thud', impactSpeed: 2, startAsleep: false, turn: 'free' as const, gravityScale: 0, fluidDrag: 0, buoyancy: 2, spinDrag: 1, drag: 0, bounce: 0, friction: 1, density: 700, mass: 3 };
    expect(Object.keys(canonicalPhysicsBody(all))).toEqual(PHYSICS_BODY_FIELDS);
    expect(canonicalPhysicsBody(all)).toEqual(all);
    expect(JSON.stringify(canonicalPhysicsBody({}))).toBe('{}');
    const r = validateSceneV4({ schemaVersion: 4, sceneId: 'main', revision: 1, entities: [{ id: 'crate-0001', components: { physicsBody: { density: 700, mass: 3 }, collider: BOX, transform: T } }] });
    expect(r.ok).toBe(true);
    if (r.ok) expect(JSON.stringify(r.normalized.entities[0]!.components)).toBe(`{"transform":${JSON.stringify(T)},"collider":${JSON.stringify(BOX)},"physicsBody":{"mass":3,"density":700}}`);
  });

  it('sounds like the audio asset it names, as loud and as far as its values say', () => {
    expect(impactSoundOf({})).toBeNull();
    expect(impactSoundOf({ impactVolume: 0.5 })).toBeNull();
    expect(impactSoundOf({ impactSound: 'thud' })).toEqual({ assetId: 'thud', volume: 1, fullSpeed: 8, range: 30 });
    expect(impactSoundOf({ impactSound: 'thud', impactVolume: 0.4, impactFullSpeed: 3, impactRange: 12 })).toEqual({ assetId: 'thud', volume: 0.4, fullSpeed: 3, range: 12 });
  });

  it('names a sound the project has, in a scene and in a prefab, and brings its file along', () => {
    const recipe = { profile: 'audio', recipeVersion: 1, toolchain: { 'asset-pipeline': '0.1.0' } };
    const thud = { assetId: 'thud', kind: 'audio', displayName: 'Thud', currentVersion: 1, versions: [{ version: 1, sourceDigest: 'a'.repeat(64), sourceByteLength: 1000, sourcePath: 'assets/thud.ogg', importRecipe: recipe, metrics: { format: 'ogg-vorbis', channels: 1, sampleRate: 48000, durationMs: 300 }, importedAt: '2026-09-30T00:00:00Z', publishedRevision: 1 }] };
    const crate = (impactSound: string): Record<string, unknown> => ({ transform: T, collider: BOX, physicsBody: { impactSound } });
    const of = (assets: unknown[]): string[] => {
      const content = { assets, prefabs: [{ prefabId: 'crate', displayName: 'Crate', createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'root', components: crate('thud') }] }], behaviors: [], settings: {}, behaviorTrust: { entries: [] }, scenes: [{ sceneId: 'scene-main', name: 'Main' }], startScenes: ['scene-main'] };
      const scene = { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities: [{ id: 'crate-0001', components: crate('thud') }] };
      const r = validateProjectV4({ schemaVersion: 8, engineVersion: '0.1.0', id: 'p', name: 'P', createdAt: '2026-09-23T00:00:00Z' }, content, [scene]);
      return r.ok ? [] : r.errors.map((e) => `${e.code} ${e.path}`).sort();
    };
    expect(of([thud])).toEqual([]);
    expect(of([])).toEqual(['asset_reference_missing /entities/0/components/physicsBody/impactSound', 'asset_reference_missing /prefabs/0/entities/0/components/physicsBody/impactSound']);
    const refs = collectAssetRefsV3({ schemaVersion: 3, sceneId: 'main', revision: 1, entities: [{ id: 'crate-0001', components: crate('thud') }] } as never, { assets: [thud], behaviors: [], prefabs: [] } as never, []);
    expect(refs.map((r) => r.assetId)).toEqual(['thud']);
  });

  it('needs a collider, and nothing else that moves the object', () => {
    expect(sceneProblems({ collider: BOX, physicsBody: {} })).toEqual([]);
    expect(sceneProblems({ physicsBody: {} })).toEqual(['component_missing /entities/0/components/physicsBody']);
    expect(sceneProblems({ collider: BOX, physicsBody: {}, mover: { waypoints: [[1, 0, 0]], speed: 1, mode: 'loop' } })).toEqual(['component_conflict /entities/0/components']);
    expect(sceneProblems({ collider: BOX, physicsBody: {}, faceMovement: { yawRight: 90, yawLeft: -90 } })).toEqual(['component_conflict /entities/0/components']);
    expect(sceneProblems({ collider: BOX, physicsBody: {}, netObject: { space: 'game', netId: 1 }, netTransform: {} })).toEqual(['component_conflict /entities/0/components']);
  });

  it('is no triangle mesh and no one-way platform', () => {
    const of = (collider: unknown): string[] => {
      const errors: ModelErrorV3[] = [];
      physicsBodyErrors({ transform: T, collider, physicsBody: {} }, '/entities/0', errors);
      return errors.map((e) => `${e.code} ${e.path}`);
    };
    const mesh = { type: 'mesh', vertices: [[0, 0, 0], [1, 0, 0], [0, 0, 1]], triangles: [[0, 2, 1]] };
    expect(of(BOX)).toEqual([]);
    expect(of({ shape: mesh })).toEqual(['collider_shape_invalid /entities/0/components/collider/shape']);
    expect(of({ shape: { type: 'compound', shapes: [{ type: 'sphere', radius: 1 }, mesh] } })).toEqual(['collider_shape_invalid /entities/0/components/collider/shape']);
    expect(of({ ...BOX, oneWay: true })).toEqual(['component_conflict /entities/0/components/collider/oneWay']);
  });
});

describe("the controller's weight and push strength", () => {
  it('are 80 kg and a 100 kg crate unless set, and are checked and stored like its other fields', () => {
    expect(controllerPushOf({})).toEqual({ weight: 80, pushStrength: 100 });
    expect(controllerPushOf({ weight: 300, pushStrength: 0 })).toEqual({ weight: 300, pushStrength: 0 });
    const errors: ModelErrorV2[] = [];
    validateControllerComponent({ weight: 0, pushStrength: -1 }, '/c', errors, 4);
    expect(errors.map((e) => e.path).sort()).toEqual(['/c/pushStrength', '/c/weight']);
    expect(Object.keys(canonicalController({ pushStrength: 5, weight: 6, swimSpeed: 1, plane: null }))).toEqual(['swimSpeed', 'weight', 'pushStrength', 'plane']);
  });

  it('push with the force that just moves such a crate over the ground', () => {
    // A crate of the default friction resists with friction × weight: 0.5 × 100 kg × 9.81 m/s².
    expect(pushForceOf(DEFAULT_CONTROLLER_PUSH.pushStrength, -9.81)).toBeCloseTo(490.5, 9);
    expect(pushForceOf(0, -9.81)).toBe(0);
  });
});
