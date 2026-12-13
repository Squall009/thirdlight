/**
 * Swappable parts' formats and commands over HTTP against a real backend
 * (in Node), with real GLB files made in code on one joint chain
 * (`tests/support/skinned-figures.ts`): a body (the rig), a chest made on
 * its chain, a glove with a bone the body lacks, and a second body on a
 * chain of other names with a chest of its own.
 *
 * - `setAssetOptions { partFor }` refuses the glove `part_bones_missing`,
 *   naming the bone; the chest is accepted, and undo gives the record back.
 * - An object with the body wears the chest in a `parts` slot; a slot naming
 *   the other body's chest is refused, and so is taking the chest's
 *   `partFor` away while it is worn.
 * - The stored values: the slots and `model.skeleton` as sent; the scene
 *   file's bytes do not move under asset-only commands.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { api, startBackend, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { mustCommand, sendCommand, type CommandRoute } from '../../support/commands';
import { skinnedFigureGlb } from '../../support/skinned-figures';

const PID = 'demo-0001';
const JOINTS = 12;
const chain = (j: number): string => `joint${j}`;

let tb: TestBackend;
let route: CommandRoute;

/** Stage the bytes, inspect them, publish a model asset with the joint names its skin lists. */
async function publish(assetId: string, bytes: Uint8Array, joints: readonly string[] | null): Promise<void> {
  const headers = { authorization: `Bearer ${tb.adminToken}` };
  const made = (await api(`${tb.authUrl}/api/v1/projects/${PID}/content/stages`, { body: {}, token: tb.adminToken, origin: null })).json as { stageId: string };
  const put = await fetch(`${tb.authUrl}/api/v1/projects/${PID}/content/stages/${made.stageId}/bytes`, { method: 'PUT', headers: { ...headers, 'content-type': 'application/octet-stream', 'x-thirdlight-offset': '0', 'x-thirdlight-total': String(bytes.length) }, body: bytes as Uint8Array<ArrayBuffer> });
  expect(put.status).toBe(200);
  const inspected = (await api(`${tb.authUrl}/api/v1/projects/${PID}/content/stages/${made.stageId}/inspect`, { body: { kind: 'model' }, token: tb.adminToken, origin: null })).json as { proposal: Record<string, unknown> };
  const p = inspected.proposal;
  await mustCommand(route, 'publishAsset', { mode: 'create', assetId, kind: 'model', displayName: assetId, sourceDigest: p['sourceDigest'], sourceByteLength: p['sourceByteLength'], importRecipe: p['importRecipe'], metrics: p['metrics'], importedAt: '2026-12-13T00:00:00Z', ...(joints !== null ? { skin: [{ joints: [...joints] }] } : {}) });
}

const assetsNow = async (): Promise<Array<{ assetId: string; partFor?: string }>> => ((await route.command({ op: 'queryAssets', projectId: PID, args: { limit: 100, offset: 0 } })) as { assets: Array<{ assetId: string; partFor?: string }> }).assets;
const partForOf = async (id: string): Promise<string | undefined> => (await assetsNow()).find((a) => a.assetId === id)?.partFor;

/** The project's scene files, by path, with their bytes. */
function sceneFiles(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/scenes?\b/.test(p) && p.endsWith('.json')) out.set(p, readFileSync(p, 'utf8'));
    }
  };
  const root = join(tb.root, 'data', 'projects', PID);
  if (existsSync(root)) walk(root);
  return out;
}

describe('parts: formats and commands over HTTP', () => {
  beforeAll(async () => {
    tb = await startBackend({ projectId: PID });
    route = { projectId: PID, command: async (body) => (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body, token: tb.adminToken, origin: null })).json as Record<string, unknown> };
    const names = Array.from({ length: JOINTS }, (_, j) => chain(j));
    const other = Array.from({ length: JOINTS }, (_, j) => `bone${j}`);
    await publish('body', skinnedFigureGlb({ seed: 1, jointCount: JOINTS }), names);
    await publish('chest', skinnedFigureGlb({ seed: 2, jointCount: JOINTS, from: 6, to: 9, clip: false, radius: 0.22 }), names);
    // Made on a chain whose last joint is a cape bone the body does not have.
    const gloveNames = names.map((n, j) => (j === JOINTS - 1 ? 'cape_tip' : n));
    await publish('glove', skinnedFigureGlb({ seed: 3, jointCount: JOINTS, jointName: (j) => gloveNames[j]!, from: 10, to: 12, clip: false }), gloveNames);
    await publish('body-b', skinnedFigureGlb({ seed: 4, jointCount: JOINTS, jointName: (j) => other[j]! }), other);
    await publish('chest-b', skinnedFigureGlb({ seed: 5, jointCount: JOINTS, jointName: (j) => other[j]!, from: 6, to: 9, clip: false }), other);
    await mustCommand(route, 'setAssetOptions', { assetId: 'chest-b', partFor: 'body-b' });
  }, 120_000);
  afterAll(async () => {
    await tb.teardown();
  });

  it('refuses a part with a bone its rig lacks, naming the bone', async () => {
    const r = await sendCommand(route, 'setAssetOptions', { assetId: 'glove', partFor: 'body' });
    expect(r['ok']).toBe(false);
    const e = r['error'] as { code: string; found: string[]; message: string; path: string };
    expect(e.code).toBe('part_bones_missing');
    expect(e.path).toBe('/args/partFor');
    expect(e.found).toEqual(['cape_tip']);
    expect(e.message).toContain('"cape_tip"');
    expect(await partForOf('glove')).toBeUndefined();
  });

  it('marks a part of the rig, and undo gives the record back', async () => {
    const before = sceneFiles();
    expect(before.size).toBeGreaterThan(0);
    await mustCommand(route, 'setAssetOptions', { assetId: 'chest', partFor: 'body' });
    expect(await partForOf('chest')).toBe('body');
    await mustCommand(route, 'undo', {});
    expect(await partForOf('chest')).toBeUndefined();
    await mustCommand(route, 'redo', {});
    expect(await partForOf('chest')).toBe('body');
    // Asset-only commands write no scene file.
    expect(sceneFiles()).toEqual(before);
  });

  it('refuses a rig that is itself a part, and an asset as its own rig', async () => {
    const own = await sendCommand(route, 'setAssetOptions', { assetId: 'body', partFor: 'body' });
    expect(JSON.stringify(own)).toContain('cannot be a part of its own rig');
    const ofPart = await sendCommand(route, 'setAssetOptions', { assetId: 'glove', partFor: 'chest' });
    expect(ofPart['ok']).toBe(false);
  });

  it('wears a part of its rig in a slot, and refuses a part of another rig', async () => {
    const made = await mustCommand(route, 'createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Hero', model: { asset: { assetId: 'body' } }, transform: { position: [0, 0, 0] } });
    const id = String(made['createdId']);
    await mustCommand(route, 'setComponent', { entityId: id, component: 'model', value: { asset: { assetId: 'body' }, skeleton: 'shared' } });
    await mustCommand(route, 'setComponent', { entityId: id, component: 'parts', value: { slots: { chest: { asset: 'chest' }, boots: { asset: null, castShadow: false } } } });
    const stored = ((await route.command({ op: 'queryEntities', projectId: PID, args: { sceneId: 'scene-main', limit: 50, offset: 0 } })) as { entities: Array<{ id: string; components: Record<string, unknown> }> }).entities.find((e) => e.id === id)!;
    expect(stored.components['parts']).toEqual({ slots: { boots: { asset: null, castShadow: false }, chest: { asset: 'chest' } } });
    expect((stored.components['model'] as { skeleton?: string }).skeleton).toBe('shared');

    const wrong = await sendCommand(route, 'setComponent', { entityId: id, component: 'parts', value: { slots: { chest: { asset: 'chest-b' } } } });
    expect(wrong['ok']).toBe(false);
    expect(JSON.stringify(wrong)).toContain('not a part of this object');
    // A worn part stays a part of its rig.
    const unmark = await sendCommand(route, 'setAssetOptions', { assetId: 'chest', partFor: null });
    expect(unmark['ok']).toBe(false);
    expect(await partForOf('chest')).toBe('body');
  });
});
