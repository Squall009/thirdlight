/**
 * What a project keeps on disk that nothing uses any more, and its removal.
 *
 * A brush stroke, a changed road or a published script stores its result as a
 * new file named by its digest (`sources/sha256/`), and every content a file
 * of the game ever had leaves what was made of it in the import cache. None of
 * that can go when its use ends: undo may put the use back.
 *
 * What stays is decided by names alone. A digest that stands anywhere in the
 * open project, in a step undo or redo can still take, in something prepared
 * for a command, or in a document on disk that the project did not take in, is
 * in use. So is whatever was written or asked for within the last day: a
 * buffer is uploaded before the command that names it. The rest leaves its
 * place within one turn of the event loop, with the names read again in that
 * same turn (`SetAside`), so nothing can come to need it in between.
 *
 * What was assembled of several files (a texture array, a decal page) is kept
 * under a digest no document names. Its entry lists what it is made of
 * (`ImportKey.madeOf`), and it is in use while all of that is.
 *
 * Not touched: the bytes undo holds of changed and deleted files, which have
 * a retention of their own (`cleanupHeld`). Only reported: pictures an earlier
 * update of a model left in the game folder. They are assets, so a
 * `deleteResources` takes them out, and undo puts them back.
 */
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { CommandError } from '@thirdlight/commands';
import { DIGEST_RE, isDigest, type ContentCatalogV4, type LeftoverCount, type LeftoverPicture, type Leftovers, type RemovedLeftovers } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';

import { currentVersionOf, fileFactsOfVersion, fileOfRecord, hasImported, HELD_RETENTION_MS, IMPORT_CACHE_SEGMENTS, importCacheSegments, importKeyOfConverted, readMadeOf, type ConvertedLike, type RecordLike } from './asset-files';
import { fileDigest, readSourceBlob, resolveProjectFile, type ContentContext } from './content-store';
import { contentPublishFailed, externalChangeUnreadable, externalChangeUnresolved, pathRejected, workspaceClosed } from './errors';
import { prepareFileDeletes } from './file-deletes';
import { importedPictures } from './import-made';
import { gameRel, scanResourceFiles } from './resource-files';
import { contentCtx, FILE_CHECK_SLICE_MS, inOpenSession, realDir, stampsOfSession } from './service-content';
import { pendingInfo, type Core, type ProjectSession } from './session';
import { gameRootOf } from './session-v4';
import { SetAside } from './set-aside';
import { absOf, displayPathOf, projectOwnSkip } from './store-v4';
import { writeAtomic } from './write';

/** What was written or asked for within this time is in use: as long as held bytes are kept. */
const LEFTOVER_AGE_MS = HELD_RETENTION_MS;
/**
 * How long an assembled entry that does not say what it is made of (one from
 * before the lists) is left alone after somebody agreed to the cleanup. A game
 * that still shows it adds the list meanwhile.
 */
const UNLISTED_KEEP_MS = 30 * 86_400_000;

/** The importers that assemble an entry of several files: a texture array of its layers, a decal page (or an array of pages) of its textures. */
export const SLOT_ARRAY_IMPORTER = 'texture-slots';
export const DECAL_PAGE_IMPORTER = 'decal-pages';

/** Where somebody's agreement is kept: with the project's own state, so a copy of the project asks again. */
const AGREEMENT_FILE = 'leftovers.json';

type Failed = { ok: false; error: CommandError };

// ---- what is named -------------------------------------------------------------

const DIGEST_IN_TEXT = /(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g;

function addTo<T>(lists: Map<string, T[]>, key: string, item: T): void {
  const list = lists.get(key);
  if (list === undefined) lists.set(key, [item]);
  else list.push(item);
}

/** The digests a project names, wherever they stand. */
class Named {
  readonly all = new Set<string>();
  /**
   * Those that are read from the stored copies: all but the digest of a file
   * in the game folder and the digest of what was made of one, which are read
   * there and in the import cache.
   */
  readonly stored = new Set<string>();
  /** Where in the game folder the files are, by their digest. */
  readonly files = new Map<string, string[]>();
  /** What was made of which file, and how, by the digest of what was made. */
  readonly made = new Map<string, { readonly from: ConvertedLike; readonly byteLength: number }[]>();
  private readonly seen = new Set<object>();

  text(text: string): void {
    if (text.length < 64) return;
    for (const [digest] of text.matchAll(DIGEST_IN_TEXT)) {
      this.all.add(digest);
      this.stored.add(digest);
    }
  }

  /** Every name in a document or an undo step (an object they share is read once). */
  value(value: unknown): void {
    const open: object[] = [];
    const push = (v: unknown): void => {
      if (typeof v === 'string') this.text(v);
      else if (typeof v === 'object' && v !== null) open.push(v);
    };
    push(value);
    for (let v = open.pop(); v !== undefined; v = open.pop()) {
      if (ArrayBuffer.isView(v) || this.seen.has(v)) continue;
      this.seen.add(v);
      if (v instanceof Map) {
        for (const [k, x] of v) {
          push(k);
          push(x);
        }
      } else if (Array.isArray(v) || v instanceof Set) for (const x of v as Iterable<unknown>) push(x);
      else this.record(v as Record<string, unknown>, push);
    }
  }

  private record(o: Record<string, unknown>, push: (v: unknown) => void): void {
    const { sourceDigest: digest, sourcePath, convertedFrom, sourceByteLength } = o;
    const conversion = isPlainObject(convertedFrom) && isPlainObject(convertedFrom['converter']) ? (convertedFrom as unknown as ConvertedLike) : null;
    const elsewhere = isDigest(digest) && (typeof sourcePath === 'string' || conversion !== null);
    for (const [k, v] of Object.entries(o)) {
      this.text(k);
      if (k !== 'sourceDigest' || !elsewhere) push(v);
    }
    if (!elsewhere) return;
    this.all.add(digest as string);
    if (conversion !== null) addTo(this.made, digest as string, { from: conversion, byteLength: Number(sourceByteLength) });
    else addTo(this.files, digest as string, sourcePath as string);
  }
}

/** What the open project names now, with the documents on disk that it did not take in (`onDisk`). */
function namedNow(s: ProjectSession, onDisk: Named): Named {
  const named = new Named();
  const content = s.v4!.content as ContentCatalogV4 & { behaviorTrust?: unknown };
  // Whose sources were agreed to once says nothing about what runs now.
  named.value({ ...content, behaviorTrust: null });
  named.value(s.v4!.scenes);
  named.value(s.history.entries);
  named.value([s.preparedImports, s.preparedUpdate, s.preparedPublishes, s.preparedResources, s.libraryStages]);
  for (const d of onDisk.all) {
    named.all.add(d);
    named.stored.add(d);
  }
  return named;
}

/** Lets other requests in whenever the work held the event loop for a slice. */
function slices(): () => Promise<void> | undefined {
  let since = performance.now();
  return () =>
    performance.now() - since < FILE_CHECK_SLICE_MS
      ? undefined
      : new Promise((resolve) =>
          setImmediate(() => {
            since = performance.now();
            resolve();
          }),
        );
}

/**
 * What documents on disk name beyond the open project: those it left out (two
 * of one id, a scene nobody lists), those changed outside the editor that it
 * did not take in yet, and the ones kept for a repair. One that cannot be
 * read may name anything, so nothing can be said to be unused then.
 */
async function namedOnDisk(core: Core, s: ProjectSession, pause: () => Promise<void> | undefined): Promise<{ named: Named } | { unreadable: string }> {
  const named = new Named();
  const gameRoot = gameRootOf(s);
  const known = s.v4!.files;
  const scan = scanResourceFiles(gameRoot, projectOwnSkip(s.dir, gameRoot));
  const scenes = filesUnder(join(s.dir, 'scenes')).filter((f) => f.endsWith('.json'));
  const rels = new Set([...known.keys(), ...[...scan.resources, ...scan.sidecars, ...scan.scenes].map(gameRel), ...scenes.map((f) => `scenes/${f}`)]);
  const decoder = new TextDecoder();
  for (const rel of rels) {
    const bytes = readIfThere(absOf(s.dir, gameRoot, rel), core);
    if (bytes === 'unreadable') return { unreadable: displayPathOf(rel) };
    const held = known.get(rel)?.bytes;
    if (bytes !== null && (held === undefined || Buffer.compare(held, bytes) !== 0)) named.text(decoder.decode(bytes));
    await pause();
  }
  const kept = join(s.thirdlightDir, 'recovery');
  for (const f of filesUnder(kept)) {
    const bytes = readIfThere(join(kept, f), core);
    if (bytes === 'unreadable') return { unreadable: `.thirdlight/recovery/${f}` };
    if (bytes !== null) named.text(decoder.decode(bytes));
    await pause();
  }
  return { named };
}

/** The files under a folder, by their path in it (`/` between folders); none when it is not there. */
function filesUnder(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true, recursive: true }).flatMap((e) => (e.isFile() ? [join(e.parentPath, e.name).slice(dir.length + 1).replace(/\\/g, '/')] : []));
  } catch {
    return [];
  }
}

/** A file's bytes; null: there is none. */
function readIfThere(path: string, core: Core): Uint8Array | null | 'unreadable' {
  try {
    return core.ops.readFile(path);
  } catch {
    return core.ops.fileExists(path) ? 'unreadable' : null;
  }
}

// ---- what is there -------------------------------------------------------------

/** One thing kept under a digest that nothing named when it was looked at. */
interface Item extends LeftoverCount {
  readonly digest: string;
  readonly path: string;
  /** What in it was assembled of several files: of which (null: it does not say), and the files that came of it. */
  readonly assembled: readonly { readonly madeOf: readonly string[] | null; readonly made: readonly string[] }[];
}

interface Look {
  readonly onDisk: Named;
  readonly stored: readonly Item[];
  /** Folders of the import cache: all that was made of one content. */
  readonly imported: readonly Item[];
  /** Entries of a content in use that a converter made another way than any record says. */
  readonly superseded: readonly Item[];
  /** Compiled scripts (`.thirdlight/derived`). */
  readonly compiled: readonly Item[];
}

/** The digests a store holds something under. */
function digestsIn(dir: string): string[] {
  try {
    return readdirSync(dir).filter((n) => DIGEST_RE.test(n));
  } catch {
    return [];
  }
}

function look(digest: string, path: string): Item {
  let files = 0;
  let bytes = 0;
  const assembled: { madeOf: string[] | null; made: string[] }[] = [];
  const walk = (at: string): void => {
    let st;
    let entries: string[] | null = null;
    try {
      st = lstatSync(at);
      if (st.isDirectory()) entries = readdirSync(at);
    } catch {
      return;
    }
    if (entries === null) {
      files += 1;
      bytes += st.size;
      return;
    }
    if (dirname(at) === path && [SLOT_ARRAY_IMPORTER, DECAL_PAGE_IMPORTER].some((i) => at.slice(path.length + 1).startsWith(`${i}-`))) {
      assembled.push({ madeOf: readMadeOf(at), made: entries.flatMap((n) => (n.endsWith('.bin') ? [n.slice(0, -4)] : [])) });
    }
    for (const n of entries) walk(join(at, n));
  };
  walk(path);
  return { digest, path, files, bytes, assembled };
}

const storedDir = (s: ProjectSession): string => realDir(join(s.dir, 'sources', 'sha256'));
const importedDir = (s: ProjectSession): string => realDir(join(s.dir, ...IMPORT_CACHE_SEGMENTS));

/** `<digest>/<entry>` of every conversion a record says. */
function conversionsOf(named: Named): Set<string> {
  return new Set([...named.made.values()].flat().flatMap(({ from }) => importCacheSegments(importKeyOfConverted(from))?.slice(-2).join('/') ?? []));
}

/** The other ways the converters of a content in use converted it once: `<digest>/<entry>`, by the same converter as a record's. */
function* otherConversions(named: Named, cache: string): Generator<{ digest: string; entry: string }> {
  const recorded = conversionsOf(named);
  const converters = new Map<string, Set<string>>();
  for (const { from } of [...named.made.values()].flat()) {
    const names = converters.get(from.sourceDigest);
    if (names === undefined) converters.set(from.sourceDigest, new Set([from.converter.name]));
    else names.add(from.converter.name);
  }
  for (const [digest, names] of converters) {
    let entries: string[] = [];
    try {
      entries = readdirSync(join(cache, digest));
    } catch {
      // nothing made of it is kept
    }
    for (const entry of entries) if ([...names].some((n) => entry.startsWith(`${n}-`) && /^\d/.test(entry.slice(n.length + 1))) && !recorded.has(`${digest}/${entry}`)) yield { digest, entry };
  }
}

/**
 * Whether the stored copy of a content that is read elsewhere is the last one:
 * no file of the game folder holds it any more, or the import cache lacks what
 * was converted (a project from before the cache reads it here then).
 */
function isLastCopy(ctx: ContentContext, named: Named, digest: string): boolean {
  const holdsIt = (path: string): boolean => {
    const file = resolveProjectFile(ctx, path);
    return file.ok && fileDigest(ctx, file.real) === digest;
  };
  const files = named.files.get(digest);
  return (files !== undefined && !files.some(holdsIt)) || named.made.get(digest)?.some((m) => !hasImported(ctx, importKeyOfConverted(m.from), digest, m.byteLength)) === true;
}

/** Everything the stores hold that nothing names now, with its size. */
async function lookAround(core: Core, s: ProjectSession): Promise<Look | { unreadable: string }> {
  const pause = slices();
  const disk = await namedOnDisk(core, s, pause);
  if ('unreadable' in disk) return disk;
  const named = namedNow(s, disk.named);
  const ctx = contentCtx(s);
  const all = async (list: Iterable<{ digest: string; path: string }>, kept: (digest: string) => boolean = () => false): Promise<Item[]> => {
    const items: Item[] = [];
    for (const { digest, path } of list) {
      if (!kept(digest)) items.push(look(digest, path));
      await pause();
    }
    return items;
  };
  const unnamed = (dir: string, names: ReadonlySet<string>): { digest: string; path: string }[] => digestsIn(dir).flatMap((digest) => (names.has(digest) ? [] : [{ digest, path: join(dir, digest) }]));
  const cache = importedDir(s);
  return {
    onDisk: disk.named,
    // A file nobody read yet is hashed for this; the removal asks again and has the answer at once.
    stored: await all(unnamed(storedDir(s), named.stored), (digest) => isLastCopy(ctx, named, digest)),
    imported: await all(unnamed(cache, named.all)),
    superseded: await all([...otherConversions(named, cache)].map(({ digest, entry }) => ({ digest, path: join(cache, digest, entry) }))),
    compiled: await all(unnamed(join(s.thirdlightDir, 'derived'), named.all)),
  };
}

/** What of a look nothing uses at this moment. */
function unusedNow(core: Core, s: ProjectSession, seen: Look): { stored: Item[]; converted: Item[]; compiled: Item[] } {
  const ctx = contentCtx(s);
  const named = namedNow(s, seen.onDisk);
  const now = core.content.now();
  const old = (i: Item): boolean => {
    try {
      return now - lstatSync(i.path).mtimeMs > LEFTOVER_AGE_MS;
    } catch {
      return false;
    }
  };
  const inUse = withAssembled(named.all, seen.imported, agreedLongAgo(s, now));
  const recorded = conversionsOf(named);
  return {
    stored: seen.stored.filter((i) => !named.stored.has(i.digest) && old(i) && !isLastCopy(ctx, named, i.digest)),
    converted: [...seen.imported.filter((i) => !inUse.has(i.digest) && old(i)), ...seen.superseded.filter((i) => !recorded.has(`${i.digest}/${i.path.slice(dirname(i.path).length + 1)}`) && old(i))],
    compiled: seen.compiled.filter((i) => !named.all.has(i.digest) && old(i)),
  };
}

/** The names, with what was assembled of them alone, and of that (pages, arrays of pages, an array's parts). `unlisted`: an entry that does not say what it is made of counts for nothing. */
function withAssembled(names: ReadonlySet<string>, items: readonly Item[], unlisted: boolean): Set<string> {
  const inUse = new Set(names);
  let open = items.flatMap((i) => i.assembled.map((a) => ({ digest: i.digest, ...a })));
  for (let before = -1; before !== open.length; ) {
    before = open.length;
    open = open.filter(({ digest, madeOf, made }) => {
      if (madeOf === null ? unlisted : !madeOf.every((d) => inUse.has(d))) return true;
      for (const d of [digest, ...made]) inUse.add(d);
      return false;
    });
  }
  return inUse;
}

const countOf = (items: readonly LeftoverCount[]): LeftoverCount => ({ files: items.reduce((n, i) => n + i.files, 0), bytes: items.reduce((n, i) => n + i.bytes, 0) });

// ---- the agreement -------------------------------------------------------------

function agreedAtOf(s: ProjectSession): string | null {
  try {
    const { agreedAt } = JSON.parse(readFileSync(join(s.thirdlightDir, AGREEMENT_FILE), 'utf8')) as { agreedAt?: unknown };
    return typeof agreedAt === 'string' && !Number.isNaN(Date.parse(agreedAt)) ? agreedAt : null;
  } catch {
    return null;
  }
}

function agreedLongAgo(s: ProjectSession, now: number): boolean {
  const at = agreedAtOf(s);
  return at !== null && now - Date.parse(at) > UNLISTED_KEEP_MS;
}

function agree(core: Core, s: ProjectSession): CommandError | null {
  if (agreedAtOf(s) !== null) return null;
  const bytes = new TextEncoder().encode(`${JSON.stringify({ agreedAt: new Date(core.content.now()).toISOString() })}\n`);
  const w = writeAtomic({ dir: s.thirdlightDir, target: join(s.thirdlightDir, AGREEMENT_FILE), bytes, allowedPreHashes: [], previousHash: null, ops: core.ops });
  return w.ok ? null : contentPublishFailed('write', w.failed?.onDiskState, w.failed?.errno);
}

// ---- pictures ------------------------------------------------------------------

/**
 * The pictures an earlier update of a model left in the game folder: an
 * import wrote them for the model (by where they are and what they are
 * called), no model draws with them, nobody changed them, and nothing else
 * uses them either.
 */
function leftPictures(core: Core, s: ProjectSession): LeftoverPicture[] {
  const ctx = contentCtx(s);
  const assets = s.v4!.content.assets as unknown as readonly RecordLike[];
  const models = assets.filter((a) => (a.kind ?? 'model') === 'model' && a.textures !== undefined);
  const drawn = new Set(models.flatMap((m) => Object.values(m.textures!)));
  const picturesOf = importedPictures(ctx, assets);
  const written = new Set(models.flatMap((m) => picturesOf(m).map((p) => p.id)));
  const left = new Map(
    assets.flatMap((a): [string, LeftoverPicture][] => {
      const v = currentVersionOf(a);
      const path = fileOfRecord(a);
      if (!written.has(a.assetId) || drawn.has(a.assetId) || a.currentVersion !== 1 || v === undefined || path === null) return [];
      const file = resolveProjectFile(ctx, path);
      const { digest, byteLength } = fileFactsOfVersion(v);
      return file.ok && fileDigest(ctx, file.real) === digest ? [[a.assetId, { assetId: a.assetId, name: a.displayName ?? a.assetId, path, bytes: byteLength }]] : [];
    }),
  );
  if (left.size === 0) return [];
  const read = (digest: string): Uint8Array | null => {
    const r = readSourceBlob(core, ctx, { digest });
    return r.ok ? r.bytes : null;
  };
  const goes = prepareFileDeletes(ctx, s.v4!, s.index, { items: [...left.keys()].map((id) => ({ kind: 'asset', id })) }, read);
  return goes?.ok === true ? goes.prepared.items.flatMap((i) => left.get(i.id) ?? []) : [];
}

// ---- the operations ------------------------------------------------------------

/** Why what a project uses cannot be told now (null: it can). */
function unsettled(core: Core, s: ProjectSession): CommandError | null {
  if (core.sessions.get(s.projectId) !== s || s.mode !== 'open' || s.v4 === null || s.v4 === undefined) return workspaceClosed();
  const p = s.pendingChange;
  if (p === null) return null;
  const { snapshotState, ...rest } = pendingInfo(p);
  return snapshotState === 'unreadable' ? externalChangeUnreadable(s.projectId) : externalChangeUnresolved({ snapshotState, ...rest });
}

export function leftoverOps(core: Core) {
  const open = (projectId: string): ProjectSession | Failed => inOpenSession<ProjectSession | Failed>(core, projectId, (s) => s, (error) => ({ ok: false, error }));

  /** A look at an open project whose documents all say what they use. */
  async function lookAt(s: ProjectSession): Promise<{ ok: true; seen: Look } | Failed> {
    const before = unsettled(core, s);
    if (before !== null) return { ok: false, error: before };
    const seen = await lookAround(core, s);
    if ('unreadable' in seen) return { ok: false, error: pathRejected(seen.unreadable, `${seen.unreadable} could not be read, so what it uses is not known`) };
    // Closed, opened again or changed outside the editor meanwhile.
    const after = unsettled(core, s);
    return after === null ? { ok: true, seen } : { ok: false, error: after };
  }

  async function remove(s: ProjectSession): Promise<{ ok: true; removed: RemovedLeftovers } | Failed> {
    const l = await lookAt(s);
    if (!l.ok) return l;
    // From here to the last file set aside nothing else runs: what nothing names now is needed by nobody.
    const { stored, converted, compiled } = unusedNow(core, s, l.seen);
    const aside = new SetAside(s.thirdlightDir);
    const take = (items: readonly Item[]): Item[] => items.filter((i) => aside.take(i.path));
    const gone = { stored: take(stored), converted: take(converted), compiled: take(compiled) };
    const paths = new Set([...gone.stored, ...gone.converted].map((i) => i.path));
    if (paths.size > 0) {
      const isGone = (path: string): boolean => paths.has(path) || (dirname(path) !== path && isGone(dirname(path)));
      const stamps = stampsOfSession(s);
      stamps.retainOnly(new Set(), isGone);
      stamps.save();
    }
    for (const i of gone.compiled) s.preparedSources.delete(i.digest);
    await aside.delete();
    return { ok: true, removed: { stored: countOf(gone.stored), converted: countOf([...gone.converted, ...gone.compiled]) } };
  }

  return {
    async leftovers(projectId: string): Promise<{ ok: true; leftovers: Leftovers } | Failed> {
      const s = open(projectId);
      if ('ok' in s) return s;
      const l = await lookAt(s);
      if (!l.ok) return l;
      const { stored, converted, compiled } = unusedNow(core, s, l.seen);
      const items = leftPictures(core, s);
      return { ok: true, leftovers: { agreedAt: agreedAtOf(s), stored: countOf(stored), converted: countOf([...converted, ...compiled]), pictures: { files: items.length, bytes: items.reduce((n, p) => n + p.bytes, 0), items } } };
    },
    async removeLeftovers(projectId: string): Promise<{ ok: true; removed: RemovedLeftovers } | Failed> {
      const s = open(projectId);
      if ('ok' in s) return s;
      const refused = unsettled(core, s) ?? agree(core, s);
      if (refused !== null) return { ok: false, error: refused };
      s.leftoversRemoved = true;
      return remove(s);
    },
    async removeLeftoversAtOpen(projectId: string): Promise<{ ok: true; removed: RemovedLeftovers } | Failed | null> {
      const s = open(projectId);
      if ('ok' in s || s.leftoversRemoved === true || agreedAtOf(s) === null) return null;
      s.leftoversRemoved = true;
      return remove(s);
    },
  };
}
