/**
 * The file check: the game folder is the truth for assets, and the backend
 * brings the catalog in step with it when it notices a change (the editor
 * asks when it opens a project, when its window gets focus back and on
 * "check files"; MCP can ask too).
 *
 * - A file moved outside the editor together with its `.tlasset` sidecar is
 *   the same asset: the record takes the new path (`setAssetOptions
 *   {sourcePath}`), so every reference keeps working.
 * - A file whose bytes changed is imported again (`publishAsset` reimport):
 *   inspected where it is, or converted first (FBX to GLB, PNG/JPEG to KTX2
 *   with its encoding), what the importer made going into the import cache.
 *   A GLB whose images are extracted has them extracted again.
 * - What the import cache should hold but does not (a fresh clone, a cleared
 *   cache) is made again from the file. The same runs before Play and export.
 *
 * Each change is an ordinary command, so it goes out on the change feed and
 * can be undone. Nothing here writes project state itself.
 */
import { randomBytes } from 'node:crypto';

import type { AssetFileEntry, MutationSuccess, ResourceCheckReport, WorkspaceService } from '@thirdlight/workspace';

import { factsArgs, type AssetImport } from './asset-import';
import type { AssetKind, Facts } from './asset-jobs';
import type { TextureExtraction } from './model-textures';
import type { Ktx2Mode } from './texture-encode';

/** What one check did. */
export interface AssetFileCheckReport {
  relocated: { assetId: string; from: string | null; to: string }[];
  /**
   * Each asset imported again, with its file's digest before and after
   * (`file_changed`), or the same file whose conversion made other bytes
   * (`converted_again`: another Blender or encoder; the digests are equal).
   */
  reimported: AssetReimport[];
  rebuilt: { assetId: string; file: string }[];
  failed: { assetId: string; file: string | null; code: string; message: string }[];
  sidecarProblems: string[];
  /** The project's resource and scene files: moves followed, files adopted, reloaded or removed (one `importResources`), problems. */
  resources: ResourceCheckReport | null;
  /** Which asset files were looked at: all, or the ones the folder watch saw change (and why all, when it could not be relied on). */
  checked: { scope: 'all' | 'changed'; visited: number; reason?: string } | null;
}

/** One asset the check imported again. */
export interface AssetReimport {
  assetId: string;
  file: string;
  /** The asset's version after the re-import. */
  version: number;
  reason: 'file_changed' | 'converted_again';
  /** The file's recorded digest before the re-import. */
  oldDigest: string;
  /** The file's digest the re-import recorded. */
  newDigest: string;
}

/** How many re-imports of one check get a Problems line of their own (the check's report lists every one). */
export const REIMPORT_PROBLEM_LINES = 8;

/** A digest as a Problems line shows it (as git shortens a commit id). */
function shortDigest(d: string): string {
  return d.slice(0, 12);
}

/**
 * The Problems lines for one check's re-imports: one per asset (file, asset,
 * old and new digest) up to `REIMPORT_PROBLEM_LINES`, then one line counting
 * the rest, so a check that re-imports thousands of files does not push
 * everything else out of the log.
 */
export function reimportProblemLines(reimported: readonly AssetReimport[]): string[] {
  const lines = reimported.slice(0, REIMPORT_PROBLEM_LINES).map((r) =>
    r.reason === 'file_changed'
      ? `${r.file} changed on disk and was imported again (${r.assetId}, version ${r.version}): ${shortDigest(r.oldDigest)} → ${shortDigest(r.newDigest)}`
      : `${r.file} was converted again into other bytes and imported again (${r.assetId}, version ${r.version}; file ${shortDigest(r.newDigest)} unchanged)`,
  );
  const rest = reimported.length - REIMPORT_PROBLEM_LINES;
  if (rest > 0) lines.push(`${rest} more asset file${rest === 1 ? ' was' : 's were'} imported again; the file check's report (and a Play start's check) lists every one with its digests`);
  return lines;
}

export interface AssetFileCheckDeps {
  service: WorkspaceService;
  imports: AssetImport;
  /** A model with "extract textures" on is extracted again when its file changes (absent: re-imported as it is). */
  textures?: TextureExtraction;
  now: () => number;
  /** A command the check ran was applied (the change feed). */
  onApplied: (projectId: string, result: MutationSuccess) => void;
  /** A full check (every file looked at) finished. */
  onChecked?: (projectId: string) => void;
  /** A check (full, or before Play or export) imported files again. */
  onReimported?: (projectId: string, reimported: readonly AssetReimport[]) => void;
}

function hex(n: number): string {
  return randomBytes(n).toString('hex');
}

function utcSecond(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export type CommandRun = { ok: true; result: MutationSuccess } | { ok: false; code: string; message: string };

/** One command the backend runs itself, at the project's current revision. */
export function runCommandNow(service: WorkspaceService, projectId: string, op: string, args: Record<string, unknown>, origin: { kind: 'admin' | 'browser' | 'mcp'; clientId: string }): CommandRun {
  const captured = service.readCapturedV3(projectId);
  if (!captured.ok) return { ok: false, code: captured.error.code, message: captured.error.message ?? captured.error.code };
  const r = service.runCommand({ op, projectId, expectedRevision: captured.read.revision, requestId: `req-${hex(16)}`, origin, args });
  if (!r.ok) return { ok: false, code: r.error.code, message: r.error.message ?? r.error.code };
  return { ok: true, result: r };
}

export function createAssetFileCheck(deps: AssetFileCheckDeps) {
  const { service, imports } = deps;
  /** One check at a time per project (a focus during a long conversion waits for it). */
  const running = new Map<string, Promise<{ ok: true; report: AssetFileCheckReport } | { ok: false; code: string; message: string }>>();

  /** Run one command at the current revision; the result goes out on the change feed. */
  const command = (projectId: string, op: string, args: Record<string, unknown>): CommandRun => {
    const r = runCommandNow(service, projectId, op, args, { kind: 'admin', clientId: 'file-check' });
    if (r.ok) deps.onApplied(projectId, r.result);
    return r;
  };

  /**
   * A changed GLB model file's re-import args through the shared publish
   * step: its images extracted and its levels made again as its settings (or
   * `extra`) say, new textures brought in with their own command. Null: not a
   * GLB model the step can read.
   */
  const modelPublishArgs = async (projectId: string, e: { assetId: string; kind: string; converted?: { format: string } }, file: string, extra: Record<string, unknown> = {}): Promise<{ args: Record<string, unknown>; newDigest: string } | { code: string; message: string } | null> => {
    const textures = deps.textures;
    if (textures === undefined || e.kind !== 'model' || (e.converted === undefined ? !/\.glb$/i.test(file) : e.converted.format !== 'glb')) return null;
    const f = await imports.importFile(projectId, file, 'model');
    if (!f.ok) return f;
    const plain: Record<string, unknown> = { ...f.args, ...extra };
    const prepared = await textures.extractForPublish(projectId, { mode: 'reimport', assetId: e.assetId, ...plain }, (op, a) => {
      const r = command(projectId, op, a);
      return r.ok ? { ok: true, revision: r.result.revision, change: r.result.change } : r;
    });
    if (prepared !== null && !prepared.ok) return prepared;
    const { mode: _mode, assetId: _assetId, ...args } = prepared?.args ?? plain;
    return { args, newDigest: f.facts.sourceDigest };
  };

  /**
   * Models whose images are still inside their GLB files, extracted where
   * the file is (the project extracts every model's images): one `publishAsset`
   * reimport each, as a changed file's. What could not be done is answered.
   */
  async function extractModels(projectId: string, models: readonly { assetId: string; file: string }[]): Promise<{ extracted: string[]; failed: { assetId: string; message: string }[] }> {
    const out: { extracted: string[]; failed: { assetId: string; message: string }[] } = { extracted: [], failed: [] };
    // A model with generated levels keeps them (the shared step makes them again at its shares).
    for (const m of models) {
      const made = (await modelPublishArgs(projectId, { assetId: m.assetId, kind: 'model' }, m.file, { extractTextures: true })) ?? { code: 'import_rejected', message: `${m.file} is not a GLB model file` };
      if ('code' in made) {
        out.failed.push({ assetId: m.assetId, message: made.message });
        continue;
      }
      const r = command(projectId, 'publishAsset', { mode: 'reimport', assetId: m.assetId, ...made.args, extractTextures: true, importedAt: utcSecond(deps.now()) });
      if (r.ok) out.extracted.push(m.assetId);
      else out.failed.push({ assetId: m.assetId, message: r.message });
    }
    return out;
  }

  /** A converted file made again as its record says (FBX to GLB, PNG/JPEG to KTX2, a GLB without its extracted images and with its levels). */
  const convertAgain = async (projectId: string, e: AssetFileEntry): Promise<{ convertedFrom: Record<string, unknown> & { sourceDigest: string }; facts: Facts } | { code: string; message: string }> => {
    const file = e.file!;
    const conv = e.converted!;
    if (conv.format !== 'glb') {
      const c = conv.encoding !== undefined ? await imports.encodePicture(projectId, file, conv.encoding as Ktx2Mode) : await imports.convertFbx(projectId, file);
      return c.ok ? { convertedFrom: { ...c.convertedFrom }, facts: c.facts } : c;
    }
    const src = await imports.run(projectId, 'readSource', { path: file });
    if (!src.ok) return src;
    const c = await imports.run(projectId, 'convertModel', { source: { path: file }, digest: src.digest, taken: Object.keys(e.extract?.textures ?? {}).map(Number), lods: conv.lods ?? null, skinned: e.part === true, exact: true, converter: conv.converter }, { holds: src.byteLength });
    if (!c.ok) return { code: c.code, message: `${file}: ${c.message}` };
    if (c.model === null) return { code: 'conversion_failed', message: `${file}: its images could not be taken out again` };
    const { convertedFrom, ...facts } = c.model;
    return { convertedFrom, facts };
  };

  /** Import a changed file again: one `publishAsset` reimport with the file's new facts. */
  const reimport = async (projectId: string, e: AssetFileEntry, report: AssetFileCheckReport): Promise<void> => {
    const file = e.file!;
    const fail = (code: string, message: string): void => void report.failed.push({ assetId: e.assetId, file, code, message });
    if (e.animated === true) return fail('animation_mapping_required', `${file} changed; the asset's animation roles must be chosen again: re-import it from the Assets tab`);
    let args: Record<string, unknown>;
    let newDigest: string;
    const extracted = await modelPublishArgs(projectId, e, file);
    if (extracted !== null) {
      if ('code' in extracted) return fail(extracted.code, extracted.message);
      args = extracted.args;
      newDigest = extracted.newDigest;
    } else if (e.converted !== undefined) {
      const c = await convertAgain(projectId, e);
      if ('code' in c) return fail(c.code, c.message);
      args = { convertedFrom: c.convertedFrom, ...factsArgs(c.facts) };
      newDigest = c.convertedFrom.sourceDigest;
    } else {
      const f = await imports.importFile(projectId, file, e.kind as AssetKind);
      if (!f.ok) return fail(f.code, f.message);
      args = f.args;
      newDigest = f.facts.sourceDigest;
    }
    const r = command(projectId, 'publishAsset', { mode: 'reimport', assetId: e.assetId, ...args, importedAt: utcSecond(deps.now()) });
    if (!r.ok) return fail(r.code, r.message);
    const next = (r.result.change as { next?: { currentVersion?: number } }).next;
    report.reimported.push({ assetId: e.assetId, file, version: next?.currentVersion ?? e.version + 1, reason: 'file_changed', oldDigest: e.digest, newDigest });
  };

  /** Make a converted asset's cached data again; bytes that differ from the recorded ones are a re-import. */
  const rebuild = async (projectId: string, e: AssetFileEntry, report: AssetFileCheckReport): Promise<void> => {
    const c = await convertAgain(projectId, e);
    if ('code' in c) {
      report.failed.push({ assetId: e.assetId, file: e.file, code: c.code, message: `the imported data could not be made again: ${c.message}` });
      return;
    }
    const recorded = service.readBlob(projectId, { assetId: e.assetId, version: e.version });
    if (recorded.ok) {
      report.rebuilt.push({ assetId: e.assetId, file: e.file! });
      return;
    }
    // The converter made other bytes (another Blender, another encoder): record them as the asset's data.
    const r = command(projectId, 'publishAsset', { mode: 'reimport', assetId: e.assetId, convertedFrom: c.convertedFrom, ...factsArgs(c.facts), ...(e.extract !== undefined && Object.keys(e.extract.textures).length > 0 ? { textures: e.extract.textures } : {}), importedAt: utcSecond(deps.now()) });
    if (!r.ok) {
      report.failed.push({ assetId: e.assetId, file: e.file, code: r.code, message: r.message });
      return;
    }
    const next = (r.result.change as { next?: { currentVersion?: number } }).next;
    report.reimported.push({ assetId: e.assetId, file: e.file!, version: next?.currentVersion ?? e.version + 1, reason: 'converted_again', oldDigest: e.digest, newDigest: c.convertedFrom.sourceDigest });
  };

  async function runCheck(projectId: string, options: { reimport: boolean; relocate: boolean; assetIds?: readonly string[] }): Promise<{ ok: true; report: AssetFileCheckReport } | { ok: false; code: string; message: string }> {
    const report: AssetFileCheckReport = { relocated: [], reimported: [], rebuilt: [], failed: [], sidecarProblems: [], resources: null, checked: null };
    // Resource and scene files first (a material a new file brings may name an asset the check re-imports next).
    if (options.relocate) {
      const r = service.checkResourceFiles(projectId);
      if (r.ok) {
        report.resources = r.report;
        if (r.prepared) {
          const applied = command(projectId, 'importResources', {});
          if (!applied.ok) {
            // Nothing came in: the files stay as they are and say why; the next check tries again.
            r.report.problems.push({ path: '', message: `the resource files found could not come in together: ${applied.message}` });
            r.report.adopted = [];
            r.report.reloaded = [];
            r.report.removed = [];
          }
        }
      }
    }
    // The walk gives the event loop back between slices, so a Play asked for meanwhile joins this check.
    // Only the files the folder watch saw change are looked at, as Unity's refresh with directory monitoring
    // (every file when the watch cannot be relied on: the first check after an open, a lost event, no watch).
    // A moved file shows as changed at its old path, so moves are still followed.
    let files = await service.assetFilesYielding(projectId, options.assetIds !== undefined ? { assetIds: options.assetIds } : { changedOnly: true });
    if (!files.ok) return { ok: false, code: files.error.code, message: files.error.message ?? files.error.code };
    const missing = files.entries.filter((e) => e.status === 'missing');
    if (options.relocate && missing.length > 0) {
      const found = service.findMovedAssets(projectId, missing.map((e) => e.assetId));
      if (found.ok) {
        for (const e of missing) {
          const to = found.found[e.assetId];
          if (to === undefined) continue;
          const r = command(projectId, 'setAssetOptions', { assetId: e.assetId, sourcePath: to });
          if (r.ok) report.relocated.push({ assetId: e.assetId, from: e.file, to });
          else report.failed.push({ assetId: e.assetId, file: e.file, code: r.code, message: r.message });
        }
      }
      if (report.relocated.length > 0) {
        files = await service.assetFilesYielding(projectId, { changedOnly: true });
        if (!files.ok) return { ok: false, code: files.error.code, message: files.error.message ?? files.error.code };
      }
    }
    report.sidecarProblems = files.sidecarProblems;
    report.checked = files.checked;
    for (const e of files.entries) {
      if (e.file === null) continue;
      if (e.status === 'changed' && options.reimport) await reimport(projectId, e, report);
      else if (e.status === 'ok' && e.converted?.imported === 'missing') await rebuild(projectId, e, report);
    }
    // Whoever asked (the editor's check, a Play, an export), the re-imports are reported once, from here.
    if (report.reimported.length > 0) deps.onReimported?.(projectId, report.reimported);
    return { ok: true, report };
  }

  const serialized = (projectId: string, options: { reimport: boolean; relocate: boolean; assetIds?: readonly string[] }): ReturnType<typeof runCheck> => {
    const before = running.get(projectId) ?? Promise.resolve(null);
    const next = before.then(() => runCheck(projectId, options), () => runCheck(projectId, options));
    running.set(projectId, next);
    void next.finally(() => {
      if (running.get(projectId) === next) running.delete(projectId);
    });
    return next;
  };
  /** Older imports' extraction, after any check running (both run commands on the same files). */
  const extractQueued = (projectId: string, models: readonly { assetId: string; file: string }[]): ReturnType<typeof extractModels> => {
    const before = running.get(projectId) ?? Promise.resolve(null);
    return before.then(() => extractModels(projectId, models), () => extractModels(projectId, models));
  };

  return {
    /** Extract the images of models still holding them (their GLB files in the game folder), after any running check. */
    extractModels: extractQueued,
    /** The whole check: resource files taken in, moved files found by their sidecars, changed files imported again, the import cache made whole. */
    check: (projectId: string): ReturnType<typeof runCheck> => {
      const done = serialized(projectId, { reimport: true, relocate: true });
      void done.then((r) => {
        if (r.ok) deps.onChecked?.(projectId);
      });
      return done;
    },
    /**
     * These assets' files hashed against their versions, each changed one
     * imported again as the check does (a folder import's files already
     * imported), after any check running. Moves are left to the whole check.
     */
    reimportChanged: (projectId: string, assetIds: readonly string[]): ReturnType<typeof runCheck> => serialized(projectId, { reimport: true, relocate: false, assetIds }),
    /**
     * Before Play and export (Unity refreshes its asset database before
     * entering Play mode): a file changed on disk is imported again, and the
     * import cache made whole, so the build ships what the files hold. Like
     * every check it looks only at the files the folder watch saw change
     * (every asset's file, one stat each, when the watch cannot be relied
     * on), and hashes a file only when its stamp changed. Moves and resource
     * files are left to the whole check.
     */
    ensureImported: async (projectId: string): Promise<{ ok: true; report: AssetFileCheckReport } | { ok: false; code: string; message: string }> => {
      // A check already running or queued (the editor's on connect or focus,
      // or another Play's) does all of this: join the last one instead of
      // queuing a second pass behind it. A file changed after that pass read
      // it is still caught when Play or the export sends it (hashed while
      // sent; a mismatch is refused and starts a check).
      // The check's report (the one joined, or this one) tells the Play what was imported again.
      return await (running.get(projectId) ?? serialized(projectId, { reimport: true, relocate: false }));
    },
  };
}

export type AssetFileCheck = ReturnType<typeof createAssetFileCheck>;
