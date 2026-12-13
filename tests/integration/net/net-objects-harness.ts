/**
 * A real runtime for the networked-object tests, with a port that stands in
 * for a server's link: one endpoint ("game") whose connection opens at once,
 * and a clock driven by the test. The client's script opens the connection
 * and feeds the clock a round trip every step whose answer says the server's
 * clock is `offset` ms ahead (no travel time), so the estimate is exact and a
 * test knows the server's time of every step: `local × 1000 + offset`.
 *
 * The page's hidden state is input, as a host sends it (`input.hidden` on the
 * frame of the step it changed).
 */
import { expect } from 'vitest';

import { createBehaviorModuleSpec, createSimulationRegistry, instantiateRuntime, registerSimulationModule, type ActionFrame, type BehaviorArtifact, type NetEventRecord, type NetPort, type NetRequest, type VoxelWorldPorts } from '@thirdlight/runtime';

type Any = any;
export const SETTINGS = { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30, fixed_step_hz: 120 };
export const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

function artifact(step: (ctx: Any) => void, behaviorId = 'client'): BehaviorArtifact {
  return { behaviorId, sourceDigest: 'a'.repeat(64), manifestDigest: 'b'.repeat(64), outputDigest: 'c'.repeat(64), ownedTransforms: [], requiredModules: [], enginePins: [], namespace: { default: { instantiate: () => ({}), step: (_s: unknown, ctx: never) => step(ctx), dispose: () => {} } } };
}

/** The stand-in link: opens at once, stamps with the test's clock (ms). */
class Link implements NetPort {
  readonly endpoints = ['game'];
  readonly playerEndpoints: readonly string[] = [];
  private sink: ((e: NetEventRecord) => void) | null = null;
  constructor(private readonly ms: () => number) {}
  bind(sink: (e: NetEventRecord) => void): void {
    this.sink = sink;
  }
  request(r: NetRequest): void {
    if (r.op === 'open') this.sink?.({ c: r.conn, k: 'open', t: this.ms() });
  }
  now(): number {
    return this.ms();
  }
}

export interface NetHarness {
  readonly rt: Any;
  /** One frame of `1 / 120` s ; returns the steps it ran (one, now and then none or two: the clock's rounding); `hidden` sends the page's hidden state on this step's frame. */
  tick(hidden?: boolean): number;
  /** The test clock (ms) of the last step's frame, and that step's server time (ms). */
  local(): number;
  server(): number;
  /** An object's transform as the last step left it. */
  transform(id: string): { position: number[]; rotation: number[] };
  dispose(): void;
}

/** More of the game: its animator controllers and prefabs, a physics port, a link's round trip (ms; 0 by default). */
export interface NetOptions {
  readonly animators?: Any[];
  readonly prefabs?: Any[];
  readonly physics3d?: Any;
  readonly rttMs?: number;
  /** More scripts (a prefab's): an id, its declared properties, a step that does nothing by default. */
  readonly behaviors?: readonly { readonly id: string; readonly properties?: Any[] }[];
  /** The game's parts and the rig each is made for (what `ctx.parts` may wear). */
  readonly partRigs?: Readonly<Record<string, string>>;
}

/**
 * Start a runtime over `entities` (a camera and the client are added). `feed` runs in the intent phase of every
 * step once the clock has its first sample, with the step's local time (ms). With a round trip, each step's clock
 * sample is a ping sent that long ago, answered by the server halfway.
 */
export function startNet(entities: Any[], offset: number, feed: (ctx: Any, localMs: number) => void, voxels?: VoxelWorldPorts, opts: NetOptions = {}): NetHarness {
  const rtt = opts.rttMs ?? 0;
  const clock = { t: 1000 };
  const ms = (): number => clock.t * 1000;
  const spec = createBehaviorModuleSpec({
    declaration: { properties: [] } as never,
    artifact: artifact((ctx) => {
      if (ctx.phase !== 'intent') return;
      ctx.net.open('game');
      const now = ctx.net.time.now() as number | null;
      if (now === null || ctx.net.connection('game')?.state !== 'open') return;
      ctx.net.time.sample('game', now - rtt, now - rtt / 2 + offset, now);
      feed(ctx, now);
    }),
  });
  const registry = createSimulationRegistry();
  registerSimulationModule(registry, spec.id, spec);
  const extra = (opts.behaviors ?? []).map((b) => createBehaviorModuleSpec({ declaration: { properties: b.properties ?? [] } as never, artifact: artifact(() => {}, b.id) }));
  for (const x of extra) registerSimulationModule(registry, x.id, x);
  const all = [
    { id: 'cam-main', components: { transform: T([0, 6, 12]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 200 } } },
    { id: 'client', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'client', values: {} } } },
    ...entities,
  ];
  const snapshot = { snapshotId: 'net@r1', projectId: 'net', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-a', revision: 1, entities: all }, ...(opts.animators !== undefined ? { animators: opts.animators } : {}), ...(opts.prefabs !== undefined ? { prefabs: opts.prefabs } : {}), ...(opts.partRigs !== undefined ? { partRigs: opts.partRigs } : {}) };
  let hiddenNext: boolean | undefined;
  const sample = (stepIndex: number): ActionFrame => (hiddenNext === undefined ? { stepIndex } : ({ stepIndex, input: { hidden: hiddenNext } } as ActionFrame));
  const res = instantiateRuntime({ snapshot, registry, modules: [spec.id, ...extra.map((x) => x.id)], actions: { sample }, settings: SETTINGS, clock: () => clock.t, driver: { kind: 'manual' }, net: new Link(ms), ...(voxels !== undefined ? { voxels } : {}), ...(opts.physics3d !== undefined ? { physics: opts.physics3d } : {}) } as never);
  if (!res.ok) throw new Error(`instantiate failed: ${JSON.stringify(res.error)}`);
  const rt = res.runtime as Any;
  expect(rt.start().ok).toBe(true);
  // The first frame runs the start's settle steps; from then on a frame is one step.
  clock.t += 1 / 120;
  if (!rt.tick(clock.t).ok) throw new Error('the first frame failed');
  let last = ms();
  return {
    rt,
    tick(hidden?: boolean): number {
      hiddenNext = hidden;
      clock.t += 1 / 120;
      const before = rt.getDiagnostics().diagnostics.stepIndex as number;
      const r = rt.tick(clock.t);
      if (!r.ok) throw new Error(JSON.stringify(r.error));
      hiddenNext = undefined;
      last = ms();
      return (rt.getDiagnostics().diagnostics.stepIndex as number) - before;
    },
    local: () => last,
    server: () => last + offset,
    transform(id: string) {
      const t = rt.sim.curr.get(id) as { position: number[]; rotation: number[] };
      return { position: [...t.position], rotation: [...t.rotation] };
    },
    dispose: () => rt.dispose(),
  };
}
