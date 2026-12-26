/**
 * The play-test runner's own rules — checking a spec, splitting
 * an input script into relay exercises (between frames, at every requested
 * observation step, within the relay's steps, frames and body bounds), and
 * the run loop over a backend (a restart first, hold on every exercise, one
 * play per threading mode, runs compared by their digests), against a
 * backend stand-in; a real run needs the headless editor (a browser).
 */
import { describe, expect, it } from 'vitest';

import { GAME_OBSERVE_UI_KEY_MAX_CHARS, GAME_OBSERVE_UI_VALUES_MAX, INPUT_RELAY_MAX_FRAMES, INPUT_RELAY_MAX_STEPS, fitGameObservation, fitGameObservationUiValues } from '@thirdlight/protocol';

import { checkPlaytestSpec, pickPath, runPlaytest, splitScript, splitWaits, type PlaytestBackend, type PlaytestFrame } from './playtest';

const walk = (stepOffset: number, steps: number): PlaytestFrame => ({ stepOffset, steps, actions: { move: { v: 1, p: 'none' } } });
const span = (fs: readonly PlaytestFrame[]): number => fs.reduce((n, f) => Math.max(n, f.stepOffset + (f.steps ?? 1)), 0);

describe('splitScript', () => {
  it('one exercise when it fits; a trailing gap is an empty frame', () => {
    const r = splitScript([walk(10, 20)], [40]);
    expect(r.ok && r.value).toEqual([{ start: 0, length: 40, frames: [walk(10, 20), { stepOffset: 30, steps: 10 }], observe: true }]);
  });

  it('ends an exercise at each observation step and re-bases the frames', () => {
    const r = splitScript([walk(0, 30), walk(50, 10)], [30]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.map((c) => [c.start, c.length, c.observe])).toEqual([
      [0, 30, true],
      [30, 30, true],
    ]);
    expect(r.value[1]!.frames).toEqual([walk(20, 10)]);
  });

  it('refuses an observation inside a frame\'s run', () => {
    const r = splitScript([walk(0, 30)], [10]);
    expect(r.ok).toBe(false);
  });

  it('long scripts: at most 7200 steps and 600 frames per exercise, split between frames, nothing lost', () => {
    const frames: PlaytestFrame[] = [];
    for (let i = 0; i < 2000; i += 1) frames.push(walk(i * 9, 5));
    const r = splitScript(frames, []);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    let at = 0;
    let n = 0;
    for (const c of r.value) {
      expect(c.start).toBe(at);
      expect(c.length).toBeLessThanOrEqual(INPUT_RELAY_MAX_STEPS);
      expect(c.frames.length).toBeLessThanOrEqual(INPUT_RELAY_MAX_FRAMES);
      expect(span(c.frames)).toBe(c.length);
      expect(JSON.stringify({ mode: 'exclusive-test', frames: c.frames, hold: true, restart: true }).length).toBeLessThanOrEqual(16_384);
      n += c.frames.filter((f) => f.actions !== undefined).length;
      at += c.length;
    }
    expect(n).toBe(2000);
    expect(at).toBe(span(frames));
    expect(r.value[r.value.length - 1]!.observe).toBe(true);
    expect(r.value.slice(0, -1).every((c) => !c.observe)).toBe(true);
  });

  it('a long frame of its own fits one exercise', () => {
    const r = splitScript([walk(0, 7000), walk(7000, 7200)], []);
    expect(r.ok && r.value.map((c) => [c.start, c.length])).toEqual([
      [0, 7000],
      [7000, 7200],
    ]);
  });
});

describe('splitWaits', () => {
  const wait = (stepOffset: number, name = 'welcome'): PlaytestFrame => ({ stepOffset, waitNet: { name } });
  it('a script without waits is one stretch, as splitScript splits it', () => {
    const r = splitWaits([walk(10, 20)], [40]);
    expect(r.ok && r.value).toEqual([{ chunks: (splitScript([walk(10, 20)], [40]) as { value: unknown }).value }]);
  });

  it('ends a stretch at each wait (observed only at requested steps), the frames after it counting from the wait', () => {
    const r = splitWaits([walk(0, 10), wait(10), walk(10, 5), wait(20, 'ready'), walk(25, 5)], [10, 17]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.map((g) => [g.wait?.name ?? null, g.chunks.map((c) => [c.start, c.length, c.observe])])).toEqual([
      ['welcome', [[0, 10, true]]],
      ['ready', [[0, 7, true], [7, 3, false]]],
      [null, [[0, 10, true]]],
    ]);
    expect(r.value[2]!.chunks[0]!.frames).toEqual([walk(5, 5)]);
  });

  it('a wait is a frame of its own after the first step; a script may end on one', () => {
    expect(splitWaits([wait(0)], []).ok).toBe(false);
    expect(checkPlaytestSpec({ frames: [{ stepOffset: 3, steps: 2, waitNet: { name: 'x' } } as PlaytestFrame] }).ok).toBe(false);
    expect(checkPlaytestSpec({ frames: [{ stepOffset: 3, waitNet: { name: 'x', maxSteps: 0 } }] }).ok).toBe(false);
    expect(checkPlaytestSpec({ frames: [walk(0, 3), { stepOffset: 3, waitNet: { name: 'x', endpoint: 'game', maxSteps: 60 } }] }).ok).toBe(true);
    const r = splitWaits([walk(0, 3), wait(3)], []);
    expect(r.ok && r.value.map((g) => g.chunks.length)).toEqual([1, 0]);
  });
});

describe('checkPlaytestSpec and pickPath', () => {
  it('an input script or a driver; bounded runs, threads, fields and steps', () => {
    expect(checkPlaytestSpec({}).ok).toBe(false);
    expect(checkPlaytestSpec({ frames: [walk(0, 1)], driver: () => null }).ok).toBe(false);
    expect(checkPlaytestSpec({ frames: [walk(0, 1)], runs: 9 }).ok).toBe(false);
    expect(checkPlaytestSpec({ frames: [walk(0, 1)], threads: 'all' as never }).ok).toBe(false);
    expect(checkPlaytestSpec({ frames: [walk(0, 10), walk(5, 1)] }).ok).toBe(false);
    expect(checkPlaytestSpec({ frames: [{ stepOffset: 0, moveX: 1 } as never] }).ok).toBe(false);
    expect(checkPlaytestSpec({ frames: [walk(0, 1)], observe: { fields: ['a b'] } }).ok).toBe(false);
    expect(checkPlaytestSpec({ driver: () => null, observe: { atSteps: [5] } }).ok).toBe(false);
    const ok = checkPlaytestSpec({ frames: [walk(0, 1)], threads: 'both', observe: { atSteps: [9, 3] } });
    expect(ok.ok && ok.value).toMatchObject({ threads: ['worker', 'single'], runs: 2, atSteps: [3, 9], fields: ['state', 'player', 'counters', 'scenes', 'ui.values'] });
  });

  it('reads dot paths (null when absent)', () => {
    const doc = { ui: { values: { t: { seen: 7 } } }, list: [{ a: 1 }] };
    expect(pickPath(doc, 'ui.values.t.seen')).toBe(7);
    expect(pickPath(doc, 'list.0.a')).toBe(1);
    expect(pickPath(doc, 'ui.nothing.here')).toBeNull();
  });
});

/** A backend over a fake game: each step adds its `move` value to x; the digest is x at the run step (optionally skewed per play). */
function fakeBackend(skew: (play: number, run: number) => number = () => 0) {
  const calls: string[] = [];
  let play = 0;
  let run = 0;
  let x = 0;
  let step = 0;
  let runStep = 0;
  let last: Record<string, unknown> | undefined;
  const backend: PlaytestBackend = {
    startPlay: async (body) => {
      play += 1;
      run = 0;
      calls.push(`start ${JSON.stringify(body)}`);
      return { status: 200, body: { ok: true, playSessionId: `play-${play}` } };
    },
    stopPlay: async (id) => {
      calls.push(`stop ${id}`);
      return { status: 200, body: { ok: true } };
    },
    inputRelay: async (_id, body) => {
      const frames = body['frames'] as PlaytestFrame[];
      calls.push(`exercise ${frames.length} frames${body['restart'] === true ? ' restart' : ''}${body['hold'] === true ? ' hold' : ''}`);
      if (body['restart'] === true) {
        run += 1;
        x = 0;
        runStep = 0;
      }
      const from = step + 1;
      for (let i = 0; i < span(frames); i += 1) {
        const f = frames.find((g) => g.stepOffset <= i && i < g.stepOffset + (g.steps ?? 1));
        x += Number((f?.actions?.['move'] as { v?: number } | undefined)?.v ?? 0);
        step += 1;
        runStep += 1;
      }
      last = { toStep: step, runStep, digest: `x${x + skew(play, run)}`, held: true };
      // The backend's count of typed characters (never the text).
      const typed = frames.reduce((n, f) => n + (f.text?.length ?? 0), 0);
      return { status: 200, body: { ok: true, appliedFromStep: from, appliedToStep: step, ...(typed > 0 ? { typed } : {}) } };
    },
    gameObserve: async () => ({ status: 200, body: { ok: true, state: 'running', simulation: { mode: play === 1 ? 'worker' : 'single' }, player: { x }, run: { runStep, digest: `x${x}`, ...(last !== undefined ? { lastInput: last } : {}) } } }),
    diagnostics: async () => ({ status: 200, body: { ok: true, diagnostics: { runtime: { errors: [] } } } }),
  };
  return { backend, calls };
}

describe('runPlaytest over a backend', () => {
  it('each threading mode one play; every run restarts first; every exercise holds; runs that agree are deterministic', async () => {
    const { backend, calls } = fakeBackend();
    const r = await runPlaytest(backend, 'p', { frames: [walk(0, 30), walk(40, 20)], threads: 'both', runs: 2, variables: { k: 1 }, observe: { atSteps: [35], fields: ['player.x'] } });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    expect(calls).toEqual([
      'start {"options":{"demo":false,"variables":{"k":1},"threads":"worker"}}',
      'exercise 2 frames restart hold',
      'exercise 1 frames hold',
      'exercise 2 frames restart hold',
      'exercise 1 frames hold',
      'stop play-1',
      'start {"options":{"demo":false,"variables":{"k":1},"threads":"single"}}',
      'exercise 2 frames restart hold',
      'exercise 1 frames hold',
      'exercise 2 frames restart hold',
      'exercise 1 frames hold',
      'stop play-2',
    ]);
    expect(r.deterministic).toBe(true);
    expect(r.runs.map((x) => [x.threads, x.run, x.simulation])).toEqual([
      ['worker', 1, 'worker'],
      ['worker', 2, 'worker'],
      ['single', 1, 'single'],
      ['single', 2, 'single'],
    ]);
    expect(r.runs[0]!.observations).toEqual([
      { runStep: 35, digest: 'x30', fields: { 'player.x': 30 } },
      { runStep: 60, digest: 'x50', fields: { 'player.x': 50 } },
    ]);
  });

  it('typed text rides in the frames; each run reports how many characters it typed, never the text', async () => {
    const { backend } = fakeBackend();
    const r = await runPlaytest(backend, 'p', { frames: [{ stepOffset: 0, text: 'hunter2' }, { stepOffset: 10, ui: ['down'], text: 'ab' }, walk(20, 5)], threads: 'worker', runs: 2 });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    expect(r.runs.map((x) => x.typed)).toEqual([9, 9]);
    expect(JSON.stringify(r).includes('hunter2')).toBe(false);
    const bad = await runPlaytest(backend, 'p', { frames: [{ stepOffset: 0, text: '' }] });
    expect(bad.ok).toBe(false);
  });

  it('a recording is the input script: its frames from the backend, run for as many steps as it spans; one input only', async () => {
    const { backend, calls } = fakeBackend();
    const asked: string[] = [];
    const withRecording: PlaytestBackend = {
      ...backend,
      recordingScript: async (file) => {
        asked.push(file);
        return { status: 200, body: { ok: true, file, frames: [{ stepOffset: 5, steps: 20, actions: { move: { v: 1, p: 'held' } } }], steps: 90, notReplayed: { ui: 1, commands: 0, dialogue: 0 } } };
      },
    };
    const r = await runPlaytest(withRecording, 'p', { recording: '.thirdlight/recordings/a.json', threads: 'worker', runs: 2, observe: { fields: ['player.x'] } });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    expect(asked).toEqual(['.thirdlight/recordings/a.json']);
    expect(r.input).toEqual({ kind: 'frames', frames: 2, steps: 90, exercises: 1 });
    expect(r.recording).toEqual({ file: '.thirdlight/recordings/a.json', notReplayed: { ui: 1, commands: 0, dialogue: 0 } });
    expect(r.runs.map((x) => x.observations.at(-1))).toEqual([
      { runStep: 90, digest: 'x20', fields: { 'player.x': 20 } },
      { runStep: 90, digest: 'x20', fields: { 'player.x': 20 } },
    ]);
    expect(calls.filter((c) => c.startsWith('exercise'))).toEqual(['exercise 2 frames restart hold', 'exercise 2 frames restart hold']);
    // A recording with frames too, or a backend that cannot read one, is refused before any play starts.
    const both = await runPlaytest(withRecording, 'p', { recording: 'a.json', frames: [walk(0, 1)] });
    expect(both).toMatchObject({ ok: false, error: { code: 'playtest_invalid' } });
    const unread = await runPlaytest({ ...backend }, 'p', { recording: 'a.json' });
    expect(unread).toMatchObject({ ok: false, error: { code: 'playtest_invalid' } });
    const missing = await runPlaytest({ ...backend, recordingScript: async () => ({ status: 400, body: { ok: false, error: { code: 'field_value', message: 'no file a.json in the game folder' } } }) }, 'p', { recording: 'a.json' });
    expect(missing).toMatchObject({ ok: false, error: { code: 'field_value' } });
  });

  it('a play-test of several: each frame carries everybody\'s input and who comes and goes; the play starts with who the test, or its recording, says', async () => {
    const { backend, calls } = fakeBackend();
    const frames: PlaytestFrame[] = [{ stepOffset: 0, roster: [{ op: 'join', slot: 2, name: 'Bo' }] }, { stepOffset: 5, steps: 10, actions: { move: { v: 1, p: 'held' } }, players: { '2': { gamepad: { axes: [1, 0] } } } }];
    const sent: PlaytestFrame[][] = [];
    const listening: PlaytestBackend = { ...backend, inputRelay: (id, body, wait) => (sent.push(body['frames'] as PlaytestFrame[]), backend.inputRelay(id, body, wait)) };
    const r = await runPlaytest(listening, 'p', { frames, players: 1, threads: 'worker', runs: 1 });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(calls[0]).toBe('start {"options":{"demo":false,"players":1,"threads":"worker"}}');
    expect(sent).toEqual([frames]);
    const began = [{ op: 'join', slot: 1, id: 'local-1', name: '', local: true }, { op: 'join', slot: 3, id: 'local-3', name: 'Cy', local: true }];
    const recorded: PlaytestBackend = { ...listening, recordingScript: async (file) => ({ status: 200, body: { ok: true, file, frames, steps: 15, notReplayed: {}, players: began } }) };
    expect((await runPlaytest(recorded, 'p', { recording: 'a.json', threads: 'worker', runs: 1 })).ok).toBe(true);
    expect((await runPlaytest(recorded, 'p', { recording: 'a.json', players: 2, threads: 'worker', runs: 1 })).ok).toBe(true);
    expect(calls.filter((c) => c.startsWith('start')).slice(1)).toEqual([`start {"options":{"demo":false,"players":${JSON.stringify(began)},"threads":"worker"}}`, 'start {"options":{"demo":false,"players":2,"threads":"worker"}}']);
    // What is no player and no input is refused before a play starts, with where it is.
    const refused = async (spec: Parameters<typeof checkPlaytestSpec>[0]): Promise<string> => {
      const c = checkPlaytestSpec(spec);
      return c.ok ? 'accepted' : c.message;
    };
    expect(await refused({ frames: [{ stepOffset: 0, players: { '0': {} } }] })).toContain('frames[0].players.0');
    expect(await refused({ frames: [{ stepOffset: 0, roster: [{ op: 'join' }] }] })).toContain('frames[0].roster');
    expect(await refused({ frames: [{ stepOffset: 0 }], players: 9 })).toContain('players:');
  });

  it('runs that disagree are reported', async () => {
    const { backend } = fakeBackend((play, run) => (play === 2 && run === 2 ? 1 : 0));
    const r = await runPlaytest(backend, 'p', { frames: [walk(0, 10)], threads: 'both', runs: 2 });
    expect(r.ok && r.deterministic).toBe(false);
    expect(r.ok && r.mismatches).toEqual(['single run 2: at run step 10 digest x11, the first run at 10 x10']);
  });

  it('a driver steps in lockstep: its first step restarts, its result and trace are the run\'s', async () => {
    const { backend, calls } = fakeBackend();
    const r = await runPlaytest(backend, 'p', {
      runs: 2,
      driver: async (game) => {
        let o = await game.observe();
        while ((o['player'] as { x: number }).x < 25) o = await game.step([walk(0, 10)]);
        game.log(`run ${game.run}`);
        return { x: (o['player'] as { x: number }).x };
      },
    });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    expect(calls.slice(0, 5)).toEqual(['start {"options":{"demo":false}}', 'exercise 1 frames restart hold', 'exercise 1 frames hold', 'exercise 1 frames hold', 'exercise 1 frames hold']);
    expect(r.deterministic).toBe(true);
    expect(r.runs.map((x) => [x.result, x.log, x.trace?.exercises])).toEqual([
      [{ x: 30 }, ['run 1'], 4],
      [{ x: 30 }, ['run 2'], 4],
    ]);
  });

  it('a game that starts paused is refused, and its play stopped', async () => {
    const { backend, calls } = fakeBackend();
    const paused: PlaytestBackend = { ...backend, gameObserve: async () => ({ status: 200, body: { ok: true, state: 'paused' } }) };
    const r = await runPlaytest(paused, 'p', { frames: [walk(0, 10)] });
    expect(r).toMatchObject({ ok: false, error: { code: 'playtest_paused' } });
    expect(calls[calls.length - 1]).toBe('stop play-1');
  });

  it('a game that fails ends the test with its error at once, before or during a run, and its play stopped', async () => {
    const error = { code: 'module_error', message: 'behavior "b" step threw: boom', stepIndex: 40 };
    for (const when of ['before', 'during', 'relay'] as const) {
      const { backend, calls } = fakeBackend();
      let exercised = false;
      let observes = 0;
      const failing: PlaytestBackend = {
        ...backend,
        inputRelay: async (id, body) => {
          exercised = true;
          // The run failed inside the exercise: it never completes and the relay times out.
          if (when === 'relay') return { status: 504, body: { ok: false, error: { code: 'input_relay_timeout', message: 'input relay timed out' } } };
          return backend.inputRelay(id, body, 1000);
        },
        // The run fails before it holds after the exercise: the observation says so (no lastInput held).
        gameObserve: async () => {
          observes++;
          return { status: 200, body: when === 'before' || exercised ? { ok: true, state: 'failed', error, run: { runStep: 3, digest: 'x' } } : { ok: true, state: 'running', run: { runStep: 0, digest: 'x' } } };
        },
      };
      const r = await runPlaytest(failing, 'p', { frames: [walk(0, 10)] });
      expect(r, when).toMatchObject({ ok: false, error: { code: 'playtest_game_failed', message: expect.stringContaining('boom') } });
      expect(r.ok === false && r.error.message, when).toContain(when === 'before' ? 'before the play-test began' : 'during the run');
      // At once: the observation that reads the failure ends it (one before the run, one more after the exercise), no polling until a timeout.
      expect(observes, when).toBe(when === 'before' ? 1 : 2);
      expect(calls[calls.length - 1]).toBe('stop play-1');
    }
  });

  it('observe.uiValues: every observation of a script run asks for those view model keys', async () => {
    const { backend, bodies, model } = viewModelBackend();
    const r = await runPlaytest(backend, 'p', { frames: [walk(0, 10)], runs: 1, observe: { uiValues: ['hub'], fields: ['ui.values.hub', 'ui.values.inv'] } });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    expect(r.runs[0]!.observations[0]!.fields).toEqual({ 'ui.values.hub': model['hub'], 'ui.values.inv': null });
    // Every observe after the start check carries the keys (the start's readiness check asks for nothing).
    expect(bodies.slice(1).length).toBeGreaterThan(0);
    expect(bodies.slice(1).every((b) => JSON.stringify(b['uiValues']) === '["hub"]')).toBe(true);
  });

  it('a driver reads named view model keys of a model far over the observation bound: observe({uiValues}) and wait(n, {uiValues})', async () => {
    const { backend, bodies, model } = viewModelBackend();
    const seen: Record<string, unknown>[] = [];
    const r = await runPlaytest(backend, 'p', {
      runs: 1,
      driver: async (game) => {
        const ui = (o: Record<string, unknown>): Record<string, unknown> => o['ui'] as Record<string, unknown>;
        seen.push(ui(await game.observe()));
        seen.push(ui(await game.observe({ uiValues: ['inv', 'hub'] })));
        seen.push(ui(await game.wait(5, { uiValues: ['hub', 'gone'] })));
        seen.push(ui(await game.wait(5)));
        return null;
      },
    });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(JSON.stringify(model).length).toBeGreaterThan(20_000);
    // Without keys the whole model is over the bound: only its key names.
    expect(seen[0]!['values']).toBeUndefined();
    expect(seen[0]!['valueKeys']).toEqual(Object.keys(model));
    expect(seen[1]!['values']).toEqual({ inv: model['inv'], hub: model['hub'] });
    expect(JSON.stringify((seen[1]!['values'] as Record<string, unknown>)['inv']).length).toBeGreaterThan(2_000);
    expect(seen[2]!['values']).toEqual({ hub: model['hub'] });
    expect(seen[2]!['valuesLeftOut']).toEqual([{ key: 'gone', reason: 'absent' }]);
    expect(seen[3]!['values']).toBeUndefined();
    expect(bodies.filter((b) => b['uiValues'] !== undefined).map((b) => b['uiValues'])).toContainEqual(['inv', 'hub']);
  });

  it('uiValues within the tl_game_observe limits, in the spec and in a driver call', async () => {
    const keys = (n: number, len = 3): string[] => Array.from({ length: n }, (_, i) => `k${i}`.padEnd(len, 'x'));
    expect(checkPlaytestSpec({ frames: [walk(0, 1)], observe: { uiValues: keys(GAME_OBSERVE_UI_VALUES_MAX) } }).ok).toBe(true);
    expect(checkPlaytestSpec({ frames: [walk(0, 1)], observe: { uiValues: keys(GAME_OBSERVE_UI_VALUES_MAX + 1) } }).ok).toBe(false);
    expect(checkPlaytestSpec({ frames: [walk(0, 1)], observe: { uiValues: keys(1, GAME_OBSERVE_UI_KEY_MAX_CHARS + 1) } }).ok).toBe(false);
    expect(checkPlaytestSpec({ frames: [walk(0, 1)], observe: { uiValues: [] } }).ok).toBe(false);
    for (const bad of [{ uiValues: keys(GAME_OBSERVE_UI_VALUES_MAX + 1) }, { uiValues: [''] }, { values: ['a'] }]) {
      const { backend } = viewModelBackend();
      const r = await runPlaytest(backend, 'p', { runs: 1, driver: async (game) => game.wait(1, bad as never) });
      expect(r, JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: 'playtest_driver_options' } });
    }
  });
});

/**
 * The fake game with a 20 KiB UI view model, observed as the play page bounds an observation: without `uiValues`
 * the model's values only while they fit 4 KiB (else its key names), with them those keys whatever its size.
 */
function viewModelBackend() {
  const { backend } = fakeBackend();
  const bodies: Record<string, unknown>[] = [];
  const model: Record<string, unknown> = {
    inv: Array.from({ length: 80 }, (_, i) => ({ item: `item-${i}`, n: i })),
    hub: { hp: 7, gold: 120 },
    chat: Array.from({ length: 64 }, (_, i) => `line ${i} `.repeat(40)),
  };
  const observeOf = async (id: string, body: Record<string, unknown>) => {
    bodies.push(body);
    const res = await backend.gameObserve(id, body);
    const o = res.body as Record<string, unknown>;
    const keys = body['uiValues'] as string[] | undefined;
    const whole = JSON.stringify(model).length <= 4096;
    const observed = { ...o, ui: whole ? { values: model } : { valueKeys: Object.keys(model) } };
    return { status: 200, body: keys === undefined ? fitGameObservation(observed) : fitGameObservationUiValues(observed, model, keys) };
  };
  return { backend: { ...backend, gameObserve: observeOf } as PlaytestBackend, bodies, model };
}

