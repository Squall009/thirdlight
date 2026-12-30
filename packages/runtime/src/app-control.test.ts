/**
 * `ctx.app`: quit capability, one-shot quit request ordered after the step's
 * save requests, and the runtime latch that stops any later step from running.
 */
import { describe, expect, it } from 'vitest';

import { createBehaviorModuleSpec, createSimulationRegistry, instantiateRuntime, registerSimulationModule } from './index';
import { baseScene, cloneJson, snapshotOf } from './test-helpers';

function makeSnapshot(withSaves: boolean) {
  const scene = cloneJson(baseScene()) as { revision: number; entities: unknown[] };
  scene.entities.push({
    id: 'driver',
    components: {
      transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      behavior: { behaviorId: 'quitter', values: {} },
    },
  });
  return {
    ...(snapshotOf(scene) as Record<string, unknown>),
    ...(withSaves ? { saveSchema: { version: 1, slots: 3 } } : {}),
  };
}

function makeRuntime(canQuit: boolean | undefined, stepFn: (ctx: {
  phase: string;
  stepIndex: number;
  app: { readonly canQuit: boolean; compileShaders(): void; quit(): { readonly ok: true } | { readonly ok: false; readonly code: 'cannot_quit' } };
  saves?: { save(slot: number, meta?: { title?: string }): unknown };
}) => void, withSaves = true) {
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
        step: (_s: unknown, ctx: Parameters<typeof stepFn>[0]) => {
          stepFn(ctx);
        },
      },
    },
  } as never;
  const spec = createBehaviorModuleSpec({ declaration: { properties: [] } as never, artifact });
  const registry = createSimulationRegistry();
  registerSimulationModule(registry, spec.id, spec);
  let now = 0;
  const res = instantiateRuntime({
    snapshot: makeSnapshot(withSaves),
    registry,
    modules: [spec.id],
    settings: {},
    driver: { kind: 'manual' },
    clock: () => now,
    ...(canQuit !== undefined ? { canQuit } : {}),
  } as never);
  if (!res.ok) throw new Error(`instantiate failed: ${JSON.stringify(res.error)}`);
  return { rt: res.runtime, advance: (dt: number) => ((now += dt), res.runtime.tick(now)) };
}

describe('ctx.app', () => {
  it('saves before quitting, deduplicates a second quit(), and latches so no later step runs', () => {
    const order: string[] = [];
    const steps: number[] = [];
    const { rt, advance } = makeRuntime(true, (ctx) => {
      if (ctx.phase !== 'intent') return;
      steps.push(ctx.stepIndex);
      if (ctx.stepIndex === 1) {
        expect(Object.isFrozen(ctx.app)).toBe(true);
        expect(ctx.app.canQuit).toBe(true);
        ctx.saves?.save(1, { title: 'before-quit' });
        order.push('save');
        expect(ctx.app.quit()).toEqual({ ok: true });
        order.push('quit-1');
        expect(ctx.app.quit()).toEqual({ ok: true });
        order.push('quit-2');
      }
    });
    expect(rt.start().ok).toBe(true);
    // First tick anchors the clock (and runs pre-roll); second tick asks for several steps in one frame.
    expect(advance(0).ok).toBe(true);
    expect(advance(0.1).ok).toBe(true);
    expect(order).toEqual(['save', 'quit-1', 'quit-2']);
    const saves = rt.takeSaveRequests?.() ?? [];
    expect(saves.length).toBe(1);
    expect(saves[0]?.op).toBe('save');
    expect(rt.takeAppRequest?.()).toEqual({ quit: true, shaders: false });
    expect(rt.takeAppRequest?.()).toBeNull();
    // The step that asked finished; no later step ran in that frame or on later ticks.
    const d1 = rt.getDiagnostics();
    const latchedStep = d1.ok ? d1.diagnostics.stepIndex : -1;
    expect(steps.at(-1)).toBe(1);
    expect(advance(0.1).ok).toBe(true);
    expect(advance(0.1).ok).toBe(true);
    const d2 = rt.getDiagnostics();
    expect(d2.ok ? d2.diagnostics.stepIndex : -1).toBe(latchedStep);
    expect(steps.at(-1)).toBe(1);
    rt.dispose();
  });

  it('returns cannot_quit and keeps stepping when canQuit is false', () => {
    const results: unknown[] = [];
    const steps: number[] = [];
    const { rt, advance } = makeRuntime(false, (ctx) => {
      if (ctx.phase !== 'intent') return;
      steps.push(ctx.stepIndex);
      if (ctx.stepIndex === 1) {
        expect(ctx.app.canQuit).toBe(false);
        results.push(ctx.app.quit());
      }
    });
    expect(rt.start().ok).toBe(true);
    expect(advance(0).ok).toBe(true);
    expect(advance(0.05).ok).toBe(true);
    expect(results).toEqual([{ ok: false, code: 'cannot_quit' }]);
    expect(rt.takeAppRequest?.()).toBeNull();
    expect(steps.length).toBeGreaterThan(1);
    rt.dispose();
  });

  it('asks the page for the game\'s shaders, once for all calls since the last', () => {
    const { rt, advance } = makeRuntime(false, (ctx) => {
      if (ctx.phase === 'intent' && ctx.stepIndex <= 2) ctx.app.compileShaders();
    });
    expect(rt.start().ok).toBe(true);
    expect(advance(0).ok).toBe(true);
    expect(advance(0.1).ok).toBe(true);
    expect(rt.takeAppRequest?.()).toEqual({ quit: false, shaders: true });
    expect(rt.takeAppRequest?.()).toBeNull();
    rt.dispose();
  });

  it('rejects a non-boolean canQuit config field', () => {
    const registry = createSimulationRegistry();
    const res = instantiateRuntime({ snapshot: makeSnapshot(false), registry, modules: [], settings: {}, driver: { kind: 'manual' }, clock: () => 0, canQuit: 'yes' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('config_invalid');
  });
});
