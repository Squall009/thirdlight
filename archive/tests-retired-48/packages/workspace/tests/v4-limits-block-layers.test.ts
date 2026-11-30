/**
 * Archived with the block layers' retirement: these two cases of
 * packages/workspace/tests/v4-limits.test.ts made block layers through
 * the block commands, which a project can no longer send (block layers are a
 * retired format, kept as stored; tests/integration/retired-systems/ proves
 * a project holding them). Kept as they were, with the helpers they used.
 *
 * - block layers have no cell cap: two layers of 1,048,576 cells each (above
 *   any count the engine once capped a layer or a scene at) are filled,
 *   edited, undone, saved and opened again; a scene holds any number of
 *   layers; each layer's memory is in the blocks query.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { SCENE_OBJECT_BUDGET_BYTES } from '@thirdlight/project-model';
import { openWorkspaceService, type MutationResult, type WorkspaceService } from '@thirdlight/workspace';

import { makeRoot } from '../../../../packages/workspace/tests/helpers';

const PROJECT_ID = 'limits-0001';
const SELF = { backendId: 'tb-' + 'd'.repeat(32), pid: 6301 };

function open(root: string): WorkspaceService {
  return openWorkspaceService({ root, utcNow: () => '2026-09-24T10:00:00Z', ...SELF });
}

let n = 0;
function send(svc: WorkspaceService, op: string, args: Record<string, unknown>): MutationResult {
  n += 1;
  const q = svc.query({ op: 'queryProject', projectId: PROJECT_ID }) as { revision: number };
  return svc.runCommand({
    op,
    projectId: PROJECT_ID,
    expectedRevision: q.revision,
    requestId: `req-${(0xb5000 + n).toString(16).padStart(32, '0')}`,
    origin: { kind: 'mcp', clientId: 'v4-limits' },
    args,
  }) as MutationResult;
}

describe('v4 limits through the service: block layers', () => {
  it('a scene holds any number of block layers with cells (no count: each shows its memory), saved and opened again', () => {
    const root = makeRoot('v4-limits-layers');
    const svc = open(root);
    expect(svc.createProject(PROJECT_ID, 'Limits').ok).toBe(true);
    expect(send(svc, 'setBlockType', { block: { blockId: 'stone', name: 'Stone', variants: [{ color: '#888888' }], shape: 'full' } }).ok).toBe(true);
    // More than the 16 a scene once held.
    const count = 24;
    for (let i = 0; i < count; i++) {
      const made = send(svc, 'createEntity', { sceneId: 'scene-main', kind: 'group', name: `Layer ${i}` }) as MutationResult & { ok: true; createdId: string };
      expect(made.ok, JSON.stringify(made)).toBe(true);
      expect(send(svc, 'setComponent', { entityId: made.createdId, component: 'blockLayer', value: { cellSize: [1, 1, 1], bounds: { min: [0, 0, 0], max: [16, 4, 16] } } }).ok).toBe(true);
      const fill = send(svc, 'editBlocks', { entityId: made.createdId, edits: [{ kind: 'fill', box: [0, 0, 0, 1 + i % 16, 1, 16], cell: { block: 'stone' } }] });
      expect(fill.ok, JSON.stringify(fill).slice(0, 400)).toBe(true);
    }
    svc.dispose();
    const svc2 = open(root);
    const layers = (svc2.query({ op: 'queryBlocks', projectId: PROJECT_ID, args: {} }) as unknown as { layers: { cells: number; memoryBytes: number }[] }).layers;
    expect(layers).toHaveLength(count);
    for (const l of layers) expect(l.memoryBytes).toBeGreaterThan(0);
    // More cells, more memory.
    const sorted = [...layers].sort((a, b) => a.cells - b.cells);
    expect(sorted[sorted.length - 1]!.memoryBytes).toBeGreaterThan(sorted[0]!.memoryBytes);
    svc2.dispose();
  });

  it('block layers past the old cell caps fill, edit, undo, save and open again', () => {
    const root = makeRoot('v4-limits-blocks');
    const svc = open(root);
    expect(svc.createProject(PROJECT_ID, 'Limits').ok).toBe(true);
    expect(send(svc, 'setBlockType', { block: { blockId: 'stone', name: 'Stone', variants: [{ color: '#888888' }], shape: 'full' } }).ok).toBe(true);
    const ids: string[] = [];
    for (const name of ['North', 'South']) {
      const made = send(svc, 'createEntity', { sceneId: 'scene-main', kind: 'group', name }) as MutationResult & { ok: true; createdId: string };
      expect(made.ok, JSON.stringify(made)).toBe(true);
      ids.push(made.createdId);
      const comp = send(svc, 'setComponent', { entityId: made.createdId, component: 'blockLayer', value: { cellSize: [1, 0.25, 1], bounds: { min: [0, 0, 0], max: [64, 256, 64] } } });
      expect(comp.ok, JSON.stringify(comp)).toBe(true);
      // 1,048,576 cells: one command's most, and four times what a layer once held (a scene: once 1,048,576 in all).
      const fill = send(svc, 'editBlocks', { entityId: made.createdId, edits: [{ kind: 'fill', box: [0, 0, 0, 64, 256, 64], cell: { block: 'stone' } }] });
      expect(fill.ok, JSON.stringify(fill).slice(0, 400)).toBe(true);
    }
    const one = send(svc, 'editBlocks', { entityId: ids[0], edits: [{ kind: 'cells', at: [5, 255, 5], cell: null }] }) as MutationResult & { ok: true; change: { chunks: number[][] } };
    expect(one.ok, JSON.stringify(one).slice(0, 400)).toBe(true);
    expect(one.change.chunks).toEqual([[0, 0]]);
    expect(send(svc, 'undo', {}).ok).toBe(true);
    expect(send(svc, 'redo', {}).ok).toBe(true);
    svc.dispose();

    const svc2 = open(root);
    const layers = (svc2.query({ op: 'queryBlocks', projectId: PROJECT_ID, args: {} }) as unknown as { layers: { entityId: string; cells: number; memoryBytes: number }[] }).layers;
    expect(Object.fromEntries(layers.map((l) => [l.entityId, l.cells]))).toEqual({ [ids[0]!]: 1_048_575, [ids[1]!]: 1_048_576 });
    // What bounds a layer is its memory, shown with it: at least 4 bytes a cell.
    for (const l of layers) expect(l.memoryBytes).toBeGreaterThan(4 * l.cells);
    expect(send(svc2, 'editBlocks', { entityId: ids[1], edits: [{ kind: 'cells', at: [63, 0, 63], cell: null }] }).ok).toBe(true);
    svc2.dispose();
  }, 120_000);
});
