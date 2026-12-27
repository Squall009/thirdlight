/**
 * What the pictures of a split screen read of one game: each gets everything that is handed out once, whichever asks
 * first, reads its camera and what is hidden through its own view, and one that joins later begins with what shows.
 */
import type { Runtime } from '@thirdlight/runtime';
import { describe, expect, it } from 'vitest';

import { askedOf, PictureFeeds } from './picture-feeds';

type SceneAdapter = NonNullable<ReturnType<Parameters<typeof askedOf>[0]>>;

type Any = any;
const play = (handle: number, more: Any = {}): Any => ({ op: 'play', effectId: 'smoke', handle, entityId: null, position: [0, 0, 0], params: null, source: 'script', ...more });
const stop = (handle: number): Any => ({ ...play(handle), op: 'stop', effectId: '' });

/** A page's runtime: what its simulation asks is taken from it once, and so is which objects moved. */
function game() {
  const asked = { effects: [] as Any[], decals: [] as Any[], materials: [] as Any[] };
  const at = new Map<string, number>();
  const moved = new Set<string>();
  const rt = {
    isPaused: false,
    alive: true,
    get interpolationAlpha() { return at.size / 10; },
    takeEffectRequests: () => asked.effects.splice(0),
    takeDecalRequests: () => asked.decals.splice(0),
    takeMaterialChanges: () => asked.materials.splice(0),
    forEachInterpolated(visit: Any) { for (const [id, x] of at) visit(id, [x, 0, 0], [0, 0, 0, 1], [1, 1, 1]); return this.alive; },
    forEachMoved(visit: Any) { for (const id of moved) visit(id, [at.get(id), 0, 0], [0, 0, 0, 1], [1, 1, 1]); moved.clear(); return this.alive; },
    readInterpolated(id: string, p: number[]) { const x = at.get(id); if (x === undefined) return false; p[0] = x; return true; },
    readCameraView: (p: number[], _r: number[], view = 'main') => ((p[0] = view.length), { view }),
    cameraView: (view = 'main') => ({ live: view }),
    hiddenEntities: (view = 'main') => new Set([view]),
    setCameraViewport: (w: number, h: number, view = 'main') => (sizes.push([view, w, h]), true),
  };
  const sizes: Any[] = [];
  return {
    rt: rt as unknown as Runtime, asked, sizes, at,
    move(id: string, x: number): void { at.set(id, x); moved.add(id); },
    set paused(on: boolean) { rt.isPaused = on; },
  };
}
/** The objects a picture places in a frame. */
const places = (rt: Runtime): Record<string, number> => {
  const out: Record<string, number> = {};
  expect(rt.forEachMoved!((id, p) => void (out[id] = p[0]!))).toBe(true);
  return out;
};
const first = (o: Any): (() => SceneAdapter) => () => ({ asked: () => o }) as unknown as SceneAdapter;

describe('several pictures of one game', () => {
  it('each get what is asked for once and where the objects are that moved, whichever is drawn first', () => {
    const g = game();
    g.move('door', 1);
    const feeds = new PictureFeeds(g.rt);
    const [a, b] = [feeds.open().runtime, feeds.open({ view: 'player-2' }).runtime];
    // The first frame of each places everything.
    expect([places(a), places(b)]).toEqual([{ door: 1 }, { door: 1 }]);
    for (const [one, other] of [[a, b], [b, a], [b, a]] as const) {
      g.asked.effects.push(play(1));
      g.asked.decals.push({ op: 'spawn', handle: 1 });
      g.asked.materials.push({ op: 'set', key: 'tint' });
      g.move('door', g.at.get('door')! + 1);
      for (const rt of [one, other]) {
        expect([rt.takeEffectRequests!().length, rt.takeDecalRequests!().length, rt.takeMaterialChanges!().length]).toEqual([1, 1, 1]);
        expect(places(rt)).toEqual({ door: g.at.get('door') });
        expect([rt.takeEffectRequests!(), places(rt)]).toEqual([[], {}]);
      }
    }
    // One that missed frames places what moved in them, where it is by now.
    g.move('door', 7);
    places(a);
    g.move('lamp', 3);
    g.move('door', 9);
    places(a);
    expect(places(b)).toEqual({ door: 9, lamp: 3 });
  });

  it('see it through their own view and otherwise as it is', () => {
    const g = game();
    const feeds = new PictureFeeds(g.rt);
    const [a, b] = [feeds.open().runtime, feeds.open({ view: 'player-2' }).runtime];
    const p = [0];
    expect([a.cameraView!()!.live, b.cameraView!()!.live]).toEqual(['main', 'player-2']);
    expect([b.readCameraView!(p, []), p]).toEqual([{ view: 'player-2' }, [8]]);
    expect([...a.hiddenEntities!(), ...b.hiddenEntities!()]).toEqual(['main', 'player-2']);
    a.setCameraViewport!(640, 720);
    b.setCameraViewport!(320, 720);
    expect(g.sizes).toEqual([['main', 640, 720], ['player-2', 320, 720]]);
    g.paused = true;
    g.move('door', 1);
    expect([b.isPaused, b.interpolationAlpha]).toEqual([true, 0.1]);
    // What a runtime cannot do, none of its pictures finds there.
    const plain = new PictureFeeds({ forEachInterpolated: () => true } as unknown as Runtime).open({ view: 'player-2' }).runtime;
    expect([plain.takeEffectRequests, plain.forEachMoved]).toEqual([undefined, undefined]);
  });

  it('a picture that joins begins with what the first one still shows and has not taken yet, and gets nothing twice', () => {
    const g = game();
    const feeds = new PictureFeeds(g.rt);
    const main = feeds.open().runtime;
    const shows: Any = { value: null };
    g.asked.effects.push(play(1), play(2));
    main.takeEffectRequests!();
    const late = feeds.open({ view: 'player-2' }, () => (shows.value === null ? null : askedOf(first(shows.value))()));
    // Asked for after it was opened, and before its first frame.
    g.asked.effects.push(play(3), stop(1));
    // The first picture waits for some of its starts: another frame, then.
    expect(late.runtime.takeEffectRequests!()).toEqual([]);
    main.takeEffectRequests!();
    g.asked.effects.push(play(4));
    shows.value = { effects: [play(2), play(3)], decals: [{ handle: 5 }], materials: [{ key: 'tint' }] };
    expect(late.runtime.takeEffectRequests!()).toEqual([play(2), play(3), play(4)]);
    expect([late.runtime.takeDecalRequests!(), late.runtime.takeMaterialChanges!()]).toEqual([[{ handle: 5 }], [{ key: 'tint' }]]);
    expect(main.takeEffectRequests!()).toEqual([play(4)]);
    expect(late.runtime.takeEffectRequests!()).toEqual([]);
    // Its player left: nothing is kept for it any more.
    late.close();
    g.asked.effects.push(play(5));
    main.takeEffectRequests!();
    expect(late.runtime.takeEffectRequests!()).toEqual([]);
  });

  it('a picture not drawn for a while plays of the effects started meanwhile those that still go on, and stops what stopped', () => {
    const g = game();
    const feeds = new PictureFeeds(g.rt);
    const main = feeds.open().runtime;
    const shows = { effects: [] as Any[], decals: [], materials: [] };
    const other = feeds.open({ view: 'player-2' }, askedOf(first(shows))).runtime;
    expect(other.takeEffectRequests!()).toEqual([]);
    const own = (op: string, entityId: string): Any => ({ ...play(0), op, entityId, source: 'component' });
    const asked = [play(1), play(2), stop(7), own('play', 'torch'), own('play', 'spark')];
    for (let i = 0; i < 60; i += 1) {
      if (asked[i] !== undefined) g.asked.effects.push(asked[i]);
      main.takeEffectRequests!();
    }
    shows.effects = [play(2), own('play', 'torch')];
    expect(other.takeEffectRequests!()).toEqual([play(2), stop(7), own('play', 'torch')]);
    // Drawn again, it plays everything.
    g.asked.effects.push(play(8));
    main.takeEffectRequests!();
    expect(other.takeEffectRequests!()).toEqual([play(8)]);
  });
});
