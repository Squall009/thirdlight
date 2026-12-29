/**
 * What walls do to sound in a running game: a real runtime over a voxel world on disk (streamed and derived in
 * `worker_threads` workers) with a house in its own grid, turned 30°, the engine's physics port (Rapier), a door
 * object in its doorway and a script that plays sounds.
 *
 * Checked: a shot in the house is told muffled with its play command, less so once the door is gone, and not at all
 * where one looks through the doorway; a hole blown in the wall by `ctx.voxels.damage` opens it up within a few asks;
 * the room echoes and the street hardly does; a project that turned both off is told nothing.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPhysicsPort3D } from '@thirdlight/physics-rapier';
import { createBehaviorModuleSpec, createSimulationRegistry, instantiateRuntime, neutralFrame, registerSimulationModule, type AudioCommand, type BehaviorArtifact, type BehaviorVoxels, type Runtime, type VoxelWorldConnection } from '@thirdlight/runtime';
import { anchoredDefinition, boxChunks, BUILDING_GENERATOR, BUILDING_GENERATOR_VERSION, chunkGrid, createDenseChunk, createWorldStore, gridChunkExtent, GridFrame, parseStructureDefinition, VOXEL_ROLE, VOXEL_SIZE_M, WorkerPool, type PaletteStore } from '@thirdlight/voxel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RegionSet } from './regions';
import { bundleWorker, DiskRegions, nodePoolWorker, REPO, TEST_WORLD_ID } from './stream-node';

const grid = chunkGrid(32);
const M = VOXEL_SIZE_M;
const DT = 1 / 60;
const T = { rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const GROUND = 3;
const BRICK = 9;
/** The house: 6 × 5 m, walls 3 m, a doorway 1.5 m wide and 2.5 m tall in its front wall (z 0). */
const HOUSE = { w: 12, d: 10, h: 6 } as const;
const YAW = Math.PI / 6;
const PLACE = { gridId: 1, position: [0, 0, 0] as [number, number, number], yawRad: YAW, box: { minX: 0, minY: 0, minZ: 0, maxX: HOUSE.w - 1, maxY: HOUSE.h - 1, maxZ: HOUSE.d - 1 } };
const frame = new GridFrame(PLACE);
/** Metres in the house's own frame, in the world. */
const at = (x: number, y: number, z: number): [number, number, number] => frame.toWorld(x, y, z);
/** In the room, away from the door; and in the street: before the door, and before the wall beside it. */
const IN_ROOM = at(1.2, 1.7, 3);
const STREET = at(1.2, 1.7, -5);
/** The door in its doorway, as thick as one is. */
const DOOR = { type: 'box', hx: 0.75, hy: 1.25, hz: 0.05 };
const DOORWAY = at(3.25, 1.75, 0.25);
const MATERIALS = [
  { materialId: 'earth', name: 'Earth', shader: 'standard', voxel: { id: GROUND, use: 'terrain' } },
  { materialId: 'brick', name: 'Brick', shader: 'standard', physical: { density: 1900, friction: 0.7, restitution: 0 }, voxel: { id: BRICK, use: 'construction' } },
];

let dir = '';
let workerFile = '';
let names: string[] = [];
const disks: DiskRegions[] = [];
const runtimes: { dispose(): unknown }[] = [];

function write(store: PaletteStore, folder: string, gridId: number): string[] {
  mkdirSync(folder, { recursive: true });
  return [...new RegionSet(store, 'stacked', 512, TEST_WORLD_ID, gridId).allFiles()].map(([name, b]) => {
    writeFileSync(join(folder, name), b);
    return name;
  });
}

beforeAll(async () => {
  const base = join(REPO, 'dist', 'voxel-bench');
  mkdirSync(base, { recursive: true });
  dir = mkdtempSync(join(base, 'sound-walls-'));
  workerFile = await bundleWorker('stream-worker-node', join(base, `sound-walls-worker-${process.pid}.mjs`));
  const ground = createWorldStore(grid);
  for (let x = -64; x < 64; x++) for (let z = -64; z < 64; z++) for (let y = -4; y < 0; y++) ground.setVoxel(x, y, z, { material: GROUND, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
  write(ground, join(dir, 'world'), 0);
  const def = anchoredDefinition(parseStructureDefinition({
    footprint: [{ id: 'room', points: [[0, 0], [HOUSE.w, 0], [HOUSE.w, HOUSE.d], [0, HOUSE.d]] }],
    storeys: 1, storeyHeight: HOUSE.h + 1, foundationDepth: 0,
    roof: { shape: 'flat', overhang: 0, axis: 'x' },
    materials: { wall: BRICK, floor: BRICK, roof: BRICK, foundation: BRICK, stair: BRICK },
    openings: [{ id: 'door', polygon: 'room', edge: 0, storey: 0, at: 5, width: 3, height: 5, sill: 0 }],
    stairs: [], generator: BUILDING_GENERATOR_VERSION,
  }));
  const house = createWorldStore(grid);
  const out = createDenseChunk(grid);
  for (const c of boxChunks(grid, BUILDING_GENERATOR.box(def))) if (BUILDING_GENERATOR.chunk(def, grid, c.cx, c.cy, c.cz, out)) house.importChunk(c.cx, c.cy, c.cz, out);
  names = write(house, join(dir, 'house'), 1);
}, 60_000);

afterAll(async () => {
  for (const rt of runtimes) rt.dispose();
  for (const d of disks) await d.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(workerFile, { force: true });
});

type Ctx = { voxels: BehaviorVoxels; audio: { play(id: string, o: object): number }; entity(id: string): { set(component: string, patch: object): { ok: boolean } } | null };

async function game(settings: Record<string, unknown> = {}): Promise<{ rt: Runtime; step<R>(fn: (ctx: Ctx) => R | undefined): Promise<R>; sounds: AudioCommand[] }> {
  const r = await createPhysicsPort3D({ character: { position: { x: 0, y: 0, z: 0 }, radius: 0.3, halfHeight: 0.5, offset: { x: 0, y: 0.8, z: 0 } }, noCharacter: true, statics: [{ entityId: 'door', shape: DOOR, position: { x: DOORWAY[0], y: DOORWAY[1], z: DOORWAY[2] }, rotation: { x: 0, y: Math.sin(YAW / 2), z: 0, w: Math.cos(YAW / 2) } }], solver: { hz: 60, gravityY: -9.81 }, controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: 0.8, minSlopeSlideRad: 0.9, autostep: false } });
  if (!r.ok) throw new Error(r.error.message);
  const voxels = {
    materials: MATERIALS,
    open: async (): Promise<VoxelWorldConnection> => {
      const [disk, house] = [new DiskRegions(join(dir, 'world')), new DiskRegions(join(dir, 'house'))];
      disks.push(disk, house);
      const source = house.source(grid, 'stacked', 512, 64, 1);
      const opened = { place: PLACE, source, extent: await gridChunkExtent(source, 'stacked', names) };
      return { grid, worldId: TEST_WORLD_ID, source: disk.source(grid, 'stacked', 512), pool: new WorkerPool({ size: 2, create: () => nodePoolWorker(workerFile), timeoutMs: 10_000, maxQueued: 256 }), grids: [opened], placements: [PLACE], openGrid: () => Promise.resolve(opened) };
    },
  };
  let job: ((ctx: Ctx) => boolean) | null = null;
  const artifact = {
    behaviorId: 'probe', sourceDigest: 'a'.repeat(64), manifestDigest: 'b'.repeat(64), outputDigest: 'c'.repeat(64), ownedTransforms: [], requiredModules: [], enginePins: [],
    namespace: { default: { instantiate: () => ({}), step: (_s: unknown, ctx: Ctx) => void (job?.(ctx) === true && (job = null)), dispose: () => {} } },
  } as unknown as BehaviorArtifact;
  const spec = createBehaviorModuleSpec({ declaration: { properties: [] } as never, artifact });
  const registry = createSimulationRegistry();
  registerSimulationModule(registry, spec.id, spec);
  const entities = [
    { id: 'world', components: { transform: { position: [0, 1, 0], ...T }, voxelWorld: { world: 'a', ring: { loadRadius: 24, loadHeight: 16 }, collision: { radius: 16, height: 16 } } } },
    { id: 'eye', components: { transform: { position: STREET, ...T }, camera: { projection: 'perspective', fovY: 60, near: 0.1, far: 200 } } },
    { id: 'probe', components: { transform: { position: [0, 0, 0], ...T }, behavior: { behaviorId: 'probe', values: {} } } },
    { id: 'door', components: { transform: { position: DOORWAY, rotation: [0, Math.sin(YAW / 2), 0, Math.cos(YAW / 2)], scale: [1, 1, 1] }, collider: { shape: DOOR } } },
  ];
  const snapshot = { snapshotId: 'sound-0001@r1', projectId: 'sound-0001', revision: 1, scene: { schemaVersion: 4, sceneId: 'main', revision: 1, entities }, scenes: [{ sceneId: 'main', start: true, entityIds: entities.map((e) => e.id) }] };
  const now = { t: 0 };
  const res = instantiateRuntime({ snapshot, registry, modules: [spec.id], actions: { sample: (i: number) => neutralFrame(i) }, physics: r.port, settings, clock: () => now.t, driver: { kind: 'manual' }, voxels } as never);
  if (!res.ok) throw new Error(JSON.stringify(res.error));
  const rt = res.runtime;
  runtimes.push(rt);
  expect(rt.start().ok).toBe(true);
  const sounds: AudioCommand[] = [];
  const step = async <R>(fn: (ctx: Ctx) => R | undefined): Promise<R> => {
    let out = null as { r: R } | null;
    job = (ctx) => {
      const x = fn(ctx);
      if (x !== undefined) out = { r: x };
      return out !== null;
    };
    for (let i = 0; out === null; i += 1) {
      if (i > 20_000) throw new Error('the step never came');
      now.t += DT;
      const t = rt.tick(now.t);
      if (!t.ok) throw new Error(JSON.stringify(t.error));
      sounds.push(...rt.takeAudioRequests!());
      await new Promise((ok) => setTimeout(ok, 1));
    }
    return out!.r;
  };
  // The house and its bodies stand.
  let quiet = 0;
  await step((ctx) => ((quiet = ctx.voxels.coverageAt(...at(1.2, 1.2, 0.25)) !== null && ctx.voxels.isResident({ min: [-16, -2, -16], max: [16, 6, 16] }) ? quiet + 1 : 0) > 30 ? true : undefined));
  return { rt, step, sounds };
}

/** The shot a script fires at a place, as its play command leaves the simulation. */
async function shot(g: Awaited<ReturnType<typeof game>>, position: readonly number[], options: object = {}): Promise<Extract<AudioCommand, { op: 'play' }>> {
  await g.step((ctx) => (ctx.audio.play('shot', { position, maxDistance: 60, ...options }) > 0 ? true : undefined));
  return g.sounds.filter((c) => c.op === 'play').at(-1) as Extract<AudioCommand, { op: 'play' }>;
}
const hear = (g: Awaited<ReturnType<typeof game>>, ear: [number, number, number], sound: [number, number, number], times = 1): { muffled: number; room: { seconds: number; level: number; enclosed: number } } => {
  let a = null as unknown as { muffled: readonly number[]; rooms: readonly { seconds: number; level: number; enclosed: number }[] };
  for (let i = 0; i < times; i += 1) a = g.rt.sound!.hear({ ears: [{ view: 'main', at: ear }], sounds: [{ at: sound, ear: 0 }] }) as never;
  return { muffled: a.muffled[0]!, room: a.rooms[0]! };
};

describe('sound in a house', () => {
  it('a shot is muffled by the closed house, less with its door gone, and opened up by a hole in the wall', async () => {
    const g = await game();
    const open = await shot(g, at(1.2, 1.7, -12));
    expect(open.muffled ?? 0).toBe(0);
    const shut = await shot(g, IN_ROOM);
    // Brick of 1900 kg/m³ takes about 0.7 of it.
    expect(shut.muffled).toBeGreaterThan(0.55);
    expect(shut.muffled).toBeLessThan(0.85);
    expect((await shot(g, IN_ROOM, { muffle: 0 })).muffled).toBeUndefined();

    // The straight line through the doorway: the door alone is in between.
    expect(hear(g, at(3.25, 1.7, -5), at(3.25, 1.4, 3)).muffled).toBeCloseTo(0.5, 1);

    // The door that is open: straight through not at all, from the side by the way round.
    await g.step((ctx) => {
      expect(ctx.entity('door')!.set('object', { active: false })).toMatchObject({ ok: true });
      return true;
    });
    await g.step(() => true);
    expect(hear(g, at(3.25, 1.7, -5), at(3.25, 1.4, 3)).muffled).toBe(0);
    const aside = hear(g, STREET, IN_ROOM, 8).muffled;
    expect(aside).toBeLessThan(shut.muffled! - 0.15);
    expect(aside).toBeGreaterThan(0.05);
    await g.step((ctx) => {
      expect(ctx.entity('door')!.set('object', { active: true })).toMatchObject({ ok: true });
      return true;
    });
    await g.step(() => true);
    expect(hear(g, STREET, IN_ROOM, 8).muffled).toBeGreaterThan(0.55);

    // A hole in the wall, a metre beside the straight line.
    const hit = await g.step((ctx) => ctx.voxels.damage({ center: at(2.2, 1.5, 0.25), radius: 0.9 }, { amount: 60, rubble: false }));
    expect(hit).toMatchObject({ ok: true });
    await g.step((ctx) => (ctx.voxels.raycast(at(2.2, 1.6, -3), [at(0, 0, 1)[0], 0, at(0, 0, 1)[2]], 5) === null ? true : undefined));
    expect(hear(g, STREET, IN_ROOM, 5).muffled).toBeLessThan(0.35);
  }, 60_000);

  it('the room echoes, with its door open too; the street before it hardly does', async () => {
    const g = await game();
    const room = hear(g, at(3, 1.7, 2.5), IN_ROOM).room;
    expect(room.enclosed).toBeGreaterThan(0.95);
    expect(room.seconds).toBeGreaterThan(0.4);
    expect(room.level).toBeGreaterThan(0.2);
    expect(hear(g, at(3, 1.7, -8), IN_ROOM).room.level).toBeLessThan(room.level / 10);
  }, 60_000);

  it('is not worked out for a project that wants neither', async () => {
    const g = await game({ audio_muffling: 0, audio_echo: 0 });
    expect((await shot(g, IN_ROOM)).muffled).toBeUndefined();
    expect(g.rt.sound!.hear({ ears: [], sounds: [] })).toBeNull();
  }, 60_000);
});
