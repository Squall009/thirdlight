/**
 * The pictures of a split screen as a page has them: when each comes and goes, where it lies, in what order they are
 * drawn, and that the page finds one adapter that answers for all. The adapters are stand-ins that note what they are
 * told; what they draw is looked at in a running game.
 */
import { DEFAULT_VIEW_ID, PLAYER_SCREEN_DEFAULTS, type PlayerScreen } from '@thirdlight/project-model';
import type { Runtime } from '@thirdlight/runtime';
import { frameArbiter } from '@thirdlight/shared';
import type { SceneAdapter } from '@thirdlight/three-adapter';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pagePictures, type FurtherPicture } from './page-pictures';

type Any = any;

/** Just enough of a page: elements in order, their style as text. */
function page(width = 1284, height = 720) {
  const body: Any[] = [];
  const el = (tag: string): Any => {
    const e: Any = {
      tag, ownerDocument: doc, children: [], drawn: [],
      style: { cssText: '', set visibility(v: string) { this.cssText += `visibility:${v};`; } },
      appendChild: (c: Any) => e.children.push(c),
      before: (c: Any) => body.splice(body.indexOf(e), 0, c),
      after: (c: Any) => body.splice(body.indexOf(e) + 1, 0, c),
      remove: () => void (body.includes(e) && body.splice(body.indexOf(e), 1)),
      getContext: () => ({ fillRect() {}, drawImage: (c: Any, ...at: number[]) => e.drawn.push([c.name ?? c.tag, ...at]), getImageData: () => ({ data: [1, 2, 3, 255] }) }),
      toDataURL: () => `data:image/png;base64,${'A'.repeat(8)}`,
    };
    return e;
  };
  const doc: Any = { documentElement: { clientWidth: width, clientHeight: height }, createElement: el };
  const canvas = el('canvas');
  canvas.name = 'first';
  canvas.style.cssText = 'width:100%';
  body.push(canvas);
  return { doc, body, canvas };
}
/** Where an element lies (null: it is not seen), read from its style. */
function placeOf(e: Any): number[] | null {
  const css: string = e.style.cssText;
  if (/visibility:hidden|display:none/.test(css)) return null;
  const of = (k: string): number => Number(new RegExp(`(?:^|;)${k}:(-?[\\d.]+)px`).exec(css)?.[1] ?? NaN);
  return [of('left'), of('top'), of('width'), of('height')];
}

const SHOT = { live: 'room', blend: null, position: [0, 2, 5], rotation: [0, 0, 0, 1], fovY: 60, near: 0.1, far: 100, letterbox: 0, shake: 0 };

function split(o: { screen?: PlayerScreen; players?: number; born?: (a: Any) => void } = {}) {
  const p = page();
  const log: string[] = [];
  const problems: Any[] = [];
  const adapters = new Map<string, Any>();
  const views: Record<string, Any> = {};
  let list: readonly { id: string; slot: number }[] = [];
  const seat = (...slots: number[]): void => {
    list = slots.map((slot, i) => ({ id: i === 0 ? DEFAULT_VIEW_ID : `player-${slot}`, slot }));
    list.forEach((v, i) => void (views[v.id] = { ...SHOT, live: 'chase', position: [i * 4, 2, 5] }));
  };
  seat(...Array.from({ length: o.players ?? 1 }, (_, i) => i + 1));
  const runtime = {
    players: { views: () => list },
    cameraView: (view = DEFAULT_VIEW_ID) => views[view] ?? null,
    hiddenEntities: () => new Set<string>(),
  } as unknown as Runtime;
  const make = (canvas: Any, rt: Runtime, further: FurtherPicture | null): SceneAdapter => {
    const view = further?.view ?? 'first';
    canvas.name = view;
    const a: Any = {
      canvas, rt, further, comes: false, lit: { tier: 'high', live: false, settled: true, programs: 'settled' }, level: 'high', heard: [] as Any[],
      renderFrame: (force?: boolean) => {
        [canvas.width, canvas.height] = (placeOf(canvas) ?? [0, 0, 1284, 720]).slice(2).map((x) => (Number.isNaN(x) ? 1284 : x) * 2) as [number, number];
        log.push(`${view}${a.comes ? ' comes' : ''}${force === true ? ' at once' : ''}`);
        if (a.fails !== undefined) return { ok: false, error: a.fails };
        if (!a.comes) further?.drawn();
        return { ok: true };
      },
      frameSkipped: () => a.comes,
      captureScreenshot: () => ({ ok: true, result: { dataUrl: 'its own', width: 1, height: 1, byteSize: 1 } }),
      captureThumbnail: () => null,
      setRenderSettings: (s: Any, layer: Any) => a.heard.push(['render', s, layer]),
      setTextureMemory: (s: Any) => a.heard.push(['memory', s]),
      scenesReady: (r: Any) => a.heard.push(['ready', r]),
      setQuality: (l: Any) => (a.heard.push(['quality', l]), true),
      qualityLevel: () => a.level,
      lightingState: () => a.lit,
      presentedSceneRevision: () => a.drew ?? 3,
      frameStats: () => ({ frame: { drawCalls: 10, triangles: 100 } }),
      lastFrame: () => ({ drawCalls: 10, triangles: 100, samples: 4, batching: null }),
      projectToScreen: (_t: Any, out: number[]) => (([out[0], out[1], out[2]] = [0.5, 0.25, 1]), true),
      rendererHandle: () => 'the renderer',
      renderScale: () => 0.75,
      prepareScene: () => ({ ready: Promise.resolve(), release: () => a.heard.push(['released']) }),
      dispose: () => (log.push(`${view} ends`), { ok: true }),
    };
    if (further !== null) o.born?.(a);
    adapters.set(view, a);
    return a as SceneAdapter;
  };
  const adapter = pagePictures({ runtime, canvas: p.canvas, screen: { ...PLAYER_SCREEN_DEFAULTS, mode: 'split', ...o.screen }, make, onProblem: (code) => problems.push(code) });
  /** A frame, and what drew in it. */
  const frame = (): string[] => {
    log.length = 0;
    adapter.renderFrame();
    return [...log];
  };
  const places = (): Record<string, number[] | null> => Object.fromEntries(p.body.filter((e) => e.tag === 'canvas').map((e) => [e.name, placeOf(e)]));
  return { ...p, adapter, adapters, views, seat, frame, places, problems, log };
}

const LEFT = [0, 0, 640, 720];
const RIGHT = [644, 0, 640, 720];
const WHOLE = [NaN, NaN, NaN, NaN];

describe('a picture for each player at the machine', () => {
  afterEach(() => void vi.restoreAllMocks());

  it('one player has the game\'s own canvas as it is; a screen that is shared has no more than that', () => {
    const s = split();
    expect(s.frame()).toEqual(['first']);
    expect([s.places(), s.canvas.style.cssText]).toEqual([{ first: WHOLE }, 'width:100%']);
    const shared = split({ screen: { mode: 'shared' }, players: 2 });
    expect(shared.frame()).toEqual(['first']);
    expect(shared.body).toEqual([shared.canvas]);
  });

  it('two players from the start share the screen at once, the first one\'s picture drawn last in the one frame', () => {
    const s = split({ players: 2, screen: { line: 4, lineColor: '#ff0000' } });
    const before = frameArbiter.frames;
    expect(s.frame()).toEqual(['player-2', 'first']);
    expect(frameArbiter.frames).toBe(before + 1);
    expect(s.places()).toEqual({ first: LEFT, 'player-2': RIGHT });
    expect(s.body.map((e) => e.name ?? e.tag)).toEqual(['div', 'first', 'player-2']);
    expect(s.body[0].style.cssText).toContain('#ff0000');
    const { further } = s.adapters.get('player-2');
    expect([further.shared(), further.follow()]).toEqual(['the renderer', 0.75]);
    // Nothing is laid out again while nothing changes; a page of another size is.
    const css = s.canvas.style.cssText;
    s.frame();
    expect(s.canvas.style.cssText).toBe(css);
    s.doc.documentElement.clientHeight = 500;
    s.frame();
    expect(s.places()).toEqual({ first: [0, 0, 640, 500], 'player-2': [644, 0, 640, 500] });
  });

  it('one that joins has its part once all of its picture is there; the others keep theirs until then', () => {
    const s = split();
    s.frame();
    s.seat(1, 2);
    // (This stand-in draws in its first frame, with nothing to wait for.)
    s.frame();
    expect(s.places()).toEqual({ first: LEFT, 'player-2': RIGHT });
    s.seat(1, 2, 3);
    expect(s.frame()).toEqual(['player-2', 'player-3', 'first']);
    expect(s.places()).toEqual({ first: [0, 0, 1284, 358], 'player-3': [644, 362, 640, 358], 'player-2': [0, 362, 640, 358] });
    // Leaving: at once.
    s.seat(1, 3);
    expect(s.frame()).toEqual(['player-2 ends', 'player-3', 'first']);
    expect(s.places()).toEqual({ first: LEFT, 'player-3': RIGHT });
    s.seat(3);
    expect(s.frame()).toEqual(['player-3 ends', 'first']);
    expect([s.places(), s.canvas.style.cssText]).toEqual([{ first: WHOLE }, 'width:100%']);
  });

  it('waits unseen, at the size it will have, for its programs and the ground round its player, but not for ever', () => {
    // Its first frames: skipped, then drawn with programs still to come.
    const s = split({ born: (a) => Object.assign(a, { comes: true, lit: { ...a.lit, programs: 'waiting' } }) });
    s.frame();
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    s.seat(1, 2);
    expect(s.frame()).toEqual(['player-2 comes', 'first']);
    const second = s.adapters.get('player-2');
    expect(s.places()).toEqual({ first: WHOLE, 'player-2': null });
    expect(second.canvas.style.cssText).toContain('left:644px;top:0px;width:640px;height:720px');
    // What the page asks is answered by those seen.
    expect([s.adapter.lightingState!().programs, s.adapter.lastFrame!().drawCalls]).toEqual(['settled', 10]);
    second.comes = false;
    s.frame();
    expect(s.places()['player-2']).toBeNull();
    now += 7000;
    expect(s.frame()).toEqual(['player-2', 'first']);
    expect(s.places()).toEqual({ first: LEFT, 'player-2': RIGHT });
    expect([s.adapter.lightingState!().programs, s.adapter.lastFrame!().drawCalls, s.adapter.frameStats!().frame]).toEqual(['waiting', 20, { drawCalls: 20, triangles: 200 }]);
    second.drew = 2;
    expect(s.adapter.presentedSceneRevision!()).toBe(2);
  });

  it('one shot for everybody is drawn once, over the whole screen', () => {
    const s = split({ players: 2 });
    s.frame();
    const own = { ...s.views };
    s.views[DEFAULT_VIEW_ID] = { ...SHOT, blend: { from: 'chase', progress: 0.9, style: 'cut' } };
    s.views['player-2'] = { ...SHOT };
    expect(s.frame()).toEqual(['player-2', 'first']);
    s.views[DEFAULT_VIEW_ID] = { ...SHOT };
    expect(s.frame()).toEqual(['first']);
    expect(s.places()).toEqual({ first: WHOLE, 'player-2': null });
    // Something held in one's view is in no other's.
    s.views['player-2'] = { ...SHOT, held: [{}] };
    expect(s.frame()).toEqual(['player-2', 'first']);
    Object.assign(s.views, own);
    expect(s.frame()).toEqual(['player-2', 'first']);
    expect(s.places()).toEqual({ first: LEFT, 'player-2': RIGHT });
  });

  it('each hears what the page tells its adapter, one that comes later too, and has the page\'s quality level', () => {
    const s = split();
    s.adapter.setRenderSettings!({ renderScale: 0.5 } as Any, 'player');
    s.adapter.setRenderSettings!({ ambientOcclusion: 'off' } as Any, 'player');
    s.adapter.setTextureMemory!(2);
    s.adapter.scenesReady!(true);
    s.frame();
    s.seat(1, 2);
    s.frame();
    const second = s.adapters.get('player-2');
    expect(second.heard).toEqual([['render', { renderScale: 0.5, ambientOcclusion: 'off' }, 'player'], ['memory', 2], ['ready', true], ['quality', 'high']]);
    second.heard.length = 0;
    s.adapters.get('first').level = 'low';
    s.adapter.scenesReady!(false);
    s.frame();
    s.frame();
    expect(second.heard).toEqual([['ready', false], ['quality', 'low']]);
    expect(s.adapters.get('first').heard.at(-1)).toEqual(['ready', false]);
  });

  it('a place in the world is told where the first player\'s picture has it on the whole screen', () => {
    const s = split({ players: 2 });
    s.frame();
    const out = [0, 0, 0];
    expect(s.adapter.projectToScreen!({ entityId: 'a' }, out)).toBe(true);
    expect(out).toEqual([320 / 1284, 0.25, 1]);
  });

  it('a screenshot is of the whole screen', () => {
    vi.stubGlobal('document', page().doc);
    const s = split({ players: 2 });
    s.frame();
    s.log.length = 0;
    const shot = s.adapter.captureScreenshot(4096);
    expect(shot).toMatchObject({ ok: true, result: { width: 2568, height: 1440 } });
    expect(s.log).toEqual(['player-2 at once', 'first at once']);
    s.seat(1);
    s.frame();
    expect(s.adapter.captureScreenshot(4096)).toMatchObject({ result: { dataUrl: 'its own' } });
    vi.unstubAllGlobals();
  });

  it('where the graphics draw one picture only, the first player\'s is there and the author is told once', () => {
    const s = split({ players: 2, born: (a) => (a.fails = { code: 'render_unsupported', message: 'one picture only' }) });
    expect(s.frame()).toEqual(['player-2', 'player-2 ends', 'first']);
    expect(s.places()).toEqual({ first: WHOLE });
    expect(s.frame()).toEqual(['first']);
    s.seat(1, 2, 3);
    expect(s.frame()).toEqual(['first']);
    expect(s.problems).toEqual(['split_screen_unavailable']);
  });

  it('a picture that fails is told as the frame\'s failure, and the page\'s end takes them all', () => {
    const s = split({ players: 2 });
    s.frame();
    s.adapters.get('player-2').fails = { code: 'render_failed', message: 'lost' };
    expect(s.adapter.renderFrame()).toEqual({ ok: false, error: { code: 'render_failed', message: 'lost' } });
    s.log.length = 0;
    expect(s.adapter.dispose()).toEqual({ ok: true });
    expect(s.log).toEqual(['player-2 ends', 'first ends']);
    expect([s.body, s.canvas.style.cssText]).toEqual([[s.canvas], 'width:100%']);
  });
});
