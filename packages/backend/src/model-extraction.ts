/**
 * Models converted at their import: the pictures taken out of them as
 * texture files, their levels of detail generated. Any number of models are
 * planned together:
 *
 * 1. `begin` reads every model on the import threads and then decides, in
 *    the models' order and in one place, what each picture is: a texture the
 *    project already has, one an earlier model of the same call makes from
 *    the same bytes, a lossless original beside the model, or a new file
 *    (`<model>_textures/<picture>`, the first free name). So the outcome is
 *    the same however the threads run, and a picture twenty models carry
 *    becomes one texture, as if they had been imported one after another.
 * 2. `finish` writes the new files, encodes them (as many at once as the
 *    encoder has threads), and converts each model once its pictures are
 *    done. A picture whose texture cannot be made stays inside its model,
 *    and the report says why.
 *
 * Nothing here changes the project: the callers import what is planned
 * (`model-textures.ts`, `folder-import.ts`).
 */
import { MODEL_LOD_RATIOS } from '@thirdlight/project-model/limits';
import { assetNameOfFile, pictureFolderOf, type PreparedImportFile, type WorkspaceService } from '@thirdlight/workspace';

import { factsArgs, type AssetImport } from './asset-import';
import { imageStem, type ExtractedModelFacts, type ModelPicture, type ModelSource, type Refused } from './asset-jobs';
import type { GlbImageMime } from './glb-images';
import type { GlbLodReport } from './glb-lods';
import type { Ktx2Mode } from './texture-encode';

/** One image of an extraction: the texture it became, or why it stayed inside the file. */
export interface ExtractedImage {
  image: number;
  name: string | null;
  /** The texture's file in the game folder (absent: kept inside the model). */
  file?: string;
  /** A texture made from the same bytes was there already (the project's, or an earlier picture's of this import). */
  reused?: boolean;
  /** The KTX2 encoding the image got (absent: imported as it is). */
  encoding?: Ktx2Mode;
  /** The lossless PNG beside the model the texture was encoded from, in place of the file's lossy image. */
  from?: string;
  /** Why it stayed inside the file, or came in without a KTX2 encode. */
  note?: string;
}

/** What an extraction did, next to the publish's result. */
export interface TextureExtractionReport {
  images: ExtractedImage[];
  /** Texture assets this import created. */
  created: string[];
  /** The levels of detail generated (the "generate LODs" setting), or why none were. */
  lods?: GlbLodReport | { error: string };
  /** Settings the new model's own file asks for that were not taken, and why (`GlbImportSettings`). */
  settingsIgnored?: string[];
}

/**
 * The levels of detail a model's import generates: at these triangle shares, none (null), or at the engine's if bones
 * move the model (`with-bones`: a new model nobody said anything about; characters stand about by the dozen).
 */
export type LodsWanted = readonly number[] | 'with-bones' | null;

/** A model to convert. */
export interface ExtractionInput {
  readonly source: ModelSource;
  /** The bytes the caller saw (absent: whatever the file holds now). */
  readonly digest?: string;
  /** The file's size, when the caller knows it. */
  readonly byteLength?: number;
  /** The folder its texture folder `<stem>_textures/` goes into (a lossless original is looked for here too). */
  readonly folder: string;
  readonly stem: string;
  /** Take the pictures out. */
  readonly extract: boolean;
  readonly lods: LodsWanted;
}

export interface ExtractionPlan {
  /** The model's facts without the extracted images (null: nothing was converted; the file is published as it is). */
  model: ExtractedModelFacts | null;
  /** The folder the texture files are in (the `importAssets` of the new ones). */
  folder: string;
  /** The new texture files' prepared imports (a file several models of one call use is listed with the first). */
  files: PreparedImportFile[];
  /** Each extracted image's texture file (a new one, or an existing asset's). */
  imagePaths: Record<string, string>;
  /** Files written for this extraction (taken back when the import does not happen). */
  written: { path: string; digest: string }[];
  report: TextureExtractionReport;
}
export type ExtractionResult = { ok: true; plan: ExtractionPlan } | Refused;

export interface Extraction {
  /** The files the new textures are made from (lower case): the folder's own import leaves them to this. */
  readonly claimed: ReadonlySet<string>;
  /** Write, encode and convert: each model's plan, in the order they were given (`onModel`: called as each is done). */
  finish(onModel?: () => void): Promise<ExtractionResult[]>;
}

export interface TextureRecordLike {
  assetId: string;
  kind?: string;
  currentVersion: number;
  versions: { version: number; sourceDigest: string; sourcePath?: string; convertedFrom?: { format?: string; sourceDigest: string; sourcePath?: string; encoding?: string; lods?: number[] } }[];
}

const EXT_OF: Readonly<Record<GlbImageMime, string>> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/ktx2': 'ktx2' };
/** The free names tried for one picture. */
const NAME_TRIES = 1000;

/** The textures of the project a picture can already be: by the bytes of their file and how it was encoded, and by path. */
function projectTextures(assets: readonly TextureRecordLike[]): { byBytes: Map<string, string>; paths: Set<string>; taken: Set<string> } {
  const byBytes = new Map<string, string>();
  const paths = new Set<string>();
  const taken = new Set<string>();
  for (const a of assets) {
    for (const v of a.versions) for (const p of [v.sourcePath, v.convertedFrom?.sourcePath]) if (p !== undefined) taken.add(p.toLowerCase());
    if (a.kind !== 'texture') continue;
    for (const v of a.versions) {
      const path = v.convertedFrom?.sourcePath ?? v.sourcePath;
      if (path !== undefined) paths.add(path.toLowerCase());
    }
    const v = a.versions.find((x) => x.version === a.currentVersion);
    if (v === undefined) continue;
    const c = v.convertedFrom;
    if (c !== undefined && c.sourcePath !== undefined) byBytes.set(`${c.sourceDigest}|${c.encoding ?? 'plain'}`, c.sourcePath);
    else if (c === undefined && v.sourcePath !== undefined) byBytes.set(`${v.sourceDigest}|plain`, v.sourcePath);
  }
  return { byBytes, paths, taken };
}

/** A texture to make: its file, and the picture written there (null: the file is there). */
interface PictureTask {
  readonly path: string;
  readonly digest: string;
  readonly mode: Ktx2Mode | null;
  readonly from: { model: number; index: number } | null;
}
type MadePicture = { ok: true; file: PreparedImportFile; encoding: Ktx2Mode | null; note?: string; written: boolean } | { ok: false; why: string };

/** What one picture of a model becomes. */
interface PictureUse {
  readonly picture: ModelPicture;
  /** An existing texture's file, a texture being made, or nothing (`why`). */
  readonly becomes: { path: string } | PictureTask | { why: string };
  readonly reused: boolean;
}

export interface ModelExtractionDeps {
  readonly service: WorkspaceService;
  readonly imports: AssetImport;
  readonly now: () => number;
}

export function createModelExtraction(deps: ModelExtractionDeps) {
  const { service, imports } = deps;

  /** Read the models and decide what their pictures become. Nothing is written yet. */
  async function begin(projectId: string, inputs: readonly ExtractionInput[]): Promise<Extraction> {
    const reads = await Promise.all(
      inputs.map(async (input) => {
        const r = await imports.run(projectId, 'readModel', { source: input.source, folder: input.folder, pictures: input.extract, bones: input.lods === 'with-bones' }, input.byteLength !== undefined ? { holds: input.byteLength } : {});
        return r.ok && input.digest !== undefined && r.digest !== input.digest ? ({ ok: false, code: 'asset_source_changed', message: 'the model file changed since it was looked at' } satisfies Refused) : r;
      }),
    );
    const captured = service.readCapturedV3(projectId);
    const assets = captured.ok ? (((captured.read as unknown as { content?: { assets?: TextureRecordLike[] } }).content?.assets ?? []) as TextureRecordLike[]) : [];
    const known = projectTextures(assets);
    const tasks = new Map<string, PictureTask>();
    const byPath = new Map<string, PictureTask>();
    /** The first free `<folder>/<stem>[-n].<ext>` (the same bytes already there are that file). */
    const place = (folder: string, stem: string, ext: string, digest: string): { path: string; there: boolean } | null => {
      for (let n = 1; n < NAME_TRIES; n += 1) {
        const path = `${folder}/${n === 1 ? stem : `${stem}-${n}`}.${ext}`;
        if (known.taken.has(path.toLowerCase())) continue;
        const there = service.gameFileDigest(projectId, path);
        if (there === null || there === digest) return { path, there: there !== null };
      }
      return null;
    };
    const decide = (model: number, input: ExtractionInput, picture: ModelPicture): PictureUse => {
      const key = `${picture.digest}|${picture.mode ?? 'plain'}`;
      const same = known.byBytes.get(key);
      if (same !== undefined) return { picture, becomes: { path: same }, reused: true };
      const earlier = tasks.get(key);
      if (earlier !== undefined) return { picture, becomes: earlier, reused: true };
      // The PNG beside the model is the texture's file; else the picture is written out of the model.
      const folder = pictureFolderOf(input.folder, input.stem);
      const placed = picture.lossless !== null ? { path: picture.lossless, there: true } : place(folder, imageStem(picture), EXT_OF[picture.mime], picture.digest);
      if (placed === null) return { picture, becomes: { why: `the file could not be written into ${folder}` }, reused: false };
      const lower = placed.path.toLowerCase();
      // The file may be a texture already, encoded otherwise: the project's, or one another model of this call makes.
      if (known.paths.has(lower)) return { picture, becomes: { path: placed.path }, reused: true };
      const other = byPath.get(lower);
      if (other !== undefined) return { picture, becomes: other, reused: true };
      const task: PictureTask = { path: placed.path, digest: picture.digest, mode: picture.mode, from: placed.there ? null : { model, index: picture.index } };
      tasks.set(key, task);
      byPath.set(lower, task);
      known.taken.add(lower);
      return { picture, becomes: task, reused: false };
    };
    const uses = inputs.map((input, i) => {
      const r = reads[i]!;
      return r.ok ? r.pictures.map((p) => decide(i, input, p)) : [];
    });
    return { claimed: new Set(byPath.keys()), finish: (onModel) => finish(projectId, inputs, reads, uses, [...byPath.values()], onModel) };
  }

  async function finish(
    projectId: string,
    inputs: readonly ExtractionInput[],
    reads: readonly ({ ok: true; digest: string; byteLength: number; bones: boolean } | Refused)[],
    uses: readonly (readonly PictureUse[])[],
    tasks: readonly PictureTask[],
    onModel: (() => void) | undefined,
  ): Promise<ExtractionResult[]> {
    const importedAt = new Date(deps.now()).toISOString().replace(/\.\d{3}Z$/, 'Z');
    // Each model writes the pictures that are first found in it, in one job.
    const writes = inputs.map((input, i) => {
      const own = tasks.flatMap((t) => (t.from?.model === i ? [{ index: t.from.index, path: t.path }] : []));
      const r = reads[i]!;
      return own.length === 0 || !r.ok ? null : imports.run(projectId, 'writePictures', { source: input.source, digest: r.digest, pictures: own }, { holds: r.byteLength });
    });
    const make = async (t: PictureTask): Promise<MadePicture> => {
      let written = false;
      if (t.from !== null) {
        const w = await writes[t.from.model]!;
        const own = w.ok ? w.pictures.find((p) => p.index === t.from!.index) : undefined;
        if (own === undefined || own.why !== undefined) return { ok: false, why: `the file could not be written into ${t.path.slice(0, t.path.lastIndexOf('/'))}` };
        written = own.written;
      }
      const prepared = (args: Record<string, unknown>): PreparedImportFile => ({ path: t.path, idHint: null, labels: [], item: { kind: 'texture', displayName: assetNameOfFile(t.path), importedAt, ...args } as PreparedImportFile['item'] });
      let note: string | undefined;
      if (t.mode !== null) {
        const encoded = imports.encodes ? await imports.encodePicture(projectId, t.path, t.mode, t.digest) : null;
        if (encoded?.ok === true) return { ok: true, file: prepared({ convertedFrom: encoded.convertedFrom, ...factsArgs(encoded.facts) }), encoding: t.mode, written };
        // Over the largest image the encoder takes (or no encoder here): the image comes in as it is, without a mip chain to stream.
        note = encoded === null ? 'no KTX2 encoder on this server: imported as it is' : `not encoded to KTX2 (${encoded.message}): imported as it is`;
      }
      const plain = await imports.importFile(projectId, t.path, 'texture');
      if (plain.ok) return { ok: true, file: prepared(plain.args), encoding: null, ...(note !== undefined ? { note } : {}), written };
      if (written) service.removeWrittenFile(projectId, t.path, t.digest);
      return { ok: false, why: `the image was not accepted as a texture: ${plain.message}` };
    };
    const made = new Map(tasks.map((t) => [t, make(t)] as const));

    const convertOne = async (input: ExtractionInput, i: number) => {
      const r = reads[i]!;
      if (!r.ok) return r;
      const images: ExtractedImage[] = [];
      const imagePaths: Record<string, string> = {};
      const from = new Map<PictureTask, MadePicture>();
      for (const { picture, becomes, reused } of uses[i]!) {
        const entry: ExtractedImage = { image: picture.index, name: picture.name, ...(picture.lossless !== null ? { from: picture.lossless } : {}) };
        images.push(entry);
        if ('why' in becomes) {
          entry.note = becomes.why;
          continue;
        }
        let encoding = picture.mode;
        if ('digest' in becomes) {
          const m = await made.get(becomes)!;
          if (!m.ok) {
            entry.note = m.why;
            continue;
          }
          from.set(becomes, m);
          encoding = m.encoding;
          if (m.note !== undefined) entry.note = m.note;
        }
        entry.file = becomes.path;
        if (reused) entry.reused = true;
        if (encoding !== null) entry.encoding = encoding;
        imagePaths[String(picture.index)] = becomes.path;
      }
      const report: TextureExtractionReport = { images, created: [] };
      const taken = Object.keys(imagePaths).map(Number);
      const lods = input.lods === 'with-bones' ? (r.bones ? MODEL_LOD_RATIOS : null) : input.lods;
      if (taken.length === 0 && lods === null) return { ok: true as const, model: null, report, imagePaths: {}, from: new Map<PictureTask, MadePicture>() };
      const c = await imports.run(projectId, 'convertModel', { source: input.source, digest: r.digest, taken, lods }, { holds: r.byteLength });
      if (c.ok && c.lods !== undefined) report.lods = c.lods;
      if (c.ok && c.model !== null) return { ok: true as const, model: c.model, report, imagePaths, from };
      // The model comes in as it is, its pictures inside.
      if (!c.ok) {
        for (const e of images) {
          delete e.file;
          delete e.reused;
          delete e.encoding;
          e.note = c.message;
        }
        if (images.length === 0) report.lods = { error: c.message };
      }
      return { ok: true as const, model: null, report, imagePaths: {}, from: new Map<PictureTask, MadePicture>() };
    };
    const converted = await Promise.all(inputs.map((input, i) => convertOne(input, i).finally(onModel)));

    // A texture several models draw with is listed with the first of them; one no model draws with after all is taken back.
    const listed = new Set<PictureTask>();
    const plans = converted.map((c, i): ExtractionResult => {
      if (!c.ok) return c;
      const own = [...c.from].filter(([t]) => !listed.has(t));
      for (const [t] of own) listed.add(t);
      const ready = own.flatMap(([t, m]) => (m.ok ? [{ t, m }] : []));
      return {
        ok: true,
        plan: {
          model: c.model,
          folder: pictureFolderOf(inputs[i]!.folder, inputs[i]!.stem),
          files: ready.map(({ m }) => m.file),
          imagePaths: c.imagePaths,
          written: ready.filter(({ m }) => m.written).map(({ t }) => ({ path: t.path, digest: t.digest })),
          report: c.report,
        },
      };
    });
    for (const [t, m] of made) {
      const done = await m;
      if (done.ok && done.written && !listed.has(t)) service.removeWrittenFile(projectId, t.path, t.digest);
    }
    return plans;
  }

  return { begin };
}

export type ModelExtraction = ReturnType<typeof createModelExtraction>;
