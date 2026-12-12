/**
 * The `speed` part of the layer-cost bench (layer-costs-cli.ts, helpers in layer-speed.ts): one import makes a large
 * layered world on a real backend, then one biome's slope rule change is timed to the camera's ring, the plant tiles,
 * the far field and the whole world. Prints one JSON report; nothing is asserted.
 *
 * Engine-owned test data for a measurement, not a product feature.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { cpus, loadavg } from 'node:os';
import { join } from 'node:path';

import { FAR_CACHE_MANIFEST } from '@thirdlight/workspace';

import { launchBackend } from '../../tests/support/backend-process';
import { commandEnvelope, newRequestId } from '../../tests/support/commands';
import { benchDir } from './bench-dirs';
import { BENCH_BIOME_COLOURS, ensureDir, FileWatch, finestFarLevel, peakRssMb, regionPlace, scopePeakMb, tilePlace, writeBenchBiomeMap, writeBenchHeightmap } from './layer-speed';
import { testTreeGlb } from './prop-stamp-models';

const TOKEN = 'layer-speed-bench-token-0123456789';
const PROJECT = 'speed';
const WORLD = 'vast';
const LOAM = 9;
const TURF = 6;
const ROCK = 7;
const SAND = 8;
/** A region file and a plant tile are 256 m across; the camera's ring is 4 chunk columns (64 m) each way. */
const REGION_M = 256;
const RING_M = 64;
const METRES_PER_UNIT = 0.01;

type Call = (path: string, body?: unknown, method?: string) => Promise<{ status: number; json: Record<string, unknown> }>;

/** The project route over node:http with no wait of its own (a long command answers when it is done). */
function caller(origin: string): Call {
  const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', origin };
  return (path, body = {}, method = 'POST') =>
    new Promise((ok, fail) => {
      const req = request(`${origin}/api/v1/${path.startsWith('admin/') ? path : `projects/${PROJECT}/${path}`}`, { method, headers }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d: string) => (text += d));
        res.on('end', () => {
          let json: Record<string, unknown> = {};
          try {
            json = JSON.parse(text) as Record<string, unknown>;
          } catch {
            // Not JSON: the status says what happened.
          }
          ok({ status: res.statusCode ?? 0, json });
        });
      });
      req.on('error', fail);
      if (method !== 'GET') req.write(JSON.stringify(body));
      req.end();
    });
}

const sleep = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));
const log = (line: string): void => void process.stderr.write(`[layer-speed] ${new Date().toISOString().slice(11, 19)} ${line}\n`);
const host = (): Record<string, unknown> => ({ load: loadavg().map((l) => +l.toFixed(2)), threads: cpus().length });

export async function layerSpeed(arg: (name: string, fallback: string) => string, flag: (name: string) => boolean, print: (r: Record<string, unknown>) => void): Promise<void> {
  const sizeKm = Number(arg('size-km', '10'));
  const mpp = Number(arg('mpp', '2'));
  const n = Math.round((sizeKm * 1000) / mpp);
  const sideM = n * mpp;
  const dir = benchDir('layer-speed');
  const root = join(dir, 'root');
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'projects'), { recursive: true });
  const facts: Record<string, unknown> = { part: 'speed', sizeKm, sideM, mpp, pixels: n, hostBefore: host() };
  const t0 = performance.now();
  const sec = (t: number): number => +((performance.now() - t) / 1000).toFixed(1);
  // Who held the world's queue, by holder (the backend's queue trace), read into the report at the end.
  const tracePath = join(dir, `queue-trace-${sizeKm}km.json`);
  rmSync(tracePath, { force: true });
  const be = await launchBackend({ dataRoot: root, exportRoot: join(root, 'exports'), token: TOKEN, startTimeoutMs: 600_000, killAfterMs: 60_000, tailLog: true, env: { THIRDLIGHT_QUEUE_TRACE: tracePath } });
  const call = caller(be.origin);
  const revision = async (): Promise<number> => (await call('commands', { op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
  const ok = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await call('commands', commandEnvelope(op, PROJECT, await revision(), args, 'layer-speed'));
    if (r.json['ok'] !== true) throw new Error(`${op}: ${JSON.stringify(r.json).slice(0, 400)}`);
    return r.json;
  };
  const plants = async (): Promise<{ pending: number; finished: number } | null> => ((await call('commands', { op: 'queryProject', projectId: PROJECT, args: {} })).json['followUps'] as { plants?: { pending: number; finished: number } } | undefined)?.plants ?? null;
  const pending = async (): Promise<{ columns: number; regions: number; ring: number }> => {
    const r = await call(`voxels/${WORLD}/layers`, {}, 'GET');
    return (r.json['pending'] as { columns: number; regions: number; ring: number } | undefined) ?? { columns: -1, regions: -1, ring: -1 };
  };
  /** Waits for the plant follow-ups to be idle having finished more than `from` (or nothing started for 20 s). */
  const plantsIdle = async (from: number): Promise<number | null> => {
    const t = performance.now();
    for (;;) {
      const p = await plants();
      if (p === null) return null;
      if (p.pending === 0 && (p.finished > from || performance.now() - t > 20_000)) return p.finished;
      await sleep(1000);
    }
  };
  /** Reads the far route until it answers 200 (a build under way answers 202). */
  const farReady = async (): Promise<number> => {
    for (let i = 0; ; i++) {
      const r = await call(`voxels/${WORLD}/far`, {}, 'GET');
      if (r.status === 200) return i;
      if (r.status !== 202) throw new Error(`far: ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`);
      await sleep(5000);
    }
  };
  const projectDir = join(root, 'projects', PROJECT);
  const worldDir = join(projectDir, 'voxels', WORLD);
  try {
    // The images, generated afresh into the project's maps folder.
    const made = await call('admin/projects', { projectId: PROJECT, name: 'Layer speed' });
    if (made.status !== 200 && made.status !== 201) throw new Error(`project: ${made.status}`);
    const maps = ensureDir(join(projectDir, 'maps'));
    let t = performance.now();
    writeBenchHeightmap(join(maps, 'ground.r16'), n, mpp, METRES_PER_UNIT);
    writeBenchBiomeMap(join(maps, 'biomes.bmp'), n);
    facts['imagesS'] = sec(t);
    for (const [materialId, id] of [['loam', LOAM], ['rock', ROCK], ['sand', SAND]] as const) await ok('setMaterial', { material: { materialId, name: materialId, shader: 'standard', params: {}, textures: {}, voxel: { id, use: 'terrain' } } });
    // Turf grows woods: a rule change that turns turf to rock takes its trees, so the plant tiles follow it.
    const trees = ensureDir(join(projectDir, 'assets', 'trees'));
    writeFileSync(join(trees, 'tree.glb'), testTreeGlb({ kind: 'dense' }));
    await ok('importAssets', { folder: 'assets/trees' });
    const assets = (await call('commands', { op: 'queryAssets', projectId: PROJECT, args: { limit: 50, offset: 0 } })).json['assets'] as Array<{ assetId: string; kind: string }>;
    const treeId = assets.find((a) => a.kind === 'model')!.assetId;
    await ok('setDressing', { dressing: { dressingFormat: 1, dressingId: 'woods', name: 'Woods', species: [{ model: treeId, class: 'large', density: 0.004, spacing: 9, scale: [0.5, 1.5] }] } });
    await ok('setMaterial', { material: { materialId: 'turf', name: 'turf', shader: 'standard', params: {}, textures: {}, voxel: { id: TURF, use: 'terrain', dressing: 'woods' } } });
    const biome = (biomeId: string, fallback: number, rockSlope: number): Record<string, unknown> => ({ biomeFormat: 1, biomeId, name: biomeId, colour: '#808080', depthM: 1, rules: [{ material: ROCK, conditions: { slope: { min: rockSlope } } }], fallback });
    for (const b of [biome('meadow', TURF, 40), biome('highland', LOAM, 35), biome('desert', SAND, 45)]) await ok('setBiome', { biome: b });
    const hex = (c: number): string => `#${c.toString(16).padStart(6, '0')}`;
    const colours = ['meadow', 'highland', 'desert'].map((b, i) => ({ colour: hex(BENCH_BIOME_COLOURS[i]!), biome: b }));

    // One import makes the world.
    log(`create ${sideM} m world (${n} px)`);
    t = performance.now();
    const created = await call('commands', { op: 'createVoxelWorld', projectId: PROJECT, requestId: newRequestId(), args: { world: WORLD, start: { kind: 'layers', heightmap: { image: 'maps/ground.r16', size: [n, n], metresPerPixel: mpp, heights: { metresPerUnit: METRES_PER_UNIT, offset: 0 }, origin: [0, 0], material: LOAM }, biomes: { image: 'maps/biomes.bmp', colours, tolerance: 16 } } } });
    if (created.status !== 200) throw new Error(`createVoxelWorld: ${created.status} ${JSON.stringify(created.json).slice(0, 400)}`);
    facts['createS'] = sec(t);
    facts['biomeMap'] = created.json['biomeMap'];
    await ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Vast', components: { voxelWorld: { world: WORLD } } });
    // The camera in the middle; the world opened compiles the biomes' ground nearest it first.
    const focus: [number, number] = [sideM / 2, sideM / 2];
    t = performance.now();
    await call(`voxels/${WORLD}/layers/focus`, { at: [focus[0] * 2, focus[1] * 2] });
    let p = await pending();
    facts['openQueued'] = p;
    log(`open compile: ${JSON.stringify(p)}`);
    while (p.columns !== 0 || p.regions !== 0) {
      await sleep(2000);
      p = await pending();
    }
    facts['openCompileS'] = sec(t);
    log(`open compile ${facts['openCompileS']} s; plants`);
    t = performance.now();
    facts['openPlantRuns'] = await plantsIdle(0);
    facts['openPlantsS'] = sec(t);
    facts['peakRssAfterOpenMb'] = peakRssMb(be.pid());
    log(`plants ${facts['openPlantsS']} s; far build`);
    t = performance.now();
    facts['farBuildReads'] = await farReady();
    facts['farBuildS'] = sec(t);
    facts['peakRssAfterFarBuildMb'] = peakRssMb(be.pid());
    facts['scopePeakAfterFarBuildMb'] = scopePeakMb();
    log(`far build ${facts['farBuildS']} s, peak ${facts['peakRssAfterFarBuildMb']} MB`);

    // The rule change: meadow's rock from 40° down to 25°, its turf slopes between them turned to rock.
    const farDir = join(projectDir, 'cache', 'voxel-far', WORLD);
    const finest = finestFarLevel(farDir);
    const farFileM = finest === null ? REGION_M : REGION_M * 2 ** finest.level;
    const farManifest = new FileWatch([], join(farDir, FAR_CACHE_MANIFEST));
    const far = finest === null ? null : new FileWatch([{ dir: finest.dir, place: regionPlace(farFileM) }]);
    const tiles = new FileWatch([{ dir: join(worldDir, 'plants'), place: tilePlace(REGION_M) }]);
    const regions = new FileWatch([{ dir: join(worldDir, 'grid-0'), place: regionPlace(REGION_M) }]);
    const f0 = (await plants())?.finished ?? 0;
    log('rule change');
    const tc = performance.now();
    const changed = await call('commands', commandEnvelope('setBiome', PROJECT, await revision(), { biome: biome('meadow', TURF, 25) }, 'layer-speed'));
    if (changed.json['ok'] !== true) throw new Error(`setBiome: ${JSON.stringify(changed.json).slice(0, 400)}`);
    facts['ruleAnswerMs'] = Math.round(performance.now() - tc);
    const series: Array<[number, number, number]> = [];
    let ringS: number | null = null;
    let seen = false;
    let lastPoll = 0;
    for (;;) {
      p = await pending();
      const s = sec(tc);
      if (p.columns > 0) seen = true;
      if (ringS === null && seen && p.ring === 0) ringS = s;
      if (series.length === 0 || s - series[series.length - 1]![0] >= 5) series.push([s, p.columns, p.ring]);
      if (performance.now() - lastPoll >= 1000) {
        lastPoll = performance.now();
        for (const w of [regions, tiles, far, farManifest]) w?.poll();
      }
      if (seen && p.columns === 0 && p.regions === 0) break;
      if (!seen && s > 30) break;
      await sleep(250);
    }
    facts['ringCompiledS'] = ringS;
    facts['compileSettledS'] = sec(tc);
    facts['pendingSeries'] = series;
    log(`compiled ring ${ringS} s, all ${facts['compileSettledS']} s; plants and far`);
    facts['ruleChangeAtS'] = +((tc - t0) / 1000).toFixed(1);
    // The plant runs and the far follow go on after the compile settles; their files watched as they land.
    const followed = (async () => {
      const runs = await plantsIdle(f0);
      return { runs, s: sec(tc) };
    })();
    let plantsDone: { runs: number | null; s: number } | null = null;
    void followed.then((r) => (plantsDone = r));
    while (plantsDone === null) {
      for (const w of [regions, tiles, far, farManifest]) w?.poll();
      await sleep(1000);
    }
    facts['plantsSettledS'] = (plantsDone as { s: number }).s;
    facts['plantRuns'] = (plantsDone as { runs: number | null }).runs;
    // The far route settles what the far follow still gathers and answers once it is built.
    await farReady();
    for (const w of [regions, tiles, far, farManifest]) w?.poll();
    facts['farSettledS'] = sec(tc);
    facts['farManifestWritesS'] = farManifest.changes.map((ms) => +(ms / 1000).toFixed(1));
    facts['regions'] = { ringM: REGION_M, nearCameraS: regions.doneWithin(focus, RING_M, REGION_M), rings: regions.rings(focus, REGION_M) };
    facts['plantTiles'] = { ringM: REGION_M, nearCameraS: tiles.doneWithin(focus, RING_M, REGION_M), rings: tiles.rings(focus, REGION_M) };
    facts['farFinest'] = far === null ? null : { level: finest!.level, fileM: farFileM, nearCameraS: far.doneWithin(focus, RING_M, farFileM), rings: far.rings(focus, farFileM) };
    facts['peakRssMb'] = peakRssMb(be.pid());
    facts['scopePeakMb'] = scopePeakMb();
  } catch (e) {
    facts['failed'] = e instanceof Error ? e.stack ?? e.message : String(e);
  } finally {
    // The trace's clock starts with the backend, a little after this one: `ruleChangeAtS` places the rule change on it.
    await sleep(2500);
    if (existsSync(tracePath)) facts['queueTrace'] = JSON.parse(readFileSync(tracePath, 'utf8')) as unknown;
    rmSync(tracePath, { force: true });
    await be.halt();
    facts['totalS'] = sec(t0);
    facts['hostAfter'] = host();
    writeFileSync(join(dir, `report-${sizeKm}km.json`), JSON.stringify(facts, null, 1));
    if (!flag('keep')) rmSync(root, { recursive: true, force: true });
    print(facts);
  }
}
