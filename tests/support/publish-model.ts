/**
 * A model asset published from bytes made in code, as the editor's import
 * does over HTTP: stage the bytes, inspect them, publish the proposal (with
 * the joint names its skin lists, as an MCP agent passes the proposal's
 * `skin`).
 */
import { expect } from 'vitest';

import { api, type TestBackend } from '../../packages/backend/src/test-helpers';
import { mustCommand, type CommandRoute } from './commands';

export async function publishModel(tb: TestBackend, route: CommandRoute, assetId: string, bytes: Uint8Array, joints: readonly string[]): Promise<void> {
  const pid = route.projectId;
  const made = (await api(`${tb.authUrl}/api/v1/projects/${pid}/content/stages`, { body: {}, token: tb.adminToken, origin: null })).json as { stageId: string };
  const put = await fetch(`${tb.authUrl}/api/v1/projects/${pid}/content/stages/${made.stageId}/bytes`, { method: 'PUT', headers: { authorization: `Bearer ${tb.adminToken}`, 'content-type': 'application/octet-stream', 'x-thirdlight-offset': '0', 'x-thirdlight-total': String(bytes.length) }, body: bytes as Uint8Array<ArrayBuffer> });
  expect(put.status).toBe(200);
  const p = ((await api(`${tb.authUrl}/api/v1/projects/${pid}/content/stages/${made.stageId}/inspect`, { body: { kind: 'model' }, token: tb.adminToken, origin: null })).json as { proposal: Record<string, unknown> }).proposal;
  await mustCommand(route, 'publishAsset', { mode: 'create', assetId, kind: 'model', displayName: assetId, sourceDigest: p['sourceDigest'], sourceByteLength: p['sourceByteLength'], importRecipe: p['importRecipe'], metrics: p['metrics'], importedAt: '2026-12-13T00:00:00Z', ...(joints.length > 0 ? { skin: [{ joints: [...joints] }] } : {}) });
}
