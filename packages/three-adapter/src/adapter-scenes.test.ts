/**
 * The scene set followed frame by frame: a scene that joins or leaves the loaded ones does so a few objects a frame,
 * its lights in one, a scene that takes another's place in one frame altogether, and what scripts ask of an object
 * that is still on its way waits for it. The rest of the adapter is a record of what it was asked for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AdapterScenes, WaitingRequests, type AdapterScenesHost } from './adapter-scenes';

/** What making or letting go one object takes on the test's clock (ms). */
const OBJECT_MS = 0.125;
/** A frame's time for it: 16 objects. */
const SLICE_MS = 2;

let clock = 0;
beforeEach(() => {
  clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
});
afterEach(() => vi.restoreAllMocks());

interface Doc {
  readonly id: string;
  readonly parentId: string | null;
  readonly components: Record<string, unknown>;
}

/** `n` objects, each tenth a parent of the nine after it. */
const objects = (scene: string, n: number): Doc[] => Array.from({ length: n }, (_, i) => ({ id: `${scene}${i}`, parentId: i % 10 === 0 ? null : `${scene}${i - (i % 10)}`, components: {} }));

function stage(o: { ms?: number; joins?: boolean } = {}) {
  const set = { revision: 0, batches: [] as { sceneId: string; start: boolean; entities: readonly Doc[] }[], spawned: [] as Doc[] };
  const docs = new Map<string, Doc>();
  const said: string[] = [];
  const time = { ms: o.ms ?? SLICE_MS };
  const orphaned: string[] = [];
  const entities = {
    docs,
    realize(e: Doc) {
      clock += OBJECT_MS;
      if (e.parentId !== null && !docs.has(e.parentId)) orphaned.push(e.id);
      docs.set(e.id, e);
    },
    release(id: string) {
      clock += OBJECT_MS;
      for (const d of docs.values()) if (d.parentId === id) orphaned.push(d.id);
      docs.delete(id);
    },
    repaintInPlace: () => undefined,
    rewearInPlace: () => undefined,
  };
  let probes: string[] = [];
  const host = {
    runtime: { sceneSet: () => set }, entities, realization: () => null, lightmaps: () => null, forgetLook: () => undefined,
    preparations: { realized: (id: string) => said.push(`${id} is there`) },
    requestPrecompile: () => said.push('hold'), arrived: () => said.push('arrives'),
    realizeMs: () => time.ms, joins: () => o.joins === true,
    selectLights: () => said.push('lights picked'),
    releaseLights: (ids: Iterable<string>) => said.push(`${[...ids].length} dark`),
    followProbes: (ids: Iterable<string>) => void (probes = [...ids]),
    vertexPaint: true, ownScene: undefined,
    pinBuilds: () => (said.push('pinned'), () => undefined),
  };
  const scenes = new AdapterScenes(host as unknown as AdapterScenesHost);
  const change = (f: () => void): void => {
    f();
    set.revision += 1;
  };
  const load = (sceneId: string, entitiesOf: readonly Doc[]): void => void set.batches.push({ sceneId, start: false, entities: entitiesOf });
  const unload = (sceneId: string): void => void (set.batches = set.batches.filter((b) => b.sceneId !== sceneId));
  /** What the calls since the last ask said. */
  const heard = (): string[] => said.splice(0);
  /** Frames until nothing is on its way; the objects each had. */
  const run = (): number[] => {
    const had: number[] = [];
    do {
      scenes.sync();
      scenes.presented();
      had.push(docs.size);
    } while (scenes.underway && had.length < 1000);
    return had;
  };
  if (o.joins === true) return { set, docs, scenes, change, load, unload, heard, run, orphaned, probes: () => probes, time };
  // A scene is loaded, everything in one call, before the first picture.
  time.ms = Infinity;
  change(() => load('home', objects('home', 30)));
  scenes.sync();
  scenes.presented();
  scenes.frameRealized.length = 0;
  time.ms = o.ms ?? SLICE_MS;
  heard();
  return { set, docs, scenes, change, load, unload, heard, run, orphaned, probes: () => probes, time };
}

describe('a scene that joins the loaded ones while frames present', () => {
  it('comes a few objects a frame, parents first, and holds no frame', () => {
    const s = stage();
    s.change(() => s.load('town', objects('town', 90)));
    const had = s.run();
    expect(had).toEqual([46, 62, 78, 94, 110, 120]);
    expect(s.orphaned).toEqual([]);
    expect(s.heard()).toEqual(['arrives', 'town is there', 'lights picked']);
  });

  it('so do the first ones of a further picture, beside those that go on (somebody joined the game)', () => {
    const s = stage({ joins: true });
    s.change(() => s.load('home', objects('home', 60)));
    expect(s.run()).toEqual([16, 32, 48, 60]);
    expect(s.orphaned).toEqual([]);
    expect(s.heard().filter((h) => h === 'hold')).toEqual([]);
    expect(s.scenes.presentedRevision).toBe(s.set.revision);
  });

  it('counts as drawn, and its probes are followed, once all of it is there', () => {
    const s = stage();
    const before = s.scenes.presentedRevision;
    s.change(() => s.load('town', objects('town', 30)));
    s.scenes.sync();
    s.scenes.presented();
    expect([s.scenes.presentedRevision, s.scenes.frameRealized, s.probes()]).toEqual([before, [], ['home']]);
    expect([s.scenes.comes('town5'), s.scenes.comes('town25'), s.scenes.comes('home1'), s.scenes.whole]).toEqual([false, true, false, false]);
    const placed = s.scenes.placed;
    s.scenes.sync();
    s.scenes.presented();
    expect([s.scenes.presentedRevision, s.scenes.frameRealized, s.probes()]).toEqual([s.set.revision, ['town'], ['home', 'town']]);
    // What moved meanwhile is put where it is now.
    expect(s.scenes.placed).toBeGreaterThan(placed);
    expect([s.scenes.comes('town25'), s.scenes.whole]).toEqual([false, true]);
  });

  it('comes in one call where nothing can wait', () => {
    const s = stage({ ms: Infinity });
    s.change(() => s.load('town', objects('town', 500)));
    expect(s.run()).toEqual([530]);
    expect(s.heard()).toEqual(['arrives', 'town is there', 'lights picked']);
  });

  it('keeps coming while objects are spawned, which are there at once', () => {
    const s = stage();
    s.change(() => s.load('town', objects('town', 50)));
    s.scenes.sync();
    s.change(() => void s.set.spawned.push({ id: 'arrow', parentId: null, components: {} }));
    s.scenes.sync();
    expect(s.docs.has('arrow')).toBe(true);
    expect(s.scenes.underway).toBe(true);
    s.run();
    expect(s.docs.size).toBe(81);
  });

  it('that leaves before it was whole comes no further, and what came goes', () => {
    const s = stage();
    s.change(() => s.load('town', objects('town', 90)));
    s.scenes.sync();
    expect(s.docs.size).toBe(46);
    s.change(() => s.unload('town'));
    s.run();
    expect([...s.docs.keys()].filter((id) => id.startsWith('town'))).toEqual([]);
    expect([s.orphaned, s.scenes.comes('town80')]).toEqual([[], false]);
  });

  it('is compared to its edited list as it was loaded', () => {
    const s = stage();
    const first = objects('town', 60);
    s.change(() => s.load('town', first));
    s.scenes.sync();
    const next = first.filter((e) => e.id !== 'town59').map((e) => (e.id === 'town7' ? { ...e, components: { box: 1 } } : e));
    s.change(() => void (s.set.batches[1] = { ...s.set.batches[1]!, entities: next }));
    s.run();
    expect([s.docs.has('town59'), s.docs.get('town7'), s.docs.size]).toEqual([false, next[7], 89]);
  });
});

describe('a scene that leaves while frames present', () => {
  it('goes dark at once and its objects a few a frame, children first', () => {
    const s = stage();
    s.change(() => s.load('town', objects('town', 50)));
    s.run();
    s.heard();
    s.change(() => s.unload('town'));
    expect(s.run()).toEqual([64, 48, 32, 30]);
    expect(s.orphaned).toEqual([]);
    // No program is asked for: the lights say it themselves where they become others.
    expect(s.heard()).toEqual(['50 dark', 'lights picked', 'pinned']);
    expect(s.probes()).toEqual(['home']);
  });

  it('is gone at once when one of its objects comes again', () => {
    const s = stage();
    s.change(() => s.load('town', objects('town', 80)));
    s.run();
    s.change(() => s.unload('town'));
    s.scenes.sync();
    s.change(() => s.load('town', objects('town', 80)));
    s.run();
    expect(s.docs.size).toBe(110);
    expect(s.orphaned).toEqual([]);
  });
});

describe('a scene that takes another\'s place', () => {
  it('is there in one frame, which waits for its programs, before the other is let go', () => {
    const s = stage();
    s.change(() => {
      s.unload('home');
      s.load('town', objects('town', 400));
    });
    s.heard();
    s.scenes.sync();
    s.scenes.presented();
    expect(s.heard()).toEqual(['30 dark', 'hold', 'town is there', 'pinned', 'lights picked']);
    expect([s.docs.size, s.scenes.underway, s.scenes.presentedRevision]).toEqual([400, false, s.set.revision]);
  });

  it('so do the loaded ones when they are all realized again', () => {
    const s = stage();
    s.scenes.releaseAll();
    expect(s.docs.size).toBe(0);
    s.heard();
    s.scenes.sync();
    expect([s.docs.size, s.heard().includes('hold')]).toEqual([30, true]);
  });
});

describe('what scripts ask once', () => {
  const ask = (op: string, entityId: string | null, handle = 0) => ({ op, entityId, handle });

  it('waits for the object it names, in order, and with it what is asked of the same play', () => {
    const coming = new Set(['lamp']);
    const w = new WaitingRequests((id) => coming.has(id));
    const [play, set, other, stopOther] = [ask('play', 'lamp', 4), ask('set', null, 4), ask('play', 'door', 5), ask('stop', null, 5)];
    expect(w.ready([play, set, other])).toEqual([other]);
    expect(w.ready([stopOther])).toEqual([stopOther]);
    coming.clear();
    expect(w.ready([ask('stop', 'lamp')])).toEqual([play, set, ask('stop', 'lamp')]);
    const none: never[] = [];
    expect(w.ready(none)).toBe(none);
  });

  it('is off when a new run clears it', () => {
    const coming = new Set(['lamp']);
    const w = new WaitingRequests((id) => coming.has(id));
    const [stopAll, clear] = [ask('stop', null), ask('clear', null)];
    w.ready([ask('play', 'lamp', 4)]);
    expect(w.ready([stopAll])).toEqual([stopAll]);
    w.ready([ask('spawn', 'lamp', 9)]);
    expect(w.ready([clear])).toEqual([clear]);
    coming.clear();
    expect(w.ready([])).toEqual([]);
  });
});
