/**
 * A prefab's parts over HTTP against a real backend (in Node), with real GLB
 * files made in code on one joint chain: a body (the rig) and four parts of it.
 *
 * - A prefab made from an object wearing a chest and boots gives every linked
 *   copy those slots (the prefab's are the defaults).
 * - A copy's chest changed is an override of that slot alone: the prefab's
 *   boots edited on its stage reach both copies, and the overridden chest
 *   survives on its copy while the other wears the prefab's.
 * - An override naming a model that is not a part of the body is refused.
 * - Reverting the override gives the copy the prefab's chest again.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { api, startBackend, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { mustCommand, sendCommand, type CommandRoute } from '../../support/commands';
import { skinnedFigureGlb } from '../../support/skinned-figures';

type Any = any;
const PID = 'demo-0001';
const JOINTS = 12;
const NAMES = Array.from({ length: JOINTS }, (_, j) => `joint${j}`);

let tb: TestBackend;
let route: CommandRoute;

/** Stage the bytes, inspect them, publish a model asset with the joint names its skin lists. */
async function publish(assetId: string, bytes: Uint8Array): Promise<void> {
  const headers = { authorization: `Bearer ${tb.adminToken}` };
  const made = (await api(`${tb.authUrl}/api/v1/projects/${PID}/content/stages`, { body: {}, token: tb.adminToken, origin: null })).json as { stageId: string };
  const put = await fetch(`${tb.authUrl}/api/v1/projects/${PID}/content/stages/${made.stageId}/bytes`, { method: 'PUT', headers: { ...headers, 'content-type': 'application/octet-stream', 'x-thirdlight-offset': '0', 'x-thirdlight-total': String(bytes.length) }, body: bytes as Uint8Array<ArrayBuffer> });
  expect(put.status).toBe(200);
  const inspected = (await api(`${tb.authUrl}/api/v1/projects/${PID}/content/stages/${made.stageId}/inspect`, { body: { kind: 'model' }, token: tb.adminToken, origin: null })).json as { proposal: Record<string, unknown> };
  const p = inspected.proposal;
  await mustCommand(route, 'publishAsset', { mode: 'create', assetId, kind: 'model', displayName: assetId, sourceDigest: p['sourceDigest'], sourceByteLength: p['sourceByteLength'], importRecipe: p['importRecipe'], metrics: p['metrics'], importedAt: '2026-12-13T00:00:00Z', skin: [{ joints: [...NAMES] }] });
}

const entities = async (): Promise<Any[]> => ((await route.command({ op: 'queryEntities', projectId: PID, args: { limit: 1000, offset: 0 } })) as { entities: Any[] }).entities;
const slotsOf = async (id: string): Promise<Any> => (await entities()).find((e) => e.id === id)?.components?.parts?.slots;

describe('parts in prefabs over HTTP', () => {
  beforeAll(async () => {
    tb = await startBackend({ projectId: PID });
    route = { projectId: PID, command: async (body) => (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body, token: tb.adminToken, origin: null })).json as Record<string, unknown> };
    await publish('body', skinnedFigureGlb({ seed: 1, jointCount: JOINTS }));
    let seed = 2;
    for (const id of ['chest', 'chest-gold', 'boots', 'boots-iron']) {
      await publish(id, skinnedFigureGlb({ seed: seed++, jointCount: JOINTS, from: 6, to: 9, clip: false, radius: 0.22 }));
      await mustCommand(route, 'setAssetOptions', { assetId: id, partFor: 'body' });
    }
  }, 120_000);
  afterAll(async () => {
    await tb.teardown();
  });

  it('copies wear the prefab\'s slots; a copy\'s slot override survives a prefab edit of another slot', async () => {
    const made = await mustCommand(route, 'createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Guard', model: { asset: { assetId: 'body' } }, transform: { position: [0, 0, 0] } });
    const source = String(made['createdId']);
    await mustCommand(route, 'setComponent', { entityId: source, component: 'parts', value: { slots: { chest: { asset: 'chest' }, boots: { asset: 'boots' } } } });
    await mustCommand(route, 'createPrefab', { prefabId: 'guard', displayName: 'Guard', sourceEntityId: source });
    await mustCommand(route, 'deleteEntity', { entityId: source });
    const a = String(((await mustCommand(route, 'instantiatePrefab', { sceneId: 'scene-main', prefabId: 'guard', transform: { position: [2, 0, 0] } }))['change'] as Any).rootId);
    const b = String(((await mustCommand(route, 'instantiatePrefab', { sceneId: 'scene-main', prefabId: 'guard', transform: { position: [4, 0, 0] } }))['change'] as Any).rootId);
    expect(await slotsOf(a)).toEqual({ boots: { asset: 'boots' }, chest: { asset: 'chest' } });
    expect(await slotsOf(b)).toEqual({ boots: { asset: 'boots' }, chest: { asset: 'chest' } });

    // A's chest overridden: only that slot is the copy's own.
    const edit = await mustCommand(route, 'setComponent', { entityId: a, component: 'parts', value: { slots: { chest: { asset: 'chest-gold' }, boots: { asset: 'boots' } } } });
    expect(edit['change']).toMatchObject({ type: 'prefabLinkEdit', copyIds: [a] });
    const own = (JSON.parse(readFileSync(join(tb.root, 'data', 'projects', PID, 'scenes', 'scene-main.json'), 'utf8')).scene.entities as Any[]).find((e) => e.id === a).components.prefab.overrides as Any[];
    expect(own.map((o) => o.path)).toEqual(['components/parts/slots/chest/asset']);
    // A model that is not a part of the body is refused as an override too.
    const wrong = await sendCommand(route, 'setComponent', { entityId: b, component: 'parts', value: { slots: { chest: { asset: 'body' }, boots: { asset: 'boots' } } } });
    expect(wrong['ok']).toBe(false);
    expect(await slotsOf(b)).toEqual({ boots: { asset: 'boots' }, chest: { asset: 'chest' } });

    // The prefab's boots edited on its stage: both copies follow; A keeps its chest, B wears the prefab's.
    const stage = ((await route.command({ op: 'queryPrefabs', projectId: PID, args: { prefabId: 'guard', stage: true } })) as Any).stage;
    await mustCommand(route, 'setComponent', { entityId: stage.rootId, component: 'parts', value: { slots: { chest: { asset: 'chest' }, boots: { asset: 'boots-iron' } } } });
    expect(await slotsOf(a)).toEqual({ boots: { asset: 'boots-iron' }, chest: { asset: 'chest-gold' } });
    expect(await slotsOf(b)).toEqual({ boots: { asset: 'boots-iron' }, chest: { asset: 'chest' } });

    // The override reverted: A wears the prefab's chest again.
    await mustCommand(route, 'revertPrefabOverrides', { entityId: a, path: 'components/parts' });
    expect(await slotsOf(a)).toEqual({ boots: { asset: 'boots-iron' }, chest: { asset: 'chest' } });
  });
});
