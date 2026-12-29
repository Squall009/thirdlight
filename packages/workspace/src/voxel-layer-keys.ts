/**
 * What a layered world's compile reads, by region column: the dirty chunk
 * columns of a change grown by the layers' reach, and the content keys of a
 * compiled region column (or of the cache below a layer there), made from
 * the stack's entries and the digests of the source files in reach. A key
 * is content only, never a revision: two stacks that read the same bytes
 * have the same key.
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { chunkGrid, chunksPerRegionSide, columnGridDistinct, dirtyReach, LAYER_KIND_FORMS, LAYER_KIND_TABLE, layerContentKey, parseColumnGridFileName, parseRegionFileName, SPLINE_WRITER, SPLINE_WRITER_VERSION, type CellBox, type KeyedInput, type KeyedLayer, type KeyedSource, type RegionLayout, type SplineVoxelDefinition } from '@thirdlight/voxel';
import { sha256HexOfText } from '@thirdlight/shared';
import { sha256HexNative } from './digest';
import type { ReadTurns } from './read-turns';
import type { LayerBiomes } from './voxel-layer-column';
import { layerFolder, type VoxelLayer } from './voxel-world-layers';
import type { VoxelWorldManifest } from './voxel-world-manifest';

/** A chunk column's key in the runner's sets: `cx,cz`. */
export const columnKey = (cx: number, cz: number): string => `${cx},${cz}`;
/** A region column's key: `rx,rz`. */
export const regionKey = (rx: number, rz: number): string => `${rx},${rz}`;

/** The two numbers of a `x,z` key. */
export function keyXZ(k: string): [number, number] {
  const i = k.indexOf(',');
  return [Number(k.slice(0, i)), Number(k.slice(i + 1))];
}

/**
 * The chunk columns a change dirties: each box (cells) grown by the reach of
 * the changed layer's source and of every layer above it
 * (`dirtyReach`, kinds.ts), then every chunk column the grown box meets.
 * `from` is the changed layer's place in the stack.
 */
export function layerDirtyColumns(layers: readonly VoxelLayer[], from: number, boxes: readonly CellBox[], edge: number): Set<string> {
  const reach = dirtyReach(layers, from);
  const out = new Set<string>();
  for (const b of boxes) {
    const x0 = Math.floor((b.minX - reach) / edge);
    const x1 = Math.floor((b.maxX + reach) / edge);
    const z0 = Math.floor((b.minZ - reach) / edge);
    const z1 = Math.floor((b.maxZ + reach) / edge);
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) out.add(columnKey(cx, cz));
  }
  return out;
}

/** The region column a layer file lies in (null: not one of its files). */
export function layerFileRegion(layout: RegionLayout, l: VoxelLayer, name: string): [number, number] | null {
  if (LAYER_KIND_FORMS[l.kind].files === 'regions') {
    const at = parseRegionFileName(layout, name) ?? (l.kind === 'sculpt' ? parseRegionFileName(layout, name, 'd') : null);
    return at === null ? null : [at.rx, at.rz];
  }
  const at = parseColumnGridFileName(name) ?? (LAYER_KIND_FORMS[l.kind].files === 'columns+regions' ? parseRegionFileName(layout, name) : null);
  return at === null ? null : [at.rx, at.rz];
}

/** The files a layer reads: its own, and its mask's while the mask is on. */
export function layerSourceFiles(l: VoxelLayer): string[] {
  return [...l.files, ...(l.mask?.on === true ? l.mask.files : [])];
}

/** The layers a compile folds: the stack without the props row (composed at read, never compiled). */
export function compiledLayers(layers: readonly VoxelLayer[]): VoxelLayer[] {
  return layers.filter((l) => l.kind !== 'props');
}

/** How far round a region column a compile reads, in region columns: every reach of the layers that are on, summed. */
function reachRegions(m: VoxelWorldManifest, layers: readonly VoxelLayer[]): number {
  let cells = 0;
  for (const l of layers) {
    if (!l.on) continue;
    const row = LAYER_KIND_TABLE[l.kind];
    const a = row.compositeReach(l.settings);
    const b = row.sourceReach(l.settings);
    cells += Math.max(typeof a === 'number' ? a : 0, typeof b === 'number' ? b : 0);
  }
  return Math.ceil(cells / m.footprint);
}

/** The splines writing into a world, in their objects' id order: the spline layer's source. */
export type StackSplines = ReadonlyArray<{ readonly entityId: string; readonly definition: SplineVoxelDefinition }>;

/** What a spline's writer writes, as a key's source digest (kept by definition: a course is hashed once). */
const splineDigests = new WeakMap<SplineVoxelDefinition, string>();
function splineDigest(d: SplineVoxelDefinition): string {
  let h = splineDigests.get(d);
  if (h === undefined) splineDigests.set(d, (h = sha256HexOfText(`${SPLINE_WRITER_VERSION}\u0000${JSON.stringify(d)}`)));
  return h;
}

/** A spline's name among a key's sources. */
const splineSource = (entityId: string): string => `spline:${entityId}`;

/** The region columns a spline's course box meets (none: it writes nothing). */
function splineRegions(m: VoxelWorldManifest, d: SplineVoxelDefinition): { x0: number; x1: number; z0: number; z1: number } | null {
  const b = SPLINE_WRITER.box(d);
  if (b === null) return null;
  const f = m.footprint;
  return { x0: Math.floor(b.minX / f), x1: Math.floor(b.maxX / f), z0: Math.floor(b.minZ / f), z1: Math.floor(b.maxZ / f) };
}

/** Digests of source files by path, kept while the file's stamp holds (a file is read once a change). */
export class SourceDigests {
  private readonly held = new Map<string, { stamp: string; digest: string; distinct?: readonly number[] | null }>();
  /** Files read and hashed, and their bytes (counted). */
  reads = 0;
  bytes = 0;

  private entry(path: string): { stamp: string; digest: string; distinct?: readonly number[] | null; bytes?: Uint8Array } {
    const s = statSync(path, { bigint: true });
    const stamp = `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
    const h = this.held.get(path);
    if (h !== undefined && h.stamp === stamp) return h;
    this.reads++;
    const bytes = new Uint8Array(readFileSync(path));
    this.bytes += bytes.byteLength;
    const e = { stamp, digest: sha256HexNative(bytes) };
    this.held.set(path, e);
    return { ...e, bytes };
  }

  digest(path: string): string {
    return this.entry(path).digest;
  }

  /** Channel 0's distinct values a column grid file's header lists (null: many), read with its digest. */
  distinct(path: string): readonly number[] | null {
    const e = this.entry(path);
    const held = this.held.get(path)!;
    if (held.distinct === undefined) held.distinct = columnGridDistinct(e.bytes ?? new Uint8Array(readFileSync(path)));
    return held.distinct;
  }

  /**
   * Reads what the keys of a stack over `layers` are made of ahead of them, giving the thread back as `turns` counts:
   * the layer files under a large landscape are as large as its ground. A file that cannot be read is left to the key
   * that asks for it.
   */
  async readAhead(worldDir: string, layers: readonly VoxelLayer[], turns: ReadTurns): Promise<void> {
    for (const l of layers) {
      if (!l.on) continue;
      // A key asks a biome layer's grids for the biomes they hold as well.
      const biomeGrids = new Set(l.kind === 'biome' ? l.files : []);
      for (const name of layerSourceFiles(l)) {
        const had = this.bytes;
        const path = join(worldDir, layerFolder(l.id), name);
        try {
          if (biomeGrids.has(name)) this.distinct(path);
          else this.digest(path);
        } catch {
          continue;
        }
        const next = turns.after(this.bytes - had);
        if (next !== null) await next;
      }
    }
  }
}

/** A biome's name among a key's resources. */
const biomeResource = (biome: string): string => `biome:${biome}`;

/** What a biome's fold reads of it, as a key's source digest (none: the project lacks it, and the layer passes there). */
function biomeDigest(biomes: LayerBiomes, id: string): string {
  return Object.hasOwn(biomes, id) ? sha256HexOfText(JSON.stringify(biomes[id])) : 'none';
}

/**
 * The content key of region column (rx, rz) of a stack's fold over `layers`
 * (the whole compiled stack, or the layers under a cached one): the
 * evaluator's version, each layer's entry in order, and the digests of the
 * source files in reach.
 */
export function regionColumnKey(worldDir: string, m: VoxelWorldManifest, layers: readonly VoxelLayer[], rx: number, rz: number, digests: SourceDigests, splines: StackSplines = [], biomes: LayerBiomes = {}): string {
  const reach = reachRegions(m, layers);
  const keyed: KeyedLayer[] = layers.map((l) => ({ id: l.id, kind: l.kind, on: l.on, mask: l.mask?.on === true, settings: l.settings }));
  const sources: KeyedSource[] = [];
  const resources = new Map<string, KeyedInput>();
  for (const l of layers) {
    if (!l.on) continue;
    for (const name of layerSourceFiles(l)) {
      const at = layerFileRegion(m.layout, l, name);
      if (at === null || Math.abs(at[0] - rx) > reach || Math.abs(at[1] - rz) > reach) continue;
      sources.push({ layer: l.id, file: name, digest: digests.digest(join(worldDir, layerFolder(l.id), name)) });
    }
    // A biome layer's sources past its grid: each biome its grid files in reach hold (their headers' lists), by what
    // the fold reads of it. A biome's rule change so changes the keys of only the regions that read it.
    if (l.kind === 'biome') {
      const held = new Set<number>();
      for (const name of l.files) {
        const at = layerFileRegion(m.layout, l, name);
        if (at === null || Math.abs(at[0] - rx) > reach || Math.abs(at[1] - rz) > reach) continue;
        const d = digests.distinct(join(worldDir, layerFolder(l.id), name));
        if (d === null) for (const e of l.settings.biomes) held.add(e.id);
        else for (const v of d) held.add(v);
      }
      for (const e of l.settings.biomes) if (held.has(e.id)) resources.set(e.biome, { id: biomeResource(e.biome), digest: biomeDigest(biomes, e.biome) });
    }
    // The spline layer's source: each spline whose course box meets the region, by what its writer writes.
    if (l.kind !== 'spline') continue;
    for (const s of splines) {
      const at = splineRegions(m, s.definition);
      if (at === null || rx < at.x0 - reach || rx > at.x1 + reach || rz < at.z0 - reach || rz > at.z1 + reach) continue;
      sources.push({ layer: l.id, file: splineSource(s.entityId), digest: splineDigest(s.definition) });
    }
  }
  return layerContentKey({ layers: keyed, sources, ...(resources.size > 0 ? { resources: [...resources.values()] } : {}) });
}

/** Every region column a stack's sources (its splines' course boxes with them) or the compiled files cover. */
export function stackRegions(m: VoxelWorldManifest, layers: readonly VoxelLayer[], splines: StackSplines = []): Set<string> {
  const out = new Set<string>();
  for (const l of layers) {
    for (const name of layerSourceFiles(l)) {
      const at = layerFileRegion(m.layout, l, name);
      if (at !== null) out.add(regionKey(at[0], at[1]));
    }
    if (l.kind !== 'spline' || !l.on) continue;
    for (const s of splines) {
      const at = splineRegions(m, s.definition);
      if (at !== null) for (let rx = at.x0; rx <= at.x1; rx++) for (let rz = at.z0; rz <= at.z1; rz++) out.add(regionKey(rx, rz));
    }
  }
  for (const name of m.regions) {
    const at = parseRegionFileName(m.layout, name);
    if (at !== null) out.add(regionKey(at.rx, at.rz));
  }
  return out;
}

/** The chunk columns of a region column. */
export function regionColumns(m: VoxelWorldManifest, rx: number, rz: number): string[] {
  const side = chunksPerRegionSide(chunkGrid(m.edge), m.footprint);
  const out: string[] = [];
  for (let x = 0; x < side; x++) for (let z = 0; z < side; z++) out.push(columnKey(rx * side + x, rz * side + z));
  return out;
}

/** The region column of a chunk column. */
export function regionOfColumn(m: VoxelWorldManifest, cx: number, cz: number): [number, number] {
  const side = chunksPerRegionSide(chunkGrid(m.edge), m.footprint);
  return [Math.floor(cx / side), Math.floor(cz / side)];
}

/** The region files of a listing in region column (rx, rz). */
export function regionColumnFiles(layout: RegionLayout, names: readonly string[], rx: number, rz: number): string[] {
  return names.filter((n) => {
    const at = parseRegionFileName(layout, n);
    return at !== null && at.rx === rx && at.rz === rz;
  });
}
