/**
 * The asset database on disk (Unity's `.meta`, Godot's `.import`).
 *
 * Every imported file is kept in the game folder (a project in the data root
 * uses its own folder the same way), and next to it `<file>.tlasset` holds
 * the asset's stable id, kind, import settings, labels and address, and its
 * catalog record: the project reads its assets from the sidecars, and a
 * command writes the sidecars it changes with the project files (one
 * transaction). The file is the truth: references use the id, so a file moved
 * together with its sidecar is the same asset, and a file whose bytes change
 * is imported again.
 *
 * Besides the game folder this module owns two stores, neither authoritative:
 *
 * - the import cache, `<project>/cache/imported/<source digest>/<importer
 *   and settings>/`: what an importer made from a file (a GLB converted from
 *   an FBX, a KTX2 encoded from a PNG, the inspected header of any file,
 *   thumbnails). It is git-ignored and rebuilt when missing;
 * - the held bytes, `.thirdlight/held/<digest>`: an upload waiting for the
 *   command that files it into the game folder, and the bytes a replace or a
 *   delete took out of the game folder, so undo can put them back.
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';

import { audioLoadOf, DEFAULT_ASSET_FOLDER, isValidSourcePath, MAX_FOLDER_DEPTH, textureHasStreamableChain, textureStreamingOf, DIGEST_RE, isDigest } from '@thirdlight/project-model';
import type { ContentCatalogV4 } from '@thirdlight/project-model';
import type { ChangeData, CommandError, KindIds } from '@thirdlight/commands';

import { sha256HexNative } from './digest';
import { contentPublishFailed, contentQuotaExceeded, pathRejected } from './errors';
import { writeAtomic, type WriteOps } from './write';
import type { ContentConfig, ContentContext } from './content-store';
import { committedDigest, fileDigest, readBlobBytes, rememberDigest, resolveProjectFile } from './content-store';
import { STAMP_RACY_MS } from './file-stamps';
import { layoutProjectJson } from './project-json';
import { isSkippedFolderName, SIDECAR_SUFFIX } from './resource-files';
import { assetRecordOf } from './catalog-lookup';
import { isPlainObject } from '@thirdlight/shared';

// ---- layout --------------------------------------------------------------

/** The sidecar next to every asset file (resource-files.ts owns the name: sidecars are project files). */
export { SIDECAR_SUFFIX };
/**
 * The sidecar format this build writes. It carries the asset's catalog
 * record (`record`): the sidecar is the truth, and the project reads its
 * assets from the sidecars. A 3's record holds the address too (the labels
 * and address beside it repeat the record's, for a person reading the file).
 * A 2 (the address beside the record only) is read and upgraded at the open;
 * a 1 (id, kind, settings, labels, address only) is still read where a
 * sidecar names an asset.
 */
export const SIDECAR_FORMAT = 3;
/** The sidecar format before addresses were the record's (the open upgrades it). */
export const SIDECAR_FORMAT_PRE_ADDRESS = 2;
/** Where an upload lands when nothing names a folder (the model's constant, shared with the editor). */
export { DEFAULT_ASSET_FOLDER };
/** The import cache under the project folder (git-ignored). */
export const IMPORT_CACHE_SEGMENTS = ['cache', 'imported'] as const;
/** Held bytes keep for a day; later an undo that needs them reports the file as missing. */
export const HELD_RETENTION_MS = 86_400_000;

/**
 * The project's own entries in a data-root project's folder: never asset
 * files (a folder project keeps them one level down, in its project subfolder).
 */
export const PROJECT_OWN_ENTRIES: ReadonlySet<string> = new Set([
  'project.json',
  'content.json',
  'scenes',
  'sources',
  'cache',
  '.thirdlight',
  '.gitignore',
  'upgrade-report.json',
]);

/**
 * Whether a game-folder path's first segment is the project's own: one of a
 * data-root project's own entries, or a folder project's project subfolder.
 * Compared case-folded: on a case-insensitive disk (macOS, Windows)
 * `Sources/` or `Thirdlight/` is the same folder as `sources/`.
 */
export function isProjectOwnTop(ctx: Pick<ContentContext, 'gameFolder' | 'dir'>, seg: string): boolean {
  if (ctx.gameFolder == null) return PROJECT_OWN_ENTRIES.has(seg.toLowerCase());
  return join(assetRoot(ctx), seg).toLowerCase() === ctx.dir.toLowerCase();
}

/** The folder asset paths are relative to: the game folder, or a data-root project's own folder. */
export function assetRoot(ctx: Pick<ContentContext, 'gameFolder' | 'dir'>): string {
  return ctx.gameFolder ?? ctx.dir;
}

// ---- records -------------------------------------------------------------

/** The version fields this module reads. */
export interface VersionLike {
  readonly version: number;
  readonly sourceDigest: string;
  readonly sourceByteLength: number;
  readonly sourcePath?: string;
  readonly convertedFrom?: ConvertedLike;
  readonly packedFrom?: {
    readonly layers: readonly (readonly ({ readonly assetId: string; readonly digest: string; readonly channel: string } | { readonly value: number })[])[];
    readonly converter: { readonly name: string; readonly version: string };
    readonly encoding: string;
    readonly reencoded?: readonly boolean[];
  };
  readonly metrics?: unknown;
}

export interface ConvertedLike {
  readonly format: string;
  readonly sourceDigest: string;
  readonly sourceByteLength: number;
  readonly sourcePath?: string;
  readonly converter: { readonly name: string; readonly version: string };
  readonly encoding?: string;
  readonly lods?: readonly number[];
}

export interface RecordLike {
  readonly assetId: string;
  readonly kind?: string;
  readonly displayName?: string;
  readonly currentVersion: number;
  readonly versions: readonly VersionLike[];
  readonly vertexColors?: string;
  readonly materials?: Readonly<Record<string, string>>;
  /** A model's: the texture asset each image of its file became. */
  readonly textures?: Readonly<Record<string, string>>;
  readonly clipsFor?: string;
  readonly partFor?: string;
  readonly streaming?: boolean;
  readonly lod?: { readonly screenSizes?: readonly number[]; readonly cullSize?: number };
  readonly capsule?: { readonly radius: number; readonly height: number; readonly offset?: readonly number[] };
  readonly occluder?: string;
}

export function currentVersionOf(record: RecordLike): VersionLike | undefined {
  return record.versions.find((v) => v.version === record.currentVersion);
}

/** The game-folder file a version is imported from (a converted version's original), or null for stored bytes. */
export function fileOfVersion(v: VersionLike): string | null {
  return v.sourcePath ?? v.convertedFrom?.sourcePath ?? null;
}

/** The digest and size of that file's bytes. */
export function fileFactsOfVersion(v: VersionLike): { digest: string; byteLength: number } {
  return v.convertedFrom !== undefined
    ? { digest: v.convertedFrom.sourceDigest, byteLength: v.convertedFrom.sourceByteLength }
    : { digest: v.sourceDigest, byteLength: v.sourceByteLength };
}

/** The current file of a record (null: its bytes are stored, not a file). */
export function fileOfRecord(record: RecordLike): string | null {
  const v = currentVersionOf(record);
  return v === undefined ? null : fileOfVersion(v);
}

// ---- sidecars ------------------------------------------------------------

/** One `.tlasset` sidecar. */
export interface SidecarDoc {
  tlasset: 1 | typeof SIDECAR_FORMAT_PRE_ADDRESS | typeof SIDECAR_FORMAT;
  id: string;
  kind: string;
  /** How the file is imported (the settings digest of the import cache is taken over these). */
  importSettings: Record<string, unknown>;
  /** Labels a script may load the asset by (the record's). */
  labels: string[];
  /** The name scripts may load the asset by; null: none. */
  address: string | null;
  /** The asset's catalog record (format 2): what the project holds of it. */
  record?: Record<string, unknown>;
}

export function sidecarPath(file: string): string {
  return `${file}${SIDECAR_SUFFIX}`;
}

/** The file a sidecar path stands next to (null: not a sidecar). */
export function fileOfSidecar(path: string): string | null {
  return path.endsWith(SIDECAR_SUFFIX) && path.length > SIDECAR_SUFFIX.length ? path.slice(0, -SIDECAR_SUFFIX.length) : null;
}

/**
 * The import settings of a record's current version, as the sidecar states
 * them: a conversion (FBX to GLB, PNG/JPEG to KTX2 with its encoding), a
 * packed texture's sources (by id and file), and the model options.
 */
export function importSettingsOf(record: RecordLike): Record<string, unknown> {
  const v = currentVersionOf(record);
  const out: Record<string, unknown> = {};
  if (v?.convertedFrom !== undefined) {
    const c = v.convertedFrom;
    if (c.encoding !== undefined) out['ktx2'] = c.encoding;
    else out['convert'] = { from: c.format, to: 'glb' };
    out['converter'] = `${c.converter.name}@${c.converter.version}`;
  }
  if (v?.packedFrom !== undefined) {
    const p = v.packedFrom;
    out['packed'] = {
      encoding: p.encoding,
      converter: `${p.converter.name}@${p.converter.version}`,
      layers: p.layers.map((layer) =>
        layer.map((c) => ('value' in c ? { value: c.value } : { id: c.assetId, channel: c.channel })),
      ),
      // The layers encoded again from a lossy KTX2 (numbered from 1), for a person reading the file.
      ...(p.reencoded?.includes(true) === true ? { reencodedLayers: p.reencoded.flatMap((r, i) => (r ? [i + 1] : [])) } : {}),
    };
  }
  if (record.vertexColors !== undefined) out['vertexColors'] = record.vertexColors;
  if (record.materials !== undefined) out['materials'] = { ...record.materials };
  if (record.clipsFor !== undefined) out['clipsFor'] = record.clipsFor;
  if (record.partFor !== undefined) out['partFor'] = record.partFor;
  // A model's own LOD switch points and cull size (absent: the engine's defaults).
  if (record.lod !== undefined) out['lod'] = { ...(record.lod.screenSizes !== undefined ? { screenSizes: [...record.lod.screenSizes] } : {}), ...(record.lod.cullSize !== undefined ? { cullSize: record.lod.cullSize } : {}) };
  // The collision capsule a player made from the model starts with.
  if (record.capsule !== undefined) out['capsule'] = { ...record.capsule, ...(record.capsule.offset !== undefined ? { offset: [...record.capsule.offset] } : {}) };
  // What of a model hides what is behind it for occlusion culling (absent: auto).
  if (record.occluder !== undefined) out['occluder'] = record.occluder;
  // An audio file's load settings as the game uses them (the record stores only a changed one).
  if (record.kind === 'audio') Object.assign(out, audioLoadOf(record));
  // A texture with a mip chain to stream says whether it streams (the record stores only a chosen value).
  if (record.kind === 'texture' && textureHasStreamableChain(v?.metrics)) out['streaming'] = textureStreamingOf(record);
  return out;
}

/** A record's sidecar. */
export function sidecarOf(record: RecordLike): SidecarDoc {
  return {
    tlasset: SIDECAR_FORMAT,
    id: record.assetId,
    kind: record.kind ?? 'model',
    importSettings: importSettingsOf(record),
    labels: [...((record as { labels?: string[] }).labels ?? [])],
    address: (record as { address?: string }).address ?? null,
    record: record as unknown as Record<string, unknown>,
  };
}

/** A sidecar's bytes (the project-file layout: a diff shows one line per changed item). */
export function sidecarBytes(doc: SidecarDoc): Uint8Array {
  return new TextEncoder().encode(`${layoutProjectJson(doc)}\n`);
}

/** Parse a sidecar; null when it is not one this build reads. */
export function parseSidecar(bytes: Uint8Array): SidecarDoc | null {
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const d = v as Record<string, unknown>;
  if ((d['tlasset'] !== 1 && d['tlasset'] !== SIDECAR_FORMAT_PRE_ADDRESS && d['tlasset'] !== SIDECAR_FORMAT) || typeof d['id'] !== 'string' || typeof d['kind'] !== 'string') return null;
  const labels = Array.isArray(d['labels']) ? d['labels'].filter((x): x is string => typeof x === 'string') : [];
  const settings = typeof d['importSettings'] === 'object' && d['importSettings'] !== null && !Array.isArray(d['importSettings']) ? (d['importSettings'] as Record<string, unknown>) : {};
  const record = d['tlasset'] !== 1 && typeof d['record'] === 'object' && d['record'] !== null && !Array.isArray(d['record']) ? (d['record'] as Record<string, unknown>) : undefined;
  return { tlasset: d['tlasset'], id: d['id'], kind: d['kind'], importSettings: settings, labels, address: typeof d['address'] === 'string' ? d['address'] : null, ...(record !== undefined ? { record } : {}) };
}

// ---- game-folder files ---------------------------------------------------

type Core = { ops: WriteOps; content: ContentConfig };

/**
 * Writes of data made again when missing or stale (the import cache's
 * headers): still write-then-rename, but not flushed to disk one by one, so
 * importing a thousand files does not wait on a thousand flushes. A crash can
 * lose such a write, never tear the project's own files.
 */
export function rebuildable(core: Core): Core {
  return { ...core, ops: { ...core.ops, fsyncFile: () => undefined, fsyncDir: () => undefined } };
}

function within(parent: string, child: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

/**
 * Make the folders of a game-folder path (every existing one a real folder
 * inside the game folder, never the project's own files) and return the
 * absolute target, or why it cannot be written.
 */
function prepareTarget(ctx: ContentContext, rel: string, create = true): { ok: true; abs: string; dir: string } | { ok: false; error: CommandError } {
  if (!isValidSourcePath(rel)) return { ok: false, error: pathRejected(rel, 'an asset path is relative to the game folder, with forward slashes') };
  const segs = rel.split('/');
  if (segs.some((seg) => seg.toLowerCase() === '.git')) return { ok: false, error: pathRejected(rel, '.git/ is not an asset folder') };
  // Hidden folders hold tools' state (.thirdlight, .git, editor settings), never assets.
  if (segs.slice(0, -1).some((seg) => seg.startsWith('.'))) return { ok: false, error: pathRejected(rel, 'a hidden folder is not an asset folder') };
  const root = assetRoot(ctx);
  if (isProjectOwnTop(ctx, segs[0]!)) {
    return { ok: false, error: pathRejected(rel, `${segs[0]!} holds the project's own files, not assets`) };
  }
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch {
    return { ok: false, error: pathRejected(rel, 'the game folder is unavailable') };
  }
  let realProject: string | null = null;
  if (ctx.gameFolder != null) {
    try {
      realProject = realpathSync(ctx.dir);
    } catch {
      realProject = null;
    }
  }
  let cur = root;
  for (const seg of segs.slice(0, -1)) {
    cur = join(cur, seg);
    try {
      const st = lstatSync(cur);
      if (st.isSymbolicLink()) {
        const real = realpathSync(cur);
        if (!within(realRoot, real) || (realProject !== null && within(realProject, real))) return { ok: false, error: pathRejected(rel, `${rel} leads out of the game folder`) };
        if (!statSync(real).isDirectory()) return { ok: false, error: pathRejected(rel, `${seg} is not a folder`) };
      } else if (!st.isDirectory()) {
        return { ok: false, error: pathRejected(rel, `${seg} is not a folder`) };
      }
    } catch {
      if (!create) continue;
      try {
        mkdirSync(cur, { mode: 0o755 });
      } catch {
        return { ok: false, error: contentPublishFailed('write') };
      }
    }
  }
  const abs = join(root, ...segs);
  try {
    if (lstatSync(abs).isSymbolicLink()) return { ok: false, error: pathRejected(rel, `${rel} is a symlink; the editor does not write through it`) };
  } catch {
    // absent: fine
  }
  return { ok: true, abs, dir: dirname(abs) };
}

/**
 * Whether files may be written into a folder of the game folder: a relative
 * path inside it (no `..`, no symlink leading out), not a hidden folder and
 * not the project's own files. The folder need not exist yet.
 */
export function checkAssetFolder(ctx: ContentContext, folder: string): { ok: true } | { ok: false; error: CommandError } {
  if (folder === '') return { ok: false, error: pathRejected(folder, 'name a folder inside the game folder, e.g. assets') };
  const t = prepareTarget(ctx, `${folder}/file`, false);
  if (!t.ok) return { ok: false, error: { ...t.error, message: t.error.message.split(`${folder}/file`).join(folder) } as CommandError };
  return { ok: true };
}

/** Whether a file may be written at a game-folder path (its folders need not exist yet); nothing is made. */
export function checkGamePath(ctx: ContentContext, rel: string): { ok: true } | { ok: false; error: CommandError } {
  const t = prepareTarget(ctx, rel, false);
  return t.ok ? { ok: true } : t;
}

/** Whether anything (a file, a folder, a link) is at a game-folder path. */
export function gamePathTaken(ctx: Pick<ContentContext, 'gameFolder' | 'dir'>, rel: string): boolean {
  try {
    lstatSync(join(assetRoot(ctx), ...rel.split('/')));
    return true;
  } catch {
    return false;
  }
}

/** Whether a game-folder path is a real folder (not a link). */
export function isGameFolder(ctx: Pick<ContentContext, 'gameFolder' | 'dir'>, rel: string): boolean {
  try {
    return lstatSync(rel === '' ? assetRoot(ctx) : join(assetRoot(ctx), ...rel.split('/'))).isDirectory();
  } catch {
    return false;
  }
}

/** Write one game-folder file (write then rename). */
export function writeGameFile(core: Core, ctx: ContentContext, rel: string, bytes: Uint8Array): { ok: true } | { ok: false; error: CommandError } {
  const t = prepareTarget(ctx, rel);
  if (!t.ok) return t;
  const free = core.content.freeSpaceBytes(t.dir);
  if (free - bytes.length < core.content.deviceSpaceReserveBytes) {
    return { ok: false, error: contentQuotaExceeded('device_space', free, core.content.deviceSpaceReserveBytes, bytes.length) };
  }
  const wr = writeAtomic({ dir: t.dir, target: t.abs, bytes, allowedPreHashes: [], previousHash: null, ops: core.ops });
  if (wr.ok) return { ok: true };
  return { ok: false, error: contentPublishFailed('write', wr.failed?.onDiskState, wr.failed?.errno) };
}

/** The bytes of a game-folder file, or null when it is absent or cannot be read. */
export function readGameFile(ctx: ContentContext, rel: string): Uint8Array | null {
  const r = resolveProjectFile(ctx, rel);
  if (!r.ok) return null;
  const b = readBlobBytes(r.real);
  return b.ok ? b.bytes : null;
}

/** Whether a regular file is at a game-folder path. */
export function gameFileExists(ctx: ContentContext, rel: string): boolean {
  const r = resolveProjectFile(ctx, rel);
  return r.ok;
}

/** Remove a game-folder file (never the project's own files; a missing file is fine). */
export function removeGameFile(ctx: ContentContext, rel: string): void {
  const r = resolveProjectFile(ctx, rel);
  if (!r.ok) return;
  try {
    unlinkSync(join(assetRoot(ctx), ...rel.split('/')));
  } catch {
    // best effort: a file that cannot be removed stays (the refresh reports it)
  }
}

/** Remove a folder when it and its subfolders hold no file (returns whether it went). */
export function removeEmptyFolder(ctx: Pick<ContentContext, 'gameFolder' | 'dir'>, rel: string): boolean {
  const abs = join(assetRoot(ctx), ...rel.split('/'));
  let names: string[];
  try {
    names = readdirSync(abs);
  } catch {
    return false;
  }
  let empty = true;
  for (const name of names) {
    let st;
    try {
      st = lstatSync(join(abs, name));
    } catch {
      empty = false;
      continue;
    }
    if (!st.isDirectory() || !removeEmptyFolder(ctx, `${rel}/${name}`)) empty = false;
  }
  if (!empty) return false;
  try {
    rmdirSync(abs);
    return true;
  } catch {
    return false;
  }
}

/** Move a game-folder file to another path in it (its folders are made). */
export function moveGameFile(ctx: ContentContext, from: string, to: string): boolean {
  const src = resolveProjectFile(ctx, from);
  if (!src.ok) return false;
  const t = prepareTarget(ctx, to);
  if (!t.ok) return false;
  try {
    lstatSync(t.abs);
    return false;
  } catch {
    // the target is free
  }
  try {
    renameSync(join(assetRoot(ctx), ...from.split('/')), t.abs);
    return true;
  } catch {
    return false;
  }
}

// ---- held bytes -----------------------------------------------------------

function heldDir(ctx: ContentContext): string {
  return join(ctx.thirdlightDir, 'held');
}

/** Keep bytes by their digest until a command files them (or an undo puts them back). */
export function holdBytes(core: Core, ctx: ContentContext, bytes: Uint8Array): { ok: true; digest: string } | { ok: false; error: CommandError } {
  const digest = sha256HexNative(bytes);
  const dir = heldDir(ctx);
  const target = join(dir, digest);
  const existing = readBlobBytes(target);
  if (existing.ok && sha256HexNative(existing.bytes) === digest) {
    touch(target);
    return { ok: true, digest };
  }
  try {
    mkdirSync(dir, { recursive: true, mode: 0o755 });
  } catch {
    return { ok: false, error: contentPublishFailed('write') };
  }
  const free = core.content.freeSpaceBytes(dir);
  if (free - bytes.length < core.content.deviceSpaceReserveBytes) {
    return { ok: false, error: contentQuotaExceeded('device_space', free, core.content.deviceSpaceReserveBytes, bytes.length) };
  }
  const wr = writeAtomic({ dir, target, bytes, allowedPreHashes: [], previousHash: null, ops: core.ops });
  if (!wr.ok) return { ok: false, error: contentPublishFailed('write', wr.failed?.onDiskState, wr.failed?.errno) };
  return { ok: true, digest };
}

/** Whether bytes with this digest are held (checked against the file's own digest). */
export function isHeld(ctx: ContentContext, digest: string): boolean {
  return DIGEST_RE.test(digest) && fileDigest(ctx, join(heldDir(ctx), digest)) === digest;
}

/** Held bytes with this digest (verified), or null. */
export function readHeld(ctx: ContentContext, digest: string): Uint8Array | null {
  if (!DIGEST_RE.test(digest)) return null;
  const r = readBlobBytes(join(heldDir(ctx), digest));
  if (!r.ok || sha256HexNative(r.bytes) !== digest) return null;
  return r.bytes;
}

/**
 * Take a game-folder file into the held bytes, so an undo can put it back.
 *
 * The file is renamed there, not copied: deleting thousands of files reads
 * and writes none of them. Its times are set first (the retention counts
 * from now), to a moment old enough that its digest stays trusted. A file
 * that cannot be renamed (another file system, a link, a file with a second
 * name, times that are not ours to set) is copied, then removed.
 *
 * `held` is the digest it is kept under; null: there was no file.
 */
export function holdGameFile(core: Core, ctx: ContentContext, rel: string): { ok: true; held: string | null } | { ok: false; error: CommandError } {
  const r = resolveProjectFile(ctx, rel);
  if (!r.ok) return { ok: true, held: null };
  try {
    const st = lstatSync(join(assetRoot(ctx), ...rel.split('/')));
    const digest = st.isFile() && st.nlink === 1 ? fileDigest(ctx, r.real) : null;
    if (digest !== null) {
      const dir = heldDir(ctx);
      mkdirSync(dir, { recursive: true, mode: 0o755 });
      const target = join(dir, digest);
      const at = new Date(Date.now() - 2 * STAMP_RACY_MS);
      utimesSync(r.real, at, at);
      renameSync(r.real, target);
      rememberDigest(ctx, target, digest);
      return { ok: true, held: digest };
    }
  } catch {
    // copied below
  }
  const bytes = readGameFile(ctx, rel);
  if (bytes === null) return { ok: true, held: null };
  const held = holdBytes(core, ctx, bytes);
  if (!held.ok) return held;
  removeGameFile(ctx, rel);
  return { ok: true, held: held.digest };
}

/**
 * Put bytes back as a game-folder file: the held file renamed back, else (its
 * bytes went back to another file that had the same ones) a copy of
 * `elsewhere`, a game-folder file that has them. Null: done; else why not.
 */
export function putHeld(core: Core, ctx: ContentContext, rel: string, digest: string, elsewhere: string | null): string | null {
  const t = prepareTarget(ctx, rel);
  if (!t.ok) return t.error.message;
  const held = join(heldDir(ctx), digest);
  if (fileDigest(ctx, held) === digest) {
    try {
      renameSync(held, t.abs);
      rememberDigest(ctx, realpathSync.native(t.abs), digest);
      return null;
    } catch {
      // another file system: written below
    }
  }
  const bytes = readHeld(ctx, digest) ?? (elsewhere === null ? null : readGameFile(ctx, elsewhere));
  if (bytes === null) return 'its bytes are no longer held';
  const w = writeGameFile(core, ctx, rel, bytes);
  return w.ok ? null : w.error.message;
}

/**
 * Put new bytes in a game-folder file's place, while it still holds `over`:
 * what was there is held first, so an undo puts it back, and so can whoever
 * wrote it (`putBackReplaced`).
 */
export function replaceGameFile(core: Core, ctx: ContentContext, rel: string, bytes: Uint8Array, over: string): { ok: true } | { ok: false; error: CommandError } {
  const there = readGameFile(ctx, rel);
  if (there === null || sha256HexNative(there) !== over) return { ok: false, error: pathRejected(rel, `${rel} no longer holds what it is to replace`) };
  const held = holdBytes(core, ctx, there);
  return held.ok ? writeGameFile(core, ctx, rel, bytes) : held;
}

/** Take a replacement back: the held bytes `had` in the file's place again, while it still holds what was `written` (one changed since is the user's). */
export function putBackReplaced(core: Core, ctx: ContentContext, rel: string, written: string, had: string): void {
  if (digestOfGameFile(ctx, rel) === written) putHeld(core, ctx, rel, had, null);
}

/** Renew a file's or folder's time: what is asked for again is kept as long as what was just written (held bytes, leftovers.ts). */
export function touch(path: string): void {
  try {
    const now = new Date();
    utimesSync(path, now, now);
  } catch {
    // best effort
  }
}

/** Drop held bytes older than the retention (at open). */
export function cleanupHeld(thirdlightDir: string, nowMs: number): number {
  const dir = join(thirdlightDir, 'held');
  let removed = 0;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    const p = join(dir, name);
    try {
      if (nowMs - statSync(p).mtimeMs > HELD_RETENTION_MS || !DIGEST_RE.test(name)) {
        rmSync(p, { force: true });
        removed += 1;
      }
    } catch {
      // best effort
    }
  }
  return removed;
}

// ---- the import cache ------------------------------------------------------

/** What an importer made from a file is keyed by the file's digest, the importer and its version, and the settings. */
export interface ImportKey {
  readonly sourceDigest: string;
  readonly importer: string;
  readonly importerVersion: string;
  readonly settings: Readonly<Record<string, unknown>>;
  /**
   * What it is assembled of, when that is several files (a texture array, a
   * decal page): their digests. `sourceDigest` is then no file's, and the
   * entry says by this list whether anything still uses it (leftovers.ts).
   * No part of the key.
   */
  readonly madeOf?: readonly string[];
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (typeof v === 'object' && v !== null) {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/** The settings digest of a key (the importer and its version included). */
export function settingsDigest(key: ImportKey): string {
  return createHash('sha256').update(canonical({ importer: key.importer, version: key.importerVersion, settings: key.settings })).digest('hex');
}

const IMPORTER_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** The cache folder of one key (relative parts under the project folder), or null for a malformed key. */
export function importCacheSegments(key: ImportKey): string[] | null {
  if (!DIGEST_RE.test(key.sourceDigest) || !IMPORTER_RE.test(key.importer) || !IMPORTER_RE.test(key.importerVersion)) return null;
  return [...IMPORT_CACHE_SEGMENTS, key.sourceDigest, `${key.importer}-${key.importerVersion}-${settingsDigest(key).slice(0, 16)}`];
}

/** The import key of a converted version (its original, the converter and the encoding). */
export function importKeyOfConverted(c: ConvertedLike): ImportKey {
  // A GLB whose images were extracted, an FBX made a GLB, either with levels generated; an image encoded to KTX2.
  const model = { ...(c.format === 'glb' ? { extract: 'images' } : { to: 'glb' }), ...(c.lods !== undefined ? { lods: c.lods.join(',') } : {}) };
  return { sourceDigest: c.sourceDigest, importer: c.converter.name, importerVersion: c.converter.version, settings: c.encoding !== undefined ? { ktx2: c.encoding } : model };
}

/** The file name of an imported artifact (the digest of what the importer made). */
function artifactName(digest: string): string {
  return `${digest}.bin`;
}

/** Where the import cache keeps what an importer made, without looking (null: the key is malformed). */
export function importedArtifactFile(dir: string, key: ImportKey, digest: string): string | null {
  const segs = importCacheSegments(key);
  return segs === null || !DIGEST_RE.test(digest) ? null : join(dir, ...segs, artifactName(digest));
}

/** The list in the entry of something assembled (`ImportKey.madeOf`). */
const MADE_OF_NAME = 'made-of.json';

/** Say in an entry what it was assembled of (one that could not be written is written when the entry is next found). */
function noteMadeOf(dir: string, madeOf: readonly string[]): void {
  const tmp = join(dir, `.${MADE_OF_NAME}.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify([...new Set(madeOf)]));
    renameSync(tmp, join(dir, MADE_OF_NAME));
  } catch {
    // a cache: the entry only stays longer than it is used
  }
}

/** What an entry says it was assembled of (null: it does not say). */
export function readMadeOf(dir: string): string[] | null {
  try {
    const list: unknown = JSON.parse(readFileSync(join(dir, MADE_OF_NAME), 'utf8'));
    return Array.isArray(list) && list.every(isDigest) ? list : null;
  } catch {
    return null;
  }
}

/**
 * An entry found or written counts as new, and so does what else is kept of the
 * same file: the command that names it may be still to come. An assembled one
 * from before the lists says from now on what it is made of.
 */
function renewImported(dir: string, key: ImportKey): void {
  if (key.madeOf !== undefined && !existsSync(join(dir, MADE_OF_NAME))) noteMadeOf(dir, key.madeOf);
  touch(dir);
  touch(dirname(dir));
}

/** Store what an importer made (write-once by digest; an existing entry is kept). */
export function writeImported(core: Core, ctx: ContentContext, key: ImportKey, bytes: Uint8Array): { ok: true; digest: string } | { ok: false; error: CommandError } {
  const segs = importCacheSegments(key);
  if (segs === null) return { ok: false, error: pathRejected('', 'the import cache key is malformed') };
  const digest = sha256HexNative(bytes);
  const dir = join(ctx.dir, ...segs);
  const target = join(dir, artifactName(digest));
  const existing = readBlobBytes(target);
  if (existing.ok && sha256HexNative(existing.bytes) === digest) {
    renewImported(dir, key);
    return { ok: true, digest };
  }
  try {
    mkdirSync(dir, { recursive: true, mode: 0o755 });
  } catch {
    return { ok: false, error: contentPublishFailed('write') };
  }
  const wr = writeAtomic({ dir, target, bytes, allowedPreHashes: [], previousHash: null, ops: core.ops });
  if (!wr.ok) return { ok: false, error: contentPublishFailed('write', wr.failed?.onDiskState, wr.failed?.errno) };
  renewImported(dir, key);
  return { ok: true, digest };
}

/** What an importer made, verified against the recorded digest; null when the cache does not hold it. */
export function readImported(ctx: ContentContext, key: ImportKey, digest: string): Uint8Array | null {
  const segs = importCacheSegments(key);
  if (segs === null || !DIGEST_RE.test(digest)) return null;
  const r = readBlobBytes(join(ctx.dir, ...segs, artifactName(digest)));
  if (!r.ok || sha256HexNative(r.bytes) !== digest) return null;
  return r.bytes;
}

/** Where the cache keeps an artifact (null: a malformed key or digest, or the cache does not hold it). */
export function importedArtifactPath(ctx: ContentContext, key: ImportKey, digest: string): string | null {
  const segs = importCacheSegments(key);
  if (segs === null || !DIGEST_RE.test(digest)) return null;
  const path = join(ctx.dir, ...segs, artifactName(digest));
  try {
    const st = lstatSync(path);
    return st.isFile() ? realpathSync(path) : null;
  } catch {
    return null;
  }
}

/**
 * The one artifact the cache keeps under a key, found without knowing its
 * digest (its name): for what an importer derives from several files (a
 * texture array assembled from per-layer slots), keyed by all their digests.
 * Null when the cache holds none. Sending the file verifies its bytes.
 */
export function locateImportedByKey(ctx: ContentContext, key: ImportKey): { digest: string; byteLength: number; real: string } | null {
  const segs = importCacheSegments(key);
  if (segs === null) return null;
  const dir = join(ctx.dir, ...segs);
  try {
    for (const name of readdirSync(dir)) {
      const m = /^([0-9a-f]{64})\.bin$/.exec(name);
      if (m === null) continue;
      const path = join(dir, name);
      const st = lstatSync(path);
      if (!st.isFile()) continue;
      renewImported(dir, key);
      return { digest: m[1]!, byteLength: st.size, real: realpathSync(path) };
    }
  } catch {
    // no folder yet: nothing cached
  }
  return null;
}

/** Whether the cache holds an artifact (by size and name; a read verifies the bytes). */
export function hasImported(ctx: ContentContext, key: ImportKey, digest: string, byteLength: number): boolean {
  const segs = importCacheSegments(key);
  if (segs === null || !DIGEST_RE.test(digest)) return false;
  try {
    const st = statSync(join(ctx.dir, ...segs, artifactName(digest)));
    return st.isFile() && st.size === byteLength;
  } catch {
    return false;
  }
}

/** The inspected facts of a file (what a publish records), cached by the file's digest and the inspection asked. */
export interface ImportHeader {
  readonly kind: string;
  readonly sourceDigest: string;
  readonly sourceByteLength: number;
  readonly importRecipe: unknown;
  readonly metrics: unknown;
  /** A model's skins' joint names (empty: no bones; absent: a header written before they were recorded). */
  readonly skin?: readonly unknown[];
}

export function headerKey(sourceDigest: string, kind: string, toolchain: string): ImportKey {
  return { sourceDigest, importer: 'asset-pipeline', importerVersion: toolchain, settings: { kind } };
}

export function writeHeader(core: Core, ctx: ContentContext, key: ImportKey, header: ImportHeader): void {
  const segs = importCacheSegments(key);
  if (segs === null) return;
  const dir = join(ctx.dir, ...segs);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o755 });
    writeAtomic({ dir, target: join(dir, 'header.json'), bytes: new TextEncoder().encode(`${JSON.stringify(header)}\n`), allowedPreHashes: [], previousHash: null, ops: rebuildable(core).ops });
  } catch {
    // a cache: a failed write is only a later re-inspection
  }
}

export function readHeader(ctx: ContentContext, key: ImportKey): ImportHeader | null {
  const segs = importCacheSegments(key);
  if (segs === null) return null;
  const r = readBlobBytes(join(ctx.dir, ...segs, 'header.json'));
  if (!r.ok) return null;
  try {
    const h = JSON.parse(new TextDecoder().decode(r.bytes)) as ImportHeader;
    if (h.sourceDigest !== key.sourceDigest || typeof h.kind !== 'string' || typeof h.sourceByteLength !== 'number') return null;
    renewImported(join(ctx.dir, ...segs), key);
    return h;
  } catch {
    return null;
  }
}

// ---- file names -------------------------------------------------------------

const LEFT_BY_FILE_BROWSERS: ReadonlySet<string> = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

/** Whether a file is one an operating system's file browser leaves in a folder: nobody's work. */
export const isLeftByFileBrowser = (name: string): boolean => LEFT_BY_FILE_BROWSERS.has(name.toLowerCase());

/** A file name stem from an asset's name (letters, digits, `-`, `_`, `.`, spaces as `-`). */
export function fileStem(name: string, fallback: string): string {
  const s = name
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 96);
  return s.length > 0 ? s : fallback;
}

const PICTURE_FOLDER_SUFFIX = '_textures';

/** The folder an import writes a model's pictures to: beside the model's file, named after it. */
export function pictureFolderOf(folder: string, stem: string): string {
  return `${folder}/${stem}${PICTURE_FOLDER_SUFFIX}`;
}

/** Whether a folder has the name of one `pictureFolderOf` gives. */
export const isPictureFolderName = (folder: string): boolean => folder.endsWith(PICTURE_FOLDER_SUFFIX);

/** The file extension for bytes of a kind and format. */
export function extensionFor(kind: string, metrics: unknown, convertedFormat?: string): string {
  if (convertedFormat !== undefined) return convertedFormat === 'jpeg' ? 'jpg' : convertedFormat;
  const format = typeof metrics === 'object' && metrics !== null ? (metrics as { format?: unknown }).format : undefined;
  if (kind === 'model') return 'glb';
  if (kind === 'audio') return format === 'ogg-vorbis' ? 'ogg' : format === 'ogg-opus' ? 'opus' : typeof format === 'string' ? format : 'wav';
  if (kind === 'texture') return format === 'jpeg' ? 'jpg' : typeof format === 'string' ? format : 'png';
  if (kind === 'font') return typeof format === 'string' ? format : 'ttf';
  return 'bin';
}

/**
 * A free path `<folder>/<stem>.<ext>` (then `<stem>-2.<ext>`, …): no file is
 * there and no other asset names it (compared without case, so the project
 * moves between case-sensitive and case-insensitive disks).
 */
export function allocateAssetPath(ctx: ContentContext, taken: ReadonlySet<string>, folder: string, stem: string, ext: string): string {
  for (let n = 1; ; n += 1) {
    const rel = `${folder}/${n === 1 ? stem : `${stem}-${n}`}.${ext}`;
    if (taken.has(rel.toLowerCase())) continue;
    let present = false;
    try {
      lstatSync(join(assetRoot(ctx), ...rel.split('/')));
      present = true;
    } catch {
      present = false;
    }
    if (!present) return rel;
  }
}

/** Every game-folder path the catalog's assets name (lowercase), and their sidecars'. */
export function takenPaths(content: ContentCatalogV4 | null): Set<string> {
  const out = new Set<string>();
  for (const a of (content?.assets ?? []) as unknown as RecordLike[]) {
    for (const v of a.versions) {
      const f = fileOfVersion(v);
      if (f !== null) out.add(f.toLowerCase());
    }
  }
  return out;
}

// ---- keeping the game folder in step with the catalog ------------------------

/** One asset record a change replaced (null: none before / none after); `removed`: a delete, which takes the file too. */
export interface AssetRecordChange {
  previous: RecordLike | null;
  next: RecordLike | null;
  removed: boolean;
}

/** The asset records a change replaced (empty when the change is not about assets), from the catalogs before and after it. */
function assetChangesOf(change: ChangeData, before: ContentCatalogV4 | null, after: ContentCatalogV4 | null): AssetRecordChange[] {
  // A batch delete names the assets by id: gone from the catalog before it, back in the one after its undo.
  if (change.type === 'deleteResources') {
    const named = (lists: readonly KindIds[], catalog: ContentCatalogV4 | null): RecordLike[] => {
      const ids = new Set(lists.filter((l) => l.kind === 'asset').flatMap((l) => l.ids));
      return ids.size === 0 ? [] : ((catalog?.assets ?? []) as unknown as RecordLike[]).filter((a) => ids.has(a.assetId));
    };
    return [...named(change.removed, before).map((r) => ({ previous: r, next: null, removed: true })), ...named(change.restored, after).map((r) => ({ previous: null, next: r, removed: false }))];
  }
  // An update of many assets: each against its record before, its added textures' files left where they are by an undo.
  if (change.type === 'updateAssets') {
    const ids = new Set([...change.updated.map((r) => r.assetId), ...change.removed]);
    const was = new Map(((before?.assets ?? []) as unknown as RecordLike[]).filter((a) => ids.has(a.assetId)).map((a) => [a.assetId, a]));
    return [
      ...change.updated.map((r) => ({ previous: was.get(r.assetId) ?? null, next: r as unknown as RecordLike, removed: false })),
      ...change.added.map((r) => ({ previous: null, next: r as unknown as RecordLike, removed: false })),
      ...change.removed.map((id) => ({ previous: was.get(id) ?? null, next: null, removed: false })),
    ];
  }
  const c = change as unknown as { type: string; previous?: RecordLike | null; next?: RecordLike | null; added?: RecordLike[]; removed?: RecordLike[] };
  if (c.type === 'publishAsset' || c.type === 'setAssetOptions') return [{ previous: c.previous ?? null, next: c.next ?? null, removed: false }];
  if (c.type === 'removeAsset') return [{ previous: c.previous ?? null, next: null, removed: true }];
  // A folder import (and its undo, which only forgets the assets: their files stay).
  if (c.type === 'importAssets') {
    return [...(c.removed ?? []).map((r) => ({ previous: r, next: null, removed: false })), ...(c.added ?? []).map((r) => ({ previous: null, next: r, removed: false }))];
  }
  return [];
}

function sidecarAt(ctx: ContentContext, file: string): SidecarDoc | null {
  const b = readGameFile(ctx, sidecarPath(file));
  return b === null ? null : parseSidecar(b);
}

/**
 * After a committed command: bring the game folder in step with what the
 * change did to the asset records.
 *
 * - a delete (`removeAsset`, `deleteResources`, also their redo) takes the
 *   files out (they are held, so an undo puts them back), each unless
 *   another asset still names it;
 * - an undone import only forgets the asset: the file stays;
 * - a record naming another path (a move, or a re-import from another file):
 *   a file still at the old path moves;
 * - the file must have the recorded bytes: if it does not and the bytes are
 *   held (an undone replace or delete), they are put back.
 *
 * The sidecars are not written here: they hold the records, and the
 * command's own transaction writes and removes them with the project files.
 *
 * Returns the problems found (never fatal: the command is committed; the
 * next file check repairs sidecars).
 */
export function syncAssetFiles(core: Core, ctx: ContentContext, change: ChangeData, contentBefore: ContentCatalogV4 | null, contentAfter: ContentCatalogV4 | null): string[] {
  const changes = assetChangesOf(change, contentBefore, contentAfter);
  if (changes.length === 0) return [];
  const problems: string[] = [];
  const named = takenPaths(contentAfter);
  // The files the records say hold each digest, listed when held bytes went back to a file that had the same ones.
  let byDigest: Map<string, string[]> | null = null;
  const withDigest = (digest: string): readonly string[] => {
    if (byDigest === null) {
      byDigest = new Map();
      for (const r of (contentAfter?.assets ?? []) as unknown as RecordLike[]) {
        const v = currentVersionOf(r);
        const file = fileOfRecord(r);
        if (v === undefined || file === null) continue;
        const d = fileFactsOfVersion(v).digest;
        const list = byDigest.get(d);
        if (list === undefined) byDigest.set(d, [file]);
        else list.push(file);
      }
    }
    return byDigest.get(digest) ?? [];
  };
  for (const c of changes) syncOne(core, ctx, c, named, withDigest, problems);
  return problems;
}

/** What a game-folder file's bytes hash to (null: no file, or one that cannot be read). */
function digestOfGameFile(ctx: ContentContext, rel: string): string | null {
  const r = resolveProjectFile(ctx, rel);
  return r.ok ? committedDigest(ctx, r.real) : null;
}

function syncOne(core: Core, ctx: ContentContext, c: AssetRecordChange, named: ReadonlySet<string>, withDigest: (digest: string) => readonly string[], problems: string[]): void {
  const prevFile = c.previous === null ? null : fileOfRecord(c.previous);
  const nextFile = c.next === null ? null : fileOfRecord(c.next);
  const stillNamed = (file: string): boolean => named.has(file.toLowerCase());
  if (c.next === null) {
    if (prevFile === null || !c.removed || stillNamed(prevFile)) return;
    const held = holdGameFile(core, ctx, prevFile);
    if (!held.ok) problems.push(`${prevFile} was kept: its bytes could not be held for undo (${held.error.message})`);
    return;
  }
  if (nextFile === null) return;
  if (prevFile !== null && prevFile !== nextFile && c.previous !== null) {
    if (gameFileExists(ctx, prevFile) && !gameFileExists(ctx, nextFile) && !stillNamed(prevFile)) {
      if (!moveGameFile(ctx, prevFile, nextFile)) problems.push(`${prevFile} could not be moved to ${nextFile}`);
    }
  }
  const v = currentVersionOf(c.next);
  if (v === undefined) return;
  const want = fileFactsOfVersion(v).digest;
  if (digestOfGameFile(ctx, nextFile) === want) return;
  // The recorded bytes: held, or in another file of the project (two assets with the same bytes, both deleted and put back).
  const held = isHeld(ctx, want);
  const elsewhere = held ? null : (withDigest(want).find((f) => f !== nextFile && digestOfGameFile(ctx, f) === want) ?? null);
  // Neither: the file stays as it is, and the file check reports it.
  if (!held && elsewhere === null) return;
  const kept = holdGameFile(core, ctx, nextFile);
  const why = kept.ok ? putHeld(core, ctx, nextFile, want, elsewhere) : kept.error.message;
  if (why !== null) problems.push(`${nextFile} could not be restored: ${why}`);
}

// ---- finding sidecars ---------------------------------------------------------

/**
 * Every sidecar in the game folder, by asset id (a file moved outside the
 * editor is found by its sidecar). Only sidecars whose file is there count.
 * The project's own files are not searched.
 */
export function findSidecars(ctx: ContentContext, wanted?: ReadonlySet<string>): Map<string, string> {
  const root = assetRoot(ctx);
  const out = new Map<string, string>();
  let projectReal: string | null = null;
  try {
    projectReal = ctx.gameFolder != null ? realpathSync(ctx.dir) : null;
  } catch {
    projectReal = null;
  }
  const walk = (abs: string, rel: string, depth: number): void => {
    if (depth > MAX_FOLDER_DEPTH) return;
    let names: string[];
    try {
      names = readdirSync(abs);
    } catch {
      return;
    }
    for (const name of names) {
      if (isSkippedFolderName(name)) continue;
      const childRel = rel === '' ? name : `${rel}/${name}`;
      if (rel === '' && ctx.gameFolder == null && PROJECT_OWN_ENTRIES.has(name)) continue;
      const childAbs = join(abs, name);
      let st;
      try {
        st = lstatSync(childAbs);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (projectReal !== null && childAbs === ctx.dir) continue;
        walk(childAbs, childRel, depth + 1);
        continue;
      }
      if (!st.isFile() || !name.endsWith(SIDECAR_SUFFIX)) continue;
      const file = fileOfSidecar(childRel);
      if (file === null || !isValidSourcePath(file)) continue;
      const doc = sidecarAt(ctx, file);
      if (doc === null || (wanted !== undefined && !wanted.has(doc.id))) continue;
      if (!gameFileExists(ctx, file)) continue;
      if (!out.has(doc.id)) out.set(doc.id, file);
    }
  };
  walk(root, '', 0);
  return out;
}

// ---- filing uploaded bytes into the game folder -------------------------------

/** A PNG, JPEG or WebP encoded to KTX2 on import (its `encoding` names how). */
function isEncodedImage(c: ConvertedLike): boolean {
  return c.encoding !== undefined && (c.format === 'png' || c.format === 'jpeg' || c.format === 'webp');
}

function withoutKey(args: Record<string, unknown>, key: string): Record<string, unknown> {
  const out = { ...args };
  delete out[key];
  return out;
}

/** Where a publish's bytes go and how to take them back if the command fails after they were written. */
export interface Placement {
  /** The command's args with the path the workspace chose. */
  readonly args: Record<string, unknown>;
  /** Write the file (after the command's own checks passed); an error refuses the command. */
  write(): CommandError | null;
  /** Undo `write` (the command failed later): the previous bytes back, or the new file removed. */
  rollback(): void;
}

/**
 * A `publishAsset` of bytes uploaded to the backend names no file: they are
 * held by digest (`holdBytes`) and filed into the game folder here, at
 * `<folder>/<name>.<ext>` (the folder the user dropped them in, `assets` when
 * none is named; `checkAssetFolder` vets it first), or over the asset's own
 * file when a re-import names no folder and has the same kind of file. The chosen path goes into the command's args, so
 * the change, the history and the retry record all carry it. An FBX converted
 * to GLB files its original; an uploaded image encoded to KTX2 files only its
 * KTX2 (from the import cache), and the version is that KTX2 file as if it
 * were imported as it is: a game keeps no PNG beside its KTX2; a packed
 * texture files its KTX2. Null: nothing to file (a file already in the game
 * folder, or args the command itself refuses).
 */
export function planPlacement(core: Core, ctx: ContentContext, args: Record<string, unknown>, content: ContentCatalogV4 | null, readLegacyBlob: (digest: string) => Uint8Array | null, folder?: string): Placement | null {
  const conv0 = isPlainObject(args['convertedFrom']) ? (args['convertedFrom'] as unknown as ConvertedLike) : undefined;
  if (conv0 !== undefined ? conv0.sourcePath !== undefined : args['sourcePath'] !== undefined) return null;
  const encoded = conv0 !== undefined && isEncodedImage(conv0) && isDigest(args['sourceDigest']) ? conv0 : null;
  const conv = encoded !== null ? undefined : conv0;
  const fileDigest = conv !== undefined ? conv.sourceDigest : args['sourceDigest'];
  if (!isDigest(fileDigest) || typeof args['assetId'] !== 'string') return null;
  const bytes = encoded !== null ? readImported(ctx, importKeyOfConverted(encoded), fileDigest) : (readHeld(ctx, fileDigest) ?? readLegacyBlob(fileDigest));
  if (bytes === null) return null;
  const assetId = args['assetId'];
  const existing = assetRecordOf((content?.assets ?? []) as unknown as RecordLike[], assetId) ?? null;
  const kind = typeof args['kind'] === 'string' ? args['kind'] : (existing?.kind ?? 'model');
  const ext = encoded !== null ? 'ktx2' : extensionFor(kind, args['metrics'], conv?.format);
  const existingFile = existing !== null ? fileOfRecord(existing) : null;
  const name = typeof args['displayName'] === 'string' ? args['displayName'] : (existing?.displayName ?? assetId);
  const rel =
    folder === undefined && args['mode'] === 'reimport' && existingFile !== null && existingFile.toLowerCase().endsWith(`.${ext}`)
      ? existingFile
      : allocateAssetPath(ctx, takenPaths(content), folder ?? DEFAULT_ASSET_FOLDER, fileStem(name, assetId), ext);
  const placed = conv !== undefined ? { ...args, convertedFrom: { ...conv, sourcePath: rel } } : { ...withoutKey(args, 'convertedFrom'), sourcePath: rel };
  let previous: Uint8Array | null = null;
  let wrote = false;
  return {
    args: placed,
    write() {
      previous = readGameFile(ctx, rel);
      if (previous !== null && sha256HexNative(previous) === fileDigest) return null;
      if (previous !== null) {
        const held = holdBytes(core, ctx, previous);
        if (!held.ok) return held.error;
      }
      const w = writeGameFile(core, ctx, rel, bytes);
      if (!w.ok) return w.error;
      wrote = true;
      return null;
    },
    rollback() {
      if (!wrote) return;
      if (previous !== null) writeGameFile(core, ctx, rel, previous);
      else removeGameFile(ctx, rel);
    },
  };
}
