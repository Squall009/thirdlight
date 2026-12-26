/**
 * An asset from Thirdlight Studio changed from the project it is in, at the
 * HTTP boundary: a real backend, and a stand-in for Studio that makes two
 * small sorts of asset by their recipes. Until the change is taken nothing in
 * the project or in Studio is touched by it.
 */
import { readFileSync } from 'node:fs';
import type { StudioRecipe } from '@thirdlight/protocol';
import { readGlb } from '@thirdlight/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { sha256, startStudioStandIn, type StudioStandIn } from './studio-stand-in';
import type { StandInRecipe } from './studio-stand-in-recipes';
import { STUDIO_TEST_PROJECT as PID, studioProject, type StudioProject } from './studio-test-project';
import { startBackend, type TestBackend } from './test-helpers';

const BLADE: StandInRecipe = { name: 'blade', kind: 'blade', seed: 4, settings: { length: 1, edge: 0 }, materials: { steel: { material: 'steel', colour: null } } };
const STONES: StandInRecipe = { name: 'stones', kind: 'stones', seed: 9, settings: { count: 3 }, materials: { stone: { material: 'granite', colour: null } } };
/** A recipe with other settings. */
const by = (recipe: StudioRecipe, settings: Record<string, number>): StudioRecipe => ({ ...recipe, settings: { ...recipe.settings, ...settings } });

describe('an asset from Thirdlight Studio changed from here', () => {
  let studio: StudioStandIn;
  let tb: TestBackend;
  let project: StudioProject;

  beforeEach(async () => {
    studio = await startStudioStandIn();
    tb = await startBackend({ studioUrl: studio.url });
    project = studioProject(tb);
    // The blade was delivered as it was first saved, and changed in Studio since; the stones were never saved there.
    studio.recipes.saved.set('blade', [BLADE, { ...BLADE, settings: { length: 1.5, edge: 1 } }]);
    project.deliver('blade', studio.recipes.filesOf(BLADE), `"kind": "asset", "saved_as": "blade@1", "made_with": "old", "recipe": ${JSON.stringify(BLADE)}`);
    project.deliver('stones', studio.recipes.filesOf(STONES), `"kind": "asset", "made_with": "old", "recipe": ${JSON.stringify({ ...STONES, settings: {} })}`);
    await project.command('importAssets', { folder: 'art' });
  });
  afterEach(async () => {
    await tb.teardown();
    await studio.stop();
  });

  const asked = (what: string): number => studio.asked.filter((a) => a.startsWith(what)).length;
  const receipt = (name: string): Record<string, unknown> => JSON.parse(readFileSync(project.file(`art/${name}.studio.json`), 'utf8')) as Record<string, unknown>;
  const shape = async (name: string, recipe: StudioRecipe, scenes?: string[]): Promise<{ status: number; nodes: { name?: string; translation?: number[] }[] }> => {
    const r = await fetch(`${tb.authUrl}/api/v1/projects/${PID}/studio/shape`, { method: 'POST', headers: { authorization: `Bearer ${tb.adminToken}`, 'content-type': 'application/json' }, body: JSON.stringify({ path: `art/${name}.studio.json`, recipe, ...(scenes !== undefined ? { scenes } : {}) }) });
    const glb = readGlb(new Uint8Array(await r.arrayBuffer()));
    return { status: r.status, nodes: typeof glb === 'string' ? [] : (glb.json['nodes'] as { name?: string }[]) };
  };

  it('opens with what can be set about it, as it is saved in Studio by now', async () => {
    const blade = await project.open('blade');
    expect(blade).toMatchObject({ path: 'art/blade.studio.json', label: 'Blade', pack: false, saved: { name: 'blade', version: 2 }, recipe: { name: 'blade', kind: 'blade', seed: 4, settings: { length: 1.5, edge: 1 } } });
    expect(blade.settings.map((s) => [s.id, s.label, s.min, s.max, s.main, s.choices])).toEqual([['length', 'Length', 0.2, 2, true, []], ['edge', 'Edge', 0, 1, false, ['Straight', 'Curved']]]);
    expect([blade.slots, blade.presets]).toEqual([[{ id: 'steel', label: 'Steel' }], [{ id: 'dagger', label: 'Dagger', settings: { length: 0.3 }, materials: { steel: { material: 'steel', colour: '#404040' } } }]]);
    // What its receipt says, with what Studio has added since filled in.
    expect(await project.open('stones')).toMatchObject({ saved: null, pack: true, recipe: { name: 'stones', seed: 9, settings: { count: 3 } } });

    // Deleted in Studio, or its name given to another sort of thing: it is what its receipt says.
    studio.recipes.saved.set('blade', [STONES, STONES, STONES]);
    expect(await project.open('blade')).toMatchObject({ saved: null, recipe: { settings: { length: 1, edge: 0 } } });
    studio.recipes.saved.delete('blade');
    expect(await project.open('blade')).toMatchObject({ saved: null, recipe: { settings: { length: 1, edge: 0 } } });

    project.deliver('hero', { 'hero.glb': studio.recipes.filesOf(BLADE)['blade.glb']! }, '"kind": "character", "recipe": {"name": "hero"}');
    expect((await project.look()).items.map((i) => [i.name, i.hasSettings])).toEqual([['blade', true], ['hero', false], ['stones', true]]);
    const wrong = await Promise.all([{ path: 'art/hero.studio.json' }, { path: 'art/none.studio.json' }, {}].map((body) => project.ofProject('POST', '/open', body)));
    expect(wrong.map((r) => [r.status, (r.json as { error: { message: string } }).error.message])).toEqual([[409, 'this one is changed in Thirdlight Studio itself'], [409, 'nothing of Thirdlight Studio lies there'], [400, expect.stringContaining('path')]]);
  });

  it('has a rough shape at once: what the open scene shows of it, named and standing as in the finished file', async () => {
    const { recipe } = await project.open('blade');
    // Studio stands it on the ground to be looked at; its own file has it half a metre down from the grip.
    expect(await shape('blade', by(recipe, { length: 0.4 }), ['scene-main'])).toEqual({ status: 200, nodes: [{ name: 'blade_LOD0', mesh: 0, translation: [0, -0.5, 0] }] });
    expect(await shape('blade', by(recipe, { length: 0.4 }))).toEqual({ status: 200, nodes: [{ name: 'blade_LOD0', mesh: 0, translation: [0, -0.5, 0] }] });

    // Of a pack the pieces that are placed there, as far as the changed one has them.
    const stones = (await project.open('stones')).recipe;
    const place = (piece?: string) => project.command('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Stone', model: { asset: { assetId: 'stones' }, ...(piece !== undefined ? { piece } : {}) } });
    expect((await shape('stones', stones, ['scene-main'])).status).toBe(204);
    await place('stone_02');
    await place('stone_03');
    expect((await shape('stones', by(stones, { count: 4 }), ['scene-main'])).nodes).toEqual([{ name: 'stone_02_LOD0', mesh: 0 }, { name: 'stone_03_LOD0', mesh: 1 }]);
    expect((await shape('stones', by(stones, { count: 2 }), ['scene-main'])).nodes).toEqual([{ name: 'stone_02_LOD0', mesh: 0 }]);
    expect((await shape('stones', stones, ['another-scene'])).status).toBe(204);
    // By itself: as Studio lays it out.
    expect((await shape('stones', stones)).nodes).toEqual([{ name: 'draft_LOD0', mesh: 0 }]);
    // An object that shows the whole file shows every piece.
    await place();
    expect((await shape('stones', by(stones, { count: 4 }), ['scene-main'])).nodes).toHaveLength(4);

    // Only of what lies there: its files are named after it.
    expect((await shape('blade', { ...recipe, name: 'sword' })).status).toBe(409);
    expect((await shape('blade', stones)).status).toBe(409);
    expect((await shape('blade', { ...recipe, settings: { length: 'long' } } as unknown as StudioRecipe)).status).toBe(400);
  });

  it('is made to be looked at once, however often it is asked for, and read by its digest', async () => {
    const { recipe } = await project.open('blade');
    const short = by(recipe, { length: 0.4 });
    studio.recipes.warnings = ['Triangles over the budget'];
    const [made, same] = await Promise.all([project.make('blade', short), project.make('blade', short)]);
    const file = studio.recipes.filesOf(short as unknown as StandInRecipe)['blade.glb']!;
    expect(made).toEqual({ files: [{ name: 'blade.glb', sha256: sha256(file), bytes: file.length }], triangles: { '': 2 }, warnings: ['Triangles over the budget'] });
    expect([same, asked('POST /assets/export')]).toEqual([made, 1]);
    const got = await fetch(`${tb.authUrl}/api/v1/projects/${PID}/studio/files/${sha256(file)}`, { headers: { authorization: `Bearer ${tb.adminToken}` } });
    expect(sha256(new Uint8Array(await got.arrayBuffer()))).toBe(sha256(file));
    const stones = (await project.open('stones')).recipe;
    expect((await project.make('stones', by(stones, { count: 2 }))).triangles).toEqual({ stone_01: 2, stone_02: 2 });

    // One that arrives broken is said, not kept: the next time it is asked for again.
    studio.recipes.cutOff = true;
    const broken = await project.ofProject('POST', '/make', { path: 'art/blade.studio.json', recipe: by(recipe, { length: 0.6 }) });
    expect([broken.status, (broken.json as { error: { code: string } }).error.code]).toEqual([503, 'studio_damaged']);
    studio.recipes.cutOff = false;
    expect((await project.make('blade', by(recipe, { length: 0.6 }))).files).toHaveLength(1);
    // Nothing of all this touched the project or what is saved.
    expect([project.assets()['blade'], asked('PUT /assets/recipes')]).toEqual([[1, sha256(studio.recipes.filesOf(BLADE)['blade.glb']!)], 0]);
  });

  it('says that there is nothing to undo when the changed recipe makes the same files', async () => {
    const [before, { revision }] = [project.assets(), project.read()];
    const stones = (await project.open('stones')).recipe;
    const report = await project.change('stones', { recipe: { ...stones, seed: 10 }, version: null });
    expect(report).toMatchObject({ updated: [{ path: 'art/stones.studio.json', assetIds: [] }], undo: false, revision });
    expect([project.assets(), project.read().revision, receipt('stones')]).toEqual([before, revision, expect.objectContaining({ recipe: { ...stones, seed: 10 } })]);
  });

  it('comes into the project in one step, saved in Studio, and one undo takes it out again', async () => {
    const [before, had] = [project.assets(), project.digestAt('art/blade.studio.json')];
    const { recipe, saved } = await project.open('blade');
    const short = { ...by(recipe, { length: 2 }), materials: { steel: { material: 'steel', colour: '#334455' } } };
    const report = await project.change('blade', { recipe: short, version: saved!.version });
    expect(report).toMatchObject({ updated: [{ path: 'art/blade.studio.json', assetIds: ['blade'], notes: [] }], refused: [], confirm: [], revision: project.read().revision });
    expect([report.undo, report.sharedWith]).toEqual([true, undefined]);
    const file = sha256(studio.recipes.filesOf(short as unknown as StandInRecipe)['blade.glb']!);
    expect(project.assets()).toEqual({ ...before, blade: [2, file] });
    expect(studio.recipes.saved.get('blade')).toHaveLength(3);
    // The receipt is Studio's connector's: what it was made from, each number as Studio wrote it.
    const text = readFileSync(project.file('art/blade.studio.json'), 'utf8');
    expect(text).toContain('"length": 2.0');
    expect(receipt('blade')).toEqual({ format: 'studio-receipt/1', delivered: expect.any(String), kind: 'asset', name: 'blade', saved_as: 'blade@3', made_with: expect.stringMatching(/^[0-9a-f]{64}$/), recipe: short, graphs: { steel: 2 }, engine: 'stand-in/1', files: [{ name: 'blade.glb', sha256: file, bytes: expect.any(Number) }] });
    expect(await project.open('blade')).toMatchObject({ saved: { version: 3 }, recipe: { settings: { length: 2 } } });

    await project.command('undo');
    expect([project.assets(), project.digestAt('art/blade.studio.json')]).toEqual([before, had]);
    await project.call('POST', `projects/${PID}/content/files/check`, {});
    expect(project.assets()).toEqual(before);
    await project.command('redo');
    expect([project.assets()['blade'], readFileSync(project.file('art/blade.studio.json'), 'utf8')]).toEqual([[2, file], text]);
  });

  it('is for every game or for this one, which is asked when another uses it', async () => {
    studio.others.set('station', { folder: '/games/station', opens: ['blade', 'lamp'] });
    studio.others.set('island', { folder: '/games/island', opens: ['lamp'] });
    const before = project.assets();
    const { recipe, saved } = await project.open('blade');
    const change = { recipe: by(recipe, { length: 0.5 }), version: saved!.version };
    expect(await project.change('blade', change)).toMatchObject({ updated: [], refused: [], confirm: [], sharedWith: ['station'] });
    expect([project.assets(), studio.recipes.saved.get('blade')!.length, asked('POST /assets/export')]).toEqual([before, 2, 0]);

    // For this game alone: Studio's stays as it is, and this one goes by its receipt from now on.
    expect(await project.change('blade', { ...change, keep: 'game' })).toMatchObject({ updated: [{ assetIds: ['blade'] }] });
    expect([studio.recipes.saved.get('blade')!.length, receipt('blade')['saved_as']]).toEqual([2, undefined]);
    const own = await project.open('blade');
    expect([own.saved, own.recipe.settings['length']]).toEqual([null, 0.5]);
    expect(await project.change('blade', { recipe: by(own.recipe, { length: 0.6 }), version: null })).toMatchObject({ updated: [{ assetIds: ['blade'] }] });
    await project.command('undo');
    await project.command('undo');

    expect(await project.change('blade', { ...change, keep: 'studio' })).toMatchObject({ updated: [{ assetIds: ['blade'] }] });
    expect([studio.recipes.saved.get('blade')!.length, receipt('blade')['saved_as']]).toEqual([3, 'blade@3']);
  });

  it('asks before what is placed would vanish, and never goes over what somebody else saved', async () => {
    await project.command('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Boulder', model: { asset: { assetId: 'stones' }, piece: 'stone_03' } });
    const before = project.assets();
    const stones = await project.open('stones');
    const fewer = { recipe: by(stones.recipe, { count: 2 }), version: null };
    const r = await project.change('stones', fewer);
    expect([r.updated, r.confirm]).toEqual([[], [{ path: 'art/stones.studio.json', lines: [expect.stringMatching(/The new version no longer has .*stone_03/)] }]]);
    expect(project.assets()).toEqual(before);
    expect(await project.change('stones', { ...fewer, anyway: true })).toMatchObject({ updated: [{ assetIds: ['stones'] }], confirm: [] });
    // What was looked at is what comes in: it was made once.
    expect(asked('POST /assets/export')).toBe(1);

    const blade = await project.open('blade');
    studio.recipes.saved.get('blade')!.push(BLADE);
    const late = await project.ofProject('POST', '/change', { path: 'art/blade.studio.json', recipe: by(blade.recipe, { length: 0.5 }), version: blade.saved!.version });
    expect([late.status, (late.json as { error: { message: string } }).error.message]).toEqual([409, expect.stringContaining('blade is at version 3 by now')]);
    expect(project.assets()['blade']).toEqual(before['blade']);
    const odd = await Promise.all([{ version: 'x' }, { version: 3, keep: 'mine' }].map((body) => project.ofProject('POST', '/change', { path: 'art/blade.studio.json', recipe: blade.recipe, ...body })));
    expect(odd.map((x) => x.status)).toEqual([400, 400]);
  });

  it('stays as it is when Studio is away, and the project goes on', async () => {
    const before = project.assets();
    const { recipe, saved } = await project.open('blade');
    await studio.stop();
    const path = 'art/blade.studio.json';
    const answers = await Promise.all([['/open', {}], ['/make', { recipe }], ['/shape', { recipe }], ['/change', { recipe, version: saved!.version }]].map(([what, body]) => project.ofProject('POST', what as string, { path, ...(body as object) })));
    expect(answers.map((r) => [r.status, (r.json as { error: { code: string } }).error.code])).toEqual(Array(4).fill([503, 'studio_unavailable']));
    expect(project.assets()).toEqual(before);
    await project.command('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Blade', model: { asset: { assetId: 'blade' } } });
    await studio.start();
    expect(await project.open('blade')).toMatchObject({ saved });
  });
});
