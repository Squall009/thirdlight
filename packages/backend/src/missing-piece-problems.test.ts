/**
 * A model imported again without a piece an object shows, at the HTTP
 * boundary: Problems names the piece and the object, and the line goes when
 * the object shows a piece the file holds.
 */
import { glbBytes, readGlb } from '@thirdlight/shared';
import { MODEL_PIECE_MISSING } from '@thirdlight/workspace';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { quadGlb } from './glb-fixtures';
import { api, mkRequestId, startBackend, type TestBackend } from './test-helpers';

const PID = 'demo-0001';

/** A pack: the same quad once a piece. */
function pack(...pieces: string[]): Uint8Array {
  const parts = readGlb(quadGlb({}, 'rocks'));
  if (typeof parts === 'string') throw new Error(parts);
  return glbBytes(JSON.stringify({ ...parts.json, scenes: [{ nodes: pieces.map((_, i) => i) }], nodes: pieces.map((name) => ({ name, mesh: 0 })) }), parts.bin);
}

describe('a piece left out of a model imported again', () => {
  let tb: TestBackend;
  const url = (path: string): string => `${tb.authUrl}/api/v1/projects/${PID}${path}`;
  const put = (bytes: Uint8Array): void => {
    const folder = join(tb.root, 'data', 'projects', PID, 'art');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'rocks.glb'), bytes);
  };
  const command = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const state = tb.backend._test.service.readCapturedV3(PID);
    if (!state.ok) throw new Error(state.error.code);
    const r = await api(url('/commands'), { body: { op, projectId: PID, expectedRevision: state.read.revision, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'pieces-test' }, args }, token: tb.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    return r.json as Record<string, unknown>;
  };
  const lines = async (): Promise<string[]> => {
    const r = await api(url('/problems'), { method: 'GET', token: tb.adminToken, origin: null });
    return (r.json as { problems: { code: string; message: string }[] }).problems.filter((p) => p.code === MODEL_PIECE_MISSING).map((p) => p.message);
  };

  beforeAll(async () => {
    tb = await startBackend();
  });
  afterAll(async () => {
    await tb.teardown();
  });

  it('is a line in Problems until the object shows a piece the file holds', async () => {
    put(pack('small', 'big'));
    await command('importAssets', { folder: 'art' });
    const made = await command('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Boulder', model: { asset: { assetId: 'rocks' }, piece: 'big' } });
    expect(await lines()).toEqual([]);
    put(pack('small'));
    await command('updateAssets', {});
    await vi.waitFor(async () => expect(await lines()).toEqual([expect.stringMatching(/^model "rocks" has no piece "big", which one object shows \("Boulder" in scene "scene-main"\)/)]));
    await command('setComponent', { entityId: made['createdId'], component: 'model', value: { asset: { assetId: 'rocks' }, piece: 'small' } });
    await vi.waitFor(async () => expect(await lines()).toEqual([]));
  });
});
