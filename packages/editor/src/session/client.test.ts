/**
 * `SessionClient.grouped`: one user action's commands become one undo step,
 * and only that action's — a command the client sends meanwhile through
 * itself (an Inspector edit while a slow model uploads) is left out, since
 * one undo would otherwise take both.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SessionClient } from './client';

function fakeBackend(refuse: ReadonlySet<string> = new Set()) {
  let revision = 1;
  const stored: string[] = [];
  const groups: { requestIds: string[]; origin: unknown }[] = [];
  /** Every request in the order the backend took it (a command's tag or op, `group`). */
  const log: string[] = [];
  const reply = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchStub = vi.fn(async (url: string, init: { body?: string }) => {
    await new Promise((r) => setTimeout(r, 1));
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
    if (url.endsWith('/history/group')) {
      // The join is slower than a command here, as when the backend is busy: an undo sent meanwhile would overtake it.
      await new Promise((r) => setTimeout(r, 20));
      groups.push(body as { requestIds: string[]; origin: unknown });
      log.push('group');
      return reply(200, { ok: true, grouped: (body['requestIds'] as unknown[]).length });
    }
    const env = body as { op: string; requestId: string; expectedRevision: number; args: { value?: { tag?: string } } };
    const tag = env.args.value?.tag ?? env.op;
    if (refuse.has(tag)) return reply(400, { ok: false, error: { code: 'invalid_args', cls: 'validation', message: 'no' } });
    // As the backend: an undo or redo against a revision that is not the latest is refused.
    if ((env.op === 'undo' || env.op === 'redo') && env.expectedRevision !== revision) {
      log.push(`${env.op} refused`);
      return reply(409, { ok: false, error: { code: 'revision_conflict', cls: 'conflict', message: 'stale' } });
    }
    revision += 1;
    stored.push(tag);
    log.push(tag);
    return reply(200, { ok: true, op: env.op, requestId: env.requestId, revision, duplicated: false, change: null });
  });
  /** Another client's command stored now. */
  const foreign = (tag: string): void => {
    revision += 1;
    stored.push(tag);
    log.push(tag);
  };
  return { fetchStub, groups, stored, log, foreign, revision: () => revision };
}

function makeClient(): SessionClient {
  const c = new SessionClient(
    { projectId: 'p', authoringOrigin: 'http://authoring.test', previewOrigin: 'http://preview.test', authoringToken: 't' },
    { onState: () => undefined, onSceneChanged: () => undefined, onPlayStarted: () => undefined, onPlayStopped: () => undefined },
    'sess-' + '0'.repeat(32),
  );
  c.projection.hydrate({ revision: 1, entities: [] });
  return c;
}

const edit = (c: SessionClient, tag: string) => c.setComponent('e', 'tag', { tag }, c.projection.revision);

describe('SessionClient.grouped', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('groups only the commands sent through the scope (methods called on it included), with the caller as origin', async () => {
    const be = fakeBackend();
    vi.stubGlobal('fetch', be.fetchStub);
    const c = makeClient();
    const sentIds: string[] = [];
    const spy = vi.spyOn(SessionClient.prototype, 'command');
    await c.grouped(async (g) => {
      await edit(g, 'a');
      // Someone edits in the Inspector while the action waits (a slow upload).
      await edit(c, 'inspector');
      await g.command('setComponent', { entityId: 'e', component: 'tag', value: { tag: 'b' } }, g.projection.revision);
    });
    for (const call of spy.mock.calls) if (typeof call[3] === 'string') sentIds.push(call[3]);
    spy.mockRestore();
    expect(be.stored).toEqual(['a', 'inspector', 'b']);
    expect(be.groups).toHaveLength(1);
    expect(be.groups[0]!.requestIds).toHaveLength(2);
    expect(be.groups[0]!.origin).toEqual({ kind: 'browser', clientId: 'sess-' + '0'.repeat(32) });
    // The ids are the scoped commands' own, in order (the Inspector's went without one picked by the scope).
    expect(sentIds).toEqual(be.groups[0]!.requestIds);
  });

  it('a nested action joins through the scope; a refused command is not grouped; one stored command needs no group', async () => {
    const be = fakeBackend(new Set(['refused']));
    vi.stubGlobal('fetch', be.fetchStub);
    const c = makeClient();
    await c.grouped(async (g) => {
      await edit(g, 'a');
      await edit(g, 'refused');
      await g.grouped(async (inner) => edit(inner, 'b'));
    });
    expect(be.groups.map((x) => x.requestIds.length)).toEqual([2]);
    await c.grouped(async (g) => edit(g, 'alone'));
    expect(be.groups).toHaveLength(1);
  });

  it('two actions at once are two steps', async () => {
    const be = fakeBackend();
    vi.stubGlobal('fetch', be.fetchStub);
    const c = makeClient();
    await Promise.all([
      c.grouped(async (g) => {
        await edit(g, 'a1');
        await edit(g, 'a2');
      }),
      c.grouped(async (g) => {
        await edit(g, 'b1');
        await edit(g, 'b2');
      }),
    ]);
    expect(be.groups).toHaveLength(2);
    const all = be.groups.flatMap((x) => x.requestIds);
    expect(new Set(all).size).toBe(4);
  });

  it('an undo asked while an action is still being made one step waits for it, so it takes back the whole action', async () => {
    const be = fakeBackend();
    vi.stubGlobal('fetch', be.fetchStub);
    const c = makeClient();
    let lastStored: () => void = () => undefined;
    const stored = new Promise<void>((r) => (lastStored = r));
    const action = c.grouped(async (g) => {
      await edit(g, 'a');
      await edit(g, 'b');
      lastStored();
    });
    // The action's last command is stored; the request joining its commands is not sent yet.
    await stored;
    // Pressed on the view the user sees: the action's stored commands in it.
    const undo = c.command('undo', {}, be.revision());
    await Promise.all([action, undo]);
    expect(be.log).toEqual(['a', 'b', 'group', 'undo']);
  });

  it('that undo is still checked against what the user saw: another client\'s command meanwhile makes it refused, not undone', async () => {
    const be = fakeBackend();
    vi.stubGlobal('fetch', be.fetchStub);
    const c = makeClient();
    let lastStored: () => void = () => undefined;
    const stored = new Promise<void>((r) => (lastStored = r));
    const action = c.grouped(async (g) => {
      await edit(g, 'a');
      await edit(g, 'b');
      lastStored();
    });
    await stored;
    // Pressed on the view the user sees: the action's stored commands in it.
    const undo = c.command('undo', {}, be.revision());
    // An MCP client stores a command while the action is being made one step.
    be.foreign('mcp');
    await action;
    const r = await undo;
    expect(r.ok).toBe(false);
    expect(be.log).toEqual(['a', 'b', 'mcp', 'group', 'undo refused']);
  });

  it('a plain undo pressed before the view shows another client\'s command is refused once, said so, and not sent again', async () => {
    const be = fakeBackend();
    vi.stubGlobal('fetch', be.fetchStub);
    const states: { conflict: { refused?: string; message: string } | null; save: string }[] = [];
    const c = new SessionClient(
      { projectId: 'p', authoringOrigin: 'http://authoring.test', previewOrigin: 'http://preview.test', authoringToken: 't' },
      { onState: (s) => void states.push({ conflict: s.conflict, save: s.save }), onSceneChanged: () => undefined, onPlayStarted: () => undefined, onPlayStopped: () => undefined },
      'sess-' + '0'.repeat(32),
    );
    c.projection.hydrate({ revision: 1, entities: [] });
    await edit(c, 'a');
    // An MCP client stores a command the view has not been told of yet.
    be.foreign('mcp');
    const r = await c.command('undo', {}, c.projection.revision);
    expect(r.ok).toBe(false);
    expect(be.log).toEqual(['a', 'mcp', 'undo refused']);
    const last = states[states.length - 1]!;
    expect(last.conflict?.refused).toBe('undo');
    expect(last.conflict?.message).toContain('press it again');
    expect(last.save).toBe('saved');
  });
});

describe('SessionClient full state', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows the assets, prefabs, conversations and sprite sheets it read by id as they were until they are read again', async () => {
    let name = 'Before';
    const answers: Record<string, () => object> = {
      queryProject: () => ({ scenes: [], startScenes: [] }),
      queryEntities: () => ({ revision: 1, entities: [], total: 0 }),
      queryBehaviors: () => ({ behaviors: [], total: 0, trust: [] }),
      queryGameConfig: () => ({}),
      queryAssets: () => ({ assets: [{ assetId: 'tree', kind: 'model', displayName: name, currentVersion: 1, versionCount: 1 }] }),
      queryPrefabs: () => ({ prefabs: [{ prefabId: 'camp', displayName: name, createdRevision: 1, entityCount: 0, depth: 0, entities: [] }] }),
    };
    const records: Record<string, () => object> = {
      dialogue: () => ({ dialogueId: 'hello', name, graph: { nodes: [], edges: [] } }),
      spritesheet: () => ({ sheetId: 'walker', name, frames: [], animations: [] }),
    };
    vi.stubGlobal('fetch', async (_url: string, init?: { body?: string }) => {
      const { op, args } = JSON.parse(init?.body ?? '{}') as { op?: string; args?: { kind?: string; ids?: string[] } };
      const body = op === 'queryIndex' ? { entries: [{ id: args!.ids![0], record: records[args!.kind!]!() }] } : answers[op ?? '']?.();
      return new Response(JSON.stringify({ ok: body !== undefined, ...body }), { status: 200 });
    });
    const c = makeClient();
    await c.fullResync();
    await Promise.all([c.catalog.ensureAssets(['tree']), c.catalog.ensurePrefabs(['camp']), c.catalog.ensureResources('dialogue', ['hello']), c.catalog.ensureResources('spritesheet', ['walker'])]);
    const shown = (): (string | undefined)[] => [c.content.getAsset('tree')?.displayName, c.prefabs.getDefinition('camp')?.displayName, c.getDialogues()[0]?.name, c.catalog.spriteSheet('walker')?.name];
    expect(shown()).toEqual(['Before', 'Before', 'Before', 'Before']);
    name = 'After';
    const seen = new Set<string | undefined>();
    const watching = setInterval(() => shown().forEach((n) => seen.add(n)), 0);
    c.catalog.subscribe(() => shown().forEach((n) => seen.add(n)));
    await c.fullResync();
    await vi.waitFor(() => expect(shown()).toEqual(['After', 'After', 'After', 'After']));
    clearInterval(watching);
    expect([...seen]).toEqual(['Before', 'After']);
  });
});

describe('SessionClient problems', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows what the backend found between the full state and the socket, and what the socket brought meanwhile', async () => {
    vi.stubGlobal('window', globalThis);
    const problem = (seq: number) => ({ seq, at: '', source: 'workspace', code: 'c', message: `line ${seq}` });
    const log = [problem(1)];
    let onList: () => void = () => undefined;
    const answers: Record<string, () => unknown> = {
      '/sessions': () => ({ ok: true, sessionId: 's', connId: 'c', wsToken: 'w', revision: 1 }),
      '/problems': () => {
        const listed = [...log];
        onList();
        return { ok: true, problems: listed };
      },
    };
    vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify(Object.entries(answers).find(([path]) => url.endsWith(path))?.[1]() ?? { ok: false }), { status: 200 }));
    vi.stubGlobal(
      'WebSocket',
      class {
        onopen: () => void = () => undefined;
        onmessage: (ev: { data: string }) => void = () => undefined;
        constructor() {
          setTimeout(() => {
            // A check ends while there is no socket yet; another while the list asked for once it is open is on its way.
            log.push(problem(2));
            onList = () => {
              log.push(problem(3));
              this.onmessage({ data: JSON.stringify({ type: 'problems.added', problem: problem(3) }) });
            };
            this.onopen();
          }, 0);
        }
        send(): void {}
        close(): void {}
      },
    );
    const c = makeClient();
    let shown: number[] = [];
    (c as unknown as { cb: { onState(s: { problems: { seq: number }[] }): void } }).cb.onState = (s) => (shown = s.problems.map((p) => p.seq));
    await c.connect();
    await vi.waitFor(() => expect(shown).toEqual([1, 2, 3]));
    c.dispose();
  });
});

describe('SessionClient.playStart', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('waits for the edits made just before, so the game has them', async () => {
    const be = fakeBackend();
    const started = vi.fn(async (url: string, init: { body?: string }) => {
      if (!url.endsWith('/play')) return be.fetchStub(url, init);
      be.log.push('play');
      return new Response(JSON.stringify({ playSessionId: 'play-1' }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', started);
    const c = makeClient();
    // Typed in two fields, the second stored as the field loses the keyboard to the Play key.
    const edits = [edit(c, 'a'), edit(c, 'b')];
    await c.playStart(false, { place: { position: [1, 2, 3] } });
    expect(be.log).toEqual(['a', 'b', 'play']);
    // Named, so that a backend this page is just connecting to again starts it here and not in an editor of its own.
    expect(JSON.parse(started.mock.calls.at(-1)![1].body!)).toEqual({ sessionId: 'sess-' + '0'.repeat(32), options: { demo: false, place: { position: [1, 2, 3] } } });
    await Promise.all(edits);
  });
});

describe('SessionClient reconnect', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** A client whose establish request always gets `answer`; counts the requests. */
  function failing(answer: () => Promise<Response>) {
    vi.useFakeTimers();
    // The client schedules through `window` (a page); in Node the timers faked above are the global object's.
    vi.stubGlobal('window', globalThis);
    const fetchStub = vi.fn(answer);
    vi.stubGlobal('fetch', fetchStub);
    const states: string[] = [];
    const c = new SessionClient(
      { projectId: 'p', authoringOrigin: 'http://authoring.test', previewOrigin: 'http://preview.test', authoringToken: 't' },
      { onState: (s) => states.push(s.connection), onSceneChanged: () => undefined, onPlayStarted: () => undefined, onPlayStopped: () => undefined },
      'sess-' + '0'.repeat(32),
    );
    return { c, fetchStub, states };
  }
  const unreachable = (): Promise<Response> => Promise.reject(new TypeError('fetch failed'));

  it('an unreachable backend is tried again 2 s later, not before, once per wait', async () => {
    const { c, fetchStub, states } = failing(unreachable);
    await c.connect();
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(c.connectionStatus).toBe('disconnected');
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchStub).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchStub).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchStub).toHaveBeenCalledTimes(3);
    expect(states).toContain('connecting');
    // One timer at a time: a connect called while a retry waits does not add a second.
    await c.connect();
    expect(fetchStub).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchStub).toHaveBeenCalledTimes(5);
    c.dispose();
  });

  /** A client connected over a stand-in socket. `lost`: requests whose path ends so fail, as on a line that is down. */
  async function connected() {
    vi.useFakeTimers();
    const sockets: { onopen: () => void; onclose: (ev: { code: number; reason: string }) => void }[] = [];
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal(
      'WebSocket',
      class {
        static readonly OPEN = 1;
        readonly readyState = 1;
        onopen = (): void => undefined;
        onclose = (): void => undefined;
        constructor() {
          sockets.push(this);
          queueMicrotask(() => this.onopen());
        }
        send(): void {}
        close(): void {}
      },
    );
    const net = { lost: '', playEnded: undefined as string | undefined, asked: [] as string[], signIns: [] as Record<string, unknown>[] };
    vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
      const path = url.split('/api/v1')[1]!;
      net.asked.push(path);
      if (net.lost !== '' && path.endsWith(net.lost)) throw new TypeError('fetch failed');
      const body = JSON.parse(init?.body ?? '{}') as Record<string, unknown>;
      if (path === '/sessions') net.signIns.push(body);
      const answer = path === '/sessions' ? { ok: true, connId: 'c', wsToken: 't', revision: 1, playEnded: net.playEnded } : path.endsWith('/play') ? { playSessionId: `play-${net.asked.filter((p) => p.endsWith('/play')).length}` } : { ok: path.endsWith('/stop') };
      return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const told: [string, string][] = [];
    const c = new SessionClient(
      { projectId: 'p', authoringOrigin: 'http://authoring.test', previewOrigin: 'http://preview.test', authoringToken: 't' },
      { onState: () => undefined, onSceneChanged: () => undefined, onPlayStarted: () => undefined, onPlayStopped: () => undefined, onPlayLost: (id, why) => told.push([id, why]) },
      'sess-' + '0'.repeat(32),
    );
    await c.connect();
    expect(c.connectionStatus).toBe('connected');
    /** The socket ends so; answers after the client had the time to connect again. */
    const drop = async (code: number, reason = ''): Promise<void> => {
      sockets.at(-1)!.onclose({ code, reason });
      await vi.advanceTimersByTimeAsync(2100);
    };
    return { c, net, told, drop, sockets };
  }

  it('a socket the network lost, and one the backend closed because the machine slept, is opened again; one taken over by another tab is not', async () => {
    const { c, drop, sockets } = await connected();
    await drop(1006);
    expect(c.connectionStatus).toBe('connected');
    await drop(1000, 'heartbeat_timeout');
    expect(c.connectionStatus).toBe('connected');
    expect(sockets).toHaveLength(3);
    await drop(1000, 'detached');
    expect(c.connectionStatus).toBe('disconnected');
    expect(sockets).toHaveLength(3);
    c.dispose();
  });

  it('connecting again names the play this page runs, and says when the backend no longer has it', async () => {
    const { c, net, told, drop } = await connected();
    expect(net.signIns.at(-1)).not.toHaveProperty('playSessionId');
    await c.playStart();
    await drop(1006);
    expect(net.signIns.at(-1)).toMatchObject({ playSessionId: 'play-1' });
    expect(told).toEqual([]);
    net.playEnded = 'the backend was started again';
    await drop(1006);
    expect(told).toEqual([['play-1', 'the backend was started again']]);
    c.dispose();
  });

  it('a stop the network loses still ends the play: it is not named again, and the next Play asks for the stop first', async () => {
    const { c, net, drop } = await connected();
    await c.playStart();
    net.lost = '/stop';
    await c.playStop('play-1');
    await drop(1006);
    expect(net.signIns.at(-1)).not.toHaveProperty('playSessionId');
    net.lost = '';
    net.asked.length = 0;
    await c.playStart();
    await c.playStop('play-2');
    await c.playStart();
    expect(net.asked).toEqual(['/projects/p/play/play-1/stop', '/projects/p/play', '/projects/p/play/play-2/stop', '/projects/p/play']);
    c.dispose();
  });

  it('a refused token or an unknown project is not retried; dispose cancels a waiting retry', async () => {
    for (const code of ['unauthorized', 'project_not_found']) {
      const { c, fetchStub } = failing(async () => new Response(JSON.stringify({ ok: false, error: { code, cls: 'auth', message: code } }), { status: code === 'unauthorized' ? 401 : 404 }));
      await c.connect();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(fetchStub, code).toHaveBeenCalledTimes(1);
      c.dispose();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
    const { c, fetchStub } = failing(unreachable);
    await c.connect();
    c.dispose();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchStub).toHaveBeenCalledTimes(1);
  });
});
