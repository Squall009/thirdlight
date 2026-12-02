/**
 * A smooth's and a flatten's `strength` (edit command version 6) over HTTP
 * against a real backend with a world's region files on disk: the cells
 * written are the oracle's (the same command applied in this process), a
 * strength of 1 writes exactly the cells of today's stroke (version 5, no
 * strength), a strength gives equal cells each time it is applied, and a
 * strength of 0 changes nothing (refused `no_change`, as any stroke that
 * changes no voxel); each stroke is one step of the project's undo line.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { applyEdit, canonicalEditCommand, chunkGrid, createWorldStore, recordValue, SHAPE_FULL, valueOf, VOXEL_ROLE, type PaletteStore, type VoxelRecord } from '@thirdlight/voxel';
import { hexToBytes } from '@thirdlight/shared';
import { RegionWorld, readVoxelWorldManifest, writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { commandEnvelope } from '../../support/commands';

const ORIGIN = 'http://127.0.0.1:8501';
const TOKEN = 'brush-strength-token';
const PROJECT = 'strength';
const WORLD = 'w';
const WORLD_ID = '00112233445566778899aabbccddeeff';
const grid = chunkGrid(32);
type Json = Record<string, any>;

let root = '';
let backend: Backend;
let close: () => Promise<void>;
const worldDir = (): string => join(backend._test.service.projectDir(PROJECT)!, 'voxels', WORLD);

const post = async (body: Json): Promise<{ status: number; json: Json }> => {
  const r = await fetch(`http://127.0.0.1:${backend.portAuthoring}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json()) as Json };
};
const stroke = (command: Json): Promise<{ status: number; json: Json }> => post({ op: 'editVoxels', projectId: PROJECT, requestId: `req-${randomBytes(16).toString('hex')}`, args: { world: WORLD, command } });
const lineStep = async (op: 'undo' | 'redo'): Promise<{ status: number; json: Json }> => {
  const revision = (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
  return post(commandEnvelope(op, PROJECT, revision, {}, null));
};

/** A cliff of ground (material 7): 4 cells high for x < 8, 8 from there, over x and z in [-4, 20]. */
function cliff(): PaletteStore {
  const s = createWorldStore(grid);
  const r: VoxelRecord = { material: 7, role: VOXEL_ROLE.terrain, shape: SHAPE_FULL, wetness: 0 };
  for (let x = -4; x <= 20; x++) for (let z = -4; z <= 20; z++) for (let y = -2; y < (x < 8 ? 4 : 8); y++) s.setVoxel(x, y, z, r);
  return s;
}
const r0: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
/** Every cell's value over the cliff and a margin, as one string. */
const cells = (s: Pick<PaletteStore, 'voxelAt'>): string => {
  const out: number[] = [];
  for (let x = -6; x <= 22; x++) for (let z = -6; z <= 22; z++) for (let y = -3; y <= 10; y++) out.push(valueOf(s.voxelAt(x, y, z, r0)));
  return out.join(',');
};
/** The world's cells as its region files on disk hold them. */
async function onDisk(): Promise<string> {
  const m = readVoxelWorldManifest(worldDir());
  const { world } = await RegionWorld.open(join(worldDir(), 'grid-0'), { grid, worldId: hexToBytes(WORLD_ID), layout: 'stacked', footprint: 512, gridId: 0 }, m.regions);
  return cells(world.store);
}
/** The oracle: the command applied to a cliff in this process. */
const oracle = (command: Json): string => {
  const s = cliff();
  applyEdit({ store: () => s }, canonicalEditCommand(command));
  return cells(s);
};

const SMOOTH = { v: 6, grid: 0, kind: 'brush', shape: 'sphere', size: [6, 6, 6], points: [8, 6, 8], mode: 'smooth', smooth: true };
const FLATTEN = { v: 6, grid: 0, kind: 'brush', shape: 'cylinder', size: [6, 4, 6], points: [8, 7, 8], mode: 'flatten', height: 6, smooth: false };

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-brush-strength-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8502', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  close = () => tb.teardown();
  expect(backend._test.service.createProject(PROJECT, 'Brush strength').ok).toBe(true);
  writeVoxelWorld(worldDir(), { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, cliff());
}, 60_000);

afterAll(async () => {
  await close();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('the strength of a smooth and a flatten over the command route', () => {
  it('writes the oracle\'s cells for a strength, the same cells each time, today\'s cells at 1, and nothing at 0', async () => {
    const first = await onDisk();
    expect(first).toBe(cells(cliff()));
    for (const base of [SMOOTH, FLATTEN]) {
      const today = oracle({ ...base, v: 5 });
      expect(today).not.toBe(first);
      // A quarter: the oracle's cells, neither the first nor today's.
      const quarter = { ...base, strength: 0.25 };
      const a = await stroke(quarter);
      expect(a.status, JSON.stringify(a.json).slice(0, 400)).toBe(200);
      const atQuarter = await onDisk();
      expect(atQuarter).toBe(oracle(quarter));
      expect(atQuarter).not.toBe(first);
      expect(atQuarter).not.toBe(today);
      // One undo step takes it back; the same stroke again gives equal cells.
      expect((await lineStep('undo')).status).toBe(200);
      expect(await onDisk()).toBe(first);
      expect((await stroke(quarter)).json['cells']).toBe(a.json['cells']);
      expect(await onDisk()).toBe(atQuarter);
      expect((await lineStep('undo')).status).toBe(200);
      // At 1 (sent or left out): exactly today's stroke.
      for (const whole of [{ ...base, strength: 1 }, base]) {
        const w = await stroke(whole);
        expect(w.status, JSON.stringify(w.json).slice(0, 400)).toBe(200);
        expect(await onDisk()).toBe(today);
        expect((await lineStep('undo')).status).toBe(200);
      }
      // At 0: a valid stroke that changes no voxel, refused as every such stroke is (no_change), nothing written.
      const none = await stroke({ ...base, strength: 0 });
      expect(none.status).toBe(400);
      expect(none.json['error']).toMatchObject({ code: 'no_change' });
      expect(await onDisk()).toBe(first);
    }
  }, 120_000);
});
