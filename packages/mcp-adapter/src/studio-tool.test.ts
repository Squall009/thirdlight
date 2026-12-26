/**
 * `tl_studio` over a real backend and a stand-in for Thirdlight Studio: an
 * agent sees what is out of date and why, brings it up to date, is asked
 * before somebody's own change goes, makes an asset by other settings, finds
 * what else is saved there and brings it in, and is told plainly when no
 * Studio is set up or it does not answer.
 */
import type { StudioProject, StudioStandIn } from '@thirdlight/backend/testing';
import { STUDIO_TEST_PROJECT, createTestBackend, quadGlb, startStudioStandIn, studioProject } from '@thirdlight/backend/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BackendClient } from './backend-client';
import { LISTED_MAX } from './short-lists';
import { handleToolCall } from './tools';

const TOKEN = 'mcp-studio-token';

describe('tl_studio', () => {
  let studio: StudioStandIn;
  let teardown: () => Promise<void>;
  let project: StudioProject;
  let call: (args?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  /** One undo, as an agent sends it: with no arguments of its own. */
  let undo: (expectedRevision: number) => Promise<boolean>;

  const start = async (studioUrl?: string): Promise<void> => {
    const tb = await createTestBackend({ authoringOrigin: 'http://127.0.0.1:8501', previewOrigin: 'http://127.0.0.1:8502', authoringOrigins: ['http://127.0.0.1:8501'], tokens: [{ token: TOKEN, scope: 'admin' }], ...(studioUrl !== undefined ? { studioUrl } : {}) });
    ({ teardown } = tb);
    const authUrl = `http://127.0.0.1:${tb.backend.portAuthoring}`;
    tb.backend._test.service.createProject(STUDIO_TEST_PROJECT, 'Demo');
    project = studioProject({ root: tb.root, authUrl, adminToken: TOKEN, backend: tb.backend });
    const ctx = { client: new BackendClient({ authoringOrigin: authUrl, token: TOKEN }), projectId: STUDIO_TEST_PROJECT, clientId: 'mcp-studio' };
    call = async (args = {}) => {
      const r = await handleToolCall(ctx, 'tl_studio', args);
      return JSON.parse((r.content[0] as { text: string }).text) as Record<string, unknown>;
    };
    undo = async (expectedRevision) => (await handleToolCall(ctx, 'tl_command', { op: 'undo', expectedRevision })).isError !== true;
  };
  const deliver = async (...names: string[]): Promise<void> => {
    for (const n of names) project.deliver(n, { [`${n}.glb`]: quadGlb({}, n) });
    await project.command('importAssets', { folder: 'art' });
  };
  const outOfDate = (...names: string[]): void => {
    for (const n of names) studio.makes.set(`art/${n}.studio.json`, { files: { [`${n}.glb`]: quadGlb({}, `${n}-2`) }, why: ['The recipe was changed: Width 1 m to 2 m'] });
  };

  beforeEach(async () => {
    studio = await startStudioStandIn();
  });
  afterEach(async () => {
    await teardown();
    await studio.stop();
  });

  it('says what is out of date and why, and brings it up to date', async () => {
    await start(studio.url);
    await deliver('crate', 'barrel', 'fir');
    const before = project.digestAt('art/crate.glb');
    outOfDate('crate', 'fir');
    studio.comparing = 1;
    const seen = await call();
    expect(seen).toMatchObject({ ok: true, state: 'ready', fromStudio: 3, counts: { out_of_date: 2, up_to_date: 1 } });
    expect(seen['assets']).toEqual([
      { name: 'crate', assetIds: ['crate'], receipt: 'art/crate.studio.json', sort: 'crate', standing: 'out_of_date', why: ['The recipe was changed: Width 1 m to 2 m'], files: ['crate.glb'], bytes: { now: quadGlb({}, 'crate').length, then: quadGlb({}, 'crate-2').length } },
      expect.objectContaining({ name: 'fir', standing: 'out_of_date' }),
    ]);
    // One by its asset, whatever it is like.
    expect((await call({ assets: ['barrel'] }))['assets']).toEqual([expect.objectContaining({ name: 'barrel', standing: 'up_to_date' })]);

    expect(await call({ action: 'keep', assets: ['fir'] })).toMatchObject({ counts: { out_of_date: 1, kept: 1, up_to_date: 1 }, assets: [{ name: 'fir', standing: 'kept' }] });
    const done = await call({ action: 'update' });
    expect(done).toMatchObject({ ok: true, updated: [{ name: 'crate', assetIds: ['crate'] }], nextExpectedRevision: project.read().revision, note: 'One undo takes all of it back.' });
    expect(project.assets()).toMatchObject({ crate: [2, project.digestAt('art/crate.glb')], fir: [1, project.digestAt('art/fir.glb')] });
    expect(await call({ action: 'update' })).toEqual({ ok: true, updated: [], note: 'Nothing from Studio is out of date.' });
    expect(await call({ action: 'offer', assets: ['art/fir.studio.json'] })).toMatchObject({ assets: [{ name: 'fir', standing: 'out_of_date' }] });
    expect(await undo(project.read().revision)).toBe(true);
    expect(project.digestAt('art/crate.glb')).toBe(before);
  });

  it("asks before somebody's own change goes, and takes the yes", async () => {
    await start(studio.url);
    await deliver('crate');
    outOfDate('crate');
    project.put('art/crate.glb', quadGlb({}, 'by-hand'));
    const asked = await call({ action: 'update', assets: ['crate'] });
    expect(asked).toMatchObject({ updated: [], confirm: [{ name: 'crate', wouldHappen: [expect.stringContaining('crate.glb')] }], note: expect.stringContaining('Nothing was changed yet') });
    expect(await call({ action: 'update', assets: ['crate'], anyway: ['crate'] })).toMatchObject({ updated: [{ name: 'crate' }] });
  });

  /** A blade as Studio delivered it, by a recipe that is saved there. */
  const BLADE = { name: 'blade', kind: 'blade', seed: 4, settings: { length: 1, edge: 0 }, materials: { steel: { material: 'steel', colour: null } } };
  const deliverBlade = async (): Promise<void> => {
    await start(studio.url);
    studio.recipes.saved.set('blade', [BLADE]);
    project.deliver('blade', studio.recipes.filesOf(BLADE), `"kind": "asset", "saved_as": "blade@1", "recipe": ${JSON.stringify(BLADE)}`);
    await project.command('importAssets', { folder: 'art' });
  };

  it('says what an asset is made by, and makes it by other settings', async () => {
    await deliverBlade();
    expect(await call({ action: 'settings', assets: ['blade'] })).toMatchObject({
      ok: true, name: 'blade', sort: 'Blade', savedInStudio: { name: 'blade', version: 1 }, seed: 4,
      settings: { length: { label: 'Length', value: 1, min: 0.2, max: 2, step: 0.05, unit: 'm' }, edge: { value: 'Straight', choices: ['Straight', 'Curved'] } },
      colours: { steel: null }, presets: { dagger: 'Dagger' },
    });
    const before = project.digestAt('art/blade.glb');
    const done = await call({ action: 'change', assets: ['blade'], preset: 'dagger', settings: { edge: 'curved' }, colours: { steel: '#FF8800' } });
    expect(done).toMatchObject({ ok: true, updated: [{ name: 'blade', assetIds: ['blade'] }], nextExpectedRevision: project.read().revision, note: expect.stringMatching(/one undo takes it back here\. Studio keeps the new settings/) });
    expect(studio.recipes.saved.get('blade')).toEqual([BLADE, { ...BLADE, settings: { length: 0.3, edge: 1 }, materials: { steel: { material: 'steel', colour: '#ff8800' } } }]);
    expect(project.digestAt('art/blade.glb')).not.toBe(before);
    expect(await call({ action: 'change', assets: ['blade'], settings: { length: 0.3 } })).toEqual({ ok: true, updated: [], note: expect.stringContaining('has these settings already') });
    expect(await undo(project.read().revision)).toBe(true);
    expect(project.digestAt('art/blade.glb')).toBe(before);
  });

  it('offers no undo when nothing in the project changed', async () => {
    await start(studio.url);
    const stones = { name: 'stones', kind: 'stones', seed: 9, settings: { count: 3 }, materials: { stone: { material: 'granite', colour: null } } };
    project.deliver('stones', studio.recipes.filesOf(stones), `"kind": "asset", "recipe": ${JSON.stringify(stones)}`);
    await project.command('importAssets', { folder: 'art' });
    expect(await call({ action: 'change', assets: ['stones'], seed: 12 })).toMatchObject({ ok: true, updated: [{ name: 'stones', assetIds: [] }], note: expect.stringContaining('an undo would take back something else') });
  });

  it('asks whose a change is when other games use the asset too', async () => {
    await deliverBlade();
    studio.others.set('space_station', { folder: '/games/space_station', opens: ['blade'] });
    const asked = await call({ action: 'change', assets: ['blade'], settings: { length: 0.5 } });
    expect(asked).toMatchObject({ updated: [], otherGames: ['space_station'], note: expect.stringContaining('whose: "every_game"') });
    expect(await call({ action: 'change', assets: ['blade'], settings: { length: 0.5 }, whose: 'this_project' })).toMatchObject({ updated: [{ name: 'blade' }], note: expect.not.stringContaining('Studio keeps') });
    expect(studio.recipes.saved.get('blade')).toEqual([BLADE]);
    expect(await call({ action: 'settings', assets: ['blade'] })).toMatchObject({ savedInStudio: null, settings: { length: { value: 0.5 } } });
  });

  it('says what a setting can be before Studio makes anything', async () => {
    await deliverBlade();
    project.deliver('hero', { 'hero.glb': quadGlb({}, 'hero') }, '"kind": "character", "recipe": {"name": "hero"}');
    await project.command('importAssets', { folder: 'art' });
    const refused = async (a: Record<string, unknown>): Promise<unknown> => ((await call({ action: 'change', assets: ['blade'], ...a }))['error'] as { message: string } | undefined)?.message;
    expect([
      await refused({ settings: { length: 9 } }),
      await refused({ settings: { edge: 'Blunt' } }),
      await refused({ settings: { edge: 2 } }),
      await refused({ settings: { width: 1 } }),
      await refused({ colours: { wood: null } }),
      await refused({ colours: { steel: 'red' } }),
      await refused({ preset: 'sabre' }),
      await refused({ seed: 1.5 }),
      await refused({ whose: 'mine' }),
      await refused({ assets: ['blade', 'hero'] }),
      await refused({ action: 'update', settings: { length: 1 } }),
      await refused({ action: 'settings', assets: ['hero'] }),
    ]).toEqual([
      'length is a number from 0.2 to 2 m',
      'edge is one of: Straight, Curved',
      'edge is one of: Straight, Curved',
      '"width" is no setting of it; it has: length, edge',
      '"wood" is no material of it; it has: steel',
      'a colour is "#rrggbb", or null for the material\'s own',
      'there is no such preset; it has: dagger',
      'seed is a whole number: another one gives another one of the same sort',
      'whose is one of every_game, this_project',
      expect.stringContaining('one asset at a time'),
      'settings goes with action "change"',
      expect.stringContaining('changed in Thirdlight Studio itself'),
    ]);
    expect(studio.asked.filter((x) => x.includes('/assets/export'))).toEqual([]);
  });

  it('lists what is saved in Studio, and brings one of it in', async () => {
    await deliverBlade();
    const pillar = { name: 'old_pillar', kind: 'stones', seed: 2, settings: { count: 1 }, materials: {} };
    studio.recipes.saved.set('old_pillar', [pillar, pillar]);
    studio.recipes.filed.set('old_pillar', 'space_station');
    const all = await call({ action: 'saved' });
    expect(all).toMatchObject({ ok: true, savedInStudio: 2, note: expect.stringContaining('action "add"') });
    expect(all['assets']).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'blade', version: 1, inThisProject: 'art/blade.studio.json' }), expect.objectContaining({ name: 'old_pillar', version: 2, game: 'space_station' })]));
    const names = async (a: Record<string, unknown>): Promise<unknown> => ((await call({ action: 'saved', ...a }))['assets'] as { name: string }[]).map((x) => x.name);
    const { family } = (all['assets'] as { name: string; family: string }[]).find((x) => x.name === 'old_pillar')!;
    expect([await names({ search: 'station pillar' }), await names({ family: family.toUpperCase() }), await names({ search: 'pillar', family }), await names({ search: 'boat' })]).toEqual([['old_pillar'], ['old_pillar'], ['old_pillar'], []]);

    const { sceneId } = (project.read() as unknown as { scenes: { sceneId: string }[] }).scenes[0]!;
    const added = await call({ action: 'add', assets: ['old_pillar'], folder: 'art', place: { sceneId, position: [2, 0, 3] } });
    expect(added).toMatchObject({ ok: true, added: 'old_pillar', receipt: 'art/old_pillar/old_pillar.studio.json', placed: expect.any(String), nextExpectedRevision: project.read().revision, note: expect.stringContaining('One undo takes all of it back') });
    expect(added['assetIds']).not.toEqual([]);
    expect(await call({ action: 'saved', search: 'pillar' })).toMatchObject({ assets: [{ name: 'old_pillar', inThisProject: 'art/old_pillar/old_pillar.studio.json' }] });
    expect(await call({ action: 'add', assets: ['old_pillar'] })).toMatchObject({ ok: false, error: { code: 'studio_refused', message: expect.stringContaining('in this project already') } });
    expect(await undo(project.read().revision)).toBe(true);
    expect((await call({ action: 'saved', search: 'pillar' }))['assets']).toEqual([expect.not.objectContaining({ inThisProject: expect.anything() })]);
  });

  it('says how what is built or strewn with is used, and what is wrong with what it was asked', async () => {
    await start(studio.url);
    project.put('assets/notes.txt', 'the folder is there already');
    const text = (doc: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(doc));
    const grass = { commands: [{ op: 'setDressing', args: { dressing: { dressingFormat: 1, dressingId: 'grass', name: 'Grass', species: [{ model: 'grass', class: 'cover', density: 2 }] } } }] };
    studio.recipes.saved.set('grass', [{ ...BLADE, name: 'grass' }]);
    studio.recipes.delivered.set('grass', { 'grass.glb': quadGlb({}, 'grass'), 'grass_setup.json': text(grass) });
    const added = await call({ action: 'add', assets: ['grass'] });
    expect(added).toMatchObject({ ok: true, dressings: ['grass'], note: expect.stringContaining('voxel.dressing') });
    expect(added).not.toHaveProperty('placed');

    const refused = async (a: Record<string, unknown>): Promise<unknown> => ((await call(a))['error'] as { message: string } | undefined)?.message;
    expect([
      await refused({ action: 'add' }),
      await refused({ action: 'add', assets: ['grass', 'fern'] }),
      await refused({ action: 'add', assets: ['fern'] }),
      await refused({ action: 'add', assets: ['fern'], place: { sceneId: 'main' } }),
      await refused({ action: 'saved', family: 'Boats' }),
      await refused({ action: 'saved', search: 7 }),
      await refused({ search: 'fern' }),
      await refused({ action: 'saved', folder: 'art' }),
    ]).toEqual([
      'action "add" needs assets',
      expect.stringContaining('one asset at a time'),
      expect.stringContaining('fern'),
      'place must be {sceneId, position: [x, y, z]}',
      expect.stringMatching(/^nothing is saved in a family "Boats"; there is: \w/),
      expect.stringContaining('search is a text of words'),
      'search goes with action "saved"',
      'folder goes with action "add"',
    ]);
  });

  it('is plain about a Studio that is not there, and about what is not from it', async () => {
    await start();
    await deliver('crate');
    expect(await call()).toMatchObject({ ok: true, studio: null, note: expect.stringContaining('everything of the engine works without one') });
    for (const action of ['update', 'saved']) expect(await call({ action })).toMatchObject({ ok: false, error: { code: 'studio_unavailable' } });
    await teardown();

    await start(studio.url);
    await deliver('crate');
    outOfDate('crate');
    await call();
    expect(await call({ assets: ['tree'] })).toMatchObject({ ok: false, error: { code: 'not_from_studio' } });
    expect(await call({ action: 'keep' })).toMatchObject({ ok: false, error: { message: 'action "keep" needs assets' } });
    await studio.stop();
    expect(await call({ timeoutMs: 0, action: 'update' })).toMatchObject({ ok: false, error: { code: 'studio_unavailable', message: expect.stringContaining('nothing is running there') } });
    // What was known stays known.
    expect(await call()).toMatchObject({ ok: true, state: 'unavailable', message: expect.stringContaining('nothing is running there'), counts: { out_of_date: 1 } });
    await studio.start();
  });

  it('keeps a long list short', async () => {
    await start(studio.url);
    const many = Array.from({ length: LISTED_MAX + 3 }, (_, i) => `rock_${i}`);
    await deliver(...many);
    outOfDate(...many);
    const seen = await call();
    expect([(seen['assets'] as unknown[]).length, seen['assetsCount'], seen['counts']]).toEqual([LISTED_MAX, many.length, { out_of_date: many.length }]);
  });
});
