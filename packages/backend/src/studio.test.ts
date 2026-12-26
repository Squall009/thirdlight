/**
 * What Thirdlight Studio delivered into a project, kept up to date, at the
 * HTTP boundary: a real backend over a project in a temporary folder, and a
 * stand-in for Studio that answers as Studio does. The project works the same
 * when there is none, and when it stops answering half way.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StudioAsset, StudioView } from '@thirdlight/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { checker, packGlb, quadGlb } from './glb-fixtures';
import { sha256, startStudioStandIn, type StudioStandIn } from './studio-stand-in';
import { STUDIO_TEST_PROJECT as PID, studioProject, type StudioProject } from './studio-test-project';
import { api, establish, mkSessionId, startBackend, upgrade, type BackendTestOptions, type TestBackend } from './test-helpers';

const paint = (n: number): Uint8Array => checker(64, [n, 90, 40], [20, n, 200]);
const states = (v: StudioView | null): Record<string, string> => Object.fromEntries((v?.items ?? []).map((i) => [i.name, i.state]));
const item = (v: StudioView | null, name: string): StudioAsset => v!.items.find((i) => i.name === name)!;

describe('what Thirdlight Studio delivered', () => {
  let studio: StudioStandIn;
  let tb: TestBackend;
  let project: StudioProject;
  const start = async (opts: BackendTestOptions = {}): Promise<void> => {
    tb = await startBackend(opts);
    project = studioProject(tb);
  };

  beforeEach(async () => {
    studio = await startStudioStandIn();
  });
  afterEach(async () => {
    await tb.teardown();
    await studio.stop();
  });

  it('is of no concern to a server without one', async () => {
    await start();
    project.deliver('crate', { 'crate.glb': quadGlb({}, 'crate') });
    await project.command('importAssets', { folder: 'art' });
    expect((await project.call('GET', 'studio')).json).toEqual({ ok: true, studio: { url: null, fixed: false } });
    expect((await project.call('POST', `projects/${PID}/content/files/check`, {})).status).toBe(200);
    expect(await project.view()).toBeNull();
    expect((await project.ofProject('POST', '/look', { wait: 5 })).json).toEqual({ ok: true, studio: null });
    const r = await project.ofProject('POST', '/update', { paths: ['art/crate.studio.json'] });
    expect([r.status, (r.json as { error: { code: string } }).error.code]).toEqual([503, 'studio_unavailable']);
    expect(studio.asked).toEqual([]);
  });

  it('is known by its receipts, and what is out of date is told', async () => {
    await start({ studioUrl: studio.url });
    const crate = quadGlb({}, 'crate');
    // Nothing in the project is Studio's: it is not asked.
    expect(await project.look()).toMatchObject({ url: studio.url, state: 'ready', items: [] });
    expect(studio.asked).toEqual([]);

    project.deliver('crate', { 'crate.glb': crate });
    project.deliver('barrel', { 'barrel.glb': quadGlb({}, 'barrel') });
    await project.command('importAssets', { folder: 'art' });
    studio.makes.set('art/crate.studio.json', { files: { 'crate.glb': quadGlb({}, 'crate-2') }, why: ['The recipe was changed: its width'] });
    studio.comparing = 1;
    const v = await project.look();
    expect(states(v)).toEqual({ crate: 'changed', barrel: 'same' });
    expect(item(v, 'crate')).toMatchObject({ path: 'art/crate.studio.json', why: ['The recipe was changed: its width'], left: false, edited: [], assetIds: ['crate'], files: [{ name: 'crate.glb', path: 'art/crate.glb', before: { sha256: sha256(crate) }, after: { sha256: sha256(quadGlb({}, 'crate-2')) } }] });
    // Studio got the receipt word for word (it compares numbers as they are written), from a program and not from a page.
    expect(studio.reports[0]).toContain('"recipe": {"kind": "crate", "scale": 1.0}');
    expect(studio.headers.origin).toBeUndefined();

    // The new file can be looked at before it is taken, no other.
    const after = item(v, 'crate').files[0]!.after!.sha256;
    const got = await fetch(`${tb.authUrl}/api/v1/projects/${PID}/studio/files/${after}`, { headers: { authorization: `Bearer ${tb.adminToken}` } });
    expect([got.status, sha256(new Uint8Array(await got.arrayBuffer()))]).toEqual([200, after]);
    expect((await project.ofProject('GET', `/files/${sha256(crate)}`)).status).toBe(404);

    // The project's editors are told; coming back to the editor's window looks again only after a while.
    const s = await establish(tb, mkSessionId());
    const ws = await upgrade(tb, s.sessionId, s.wsToken);
    await project.ofProject('POST', '/leave', { paths: ['art/crate.studio.json'], leave: true });
    await ws.waitFor((m) => (m as { type?: string }).type === 'studio.changed');
    expect(item(await project.view(), 'crate').left).toBe(true);
    const asked = studio.asked.length;
    await project.call('POST', `projects/${PID}/content/files/check`, {});
    expect(studio.asked.length).toBe(asked);
    ws.close();
  });

  it('comes up to date in one step, everything that uses it as it was, and one undo takes all of it back', async () => {
    await start({ studioUrl: studio.url });
    const old = packGlb(['small', 'big'], { base: paint(1) });
    const next = packGlb(['small', 'big', 'flat'], { base: paint(2) });
    project.deliver('rocks', { 'rocks.glb': old });
    project.deliver('crate', { 'crate.glb': quadGlb({}, 'crate') });
    await project.command('importAssets', { folder: 'art' });
    await project.command('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Boulder', model: { asset: { assetId: 'rocks' }, piece: 'big' } });
    const before = project.assets();
    const receipts = ['rocks', 'crate'].map((n) => project.digestAt(`art/${n}.studio.json`));

    studio.makes.set('art/rocks.studio.json', { files: { 'rocks.glb': next, 'rocks_mask.png': paint(7) }, about: '{"kind": "asset", "name": "rocks", "made_with": "new", "recipe": {"kind": "rocks", "wet": 2.50, "count": 3}, "style": {}, "files": [], "delivered": "never"}' });
    studio.makes.set('art/crate.studio.json', { files: { 'crate.glb': quadGlb({}, 'crate-2') } });
    await project.look();
    const report = await project.update(['rocks', 'crate']);
    expect(report).toMatchObject({ refused: [], confirm: [], updated: [{ path: 'art/rocks.studio.json', assetIds: ['rocks'], notes: [] }, { path: 'art/crate.studio.json', assetIds: ['crate'], notes: [] }], revision: project.read().revision });

    // The same assets, at their next versions; the picture in the pack's file too; the file that is new with it came in.
    const after = project.assets();
    expect(after).toMatchObject({ rocks: [2, sha256(next)], crate: [2, sha256(quadGlb({}, 'crate-2'))], rocks_mask: [1, sha256(paint(7))] });
    const picture = Object.keys(before).find((id) => before[id]![1] === sha256(paint(1)))!;
    expect(after[picture]).toEqual([2, sha256(paint(2))]);
    // The receipt says what Studio says of the new files, each number as Studio wrote it.
    const receipt = readFileSync(project.file('art/rocks.studio.json'), 'utf8');
    expect(receipt).toContain('"wet": 2.50');
    expect(JSON.parse(receipt)).toEqual({ format: 'studio-receipt/1', delivered: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+0000$/), kind: 'asset', name: 'rocks', made_with: 'new', recipe: { kind: 'rocks', wet: 2.5, count: 3 }, files: [{ name: 'rocks.glb', bytes: next.length, sha256: sha256(next) }, { name: 'rocks_mask.png', bytes: paint(7).length, sha256: sha256(paint(7)) }] });
    expect(states(await project.look())).toEqual({ rocks: 'same', crate: 'same' });

    await project.command('undo');
    expect(project.assets()).toEqual(before);
    expect(['rocks', 'crate'].map((n) => project.digestAt(`art/${n}.studio.json`))).toEqual(receipts);
    expect(project.digestAt('art/rocks_mask.png')).toBeNull();
    // It lasts: a file check brings nothing back, and Studio says once more what is newer.
    await project.call('POST', `projects/${PID}/content/files/check`, {});
    expect(project.assets()).toEqual(before);
    expect(states(await project.look())).toEqual({ rocks: 'changed', crate: 'changed' });

    await project.command('redo');
    expect(project.assets()).toEqual(after);
    expect(readFileSync(project.file('art/rocks.studio.json'), 'utf8')).toBe(receipt);
    expect(states(await project.look())).toEqual({ rocks: 'same', crate: 'same' });
  });

  it('takes in a model that is new with it as the one beside it was taken in', async () => {
    await start({ studioUrl: studio.url });
    project.deliver('crate', { 'crate.glb': packGlb(['crate'], { base: paint(1) }) });
    await project.command('importAssets', { folder: 'art', extractTextures: false });
    expect(Object.keys(project.assets())).toEqual(['crate']);
    studio.makes.set('art/crate.studio.json', { files: { 'crate.glb': packGlb(['crate'], { base: paint(2) }), 'crate_b.glb': packGlb(['crate'], { base: paint(3) }) } });
    await project.look();
    expect(await project.update(['crate'], [])).toMatchObject({ refused: [], updated: [{ assetIds: ['crate'], notes: [] }] });
    // Its pictures stay in its file: no texture assets of their own.
    expect(Object.keys(project.assets()).sort()).toEqual(['crate', 'crate_b']);
    await project.command('undo');
    expect(Object.keys(project.assets())).toEqual(['crate']);
    expect(project.digestAt('art/crate_b.glb')).toBeNull();
  });

  it('asks before something would stop working or somebody\'s change would go', async () => {
    await start({ studioUrl: studio.url });
    project.deliver('rocks', { 'rocks.glb': packGlb(['small', 'big']) });
    project.deliver('crate', { 'crate.glb': quadGlb({}, 'crate') });
    project.put('art/crate.glb', quadGlb({}, 'crate-by-hand'));
    await project.command('importAssets', { folder: 'art' });
    await project.command('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Boulder', model: { asset: { assetId: 'rocks' }, piece: 'big' } });
    const before = project.assets();
    studio.makes.set('art/rocks.studio.json', { files: { 'rocks.glb': packGlb(['small']) } });
    studio.makes.set('art/crate.studio.json', { files: { 'crate.glb': quadGlb({}, 'crate-2') } });
    await project.look();
    const asked = await project.update(['rocks', 'crate']);
    expect(asked).toMatchObject({ updated: [], refused: [] });
    expect(asked.confirm).toEqual([
      { path: 'art/rocks.studio.json', lines: ['The new version no longer has the piece "big", which "Boulder" in scene "scene-main" uses.'] },
      { path: 'art/crate.studio.json', lines: [expect.stringMatching(/^crate\.glb was changed in this project/)] },
    ]);
    // Nothing is written, and Studio was told of nothing.
    expect(project.assets()).toEqual(before);
    expect(studio.asked.some((a) => /decide|order/.test(a))).toBe(false);

    const files = studio.asked.filter((a) => a.includes('/files/')).length;
    expect((await project.update(['rocks', 'crate'], ['rocks', 'crate'])).updated.map((u) => u.path)).toEqual(['art/rocks.studio.json', 'art/crate.studio.json']);
    expect(project.assets()).toEqual({ rocks: [2, sha256(packGlb(['small']))], crate: [2, sha256(quadGlb({}, 'crate-2'))] });
    // They were fetched once.
    expect(studio.asked.filter((a) => a.includes('/files/')).length).toBe(files);
  });

  it('stays as it was when the engine cannot take the new file, and Studio is told why', async () => {
    await start({ studioUrl: studio.url });
    project.deliver('crate', { 'crate.glb': quadGlb({}, 'crate') });
    project.deliver('barrel', { 'barrel.glb': quadGlb({}, 'barrel') });
    await project.command('importAssets', { folder: 'art' });
    const before = project.assets();
    const receipt = project.digestAt('art/crate.studio.json');
    studio.makes.set('art/crate.studio.json', { files: { 'crate.glb': new TextEncoder().encode('no model at all'), 'crate_notes.json': new TextEncoder().encode('{}') } });
    studio.makes.set('art/barrel.studio.json', { files: { 'barrel.glb': quadGlb({}, 'barrel-2') } });
    await project.look();
    const report = await project.update(['crate', 'barrel']);
    expect(report).toMatchObject({ updated: [{ path: 'art/barrel.studio.json' }], refused: [{ path: 'art/crate.studio.json', why: expect.any(String) }] });
    expect(project.assets()).toEqual({ ...before, barrel: [2, sha256(quadGlb({}, 'barrel-2'))] });
    expect([project.digestAt('art/crate.studio.json'), project.digestAt('art/crate_notes.json')]).toEqual([receipt, null]);
    await vi.waitFor(() => expect(studio.refusals.get('art/crate.studio.json')).toContain(report.refused[0]!.why));

    // A file saved since the look is somebody's work: it is not written over unasked.
    studio.makes.set('art/crate.studio.json', { files: { 'crate.glb': quadGlb({}, 'crate-3') } });
    studio.onApproved = () => project.put('art/crate.glb', quadGlb({}, 'crate-by-hand'));
    expect((await project.update(['crate'])).refused).toEqual([{ path: 'art/crate.studio.json', why: expect.stringContaining('was changed since it was looked at') }]);
    expect(project.digestAt('art/crate.glb')).toBe(sha256(quadGlb({}, 'crate-by-hand')));
  });

  it('is fetched again when Studio kept it no longer, and taken when Studio\'s own connector was quicker', async () => {
    await start({ studioUrl: studio.url });
    project.deliver('crate', { 'crate.glb': quadGlb({}, 'crate') });
    await project.command('importAssets', { folder: 'art' });
    const [before, receipt] = [project.assets(), project.digestAt('art/crate.studio.json')];
    const next = quadGlb({}, 'crate-2');
    studio.makes.set('art/crate.studio.json', { files: { 'crate.glb': next } });
    studio.lost.add(sha256(next));
    await project.look();
    // Its connector watches the same game: the approval has it write the files itself.
    studio.onApproved = () => project.deliver('crate', { 'crate.glb': next }, '"kind": "asset", "made_with": "new", "recipe": {"kind": "crate", "scale": 2.0}');
    expect(await project.update(['crate'])).toMatchObject({ refused: [], updated: [{ assetIds: ['crate'] }] });
    expect(project.assets()).toEqual({ crate: [2, sha256(next)] });
    expect(readFileSync(project.file('art/crate.studio.json'), 'utf8')).toContain('"scale": 2.0');
    await project.command('undo');
    expect([project.assets(), project.digestAt('art/crate.studio.json')]).toEqual([before, receipt]);
  });

  it('is as it was when Studio stops answering, and the project goes on', async () => {
    await start({ studioUrl: studio.url });
    project.deliver('crate', { 'crate.glb': quadGlb({}, 'crate') });
    await project.command('importAssets', { folder: 'art' });
    const before = project.assets();
    studio.makes.set('art/crate.studio.json', { files: { 'crate.glb': quadGlb({}, 'crate-2') } });
    await project.look();
    await studio.stop();
    const refused = await project.ofProject('POST', '/update', { paths: ['art/crate.studio.json'] });
    expect([refused.status, (refused.json as { error: { message: string } }).error.message]).toEqual([503, expect.stringContaining('nothing is running there')]);
    const v = await project.look();
    expect([v.state, v.message, v.updating, states(v)]).toEqual(['unavailable', expect.stringContaining('nothing is running there'), [], { crate: 'changed' }]);
    expect(project.assets()).toEqual(before);
    await project.command('createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Crate', model: { asset: { assetId: 'crate' } } });
    await studio.start();
    expect((await project.update(['crate'])).updated).toHaveLength(1);
  });

  it('is asked of the Studio whose address is set in the editor, kept for the next start', async () => {
    await start();
    project.deliver('crate', { 'crate.glb': quadGlb({}, 'crate') });
    await project.command('importAssets', { folder: 'art' });
    const set = (url: string | null) => project.call('PUT', 'studio', { url });
    // Copied from the browser's address bar, a page of Studio is Studio.
    expect((await set(`${studio.url}/#/assets/crate`)).json).toEqual({ ok: true, studio: { url: studio.url, fixed: false, problem: null } });
    expect(states(await project.look())).toEqual({ crate: 'same' });
    // Something else listens there.
    expect((await set(tb.prevUrl)).status).toBe(503);
    expect((await set('not an address')).status).toBe(409);
    expect((await project.call('GET', 'studio')).json).toEqual({ ok: true, studio: { url: studio.url, fixed: false } });
    // It is the owner's to set: a project's own token reads what concerns the project, no more.
    expect((await api(`${tb.authUrl}/api/v1/studio`, { method: 'PUT', body: { url: null }, token: tb.authToken, origin: null })).status).toBe(401);

    await tb.backend.close();
    const again = await startBackend({ dataRoot: join(tb.root, 'data') });
    try {
      const r = await api(`${again.authUrl}/api/v1/studio`, { method: 'GET', token: again.adminToken, origin: null });
      expect(r.json).toEqual({ ok: true, studio: { url: studio.url, fixed: false } });
      const off = await api(`${again.authUrl}/api/v1/studio`, { method: 'PUT', body: { url: null }, token: again.adminToken, origin: null });
      expect(off.json).toEqual({ ok: true, studio: { url: null, fixed: false, problem: null } });
    } finally {
      await again.teardown();
    }
  });
});
