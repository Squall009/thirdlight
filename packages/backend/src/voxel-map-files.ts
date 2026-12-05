/**
 * The voxel materials' map files: one KTX2 a texture a voxel material's
 * surface set names, made once and kept in the import cache by what it is
 * made of, so a build ships each material's maps as files of their own and
 * nothing is joined into a project-wide array.
 *
 * - A texture stored as KTX2 (UASTC or ETC1S, one image) is the file as it
 *   is: never encoded again. Its A is read as the height (albedo) or glow
 *   mask (ORM) as authored; an opaque albedo then draws flat height.
 * - Any other image (PNG, JPEG, WebP) is encoded once, at the encoder's
 *   import encoding for the map (colour for the albedo, UASTC for the
 *   normal and ORM). An albedo whose A carries no height gets one from its
 *   brightness, as the arrays gave it (`height-alpha.ts`).
 *
 * The cache key holds the texture's file digest, the map's encoding, the
 * brightness height when made and the encoder, so a changed material makes
 * only its own files, a restart finds every file finished before it, and two
 * materials naming one texture share its file. Two requests for the same
 * file while it is made share the one encode.
 *
 * A file that cannot be written (the disk full, most often) is named in the
 * project's Problems with the reason, once a file and reason.
 */
import { closeSync, openSync, readSync } from 'node:fs';

import type { VoxelMapEncoding, VoxelTextureMap } from '@thirdlight/project-model';
import { KTX2_SUPERCOMPRESSION_BASISLZ, readKtx2Layout } from '@thirdlight/project-model/ktx2-levels';
import type { BlobFile, ImportKey, WorkspaceService } from '@thirdlight/workspace';

import type { HeightAlphaChecks } from './height-alpha';
import { sourceFormat } from './image-decode';
import { KTX2_ENCODER, type Ktx2Mode, type PackLayer, type TextureEncoder } from './texture-encode';

/** The import cache's importer name and version for a map file (a change to how one is made changes the version). */
export const VOXEL_MAP_IMPORTER = 'voxel-map';
export const VOXEL_MAP_VERSION = '1';

/** How each map is encoded when its texture is an image (and read when it is a KTX2). */
const MAP_MODE: Readonly<Record<VoxelTextureMap, Ktx2Mode>> = { albedo: 'color', normal: 'normal', orm: 'data' };

/** The texture version a map file is made from. */
export interface VoxelMapSource {
  readonly assetId: string;
  readonly version: number;
  readonly sourceDigest: string;
}

export type VoxelMapFileResult =
  | {
      ok: true;
      file: BlobFile;
      width: number;
      height: number;
      levels: number;
      encoding: VoxelMapEncoding;
      /** Encoded now (false: found in the cache, or the texture's own KTX2). */
      encoded: boolean;
      /** The texture's own KTX2, shipped as stored. */
      asGiven: boolean;
    }
  /** `wait: false` and the file is still to be made: its encode is under way. */
  | { ok: true; file: null }
  | { ok: false; code: string; message: string };

export interface VoxelMapFiles {
  /** A map file of `source`; `wait: false` never waits on an encode (it starts one and answers `file: null`). */
  file(projectId: string, source: VoxelMapSource, map: VoxelTextureMap, options?: { readonly wait?: boolean }): Promise<VoxelMapFileResult>;
  /** Encodes run, files found cached, KTX2s shipped as stored, since start (diagnostics and tests). */
  readonly stats: { encoded: number; cached: number; asGiven: number };
}

/**
 * The cache key of a map file made from an image. Whether the albedo's A became a brightness height is decided by the
 * image's own bytes, so it is not part of the key (a change to that rule changes `VOXEL_MAP_VERSION`).
 */
export function voxelMapKey(sourceDigest: string, map: VoxelTextureMap): ImportKey {
  const settings = { map, mode: MAP_MODE[map], encoder: `${KTX2_ENCODER.name}@${KTX2_ENCODER.version}` };
  return { sourceDigest, importer: VOXEL_MAP_IMPORTER, importerVersion: VOXEL_MAP_VERSION, settings };
}

/** Bytes read of a file's start for its KTX2 header and level index (80 bytes and 24 a level). */
const HEAD_BYTES = 4096;

/**
 * A map file's size, levels and encoding from the start of its KTX2 (`fileLength`: the whole file's bytes; null: not a
 * KTX2 of one image).
 */
export function voxelMapFacts(head: Uint8Array, fileLength: number = head.length): { width: number; height: number; levels: number; encoding: VoxelMapEncoding } | null {
  const r = readKtx2Layout(head, fileLength);
  if (!r.ok) return null;
  const l = r.layout;
  if (l.layers >= 2 || l.faces > 1 || l.depth > 1 || l.width < 1 || l.height < 1) return null;
  return { width: l.width, height: l.height, levels: l.levels.length, encoding: l.supercompression === KTX2_SUPERCOMPRESSION_BASISLZ ? 'etc1s' : 'uastc' };
}

/** The first bytes of a located file (its header; empty when it cannot be read). */
function headOf(file: BlobFile): Uint8Array {
  let fd: number | null = null;
  try {
    fd = openSync(file.real, 'r');
    const head = new Uint8Array(Math.min(HEAD_BYTES, file.byteLength));
    const n = readSync(fd, head, 0, head.length, 0);
    return head.subarray(0, n);
  } catch {
    return new Uint8Array(0);
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** A refused write in plain words for the project's Problems (the disk full named as such). */
export function voxelMapRefusalLine(assetId: string, map: VoxelTextureMap, errno: string | undefined, message: string): string {
  const why = errno === 'ENOSPC' || errno === 'EDQUOT' ? 'the disk is full' : message.replace(/\.$/, '');
  return `The ${map} file of texture "${assetId}" could not be written to the import cache (${why}), so its voxel surfaces draw their flat colour until it is: free space on the disk and start Play again.`;
}

export function createVoxelMapFiles(deps: {
  service: WorkspaceService;
  encoder: TextureEncoder | undefined;
  heights?: HeightAlphaChecks;
  /** A file that could not be made or written (once per file and reason), for the project's Problems. */
  refused?: (projectId: string, code: string, message: string) => void;
}): VoxelMapFiles {
  const stats = { encoded: 0, cached: 0, asGiven: 0 };
  const running = new Map<string, Promise<VoxelMapFileResult>>();
  const told = new Set<string>();
  const tell = (projectId: string, code: string, message: string): void => {
    const once = `${projectId}\u0000${code}\u0000${message}`;
    if (deps.refused === undefined || told.has(once)) return;
    told.add(once);
    deps.refused(projectId, code, message);
  };

  /** Encode an image once (the albedo's A a brightness height when it has none) and keep it. */
  const encode = async (projectId: string, source: VoxelMapSource, map: VoxelTextureMap, key: ImportKey): Promise<VoxelMapFileResult> => {
    const encoder = deps.encoder;
    if (encoder === undefined) return { ok: false, code: 'converter_unavailable', message: 'KTX2 encoding is not available on this server' };
    const read = deps.service.readBlob(projectId, { assetId: source.assetId, version: source.version });
    if (!read.ok) return { ok: false, code: read.error.code, message: `texture "${source.assetId}": ${read.error.message}` };
    if (read.digest !== source.sourceDigest) return { ok: false, code: 'asset_digest_mismatch', message: `texture "${source.assetId}" changed while its map file was made` };
    const bytes = read.bytes;
    if (sourceFormat(bytes) === null) return { ok: false, code: 'texture_encode_unsupported', message: `texture "${source.assetId}" is not a PNG, JPEG, WebP or KTX2 image` };
    // Only an albedo carries a height (in A); one without gets a brightness height from its own bytes.
    const derived = map === 'albedo' && deps.heights !== undefined && (await deps.heights.ofFile(projectId, source.sourceDigest, bytes, null)) === 'flat';
    const layer = (derived ? [{ source: 0, channel: 0 }, { source: 0, channel: 1 }, { source: 0, channel: 2 }, { source: 0, height: true }] : [0, 1, 2, 3].map((channel) => ({ source: 0, channel }))) as unknown as PackLayer;
    const packed = await encoder.pack([bytes], [layer], MAP_MODE[map], [null], 'assembled');
    if (!packed.ok) {
      tell(projectId, 'voxel_map_refused', `The ${map} file of texture "${source.assetId}" could not be encoded, so its voxel surfaces draw their flat colour: ${packed.message}`);
      return { ok: false, code: 'conversion_failed', message: packed.message };
    }
    stats.encoded += 1;
    const stored = deps.service.writeImportedArtifact(projectId, key, packed.ktx2);
    if (!stored.ok) {
      const errno = (stored.error as unknown as { errno?: string }).errno;
      tell(projectId, 'voxel_map_unwritten', voxelMapRefusalLine(source.assetId, map, errno, stored.error.message));
      return { ok: false, code: stored.error.code, message: stored.error.message };
    }
    const file = deps.service.locateImportedArtifact(projectId, key);
    const facts = voxelMapFacts(packed.ktx2);
    if (file === null || file.digest !== stored.digest || facts === null) return { ok: false, code: 'internal', message: 'the map file is not in the import cache after it was written' };
    return { ok: true, file, ...facts, encoded: true, asGiven: false };
  };

  const make = async (projectId: string, source: VoxelMapSource, map: VoxelTextureMap, wait: boolean): Promise<VoxelMapFileResult> => {
    const located = deps.service.locateBlobs(projectId, [{ assetId: source.assetId, version: source.version }]);
    if (!located.ok) return { ok: false, code: located.error.code, message: located.error.message };
    const at = located.results[0]!;
    if (!at.ok) return { ok: false, code: at.error.code, message: `texture "${source.assetId}": ${at.error.message}` };
    if (at.file.digest !== source.sourceDigest) return { ok: false, code: 'asset_digest_mismatch', message: `texture "${source.assetId}" changed while its map file was made` };
    // A KTX2 is shipped as stored: only its header is read.
    const head = headOf(at.file);
    if (sourceFormat(head) === 'ktx2') {
      const facts = voxelMapFacts(head, at.file.byteLength);
      if (facts === null) return { ok: false, code: 'field_value', message: `texture "${source.assetId}" is not one image of a KTX2 (a texture array or a cube map): a voxel set's map is one image` };
      stats.asGiven += 1;
      return { ok: true, file: at.file, ...facts, encoded: false, asGiven: true };
    }
    const key = voxelMapKey(source.sourceDigest, map);
    const found = deps.service.locateImportedArtifact(projectId, key);
    const cachedFacts = found === null ? null : voxelMapFacts(headOf(found), found.byteLength);
    if (found !== null && cachedFacts !== null) {
      stats.cached += 1;
      return { ok: true, file: found, ...cachedFacts, encoded: false, asGiven: false };
    }
    const id = `${projectId}\u0000${key.sourceDigest}\u0000${map}`;
    let run = running.get(id);
    if (run === undefined) {
      run = encode(projectId, source, map, key).finally(() => running.delete(id));
      running.set(id, run);
    }
    if (!wait) {
      void run.catch(() => undefined);
      return { ok: true, file: null };
    }
    return run;
  };

  return {
    stats,
    file: (projectId, source, map, options) => make(projectId, source, map, options?.wait !== false),
  };
}
