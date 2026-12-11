/**
 * The networked objects' table: a real runtime (instantiateRuntime) and a
 * script that looks objects up with `ctx.net.objects.find`.
 *
 * - A scene of 10,000 props without `netObject` makes no table row and no
 *   per-object network state (the table's counts).
 * - With three networked objects among them, two take their rows; the third
 *   names an id already taken in its space and is refused (a `net_id_taken`
 *   problem, no row), while the same id in another space is its own row.
 * - A spawned copy carrying the component takes its row, and leaves it when
 *   destroyed.
 */
import { describe, expect, it } from 'vitest';

import { createBehaviorModuleSpec, createSimulationRegistry, instantiateRuntime, registerSimulationModule, type BehaviorArtifact } from '@thirdlight/runtime';

type Any = any;
const DT = 1 / 60;
const SETTINGS = { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

function artifact(step: (ctx: Any) => void): BehaviorArtifact {
  return { behaviorId: 'client', sourceDigest: 'a'.repeat(64), manifestDigest: 'b'.repeat(64), outputDigest: 'c'.repeat(64), ownedTransforms: [], requiredModules: [], enginePins: [], namespace: { default: { instantiate: () => ({}), step: (_s: unknown, ctx: never) => step(ctx), dispose: () => {} } } };
}

const props = (n: number): Any[] => Array.from({ length: n }, (_, i) => ({ id: `prop-${i}`, components: { transform: T([i % 100, 0, Math.floor(i / 100)]), box: { size: [1, 1, 1], material: { color: '#808080' } } } }));

function start(entities: Any[], step: (ctx: Any) => void, prefabs: Any[] = []): { rt: Any; tick: (n?: number) => void } {
  const spec = createBehaviorModuleSpec({ declaration: { properties: [] } as never, artifact: artifact(step) });
  const registry = createSimulationRegistry();
  registerSimulationModule(registry, spec.id, spec);
  const all = [
    { id: 'cam-main', components: { transform: T([0, 6, 12]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 200 } } },
    { id: 'client', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'client', values: {} } } },
    ...entities,
  ];
  const snapshot = { snapshotId: 'net@r1', projectId: 'net', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-a', revision: 1, entities: all }, ...(prefabs.length > 0 ? { prefabs } : {}) };
  const now = { t: 0 };
  const res = instantiateRuntime({ snapshot, registry, modules: [spec.id], actions: { sample: (stepIndex: number) => ({ stepIndex }) }, settings: SETTINGS, clock: () => now.t, driver: { kind: 'manual' } } as never);
  if (!res.ok) throw new Error(`instantiate failed: ${JSON.stringify(res.error)}`);
  const rt = res.runtime as Any;
  expect(rt.start().ok).toBe(true);
  return {
    rt,
    tick: (n = 1) => {
      for (let i = 0; i < n; i++) {
        now.t += DT;
        const r = rt.tick(now.t);
        if (!r.ok) throw new Error(JSON.stringify(r.error));
      }
    },
  };
}

describe('the networked objects table', () => {
  it('10,000 props without netObject make no table row and no per-object network state', () => {
    let finds = 0;
    const { rt, tick } = start(props(10_000), (ctx) => {
      if (ctx.phase === 'intent' && ctx.net.objects.find('game', 0) === null) finds += 1;
    });
    tick(10);
    expect(rt.net.objects.counts()).toMatchObject({ rows: 0, moving: 0 });
    expect(finds).toBeGreaterThan(0);
    rt.dispose();
  });

  it('networked objects take their rows; a duplicate id in a space is refused, the same id in another space is not', () => {
    const net = (id: string, space: string, netId: number, moving = false): Any => ({ id, components: { transform: T([0, 0, 0]), netObject: { space, netId }, ...(moving ? { netTransform: {} } : {}) } });
    const found: Record<string, string | null> = {};
    const { rt, tick } = start([...props(10_000), net('ship-a', 'game', 1, true), net('ship-b', 'game', 2), net('ship-c', 'game', 1, true), net('door-1', 'doors', 1)], (ctx) => {
      if (ctx.phase !== 'intent') return;
      for (const [space, id] of [['game', 1], ['game', 2], ['game', 3], ['doors', 1], ['nowhere', 1]] as const) found[`${space}:${id}`] = ctx.net.objects.find(space, id);
    });
    tick(5);
    expect(found).toEqual({ 'game:1': 'ship-a', 'game:2': 'ship-b', 'game:3': null, 'doors:1': 'door-1', 'nowhere:1': null });
    // Three rows (a, b, the door); only a's motion (c was refused), nothing for the 10,000 props.
    expect(rt.net.objects.counts()).toMatchObject({ rows: 3, moving: 1 });
    const problems = (rt.takeProblems() as { code: string; message: string }[]).filter((p) => p.code === 'net_id_taken');
    expect(problems).toHaveLength(1);
    expect(problems[0]!.message).toContain('ship-c');
    rt.dispose();
  });

  it('a spawned copy with netObject takes its row and gives it back when destroyed', () => {
    const prefab = { prefabId: 'prefab-ship', displayName: 'Ship', createdRevision: 1, updatedRevision: 1, nextLocalNumber: 2, entityCount: 1, depth: 1, entities: [{ localId: 'ship-0001', components: { transform: T([0, 0, 0]), netObject: { space: 'game', netId: 7 }, netTransform: {} } }] };
    let spawned: string | null = null;
    let seen: (string | null)[] = [];
    let job: ((ctx: Any) => void) | null = (ctx) => {
      spawned = ctx.spawn('prefab-ship', { position: [1, 0, 1] });
    };
    const { rt, tick } = start(props(100), (ctx) => {
      if (ctx.phase !== 'intent') return;
      seen.push(ctx.net.objects.find('game', 7));
      const j = job;
      job = null;
      j?.(ctx);
    }, [prefab]);
    tick(5);
    expect(typeof spawned).toBe('string');
    expect(seen[seen.length - 1]).toBe(spawned);
    expect(rt.net.objects.counts()).toMatchObject({ rows: 1, moving: 1 });
    job = (ctx) => ctx.destroy(spawned);
    seen = [];
    tick(5);
    expect(seen[seen.length - 1]).toBeNull();
    expect(rt.net.objects.counts()).toMatchObject({ rows: 0, moving: 0 });
    rt.dispose();
  });
});
