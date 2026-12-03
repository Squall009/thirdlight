/**
 * Where two materials whose kits both dress a material seam meet on a flat
 * wall (the backend's Problems line for an overlap): read from a project's
 * voxel worlds on disk, the world grid and every structure grid each in its
 * own frame (a seam lies in the grid its cells are in).
 *
 * An index keeps, per grid, which chunks hold one of the pairs' materials
 * (from a chunk's palette: no cell decoded) and the first place each pair is
 * found at in each chunk. It reads everything once (when the project loads or
 * the pairs change: a pass that yields between region files and chunks, so the
 * backend answers requests meanwhile), and after a stroke only the chunks the
 * stroke changed (their palettes) and the chunks round them (their seams: a
 * seam's other cell and its face may lie across the chunk's edge). Only the
 * chunks holding one of a pair's two materials with the other in the chunk or
 * round it have their cells read; a pair that never meets costs the palettes
 * only. Nothing is stored.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { seamOverlapPairs, type BindableMaterial, type SeamOverlapPair, type SeamPairKit } from '@thirdlight/project-model';
import { hexToBytes } from '@thirdlight/shared';
import {
  chunkGrid,
  chunksPerRegionSide,
  denseRecordAt,
  forEachSeam,
  liftChunkBytes,
  localIndex,
  paletteMaterials,
  parseRegionFileName,
  valueMaterial,
  VOXEL_WORLD_NAME_RE,
  WORLD_GRID_ID,
  type ChunkEdge,
  type ChunkGrid,
  type FarCells,
  type RegionChunkRead,
  type SeamCaseId,
} from '@thirdlight/voxel';
import { readCells, RegionFolder } from './voxel-far-cache';
import { pickStore, zstdDecompress } from './voxel-world-files';
import { VOXEL_WORLDS_FOLDER } from './voxel-world-manifest';
import { gridFolder, readVoxelWorldManifest, type VoxelWorldManifest } from './voxel-worlds';

/** Two voxel materials whose kits both fill a seam slot: the seams (kinds) both dress. */
export interface SeamPair {
  readonly materials: readonly [number, number];
  readonly kinds: readonly SeamCaseId[];
}

/** Where a pair was found: the world, the grid (0: the world's own), the anchor cell in that grid's frame, the seam. */
export interface SeamOverlapPlace {
  readonly pair: SeamPair;
  readonly world: string;
  readonly grid: number;
  readonly cell: readonly [number, number, number];
  readonly kind: SeamCaseId;
}

type Chunk = readonly [number, number, number];

const key = (cx: number, cy: number, cz: number): string => `${cx},${cy},${cz}`;
const unkey = (k: string): Chunk => k.split(',').map(Number) as unknown as Chunk;
const chunkOrder = (a: Chunk, b: Chunk): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** Decoded chunks held at once while one grid is read: a memory bound of the backend (a dense chunk is a few hundred KB), not a count of anything a project holds. */
const CHUNKS_HELD = 1024;

/** The materials (of the pairs') a chunk's read holds, from its palette alone. */
function paletteOf(r: RegionChunkRead): number[] {
  return r.kind === 'uniform' ? [valueMaterial(r.value)] : r.kind === 'stored' ? paletteMaterials(liftChunkBytes(r.raw ? r.bytes : zstdDecompress(r.bytes))) : [];
}

/** One grid of one world as the index holds it. */
interface Lattice {
  readonly world: string;
  readonly grid: number;
  /** Its place among its world's grids (the world grid first, then the structure grids as the manifest lists them). */
  readonly order: number;
  /** The chunks holding one of the pairs' materials, with those they hold. */
  readonly held: Map<string, Set<number>>;
  /** The first place of each pair anchored in a chunk (chunks with none left out). */
  readonly found: Map<string, Map<SeamPair, SeamOverlapPlace>>;
}

/** A grid's files and decoded cells for one pass over it. */
interface LatticeRead {
  readonly folder: RegionFolder;
  readonly grid: ChunkGrid;
  readonly at: (x: number, y: number, z: number) => number;
  readonly drop: () => void;
}

/** The seam overlap places of one project's worlds for a set of pairs (see the file's comment). */
export class SeamOverlapIndex {
  private readonly lattices = new Map<string, Lattice>();
  private readonly wanted: ReadonlySet<number>;
  /** Chunks read so far (a palette or a chunk's cells): what a check costs, as a count. */
  chunksRead = 0;

  constructor(
    private readonly projectDir: string,
    readonly pairs: readonly SeamPair[],
  ) {
    this.wanted = new Set(pairs.flatMap((p) => [...p.materials]));
  }

  private root(): string {
    return join(this.projectDir, VOXEL_WORLDS_FOLDER);
  }

  private manifest(world: string): VoxelWorldManifest | null {
    try {
      return readVoxelWorldManifest(join(this.root(), world));
    } catch {
      return null;
    }
  }

  /** Every world's every grid read (`pause` between region files and chunks: the caller's turn to answer others). */
  async scanAll(pause: () => Promise<void>): Promise<void> {
    this.lattices.clear();
    if (this.pairs.length === 0 || !existsSync(this.root())) return;
    const names = readdirSync(this.root(), { withFileTypes: true }).filter((e) => e.isDirectory() && VOXEL_WORLD_NAME_RE.test(e.name)).map((e) => e.name).sort();
    for (const world of names) await this.scanWorld(world, pause);
  }

  private async scanWorld(world: string, pause: () => Promise<void>): Promise<void> {
    for (const k of [...this.lattices.keys()]) if (this.lattices.get(k)!.world === world) this.lattices.delete(k);
    const m = this.manifest(world);
    if (m === null) return;
    for (const [order, g] of [{ id: WORLD_GRID_ID, regions: m.regions }, ...m.grids].entries()) {
      const l: Lattice = { world, grid: g.id, order, held: new Map(), found: new Map() };
      this.lattices.set(`${world}|${g.id}`, l);
      const read = this.open(world, m, g.id, g.regions);
      const c = { cx: 0, cy: 0, cz: 0 };
      for (const name of g.regions) {
        const at = parseRegionFileName(m.layout, name);
        const f = at === null ? null : read.folder.file(at.rx, at.ry, at.rz);
        if (f === null) continue;
        for (let i = 0; i < f.index.size; i++) {
          f.index.coordOf(i, c);
          this.chunksRead++;
          const ids = paletteOf(f.index.read(i, f.bytes)).filter((x) => this.wanted.has(x));
          if (ids.length > 0) l.held.set(key(c.cx, c.cy, c.cz), new Set(ids));
        }
        await pause();
      }
      for (const k of l.held.keys()) {
        if (this.seamsOf(l, read, unkey(k))) await pause();
      }
      read.drop();
    }
  }

  /** A grid's files as its manifest lists them now, and its cells decoded as asked (counted). */
  private open(world: string, m: VoxelWorldManifest, gridId: number, regions: readonly string[]): LatticeRead {
    const grid = chunkGrid(m.edge as ChunkEdge);
    const folder = new RegionFolder(join(this.root(), world, gridFolder(gridId)), grid, hexToBytes(m.worldId), m.footprint, m.layout, new Set(regions), 4, gridId);
    const store = pickStore(grid);
    const cells = new Map<string, FarCells>();
    const chunkOf = (cx: number, cy: number, cz: number): FarCells => {
      const k = key(cx, cy, cz);
      let c = cells.get(k);
      if (c === undefined) {
        // Decoded cells are kept while this grid is read: a neighbour read for one chunk is the next one's own.
        if (cells.size > CHUNKS_HELD) cells.clear();
        this.chunksRead++;
        const r = folder.read(cx, cy, cz);
        c = r.kind === 'damaged' ? null : readCells(grid, store, r);
        cells.set(k, c);
      }
      return c;
    };
    const sh = grid.shift;
    const at = (x: number, y: number, z: number): number => {
      const c = chunkOf(x >> sh, y >> sh, z >> sh);
      if (c === null) return 0;
      if (typeof c === 'number') return c;
      return denseRecordAt(c, localIndex(grid, x & grid.mask, y & grid.mask, z & grid.mask));
    };
    return { folder, grid, at, drop: () => cells.clear() };
  }

  /** Chunk `c`'s first place of each pair it may hold, read again; true when its cells were searched. */
  private seamsOf(l: Lattice, read: LatticeRead, c: Chunk): boolean {
    const k = key(c[0], c[1], c[2]);
    const ids = l.held.get(k);
    const near = (m: number): boolean => {
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) if (l.held.get(key(c[0] + dx, c[1] + dy, c[2] + dz))?.has(m) === true) return true;
      return false;
    };
    const here = ids === undefined ? [] : this.pairs.filter((p) => (ids.has(p.materials[0]) && near(p.materials[1])) || (ids.has(p.materials[1]) && near(p.materials[0])));
    if (here.length === 0) {
      l.found.delete(k);
      return false;
    }
    const got = new Map<SeamPair, SeamOverlapPlace>();
    const e = read.grid.edge;
    forEachSeam(read.at, [c[0] * e, c[1] * e, c[2] * e], [(c[0] + 1) * e, (c[1] + 1) * e, (c[2] + 1) * e], (s) => {
      const pair = here.find((p) => !got.has(p) && p.kinds.includes(s.kind) && ((p.materials[0] === s.materials[0] && p.materials[1] === s.materials[1]) || (p.materials[0] === s.materials[1] && p.materials[1] === s.materials[0])));
      if (pair === undefined) return false;
      got.set(pair, { pair, world: l.world, grid: l.grid, cell: s.cell, kind: s.kind });
      return got.size === here.length;
    });
    if (got.size > 0) l.found.set(k, got);
    else l.found.delete(k);
    return true;
  }

  /**
   * A stroke changed `chunks` of a world's grid: those chunks' palettes and the seams of them and the chunks round
   * them are read again (`pause` between region files' worth of chunks); nothing else is read. A world or grid the
   * index has not read (made since) is read whole; one gone is forgotten.
   */
  async changed(world: string, gridId: number, chunks: readonly Chunk[], pause: () => Promise<void>): Promise<void> {
    if (this.pairs.length === 0) return;
    const m = this.manifest(world);
    if (m === null) {
      for (const k of [...this.lattices.keys()]) if (this.lattices.get(k)!.world === world) this.lattices.delete(k);
      return;
    }
    const g = gridId === WORLD_GRID_ID ? { id: WORLD_GRID_ID, regions: m.regions } : m.grids.find((x) => x.id === gridId);
    const l = this.lattices.get(`${world}|${gridId}`);
    if (g === undefined) {
      this.lattices.delete(`${world}|${gridId}`);
      return;
    }
    if (l === undefined) {
      await this.scanWorld(world, pause);
      return;
    }
    const read = this.open(world, m, gridId, g.regions);
    const side = chunksPerRegionSide(read.grid, m.footprint);
    const byRegion = new Map<string, Chunk[]>();
    for (const c of chunks) {
      const r = key(Math.floor(c[0] / side), Math.floor(c[1] / side), Math.floor(c[2] / side));
      let list = byRegion.get(r);
      if (list === undefined) byRegion.set(r, (list = []));
      list.push(c);
    }
    const again = new Map<string, Chunk>();
    for (const list of byRegion.values()) {
      for (const c of list) {
        const k = key(c[0], c[1], c[2]);
        this.chunksRead++;
        const ids = paletteOf(read.folder.read(c[0], c[1], c[2])).filter((x) => this.wanted.has(x));
        if (ids.length > 0) l.held.set(k, new Set(ids));
        else l.held.delete(k);
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) again.set(key(c[0] + dx, c[1] + dy, c[2] + dz), [c[0] + dx, c[1] + dy, c[2] + dz]);
      }
      await pause();
    }
    for (const c of again.values()) {
      if (this.seamsOf(l, read, c)) await pause();
    }
    read.drop();
  }

  /** The first place each pair is found at: worlds by name, the world grid before its structure grids, chunks in order; a pair found nowhere left out. */
  places(): SeamOverlapPlace[] {
    const out: SeamOverlapPlace[] = [];
    const lattices = [...this.lattices.values()].sort((a, b) => (a.world < b.world ? -1 : a.world > b.world ? 1 : a.order - b.order));
    for (const pair of this.pairs) {
      for (const l of lattices) {
        let best: { c: Chunk; p: SeamOverlapPlace } | null = null;
        for (const [k, got] of l.found) {
          const p = got.get(pair);
          if (p === undefined) continue;
          const c = unkey(k);
          if (best === null || chunkOrder(c, best.c) < 0) best = { c, p };
        }
        if (best !== null) {
          out.push(best.p);
          break;
        }
      }
    }
    return out;
  }
}

/** A project's pairs of seam kits (its kits and materials, `content` as captured; project-model `seamOverlapPairs`), with the form the index takes. */
export function seamPairsOf(content: unknown): { readonly pairs: readonly SeamOverlapPair[]; readonly asked: readonly SeamPair[] } {
  const c = (content ?? {}) as { voxelKits?: SeamPairKit[]; materials?: (BindableMaterial & { name?: string })[] };
  const pairs = seamOverlapPairs(c.voxelKits ?? [], c.materials ?? []);
  return { pairs, asked: pairs.map((p) => ({ materials: p.materials, kinds: p.kinds })) };
}
