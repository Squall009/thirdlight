/**
 * Instance sets loaded by tile, on a real project on disk: 300 sets of 30 imported models over 8 × 8 tiles of 256 m
 * (about 2 km across), made through a real backend (the models imported from the project's folder, every buffer
 * published and every set created by commands, so each set carries the bounds the backend wrote), then read by the
 * model realization: the buffers from the project's blob folder, the models' files as the backend serves them, the
 * scene document as stored.
 *
 * A camera flown across the square at 150 m/s (30 frames a second on a fake clock): the sets held, their models and
 * buffers follow the tile hold rule exactly, step by step (round the eye and the point a second ahead); each set's
 * buffer is read once a time it comes into reach, never again at a tile's edge; every set that arrived is let go
 * again. The `instanceSets` memory reading and the held models' count rise and fall with them, and read 0 once the
 * scene's sets are unloaded. The models' settle (the start's ready) waits on no tiled set. Sets stored without bounds (older data), and a
 * set under a mover, load whole and stay drawn. A set let go while its buffer is being read is not attached.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { api, startBackend, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { INSTANCE_FLOATS, objectDrawEndOfBand, type InstanceBounds } from '@thirdlight/project-model';
import { FocusMotion, PLANT_TILE_M, plantTileOf, STREAM_PREFETCH_SECONDS, tileHeld } from '@thirdlight/voxel';
import { residentBytes } from '@thirdlight/shared';
import type { CopyBandEnd, GpuCopySetHandle } from '../../../packages/three-adapter/src/copies-gpu';
import { chainMovesByItself, modelRefsOf } from '../../../packages/three-adapter/src/entity-refs';
import { createGltfLoaderPort } from '../../../packages/three-adapter/src/gltf-loader';
import { createModelsRealization, type ModelsRealization, type SceneAdapterModelAsset } from '../../../packages/three-adapter/src/models';
import { eyeAt } from '../../../packages/three-adapter/src/view-eyes';
import { rockGlb } from '../../../tools/voxel-bench/prop-stamp-models';
import { mustCommand, type CommandRoute } from '../../support/commands';

const PID = 'residency';
const REPO = resolve(import.meta.dirname, '..', '..', '..');
const SETS = 300;
const MODELS = 30;
const COPIES = 20;
const SIDE = 8;
const FOLDER = 'assets/rocks';
/** Sets stored as older data (their bounds taken off the stored component). */
const OLD = 5;
/** 30 frames a second, 150 m/s. */
const FRAME_MS = 1000 / 30;
const STEP_M = 5;
/** The world's band of draw distances the sets end on. */
const BAND: CopyBandEnd = { metresPerSize: 20, min: 64, max: 400, share: 0.1, fadeS: 0.5 };

type Doc = { id: string; name: string; parentId?: string | null; components: Record<string, unknown> };

/** A number in [0, 1) from integers. */
function unit(...k: number[]): number {
  const s = Math.sin(k.reduce((a, v, i) => a + v * [12.9898, 78.233, 37.719, 4.581][i % 4]!, 0.618)) * 43758.5453;
  return s - Math.floor(s);
}

describe('instance sets loaded by tile, on a project on disk', () => {
  let tb: TestBackend;
  let route: CommandRoute;
  let docs: Doc[] = [];
  let rows: SceneAdapterModelAsset[] = [];
  /** Set entity → its stored component. */
  const sets = new Map<string, { assetId: string; buffer: string; bounds?: InstanceBounds }>();
  let whole: string[] = [];
  let tiled: string[] = [];
  let r: ModelsRealization;
  /** Reads by digest (buffers) and by asset (model files). */
  const bufferReads = new Map<string, number>();
  const modelReads = new Map<string, number>();
  let inflight = 0;
  /** A buffer read held back until released (the late-answer case). */
  const gates = new Map<string, Promise<void>>();
  const attachedLog: string[] = [];
  /** The `instanceSets` reading before the realization was made (readers other tests left). */
  let bytesBefore = 0;
  const reading = (): number => (residentBytes.read().instanceSets ?? 0) - bytesBefore;
  /** What the sets drawn now hold: each one's buffer (40 bytes a copy) and its copy rows. */
  const drawnBytes = (): number => [...sets.keys()].reduce((n, id) => {
    const built = r.instanceSet(id) as GpuCopySetHandle | null;
    return built === null ? n : n + built.count * 40 + built.rowBytes;
  }, 0);

  const projectDir = (): string => join(tb.root, 'data', 'projects', PID);
  const blob = async (digest: string): Promise<ArrayBuffer> => {
    const dir = [join(projectDir(), 'thirdlight', 'sources', 'sha256'), join(projectDir(), 'sources', 'sha256')].find((d) => existsSync(join(d, digest)));
    if (dir === undefined) throw new Error(`no blob ${digest}`);
    const b = await readFile(join(dir, digest));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  };
  /** A model version's bytes as the backend serves them from the project (its import's output). */
  const modelBytes = async (assetId: string, version: number): Promise<ArrayBuffer> => {
    const res = await fetch(`${tb.authUrl}/api/v1/projects/${PID}/content/assets/${assetId}/versions/${version}/bytes`, { headers: { authorization: `Bearer ${tb.adminToken}` } });
    if (!res.ok) throw new Error(`model ${assetId}: ${res.status}`);
    return res.arrayBuffer();
  };
  const counted = async <T>(p: Promise<T>): Promise<T> => {
    inflight += 1;
    try {
      return await p;
    } finally {
      inflight -= 1;
    }
  };
  const tick = (): Promise<void> => new Promise((res) => setImmediate(res));
  /** Until reads are answered and `done` holds. Bounded in turns with no read on its way: how many a read takes is the host's load. */
  const flush = async (done: () => boolean = () => true): Promise<void> => {
    for (let i = 0; i < 4000; i += inflight === 0 ? 1 : 0) {
      await tick();
      if (inflight === 0 && r.counters().pending === 0 && done()) {
        for (let k = 0; k < 4; k++) await tick();
        return;
      }
    }
    throw new Error('reads did not settle');
  };

  beforeAll(async () => {
    tb = await startBackend({ engineRoot: REPO });
    const made = await api(`${tb.authUrl}/api/v1/admin/projects`, { body: { projectId: PID, name: 'Residency', template: 'starter' }, token: tb.adminToken, origin: null });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    route = { projectId: PID, command: async (body) => (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body, token: tb.adminToken, origin: null })).json as Record<string, unknown> };
    // Thirty rocks 1.5–8 m tall in the project's folder, imported (each import records its box).
    const dir = join(projectDir(), ...FOLDER.split('/'));
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < MODELS; i++) {
      const s = 1.5 + 6.5 * unit(i, 3);
      writeFileSync(join(dir, `rock-${String(i).padStart(2, '0')}.glb`), rockGlb([-s / 4, 0, -s / 4], [s / 4, s, s / 4]));
    }
    await mustCommand(route, 'importAssets', { folder: FOLDER });
    const q = (await route.command({ op: 'queryAssets', projectId: PID, args: { limit: 100, offset: 0, includeVersions: true } }))['assets'] as Array<{ assetId: string; kind: string; sourcePath?: string; currentVersion: number; bounds?: SceneAdapterModelAsset['bounds']; versions: { version: number; sourceDigest: string }[] }>;
    const rocks = q.filter((a) => a.sourcePath?.startsWith(FOLDER) === true).sort((a, b) => a.sourcePath!.localeCompare(b.sourcePath!));
    expect(rocks.length).toBe(MODELS);
    for (const a of rocks) expect(a.bounds, a.sourcePath).toBeDefined();
    // Rows as a page reads them; the last model's without its box (imported before boxes were recorded).
    rows = rocks.map((a, i) => ({ assetId: a.assetId, version: a.currentVersion, sourceDigest: a.versions.find((v) => v.version === a.currentVersion)!.sourceDigest, ...(i < MODELS - 1 && a.bounds !== undefined ? { bounds: a.bounds } : {}) }));
    // One set a model a tile, round-robin over the square north of the origin, 20 copies scattered over its tile.
    const entities: Record<string, unknown>[] = [];
    for (let s = 0; s < SETS; s++) {
      const tile = s % (SIDE * SIDE);
      const tx = (tile % SIDE) - SIDE / 2;
      const tz = Math.floor(tile / SIDE);
      const t: number[] = [];
      for (let c = 0; c < COPIES; c++) {
        const yaw = unit(s, c, 2) * Math.PI * 2;
        const sc = 0.8 + 0.7 * unit(s, c, 3);
        t.push((tx + 0.05 + 0.9 * unit(s, c, 0)) * PLANT_TILE_M, 0, (tz + 0.05 + 0.9 * unit(s, c, 1)) * PLANT_TILE_M, 0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2), sc, sc, sc);
      }
      const pub = await api(`${tb.authUrl}/api/v1/projects/${PID}/content/buffers`, { body: { transforms: t }, token: tb.adminToken, origin: null });
      expect(pub.status).toBe(200);
      entities.push({ kind: 'group', name: `Set ${s}`, components: { instances: { asset: { assetId: rows[s % MODELS]!.assetId }, buffer: (pub.json as { digest: string }).digest, count: COPIES } } });
    }
    await mustCommand(route, 'createEntities', { sceneId: 'scene-main', entities });
    // A carrier on a path, with a set below it at the square's middle.
    const carrier = String((await mustCommand(route, 'createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Carrier', components: { mover: { waypoints: [[0, 0, 0], [0, 0, 5]], speed: 1, mode: 'loop' } } }))['createdId']);
    const pub = await api(`${tb.authUrl}/api/v1/projects/${PID}/content/buffers`, { body: { transforms: [0, 0, 1024, 0, 0, 0, 1, 1, 1, 1] }, token: tb.adminToken, origin: null });
    await mustCommand(route, 'createEntity', { sceneId: 'scene-main', parentId: carrier, kind: 'group', name: 'Carried set', components: { instances: { asset: { assetId: rows[1]!.assetId }, buffer: (pub.json as { digest: string }).digest, count: 1 } } });
    // The scene as stored; the first sets' bounds taken off (older data).
    const stored = JSON.parse(readFileSync(join(projectDir(), 'scenes', 'scene-main.json'), 'utf8')) as { scene: { entities: Doc[] } };
    docs = stored.scene.entities;
    let old = 0;
    for (const e of docs) {
      const inst = e.components['instances'] as { asset: { assetId: string }; buffer: string; bounds?: InstanceBounds } | undefined;
      if (inst === undefined) continue;
      if (e.name.startsWith('Set ')) expect(inst.bounds, e.name).toBeDefined();
      if (e.name.startsWith('Set ') && old < OLD) {
        delete inst.bounds;
        old += 1;
      }
      sets.set(e.id, { assetId: inst.asset.assetId, buffer: inst.buffer, ...(inst.bounds !== undefined ? { bounds: inst.bounds } : {}) });
    }
    expect(sets.size).toBe(SETS + 1);
  }, 240_000);

  afterAll(async () => {
    r?.dispose();
    await (tb.backend._test as unknown as { modelBricks?: { idle(): Promise<void> } }).modelBricks?.idle();
    await tb.teardown();
  }, 60_000);

  /** Each tiled set's tiles and end, as the rule reads them (identity holders; the import box's size times the set's scale; the band's end without a box). */
  const rule = new Map<string, { tiles: Array<[number, number]>; end: number; rect: [number, number, number, number] }>();
  const sizeOf = (assetId: string): number | null => {
    const b = rows.find((x) => x.assetId === assetId)?.bounds;
    return b === undefined ? null : Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
  };

  it('the start settles with no tiled set read: sets without bounds and the carried set load whole', async () => {
    const byId = new Map(docs.map((d) => [d.id, d]));
    const holders = new Map<string, THREE.Object3D>();
    const root = new THREE.Group();
    const holderOf = (id: string): THREE.Object3D | null => {
      const d = byId.get(id);
      if (d === undefined) return null;
      let h = holders.get(id);
      if (h === undefined) {
        h = new THREE.Group();
        holders.set(id, h);
        (d.parentId ? holderOf(d.parentId) ?? root : root).add(h);
      }
      return h;
    };
    const refs = modelRefsOf(docs);
    bytesBefore = residentBytes.read().instanceSets ?? 0;
    const made = createModelsRealization({
      schemaVersion: 4,
      models: {
        assets: rows,
        animation: [],
        resolveBytes: (assetId) => {
          modelReads.set(assetId, (modelReads.get(assetId) ?? 0) + 1);
          return counted(modelBytes(assetId, rows.find((x) => x.assetId === assetId)!.version));
        },
        resolveBuffer: (digest) => {
          bufferReads.set(digest, (bufferReads.get(digest) ?? 0) + 1);
          return counted((gates.get(digest) ?? Promise.resolve()).then(() => blob(digest)));
        },
      },
      loader: createGltfLoaderPort(),
      modelEntities: refs.models,
      modelAnimationEntities: refs.animations,
      instanceEntities: refs.instances,
      holderFor: holderOf,
      viewFor: () => null,
      instanceEnd: () => BAND,
      movesByItself: (id) => chainMovesByItself(id, (x) => byId.get(x)),
      onAttached: (id) => attachedLog.push(id),
    });
    if (!made.ok) throw new Error(made.error.message);
    r = made.realization;
    whole = [...sets.keys()].filter((id) => !r.isTiledSet!(id));
    tiled = [...sets.keys()].filter((id) => r.isTiledSet!(id));
    expect(whole.length).toBe(OLD + 1);
    expect(tiled.length).toBe(SETS - OLD);
    const settled = await r.settled();
    expect(settled.ok, JSON.stringify(settled)).toBe(true);
    // Only the whole sets' buffers were read; no tiled set's.
    expect([...bufferReads.keys()].sort()).toEqual(whole.map((id) => sets.get(id)!.buffer).sort());
    await flush(() => whole.every((id) => r.instanceSet(id) !== null));
    expect(r.setCounters!()).toMatchObject({ total: SETS + 1, tiled: SETS - OLD, held: 0, whole: OLD + 1, late: 0, models: 0 });
    expect(reading()).toBe(drawnBytes());
    expect(reading()).toBeGreaterThan(0);
    for (const id of tiled) {
      const b = sets.get(id)!.bounds!;
      const [ax, az] = plantTileOf(b.min[0], b.min[2]);
      const [bx, bz] = plantTileOf(b.max[0], b.max[2]);
      const tiles: Array<[number, number]> = [];
      for (let tz = az; tz <= bz; tz++) for (let tx = ax; tx <= bx; tx++) tiles.push([tx, tz]);
      const size = sizeOf(sets.get(id)!.assetId);
      rule.set(id, { tiles, end: size === null ? BAND.max : objectDrawEndOfBand(size * b.scale, BAND), rect: [b.min[0], b.min[2], b.max[0], b.max[2]] });
    }
  }, 120_000);

  it('before any model loads, the sets held are the rule from the import boxes (no box: the band end)', () => {
    // Tile (1, 1) is 300 m off: past any boxed model's reach (at most 8 m × 1.5 × 20 + 32), within the band's end + 32.
    const eye = { x: 0, y: 30, z: 100 };
    expect(modelReads.size).toBe(new Set(whole.map((id) => sets.get(id)!.assetId)).size);
    r.focusSets!(eyeAt(eye.x, eye.y, eye.z), 0);
    const want = tiled.filter((id) => tileHeld(rule.get(id)!.tiles, eye.x, eye.z, rule.get(id)!.end, false));
    // The last model's sets (no box) reach to the band's end; the rest by their size.
    const far = want.filter((id) => rule.get(id)!.tiles.some(([tx, tz]) => tx === 1 && tz === 1));
    expect(far.length).toBeGreaterThan(0);
    for (const id of far) expect(sets.get(id)!.assetId).toBe(rows[MODELS - 1]!.assetId);
    expect(want.length).toBeLessThan(tiled.length / 4);
    expect([...r.heldSetIds!()].sort()).toEqual(want.sort());
    // Each held set's buffer asked once, at the focus, before any of them answered.
    for (const id of want) expect(bufferReads.get(sets.get(id)!.buffer)).toBe(1);
  });

  it('a 150 m/s flight across the square: held sets, models and buffers follow the rule; read once a stay; all let go after', async () => {
    const motion = new FocusMotion(PLANT_TILE_M);
    const expected = new Set(r.heldSetIds!());
    const stays = new Map<string, number>([...expected].map((id) => [id, 1]));
    motion.move({ x: 0, y: 30, z: 100 }, 0);
    let now = 0;
    let rose = 0;
    let fell = 0;
    let most = 0;
    const bytes: number[] = [];
    const models: number[] = [];
    for (let z = 100 + STEP_M; z <= SIDE * PLANT_TILE_M + 600; z += STEP_M) {
      now += FRAME_MS;
      const eye = { x: 0, y: 30, z };
      motion.move(eye, now);
      const lead = motion.lead(eye, now, STREAM_PREFETCH_SECONDS, PLANT_TILE_M);
      const before = expected.size;
      for (const id of tiled) {
        const { tiles, end } = rule.get(id)!;
        const was = expected.has(id);
        const keep = tileHeld(tiles, eye.x, eye.z, end, was) || (lead !== eye && tileHeld(tiles, lead.x, lead.z, end, was));
        if (keep && !was) {
          expected.add(id);
          stays.set(id, (stays.get(id) ?? 0) + 1);
        } else if (!keep && was) expected.delete(id);
      }
      r.focusSets!(eyeAt(eye.x, eye.y, eye.z), now);
      expect([...r.heldSetIds!()].sort(), `at z ${z}`).toEqual([...expected].sort());
      if (expected.size > before) rose += 1;
      if (expected.size < before) fell += 1;
      most = Math.max(most, expected.size);
      // Every tenth frame the reads are let answer: what is attached, read and resident is the held sets', with the whole sets.
      if (Math.round(z / STEP_M) % 10 !== 0) continue;
      await flush(() => [...expected].every((id) => r.instanceSet(id) !== null));
      const drawn = [...sets.keys()].filter((id) => r.instanceSet(id) !== null).sort();
      expect(drawn, `drawn at z ${z}`).toEqual([...expected, ...whole].sort());
      for (const id of tiled) expect(r.instanceBuffer(sets.get(id)!.buffer) !== undefined, `buffer of ${id} at z ${z}`).toBe(expected.has(id));
      expect(r.counters().assets, `models at z ${z}`).toBe(new Set([...expected, ...whole].map((id) => sets.get(id)!.assetId)).size);
      expect(r.setCounters!().models, `tiled sets' models at z ${z}`).toBe(new Set([...expected].map((id) => sets.get(id)!.assetId)).size);
      expect(reading(), `bytes at z ${z}`).toBe(drawnBytes());
      bytes.push(reading());
      models.push(r.setCounters!().models);
    }
    expect(rose).toBeGreaterThan(5);
    expect(fell).toBeGreaterThan(5);
    expect(most).toBeLessThan(tiled.length / 2);
    // Read once a stay in reach: nothing read again at a tile's edge.
    for (const id of tiled) expect(bufferReads.get(sets.get(id)!.buffer) ?? 0, id).toBe(stays.get(id) ?? 0);
    await flush();
    // Past the square: every tiled set let go, every arrival matched by a release; the whole sets still drawn.
    expect(r.heldSetIds!().size).toBe(0);
    expect(tiled.filter((id) => r.instanceSet(id) !== null)).toEqual([]);
    expect(whole.every((id) => r.instanceSet(id) !== null)).toBe(true);
    const arrivals = attachedLog.filter((id) => r.isTiledSet!(id)).length;
    expect(arrivals).toBeGreaterThan(0);
    expect(r.counters().assets).toBe(new Set(whole.map((id) => sets.get(id)!.assetId)).size);
    // The reading and the models rose and fell with the flight, back to the whole sets' alone.
    const wholeBytes = drawnBytes();
    expect(Math.max(...bytes)).toBeGreaterThan(2 * wholeBytes);
    expect(reading()).toBe(wholeBytes);
    expect(Math.max(...models)).toBeGreaterThan(3);
    expect(r.setCounters!().models).toBe(0);
    expect(bytes.some((b, i) => i > 0 && b < bytes[i - 1]!)).toBe(true);
  }, 180_000);

  it('a set let go while its buffer is being read is not attached, and its buffer not kept', async () => {
    // The tile row nearest the origin, the column east of x 0: a set there, read held back.
    const id = tiled.find((x) => rule.get(x)!.tiles.some(([tx, tz]) => tx === 0 && tz === 0))!;
    const digest = sets.get(id)!.buffer;
    let open: () => void = () => undefined;
    gates.set(digest, new Promise<void>((res) => (open = res)));
    const reads = bufferReads.get(digest) ?? 0;
    r.focusSets!(eyeAt(128, 30, 128), 1_000_000);
    expect(r.heldSetIds!().has(id)).toBe(true);
    expect(bufferReads.get(digest)).toBe(reads + 1);
    // Gone 5 km before it answers.
    r.focusSets!(eyeAt(128, 30, 5128), 1_000_000 + FRAME_MS);
    expect(r.heldSetIds!().has(id)).toBe(false);
    open();
    await flush();
    expect(r.instanceSet(id)).toBeNull();
    expect(r.instanceBuffer(digest)).toBeUndefined();
  }, 60_000);

  it('the scene unloaded: the sets, their models and their bytes read 0', async () => {
    r.focusSets!(eyeAt(128, 30, 128), 2_000_000);
    await flush(() => r.heldSetIds!().size > 0 && [...r.heldSetIds!()].every((id) => r.instanceSet(id) !== null));
    expect(reading()).toBeGreaterThan(0);
    r.removeEntities(new Set(docs.map((d) => d.id)));
    await flush();
    expect(r.setCounters!()).toMatchObject({ total: 0, tiled: 0, held: 0, whole: 0, models: 0 });
    expect(r.setBytes!()).toBe(0);
    expect(reading()).toBe(0);
    expect(r.counters().assets).toBe(0);
  }, 60_000);
});
