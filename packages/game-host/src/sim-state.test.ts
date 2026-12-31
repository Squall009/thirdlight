/**
 * The page-side mirror of the simulation worker keeps its queued
 * sound and effect requests bounded like the runtime's own queues, so a page
 * that does not take them (scene mode, headless) never grows.
 */
import { describe, expect, it } from 'vitest';

import { createSimulationRegistry, instantiateRuntime, neutralFrame, type Runtime, type SpritePicture } from '@thirdlight/runtime';

import { FrameEncoder, FrameMirror, MIRROR_AUDIO_LIMIT, MIRROR_EFFECT_LIMIT } from './sim-state';
import { STEP_PAIR_STRIDE, TRANSFORM_STRIDE, type FrameState } from './sim-protocol';
import { NO_OBJECT } from './sim-rows';

const frame = (seq: number, audio: number, effects: number) => ({
  seq,
  stepIndex: seq,
  simTime: seq / 120,
  alpha: 0,
  frameCount: seq,
  state: 'running' as never,
  paused: false,
  debugHeld: false,
  audio: Array.from({ length: audio }, (_, i) => ({ assetId: `a${seq}-${i}`, volume: 1, stepIndex: seq })),
  effects: Array.from({ length: effects }, (_, i) => ({ id: `e${seq}-${i}` })),
});

describe('FrameMirror request queues', () => {
  it('stay bounded when nobody takes them (audio commands and effects: the newest 256)', () => {
    const m = new FrameMirror();
    for (let seq = 1; seq <= 100; seq += 1) m.apply(frame(seq, 5, 10) as never);
    expect(m.audio).toHaveLength(MIRROR_AUDIO_LIMIT);
    expect((m.audio[MIRROR_AUDIO_LIMIT - 1] as { assetId: string }).assetId).toBe('a100-4');
    expect(m.effects).toHaveLength(MIRROR_EFFECT_LIMIT);
    expect((m.effects[MIRROR_EFFECT_LIMIT - 1] as { id: string }).id).toBe('e100-9');
  });

  it('pass every request through when the page takes them each frame', () => {
    const m = new FrameMirror();
    let sounds = 0;
    let effects = 0;
    for (let seq = 1; seq <= 50; seq += 1) {
      m.apply(frame(seq, 3, 7) as never);
      sounds += m.audio.splice(0).length;
      effects += m.effects.splice(0).length;
    }
    expect(sounds).toBe(150);
    expect(effects).toBe(350);
  });
});

describe('FrameEncoder → FrameMirror: what scripts wrote', () => {
  it('hands the page the interactor values scripts wrote when they change, and their clearing', () => {
    const presses = new Map<string, { strength?: number }>();
    const rt = { getDiagnostics: () => ({ ok: false }), interpolationAlpha: 0, forEachInterpolated: () => true, writtenVisuals: () => ({ fogVolumes: new Map(), interactors: presses }) };
    const enc = new FrameEncoder({ shared: false });
    const m = new FrameMirror();
    expect(enc.encode(rt as never, 1, {}).state.interactors).toBeUndefined();
    presses.set('presser', { strength: 0.25 });
    const first = enc.encode(rt as never, 2, {}).state;
    expect(first.interactors).toEqual([['presser', { strength: 0.25 }]]);
    m.apply(first);
    expect(m.writtenVisuals().interactors.get('presser')).toEqual({ strength: 0.25 });
    // Unchanged: not sent again.
    expect(enc.encode(rt as never, 3, {}).state.interactors).toBeUndefined();
    presses.clear();
    const cleared = enc.encode(rt as never, 4, {}).state;
    expect(cleared.interactors).toEqual([]);
    m.apply(cleared);
    expect(m.writtenVisuals().interactors.size).toBe(0);
  });

  it('hands the page what sprites show: the whole picture first, then the step alone, and who is gone; nothing while nothing changes', () => {
    const picture = (step: number, direction: SpritePicture['direction'] = 'object'): SpritePicture => ({ sheet: 'hero', animation: 'walk', step, frame: null, direction });
    const pictures = new Map<string, SpritePicture>([['a', picture(0)], ['b', picture(2)]]);
    const looks = new Map<string, { tint?: string }>();
    const rt = { getDiagnostics: () => ({ ok: false }), interpolationAlpha: 0, forEachInterpolated: () => true, writtenVisuals: () => ({ fogVolumes: new Map(), interactors: new Map(), sprites: looks, pictures }) };
    const enc = new FrameEncoder({ shared: false });
    const m = new FrameMirror();
    let seq = 0;
    const send = () => {
      const s = structuredClone(enc.encode(rt as never, (seq += 1), {}).state);
      m.apply(s);
      return s;
    };
    expect(send().pictures).toEqual([['a', picture(0)], ['b', picture(2)]]);
    const shown = m.writtenVisuals().pictures!;
    const b = shown.get('b');
    expect(send().pictures).toBeUndefined();
    pictures.set('a', picture(1));
    expect(send().pictures).toEqual([['a', 1]]);
    expect(shown.get('a')).toEqual(picture(1));
    expect(shown.get('b')).toBe(b);
    pictures.set('a', picture(2, 'left'));
    pictures.delete('b');
    pictures.set('c', picture(0));
    looks.set('a', { tint: '#ff0000' });
    const last = send();
    expect(last.pictures).toEqual([['a', picture(2, 'left')], ['c', picture(0)], ['b', null]]);
    expect(last.sprites).toEqual([['a', { tint: '#ff0000' }]]);
    expect([...shown]).toEqual([['a', picture(2, 'left')], ['c', picture(0)]]);
    expect(m.writtenVisuals().sprites!.get('a')).toEqual({ tint: '#ff0000' });
    pictures.clear();
    looks.clear();
    expect(send()).toMatchObject({ pictures: [['a', null], ['c', null]], sprites: [] });
    expect(shown.size).toBe(0);
  });
});

describe('FrameEncoder → FrameMirror: what moved', () => {
  /** A runtime of `n` entities at x = their index; `moving` ones are pushed along x by `t`. */
  const runtime = (n: number) => {
    const s = { t: 0, moving: new Set<number>() };
    const rt = {
      getDiagnostics: () => ({ ok: false }),
      interpolationAlpha: 0,
      forEachInterpolated: (visit: (id: string, p: number[], r: number[], sc: number[]) => void) => {
        for (let i = 0; i < n; i += 1) visit(`e${i}`, [i + (s.moving.has(i) ? s.t : 0), 0, 0], [0, 0, 0, 1], [1, 1, 1]);
        return true;
      },
    };
    return { s, rt };
  };
  const taken = (m: FrameMirror, n: number): number[] => {
    const out: number[] = [];
    m.takeMoved((i) => out.push(i), n);
    return out;
  };

  for (const shared of [false, true]) {
    it(`hands the presenter only the entities that moved (${shared ? 'shared memory' : 'messages'})`, () => {
      const { s, rt } = runtime(40);
      const enc = new FrameEncoder({ shared });
      const m = new FrameMirror();
      // The first frame: every entity.
      m.apply(enc.encode(rt as never, 1, {}).state);
      expect(taken(m, 40)).toHaveLength(40);
      // Nothing moves: nothing to place.
      m.apply(enc.encode(rt as never, 2, {}).state);
      expect(taken(m, 40)).toEqual([]);
      // Two move, over two frames before the presenter reads: both, once.
      s.moving = new Set([3, 17]);
      s.t = 1;
      m.apply(enc.encode(rt as never, 3, {}).state);
      s.t = 2;
      m.apply(enc.encode(rt as never, 4, {}).state);
      expect(taken(m, 40).sort((a, b) => a - b)).toEqual([3, 17]);
      expect(m.xf[17 * STEP_PAIR_STRIDE + TRANSFORM_STRIDE]).toBe(19);
      // Most of them move (a full transform buffer goes): still only those.
      s.moving = new Set(Array.from({ length: 30 }, (_, i) => i));
      s.t = 3;
      m.apply(enc.encode(rt as never, 5, {}).state);
      expect(taken(m, 40)).toHaveLength(30);
      expect(m.xf[29 * STEP_PAIR_STRIDE + TRANSFORM_STRIDE]).toBe(32);
    });
  }
});

describe('FrameEncoder → FrameMirror: what comes and goes', () => {
  /** A runtime whose entities are `at` (id → x), in the order they came. */
  const runtime = (at: Map<string, number>) => ({
    getDiagnostics: () => ({ ok: false }),
    interpolationAlpha: 0,
    forEachInterpolated: (visit: (id: string, p: number[], r: number[], sc: number[]) => void) => {
      for (const [id, x] of at) visit(id, [x, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
      return true;
    },
  });
  const drawn = (m: FrameMirror): [string, number][] => {
    const p = [0, 0, 0];
    return m.rows.ids.flatMap((id, i): [string, number][] => {
      if (id === NO_OBJECT) return [];
      m.readRow(i, p, [0, 0, 0, 1], [1, 1, 1]);
      return [[id, p[0]!]];
    });
  };
  const placed = (m: FrameMirror): string[] => {
    const out: string[] = [];
    m.takeMoved((i) => out.push(m.rows.ids[i]!), m.rowCount());
    return out;
  };

  for (const shared of [false, true]) {
    it(`tells the page of those alone, and it has every one where the runtime has it (${shared ? 'shared memory' : 'messages'})`, () => {
      const at = new Map(Array.from({ length: 300 }, (_, i): [string, number] => [`e${i}`, i]));
      const rt = runtime(at);
      const enc = new FrameEncoder({ shared });
      const m = new FrameMirror();
      let seq = 0;
      const frame = (): FrameState => {
        const { state } = enc.encode(rt as never, (seq += 1), {});
        m.apply(state);
        expect(drawn(m)).toEqual([...at]);
        expect([...m.rows.index].map(([id, i]) => m.rows.ids[i] === id)).not.toContain(false);
        expect(m.rows.index.size).toBe(at.size);
        return state;
      };
      frame();
      expect(placed(m)).toHaveLength(300);
      // Two come, one of the first goes and one moves: the page places the two and the one that moved.
      at.set('a', 1000).set('b', 1001).delete('e5');
      at.set('e7', 70);
      expect(frame().rows).toEqual({ gone: [5], from: 300, ids: ['a', 'b'] });
      expect(placed(m)).toEqual(['e7', 'a', 'b']);
      // Nothing changes: nothing is told.
      expect(frame().rows).toBeUndefined();
      expect(placed(m)).toEqual([]);
      // One goes and comes again at once, where it was: it is new.
      at.delete('a');
      at.set('a', 1000);
      expect(frame().rows).toEqual({ gone: [300], from: 302, ids: ['a'] });
      expect(placed(m)).toEqual(['a']);
      // What came last goes before the page looked: it places nothing.
      at.set('c', 5);
      frame();
      at.delete('c');
      frame();
      expect(placed(m)).toEqual([]);
      // Many come and go for long: the rows do not grow with it, and the level's own are never told again.
      for (let i = 0; i < 2000; i += 1) {
        at.set(`s${i}`, i);
        if (i >= 20) at.delete(`s${i - 20}`);
        if (i % 7 === 0) at.set('e9', i);
        const { rows } = frame();
        expect(rows!.from).toBeGreaterThan(290);
        expect(placed(m).length).toBeLessThan(40);
      }
      expect(m.rowCount()).toBeLessThan(500);
      // Another level takes its place.
      at.clear();
      for (let i = 0; i < 10; i += 1) at.set(`n${i}`, i);
      frame();
      expect(placed(m)).toEqual([...at.keys()]);
      at.clear();
      frame();
      expect(placed(m)).toEqual([]);
      frame();
    });
  }

  it('what moved between two steps before it went is not drawn on, and what takes its row starts anew', () => {
    const at = new Map([['a', 0], ['b', 1]]);
    let x = 0;
    const t = (v: number) => ({ position: [v, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
    const rt = {
      getDiagnostics: () => ({ ok: false }),
      interpolationAlpha: 0,
      interpolationRate: 1,
      forEachStepPair: (visit: (id: string, prev: unknown, curr: unknown) => void) => {
        for (const [id, v] of at) visit(id, t(v), t(id === 'b' ? v + x : v));
        return true;
      },
    };
    const enc = new FrameEncoder({ shared: false });
    const m = new FrameMirror();
    m.apply(enc.encode(rt as never, 1, {}).state, 0);
    placed(m);
    x = 1;
    m.apply(enc.encode(rt as never, 2, {}).state, 0);
    placed(m);
    m.present(0.004);
    expect(placed(m)).toEqual(['b']);
    // It goes, and one that stands still comes into its row.
    at.delete('b');
    at.set('c', 9);
    m.apply(enc.encode(rt as never, 3, {}).state, 0.008);
    expect(placed(m)).toEqual(['c']);
    m.present(0.012);
    expect(placed(m)).toEqual([]);
  });
});

describe('FrameMirror draws between the last two steps by the page clock', () => {
  const DT = 1 / 120;
  /** A runtime of 3 entities: e0 stands, e1 moves +1 per step along x, e2 moved only at the step before. */
  const runtime = () => {
    const s = { step: 0, alpha: 0.25, rate: 1 };
    const t = (x: number) => ({ position: [x, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number], scale: [1, 1, 1] as [number, number, number] });
    const rt = {
      getDiagnostics: () => ({ ok: false }),
      get interpolationAlpha() {
        return s.alpha;
      },
      get interpolationRate() {
        return s.rate;
      },
      forEachStepPair: (visit: (id: string, p: unknown, c: unknown) => void) => {
        visit('e0', t(5), t(5));
        visit('e1', t(s.step - 1), t(s.step));
        visit('e2', t(s.step === 1 ? 0 : 7), t(7));
        return true;
      },
    };
    return { s, rt };
  };
  const xAt = (m: FrameMirror, i: number): number => {
    const p = [0, 0, 0];
    m.readRow(i, p, [0, 0, 0, 1], [1, 1, 1]);
    return p[0]!;
  };

  it("draws the worker's own alpha at the frame's time, then moves on by the clock and stops at the last step", () => {
    const { s, rt } = runtime();
    const enc = new FrameEncoder({ shared: false });
    const m = new FrameMirror();
    m.stepSeconds = DT;
    s.step = 4;
    const state = enc.encode({ ...rt, diagnosticsHead: () => ({ state: 'running', stepIndex: 4, simTime: 4 * DT, frameCount: 4, errorCount: 0, clockAhead: 90 }) } as never, 1, {}).state;
    expect(state.rate).toBe(1);
    m.apply(state, 10);
    m.present(10);
    expect(m.alpha).toBe(0.25);
    expect(xAt(m, 1)).toBeCloseTo(3.25, 12);
    // Half a step later (no new frame from the worker): half a step further.
    m.present(10 + DT / 2);
    expect(m.alpha).toBeCloseTo(0.75, 12);
    expect(xAt(m, 1)).toBeCloseTo(3.75, 12);
    // What goes by the clock alone is drawn as far on: by a clock another machine keeps, here 90 s ahead.
    expect(m.drawnSeconds).toBeCloseTo(90 + 3.75 * DT, 9);
    // Past the last finished step it waits there (never ahead of the simulation), the alpha just below 1.
    m.present(10 + DT * 3);
    expect(m.alpha).toBeLessThan(1);
    expect(m.alpha).toBeGreaterThan(0.999999);
    expect(xAt(m, 1)).toBeCloseTo(4, 6);
    expect(xAt(m, 0)).toBe(5);
  });

  it('a paused or held simulation (rate 0) draws its frame as it is', () => {
    const { s, rt } = runtime();
    const enc = new FrameEncoder({ shared: false });
    const m = new FrameMirror();
    m.stepSeconds = DT;
    s.step = 2;
    s.alpha = 0;
    s.rate = 0;
    m.apply(enc.encode(rt as never, 1, {}).state, 10);
    m.present(11);
    expect(m.alpha).toBe(0);
    expect(xAt(m, 1)).toBe(2);
  });

  it('hands the presenter the rows between two different steps on every draw the alpha moved, the others once', () => {
    const { s, rt } = runtime();
    const enc = new FrameEncoder({ shared: false });
    const m = new FrameMirror();
    m.stepSeconds = DT;
    const taken = (): number[] => {
      const out: number[] = [];
      m.takeMoved((i) => out.push(i), m.rowCount());
      return out.sort((a, b) => a - b);
    };
    s.step = 1;
    m.apply(enc.encode(rt as never, 1, {}).state, 10);
    m.present(10);
    expect(taken()).toEqual([0, 1, 2]);
    // Next draw, no new frame: the moving rows again (e2's steps differ at step 1), the standing one not.
    m.present(10 + DT / 4);
    expect(taken()).toEqual([1, 2]);
    // The same alpha again: nothing.
    m.present(10 + DT / 4);
    expect(taken()).toEqual([]);
    // A new step where e2's two steps are equal: e2 is placed once more, then left alone.
    s.step = 2;
    m.apply(enc.encode(rt as never, 2, {}).state, 11);
    m.present(11);
    expect(taken()).toEqual([1, 2]);
    m.present(11 + DT / 4);
    expect(taken()).toEqual([1]);
  });
});

describe('FrameEncoder: the diagnostics a frame reads', () => {
  /** A real runtime of one camera, its full diagnostics builds counted. */
  const runtime = () => {
    const now = { t: 0 };
    const res = instantiateRuntime({
      snapshot: { snapshotId: 'diag@r1', projectId: 'diag', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities: [{ id: 'cam-main', components: { transform: { position: [0, 4, 12], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, camera: { type: 'perspective', fovY: 45, near: 0.1, far: 100 } } }] } },
      registry: createSimulationRegistry(),
      modules: [],
      actions: { sample: (i: number) => neutralFrame(i) },
      settings: {},
      clock: () => now.t,
      driver: { kind: 'manual' },
    } as never);
    if (!res.ok) throw new Error(`instantiate failed: ${JSON.stringify(res.error)}`);
    const rt: Runtime = res.runtime;
    const builds = { n: 0 };
    const real = rt.getDiagnostics.bind(rt);
    rt.getDiagnostics = () => {
      builds.n += 1;
      return real();
    };
    expect(rt.start().ok).toBe(true);
    return { rt, now, builds, real };
  };

  it('every frame carries the step, time and state; the full set (every voxel world walked) is built only on the frames that send it', () => {
    const { rt, now, builds, real } = runtime();
    const enc = new FrameEncoder({ shared: false });
    const sent: number[] = [];
    for (let seq = 1; seq <= 180; seq += 1) {
      now.t += 1 / 30;
      expect(rt.tick(now.t).ok).toBe(true);
      const { state } = enc.encode(rt, seq, {});
      const d = real();
      if (!d.ok) throw new Error('diagnostics failed');
      expect([state.stepIndex, state.simTime, state.frameCount, state.state]).toEqual([d.diagnostics.stepIndex, d.diagnostics.simTime, d.diagnostics.frameCount, d.diagnostics.state]);
      if (state.diag !== undefined) sent.push(seq);
    }
    // The first frame, then once every 60 frames.
    expect(sent).toEqual([1, 61, 121]);
    expect(builds.n).toBe(sent.length);
    // Asked for, and on a change of state: the next frame sends them (built for it).
    enc.wantDiagnostics();
    expect(enc.encode(rt, 181, {}).state.diag).toBeDefined();
    expect(rt.stop().ok).toBe(true);
    const stopped = enc.encode(rt, 182, {}).state;
    expect(stopped.diag?.state).toBe(stopped.state);
    expect(stopped.state).not.toBe('running');
    expect(enc.encode(rt, 183, {}).state.diag).toBeUndefined();
    expect(builds.n).toBe(sent.length + 2);
  });
});

describe('FrameEncoder: the diagnostics are gathered after an answer', () => {
  const rig = () => {
    const seen = { reads: 0, errorCount: 0 };
    const rt = {
      diagnosticsHead: () => ({ state: 'running', errorCount: seen.errorCount }),
      getDiagnostics: () => ({ ok: true, diagnostics: { state: 'running', errorCount: seen.errorCount, read: (seen.reads += 1) } }),
      interpolationAlpha: 0,
      forEachInterpolated: () => true,
      writtenVisuals: () => ({ fogVolumes: new Map(), interactors: new Map() }),
    } as never;
    return { seen, rt, enc: new FrameEncoder({ shared: false }) };
  };

  it('no answer of a steady game reads them itself; they still go out now and then', () => {
    const { seen, rt, enc } = rig();
    enc.encode(rt, 1, {});
    let sent = 0;
    let readInAnswer = 0;
    for (let seq = 2; seq <= 301; seq += 1) {
      const before = seen.reads;
      if (enc.encode(rt, seq, {}).state.diag !== undefined) sent += 1;
      readInAnswer += seen.reads - before;
      enc.gatherDiagnostics(rt);
    }
    expect(readInAnswer).toBe(0);
    expect(sent).toBe(5);
  });

  it('a new error is read at once, not taken from what was gathered before it', () => {
    const { seen, rt, enc } = rig();
    enc.encode(rt, 1, {});
    let seq = 2;
    while (!enc.gatherDiagnostics(rt)) enc.encode(rt, seq++, {});
    seen.errorCount = 1;
    expect(enc.encode(rt, seq, {}).state.diag).toMatchObject({ errorCount: 1 });
  });
});
