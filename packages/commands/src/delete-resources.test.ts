/**
 * `deleteResources` in the command layer: the args are checked for their
 * shape, the op takes out only what the host prepared, in one revision and one
 * undo; the change names the records by id (they are kept with the undo, not
 * sent), undo puts them back where they were, redo takes them out again. A
 * command that names project items may be as large as a project; another op's
 * request keeps its bound.
 */
import { describe, expect, it } from 'vitest';
import { validateContentV4, type ContentCatalogV4, type SceneV4 } from '@thirdlight/project-model';

import { applyMutation, createCommandState } from './index';
import type { CommandState, ContentDocument, PreparedDelete } from './index';
import { m2EnvelopeV4 } from './test-fixtures';

const BEFORE = m2EnvelopeV4('contracts/commands/prefab-scenario.before.json');
/** Presets keep the order their author gave them; every other list is in id order. */
const PRESETS = ['storm', 'dawn', 'noon'];

function state(prepared?: PreparedDelete): CommandState<SceneV4> {
  const model = BEFORE.content.assets[0]!;
  const copies = ['crate-a', 'crate-b', 'crate-c'].map((assetId) => ({ ...model, assetId, displayName: assetId }));
  const v = validateContentV4({
    ...BEFORE.content,
    assets: [...BEFORE.content.assets, ...copies],
    materials: ['moss', 'stone'].map((materialId) => ({ materialId, name: materialId, shader: 'standard', params: {}, textures: {} })),
    environment: { presets: PRESETS.map((presetId) => ({ presetId, name: presetId, sky: { mode: 'color', color: '#223344' } })) },
  });
  if (!v.ok) throw new Error(JSON.stringify(v.errors));
  const s = createCommandState(BEFORE.scene, v.normalized as ContentCatalogV4 as unknown as ContentDocument);
  if (prepared !== undefined) s.preparedDelete = prepared;
  return s;
}

let seq = 0;
function request(op: string, args: Record<string, unknown>, revision: number): Record<string, unknown> {
  seq += 1;
  return { op, projectId: BEFORE.projectId, expectedRevision: revision, requestId: `req-${String(seq).padStart(32, '0')}`, origin: { kind: 'mcp', clientId: 'test' }, args };
}
const ids = (s: CommandState): { assets: string[]; materials: string[]; presets: string[] } => {
  const c = s.content as unknown as { assets: { assetId: string }[]; materials: { materialId: string }[]; environment: { presets: { presetId: string }[] } };
  return { assets: c.assets.map((a) => a.assetId), materials: c.materials.map((m) => m.materialId), presets: c.environment.presets.map((p) => p.presetId) };
};

describe('deleting many items', () => {
  it('checks the args for their shape', () => {
    const s = state();
    const bad: Record<string, unknown>[] = [{}, { items: [], folders: [] }, { items: [{ kind: 'model' }] }, { items: [{ kind: 'model', id: 'crate-a', extra: 1 }] }, { items: 'crate-a' }, { folders: ['../out'] }, { folders: [''] }, { items: [{ kind: 'model', id: 'crate-a' }], force: true }];
    for (const args of bad) {
      const r = applyMutation(s, request('deleteResources', args, s.scene.revision));
      expect(r.ok, JSON.stringify(args)).toBe(false);
    }
  });

  it('refuses a delete the host did not prepare', () => {
    const s = state();
    expect(applyMutation(s, request('deleteResources', { items: [{ kind: 'model', id: 'crate-a' }] }, s.scene.revision)).ok).toBe(false);
  });

  it('takes every prepared record out in one revision, naming them by id; undo puts each back in its place', () => {
    const prepared: PreparedDelete = {
      items: [{ kind: 'asset', id: 'crate-a' }, { kind: 'asset', id: 'crate-c' }, { kind: 'material', id: 'moss' }, { kind: 'envpreset', id: 'dawn' }],
      folders: ['old', 'old/deeper'],
      kept: [{ kind: 'asset', id: 'crate-b', why: 'used' }],
    };
    const s = state(prepared);
    const before = ids(s);
    const rev = s.scene.revision;
    const r = applyMutation(s, request('deleteResources', { folders: ['old'] }, rev));
    expect(r.ok, JSON.stringify(r.ok ? null : r.result)).toBe(true);
    if (!r.ok) return;
    expect(r.result.revision).toBe(rev + 1);
    expect(ids(r.state)).toEqual({ assets: before.assets.filter((a) => a !== 'crate-a' && a !== 'crate-c'), materials: ['stone'], presets: ['storm', 'noon'] });
    const removed = [{ kind: 'asset', ids: ['crate-a', 'crate-c'] }, { kind: 'material', ids: ['moss'] }, { kind: 'envpreset', ids: ['dawn'] }];
    expect(r.result.change).toEqual({ type: 'deleteResources', removed, restored: [], folders: [{ from: 'old', to: null }, { from: 'old/deeper', to: null }], kept: prepared.kept, keptCount: 1 });

    const undo = applyMutation(r.state, request('undo', {}, rev + 1));
    if (!undo.ok) throw new Error(JSON.stringify(undo.result));
    expect(ids(undo.state)).toEqual(before);
    expect(undo.state.content).toEqual(s.content);
    expect(undo.result.change).toEqual({ type: 'deleteResources', removed: [], restored: removed, folders: [{ from: null, to: 'old/deeper' }, { from: null, to: 'old' }], kept: [], keptCount: 0 });

    const redo = applyMutation(undo.state, request('redo', {}, rev + 2));
    if (!redo.ok) throw new Error(JSON.stringify(redo.result));
    expect(redo.state.content).toEqual(r.state.content);
  });

  it('may name every item of a large project; another op keeps its own bound', () => {
    const items = Array.from({ length: 20_000 }, (_, i) => ({ kind: 'texture', id: `texture-${String(i).padStart(6, '0')}` }));
    const s = state({ items: [{ kind: 'asset', id: 'crate-a' }], folders: [], kept: [] });
    expect(applyMutation(s, request('deleteResources', { items }, s.scene.revision)).ok).toBe(true);
    const other = applyMutation(s, request('setTags', { tags: items.map((i) => i.id) }, s.scene.revision));
    expect(other.ok).toBe(false);
    if (!other.ok) expect(other.result.error).toMatchObject({ code: 'limits_exceeded', limit: 'request_bytes' });
  });
});
