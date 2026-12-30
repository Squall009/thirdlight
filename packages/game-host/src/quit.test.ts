/**
 * Host quit ordering, save waiting, refusal counting, and worker frame carry-through.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBehaviorModuleSpec, createSimulationRegistry, instantiateRuntime, registerSimulationModule, type RuntimeSnapshot } from '@thirdlight/runtime';

import { createGameAudioOwner } from './audio';
import { createGameHost, QUIT_SAVE_WAIT_MS, type HostInputOwner } from './host';
import { FrameEncoder, FrameMirror } from './sim-state';
import type { ProjectSaveBackend } from './project-saves';

function fakeDom() {
  const mk = () => ({
    textContent: '',
    style: { cssText: '' },
    appendChild: () => undefined,
    remove: () => undefined,
    setAttribute: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  return { dom: { createElement: mk }, container: mk() };
}

function fakeInput(): HostInputOwner {
  return {
    sample: (stepIndex) => ({ stepIndex, actions: {} }),
    sampleMenu: () => ({ pause: false, confirm: false, back: false, mute: false, confirmNeedsRelease: false, confirmDevice: null, suppressKeyboardJump: false, suppressGamepadJump: false }),
    markConfirmConsumed: () => undefined,
    dispose: () => undefined,
  };
}

function quitterRuntime(canQuit: boolean) {
  let savedAndQuit = false;
  const artifact = {
    behaviorId: 'quitter',
    sourceDigest: 'a'.repeat(64),
    manifestDigest: 'b'.repeat(64),
    outputDigest: 'c'.repeat(64),
    ownedTransforms: [],
    requiredModules: [],
    enginePins: [],
    namespace: {
      default: {
        step: (_s: unknown, ctx: { phase: string; stepIndex: number; saves?: { save(slot: number, meta?: { title?: string }): unknown }; app: { canQuit: boolean; quit(): unknown } }) => {
          if (ctx.phase !== 'intent' || savedAndQuit) return;
          if (ctx.stepIndex === 1) {
            savedAndQuit = true;
            ctx.saves?.save(1, { title: 'quit-slot' });
            ctx.app.quit();
          }
        },
      },
    },
  } as never;
  const spec = createBehaviorModuleSpec({ declaration: { properties: [] } as never, artifact });
  const registry = createSimulationRegistry();
  registerSimulationModule(registry, spec.id, spec);
  const snapshot: RuntimeSnapshot = {
    snapshotId: 'quit-0001@r1',
    projectId: 'quit-0001',
    revision: 1,
    saveSchema: { version: 1, slots: 3 },
    scene: {
      schemaVersion: 4,
      sceneId: 'scene-main',
      revision: 1,
      entities: [
        {
          id: 'driver',
          components: {
            transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
            behavior: { behaviorId: 'quitter', values: {} },
          },
        },
      ],
    },
  } as unknown as RuntimeSnapshot;
  return { spec, registry, snapshot, canQuit };
}

function makeHost(opts: { canQuit: boolean; backend: ProjectSaveBackend; onClose: () => void }) {
  const { dom, container } = fakeDom();
  const q = quitterRuntime(opts.canQuit);
  let onFrame: (() => void) | undefined;
  let now = 0;
  let rtRef: ReturnType<typeof instantiateRuntime> | null = null;
  const audio = createGameAudioOwner({ contextFactory: undefined });
  const host = createGameHost({
    snapshot: q.snapshot,
    settings: { gravity_y: -9.8, run_speed: 6, jump_velocity: 6, max_fall_speed: 20, ground_accel: 20, air_accel: 10 } as never,
    buildId: 'test-build',
    document: dom as never,
    container: container as never,
    input: fakeInput(),
    audio,
    adapter: () => null,
    readArtifact: async () => new ArrayBuffer(0),
    projectSaveBackend: opts.backend,
    canQuit: opts.canQuit,
    closeWindow: opts.onClose,
    runtimeFactory: (frame) => {
      onFrame = frame;
      const res = instantiateRuntime({
        snapshot: q.snapshot,
        registry: q.registry,
        modules: [q.spec.id],
        actions: fakeInput(),
        settings: {},
        driver: { kind: 'manual' },
        clock: () => now,
        onFrame: frame,
        canQuit: opts.canQuit,
      } as never);
      rtRef = res;
      if (!res.ok) return { ok: false, error: { code: res.error.code, message: res.error.message } };
      res.runtime.start();
      return { ok: true, runtime: res.runtime };
    },
  });
  return {
    host,
    tick: (dt: number) => {
      now += dt;
      if (rtRef?.ok) rtRef.runtime.tick(now);
    },
    triggerFrame: () => onFrame?.(),
  };
}

const flushMicrotasks = async (n = 8) => {
  for (let i = 0; i < n; i += 1) await Promise.resolve();
};

afterEach(() => {
  vi.useRealTimers();
});

describe('game host quit ordering', () => {
  it('waits for a late save write to settle before closing the window once', async () => {
    const map = new Map<string, string>();
    const events: string[] = [];
    let releaseWrite!: () => void;
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const backend: ProjectSaveBackend = {
      kind: 'indexeddb',
      read: async (keys) => keys.map((k) => map.get(k) ?? null),
      write: async (puts, removes) => {
        events.push('write-start');
        await writeGate;
        for (const [k, v] of Object.entries(puts)) map.set(k, v);
        for (const k of removes) map.delete(k);
        events.push('write-done');
      },
    };
    let closes = 0;
    const { host, tick } = makeHost({
      canQuit: true,
      backend,
      onClose: () => {
        closes += 1;
        events.push('close');
      },
    });
    expect(host.mount()).toEqual({ ok: true });
    await host.projectSaves?.start();
    tick(0);
    tick(0.05);
    await flushMicrotasks();
    expect(closes).toBe(0);
    expect(events).toContain('write-start');
    expect(events).not.toContain('close');

    releaseWrite();
    await flushMicrotasks(16);
    expect(closes).toBe(1);
    expect(events).toEqual(['write-start', 'write-done', 'close']);
    expect([...map.keys()].some((k) => k.endsWith(':slot:1:meta'))).toBe(true);
    expect(host.app?.()).toEqual({ quitRefused: 0, quitSaveTimeouts: 0 });
    host.dispose();
  });

  it('closes once at QUIT_SAVE_WAIT_MS and counts quitSaveTimeouts when a save write never settles', async () => {
    vi.useFakeTimers();
    const backend: ProjectSaveBackend = {
      kind: 'indexeddb',
      read: async (keys) => keys.map(() => null),
      write: () => new Promise<void>(() => undefined),
    };
    let closes = 0;
    const { host, tick } = makeHost({
      canQuit: true,
      backend,
      onClose: () => {
        closes += 1;
      },
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(host.mount()).toEqual({ ok: true });
      await host.projectSaves?.start();
      tick(0);
      tick(0.05);
      await flushMicrotasks();
      expect(closes).toBe(0);

      await vi.advanceTimersByTimeAsync(QUIT_SAVE_WAIT_MS - 1);
      expect(closes).toBe(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(closes).toBe(1);
      expect(host.app?.()).toEqual({ quitRefused: 0, quitSaveTimeouts: 1 });
      host.dispose();
    } finally {
      warn.mockRestore();
    }
  });

  it('refuses quit and counts quitRefused when canQuit is false', () => {
    let closes = 0;
    const { host } = makeHost({
      canQuit: false,
      backend: { kind: 'memory', read: async (keys) => keys.map(() => null), write: async () => undefined },
      onClose: () => {
        closes += 1;
      },
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(host.mount()).toEqual({ ok: true });
      const r = host.quit?.();
      expect(r?.ok).toBe(false);
      if (r && !r.ok) expect(r.error.code).toBe('cannot_quit');
      expect(closes).toBe(0);
      expect(host.app?.()).toEqual({ quitRefused: 1, quitSaveTimeouts: 0 });
      host.dispose();
    } finally {
      warn.mockRestore();
    }
  });

  it('carries what scripts ask of the page alongside saveReq from FrameEncoder to FrameMirror', () => {
    const q = quitterRuntime(true);
    let now = 0;
    const res = instantiateRuntime({
      snapshot: q.snapshot,
      registry: q.registry,
      modules: [q.spec.id],
      actions: fakeInput(),
      settings: {},
      driver: { kind: 'manual' },
      clock: () => now,
      canQuit: true,
    } as never);
    if (!res.ok) throw new Error(`instantiate failed: ${JSON.stringify(res.error)}`);
    res.runtime.start();
    now += 0;
    res.runtime.tick(now);
    now += 0.05;
    res.runtime.tick(now);

    const enc = new FrameEncoder({ shared: false });
    const { state } = enc.encode(res.runtime, 1, {});
    expect(state.saveReq?.length).toBe(1);
    expect(state.appReq).toEqual({ quit: true, shaders: false });

    const mirror = new FrameMirror();
    mirror.apply(state);
    expect(mirror.saveReq.length).toBe(1);
    // Frames the page has not looked at yet add up.
    mirror.apply({ ...state, appReq: { quit: false, shaders: true } });
    expect(mirror.appReq).toEqual({ quit: true, shaders: true });
    res.runtime.dispose();
  });
});
