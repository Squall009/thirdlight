/**
 * A connection belongs to the play, not to a scene or a run: a real runtime
 * (instantiateRuntime) with two scenes, each with its own voxel world (region
 * files on disk streamed by `worker_threads` workers), and a real WebSocket
 * server sending a numbered message every few milliseconds throughout.
 *
 * The client's script sits on a Keep loaded object. It swaps scene A's world
 * for scene B's (each scene read by the host only some frames later, as a
 * slow disk would, while the server keeps sending), reloads scene B, the run
 * restarts (the engine's restart, an input-frame entry), and it swaps back to
 * scene A. Every message arrives once, in the order sent; the connection
 * stays open with one socket the whole time and sees one `open` and no close.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';

import { NetHost, socketTransport } from '@thirdlight/game-host';
import { createBehaviorModuleSpec, createSimulationRegistry, instantiateRuntime, registerSimulationModule, type ActionFrame, type BehaviorArtifact, type VoxelWorldConnection, type VoxelWorldPorts } from '@thirdlight/runtime';
import { chunkGrid, createWorldStore, WorkerPool } from '@thirdlight/voxel';

import { RegionSet } from '../../../tools/voxel-bench/regions';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { bundleWorker, DiskRegions, nodePoolWorker, REPO, TEST_WORLD_ID } from '../../../tools/voxel-bench/stream-node';

type Any = any;
const grid = chunkGrid(32);
const DT = 1 / 60;
const SETTINGS = { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
/** Frames the host takes to read a scene the game asked for (a slow disk): the server sends meanwhile. */
const READ_FRAMES = 30;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

let base = '';
const dirs: Record<string, string> = {};
let workerFile = '';

beforeAll(async () => {
  const out = join(REPO, 'dist', 'voxel-bench');
  mkdirSync(out, { recursive: true });
  base = mkdtempSync(join(out, 'net-session-'));
  workerFile = await bundleWorker('stream-worker-node', join(out, `net-session-worker-${process.pid}.mjs`));
  // Two small worlds: ground at 0 m and at 4 m over ±32 m.
  for (const [name, top] of [['a', 0], ['b', 8]] as const) {
    const s = createWorldStore(grid);
    flatGround(s, -64, 64, -64, 64, 3, top);
    dirs[name] = join(base, name);
    mkdirSync(dirs[name]!);
    const set = new RegionSet(s, 'stacked', 512, TEST_WORLD_ID);
    for (const [file, bytes] of set.allFiles()) writeFileSync(join(dirs[name]!, file), bytes);
  }
}, 120_000);

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
  rmSync(workerFile, { force: true });
});

function artifact(step: (ctx: Any) => void): BehaviorArtifact {
  return { behaviorId: 'client', sourceDigest: 'a'.repeat(64), manifestDigest: 'b'.repeat(64), outputDigest: 'c'.repeat(64), ownedTransforms: [], requiredModules: [], enginePins: [], namespace: { default: { instantiate: () => ({}), step: (_s: unknown, ctx: never) => step(ctx), dispose: () => {} } } };
}

const world = (id: string, name: string): Any => ({ id, components: { transform: T([0, 0, 0]), voxelWorld: { world: name, ring: { loadRadius: 32, loadHeight: 32 }, collision: { radius: 16, height: 16 } } } });

describe('a connection across scenes and runs', () => {
  it('a scene swap between two voxel worlds, a scene reload and a run restart: no message lost, the order kept, the connection open', { timeout: 120_000 }, async () => {
    // The server: a numbered message every 3 ms from the connection until told to stop.
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((res) => wss.once('listening', () => res()));
    let sent = 0;
    let sending: NodeJS.Timeout | null = null;
    let connections = 0;
    wss.on('connection', (ws) => {
      connections += 1;
      sending = setInterval(() => {
        const b = Buffer.alloc(4);
        b.writeUInt32BE(sent++, 0);
        ws.send(b, { binary: true });
      }, 3);
    });
    const url = `ws://127.0.0.1:${(wss.address() as { port: number }).port}/game`;

    // What the script saw.
    const got: number[] = [];
    const kinds: string[] = [];
    const states = new Set<string>();
    let job: ((ctx: Any) => void) | null = null;
    const spec = createBehaviorModuleSpec({
      declaration: { properties: [] } as never,
      artifact: artifact((ctx) => {
        if (ctx.phase !== 'intent') return;
        // Open once per play: a later call (a new run's script) returns the live connection.
        const c = ctx.net.open('game');
        states.add(c.state);
        for (const e of ctx.net.events('game')) {
          if (e.kind === 'message') got.push((e.data[0] << 24) | (e.data[1] << 16) | (e.data[2] << 8) | e.data[3]);
          else kinds.push(e.kind);
        }
        const j = job;
        job = null;
        j?.(ctx);
      }),
    });
    const registry = createSimulationRegistry();
    registerSimulationModule(registry, spec.id, spec);

    const pools: WorkerPool[] = [];
    const disks: DiskRegions[] = [];
    const opened: string[] = [];
    const ports: VoxelWorldPorts = {
      open: async (name: string): Promise<VoxelWorldConnection> => {
        opened.push(name);
        const disk = new DiskRegions(dirs[name]!);
        disks.push(disk);
        const pool = new WorkerPool({ size: 1, create: () => nodePoolWorker(workerFile), timeoutMs: 30_000, maxQueued: 256 });
        pools.push(pool);
        return { grid, worldId: TEST_WORLD_ID, source: disk.source(grid, 'stacked', 512), pool };
      },
    };
    const sceneA = [
      { id: 'cam-main', components: { transform: T([0, 6, 12]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 200 } } },
      { id: 'client', keepLoaded: true, components: { transform: T([0, 1, 0]), behavior: { behaviorId: 'client', values: {} } } },
      world('world-a', 'a'),
    ];
    const scenes: Record<string, Any[]> = { 'scene-a': sceneA, 'scene-b': [world('world-b', 'b')] };
    const snapshot = {
      snapshotId: 'session@r1',
      projectId: 'session',
      revision: 1,
      scene: { schemaVersion: 4, sceneId: 'scene-a', revision: 1, entities: sceneA },
      scenes: [
        { sceneId: 'scene-a', start: true, entityIds: sceneA.map((e) => e.id) },
        { sceneId: 'scene-b', start: false },
      ],
    };
    let restartAt = -1;
    const sample = (stepIndex: number): ActionFrame => (stepIndex === restartAt ? ({ stepIndex, ui: [{ kind: 'restart', doc: '', widget: '', name: '' }] } as ActionFrame) : { stepIndex });
    const net = new NetHost({ addresses: { game: url } }, socketTransport());
    const now = { t: 0 };
    const res = instantiateRuntime({ snapshot, registry, modules: [spec.id], actions: { sample }, settings: SETTINGS, clock: () => now.t, driver: { kind: 'manual' }, voxels: ports, net } as never);
    if (!res.ok) throw new Error(`instantiate failed: ${JSON.stringify(res.error)}`);
    const rt = res.runtime as Any;
    expect(rt.start().ok).toBe(true);
    const reads: { sceneId: string; due: number }[] = [];
    let frames = 0;
    const loaded = (): string[] => Object.entries((rt.sceneSet().status ?? {}) as Record<string, string>).filter(([, s]) => s === 'loaded').map(([id]) => id).sort();
    const tick = async (n = 1): Promise<void> => {
      for (let i = 0; i < n; i++) {
        now.t += DT;
        frames += 1;
        const r = rt.tick(now.t);
        if (!r.ok) throw new Error(JSON.stringify(r.error));
        for (const q of rt.takeSceneRequests()) reads.push({ sceneId: q.sceneId, due: frames + READ_FRAMES });
        for (const q of reads.filter((x) => x.due <= frames)) {
          reads.splice(reads.indexOf(q), 1);
          rt.provideScene(q.sceneId, { ok: true, entities: scenes[q.sceneId] });
        }
        await sleep(2);
      }
    };
    const inStep = async (fn: (ctx: Any) => void): Promise<void> => {
      job = fn;
      for (let i = 0; i < 100 && job !== null; i++) await tick();
      expect(job).toBeNull();
    };
    try {
      await tick(30);
      expect(states.has('open')).toBe(true);
      expect(loaded()).toEqual(['scene-a']);

      // Scene A's world for scene B's (B read 30 frames later; the server keeps sending).
      await inStep((ctx) => ctx.scenes.load('scene-b', { unload: ['scene-a'] }));
      await tick(READ_FRAMES + 30);
      expect(loaded()).toEqual(['scene-b']);
      const afterSwap = got.length;
      // Scene B reloaded.
      await inStep((ctx) => ctx.scenes.reload('scene-b'));
      await tick(READ_FRAMES + 30);
      expect(loaded()).toEqual(['scene-b']);
      // The run restarts (the engine's restart, on the input frame of a step).
      const step = (rt.getDiagnostics().diagnostics as Any).stepIndex as number;
      restartAt = step + 3;
      await tick(READ_FRAMES + 30);
      expect(rt.runStart().run).toBe(1);
      // And back to scene A.
      await inStep((ctx) => ctx.scenes.load('scene-a', { unload: ['scene-b'] }));
      await tick(READ_FRAMES + 30);
      expect(loaded()).toEqual(['scene-a']);
      expect(got.length).toBeGreaterThan(afterSwap);

      // The server stops; everything it sent arrives, once, in order.
      if (sending !== null) clearInterval(sending);
      await sleep(50);
      for (let i = 0; i < 400 && got.length < sent; i++) await tick();
      expect(sent).toBeGreaterThan(100);
      expect(got).toEqual(Array.from({ length: sent }, (_, i) => i));
      expect(kinds).toEqual(['open']);
      expect([...states]).toEqual(['connecting', 'open']);
      expect(connections).toBe(1);
      expect(net.open).toBe(1);
      // Both worlds were opened by their scenes (A again on the way back).
      expect(opened.filter((n) => n === 'b').length).toBeGreaterThanOrEqual(1);
      expect(opened.filter((n) => n === 'a').length).toBeGreaterThanOrEqual(2);
    } finally {
      if (sending !== null) clearInterval(sending);
      rt.dispose();
      for (const p of pools) p.close();
      for (const d of disks) void d.close();
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
    }
  });
});
