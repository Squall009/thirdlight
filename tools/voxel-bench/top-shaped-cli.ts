/**
 * A large-world game's walk measured where its hitches come from (`node tools/voxel-bench/run.mjs top-shaped …`): the
 * garner bench's 4 × 4 km island world (`garner-import --keep`, its project put on staging) dressed the way an
 * open-world game dresses one, exported, and walked at a character's pace with the game's camera at the display cap.
 *
 *   compose [--project garner] [--sets-dir DIR] [--heights FILE]
 *       on a running staging backend: the ten terrain materials given generated KTX2 texture sets (a wall and a floor
 *       set each, `many-sets generate` files), two construction materials on the placeholder kits (`kits --project
 *       garner` first) and sixteen houses of them in the town; 130 prop models of 2–28 primitives, each with its own
 *       512² albedo, as instance sets one a model a 256 m tile (30 a tile in the 3 × 3 town tiles, 12 a tile over the
 *       land tiles round them), copies on the ground; a crowd of 48 characters (`--crowd-count N`) of skinned parts (the crowd bench's
 *       pool) by the town; the walk camera and its routes (below); the debug console on, the tier low. Prints what it
 *       made and the routes.
 *   export [--project garner]   the project exported (staging); prints the export's folder.
 *   routes [--project garner]   on a running staging backend: the walk camera's behaviour and routes published again
 *       (after a route was added), nothing else.
 *   variant --props on|off|noshadow [--static on|off] [--crowd on|off]   the A/B switches (the props' group, their shadows,
 *       their objects static, the crowd)
 *   analyze --window FILE --dir EXPORT   a route's kept CPU profile window split again
 *   measure --dir DIR | --play  [--quality low] [--routes LIST] [--page-flags Q] [--cpu-profile] [--headed] [--shots DIR [--mid-shots S,S…]] [--tag T] [--out FILE]
 *       the export served statically (staging stopped) or Play in the editor (staging running), opened on WebGPU at
 *       1280 × 720 at the display's cap, each route of LIST run in turn: the camera put at its start and the world let
 *       settle, then the route's debug command, every page, simulation and job frame read from the profiler on the
 *       way (`__tlProfiler.read(cursor)` every 2 s), the renderer's counts sampled; `--page-flags` adds a query to the
 *       export's page (an A/B switch, e.g. `setShadows=dynamic`); with `--cpu-profile` the route under
 *       the browser's sampling profiler, every animation frame over the cap's interval + 10 ms split by what it spent
 *       its time on; with `--refresh-causes N` the route's first N drawn frames' refresh answers counted by pass, kind
 *       of draw and cause (refresh-causes.ts).
 *
 * The routes (the camera a third-person game's: 4.5 m behind and 2.2 m over a character walking at 5 m/s on the
 * ground, looking at its head): `open-walk` 60 s over open land with no props, `open-turn` 30 s standing there turning
 * 90°/s (a full turn each way), `town-walk` 60 s through the town (props, houses, the crowd), `town-turn` 30 s turning in
 * the town square, `town-sweep` the town walk again looking ±60° side to side at 90°/s, and `town-again` the first town
 * walk once more (a revisit: everything it needs was loaded by the first), `town-strafe` 14 s running sideways at
 * 10 m/s through the town's props looking across them (props coming out from behind others), `edge-walk` 150 s from open land 600 m
 * outside the props into them (sets arriving as a game's walk meets them) and `edge-again` the same after a stay away.
 * Each `go-<route>` puts the camera at the route's start; `<route>` runs it.
 *
 * Engine-owned bench data (generated world, textures and models); nothing here is shipped or committed. Not part of
 * `npm test`.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, loadavg, uptime } from 'node:os';
import { dirname, join } from 'node:path';
import type { CDPSession, Frame, Page } from '@playwright/test';

import { INSTANCE_FLOATS, PLANT_TILE_M } from '@thirdlight/project-model';
import { glbBytes, mulberry32, readGlb } from '@thirdlight/shared';

import { launchGpuBrowser, serveStatic } from '../perf/frame-run';
import { FIGURE_CLIP_SECONDS, skinnedFigureGlb } from '../../tests/support/skinned-figures';
import { benchDir } from './bench-dirs';
import { HITCH_CATEGORIES, inclusiveMs, selfMs, type CpuSample } from './cpu-profile';
import { profiledWindow, type ProfiledWindow } from './cpu-profile-page';
import { POOL_CONTROLLERS, POOL_SLOTS, poolPlan } from './crowd-pool';
import { benchApi, CAMERA_QUAT, publishCameraBehaviour, type BenchApi } from './flight-camera';
import { DENSE, denseModelGlb } from './instance-sets-dense';
import { readRefreshCauses, startRefreshCauses, summarizeRefreshCauses } from './refresh-causes';
import { placeholderPng } from './texture-sets';
import { exportDebug, readProfileSpikes } from './travel-page';

const argv = process.argv.slice(2);
const step = argv[0];
function opt(name: string, fallback: string): string {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1]! : fallback;
}
const ORIGIN = opt('origin', 'http://127.0.0.1:4180');
const DATA_ROOT = opt('data-root', join(homedir(), 'thirdlight-staging-p45'));
const PROJECT = opt('project', 'garner');
const PROJECT_DIR = join(DATA_ROOT, 'projects', PROJECT);
const WORLD = 'garner';
const CACHE = join(homedir(), '.cache', 'thirdlight-voxel-bench', 'perf-hitches');
const HEIGHTS = opt('heights', join(CACHE, 'heights-8192.r16'));
const SIZE_PX = 8192;
const MPP = 0.5;
const SETS_DIR = opt('sets-dir', join(CACHE, 'sets'));
/** The terrain ids garner-import-cli's materials image holds. */
const TERRAIN = [50, 51, 70, 71, 72, 73, 74, 80, 85, 90] as const;
const SEED = 17;

/** The heights image as the ground (metres) at (x, z): its raw 16-bit millimetres from −30 m. */
function groundOf(): (x: number, z: number) => number {
  const all = readFileSync(HEIGHTS);
  return (x, z) => {
    const px = Math.max(0, Math.min(SIZE_PX - 1, Math.floor(x / MPP)));
    const pz = Math.max(0, Math.min(SIZE_PX - 1, Math.floor(z / MPP)));
    return all.readUInt16LE((pz * SIZE_PX + px) * 2) * 0.001 - 30;
  };
}

/** Each 256 m tile's land share (ground over 0.5 m), sampled every 8 m. */
function tileLand(ground: (x: number, z: number) => number): number[][] {
  const n = (SIZE_PX * MPP) / PLANT_TILE_M;
  return Array.from({ length: n }, (_, tz) =>
    Array.from({ length: n }, (_, tx) => {
      let c = 0;
      let all = 0;
      for (let z = 4; z < PLANT_TILE_M; z += 8) for (let x = 4; x < PLANT_TILE_M; x += 8, all++) if (ground(tx * PLANT_TILE_M + x, tz * PLANT_TILE_M + z) > 0.5) c++;
      return c / all;
    }),
  );
}

interface Route {
  /** Start (metres) and heading (radians, 0 = looking along -z). */
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly speed: number;
  readonly seconds: number;
  /** The look's sweep: amplitude (degrees, 180 = whole turns each way) at 90°/s; 0 none. */
  readonly sweep: number;
  /** The look's turn from the heading (radians; absent: 0, looking where it walks): a strafe looks sideways. */
  readonly look?: number;
}

/** The town (the 3 × 3 land tiles most surely land) and an open land tile ≥ 1.5 km from it. */
function places(land: number[][]): { town: [number, number]; open: [number, number] } {
  const n = land.length;
  let best: [number, number] = [1, 1];
  let bestV = -1;
  for (let tz = 1; tz < n - 1; tz++) for (let tx = 1; tx < n - 1; tx++) {
    let m = 1;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) m = Math.min(m, land[tz + dz]![tx + dx]!);
    if (m > bestV) [bestV, best] = [m, [tx, tz]];
  }
  let open: [number, number] = best;
  let openV = -1;
  for (let tz = 1; tz < n - 1; tz++) for (let tx = 1; tx < n - 1; tx++) {
    if (Math.hypot(tx - best[0], tz - best[1]) * PLANT_TILE_M < 1500) continue;
    let m = 1;
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) m = Math.min(m, land[tz + dz]![tx + dx]!);
    if (m > openV) [openV, open] = [m, [tx, tz]];
  }
  return { town: best, open };
}

const T = PLANT_TILE_M;
/** The routes from the town's and the open tile's centres: walks of 300 m crossing the tile, turns at its middle. */
function routes(p: { town: [number, number]; open: [number, number] }): Record<string, Route> {
  const tc = [(p.town[0] + 0.5) * T, (p.town[1] + 0.5) * T];
  const oc = [(p.open[0] + 0.5) * T, (p.open[1] + 0.5) * T];
  // Walking north (−z) through the middle: from 150 m south of the centre to 150 m north of it.
  return {
    'open-turn': { x: oc[0]!, z: oc[1]! + 150, yaw: 0, speed: 0, seconds: 30, sweep: 180 },
    'open-walk': { x: oc[0]!, z: oc[1]! + 150, yaw: 0, speed: 5, seconds: 60, sweep: 0 },
    'town-walk': { x: tc[0]! + 8, z: tc[1]! + 150, yaw: 0, speed: 5, seconds: 60, sweep: 0 },
    'town-turn': { x: tc[0]! + 8, z: tc[1]!, yaw: 0, speed: 0, seconds: 30, sweep: 180 },
    'town-sweep': { x: tc[0]! - 24, z: tc[1]! + 150, yaw: 0, speed: 5, seconds: 60, sweep: 60 },
    'town-again': { x: tc[0]! + 8, z: tc[1]! + 150, yaw: 0, speed: 5, seconds: 60, sweep: 0 },
    // A run sideways (+x at 10 m/s) 20 m south of a row of houses, looking north at them: props behind the houses'
    // corners come into sight between them.
    'town-strafe': { x: tc[0]! - 70, z: tc[1]! + 50, yaw: -Math.PI / 2, speed: 10, seconds: 14, sweep: 0, look: Math.PI / 2 },
    // Into the props from open land 600 m outside them (a game's first visit: sets arrive as the walk nears them), and
    // the same walk again after the camera was away (`go-open-walk` between: the sets and their programs let go).
    'edge-walk': { x: oc[0]! - 276, z: oc[1]! - 38, yaw: 0, speed: 5, seconds: 150, sweep: 0 },
    'edge-again': { x: oc[0]! - 276, z: oc[1]! - 38, yaw: 0, speed: 5, seconds: 150, sweep: 0 },
  };
}

/** Eye: 4.5 m behind and 2.2 m over the character, looking at its head (1.5 m). */
const BEHIND = 4.5;
const OVER = 2.2;
const HEAD = 1.5;

/** The walk camera's behaviour: `go-<route>` holds the route's start, `<route>` runs it, the ground baked a metre a sample. */
function walkSource(r: Record<string, Route>, ground: (x: number, z: number) => number): string {
  const baked = Object.fromEntries(
    Object.entries(r).map(([name, w]) => {
      const len = w.speed * w.seconds;
      const g: number[] = [];
      // From BEHIND + 2 m before the start to the end: the character's and the eye's ground.
      for (let m = -BEHIND - 2; m <= len + 2; m += 1) g.push(Math.round(Math.max(0, ground(w.x - Math.sin(w.yaw) * m, w.z - Math.cos(w.yaw) * m)) * 10) / 10);
      // A route looking sideways: the eye's own ground (it stands beside the path, not behind on it).
      const look = w.yaw + (w.look ?? 0);
      const e: number[] = [];
      if (w.look !== undefined) for (let m = -BEHIND - 2; m <= len + 2; m += 1) e.push(Math.round(Math.max(0, ground(w.x - Math.sin(w.yaw) * m + Math.sin(look) * BEHIND, w.z - Math.cos(w.yaw) * m + Math.cos(look) * BEHIND)) * 10) / 10);
      return [name, { ...w, g, ...(e.length > 0 ? { e } : {}) }];
    }),
  );
  return `
const R: Record<string, any> = ${JSON.stringify(baked)};
const BEHIND = ${BEHIND}, OVER = ${OVER}, HEAD = ${HEAD}, PRE = ${BEHIND + 2};
${CAMERA_QUAT}
const at = (a: number[], m: number) => { const f = Math.max(0, Math.min(a.length - 1.001, m + PRE)); const i = Math.floor(f); return a[i] + (a[i + 1] - a[i]) * (f - i); };
const gAt = (w: any, m: number) => at(w.g, m);
const sweepAt = (w: any, t: number) => { if (w.sweep <= 0) return 0; const a = w.sweep * Math.PI / 180, rate = Math.PI / 2, p = 4 * a / rate, u = ((t % p) + p) % p; const q = u * rate; return q < a ? q : q < 3 * a ? 2 * a - q : q - 4 * a; };
export default {
  prepare() { return {}; },
  instantiate() { return { route: null, t: 0, running: false }; },
  step(s: any, ctx: any) {
    if (ctx.phase === 'intent') {
      for (const name of Object.keys(R)) {
        for (const _ of ctx.debug.command('go-' + name)) { s.route = name; s.t = 0; s.running = false; }
        for (const _ of ctx.debug.command(name)) { s.route = name; s.t = 0; s.running = true; ctx.game.add('walk_runs', 1); }
      }
      return;
    }
    if (ctx.phase !== 'transform' || s.route === null) return;
    const w = R[s.route];
    if (s.running) s.t = Math.min(w.seconds, s.t + 1 / 120);
    if (s.running && s.t >= w.seconds) { s.running = false; ctx.game.add('walk_done', 1); }
    const m = w.speed * s.t;
    const dx = -Math.sin(w.yaw), dz = -Math.cos(w.yaw);
    const px = w.x + dx * m, pz = w.z + dz * m, py = gAt(w, m);
    const look = w.yaw + (w.look ?? 0) + sweepAt(w, s.t);
    const ex = px + Math.sin(look) * BEHIND, ez = pz + Math.cos(look) * BEHIND;
    const ey = Math.max(py + OVER, (w.e ? at(w.e, m) : gAt(w, m - BEHIND)) + 0.8);
    const pitch = Math.atan2(ey - (py + HEAD), BEHIND);
    ctx.emit({ kind: 'transform', entityId: ctx.entityId, position: { x: ex, y: ey, z: ez }, quaternion: quat(look, pitch) });
  },
  dispose() {},
};
`;
}

/** A model's GLB with one albedo image given to every material (their colours kept as factors). */
function withAlbedo(glb: Uint8Array, png: Uint8Array): Uint8Array {
  const parts = readGlb(glb);
  if (typeof parts === 'string') throw new Error(parts);
  const json = structuredClone(parts.json) as Record<string, unknown> & { bufferViews?: Record<string, unknown>[]; materials?: Array<Record<string, unknown> & { pbrMetallicRoughness?: Record<string, unknown> }> };
  const bin = parts.bin ?? new Uint8Array(0);
  const pad = (n: number): number => (4 - (n % 4)) % 4;
  const at = bin.length + pad(bin.length);
  const views = [...(json.bufferViews ?? [])];
  views.push({ buffer: 0, byteOffset: at, byteLength: png.length });
  json.bufferViews = views;
  const total = at + png.length + pad(png.length);
  (json as Record<string, unknown>)['buffers'] = [{ byteLength: total }];
  (json as Record<string, unknown>)['images'] = [{ name: 'albedo', mimeType: 'image/png', bufferView: views.length - 1 }];
  (json as Record<string, unknown>)['samplers'] = [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }];
  (json as Record<string, unknown>)['textures'] = [{ sampler: 0, source: 0 }];
  for (const m of json.materials ?? []) m.pbrMetallicRoughness = { ...(m.pbrMetallicRoughness ?? {}), baseColorTexture: { index: 0 } };
  const out = new Uint8Array(total);
  out.set(bin, 0);
  out.set(png, at);
  return glbBytes(JSON.stringify(json), out);
}

/** A 512² albedo of model `i`: bricks of its own hue and size. */
function modelAlbedo(i: number): Uint8Array {
  const s = 512;
  const r = mulberry32(1000 + i);
  const base = [140 + r() * 100, 120 + r() * 100, 100 + r() * 100];
  const bw = 16 + Math.floor(r() * 48);
  const bh = 8 + Math.floor(r() * 24);
  const px = new Uint8Array(s * s * 4);
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const row = Math.floor(y / bh);
    const mortar = y % bh < 2 || (x + (row % 2) * (bw >> 1)) % bw < 2;
    const n = 0.85 + 0.15 * Math.sin(x * 0.37 + y * 0.11 + i) * Math.cos(y * 0.23 - x * 0.07);
    const k = (y * s + x) * 4;
    for (let c = 0; c < 3; c++) px[k + c] = mortar ? 200 : Math.round(base[c]! * n);
    px[k + 3] = 255;
  }
  return placeholderPng(px, s);
}

type Entity = { id: string; name: string; parentId?: string; components: Record<string, unknown> };
const entities = (): Entity[] => (JSON.parse(readFileSync(join(PROJECT_DIR, 'scenes', 'scene-main.json'), 'utf8')) as { scene: { entities: Entity[] } }).scene.entities;

async function queryAllAssets(b: BenchApi): Promise<Array<{ assetId: string; sourcePath?: string }>> {
  const out: Array<{ assetId: string; sourcePath?: string }> = [];
  for (let offset = 0; ; offset += 100) {
    const page = ((await b.api('commands', { op: 'queryAssets', projectId: PROJECT, args: { limit: 100, offset } })).json['assets'] ?? []) as Array<{ assetId: string; sourcePath?: string; convertedFrom?: { sourcePath?: string } }>;
    // An imported file names its source under `convertedFrom`.
    out.push(...page.map((a) => ({ assetId: a.assetId, sourcePath: a.sourcePath ?? a.convertedFrom?.sourcePath })));
    if (page.length < 100) return out;
  }
}

async function stageBytes(b: BenchApi, bytes: Uint8Array): Promise<string> {
  const stage = await b.api('content/stages', {});
  const stageId = stage.json['stageId'];
  if (typeof stageId !== 'string') throw new Error(`stage: ${JSON.stringify(stage.json)}`);
  const put = await fetch(`${b.origin}/api/v1/projects/${PROJECT}/content/stages/${stageId}/bytes`, { method: 'PUT', headers: { authorization: `Bearer ${b.token}`, origin: b.origin, 'content-type': 'application/octet-stream', 'x-thirdlight-offset': '0', 'x-thirdlight-total': String(bytes.length) }, body: Buffer.from(bytes) });
  if (put.status !== 200) throw new Error(`stage bytes: ${put.status}`);
  return stageId;
}

async function publishModel(b: BenchApi, assetId: string, bytes: Uint8Array): Promise<void> {
  const stageId = await stageBytes(b, bytes);
  const inspected = await b.api(`content/stages/${stageId}/inspect`, { kind: 'model' });
  const p = inspected.json['proposal'] as Record<string, unknown> | undefined;
  if (p === undefined) throw new Error(`inspect ${assetId}: ${JSON.stringify(inspected.json).slice(0, 400)}`);
  await b.command('publishAsset', { mode: 'create', assetId, kind: 'model', displayName: assetId, sourceDigest: p['sourceDigest'], sourceByteLength: p['sourceByteLength'], importRecipe: p['importRecipe'], metrics: p['metrics'], ...(p['skin'] !== undefined ? { skin: p['skin'] } : {}), importedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') });
}

const say = (s: string): void => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);

async function compose(): Promise<void> {
  const token = readFileSync(join(DATA_ROOT, 'owner-token'), 'utf8').trim();
  const b = benchApi({ origin: ORIGIN, token, project: PROJECT, clientId: 'voxel-bench-top-shaped' });
  const ground = groundOf();
  const land = tileLand(ground);
  const p = places(land);
  const r = routes(p);
  say(`town tile ${p.town}, open tile ${p.open}`);
  const have = new Set(entities().map((e) => e.name));

  // 1. Texture sets on the terrain materials: a wall and a floor set each.
  const setFiles = readdirSync(SETS_DIR).filter((f) => f.endsWith('.ktx2'));
  const sets = [...new Set(setFiles.map((f) => f.replace(/-(albedo|normal|orm)\.ktx2$/, '')))].sort();
  if (sets.length === 0) throw new Error(`no KTX2 sets in ${SETS_DIR} (many-sets generate)`);
  const rel = 'assets/top-sets';
  mkdirSync(join(PROJECT_DIR, rel), { recursive: true });
  for (const f of setFiles) if (!existsSync(join(PROJECT_DIR, rel, f))) copyFileSync(join(SETS_DIR, f), join(PROJECT_DIR, rel, f));
  await b.command('importAssets', { folder: rel });
  const set = (k: number): Record<string, string> => ({ albedo: `${sets[k % sets.length]}-albedo`, normal: `${sets[k % sets.length]}-normal`, orm: `${sets[k % sets.length]}-orm` });
  for (const [i, id] of TERRAIN.entries()) await b.command('setMaterial', { material: { materialId: `ground-${id}`, name: `ground ${id}`, shader: 'standard', params: {}, textures: {}, voxel: { id, use: 'terrain', surfaces: { wall: set(i), floor: set(i + 5) } } } });
  say(`terrain: ${TERRAIN.length} materials on ${sets.length} sets`);

  // 2. Houses of two kitted construction materials in the town's middle tile (`kits --project` first).
  await b.command('setMaterial', { material: { materialId: 'house-stone', name: 'House stone', shader: 'standard', params: {}, textures: {}, voxel: { id: 20, use: 'construction', kit: 'stone', surfaces: { wall: set(2) } } } });
  await b.command('setMaterial', { material: { materialId: 'house-log', name: 'House log', shader: 'standard', params: {}, textures: {}, voxel: { id: 21, use: 'construction', kit: 'log', surfaces: { wall: set(7) } } } });
  const tc = [(p.town[0] + 0.5) * T, (p.town[1] + 0.5) * T] as const;
  let houses = 0;
  for (let k = 0; k < 16; k++) {
    const name = `Top house ${k}`;
    if (have.has(name)) continue;
    // Two rows of eight either side of the walk (x = centre + 8): 30 m and 14 m off it, 36 m apart along it.
    const side = k % 2 === 0 ? -1 : 1;
    const hx = tc[0] + 8 + side * (k % 4 < 2 ? 14 : 34) - 6;
    const hz = tc[1] - 140 + Math.floor(k / 4) * 70 + 10;
    let lo = Infinity;
    for (const [dx, dz] of [[0, 0], [12, 0], [0, 10], [12, 10]] as const) lo = Math.min(lo, ground(hx + dx, hz + dz));
    const kit = k % 3 === 0 ? 21 : 20;
    await b.command('createEntity', { sceneId: 'scene-main', kind: 'group', name, transform: { position: [hx, Math.floor(lo * 2) / 2, hz] }, components: { voxelStructure: { world: WORLD, footprint: [{ id: 'main', points: [[0, 0], [24, 0], [24, 20], [0, 20]] }], storeys: 2, storeyHeight: 6, foundationDepth: 4, roof: { shape: 'gable', overhang: 1, axis: 'x' }, materials: { wall: kit, floor: 21, roof: 21, foundation: 20, stair: 21 }, openings: [{ id: 'door', polygon: 'main', edge: 0, storey: 0, at: 10, width: 2, height: 4, sill: 0 }], stairs: [] } } });
    houses++;
  }
  say(`houses: ${houses} made`);

  // 3. Props: 130 textured models, one set a model a tile; 30 a tile in the town's 3 × 3, 12 over the land round it.
  const folder = 'bench/top-props';
  const modelPath = (i: number): string => `${folder}/prop-${String(i).padStart(3, '0')}.glb`;
  let assets = await queryAllAssets(b);
  if (!assets.some((a) => a.sourcePath === modelPath(DENSE.models - 1))) {
    mkdirSync(join(PROJECT_DIR, ...folder.split('/')), { recursive: true });
    for (let i = 0; i < DENSE.models; i++) writeFileSync(join(PROJECT_DIR, ...modelPath(i).split('/')), withAlbedo(denseModelGlb(i, SEED), modelAlbedo(i)));
    await b.command('importAssets', { folder });
    assets = await queryAllAssets(b);
  }
  const modelIds = Array.from({ length: DENSE.models }, (_, i) => {
    const id = assets.find((a) => a.sourcePath === modelPath(i))?.assetId;
    if (id === undefined) throw new Error(`model ${i} was not imported`);
    return id;
  });
  const GROUP = 'Top props';
  if (!have.has(GROUP)) await b.command('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: GROUP, transform: { position: [0, 0, 0] } });
  const group = entities().find((e) => e.name === GROUP)!;
  const setNames = new Set(entities().filter((e) => e.parentId === group.id).map((e) => e.name));
  const rnd = mulberry32(SEED);
  const pending: Record<string, unknown>[] = [];
  let made = 0;
  let copiesAll = 0;
  const flush = async (): Promise<void> => {
    if (pending.length === 0) return;
    await b.command('pasteEntities', { sceneId: 'scene-main', parentId: group.id, entities: pending.splice(0) });
  };
  for (let tz = p.town[1] - 3; tz <= p.town[1] + 3; tz++) for (let tx = p.town[0] - 3; tx <= p.town[0] + 3; tx++) {
    if (land[tz]?.[tx] === undefined || land[tz]![tx]! < 0.2) continue;
    const town = Math.abs(tx - p.town[0]) <= 1 && Math.abs(tz - p.town[1]) <= 1;
    const n = town ? 30 : 12;
    for (let k = 0; k < n; k++) {
      const name = `Top set ${tx}-${tz}-${k}`;
      const model = ((tz * 16 + tx) * 37 + k) % DENSE.models;
      const floats = new Float32Array(DENSE.copies * INSTANCE_FLOATS);
      for (let c = 0; c < DENSE.copies; c++) {
        let x = 0;
        let z = 0;
        let y = 0;
        for (let tries = 0; tries < 12; tries++) {
          x = (tx + rnd()) * T;
          z = (tz + rnd()) * T;
          y = ground(x, z);
          if (y > 0.5) break;
        }
        const yaw = rnd() * Math.PI * 2;
        const sc = 0.8 + 0.4 * rnd();
        floats.set([x, Math.max(0, y) - 0.3, z, 0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2), sc, sc, sc], c * INSTANCE_FLOATS);
      }
      copiesAll += DENSE.copies;
      if (setNames.has(name)) continue;
      const stageId = await stageBytes(b, new Uint8Array(floats.buffer));
      const published = await b.api('content/buffers', { stageId });
      const digest = published.json['digest'];
      if (typeof digest !== 'string') throw new Error(`buffer: ${JSON.stringify(published.json).slice(0, 300)}`);
      pending.push({ id: `set-${pending.length}`, name, components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, instances: { asset: { assetId: modelIds[model]! }, buffer: digest, count: DENSE.copies, castShadow: true } } });
      made++;
      if (pending.length >= 100) {
        await flush();
        say(`props: ${made} sets made`);
      }
    }
  }
  await flush();
  const setCount = entities().filter((e) => e.parentId === group.id).length;
  say(`props: ${setCount} sets (${made} made now), ${copiesAll} copies, ${DENSE.models} models`);

  // 4. A crowd of 48 dressed characters along the town walk (the crowd bench's pool, half running in place); `--crowd-count N`
  // makes it N (the plan's first 48 are the same characters; the ones missing are added).
  const plan = poolPlan(Number(opt('crowd-count', '48')), 57);
  if (!have.has('Top character 1')) {
    for (const rig of plan.rigs) {
      await publishModel(b, rig.id, skinnedFigureGlb({ seed: rig.seed, height: rig.height, mesh: false, walk: true, generator: 'thirdlight crowd bench rig' }));
      await publishModel(b, rig.clips, skinnedFigureGlb({ seed: rig.seed + 1000, height: rig.height, mesh: false, walk: true, generator: 'thirdlight crowd bench clips' }));
      await b.command('setAssetOptions', { assetId: rig.clips, clipsFor: rig.id });
      for (const part of rig.parts) {
        await publishModel(b, part.id, skinnedFigureGlb({ seed: rig.seed, height: rig.height, from: part.from, to: part.to, sides: part.sides, radius: part.radius, clip: false, color: part.color, materialName: part.id, generator: 'thirdlight crowd bench part' }));
        await b.command('setAssetOptions', { assetId: part.id, partFor: rig.id });
      }
      for (const c of POOL_CONTROLLERS) {
        const assetId = c.endsWith('-b') ? rig.clips : rig.id;
        const running = c.startsWith('run');
        await b.command('setAnimator', { controller: { controllerId: `${rig.id}-${c}`, name: `${rig.id} ${c}`, parameters: [], states: [{ id: c, name: c, motion: { kind: 'clip', clip: { assetId, clip: running ? 'walk' : 'idle', duration: FIGURE_CLIP_SECONDS } }, speed: running ? 1.5 : 1, loop: true }], transitions: [], entry: c, events: [] } });
      }
    }
  }
  {
    const people: Record<string, unknown>[] = [];
    for (const [i, c] of plan.characters.entries()) {
      if (have.has(`Top character ${i + 1}`)) continue;
      const slots = Object.fromEntries(c.parts.map((id, s) => [POOL_SLOTS[s]!.slot, { asset: id }]));
      // Groups of six by the walk, every 30 m from 100 m south of the centre.
      const x = tc[0] + 8 + ((i % 6) - 2.5) * 1.6 + (i % 2 === 0 ? -5 : 5);
      const z = tc[1] + 100 - Math.floor(i / 6) * 30;
      people.push({ id: `c${i}`, name: `Top character ${i + 1}`, components: { transform: { position: [x, ground(x, z), z], rotation: [0, Math.sin(c.heading / 2), 0, Math.cos(c.heading / 2)], scale: [1, 1, 1] }, model: { asset: { assetId: c.rig } }, animator: { controller: `${c.rig}-${c.controller}`, randomStart: true }, parts: { slots } } });
    }
    if (people.length > 0) await b.command('pasteEntities', { sceneId: 'scene-main', entities: people });
  }
  say(`crowd: ${plan.characters.length} characters`);

  // 5. The walk camera, its routes and the debug console; the tier low.
  if (!have.has('Perf walk camera')) await b.command('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Perf walk camera', transform: { position: [r['open-walk']!.x, ground(r['open-walk']!.x, r['open-walk']!.z) + OVER, r['open-walk']!.z + BEHIND] }, components: { virtualCamera: { rig: 'fixed', priority: 50, fovY: 60, near: 0.1, far: 1500, blend: 'cut', occlusion: 'none', autoExposure: true } } });
  await publishCameraBehaviour(b, PROJECT_DIR, 'top-walk-camera', walkSource(r, ground), 'Perf walk camera');
  await b.command('setSettings', { settings: { debug_console: 1 } });
  // A game's haze over the island (height fog thinning upwards), the sky kept.
  await b.command('setEnvironment', { sceneId: 'scene-main', environment: { sky: { environmentIntensity: 0.1, mode: 'procedural' }, heightFog: { density: 0.004, color: '#c8d2dc', height: 0, falloff: 0.05, start: 30 } } });
  writeFileSync(join(CACHE, 'routes.json'), JSON.stringify({ places: p, routes: r }, null, 1));
  say(`routes: ${JSON.stringify(r)}`);
}

/** The walk camera's behaviour and routes published again (compose's step 5 alone). */
async function republishRoutes(): Promise<void> {
  const token = readFileSync(join(DATA_ROOT, 'owner-token'), 'utf8').trim();
  const b = benchApi({ origin: ORIGIN, token, project: PROJECT, clientId: 'voxel-bench-top-shaped' });
  const ground = groundOf();
  const p = places(tileLand(ground));
  const r = routes(p);
  await publishCameraBehaviour(b, PROJECT_DIR, 'top-walk-camera', walkSource(r, ground), 'Perf walk camera');
  writeFileSync(join(CACHE, 'routes.json'), JSON.stringify({ places: p, routes: r }, null, 1));
  say(`routes: ${Object.keys(r).join(', ')}`);
}

async function exportProject(): Promise<void> {
  const token = readFileSync(join(DATA_ROOT, 'owner-token'), 'utf8').trim();
  const b = benchApi({ origin: ORIGIN, token, project: PROJECT, clientId: 'voxel-bench-top-shaped' });
  const t0 = Date.now();
  const exported = await b.api(`admin/projects/${PROJECT}/export`);
  if (exported.status !== 200) throw new Error(`export ${exported.status}: ${JSON.stringify(exported.json).slice(0, 400)}`);
  say(`exported in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${join(DATA_ROOT, 'exports', String(exported.json['outputDir']))}`);
}

// ---------------------------------------------------------------- measuring

/** A source map's segments by generated line: [column, source, source line, source column, name or -1], by column. */
interface SourceMapIndex {
  readonly lines: Array<Int32Array>;
  readonly sources: string[];
  readonly names: string[];
  /** Each source's classes: [first line, last line, name] (0-based), from its own text. */
  readonly classes: Array<Array<readonly [number, number, string]>>;
}

const B64 = new Map([...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].map((c, i) => [c, i] as const));

/** Classes of a source text: `class Name … {` (exported, default, abstract) or `X = class … {`, to the line closing it at its indent. */
function classSpans(text: string): Array<readonly [number, number, string]> {
  const out: Array<readonly [number, number, string]> = [];
  const lines = text.split('\n');
  let open: { indent: string; from: number; name: string } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (open !== null) {
      if (/^\s*};?\s*$/.test(line) && line.length - line.trimStart().length === open.indent.length) {
        out.push([open.from, i, open.name]);
        open = null;
      }
      continue;
    }
    const c = /^(\s*)(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(?:(?:var|let|const) (\w+) = class\b|class (\w+)\b).*{\s*$/.exec(line);
    if (c !== null) open = { indent: c[1]!, from: i, name: (c[2] ?? c[3])! };
  }
  return out;
}

/** A bundle's source map read once (VLQ mappings decoded; no dependency). */
function sourceMapIndex(file: string): SourceMapIndex {
  const m = JSON.parse(readFileSync(file, 'utf8')) as { sources: string[]; names: string[]; mappings: string; sourcesContent?: Array<string | null> };
  const lines: Int32Array[] = [];
  let src = 0;
  let sl = 0;
  let sc = 0;
  let nm = 0;
  for (const lineText of m.mappings.split(';')) {
    const segs: number[] = [];
    let col = 0;
    for (const seg of lineText.split(',')) {
      if (seg === '') continue;
      const v: number[] = [];
      let shift = 0;
      let value = 0;
      for (const ch of seg) {
        const d = B64.get(ch)!;
        value += (d & 31) << shift;
        if (d & 32) shift += 5;
        else {
          v.push(value & 1 ? -(value >> 1) : value >> 1);
          value = 0;
          shift = 0;
        }
      }
      col += v[0]!;
      if (v.length >= 4) {
        src += v[1]!;
        sl += v[2]!;
        sc += v[3]!;
        if (v.length >= 5) nm += v[4]!;
        segs.push(col, src, sl, sc, v.length >= 5 ? nm : -1);
      }
    }
    lines.push(Int32Array.from(segs));
  }
  // Without the sources' text in the map, read from the checkout the export was built from (staging runs this one's dist).
  const repo = process.env['TL_VOXEL_BENCH_REPO'] ?? process.cwd();
  const textOf = (i: number): string => {
    const own = m.sourcesContent?.[i];
    if (typeof own === 'string') return own;
    const onDisk = join(repo, m.sources[i]!.replace(/^(\.\.\/)+/, ''));
    return existsSync(onDisk) ? readFileSync(onDisk, 'utf8') : '';
  };
  const classes = m.sources.map((_, i) => classSpans(textOf(i)));
  return { lines, sources: m.sources, names: m.names, classes };
}

/** A generated (line, column) (0-based) in the map's terms: `file Class.name` as the bench's categories read them. */
function mappedKey(ix: SourceMapIndex, line: number, column: number, fn: string): string | null {
  const segs = ix.lines[line];
  if (segs === undefined || segs.length === 0) return null;
  let lo = 0;
  let hi = segs.length / 5 - 1;
  let at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid * 5]! <= column) [at, lo] = [mid, mid + 1];
    else hi = mid - 1;
  }
  if (at < 0) return null;
  const source = ix.sources[segs[at * 5 + 1]!] ?? '?';
  const srcLine = segs[at * 5 + 2]!;
  const nameIx = segs[at * 5 + 4]!;
  const file = source.replace(/^.*?node_modules\//, '').replace(/^.*?packages\/([^/]+)\/src\//, '$1/');
  const spans = ix.classes[segs[at * 5 + 1]!] ?? [];
  let cls: string | null = null;
  for (const [a, b, n] of spans) if (a <= srcLine && srcLine <= b) cls = n;
  // A minified name keeps its last part (a method); the map's name at the function's start is the source's own.
  const own = nameIx >= 0 ? ix.names[nameIx]! : null;
  const short = fn.split('.').pop() ?? fn;
  const name = own !== null && /^[A-Za-z_$][\w$]*$/.test(own) && short.length <= 3 && own.length > short.length ? own : short === '' ? '(anonymous)' : short;
  return `${file} ${cls !== null && cls !== name ? `${cls}.${name}` : name}`;
}

/** The profile's samples again, frames of the source-mapped bundles named by their sources (an export's minified bundle). */
function mappedSamples(p: ProfiledWindow['profile'], mapOf: (url: string) => SourceMapIndex | null): CpuSample[] {
  const parent = new Map<number, number>();
  const byId = new Map(p.nodes.map((n) => [n.id, n] as const));
  for (const n of p.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const stacks = new Map<number, string[]>();
  const keyOf = (id: number): string => {
    const f = byId.get(id)!.callFrame as { functionName: string; url: string; lineNumber: number; columnNumber?: number };
    if (f.url === '') return f.functionName === '' ? '(anonymous)' : f.functionName.startsWith('(') ? f.functionName : `? ${f.functionName}`;
    const ix = mapOf(f.url);
    const name = f.functionName === '' ? '(anonymous)' : f.functionName;
    if (ix === null) return `${f.url.split('/').pop() ?? f.url} ${name}`;
    return mappedKey(ix, f.lineNumber, f.columnNumber ?? 0, name) ?? `? ${name}`;
  };
  const stackOf = (id: number): string[] => {
    const known = stacks.get(id);
    if (known !== undefined) return known;
    const up = parent.get(id);
    const s = up === undefined ? [] : [...stackOf(up), keyOf(id)];
    stacks.set(id, s);
    return s;
  };
  const out: CpuSample[] = [];
  let t = p.startTime;
  for (let i = 0; i < p.samples.length; i++) {
    t += p.timeDeltas[i] ?? 0;
    const next = p.timeDeltas[i + 1];
    out.push({ t, dt: next !== undefined ? next : i > 0 ? (p.timeDeltas[i] ?? 0) : 0, stack: stackOf(p.samples[i]!) });
  }
  return out;
}

/** Categories looked for before the shared hitch categories: what a walk's frames do besides arrivals. */
const has = (re: RegExp) => (st: readonly string[]): boolean => st.some((f) => re.test(f));
const WALK_CATEGORIES: ReadonlyArray<readonly [string, (st: readonly string[]) => boolean]> = [
  // The bench's own reads: its evaluated functions (no file: their root frame is bare) and the answers serialized back.
  ['bench reads (profiler read, diagnostics)', (st) => st[0] === '(anonymous)' || st[0] === '? readProfileSpikes' || st[0] === '? countsNow' || has(/tlBenchClockMark|PageProfile\.read$|innerSerialize|adapter-diagnostics\.ts /)(st)],
  ['frame stats read', has(/^game-host\/frame-stats\.ts /)],
  // What arrived or was built (the shared hitch categories: pool growth, pipelines, texture uploads, first render
  // objects, set attach, asset parse, sets let go), wherever in the frame it ran.
  ...HITCH_CATEGORIES.slice(0, 7),
  ['voxel materials and textures streamed (page)', has(/^three-adapter\/(voxel-material-\S+|voxel-map-pool|region-texture|texture-streaming|ktx2|voxel-slot-files)\.ts /)],
  ['voxel results applied (page)', has(/^(three-adapter\/voxel-(chunk-\S+|world-draws|batch-stage|far-\S+|piece-\S+|kit-\S+|relief|cover|plants-draw|liquid-draw|gas-draw|fine-bricks)|game-host\/voxel-\S+)\.ts /)],
  ['light volume (page)', has(/^three-adapter\/(voxel-light-volume\S*|voxel-sun-field)\.ts /)],
  ['characters and animation', has(/^three-adapter\/(character-\S+|model-parts|animation\S*)\.ts |AnimationMixer\.update$|Skeleton\.update$/)],
  // The frame's own drawing, by pass: the key light's dynamic shadow map, the two occlusion passes, the rest.
  ['shadow map pass (draws)', has(/^three-adapter\/cached-shadow\.ts /)],
  ['main passes (draws)', has(/^three-adapter\/occlusion-passes\.ts /)],
  ['culling and levels of detail', has(/^three-adapter\/(view-cull|copies-gpu|copy-rows|copy-share|occlusion-instances|lod-\S+|model-lod|instance-set-residency)\.ts /)],
  ...HITCH_CATEGORIES.slice(7),
];

function split(samples: readonly CpuSample[], from: number, to: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of samples) {
    if (s.t < from || s.t > to) continue;
    const cat = WALK_CATEGORIES.find(([, test]) => test(s.stack))?.[0] ?? 'other page work';
    out[cat] = (out[cat] ?? 0) + s.dt / 1000;
  }
  for (const k of Object.keys(out)) out[k] = r2(out[k]!);
  return out;
}

const r2 = (v: number): number => Math.round(v * 100) / 100;

/** Every animation frame of the window, its interval and, for those over `boundMs`, the split; totals by category over all frames and over the long ones. */
function walkSplit(w: ProfiledWindow, boundMs: number): Record<string, unknown> {
  if (w.offsetUs === null || w.frames.length < 2) return { error: 'no clock mark or frames' };
  const from = w.frames[0]! * 1000 + w.offsetUs;
  const to = w.frames[w.frames.length - 1]! * 1000 + w.offsetUs;
  const all = split(w.samples, from, to);
  const seconds = (to - from) / 1e6;
  const long: Array<{ at: number; ms: number; split: Record<string, number>; top: Array<readonly [string, number]> }> = [];
  const longTotal: Record<string, number> = {};
  for (let i = 1; i < w.frames.length; i++) {
    const ms = w.frames[i]! - w.frames[i - 1]!;
    if (ms <= boundMs) continue;
    const a = w.frames[i - 1]! * 1000 + w.offsetUs;
    const b = w.frames[i]! * 1000 + w.offsetUs;
    const sp = split(w.samples, a, b);
    for (const [k, v] of Object.entries(sp)) longTotal[k] = r2((longTotal[k] ?? 0) + v);
    long.push({ at: Math.round(w.frames[i - 1]! - w.frames[0]!), ms: r2(ms), split: sp, top: selfMs(w.samples, a, b, 6).map(([k, v]) => [k, r2(v)] as const) });
  }
  const perSecond = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, r2(v / seconds)]));
  const inclusive = [...inclusiveMs(w.samples, from, to)].filter(([k]) => /^(three|three-adapter|game-host|runtime|voxel)\//.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 50).map(([k, v]) => [k, r2(v / seconds)] as const);
  return { seconds: r2(seconds), animationFrames: w.frames.length - 1, msPerSecond: perSecond, inclusiveTop: inclusive, over: long.length, worstMs: long.reduce((m, h) => Math.max(m, h.ms), 0), longTotal, long: long.slice(0, 60), selfTop: selfMs(w.samples, from, to, 40).map(([k, v]) => [k, r2(v / seconds)] as const) };
}

type SpanFrame = readonly [start: number, ms: number, spans: ReadonlyArray<readonly [string, number]>, drawSubmitMs?: number];

/** The route's frames read from the profiler: the page's intervals, own ms, the long ones with their spans; sim and jobs. */
function frameReport(page: SpanFrame[], sim: SpanFrame[], jobs: SpanFrame[], capMs: number): Record<string, unknown> {
  const bound = capMs + 10;
  const sorted = [...page].sort((a, b) => a[0] - b[0]);
  const intervals: number[] = [];
  for (let i = 1; i < sorted.length; i++) intervals.push(sorted[i]![0] - sorted[i - 1]![0]);
  const q = (a: number[], p: number): number => (a.length === 0 ? 0 : [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(p * a.length))]!);
  const own = sorted.map((f) => f[1]);
  const mean = (a: readonly number[]): number => (a.length === 0 ? 0 : a.reduce((n, v) => n + v, 0) / a.length);
  const bySpan = (frames: readonly SpanFrame[]): Array<[string, number]> => {
    const m = new Map<string, number>();
    for (const f of frames) for (const [k, v] of f[2]) m.set(k, (m.get(k) ?? 0) + v);
    return [...m].map(([k, v]) => [k, r2(v / Math.max(1, sorted.length))] as [string, number]).sort((a, b) => b[1] - a[1]).slice(0, 25);
  };
  const byCat = (frames: readonly SpanFrame[]): Record<string, number> => {
    const m: Record<string, number> = {};
    for (const f of frames) for (const [k, v] of f[2]) {
      const c = k.split(' / ')[0]!;
      m[c] = (m[c] ?? 0) + v;
    }
    return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, r2(v / Math.max(1, sorted.length))]).sort((a, b) => (b[1] as number) - (a[1] as number)));
  };
  // A page frame that ran long itself, or whose interval to the next passed the bound.
  const longFrames = sorted
    .map((f, i) => ({ f, gap: i + 1 < sorted.length ? sorted[i + 1]![0] - f[0] : 0 }))
    .filter((x) => x.f[1] > bound || x.gap > bound)
    .map((x) => ({ at: r2(x.f[0] - (sorted[0]?.[0] ?? 0)), ownMs: r2(x.f[1]), gapMs: r2(x.gap), spans: [...x.f[2]].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => [k, r2(v)]) }));
  const steadyOwn = own.filter((v) => v <= bound);
  // Frames that drew the key light's static map (its span ran), apart: a static map drawn again is a cost of its own.
  const drewStatic = sorted.filter((f) => f[2].some(([k]) => k.endsWith('key light static shadow map')));
  const staticOwn = drewStatic.map((f) => f[1]);
  const staticMs = drewStatic.map((f) => f[2].filter(([k]) => k.endsWith('key light static shadow map')).reduce((n, [, v]) => n + v, 0));
  const longOwnSum = own.filter((v) => v > bound).reduce((n, v) => n + v, 0);
  const gapsOver = intervals.filter((v) => v > bound);
  return {
    pageFrames: sorted.length,
    seconds: r2(sorted.length < 2 ? 0 : (sorted[sorted.length - 1]![0] - sorted[0]![0]) / 1000),
    interval: { mean: r2(mean(intervals)), p50: r2(q(intervals, 0.5)), p95: r2(q(intervals, 0.95)), p99: r2(q(intervals, 0.99)), max: r2(Math.max(0, ...intervals)) },
    intervalsOver: gapsOver.length,
    // Intervals in 60 Hz refreshes (1, 2, 3, 4+), and how often a one-refresh interval follows a two (a cap not held).
    intervalsByRefreshes: [1, 2, 3, 4].map((k) => intervals.filter((v) => Math.min(4, Math.max(1, Math.round(v / (1000 / 60)))) === k).length),
    // Frames that began over half a refresh after the cap's grid (felt as a drop at a 30 Hz cap on a 60 Hz display).
    lateOverHalfRefresh: intervals.filter((v) => v > capMs + 1000 / 60 / 2).length,
    oneAfterTwo: intervals.filter((v, i) => i > 0 && Math.round(v / (1000 / 60)) === 1 && Math.round(intervals[i - 1]! / (1000 / 60)) === 2).length,
    timeLostMs: r2(gapsOver.reduce((n, v) => n + (v - capMs), 0)),
    pageOwn: { mean: r2(mean(own)), steadyMean: r2(mean(steadyOwn)), p50: r2(q(own, 0.5)), p90: r2(q(own, 0.9)), p95: r2(q(own, 0.95)), max: r2(Math.max(0, ...own)), framesOver: own.filter((v) => v > bound).length, overSumMs: r2(longOwnSum) },
    // Over the cap's interval (not + 10 ms): frames over the cap, those that drew the static map apart.
    capOver: { frames: own.filter((v) => v > capMs).length, staticFrames: staticOwn.filter((v) => v > capMs).length, otherFrames: own.filter((v) => v > capMs).length - staticOwn.filter((v) => v > capMs).length },
    staticMap: { frames: drewStatic.length, ownMean: r2(mean(staticOwn)), mapMean: r2(mean(staticMs)), mapMax: r2(Math.max(0, ...staticMs)) },
    drawSubmitMs: r2(mean(sorted.map((f) => f[3] ?? 0))),
    pageByCategory: byCat(sorted),
    pageSpans: bySpan(sorted),
    // Each span: the frames it ran in, its mean ms there and its worst (a cost now and then, not every frame).
    pageSpanStats: (() => {
      const m = new Map<string, { n: number; sum: number; max: number }>();
      for (const f of sorted) {
        const per = new Map<string, number>();
        for (const [k, v] of f[2]) per.set(k, (per.get(k) ?? 0) + v);
        for (const [k, v] of per) {
          const e = m.get(k) ?? { n: 0, sum: 0, max: 0 };
          e.n++;
          e.sum += v;
          e.max = Math.max(e.max, v);
          m.set(k, e);
        }
      }
      return [...m].sort((a, b) => b[1].sum - a[1].sum).slice(0, 30).map(([k, e]) => [k, e.n, r2(e.sum / e.n), r2(e.max)]);
    })(),
    simOwnMean: r2(mean(sim.map((f) => f[1]))),
    simMax: r2(Math.max(0, ...sim.map((f) => f[1]))),
    simByCategory: byCat(sim),
    jobsMsPerPageFrame: r2(jobs.reduce((n, f) => n + f[1], 0) / Math.max(1, sorted.length)),
    jobsSpans: bySpan(jobs).slice(0, 10),
    longFrames: longFrames.slice(0, 80),
  };
}

/** In the game page: the renderer's and the voxel world's counts now (bench data). */
function countsNow(): Record<string, unknown> | null {
  const p = (globalThis as unknown as { __tlProfiler?: { read(after?: unknown): { counters: Record<string, unknown>; gpu: unknown; slices: unknown; seq: unknown } } }).__tlProfiler;
  if (p === undefined) return null;
  // A read after the newest cursor: the counters without the frames.
  const r = p.read();
  const c = r.counters as { frameParts?: unknown; gpuResources?: unknown; instances?: unknown; voxels?: unknown; copyRows?: unknown; parts?: unknown; stats?: { drawCalls?: number; triangles?: number; textureBytes?: number } | null; memory?: { rows?: Array<{ id: string; bytes: number | null }> }; queues?: unknown };
  return { frameParts: c.frameParts ?? null, gpu: c.gpuResources ?? null, instances: c.instances ?? null, voxels: c.voxels ?? null, copyRows: c.copyRows ?? null, parts: c.parts ?? null, queues: c.queues ?? null, draws: c.stats?.drawCalls ?? null, triangles: c.stats?.triangles ?? null, gpuShares: r.gpu, slices: r.slices, memory: (c.memory?.rows ?? []).map((x) => [x.id, x.bytes === null ? null : Math.round(x.bytes / 2 ** 20)]) };
}

interface Driver {
  frame(): Promise<Frame>;
  debug(name: string): Promise<void>;
  /** A picture of the page (null: no picture asked). */
  shot(name: string): Promise<string | null>;
  /** The renderer's programs built after the scene was ready (Play: the backend's diagnostics; an export: the page's). */
  programsAfterReady?(): Promise<unknown>;
}

/** Waits until the voxel world's chunk and far counts have been still 4 s (or `limitMs`); ms waited. */
async function settle(f: () => Promise<Frame>, limitMs: number): Promise<number> {
  const t0 = Date.now();
  let key = '';
  let since = Date.now();
  while (Date.now() - t0 < limitMs) {
    const k = await (await f()).evaluate((w) => {
      const s = (globalThis as unknown as { __tlVoxelPlay?: { stats(): { worlds: Record<string, { chunks: number; far: { nodes: number } }> } } }).__tlVoxelPlay?.stats().worlds[w];
      return s === undefined ? '' : `${s.chunks}/${s.far.nodes}`;
    }, WORLD).catch(() => '');
    if (k !== key || k === '') [key, since] = [k, Date.now()];
    else if (Date.now() - since > 4000) return Date.now() - t0;
    await new Promise((ok) => setTimeout(ok, 500));
  }
  return -1;
}

/** In the game page: the key light's map draws so far, the static map's by cause (null: no cached map), and where the held sets' draws cast. */
function shadowMapsNow(): unknown {
  const d = (globalThis as { __tlVoxelPlay?: { adapterDiagnostics(): { shadowMaps?: object; lod?: { instances?: { sets?: { casters?: unknown } } } } | null } }).__tlVoxelPlay?.adapterDiagnostics();
  return d?.shadowMaps === undefined ? null : { ...d.shadowMaps, setCasters: d.lod?.instances?.sets?.casters ?? null };
}

async function runRoute(d: Driver, name: string, route: Route, capMs: number, cdp: CDPSession | null, mapOf: ((url: string) => SourceMapIndex | null) | null, keep: string | null): Promise<Record<string, unknown>> {
  await d.debug(`go-${name}`);
  const settledMs = await settle(d.frame, 90_000);
  await new Promise((ok) => setTimeout(ok, 3000));
  const shot = await d.shot(`${name}-start`);
  const f = await d.frame();
  const before = await f.evaluate(countsNow).catch(() => null);
  const shadowBefore = await f.evaluate(shadowMapsNow).catch(() => null);
  // A cursor at now: only the route's frames are read after it.
  let cursor: unknown = (await f.evaluate(readProfileSpikes, null).catch(() => null))?.seq ?? null;
  const page: SpanFrame[] = [];
  const sim: SpanFrame[] = [];
  const jobs: SpanFrame[] = [];
  const counts: unknown[] = [];
  const t0 = Date.now();
  const causesFrames = Number(opt('refresh-causes', '0'));
  const during = async (): Promise<void> => {
    if (causesFrames > 0) await f.evaluate(startRefreshCauses, causesFrames);
    await d.debug(name);
    // Pictures while the route runs (`--mid-shots` seconds after its start, with `--shots`): two runs' at the same times.
    const mid = opt('mid-shots', '').split(',').filter((x) => x !== '').map(Number);
    const midShots = Promise.all(mid.map((t) => new Promise((ok) => setTimeout(ok, t * 1000)).then(() => d.shot(`${name}-${t}s`))));
    const end = Date.now() + route.seconds * 1000 + 1500;
    let lastCounts = 0;
    while (Date.now() < end) {
      await new Promise((ok) => setTimeout(ok, 2000));
      const fr = await d.frame();
      const pr = await fr.evaluate(readProfileSpikes, cursor as never).catch(() => null);
      if (pr !== null) {
        cursor = pr.seq;
        page.push(...(pr.frames.page as unknown as SpanFrame[]));
        sim.push(...(pr.frames.sim as unknown as SpanFrame[]));
        jobs.push(...(pr.frames.jobs as unknown as SpanFrame[]));
      }
      if (Date.now() - lastCounts > 10_000) {
        lastCounts = Date.now();
        const c = await fr.evaluate(countsNow).catch(() => null);
        counts.push({ t: Math.round((Date.now() - t0) / 1000), gpu: c?.['gpu'], instances: c?.['instances'], voxels: c?.['voxels'], draws: c?.['draws'], copyRows: (c?.['copyRows'] as { sets?: number; rows?: number } | null)?.sets ?? null, late: (c?.['copyRows'] as { late?: unknown } | null)?.late ?? null, parts: c?.['parts'] ?? null });
      }
    }
    await midShots;
  };
  let cpu: Record<string, unknown> | null = null;
  if (cdp !== null) {
    const raw = await profiledWindow(cdp, f, 250, during);
    // The window kept for `analyze` (the profile DevTools opens, the frames and the clock's offset).
    if (keep !== null) writeFileSync(`${keep}-${name}.window.json`, JSON.stringify({ profile: raw.profile, frames: raw.frames, offsetUs: raw.offsetUs }));
    const w = mapOf === null ? raw : { ...raw, samples: mappedSamples(raw.profile, mapOf) };
    cpu = walkSplit(w, capMs + 10);
  } else await during();
  const after = await (await d.frame()).evaluate(countsNow).catch(() => null);
  const shadowAfter = await (await d.frame()).evaluate(shadowMapsNow).catch(() => null);
  const programs = (await d.programsAfterReady?.().catch(() => null)) ?? null;
  // The program warmer's reading (held sets' wait to show, groups handed by kind, pinned builds) and the precompile
  // gate's (shadow groups and their ms): an export's page only.
  const warm = await (await d.frame()).evaluate(() => {
    const a = (globalThis as { __tlVoxelPlay?: { adapterDiagnostics(): { warm?: unknown; precompile?: unknown } | null } }).__tlVoxelPlay?.adapterDiagnostics();
    return a === undefined || a === null ? null : { ...(a.warm ?? {}), precompile: a.precompile ?? null };
  }).catch(() => null);
  const causes = causesFrames > 0 ? await (await d.frame()).evaluate(readRefreshCauses).catch(() => null) : null;
  const refreshCauses = causes === null ? null : { frames: causes.frames, counting: causes.counting, passes: summarizeRefreshCauses(causes) };
  return { route: name, settledMs, shot, programsAfterReady: programs, warm, shadowMaps: { before: shadowBefore, after: shadowAfter }, frames: frameReport(page, sim, jobs, capMs), before, after, counts, ...(cpu !== null ? { cpu } : {}), ...(refreshCauses !== null ? { refreshCauses } : {}) };
}

async function measure(): Promise<void> {
  const quality = opt('quality', 'low');
  const capHz = quality === 'low' ? 30 : 60;
  const capMs = 1000 / capHz;
  const list = opt('routes', 'open-turn,open-walk,town-walk,town-turn,town-sweep,town-again').split(',');
  const { routes: r } = JSON.parse(readFileSync(join(CACHE, 'routes.json'), 'utf8')) as { routes: Record<string, Route> };
  const play = argv.includes('--play');
  const tag = opt('tag', new Date().toISOString().slice(0, 16).replace(/[:T]/g, ''));
  const out = opt('out', join(benchDir('perf-hitches'), `${play ? 'play' : 'export'}-${quality}-${tag}.json`));
  // Other browsers on the GPU (production's headless play browser, a playtest): their GPU processes, ours included once it runs.
  const gpuBrowsers = (): { gpuProcesses: number; playtests: number } => {
    const r = spawnSync('ps', ['-eo', 'args'], { encoding: 'utf8' });
    const lines = (r.stdout ?? '').split('\n');
    return { gpuProcesses: lines.filter((l) => l.includes('--type=gpu-process')).length, playtests: lines.filter((l) => /tools\/playtest\.mjs|play-browser/.test(l)).length };
  };
  const host = () => ({ at: new Date().toISOString(), uptimeDays: Number((uptime() / 86400).toFixed(2)), load: loadavg().map((x) => Number(x.toFixed(2))), ...gpuBrowsers() });
  const result: Record<string, unknown> = { bench: 'top-shaped', mode: play ? 'play' : 'export', quality, capHz, pageFlags: opt('page-flags', ''), cpuProfile: argv.includes('--cpu-profile'), start: host() };
  // --headed: a windowed browser (run under an X server, e.g. Xvfb at 60 Hz), whose animation frames follow a display.
  const browser = await launchGpuBrowser({ vsync: true, headed: argv.includes('--headed') });
  let site: { url: string; close(): Promise<void> } | null = null;
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const pg: Page = await context.newPage();
    const errors: string[] = [];
    pg.on('pageerror', (e) => void (errors.length < 50 && errors.push(`pageerror ${(e.stack ?? e.message).slice(0, 700)}`)));
    pg.on('console', (m) => void (m.type() === 'error' && errors.length < 50 && errors.push(`console ${m.location().url.slice(-60)}:${m.location().lineNumber}:${m.location().columnNumber} ${m.text().slice(0, 400)}`)));
    let driver: Driver;
    const t0 = Date.now();
    const shots = opt('shots', '');
    const shot = async (name: string): Promise<string | null> => {
      if (shots === '') return null;
      mkdirSync(shots, { recursive: true });
      const file = join(shots, `${play ? 'play' : 'export'}-${quality}-${name}.png`);
      await pg.screenshot({ path: file });
      return file;
    };
    if (!play) {
      const dir = opt('dir', '');
      if (!existsSync(join(dir, 'manifest.json'))) throw new Error(`no export at "${dir}"`);
      site = await serveStatic(dir);
      const flags = opt('page-flags', '');
      await pg.goto(`${site.url}/?renderer=webgpu&quality=${quality}${flags === '' ? '' : `&${flags}`}`);
      await pg.locator('canvas#game').waitFor({ timeout: 60_000 });
      // An export has no backend to ask: the page's voxel hook reads the scene adapter's own diagnostics.
      const programsAfterReady = (): Promise<unknown> => pg.evaluate(() => (globalThis as { __tlVoxelPlay?: { adapterDiagnostics(): { programsAfterReady?: unknown } | null } }).__tlVoxelPlay?.adapterDiagnostics()?.programsAfterReady ?? null);
      driver = { frame: async () => pg.mainFrame(), debug: (n) => exportDebug(pg, n), shot, programsAfterReady };
    } else {
      const token = readFileSync(join(DATA_ROOT, 'owner-token'), 'utf8').trim();
      const b = benchApi({ origin: ORIGIN, token, project: PROJECT, clientId: 'voxel-bench-top-shaped' });
      await context.addInitScript({ content: `(() => { const u = new URL(location.href); if (u.searchParams.has('play') && !u.searchParams.has('quality')) { u.searchParams.set('quality', ${JSON.stringify(quality)}); history.replaceState(history.state, '', u.href); } })();` });
      await pg.goto(`${ORIGIN}/?project=${PROJECT}&renderer=webgpu#token=${token}`);
      await pg.locator('.tl-statusbar').filter({ hasText: 'connected' }).waitFor({ timeout: 120_000 });
      await pg.addStyleTag({ content: `iframe.tl-app__preview-frame { position: fixed !important; left: 0 !important; top: 0 !important; width: 1280px !important; height: 720px !important; z-index: 2147483647 !important; }` });
      await pg.locator('[data-frame-wanted="0"]').first().waitFor({ timeout: 120_000 }).catch(() => undefined);
      const started = pg.waitForResponse((x) => x.request().method() === 'POST' && x.url().endsWith('/play'), { timeout: 240_000 });
      await pg.getByTitle('Start an isolated play preview').click();
      const json = (await (await started).json()) as { playSessionId?: string };
      const psid = json.playSessionId;
      if (psid === undefined) throw new Error(`no play session: ${JSON.stringify(json).slice(0, 300)}`);
      const frame = async (): Promise<Frame> => {
        for (let i = 0; i < 240; i++) {
          const f = (await (await pg.locator('iframe.tl-app__preview-frame').elementHandle({ timeout: 1000 }).catch(() => null))?.contentFrame()) ?? null;
          if (f !== null) return f;
          await new Promise((ok) => setTimeout(ok, 250));
        }
        throw new Error('no game frame');
      };
      const debug = async (name: string): Promise<void> => {
        for (let i = 0; ; i++) {
          const x = await b.api(`play/${psid}/control`, { command: 'debugCommand', name });
          if (x.status === 200) return;
          if (i > 120) throw new Error(`${name}: ${JSON.stringify(x.json).slice(0, 300)}`);
          await new Promise((ok) => setTimeout(ok, 250));
        }
      };
      const programsAfterReady = async (): Promise<unknown> => {
        const x = await b.api(`play/${psid}/diagnostics`, { sections: ['renderer'] });
        return ((x.json['diagnostics'] as { renderer?: { programsAfterReady?: unknown } } | undefined)?.renderer?.programsAfterReady) ?? null;
      };
      driver = { frame, debug, shot, programsAfterReady };
    }
    const first = await driver.frame();
    result['loadSettleMs'] = await settle(driver.frame, 240_000);
    result['loadMs'] = Date.now() - t0;
    result['renderer'] = await first.evaluate(() => { const c = document.querySelector('canvas'); return c === null ? null : `${c.getAttribute('data-tl-renderer')}/${c.getAttribute('data-tl-renderer-state')}`; }).catch(() => null);
    const cdp = argv.includes('--cpu-profile') ? await context.newCDPSession(pg) : null;
    // An export's bundles are minified: their frames are named through their source maps (Play's carry module comments).
    const maps = new Map<string, SourceMapIndex | null>();
    const exportDir = opt('dir', '');
    const mapOf = play ? null : (url: string): SourceMapIndex | null => {
      const rel = /\/(js\/[\w.-]+\.js)(\?|$)/.exec(url)?.[1];
      if (rel === undefined) return null;
      if (!maps.has(rel)) maps.set(rel, existsSync(join(exportDir, `${rel}.map`)) ? sourceMapIndex(join(exportDir, `${rel}.map`)) : null);
      return maps.get(rel) ?? null;
    };
    const runs: Record<string, unknown>[] = [];
    for (const name of list) {
      const route = r[name];
      if (route === undefined) throw new Error(`no route ${name}`);
      say(`route ${name}`);
      const run = await runRoute(driver, name, route, capMs, cdp, mapOf, cdp === null ? null : out.replace(/\.json$/, ''));
      run['host'] = host();
      runs.push(run);
      const fr = run['frames'] as { intervalsOver: number; pageOwn: { mean: number; framesOver: number }; interval: { max: number } };
      say(`  ${name}: intervals over ${fr.intervalsOver}, worst ${fr.interval.max} ms, page own mean ${fr.pageOwn.mean} ms`);
    }
    result['routes'] = runs;
    result['errors'] = errors.slice(0, 20);
  } catch (e) {
    result['error'] = String(e instanceof Error ? (e.stack ?? e.message) : e).slice(0, 1500);
    console.error(result['error']);
  } finally {
    await browser.close().catch(() => undefined);
    await site?.close();
  }
  result['end'] = host();
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(result, null, 1)}\n`);
  say(`top-shaped: ${out}`);
  process.exit(result['error'] === undefined ? 0 : 1);
}

/** `analyze --window FILE [--dir EXPORT] [--cap 30]`: a kept window split again (the categories changed, or another bound). */
async function analyze(): Promise<void> {
  const file = opt('window', '');
  const dir = opt('dir', '');
  const capMs = 1000 / Number(opt('cap', '30'));
  const w = JSON.parse(readFileSync(file, 'utf8')) as { profile: ProfiledWindow['profile']; frames: number[]; offsetUs: number | null };
  const maps = new Map<string, SourceMapIndex | null>();
  const mapOf = dir === '' ? null : (url: string): SourceMapIndex | null => {
    const rel = /\/(js\/[\w.-]+\.js)(\?|$)/.exec(url)?.[1];
    if (rel === undefined) return null;
    if (!maps.has(rel)) maps.set(rel, existsSync(join(dir, `${rel}.map`)) ? sourceMapIndex(join(dir, `${rel}.map`)) : null);
    return maps.get(rel) ?? null;
  };
  const samples = mapOf === null ? [] : mappedSamples(w.profile, mapOf);
  const split2 = walkSplit({ profile: w.profile, samples, frames: w.frames, offsetUs: w.offsetUs }, capMs + 10);
  process.stdout.write(`${JSON.stringify(split2, null, 1)}\n`);
}

/**
 * `variant --props on|off|noshadow [--crowd on|off]`: the A/B switches, through the commands: the props' group active or
 * not, every set casting the key light's shadow or not; the crowd's characters active or not. Nothing else changes.
 */
async function variant(): Promise<void> {
  const token = readFileSync(join(DATA_ROOT, 'owner-token'), 'utf8').trim();
  const b = benchApi({ origin: ORIGIN, token, project: PROJECT, clientId: 'voxel-bench-top-shaped' });
  const all = entities();
  const props = opt('props', '');
  const group = all.find((e) => e.name === 'Top props');
  if (props !== '' && group !== undefined) {
    const g = group as Entity & { active?: boolean };
    const active = props !== 'off';
    if ((g.active !== false) !== active) await b.command('updateEntity', { entityId: g.id, active });
    const cast = props !== 'noshadow';
    let changed = 0;
    for (const e of all.filter((x) => x.parentId === group.id)) {
      const inst = e.components['instances'] as Record<string, unknown>;
      if ((inst['castShadow'] === true) === cast) continue;
      await b.command('setComponent', { entityId: e.id, component: 'instances', value: { ...inst, castShadow: cast } });
      changed++;
    }
    say(`props ${active ? 'active' : 'inactive'}, casting ${cast} (${changed} sets changed)`);
  }
  // `--static on|off`: every set's object marked static (its sets then cast into the cached static shadow map).
  const stat = opt('static', '');
  if (stat !== '' && group !== undefined) {
    const want = stat === 'on';
    let changed = 0;
    for (const e of all.filter((x) => x.parentId === group.id) as Array<Entity & { static?: boolean }>) {
      if ((e.static === true) === want) continue;
      await b.command('updateEntity', { entityId: e.id, static: want });
      changed++;
    }
    say(`props static ${want} (${changed} sets changed)`);
  }
  const crowd = opt('crowd', '');
  if (crowd !== '') {
    const active = crowd !== 'off';
    let changed = 0;
    for (const e of all.filter((x) => x.name.startsWith('Top character ')) as Array<Entity & { active?: boolean }>) {
      if ((e.active !== false) === active) continue;
      await b.command('updateEntity', { entityId: e.id, active });
      changed++;
    }
    say(`crowd ${active ? 'active' : 'inactive'} (${changed} changed)`);
  }
}

const steps: Record<string, () => Promise<void>> = { compose, export: exportProject, routes: republishRoutes, measure, analyze, variant };
const run = step === undefined ? undefined : steps[step];
if (run === undefined) {
  console.error('usage: run.mjs top-shaped compose|export|measure … (see top-shaped-cli.ts)');
  process.exit(2);
}
await run();
