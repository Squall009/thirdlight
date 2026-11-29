/**
 * A model file's prop stamp as an import product: made from the model file
 * after it is imported (the same queue as its distance bricks), kept in the
 * project's import cache keyed by the file's digest and the stamp's format
 * version, never in the project's own files and never shipped: a stamped
 * object's cells are written from it, and an export carries those cells.
 * A cache without it (an import before stamps, a cleared cache) makes it
 * again when it is asked for.
 */
import { buildPropStamp, materialMeanAlpha, modelAlphaSources, readModelGeometry } from '@thirdlight/project-model';
import { encodePropStamp, PROP_STAMP_VERSION } from '@thirdlight/voxel';

import type { ImportKey } from './asset-files';
import type { BlobFile } from './blob-files';
import type { WorkspaceService } from './types';

/** An image's texels as 8-bit RGBA (PNG, JPEG, WebP, KTX2: the backend's decoder), or why not. */
export type StampImageDecode = (bytes: Uint8Array) => Promise<{ ok: true; data: Uint8Array } | { ok: false; message: string }>;

/** The import cache's importer name of a model's prop stamp. */
export const PROP_STAMP_IMPORTER = 'prop-stamp';

/** The import cache key of the prop stamp of the model file `sourceDigest`. */
export function propStampKey(sourceDigest: string): ImportKey {
  return { sourceDigest, importer: PROP_STAMP_IMPORTER, importerVersion: String(PROP_STAMP_VERSION), settings: {} };
}

/**
 * The stamp blob of a model file (null bytes: nothing to stamp, no triangles),
 * each material's mean alpha read from its base colour texture as `decode`
 * gives its texels; `notes` says what could not be read.
 */
export async function propStampBlob(glb: Uint8Array, decode: StampImageDecode): Promise<{ ok: true; bytes: Uint8Array | null; notes: string[] } | { ok: false; message: string }> {
  const g = readModelGeometry(glb, { surface: true });
  if (!g.ok) return { ok: false, message: g.message };
  const sources = modelAlphaSources(glb);
  if (typeof sources === 'string') return { ok: false, message: sources };
  const notes: string[] = [];
  const alphas: number[] = [];
  for (const [i, src] of sources.entries()) {
    let rgba: Uint8Array | null = null;
    if (src.image !== null) {
      const d = await decode(src.image.bytes);
      if (d.ok) rgba = d.data;
      else notes.push(`material ${i}: its base colour texture was not read (${d.message}); its alpha is its factor's`);
    }
    alphas.push(materialMeanAlpha(src, rgba));
  }
  const made = buildPropStamp(g.geometry, alphas);
  return { ok: true, bytes: made.stamp === null ? null : encodePropStamp(made.stamp), notes: [...notes, ...made.notes] };
}

/**
 * The cached prop stamp of model file `sourceDigest`, made and stored first
 * when the cache does not hold it (`read` gives the model's bytes then).
 * Null file: the model has nothing to stamp.
 */
export async function ensurePropStamp(service: WorkspaceService, projectId: string, sourceDigest: string, read: () => Uint8Array | null, decode: StampImageDecode): Promise<{ ok: true; file: BlobFile | null; notes: string[] } | { ok: false; message: string }> {
  const key = propStampKey(sourceDigest);
  const cached = service.locateImportedArtifact(projectId, key);
  if (cached !== null) return { ok: true, file: cached, notes: [] };
  const glb = read();
  if (glb === null) return { ok: false, message: 'the model file could not be read' };
  const made = await propStampBlob(glb, decode);
  if (!made.ok) return made;
  if (made.bytes === null) return { ok: true, file: null, notes: made.notes };
  const stored = service.writeImportedArtifact(projectId, key, made.bytes);
  if (!stored.ok) return { ok: false, message: stored.error.message ?? stored.error.code };
  return { ok: true, file: service.locateImportedArtifact(projectId, key), notes: made.notes };
}
