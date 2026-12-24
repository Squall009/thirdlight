/**
 * Folder import on the backend: before an `importAssets` command runs, every
 * new supported file of its folder is inspected where it is (converted first
 * when it is an FBX, or a PNG/JPEG the request encodes to KTX2), and the
 * facts are handed to the workspace, which gives each file its id at the
 * command. The command itself is the only write of project state; the files
 * stay where the user put them.
 *
 * After the command, a file already imported is imported again when it
 * changed (its digest against its version's, as the file check does) and
 * skipped when not.
 * What the import skipped, what no importer takes
 * and what an importer refused is reported next to the command's result,
 * never a reason to refuse the rest.
 *
 * With `partFor` (a rig), every new model is a part of that rig from its
 * first version, so its skinned meshes get their generated levels at this
 * import: each model's bones are checked against the rig's first, and a file
 * the rig cannot wear is rejected alone (never imported as a plain model). A
 * file already imported keeps its record's `partFor`; one whose record names
 * another rig is rejected and left as it is.
 */
import { readFileSync } from 'node:fs';

import { MESH_LOD_RATIOS_DEFAULT } from '@thirdlight/project-model/limits';
import { assetNameOfFile, partBonesRefusal, readGlbImportSettings, recordFieldsOf, type GlbImportSettings, type PreparedImportFile, type WorkspaceService } from '@thirdlight/workspace';

import type { AssetFileCheck } from './asset-files';
import { graphBindings, type GraphBinding } from './glb-graph-materials';
import { EXTRACT_TEXTURES_ON_NEW_IMPORT, type TextureExtraction, type TextureExtractionReport } from './model-textures';
import type { Ktx2Mode } from './texture-encode';

/** What a folder import did besides the assets it added. */
export interface FolderImportReport {
  folder: string;
  /** Files prepared for the command (the command's change lists the assets). */
  prepared: number;
  /** Files the catalog already imports, unchanged (not imported again). */
  skipped: { path: string; assetId: string }[];
  /** Files the catalog already imports that changed: imported again (their assets' new versions), each its own undo step. */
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

export interface FolderImportDeps {
  service: WorkspaceService;
  assetFiles: AssetFileCheck;
  /** New models' images become texture assets ("extract textures": the request's `extractTextures`, else the default for new imports). */
  textures?: TextureExtraction;
  now: () => number;
}

/** The catalog fields a folder import reads of an existing record. */
type KnownRecord = { assetId: string; partFor?: string; currentVersion: number; versions: { version: number; skin?: unknown[] }[] };

/** Why a known file is left alone: the command names another rig than its record's. */
const PART_FOR_DIFFERS = 'part_for_differs';

function utcSecond(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function createFolderImport(deps: FolderImportDeps) {
  const { service } = deps;

  /** Inspect a folder's new files and hand them to the workspace for the coming `importAssets`. */
  async function prepare(projectId: string, args: unknown): Promise<{ ok: true; report: FolderImportReport; settings?: GlbImportSettings[]; graphs?: { path: string; bindings: GraphBinding[] }[] } | { ok: false; code: string; message: string; path?: string }> {
    const a = typeof args === 'object' && args !== null && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
    const folder = a['folder'];
    // Malformed args are the command's to refuse (field errors with their paths).
    if (typeof folder !== 'string') return { ok: true, report: { folder: '', prepared: 0, skipped: [], unsupported: [], rejected: [] } };
    const ktx2 = a['ktx2'] === 'color' || a['ktx2'] === 'normal' || a['ktx2'] === 'data' ? (a['ktx2'] as Ktx2Mode) : undefined;
    const extract = typeof a['extractTextures'] === 'boolean' ? a['extractTextures'] : EXTRACT_TEXTURES_ON_NEW_IMPORT;
    // Generated levels only when asked: a new model is drawn as authored by default.
    const lods = a['generateLods'] === true ? MESH_LOD_RATIOS_DEFAULT : null;
    const partFor = typeof a['partFor'] === 'string' ? a['partFor'] : undefined;
    const rig = partFor !== undefined ? catalogRecords(projectId).find((r) => r.assetId === partFor) : undefined;
    // A rig the catalog lacks is the command's refusal; nothing is inspected or converted for it.
    if (partFor !== undefined && rig === undefined) return { ok: true, report: { folder, prepared: 0, skipped: [], unsupported: [], rejected: [] } };
    const scanned = service.scanAssetFolder(projectId, folder);
    if (!scanned.ok) return { ok: false, code: scanned.error.code, message: scanned.error.message ?? scanned.error.code, path: '/args/folder' };
    const scan = scanned.scan;
    const report: FolderImportReport = { folder, prepared: 0, skipped: scan.known, unsupported: scan.unsupported, rejected: [] };
    const files: PreparedImportFile[] = [];
    const importedAt = utcSecond(deps.now());
    // Texture files a model's extraction already prepared are not prepared again as the folder's own.
    const preparedPaths = new Set<string>();
    for (const f of scan.files) {
      if (preparedPaths.has(f.path.toLowerCase())) continue;
      let inspected: Awaited<ReturnType<typeof deps.assetFiles.importFile>> | null = null;
      if (rig !== undefined && f.kind === 'model') {
        inspected = await deps.assetFiles.importFile(projectId, f.path, f.kind, {});
        if ('code' in inspected) {
          report.rejected.push({ path: f.path, code: inspected.code, message: inspected.message });
          continue;
        }
        const skin = inspected.args['skin'] as unknown[] | undefined;
        const refused = partBonesRefusal({ assetId: f.path, currentVersion: 1, versions: [{ version: 1, ...(skin !== undefined ? { skin } : {}) }] } as unknown as Parameters<typeof partBonesRefusal>[0], rig as unknown as Parameters<typeof partBonesRefusal>[1]);
        if (refused !== null) {
          report.rejected.push({ path: f.path, code: refused.code, message: refused.message ?? refused.code });
          continue;
        }
      }
      if ((extract || lods !== null) && f.kind === 'model' && /\.glb$/i.test(f.path) && deps.textures !== undefined) {
        const done = await extractModel(projectId, f, deps.textures, { extract, lods, skinned: rig !== undefined }, importedAt, files, preparedPaths, report);
        if (done) continue;
      }
      const r = inspected ?? await deps.assetFiles.importFile(projectId, f.path, f.kind, ktx2 !== undefined ? { ktx2 } : {});
      if ('code' in r) {
        report.rejected.push({ path: f.path, code: r.code, message: r.message });
        continue;
      }
      files.push({
        path: f.path,
        idHint: f.sidecar?.id ?? null,
        labels: f.sidecar?.labels ?? [],
        item: { kind: r.kind, displayName: assetNameOfFile(f.path), importedAt, ...(r.args as Omit<PreparedImportFile['item'], 'kind' | 'displayName' | 'importedAt'>) },
      });
    }
    const settings: GlbImportSettings[] = [];
    const graphs: { path: string; bindings: GraphBinding[] }[] = [];
    for (const f of files) {
      const glb = f.item.kind === 'model' ? fileBytes(projectId, f.path) : null;
      const own = glb === null ? null : readGlbImportSettings(glb);
      if (own === null) continue;
      const bindings = graphBindings(glb!, own);
      if (bindings.length > 0) graphs.push({ path: f.path, bindings });
      settings.push(own);
      f.item = { ...f.item, ...recordFieldsOf(own) };
      if (own.ignored.length > 0) (report.settingsIgnored ??= []).push({ path: f.path, settings: own.ignored });
    }
    const kept = service.prepareAssetImport(projectId, folder, files);
    if (!kept.ok) return { ok: false, code: kept.error.code, message: kept.error.message ?? kept.error.code };
    report.prepared = files.length;
    return { ok: true, report, settings, graphs };
  }

  /**
   * After the `importAssets` command (its own revision, as sent): the folder's files already imported, each changed
   * one imported again by the file check's re-import (its own command and undo step), the rest left in `skipped`.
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
   * A new model file converted: its images extracted (its texture files,
   * written into `<model>_textures/` inside the folder, and the model itself
   * go into the same `importAssets`; the model names its textures by file,
   * and the command gives them their ids) and/or its levels generated. False:
   * nothing was converted (the file is imported as it is).
   */
  async function extractModel(
    projectId: string,
    f: { path: string; sidecar: { id: string; labels: string[] } | null },
    textures: TextureExtraction,
    settings: { extract: boolean; lods: readonly number[] | null; skinned: boolean },
    importedAt: string,
    files: PreparedImportFile[],
    preparedPaths: Set<string>,
    report: FolderImportReport,
  ): Promise<boolean> {
    const src = service.conversionSource(projectId, f.path);
    if (!src.ok) return false;
    const glb = textures.readModelFile(projectId, f.path, src.digest);
    if (glb === null) return false;
    const slash = f.path.lastIndexOf('/');
    const planned = await textures.plan(projectId, { glb, original: { sourceDigest: src.digest, sourceByteLength: src.byteLength, sourcePath: f.path }, folder: f.path.slice(0, Math.max(0, slash)), stem: f.path.slice(slash + 1).replace(/\.[^.]+$/, ''), ...settings });
    if (!planned.ok || planned.plan.model === null) return false;
    const p = planned.plan;
    for (const t of p.files) {
      // A texture file this or another model of the import already prepared is that one.
      if (preparedPaths.has(t.path.toLowerCase())) continue;
      preparedPaths.add(t.path.toLowerCase());
      files.push(t);
    }
    const m = p.model!;
    files.push({
      path: f.path,
      idHint: f.sidecar?.id ?? null,
      labels: f.sidecar?.labels ?? [],
      item: { kind: 'model', displayName: assetNameOfFile(f.path), importedAt, convertedFrom: m.convertedFrom, sourceDigest: m.sourceDigest, sourceByteLength: m.sourceByteLength, importRecipe: m.importRecipe, metrics: m.metrics, ...(m.skin !== undefined ? { skin: m.skin } : {}), ...(settings.extract ? { extractTextures: true } : {}) } as PreparedImportFile['item'],
      texturePaths: p.imagePaths,
    });
    (report.extracted ??= []).push({ path: f.path, images: p.report.images, ...(p.report.lods !== undefined ? { lods: p.report.lods } : {}) });
    return true;
  }

  /** The bytes of a GLB in the game folder (null: another format, or not there). */
  function fileBytes(projectId: string, path: string): Uint8Array | null {
    if (!/\.glb$/i.test(path)) return null;
    const src = service.conversionSource(projectId, path);
    return src.ok ? new Uint8Array(readFileSync(src.real)) : null;
  }

  /** The catalog's asset records as the folder import reads them (none when the project cannot be read). */
  function catalogRecords(projectId: string): KnownRecord[] {
    const captured = service.readCapturedV3(projectId);
    if (!captured.ok) return [];
    return ((captured.read as unknown as { content?: { assets?: KnownRecord[] } }).content?.assets ?? []) as KnownRecord[];
  }

  return { prepare, reimportKnown };
}

export type FolderImport = ReturnType<typeof createFolderImport>;
