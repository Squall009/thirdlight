/**
 * A follow camera and a barrier (cells drawn nowhere) against real boundaries: a world of flat ground and two rooms
 * written as region files on disk, one of drawn wall cells and one of barrier cells, a streamer deriving it with the
 * world rules in `worker_threads` workers, and the engine's physics backend (Rapier through physics-rapier's port)
 * holding the runtime's bodies of them (`SectionBodies`, the voxel host's). A player stands 1 m from a room's wall, the
 * camera 6 m behind it across the wall: in the barrier room the camera stays at 6 m (its queries look through what
 * nothing draws); in the drawn room it pulls in as before. A walker still stops at the barrier, and a query made
 * without the camera's filter (a script's) still meets it. See-through never thins a barrier cell and cut-away never
 * cuts over a barrier room (the open regions read barriers as open): the test shows it, nothing there changed.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPhysicsPort3D, type RapierPhysicsPort3D } from '@thirdlight/physics-rapier';
import { buildApron, chunkGrid, collisionBodyParts, deriveSectionsWithApron, sectionLocalOrigin, type DerivedData, type DeriveOutput, type PaletteStore, collisionGeometry, createWorldStore, jobRadius, OpenRegionStitch, seeThroughCells, VOXEL_ROLE, VOXEL_SIZE_M, VoxelStreamer, WORLD_RULES, WorkerPool, type SeeThroughFocus, type StreamRing } from '@thirdlight/voxel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CameraBrain, type CameraWorld } from '../../packages/runtime/src/camera-brain';
import { cameraPhysics } from '../../packages/runtime/src/camera-physics';
import type { PhysicsPort3D } from '../../packages/runtime/src/ports';
import { isUndrawnBody, SectionBodies } from '../../packages/runtime/src/voxel-bodies';
import { RegionSet } from './regions';
import { bundleWorker, DiskRegions, nodePoolWorker, REPO } from './stream-node';
import { putVoxel } from './scenes';
import { MAT } from './world-kit';
import { TEST_WORLD_ID } from './test-world-id';

const grid = chunkGrid(32);
const M = VOXEL_SIZE_M;
const HZ = 60;
const RING: StreamRing = { loadRadius: 24, unloadRadius: 32, loadHeight: 24, unloadHeight: 32, nearRadius: 16 };
/** The players (metres): each in the middle of a room 2 m wide inside, 1 m from its front wall (z 1 … 1.5 m). */
const AT = { barrier: [-6, 1, 0] as const, drawn: [6, 1, 0] as const };
const LENS = { fovY: 60, near: 0.1, far: 200 };
const BASE = { position: [0, 2, 10], rotation: [0, 0, 0, 1] };
/** Behind the player along +z, level: the camera at 6 m stands outside the room's front wall. */
const CAMERA = { rig: 'follow' as const, target: 'hero', distance: 6, pitch: 0, collisionRadius: 0.3 };
const CHUNKS = [-1, 0];

let dir = '';
let workerFile = '';
let streamer: VoxelStreamer;
/** The world as written (what the regions' in-process derive reads). */
let world: PaletteStore;
let port: RapierPhysicsPort3D;
let bodies: SectionBodies;
const pools: WorkerPool[] = [];
const disks: DiskRegions[] = [];
/** Cells written per room's role. */
const written = { barrier: 0, wall: 0 };

/**
 * A room round the player at `x` metres: open cells x ±1 m, z −1 … 1 m, y 0 … 3 m over the ground; walls and a roof
 * one cell thick of `role`.
 */
function room(store: PaletteStore, x: number, role: number): number {
  const cx = Math.round(x / M);
  let n = 0;
  for (let i = cx - 3; i <= cx + 2; i++) for (let k = -3; k <= 2; k++) for (let y = 0; y <= 6; y++) {
    const inside = i >= cx - 2 && i <= cx + 1 && k >= -2 && k <= 1 && y <= 5;
    if (inside) continue;
    putVoxel(store, i, y, k, MAT.stone, role);
    n++;
  }
  return n;
}

beforeAll(async () => {
  const base = join(REPO, 'dist', 'voxel-bench');
  mkdirSync(base, { recursive: true });
  dir = mkdtempSync(join(base, 'camera-barrier-'));
  workerFile = await bundleWorker('stream-worker-node', join(base, `camera-barrier-worker-${process.pid}.mjs`));
  const store = createWorldStore(grid);
  world = store;
  for (let x = -24; x < 24; x++) for (let z = -24; z < 24; z++) for (let y = -3; y < 0; y++) putVoxel(store, x, y, z, MAT.grass, VOXEL_ROLE.terrain);
  written.barrier = room(store, AT.barrier[0], VOXEL_ROLE.barrier);
  written.wall = room(store, AT.drawn[0], VOXEL_ROLE.wall);
  mkdirSync(join(dir, 'world'), { recursive: true });
  for (const [name, b] of new RegionSet(store, 'stacked', 512, TEST_WORLD_ID).allFiles()) writeFileSync(join(dir, 'world', name), b);
  const pool = new WorkerPool({ size: 2, create: () => nodePoolWorker(workerFile), timeoutMs: 10_000, maxQueued: 256 });
  pools.push(pool);
  const disk = new DiskRegions(join(dir, 'world'));
  disks.push(disk);
  streamer = new VoxelStreamer({ store: createWorldStore(grid), source: disk.source(grid, 'stacked', 512), pool, ring: RING, budgetBytes: 64 * 1024 * 1024, dependencyRadius: jobRadius(WORLD_RULES), derive: true, rules: WORLD_RULES, sectionEdge: 16, deriveMsPerUpdate: 10_000, mips: [] });
  streamer.setFocus(0, 0, 0);
  await streamer.settle();
  const r = await createPhysicsPort3D({
    character: { position: { x: 0, y: 0, z: 0 }, radius: 0.3, halfHeight: 0.5, offset: { x: 0, y: 0.8, z: 0 } },
    noCharacter: true,
    statics: [],
    solver: { hz: HZ, gravityY: -9.81 },
    controller: { offsetSkin: 0.01, groundSnap: 0.1, maxSlopeClimbRad: 0.8, minSlopeSlideRad: 0.9, autostep: true, autostepHeight: 0.3 },
  });
  if (!r.ok) throw new Error(r.error.message);
  port = r.port;
  // The voxel host's bodies, as Play builds them from the streamer's sections.
  bodies = SectionBodies.ofWorld(port as unknown as PhysicsPort3D, grid, 'w');
  let key = 0;
  for (const cx of CHUNKS) for (const cy of CHUNKS) for (const cz of CHUNKS) {
    const sections = streamer.collisionSections(cx, cy, cz);
    expect(sections).not.toBeNull();
    bodies.set(key++, cx, cy, cz, sections!);
  }
  bodies.flush();
}, 120_000);

afterAll(async () => {
  for (const p of pools) p.close();
  for (const d of disks) await d.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(workerFile, { force: true });
});

/** The camera's distance from its player after `steps` steps of the brain over `world`. */
function cameraDistance(world: (hero: readonly number[]) => CameraWorld, hero: readonly number[], steps: number): number {
  const b = new CameraBrain(HZ, LENS);
  b.add([{ id: 'cam', components: { virtualCamera: CAMERA } }]);
  const w = world(hero);
  for (let i = 0; i < steps; i++) b.step(BASE, null, w);
  const p = b.view().position;
  return Math.hypot(p[0] - hero[0]!, p[1] - hero[1]!, p[2] - hero[2]!);
}

const at = (hero: readonly number[]) => (id: string, p: number[], r: number[]): boolean => {
  if (id !== 'hero') return false;
  for (let k = 0; k < 3; k++) p[k] = hero[k]!;
  r.splice(0, 4, 0, 0, 0, 1);
  return true;
};
/** The runtime's camera world: its queries leave out what the host names undrawn. */
const runtimeWorld = (hero: readonly number[]): CameraWorld => ({ worldOf: at(hero), ...cameraPhysics(() => port as unknown as PhysicsPort3D, { undrawn: isUndrawnBody, past: () => false }) });
/** The same queries with nothing named undrawn (what the camera asked before). */
const everyCollider = (hero: readonly number[]): CameraWorld => ({ worldOf: at(hero), ...cameraPhysics(() => port as unknown as PhysicsPort3D, { undrawn: () => false, past: () => false }) });

/** Where a capsule's feet end after walking `steps` steps of 2 m/s along +z from the player's place, gravity on. */
function walk(x: number, steps: number): number {
  port.addCharacter({ id: 'walker', position: { x, y: 0.05, z: 0 }, radius: 0.2, halfHeight: 0.4, offset: { x: 0, y: 0.6, z: 0 } });
  let z = 0;
  for (let i = 0; i < steps; i++) {
    port.stageCharacterMove({ x: 0, y: -9.81 / HZ / HZ - 0.01, z: 2 / HZ }, 'walker');
    port.step();
    z = port.lastResultOf('walker')!.position.z;
  }
  port.removeCharacter('walker');
  return z;
}

/** Cell volume of boxes (each centre then half extents, metres). */
function cellVolume(parts: ReturnType<typeof collisionBodyParts>): number {
  let v = 0;
  for (const p of parts) if (p.shape.type === 'box') v += (8 * p.shape.hx * p.shape.hy * p.shape.hz) / M ** 3;
  return Math.round(v);
}

describe('a follow camera and barrier cells (workers, region files on disk, Rapier)', () => {
  it('derives the barrier\'s boxes as their own run, never merged with a drawn wall, in a body of their own', () => {
    let undrawn = 0;
    let drawn = 0;
    let all = 0;
    for (const cx of CHUNKS) for (const cy of CHUNKS) for (const cz of CHUNKS) {
      const geo = collisionGeometry(streamer.joinedChunk(cx, cy, cz)!);
      undrawn += cellVolume(collisionBodyParts(geo, 'undrawn'));
      drawn += cellVolume(collisionBodyParts(geo, 'drawn'));
      // The editor's page and a structure grid's body take every part: a brush still meets the barrier.
      all += cellVolume(collisionBodyParts(geo));
    }
    expect(undrawn).toBe(written.barrier);
    expect(drawn).toBe(written.wall);
    expect(all).toBe(written.barrier + written.wall);
    // In the port: the barrier room's walls (in the chunks x −1, y 0, z −1 and 0) in their own bodies, the drawn room's not.
    const touching = (x: number, z: number): string[] => port.overlap!({ type: 'sphere', radius: 0.2 }, { x, y: 1, z }, undefined);
    expect(touching(AT.barrier[0], 1.25)).toEqual(['voxel:w:undrawn:-1,0,0']);
    expect(touching(AT.barrier[0], -1.25)).toEqual(['voxel:w:undrawn:-1,0,-1']);
    expect(touching(AT.drawn[0], 1.25)).toEqual(['voxel:w:0,0,0']);
    expect(['voxel:w:undrawn:-1,0,0', 'voxel:w:0,0,0', 'voxel:w:floor:0,0'].map(isUndrawnBody)).toEqual([true, false, false]);
  });

  it('a player 1 m from a barrier wall, the camera 6 m behind across it: the camera stays at 6 m', () => {
    expect(cameraDistance(runtimeWorld, AT.barrier, 30)).toBeCloseTo(6, 6);
    // Before: every collider counted, and the camera came in next to the player.
    expect(cameraDistance(everyCollider, AT.barrier, 30)).toBeLessThan(1);
  });

  it('the same with a drawn wall pulls in before it, as before', () => {
    const d = cameraDistance(runtimeWorld, AT.drawn, 30);
    expect(d).toBeLessThan(1);
    expect(d).toBeCloseTo(cameraDistance(everyCollider, AT.drawn, 30), 9);
  });

  it('a walker still stops at the barrier, and a query without the camera\'s filter still meets it', () => {
    // 60 steps at 2 m/s would carry it 2 m; the walls stand 1 m ahead (its radius 0.2 m short of them).
    expect(walk(AT.barrier[0], 60)).toBeLessThan(1 - 0.15);
    expect(walk(AT.drawn[0], 60)).toBeLessThan(1 - 0.15);
    const hit = port.raycast({ x: AT.barrier[0], y: 1, z: 0 }, { x: 0, y: 0, z: 1 }, 6);
    expect(hit).not.toBeNull();
    expect(hit!.distance).toBeCloseTo(1, 3);
    expect(isUndrawnBody(hit!.entityId)).toBe(true);
    expect(port.castSphere!({ x: AT.barrier[0], y: 1, z: 0 }, { x: 0, y: 0, z: 1 }, 0.3, 6)?.distance).toBeCloseTo(0.7, 2);
    expect(port.overlap!({ type: 'sphere', radius: 0.3 }, { x: AT.barrier[0], y: 1, z: 1.1 }).some(isUndrawnBody)).toBe(true);
  });

  it('see-through never thins a barrier cell and cut-away never cuts over a barrier room; a drawn room gets both', () => {
    // The open regions over the rooms' chunks, every section derived with the world rules in this process (the
    // streamer's ring derives whole sections only near its focus; its collision is all the camera's queries need).
    const sections = new Map<string, DerivedData | null>();
    const R = jobRadius(WORLD_RULES);
    for (const cx of CHUNKS) for (const cy of CHUNKS) for (const cz of CHUNKS) {
      for (const r of deriveSectionsWithApron(grid, WORLD_RULES, buildApron(world, cx, cy, cz, R), (out) => world.exportChunk(cx, cy, cz, out), 16, [0, 1, 2, 3, 4, 5, 6, 7])) {
        const [lx, ly, lz] = sectionLocalOrigin(grid.edge, 16, r.id);
        sections.set(`${cx * 2 + lx / 16},${cy * 2 + ly / 16},${cz * 2 + lz / 16}`, r.assembly);
      }
    }
    const view = { grid, sections: { edge: 16, shift: 4 } as never, derivedOf: (sx: number, sy: number, sz: number) => (sections.has(`${sx},${sy},${sz}`) ? ({ assembly: sections.get(`${sx},${sy},${sz}`)! } as DeriveOutput) : null) };
    const stitch = new OpenRegionStitch(view);
    for (const cx of CHUNKS) for (const cy of CHUNKS) for (const cz of CHUNKS) stitch.touch(cx, cy, cz);
    stitch.update();
    // The front walls' cells in line with the players (z 1 m: cell 2): the drawn one solid, the barrier open.
    expect(stitch.solidAt(Math.round(AT.drawn[0] / M), 2, 2)).toBe(true);
    expect(stitch.solidAt(Math.round(AT.barrier[0] / M), 2, 2)).toBe(false);
    const focus = (x: number): SeeThroughFocus => ({ eye: [x, 1, 6], centre: [x, 0.9, 0], feet: 0, height: 1.8, radius: 0.3, circle: 2, padding: 0.3, perspective: true, cut: true, forward: [0, 0, -1] });
    const drawn = seeThroughCells(focus(AT.drawn[0]), stitch);
    expect(drawn.see.length).toBeGreaterThan(0);
    expect(drawn.cut).not.toBeNull();
    const barrier = seeThroughCells(focus(AT.barrier[0]), stitch);
    expect(barrier.see.length).toBe(0);
    expect(barrier.cut).toBeNull();
  });
});
