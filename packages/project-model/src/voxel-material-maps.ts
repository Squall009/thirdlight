/**
 * The voxel materials' texture maps as a build ships them: one KTX2 a map of
 * each texture a voxel material's surface sets name, as the backend made it
 * once (a KTX2 texture as stored, an image encoded once), each shipped as a
 * texture of its own with its mip parts. The catalog's `voxelMaterialMaps`
 * block lists them: a row a (map, texture), with the file's size, levels and
 * encoding, and the voxel ids whose sets name it.
 *
 * A page builds its arrays (or its slot pool) from these rows and the shipped
 * material records: `voxelSurfaceTextures` gives each map's layer list (asset
 * ids, or a constant layer's id the page makes itself), and a layer's row
 * gives the file to read. Nothing here is joined: adding or changing one
 * material ships that material's files and leaves every other file as it was.
 *
 * Sizes may differ between files: a row carries its own width, height and
 * level count, so a page that keeps fewer levels (a quality level's texel
 * density) reads only the parts holding them, and a smaller set can sit in a
 * larger slot.
 */
import { isPlainObject, ID_RE } from './validate';
import { VOXEL_TEXTURE_MAPS, type VoxelTextureMap } from './voxel-materials';

/** How a shipped map file is encoded (KTX2 Basis Universal: UASTC, or ETC1S under BasisLZ). */
export type VoxelMapEncoding = 'uastc' | 'etc1s';
export const VOXEL_MAP_ENCODINGS: readonly VoxelMapEncoding[] = ['uastc', 'etc1s'];

/** The id prefix of a shipped map file (then its file digest's first 57 hex digits: 62 characters, within the id syntax). */
export const VOXEL_MAP_ID_PREFIX = 'vmap-';

/** One row of the `voxelMaterialMaps` block. */
export interface VoxelMaterialMapRow {
  /** The map this file is drawn as. */
  readonly map: VoxelTextureMap;
  /** The texture asset the sets name (a layer of `voxelSurfaceTextures`' slot list for `map`). */
  readonly texture: string;
  /** The shipped texture's id (its catalog entry holds the file and its mip parts). */
  readonly id: string;
  readonly width: number;
  readonly height: number;
  /** Mip levels in the file (level 0 is `width` × `height`). */
  readonly levels: number;
  /** The file's bytes (all parts together). */
  readonly byteLength: number;
  readonly encoding: VoxelMapEncoding;
  /** The voxel ids whose surface sets name this texture for this map, ascending. */
  readonly materials: readonly number[];
}

/** The block's rows in their canonical order (map, then texture) with their fields in order. */
export function canonicalVoxelMaterialMaps(rows: readonly VoxelMaterialMapRow[]): VoxelMaterialMapRow[] {
  const mapAt = (m: VoxelTextureMap): number => VOXEL_TEXTURE_MAPS.indexOf(m);
  return [...rows]
    .sort((a, b) => mapAt(a.map) - mapAt(b.map) || (a.texture < b.texture ? -1 : a.texture > b.texture ? 1 : 0))
    .map((r) => ({ map: r.map, texture: r.texture, id: r.id, width: r.width, height: r.height, levels: r.levels, byteLength: r.byteLength, encoding: r.encoding, materials: [...new Set(r.materials)].sort((a, b) => a - b) }));
}

const isCount = (v: unknown, min: number): boolean => typeof v === 'number' && Number.isInteger(v) && v >= min;

/** Why a `voxelMaterialMaps` block is not one (null: it is): a list of distinct (map, texture) rows. */
export function voxelMaterialMapsProblem(v: unknown): string | null {
  if (!Array.isArray(v)) return 'voxelMaterialMaps is a list of map files';
  const seen = new Set<string>();
  for (let i = 0; i < v.length; i++) {
    const r = v[i] as Record<string, unknown>;
    const at = `voxelMaterialMaps[${i}]`;
    if (!isPlainObject(r)) return `${at} is a map file row`;
    if (!(VOXEL_TEXTURE_MAPS as readonly unknown[]).includes(r['map'])) return `${at}.map is one of ${VOXEL_TEXTURE_MAPS.join(', ')}`;
    if (typeof r['texture'] !== 'string' || !ID_RE.test(r['texture'])) return `${at}.texture is a texture asset id`;
    if (typeof r['id'] !== 'string' || !ID_RE.test(r['id'])) return `${at}.id is a shipped texture id`;
    if (!isCount(r['width'], 1) || !isCount(r['height'], 1) || !isCount(r['levels'], 1) || !isCount(r['byteLength'], 1)) return `${at} has a positive integer width, height, levels and byteLength`;
    if (!(VOXEL_MAP_ENCODINGS as readonly unknown[]).includes(r['encoding'])) return `${at}.encoding is one of ${VOXEL_MAP_ENCODINGS.join(', ')}`;
    const ids = r['materials'];
    if (!Array.isArray(ids) || ids.some((m) => !isCount(m, 0))) return `${at}.materials is a list of voxel ids`;
    const key = `${String(r['map'])}\u0000${r['texture']}`;
    if (seen.has(key)) return `${at} lists ${String(r['map'])} "${r['texture']}" a second time`;
    seen.add(key);
  }
  return null;
}

/** The rows by map and texture (what a page looks a layer up in). */
export function voxelMaterialMapIndex(rows: readonly VoxelMaterialMapRow[]): ReadonlyMap<string, VoxelMaterialMapRow> {
  return new Map(rows.map((r) => [voxelMaterialMapKey(r.map, r.texture), r]));
}

/** The index key of a (map, texture). */
export function voxelMaterialMapKey(map: VoxelTextureMap, texture: string): string {
  return `${map}\u0000${texture}`;
}
