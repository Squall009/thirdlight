/**
 * A whole 4 × 4 km island map built and checked the way a game with a large plain voxel world would (TOP's garner),
 * over HTTP against a real backend process (dist/backend/backend.mjs, V8's default heap, as the service runs it):
 *
 * 1. an empty world with its sea set (level 0) in the scene, then one `importHeightmap` of the whole map with its
 *    per-column `materials` image: the command's wall time and answer, then the time until the far cache is current
 *    (built at the import's revision, the sea's mask beside it);
 * 2. the whole-map check as `queryVoxels {columns}` reads at the cap (1024 × 1024 columns, 512 m squares), and 16
 *    reads of one 256 m region tile each (512 × 512 columns);
 * 3. one `importHeightmap` of a single 256 m tile (heights raised 0.5 m, with materials) into the built world, and the
 *    far cache's rebuild after it.
 *
 *   node tools/voxel-bench/run.mjs garner-import [--size N] [--squares N] [--dir DIR] [--port P] [--cpu-prof] [--keep]
 *
 * The images are generated, never a game's file: N × N (default 8,192) raw 16-bit little-endian samples at 0.5 m a
 * pixel, heights in millimetres from −30 m (no-data 0 never written), islands of a few blobs (about 40% land, the map's
 * border sea), sea bed 1–8 m down; the materials image holds ten terrain ids by height and noise. Written once into DIR
 * (default ~/.cache/thirdlight-voxel-bench/fixes9) and kept for the next run; the data root under DIR is made afresh
 * and removed after unless `--keep`. Prints one JSON report; progress lines go to stderr.
 *
 * Engine-owned test data for a measurement, not a product feature.
 */
import { spawn } from 'node:child_process';
import { request } from 'node:http';
import { closeSync, existsSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { commandEnvelope, newRequestId } from '../../tests/support/commands';

const REPO = resolve(import.meta.dirname, '..', '..');
const TOKEN = 'garner-bench-token-0123456789abcdef';
const PROJECT = 'garner';
const WORLD = 'garner';
const MPP = 0.5;
const UNIT_M = 0.001;
const OFFSET_M = -30;
const TILE_PX = 512;
const WATER = 5;
/** The ten terrain ids the materials image holds (TOP's own range 50–91). */
const TERRAIN = [50, 51, 70, 71, 72, 73, 74, 80, 85, 90] as const;

function option(name: string, fallback: string): string {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1]! : fallback;
}

const say = (line: string): void => void process.stderr.write(`[${new Date().toISOString().slice(11, 19)}] ${line}\n`);
const secs = (t: number): number => Math.round((performance.now() - t) / 100) / 10;

/** A seeded generator, so the map is the same each run. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The island field (0 … ~1.5), the map's border faded to sea. */
function field(size: number): Float32Array {
  const r = rng(45);
  const blobs = Array.from({ length: 14 }, () => ({ x: (0.15 + 0.7 * r()) * size, z: (0.15 + 0.7 * r()) * size, rad: (0.05 + 0.08 * r()) * size, a: 0.6 + 0.5 * r() }));
  const f = new Float32Array(size * size);
  const row = new Float32Array(size);
  for (let z = 0; z < size; z++) {
    row.fill(0);
    for (const b of blobs) {
      const dz = z - b.z;
      if (Math.abs(dz) > 3 * b.rad) continue;
      const inv = 1 / (b.rad * b.rad);
      const x0 = Math.max(0, Math.floor(b.x - 3 * b.rad));
      const x1 = Math.min(size, Math.ceil(b.x + 3 * b.rad));
      for (let x = x0; x < x1; x++) {
        const dx = x - b.x;
        row[x]! += b.a * Math.exp(-(dx * dx + dz * dz) * inv);
      }
    }
    const ez = Math.min(z, size - 1 - z) / (0.08 * size);
    for (let x = 0; x < size; x++) {
      const detail = 0.12 * Math.sin(x / 61) * Math.cos(z / 47) + 0.06 * Math.sin((x + 2 * z) / 23) + 0.03 * Math.cos((3 * x - z) / 9);
      const edge = Math.min(1, ez, Math.min(x, size - 1 - x) / (0.08 * size));
      f[z * size + x] = (row[x]! + detail) * edge;
    }
  }
  return f;
}

/** The field's value with `share` of the samples above it. */
function threshold(f: Float32Array, share: number): { t: number; max: number } {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of f) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const bins = new Uint32Array(4096);
  for (const v of f) bins[Math.min(4095, Math.floor(((v - lo) / (hi - lo)) * 4096))]!++;
  let above = 0;
  for (let i = 4095; i >= 0; i--) {
    above += bins[i]!;
    if (above >= share * f.length) return { t: lo + (i / 4096) * (hi - lo), max: hi };
  }
  return { t: lo, max: hi };
}

/** Writes the heights and materials images (raw r16 LE); answers the land share and the ids' pixel counts. */
function writeImages(heightsPath: string, materialsPath: string, size: number): { land: number; ids: Record<string, number> } {
  const f = field(size);
  const { t, max } = threshold(f, 0.4);
  const fh = openSync(heightsPath, 'w');
  const fm = openSync(materialsPath, 'w');
  const hrow = Buffer.alloc(size * 2);
  const mrow = Buffer.alloc(size * 2);
  const ids: Record<string, number> = {};
  let land = 0;
  try {
    for (let z = 0; z < size; z++) {
      for (let x = 0; x < size; x++) {
        const v = f[z * size + x]!;
        const h = v >= t ? 0.3 + (33 * (v - t)) / (max - t) : -1 - 7 * Math.min(1, (t - v) / (0.25 * t));
        if (h > 0) land++;
        const grass = 0.5 + 0.3 * Math.sin(x / 173) * Math.cos(z / 131) + 0.2 * Math.sin((x + z) / 57);
        const id = h < 0 ? 50 : h < 1.5 ? 51 : h < 3 ? 85 : h > 25 ? 80 : h > 18 ? 90 : TERRAIN[2 + Math.min(4, Math.max(0, Math.floor(grass * 5)))]!;
        ids[id] = (ids[id] ?? 0) + 1;
        hrow.writeUInt16LE(Math.max(1, Math.min(65535, Math.round((h - OFFSET_M) / UNIT_M))), x * 2);
        mrow.writeUInt16LE(id, x * 2);
      }
      writeSync(fh, hrow);
      writeSync(fm, mrow);
    }
  } finally {
    closeSync(fh);
    closeSync(fm);
  }
  return { land: Math.round((land / (size * size)) * 1000) / 1000, ids };
}

/** A tile's window of a raw r16 image (`size` wide), raised by `addUnits` (heights) or copied (materials). */
function cutTile(src: string, dst: string, size: number, tx: number, tz: number, addUnits: number): void {
  const all = readFileSync(src);
  const out = Buffer.alloc(TILE_PX * TILE_PX * 2);
  for (let j = 0; j < TILE_PX; j++) {
    for (let i = 0; i < TILE_PX; i++) {
      const v = all.readUInt16LE(((tz * TILE_PX + j) * size + tx * TILE_PX + i) * 2);
      out.writeUInt16LE(Math.min(65535, v + addUnits), (j * TILE_PX + i) * 2);
    }
  }
  writeFileSync(dst, out);
}

/** The land share of each 512 px tile (heights above 0). */
function tileLand(heightsPath: string, size: number): Array<{ tx: number; tz: number; land: number }> {
  const all = readFileSync(heightsPath);
  const n = size / TILE_PX;
  const zero = Math.round(-OFFSET_M / UNIT_M);
  const out: Array<{ tx: number; tz: number; land: number }> = [];
  for (let tz = 0; tz < n; tz++) {
    for (let tx = 0; tx < n; tx++) {
      let c = 0;
      for (let j = 0; j < TILE_PX; j += 4) for (let i = 0; i < TILE_PX; i += 4) if (all.readUInt16LE(((tz * TILE_PX + j) * size + tx * TILE_PX + i) * 2) > zero) c++;
      out.push({ tx, tz, land: c / ((TILE_PX / 4) * (TILE_PX / 4)) });
    }
  }
  return out;
}

function duBytes(dir: string): { files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  if (!existsSync(dir)) return { files, bytes };
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      const s = duBytes(p);
      files += s.files;
      bytes += s.bytes;
    } else {
      files++;
      bytes += statSync(p).size;
    }
  }
  return { files, bytes };
}

const mb = (b: number): number => Math.round((b / 1048576) * 10) / 10;

async function main(): Promise<void> {
  const size = Number(option('--size', '8192'));
  const dir = resolve(option('--dir', join(homedir(), '.cache', 'thirdlight-voxel-bench', 'fixes9')));
  const port = Number(option('--port', '8597'));
  mkdirSync(dir, { recursive: true });
  const heightsPath = join(dir, `heights-${size}.r16`);
  const materialsPath = join(dir, `materials-${size}.r16`);
  const report: Record<string, unknown> = { size, metresPerPixel: MPP, mapM: size * MPP };
  if (!existsSync(heightsPath) || !existsSync(materialsPath)) {
    const t = performance.now();
    report['images'] = { ...writeImages(heightsPath, materialsPath, size), s: secs(t) };
    say(`images written ${JSON.stringify(report['images'])}`);
  }
  const tiles = tileLand(heightsPath, size);
  const landTiles = tiles.filter((x) => x.land > 0).length;
  report['tiles'] = { total: tiles.length, withLand: landTiles, mostlyLand: tiles.filter((x) => x.land > 0.5).length };

  const dataRoot = join(dir, 'data');
  rmSync(dataRoot, { recursive: true, force: true });
  mkdirSync(join(dataRoot, 'projects'), { recursive: true });
  const origin = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    NODE_OPTIONS: '',
    THIRDLIGHT_DATA_ROOT: dataRoot,
    THIRDLIGHT_AUTHORING_ORIGIN: origin,
    THIRDLIGHT_PREVIEW_ORIGIN: `http://127.0.0.1:${port + 1}`,
    THIRDLIGHT_AUTHORING_BIND: `127.0.0.1:${port}`,
    THIRDLIGHT_PREVIEW_BIND: `127.0.0.1:${port + 1}`,
    THIRDLIGHT_AUTHORING_ORIGINS: origin,
    THIRDLIGHT_EDITOR_DIR: join(REPO, 'dist', 'editor'),
    THIRDLIGHT_PREVIEW_DIR: join(REPO, 'dist', 'preview'),
    THIRDLIGHT_OWNER_TOKEN: TOKEN,
    THIRDLIGHT_EXPORT_ROOT: join(dataRoot, 'exports'),
    THIRDLIGHT_ENGINE_ROOT: REPO,
    THIRDLIGHT_HEADLESS: 'off',
    THIRDLIGHT_FILE_WATCH: 'off',
  };
  const prof = process.argv.includes('--cpu-prof') ? ['--cpu-prof', `--cpu-prof-dir=${join(dir, 'prof')}`] : [];
  const child = spawn(process.execPath, [...prof, join(REPO, 'dist', 'backend', 'backend.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let ended: string | null = null;
  const said: string[] = [];
  let listening!: () => void;
  const ready = new Promise<void>((ok) => (listening = ok));
  const lines = (chunk: Buffer): void => {
    for (const line of chunk.toString().split('\n')) {
      if (line.includes('listening')) listening();
      if (line.trim() !== '') said.push(line.trim().slice(0, 300));
      if (said.length > 20) said.shift();
    }
  };
  child.stdout.on('data', lines);
  child.stderr.on('data', lines);
  child.on('exit', (code, signal) => (ended = `code ${code} signal ${signal}`));
  // Peak resident memory per step: VmHWM, reset between steps through clear_refs.
  const status = (): { rssMb: number; hwmMb: number } => {
    try {
      const s = readFileSync(`/proc/${child.pid}/status`, 'utf8');
      return { rssMb: Math.round(Number(/VmRSS:\s+(\d+)/.exec(s)?.[1] ?? 0) / 1024), hwmMb: Math.round(Number(/VmHWM:\s+(\d+)/.exec(s)?.[1] ?? 0) / 1024) };
    } catch {
      return { rssMb: 0, hwmMb: 0 };
    }
  };
  let peakAll = 0;
  const step = (): { peakRssMb: number } => {
    const p = status().hwmMb;
    peakAll = Math.max(peakAll, p);
    try {
      writeFileSync(`/proc/${child.pid}/clear_refs`, '5');
    } catch {
      // The backend is gone.
    }
    return { peakRssMb: p };
  };
  const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
  // node:http, not fetch: fetch gives up on an answer that takes over five minutes, and a whole-map import may.
  const call = (method: string, path: string, body?: unknown): Promise<{ status: number; bytes: number; json: Record<string, unknown> }> =>
    new Promise((done, failed) => {
      const req = request(`${origin}${path}`, { method, headers }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(parts);
          try {
            done({ status: res.statusCode ?? 0, bytes: buf.length, json: JSON.parse(buf.toString()) as Record<string, unknown> });
          } catch {
            done({ status: res.statusCode ?? 0, bytes: buf.length, json: {} });
          }
        });
      });
      req.on('error', failed);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  const commands = `/api/v1/projects/${PROJECT}/commands`;
  const revision = async (): Promise<number> => (await call('POST', commands, { op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
  const worldRevision = async (): Promise<number> => ((await call('GET', `/api/v1/projects/${PROJECT}/voxels/${WORLD}`)).json['manifest'] as { revision: number }).revision;
  const cmd = async (op: string, args: Record<string, unknown>) => call('POST', commands, commandEnvelope(op, PROJECT, await revision(), args, null));
  const voxelOp = (op: string, args: Record<string, unknown>) => call('POST', commands, { op, projectId: PROJECT, requestId: newRequestId(), origin: { kind: 'mcp', clientId: 'bench' }, args });
  const must = (what: string, r: { status: number; json: Record<string, unknown> }): void => {
    if (r.status !== 200 && r.status !== 201) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.json).slice(0, 400)}`);
  };
  const farDir = join(dataRoot, 'projects', PROJECT, 'cache', 'voxel-far', WORLD);
  const worldDir = join(dataRoot, 'projects', PROJECT, 'voxels', WORLD);
  /** Until the far route answers the cache built at `rev` or later, the sea's mask beside it. */
  const farCurrent = async (rev: number, sea: boolean): Promise<{ s: number; polls: number; sea: unknown; revision: unknown }> => {
    const t = performance.now();
    let polls = 0;
    let last = '';
    for (; ended === null && performance.now() - t < 3_600_000; polls++) {
      const r = await call('GET', `/api/v1/projects/${PROJECT}/voxels/${WORLD}/far`);
      const m = (r.json['manifest'] as { revision?: number } | undefined)?.revision;
      if (r.status === 200 && r.json['ok'] === true && typeof m === 'number' && m >= rev && (!sea || ((r.json['files'] ?? []) as Array<{ name: string }>).some((f) => f.name === 'sea.bin'))) return { s: secs(t), polls, sea: r.json['sea'], revision: m };
      last = `${r.status} ${JSON.stringify(r.json).slice(0, 200)}`;
      if (polls % 60 === 0) say(`far: ${last}`);
      await new Promise((ok) => setTimeout(ok, 500));
    }
    throw new Error(`the far cache was not current (${ended ?? 'an hour'}): ${last}`);
  };
  try {
    await Promise.race([ready, new Promise((_, no) => setTimeout(() => no(new Error('the backend did not start')), 60_000))]);
    must('project', await call('POST', '/api/v1/admin/projects', { projectId: PROJECT, name: 'Garner bench' }));
    for (const id of TERRAIN) must(`material ${id}`, await cmd('setMaterial', { material: { materialId: `ground-${id}`, name: `ground ${id}`, shader: 'standard', params: {}, textures: {}, voxel: { id, use: 'terrain' } } }));
    must('water', await cmd('setMaterial', { material: { materialId: 'water', name: 'Water', shader: 'standard', params: { color: '#2a5fc0' }, textures: {}, voxel: { id: WATER, use: 'liquid' } } }));
    must('world', await voxelOp('createVoxelWorld', { world: WORLD, start: { kind: 'empty' } }));
    must('entity', await cmd('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Garner', components: { voxelWorld: { world: WORLD, sea: { level: 0, material: WATER } } } }));
    await farCurrent(0, false);
    mkdirSync(join(dataRoot, 'projects', PROJECT, 'maps'), { recursive: true });
    linkSync(heightsPath, join(dataRoot, 'projects', PROJECT, 'maps', 'heights.r16'));
    linkSync(materialsPath, join(dataRoot, 'projects', PROJECT, 'maps', 'materials.r16'));
    step();
    say('whole-map import');
    const load0 = readFileSync('/proc/loadavg', 'utf8').trim();
    const t0 = performance.now();
    const imported = await voxelOp('importHeightmap', {
      world: WORLD, image: 'maps/heights.r16', size: [size, size], metresPerPixel: MPP, heights: { metresPerUnit: UNIT_M, offset: OFFSET_M },
      origin: [0, 0], noData: 0, material: TERRAIN[0], materials: { image: 'maps/materials.r16' },
    });
    const importS = secs(t0);
    must('import', imported);
    const rev = await worldRevision();
    report['import'] = { status: imported.status, s: importS, answerBytes: imported.bytes, ms: imported.json['ms'] ?? null, heightmap: imported.json['heightmap'] ?? null, materials: imported.json['materials'] ?? null, files: (imported.json['files'] as unknown[] | undefined)?.length ?? null, revision: rev, loadBefore: load0, ...step() };
    say(`import ${importS} s; far build`);
    const far = await farCurrent(rev, true);
    report['far'] = { ...far, ...step(), loadAfter: readFileSync('/proc/loadavg', 'utf8').trim() };
    const store = duBytes(join(worldDir, 'grid-0'));
    const cache = duBytes(farDir);
    report['store'] = { regionFiles: store.files, storeMb: mb(store.bytes), worldDirMb: mb(duBytes(worldDir).bytes), farCacheFiles: cache.files, farCacheMb: mb(cache.bytes), seaMaskBytes: existsSync(join(farDir, 'sea.bin')) ? statSync(join(farDir, 'sea.bin')).size : null };
    say(`far ${far.s} s; store ${JSON.stringify(report['store'])}`);

    // The whole-map check: 1024 × 1024 columns a call at a cell a column (the cap), then 256 m tiles.
    const columnsRead = async (x0: number, z0: number, n: number) => {
      const t = performance.now();
      const r = await call('POST', commands, { op: 'queryVoxels', projectId: PROJECT, args: { world: WORLD, columns: { min: [x0 + 0.25, z0 + 0.25], max: [x0 + 0.25 + (n - 1) * 0.5, z0 + 0.25 + (n - 1) * 0.5], step: 0.5 } } });
      const s = secs(t);
      must(`columns ${x0},${z0}`, r);
      const c = r.json['columns'] as { nx?: number; nz?: number } | undefined;
      return { s, bytes: r.bytes, nx: c?.nx, damaged: r.json['damaged'] ?? (r.json['columns'] as Record<string, unknown> | undefined)?.['damaged'], rssMb: status().rssMb };
    };
    const squares: Array<Awaited<ReturnType<typeof columnsRead>>> = [];
    const tq = performance.now();
    // `--squares N`: every (64 / N)th square only, the whole check extrapolated from them.
    const all: Array<[number, number]> = [];
    for (let z = 0; z < size * MPP; z += 512) for (let x = 0; x < size * MPP; x += 512) all.push([x, z]);
    const every = Math.max(1, Math.round(all.length / Number(option('--squares', String(all.length)))));
    for (let i = 0; i < all.length; i += every) squares.push(await columnsRead(all[i]![0], all[i]![1], 1024));
    const wholeS = secs(tq);
    const sum = (a: number[]): number => a.reduce((p, v) => p + v, 0);
    const per = squares.map((q) => q.s).sort((a, b) => a - b);
    report['check'] = { squaresInMap: all.length, extrapolatedS: Math.round((wholeS / squares.length) * all.length), calls: squares.length, columns: squares.length * 1024 * 1024, s: wholeS, perCall: { min: per[0], median: per[per.length >> 1], max: per[per.length - 1] }, bytesPerCall: Math.round(sum(squares.map((q) => q.bytes)) / squares.length), bytes: sum(squares.map((q) => q.bytes)), damaged: sum(squares.map((q) => Number(q.damaged ?? 0))), nx: squares[0]?.nx, rssMaxMb: Math.max(...squares.map((q) => q.rssMb)), ...step() };
    say(`check ${wholeS} s`);
    const land = tiles.filter((x) => x.land > 0).sort((a, b) => b.land - a.land);
    const pick = land.filter((_, i) => i % Math.max(1, Math.floor(land.length / 16)) === 0).slice(0, 16);
    const tileReads: Array<Awaited<ReturnType<typeof columnsRead>>> = [];
    const tt = performance.now();
    for (const t of pick) tileReads.push(await columnsRead(t.tx * 256, t.tz * 256, 512));
    const tilesS = secs(tt);
    const tper = tileReads.map((q) => q.s).sort((a, b) => a - b);
    report['tileCheck'] = { calls: tileReads.length, s: tilesS, perCall: { min: tper[0], median: tper[tper.length >> 1], max: tper[tper.length - 1] }, bytesPerCall: Math.round(sum(tileReads.map((q) => q.bytes)) / tileReads.length), extrapolatedTo158S: Math.round((tilesS / tileReads.length) * 158), rssMaxMb: Math.max(...tileReads.map((q) => q.rssMb)), ...step() };
    say(`tile check ${tilesS} s`);

    // One tile imported again, raised 0.5 m, with its materials.
    const best = land[0]!;
    cutTile(heightsPath, join(dataRoot, 'projects', PROJECT, 'maps', 'tile.r16'), size, best.tx, best.tz, Math.round(0.5 / UNIT_M));
    cutTile(materialsPath, join(dataRoot, 'projects', PROJECT, 'maps', 'tile-materials.r16'), size, best.tx, best.tz, 0);
    const t3 = performance.now();
    const one = await voxelOp('importHeightmap', {
      world: WORLD, image: 'maps/tile.r16', size: [TILE_PX, TILE_PX], metresPerPixel: MPP, heights: { metresPerUnit: UNIT_M, offset: OFFSET_M },
      origin: [best.tx * 256, best.tz * 256], noData: 0, material: TERRAIN[0], materials: { image: 'maps/tile-materials.r16' },
    });
    const oneS = secs(t3);
    must('tile import', one);
    const rev2 = await worldRevision();
    const far2 = await farCurrent(rev2, true);
    report['tileImport'] = { tile: [best.tx, best.tz], land: best.land, s: oneS, ms: one.json['ms'] ?? null, answerBytes: one.bytes, farS: far2.s, ...step() };
    say(`tile import ${oneS} s, far ${far2.s} s`);
  } catch (e) {
    report['error'] = e instanceof Error ? e.message : String(e);
  } finally {
    report['peakRssMb'] = Math.max(peakAll, status().hwmMb);
    if (ended === null) {
      const done = new Promise((ok) => child.on('exit', ok));
      child.kill('SIGTERM');
      await done;
    }
    report['backend'] = { ended, ...(report['error'] !== undefined ? { said } : {}) };
    if (!process.argv.includes('--keep')) rmSync(dataRoot, { recursive: true, force: true });
  }
  process.stdout.write(`${JSON.stringify(report, null, 1)}\n`);
}

await main();
