/**
 * Own commands: an edit made right after the previous one — before that
 * one's WS `mutation.applied` has been handled (a busy main thread runs input
 * first) — must not go out with a stale revision or args built from a stale
 * state, which the backend refuses with `revision_conflict` (Inspector preset
 * after a field edit; a whole-document edit after another). The client sends
 * its own commands in order, applies each HTTP ack's change at once and
 * rebases over its own revisions only.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SessionClient } from './client';
import { VOXEL_WORLD_OPS } from '@thirdlight/protocol';
import { OwnCommands, mergeDocumentEdit, mergeListEdit, WORLD_REVISION_OPS } from './own-commands';

describe('OwnCommands', () => {
  it('rebases over our own revisions only', () => {
    const o = new OwnCommands();
    o.recordOwnRevision(11);
    o.recordOwnRevision(12);
    expect(o.rebase(10, 12)).toBe(12);
    expect(o.rebase(10, 10)).toBe(10);
    // Revision 13 is someone else's: the backend must decide (conflict).
    expect(o.rebase(10, 13)).toBe(10);
    expect(o.rebase(9, 12)).toBe(9);
  });

  it('runs commands one at a time in the order they were made, also after a failure', async () => {
    const o = new OwnCommands();
    const log: string[] = [];
    let release!: () => void;
    const first = o.enqueue(async () => {
      log.push('a start');
      await new Promise<void>((r) => (release = r));
      log.push('a end');
      throw new Error('a failed');
    });
    const second = o.enqueue(async () => {
      log.push('b');
      return 2;
    });
    await Promise.resolve();
    expect(log).toEqual(['a start']);
    release();
    await expect(first).rejects.toThrow('a failed');
    expect(await second).toBe(2);
    expect(log).toEqual(['a start', 'a end', 'b']);
  });
});

describe('mergeDocumentEdit', () => {
  const base = { screens: { title: 'title-doc' } as Record<string, string>, pause: true, hud: ['hud-main'] };
  it('re-applies only the parts the edit changed onto the current document', () => {
    const next = { ...base, screens: { title: 'title-doc', pause: 'pause-doc' } };
    const current = { ...base, pause: false };
    expect(mergeDocumentEdit(base, next, current)).toEqual({ screens: { title: 'title-doc', pause: 'pause-doc' }, pause: false, hud: ['hud-main'] });
  });
  it('is the edit itself when nothing changed in between, and removes a part the edit removed', () => {
    const next = { ...base, pause: false };
    expect(mergeDocumentEdit(base, next, { ...base })).toBe(next);
    const { hud: _h, ...noHud } = base;
    expect(mergeDocumentEdit(base, noHud as typeof base, { ...base, pause: false })).toEqual({ screens: { title: 'title-doc' }, pause: false });
    expect(mergeDocumentEdit(base, null, base)).toBeNull();
  });
});

/**
 * A backend stand-in at the HTTP boundary (fetch). Its WS events are never
 * delivered, like a page whose main thread has not got to them yet.
 */
function fakeBackend() {
  const state = { revision: 1, shell: null as Record<string, unknown> | null, box: { color: '#ffffff' } as Record<string, unknown>, settings: {} as Record<string, number> };
  const sent: { op: string; expectedRevision: number; args: Record<string, unknown> }[] = [];
  const reply = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchStub = vi.fn(async (_url: string, init: { body?: string }) => {
    await new Promise((r) => setTimeout(r, 1));
    const env = JSON.parse(init.body ?? '{}') as { op: string; requestId?: string; expectedRevision?: number; args: Record<string, unknown> };
    if (env.op === 'queryEntities') return reply(200, { ok: true, revision: state.revision, entities: [crateAt(state.box)], total: 1 });
    if (env.op.startsWith('query')) return reply(200, { ok: true, history: { undoDepth: 0, redoDepth: 0 } });
    sent.push({ op: env.op, expectedRevision: env.expectedRevision ?? -1, args: env.args });
    if (env.expectedRevision !== state.revision) {
      return reply(409, { ok: false, error: { code: 'revision_conflict', expectedRevision: env.expectedRevision, currentRevision: state.revision } });
    }
    let change: Record<string, unknown>;
    if (env.op === 'setShell') {
      change = { type: 'setShell', previous: state.shell, next: env.args['shell'] };
      state.shell = env.args['shell'] as Record<string, unknown> | null;
    } else if (env.op === 'setComponent') {
      const previous = { ...state.box };
      state.box = { ...state.box, ...(env.args['value'] as Record<string, unknown>) };
      change = { type: 'setComponent', id: 'crate', component: 'box', previous, next: { ...state.box }, changedFields: Object.keys(env.args['value'] as object) };
    } else if (env.op === 'setSettings') {
      // As the backend: the keys sent are merged into the settings.
      const previous = { ...state.settings };
      state.settings = { ...state.settings, ...(env.args['settings'] as Record<string, number>) };
      change = { type: 'setSettings', previous, next: { ...state.settings }, changedKeys: Object.keys(env.args['settings'] as object) };
    } else throw new Error(`unexpected op ${env.op}`);
    state.revision += 1;
    return reply(200, { ok: true, op: env.op, requestId: env.requestId, revision: state.revision, duplicated: false, change });
  });
  return { state, sent, fetchStub };
}

const crateAt = (box: Record<string, unknown>): never => ({ id: 'crate', name: 'crate', components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, box: { size: [1, 1, 1], material: box } } }) as never;

function makeClient(onState: (s: { conflict: unknown }) => void = () => undefined): SessionClient {
  const c = new SessionClient(
    { projectId: 'p', authoringOrigin: 'http://authoring.test', previewOrigin: 'http://preview.test', authoringToken: 't' },
    { onState, onSceneChanged: () => undefined, onPlayStarted: () => undefined, onPlayStopped: () => undefined },
    'sess-' + '0'.repeat(32),
  );
  c.projection.hydrate({
    revision: 1,
    entities: [{ id: 'crate', name: 'crate', components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, box: { size: [1, 1, 1], material: { color: '#ffffff' } } } } as never],
  });
  return c;
}

describe('SessionClient — own commands made before the previous result arrived', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('applies the HTTP ack at once and sends the next edit against the acked revision', async () => {
    const be = fakeBackend();
    vi.stubGlobal('fetch', be.fetchStub);
    const c = makeClient();
    // Two edits in a row, both made while the view is at revision 1 (the first result not yet seen).
    const a = c.command('setComponent', { entityId: 'crate', component: 'box', value: { color: '#ff0000' } }, c.projection.revision);
    const b = c.command('setComponent', { entityId: 'crate', component: 'box', value: { roughness: 0.2 } }, c.projection.revision);
    expect(await a).toMatchObject({ ok: true, revision: 2 });
    expect(await b).toMatchObject({ ok: true, revision: 3 });
    expect(be.sent.map((s) => s.expectedRevision)).toEqual([1, 2]);
    // No WS event was delivered: the projection advanced from the acks.
    expect(c.projection.revision).toBe(3);
    expect(be.state.box).toEqual({ color: '#ff0000', roughness: 0.2 });
  });

  it("sends a voxel world's ops (a stroke, a plant override) without the project's revision: the world keeps its own", async () => {
    for (const op of VOXEL_WORLD_OPS) expect(WORLD_REVISION_OPS.has(op), op).toBe(true);
    const be = fakeBackend();
    vi.stubGlobal('fetch', be.fetchStub);
    const c = makeClient();
    // The fake refuses a project revision it does not hold: the editor at revision 1 against a project at 5.
    be.state.revision = 5;
    void c.command('plantsErase', { world: 'yard', plant: 'woods:0:3,4' }, c.projection.revision).catch(() => undefined);
    await vi.waitFor(() => expect(be.sent).toHaveLength(1));
    expect(be.sent[0]).toMatchObject({ op: 'plantsErase', expectedRevision: -1 });
  });

  it('a whole-document edit made on the old document keeps the edit made just before it', async () => {
    const be = fakeBackend();
    vi.stubGlobal('fetch', be.fetchStub);
    const c = makeClient();
    const f0 = { screens: { title: 'title-doc' } as Record<string, string>, pause: true };
    expect(await c.command('setShell', { shell: f0 }, c.projection.revision)).toMatchObject({ ok: true });
    expect(c.getShell()).toEqual(f0);
    // The panel showed f0 for both edits (pause, then a screen), as the Game shell tab does.
    const save = (next: typeof f0) => c.command('setShell', () => ({ shell: mergeDocumentEdit(f0, next, c.getShell() as typeof f0 | null) }), c.projection.revision);
    const pause = save({ ...f0, pause: false });
    const screen = save({ ...f0, screens: { title: 'title-doc', pause: 'pause-doc' } });
    expect(await pause).toMatchObject({ ok: true });
    expect(await screen).toMatchObject({ ok: true });
    expect(be.state.shell).toEqual({ screens: { title: 'title-doc', pause: 'pause-doc' }, pause: false });
  });

  it('an edit refused for someone else\'s revision is sent again once the change feed brought it', async () => {
    const be = fakeBackend();
    vi.stubGlobal('fetch', be.fetchStub);
    const conflicts: unknown[] = [];
    const c = makeClient((st) => { if (st.conflict !== null) conflicts.push(st.conflict); });
    // Someone else (MCP) edited: revision 2 exists, its event arrives a moment after the refusal.
    be.state.revision = 2;
    be.state.box = { color: '#0000ff' };
    const r = c.command('setComponent', { entityId: 'crate', component: 'box', value: { roughness: 0.5 } }, c.projection.revision);
    await vi.waitFor(() => expect(be.sent).toHaveLength(1));
    setTimeout(() => {
      c.projection.applyMutationApplied({ requestId: 'req-mcp', revision: 2, change: { type: 'setComponent', id: 'crate', component: 'box', previous: { color: '#ffffff' }, next: { color: '#0000ff' }, changedFields: ['color'] } as never });
    }, 40);
    expect(await r).toMatchObject({ ok: true, revision: 3 });
    expect(be.sent.map((s) => s.expectedRevision)).toEqual([1, 2]);
    expect(be.state.box).toEqual({ color: '#0000ff', roughness: 0.5 });
    expect(conflicts).toEqual([]);
  });

  it('when the change feed does not come, the state is read again and the edit sent against it', async () => {
    const be = fakeBackend();
    vi.stubGlobal('fetch', be.fetchStub);
    const c = makeClient();
    be.state.revision = 4;
    const r = await c.command('setComponent', { entityId: 'crate', component: 'box', value: { roughness: 0.5 } }, c.projection.revision);
    expect(r).toMatchObject({ ok: true, revision: 5 });
    expect(be.sent.map((s) => s.expectedRevision)).toEqual([1, 4]);
  }, 10_000);

  it('sends a second setting changed before the first one\'s answer arrived on top of it (setSettings carries only its keys)', async () => {
    const be = fakeBackend();
    vi.stubGlobal('fetch', be.fetchStub);
    const c = makeClient();
    // The Quality panel: a number committed with Enter, then a choice picked at once, both while the view is at revision 1.
    const a = c.setSettings({ render_scale: 0.75 }, c.projection.revision);
    const b = c.setSettings({ dynamic_resolution: 1 }, c.projection.revision);
    expect(await a).toMatchObject({ ok: true, revision: 2 });
    expect(await b).toMatchObject({ ok: true, revision: 3 });
    expect(be.sent.map((x) => x.expectedRevision)).toEqual([1, 2]);
    expect(be.state.settings).toEqual({ render_scale: 0.75, dynamic_resolution: 1 });
  });

  it('edits do not wait for an import made before them, and an import whose answer something on the way gave up on is asked for again until it is done', async () => {
    const be = fakeBackend();
    let clock = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const imports: string[] = [];
    let answer: (r: Response) => void = () => undefined;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body?: string }) => {
      const env = JSON.parse(init.body ?? '{}') as { op: string; requestId: string };
      if (env.op !== 'importAssets') return be.fetchStub(url, init);
      imports.push(env.requestId);
      if (imports.length === 4) return new Promise<Response>((r) => (answer = r));
      clock += 60_000;
      throw new TypeError('the connection was closed');
    }));
    const c = makeClient();
    const imported = c.command('importAssets', { folder: 'assets/pile' }, c.projection.revision);
    const edit = c.command('setComponent', { entityId: 'crate', component: 'box', value: { roughness: 0.2 } }, c.projection.revision);
    expect(await edit).toMatchObject({ ok: true, revision: 2 });
    await vi.waitFor(() => expect(imports).toHaveLength(4));
    expect(new Set(imports).size).toBe(1);
    answer(new Response(JSON.stringify({ ok: true, op: 'importAssets', requestId: imports[0], revision: 3, duplicated: false, change: { type: 'importAssets', added: [], removed: [] }, folderImport: { prepared: 0 } }), { status: 200 }));
    expect(await imported).toMatchObject({ ok: true, revision: 3, folderImport: { prepared: 0 } });
  });

  it('does not resend a whole-document edit built from the old view', async () => {

    const be2 = fakeBackend();
    vi.stubGlobal('fetch', be2.fetchStub);
    const c2 = makeClient();
    const first = c2.command('setShell', { shell: { pause: false } }, c2.projection.revision);
    // Args fixed at call time (an old view): refused rather than undoing the first edit.
    const stale = c2.command('setShell', { shell: { pause: true, status: true } }, c2.projection.revision);
    expect(await first).toMatchObject({ ok: true });
    expect(await stale).toMatchObject({ ok: false, response: { code: 'revision_conflict' } });
    expect(be2.state.shell).toEqual({ pause: false });
  });
});

describe('mergeListEdit (a table edit re-applied onto the table as it is at send time)', () => {
  const base = [{ name: 'opened', assetId: 'a' }, { name: 'closed', assetId: 'b' }];
  it('keeps another row field changed in between (one field of one row edited)', () => {
    const next = [{ name: 'opened', assetId: 'c' }, { name: 'closed', assetId: 'b' }];
    const current = [{ name: 'renamed', assetId: 'a' }, { name: 'closed', assetId: 'b' }];
    expect(mergeListEdit(base, next, current)).toEqual([{ name: 'renamed', assetId: 'c' }, { name: 'closed', assetId: 'b' }]);
  });
  it('is the edit as made when nothing changed in between, or when rows were added or removed', () => {
    const next = [{ name: 'opened', assetId: 'c' }, { name: 'closed', assetId: 'b' }];
    expect(mergeListEdit(base, next, base)).toEqual(next);
    const added = [...base, { name: 'third', assetId: 'd' }];
    expect(mergeListEdit(base, added, [{ name: 'renamed', assetId: 'a' }, base[1]!])).toEqual(added);
    expect(mergeListEdit(base, next, [base[0]!])).toEqual(next);
  });
});
