/**
 * The receipts Thirdlight Studio (the owner's asset program, a server of its
 * own) leaves beside what it delivers into a game folder
 * (`<name>.studio.json`): what was made, from which version of which recipe,
 * and what each file held. They are Studio's words. The engine finds them,
 * hands them to Studio when it asks what is out of date, and puts a new one
 * in place with the files it is about; a game without any is a game Studio
 * has nothing to do with.
 *
 * The walk goes where Studio's own connector goes, so both name the same
 * assets. It runs on an import thread: a game folder may hold thousands.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { isDigest, isValidSourcePath, MAX_FOLDER_DEPTH } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';

import { assetRoot, isProjectOwnTop } from './asset-files';
import type { ContentContext } from './content-store';
import { sha256HexNative } from './digest';
import { isSkippedFolderName } from './resource-files';

/** What a receipt's file name ends with. */
export const RECEIPT_SUFFIX = '.studio.json';
/** What a receipt says it is. */
export const RECEIPT_FORMAT = 'studio-receipt/1';
/** One part of a file's name in a receipt (a file may be in a folder below the receipt's). */
const NAME_PART = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,127}$/;
/** Builds' and tools' folders, which the connector does not enter either (besides the ones no walk enters). */
const TOOL_FOLDERS: ReadonlySet<string> = new Set(['dist', 'build', '__pycache__', 'venv']);
/** A receipt is a page of text; a larger file is something else. */
const RECEIPT_BYTES_MAX = 4 * 1024 * 1024;

/** A receipt, as far as the engine reads it; the rest is Studio's. */
export interface StudioReceipt {
  readonly format: string;
  readonly name: string;
  readonly kind: string;
  readonly files: readonly { readonly name: string; readonly bytes: number; readonly sha256: string }[];
  readonly [key: string]: unknown;
}

export interface FoundReceipt {
  /** Its place in the game folder. */
  readonly path: string;
  /** What the receipt's own file holds. */
  readonly digest: string;
  /** Its words as they stand there. Studio gets these: it compares numbers as they are written, and JSON read and written again says 1 for 1.0. */
  readonly text: string;
  readonly receipt: StudioReceipt;
}

/** A receipt out of a file's text (null: it is none, or a broken one). */
export function parseReceipt(text: string): StudioReceipt | null {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(doc) || doc['format'] !== RECEIPT_FORMAT || typeof doc['name'] !== 'string' || typeof doc['kind'] !== 'string' || !Array.isArray(doc['files'])) return null;
  const fits = (doc['files'] as unknown[]).every((f) => isPlainObject(f) && typeof f['name'] === 'string' && isReceiptFileName(f['name']) && isDigest(f['sha256']) && Number.isSafeInteger(f['bytes']));
  return fits ? (doc as unknown as StudioReceipt) : null;
}

/** Whether Studio may name a file so: plain letters, no way out of the receipt's folder. */
export function isReceiptFileName(name: string): boolean {
  return name.split('/').every((part) => NAME_PART.test(part));
}

/** What a receipt says of the files themselves: written with them, never taken over from an older one. */
const OWN_FIELDS: ReadonlySet<string> = new Set(['format', 'delivered', 'files']);
const isEmpty = (v: unknown): boolean => v === null || (typeof v === 'object' && Object.keys(v).length === 0);

/** A receipt's text as Studio's own connector writes it: what `about` says, and these files as delivered `at`. */
export function writeReceipt(about: Readonly<Record<string, unknown>>, files: readonly { readonly name: string; readonly bytes: number; readonly sha256: string }[], at: Date): string {
  const said = Object.fromEntries(Object.entries(about).filter(([k, v]) => !OWN_FIELDS.has(k) && !isEmpty(v)));
  const listed = files.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })).sort((a, b) => (a.name < b.name ? -1 : 1));
  return `${JSON.stringify({ format: RECEIPT_FORMAT, delivered: `${at.toISOString().slice(0, 19)}+0000`, ...said, files: listed }, null, 1)}\n`;
}

/** Where a file a receipt names is in the game folder. */
export function receiptFilePath(receiptPath: string, name: string): string {
  return receiptPath.slice(0, receiptPath.lastIndexOf('/') + 1) + name;
}

/** Every receipt of the game folder, by place. */
export function findReceipts(ctx: ContentContext): FoundReceipt[] {
  const root = assetRoot(ctx);
  const out: FoundReceipt[] = [];
  const walk = (rel: string, depth: number): void => {
    let entries;
    try {
      entries = readdirSync(join(root, ...rel.split('/')), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (depth < MAX_FOLDER_DEPTH && !isSkippedFolderName(e.name) && !TOOL_FOLDERS.has(e.name) && !(rel === '' && isProjectOwnTop(ctx, e.name))) walk(path, depth + 1);
      } else if (e.isFile() && e.name.endsWith(RECEIPT_SUFFIX) && isValidSourcePath(path)) {
        const read = readReceipt(join(root, ...path.split('/')));
        if (read !== null && read.receipt.files.every((f) => isValidSourcePath(receiptFilePath(path, f.name)))) out.push({ path, ...read });
      }
    }
  };
  walk('', 0);
  return out;
}

function readReceipt(file: string): Omit<FoundReceipt, 'path'> | null {
  try {
    if (statSync(file).size > RECEIPT_BYTES_MAX) return null;
    const bytes = readFileSync(file);
    const text = bytes.toString('utf8');
    const receipt = parseReceipt(text);
    return receipt === null ? null : { digest: sha256HexNative(bytes), text, receipt };
  } catch {
    return null;
  }
}
