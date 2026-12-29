/**
 * `ctx.spawn` / `ctx.destroy` through the production composition
 * (the real game host, the character controller in its platformer profile
 * on the plane z = 0, Rapier physics) with neutral prefabs:
 *
 * - a spawned crate blocks the walking character; destroying it frees its
 *   collider and the character walks on;
 * - a spawned collectible is collected and counted;
 * - a copy with a collider comes in at any angle and scale, a loose one
 *   falls from there, and a size the physics cannot build is refused without
 *   stopping the game;
 * - a new run (the host's replay, the engine restart) removes every spawned
 *   entity (and its collider).
 */
import { describe, expect, it } from 'vitest';

import { createGameAudioOwner, createGameHost } from '@thirdlight/game-host';
import { createPhysicsPort3D } from '@thirdlight/physics-rapier';
import { createBehaviorModuleSpec, physics3DConfigOf } from '@thirdlight/runtime';
import { withGameModules } from '../../game-modules';

type Any = any;
const DT = 1 / 120;
const T = { rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const at = (x: number, y: number, z = 0) => ({ position: [x, y, z], ...T });
const SETTINGS = { run_speed: 5, jump_velocity: 8, gravity_y: -20, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };

const PREFABS = [
  { prefabId: 'crate', displayName: 'Crate', createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'box-0001', components: { transform: at(0, 0), box: { size: [1, 1, 1], material: { color: '#aa7733' } }, collider: { shape: { type: 'box', hx: 0.5, hy: 0.5, hz: 0.5 } } } }] },
  { prefabId: 'token', displayName: 'Token', createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'box-0002', components: { transform: at(0, 0), box: { size: [0.4, 0.4, 0.1], material: { color: '#ffcc00' } }, collectible: { counter: 'items', size: [0.6, 0.6] } } }] },
  { prefabId: 'chunk', displayName: 'Chunk', createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'box-0003', components: { transform: at(0, 0), box: { size: [1, 1, 1], material: { color: '#999999' } }, collider: { shape: { type: 'box', hx: 0.5, hy: 0.5, hz: 0.5 } }, physicsBody: {} } }] },
  { prefabId: 'shard', displayName: 'Shard', createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'box-0004', components: { transform: at(0, 0), collider: { shape: { type: 'convex', points: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]] } } } }] },
];

class FakeNode {
  textContent = '';
  children: Any[] = [];
  appendChild(c: Any): void {
    this.children.push(c);
  }
  remove(): void {}
  setAttribute(): void {}
  addEventListener(): void {}
  removeEventListener(): void {}
}

/** A neutral level (a long floor, top at y = 0), a script on a marker box that runs `script` every step. */
async function level(script: (ctx: Any) => void) {
  const entities: Any[] = [
    { id: 'cam-main', components: { transform: at(0, 4, 12), camera: { type: 'perspective', fovY: 45, near: 0.1, far: 200 } } },
    { id: 'player-0001', components: { transform: at(0, 0.91), controller: { profile: 'arcade', plane: { axis: 'z', origin: 0 } } } },
    { id: 'spawn-0001', components: { transform: at(0, 0.91), playerSpawn: {} } },
    { id: 'floor-0001', components: { transform: at(10, -0.5), box: { size: [60, 1, 2], material: { color: '#888888' } }, collider: { shape: { type: 'box', hx: 30, hy: 0.5, hz: 1 } } } },
    { id: 'box-director', components: { transform: at(0, -5), box: { size: [0.2, 0.2, 0.2], material: { color: '#ffffff' } }, behavior: { behaviorId: 'director', values: {} } } },
  ];
  const physics = await createPhysicsPort3D(physics3DConfigOf(entities, SETTINGS)!);
  if (!physics.ok) throw new Error(JSON.stringify(physics.error));
  const director = createBehaviorModuleSpec({
    declaration: { properties: [{ key: 'speed', label: 'Speed', type: 'number', default: 1, min: 0, max: 10, step: 1 }] } as Any,
    artifact: {
      behaviorId: 'director',
      sourceDigest: 'a'.repeat(64),
      manifestDigest: 'b'.repeat(64),
      outputDigest: 'c'.repeat(64),
      ownedTransforms: [],
      requiredModules: [],
      enginePins: [],
      namespace: { default: { instantiate: () => ({}), step: (_s: unknown, ctx: Any) => script(ctx) } },
    } as Any,
  });
  const host = createGameHost(withGameModules({
    snapshot: {
      snapshotId: 'spawns@r1',
      projectId: 'spawns',
      revision: 1,
      scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities },
      prefabs: PREFABS,
    },
    settings: SETTINGS,
    physics: physics.port,
    behaviorModules: [director],
    adapter: () => null,
    input: {
      sample: (stepIndex: number) => ({ stepIndex, moveX: 1, jump: 'none' }),
      sampleMenu: () => ({ confirm: false, mute: false, confirmNeedsRelease: false }),
      markConfirmConsumed: () => undefined,
      dispose: () => undefined,
    },
    audio: createGameAudioOwner({ contextFactory: () => null } as Any),
    readArtifact: async () => new ArrayBuffer(0),
    container: new FakeNode(),
    buildId: 'b',
    assetPaths: {},
    document: { createElement: () => new FakeNode() },
  } as Any));
  const mounted = host.mount();
  if (!mounted.ok) throw new Error(JSON.stringify(mounted.error));
  const rt: Any = host.runtime;
  let now = 0;
  const tick = (n = 1): void => {
    for (let i = 0; i < n; i++) {
      now += DT;
      const r = rt.tick(now);
      if (!r.ok) throw new Error(JSON.stringify(r.error));
    }
  };
  tick();
  const x = (): number => rt.getInterpolatedState().state.transforms.find((t: Any) => t.id === 'player-0001').position[0];
  const probe = (p: { x: number; y: number }, half: { x: number; y: number }): string[] => (physics.port as Any).overlap({ type: 'box', hx: half.x, hy: half.y, hz: 0.2 }, { x: p.x, y: p.y, z: 0 });
  return { host, rt, tick, x, probe, physics: physics.port };
}

describe('ctx.spawn / ctx.destroy (real host, platformer, Rapier)', () => {
  it('a spawned crate blocks the character; destroying it frees its collider and the character walks on', async () => {
    // Scripts run from the first step; the test asks once the run is live.
    let crate: string | null = null;
    let spawnNow = false;
    let destroyNow = false;
    const L = await level((ctx) => {
      if (spawnNow) {
        crate = ctx.spawn('crate', { position: [3, 0.5] });
        spawnNow = false;
      }
      if (destroyNow) {
        ctx.destroy(crate);
        destroyNow = false;
      }
    });
    spawnNow = true;
    L.tick(180); // 1.5 s of walking right at 5 m/s would reach x ≈ 7.5 without the crate
    expect(crate).toBe('spawn-1');
    // Stopped at the crate's left face (x 2.5) minus the capsule radius (0.3).
    expect(L.x()).toBeLessThan(2.2 + 0.02);
    expect(L.x()).toBeGreaterThan(2.0);
    expect(L.probe({ x: 3, y: 0.5 }, { x: 0.2, y: 0.2 })).toEqual(['spawn-1']);
    destroyNow = true;
    L.tick(120);
    expect(L.probe({ x: 3, y: 0.5 }, { x: 0.2, y: 0.2 })).toEqual([]);
    expect(L.x()).toBeGreaterThan(5);
    expect(L.rt.sceneSet().spawned).toEqual([]);
  });

  it('a copy with a collider stands at the angle and scale it was given, and a loose one falls from there', async () => {
    const h = Math.SQRT1_2;
    let go = false;
    const got: (string | null)[] = [];
    const L = await level((ctx) => {
      if (!go) return;
      go = false;
      // 1 x 4 x 1, laid along x by a quarter turn about z, and along z by one about x.
      got.push(ctx.spawn('crate', { position: [20, 5, 0], rotation: [0, 0, h, h], scale: [1, 4, 1] }));
      got.push(ctx.spawn('crate', { position: [30, 5, 0], rotation: [h, 0, 0, h], scale: [1, 4, 1] }));
      got.push(ctx.spawn('chunk', { position: [15, 1, 0], rotation: [0.1, 0.2, 0.3, 0.9], scale: [0.4, 0.2, 0.6] }));
    });
    go = true;
    L.tick(2);
    expect(got).toEqual(['spawn-1', 'spawn-2', 'spawn-3']);
    const at3 = (x: number, y: number, z: number): string[] => (L.physics as Any).overlap({ type: 'box', hx: 0.05, hy: 0.05, hz: 0.05 }, { x, y, z });
    expect(at3(21.8, 5, 0)).toEqual(['spawn-1']);
    expect(at3(20, 6.8, 0)).toEqual([]);
    expect(at3(30, 5, 1.8)).toEqual(['spawn-2']);
    expect(at3(30, 6.8, 0)).toEqual([]);
    const chunk = (): Any => L.rt.getInterpolatedState().state.transforms.find((t: Any) => t.id === 'spawn-3');
    const n = Math.hypot(0.1, 0.2, 0.3, 0.9);
    [0.1, 0.2, 0.3, 0.9].forEach((v, i) => expect(chunk().rotation[i]).toBeCloseTo(v / n, 1));
    L.tick(360);
    expect(chunk().scale).toEqual([0.4, 0.2, 0.6]);
    // At rest on one of its faces (half of 0.4, 0.2 or 0.6 above the floor).
    expect([0.1, 0.2, 0.3].some((y) => Math.abs(chunk().position[1] - y) < 0.02)).toBe(true);
  });

  it('a size the physics cannot build is refused with a line, and the game and its script go on', async () => {
    let step = 0;
    const got: (string | null)[] = [];
    const L = await level((ctx) => {
      step += 1;
      if (step === 5) got.push(ctx.spawn('shard', { position: [20, 5], scale: 1e-4 }), ctx.spawn('shard', { position: [20, 5], scale: [0.2, 3, 0.1] }));
      if (step === 10) got.push(ctx.spawn('crate', { position: [25, 5] }));
    });
    L.tick(20);
    expect(got).toEqual([null, 'spawn-1', 'spawn-2']);
    expect(L.rt.sceneSet().spawned.map((e: Any) => e.id)).toEqual(['spawn-1', 'spawn-2']);
    const d = L.rt.getDiagnostics().diagnostics;
    expect(d.state).toBe('running');
    expect(d.errors.filter((e: Any) => e.message.includes('too small for the physics'))).toHaveLength(1);
  });

  it('a spawned collectible is collected and counted; a new run removes spawned entities and their colliders', async () => {
    let asked = true;
    const L = await level((ctx) => {
      if (!asked) {
        asked = true;
        ctx.spawn('token', { position: [2, 0.9] });
        ctx.spawn('crate', { position: [20, 0.5] });
      }
    });
    asked = false;
    L.tick(90);
    expect(L.rt.gameCounters().counters).toEqual({ items: 1 });
    expect(L.rt.hiddenEntities().has('spawn-1')).toBe(true);
    expect(L.probe({ x: 20, y: 0.5 }, { x: 0.2, y: 0.2 })).toEqual(['spawn-2']);
    expect(L.host.control('replay').ok).toBe(true);
    L.tick(2);
    expect(L.rt.sceneSet().spawned).toEqual([]);
    expect(L.probe({ x: 20, y: 0.5 }, { x: 0.2, y: 0.2 })).toEqual([]);
    expect(L.rt.gameCounters().counters).toEqual({});
  });
});
