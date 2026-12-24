/**
 * The walk of the file check: every asset's file in the game folder against
 * the catalog. One record at a time, so the caller decides how long the event
 * loop is held and where the files whose bytes must be read are read
 * (`service-content.ts`).
 */
import { existsSync } from 'node:fs';
import { join, sep } from 'node:path';

import type { CommandError } from '@thirdlight/commands';
import type { ContentCatalogV4 } from '@thirdlight/project-model';

import { assetRoot, currentVersionOf, fileFactsOfVersion, fileOfRecord, hasImported, importedArtifactFile, importKeyOfConverted, sidecarPath, type RecordLike } from './asset-files';
import { assetRecordOf } from './catalog-lookup';
import { committedDigest, fileDigest, resolveProjectFile } from './content-store';
import { contentCtx, realDir, stampsOfSession } from './service-content';
import type { Core, ProjectSession } from './session';
import { restoreSidecars } from './session-v4';

/** One asset's file as the check of the game folder sees it (the current version). */
export interface AssetFileEntry {
  assetId: string;
  kind: string;
  displayName: string;
  version: number;
  /** The file in the game folder (a converted asset's original); null: bytes stored before files (an upgrade that could not write them). */
  file: string | null;
  /** The file's state against the recorded bytes. */
  status: 'ok' | 'missing' | 'changed' | 'unreadable' | 'stored';
  /** The recorded digest of the file. */
  digest: string;
  /** The digest of the bytes on disk, when they changed. */
  foundDigest?: string;
  /** A converted asset: its conversion, the digest of what it made, and whether the import cache holds that. */
  converted?: { format: string; encoding?: string; lods?: number[]; converter: { name: string; version: string }; digest: string; imported: 'ok' | 'missing' };
  /** A packed texture (its file is the packed KTX2; its sources are other assets). */
  packed?: true;
  /** A model a legacy `modelAnimation` binding names (a re-import needs its role mapping). */
  animated?: true;
  /** A swappable part of a rig (`partFor`): its generated levels keep its skin. */
  part?: true;
  /** A model whose "extract textures" setting is on, with the texture each extracted image became. */
  extract?: { textures: Record<string, string> };
}

export type AssetFilesResult =
  | {
      ok: true;
      entries: AssetFileEntry[];
      sidecarProblems: string[];
      /** What was looked at: every asset's file, or only the ones the folder watch saw change (and why not, when all). */
      checked: { scope: 'all' | 'changed'; visited: number; reason?: string };
    }
  | { ok: false; error: CommandError };

export interface AssetFilesWalk {
  readonly records: readonly RecordLike[];
  /**
   * Look at one asset's file. `unread`: called in place of reading a file
   * whose bytes are not known by its stamp; `held`: the file was read for
   * this walk a moment ago (`committedDigest`).
   */
  visit(r: RecordLike, how?: { unread?: (r: RecordLike, real: string) => void; held?: true }): void;
  finish(reason?: string): AssetFilesResult;
}

/**
 * The walk behind `assetFiles`: every asset's file against the catalog, one
 * record at a time, then the sidecars written where they are missing or no
 * longer say what the catalog does. A moved file shows as `missing`
 * (`findMovedAssets` finds it by its sidecar), a changed one as `changed`
 * (the backend imports it again). `only`: just these assets (what the
 * folder watch saw change); a walk over all of them makes the watch's index
 * again.
 */
export function assetFilesWalk(core: Core, s: ProjectSession, only?: ReadonlySet<string>): AssetFilesWalk {
  const ctx = contentCtx(s);
  const content = s.content as ContentCatalogV4 | null;
  const all = (content?.assets ?? []) as unknown as RecordLike[];
  const records = only === undefined ? all : [...only].map((id) => assetRecordOf(all, id)).filter((r): r is RecordLike => r !== undefined);
  let animatedIds: Set<string> | null = null;
  const animated = (assetId: string): boolean => {
    if (animatedIds === null) {
      animatedIds = new Set<string>();
      for (const sc of s.v4?.scenes.values() ?? []) {
        for (const e of sc.entities) {
          const anim = (e.components as { modelAnimation?: { assetId?: unknown } }).modelAnimation;
          if (anim !== undefined && typeof anim.assetId === 'string') animatedIds.add(anim.assetId);
        }
      }
    }
    return animatedIds.has(assetId);
  };
  const entries: AssetFileEntry[] = [];
  const sidecarProblems: string[] = [];
  const lost: RecordLike[] = [];
  const root = assetRoot(ctx);
  const stamps = stampsOfSession(s);
  const watched = s.watchedAssets ?? null;
  const realRoot = watched !== null ? realDir(root) : root;
  const realProject = watched !== null ? realDir(s.dir) : s.dir;
  if (only === undefined) watched?.beginFull();
  const seen = new Set<string>();
  const visit: AssetFilesWalk['visit'] = (r, how = {}) => {
    const v = currentVersionOf(r);
    if (v === undefined) return;
    const file = fileOfRecord(r);
    const facts = fileFactsOfVersion(v);
    let status: AssetFileEntry['status'] = 'stored';
    let found: string | null = null;
    let real: string | null = null;
    let size = 0;
    if (file !== null) {
      const res = resolveProjectFile(ctx, file);
      if (!res.ok) status = res.missing === true ? 'missing' : 'unreadable';
      else {
        real = res.real;
        size = res.size;
        seen.add(res.real);
        if (how.unread !== undefined && !stamps.isKnown(res.real)) return how.unread(r, res.real);
        found = how.held === true ? committedDigest(ctx, res.real) : fileDigest(ctx, res.real);
        status = found === null ? 'unreadable' : found === facts.digest && res.size === facts.byteLength ? 'ok' : 'changed';
      }
    }
    const entry: AssetFileEntry = { assetId: r.assetId, kind: r.kind ?? 'model', displayName: r.displayName ?? r.assetId, version: v.version, file, status, digest: facts.digest, ...((r as { partFor?: string }).partFor !== undefined ? { part: true as const } : {}) };
    if (status === 'changed' && found !== null) entry.foundDigest = found;
    if (v.convertedFrom !== undefined) {
      const c = v.convertedFrom;
      entry.converted = {
        format: c.format,
        ...(c.encoding !== undefined ? { encoding: c.encoding } : {}),
        ...(c.lods !== undefined ? { lods: [...c.lods] } : {}),
        converter: { name: c.converter.name, version: c.converter.version },
        digest: v.sourceDigest,
        imported: hasImported(ctx, importKeyOfConverted(c), v.sourceDigest, v.sourceByteLength) ? 'ok' : 'missing',
      };
    }
    if (v.packedFrom !== undefined) entry.packed = true;
    const extracted = r as { extractTextures?: true; textures?: Record<string, string> };
    if (extracted.extractTextures === true) entry.extract = { textures: { ...(extracted.textures ?? {}) } };
    if (animated(r.assetId)) entry.animated = true;
    entries.push(entry);
    watched?.noteVisit(
      r.assetId,
      file,
      found !== null ? { digest: found, size } : null,
      {
        logical: file === null ? null : join(realRoot, ...file.split('/')),
        real,
        imported: v.convertedFrom !== undefined ? importedArtifactFile(realProject, importKeyOfConverted(v.convertedFrom), v.sourceDigest) : null,
      },
    );
    // The file is there but its sidecar (the record's file) is not: it is written again.
    if (file !== null && status !== 'missing' && status !== 'unreadable' && !existsSync(join(root, ...sidecarPath(file).split('/')))) lost.push(r);
  };
  const finish = (reason?: string): AssetFilesResult => {
    // A file read on a thread was visited after the others: the entries are in the catalog's order again.
    entries.sort((a, b) => (a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : 0));
    sidecarProblems.push(...restoreSidecars(core, s, lost));
    if (only === undefined) {
      // Game-folder files no asset uses any more drop out of the stamps; the project's own stores (blobs, import cache) stay.
      const dirReal = realDir(s.dir);
      const own = [join(dirReal, 'cache') + sep, join(dirReal, 'sources') + sep];
      stamps.retainOnly(seen, (p) => !own.some((o) => p.startsWith(o)));
      watched?.endFull(all);
    }
    stamps.save();
    return { ok: true, entries, sidecarProblems, checked: { scope: only === undefined ? 'all' : 'changed', visited: entries.length, ...(reason !== undefined ? { reason } : {}) } };
  };
  return { records, visit, finish };
}
