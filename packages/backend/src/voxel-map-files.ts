/**
 * The voxel materials' map files: each texture a voxel material's surface
 * set names is shipped as it is stored, one file a texture. Voxel textures
 * are KTX2 only and the engine never encodes one: a texture that is not a
 * single-image KTX2 with its whole mip chain is refused when a set binds it,
 * and one bound before draws flat (named in Problems). Only the file's
 * header is read, for the size, levels and encoding the build lists.
 */
import { closeSync, openSync, readSync } from 'node:fs';

import type { VoxelMapEncoding, VoxelTextureMap } from '@thirdlight/project-model';
import { ktx2FullChainLevels, VOXEL_SET_KTX2_HOW } from '@thirdlight/project-model/voxel-set-files';
import { KTX2_SUPERCOMPRESSION_BASISLZ, readKtx2Layout } from '@thirdlight/project-model/ktx2-levels';
import type { BlobFile, WorkspaceService } from '@thirdlight/workspace';

import { sourceFormat } from './image-decode';

/** The texture version a map file is. */
export interface VoxelMapSource {
  readonly assetId: string;
  readonly version: number;
  readonly sourceDigest: string;
}

export type VoxelMapFileResult =
  | { ok: true; file: BlobFile; width: number; height: number; levels: number; encoding: VoxelMapEncoding }
  | { ok: false; code: string; message: string };

export interface VoxelMapFiles {
  /** The stored file of `source` with its facts, or why it cannot be a voxel map. */
  file(projectId: string, source: VoxelMapSource, map: VoxelTextureMap): Promise<VoxelMapFileResult>;
  /** Files listed since start (diagnostics and tests). */
  readonly stats: { listed: number; refused: number };
}

/** The code of a stored texture that is not a voxel map (not KTX2, an array, a cube map, mip levels missing). */
export const VOXEL_MAP_NOT_KTX2 = 'voxel_texture_not_ktx2';
/** The code of a voxel map KTX2 drawn by its mean colour for its shape (not square, or a side not a power of two). */
export const VOXEL_MAP_SHAPE = 'voxel_texture_shape';

/** Bytes read of a file's start for its KTX2 header and level index (80 bytes and 24 a level). */
const HEAD_BYTES = 4096;

/**
 * A map file's size, levels and encoding from the start of its KTX2 (`fileLength`: the whole file's bytes), or why it
 * is not a voxel map: one image (no array, cube map or volume) with its whole mip chain.
 */
export function voxelMapFacts(head: Uint8Array, fileLength: number = head.length): { width: number; height: number; levels: number; encoding: VoxelMapEncoding } | { refused: string } {
  const format = sourceFormat(head);
  if (format !== 'ktx2') return { refused: format === null ? 'is not an image the engine reads' : `is a ${format.toUpperCase()} image, not a KTX2` };
  const r = readKtx2Layout(head, fileLength);
  if (!r.ok) return { refused: `is not a readable KTX2 (${r.message})` };
  const l = r.layout;
  if (l.layers >= 2) return { refused: `is a KTX2 texture array of ${l.layers} layers, not one image` };
  if (l.faces > 1) return { refused: 'is a KTX2 cube map, not one image' };
  if (l.depth > 1 || l.width < 1 || l.height < 1) return { refused: 'is not a 2D KTX2 image' };
  const full = ktx2FullChainLevels(l.width, l.height);
  if (l.levels.length < full) return { refused: `is a KTX2 with ${l.levels.length} of its ${full} mip levels` };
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

export function createVoxelMapFiles(deps: { service: Pick<WorkspaceService, 'locateBlobs'> }): VoxelMapFiles {
  const stats = { listed: 0, refused: 0 };
  const file: VoxelMapFiles['file'] = (projectId, source) => {
    const located = deps.service.locateBlobs(projectId, [{ assetId: source.assetId, version: source.version }]);
    if (!located.ok) return Promise.resolve({ ok: false, code: located.error.code, message: located.error.message });
    const at = located.results[0]!;
    if (!at.ok) return Promise.resolve({ ok: false, code: at.error.code, message: `texture "${source.assetId}": ${at.error.message}` });
    if (at.file.digest !== source.sourceDigest) return Promise.resolve({ ok: false, code: 'asset_digest_mismatch', message: `texture "${source.assetId}" changed while its build was made` });
    const facts = voxelMapFacts(headOf(at.file), at.file.byteLength);
    if ('refused' in facts) {
      stats.refused += 1;
      return Promise.resolve({ ok: false, code: VOXEL_MAP_NOT_KTX2, message: `texture "${source.assetId}" ${facts.refused}; ${VOXEL_SET_KTX2_HOW}` });
    }
    stats.listed += 1;
    return Promise.resolve({ ok: true, file: at.file, ...facts });
  };
  return { stats, file };
}
