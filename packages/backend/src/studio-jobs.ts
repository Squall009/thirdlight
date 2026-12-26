/**
 * The file work of an exchange with Thirdlight Studio, on the import threads:
 * finding the receipts of a game folder, holding what was fetched, putting it
 * in place all or none, taking an exported asset apart, and reading the names
 * a model's file has and how large its pieces are.
 */
import { isReceiptFileName, type HashedFile } from '@thirdlight/workspace';
import { filesOfFolder, gameReceipts, heldAmong, heldFile, holdFile, holdGameFiles, modelNamesOf, placeGameFiles, readGameFolderFile, sha256HexNative, modelPieces, type FoundReceipt, type ImportPlace, type ModelNames, type ModelPiece, type PlacedFile } from '@thirdlight/workspace/import-files';
import { MAX_CONVERTED_SOURCE_BYTES } from '@thirdlight/project-model/limits';

import type { Refused } from './asset-jobs';
import { zipEntries, zipRead } from './zip-read';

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

/** What a folder of the game folder holds: every file, at any depth, that no record of the project looks after. */
export function folderFiles(job: { place: ImportPlace; folder: string }): { ok: true; found: { path: string; digest: string }[] } {
  return { ok: true, found: filesOfFolder(job.place, job.folder) };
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

/** What an export of Studio's holds besides the files for the game: how the asset was made, what came of it, and a picture of it. */
const RECIPE = 'recipe.json';
const REPORT = 'report.json';
const ABOUT: ReadonlySet<string> = new Set([RECIPE, REPORT, 'preview.webp']);

/** Take an exported asset apart: each file for the game with the digest of its bytes, and the recipe and the report word for word. */
export function readDelivery(job: { zip: Uint8Array }): { ok: true; delivered: { name: string; sha256: string; bytes: Uint8Array }[]; recipe: string; report: string } | Refused {
  const damaged = (message: string): Refused => ({ ok: false, code: 'studio_damaged', message });
  const entries = zipEntries(job.zip);
  if (!entries.ok) return damaged(entries.message);
  const delivered: { name: string; sha256: string; bytes: Uint8Array }[] = [];
  const about = new Map<string, string>();
  for (const e of entries.value) {
    const r = zipRead(job.zip, e, MAX_CONVERTED_SOURCE_BYTES);
    if (!r.ok) return damaged(r.message);
    if (ABOUT.has(e.name)) about.set(e.name, new TextDecoder().decode(r.value));
    else if (!isReceiptFileName(e.name)) return damaged(`a file of it has a name that cannot be used: ${e.name.slice(0, 80)}`);
    // A copy of its own: a part of the zip would take all of it along to whoever gets it.
    else delivered.push({ name: e.name, sha256: sha256HexNative(r.value), bytes: r.value.slice() });
  }
  const [recipe, report] = [about.get(RECIPE), about.get(REPORT)];
  return recipe === undefined || report === undefined || delivered.length === 0 ? damaged('it is not complete') : { ok: true, delivered, recipe, report };
}

/** The pieces of a model of the game folder, how far each reaches and which come with collision (none: it is no GLB, or not there). */
export function piecesOfModel(job: { place: ImportPlace; path: string }): { ok: true; pieces: readonly ModelPiece[] } {
  const r = readGameFolderFile(job.place, job.path, MAX_CONVERTED_SOURCE_BYTES);
  return { ok: true, pieces: r.ok ? modelPieces(r.bytes) : [] };
}
