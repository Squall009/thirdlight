/**
 * A structure grid's box travels with its place, over HTTP against the real backend and a real export: the world's
 * route (`grids[].place`) and the export catalog's world row (`grids[]`) carry the structure's box (its generator's
 * cells, inclusive, in the grid's own cells) by the one rule the props' lattice reads, and a reshape that changes
 * the box carries the new one. (A place or a catalog row without a box refused where it is read: grid-place.test.ts.)
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { readRuntimeContentSync } from '@thirdlight/exporter';
import type { ShippedVoxelWorld } from '@thirdlight/project-model';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { api, mkRequestId, startBackend, type TestBackend } from './test-helpers';
import { testTempBase } from './testing';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const PID = 'demo-0001';

/** A cell box, inclusive. */
type CellBox = { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };

/**
 * The generator's box for {@link house} of `width` cells: its footprint widened by the eaves' one-cell overhang on every side, from the foundation's two rows
 * under the floor to the gable's ridge.
 */
const houseBox = (width: number): CellBox => ({ minX: 0, minY: -2, minZ: 0, maxX: width + 1, maxY: 10, maxZ: 9 });

/** A small house: one storey on a `width` × 8 cell footprint, a gable roof with a one-cell overhang (its eaves' corner at the grid's cell 0). */
function house(width: number): Record<string, unknown> {
  return { world: 'bench', footprint: [{ id: 'main', points: [[1, 1], [width + 1, 1], [width + 1, 9], [1, 9]] }], storeys: 1, storeyHeight: 6, foundationDepth: 2, roof: { shape: 'gable', overhang: 1, axis: 'x' }, materials: { wall: 15, floor: 10, roof: 13, foundation: 10, stair: 10 }, openings: [], stairs: [] };
}

describe('a structure grid\'s box travels with its place: the world route and the export catalog', () => {
  let tb: TestBackend;
  let exportRoot: string;
  let houseId = '';
  const revision = (): number => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read.revision;
  };
  const command = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op, projectId: PID, expectedRevision: revision(), requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'voxel-grid-box-test' }, args }, token: tb.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    return r.json as Record<string, unknown>;
  };
  /** The route's structure grids: each id with its place as served. */
  const routeGrids = async (): Promise<Array<{ id: number; place?: { gridId: number; position: number[]; yawRad: number; box?: CellBox } }>> => {
    const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/voxels/bench`, { method: 'GET', token: tb.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    return (r.json as { grids: Array<{ id: number; place?: { gridId: number; position: number[]; yawRad: number; box?: CellBox } }> }).grids;
  };
  const structureComponent = (): Record<string, unknown> => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    const scene = (r.read.scenes as Array<{ entities: Array<{ id: string; components: Record<string, unknown> }> }>).flatMap((s) => s.entities).find((e) => e.id === houseId)!;
    return scene.components['voxelStructure'] as Record<string, unknown>;
  };

  beforeAll(async () => {
    exportRoot = mkdtempSync(join(testTempBase(), 'tl-voxel-grid-box-'));
    tb = await startBackend({ exportRoot, engineRoot: REPO });
    const created = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op: 'createVoxelWorld', projectId: PID, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'voxel-grid-box-test' }, args: { world: 'bench' } }, token: tb.adminToken, origin: null });
    expect(created.status, JSON.stringify(created.json).slice(0, 400)).toBe(200);
    await command('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'World', components: { voxelWorld: { world: 'bench' } } });
    // Turned by 30° about the vertical.
    const made = await command('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'House', transform: { position: [6, 0, 4], rotation: [0, Math.sin(Math.PI / 12), 0, Math.cos(Math.PI / 12)] }, components: { voxelStructure: house(12) } });
    houseId = String(made['createdId']);
  }, 120_000);
  afterAll(async () => {
    await tb?.teardown();
    rmSync(exportRoot, { recursive: true, force: true });
  });

  it('serves the place with the structure\'s box in the route, and the new box after a reshape changes it', async () => {
    const [g] = await routeGrids();
    expect(g?.place).toBeDefined();
    const box = houseBox(12);
    expect(g!.place!.box).toEqual(box);
    expect(g!.place!.yawRad).toBeCloseTo(Math.PI / 6, 9);
    // A wider house: a larger box, served with its place.
    await command('setComponent', { entityId: houseId, component: 'voxelStructure', value: { ...structureComponent(), footprint: house(16)['footprint'] } });
    const [after] = await routeGrids();
    expect(after!.place!.box).toEqual(houseBox(16));
  });

  it('ships the box in the export catalog\'s world row', { timeout: 120_000 }, async () => {
    const r = await api(`${tb.authUrl}/api/v1/admin/projects/${PID}/export`, { body: {}, token: tb.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    const out = join(exportRoot, String((r.json as Record<string, unknown>)['outputDir']));
    const read = (p: string): Uint8Array | null => {
      try {
        return new Uint8Array(readFileSync(join(out, p)));
      } catch {
        return null;
      }
    };
    const content = readRuntimeContentSync(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')), read) as unknown as { voxelWorlds?: ShippedVoxelWorld[] };
    const row = content.voxelWorlds?.find((w) => w.world === 'bench');
    expect(row?.grids?.length).toBe(1);
    expect(Object.keys(row!.grids![0]!)).toEqual(['id', 'position', 'yawRad', 'box', 'files']);
    expect(row!.grids![0]!.box).toEqual(houseBox(16));
  });
});
