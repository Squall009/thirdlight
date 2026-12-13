/**
 * The editor's parts, on its session model and the Scene view's realization,
 * against a real backend over HTTP and real GLB files made in code
 * (`tests/support/skinned-figures.ts`):
 *
 * - The Parts card's picker asks the index for the parts of the object's
 *   model only: two parts of the body, not the body's clip file, not another
 *   rig's part, not a plain model; with no model it offers nothing.
 * - A slot added and a slot changed are each one `setComponent` (the card's
 *   patch); undo gives the slots back as they were.
 * - "Part for" on a part whose bones the body lacks shows the refusal naming
 *   the bone, and the record stays as it was.
 * - In the Scene view a slot edit alone is worn in place (the rig instance
 *   kept); a pick on a part's mesh selects its object.
 */
import * as THREE from 'three';
import { DESCRIPTORS, type MapFieldDescriptor, type ObjectFieldDescriptor } from '@thirdlight/project-model';
import { createResourceManager } from '@thirdlight/runtime';
import { CHARACTER_PART_KEY, createModelsRealization, partsOnlyChange, type SceneAdapterModelAsset } from '@thirdlight/three-adapter';
import { createGltfLoaderPort } from '@thirdlight/three-adapter/gltf-loader';
import type { CommandError } from '@thirdlight/commands';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { api, startBackend, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { Catalog } from '../../../packages/editor/src/session/catalog';
import { ContentProjection } from '../../../packages/editor/src/session/content-projection';
import { assetPickerQuery, componentPatch, startValue } from '../../../packages/editor/src/session/descriptor-fields';
import { refusalResponse } from '../../../packages/editor/src/session/envelope';
import { partForNote } from '../../../packages/editor/src/session/part-options';
import { PrefabProjection } from '../../../packages/editor/src/session/prefab-projection';
import { RenderGraph, entityOfObject } from '../../../packages/three-adapter/src/render-graph';
import { mustCommand, sendCommand, type CommandRoute } from '../../support/commands';
import { skinnedFigureGlb } from '../../support/skinned-figures';

const PID = 'demo-0001';
const JOINTS = 12;
const chain = (j: number): string => `joint${j}`;

let tb: TestBackend;
let route: CommandRoute;

const PARTS = DESCRIPTORS.components.find((c) => c.name === 'parts')!;
const ROOT = PARTS.value as ObjectFieldDescriptor;
const SLOTS = ROOT.fields.find((f) => f.key === 'slots') as MapFieldDescriptor;
const SLOT_ASSET = (SLOTS.value as ObjectFieldDescriptor).fields.find((f) => f.key === 'asset')!;

async function publish(assetId: string, bytes: Uint8Array, joints: readonly string[]): Promise<void> {
  const headers = { authorization: `Bearer ${tb.adminToken}` };
  const made = (await api(`${tb.authUrl}/api/v1/projects/${PID}/content/stages`, { body: {}, token: tb.adminToken, origin: null })).json as { stageId: string };
  const put = await fetch(`${tb.authUrl}/api/v1/projects/${PID}/content/stages/${made.stageId}/bytes`, { method: 'PUT', headers: { ...headers, 'content-type': 'application/octet-stream', 'x-thirdlight-offset': '0', 'x-thirdlight-total': String(bytes.length) }, body: bytes as Uint8Array<ArrayBuffer> });
  expect(put.status).toBe(200);
  const p = ((await api(`${tb.authUrl}/api/v1/projects/${PID}/content/stages/${made.stageId}/inspect`, { body: { kind: 'model' }, token: tb.adminToken, origin: null })).json as { proposal: Record<string, unknown> }).proposal;
  await mustCommand(route, 'publishAsset', { mode: 'create', assetId, kind: 'model', displayName: assetId, sourceDigest: p['sourceDigest'], sourceByteLength: p['sourceByteLength'], importRecipe: p['importRecipe'], metrics: p['metrics'], importedAt: '2026-12-13T00:00:00Z', ...(joints.length > 0 ? { skin: [{ joints: [...joints] }] } : {}) });
}

const slotsOf = async (id: string): Promise<unknown> => ((await route.command({ op: 'queryEntities', projectId: PID, args: { sceneId: 'scene-main', limit: 50, offset: 0 } })) as { entities: Array<{ id: string; components: Record<string, unknown> }> }).entities.find((e) => e.id === id)?.components['parts'];

describe('parts in the editor', () => {
  let hero = '';
  beforeAll(async () => {
    tb = await startBackend({ projectId: PID });
    route = { projectId: PID, command: async (body) => (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body, token: tb.adminToken, origin: null })).json as Record<string, unknown> };
    const names = Array.from({ length: JOINTS }, (_, j) => chain(j));
    const other = Array.from({ length: JOINTS }, (_, j) => `bone${j}`);
    await publish('body', skinnedFigureGlb({ seed: 1, jointCount: JOINTS }), names);
    await publish('chest', skinnedFigureGlb({ seed: 2, jointCount: JOINTS, from: 6, to: 9, clip: false, radius: 0.22 }), names);
    await publish('boots', skinnedFigureGlb({ seed: 3, jointCount: JOINTS, from: 0, to: 2, clip: false }), names);
    await publish('moves', skinnedFigureGlb({ seed: 4, jointCount: JOINTS }), names);
    const gloveNames = names.map((n, j) => (j === JOINTS - 1 ? 'cape_tip' : n));
    await publish('glove', skinnedFigureGlb({ seed: 5, jointCount: JOINTS, jointName: (j) => gloveNames[j]!, from: 10, to: 12, clip: false }), gloveNames);
    await publish('body-b', skinnedFigureGlb({ seed: 6, jointCount: JOINTS, jointName: (j) => other[j]! }), other);
    await publish('chest-b', skinnedFigureGlb({ seed: 7, jointCount: JOINTS, jointName: (j) => other[j]!, from: 6, to: 9, clip: false }), other);
    await mustCommand(route, 'setAssetOptions', { assetId: 'chest', partFor: 'body' });
    await mustCommand(route, 'setAssetOptions', { assetId: 'boots', partFor: 'body' });
    await mustCommand(route, 'setAssetOptions', { assetId: 'moves', clipsFor: 'body' });
    await mustCommand(route, 'setAssetOptions', { assetId: 'chest-b', partFor: 'body-b' });
    const made = await mustCommand(route, 'createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Hero', model: { asset: { assetId: 'body' } }, transform: { position: [0, 0, 0] } });
    hero = String(made['createdId']);
    await mustCommand(route, 'setComponent', { entityId: hero, component: 'parts', value: { slots: { chest: { asset: 'chest' } } } });
  }, 120_000);
  afterAll(async () => {
    await tb.teardown();
  });

  it("the slot picker lists only the parts of the object's model", async () => {
    const catalog = new Catalog(async (op, args) => route.command({ op, projectId: PID, args }), { assets: new ContentProjection(), prefabs: new PrefabProjection(), resources: { has: () => false, put: () => undefined } });
    const q = assetPickerQuery(SLOT_ASSET, 'body');
    expect(q).toEqual({ kinds: ['model'], partFor: 'body' });
    const page = await catalog.page(q!, 0, 50);
    expect(page.entries.map((e) => e.id).sort()).toEqual(['boots', 'chest']);
    expect(page.total).toBe(2);
    expect((await catalog.page(assetPickerQuery(SLOT_ASSET, 'body-b')!, 0, 50)).entries.map((e) => e.id)).toEqual(['chest-b']);
    // A plain model field is not narrowed; a slot on an object with no model offers nothing.
    const plain = (DESCRIPTORS.components.find((c) => c.name === 'model')!.value as ObjectFieldDescriptor).fields.find((f) => f.key === 'asset') as ObjectFieldDescriptor;
    expect(assetPickerQuery(plain.fields.find((f) => f.key === 'assetId')!, 'body')).toEqual({ kinds: ['model'] });
    expect(assetPickerQuery(SLOT_ASSET, undefined)).toBeNull();
  });

  it('a slot added and a slot changed are one command each; undo restores them', async () => {
    const before = (await slotsOf(hero)) as Record<string, unknown>;
    expect(before).toEqual({ slots: { chest: { asset: 'chest' } } });
    // The card's "+ add" starts an empty slot.
    const added = componentPatch(ROOT, before, ['slots', 'feet'], startValue(SLOTS.value));
    expect(added).toEqual({ slots: { chest: { asset: 'chest' }, feet: { asset: null } } });
    await mustCommand(route, 'setComponent', { entityId: hero, component: 'parts', value: { ...before, ...added } });
    const mid = (await slotsOf(hero)) as Record<string, unknown>;
    const picked = componentPatch(ROOT, mid, ['slots', 'feet', 'asset'], 'boots');
    expect(picked).toEqual({ slots: { chest: { asset: 'chest' }, feet: { asset: 'boots' } } });
    await mustCommand(route, 'setComponent', { entityId: hero, component: 'parts', value: { ...mid, ...picked } });
    const shadow = componentPatch(ROOT, (await slotsOf(hero)) as Record<string, unknown>, ['slots', 'feet', 'castShadow'], false);
    expect(shadow).toEqual({ slots: { chest: { asset: 'chest' }, feet: { asset: 'boots', castShadow: false } } });
    await mustCommand(route, 'setComponent', { entityId: hero, component: 'parts', value: shadow });
    expect(await slotsOf(hero)).toEqual({ slots: { chest: { asset: 'chest' }, feet: { asset: 'boots', castShadow: false } } });
    await mustCommand(route, 'undo', {});
    expect(await slotsOf(hero)).toEqual({ slots: { chest: { asset: 'chest' }, feet: { asset: 'boots' } } });
    await mustCommand(route, 'undo', {});
    expect(await slotsOf(hero)).toEqual({ slots: { chest: { asset: 'chest' }, feet: { asset: null } } });
    await mustCommand(route, 'undo', {});
    expect(await slotsOf(hero)).toEqual(before);
  });

  it('"Part for" shows the refusal of a part whose bones the rig lacks', async () => {
    const r = await sendCommand(route, 'setAssetOptions', { assetId: 'glove', partFor: 'body' });
    expect(r['ok']).toBe(false);
    const note = partForNote({ ok: false, response: refusalResponse(r['error'] as CommandError) });
    expect(note).toBe('refused: bones the rig lacks: cape_tip');
    expect(partForNote({ ok: true, revision: 1 })).toBeNull();
  });
});

describe('parts in the Scene view', () => {
  const JOINTS_V = 22;
  const RIG = 'asset-rig';
  const FILES: Record<string, Uint8Array> = {
    [RIG]: skinnedFigureGlb({ seed: 7, jointCount: JOINTS_V, from: 0, to: 10 }),
    'asset-chest': skinnedFigureGlb({ seed: 1, jointCount: JOINTS_V, from: 10, to: 16, clip: false, materialName: 'chest', radius: 0.4 }),
    'asset-helm': skinnedFigureGlb({ seed: 3, jointCount: JOINTS_V, from: 18, to: 22, clip: false, materialName: 'helm', radius: 0.4 }),
  };
  const rows: SceneAdapterModelAsset[] = Object.keys(FILES).map((assetId) => ({ assetId, version: 1, sourceDigest: 'ab'.repeat(32), ...(assetId !== RIG ? { partFor: RIG } : {}) }));
  const doc = (slots: Record<string, { asset: string | null }>): { id: string; components: object } => ({ id: 'c1', components: { transform: { position: [0, 0, 0] }, model: { asset: { assetId: RIG } }, parts: { slots } } });

  it('a slot edit alone is worn in place; a pick on a part selects its object', async () => {
    // What the edited scene hands the adapter: only the slots differ, so the rig is kept.
    const a = doc({ chest: { asset: 'asset-chest' } });
    const b = doc({ chest: { asset: 'asset-helm' } });
    expect(partsOnlyChange(a, b)).toBe(true);
    expect(partsOnlyChange(a, a)).toBe(false);
    expect(partsOnlyChange(a, { id: 'c1', components: { ...a.components, model: { asset: { assetId: 'asset-other' } } } })).toBe(false);
    expect(partsOnlyChange({ id: 'c1', components: { parts: { slots: {} } } }, { id: 'c1', components: { parts: { slots: { x: { asset: null } } } } })).toBe(false);

    const scene = new THREE.Scene();
    const graph = new RenderGraph(scene, () => true);
    graph.addEntity('c1', null);
    const made = createModelsRealization({
      schemaVersion: 4,
      models: { assets: rows, animation: [], resolveBytes: (id) => Promise.resolve(FILES[id]!.slice().buffer) },
      loader: createGltfLoaderPort(),
      modelEntities: new Map([['c1', RIG]]),
      modelAnimationEntities: new Map(),
      modelShared: new Set(['c1']),
      modelParts: new Map([['c1', { chest: { asset: 'asset-chest' } }]]),
      resources: createResourceManager(),
      holderFor: (id) => graph.nodeFor(id) ?? null,
      viewFor: () => null,
    });
    if (!made.ok) throw new Error(made.error.message);
    const r = made.realization;
    expect(await r.settled()).toMatchObject({ ok: true });
    const rig = r.instanceOf('c1')!.instance;
    r.setParts('c1', (b.components as { parts: { slots: Record<string, { asset: string | null }> } }).parts.slots);
    for (let i = 0; i < 50 && r.partsCounters().loading > 0; i++) await new Promise((res) => setTimeout(res, 20));
    expect(r.instanceOf('c1')!.instance).toBe(rig);
    expect(r.partsCounters()).toMatchObject({ worn: 1, loading: 0, failed: 0 });

    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 500);
    camera.position.set(0, 0.8, 3);
    camera.updateMatrixWorld();
    graph.update();
    graph.poseAnimated();
    graph.updateLods(camera);
    const parts = graph.pickables().filter((o) => typeof o.userData[CHARACTER_PART_KEY] === 'string');
    expect(parts.length).toBeGreaterThan(0);
    const part = parts[0] as THREE.SkinnedMesh;
    // A ray straight at the part's front-most skinned vertex hits it; its object is the character.
    part.skeleton.update();
    const front = new THREE.Vector3(0, 0, -Infinity);
    const v = new THREE.Vector3();
    for (let i = 0; i < part.geometry.attributes['position']!.count; i++) {
      part.getVertexPosition(i, v);
      v.applyMatrix4(part.matrixWorld);
      if (v.z > front.z) front.copy(v);
    }
    const ray = new THREE.Raycaster(new THREE.Vector3(front.x, front.y, front.z + 10), new THREE.Vector3(0, 0, -1));
    const hits = ray.intersectObjects(graph.pickables(), true).filter((h) => typeof h.object.userData[CHARACTER_PART_KEY] === 'string');
    expect(hits.length).toBeGreaterThan(0);
    expect(entityOfObject(hits[0]!.object)).toBe('c1');
    r.dispose();
  });
});
