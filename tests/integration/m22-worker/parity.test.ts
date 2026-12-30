/**
 * The simulation worker computes exactly what the page computes.
 *
 * A neutral side-view scene (every body locked to the plane z = 0) with most
 * of the simulation's moving parts — the character controller (the arcade
 * profile) on Rapier with health, collectibles, a patroller with a damaging
 * hitbox, a moving platform, a one-way shelf, a pressure plate and a door, and
 * a script that spawns collectibles on a timer, plays sounds and reads the
 * input — is
 * run twice through the production game host: once in the page (single
 * thread) and once in the simulation worker (a Node worker thread with the
 * same game-host worker core the browser bundles run). The same inputs go in;
 * a digest of every executed step's committed state (the game view, every
 * transform bit for bit, counters, hidden entities, the scene set, the save
 * state) must be identical at every step.
 *
 * - replay: a recorded input (per step) with frames of 0–3 steps each;
 * - live input: a per-step input function, one step per frame (the bot path);
 * - the worker frees the simulation on dispose (acknowledged), a physics
 *   memory past the limit stops the simulation instead of growing, and a
 *   tick that throws ends it with the page told;
 * - the page's frame driver one frame behind (animation frames driven by
 *   hand): a pause set on the page holds while frames computed before it
 *   land, the frame of the last tick before a stop is applied (its steps and
 *   digests are not lost), and the drawn alpha stays below 1 while the
 *   worker is late.
 */
import { describe, expect, it, vi } from 'vitest';

import { startRemoteSimulation } from '@thirdlight/game-host';
import { createPhysicsPort3D, physicsMemoryBytes3D } from '@thirdlight/physics-rapier';
import { physics3DConfigOf } from '@thirdlight/runtime';

import { FrameEncoder } from '../../../packages/game-host/src/sim-state';
import { behaviorModule, startHarness, startHereSimWorker, startNodeSimWorker, type Harness, type Mode } from './harness';

type Any = any;
const HZ = 120;
const DT = 1 / HZ;
const T = { rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const at = (x: number, y: number, z = 0) => ({ position: [x, y, z], ...T });
const SETTINGS = { run_speed: 5, jump_velocity: 8, gravity_y: -20, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
const PLANE = { axis: 'z', origin: 0 };
const box = (id: string, x: number, y: number, components: Record<string, unknown>) => ({ id, components: { transform: at(x, y), ...components } });

const PREFABS = [{ prefabId: 'token', displayName: 'Token', createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'box-0002', components: { transform: at(0, 0), box: { size: [0.4, 0.4, 0.1], material: { color: '#ffcc00' } }, collectible: { counter: 'items', size: [0.6, 0.6] } } }] }];

/** A script: a token ahead of the character every 0.75 s (at most 6), a sound on each, a sound on every jump press. */
const DIRECTOR = `
export default {
  instantiate() { return { made: 0 }; },
  step(state, ctx) {
    ctx.timers.every('drop', 0.75);
    if (ctx.timers.fired('drop') && state.made < 6 && ctx.spawn) {
      ctx.spawn('token', { position: [4 + state.made * 3, 1.2] });
      state.made += 1;
      ctx.audio && ctx.audio.play('asset-drop', { volume: 0.5 });
    }
    if (ctx.input.pressed('jump')) ctx.audio && ctx.audio.play('asset-hop');
  },
};
`;

function level(): { snapshot: Any; physics: Any } {
  const entities: Any[] = [
    { id: 'cam-main', components: { transform: at(0, 4, 12), camera: { type: 'perspective', fovY: 45, near: 0.1, far: 200 } } },
    { id: 'player-0001', components: { transform: at(0, 0.91), controller: { profile: 'arcade', plane: PLANE }, health: { max: 3 } } },
    { id: 'spawn-0001', components: { transform: at(0, 0.91), playerSpawn: {} } },
    box('floor-0001', 20, -0.5, { box: { size: [80, 1, 2], material: { color: '#888888' } }, collider: { shape: { type: 'box', hx: 40, hy: 0.5 } } }),
    box('token-0001', 2, 0.9, { collectible: { counter: 'items' } }),
    box('shard-0001', 9, 2.2, { collectible: { counter: 'items', amount: 5 } }),
    box('walker-0001', 11, 0.4, { patrol: { mode: 'waypoints', waypoints: [[-1.5, 0, 0], [1.5, 0, 0]], loop: true, speed: 1.5 }, hitbox: { size: [0.8, 0.8], damage: 1 } }),
    box('lift-0001', 20, 0.4, { box: { size: [2, 0.4, 2], material: { color: '#ffffff' } }, collider: { shape: { type: 'box', hx: 1, hy: 0.2 } }, mover: { waypoints: [[0, 1.5, 0]], speed: 1, mode: 'pingpong' } }),
    box('shelf-0001', 26, 1.2, { box: { size: [4, 0.2, 2], material: { color: '#ffffff' } }, collider: { shape: { type: 'box', hx: 2, hy: 0.1 }, oneWay: true } }),
    box('plate-0001', 30, 0.5, { switch: { mode: 'stand', signal: 'open', size: [1, 1] } }),
    box('door-0001', 34, 2, { box: { size: [0.6, 4, 2], material: { color: '#553311' } }, collider: { shape: { type: 'box', hx: 0.3, hy: 2 } }, mover: { waypoints: [[0, 4, 0]], speed: 4, mode: 'once', startOn: 'open' } }),
    box('box-director', 0, -5, { box: { size: [0.2, 0.2, 0.2], material: { color: '#ffffff' } }, behavior: { behaviorId: 'director', values: {} } }),
  ];
  return {
    snapshot: {
      snapshotId: 'parity@r1',
      projectId: 'parity',
      revision: 1,
      scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities },
      prefabs: PREFABS,
    },
    physics: physics3DConfigOf(entities, SETTINGS),
  };
}

/** A varied but valid input: runs right with pauses and turns, jumps (pressed → held … → released) now and then. */
function driveAt(s: number): { moveX: number; jump: 'none' | 'pressed' | 'held' | 'released' } {
  const moveX = s % 700 < 40 ? 0 : s % 500 < 30 ? -0.5 : s % 90 < 10 ? 0.3 : 1;
  // A valid jump chain: none → pressed → held* → released → none, a short or a long hold.
  const k = s % 150;
  const release = Math.floor(s / 150) % 3 === 0 ? 72 : 100;
  const jump = k === 60 ? 'pressed' : k > 60 && k < release ? 'held' : k === release ? 'released' : 'none';
  return { moveX, jump };
}

const RECORD_STEPS = 1500;
function recording(from: number): Any[] {
  const frames: Any[] = [];
  for (let s = from; s < from + RECORD_STEPS; s += 1) frames.push({ stepIndex: s, ...driveAt(s) });
  return frames;
}

/** Frame lengths in steps (0–3; a 0 is a display frame shorter than a step). */
const PATTERN = [1, 2, 1, 0, 3, 1, 1, 2, 0, 1];

async function run(mode: Mode, opts: { replay: boolean; varied: boolean }): Promise<{ h: Harness; digests: string[]; end: Any }> {
  const { snapshot, physics } = level();
  const h = await startHarness(mode, {
    snapshot,
    settings: SETTINGS,
    physics,
    behaviors: [behaviorModule('director', DIRECTOR)],
    digestSteps: true,
    ...(opts.replay
      ? { replay: recording(0) }
      : {
          input: {
            sample: (stepIndex: number) => ({ stepIndex, ...driveAt(stepIndex) }),
            sampleMenu: () => ({ confirm: false, mute: false, confirmNeedsRelease: false }),
            markConfirmConsumed: () => undefined,
            dispose: () => undefined,
          },
        }),
  });
  let now = 10;
  await h.tick(now); // the settle pre-roll
  let i = 0;
  while (h.digests.length < 1200) {
    const steps = opts.varied ? PATTERN[i++ % PATTERN.length]! : 1;
    // A frame of `steps` steps (plus a sub-step remainder, so alphas differ too).
    now += steps * DT + (opts.varied ? DT * 0.25 * ((i % 3) - 1) * 0.5 : 0);
    await h.tick(now);
  }
  const obs = h.host.observe();
  const end = {
    obs: obs.ok ? { ...obs.observation, sound: null } : obs,
    counters: h.rt.gameCounters(),
    hidden: [...h.rt.hiddenEntities()].sort(),
    spawned: h.rt.sceneSet().spawned.map((e: Any) => e.id),
    player: h.rt.getInterpolatedState().state.transforms.find((t: Any) => t.id === 'player-0001'),
    sounds: [...h.sounds],
  };
  return { h, digests: [...h.digests], end };
}

describe('identical results in the page and in the simulation worker', () => {
  it('a recorded replay: every step digest is equal (frames of 0–3 steps)', async () => {
    const a = await run('single', { replay: true, varied: true });
    const b = await run('worker', { replay: true, varied: true });
    try {
      expect(a.digests.length).toBeGreaterThanOrEqual(1200);
      // Every step changes the committed state (the digest is not a constant).
      expect(new Set(a.digests).size).toBeGreaterThan(1000);
      const n = Math.min(a.digests.length, b.digests.length);
      const firstDiff = a.digests.slice(0, n).findIndex((d, k) => d !== b.digests[k]);
      expect(firstDiff, `first differing step ${firstDiff}`).toBe(-1);
      expect(b.end).toEqual(a.end);
      // The run did exercise the moving parts.
      expect(a.end.counters.counters['items']).toBeGreaterThan(0);
      expect(a.end.counters.health).not.toBeNull();
      expect(a.end.counters.health.current).toBeLessThan(3);
      expect(a.end.spawned.length).toBeGreaterThan(0);
      expect(a.end.sounds).toContain('asset-drop');
      expect(a.end.sounds).toContain('asset-hop');
    } finally {
      await a.h.dispose();
      await b.h.dispose();
    }
  }, 120_000);

  it('live input, one step per frame (the bot path): every step digest is equal', async () => {
    const a = await run('single', { replay: false, varied: false });
    const b = await run('worker', { replay: false, varied: false });
    try {
      const n = Math.min(a.digests.length, b.digests.length);
      expect(n).toBeGreaterThanOrEqual(1200);
      const firstDiff = a.digests.slice(0, n).findIndex((d, k) => d !== b.digests[k]);
      expect(firstDiff, `first differing step ${firstDiff}`).toBe(-1);
      expect(b.end).toEqual(a.end);
    } finally {
      await a.h.dispose();
      await b.h.dispose();
    }
  }, 120_000);
});

describe('what is held in the view', () => {
  it('reaches the page from the worker as from its own simulation: where it is at both steps, and how far between them the view is drawn', async () => {
    const SWAY = `export default { instantiate() { return { n: 0 }; }, step(state, ctx) { state.n += 1; ctx.entity('tool-0001').set('viewAttach', { position: [0.2, state.n / 100, 0.5], fovY: 50 }); } };`;
    const entities = [
      { id: 'cam-0001', components: { transform: at(0, 1.6, 5), virtualCamera: { rig: 'fixed' }, behavior: { behaviorId: 'sway', values: {} } } },
      { id: 'tool-0001', components: { transform: at(9, 9), box: { size: [0.1, 0.1, 0.4], material: { color: '#888888' } }, viewAttach: { camera: 'cam-0001', position: [0.2, 0, 0.5] } } },
    ];
    const scene = { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities };
    const snapshot = { snapshotId: 'held@r1', projectId: 'held', revision: 1, scene, scenes: [{ sceneId: 'scene-main', start: true, entityIds: entities.map((e) => e.id) }] };
    const seen: Record<Mode, Any[]> = { single: [], worker: [] };
    for (const mode of ['single', 'worker'] as const) {
      const h = await startHarness(mode, { snapshot, settings: SETTINGS, physics: null, behaviors: [behaviorModule('sway', SWAY)] });
      try {
        let now = 10;
        await h.tick(now);
        for (const steps of [1.25, 1, 2.5, 0.5, 1]) {
          now += steps * DT;
          await h.tick(now);
          const p: number[] = [];
          const lens = h.rt.readCameraView!(p, []);
          seen[mode].push({ p, between: lens?.between, held: h.rt.cameraView!()?.held, hidden: [...h.rt.hiddenEntities!()] });
        }
      } finally {
        await h.dispose();
      }
    }
    const last = seen.single.at(-1);
    expect(last.p).toEqual([0, 1.6, 5]);
    expect(last.between).toBeGreaterThan(0);
    expect(last.between).toBeLessThan(1);
    // A hundredth of a metre a step: that far apart are the two places it is drawn between.
    expect(last.held).toMatchObject([{ id: 'tool-0001', fovY: 50 }]);
    expect(last.held[0].now[1] - last.held[0].was[1]).toBeCloseTo(0.01, 9);
    expect(last.hidden).toEqual([]);
    expect(seen.worker).toEqual(seen.single);
  }, 60_000);
});

describe('physics in the worker', () => {
  it('dispose frees the simulation in the worker (acknowledged before the worker ends)', async () => {
    const { snapshot, physics } = level();
    const node = await startNodeSimWorker();
    // What the worker answers, as the simulation reads it: the end comes from its `disposed` answer, not the fallback timer.
    const answers: unknown[] = [];
    const worker: typeof node = { ...node, listen: (onMessage) => node.listen((m) => { answers.push((m as { t?: unknown }).t); onMessage(m); }) };
    const remote = await startRemoteSimulation({ worker, init: { snapshot, settings: SETTINGS, physics, behaviors: { rows: [], urls: {}, enginePins: [] } }, input: null, driver: 'manual' });
    remote.runtimeFactory(() => undefined);
    await remote.tick(1);
    await remote.tick(1 + DT);
    await remote.dispose();
    // The worker answered `disposed` (runtime + Rapier world freed) by the time the wait ended.
    expect(answers).toContain('disposed');
    expect(remote.runtime.getInterpolatedState().ok).toBe(false);
  }, 60_000);

  it('a physics memory past the limit stops the simulation (it never grows without bound)', async () => {
    const { snapshot, physics } = level();
    const worker = await startNodeSimWorker();
    const logs: string[] = [];
    const remote = await startRemoteSimulation({ worker, init: { snapshot, settings: SETTINGS, physics, behaviors: { rows: [], urls: {}, enginePins: [] }, memoryCapBytes: 1 }, input: null, driver: 'manual', log: (_l, m) => logs.push(m) });
    remote.runtimeFactory(() => undefined);
    await remote.tick(1);
    expect(remote.failure?.code).toBe('physics_memory_limit');
    const step = remote.runtime.getDiagnostics();
    await remote.tick(2);
    expect(remote.runtime.getDiagnostics().ok && step.ok && remote.runtime.getDiagnostics().ok).toBe(true);
    // Stopped: no more steps.
    const d1 = remote.runtime.getDiagnostics();
    await remote.tick(3);
    const d2 = remote.runtime.getDiagnostics();
    expect(d1.ok && d2.ok && d2.diagnostics.stepIndex).toBe(d1.ok ? d1.diagnostics.stepIndex : -1);
    expect(logs.some((l) => l.includes('physics_memory_limit') || l.includes('past the'))).toBe(true);
    // The page reads a run that ended, not one that goes on.
    expect(d2.ok && d2.diagnostics.state).toBe('failed');
    await remote.dispose();
  }, 60_000);

  it('a tick that throws in the worker is answered as the run\'s end: the page never waits for a frame that will not come', async () => {
    const { snapshot, physics } = level();
    const logs: string[] = [];
    const worker = startHereSimWorker({ loadPhysics3D: () => Promise.resolve({ createPhysicsPort3D, physicsMemoryBytes3D } as Any) });
    const remote = await startRemoteSimulation({ worker, init: { snapshot, settings: SETTINGS, physics, behaviors: { rows: [], urls: {}, enginePins: [] } }, input: null, driver: 'manual', log: (_l, m) => logs.push(m) });
    remote.runtimeFactory(() => undefined);
    await remote.tick(1);
    const state = (): string => {
      const d = remote.runtime.getDiagnostics();
      return d.ok ? d.diagnostics.state : '';
    };
    expect(state()).toBe('running');
    const broken = vi.spyOn(FrameEncoder.prototype, 'encode').mockImplementationOnce(() => {
      throw new RangeError('no memory left');
    });
    try {
      await expect(remote.tick(1.1)).rejects.toThrow('no memory left');
    } finally {
      broken.mockRestore();
    }
    expect(state()).toBe('failed');
    expect(remote.failure).toEqual({ code: 'sim_tick_failed', message: 'no memory left' });
    const d = remote.runtime.getDiagnostics();
    expect(d.ok && d.diagnostics.errors.at(-1)).toMatchObject({ code: 'sim_tick_failed', message: 'no memory left' });
    expect(logs.filter((l) => l.includes('no memory left'))).toHaveLength(1);
    await remote.dispose();
  }, 60_000);
});

describe('the page draws one frame behind the worker (animation frames by hand)', () => {
  /** A hand-driven requestAnimationFrame: `frame()` runs the queued callback once. */
  const rafByHand = () => {
    const g = globalThis as Any;
    const saved = { raf: g.requestAnimationFrame, caf: g.cancelAnimationFrame };
    let queued: ((t: number) => void) | null = null;
    g.requestAnimationFrame = (cb: (t: number) => void) => {
      queued = cb;
      return 1;
    };
    g.cancelAnimationFrame = () => {
      queued = null;
    };
    return {
      frame: () => {
        const cb = queued;
        queued = null;
        cb?.(performance.now());
      },
      restore: () => {
        g.requestAnimationFrame = saved.raf;
        g.cancelAnimationFrame = saved.caf;
      },
    };
  };
  const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const start = async () => {
    const { snapshot, physics } = level();
    const worker = await startNodeSimWorker();
    const remote = await startRemoteSimulation({ worker, init: { snapshot, settings: SETTINGS, physics, behaviors: { rows: [], urls: {}, enginePins: [] }, digestSteps: true }, input: null, driver: 'raf' });
    return remote;
  };

  it('a pause set on the page holds while frames computed before it land; the alpha stays below 1 while the worker is late', async () => {
    const raf = rafByHand();
    const remote = await start();
    try {
      remote.runtimeFactory(() => undefined);
      for (let i = 0; i < 8; i += 1) {
        raf.frame();
        await settle(20);
      }
      expect(remote.runtime.isPaused).toBe(false);
      // A tick is in flight (sent by the last animation frame); its frame was computed unpaused.
      raf.frame();
      remote.runtime.setPaused!(true);
      for (let i = 0; i < 6; i += 1) {
        await settle(20);
        raf.frame();
        expect(remote.runtime.isPaused, `animation frame ${i} after the pause`).toBe(true);
      }
      remote.runtime.setPaused!(false);
      for (let i = 0; i < 6; i += 1) {
        await settle(20);
        raf.frame();
        expect(remote.runtime.isPaused, `animation frame ${i} after the resume`).toBe(false);
      }
      // 20 ms between animation frames is more than two steps: the drawn alpha stops short of the last step.
      for (let i = 0; i < 4; i += 1) {
        await settle(25);
        raf.frame();
        const a = remote.runtime.interpolationAlpha!;
        expect(a).toBeGreaterThanOrEqual(0);
        expect(a).toBeLessThan(1);
        const s = remote.runtime.getInterpolatedState();
        expect(s.ok && s.state.alpha < 1).toBe(true);
        // The second it draws by (the fluids' waves) is where its objects are: between those two steps.
        expect(remote.runtime.drawnSeconds).toBeCloseTo(s.ok ? (s.state.stepIndex - 1 + a) * DT : NaN, 9);
      }
    } finally {
      raf.restore();
      await remote.dispose();
    }
  }, 60_000);

  it('a picture that waited for the graphics card is begun once the frame of the last tick is here, not a moment before it', async () => {
    const raf = rafByHand();
    const remote = await start();
    try {
      /** What tells that the card is done with a picture, one after the other. */
      const done: (() => void)[] = [];
      remote.runtimeFactory(() => {
        remote.runtime.framePacing!({ nowMs: null, leastMs: null, ahead: 0, done: { then: (over: () => void) => done.push(over) } as unknown as PromiseLike<unknown> });
      });
      // (Until it knows how long an answer usually takes: the first is the slowest.)
      for (let i = 0; i < 100; i += 1) {
        raf.frame();
        await settle(5);
        done.shift()?.();
      }
      // Drawn, with a tick for the next; that one is asked for, and the card is done with this one at once.
      raf.frame();
      const { frames, framesWithoutWorkerFrame } = remote.pipeline();
      raf.frame();
      done.shift()!();
      expect(remote.pipeline().frames).toBe(frames);
      for (let i = 0; i < 100 && remote.pipeline().frames === frames; i += 1) await settle(1);
      expect(remote.pipeline()).toMatchObject({ frames: frames + 1, framesWithoutWorkerFrame });
      expect(remote.runtime.framePacing!().ahead!.forAnswer).toBe(1);
    } finally {
      raf.restore();
      await remote.dispose();
    }
  }, 60_000);

  it('the frame of the last tick before a stop is applied: its steps and digests are not lost', async () => {
    const raf = rafByHand();
    const remote = await start();
    try {
      remote.runtimeFactory(() => undefined);
      for (let i = 0; i < 10; i += 1) {
        raf.frame();
        await settle(20);
      }
      // The last animation frame sends a tick; the stop comes before its frame does.
      raf.frame();
      expect(remote.runtime.stop().ok).toBe(true);
      await remote.runtime.settled!();
      const worker = await remote.access.diagnostics();
      const page = remote.runtime.getDiagnostics();
      expect(worker.ok && page.ok).toBe(true);
      const steps = worker.ok ? worker.diagnostics.stepIndex : -1;
      expect(steps).toBeGreaterThan(12);
      // The page has every step the worker ran, and a digest for each digested one.
      expect(page.ok ? page.diagnostics.stepIndex : -1).toBe(steps);
      expect(remote.digests.length).toBe(steps);
      const before = remote.digests.length;
      await settle(50);
      expect(remote.digests.length).toBe(before);
    } finally {
      raf.restore();
      await remote.dispose();
    }
  }, 60_000);
});

describe('the frame profile in either threading mode', () => {
  /** A game of one-step frames for `frames` frames; the page's profile read after it. */
  async function profiled(mode: Mode, frames: number): Promise<{ h: Harness; profile: Any; from: number }> {
    const from = performance.timeOrigin + performance.now();
    const { snapshot, physics } = level();
    const h = await startHarness(mode, {
      snapshot,
      settings: SETTINGS,
      physics,
      behaviors: [behaviorModule('director', DIRECTOR)],
      input: { sample: (stepIndex: number) => ({ stepIndex, ...driveAt(stepIndex) }), sampleMenu: () => ({ confirm: false, mute: false, confirmNeedsRelease: false }), markConfirmConsumed: () => undefined, dispose: () => undefined },
    });
    let now = 10;
    for (let i = 0; i < frames; i++) await h.tick((now += DT));
    return { h, profile: h.host.profile!(), from };
  }

  it('in single-thread mode the steps are spans of the page\'s own frames', async () => {
    const { h, profile, from } = await profiled('single', 30);
    try {
      // This run's frames (the page's rings still hold the file's earlier runs).
      const page: Any[] = profile.threads.page.filter((f: Any) => f.start >= from);
      expect(page.length).toBeGreaterThanOrEqual(25);
      const names = new Set(page.flatMap((f) => f.spans.map((s: Any) => s.name)));
      for (const n of ['step', 'scripts', 'physics']) expect(names.has(n), n).toBe(true);
      expect(profile.threads.sim.filter((f: Any) => f.start >= from).length).toBe(0);
    } finally {
      await h.dispose();
    }
  }, 60_000);

  it('the worker\'s step spans arrive with the ticks that ran them, beside the page\'s own frames', async () => {
    const { h, profile, from } = await profiled('worker', 60);
    try {
      const sim: Any[] = profile.threads.sim.filter((f: Any) => f.start >= from);
      // One worker frame a tick, tagged with the tick it ran, in order.
      expect(sim.length).toBeGreaterThanOrEqual(55);
      const ticks = sim.map((f) => f.tick);
      expect(ticks.every((t, i) => i === 0 || t === ticks[i - 1] + 1)).toBe(true);
      expect(sim.every((f) => f.thread === 'sim')).toBe(true);
      // The simulation's stages, nested in their step, on the worker's thread only.
      const names = new Set(sim.flatMap((f) => f.spans.map((s: Any) => s.name)));
      for (const n of ['step', 'scripts', 'physics', 'camera', 'animation']) expect(names.has(n), n).toBe(true);
      const steps = sim.flatMap((f) => f.spans.filter((s: Any) => s.name === 'step'));
      expect(steps.length).toBeGreaterThanOrEqual(50);
      expect(sim.flatMap((f) => f.spans).filter((s: Any) => s.name === 'scripts').every((s: Any) => s.depth === 1)).toBe(true);
      // A frame's category sums are its spans' own times (none counted twice); the settle pre-roll's frame has more
      // spans than a frame keeps (they are counted, and summed, not kept).
      expect(sim.filter((f) => f.dropped > 0).length).toBeLessThanOrEqual(1);
      for (const f of sim.filter((x) => x.dropped === 0)) {
        const own = f.spans.reduce((n: number, s: Any) => n + s.selfMs, 0);
        const sums = Object.values(f.byCategory as Record<string, number>).reduce((n, v) => n + v, 0);
        expect(sums).toBeCloseTo(own, 3);
      }
      // The page's frames of this run (the ring still holds the last test's) have the host's stages, not steps.
      const page = profile.threads.page.filter((f: Any) => f.start >= from);
      expect(page.length).toBeGreaterThanOrEqual(55);
      expect(page.flatMap((f: Any) => f.spans).some((s: Any) => s.name === 'step')).toBe(false);
      expect(page.flatMap((f: Any) => f.spans).some((s: Any) => s.name === 'render frame')).toBe(true);
      expect(profile.budget.rows.some((r: Any) => r.thread === 'sim' && r.category === 'scripts' && r.budgetMs > 0)).toBe(true);
      expect(JSON.parse(JSON.stringify(profile))).toEqual(profile);
    } finally {
      await h.dispose();
    }
  }, 60_000);
});
