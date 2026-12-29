/**
 * A world's far light baked and kept (@thirdlight/voxel far-light.ts): for each look of its scene (a locked time of
 * day) the light of every sample of the far cache's bricks, traced over the world's own 0.5 m cells.
 *
 * Kept in `cache/voxel-light/<world>/`, beside the far cache and not in it (a far build replaces that folder whole):
 * `light.json` ({@link FarLightManifest}) and each bake's tiles. Derived like the far cache, so never committed; made
 * only when asked for, and shipped by an export as it stands. A node built again after a bake has another key and is
 * drawn without it (`farLightKey`), so an old bake is never drawn on a changed wall.
 *
 * A bake goes a square of {@link LIGHT_TILE_M} m at a time ({@link FarLightTask}, on threads where the runner has
 * them): its cells and {@link LIGHT_MARGIN_M} m round it are read, and every far level's samples in it are traced for
 * every look. Past that box a ray goes on over the world's tops. A level's nodes are packed into their light tiles
 * once every square they span is back.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import {
  bakedFarBricks,
  DISTANCE_BRICK_SAMPLES,
  encodeFarLight,
  encodeFarLightTile,
  FAR_LIGHT_BYTES,
  FAR_LIGHT_FILE_RE,
  FAR_LIGHT_MANIFEST,
  FAR_LIGHT_QUALITY,
  FAR_LIGHT_REACH_CELLS,
  FAR_LIGHT_VERSION,
  farLightFileName,
  farLightKey,
  farLightManifestProblem,
  farLightMax,
  farLightPoints,
  farLightTile,
  FarLightTracer,
  LIGHT_HEIGHT_CELLS,
  LightCells,
  NO_TOP,
  roleStopsLight,
  shaderEntry,
  isCoverRole,
  isFillRole,
  SHAPE_FULL,
  spreadFarLight,
  valueMaterial,
  valueRole,
  VOXEL_SIZE_M,
  type FarBricks,
  type FarCells,
  type FarLightBake,
  type FarLightLook,
  type FarLightManifest,
  type FarLightNode,
  type GridPlacement,
  type LightHeights,
  type MipNode,
  encodeNearLightTile,
  farLightFiles,
  NEAR_LIGHT_EDGE,
  NEAR_LIGHT_FILE_RE,
  NEAR_LIGHT_TILE_CHUNKS,
  nearLightBricks,
  nearLightFileName,
  nearLightGridKey,
  nearLightKey,
  nearLightLamps,
  packNearLight,
  traceNearLight,
  type NearLightChunk,
} from '@thirdlight/voxel';
import { FarCacheReader, FarWorldSource, writeFarCacheFile, type FarSea } from './voxel-far-cache';
import { farGoOn } from './voxel-far-stop';
import { zstdDecompress } from './voxel-world-files';

/** Where a project keeps its worlds' far light (project-relative; under `cache/`, never committed). */
export const FAR_LIGHT_SEGMENTS = ['cache', 'voxel-light'] as const;

/** A project's far light folder for one world. */
export function farLightDir(projectDir: string, world: string): string {
  return join(projectDir, ...FAR_LIGHT_SEGMENTS, world);
}

/** The side of the square one light job traces (m); every far level up to 4 m cells has whole nodes in it. */
export const LIGHT_TILE_M = 128;
/** How far round its square a job reads the world's cells (m): a street's light comes from its own houses. */
export const LIGHT_MARGIN_M = 96;
/** Colours a bake's cells tell apart; the materials past them send light back as a plain grey. */
const COLOURS_MAX = 254;
const GREY = [0.5, 0.5, 0.5, 0, 0, 0];

/** One look asked to be baked. */
export interface FarLightAsk {
  readonly sceneId: string;
  readonly presetId: string;
  readonly look: FarLightLook;
}

/** What every job of a bake reads. */
export interface FarLightShared {
  readonly worldDir: string;
  readonly farDir: string;
  readonly grids: readonly GridPlacement[];
  readonly sea: FarSea | null;
  readonly heights: LightHeights;
  /** The rows of chunks the world's far nodes span (inclusive). */
  readonly rows: readonly [number, number];
  /** The materials told apart, by the byte of a cell less one. */
  readonly materials: readonly number[];
  readonly looks: ReadonlyArray<{ readonly look: FarLightLook; readonly max: number }>;
  /** The near field's light is baked too (near-light.ts). */
  readonly near?: boolean;
}

/** One light job: a square of the world. */
export interface FarLightTask {
  readonly shared: FarLightShared;
  /** The square, in squares of {@link LIGHT_TILE_M}. */
  readonly tx: number;
  readonly tz: number;
  /** The far nodes reaching into it: level, nx, ny, nz each. */
  readonly nodes: ReadonlyArray<readonly [number, number, number, number]>;
}

/** What a light job made of a node: its samples in the square and their light, a look after another. */
export interface FarLightPart {
  /** Its place in the task's nodes. */
  readonly node: number;
  readonly key: number;
  /** Its brick table. */
  readonly bricks: Int32Array;
  readonly samples: number;
  readonly at: Uint32Array;
  /** {@link FAR_LIGHT_BYTES} bytes a sample of {@link at}, for each look in turn. */
  readonly light: Uint8Array;
}

export interface FarLightTaskResult {
  readonly tx: number;
  readonly tz: number;
  readonly nodes: FarLightTask['nodes'];
  readonly parts: readonly FarLightPart[];
  /** The square's chunks with near light, a look after another (absent: not asked for). */
  readonly near?: ReadonlyArray<readonly NearLightChunk[]>;
}

/** Runs light jobs (in workers, or here one after another), answers in any order. */
export type FarLightRunner = (tasks: readonly FarLightTask[]) => AsyncIterable<FarLightTaskResult> | Iterable<FarLightTaskResult>;

/** The bricks of a kept node as the far cache holds them. */
function bricksOf(r: FarCacheReader, n: MipNode): FarBricks | null {
  const e = r.bricksEntry(n);
  return e === null || 'uniform' in e ? null : bakedFarBricks(r.grid.edge, { stored: e.stored, raw: e.raw }, zstdDecompress);
}

/** The world's tops, from the far cache's lowest level (its 2 m cells). */
export function lightHeights(r: FarCacheReader, nodes: readonly MipNode[]): LightHeights {
  const level = r.manifest.minLevel;
  const low = nodes.filter((n) => n.level === level);
  const edge = r.grid.edge;
  const scale = 2 ** level;
  const per = Math.max(1, LIGHT_HEIGHT_CELLS / scale);
  const cols = Math.max(1, (edge * scale) / LIGHT_HEIGHT_CELLS);
  if (low.length === 0) return { x0: 0, z0: 0, nx: 0, nz: 0, tops: new Int16Array(0), max: NO_TOP };
  const lo = [Infinity, Infinity];
  const hi = [-Infinity, -Infinity];
  for (const n of low) {
    lo[0] = Math.min(lo[0]!, n.nx);
    lo[1] = Math.min(lo[1]!, n.nz);
    hi[0] = Math.max(hi[0]!, n.nx + 1);
    hi[1] = Math.max(hi[1]!, n.nz + 1);
  }
  const nx = (hi[0]! - lo[0]!) * cols;
  const nz = (hi[1]! - lo[1]!) * cols;
  // Shared memory: every job of a bake names these tops, and a world of kilometres' are not copied to each.
  const tops = new Int16Array(new SharedArrayBuffer(nx * nz * 2)).fill(NO_TOP);
  let max = NO_TOP;
  // From the top down: a node under a column whose top is known has nothing to say of it.
  for (const n of [...low].sort((a, b) => b.ny - a.ny)) {
    const cells = r.node(n);
    if (cells === null || (typeof cells === 'number' && !roleStopsLight(valueRole(cells)))) continue;
    for (let x = 0; x < edge; x++) for (let z = 0; z < edge; z++) {
      const at = ((n.nz - lo[1]!) * cols + Math.floor(z / per)) * nx + (n.nx - lo[0]!) * cols + Math.floor(x / per);
      const over = tops[at]!;
      if (over >= (n.ny + 1) * edge * scale) continue;
      for (let y = edge - 1; y >= 0; y--) {
        if (typeof cells !== 'number' && !roleStopsLight(cells.role[(x * edge + z) * edge + y]!)) continue;
        const top = (n.ny * edge + y + 1) * scale;
        if (top > over) tops[at] = top;
        max = Math.max(max, top);
        break;
      }
    }
  }
  return { x0: lo[0]! * cols, z0: lo[1]! * cols, nx, nz, tops, max };
}

/** A chunk's cells as colours: null where all open, a number where all one colour. */
function coloursOf(cells: FarCells, byMaterial: ReadonlyMap<number, number>, out: Uint8Array): number | Uint8Array | null {
  const colour = (m: number): number => byMaterial.get(m) ?? COLOURS_MAX + 1;
  if (cells === null) return null;
  if (typeof cells === 'number') return roleStopsLight(valueRole(cells)) ? colour(valueMaterial(cells)) : null;
  let last = -1;
  let c = 0;
  for (let i = 0; i < out.length; i++) {
    // Ground and stamped objects say how much of a cell they fill: less than half lets light by, as near.
    if (!roleStopsLight(cells.role[i]!) || (cells.shape[i]! * 2 < SHAPE_FULL && (isCoverRole(cells.role[i]!) || isFillRole(cells.role[i]!)))) {
      out[i] = 0;
      continue;
    }
    const m = cells.material[i]!;
    if (m !== last) {
      last = m;
      c = colour(m);
    }
    out[i] = c;
  }
  return out;
}

/** What a job's thread keeps between jobs of one bake. */
let kept: { key: string; world: FarWorldSource; reader: FarCacheReader } | null = null;

/** A light job run in this thread. */
export function runFarLightTask(t: FarLightTask): FarLightTaskResult {
  const s = t.shared;
  const key = `${s.worldDir}\u0000${s.farDir}`;
  if (kept?.key !== key) kept = { key, world: new FarWorldSource(s.worldDir, s.grids, true, s.sea), reader: new FarCacheReader(s.farDir) };
  const { world, reader } = kept;
  const edge = world.grid.edge;
  const cellsM = (m: number): number => Math.round(m / VOXEL_SIZE_M);
  const span = cellsM(LIGHT_TILE_M);
  const from = [t.tx * span, t.tz * span];
  const margin = cellsM(LIGHT_MARGIN_M);
  const c0: [number, number, number] = [Math.floor((from[0]! - margin) / edge), s.rows[0], Math.floor((from[1]! - margin) / edge)];
  const c1 = [Math.ceil((from[0]! + span + margin) / edge), s.rows[1] + 1, Math.ceil((from[1]! + span + margin) / edge)];
  // The samples first: a square of nothing but sky and air reads no cells.
  const parts: Array<{ node: number; key: number; bricks: Int32Array; samples: number; at: number[]; p: number[] }> = [];
  t.nodes.forEach(([level, nx, ny, nz], node) => {
    const n = { level, nx, ny, nz };
    const b = bricksOf(reader, n);
    if (b === null || b.samples.length === 0) return;
    const part = { node, key: farLightKey(b), bricks: b.bricks, samples: b.samples.length, at: [] as number[], p: [] as number[] };
    farLightPoints(n, edge, b, (i, p, g, cell) => {
      // A point past the last square's edge (a node's far side) is the next square's; every node's squares are all asked.
      if (Math.floor(p[0]! / span) !== t.tx || Math.floor(p[2]! / span) !== t.tz) return;
      part.at.push(i);
      part.p.push(p[0]!, p[1]!, p[2]!, g[0]!, g[1]!, g[2]!, cell);
    });
    if (part.at.length > 0) parts.push(part);
  });
  if (parts.length === 0 && s.near !== true) return { tx: t.tx, tz: t.tz, nodes: t.nodes, parts: [] };
  const cells = new LightCells(c0, [c1[0]! - c0[0], c1[1]! - c0[1], c1[2]! - c0[2]], edge);
  const byMaterial = new Map(s.materials.map((m, i) => [m, i + 1]));
  const scratch = new Uint8Array(edge ** 3);
  const keys = new Map<string, number>();
  for (let cx = c0[0]; cx < c1[0]!; cx++) for (let cz = c0[2]; cz < c1[2]!; cz++) for (let cy = c0[1]; cy < c1[1]!; cy++) {
    const stored = world.chunk(cx, cy, cz);
    if (s.near === true && Math.floor(cx / NEAR_LIGHT_TILE_CHUNKS) === t.tx && Math.floor(cz / NEAR_LIGHT_TILE_CHUNKS) === t.tz) keys.set(`${cx},${cy},${cz}`, solidKeyOf(stored));
    const c = coloursOf(stored, byMaterial, scratch);
    if (typeof c === 'number') cells.setUniform(cx, cy, cz, c);
    else if (c !== null) cells.set(cx, cy, cz, c);
  }
  const tracers = s.looks.map(({ look, max }) => {
    const table = new Float32Array(256 * 6);
    for (let i = 0; i < 256; i++) table.set(GREY, i * 6);
    s.materials.forEach((m, i) => table.set(look.materials[String(m)] ?? GREY, (i + 1) * 6));
    return { max, tracer: new FarLightTracer(cells, s.heights, look, table) };
  });
  const near = s.near === true ? nearChunks(t, cells, tracers, keys) : undefined;
  const out = new Float64Array(4);
  const made = parts.map((part): FarLightPart => {
    const n = part.at.length;
    const light = new Uint8Array(n * FAR_LIGHT_BYTES * tracers.length);
    const keep: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = part.p.slice(i * 7, i * 7 + 7);
      let ok = true;
      tracers.forEach(({ tracer, max }, l) => {
        if (!ok) return;
        ok = tracer.sample(p, p.slice(3), p[6]!, Math.imul(part.key, 31) + part.at[i]!, FAR_LIGHT_QUALITY, out);
        if (!ok) return;
        const o = (l * n + keep.length) * FAR_LIGHT_BYTES;
        for (let c = 0; c < 3; c++) light[o + c] = encodeFarLight(out[c]!, max);
        light[o + 3] = Math.round(out[3]! * 255);
      });
      if (ok) keep.push(part.at[i]!);
    }
    const lit = new Uint8Array(keep.length * FAR_LIGHT_BYTES * tracers.length);
    for (let l = 0; l < tracers.length; l++) lit.set(light.subarray(l * n * FAR_LIGHT_BYTES, (l * n + keep.length) * FAR_LIGHT_BYTES), l * keep.length * FAR_LIGHT_BYTES);
    return { node: part.node, key: part.key, bricks: part.bricks, samples: part.samples, at: Uint32Array.from(keep), light: lit };
  });
  return { tx: t.tx, tz: t.tz, nodes: t.nodes, parts: made, ...(near !== undefined ? { near } : {}) };
}

/** What a chunk's near light is made for, as a page finds it from the chunk's shader grid (`nearLightGridKey`). */
function solidKeyOf(cells: FarCells): number {
  if (cells === null) return nearLightKey(() => false);
  if (typeof cells === 'number') {
    const solid = shaderEntry(valueMaterial(cells), 0, valueRole(cells)) !== 0;
    return nearLightKey(() => solid);
  }
  return nearLightKey((x, y, z) => {
    const i = (x * NEAR_LIGHT_EDGE + z) * NEAR_LIGHT_EDGE + y;
    return shaderEntry(cells.material[i]!, 0, cells.role[i]!) !== 0;
  });
}

/** The near light of the chunks in a job's square, a look after another. */
function nearChunks(t: FarLightTask, cells: LightCells, tracers: ReadonlyArray<{ readonly max: number; readonly tracer: FarLightTracer }>, keys: ReadonlyMap<string, number>): NearLightChunk[][] {
  const E = NEAR_LIGHT_EDGE;
  const out: NearLightChunk[][] = tracers.map(() => []);
  const [sx, sy, sz] = cells.size;
  const plain = new Set([nearLightGridKey(null), nearLightGridKey(null, 1)]);
  for (let x = 0; x < NEAR_LIGHT_TILE_CHUNKS; x++) for (let z = 0; z < NEAR_LIGHT_TILE_CHUNKS; z++) for (let cy = Math.floor(cells.lo[1] / E); cy * E < cells.lo[1] + sy; cy++) {
    const [cx, cz] = [t.tx * NEAR_LIGHT_TILE_CHUNKS + x, t.tz * NEAR_LIGHT_TILE_CHUNKS + z];
    const lo = [cx * E, cy * E, cz * E];
    const [ox, oy, oz] = lo.map((v, a) => v - cells.lo[a]!) as [number, number, number];
    const solid = (px: number, py: number, pz: number): boolean => {
      const [qx, qy, qz] = [ox + px, oy + py, oz + pz];
      return qx >= 0 && qy >= 0 && qz >= 0 && qx < sx && qy < sy && qz < sz && cells.colour(qx, qy, qz) !== 0;
    };
    const bricks = nearLightBricks(solid);
    const key = keys.get(`${cx},${cy},${cz}`)!;
    // One with no light of its own is kept where a page could not tell it unchanged otherwise (glass among air).
    if (bricks.length === 0 && plain.has(key)) continue;
    tracers.forEach(({ tracer, max }, l) => {
      const raw = packNearLight(traceNearLight(tracer, lo, bricks), max);
      out[l]!.push({ cx, cy, cz, key, bytes: raw.length, packed: new Uint8Array(deflateRawSync(raw, { level: 9 })) });
    });
  }
  return out;
}

/** How a bake runs. */
export interface FarLightBakeOptions {
  readonly grids?: readonly GridPlacement[];
  readonly sea?: FarSea | null;
  readonly run?: FarLightRunner;
  /** Bake the near field's light too: far more work (a value each half metre of wall), and files. */
  readonly near?: boolean;
  readonly stop?: Int32Array;
  readonly progress?: (done: number, total: number) => void;
  /** Now, as an ISO date (tests). */
  readonly now?: () => string;
}

/** A node whose samples come in from several squares. */
interface Pending {
  readonly n: MipNode;
  waits: number;
  key: number;
  bricks: Int32Array;
  has: Uint8Array | null;
  /** A look's bytes each. */
  light: Uint8Array[];
}

/** The world's light manifest (null: none, or not of this version). */
export function readFarLightManifest(dir: string): FarLightManifest | null {
  const path = join(dir, FAR_LIGHT_MANIFEST);
  if (!existsSync(path)) return null;
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    return farLightManifestProblem(v) === null ? (v as FarLightManifest) : null;
  } catch {
    return null;
  }
}

/** Writes the manifest and removes the light files it does not list. */
function writeManifest(dir: string, m: FarLightManifest): void {
  writeFarCacheFile(dir, FAR_LIGHT_MANIFEST, new TextEncoder().encode(`${JSON.stringify(m, null, 2)}\n`));
  const listed = new Set(m.bakes.flatMap(farLightFiles));
  for (const f of readdirSync(dir)) if ((FAR_LIGHT_FILE_RE.test(f) || NEAR_LIGHT_FILE_RE.test(f)) && !listed.has(f)) rmSync(join(dir, f), { force: true });
}

/** Takes a scene's bakes (or one preset's) away; the manifest left (null: nothing left, the folder is gone). */
export function clearFarLight(dir: string, sceneId?: string, presetId?: string): FarLightManifest | null {
  const m = readFarLightManifest(dir);
  const left = m?.bakes.filter((b) => (sceneId !== undefined && b.sceneId !== sceneId) || (presetId !== undefined && b.presetId !== presetId)) ?? [];
  if (m === null || left.length === 0) {
    rmSync(dir, { recursive: true, force: true });
    return null;
  }
  const next = { ...m, bakes: left };
  writeManifest(dir, next);
  return next;
}

/**
 * Bakes the looks of a world from its far cache (current with its world: the caller's to see to) into `dir`: each
 * takes the place of the bake of its scene and preset (looks lit the same share one), the others stay. Nothing is replaced before every file is
 * written; a stopped bake leaves what was there.
 */
export async function bakeFarLight(worldDir: string, farDir: string, dir: string, wanted: readonly FarLightAsk[], opts: FarLightBakeOptions = {}): Promise<FarLightManifest> {
  // Looks lit the same (a preset of the picture or the air alone) are baked once: their bakes name the same files.
  const alike = new Map<string, number>();
  const asks: FarLightAsk[] = [];
  const bakeOf = wanted.map((a) => {
    const key = JSON.stringify(a.look);
    if (!alike.has(key)) alike.set(key, asks.push(a) - 1);
    return alike.get(key)!;
  });
  const t0 = performance.now();
  const reader = new FarCacheReader(farDir);
  const m = reader.manifest;
  const edge = reader.grid.edge;
  const nodes: MipNode[] = [];
  const index = reader.index();
  for (let level = m.minLevel; level <= m.maxLevel; level++) nodes.push(...index.nodes(level));
  const bricked = nodes.filter((n) => reader.bricksEntry(n) !== null);
  const rowsOf = (n: MipNode): [number, number] => [n.ny * 2 ** n.level, (n.ny + 1) * 2 ** n.level - 1];
  const low = nodes.filter((n) => n.level === m.minLevel).map(rowsOf);
  const looks = asks.map((a) => ({ look: a.look, max: farLightMax(a.look) }));
  const materials = [...new Set(asks.flatMap((a) => Object.keys(a.look.materials).map(Number)))].sort((a, b) => a - b).slice(0, COLOURS_MAX);
  const shared: FarLightShared = {
    worldDir,
    farDir,
    grids: opts.grids ?? [],
    sea: opts.sea ?? null,
    heights: lightHeights(reader, nodes),
    rows: [Math.min(...low.map((r) => r[0]), Infinity), Math.max(...low.map((r) => r[1]), -Infinity)],
    materials,
    looks,
    ...(opts.near === true && edge === NEAR_LIGHT_EDGE ? { near: true } : {}),
  };
  const squares = new Map<string, { tx: number; tz: number; nodes: Array<readonly [number, number, number, number]> }>();
  const pending = new Map<string, Pending>();
  const nodeId = (n: readonly [number, number, number, number]): string => n.join(',');
  for (const n of bricked) {
    const size = (edge * 2 ** n.level * VOXEL_SIZE_M) / LIGHT_TILE_M;
    const id = [n.level, n.nx, n.ny, n.nz] as const;
    // A sample's point lies up to its reach off it, so a node's points up to that past its sides.
    const past = (FAR_LIGHT_REACH_CELLS * 2 ** n.level * VOXEL_SIZE_M) / LIGHT_TILE_M;
    const first = (v: number): number => Math.floor(v * size - past);
    const last = (v: number): number => Math.floor((v + 1) * size + past);
    let waits = 0;
    for (let tx = first(n.nx); tx <= last(n.nx); tx++) for (let tz = first(n.nz); tz <= last(n.nz); tz++) {
      const k = `${tx},${tz}`;
      let s = squares.get(k);
      if (s === undefined) squares.set(k, (s = { tx, tz, nodes: [] }));
      s.nodes.push(id);
      waits++;
    }
    pending.set(nodeId(id), { n, waits, key: 0, bricks: new Int32Array(0), has: null, light: [] });
  }
  const tasks = [...squares.values()].map((s): FarLightTask => ({ shared, ...s }));
  const createdAt = (opts.now ?? (() => new Date().toISOString()))();
  const ids = asks.map((a) => createHash('sha256').update(JSON.stringify([m.worldId, a.sceneId, a.presetId, createdAt])).digest('hex').slice(0, 8));
  const files = asks.map(() => [] as Array<{ name: string; nodes: number; bytes: number }>);
  const nearFiles = asks.map(() => [] as Array<{ name: string; nodes: number; bytes: number }>);
  mkdirSync(dir, { recursive: true });
  /** Nodes each light tile still waits for, and those it has. */
  const tiles = new Map<string, { level: number; tx: number; tz: number; waits: number; nodes: FarLightNode[][] }>();
  const tileOf = (n: MipNode): string => Object.values(farLightTile(n)).join('.');
  for (const n of bricked) {
    const k = tileOf(n);
    let t = tiles.get(k);
    if (t === undefined) tiles.set(k, (t = { ...farLightTile(n), waits: 0, nodes: asks.map(() => []) }));
    t.waits++;
  }
  const finish = (p: Pending): void => {
    const t = tiles.get(tileOf(p.n))!;
    if (p.has !== null) p.light.forEach((light, l) => t.nodes[l]!.push({ nx: p.n.nx, ny: p.n.ny, nz: p.n.nz, key: p.key, bricks: p.bricks, light: spreadBlocks(light, p.has!) }));
    p.has = null;
    p.light = [];
    if (--t.waits > 0) return;
    t.nodes.forEach((list, l) => {
      if (list.length === 0) return;
      list.sort((a, b) => a.nx - b.nx || a.ny - b.ny || a.nz - b.nz);
      const bytes = encodeFarLightTile(t.level, list, (b) => new Uint8Array(deflateRawSync(b, { level: 9 })));
      const name = farLightFileName(ids[l]!, t);
      writeFarCacheFile(dir, name, bytes);
      files[l]!.push({ name, nodes: list.length, bytes: bytes.length });
    });
    t.nodes = [];
  };
  try {
    farGoOn(opts.stop);
    let done = 0;
    const run = opts.run ?? ((all: readonly FarLightTask[]): Iterable<FarLightTaskResult> => inTurn(all));
    for await (const r of run(tasks)) {
      for (const part of r.parts) {
        const p = pending.get(nodeId(r.nodes[part.node]!))!;
        p.key = part.key;
        p.bricks = part.bricks;
        p.has ??= new Uint8Array(part.samples);
        if (p.light.length === 0) p.light = asks.map(() => new Uint8Array(part.samples * FAR_LIGHT_BYTES));
        for (let i = 0; i < part.at.length; i++) {
          const s = part.at[i]!;
          p.has[s] = 1;
          for (let l = 0; l < asks.length; l++) for (let c = 0; c < FAR_LIGHT_BYTES; c++) p.light[l]![s * FAR_LIGHT_BYTES + c] = part.light[(l * part.at.length + i) * FAR_LIGHT_BYTES + c]!;
        }
      }
      r.near?.forEach((chunks, l) => {
        if (chunks.length === 0) return;
        const bytes = encodeNearLightTile(chunks);
        const name = nearLightFileName(ids[l]!, r.tx, r.tz);
        writeFarCacheFile(dir, name, bytes);
        nearFiles[l]!.push({ name, nodes: chunks.length, bytes: bytes.length });
      });
      for (const n of r.nodes) {
        const p = pending.get(nodeId(n))!;
        if (--p.waits === 0) finish(p);
      }
      opts.progress?.(++done, tasks.length);
      farGoOn(opts.stop);
    }
  } catch (e) {
    for (const f of [...files, ...nearFiles].flat()) rmSync(join(dir, f.name), { force: true });
    throw e;
  }
  const millis = Math.round(performance.now() - t0);
  for (const f of [...files, ...nearFiles]) f.sort((x, y) => (x.name < y.name ? -1 : 1));
  const made = wanted.map((a, i): FarLightBake => {
    const l = bakeOf[i]!;
    return { id: ids[l]!, sceneId: a.sceneId, presetId: a.presetId, sun: a.look.sun === null ? null : (a.look.sun.dir.slice(0, 3) as [number, number, number]), max: looks[l]!.max, createdAt, revision: m.revision, millis, files: files[l]!, ...(shared.near === true ? { near: nearFiles[l]!, nearLamps: nearLightLamps(a.look.lamps) } : {}) };
  });
  const had = readFarLightManifest(dir);
  const stay = had === null || had.worldId !== m.worldId ? [] : had.bakes.filter((b) => !wanted.some((a) => a.sceneId === b.sceneId && a.presetId === b.presetId));
  const next: FarLightManifest = { version: FAR_LIGHT_VERSION, worldId: m.worldId, bakes: [...stay, ...made] };
  writeManifest(dir, next);
  return next;
}

/** Every block's light spread over it; one with none lit stays all zero (drawn without the bake), one lit but black does not. */
function spreadBlocks(light: Uint8Array, has: Uint8Array): Uint8Array {
  const own = has.slice();
  const per = DISTANCE_BRICK_SAMPLES;
  for (let k = 0; k < has.length / per; k++) {
    if (!spreadFarLight(light, own, k)) continue;
    const at = k * per * FAR_LIGHT_BYTES;
    if (light.subarray(at, at + per * FAR_LIGHT_BYTES).every((v) => v === 0)) light[at] = 1;
  }
  return light;
}

function* inTurn(tasks: readonly FarLightTask[]): Iterable<FarLightTaskResult> {
  for (const t of tasks) yield runFarLightTask(t);
}
