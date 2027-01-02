/**
 * Folder import on the backend: before an `importAssets` command runs, every
 * new supported file of its folder is inspected where it is (converted first
 * when it is an FBX, or a PNG/JPEG the request encodes to KTX2), and the
 * facts are handed to the workspace, which gives each file its id at the
 * command. The files are worked on side by side (`asset-import.ts`,
 * `model-extraction.ts`); the outcome does not depend on which is done first.
 * The command itself is the only write of project state; the files stay where
 * the user put them.
 *
 * After the command, the files already imported that changed (their digests
 * against their versions', as the file check does) are imported again, all in
 * a command of their own, and the others are skipped. What the import skipped,
 * what no importer takes and what an importer refused is reported next to the
 * command's result, never a reason to refuse the rest.
 *
 * With `partFor` (a rig), every new model is a part of that rig from its
 * first version: each model's bones are checked against the rig's first, and a
 * file the rig cannot wear is rejected alone (never imported as a plain
 * model). A file already imported keeps its record's `partFor`; one whose
 * record names another rig is rejected and left as it is.
 */
import { assetNameOfFile, partBonesRefusal, recordFieldsOf, type FolderImportFile, type PreparedImportFile, type WorkspaceService } from '@thirdlight/workspace';

import type { AssetFileCheck } from './asset-files';
import { factsArgs, type AssetImport, type ImportedFile } from './asset-import';
import { recordedFile } from './asset-update';
import type { FileProgress } from './file-progress';
import { bindGraphMaterials, type ModelAsks } from './glb-graph-materials';
import { makeFoliageMaterials, type RunOp } from './glb-import-settings';
import type { ModelExtraction, TextureExtractionReport } from './model-extraction';
import { modelConversion, type ModelConversion } from './model-textures';
import type { Ktx2Mode } from './texture-encode';

/** What a folder import did besides the assets it added. */
export interface FolderImportReport {
  folder: string;
  /** Files prepared for the command (the command's change lists the assets). */
  prepared: number;
  /** Files the catalog already imports, unchanged (not imported again). */
  skipped: { path: string; assetId: string }[];
  /** Files the catalog already imports that changed: imported again (their assets' new versions), all in one undo step of their own. */
  reimported?: { path: string; assetId: string; version: number }[];
  /** Files no importer takes. */
  unsupported: { path: string; reason: string }[];
  /** Supported files an importer refused (why). */
  rejected: { path: string; code: string; message: string }[];
  /** Settings new models' own files ask for that were not taken, and why (`GlbImportSettings`). */
  settingsIgnored?: { path: string; settings: string[] }[];
  /** Models converted at import: each model's file, what became of its images, and its generated levels (the "generate LODs" setting). */
  extracted?: { path: string; images: TextureExtractionReport['images']; lods?: TextureExtractionReport['lods'] }[];
}

/** How many rejected files a plain summary names before counting the rest. */
const MAX_REPORTED_REJECTED = 8;

/** Plain summary of files a folder import rejected, naming what was rejected and why. */
export function describeRejectedFiles(rejected: readonly FolderImportReport['rejected'][number][]): string {
  const n = rejected.length;
  const shown = rejected.slice(0, MAX_REPORTED_REJECTED).map((r) => (r.message === r.code ? `${r.path} (${r.code})` : `${r.path} (${r.code}: ${r.message})`));
  const rest = n - shown.length;
  return `${n} file${n === 1 ? '' : 's'} rejected: ${shown.join('; ')}${rest > 0 ? `; and ${rest} more (see folderImport.rejected)` : ''}`;
}

export interface FolderImportDeps {
  service: WorkspaceService;
  imports: AssetImport;
  /** Files already imported that changed are imported again by the file check. */
  assetFiles: Pick<AssetFileCheck, 'reimportChanged'>;
  /** New models' images become texture assets ("extract textures": the request's `extractTextures`, else the default for new imports). */
  extraction?: ModelExtraction;
  /** Told how far the import is. */
  progress?: FileProgress;
  now: () => number;
}

/** The catalog fields a folder import reads of an existing record. */
type KnownRecord = { assetId: string; partFor?: string; currentVersion: number; versions: { version: number; skin?: unknown[] }[] };

/** Why a known file is left alone: the command names another rig than its record's. */
const PART_FOR_DIFFERS = 'part_for_differs';

/** What every file of a folder import is imported with. */
interface ImportSettings extends ModelConversion {
  readonly ktx2: Ktx2Mode | undefined;
}

/** What a new model's file asks for. */
export type FileAsks = ModelAsks & { path: string };

/** How many files are checked against the disk before the backend answers others. */
const CHECKED_PER_SLICE = 256;

/** A part file's import, refused when the rig cannot wear it. */
function wearable(f: FolderImportFile, r: ImportedFile, rig: KnownRecord): ImportedFile {
  if (!r.ok) return r;
  const skin = r.args['skin'] as unknown[] | undefined;
  type Bones = Parameters<typeof partBonesRefusal>[0];
  const refused = partBonesRefusal({ assetId: f.path, currentVersion: 1, versions: [{ version: 1, ...(skin !== undefined ? { skin } : {}) }] } as unknown as Bones, rig as unknown as Bones);
  return refused === null ? r : { ok: false, code: refused.code, message: refused.message ?? refused.code };
}

export function createFolderImport(deps: FolderImportDeps) {
  const { service } = deps;

  /** Inspect a folder's new files (`only`: just these of them) and hand them to the workspace for the coming `importAssets`; `asks`: what the new models' files ask for besides their record's fields. */
  async function prepare(projectId: string, args: unknown, only: (path: string) => boolean = () => true): Promise<{ ok: true; report: FolderImportReport; asks?: FileAsks[] } | { ok: false; code: string; message: string; path?: string }> {
    const a = typeof args === 'object' && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
    const folder = a['folder'];
    // Malformed args are the command's to refuse (field errors with their paths).
    if (typeof folder !== 'string') return { ok: true, report: { folder: '', prepared: 0, skipped: [], unsupported: [], rejected: [] } };
    const settings: ImportSettings = {
      ktx2: a['ktx2'] === 'color' || a['ktx2'] === 'normal' || a['ktx2'] === 'data' ? a['ktx2'] : undefined,
      ...modelConversion(a, null, null),
    };
    const partFor = typeof a['partFor'] === 'string' ? a['partFor'] : undefined;
    const rig = partFor !== undefined ? catalogRecords(projectId).find((r) => r.assetId === partFor) : undefined;
    // A rig the catalog lacks is the command's refusal; nothing is inspected or converted for it.
    if (partFor !== undefined && rig === undefined) return { ok: true, report: { folder, prepared: 0, skipped: [], unsupported: [], rejected: [] } };
    const scanned = service.scanAssetFolder(projectId, folder);
    if (!scanned.ok) return { ok: false, code: scanned.error.code, message: scanned.error.message ?? scanned.error.code, path: '/args/folder' };
    const here = <T extends { readonly path: string }>(list: readonly T[]): T[] => list.filter((f) => only(f.path));
    const scan = { files: here(scanned.scan.files), known: here(scanned.scan.known), unsupported: here(scanned.scan.unsupported) };
    const report: FolderImportReport = { folder, prepared: 0, skipped: scan.known, unsupported: scan.unsupported, rejected: [] };
    const job = deps.progress?.(projectId, scan.files.length);
    const imported = await importScanned(projectId, scan.files, settings, rig, report, () => job?.done()).finally(() => job?.end());
    // The settings first: every model is read again for them, and a file saved meanwhile is one `unchanged` finds.
    const asks = await takeSettings(projectId, imported, report);
    const files = await unchanged(projectId, imported, report);
    const kept = service.prepareAssetImport(projectId, folder, files);
    if (!kept.ok) return { ok: false, code: kept.error.code, message: kept.error.message ?? kept.error.code };
    report.prepared = files.length;
    const taken = new Set(files.map((f) => f.path));
    return { ok: true, report, asks: asks.filter((a) => taken.has(a.path)) };
  }

  /**
   * Every file of a scan imported where it is, side by side; what comes back
   * is in the scan's order, each model's new textures just before it. What an
   * importer refuses goes into the report. `onDone` is called for each file.
   */
  async function importScanned(projectId: string, scan: readonly FolderImportFile[], settings: ImportSettings, rig: KnownRecord | undefined, report: FolderImportReport, onDone: () => void): Promise<PreparedImportFile[]> {
    const { imports } = deps;
    const importedAt = new Date(deps.now()).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const prepared = (f: FolderImportFile, item: Record<string, unknown>, texturePaths?: Record<string, string>): PreparedImportFile => ({
      path: f.path,
      idHint: f.sidecar?.id ?? null,
      labels: f.sidecar?.labels ?? [],
      item: { kind: f.kind, displayName: assetNameOfFile(f.path), importedAt, ...item } as PreparedImportFile['item'],
      ...(texturePaths !== undefined ? { texturePaths } : {}),
    });
    const importHere = (f: FolderImportFile): Promise<ImportedFile> => imports.importFile(projectId, f.path, f.kind, { byteLength: f.byteLength, model: { lods: settings.lods }, ...(settings.ktx2 !== undefined ? { ktx2: settings.ktx2 } : {}) });
    // A part's bones are checked before anything is converted for it.
    const inspected = new Map<string, ImportedFile>();
    if (rig !== undefined) {
      const parts = scan.filter((f) => f.kind === 'model');
      const checked = await Promise.all(parts.map(async (f) => wearable(f, await importHere(f), rig)));
      parts.forEach((f, i) => inspected.set(f.path, checked[i]!));
    }
    const converts = deps.extraction !== undefined && (settings.extract || settings.lods !== null);
    const models = converts ? scan.filter((f) => f.kind === 'model' && /\.glb$/i.test(f.path) && inspected.get(f.path)?.ok !== false) : [];
    const batch = await deps.extraction?.begin(
      projectId,
      models.map((f) => ({ source: { path: f.path }, byteLength: f.byteLength, folder: f.path.slice(0, Math.max(0, f.path.lastIndexOf('/'))), stem: f.path.slice(f.path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, ''), extract: settings.extract, lods: settings.lods })),
    );
    const importOne = (f: FolderImportFile): Promise<ImportedFile> => {
      const had = inspected.get(f.path);
      return (had !== undefined ? Promise.resolve(had) : importHere(f)).finally(onDone);
    };
    // A texture file a model's extraction makes a texture of is that one, not the folder's own again.
    const own = new Map<string, Promise<ImportedFile>>();
    const asked = new Set(models.map((f) => f.path));
    for (const f of scan) if (!asked.has(f.path) && batch?.claimed.has(f.path.toLowerCase()) !== true) own.set(f.path, importOne(f));
    const plans = new Map((await batch?.finish(onDone) ?? []).map((r, i) => [models[i]!.path, r] as const));
    const listed = new Set([...plans.values()].flatMap((r) => (r.ok ? r.plan.files.map((t) => t.path.toLowerCase()) : [])));
    // What no conversion took after all is imported as it is.
    for (const f of scan) {
      const plan = plans.get(f.path);
      if (!own.has(f.path) && !listed.has(f.path.toLowerCase()) && !(plan?.ok === true && plan.plan.model !== null)) own.set(f.path, importOne(f));
    }

    const files: PreparedImportFile[] = [];
    for (const f of scan) {
      const plan = plans.get(f.path);
      if (plan?.ok === true && plan.plan.model !== null) {
        const p = plan.plan;
        files.push(...p.files, prepared(f, { ...factsArgs(p.model!), convertedFrom: p.model!.convertedFrom, ...(settings.extract ? { extractTextures: true } : {}) }, p.imagePaths));
        (report.extracted ??= []).push({ path: f.path, images: p.report.images, ...(p.report.lods !== undefined ? { lods: p.report.lods } : {}) });
        continue;
      }
      const r = await own.get(f.path);
      if (r === undefined) continue;
      if (!r.ok) {
        report.rejected.push({ path: f.path, code: r.code, message: r.message });
        continue;
      }
      files.push(prepared(f, r.args));
      // A model converted from another format keeps its images; its levels are told of as a GLB's are.
      if (r.lods !== undefined) (report.extracted ??= []).push({ path: f.path, images: [], lods: r.lods });
    }
    return files;
  }

  /**
   * The files that still hold what was read of them. One saved during a long
   * import is reported and left for the next one: the command would refuse
   * them all for it.
   */
  async function unchanged(projectId: string, files: readonly PreparedImportFile[], report: FolderImportReport): Promise<PreparedImportFile[]> {
    const out: PreparedImportFile[] = [];
    for (const [i, f] of files.entries()) {
      if (i % CHECKED_PER_SLICE === CHECKED_PER_SLICE - 1) await new Promise((done) => setImmediate(done));
      const item = f.item as { sourceDigest: string; convertedFrom?: { sourceDigest: string } };
      if (service.gameFileDigest(projectId, f.path) === (item.convertedFrom?.sourceDigest ?? item.sourceDigest)) out.push(f);
      else report.rejected.push({ path: f.path, code: 'asset_source_changed', message: `${f.path} changed while the folder was imported; import the folder again` });
    }
    return out;
  }

  /** Give new models the import settings their own files bring (`GlbImportSettings`). */
  async function takeSettings(projectId: string, files: readonly PreparedImportFile[], report: FolderImportReport): Promise<FileAsks[]> {
    const models = files.filter((f) => f.item.kind === 'model' && /\.glb$/i.test(f.path));
    const read = await Promise.all(models.map((f) => deps.imports.modelAsks(projectId, { path: f.path })));
    return models.flatMap((f, i): FileAsks[] => {
      const asks = read[i]!;
      if (asks === null) return [];
      f.item = { ...f.item, ...recordFieldsOf(asks.settings) };
      if (asks.settings.ignored.length > 0) (report.settingsIgnored ??= []).push({ path: f.path, settings: [...asks.settings.ignored] });
      return [{ path: f.path, ...asks }];
    });
  }

  /**
   * After the `importAssets` command: the folder's files already imported, the changed ones imported again by the
   * file check's re-import (one command and undo step of their own), the rest left in `skipped`.
   */
  async function reimportKnown(projectId: string, report: FolderImportReport, args: unknown): Promise<void> {
    if (report.skipped.length === 0) return;
    const partFor = typeof args === 'object' && args !== null ? (args as Record<string, unknown>)['partFor'] : undefined;
    if (typeof partFor === 'string') {
      const byId = new Map(catalogRecords(projectId).map((r) => [r.assetId, r]));
      const differs = report.skipped.filter((k) => byId.get(k.assetId)?.partFor !== partFor);
      for (const k of differs) {
        const was = byId.get(k.assetId)?.partFor;
        report.rejected.push({ path: k.path, code: PART_FOR_DIFFERS, message: `"${k.assetId}" is already imported ${was === undefined ? 'as no part' : `as a part of "${was}"`}, not of "${partFor}": a known file keeps its record (change it with setAssetOptions partFor)` });
      }
      report.skipped = report.skipped.filter((k) => !differs.includes(k));
    }
    const known = report.skipped;
    if (known.length === 0) return;
    const checked = await deps.assetFiles.reimportChanged(projectId, known.map((k) => k.assetId));
    if (!checked.ok) {
      report.rejected.push({ path: report.folder, code: checked.code, message: `the files already imported could not be checked: ${checked.message}` });
      return;
    }
    const done = new Set<string>();
    for (const r of checked.report.reimported) {
      (report.reimported ??= []).push({ path: r.file, assetId: r.assetId, version: r.version });
      done.add(r.assetId);
    }
    for (const f of checked.report.failed) {
      report.rejected.push({ path: f.file ?? report.folder, code: f.code, message: f.message });
      done.add(f.assetId);
    }
    report.skipped = known.filter((k) => !done.has(k.assetId));
  }

  /**
   * Import just these files (what came with a delivery), folder by folder, with the materials their models' files ask
   * for, by commands of the caller's. Answers what could not come in, in words.
   */
  async function importFiles(projectId: string, paths: readonly string[], settings: { extractTextures?: boolean; ktx2?: Ktx2Mode }, run: RunOp): Promise<string[]> {
    const problems: string[] = [];
    const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
    for (const folder of new Set(paths.map(folderOf))) {
      const wanted = new Set(paths.filter((p) => folderOf(p) === folder));
      const args = { folder, ...settings };
      const prep = await prepare(projectId, args, (path) => wanted.has(path));
      if (!prep.ok) {
        problems.push(prep.message);
        continue;
      }
      problems.push(...prep.report.rejected.map((r) => `${r.path}: ${r.message}`));
      if (prep.report.prepared === 0) continue;
      const asks = prep.asks ?? [];
      const refused = makeFoliageMaterials(service, projectId, asks.map((a) => a.settings), run);
      const done = refused ?? run('importAssets', args);
      if (!done.ok) {
        problems.push(`${[...wanted].join(', ')}: ${done.message}`);
        continue;
      }
      for (const { path, graphs } of asks) if (graphs.length > 0) problems.push(...bindGraphMaterials(service, projectId, (r) => recordedFile(r) === path, graphs, run).map((why) => `${path}: ${why}`));
    }
    return problems;
  }

  /** The catalog's asset records as the folder import reads them (none when the project cannot be read). */
  function catalogRecords(projectId: string): KnownRecord[] {
    const captured = service.readCapturedV3(projectId);
    if (!captured.ok) return [];
    return ((captured.read as unknown as { content?: { assets?: KnownRecord[] } }).content?.assets ?? []) as KnownRecord[];
  }

  return { prepare, reimportKnown, importFiles };
}

export type FolderImport = ReturnType<typeof createFolderImport>;
