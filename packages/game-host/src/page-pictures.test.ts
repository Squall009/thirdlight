/**
 * The pictures of a split screen as a page has them: when each comes and goes, where it lies, in what order they are
 * drawn, and that the page finds one adapter that answers for all. The adapters are stand-ins that note what they are
 * told; what they draw is looked at in a running game.
 */
import { DEFAULT_VIEW_ID, PLAYER_SCREEN_DEFAULTS, type PlayerScreen } from '@thirdlight/project-model';
import type { Runtime } from '@thirdlight/runtime';
import { frameArbiter } from '@thirdlight/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { pagePictures, type FurtherPicture } from './page-pictures';

type SceneAdapter = ReturnType<typeof pagePictures>;

type Any = any;

/** Just enough of a page: elements in order, their style as text. */
function page(width = 1284, height = 720) {
  const body: Any[] = [];
  const made: Any[] = [];
  const el = (tag: string): Any => {
    const g: Any = {
      fillRect: (...at: number[]) => e.drawn.push([g.fillStyle, ...at]),
      drawImage: (c: Any, ...at: number[]) => e.drawn.push([c.name ?? c.tag, ...at]),
      getImageData: () => ({ data: [1, 2, 3, 255] }),
      get canvas(): Any { return e; },
      ...Object.fromEntries(['save', 'restore', 'beginPath', 'closePath'].map((k) => [k, () => undefined])),
      ...Object.fromEntries(['moveTo', 'lineTo', 'clip', 'translate', 'rotate'].map((k) => [k, (...at: number[]) => e.drawn.push([k, ...at.map((v) => Math.round(v * 100) / 100)])])),
    };
    const e: Any = {
      tag, ownerDocument: doc, children: [], drawn: [], attrs: {},
      setAttribute: (k: string, v: string) => void (e.attrs[k] = v),
      style: { cssText: '', set visibility(v: string) { this.cssText += `visibility:${v};`; } },
      appendChild: (c: Any) => e.children.push(c),
      before: (c: Any) => body.splice(body.indexOf(e), 0, c),
      after: (c: Any) => body.splice(body.indexOf(e) + 1, 0, c),
      remove: () => void (body.includes(e) && body.splice(body.indexOf(e), 1)),
      getContext: () => g,
      toDataURL: () => `data:image/png;base64,${'A'.repeat(8)}`,
    };
    made.push(e);
    return e;
  };
  const doc: Any = { documentElement: { clientWidth: width, clientHeight: height }, createElement: el };
  const canvas = el('canvas');
  canvas.name = 'first';
  canvas.style.cssText = 'width:100%';
  body.push(canvas);
  return { doc, body, canvas, made };
}
/** Where an element lies (null: it is not seen), read from its style. */
function placeOf(e: Any): number[] | null {
  const css: string = e.style.cssText;
  if (/visibility:hidden|display:none/.test(css)) return null;
  const of = (k: string): number => Number(new RegExp(`(?:^|;)${k}:(-?[\\d.]+)px`).exec(css)?.[1] ?? NaN);
  return [of('left'), of('top'), of('width'), of('height')];
}

const SHOT = { live: 'room', blend: null, position: [0, 2, 5], rotation: [0, 0, 0, 1], fovY: 60, near: 0.1, far: 100, letterbox: 0, shake: 0 };

function split(o: { screen?: PlayerScreen; players?: number; born?: (a: Any) => void; open?: { open: number; turn: number } } = {}) {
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
    ...(o.open !== undefined ? { readCameraView: () => ({ fovY: 60, near: 0.1, far: 100, ...o.open }) } : {}),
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
      keepUp: (exposure: number | null) => void log.push(`${view} goes along at ${exposure}`),
      adaptedExposure: () => a.exposure ?? null,
      exposeNear: (exposure: number | null, share: number) => void (a.near = [exposure, share]),
      lightingState: () => a.lit,
      presentedSceneRevision: () => a.drew ?? 3,
      frameStats: () => ({ frame: { drawCalls: 10, triangles: 100 } }),
      lastFrame: () => ({ drawCalls: 10, triangles: 100, samples: 4, batching: null }),
      projectToScreen: (_t: Any, out: number[]) => (([out[0], out[1], out[2]] = [0.5, 0.25, 1]), true),
      underwaterEye: () => a.eye ?? null,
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
    // Somebody who takes the first one's number comes beside them: the page's own picture stays with who is there.
    s.seat(3, 1);
    expect(s.frame()).toEqual(['player-1', 'first']);
    expect(s.places()).toEqual({ first: LEFT, 'player-1': RIGHT });
    expect(s.adapter.pictureParts!()!.map((p) => p.view)).toEqual([DEFAULT_VIEW_ID, 'player-1']);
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

  it('a place in the world is told where a player\'s picture has it on the page: the first one\'s, or the one asked for', () => {
    const s = split({ players: 2 });
    s.frame();
    const at = (view?: string): number[] | null => {
      const out = [0, 0, 0];
      return s.adapter.projectToScreen!({ entityId: 'a' }, out, view) ? out : null;
    };
    expect(at()).toEqual([320 / 1284, 0.25, 1, 1]);
    expect(at(DEFAULT_VIEW_ID)).toEqual(at());
    expect(at('player-2')).toEqual([(644 + 320) / 1284, 0.25, 1, 1]);
    expect(at('player-9')).toBeNull();
    // Out of that picture, though another lies there; behind its camera.
    const second = s.adapters.get('player-2');
    second.projectToScreen = (_t: Any, out: number[]) => (([out[0], out[1], out[2]] = [-0.5, 0.25, 1]), true);
    expect(at('player-2')).toEqual([(644 - 320) / 1284, 0.25, 1, 0]);
    second.projectToScreen = (_t: Any, out: number[]) => (([out[0], out[1], out[2]] = [0.5, 0.25, 0]), true);
    expect(at('player-2')![3]).toBe(0);
    // They all look at one picture over the whole page.
    s.views[DEFAULT_VIEW_ID] = { ...SHOT };
    s.views['player-2'] = { ...SHOT };
    s.frame();
    expect([at(), at('player-2')]).toEqual([[0.5, 0.25, 1, 1], [0.5, 0.25, 1, 1]]);
  });

  it('the one sound for everybody is muffled once all of them are under water, as little as any of them', () => {
    const s = split({ players: 2 });
    s.frame();
    const [a, b] = ['first', 'player-2'].map((v) => s.adapters.get(v));
    const [out, pond, tar] = [{ inside: false, muffle: 0.5 }, { inside: true, muffle: 0.5 }, { inside: true, muffle: 0.9 }];
    const heard = (first: Any, second: Any): Any => (([a.eye, b.eye] = [first, second]), s.adapter.underwaterEye!());
    expect([heard(null, null), heard(pond, null), heard(null, tar)]).toEqual([null, null, null]);
    expect([heard(pond, out), heard(out, tar)]).toEqual([out, out]);
    expect([heard(pond, tar), heard(tar, pond)]).toEqual([pond, pond]);
  });

  it('says whose part of the page is where, and where their pictures are now', () => {
    const [left, right, whole] = [LEFT, RIGHT, [0, 0, 1284, 720]].map(([x, y, w, h]) => ({ left: x, top: y, width: w, height: h }));
    const s = split({ born: (a) => Object.assign(a, { comes: true }) });
    s.frame();
    const alone = s.adapter.pictureParts!();
    expect(alone).toEqual([{ view: DEFAULT_VIEW_ID, part: whole, shown: whole }]);
    s.frame();
    expect(s.adapter.pictureParts!()).toBe(alone);
    // Who joins has a part once their picture is there.
    s.seat(1, 2);
    s.frame();
    expect(s.adapter.pictureParts!()).toEqual(alone);
    s.adapters.get('player-2').comes = false;
    s.frame();
    expect(s.adapter.pictureParts!()).toEqual([{ view: DEFAULT_VIEW_ID, part: left, shown: left }, { view: 'player-2', part: right, shown: right }]);
    // One shot for everybody: their parts are still theirs.
    s.views[DEFAULT_VIEW_ID] = { ...SHOT };
    s.views['player-2'] = { ...SHOT };
    s.frame();
    expect(s.adapter.pictureParts!()).toEqual([{ view: DEFAULT_VIEW_ID, part: left, shown: whole }, { view: 'player-2', part: right, shown: null }]);
  });

  it('one that rests goes along with the game now and then, the first time once it was seen whole', () => {
    // One shot for everybody from the start.
    const s = split({ players: 3, born: (a) => Object.assign(a, { lit: { ...a.lit, programs: 'waiting' } }) });
    for (const v of ['player-2', 'player-3', DEFAULT_VIEW_ID]) s.views[v] = { ...SHOT };
    expect(s.frame()).toEqual(['player-2', 'player-3', 'first']);
    expect(s.places()['player-2']).toBeNull();
    // What is not drawn is not waited for.
    expect(s.adapter.lightingState!().programs).toBe('waiting');
    for (const v of ['player-2', 'player-3']) s.adapters.get(v).lit.programs = 'settled';
    s.frame();
    s.adapters.get('first').exposure = 1.5;
    const drawn = Array.from({ length: 16 }, () => s.frame());
    expect(drawn.every((f) => f.at(-1) === 'first' && f.length <= 2)).toBe(true);
    expect(drawn.flatMap((f) => f.slice(0, -1)).sort()).toEqual(['player-2 goes along at 1.5', 'player-2 goes along at 1.5', 'player-3 goes along at 1.5', 'player-3 goes along at 1.5']);
    s.adapters.get('player-2').lit.programs = 'waiting';
    expect([s.adapter.lightingState!().programs, s.adapter.lastFrame!().drawCalls]).toEqual(['settled', 10]);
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
    // Each picture where it lies, the line between them, and what of the page nobody has.
    const three = split({ players: 3, screen: { three: 'quarters', line: 4, lineColor: '#ff0000' } });
    three.frame();
    three.adapter.captureScreenshot(4096);
    expect(three.made.find((e) => e.drawn.length > 1)?.drawn).toEqual([
      ['#ff0000', 0, 0, 2568, 1440],
      ['first', 0, 0, 1280, 716],
      ['player-2', 1288, 0, 1280, 716],
      ['player-3', 0, 724, 1280, 716],
      ['#000000', 1288, 724, 1280, 716],
    ]);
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
    expect(s.adapter.pictureParts!()).toBeNull();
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

describe('a screen that is one picture while its players are together', () => {
  const clip = (e: Any): string | undefined => /clip-path:([^;]+)/.exec(e.style.cssText)?.[1];
  const bars = (s: ReturnType<typeof split>): string[] => s.body.at(-1).children.map((c: Any) => c.style.cssText).filter((c: string) => c !== 'display:none;');

  it('has the first one\'s picture all over it, and the next is there beforehand', () => {
    const at = { open: 0, turn: 1 };
    const s = split({ players: 2, screen: { mode: 'dynamic' }, open: at });
    expect([s.frame(), s.frame()]).toEqual([['player-2', 'first'], ['first']]);
    expect(s.places()).toEqual({ first: WHOLE, 'player-2': null });
    expect(s.canvas.style.cssText).toBe('width:100%');
    const parts = s.adapter.pictureParts!()!;
    const page = { left: 0, top: 0, width: 1284, height: 720 };
    expect(parts.map((p) => [p.part.left, p.shown])).toEqual([[0, page], [644, null]]);
    expect(parts[0]!.cut).toEqual({ outline: [[0, 0], [1284, 0], [1284, 720], [0, 720]], window: page });
    // Which way the line would lie changes nothing while there is none.
    at.turn = 2;
    s.frame();
    expect(s.adapter.pictureParts!()).toBe(parts);
    expect(bars(s)).toEqual([]);
  });

  it('opens along the line once the other picture is all there, each view\'s middle on its way to its half\'s', () => {
    const at = { open: 0, turn: 0 };
    const s = split({ players: 2, screen: { mode: 'dynamic', line: 4, lineColor: '#ff0000' }, open: at });
    s.frame();
    const [first, second] = ['first', 'player-2'].map((v) => s.adapters.get(v));
    const aims = (): Any[] => [first, second].map((a) => a.rt.readCameraView([], []).aim).map(({ x, y }: Any) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
    s.frame();
    expect(aims()).toEqual([[0, 0], [0, 0]]);
    at.open = 0.05;
    s.frame();
    s.frame();
    // (Drawn at its place, not seen yet.)
    expect([s.places()['player-2'], clip(second.canvas)]).toEqual([null, undefined]);
    s.frame();
    expect(s.places()).toEqual({ first: WHOLE, 'player-2': [0, 0, 1284, 720] });
    expect(clip(second.canvas)).toBe('polygon(642px 0px,1284px 0px,1284px 720px,642px 720px)');
    expect(bars(s)).toEqual([expect.stringMatching(/^position:absolute;left:641\.9px;.*width:0\.2px;.*background:#ff0000;transform:rotate\(0rad\);$/)]);
    at.open = 1;
    s.frame();
    expect(aims()).toEqual([[-0.25, 0], [0.25, 0]]);
    // A quarter turn up: the second one is above.
    at.turn = Math.PI / 2;
    s.frame();
    expect(aims()).toEqual([[0, -0.25], [0, 0.25]]);
    expect(clip(second.canvas)).toBe('polygon(0px 0px,1284px 0px,1284px 360px,0px 360px)');
    const [mine, theirs] = s.adapter.pictureParts!()!;
    // Their parts for what is theirs of the interface stay where they are.
    const { window } = theirs!.cut!;
    expect([mine!.part.left, theirs!.part.left, mine!.shown!.top, theirs!.shown!.top, window.left, window.top].map(Math.round)).toEqual([0, 644, 360, 0, 0, -180]);
    // A place in the world is where that player's picture has it, all of which is the page's size.
    const out = [0, 0, 0];
    s.adapter.projectToScreen!({ entityId: 'a' }, out, 'player-2');
    expect(out).toEqual([0.5, 0.25, 1, 1]);
    s.adapter.projectToScreen!({ entityId: 'a' }, out);
    expect(out).toEqual([0.5, 0.25, 1, 0]);
  });

  it('has each picture drawn no further than its part, and the first one whole while the others are about to be one with it', () => {
    const at = { open: 0, turn: 0 };
    const s = split({ players: 2, screen: { mode: 'dynamic' }, open: at });
    const [LEFT_HALF, RIGHT_HALF] = [[[0, 0], [0.5, 0], [0.5, 1], [0, 1]], [[0.5, 0], [1, 0], [1, 1], [0.5, 1]]];
    s.frame();
    s.frame();
    const aim = (view: string): Any => s.adapters.get(view).rt.readCameraView([], []).aim;
    const seen = (): Any[] => ['first', 'player-2'].map((view) => aim(view).seen?.map((corner: number[]) => corner.map((v) => Math.round(v * 1e9) / 1e9)));
    // One picture for everybody: none of it is left out, of the ones that go along either.
    expect(seen()).toEqual([undefined, undefined]);
    // The other one is drawn at its place, but not seen yet.
    at.open = 0.05;
    s.frame();
    expect(seen()).toEqual([undefined, RIGHT_HALF]);
    s.frame();
    at.open = 1;
    s.frame();
    expect(seen()).toEqual([LEFT_HALF, RIGHT_HALF]);
    // The same one until the line has turned.
    const mine = aim('first').seen;
    s.frame();
    expect(aim('first').seen).toBe(mine);
    at.turn = Math.PI / 2;
    s.frame();
    expect(seen()).toEqual([[[1, 0.5], [1, 1], [0, 1], [0, 0.5]], [[0, 0], [1, 0], [1, 0.5], [0, 0.5]]]);
    // Closing: what the others hid is drawn again before it is seen.
    at.turn = 0;
    at.open = 0.4;
    s.frame();
    expect(seen()).toEqual([LEFT_HALF, RIGHT_HALF]);
    at.open = 0.2;
    s.frame();
    expect(seen()).toEqual([undefined, RIGHT_HALF]);
  });

  it('has the pictures as bright as the first one by the time they are one', () => {
    const at = { open: 1, turn: 0 };
    const s = split({ players: 2, screen: { mode: 'dynamic' }, open: at });
    s.adapters.get('first').exposure = 0.8;
    s.frame();
    const second = s.adapters.get('player-2');
    expect(second.near).toEqual([0.8, 0]);
    at.open = 0.25;
    s.frame();
    expect(second.near).toEqual([0.8, 0.75]);
    expect(s.adapters.get('first').near).toBeUndefined();
  });

  it('parts in haste: a picture that is late is shown as it is; together again, one is left', () => {
    const at = { open: 0, turn: Math.PI };
    const s = split({ players: 2, screen: { mode: 'dynamic' }, open: at });
    s.frame();
    s.frame();
    at.open = 1;
    s.frame();
    expect(clip(s.adapters.get('player-2').canvas)).toBe('polygon(0px 0px,642px 0px,642px 720px,0px 720px)');
    at.open = 0;
    expect(s.frame().at(-1)).toBe('first');
    expect([s.places()['player-2'], bars(s)]).toEqual([null, []]);
    s.adapter.dispose();
    expect([s.body, s.canvas.style.cssText]).toEqual([[s.canvas], 'width:100%']);
  });

  it('three have the parts of a split screen, with lines between them and nothing where nobody is', () => {
    vi.stubGlobal('document', page().doc);
    const s = split({ players: 3, screen: { mode: 'dynamic', three: 'quarters', line: 4, lineColor: '#ff0000' }, open: { open: 1, turn: 0 } });
    s.frame();
    expect(['player-2', 'player-3'].map((v) => clip(s.adapters.get(v).canvas))).toEqual(['polygon(642px 0px,1284px 0px,1284px 360px,642px 360px)', 'polygon(0px 360px,642px 360px,642px 720px,0px 720px)']);
    expect(bars(s)[0]).toContain('left:642px;top:360px;width:642px;height:360px;background:#000;opacity:1;');
    s.adapter.captureScreenshot(4096);
    const drawn = s.made.find((e) => e.drawn.length > 1)!.drawn;
    // The pictures one over the other, each further one cut to its part.
    expect(drawn.filter(([what]: Any[]) => ['first', 'player-2', 'clip', 'player-3'].includes(what))).toEqual([['first', 0, 0, 2568, 1440], ['clip'], ['player-2', 0, 0, 2568, 1440], ['clip'], ['player-3', 0, 0, 2568, 1440]]);
    expect(drawn.slice(1, 6)).toEqual([['moveTo', 1284, 0], ['lineTo', 2568, 0], ['lineTo', 2568, 720], ['lineTo', 1284, 720], ['clip']]);
    expect(drawn.filter(([what]: Any[]) => what === '#ff0000').length).toBe(4);
    vi.unstubAllGlobals();
  });
});
