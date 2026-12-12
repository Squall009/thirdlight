/**
 * The in-process parts of the layer-stack cost bench (layer-costs-cli.ts): what one chunk column of a layer fold
 * costs with no cache, what one staged write of a compiled batch costs, what the page's derive of that batch costs,
 * and what a region of the world weighs on disk. No layer evaluator exists yet: the fold is timed as the steps the
 * plan's evaluator is made of (reading the composite below a column and its ring from region files, finding the
 * top surface, writing a 2D layer's cells down a column, the scatter's per-point fields and rule shares, the border
 * blend's noise and smoothing, encoding the compiled chunks), each run on the world's real chunks. Engine-owned
 * test data for a measurement; nothing here is asserted.
 */
import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { hexToBytes, latticeHash, valueNoise01 } from '@thirdlight/shared';
import {
  chunkGrid,
  chunkOfKey,
  dependentChunks,
  deriveFromStore,
  dressingRule,
  dressingShare,
  fillShapeAt,
  isFillRole,
  jobRadius,
  SURFACE_NO_ROW,
  surfaceFields,
  surfaceFieldsCells,
  surfaceFieldsInputOf,
  surfaceFieldsOf,
  surfaceFieldsPad,
  surfacePointOut,
  surfaceTable,
  surfaceTop,
  valueMaterial,
  valueRole,
  valueOf,
  valueShape,
  valueWetness,
  WORLD_RULES,
  type ChunkCoord,
  type DressingRule,
} from '@thirdlight/voxel';
import { gridFolder, readVoxelWorldManifest, rebuildFarCache, RegionWorld, zstdCompress, zstdDecompress } from '@thirdlight/workspace';

const NS = (t0: bigint): number => Number(process.hrtime.bigint() - t0) / 1000;
const now = (): bigint => process.hrtime.bigint();

/** A world folder opened on demand, as the backend serves it, with the parts this bench needs. */
export interface BenchWorld {
  readonly dir: string;
  readonly rw: RegionWorld;
  readonly edge: number;
  /** The chunk rows the world's region files can hold (from the listed names' y bands). */
  readonly cyLo: number;
  readonly cyHi: number;
  /** Region side in chunks. */
  readonly regionChunks: number;
  readonly scanMs: number;
  readonly listed: readonly string[];
}

/** Opens a world folder's world grid as the backend does (every listed file hashed, chunks loaded when asked). */
export function openBenchWorld(dir: string): BenchWorld {
  const m = readVoxelWorldManifest(dir);
  const grid = chunkGrid(m.edge);
  const t0 = now();
  const rw = RegionWorld.scan(join(dir, gridFolder(0)), { grid, worldId: hexToBytes(m.worldId), layout: m.layout, footprint: m.footprint, gridId: 0 }, m.regions);
  const scanMs = NS(t0) / 1000;
  const regionChunks = m.footprint / m.edge;
  let yLo = Infinity;
  let yHi = -Infinity;
  for (const n of m.regions) {
    const y = Number(n.split('.')[2]);
    yLo = Math.min(yLo, y);
    yHi = Math.max(yHi, y);
  }
  // A flat layout's single file spans every row: rows from the files' own index are read after loading instead.
  const stacked = m.layout === 'stacked';
  return { dir, rw, edge: m.edge, cyLo: stacked ? yLo * regionChunks : -64, cyHi: stacked ? (yHi + 1) * regionChunks - 1 : 256, regionChunks, scanMs, listed: m.regions };
}

/** The region column (x, z in regions) whose files weigh most: where the world holds the most detail. */
export function heaviestRegion(w: BenchWorld): [number, number] {
  const by = new Map<string, number>();
  for (const n of w.listed) {
    const p = n.split('.');
    const key = `${p[1]},${p[3]}`;
    by.set(key, (by.get(key) ?? 0) + statSync(join(w.dir, gridFolder(0), n)).size);
  }
  const best = [...by].sort((a, b) => b[1] - a[1])[0]![0];
  return best.split(',').map(Number) as [number, number];
}

/** Bytes a region column takes on disk (its stacked files summed): what a cache below a layer holds per region. */
export function regionBytes(w: BenchWorld): { regions: number; files: number; totalMB: number; meanKB: number; medianKB: number; maxKB: number; manifestBytes: number; manifestNames: number } {
  const by = new Map<string, number>();
  let total = 0;
  for (const n of w.listed) {
    const p = n.split('.');
    const size = statSync(join(w.dir, gridFolder(0), n)).size;
    total += size;
    by.set(`${p[1]},${p[3]}`, (by.get(`${p[1]},${p[3]}`) ?? 0) + size);
  }
  const sizes = [...by.values()].sort((a, b) => a - b);
  return {
    regions: sizes.length,
    files: w.listed.length,
    totalMB: +(total / 1e6).toFixed(1),
    meanKB: +(total / sizes.length / 1e3).toFixed(1),
    medianKB: +(sizes[sizes.length >> 1]! / 1e3).toFixed(1),
    maxKB: +(sizes[sizes.length - 1]! / 1e3).toFixed(1),
    manifestBytes: statSync(join(w.dir, 'world.json')).size,
    manifestNames: w.listed.length,
  };
}

/** The chunk columns of a square block of `n` columns (rounded to a square) whose corner is (cx0, cz0). */
export function block(cx0: number, cz0: number, n: number): Array<[number, number]> {
  const side = Math.max(1, Math.round(Math.sqrt(n)));
  const out: Array<[number, number]> = [];
  for (let i = 0; i < side; i++) for (let j = 0; j < side; j++) out.push([cx0 + i, cz0 + j]);
  return out;
}

/** Loads the files holding columns and the ring round them; the wall clock of the loads. */
async function ensureColumns(w: BenchWorld, cols: ReadonlyArray<readonly [number, number]>): Promise<number> {
  const want: ChunkCoord[] = [];
  const seen = new Set<string>();
  for (const [cx, cz] of cols) for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    const k = `${cx + dx},${cz + dz}`;
    if (seen.has(k)) continue;
    seen.add(k);
    // One chunk a region band is enough to name its file.
    for (let cy = w.cyLo; cy <= w.cyHi; cy += w.regionChunks) want.push({ cx: cx + dx, cy, cz: cz + dz });
  }
  const t0 = now();
  await w.rw.ensure(want);
  return NS(t0) / 1000;
}

/**
 * The rows a column's surface work reads: from the lowest chunk of the column or its ring that is not one value
 * (or one under the highest when all are) to the highest chunk holding anything. The ground under it is uniform
 * and no 2D layer reaches it.
 */
function surfaceBand(w: BenchWorld, cx: number, cz: number): [number, number] | null {
  const s = w.rw.store;
  let lo = Infinity;
  let hi = -Infinity;
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let cy = w.cyLo; cy <= w.cyHi; cy++) {
    const f = s.chunkForm(cx + dx, cy, cz + dz);
    if (f === 'absent') continue;
    hi = Math.max(hi, cy);
    if (f === 'stored') lo = Math.min(lo, cy);
  }
  if (hi === -Infinity) return null;
  return [Math.min(lo === Infinity ? hi : lo, hi) - 1, hi];
}

/** Per-column microseconds of each fold step (one row per column measured). */
export interface FoldRow {
  cells: number;
  table: number;
  height: number;
  paint: number;
  sculpt: number;
  heightmap: number;
  point: number;
  shares: number;
  blend: number;
  block: number;
  encode: number;
  chunks: number;
  rows: number;
}

/** Three biome rules of the kinds the demo's notes ask for: rock on steep ground, snow up high, a noise patch. */
function biomeRules(): DressingRule[] {
  return [dressingRule({ slope: { min: 40, fade: 5 } }), dressingRule({ height: { min: 120, fade: 10 } }), dressingRule({ noise: { scale: 6, seed: 7, min: 0.55, fade: 0.1 } })];
}

/**
 * One chunk column's fold steps, timed on the world's own chunks. The writes go into a copy of the column's cells
 * (nothing is stored); each step's result is folded into a checksum so no step is optimised away.
 */
function foldColumn(w: BenchWorld, cx: number, cz: number, rules: readonly DressingRule[], sink: { v: number }): FoldRow | null {
  const band = surfaceBand(w, cx, cz);
  if (band === null) return null;
  const e = w.edge;
  const s = w.rw.store;
  const row: FoldRow = { cells: 0, table: 0, height: 0, paint: 0, sculpt: 0, heightmap: 0, point: 0, shares: 0, blend: 0, block: 0, encode: 0, chunks: band[1] - band[0] + 1, rows: (band[1] - band[0] + 1) * e };
  // The composite below over the column and its ring (the distance conditions' 8 m).
  let t = now();
  const { input } = surfaceFieldsInputOf(s, cx, cz, band[0], band[1]);
  const cells = surfaceFieldsCells(input, zstdDecompress);
  row.cells = NS(t);
  t = now();
  const table = surfaceTable(cells);
  row.table = NS(t);
  const pad = surfaceFieldsPad(0);
  const { sy, sz, values } = cells;
  const out = values.slice();
  // Height: each column's top moved up by a metre (two cells), filled with the top cell's value, the top cell's shape from the fill level.
  t = now();
  for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) {
    const top = surfaceTop(table, x + pad, z + pad);
    if (top === SURFACE_NO_ROW) continue;
    const c = (x + pad) * sz + (z + pad);
    const v = values[c * sy + top]!;
    const level = top + 2.5;
    for (let y = top; y < Math.min(sy, top + 4); y++) {
      const shape = fillShapeAt(level, y);
      out[c * sy + y] = shape === 0 ? 0 : valueOf({ material: valueMaterial(v), role: valueRole(v), shape, wetness: valueWetness(v) });
    }
  }
  row.height = NS(t);
  // Paint: the top's fill-role cells down 2 m take a material where the layer's weight beats the column's hash.
  t = now();
  for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) {
    const top = surfaceTop(table, x + pad, z + pad);
    if (top === SURFACE_NO_ROW) continue;
    if ((latticeHash(cx * e + x, cz * e + z, 0x5eed) & 255) > 160) continue;
    const c = (x + pad) * sz + (z + pad);
    for (let y = top; y >= Math.max(0, top - 3); y--) {
      const v = out[c * sy + y]!;
      if (v === 0 || !isFillRole(valueRole(v))) break;
      out[c * sy + y] = valueOf({ material: 9, role: valueRole(v), shape: valueShape(v), wetness: valueWetness(v) });
    }
  }
  row.paint = NS(t);
  // Sculpt: the column's cells folded with a written store and a dug store (both read in full: a dense layer, the upper bound).
  t = now();
  {
    const col = new Uint32Array(e * e * row.rows);
    for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) {
      const c = (x + pad) * sz + (z + pad);
      const base = (x * e + z) * row.rows;
      for (let y = 0; y < row.rows; y++) {
        const below = values[c * sy + y]!;
        const written = out[c * sy + y]!;
        const dug = (latticeHash(x, y, z) & 1023) === 0;
        col[base + y] = dug ? 0 : written !== 0 ? written : below;
      }
    }
    sink.v ^= col[(e * e * row.rows) >> 1]!;
  }
  row.sculpt = NS(t);
  const fillRoleId = valueRole(values[(pad * sz + pad) * sy]!) || 1;
  // Heightmap: every column written from the band's bottom to a height, the surface cell's shape from the fill level.
  t = now();
  {
    const col = new Uint32Array(e * e * row.rows);
    for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) {
      const h = (row.rows * 0.5 + 6 * Math.sin((cx * e + x) / 37) * Math.cos((cz * e + z) / 29));
      const base = (x * e + z) * row.rows;
      const top = Math.min(row.rows, Math.ceil(h));
      for (let y = 0; y < top; y++) {
        const shape = fillShapeAt(h, y);
        col[base + y] = valueOf({ material: 6, role: fillRoleId, shape, wetness: 0 });
      }
    }
    sink.v ^= col[(e * e * row.rows) >> 2]!;
  }
  row.heightmap = NS(t);
  // Biome: the per-point fields at each column's top (with the distances), then the first rule whose share beats the
  // column's hash. Timed twice: the fields alone, then the fields with the rules (the rules' share is the difference).
  const p = surfacePointOut();
  const tops = new Int32Array(e * e);
  t = now();
  for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) {
    const top = surfaceTop(table, x + pad, z + pad);
    tops[x * e + z] = top;
    if (top !== SURFACE_NO_ROW) surfaceFieldsOf(table, x + pad, z + pad, top, true, p);
    sink.v ^= p.material;
  }
  row.point = NS(t);
  let shares = 0;
  t = now();
  for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) {
    const top = tops[x * e + z]!;
    if (top === SURFACE_NO_ROW) continue;
    surfaceFieldsOf(table, x + pad, z + pad, top, true, p);
    const wx = (cx * e + x) * 0.5;
    const wz = (cz * e + z) * 0.5;
    for (const r of rules) {
      if (dressingShare(r, p, wx, wz) * 255 > (latticeHash(cx * e + x, cz * e + z, 0xb10e) & 255)) {
        shares++;
        break;
      }
    }
  }
  row.shares = Math.max(0, NS(t) - row.point);
  // Border blend: a 1 m biome grid over the column and its 12 m reach smoothed by a separable box (radius 12 cells),
  // then value noise of a 3 m scale against the smoothed distance.
  t = now();
  {
    const r = 12;
    const side = e / 2 + 2 * r;
    const grid = new Float32Array(side * side);
    for (let i = 0; i < side; i++) for (let j = 0; j < side; j++) grid[i * side + j] = (latticeHash((cx * e) / 2 + i, (cz * e) / 2 + j, 3) & 1) === 0 ? -1 : 1;
    const tmp = new Float32Array(side * side);
    for (let i = 0; i < side; i++) for (let j = r; j < side - r; j++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += grid[i * side + j + k]!;
      tmp[i * side + j] = sum / (2 * r + 1);
    }
    let any = 0;
    for (let i = r; i < side - r; i++) for (let j = r; j < side - r; j++) {
      let sum = 0;
      for (let k = -r; k <= r; k++) sum += tmp[(i + k) * side + j]!;
      const d = sum / (2 * r + 1);
      if (d > valueNoise01((cx * e) / 2 + i, (cz * e) / 2 + j, 11) * 2 - 1) any++;
    }
    sink.v ^= any;
  }
  row.blend = NS(t);
  // The block form of the same fields (the alternative to the per-point form for a whole column).
  t = now();
  const f = surfaceFields(cells, { x: pad, z: pad, w: e, d: e }, table);
  row.block = NS(t);
  sink.v ^= f.row[0]! ^ shares;
  // The compiled column's chunks encoded as a region file stores them (codec, then zstd).
  t = now();
  for (let cy = band[0]; cy <= band[1]; cy++) {
    if (s.chunkForm(cx, cy, cz) !== 'stored') continue;
    const codec = s.encodeChunk(cx, cy, cz);
    if (codec !== null) sink.v ^= zstdCompress(codec).length;
  }
  row.encode = NS(t);
  return row;
}

function stats(xs: readonly number[]): { median: number; p90: number; mean: number } {
  const s = [...xs].sort((a, b) => a - b);
  const pick = (q: number): number => +(s[Math.min(s.length - 1, Math.floor(q * s.length))]! / 1000).toFixed(3);
  return { median: pick(0.5), p90: pick(0.9), mean: +(xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length) / 1000).toFixed(3) };
}

/** The fold steps over a block of columns: ms per column by step (median, p90, mean), and the kinds' sums. */
export async function measureFold(w: BenchWorld, at: readonly [number, number], columns: number): Promise<Record<string, unknown>> {
  const cols = block(at[0], at[1], columns);
  const loads0 = w.rw.counters.loads;
  const loadMs = await ensureColumns(w, cols);
  const filesLoaded = w.rw.counters.loads - loads0;
  const rules = biomeRules();
  const sink = { v: 0 };
  // One column first: the first call of each step compiles it.
  foldColumn(w, cols[0]![0], cols[0]![1], rules, sink);
  const rows: FoldRow[] = [];
  for (const [cx, cz] of cols) {
    const r = foldColumn(w, cx, cz, rules, sink);
    if (r !== null) rows.push(r);
  }
  const by = (k: keyof FoldRow): number[] => rows.map((r) => r[k]);
  const steps = Object.fromEntries((['cells', 'table', 'height', 'paint', 'sculpt', 'heightmap', 'point', 'shares', 'blend', 'block', 'encode'] as const).map((k) => [k, stats(by(k))]));
  const sum = (ks: ReadonlyArray<keyof FoldRow>): ReturnType<typeof stats> => stats(rows.map((r) => ks.reduce((a, k) => a + r[k], 0)));
  return {
    columns: rows.length,
    loadMsAll: +loadMs.toFixed(1),
    filesLoaded,
    loadMsPerFile: +(loadMs / Math.max(1, filesLoaded)).toFixed(1),
    chunksInBand: stats(by('chunks').map((c) => c * 1000)),
    stepsMsPerColumn: steps,
    kindsMsPerColumn: {
      base: sum(['cells']),
      sculpt: sum(['cells', 'sculpt']),
      height: sum(['cells', 'table', 'height']),
      paint: sum(['cells', 'table', 'paint']),
      heightmap: sum(['heightmap']),
      biome: sum(['cells', 'table', 'point', 'shares', 'blend']),
      importStack: sum(['heightmap', 'table', 'point', 'shares', 'blend', 'encode']),
      handStack: sum(['cells', 'sculpt', 'table', 'height', 'paint', 'encode']),
      everyKind: sum(['cells', 'sculpt', 'table', 'height', 'paint', 'heightmap', 'point', 'shares', 'blend', 'encode']),
    },
    checksum: sink.v,
  };
}

/** A world folder copied as hard links beside it (files are only replaced by rename, so the source is never written). */
export function linkCopyWorld(src: string, dst: string): number {
  rmSync(dst, { recursive: true, force: true });
  let n = 0;
  const walk = (rel: string): void => {
    mkdirSync(join(dst, rel), { recursive: true });
    for (const d of readdirSync(join(src, rel), { withFileTypes: true })) {
      if (d.isDirectory()) walk(join(rel, d.name));
      else if (d.isFile()) {
        linkSync(join(src, rel, d.name), join(dst, rel, d.name));
        n++;
      }
    }
  };
  walk('');
  return n;
}

/**
 * One compiled batch's staged write: the top cell of each of `columns` chunk columns given another material (as a
 * paint or biome compile changes the surface), then the touched region files and the world's manifest written as
 * one staged write. The manifest is written with its own bytes (the revision is not what costs). Then the page's
 * derive of every chunk the change reaches (the world rules' apron), on this thread; with `farCache` (a copy of
 * the world's far cache) its rebuild of the batch's chunks first, as the far follow runs it.
 */
export async function measureBatch(w: BenchWorld, at: readonly [number, number], columns: number, derive: boolean, farCache: string | null): Promise<Record<string, unknown>> {
  const cols = block(at[0], at[1], columns);
  const loadMs = await ensureColumns(w, cols);
  const e = w.edge;
  const s = w.rw.store;
  const touched = new Map<string, ChunkCoord>();
  const changed: Array<{ minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }> = [];
  const rec = { material: 0, role: 0, shape: 0, wetness: 0 };
  let t = now();
  for (const [cx, cz] of cols) {
    const band = surfaceBand(w, cx, cz);
    if (band === null) continue;
    const { input } = surfaceFieldsInputOf(s, cx, cz, band[0], band[1]);
    const cells = surfaceFieldsCells(input, zstdDecompress);
    const table = surfaceTable(cells);
    const pad = surfaceFieldsPad(0);
    for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) {
      const top = surfaceTop(table, x + pad, z + pad);
      if (top === SURFACE_NO_ROW) continue;
      const wx = cx * e + x;
      const wz = cz * e + z;
      const wy = cells.oy + top;
      s.voxelAt(wx, wy, wz, rec);
      s.setVoxel(wx, wy, wz, { ...rec, material: rec.material === 9 ? 10 : 9 });
      const c = { cx, cy: Math.floor(wy / e), cz };
      touched.set(`${c.cx},${c.cy},${c.cz}`, c);
      changed.push({ minX: wx, minY: wy, minZ: wz, maxX: wx, maxY: wy, maxZ: wz });
    }
  }
  const applyMs = NS(t) / 1000;
  w.rw.markEdited(touched.values());
  t = now();
  const prepared = w.rw.prepareSaves();
  const prepareMs = NS(t) / 1000;
  const manifest = readFileSync(join(w.dir, 'world.json'));
  const expect = createHash('sha256').update(manifest).digest('hex');
  t = now();
  const outcome = w.rw.commitAll(prepared, [{ dir: w.dir, name: 'world.json', bytes: manifest, expect }]);
  const commitMs = NS(t) / 1000;
  // The manifest alone, as one staged write, five times: its share of the commit.
  const alone: number[] = [];
  for (let i = 0; i < 5; i++) {
    const m = readFileSync(join(w.dir, 'world.json'));
    const t1 = now();
    const o = w.rw.commitAll([], [{ dir: w.dir, name: 'world.json', bytes: m, expect: createHash('sha256').update(m).digest('hex') }]);
    alone.push(NS(t1) / 1000);
    if (!o.ok) throw new Error(`manifest write: ${JSON.stringify(o)}`);
  }
  alone.sort((a, b) => a - b);
  const report: Record<string, unknown> = {
    columns: cols.length,
    chunksChanged: touched.size,
    regionFilesWritten: prepared.filter((p) => p.bytes !== null).length,
    regionBytesWritten: prepared.reduce((a, p) => a + (p.bytes?.length ?? 0), 0),
    manifestBytes: manifest.length,
    ok: outcome.ok,
    loadMs: +loadMs.toFixed(1),
    applyMs: +applyMs.toFixed(1),
    prepareMs: +prepareMs.toFixed(1),
    commitMs: +commitMs.toFixed(1),
    manifestAloneMs: +alone[2]!.toFixed(1),
  };
  if (farCache !== null) {
    // The far cache's rebuild of the batch's chunks (what the far follow runs once the batch lands).
    t = now();
    const far = rebuildFarCache(w.dir, farCache, touched.values());
    report['farRebuild'] = { ms: +(NS(t) / 1000).toFixed(0), nodesRebuilt: far.rebuilt.length, levelFilesWritten: far.files.length, bricks: far.bricks === undefined ? null : { dirty: far.bricks.dirty, built: far.bricks.built, reused: far.bricks.reused, ms: Math.round(far.bricks.ms) } };
  }
  if (derive) {
    const deps = new Map<string, ChunkCoord>();
    const radius = jobRadius(WORLD_RULES);
    for (const b of changed) for (const c of dependentChunks(s.grid, b, radius)) deps.set(`${c.cx},${c.cy},${c.cz}`, c);
    const sink = { v: 0 };
    let drawn = 0;
    t = now();
    for (const c of deps.values()) {
      if (s.chunkForm(c.cx, c.cy, c.cz) === 'absent') continue;
      const d = deriveFromStore(s, c.cx, c.cy, c.cz, WORLD_RULES);
      drawn++;
      sink.v ^= d.ground.vertexCount;
    }
    const deriveMs = NS(t) / 1000;
    report['derive'] = { chunksReached: deps.size, chunksDerived: drawn, ms: +deriveMs.toFixed(1), msPerChunk: +(deriveMs / Math.max(1, drawn)).toFixed(2), checksum: sink.v };
  }
  return report;
}

/** The chunk column at the centre of a region column. */
export function regionCentre(w: BenchWorld, r: readonly [number, number]): [number, number] {
  return [r[0] * w.regionChunks + w.regionChunks / 2, r[1] * w.regionChunks + w.regionChunks / 2];
}
