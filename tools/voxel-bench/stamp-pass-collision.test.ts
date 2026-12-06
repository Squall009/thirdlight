/**
 * A stamped object whose cells do not collide, against real boundaries: a world of flat ground and a deck of
 * whole prop cells written as region files on disk, a streamer deriving it with the world rules in
 * `worker_threads` workers, and the engine's physics backend (Rapier through physics-rapier's port) holding a
 * body a chunk, built from the streamer's joined collision as Play builds it, beside the deck's own collider (a
 * slab 0.2 m high). With the object's box handed to the streamer (the runtime's path: its model's bounds at its
 * transform, in the lattice's cells), a capsule walks from the ground onto the deck's collider (a step its
 * controller takes) and stands at 0.2 m; without it, the cells' 0.5 m step stops it and a capsule dropped on the
 * deck rests on the cells. The walk graph and the light read the cells alike either way.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPhysicsPort3D, type ColliderShape3D, type RapierPhysicsPort3D } from '@thirdlight/physics-rapier';
import { chunkGrid, chunkOrigin, collisionBodyParts, collisionGeometry, createWorldStore, jobRadius, VOXEL_ROLE, VOXEL_SIZE_M, VoxelStreamer, WORLD_RULES, WorkerPool, type StreamRing } from '@thirdlight/voxel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { latticePassBox } from '../../packages/runtime/src/collision-passes';
import { modelBoundsBox } from '../../packages/runtime/src/prop-light-shape';
import { RegionSet } from './regions';
import { bundleWorker, DiskRegions, nodePoolWorker, REPO } from './stream-node';
import { putVoxel } from './scenes';
import { MAT } from './world-kit';
import { TEST_WORLD_ID } from './test-world-id';

const grid = chunkGrid(32);
const RING: StreamRing = { loadRadius: 24, unloadRadius: 32, loadHeight: 24, unloadHeight: 32, nearRadius: 16 };
/** The deck's cells: x 0 … 7, z −4 … 3, one row at y 0 (its cells' top 0.5 m over the ground at y 0). */
const DECK = { x0: 0, x1: 8, z0: -4, z1: 4 };
/** The deck model's recorded bounds (metres, its own frame) and where it stands: 4 m by 4 m, 0.2 m high. */
const DECK_BOUNDS = { min: [0, 0, -2] as const, max: [4, 0.2, 2] as const };
const DECK_AT = { position: [0, 0, 0] as const, rotation: [0, 0, 0, 1] as const, scale: [1, 1, 1] as const };
const COLLIDER_TOP_M = 0.2;
const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };
type Part = Extract<ColliderShape3D, { type: 'compound' }>['parts'][number];

let dir = '';
let workerFile = '';
const pools: WorkerPool[] = [];
const disks: DiskRegions[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tl-stamp-pass-'));
  workerFile = await bundleWorker('stream-worker-node', join(REPO, 'dist', 'voxel-bench', `stream-worker-pass-${process.pid}.mjs`));
  const store = createWorldStore(grid);
  for (let x = -24; x < 24; x++) for (let z = -24; z < 24; z++) for (let y = -3; y < 0; y++) putVoxel(store, x, y, z, MAT.grass, VOXEL_ROLE.terrain);
  for (let x = DECK.x0; x < DECK.x1; x++) for (let z = DECK.z0; z < DECK.z1; z++) putVoxel(store, x, 0, z, MAT.stone, VOXEL_ROLE.prop);
  mkdirSync(join(dir, 'world'), { recursive: true });
  for (const [name, b] of new RegionSet(store, 'stacked', 512, TEST_WORLD_ID).allFiles()) writeFileSync(join(dir, 'world', name), b);
}, 120_000);

afterAll(async () => {
  for (const p of pools) p.close();
  for (const d of disks) await d.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(workerFile, { force: true });
});

/** A settled streamer round the deck, the deck's box handed to it or not. */
async function deckStreamer(pass: boolean, before: boolean): Promise<VoxelStreamer> {
  const pool = new WorkerPool({ size: 2, create: () => nodePoolWorker(workerFile), timeoutMs: 10_000, maxQueued: 256 });
  pools.push(pool);
  const disk = new DiskRegions(join(dir, 'world'));
  disks.push(disk);
  const s = new VoxelStreamer({ store: createWorldStore(grid), source: disk.source(grid, 'stacked', 512), pool, ring: RING, budgetBytes: 64 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES, sectionEdge: 16, deriveMsPerUpdate: 10_000, mips: [] });
  const box = latticePassBox(modelBoundsBox({ model: { asset: { assetId: 'deck' } } }, DECK_AT, { deck: DECK_BOUNDS })!, null);
  if (pass && before) s.setCollisionPass('deck', box);
  s.setFocus(1, 0, 0);
  await s.settle();
  if (pass && !before) {
    // Handed over once the chunks are resident (a scene's objects arriving after its world): they are derived again.
    expect(s.setCollisionPass('deck', box)).toBeGreaterThan(0);
    await s.settle();
  }
  return s;
}

/** The engine's physics with a body a chunk round the deck (the streamer's joined collision) and the deck's own collider. */
async function physicsOf(s: VoxelStreamer): Promise<RapierPhysicsPort3D> {
  const r = await createPhysicsPort3D({
    character: { position: { x: 0, y: 0, z: 0 }, radius: 0.3, halfHeight: 0.5, offset: { x: 0, y: 0.8, z: 0 } },
    noCharacter: true,
    statics: [],
    solver: { hz: 60, gravityY: -9.81 },
    controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: 0.8, minSlopeSlideRad: 0.9, autostep: true, autostepHeight: 0.3 },
  });
  if (!r.ok) throw new Error(r.error.message);
  const port = r.port;
  for (const cx of [-1, 0]) for (const cy of [-1, 0]) for (const cz of [-1, 0]) {
    const j = s.joinedChunk(cx, cy, cz);
    expect(j).not.toBeNull();
    const parts = collisionBodyParts(collisionGeometry(j!, {})) as unknown as Part[];
    if (parts.length === 0) continue;
    const at = { x: chunkOrigin(grid, cx) * VOXEL_SIZE_M, y: chunkOrigin(grid, cy) * VOXEL_SIZE_M, z: chunkOrigin(grid, cz) * VOXEL_SIZE_M };
    port.addStaticColliders([{ entityId: `voxel:${cx},${cy},${cz}`, shape: { type: 'compound', parts }, position: at, rotation: IDENTITY }]);
  }
  port.addStaticColliders([{ entityId: 'deck', shape: { type: 'box', hx: 2, hy: COLLIDER_TOP_M / 2, hz: 2 }, position: { x: 2, y: COLLIDER_TOP_M / 2, z: 0 }, rotation: IDENTITY }]);
  return port;
}

/** A capsule's feet (metres) after it walked `steps` steps of 2 m/s along +x from `x` m on the ground, gravity on. */
function walk(port: RapierPhysicsPort3D, x: number, steps: number): { x: number; y: number; on: string | null } {
  port.addCharacter({ id: 'walker', position: { x, y: 0.05, z: 0 }, radius: 0.2, halfHeight: 0.4, offset: { x: 0, y: 0.6, z: 0 } });
  let at = { x, y: 0.05 };
  let on: string | null = null;
  for (let i = 0; i < steps; i++) {
    port.stageCharacterMove({ x: 2 / 60, y: -9.81 / 60 / 60 - 0.01, z: 0 }, 'walker');
    port.step();
    const r = port.lastResultOf('walker')!;
    at = { x: r.position.x, y: r.position.y };
    on = r.groundEntityId ?? null;
  }
  port.removeCharacter('walker');
  return { ...at, on };
}

/** Where a capsule dropped over a point (metres) comes to rest: its feet's height. */
function drop(port: RapierPhysicsPort3D, x: number, z: number): { y: number; on: string | null } {
  port.addCharacter({ id: 'drop', position: { x, y: 2, z }, radius: 0.2, halfHeight: 0.4, offset: { x: 0, y: 0.6, z: 0 } });
  let y = 2;
  let on: string | null = null;
  for (let i = 0; i < 120; i++) {
    port.stageCharacterMove({ x: 0, y: -0.1, z: 0 }, 'drop');
    port.step();
    const r = port.lastResultOf('drop')!;
    y = r.position.y;
    on = r.groundEntityId ?? null;
  }
  port.removeCharacter('drop');
  return { y, on };
}

/** Per derived section round the deck: its navigation, light and collision bytes as text. */
function partsOf(s: VoxelStreamer): { nav: string[]; light: string[]; collision: string[]; blocking: number } {
  const out = { nav: [] as string[], light: [] as string[], collision: [] as string[], blocking: 0 };
  for (const sx of [-1, 0]) for (const sy of [-1, 0]) for (const sz of [-1, 0]) {
    const d = s.derivedOf(sx, sy, sz)?.assembly;
    expect(d).toBeDefined();
    out.nav.push(`${d!.nav.blocking}:${Array.from(d!.nav.blocks ?? []).join(',')}`);
    out.light.push(`${d!.light.uniform}:${Array.from(d!.light.full ?? []).join(',')}:${Array.from(d!.light.partialCover).join(',')}`);
    out.collision.push(Array.from(d!.collision.boxes).join(','));
    for (const w of d!.nav.blocks ?? []) for (let b = w; b !== 0; b &= b - 1) out.blocking++;
  }
  return out;
}

describe('stamped cells that do not collide (workers, region files on disk, Rapier)', () => {
  it('lets a body walk onto the deck\'s own collider with no 0.5 m step; without the flag the cells stop it and hold it up', async () => {
    const cells = await deckStreamer(false, false);
    const passing = await deckStreamer(true, true);
    const late = await deckStreamer(true, false);

    // Without the flag: the cells' face (x 0) stops the walker short of the deck; a body dropped on it rests at 0.5 m.
    const plain = await physicsOf(cells);
    const blocked = walk(plain, -1.5, 120);
    expect(blocked.x).toBeLessThan(0);
    expect(blocked.y).toBeCloseTo(0, 1);
    const onCells = drop(plain, 2, 0);
    expect(onCells.y).toBeCloseTo(0.5, 1);
    expect(onCells.on).toMatch(/^voxel:/);

    // With it (handed before the world streamed, or after): the walker steps the 0.2 m collider and stands on it.
    for (const s of [passing, late]) {
      const port = await physicsOf(s);
      const crossed = walk(port, -1.5, 120);
      expect(crossed.x).toBeGreaterThan(2);
      expect(crossed.y).toBeCloseTo(COLLIDER_TOP_M, 1);
      expect(crossed.on).toBe('deck');
      const onDeck = drop(port, 2, 0);
      expect(onDeck.y).toBeCloseTo(COLLIDER_TOP_M, 1);
      expect(onDeck.on).toBe('deck');
      // Off the deck the ground is as it was.
      expect(drop(port, -6, 0).y).toBeCloseTo(0, 1);
    }
  }, 120_000);

  it('leaves the walk graph and the light as they are: only the collision boxes change', async () => {
    const cells = partsOf(await deckStreamer(false, false));
    const passing = partsOf(await deckStreamer(true, true));
    expect(passing.nav).toEqual(cells.nav);
    expect(passing.light).toEqual(cells.light);
    // The deck's 64 cells block walkers either way, beside the ground's cells.
    expect(passing.blocking).toBe(cells.blocking);
    expect(cells.blocking).toBeGreaterThan(64);
    expect(passing.collision).not.toEqual(cells.collision);
  }, 120_000);
});
