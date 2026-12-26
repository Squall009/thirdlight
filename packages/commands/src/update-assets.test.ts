/**
 * `updateAssets` in the command layer: every changed and moved file the host
 * prepared goes in with one revision and one undo, the new textures of
 * changed models with them. An asset the project cannot take as its file is
 * now stays as it was, and the change says why; a rule no asset of the update
 * is named by refuses it all, as any command. The args name what the host
 * looks at, never facts.
 */
import { describe, expect, it } from 'vitest';
import type { ModelErrorV3, SceneV4 } from '@thirdlight/project-model';

import { applyMutation, createCommandState } from './index';
import type { CommandAssetRecord, CommandState, PreparedAssetUpdate, UpdateAssetsChange } from './index';
import { m2EnvelopeV4 } from './test-fixtures';

type State = CommandState<SceneV4>;
const BEFORE = m2EnvelopeV4('contracts/commands/prefab-scenario.before.json');
const MODEL = BEFORE.content.assets[0]!.versions[0]!;

const digest = (c: string): string => c.repeat(64);
const model = (sourceDigest = MODEL.sourceDigest): Record<string, unknown> => ({ sourceDigest, sourceByteLength: MODEL.sourceByteLength, importRecipe: MODEL.importRecipe, metrics: MODEL.metrics, importedAt: '2026-09-29T00:00:00Z' });
const png = (sourceDigest: string): Record<string, unknown> => ({ sourceDigest, sourceByteLength: 900, importRecipe: { profile: 'image', recipeVersion: 1, toolchain: { 'asset-pipeline': '0.1.0' } }, metrics: { format: 'png', width: 64, height: 64, decodedBytes: 64 * 64 * 4 }, importedAt: '2026-09-29T00:00:00Z' });
/** The PNG encoded to KTX2 at its import. */
const ktx2 = (sourceDigest: string, sourcePath: string): Record<string, unknown> => ({
  ...png(digest('e')),
  metrics: { format: 'ktx2', width: 64, height: 64, decodedBytes: 64 * 64 * 4, codec: 'etc1s', levels: 7 },
  convertedFrom: { format: 'png', sourceDigest, sourceByteLength: 900, sourcePath, converter: { name: 'ktx2-encoder', version: '0.6.0' }, encoding: 'color' },
});

let seq = 0;
function request(op: string, args: Record<string, unknown>, state: State): Record<string, unknown> {
  seq += 1;
  return { op, projectId: BEFORE.projectId, expectedRevision: state.scene.revision, requestId: `req-${String(seq).padStart(32, '0')}`, origin: { kind: 'mcp', clientId: 'test' }, args };
}
function ok(state: State, op: string, args: Record<string, unknown>): { state: State; change: UpdateAssetsChange } {
  const r = applyMutation(state, request(op, args, state));
  if (!r.ok) throw new Error(JSON.stringify(r.result));
  return { state: r.state as State, change: r.result.change as UpdateAssetsChange };
}
function refusal(state: State, args: Record<string, unknown> = {}): { code: string; message: string; details?: { found?: unknown }[] } {
  const r = applyMutation(state, request('updateAssets', args, state));
  if (r.ok) throw new Error('the update was taken');
  return r.result.error as never;
}

/** Two models and three pictures, one of which an interface draws; `prepared`: what the host read of their files. */
function project(prepared?: PreparedAssetUpdate): State {
  let s = createCommandState(structuredClone(BEFORE.scene), structuredClone(BEFORE.content)) as State;
  for (const id of ['crate-a', 'crate-b']) s = ok(s, 'publishAsset', { mode: 'create', assetId: id, kind: 'model', displayName: id, sourcePath: `props/${id}.glb`, ...model() }).state;
  for (const id of ['bark', 'icon', 'moss']) s = ok(s, 'publishAsset', { mode: 'create', assetId: id, kind: 'texture', displayName: id, sourcePath: `pictures/${id}.png`, ...png(digest('a')) }).state;
  s = ok(s, 'setUiDocument', { document: { uiDocumentId: 'hud', name: 'HUD', root: { type: 'image', image: 'icon' } } }).state;
  s = { ...s, history: { ...s.history, entries: [], cursor: 0 } };
  if (prepared !== undefined) s.preparedAssetUpdate = prepared;
  return s;
}
const asset = (s: State, id: string): CommandAssetRecord => (s.content!.assets as unknown as CommandAssetRecord[]).find((a) => a.assetId === id)!;
const ids = (list: readonly { assetId: string }[]): string[] => list.map((a) => a.assetId);
const nothing = { added: [], items: [], moved: [] };

describe('updating many assets', () => {
  it('takes every changed and moved file and the new textures in with one revision and one undo', () => {
    const s = project({
      added: [{ assetId: 'crate-a-albedo', kind: 'texture', displayName: 'albedo', sourcePath: 'props/crate-a_textures/albedo.png', ...png(digest('b')) }],
      items: [{ assetId: 'crate-a', sourcePath: 'props/crate-a.glb', ...model(digest('c')), extractTextures: true, textures: { '0': 'crate-a-albedo' } }, { assetId: 'moss', sourcePath: 'pictures/moss.png', ...png(digest('d')) }],
      moved: [{ assetId: 'crate-b', sourcePath: 'old/crate-b.glb' }],
    } as unknown as PreparedAssetUpdate);
    const r = ok(s, 'updateAssets', {});
    expect(r.state.scene.revision).toBe(s.scene.revision + 1);
    expect(r.state.history.entries).toHaveLength(1);
    expect(ids(r.change.updated)).toEqual(['crate-a', 'crate-b', 'moss']);
    expect([ids(r.change.added), r.change.removed, r.change.refused]).toEqual([['crate-a-albedo'], [], []]);
    const [a, b, moss] = r.change.updated as [CommandAssetRecord, CommandAssetRecord, CommandAssetRecord];
    // A changed file is the asset's next version, a moved one the version it had.
    expect([a.currentVersion, a.versions.length, a.versions[0]!.sourceDigest, a.versions[0]!.publishedRevision, a.textures]).toEqual([2, 1, digest('c'), r.state.scene.revision, { '0': 'crate-a-albedo' }]);
    expect([b.currentVersion, (b.versions[0] as { sourcePath?: string }).sourcePath, b.versions[0]!.sourceDigest]).toEqual([1, 'old/crate-b.glb', MODEL.sourceDigest]);
    expect(moss.versions[0]!.sourceDigest).toBe(digest('d'));
    expect(r.change.replaced).toEqual([{ assetId: 'crate-a', version: 1, sourceDigest: MODEL.sourceDigest }, { assetId: 'moss', version: 1, sourceDigest: digest('a') }]);
    expect(asset(r.state, 'crate-a')).toEqual(a);

    const undone = ok(r.state, 'undo', {});
    expect(undone.state.content).toEqual(s.content);
    expect([ids(undone.change.updated), undone.change.added, undone.change.removed]).toEqual([['crate-a', 'crate-b', 'moss'], [], ['crate-a-albedo']]);
    expect(undone.change.replaced).toEqual([{ assetId: 'crate-a', version: 2, sourceDigest: digest('c') }, { assetId: 'moss', version: 2, sourceDigest: digest('d') }]);
    const again = ok(undone.state, 'redo', {});
    expect(again.state.content).toEqual(r.state.content);
    expect(again.change).toEqual({ ...r.change, refused: [] });
  });

  it('leaves out only what the project cannot take, and says why', () => {
    const items = ['bark', 'icon', 'moss'].map((assetId) => ({ assetId, ...ktx2(digest('a'), `pictures/${assetId}.png`) }));
    const s = project({ ...nothing, items: [...items, { assetId: 'gone', ...png(digest('a')) }] } as unknown as PreparedAssetUpdate);
    const r = ok(s, 'updateAssets', {});
    expect(ids(r.change.updated)).toEqual(['bark', 'moss']);
    expect(r.change.refused.map((x) => [x.assetId, x.code])).toEqual([['gone', 'asset_not_found'], ['icon', 'field_value']]);
    expect(r.change.refused[1]!.message).toMatch(/drawn by the page.*\/uiDocuments\/0/);
    expect(asset(r.state, 'icon')).toEqual(asset(s, 'icon'));
    expect(ok(r.state, 'undo', {}).state.content).toEqual(s.content);
    // Nothing left of it: refused with each asset's reason.
    const none = refusal(project({ ...nothing, items: items.filter((i) => i.assetId === 'icon') } as unknown as PreparedAssetUpdate));
    expect([none.code, none.details!.map((d) => d.found)]).toEqual(['field_value', ['icon']]);
  });

  it('asks the host about the other scenes: a moved file is still followed, and the textures of a refused model stay out', () => {
    const update = {
      added: [{ assetId: 'crate-a-albedo', kind: 'texture', displayName: 'albedo', sourcePath: 'old/crate-a_textures/albedo.png', ...png(digest('b')) }],
      items: [{ assetId: 'crate-a', sourcePath: 'old/crate-a.glb', ...model(digest('c')), extractTextures: true, textures: { '0': 'crate-a-albedo' } }, { assetId: 'crate-b', sourcePath: 'props/crate-b.glb', ...model(digest('d')) }],
      moved: [{ assetId: 'crate-a', sourcePath: 'old/crate-a.glb' }],
    } as unknown as PreparedAssetUpdate;
    const rule = (found: string): ModelErrorV3 => ({ code: 'field_value', path: '/entities/0', message: 'another scene needs it as it was', found }) as ModelErrorV3;
    const s = project(update);
    const versionOf = (content: unknown, id: string): number => (content as { assets: CommandAssetRecord[] }).assets.find((a) => a.assetId === id)!.currentVersion;
    s.projectErrors = (content) => (versionOf(content, 'crate-a') > 1 ? [rule('crate-a')] : []);
    const r = ok(s, 'updateAssets', {});
    expect([ids(r.change.updated), r.change.added, ids(r.change.refused)]).toEqual([['crate-a', 'crate-b'], [], ['crate-a']]);
    expect([asset(r.state, 'crate-a').currentVersion, (asset(r.state, 'crate-a').versions[0] as { sourcePath?: string }).sourcePath, asset(r.state, 'crate-b').currentVersion]).toEqual([1, 'old/crate-a.glb', 2]);
    // A broken rule that names none of the assets is the project's: nothing of the update goes in.
    const broken = project(update);
    broken.projectErrors = () => [rule('some-door')];
    expect(refusal(broken).details!.map((d) => d.found)).toEqual(['some-door']);
  });

  it('takes assets that only suit each other in together, or leaves all of them as they were', () => {
    const bark = { assetId: 'bark', ...png(digest('b')), sourcePath: 'pictures/bark.png' };
    const moss = { assetId: 'moss', ...png(digest('c')), sourcePath: 'pictures/moss.png' };
    const crate = (id: string) => ({ assetId: id, ...model(digest('d')), sourcePath: `props/${id}.glb` });
    // `crate-a` with its picture `bark`, which `crate-b` draws too; `moss` stands alone.
    const update = { added: [], items: [crate('crate-a'), crate('crate-b'), bark, moss], moved: [{ assetId: 'crate-b', sourcePath: 'old/crate-b.glb' }], together: [['crate-a', 'bark'], ['crate-b', 'bark']] } as unknown as PreparedAssetUpdate;
    const all = ok(project(update), 'updateAssets', {});
    expect([ids(all.change.updated).sort(), all.change.refused]).toEqual([['bark', 'crate-a', 'crate-b', 'moss'], []]);

    const s = project(update);
    const versionOf = (content: unknown, id: string): number => (content as { assets: CommandAssetRecord[] }).assets.find((a) => a.assetId === id)!.currentVersion;
    s.projectErrors = (content) => (versionOf(content, 'crate-a') > 1 ? ([{ code: 'field_value', path: '/entities/0', message: 'a door needs it as it was', found: 'crate-a' }] as ModelErrorV3[]) : []);
    const r = ok(s, 'updateAssets', {});
    expect(['crate-a', 'crate-b', 'bark', 'moss'].map((id) => asset(r.state, id).currentVersion)).toEqual([1, 1, 1, 2]);
    // The moved one is still followed.
    expect((asset(r.state, 'crate-b').versions[0] as { sourcePath?: string }).sourcePath).toBe('old/crate-b.glb');
    expect(ids(r.change.refused).sort()).toEqual(['bark', 'crate-a', 'crate-b']);
    for (const id of ['crate-b', 'bark']) expect(r.change.refused.find((x) => x.assetId === id)!.message).toContain('a door needs it as it was');

    // One whose partner the host could not prepare stays out by itself.
    const alone = project({ added: [], items: [bark], moved: [], together: [['crate-a', 'bark']] } as unknown as PreparedAssetUpdate);
    expect(refusal(alone).message).toContain('comes in together with "crate-a"');
  });

  it('reads only what the host prepared, and a setting only for named assets', () => {
    expect(refusal(project()).code).toBe('field_value');
    expect(refusal(project(nothing)).code).toBe('no_change');
    const s = project(nothing);
    const bad: [Record<string, unknown>, string][] = [
      [{ items: [{ assetId: 'moss', ...png(digest('d')) }] }, 'field_unexpected'],
      [{ assetIds: 'moss' }, 'field_type'],
      [{ assetIds: ['moss', 3] }, 'field_type'],
      [{ assetIds: [] }, 'field_value'],
      [{ ktx2: 'color' }, 'field_missing'],
      [{ assetIds: ['moss'], ktx2: 'raw' }, 'field_value'],
      [{ assetIds: ['crate-a'], generateLods: 'yes' }, 'field_type'],
    ];
    for (const [args, code] of bad) expect(refusal(s, args).code, JSON.stringify(args)).toBe(code);
  });
});
