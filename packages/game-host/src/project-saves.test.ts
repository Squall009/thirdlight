/**
 * The project save service forgets every slot of a game on
 * `clear()` (the editor's "Clear Play save" — the level flow's own saves it
 * cleared before were deleted with the flow). Real service over the memory
 * backend: two slots saved, then cleared; the stored keys are gone, the slot
 * list is empty and the simulation is told so.
 */
import { describe, expect, it } from 'vitest';

import type { SaveSchema } from '@thirdlight/project-model';
import type { SaveEvent } from '@thirdlight/runtime';

import { graphicsFixture } from './graphics-fixture';
import { startHostSaves } from './host-saves';
import { createProjectSaveService, memoryProjectSaveBackend, unavailableProjectSaveBackend, type DeviceStorage, type ProjectSaveBackend } from './project-saves';

describe('project saves: clear', () => {
  it('removes every slot of the game and hands the simulation the empty list', async () => {
    const map = new Map<string, string>();
    const events: SaveEvent[] = [];
    const svc = createProjectSaveService({ schema: { version: 1, slots: 3 }, backend: memoryProjectSaveBackend(map), namespace: 'thirdlight:game-a', queue: (e) => void events.push(e), now: () => '2026-09-28T00:00:00.000Z' });
    // Another game's slot in the same storage stays.
    map.set('thirdlight:game-b:slot:1:meta', '{}');
    await svc.start();
    const meta = { title: 'A', chapter: '', location: '', playSeconds: 1, version: 1, thumbnail: false };
    svc.handle([{ op: 'save', slot: 1, meta, text: JSON.stringify({ format: 'thirdlight.save', version: 1, doc: {} }) }, { op: 'save', slot: 3, meta, text: JSON.stringify({ format: 'thirdlight.save', version: 1, doc: {} }) }]);
    await svc.idle();
    expect(svc.slots().map((s) => s.slot)).toEqual([1, 3]);
    expect([...map.keys()].filter((k) => k.startsWith('thirdlight:game-a:slot:')).length).toBeGreaterThan(0);

    events.length = 0;
    await svc.clear();
    expect(svc.slots()).toEqual([]);
    expect([...map.keys()].filter((k) => k.startsWith('thirdlight:game-a:slot:'))).toEqual([]);
    expect(map.has('thirdlight:game-b:slot:1:meta')).toBe(true);
    const last = events.filter((e) => e.kind === 'slots').at(-1) as { slots: unknown[] } | undefined;
    expect(last?.slots).toEqual([]);
  });
});

describe('project saves: a picture before the first frame', () => {
  it('holds a save with a picture (and what follows it) while the renderer is still starting, then saves it with its picture', async () => {
    const map = new Map<string, string>();
    let starting = true;
    let captures = 0;
    const svc = createProjectSaveService({
      schema: { version: 1, slots: 3 },
      backend: memoryProjectSaveBackend(map),
      namespace: 'thirdlight:game-a',
      queue: () => undefined,
      captureThumbnail: (width, height) => {
        captures += 1;
        return starting ? null : { dataUrl: 'data:image/jpeg;base64,AAAA', width, height };
      },
      pictureWaits: () => starting,
      now: () => '2026-09-28T00:00:00.000Z',
    });
    await svc.start();
    const doc = JSON.stringify({ format: 'thirdlight.save', version: 1, doc: {} });
    svc.handle([
      { op: 'save', slot: 1, meta: { title: 'A', chapter: '', location: '', playSeconds: 1, version: 1, thumbnail: true }, text: doc },
      { op: 'delete', slot: 2 },
    ]);
    svc.handle([]);
    await svc.idle();
    expect(captures).toBe(0);
    expect(svc.slots()).toEqual([]);

    starting = false;
    svc.handle([]);
    await svc.idle();
    expect(captures).toBe(1);
    expect(svc.slots().find((s) => s.slot === 1)?.thumbnail).toMatchObject({ type: 'image/jpeg', width: 256, height: 144 });
  });

  it('carries out requests without a picture at once', async () => {
    const svc = createProjectSaveService({ schema: { version: 1, slots: 3 }, backend: memoryProjectSaveBackend(new Map()), namespace: 'n', queue: () => undefined, pictureWaits: () => true, now: () => '2026-09-28T00:00:00.000Z' });
    await svc.start();
    svc.handle([{ op: 'save', slot: 1, meta: { title: 'A', chapter: '', location: '', playSeconds: 1, version: 1, thumbnail: false }, text: JSON.stringify({ format: 'thirdlight.save', version: 1, doc: {} }) }]);
    await svc.idle();
    expect(svc.slots().map((s) => s.slot)).toEqual([1]);
  });
});

/** A memory store that refuses a write the way IndexedDB does (the whole transaction, with the browser's error). */
function refusingBackend(map: Map<string, string>, refuse: () => Error | null): ProjectSaveBackend {
  const inner = memoryProjectSaveBackend(map);
  return { kind: 'indexeddb', read: inner.read, write: (puts, removes) => (refuse() !== null ? Promise.reject(refuse()!) : inner.write(puts, removes)) };
}

const quota = (): Error => Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
const docOf = (n: number): string => JSON.stringify({ format: 'thirdlight.save', formatVersion: 2, version: 1, doc: { n }, world: { scenes: [], activeSpawn: null, listedScene: -1, character: null } });
const plainMeta = { title: 'A', chapter: '', location: '', playSeconds: 1, version: 1, thumbnail: false };

describe('project saves: refused writes', () => {
  it('a save refused for quota answers storage_full with the browser\'s text, and the slot still loads its earlier save', async () => {
    const map = new Map<string, string>();
    let full = false;
    const events: SaveEvent[] = [];
    const svc = createProjectSaveService({ schema: { version: 1, slots: 3 }, backend: refusingBackend(map, () => (full ? quota() : null)), namespace: 'n', queue: (e) => void events.push(e), now: () => '2026-10-03T00:00:00.000Z' });
    // The page hears the same outcomes, after the write (the slot is stored by then).
    const heard: unknown[] = [];
    svc.onSaved((a) => heard.push({ ...a, stored: map.has('n:slot:1:meta') }));
    await svc.start();
    svc.handle([{ op: 'save', slot: 1, meta: plainMeta, text: docOf(1) }]);
    await svc.idle();
    full = true;
    svc.handle([{ op: 'save', slot: 1, meta: { ...plainMeta, title: 'B' }, text: docOf(2) }]);
    await svc.idle();
    expect(events.filter((e) => e.kind === 'saved')).toEqual([
      { kind: 'saved', slot: 1, ok: true },
      { kind: 'saved', slot: 1, ok: false, reason: 'The quota has been exceeded.', code: 'storage_full' },
    ]);
    expect(heard).toEqual([
      { slot: 1, ok: true, stored: true },
      { slot: 1, ok: false, reason: 'The quota has been exceeded.', stored: true },
    ]);
    expect(svc.slots()[0]?.title).toBe('A');
    await svc.loadSlot(1);
    const loaded = events.filter((e) => e.kind === 'loaded').at(-1) as Extract<SaveEvent, { kind: 'loaded' }>;
    expect(loaded.ok).toBe(true);
    expect(loaded.save?.doc).toEqual({ n: 1 });
  });

  it('without storage every save answers storage_unavailable; a delete too', async () => {
    const events: SaveEvent[] = [];
    const svc = createProjectSaveService({ schema: { version: 1, slots: 3 }, backend: unavailableProjectSaveBackend('no IndexedDB'), namespace: 'n', queue: (e) => void events.push(e) });
    await svc.start();
    svc.handle([{ op: 'save', slot: 2, meta: plainMeta, text: docOf(1) }, { op: 'delete', slot: 2 }]);
    await svc.idle();
    expect(events.filter((e) => e.kind === 'saved' || e.kind === 'deleted')).toEqual([
      { kind: 'saved', slot: 2, ok: false, reason: 'no IndexedDB', code: 'storage_unavailable' },
      { kind: 'deleted', slot: 2, ok: false, reason: 'no IndexedDB', code: 'storage_unavailable' },
    ]);
    expect(svc.storage).toBe('unavailable');
  });

  it('a settings document localStorage refuses is reported (storage_full) and still applies for the session', async () => {
    const events: SaveEvent[] = [];
    const storage = { get: () => null, set: () => { throw Object.assign(new Error('Setting the value exceeded the quota.'), { name: 'QuotaExceededError' }); }, remove: () => undefined };
    const svc = createProjectSaveService({ schema: { version: 1, slots: 1, settings: [{ key: 'hints', type: 'bool', default: true }] }, backend: memoryProjectSaveBackend(), namespace: 'n', settingsStorage: storage, queue: (e) => void events.push(e) });
    await svc.start();
    expect(() => svc.handle([{ op: 'settings', values: { hints: false } }])).not.toThrow();
    expect(events.filter((e) => e.kind === 'settings')).toEqual([{ kind: 'settings', ok: false, reason: 'Setting the value exceeded the quota.', code: 'storage_full' }]);
    expect(svc.settings()).toEqual({ hints: false });
  });

  it('asks for persistent storage at the first save only, and reports it with usage and quota', async () => {
    const events: SaveEvent[] = [];
    let persistCalls = 0;
    let usage = 100;
    const device: DeviceStorage = { persisted: async () => persistCalls > 0, persist: async () => (persistCalls += 1) > 0, estimate: async () => ({ usage, quota: 5000 }) };
    const svc = createProjectSaveService({ schema: { version: 1, slots: 3 }, backend: memoryProjectSaveBackend(), namespace: 'n', device, queue: (e) => void events.push(e) });
    await svc.start();
    await new Promise((r) => setTimeout(r, 0));
    expect(persistCalls).toBe(0);
    expect(svc.storageInfo()).toEqual({ persisted: false, usage: 100, quota: 5000 });
    usage = 900;
    svc.handle([{ op: 'save', slot: 1, meta: plainMeta, text: docOf(1) }]);
    svc.handle([{ op: 'save', slot: 2, meta: plainMeta, text: docOf(2) }]);
    await svc.idle();
    await new Promise((r) => setTimeout(r, 0));
    expect(persistCalls).toBe(1);
    expect(svc.persistAsked()).toBe(true);
    expect(svc.storageInfo()).toEqual({ persisted: true, usage: 900, quota: 5000 });
    expect(events.filter((e) => e.kind === 'storage').at(-1)).toEqual({ kind: 'storage', persisted: true, usage: 900, quota: 5000 });
  });
});

/** A game whose settings fields drive the engine, over what the browser kept of the visits before. */
function visit(settings: NonNullable<SaveSchema['settings']>, kept: Map<string, string>) {
  const { graphics, told } = graphicsFixture({ kept, starts: 'medium' });
  const applied: [string, unknown][] = [];
  const heard: Extract<SaveEvent, { kind: 'settings'; ok: true }>[] = [];
  const page = { paused: false };
  const svc = createProjectSaveService({
    schema: { version: 1, slots: 1, settings },
    backend: memoryProjectSaveBackend(),
    namespace: 'game',
    settingsStorage: { get: (k) => kept.get(k) ?? null, set: (k, v) => void kept.set(k, v), remove: (k) => void kept.delete(k) },
    queue: (e) => {
      if (e.kind === 'settings' && e.ok) heard.push(e);
    },
    applyEngine: (b, v) => void applied.push([b, v]),
    graphics,
    paused: () => page.paused,
  });
  const document = (): unknown => JSON.parse(kept.get('game:project-settings') ?? 'null');
  return { svc, graphics, told, applied, heard: () => heard.splice(0).map((e) => e.values), page, document };
}

describe('project saves: engine-bound settings fields', () => {
  it('apply their defaults at the start and what the game changes after it, and keep what the player set', () => {
    const kept = new Map<string, string>();
    const fields = [
      { key: 'music', type: 'number' as const, default: 0.8, engine: 'music' as const },
      { key: 'all', type: 'number' as const, default: 0.6, engine: 'master' as const },
    ];
    const a = visit(fields, kept);
    expect(a.applied.splice(0)).toEqual([['music', 0.8], ['master', 0.6]]);
    // The game writes its whole document: what it changed of it is the player's.
    a.svc.handle([{ op: 'settings', values: { music: 0.8, all: 0.3 } }]);
    expect(a.applied).toEqual([['master', 0.3]]);
    expect(a.document()).toEqual({ all: 0.3 });
    const b = visit(fields, kept);
    expect(b.applied).toEqual([['music', 0.8], ['master', 0.3]]);
    expect(b.svc.settings()).toEqual({ music: 0.8, all: 0.3 });
  });
});

describe('project saves: how the player looks around', () => {
  const FIELDS: NonNullable<SaveSchema['settings']> = [
    { key: 'pad', type: 'number', default: 1, max: 1.2, engine: 'stickLookSpeed' },
    { key: 'flip', type: 'bool', default: false, engine: 'stickLookInvert' },
  ];

  it('a button changes the field: the simulation hears of it, and it is kept', () => {
    const kept = new Map<string, string>();
    const { svc, heard, document, applied } = visit(FIELDS, kept);
    expect(svc.act({ setting: 'music', step: 1 })).toBe(false);
    expect(svc.act({ setting: 'stickLookSpeed', step: 1 })).toBe(true);
    svc.act({ setting: 'stickLookInvert' });
    expect(heard()).toEqual([{ pad: 1.1 }, { flip: true }]);
    expect(document()).toEqual({ pad: 1.1, flip: true });
    // As far as the field goes, and no further.
    svc.act({ setting: 'stickLookSpeed', step: 1 });
    svc.act({ setting: 'stickLookSpeed', step: 1 });
    svc.act({ setting: 'stickLookInvert', value: 'off' });
    expect(heard()).toEqual([{ pad: 1.2 }, { flip: false }]);
    // A script that wrote its document before it heard of them undoes nothing.
    svc.handle([{ op: 'settings', values: { pad: 1.1, flip: true }, heard: 2 }]);
    expect(svc.settings()).toEqual({ pad: 1.2, flip: false });
    // (The page has nothing to apply: the simulation reads them.)
    expect(applied).toEqual([]);
    expect(visit(FIELDS, kept).svc.settings()).toEqual({ pad: 1.2, flip: false });
  });
});

describe('project saves: settings fields that drive graphics settings', () => {
  const FIELDS: NonNullable<SaveSchema['settings']> = [
    { key: 'look', type: 'enum', default: 'high', values: ['low', 'medium', 'high'], engine: 'quality' },
    { key: 'scale', type: 'number', default: 1, min: 0.5, max: 1, engine: 'renderScale' },
    { key: 'glow', type: 'bool', default: true, engine: 'bloom' },
    { key: 'hints', type: 'bool', default: true },
  ];

  it('read what is in effect, not their defaults, and tell the game', () => {
    const { svc, told, heard, graphics } = visit(FIELDS, new Map());
    svc.handle([]);
    expect(told).toMatchObject({ quality: null, choices: {} });
    expect(svc.settings()).toMatchObject({ look: 'medium', scale: graphics.value('renderScale') });
    expect(heard()).toEqual([{ look: 'medium', scale: graphics.value('renderScale') }]);
    svc.handle([]);
    expect(heard()).toEqual([]);
  });

  it('change the one record every menu changes, and keep nothing of it in the document', () => {
    const kept = new Map<string, string>();
    const a = visit(FIELDS, kept);
    a.svc.handle([]);
    a.svc.handle([{ op: 'settings', values: { ...a.svc.settings(), scale: 0.75, hints: false }, heard: 1 }]);
    expect(a.told).toMatchObject({ quality: null, choices: { renderScale: 0.75 } });
    expect(a.document()).toEqual({ hints: false });
    // The engine's menu changes it too, and the game hears of it.
    a.heard();
    a.graphics.choose('bloom', false);
    a.svc.handle([]);
    expect(a.heard()).toEqual([{ glow: false }]);
    // The next visit starts with both.
    const b = visit(FIELDS, kept);
    expect(b.told.choices).toEqual({ renderScale: 0.75, bloom: false });
    expect(b.svc.settings()).toMatchObject({ scale: 0.75, glow: false, hints: false });
  });

  it('put a preset under what is set beside it, whichever the project lists first', () => {
    const { svc, told } = visit([...FIELDS].reverse(), new Map());
    svc.handle([]);
    svc.handle([{ op: 'settings', values: { ...svc.settings(), scale: 0.5, look: 'low' }, heard: 1 }]);
    expect(told).toMatchObject({ quality: 'low', choices: { renderScale: 0.5 } });
  });

  it('do not undo what the page changed while the game was writing them', () => {
    const { svc, told, graphics, heard } = visit(FIELDS, new Map());
    svc.handle([]);
    const before = svc.settings();
    // The player picks a preset in the engine's menu; the game, which has not heard of it yet, turns its hints off.
    graphics.pick('low');
    svc.handle([]);
    heard();
    svc.handle([{ op: 'settings', values: { ...before, hints: false }, heard: 1 }]);
    expect(told.quality).toBe('low');
    expect(svc.settings()).toMatchObject({ look: 'low', hints: false });
    // One written after it heard means what it says.
    svc.handle([{ op: 'settings', values: { ...before, hints: false, look: 'high' }, heard: 2 }]);
    expect(told.quality).toBe('high');
  });

  it('are told of a menu’s changes when the game goes on', () => {
    const { svc, graphics, heard, page } = visit(FIELDS, new Map());
    svc.handle([]);
    heard();
    page.paused = true;
    graphics.pick('low');
    svc.handle([]);
    graphics.pick('high');
    svc.handle([]);
    expect(heard()).toEqual([]);
    page.paused = false;
    svc.handle([]);
    expect(heard()).toEqual([expect.objectContaining({ look: 'high' })]);
  });
});

describe('project saves: the frame-rate cap a player picks', () => {
  it("a field bound to it is the game's own limit by its default, and the player's by what they set, also on the next run", () => {
    const kept = new Map<string, string>();
    const schema: SaveSchema = { version: 1, slots: 1, settings: [{ key: 'fps', type: 'enum', values: ['30', '60', '120', 'none'], default: '120', engine: 'frameRateCap' }] };
    const start = () => {
      const { graphics, told } = graphicsFixture({ kept });
      const svc = startHostSaves({ schema, runtime: { queueSaveEvent: () => ({ ok: true }) } as never, namespace: 'game', captureThumbnail: () => null, pictureWaits: () => false, graphics, disposed: () => false });
      return { svc, told };
    };
    const first = start();
    expect(first.told.cap).toBe(120);
    first.svc.handle([{ op: 'settings', values: { fps: '30' } }]);
    expect(first.told.cap).toBe(30);
    first.svc.handle([{ op: 'settings', values: { fps: '60' } }]);
    expect(first.told.cap).toBe(60);
    // The next run starts at the player's 60, not the field's default.
    const next = start();
    next.svc.handle([]);
    expect([next.told.cap, next.svc.settings()]).toEqual([60, { fps: '60' }]);
  });
});

describe('project saves: quit flush and strict durability', () => {
  it('flushes a save held for its picture without a picture when idle({ withoutPicture: true }) is called', async () => {
    const map = new Map<string, string>();
    let captures = 0;
    const svc = createProjectSaveService({
      schema: { version: 1, slots: 3 },
      backend: memoryProjectSaveBackend(map),
      namespace: 'thirdlight:quit-pic',
      queue: () => undefined,
      captureThumbnail: () => {
        captures += 1;
        return { dataUrl: 'data:image/jpeg;base64,AAAA', width: 256, height: 144 };
      },
      pictureWaits: () => true,
      now: () => '2026-12-19T00:00:00.000Z',
    });
    await svc.start();
    svc.handle([{ op: 'save', slot: 1, meta: { title: 'QuitSave', chapter: '', location: '', playSeconds: 1, version: 1, thumbnail: true }, text: docOf(7) }]);
    await svc.idle();
    expect(svc.slots()).toEqual([]);
    expect(captures).toBe(0);

    await svc.idle({ withoutPicture: true });
    expect(captures).toBe(0);
    expect(svc.slots().map((s) => s.slot)).toEqual([1]);
    expect(svc.slots()[0]?.thumbnail).toBeUndefined();
  });

  it('requests strict durability on readwrite IndexedDB transactions', async () => {
    const seen: { mode: string; options: unknown }[] = [];
    const store = {
      delete: () => undefined,
      put: () => undefined,
      get: () => ({ result: null }),
    };
    const db = {
      objectStoreNames: { contains: () => true },
      createObjectStore: () => store,
      transaction: (_name: string, mode: string, options?: unknown) => {
        seen.push({ mode, options });
        const tx: { oncomplete: (() => void) | null; onabort: (() => void) | null; error: null; abort: () => void; objectStore: () => typeof store } = {
          oncomplete: null,
          onabort: null,
          error: null,
          abort: () => undefined,
          objectStore: () => store,
        };
        queueMicrotask(() => tx.oncomplete?.());
        return tx;
      },
    };
    const fakeIdb = {
      open: () => {
        const req: { result: typeof db; error: null; onupgradeneeded: (() => void) | null; onsuccess: (() => void) | null; onerror: (() => void) | null } = {
          result: db,
          error: null,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
        };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    };
    const prev = (globalThis as { indexedDB?: unknown }).indexedDB;
    (globalThis as { indexedDB?: unknown }).indexedDB = fakeIdb;
    try {
      const { browserProjectSaveBackend } = await import('./project-saves');
      const backend = browserProjectSaveBackend();
      expect(backend).not.toBeNull();
      await backend!.read(['a']);
      await backend!.write({ a: '1' }, []);
      expect(seen).toEqual([
        { mode: 'readonly', options: undefined },
        { mode: 'readwrite', options: { durability: 'strict' } },
      ]);
    } finally {
      (globalThis as { indexedDB?: unknown }).indexedDB = prev;
    }
  });
});
