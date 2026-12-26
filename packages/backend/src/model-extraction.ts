/**
 * Models converted at their import: the pictures taken out of them as
 * texture files, their levels of detail generated. Any number of models are
 * planned together:
 *
 * 1. `begin` reads every model on the import threads and then decides, in
 *    the models' order and in one place, what each picture is: a texture the
 *    project already has, one an earlier model of the same call makes from
 *    the same bytes, a lossless original beside the model, the next version
 *    of the texture its old picture became (`replaceable`), or a new file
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
import { assetNameOfFile, pictureFolderOf, type PreparedImportFile, type WorkspaceService } from '@thirdlight/workspace';

import { factsArgs, type AssetImport } from './asset-import';
import { imageStem, type ConvertedModelFacts, type KnownPicture, type ModelPicture, type ModelSource, type Refused } from './asset-jobs';
import type { GlbImageMime } from './glb-images';
import { lodShares, type GlbLodOutcome, type LodsWanted } from './glb-lods';
import type { Ktx2Mode } from './texture-encode';

/** One image of an extraction: the texture it became, or why it stayed inside the file. */
export interface ExtractedImage {
  image: number;
  name: string | null;
  /** The texture's file in the game folder (absent: kept inside the model). */
  file?: string;
  /** A texture made from the same bytes was there already (the project's, or an earlier picture's of this import). */
  reused?: boolean;
  /** The picture took the place of the one the model's last import wrote: the same file and texture asset, its next version. */
  replaced?: boolean;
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
  lods?: GlbLodOutcome;
  /** Settings the new model's own file asks for that were not taken, and why (`GlbImportSettings`). */
  settingsIgnored?: string[];
}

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
  /** The model asset the file is the next version of, for a caller that takes textures' next versions in with it: the file it was made from, and the texture each picture of that one became. */
  readonly before?: { readonly assetId: string; readonly digest: string; readonly textures: Readonly<Record<string, string>> };
}

/** A picture put in the place of an old one: the next version of that one's texture asset, which comes in with its models or not at all. */
export interface ReplacedPicture {
  readonly assetId: string;
  readonly path: string;
  readonly item: Record<string, unknown>;
  /** What the file held before (held for an undo), and what it holds now. */
  readonly had: string;
  readonly digest: string;
}

export interface ExtractionPlan {
  /** The model's facts without the extracted images (null: nothing was converted; the file is published as it is). */
  model: ConvertedModelFacts | null;
  /** The folder the texture files are in (the `importAssets` of the new ones). */
  folder: string;
  /** The new texture files' prepared imports (a file several models of one call use is listed with the first). */
  files: PreparedImportFile[];
  /** The pictures put in the place of old ones (one several models draw with is listed with the first). */
  replaced: ReplacedPicture[];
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
  versions: { version: number; sourceDigest: string; sourcePath?: string; packedFrom?: unknown; convertedFrom?: { format?: string; sourceDigest: string; sourcePath?: string; encoding?: string; lods?: number[] } }[];
}

const EXT_OF: Readonly<Record<GlbImageMime, string>> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/ktx2': 'ktx2' };
/** The free names tried for one picture. */
const NAME_TRIES = 1000;

/** The file a texture's current version was made from, by its digest, and how it was encoded (null: a stored or a packed one). */
function currentFile(a: TextureRecordLike | undefined): { path: string; digest: string; encoding: Ktx2Mode | null } | null {
  const v = a?.versions.find((x) => x.version === a.currentVersion);
  if (v === undefined || v.packedFrom !== undefined) return null;
  const c = v.convertedFrom;
  const path = c === undefined ? v.sourcePath : c.sourcePath;
  return path === undefined ? null : { path, digest: c?.sourceDigest ?? v.sourceDigest, encoding: (c?.encoding as Ktx2Mode | undefined) ?? null };
}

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

/** A texture to make: its file, and the picture written there (null: the file is there), in the place of the one a texture asset holds (`over`). */
interface PictureTask {
  readonly path: string;
  readonly digest: string;
  readonly mode: Ktx2Mode | null;
  readonly from: { model: number; index: number } | null;
  readonly over?: { readonly assetId: string; readonly digest: string };
}
type MadePicture = { ok: true; item: Record<string, unknown>; encoding: Ktx2Mode | null; note?: string; written: boolean } | { ok: false; why: string };

/** What one picture of a model becomes. */
interface PictureUse {
  readonly picture: ModelPicture;
  /** An existing texture's file, a texture being made, or nothing (`why`). */
  readonly becomes: { path: string } | PictureTask | { why: string };
  readonly reused: boolean;
}

/** A picture of a model's last file, as far as it is still known (`mode`: absent where nothing says it). */
type OldPicture = Omit<KnownPicture, 'mode'> & { readonly mode?: Ktx2Mode | null };

/** The old picture that `now` is the next version of (null: none for certain): of the same name, kind of file and use, and where several are, the one at the same place in the file. */
function pictureBefore(old: readonly OldPicture[], now: ModelPicture): OldPicture | null {
  const alike = old.filter((o) => imageStem(o) === imageStem(now) && o.mime === now.mime && (o.mode === undefined || o.mode === now.mode));
  return alike.length === 1 ? alike[0]! : (alike.find((o) => o.index === now.index) ?? null);
}

/**
 * The pictures of a model whose file nothing is kept of, as its textures tell
 * them (an import before the lists were kept). Only a texture in its first
 * version counts: a later one may be somebody's work. Its file is named as the
 * picture, or with a number after that where the name was taken.
 */
function picturesByTextures(textures: Readonly<Record<string, string>>, byId: ReadonlyMap<string, TextureRecordLike>): OldPicture[] {
  return Object.entries(textures).flatMap(([index, id]) => {
    const a = byId.get(id);
    const file = a?.currentVersion === 1 ? currentFile(a) : null;
    const [, name, ext] = /([^/]+)\.([^./]+)$/.exec(file?.path ?? '') ?? [];
    const mime = (Object.keys(EXT_OF) as GlbImageMime[]).find((m) => EXT_OF[m] === ext);
    if (file === null || name === undefined || mime === undefined) return [];
    const known = { index: Number(index), mime, digest: file.digest, ...(file.encoding !== null ? { mode: file.encoding } : {}) };
    return [...new Set([name, name.replace(/-\d+$/, '')])].map((n) => ({ ...known, name: n }));
  });
}

export interface ModelExtractionDeps {
  readonly service: WorkspaceService;
  readonly imports: AssetImport;
  readonly now: () => number;
}

export function createModelExtraction(deps: ModelExtractionDeps) {
  const { service, imports } = deps;

  /**
   * The textures that new pictures can take the place of: each picture of a
   * model imported again (`<model's place>|<image>`) with the texture its old
   * version became. Only one the import itself wrote, still as that import
   * wrote it (one somebody painted over stays theirs, and the picture gets a
   * file of its own), and drawn by no model that keeps the old picture.
   */
  async function replaceable(projectId: string, inputs: readonly ExtractionInput[], pictures: readonly (readonly ModelPicture[])[], assets: readonly (TextureRecordLike & { textures?: Record<string, string> })[]): Promise<Map<string, PictureTask>> {
    const olds = await Promise.all(inputs.map((input) => (input.before === undefined || !input.extract ? null : imports.run(projectId, 'knownPictures', { digest: input.before.digest }))));
    const byId = new Map(assets.map((a) => [a.assetId, a]));
    const wanted = new Map<string, { model: number; picture: ModelPicture; path: string; had: string; mode: Ktx2Mode | null }[]>();
    inputs.forEach(({ before }, model) => {
      const known = olds[model];
      if (before === undefined || known?.ok !== true) return;
      const old = known.pictures ?? picturesByTextures(before.textures, byId);
      const own = new Set(service.picturesMadeFor(projectId, before.assetId));
      for (const picture of pictures[model]!) {
        const was = picture.lossless === null ? pictureBefore(old, picture) : null;
        const id = was === null || was.digest === picture.digest ? undefined : before.textures[String(was.index)];
        const file = id !== undefined && own.has(id) ? currentFile(byId.get(id)) : null;
        if (file === null || file.digest !== was!.digest || service.gameFileDigest(projectId, file.path) !== file.digest) continue;
        wanted.set(id!, [...(wanted.get(id!) ?? []), { model, picture, path: file.path, had: file.digest, mode: file.encoding }]);
      }
    });
    const out = new Map<string, PictureTask>();
    for (const [assetId, by] of wanted) {
      const { picture, path, had, mode, model } = by[0]!;
      const models = new Set(by.map((x) => inputs[x.model]!.before!.assetId));
      const drawnBy = assets.filter((a) => a.textures !== undefined && Object.values(a.textures).includes(assetId));
      if (by.some((x) => x.picture.digest !== picture.digest) || drawnBy.some((a) => !models.has(a.assetId))) continue;
      const task: PictureTask = { path, digest: picture.digest, mode, from: { model, index: picture.index }, over: { assetId, digest: had } };
      for (const x of by) out.set(`${x.model}|${x.picture.index}`, task);
    }
    return out;
  }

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
    const inPlace = await replaceable(projectId, inputs, reads.map((r) => (r.ok ? r.pictures : [])), assets);
    // A texture whose picture is replaced is no longer the one its old bytes became.
    for (const t of inPlace.values()) known.byBytes.delete(`${t.over!.digest}|${t.mode ?? 'plain'}`);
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
      const next = inPlace.get(`${model}|${picture.index}`);
      if (next !== undefined) {
        tasks.set(key, next);
        byPath.set(next.path.toLowerCase(), next);
        return { picture, becomes: next, reused: false };
      }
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

  /** A picture's file as it was before it was written: gone, or the old picture in its place again. */
  const takeBack = (projectId: string, t: PictureTask): void => (t.over === undefined ? service.removeWrittenFile(projectId, t.path, t.digest) : service.putBackReplacedFile(projectId, t.path, t.digest, t.over.digest));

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
      const own = tasks.flatMap((t) => (t.from?.model === i ? [{ index: t.from.index, path: t.path, ...(t.over !== undefined ? { over: t.over.digest } : {}) }] : []));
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
      let note: string | undefined;
      if (t.mode !== null) {
        const encoded = imports.encodes ? await imports.encodePicture(projectId, t.path, t.mode, t.digest) : null;
        if (encoded?.ok === true) return { ok: true, item: { importedAt, convertedFrom: encoded.convertedFrom, ...factsArgs(encoded.facts) }, encoding: t.mode, written };
        // Over the largest image the encoder takes (or no encoder here): the image comes in as it is, without a mip chain to stream.
        note = encoded === null ? 'no KTX2 encoder on this server: imported as it is' : `not encoded to KTX2 (${encoded.message}): imported as it is`;
      }
      const plain = await imports.importFile(projectId, t.path, 'texture');
      if (plain.ok) return { ok: true, item: { importedAt, ...plain.args }, encoding: null, ...(note !== undefined ? { note } : {}), written };
      if (written) takeBack(projectId, t);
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
        else if ('digest' in becomes && becomes.over !== undefined) entry.replaced = true;
        if (encoding !== null) entry.encoding = encoding;
        imagePaths[String(picture.index)] = becomes.path;
      }
      const report: TextureExtractionReport = { images, created: [] };
      const taken = Object.keys(imagePaths).map(Number);
      const lods = lodShares(input.lods, () => r.bones);
      if (taken.length === 0 && lods === null) return { ok: true as const, model: null, report, imagePaths: {}, from: new Map<PictureTask, MadePicture>() };
      const c = await imports.run(projectId, 'convertModel', { source: input.source, digest: r.digest, taken, lods }, { holds: r.byteLength });
      if (c.ok && c.lods !== undefined) report.lods = c.lods;
      if (c.ok && c.model !== null) return { ok: true as const, model: c.model, report, imagePaths, from };
      // The model comes in as it is, its pictures inside.
      if (!c.ok) {
        for (const e of images) {
          delete e.file;
          delete e.reused;
          delete e.replaced;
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
      const fresh = ready.filter(({ t }) => t.over === undefined);
      return {
        ok: true,
        plan: {
          model: c.model,
          folder: pictureFolderOf(inputs[i]!.folder, inputs[i]!.stem),
          files: fresh.map(({ t, m }): PreparedImportFile => ({ path: t.path, idHint: null, labels: [], item: { kind: 'texture', displayName: assetNameOfFile(t.path), ...m.item } as PreparedImportFile['item'] })),
          replaced: ready.flatMap(({ t, m }) => (t.over === undefined ? [] : [{ assetId: t.over.assetId, path: t.path, item: m.item, had: t.over.digest, digest: t.digest }])),
          imagePaths: c.imagePaths,
          written: fresh.filter(({ m }) => m.written).map(({ t }) => ({ path: t.path, digest: t.digest })),
          report: c.report,
        },
      };
    });
    for (const [t, m] of made) {
      const done = await m;
      if (done.ok && done.written && !listed.has(t)) takeBack(projectId, t);
    }
    return plans;
  }

  return { begin };
}

export type ModelExtraction = ReturnType<typeof createModelExtraction>;
