/**
 * The far cache follows its world through the steps picture E12 runs on staging's town, against a real backend over
 * HTTP (its far jobs in their worker), a project and its world on disk: two materials set, a structure, a fog body
 * and a water body (its level under the ground: it writes nothing) made, three dig strokes, then the project's undo
 * of every step, newest first. After each command the far field's file is read as a page streaming the far field
 * reads it, in the gap between a command and its far rebuild. Then the far route (which builds what the follow
 * gathered before it answers) is asked in a bounded loop: the cache is at the world's revision, it was followed
 * (the route names the follow's last rebuild), and the cache was never built whole after the first build. A read in
 * that gap used to take the cache as stale and build it whole, which on the 8 km town takes about 24 minutes and
 * holds every later change until it lands.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore } from '@thirdlight/voxel';
import { farCacheDir, readFarCacheManifest, readVoxelWorldManifest, writeVoxelWorld, type VoxelWorlds } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BENCH_FOG_MATERIAL } from '../../../tools/voxel-bench/bench-fog';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { commandEnvelope } from '../../support/commands';

const ORIGIN = 'http://127.0.0.1:8521';
const TOKEN = 'far-follow-token';
const PROJECT = 'follow';
const WORLD = 'town';
const WORLD_ID = '1f1e2d3c4b5a69788796a5b4c3d2e1f0';
const grid = chunkGrid(32);
/** E12's map water: a liquid whose body stands under the ground. */
const WATER = Object.freeze({ materialId: 'bench-map-water', name: 'Bench map water', shader: 'standard', params: { color: '#2a5fc0' }, textures: {}, voxel: { id: 4011, use: 'liquid' } });
const HOUSE = { world: WORLD, footprint: [{ id: 'main', points: [[0, 0], [16, 0], [16, 12], [0, 12]] }], storeys: 2, storeyHeight: 6, foundationDepth: 2, roof: { shape: 'gable', overhang: 1, axis: 'x' }, materials: { wall: 15, floor: 10, roof: 13, foundation: 10, stair: 10 }, openings: [], stairs: [] };
/** Tries of the far route, 100 ms apart: far past a follow's rebuild of this world (under a second). */
const FAR_TRIES = 600;

let root = '';
let backend: Backend;
let teardown: () => Promise<void>;
let worldDir = '';
const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const auth = { authorization: `Bearer ${TOKEN}` };
const farUrl = (): string => `${base()}/api/v1/projects/${PROJECT}/voxels/${WORLD}/far`;
const post = async (body: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await r.json()) as Record<string, unknown>;
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} }))['revision'] as number;
/** A command as E12 sends it: at the project's revision (a voxel stroke without one). */
const cmd = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => post(commandEnvelope(op, PROJECT, op === 'editVoxels' ? undefined : await revision(), args, 'voxel-far-follow'));
const worlds = (): VoxelWorlds => (backend._test as unknown as { voxelWorlds: VoxelWorlds }).voxelWorlds;

/** The far route until it answers the cache (it builds what the follow gathered first): the answer and how many tries. */
async function farInfo(): Promise<{ json: Record<string, unknown>; tries: number }> {
  for (let i = 1; i <= FAR_TRIES; i++) {
    const r = await fetch(farUrl(), { headers: auth });
    if (r.status === 200) return { json: (await r.json()) as Record<string, unknown>, tries: i };
    await r.arrayBuffer();
    await new Promise((ok) => setTimeout(ok, 100));
  }
  throw new Error('the far route never answered the cache');
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-voxel-far-follow-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8522', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Follow').ok).toBe(true);
  worldDir = join(backend._test.service.projectDir(PROJECT)!, 'voxels', WORLD);
  const s = createWorldStore(grid);
  // Ground cells y -9 … -4 (its top at -1.5 m) over x, z -48 … 47.
  flatGround(s, -48, 48, -48, 48, 6, -3);
  writeVoxelWorld(worldDir, { worldId: WORLD_ID, edge: 32, layout: 'stacked', footprint: 512 }, s);
  const made = await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Town', components: { voxelWorld: { world: WORLD } } });
  expect(made['ok'], JSON.stringify(made)).toBe(true);
}, 60_000);

afterAll(async () => {
  await teardown();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('the far cache follows E12’s steps', () => {
  it('stays with its world through structures, fog, water, strokes and their undos while a page reads it, and is never built whole again', async () => {
    const first = await farInfo();
    const file = (first.json['files'] as Array<{ name: string }>).find((f) => f.name.startsWith('L'))!.name;
    // Whole builds counted on the real far jobs (each still runs).
    const jobs = (worlds() as unknown as { farJobs: { build: (...a: unknown[]) => Promise<unknown> } }).farJobs;
    const build = jobs.build.bind(jobs);
    let wholeBuilds = 0;
    jobs.build = (...a: unknown[]) => {
      wholeBuilds++;
      return build(...a);
    };
    const farDir = farCacheDir(backend._test.service.projectDir(PROJECT)!, WORLD);
    const start = readVoxelWorldManifest(worldDir).revision;
    expect(readFarCacheManifest(farDir).revision).toBe(start);
    /** Reads of the far file made while the cache was behind its world (the gap the page reads in). */
    let behindReads = 0;
    const steps: string[] = [];
    const step = async (what: string, op: string, args: Record<string, unknown>): Promise<void> => {
      const r = await cmd(op, args);
      expect(r['ok'], `${what}: ${JSON.stringify(r).slice(0, 300)}`).toBe(true);
      steps.push(what);
      const read = await fetch(`${farUrl()}/${file}`, { headers: auth });
      expect(read.status, `${what}: the far file`).toBeLessThan(300);
      await read.arrayBuffer();
      if (readFarCacheManifest(farDir).revision !== readVoxelWorldManifest(worldDir).revision) behindReads++;
    };
    await step('the mist material', 'setMaterial', { material: BENCH_FOG_MATERIAL });
    await step('the water material', 'setMaterial', { material: WATER });
    await step('the house', 'createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'House', transform: { position: [-12, -1.5, 8] }, components: { voxelStructure: HOUSE } });
    await step('the mist', 'createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Mist', transform: { position: [8, -1.5, -8] }, components: { fogBody: { world: WORLD, size: [8, 3, 6], material: BENCH_FOG_MATERIAL.voxel.id, density: 8, fade: 1 } } });
    await step('the lake', 'createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Lake', transform: { position: [5, -1, 5] }, components: { waterBody: { world: WORLD, level: -2, material: WATER.voxel.id, reach: 16 } } });
    for (const [x, z] of [[-30, -30], [30, -30], [30, 30]] as const) await step(`a stroke at ${x}, ${z}`, 'editVoxels', { world: WORLD, command: { v: 4, grid: 0, kind: 'brush', shape: 'sphere', size: [2, 2, 2], points: [x, -4, z], mode: 'dig', smooth: false } });
    for (const what of [...steps].reverse()) await step(`the undo of ${what}`, 'undo', {});
    const end = readVoxelWorldManifest(worldDir).revision;
    // The house, the mist, three strokes and the undo of each moved the world (the materials and the lake wrote no cell).
    expect(end - start).toBe(10);
    // The reads came in the gap: the far file was read while the cache was behind its world.
    expect(behindReads).toBeGreaterThan(0);

    const last = await farInfo();
    expect((last.json['manifest'] as { revision: number }).revision).toBe(end);
    expect(readFarCacheManifest(farDir).revision).toBe(end);
    // Followed, not built whole: the route names the follow's last rebuild.
    const follow = last.json['follow'] as { result: { nodes?: number } | null } | undefined;
    expect(follow?.result?.nodes).toBeGreaterThan(0);
    expect(last.tries, 'the first ask answered the cache').toBe(1);
    expect(wholeBuilds).toBe(0);
  }, 180_000);
});
