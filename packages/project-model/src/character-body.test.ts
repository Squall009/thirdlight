/**
 * The `characterBody` component: the person an empty one stands for, what is
 * refused and where, the stored form, and what it may share an object with.
 */
import { describe, expect, it } from 'vitest';

import { collectAssetRefsV3 } from './capture';
import { canonicalCharacterBody, characterBodyOf, CHARACTER_BODY_FIELDS, validateCharacterBodyComponent } from './character-body';
import { characterBody } from './character-body-descriptor';
import type { ModelErrorV2 } from './errors';
import { impactSoundOf } from './impact-fields';
import { validateProjectV4 } from './project-v4';
import { validateSceneV4 } from './scene-v3';

const T = { position: [0, 1, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };

function problems(value: unknown): string[] {
  const errors: ModelErrorV2[] = [];
  validateCharacterBodyComponent(value, '/b', errors);
  return errors.map((e) => `${e.code} ${e.path}`);
}

function sceneProblems(components: Record<string, unknown>): string[] {
  const r = validateSceneV4({ schemaVersion: 4, sceneId: 'main', revision: 1, entities: [{ id: 'npc-000001', components: { transform: T, ...components } }] });
  return r.ok ? [] : r.errors.map((e) => `${e.code} ${e.path}`);
}

describe('characterBody', () => {
  it('stands for an adult who gives way and comes back when nothing is set', () => {
    expect(problems({})).toEqual([]);
    expect(characterBodyOf({})).toEqual({ radius: 0.3, height: 1.8, length: 0.6, offset: [0, 0, 0], weight: 75, givesWay: true, balance: 3, sway: 1, stepAside: 0, returns: true, returnDelay: 0.8, returnSpeed: 1.2, animate: true, impactSpeed: 1 });
    expect(characterBodyOf(undefined)).toEqual(characterBodyOf({}));
  });

  it('takes its size from its capsule, and is never shorter than it is wide', () => {
    const cow = characterBodyOf({ capsule: { radius: 0.35, height: 1.5, offset: [0, 0.75] }, length: 2.3, weight: 600 });
    expect(cow).toMatchObject({ radius: 0.35, height: 1.5, length: 2.3, offset: [0, 0.75, 0], weight: 600, balance: 3 });
    expect(characterBodyOf({ capsule: { radius: 0.35, height: 1.5, offset: [0, 0.75, -0.2] }, length: 0.5 })).toMatchObject({ length: 0.7, offset: [0, 0.75, -0.2] });
  });

  it('names each field that is not what it should be', () => {
    expect(problems([])).toEqual(['field_type /b']);
    expect(problems({ capsule: { radius: 1, height: 1 }, length: 0, weight: 0, givesWay: 1, balance: -1, sway: 9, stepAside: 'soon', returns: 'yes', returnDelay: -1, returnSpeed: 0, animate: null, impactSpeed: -1, impactSound: '', impactVolume: 2, impactFullSpeed: 0, impactRange: 0, mass: 5 }).sort()).toEqual([
      'field_type /b/animate',
      'field_type /b/givesWay',
      'field_type /b/returns',
      'field_unexpected /b/mass',
      'field_value /b/balance',
      'field_value /b/capsule/height',
      'field_value /b/impactFullSpeed',
      'field_value /b/impactRange',
      'field_value /b/impactSound',
      'field_value /b/impactSpeed',
      'field_value /b/impactVolume',
      'field_value /b/length',
      'field_value /b/returnDelay',
      'field_value /b/returnSpeed',
      'field_value /b/stepAside',
      'field_value /b/sway',
      'field_value /b/weight',
    ]);
  });

  it('is stored field by field in one order, and only what was set', () => {
    const all = { impactRange: 5, impactFullSpeed: 4, impactVolume: 0, impactSound: 'oof', impactSpeed: 2, animate: false, returnSpeed: 2, returnDelay: 0, returns: false, stepAside: 0.4, sway: 0, balance: 0, givesWay: false, weight: 30, length: 1, capsule: { offset: [0, 0.5] as [number, number], height: 1, radius: 0.2 } };
    expect(Object.keys(canonicalCharacterBody(all))).toEqual(CHARACTER_BODY_FIELDS);
    expect(canonicalCharacterBody(all)).toEqual(all);
    expect(JSON.stringify(canonicalCharacterBody({}))).toBe('{}');
    const r = validateSceneV4({ schemaVersion: 4, sceneId: 'main', revision: 1, entities: [{ id: 'npc-000001', components: { characterBody: { weight: 30, capsule: { height: 1.2, radius: 0.2 } }, transform: T } }] });
    expect(r.ok).toBe(true);
    if (r.ok) expect(JSON.stringify(r.normalized.entities[0]!.components)).toBe(`{"transform":${JSON.stringify(T)},"characterBody":{"capsule":{"radius":0.2,"height":1.2},"weight":30}}`);
  });

  it('may walk, fall, follow its server and carry a collider, but not be a player, a loose object or ride a socket', () => {
    const body = { characterBody: {} };
    const box = { shape: { type: 'capsule', radius: 0.3, height: 1.8 } };
    expect(sceneProblems({ ...body, patrol: { mode: 'edges', speed: 1 }, gravity: {} })).toEqual([]);
    expect(sceneProblems({ ...body, patrol: { mode: 'edges', speed: 1 }, gravity: {}, collider: box })).toEqual([]);
    expect(sceneProblems({ patrol: { mode: 'edges', speed: 1 }, collider: box })).toEqual(['component_conflict /entities/0/components']);
    expect(sceneProblems({ gravity: {}, collider: box })).toEqual(['component_conflict /entities/0/components']);
    expect(sceneProblems({ ...body, mover: { waypoints: [[1, 0, 0]], speed: 1, mode: 'loop' }, collider: box })).toEqual([]);
    expect(sceneProblems({ ...body, netObject: { space: 'game', netId: 1 }, netTransform: {} })).toEqual([]);
    expect(sceneProblems({ ...body, controller: {} })).toEqual(['component_conflict /entities/0/components']);
    expect(sceneProblems({ ...body, collider: box, physicsBody: {} })).toEqual(['component_conflict /entities/0/components']);
    expect(sceneProblems({ ...body, socketAttach: { target: 'npc-000002', node: 'Hand' } })).toEqual(['component_conflict /entities/0/components']);
  });

  it('sounds like the audio asset it names, which the project has and a build brings along', () => {
    expect(impactSoundOf({ impactSound: 'oof', impactVolume: 0.4, impactFullSpeed: 3, impactRange: 12 })).toEqual({ assetId: 'oof', volume: 0.4, fullSpeed: 3, range: 12 });
    const recipe = { profile: 'audio', recipeVersion: 1, toolchain: { 'asset-pipeline': '0.1.0' } };
    const oof = { assetId: 'oof', kind: 'audio', displayName: 'Oof', currentVersion: 1, versions: [{ version: 1, sourceDigest: 'a'.repeat(64), sourceByteLength: 1000, sourcePath: 'assets/oof.ogg', importRecipe: recipe, metrics: { format: 'ogg-vorbis', channels: 1, sampleRate: 48000, durationMs: 300 }, importedAt: '2026-09-30T00:00:00Z', publishedRevision: 1 }] };
    const person = { transform: T, characterBody: { impactSound: 'oof' } };
    const of = (assets: unknown[]): string[] => {
      const content = { assets, prefabs: [{ prefabId: 'person', displayName: 'Person', createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'root', components: person }] }], behaviors: [], settings: {}, behaviorTrust: { entries: [] }, scenes: [{ sceneId: 'scene-main', name: 'Main' }], startScenes: ['scene-main'] };
      const scene = { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities: [{ id: 'npc-000001', components: person }] };
      const r = validateProjectV4({ schemaVersion: 8, engineVersion: '0.1.0', id: 'p', name: 'P', createdAt: '2026-09-23T00:00:00Z' }, content, [scene]);
      return r.ok ? [] : r.errors.map((e) => `${e.code} ${e.path}`).sort();
    };
    expect(of([oof])).toEqual([]);
    expect(of([])).toEqual(['asset_reference_missing /entities/0/components/characterBody/impactSound', 'asset_reference_missing /prefabs/0/entities/0/components/characterBody/impactSound']);
    const refs = collectAssetRefsV3({ schemaVersion: 3, sceneId: 'main', revision: 1, entities: [{ id: 'npc-000001', components: person }] } as never, { assets: [oof], behaviors: [], prefabs: [] } as never, []);
    expect(refs.map((r) => r.assetId)).toEqual(['oof']);
  });

  it('is offered as bodies the format takes, none of them longer than the ranges allow', () => {
    for (const p of characterBody.presets ?? []) expect(problems(p.value), p.label).toEqual([]);
  });
});
