/**
 * `ctx.spawn` / `ctx.destroy`: project prefabs copied into the
 * running game (never the project). The pure expansion and option rules, and
 * the runtime: requests queue with the step and apply at the next boundary in
 * order, colliders go to the physics port, scripts and gameplay blocks attach,
 * destroy releases all of it, engine limits refuse with a diagnostic, a new
 * run removes every copy (ids are never reused), and
 * the same inputs give the same ids and transforms. A copy may carry its
 * own property values (a save keeps them).
 *
 * The character is the scene's controller entity; the physics port records
 * the collider calls; Rapier is covered by tests/integration/m14-spawn.
 */
import { describe, expect, it } from 'vitest';

import {
  MAX_LIVE_SPAWNED,
  MAX_SPAWNS_PER_STEP,
  createBehaviorModuleSpec,
  createSimulationRegistry,
  expandPrefab,
  instantiateRuntime,
  neutralFrame,
  parseSpawnOptions,
  registerSimulationModule,
  type Runtime,
  type SimulationModuleSpec,
  type StaticColliderSpec3D,
} from './index';
import { SpawnRequests } from './spawn-requests';

const DT = 1 / 120;
const DECL = { properties: [{ key: 'target', label: 'Target', type: 'entityRef', default: null }] } as never;
const T = { rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const at = (x: number, y: number, z = 0): { position: number[]; rotation: number[]; scale: number[] } => ({ position: [x, y, z], ...T });

/** Neutral prefabs: a crate that blocks, a token, a sliding block (mover), a two-part thing with a script whose property names its child. */
const PREFABS = [
  { prefabId: 'crate', displayName: 'Crate', createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'box-0001', components: { transform: at(5, 5, -1), box: { size: [1, 1, 1], material: { color: '#aa7733' } }, collider: { shape: { type: 'box', hx: 0.5, hy: 0.5 } } } }] },
  { prefabId: 'token', displayName: 'Token', createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'box-0002', components: { transform: at(0, 0), box: { size: [0.4, 0.4, 0.1], material: { color: '#ffcc00' } }, collectible: { counter: 'tokens', size: [0.6, 0.6] } } }] },
  { prefabId: 'slider', displayName: 'Slider', createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'box-0003', components: { transform: at(0, 0), box: { size: [0.2, 0.2, 0.2], material: { color: '#ffffff' } }, mover: { waypoints: [[10, 0, 0]], speed: 30, mode: 'once' } } }] },
  {
    prefabId: 'pair',
    displayName: 'Pair',
    createdRevision: 1,
    entityCount: 2,
    depth: 2,
    entities: [
      { localId: 'group-0001', name: 'Pair', components: { transform: at(0, 0, 2), behavior: { behaviorId: 'part', values: { target: 'box-0009' } } } },
      { localId: 'box-0009', parentLocalId: 'group-0001', components: { transform: at(1, 0), box: { size: [1, 1, 1], material: { color: '#3366ff' } } } },
    ],
  },
];

interface PortLog {
  added: string[];
  removed: string[];
}

function recordingPort(log: PortLog): unknown {
  const zero = { x: 0, y: 0, z: 0 };
  return {
    stageCharacterMove() {},
    step() {
      return { requested: { ...zero }, applied: { ...zero }, position: { ...zero }, grounded: true, supportNormal: { x: 0, y: 1, z: 0 }, contacts: { ground: true, wall: false, head: false, steepSlope: false }, snapped: false };
    },
    placeCharacter() {
      return { ok: true, supportNormal: { x: 0, y: 1, z: 0 } };
    },
    characterClearance() {
      return { ok: true, supportNormal: { x: 0, y: 1, z: 0 } };
    },
    addStaticColliders(specs: readonly StaticColliderSpec3D[]) {
      log.added.push(...specs.map((s) => `${s.entityId}@${s.position.x},${s.position.y}`));
    },
    removeStaticColliders(ids: readonly string[]) {
      log.removed.push(...ids);
    },
    setKinematicPoses() {},
    diagnostics() {
      return {};
    },
    dispose() {},
  };
}


interface SpawnCtx {
  stepIndex: number;
  phase: string;
  entityId: string;
  emit(intent: unknown): void;
  spawn(prefabId: string, options: unknown): string | null;
  destroy(id: string): boolean;
  world: { transform(id: string): { position: readonly number[] } | undefined };
  tags: { mask(...names: string[]): number; of(id: string): number; query(mask: number): readonly string[] };
}

function artifact(behaviorId: string, step: (ctx: SpawnCtx) => void, calls: string[], ownedTransforms: string[] = []): never {
  return {
    behaviorId,
    sourceDigest: 'a'.repeat(64),
    manifestDigest: 'b'.repeat(64),
    outputDigest: 'c'.repeat(64),
    ownedTransforms,
    requiredModules: [],
    enginePins: [],
    namespace: {
      default: {
        instantiate: (_p: unknown, inst: { entityId: string; properties: Record<string, unknown> }) => {
          calls.push(`instantiate ${behaviorId} ${inst.entityId}${inst.properties['target'] !== undefined && inst.properties['target'] !== null ? ` -> ${String(inst.properties['target'])}` : ''}`);
          return {};
        },
        step: (_s: unknown, ctx: SpawnCtx) => step(ctx),
        dispose: (_p: unknown, _state: unknown) => calls.push(`dispose ${behaviorId}`),
      },
    },
  } as never;
}

function harness(script: (ctx: SpawnCtx) => void, more: { specs?: SimulationModuleSpec[]; prefabs?: unknown[]; entities?: unknown[]; tags?: unknown[] } = {}) {
  const log: PortLog = { added: [], removed: [] };
  const calls: string[] = [];
  const spawner = createBehaviorModuleSpec({ declaration: DECL, artifact: artifact('spawner', script, calls) });
  const part = createBehaviorModuleSpec({ declaration: DECL, artifact: artifact('part', () => {}, calls) });
  const specs = [spawner, part, ...(more.specs ?? [])];
  const registry = createSimulationRegistry();
  for (const s of specs) registerSimulationModule(registry, s.id, s);
  const now = { t: 0 };
  const res = instantiateRuntime({
    snapshot: {
      snapshotId: 'spawns@r1',
      projectId: 'spawns',
      revision: 1,
      scene: {
        schemaVersion: 4,
        sceneId: 'scene-main',
        revision: 1,
        entities: [
          { id: 'cam-main', components: { transform: at(0, 4, 12), camera: { type: 'perspective', fovY: 45, near: 0.1, far: 100 } } },
          { id: 'player-0001', components: { transform: at(0, 0), controller: {} } },
          { id: 'spawn-0001', components: { transform: at(0, 0), playerSpawn: {} } },
          { id: 'box-spawner', components: { transform: at(0, -5), box: { size: [1, 1, 1], material: { color: '#ffffff' } }, behavior: { behaviorId: 'spawner', values: {} } } },
          ...(more.entities ?? []),
        ],
      },
      prefabs: [...PREFABS, ...(more.prefabs ?? [])],
      ...(more.tags !== undefined ? { tags: more.tags } : {}),
    },
    registry,
    modules: specs.map((s) => s.id),
    actions: { sample: (i: number) => neutralFrame(i) },
    physics: recordingPort(log) as never,
    settings: {},
    clock: () => now.t,
    driver: { kind: 'manual' },
  });
  if (!res.ok) throw new Error(`instantiate failed: ${JSON.stringify(res.error)}`);
  const rt: Runtime = res.runtime;
  expect(rt.start().ok).toBe(true);
  expect(rt.tick(now.t).ok).toBe(true); // settle pre-roll
  const tick = (n = 1): void => {
    for (let i = 0; i < n; i += 1) {
      now.t += DT;
      const r = rt.tick(now.t);
      if (!r.ok) throw new Error(`tick failed: ${JSON.stringify(r.error)}`);
    }
  };
  const transforms = (): Map<string, readonly number[]> => {
    const st = rt.getInterpolatedState();
    return new Map(st.ok ? st.state.transforms.map((t) => [t.id, t.position] as const) : []);
  };
  const diag = () => (rt.getDiagnostics() as { diagnostics: { state: string; errors: { code: string; reason?: string; message: string }[] } }).diagnostics;
  const spawned = (): string[] => rt.sceneSet!().spawned.map((e) => e.id);
  return { rt, log, calls, tick, transforms, diag, spawned };
}

describe('spawn: expandPrefab and parseSpawnOptions (pure)', () => {
  const pair = PREFABS[3] as never;
  const crate = PREFABS[0] as never;
  it('places the root, keeps children local, remaps ids, parents and entity references, records provenance', () => {
    const parsed = parseSpawnOptions(pair, { position: [3, 4] });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // [x, y]: the root keeps its authored z (2).
    expect(parsed.placement).toEqual({ position: [3, 4, 2], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
    const out = expandPrefab(pair, ['spawn-7', 'spawn-8'], parsed.placement) as unknown as { id: string; name?: string; parentId?: string; components: Record<string, unknown> }[];
    expect(out.map((e) => [e.id, e.parentId ?? null, e.name ?? null])).toEqual([['spawn-7', null, 'Pair'], ['spawn-8', 'spawn-7', null]]);
    expect((out[0]!.components['transform'] as { position: number[] }).position).toEqual([3, 4, 2]);
    expect((out[1]!.components['transform'] as { position: number[] }).position).toEqual([1, 0, 0]);
    expect(out[0]!.components['behavior']).toEqual({ behaviorId: 'part', values: { target: 'spawn-8' } });
    expect(out[1]!.components['prefab']).toEqual({ prefabId: 'pair', localId: 'box-0009' });
    // The definition itself is untouched.
    expect((PREFABS[3]!.entities[0]!.components as { behavior: { values: { target: string } } }).behavior.values.target).toBe('box-0009');
  });

  it('takes [x, y, z], a normalized rotation and a scale; refuses bad options', () => {
    const r = parseSpawnOptions(pair, { position: [1, 2, 3], rotation: [0, 0, 2, 0], scale: 2 });
    expect(r.ok && r.placement).toEqual({ position: [1, 2, 3], rotation: [0, 0, 1, 0], scale: [2, 2, 2] });
    for (const bad of [undefined, {}, { position: [1] }, { position: [1, Number.NaN] }, { position: [0, 0], scale: 0 }, { position: [0, 0], rotation: [0, 0, 0, 0] }, { position: [0, 0], speed: 3 }]) {
      expect(parseSpawnOptions(pair, bad).ok).toBe(false);
    }
    // A collider takes any rotation and a scale per axis; a round one the same scale on every axis.
    const turned = parseSpawnOptions(crate, { position: [0, 0], rotation: [0.5, 0.5, 0.5, 0.5], scale: [2, 0.5, 3] });
    expect(turned.ok && turned.placement).toEqual({ position: [0, 0, -1], rotation: [0.5, 0.5, 0.5, 0.5], scale: [2, 0.5, 3] });
    for (const shape of [{ type: 'sphere', radius: 0.5 }, { type: 'compound', shapes: [{ type: 'box', hx: 1, hy: 1, hz: 1 }, { type: 'capsule', radius: 0.2, height: 1 }] }]) {
      const ball = { ...PREFABS[0]!, entities: [{ localId: 'box-0001', components: { transform: at(0, 0), collider: { shape } } }] } as never;
      expect(parseSpawnOptions(ball, { position: [0, 0], scale: 3 }).ok).toBe(true);
      const uneven = parseSpawnOptions(ball, { position: [0, 0], scale: [1, 2, 1] });
      expect(uneven.ok ? '' : uneven.message).toContain('one scale for all three axes');
    }
  });
});

describe('spawn: the runtime (ctx.spawn / ctx.destroy)', () => {
  it('spawns at the next step boundary with colliders and scripts, returns fresh ids; destroy releases them', () => {
    const got: Record<string, unknown> = {};
    let destroyAt = -1;
    const h = harness((ctx) => {
      if (ctx.stepIndex === 20) {
        got['crate'] = ctx.spawn('crate', { position: [4, 0.5] });
        got['pair'] = ctx.spawn('pair', { position: [8, 1, 0] });
        got['seenNow'] = ctx.world.transform('spawn-1');
      }
      if (ctx.stepIndex === 21) got['seenNext'] = ctx.world.transform('spawn-1')?.position;
      if (ctx.stepIndex === destroyAt) {
        got['destroyPair'] = ctx.destroy('spawn-2');
        got['destroyAgain'] = ctx.destroy('spawn-2');
        got['destroyChildOfGone'] = ctx.destroy('spawn-3');
        got['destroyUnknown'] = ctx.destroy('spawn-99');
      }
    });
    h.tick(30);
    expect(got['crate']).toBe('spawn-1');
    expect(got['pair']).toBe('spawn-2');
    expect(got['seenNow']).toBeUndefined(); // it appears at the next boundary
    expect(got['seenNext']).toEqual([4, 0.5, -1]);
    expect(h.spawned()).toEqual(['spawn-1', 'spawn-2', 'spawn-3']);
    expect(h.log.added).toEqual(['spawn-1@4,0.5']);
    const t = h.transforms();
    expect(t.get('spawn-2')).toEqual([8, 1, 0]);
    expect(t.get('spawn-3')).toEqual([1, 0, 0]); // local to its parent
    // The pair's script runs on the copy, its entity reference remapped.
    expect(h.calls).toContain('instantiate part spawn-2 -> spawn-3');
    destroyAt = 50;
    h.tick(15);
    expect(got['destroyPair']).toBe(true);
    expect(got['destroyAgain']).toBe(false);
    expect(got['destroyChildOfGone']).toBe(true); // still live when asked; gone with its parent
    expect(got['destroyUnknown']).toBe(false);
    expect(h.spawned()).toEqual(['spawn-1']);
    expect(h.calls.filter((c) => c === 'dispose part')).toHaveLength(1);
    expect(h.transforms().has('spawn-3')).toBe(false);
    expect(h.diag().state).toBe('running');
  });

  it('destroy frees a spawned collider; a spawned token is collected and counted; a spawned mover moves', () => {
    let destroyed = false;
    const h = harness((ctx) => {
      if (ctx.stepIndex === 20) {
        ctx.spawn('crate', { position: [4, 0.5] });
        ctx.spawn('token', { position: [0, 0] }); // on the player (the recording port keeps it at 0, 0)
        ctx.spawn('slider', { position: [0, 3] });
      }
      if (ctx.stepIndex === 60 && !destroyed) destroyed = ctx.destroy('spawn-1');
    });
    h.tick(30);
    expect(h.rt.gameCounters!().counters).toEqual({ tokens: 1 });
    expect(h.rt.hiddenEntities!().has('spawn-2')).toBe(true);
    const x = h.transforms().get('spawn-3')![0]!;
    expect(x).toBeGreaterThan(0.5);
    h.tick(40);
    expect(destroyed).toBe(true);
    expect(h.log.removed).toEqual(['spawn-1']);
    expect(h.transforms().get('spawn-3')![0]).toBeCloseTo(10, 6); // `once`: it stops at its last point
  });

  it('a refused spawn answers null and a refused destroy false: one log line each says why, and the script runs on', () => {
    const got: unknown[] = [];
    let steps = 0;
    const h = harness((ctx) => {
      if (ctx.stepIndex < 20) return;
      steps += 1;
      got.push(ctx.spawn('nope', { position: [0, 0] }), ctx.spawn('crate', { position: [0, 0], scale: 0 }), ctx.destroy('box-spawner'));
      if (ctx.stepIndex === 25) got.push(ctx.spawn('crate', { position: [1, 1] }));
    });
    h.tick(30);
    expect(steps).toBeGreaterThan(5);
    expect(got.filter((g) => g !== null && g !== false)).toEqual(['spawn-1']);
    expect(h.spawned()).toEqual(['spawn-1']);
    const lines = h.diag().errors.filter((e) => e.message.includes('refused'));
    expect(lines.map((e) => [e.code, e.reason])).toEqual([['behavior_log', 'warn'], ['behavior_log', 'warn'], ['behavior_log', 'warn']]);
    expect(lines[0]!.message).toContain('unknown prefab "nope" (known: crate');
    expect(lines[1]!.message).toContain('scale must be a positive number');
    expect(lines[2]!.message).toContain('setVisible');
    expect(h.diag().errors).toHaveLength(3);
    expect(h.rt.takeProblems?.() ?? []).toEqual([]);
  });

  it(`limits: ${MAX_SPAWNS_PER_STEP} spawns per step, ${MAX_LIVE_SPAWNED} live; a refusal returns null with one diagnostic`, () => {
    // Enough bursts to fill the live bound and be refused past it.
    const BURSTS = Math.ceil(MAX_LIVE_SPAWNED / MAX_SPAWNS_PER_STEP) + 1;
    const results: (string | null)[] = [];
    let burst = true;
    const h = harness((ctx) => {
      if (!burst) return;
      if (ctx.stepIndex >= 20 && ctx.stepIndex < 20 + BURSTS) {
        for (let i = 0; i < MAX_SPAWNS_PER_STEP + 1; i++) results.push(ctx.spawn('token', { position: [50 + i, 50] }));
      }
    });
    h.tick(20 + BURSTS + 3);
    burst = false;
    // Step 20: the step's bound accepted, the one past it refused.
    expect(results.slice(0, MAX_SPAWNS_PER_STEP).every((r) => typeof r === 'string')).toBe(true);
    expect(results[MAX_SPAWNS_PER_STEP]).toBeNull();
    expect(h.spawned()).toHaveLength(MAX_LIVE_SPAWNED);
    const accepted = results.filter((r) => r !== null);
    expect(accepted).toHaveLength(MAX_LIVE_SPAWNED);
    expect(new Set(accepted).size).toBe(MAX_LIVE_SPAWNED);
    const refusals = h.diag().errors.filter((e) => e.code === 'spawn_refused');
    expect(refusals.length).toBeGreaterThanOrEqual(2);
    expect(refusals.some((e) => e.message.includes(`${MAX_LIVE_SPAWNED} spawned entities alive`))).toBe(true);
    expect(h.diag().state).toBe('running');
  }, 60_000);

  it('a copy whose script instantiate throws still spawns; that instance is switched off and listed once', () => {
    const calls: string[] = [];
    const grumpy = createBehaviorModuleSpec({
      declaration: DECL,
      artifact: { behaviorId: 'grumpy', sourceDigest: 'a'.repeat(64), manifestDigest: 'b'.repeat(64), outputDigest: 'c'.repeat(64), ownedTransforms: [], requiredModules: [], enginePins: [], namespace: { default: { instantiate: () => { throw new Error('grumpy cannot start'); }, step: () => void calls.push('step grumpy') } } } as never,
    });
    const prefab = { prefabId: 'grump', displayName: 'Grump', createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'box-0020', components: { transform: at(0, 0), box: { size: [1, 1, 1], material: { color: '#884444' } }, behavior: { behaviorId: 'grumpy', values: {} } } }] };
    let id: string | null = null;
    const h = harness((ctx) => {
      if (ctx.stepIndex === 20) id = ctx.spawn('grump', { position: [2, 2] });
    }, { specs: [grumpy], prefabs: [prefab] });
    h.tick(25);
    expect(id).not.toBeNull();
    expect(h.diag().state).toBe('running');
    expect(h.spawned()).toEqual([id]);
    const errors = h.diag().errors.filter((e) => e.code !== 'behavior_log') as { reason?: string; entityId?: string; message: string }[];
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ reason: 'behavior_instantiate_failed', entityId: id });
    expect(errors[0]!.message).toContain('grumpy cannot start');
    expect(calls).toEqual([]);
    expect(h.rt.takeProblems?.().map((p) => p.code)).toContainEqual(expect.stringMatching(/^script_error_grumpy_[0-9a-f]{16}$/));
  });

  it('a new run removes every spawned entity (ids are never reused); the same inputs give the same game', () => {
    const record = (): { h: ReturnType<typeof harness>; ids: string[] } => {
      const ids: string[] = [];
      const h = harness((ctx) => {
        if (ctx.stepIndex % 10 === 0) {
          const id = ctx.spawn(ctx.stepIndex % 20 === 0 ? 'crate' : 'slider', { position: [ctx.stepIndex / 10, 1] });
          if (id !== null) ids.push(id);
        }
        if (ctx.stepIndex % 30 === 5 && ids.length > 1) ctx.destroy(ids[ids.length - 2]!);
      });
      return { h, ids };
    };
    const a = record();
    const b = record();
    a.h.tick(95);
    b.h.tick(95);
    expect(a.ids).toEqual(b.ids);
    expect([...a.h.transforms()]).toEqual([...b.h.transforms()]);
    expect(a.h.spawned().length).toBeGreaterThan(3);
    const before = a.h.spawned();
    // A restart (the engine's, a new run): none left (colliders freed); ids keep counting, so an old id names nothing.
    expect(a.h.rt.queueUiEvent!({ kind: 'restart', doc: '', widget: '', name: '' }).ok).toBe(true);
    a.h.tick(1); // the restart is sampled in this step (a spawn it asked for is made at the restart boundary, then removed)
    const firstAfter = a.ids.length;
    const d = a.h.rt.getDiagnostics();
    const boundary = d.ok ? d.diagnostics.stepIndex : -1;
    a.h.tick(1);
    expect(a.h.spawned()).toEqual([]);
    for (const id of before) if (id !== undefined && a.h.log.added.some((s) => s.startsWith(`${id}@`))) expect(a.h.log.removed).toContain(id);
    a.h.tick(20);
    expect(a.ids[firstAfter]).toBe(`spawn-${firstAfter + 1}`);
    // The run began at the restart's boundary, after the copies numbered so far (tools name a run's copies from there).
    expect(a.h.rt.runStart!()).toEqual({ step: boundary, spawnBase: firstAfter, run: 1 });
    expect(b.h.rt.runStart!()).toEqual({ step: 0, spawnBase: 0, run: 0 });
  });
});

describe('spawn: per-copy property values', () => {
  it('a copy\'s root script takes its own values over the prefab\'s; undeclared keys, bad values and a root without a script are refused', () => {
    const got: Record<string, unknown> = {};
    const h = harness((ctx) => {
      if (ctx.stepIndex !== 20) return;
      got['own'] = ctx.spawn('pair', { position: [1, 1], properties: { target: 'box-spawner' } } as never);
      got['plain'] = ctx.spawn('pair', { position: [2, 1] });
      for (const [key, options] of [['undeclared', { position: [0, 0], properties: { speed: 3 } }], ['badValue', { position: [0, 0], properties: { target: 7 } }], ['notObject', { position: [0, 0], properties: [1] }], ['noScript', { position: [0, 0], properties: {} }]] as const) {
        got[key] = ctx.spawn(key === 'noScript' ? 'crate' : 'pair', options as never);
      }
    });
    h.tick(25);
    expect(h.diag().state).toBe('running');
    const said = h.diag().errors.map((e) => e.message).join('\n');
    expect(got['own']).toBe('spawn-1');
    expect(got['plain']).toBe('spawn-3');
    // The copy with its own value names the spawner; the other keeps the prefab's (remapped) reference.
    expect(h.calls).toContain('instantiate part spawn-1 -> box-spawner');
    expect(h.calls).toContain('instantiate part spawn-3 -> spawn-4');
    expect(got['undeclared']).toBeNull();
    expect(said).toContain('"speed" is not a property of "part"');
    expect(got['badValue']).toBeNull();
    expect(said).toContain('"target" does not satisfy');
    expect(got['notObject']).toBeNull();
    expect(said).toContain('properties must be an object');
    expect(got['noScript']).toBeNull();
    expect(said).toContain('has no script on its root');
  });

  it('a save keeps a copy\'s own values and a load spawns it with them (older saves without them still load)', () => {
    const prefabs = new Map(PREFABS.map((d) => [d.prefabId, d])) as never as ReadonlyMap<string, never>;
    const spawned = new Map<string, unknown>();
    const transforms = new Map<string, { position: number[]; rotation: number[]; scale: number[] }>();
    const host = {
      prefabs,
      spawned: () => spawned as never,
      live: () => false,
      liveCount: () => 0,
      inGame: (id: string) => spawned.has(id),
      transformOf: (id: string) => transforms.get(id) as never,
      entityRefKeysOf: () => ['target'],
      valuesProblem: (_b: string, v: Readonly<Record<string, unknown>>) => (Object.keys(v).every((k) => k === 'target') ? null : 'undeclared'),
      shapesProblem: () => null,
      refused: () => undefined,
    };
    const requests = new SpawnRequests(host);
    const id = requests.control('box-spawner').spawn('pair', { position: [1, 2, 3], properties: { target: 'box-spawner' } });
    expect(id).toBe('spawn-1');
    // The boundary applies it: the runtime adds the entities and tells the requests.
    for (const op of requests.take()) {
      if (op.op !== 'spawn') continue;
      requests.spawnApplied(op);
      for (const e of op.entities) {
        spawned.set(e.id, e);
        transforms.set(e.id, (e.components as { transform: { position: number[]; rotation: number[]; scale: number[] } }).transform);
      }
      requests.copyArrived(op);
    }
    const saved = requests.savedCopies();
    expect(saved).toEqual([{ prefabId: 'pair', ids: ['spawn-1', 'spawn-2'], position: [1, 2, 3], rotation: [0, 0, 0, 1], scale: [1, 1, 1], properties: { target: 'box-spawner' } }]);
    expect(requests.savedCopiesProblem(saved)).toBeNull();
    expect(requests.savedCopiesProblem([{ ...saved[0]!, properties: { speed: 1 } }])).toContain('properties: undeclared');
    // A crate that tumbled and was stretched is one a load takes.
    expect(requests.savedCopiesProblem([{ prefabId: 'crate', ids: ['spawn-9'], position: [0, 1, 0], rotation: [0.5, 0.5, 0.5, 0.5], scale: [1, 2, 0.5] }])).toBeNull();
    // A load: the copy comes back with its values; an older save's copy keeps the prefab's.
    requests.restore([saved[0]!, { prefabId: 'pair', ids: ['spawn-7', 'spawn-8'], position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }]);
    const ops = requests.take().filter((o) => o.op === 'spawn');
    const roots = ops.map((o) => (o.op === 'spawn' ? (o.entities[0]!.components as { behavior: { values: Record<string, unknown> } }).behavior.values : null));
    expect(roots).toEqual([{ target: 'box-spawner' }, { target: 'spawn-8' }]);
    // A copy that went is forgotten.
    requests.removed(['spawn-1']);
    spawned.clear();
    expect(requests.savedCopies()).toEqual([]);
  });
});

describe('spawn: a copy moves itself ("@self" in ownedTransforms)', () => {
  /** A bolt flies right 0.05 m per step by its own script; an authored bolt does too; a crate with a collider may not own itself. */
  const BOLT_PREFABS = [
    { prefabId: 'bolt', displayName: 'Bolt', createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'box-0020', components: { transform: at(0, 0), box: { size: [0.2, 0.2, 0.2], material: { color: '#ff00ff' } }, behavior: { behaviorId: 'bolt', values: {} } } }] },
    { prefabId: 'bolt-crate', displayName: 'Bolt crate', createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'box-0021', components: { transform: at(0, 0), box: { size: [1, 1, 1], material: { color: '#aa7733' } }, collider: { shape: { type: 'box', hx: 0.5, hy: 0.5 } }, mover: { waypoints: [[0, 1, 0]], speed: 1, mode: 'once' }, behavior: { behaviorId: 'bolt', values: {} } } }] },
  ];
  const boltSpec = (poke?: { other: string | null }) => createBehaviorModuleSpec({
    declaration: DECL,
    artifact: artifact('bolt', (ctx) => {
      if (ctx.phase !== 'transform') return;
      const me = ctx.world.transform(ctx.entityId)!;
      ctx.emit({ kind: 'transform', entityId: ctx.entityId, position: { x: me.position[0]! + 0.05 } });
      if (poke?.other !== null && poke?.other !== undefined && ctx.entityId === 'spawn-2') ctx.emit({ kind: 'transform', entityId: poke.other, position: { y: 9 } });
    }, [], ['@self']),
  });

  it('each copy (and an authored carrier) moves its own entity; deterministically; a destroyed copy is released', () => {
    const run = () => {
      let shots = 0;
      let kill = false;
      const h = harness((ctx) => {
        if (ctx.stepIndex >= 20 && shots < 2 && ctx.stepIndex % 5 === 0) {
          ctx.spawn('bolt', { position: [0, 2 + shots] });
          shots += 1;
        }
        if (kill) {
          ctx.destroy('spawn-1');
          kill = false;
        }
      }, { specs: [boltSpec()], prefabs: BOLT_PREFABS, entities: [{ id: 'box-bolt', components: { transform: at(-10, 1), box: { size: [0.2, 0.2, 0.2], material: { color: '#ff00ff' } }, behavior: { behaviorId: 'bolt', values: {} } } }] });
      h.tick(40);
      const mid = h.transforms();
      kill = true;
      h.tick(10);
      return { h, mid, end: h.transforms() };
    };
    const a = run();
    const b = run();
    expect(a.h.diag().state).toBe('running');
    // The copies flew right from x 0 at 0.05 m per step (spawned 5 steps apart).
    const x1 = a.mid.get('spawn-1')![0]!;
    const x2 = a.mid.get('spawn-2')![0]!;
    expect(x1).toBeGreaterThan(0.5);
    expect(x1 - x2).toBeCloseTo(0.25, 9);
    expect(a.mid.get('spawn-2')![1]).toBe(3);
    expect(a.mid.get('box-bolt')![0]).toBeGreaterThan(-10 + 1);
    // Destroyed copy gone; the other keeps flying; same inputs, same result.
    expect(a.end.has('spawn-1')).toBe(false);
    expect(a.end.get('spawn-2')![0]).toBeCloseTo(x2 + 0.5, 9);
    expect([...a.end]).toEqual([...b.end]);
  });

  it('"@self" owns only the instance\'s own entity; a copy whose body a mover moves may not own itself', () => {
    const poke = { other: 'spawn-1' as string | null };
    let n = 0;
    const a = harness((ctx) => {
      if (ctx.stepIndex >= 20 && n < 2) {
        ctx.spawn('bolt', { position: [0, 2] });
        n += 1;
      }
    }, { specs: [boltSpec(poke)], prefabs: BOLT_PREFABS });
    // The write to another copy is refused (logged); the run goes on.
    a.tick(30);
    expect(a.diag().state).toBe('running');
    expect(a.diag().errors.some((e) => e.message.includes('not_owner') && e.message.includes('ownedTransforms'))).toBe(true);
    let asked = false;
    const b = harness((ctx) => {
      if (ctx.stepIndex >= 20 && !asked) {
        asked = true;
        ctx.spawn('bolt-crate', { position: [0, 2] });
      }
    }, { specs: [boltSpec()], prefabs: BOLT_PREFABS });
    expect(() => b.tick(30)).toThrow();
    expect(b.diag().errors.some((e) => e.message.includes('physics'))).toBe(true);
  });

  it('a copy keeps its prefab objects\' tags: ctx.tags finds it until it is destroyed', () => {
    const shot = {
      prefabId: 'shot',
      displayName: 'Shot',
      createdRevision: 1,
      entityCount: 2,
      depth: 2,
      entities: [
        { localId: 'shot-root', components: { transform: at(0, 0) } },
        { localId: 'shot-hurt', parentLocalId: 'shot-root', tags: 0b11, components: { transform: at(0, 0) } },
      ],
    };
    const seen: Record<string, unknown> = {};
    const h = harness((ctx) => {
      const harmful = ctx.tags.mask('harmful');
      if (ctx.stepIndex === 20) seen['id'] = ctx.spawn('shot', { position: [1, 1] });
      if (ctx.stepIndex === 21) {
        seen['of'] = ctx.tags.of('spawn-2');
        seen['rootOf'] = ctx.tags.of('spawn-1');
        seen['found'] = ctx.tags.query(harmful);
      }
      if (ctx.stepIndex === 22) ctx.destroy('spawn-1');
      if (ctx.stepIndex === 24) seen['after'] = ctx.tags.query(harmful);
    }, { prefabs: [shot], tags: [{ bit: 0, name: 'harmful' }, { bit: 1, name: 'marked' }] });
    h.tick(30);
    expect(seen['id']).toBe('spawn-1');
    expect(seen['of']).toBe(0b11);
    expect(seen['rootOf']).toBe(0);
    expect(seen['found']).toEqual(['spawn-2']);
    expect(seen['after']).toEqual([]);
  });
});
