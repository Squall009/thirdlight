/**
 * Assets' files imported again, however many at once, for one `updateAssets`
 * command: files that changed, files somewhere else now, conversions the
 * import cache no longer holds, and assets to import with another setting.
 *
 * `prepare` does the work, side by side on the import threads and the
 * encoder's (`asset-import.ts`, `model-extraction.ts`), and holds up nobody;
 * the outcome does not depend on which file is done first. `apply` hands the
 * facts to the workspace, runs the command, and says what became of each
 * asset. A file no importer takes, one saved again meanwhile, or one the
 * project cannot take as it is now is reported and left; the others go in.
 *
 * The callers decide what to look at: the file check (`asset-files.ts`), a
 * folder import's files already imported, and the `updateAssets` an editor or
 * an agent sends.
 */
import { DEFAULT_ASSET_FOLDER, fileStem, type AssetFileEntry, type CommandError, type MutationSuccess, type PreparedImportFile, type PreparedUpdateFile, type UpdateAssetsChange, type WorkspaceService } from '@thirdlight/workspace';

import { factsArgs, type AssetImport } from './asset-import';
import type { AssetKind, Refused } from './asset-jobs';
import type { FileProgress } from './file-progress';
import type { ExtractionInput, ExtractionPlan, ModelExtraction, ReplacedPicture } from './model-extraction';
import { modelConversion, type ModelConversion } from './model-textures';
import { followImages, type GraphBinding } from './glb-graph-materials';
import type { GlbLodOutcome } from './glb-lods';
import { commandsAfter, type RunOp } from './glb-import-settings';
import type { Ktx2Mode } from './texture-encode';

/** One asset imported again. */
export interface AssetReimport {
  assetId: string;
  file: string;
  /** The asset's version after the re-import. */
  version: number;
  reason: 'file_changed' | 'converted_again' | 'settings_changed';
  /** The file's recorded digest before the re-import. */
  oldDigest: string;
  /** The file's digest the re-import recorded. */
  newDigest: string;
}

/** The import settings an update gives its assets (absent: each keeps its own). */
export interface UpdateSettings {
  ktx2?: 'none' | Ktx2Mode;
  extractTextures?: boolean;
  generateLods?: boolean;
}

/** One asset to work on. */
export interface UpdateItem {
  /** The file check's look at it. */
  readonly entry: AssetFileEntry;
  /** Its file: the entry's, or where a moved one is now. */
  readonly file: string;
  /** Why it is imported again; `lost`: the import cache does not hold its conversion; `moved`: only its file's place is new. */
  readonly why: 'file_changed' | 'settings_changed' | 'lost' | 'moved';
}

export interface UpdateFailure {
  assetId: string;
  file: string | null;
  code: string;
  message: string;
}

/** What became of an update's assets. */
export interface UpdateOutcome {
  moved: { assetId: string; from: string | null; to: string }[];
  reimported: AssetReimport[];
  /** Conversions made again as they were recorded (nothing of the project changed). */
  rebuilt: { assetId: string; file: string }[];
  failed: UpdateFailure[];
  /** Models converted: what became of their images, and their generated levels. */
  extracted: { assetId: string; file: string; images: ExtractionPlan['report']['images']; lods?: ExtractionPlan['report']['lods'] }[];
}

/** An update ready for its command. */
export interface PreparedUpdate {
  readonly added: readonly PreparedImportFile[];
  readonly changed: readonly (PreparedUpdateFile & { reported: Omit<AssetReimport, 'version'> })[];
  readonly moved: readonly { assetId: string; from: string | null; to: string }[];
  /** Texture files written for changed models: taken back when their model stays as it was. */
  readonly written: readonly { path: string; digest: string }[];
  /** The pictures of changed models put in the place of their old ones: the next versions of those textures, and the old files back when their models stay as they were. */
  readonly pictures: readonly ReplacedPicture[];
  /** A changed model with those of its pictures: they come in together or not at all. */
  readonly together: readonly (readonly string[])[];
  /** Changed models drawn with materials of their own: their records as they are, and the pictures their files' graph materials draw. */
  readonly pictured: readonly { record: DrawnRecord; graphs: readonly GraphBinding[] }[];
  readonly outcome: UpdateOutcome;
}

/** A model's record as far as its materials go. */
type DrawnRecord = { assetId: string; materials?: Record<string, string>; textures?: Record<string, string> };

export type CommandOutcome = { ok: true; result: MutationSuccess } | { ok: false; code: string; message: string; error?: CommandError };

type Imported = { ok: true; args: Record<string, unknown>; texturePaths?: Record<string, string>; lods?: GlbLodOutcome } | Refused;

export interface AssetUpdateDeps {
  readonly service: WorkspaceService;
  readonly imports: AssetImport;
  /** Models' images taken out and levels generated (absent: models are imported as they are). */
  readonly extraction?: ModelExtraction;
  /** Told how far the work is. */
  readonly progress?: FileProgress;
  readonly now: () => number;
}

/** How many files are checked against the disk before the backend answers others. */
const CHECKED_PER_SLICE = 256;

/** The file a version's args record, by its digest (a converted one's original). */
function fileDigestOf(args: Record<string, unknown>): string {
  return (args['convertedFrom'] as { sourceDigest: string } | undefined)?.sourceDigest ?? (args['sourceDigest'] as string);
}

/** Whether a model's file is a GLB an import can convert (an FBX's stored GLB is its converter's). */
export function convertsGlb(e: AssetFileEntry, file: string): boolean {
  return e.kind === 'model' && (e.converted === undefined ? /\.glb$/i.test(file) : e.converted.format === 'glb');
}

/** Whether Blender makes a model's GLB of its file: it can have levels generated, and keeps its images. */
const convertsFbx = (e: AssetFileEntry): boolean => e.converted?.format === 'fbx';

/** Why a model that was to get levels stays as it is: none could be made of it. */
const noLevels = (file: string, lods: GlbLodOutcome | undefined): Refused => ({ ok: false, code: 'conversion_failed', message: `${file}: ${lods !== undefined && 'error' in lods ? lods.error : 'no level of detail could be made of it'}` });

/** How a model's current version was converted. */
const conversionOf = (e: AssetFileEntry): ModelConversion => ({ extract: e.extract !== undefined, lods: e.converted?.lods ?? null });

/**
 * Whether these settings change how an asset is imported. One they do not
 * apply to (a KTX2 encoding for a model or a file that is KTX2 already, the
 * images of an FBX) stays as it is.
 */
export function settingsChange(e: AssetFileEntry, file: string, s: UpdateSettings): boolean {
  if (e.kind === 'texture' && s.ktx2 !== undefined && e.packed !== true && /\.(png|jpe?g|webp)$/i.test(file)) return (e.converted?.encoding ?? 'none') !== s.ktx2;
  const glb = convertsGlb(e, file);
  if (!glb && !convertsFbx(e)) return false;
  const had = conversionOf(e);
  return (glb && (s.extractTextures ?? had.extract) !== had.extract) || (s.generateLods !== undefined && s.generateLods !== (had.lods !== null));
}

export function createAssetUpdate(deps: AssetUpdateDeps) {
  const { service, imports } = deps;

  /** Import one file as its record (or the setting) says: converted or encoded, or as it is. `exact`: a conversion made again as it is recorded. */
  const importFile = async (projectId: string, { entry: e, file, why }: UpdateItem, settings: UpdateSettings, exact = false): Promise<Imported> => {
    const mode = e.kind === 'texture' ? (settings.ktx2 ?? e.converted?.encoding ?? 'none') : 'none';
    const { lods } = modelConversion(settings, conversionOf(e), null);
    const r = await imports.importFile(projectId, file, e.kind as AssetKind, { ...(mode !== 'none' ? { ktx2: mode as Ktx2Mode } : {}), model: { lods, exact } });
    // An FBX that was to get levels and got none is as it was: no new version for that.
    const none = r.ok && why === 'settings_changed' && convertsFbx(e) && lods !== null && (r.args['convertedFrom'] as { lods?: unknown }).lods === undefined;
    return none ? noLevels(file, r.lods) : r;
  };

  /** What the import cache lost, made again exactly as its version records it. */
  const convertAgain = async (projectId: string, item: UpdateItem): Promise<Imported> => {
    const { entry: e, file } = item;
    const conv = e.converted!;
    if (conv.format !== 'glb') return importFile(projectId, item, {}, true);
    const src = await imports.run(projectId, 'readSource', { path: file });
    if (!src.ok) return src;
    const textures = e.extract?.textures ?? {};
    const c = await imports.run(projectId, 'convertModel', { source: { path: file }, digest: src.digest, taken: Object.keys(textures).map(Number), lods: conv.lods ?? null, exact: true, converter: conv.converter }, { holds: src.byteLength });
    if (!c.ok) return { ok: false, code: c.code, message: `${file}: ${c.message}` };
    if (c.model === null) return { ok: false, code: 'conversion_failed', message: `${file}: its images could not be taken out again` };
    return { ok: true, args: { convertedFrom: c.model.convertedFrom, ...factsArgs(c.model), ...(Object.keys(textures).length > 0 ? { textures } : {}) } };
  };

  /** Import these assets' files, side by side; nothing of the project changes yet. */
  async function prepare(projectId: string, items: readonly UpdateItem[], settings: UpdateSettings = {}): Promise<PreparedUpdate> {
    const outcome: UpdateOutcome = { moved: [], reimported: [], rebuilt: [], failed: [], extracted: [] };
    const fail = ({ entry, file }: UpdateItem, r: Omit<Refused, 'ok'>): void => void outcome.failed.push({ assetId: entry.assetId, file, code: r.code, message: r.message });
    const importedAt = new Date(deps.now()).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const todo = items.filter((i) => {
      if (i.entry.animated !== true || i.why === 'moved' || i.why === 'lost') return true;
      fail(i, { code: 'animation_mapping_required', message: `${i.file} changed; the asset's animation roles must be chosen again: re-import it from the Assets tab` });
      return false;
    });

    // The models whose images are taken out or whose levels are generated are planned together: a picture several carry is one texture.
    const captured = service.readCapturedV3(projectId);
    const project = captured.ok ? (captured.read.content as { settings?: unknown } | null)?.settings : undefined;
    const models = new Map<UpdateItem, ModelConversion & { at: number }>();
    for (const i of todo) {
      if (deps.extraction === undefined || i.why === 'moved' || i.why === 'lost' || !convertsGlb(i.entry, i.file)) continue;
      const c = modelConversion(settings, conversionOf(i.entry), project);
      if (c.extract || c.lods !== null) models.set(i, { ...c, at: models.size });
    }
    const job = deps.progress?.(projectId, todo.length);
    const planned = models.size === 0 ? Promise.resolve([]) : (await deps.extraction!.begin(projectId, [...models].map(([i, c]) => modelInput(i, c)))).finish(() => job?.done());
    const plans = new Map<UpdateItem, ExtractionPlan>();
    const importModel = async (i: UpdateItem, c: ModelConversion & { at: number }): Promise<Imported> => {
      const r = (await planned)[c.at]!;
      if (!r.ok) return r;
      plans.set(i, r.plan);
      const { model, imagePaths, report } = r.plan;
      const extract = c.extract ? { extractTextures: true } : {};
      if (model !== null) return { ok: true, args: { ...factsArgs(model), convertedFrom: model.convertedFrom, ...extract }, texturePaths: imagePaths };
      // Nothing of it was converted, as before: no new version for that.
      if (i.why === 'settings_changed' && i.entry.converted === undefined && c.extract === conversionOf(i.entry).extract) return noLevels(i.file, report.lods);
      const plain = await importFile(projectId, i, settings);
      return plain.ok ? { ok: true, args: { ...plain.args, ...extract } } : plain;
    };
    const imported = await Promise.all(
      todo.map((i): Promise<Imported | null> => {
        const c = models.get(i);
        if (c !== undefined) return importModel(i, c);
        return (i.why === 'moved' ? Promise.resolve(null) : i.why === 'lost' ? convertAgain(projectId, i) : importFile(projectId, i, settings)).finally(() => job?.done());
      }),
    ).finally(() => job?.end());

    const changed: (PreparedUpdateFile & { reported: Omit<AssetReimport, 'version'> })[] = [];
    const moved: { assetId: string; from: string | null; to: string }[] = [];
    const written: { path: string; digest: string }[] = [];
    const pictures = [...plans.values()].flatMap((p) => p.replaced);
    const pictureAt = new Map(pictures.map((p) => [p.path, p.assetId]));
    const together = [...plans].flatMap(([i, p]) => {
      const own = Object.values(p.imagePaths).flatMap((path) => pictureAt.get(path) ?? []);
      return own.length === 0 ? [] : [[i.entry.assetId, ...new Set(own)]];
    });
    for (const [n, i] of todo.entries()) {
      if (n % CHECKED_PER_SLICE === CHECKED_PER_SLICE - 1) await new Promise((done) => setImmediate(done));
      const { entry: e, file } = i;
      const { assetId } = e;
      const r = imported[n]!;
      const plan = plans.get(i);
      written.push(...(plan?.written ?? []));
      if (r !== null && !r.ok) {
        fail(i, i.why === 'lost' ? { code: r.code, message: `the imported data could not be made again: ${r.message}` } : r);
        continue;
      }
      // Saved again while it was imported: the command would refuse them all for it, the next check takes it in.
      const newDigest = r === null ? e.digest : fileDigestOf(r.args);
      if (service.gameFileDigest(projectId, file) !== newDigest) {
        fail(i, { code: 'asset_source_changed', message: `${file} changed while it was imported; the next check imports it` });
        continue;
      }
      if (e.file !== file) moved.push({ assetId, from: e.file, to: file });
      if (r === null) continue;
      if (i.why === 'lost' && r.args['sourceDigest'] === e.converted?.digest) {
        outcome.rebuilt.push({ assetId, file });
        continue;
      }
      if (plan !== undefined && plan.model !== null) {
        outcome.extracted.push({ assetId, file, images: plan.report.images, ...(plan.report.lods !== undefined ? { lods: plan.report.lods } : {}) });
      } else if (r.lods !== undefined) {
        outcome.extracted.push({ assetId, file, images: [], lods: r.lods });
      }
      const off = settings.extractTextures === false && convertsGlb(e, file) ? { extractTextures: false } : {};
      changed.push({
        assetId,
        item: { ...r.args, ...off, importedAt } as unknown as PreparedUpdateFile['item'],
        ...(r.texturePaths !== undefined ? { texturePaths: r.texturePaths } : {}),
        // The converter made other bytes of the same file (another Blender, another encoder): they are the asset's data from now on.
        reported: { assetId, file, reason: i.why === 'settings_changed' ? 'settings_changed' : i.why === 'lost' ? 'converted_again' : 'file_changed', oldDigest: e.digest, newDigest },
      });
    }
    // A new texture several models carry is listed with the first of them, which may have failed above: what counts is whether a model that goes in names it.
    const named = new Set(changed.flatMap((c) => Object.values(c.texturePaths ?? {})).map((p) => p.toLowerCase()));
    const added = [...plans.values()].flatMap((p) => p.files).filter((f) => named.has(f.path.toLowerCase()));
    // Their graph materials follow the pictures of the new files, once these are in.
    const assets = captured.ok ? ((captured.read.content as { assets?: DrawnRecord[] } | null)?.assets ?? []) : [];
    const drawn = new Map(assets.filter((a) => a.materials !== undefined).map((a) => [a.assetId, a]));
    const pictured = await Promise.all(
      changed.flatMap((c) => {
        const record = c.texturePaths === undefined ? undefined : drawn.get(c.assetId);
        return record === undefined ? [] : [imports.modelAsks(projectId, { path: c.reported.file }, c.reported.newDigest).then((asks) => ({ record, graphs: asks?.graphs ?? [] }))];
      }),
    );
    return { added, changed, moved, written, pictures, together, pictured, outcome };
  }

  /** Run the command (`run`) with what was prepared, and say what became of each asset; `after` runs what its models' materials need then (one undo step with it). */
  function apply<R extends CommandOutcome>(projectId: string, update: PreparedUpdate, run: () => R, after: RunOp): { run: R; outcome: UpdateOutcome } {
    const { outcome } = update;
    const pictures = update.pictures.map((p): PreparedUpdateFile => ({ assetId: p.assetId, item: p.item as unknown as PreparedUpdateFile['item'] }));
    const kept = service.prepareAssetUpdate(projectId, { added: update.added, changed: [...update.changed, ...pictures], moved: update.moved.map(({ assetId, to }) => ({ assetId, sourcePath: to })), together: update.together });
    const r = run();
    const change = r.ok ? (r.result.change as UpdateAssetsChange) : null;
    // A texture file whose model stays as it was goes again; one that is an asset now stays.
    const inUse = new Set((change?.added ?? []).map((a) => recordedFile(a)?.toLowerCase()));
    for (const w of update.written) if (!inUse.has(w.path.toLowerCase())) service.removeWrittenFile(projectId, w.path, w.digest);
    const why = new Map<unknown, { code: string; message: string }>(r.ok ? change!.refused.map((x) => [x.assetId, x]) : (r.error?.details ?? []).map((d) => [d.found, { code: d.code, message: d.message ?? d.code }]));
    const versions = new Map((change?.updated ?? []).map((a) => [a.assetId, a.currentVersion]));
    for (const p of update.pictures) if (!versions.has(p.assetId)) service.putBackReplacedFile(projectId, p.path, p.digest, p.had);
    const general = r.ok ? null : { code: kept.ok ? r.code : kept.error.code, message: r.message };
    for (const c of update.changed) {
      const refused = why.get(c.assetId) ?? general;
      if (refused !== null) outcome.failed.push({ assetId: c.assetId, file: c.reported.file, code: refused.code, message: refused.message });
      else outcome.reimported.push({ ...c.reported, version: versions.get(c.assetId) ?? 0 });
    }
    const refusedIds = new Set(outcome.failed.map((f) => f.assetId));
    for (const m of update.moved) {
      const refused = why.get(m.assetId) ?? general;
      if (versions.has(m.assetId)) outcome.moved.push(m);
      else if (refused !== null && !refusedIds.has(m.assetId)) outcome.failed.push({ assetId: m.assetId, file: m.from, code: refused.code, message: refused.message });
    }
    outcome.extracted = outcome.extracted.filter((x) => !refusedIds.has(x.assetId));
    const now = new Map(((change?.updated ?? []) as DrawnRecord[]).map((a) => [a.assetId, a]));
    const follow = commandsAfter(service, projectId, after);
    for (const { record, graphs } of update.pictured) {
      const textures = now.get(record.assetId)?.textures;
      const refused = textures === undefined ? null : followImages(service, projectId, record, graphs, textures, follow.run);
      if (refused !== null) outcome.failed.push({ assetId: record.assetId, file: null, code: refused.code, message: `imported again, but its graph material still draws the old pictures: ${refused.message}` });
    }
    follow.done();
    return { run: r, outcome };
  }

  return { prepare, apply };
}

/** An asset record as far as its file goes. */
export interface RecordWithFile {
  readonly assetId: string;
  readonly currentVersion: number;
  readonly versions: readonly { readonly version: number; readonly sourcePath?: string; readonly convertedFrom?: { readonly sourcePath?: string } }[];
}

/** The file an asset's current version was imported from (a converted one's original). */
export function recordedFile(a: RecordWithFile): string | undefined {
  const v = a.versions.find((x) => x.version === a.currentVersion);
  return v?.convertedFrom?.sourcePath ?? v?.sourcePath;
}

/** A model's file as its conversion reads it, and the version it follows. */
function modelInput({ entry, file }: UpdateItem, { extract, lods }: ModelConversion): ExtractionInput {
  const slash = file.lastIndexOf('/');
  const before = entry.extract === undefined ? {} : { before: { assetId: entry.assetId, digest: entry.digest, textures: entry.extract.textures } };
  return { source: { path: file }, folder: slash <= 0 ? DEFAULT_ASSET_FOLDER : file.slice(0, slash), stem: fileStem(file.slice(slash + 1).replace(/\.[^.]+$/, ''), entry.assetId), extract, lods, ...before };
}

export type AssetUpdate = ReturnType<typeof createAssetUpdate>;
