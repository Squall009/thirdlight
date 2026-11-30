/**
 * The maker of `tests/fixtures/retired-systems/`: a project holding every
 * format the voxel world retired (block layers with their chunk files in both
 * forms, a block footprint, block types, cell fields, a stamp, a level kit, a
 * heightfield terrain with its tile blobs, generated architecture, the four
 * architecture graph kinds, a spline's `terrain` and `scatter` sections, a
 * visual script reading block layers, and the two retired settings), made
 * through the commands of the engine that still built them, over HTTP against
 * a real backend, and copied out as the files the store wrote.
 *
 * It is kept to be read: the engine now refuses every command that creates or
 * edits these formats (`retired_format`), so it no longer runs. The fixture's
 * test is `tests/integration/retired-systems/retired-systems.test.ts`.
 *
 * Run (only on an engine that still makes them):
 *   npx vitest run --config tests/fixtures/retired-systems-make.config.mts
 */
import { cpSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { api, mkRequestId, startBackend, type TestBackend } from '../../packages/backend/src/test-helpers';

const OUT = resolve(import.meta.dirname, 'retired-systems');
const PID = 'retired-0001';
type Json = Record<string, unknown>;

let tb: TestBackend;

beforeAll(async () => {
  tb = await startBackend({ projectId: PID });
});
afterAll(async () => {
  await tb.teardown();
});

const revision = (): number => {
  const r = tb.backend._test.service.readCapturedV3(PID);
  if (!r.ok) throw new Error(r.error.code);
  return r.read.revision;
};
async function command(op: string, args: Json): Promise<Json> {
  const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op, projectId: PID, expectedRevision: revision(), requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'retired-fixture' }, args }, token: tb.adminToken, origin: null });
  expect(r.status, `${op}: ${JSON.stringify(r.json).slice(0, 600)}`).toBe(200);
  return r.json as Json;
}
const created = async (args: Json): Promise<string> => String((await command('createEntity', args))['createdId']);

it('makes the retired-systems fixture', async () => {
  // The project's settings: JSON chunk files first (the second scene is written after the switch to binary).
  await command('setSettings', { settings: { block_chunk_storage: 0, streaming_budget_mb: 256 } });
  await command('setCellFields', { fields: [{ key: 'marked', type: 'bool' }] });
  await command('setBlockType', { block: { blockId: 'stone', name: 'Stone', variants: [{ color: '#888888' }], shape: 'full' } });
  await command('setBlockType', { block: { blockId: 'wall', name: 'Wall', variants: [{ color: '#b0a080' }], shape: 'full' } });
  await command('setBlockStamp', { stamp: { stampId: 'pillar', name: 'Pillar', size: [1, 1, 1], palette: [{ block: 'stone' }], columns: [[0, 0, 0, 1, 0]] } });
  await command('setKit', { kit: { kitId: 'fixture-kit', name: 'Fixture kit', blockTypes: ['wall'] } });
  // The four architecture graph kinds.
  await command('setGraph', { graph: { graphId: 'fixture-style', kind: 'architecture-style', name: 'Fixture style', graph: { nodes: [{ id: 'outline', type: 'outline', position: [0, 0] }, { id: 'output', type: 'output', position: [780, 0] }], edges: [] } } });
  await command('setGraph', { graph: { graphId: 'fixture-preset', kind: 'architecture-preset', name: 'Fixture preset', graph: { nodes: [{ id: 'preset', type: 'preset', position: [0, 0], data: { style: 'fixture-style', base: '', sheet: '' } }], edges: [] } } });
  await command('setGraph', { graph: { graphId: 'fixture-program', kind: 'room-program', name: 'Fixture program', graph: { nodes: [{ id: 'program', type: 'program', position: [0, 0] }, { id: 'a', type: 'room', position: [0, 0], data: { type: 'a' } }], edges: [] } } });
  await command('setGraph', { graph: { graphId: 'fixture-furnishing', kind: 'furnishing-set', name: 'Fixture furnishing', graph: { nodes: [{ id: 'furnishing', type: 'furnishing', position: [0, 0], data: { doorClearance: 1 } }, { id: 'lamp', type: 'light', position: [0, 0], data: { height: 2 } }], edges: [] } } });

  // scene-main: a block layer of three chunks (JSON files), a prop's footprint on it, a terrain, architecture, a spline.
  const blocks = await created({ sceneId: 'scene-main', kind: 'group', name: 'Ground blocks', transform: { position: [0, 0, 0] }, components: { blockLayer: { cellSize: [1, 1, 1], bounds: { min: [0, 0, 0], max: [40, 4, 8] } } } });
  await command('editBlocks', { entityId: blocks, edits: [{ kind: 'fill', box: [0, 0, 0, 40, 1, 8], cell: { block: 'stone' } }, { kind: 'fill', box: [2, 1, 2, 6, 3, 3], cell: { block: 'wall' } }] });
  const hut = await created({ sceneId: 'scene-main', kind: 'box', name: 'Hut', transform: { position: [12.5, 1.5, 4.5] }, box: { size: [1, 1, 1] } });
  await command('setComponent', { entityId: hut, component: 'blockFootprint', value: { size: [1, 1], set: { marked: true } } });
  const hills = await created({ sceneId: 'scene-main', kind: 'group', name: 'Hills', transform: { position: [0, 0, 20] } });
  await command('setComponent', { entityId: hills, component: 'terrain', value: { tileSamples: 17, spacing: 1, heightRange: [-8, 8], tiles: [{ x: 0, z: 0 }] } });
  await command('editTerrain', { entityId: hills, kind: 'raise', dabs: [[8, 28]], radius: 4, strength: 2 });
  const walls = await created({ sceneId: 'scene-main', kind: 'group', name: 'Walls', transform: { position: [0, 0, -10] } });
  await command('setComponent', { entityId: walls, component: 'architecture', value: { elements: [{ id: 'wall', kind: 'sweep', path: { points: [[0, 0, 0], [6, 0, 0]] }, profile: 'wall' }], profiles: { wall: { points: [[0, 0], [0, 3]], slots: ['lower_wall'] } } } });
  const road = await created({ sceneId: 'scene-main', kind: 'group', name: 'Road', transform: { position: [0, 0, 0] } });
  await command('setComponent', { entityId: road, component: 'spline', value: { points: [{ at: [0, 0, 24] }, { at: [16, 0, 24] }], width: 4, terrain: { falloff: 2 }, scatter: { margin: 1 } } });
  // A visual script reading block layers (a node the voxel world removed).
  await command('publishBehavior', {
    behaviorId: 'grid-reader',
    displayName: 'Grid reader',
    mode: 'declaration-create',
    declaration: { properties: [] },
    graph: { nodes: [{ id: 'start', type: 'event.start', position: [0, 0] }, { id: 'top', type: 'api.grid.columnTop', position: [240, 0], data: { layer: blocks } }], edges: [] },
  });

  // A second scene written after the switch to binary chunk files.
  await command('setSettings', { settings: { block_chunk_storage: 1 } });
  await command('createScene', { sceneId: 'scene-two', name: 'Second' });
  const upper = await created({ sceneId: 'scene-two', kind: 'group', name: 'Upper blocks', transform: { position: [0, 0, 0] }, components: { blockLayer: { cellSize: [1, 1, 1], bounds: { min: [0, 0, 0], max: [20, 2, 4] } } } });
  await command('editBlocks', { entityId: upper, edits: [{ kind: 'fill', box: [0, 0, 0, 20, 1, 4], cell: { block: 'stone' } }] });

  const dir = join(tb.root, 'data', 'projects', PID);
  expect(existsSync(join(dir, 'scenes', 'scene-main.blocks'))).toBe(true);
  expect(existsSync(join(dir, 'scenes', 'scene-two.blocks'))).toBe(true);
  rmSync(OUT, { recursive: true, force: true });
  // The project as its store wrote it; the backend's process state (history, locks) is not the project's.
  cpSync(dir, OUT, { recursive: true, filter: (src) => !src.includes(`${PID}/.thirdlight`) });
}, 120_000);
