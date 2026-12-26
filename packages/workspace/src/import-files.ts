/**
 * The file work of an import, for a worker thread: reading and hashing a file
 * of the game folder, keeping what an importer made in the import cache,
 * writing a picture taken out of a model. It has no session and no project
 * state, only the project's folders (`ImportPlace`), and runs the session's
 * own path rules: a file is read or written here exactly where the session
 * would.
 *
 * What a thread read or wrote comes back as `HashedFile`s; the session keeps
 * them (`rememberHashedFiles`), so the command that follows checks the files'
 * stamps instead of reading them again.
 */
import { closeSync, constants, fstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';

import type { CommandError } from '@thirdlight/commands';

import { assetRoot, headerKey, holdBytes, importCacheSegments, importedArtifactFile, isHeld, locateImportedByKey, readGameFile, readHeader, readHeld, replaceGameFile, writeHeader, writeImported, type ImportHeader, type ImportKey } from './asset-files';
import { defaultFreeSpace, resolveProjectFile, type ContentConfig, type ContentContext } from './content-store';
import { sha256HexNative } from './digest';
import { stageLimitError } from './content-stage';
import { pathRejected } from './errors';
import { FileStamps, sameStamp, stampOf, STAMP_RACY_MS, type HashedFile } from './file-stamps';
import { writeUploadedFile } from './folder-import';
import { placeFiles, type PlacedFile } from './placed-files';
import { resourceKindOfName, SIDECAR_SUFFIX } from './resource-files';
import { findReceipts, type FoundReceipt } from './studio-receipts';
import { defaultOps, type WriteOps } from './write';

export { importKeyOfConverted, type ImportKey } from './asset-files';
export { sha256HexNative } from './digest';
export type { HashedFile } from './file-stamps';
export { graphInstanceId, graphMaterialOf, readGlbImportSettings } from './glb-import-settings';
export { propStampBlob, type StampImageDecode } from './prop-stamps';
export { modelBricksBlob, modelBricksKey, propStampKey } from '@thirdlight/project-model';
export { modelNamesOf, type ModelNames } from './model-names';
export { joinShapes, modelPieces, type ModelPiece, type RoughShape } from './model-shapes';
export type { PlacedFile } from './placed-files';
export type { FoundReceipt } from './studio-receipts';

/** Where a project's files are (absolute folders; `gameFolder` null: the project folder is its own). */
export interface ImportPlace {
  readonly projectId: string;
  readonly dir: string;
  readonly thirdlightDir: string;
  readonly gameFolder: string | null;
  /** The bytes left free on the disk (a write that would go below is refused). */
  readonly spaceReserveBytes: number;
}

const contextOf = (place: ImportPlace): ContentContext => ({
  projectId: place.projectId,
  dir: place.dir,
  thirdlightDir: place.thirdlightDir,
  storageVersion: 4,
  revision: 0,
  scene: null,
  content: null,
  gameFolder: place.gameFolder,
});
const coreOf = (place: ImportPlace): { ops: WriteOps; content: ContentConfig } => ({
  ops: defaultOps,
  content: { deviceSpaceReserveBytes: place.spaceReserveBytes, freeSpaceBytes: (p) => defaultFreeSpace(p ?? place.dir), now: () => Date.now() },
});

/** A file read whole; `hashed` null: it changed while it was read. */
export interface ReadFile {
  readonly bytes: Uint8Array;
  readonly digest: string;
  readonly hashed: HashedFile | null;
}

/** Read and hash one file (the final component never followed); null: it cannot be read. */
export function readWholeFile(real: string): ReadFile | null {
  let fd: number;
  try {
    fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const before = stampOf(fstatSync(fd));
    const buf = new Uint8Array(before.size);
    let off = 0;
    while (off < buf.length) {
      const n = readSync(fd, buf, off, buf.length - off, off);
      if (n <= 0) break;
      off += n;
    }
    const bytes = off === buf.length ? buf : buf.subarray(0, off);
    const digest = sha256HexNative(bytes);
    const after = stampOf(fstatSync(fd));
    return { bytes, digest, hashed: off === before.size && sameStamp(before, after) ? { real, digest, stamp: before, atMs: Date.now() } : null };
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/**
 * A file this process just wrote, its bytes known without reading them back.
 * Its stamp is trusted at once (as if it had been hashed long after the
 * write), or every fresh picture of an import would be read again.
 */
function writtenFile(real: string | null, digest: string): HashedFile | null {
  const stamp = real === null ? null : FileStamps.stat(real);
  return real === null || stamp === null ? null : { real, digest, stamp, atMs: Date.now() + STAMP_RACY_MS };
}

/** Read a file of the game folder (at most `maxBytes`), under the project's path rules. */
export function readGameFolderFile(place: ImportPlace, path: string, maxBytes: number): ({ ok: true } & ReadFile) | { ok: false; error: CommandError; missing?: true } {
  const r = resolveProjectFile(contextOf(place), path);
  if (!r.ok) return r;
  if (r.size > maxBytes) return { ok: false, error: stageLimitError('stage_bytes', r.size, maxBytes) };
  const read = readWholeFile(r.real);
  return read === null ? { ok: false, error: pathRejected(path, `${path} could not be read`) } : { ok: true, ...read };
}

/** The inspection kept for a file's bytes (null: none). */
export function keptHeader(place: ImportPlace, sourceDigest: string, kind: string, toolchain: string): ImportHeader | null {
  return readHeader(contextOf(place), headerKey(sourceDigest, kind, toolchain));
}

export function keepHeader(place: ImportPlace, header: ImportHeader, toolchain: string): void {
  writeHeader(coreOf(place), contextOf(place), headerKey(header.sourceDigest, header.kind, toolchain), header);
}

/** Put what an importer made into the import cache; `file`: the cache's file as written (null: a stat of it failed). */
export function keepImported(place: ImportPlace, key: ImportKey, bytes: Uint8Array): { ok: true; digest: string; file: HashedFile | null } | { ok: false; error: CommandError } {
  const w = writeImported(coreOf(place), contextOf(place), key, bytes);
  if (!w.ok) return w;
  return { ok: true, digest: w.digest, file: writtenFile(importedArtifactFile(place.dir, key, w.digest), w.digest) };
}

/** Whether the import cache holds something under a key (by name; a read checks its bytes). */
export function holdsImported(place: ImportPlace, key: ImportKey): boolean {
  return locateImportedByKey(contextOf(place), key) !== null;
}

/** What the import cache holds under a key by its digest (null: nothing, or damaged). */
export function importedFile(place: ImportPlace, key: ImportKey, digest: string): ReadFile | null {
  const real = importedArtifactFile(place.dir, key, digest);
  const read = real === null ? null : readWholeFile(real);
  return read?.digest === digest ? read : null;
}

/** What the import cache already holds under a key, its bytes checked against its name (null: nothing, or damaged). */
export function keptImported(place: ImportPlace, key: ImportKey): ReadFile | null {
  if (importCacheSegments(key) === null) return null;
  const found = locateImportedByKey(contextOf(place), key);
  if (found === null) return null;
  const read = readWholeFile(found.real);
  return read !== null && read.digest === found.digest ? read : null;
}

/**
 * Write a new file into the game folder, its folders made (`writeUploadedFile`'s
 * rules: never over another file; the same bytes already there are that file).
 */
export function writeNewGameFile(place: ImportPlace, path: string, bytes: Uint8Array): { ok: true; written: boolean; file: HashedFile | null } | { ok: false; error: CommandError } {
  const ctx = contextOf(place);
  const w = writeUploadedFile(coreOf(place), ctx, path, bytes);
  if (!w.ok) return w;
  const r = resolveProjectFile(ctx, path);
  return { ok: true, written: w.written, file: w.written && r.ok ? writtenFile(r.real, sha256HexNative(bytes)) : null };
}

/** Put new bytes in a game-folder file's place, while it still holds `over` (held first: `replaceGameFile`). */
export function replaceGameFolderFile(place: ImportPlace, path: string, bytes: Uint8Array, over: string): { ok: true; written: true; file: HashedFile | null } | { ok: false; error: CommandError } {
  const ctx = contextOf(place);
  const w = replaceGameFile(coreOf(place), ctx, path, bytes, over);
  if (!w.ok) return w;
  const r = resolveProjectFile(ctx, path);
  return { ok: true, written: true, file: r.ok ? writtenFile(r.real, sha256HexNative(bytes)) : null };
}

/** Bytes the project holds by their digest: an upload waiting, or what a replace or a delete took out of the game folder (null: not held). */
export function heldFile(place: ImportPlace, digest: string): Uint8Array | null {
  return readHeld(contextOf(place), digest);
}

/** The ones of these digests whose bytes are held. */
export function heldAmong(place: ImportPlace, digests: readonly string[]): string[] {
  const ctx = contextOf(place);
  return digests.filter((d) => isHeld(ctx, d));
}

/** Hold bytes that came from outside until they are placed; refused when they are not `digest`'s (a damaged download). */
export function holdFile(place: ImportPlace, bytes: Uint8Array, digest: string): { ok: true } | { ok: false; error: CommandError } {
  if (sha256HexNative(bytes) !== digest) return { ok: false, error: pathRejected('', 'the bytes are not the ones they were said to be') };
  const held = holdBytes(coreOf(place), contextOf(place), bytes);
  return held.ok ? { ok: true } : held;
}

/** Hold what these game-folder files hold now (one that is not there is passed over): somebody else may be about to replace them. */
export function holdGameFiles(place: ImportPlace, paths: readonly string[]): { ok: true } | { ok: false; error: CommandError } {
  const ctx = contextOf(place);
  for (const path of paths) {
    const bytes = readGameFile(ctx, path);
    const held = bytes === null ? null : holdBytes(coreOf(place), ctx, bytes);
    if (held?.ok === false) return held;
  }
  return { ok: true };
}

/** Put held bytes in files' places, all or none (`placeFiles`); `files`: the ones written, as they are now. */
export function placeGameFiles(place: ImportPlace, files: readonly PlacedFile[]): { ok: true; files: HashedFile[] } | { ok: false; error: CommandError } {
  const ctx = contextOf(place);
  const placed = placeFiles(coreOf(place), ctx, files);
  if (!placed.ok) return placed;
  const now = files.map(({ path, want }) => {
    const r = want === null ? null : resolveProjectFile(ctx, path);
    return r?.ok === true ? writtenFile(r.real, want!) : null;
  });
  return { ok: true, files: now.filter((f) => f !== null) };
}

/**
 * The files in a folder of the game folder, at any depth, and what each holds now. Left out is what a record of the
 * project writes and removes by itself: the sidecars, and the files of materials, prefabs and the like.
 */
export function filesOfFolder(place: ImportPlace, folder: string): { path: string; digest: string }[] {
  const ctx = contextOf(place);
  const out: { path: string; digest: string }[] = [];
  const walk = (rel: string): void => {
    let entries;
    try {
      entries = readdirSync(join(assetRoot(ctx), ...rel.split('/')), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const path = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(path);
      if (!e.isFile() || e.name.endsWith(SIDECAR_SUFFIX) || resourceKindOfName(e.name) !== null) continue;
      const r = resolveProjectFile(ctx, path);
      const read = r.ok ? readWholeFile(r.real) : null;
      if (read !== null) out.push({ path, digest: read.digest });
    }
  };
  walk(folder);
  return out;
}

/** The receipts of the game folder (`studio-receipts.ts`). */
export function gameReceipts(place: ImportPlace): FoundReceipt[] {
  return findReceipts(contextOf(place));
}
