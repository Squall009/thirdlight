/**
 * The file check: the game folder is the truth for assets, and the backend
 * brings the catalog in step with it when it notices a change (the editor
 * asks when it opens a project, when its window gets focus back and on
 * "check files"; MCP can ask too).
 *
 * - A file moved outside the editor together with its `.tlasset` sidecar is
 *   the same asset: the record takes the new path, so every reference keeps
 *   working.
 * - A file whose bytes changed is imported again: inspected where it is, or
 *   converted first (FBX to GLB, PNG/JPEG to KTX2 with its encoding), what
 *   the importer made going into the import cache. A GLB whose images are
 *   extracted has them extracted again.
 * - What the import cache should hold but does not (a fresh clone, a cleared
 *   cache) is made again from the file. The same runs before Play and export.
 *
 * However many files that is, they are imported side by side
 * (`asset-update.ts`) and go into the project with one `updateAssets`
 * command: one step on the change feed, one undo. The same command from an
 * editor or an agent names the assets, and can give them an import setting.
 * Nothing here writes project state itself.
 */
import { randomBytes } from 'node:crypto';

import { validateUpdateAssetsArgs, type AssetFileEntry, type AssetFilesResult, type CommandError, type MutationResult, type MutationSuccess, type ResourceCheckReport, type WorkspaceService } from '@thirdlight/workspace';

import type { AssetImport } from './asset-import';
import { convertsGlb, recordedFile, settingsChange, type AssetReimport, type AssetUpdate, type CommandOutcome, type RecordWithFile, type UpdateFailure, type UpdateItem, type UpdateOutcome, type UpdateSettings } from './asset-update';
import type { RunOp } from './glb-import-settings';

export type { AssetReimport } from './asset-update';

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
  failed: UpdateFailure[];
  sidecarProblems: string[];
  /** The project's resource and scene files: moves followed, files adopted, reloaded or removed (one `importResources`), problems. */
  resources: ResourceCheckReport | null;
  /** Which asset files were looked at: all, or the ones the folder watch saw change (and why all, when it could not be relied on). */
  checked: { scope: 'all' | 'changed'; visited: number; reason?: string } | null;
}

/** What an `updateAssets` did besides the records its change lists. */
export interface AssetUpdateReport extends UpdateOutcome {
  /** How many of the assets looked at needed nothing: their files are as recorded, and the setting is theirs already or not for them. */
  unchanged: number;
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
  updates: AssetUpdate;
  /** A command the check ran was applied (the change feed). */
  onApplied: (projectId: string, result: MutationSuccess) => void;
  /** A full check (every file looked at) finished. */
  onChecked?: (projectId: string) => void;
  /** A check (full, or before Play or export) imported files again. */
  onReimported?: (projectId: string, reimported: readonly AssetReimport[]) => void;
}

export type CommandRun = CommandOutcome;

/** One command the backend runs itself, at the project's current revision. */
export function runCommandNow(service: WorkspaceService, projectId: string, op: string, args: Record<string, unknown>, origin: { kind: 'admin' | 'browser' | 'mcp'; clientId: string }): CommandRun {
  const refused = (error: CommandError): CommandRun => ({ ok: false, code: error.code, message: error.message ?? error.code, error });
  const captured = service.readCapturedV3(projectId);
  if (!captured.ok) return refused(captured.error);
  const r = service.runCommand({ op, projectId, expectedRevision: captured.read.revision, requestId: `req-${randomBytes(16).toString('hex')}`, origin, args });
  return r.ok ? { ok: true, result: r } : refused(r.error);
}

/** Files read and hashed by one job of a check. */
const HASHED_PER_JOB = 32;

/** Read files (their real paths) on the import threads: whoever asks for their digests next reads nothing. */
async function hashFiles(imports: Pick<AssetImport, 'run'>, projectId: string, reals: readonly string[]): Promise<void> {
  const jobs: Promise<unknown>[] = [];
  for (let i = 0; i < reals.length; i += HASHED_PER_JOB) jobs.push(imports.run(projectId, 'hashFiles', { reals: reals.slice(i, i + HASHED_PER_JOB) }));
  await Promise.all(jobs);
}

/** The same for the files of the game folder among `paths` that nobody has read as they are now. */
export function hashUnread(service: WorkspaceService, imports: Pick<AssetImport, 'run'>, projectId: string, paths: readonly string[]): Promise<void> {
  return hashFiles(imports, projectId, service.unreadGameFiles(projectId, paths));
}

/** What the backend's own commands on files are run as. */
const FILES_ORIGIN = { kind: 'admin', clientId: 'file-check' } as const;

/** What work that writes files of a project may do while it has them to itself (`withFiles`). */
export interface FilesAtWork {
  /** The commands it ran so far, by request id. */
  readonly ran: readonly string[];
  /** Run one command, told on the change feed. */
  readonly run: RunOp;
  /** The same for one that makes objects: it answers their ids, in the order they were asked for. */
  readonly make: (op: string, args: Record<string, unknown>) => { ok: true; ids: readonly string[] } | { ok: false; code: string; message: string };
  /** Take in the resource files that are new or changed (a sprite sheet, a graph); answers what is wrong with any, in words. */
  readonly takeResources: () => readonly string[];
  /** Import these assets' changed files, all in one command; the assets of one `together` come in together or not at all. */
  readonly update: (assetIds: readonly string[], together: readonly (readonly string[])[]) => Promise<UpdateOutcome>;
}

type Checked = { ok: true; report: AssetFileCheckReport } | { ok: false; code: string; message: string };

export function createAssetFileCheck(deps: AssetFileCheckDeps) {
  const { service, imports, updates } = deps;
  /** One check at a time per project (a focus during a long conversion waits for it), an update from outside with them. */
  const line = new Map<string, Promise<unknown>>();
  /** The checks running or waiting, the last of each project (a Play joins it). */
  const checks = new Map<string, Promise<Checked>>();

  /** Run one command at the current revision; the result goes out on the change feed (`ran`: its request id is noted there). */
  const command = (projectId: string, op: string, args: Record<string, unknown>, ran?: string[]): CommandRun => {
    const r = runCommandNow(service, projectId, op, args, FILES_ORIGIN);
    if (r.ok) {
      ran?.push(r.result.requestId);
      deps.onApplied(projectId, r.result);
    }
    return r;
  };

  /** A command an update needs after its own. */
  const after = (projectId: string, ran?: string[]): RunOp => (op, args) => {
    const r = command(projectId, op, args, ran);
    return r.ok ? { ok: true, revision: r.result.revision } : r;
  };

  /** The ids of the objects a command made (a prefab's copy: its top object). */
  const madeBy = ({ change, createdId }: Extract<CommandRun, { ok: true }>['result']): readonly string[] => (change.type === 'pasteEntities' ? change.entities.map((e) => e.id) : change.type === 'instantiatePrefab' ? [change.rootId] : createdId !== undefined ? [createdId] : []);

  /** Take in the resource files found new, changed or gone (null: the project cannot be read). */
  function takeResources(projectId: string, ran?: string[]): AssetFileCheckReport['resources'] {
    const r = service.checkResourceFiles(projectId);
    if (!r.ok) return null;
    if (!r.prepared) return r.report;
    const applied = command(projectId, 'importResources', {}, ran);
    if (!applied.ok) {
      // Nothing came in: the files stay as they are and say why; the next check tries again.
      r.report.problems.push({ path: '', message: `the resource files found could not come in together: ${applied.message}` });
      r.report.adopted = [];
      r.report.reloaded = [];
      r.report.removed = [];
    }
    return r.report;
  }

  /** Look at assets' files: the ones the folder watch saw change, or these. What must be read to know is read on the import threads. */
  const look = (projectId: string, options: { changedOnly: true } | { assetIds: readonly string[] }): Promise<AssetFilesResult> =>
    service.assetFilesYielding(projectId, { ...options, read: (reals) => hashFiles(imports, projectId, reals) });

  /** The assets whose files are in these folders, at any depth. */
  const assetsIn = (projectId: string, folders: readonly string[]): string[] => {
    if (folders.length === 0) return [];
    const captured = service.readCapturedV3(projectId);
    const assets = captured.ok ? (((captured.read.content as { assets?: RecordWithFile[] } | null)?.assets ?? []) as RecordWithFile[]) : [];
    return assets.filter((a) => folders.some((f) => recordedFile(a)?.startsWith(`${f}/`) === true)).map((a) => a.assetId);
  };

  /** What there is to do about the files looked at (`follow`: the missing ones are looked for where their sidecars are now). */
  async function toUpdate(projectId: string, entries: readonly AssetFileEntry[], follow: boolean, settings: UpdateSettings = {}): Promise<UpdateItem[]> {
    const items: UpdateItem[] = [];
    const add = (entry: AssetFileEntry, file: string, changed: boolean): void => {
      const why = changed ? 'file_changed' : settingsChange(entry, file, settings) ? 'settings_changed' : entry.converted?.imported === 'missing' ? 'lost' : file !== entry.file ? 'moved' : null;
      if (why !== null) items.push({ entry, file, why });
    };
    for (const e of entries) if (e.file !== null && (e.status === 'ok' || e.status === 'changed')) add(e, e.file, e.status === 'changed');
    const missing = follow ? entries.filter((e) => e.status === 'missing') : [];
    if (missing.length === 0) return items;
    const found = service.findMovedAssets(projectId, missing.map((e) => e.assetId));
    const moved = missing.flatMap((entry) => {
      const file = found.ok ? found.found[entry.assetId] : undefined;
      return file === undefined ? [] : [{ entry, file }];
    });
    // A moved file is read once where it is now: it may have changed too.
    const read = await Promise.all(moved.map((m) => imports.run(projectId, 'readSource', { path: m.file })));
    moved.forEach(({ entry, file }, i) => {
      const r = read[i]!;
      add(entry, file, r.ok && r.digest !== entry.digest);
    });
    return items;
  }

  /** Import what was found and run its one command (`ran`: the commands run are noted there). */
  async function updateNow(projectId: string, items: readonly UpdateItem[], settings: UpdateSettings = {}, together: readonly (readonly string[])[] = [], ran?: string[]): Promise<UpdateOutcome> {
    const prepared = await updates.prepare(projectId, items, settings);
    const update = { ...prepared, together: [...prepared.together, ...together] };
    const nothing = update.changed.length === 0 && update.moved.length === 0;
    return updates.apply(projectId, update, () => (nothing ? { ok: false, code: 'no_change', message: 'no asset file changed' } : command(projectId, 'updateAssets', {}, ran)), after(projectId, ran)).outcome;
  }

  /** Named assets' files, where they are recorded, imported again where they changed. */
  async function updateNamed(projectId: string, assetIds: readonly string[], together: readonly (readonly string[])[], ran: string[]): Promise<UpdateOutcome> {
    const files = await look(projectId, { assetIds });
    if (!files.ok) return { moved: [], reimported: [], rebuilt: [], failed: assetIds.map((assetId) => ({ assetId, file: null, code: files.error.code, message: files.error.message ?? files.error.code })), extracted: [] };
    const items = await toUpdate(projectId, files.entries, false);
    // One that needs nothing holds up nobody it belongs with.
    const changing = new Set(items.map((i) => i.entry.assetId));
    return updateNow(projectId, items, {}, together.map((group) => group.filter((id) => changing.has(id))), ran);
  }

  /**
   * Models whose images are still inside their GLB files, extracted where
   * the file is (the project extracts every model's images): all in one
   * command, as changed files are. What could not be done is answered.
   */
  async function extractModels(projectId: string, models: readonly { assetId: string; file: string }[]): Promise<{ extracted: string[]; failed: { assetId: string; message: string }[] }> {
    const files = await look(projectId, { assetIds: models.map((m) => m.assetId) });
    if (!files.ok) return { extracted: [], failed: models.map(({ assetId }) => ({ assetId, message: files.error.message ?? files.error.code })) };
    const items = files.entries.flatMap((entry): UpdateItem[] => (entry.file !== null && entry.status !== 'missing' && convertsGlb(entry, entry.file) ? [{ entry, file: entry.file, why: 'settings_changed' }] : []));
    const there = new Set(items.map((i) => i.entry.assetId));
    // A model with generated levels keeps them (made again at its shares).
    const outcome = await updateNow(projectId, items, { extractTextures: true });
    return {
      extracted: outcome.reimported.map((r) => r.assetId),
      failed: [...models.filter((m) => !there.has(m.assetId)).map((m) => ({ assetId: m.assetId, message: `${m.file} is not a GLB model file` })), ...outcome.failed.map(({ assetId, message }) => ({ assetId, message }))],
    };
  }

  async function runCheck(projectId: string, options: { relocate: boolean; assetIds?: readonly string[] }): Promise<Checked> {
    const report: AssetFileCheckReport = { relocated: [], reimported: [], rebuilt: [], failed: [], sidecarProblems: [], resources: null, checked: null };
    // Resource and scene files first (a material a new file brings may name an asset the check re-imports next).
    if (options.relocate) report.resources = takeResources(projectId);
    // The walk gives the event loop back between slices, so a Play asked for meanwhile joins this check.
    // Only the files the folder watch saw change are looked at, as Unity's refresh with directory monitoring
    // (every file when the watch cannot be relied on: the first check after an open, a lost event, no watch).
    // A moved file shows as changed at its old path, so moves are still followed.
    const files = await look(projectId, options.assetIds !== undefined ? { assetIds: options.assetIds } : { changedOnly: true });
    if (!files.ok) return { ok: false, code: files.error.code, message: files.error.message ?? files.error.code };
    report.sidecarProblems = files.sidecarProblems;
    report.checked = files.checked;
    const items = await toUpdate(projectId, files.entries, options.relocate);
    if (items.length > 0) {
      const { moved, reimported, rebuilt, failed } = await updateNow(projectId, items);
      Object.assign(report, { relocated: moved, reimported, rebuilt, failed });
    }
    // Whoever asked (the editor's check, a Play, an export), the re-imports are reported once, from here.
    if (report.reimported.length > 0) deps.onReimported?.(projectId, report.reimported);
    return { ok: true, report };
  }

  /** After everything of the project that runs commands on its files (`work` never runs beside it). */
  const queued = <T>(projectId: string, work: () => Promise<T>): Promise<T> => {
    const next = (line.get(projectId) ?? Promise.resolve()).then(work, work);
    line.set(projectId, next);
    const done = (): void => void (line.get(projectId) === next && line.delete(projectId));
    next.then(done, done);
    return next;
  };
  const checked = (projectId: string, options: Parameters<typeof runCheck>[1]): Promise<Checked> => {
    const next = queued(projectId, () => runCheck(projectId, options));
    checks.set(projectId, next);
    const done = (): void => void (checks.get(projectId) === next && checks.delete(projectId));
    next.then(done, done);
    return next;
  };

  return {
    /** Extract the images of models still holding them (their GLB files in the game folder), after any running check. */
    extractModels: (projectId: string, models: readonly { assetId: string; file: string }[]): ReturnType<typeof extractModels> => queued(projectId, () => extractModels(projectId, models)),
    /** The whole check: resource files taken in, moved files found by their sidecars, changed files imported again, the import cache made whole. */
    check: (projectId: string): Promise<Checked> => {
      const done = checked(projectId, { relocate: true });
      void done.then((r) => {
        if (r.ok) deps.onChecked?.(projectId);
      });
      return done;
    },
    /**
     * These assets' files hashed against their versions, the changed ones
     * imported again as the check does (a folder import's files already
     * imported), after any check running. Moves are left to the whole check.
     */
    reimportChanged: (projectId: string, assetIds: readonly string[]): Promise<Checked> => checked(projectId, { relocate: false, assetIds }),
    /**
     * An `updateAssets` an editor or an agent sent, after any check running:
     * the files of the assets it names, by id or by their folder (every
     * changed one without either), are imported, then its command runs
     * (`run`) and reads what was prepared. The report says what became of
     * each asset.
     */
    update: (projectId: string, args: unknown, run: () => MutationResult): Promise<{ result: MutationResult; report: AssetUpdateReport | null }> =>
      queued(projectId, async () => {
        const parsed = validateUpdateAssetsArgs((args ?? {}) as Record<string, unknown>);
        // Malformed args are the command's to refuse.
        if (!parsed.ok) return { result: run(), report: null };
        const { assetIds, folders, ...settings } = parsed.args;
        const named = assetIds !== undefined || folders !== undefined ? [...new Set([...(assetIds ?? []), ...assetsIn(projectId, folders ?? [])])] : undefined;
        const files = await look(projectId, named !== undefined ? { assetIds: named } : { changedOnly: true });
        if (!files.ok) return { result: run(), report: null };
        const items = await toUpdate(projectId, files.entries, true, settings);
        const update = await updates.prepare(projectId, items, settings);
        const { run: ran, outcome } = updates.apply(projectId, update, () => {
          const result = run();
          return result.ok ? { ok: true as const, result, answer: result } : { ok: false as const, code: result.error.code, message: result.error.message ?? result.error.code, error: result.error, answer: result };
        }, after(projectId));
        const there = new Set(files.entries.map((e) => e.assetId));
        for (const assetId of assetIds ?? []) if (!there.has(assetId)) outcome.failed.push({ assetId, file: null, code: 'asset_not_found', message: `no asset "${assetId}" in this project` });
        return { result: ran.answer, report: { ...outcome, unchanged: files.entries.length - items.length } };
      }),
    /**
     * Work that puts files in the project's folder and brings its assets in step with them: nothing else of the
     * project's files runs beside it, and what it ran is one undo step, unless somebody else's command came between.
     */
    withFiles: <T>(projectId: string, work: (files: FilesAtWork) => Promise<T>): Promise<T> =>
      queued(projectId, async () => {
        const ran: string[] = [];
        const answer = await work({
          ran,
          run: after(projectId, ran),
          make: (op, args) => {
            const r = command(projectId, op, args, ran);
            return r.ok ? { ok: true, ids: madeBy(r.result) } : r;
          },
          takeResources: () => (takeResources(projectId, ran)?.problems ?? []).map((p) => (p.message.startsWith(p.path) ? p.message : `${p.path}: ${p.message}`)),
          update: (assetIds, together) => updateNamed(projectId, assetIds, together, ran),
        });
        if (ran.length > 1) service.groupRequests(projectId, ran, FILES_ORIGIN);
        return answer;
      }),
    /**
     * Before Play and export (Unity refreshes its asset database before
     * entering Play mode): a file changed on disk is imported again, and the
     * import cache made whole, so the build ships what the files hold. Like
     * every check it looks only at the files the folder watch saw change
     * (every asset's file, one stat each, when the watch cannot be relied
     * on), and hashes a file only when its stamp changed. Moves and resource
     * files are left to the whole check.
     */
    ensureImported: async (projectId: string): Promise<Checked> => {
      // A check already running or queued (the editor's on connect or focus,
      // or another Play's) does all of this: join the last one instead of
      // queuing a second pass behind it. A file changed after that pass read
      // it is still caught when Play or the export sends it (hashed while
      // sent; a mismatch is refused and starts a check).
      // The check's report (the one joined, or this one) tells the Play what was imported again.
      return await (checks.get(projectId) ?? checked(projectId, { relocate: false }));
    },
  };
}

export type AssetFileCheck = ReturnType<typeof createAssetFileCheck>;
