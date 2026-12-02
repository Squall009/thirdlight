/**
 * `setMaterial` with a voxel part that leaves its `id` out, over HTTP against
 * a real backend with a world's region files on disk: the material gets the
 * smallest voxel id that no material record and no cell of the project's
 * worlds holds, the answer names it, the stored record holds it, a resend
 * of the material without an id keeps the id it has, and a given id is used
 * as given.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore, VOXEL_ROLE } from '@thirdlight/voxel';
import { writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { putVoxel } from '../../../tools/voxel-bench/scenes';
import { sendCommand, type CommandRoute } from '../../support/commands';

const ORIGIN = 'http://127.0.0.1:8501';
const TOKEN = 'voxel-id-token';
const PROJECT = 'voxid';
type Json = Record<string, any>;

let root = '';
let backend: Backend;
let close: () => Promise<void>;

const material = (materialId: string, voxel: Json): Json => ({ materialId, name: materialId, shader: 'standard', params: {}, textures: {}, voxel });
// The command route as the editor and MCP use it.
const route: CommandRoute = {
  projectId: PROJECT,
  command: async (body) => {
    const r = await fetch(`http://127.0.0.1:${backend.portAuthoring}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return (await r.json()) as Json;
  },
};
const setMaterial = async (m: Json): Promise<Json> => {
  const r = (await sendCommand(route, 'setMaterial', { material: m }, { clientId: 'voxel-id' })) as Json;
  expect(r['ok'], JSON.stringify(r).slice(0, 400)).toBe(true);
  return r;
};
/** The project's material records as stored on disk (each the `data` of its own `<name>.material.json`). */
const stored = async (): Promise<Map<string, Json>> => {
  await backend._test.service.flushed();
  const dir = backend._test.service.projectDir(PROJECT)!;
  const out = new Map<string, Json>();
  for (const name of readdirSync(dir, { recursive: true }) as string[]) {
    if (!name.endsWith('.material.json')) continue;
    const m = (JSON.parse(readFileSync(join(dir, name), 'utf8')) as Json)['data'] as Json;
    out.set(String(m['materialId']), m);
  }
  return out;
};

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-id-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8502', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  close = () => tb.teardown();
  expect(backend._test.service.createProject(PROJECT, 'Voxel ids').ok).toBe(true);
  // A world whose cells hold ids 1 and 2, which no material record names (a deleted material's cells).
  const store = createWorldStore(chunkGrid(32));
  putVoxel(store, 0, 0, 0, 1, VOXEL_ROLE.terrain);
  putVoxel(store, 1, 0, 0, 2, VOXEL_ROLE.wall);
  writeVoxelWorld(join(backend._test.service.projectDir(PROJECT)!, 'voxels', 'w'), { worldId: '00112233445566778899aabbccddeeff', edge: 32, layout: 'stacked', footprint: 512 }, store);
}, 60_000);

afterAll(async () => {
  await close();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('setMaterial without a voxel id', () => {
  it('takes the smallest id no record and no cell holds, names it in the answer and stores it; a resend keeps it', async () => {
    await setMaterial(material('rock', { id: 3, use: 'terrain' }));
    const made = await setMaterial(material('soil', { use: 'terrain' }));
    // 1 and 2 are held by cells, 3 by rock: soil takes 4.
    expect(made['change']['next']['voxel']).toMatchObject({ id: 4, use: 'terrain' });
    expect((await stored()).get('soil')?.['voxel']).toMatchObject({ id: 4, use: 'terrain' });
    // The same material again without an id (another use) keeps its id.
    const again = await setMaterial(material('soil', { use: 'construction' }));
    expect(again['change']['next']['voxel']).toMatchObject({ id: 4, use: 'construction' });
    expect((await stored()).get('soil')?.['voxel']).toMatchObject({ id: 4, use: 'construction' });
    // The next new one takes 5; a given id is used as given.
    expect((await setMaterial(material('sand', { use: 'terrain' })))['change']['next']['voxel']['id']).toBe(5);
    expect((await setMaterial(material('snow', { id: 9, use: 'terrain' })))['change']['next']['voxel']['id']).toBe(9);
    expect([...(await stored()).values()].every((m) => m['voxel'] === undefined || Number.isInteger(m['voxel']['id']))).toBe(true);
  });
});
