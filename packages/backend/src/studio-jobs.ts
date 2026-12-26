/**
 * The file work of an exchange with Thirdlight Studio, on the import threads:
 * finding the receipts of a game folder, holding what was fetched, putting it
 * in place all or none, and reading the names a model's file has.
 */
import type { HashedFile } from '@thirdlight/workspace';
import { gameReceipts, heldAmong, heldFile, holdFile, holdGameFiles, modelNamesOf, placeGameFiles, readGameFolderFile, type FoundReceipt, type ImportPlace, type ModelNames, type PlacedFile } from '@thirdlight/workspace/import-files';
import { MAX_CONVERTED_SOURCE_BYTES } from '@thirdlight/project-model/limits';

import type { Refused } from './asset-jobs';

/** Every receipt of the game folder. */
export function findReceipts(job: { place: ImportPlace }): { ok: true; receipts: FoundReceipt[] } {
  return { ok: true, receipts: gameReceipts(job.place) };
}

/** Which of these are held already (fetched a moment ago, before a person was asked). */
export function heldFiles(job: { place: ImportPlace; digests: readonly string[] }): { ok: true; held: string[] } {
  return { ok: true, held: heldAmong(job.place, job.digests) };
}

/** Keep a fetched file until it is placed; refused when it is not the one it was said to be. */
export function holdFetched(job: { place: ImportPlace; bytes: Uint8Array; digest: string }): { ok: true } | Refused {
  const r = holdFile(job.place, job.bytes, job.digest);
  return r.ok ? r : { ok: false, code: r.error.code, message: r.error.message };
}

/** Keep what these files of the game folder hold now, whoever replaces them next. */
export function holdFiles(job: { place: ImportPlace; paths: readonly string[] }): { ok: true } | Refused {
  const r = holdGameFiles(job.place, job.paths);
  return r.ok ? r : { ok: false, code: r.error.code, message: r.error.message };
}

/** Put held files in place, all or none. */
export function placeFiles(job: { place: ImportPlace; files: readonly PlacedFile[] }): { ok: true; files: HashedFile[] } | Refused {
  const r = placeGameFiles(job.place, job.files);
  return r.ok ? r : { ok: false, code: r.error.code, message: r.error.message };
}

/** The names in a model's file: one of the game folder, or one that is held (null: no GLB, or not there). */
export function modelNames(job: { place: ImportPlace; path: string } | { place: ImportPlace; held: string }): { ok: true; names: ModelNames | null } {
  if ('held' in job) {
    const bytes = heldFile(job.place, job.held);
    return { ok: true, names: bytes === null ? null : modelNamesOf(bytes) };
  }
  const r = readGameFolderFile(job.place, job.path, MAX_CONVERTED_SOURCE_BYTES);
  return { ok: true, names: r.ok ? modelNamesOf(r.bytes) : null };
}
