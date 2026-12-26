/**
 * `importAssets`: every supported file of a game-folder folder comes in as an
 * asset, in one command (one revision, one undo), with labels applied to all
 * of them.
 *
 * The request names only the folder and the labels. The files' facts (each
 * one's digest, import recipe and metrics, the id and name chosen for it) are
 * prepared by the host from the files themselves, as behavior sources are:
 * the op reads only `CommandState.preparedAssetImport`, never a
 * caller-supplied record, so a request stays small however many files the
 * folder holds, and no unchecked write path exists.
 */
import { canonicalLabels, isAssetLabel } from '@thirdlight/project-model';

import { contentOf, createdAssetRecord, type OpInput } from './content-ops';
import { assetIdDuplicate, assetKindMismatch, assetNotFound, fieldMissing, fieldType, fieldUnexpected, fieldValue, noChangeContent, type CommandError } from './errors';
import { deepClone, gateResultState, type OpOutcome } from './ops';
import { partBonesRefusal } from './part-options';
import { assetKindOf } from './v3';
import { validatePublishAssetArgs } from './validate-content-args';
import type { CommandAssetRecord, ContentDocument, PublishAssetArgs, SceneDocument } from './types';

/** `importAssets` args. */
export interface ImportAssetsArgs {
  /** The folder, relative to the game folder (forward slashes). */
  folder: string;
  /** Labels every imported asset gets (besides those its own sidecar names). */
  labels?: string[];
  /** How PNG/JPEG textures in the folder are imported: encoded to KTX2 with this encoding (absent: as they are). */
  ktx2?: 'color' | 'normal' | 'data';
  /** Whether new models' images are extracted into texture assets (absent: yes; read by the host that prepares the files). */
  extractTextures?: boolean;
  /** Whether new models without authored levels get generated ones (absent: those that bones move; read by the host that prepares the files). */
  generateLods?: boolean;
  /**
   * Every new model of the folder a part of this rig (a model asset of the catalog), set before conversion so its
   * first version has its skinned levels; files already imported keep their record's.
   */
  partFor?: string;
}

/** One file's prepared facts: a `publishAsset` create's, plus its labels. */
export type PreparedAssetImportItem = Omit<PublishAssetArgs, 'mode' | 'animation'> & { labels?: string[] };

/** What the host prepared for one `importAssets` request. */
export interface PreparedAssetImport {
  folder: string;
  items: PreparedAssetImportItem[];
}

/** `importAssets` change data: the records in the direction applied (an undo removes what the import added). */
export interface ImportAssetsChange {
  type: 'importAssets';
  folder: string;
  added: CommandAssetRecord[];
  removed: CommandAssetRecord[];
}

/** Undo of an `importAssets`: forget the records it added (the files stay, as the user's). */
export interface ImportAssetsInverse {
  kind: 'importAssets';
  assetIds: string[];
}

const KNOWN = 'folder, labels (optional), ktx2 (optional), extractTextures (optional), generateLods (optional), partFor (optional)';
const ARG_KEYS: ReadonlySet<string> = new Set(['folder', 'labels', 'ktx2', 'extractTextures', 'generateLods', 'partFor']);

export function validateImportAssetsArgs(args: Record<string, unknown>): { ok: true; args: ImportAssetsArgs } | { ok: false; error: CommandError } {
  for (const k of Object.keys(args)) if (!ARG_KEYS.has(k)) return { ok: false, error: fieldUnexpected(`/args/${k}`, k, KNOWN) };
  if (args['folder'] === undefined) return { ok: false, error: fieldMissing('/args/folder', 'folder') };
  if (typeof args['folder'] !== 'string') return { ok: false, error: fieldType('/args/folder', args['folder'], 'string (a folder of the game folder)') };
  const out: ImportAssetsArgs = { folder: args['folder'] };
  if (args['labels'] !== undefined) {
    const l = args['labels'];
    if (!Array.isArray(l)) return { ok: false, error: fieldType('/args/labels', l, 'array of labels') };
    for (let i = 0; i < l.length; i++) {
      if (!isAssetLabel(l[i])) return { ok: false, error: fieldValue(`/args/labels/${i}`, l[i], 'a letter or digit, then letters, digits, _ - . / (at most 64)', 'a label has no spaces or other punctuation') };
    }
    out.labels = canonicalLabels(l as string[]);
  }
  if (args['ktx2'] !== undefined) {
    const k = args['ktx2'];
    if (k !== 'color' && k !== 'normal' && k !== 'data') return { ok: false, error: fieldValue('/args/ktx2', k, '"color", "normal" or "data"', 'ktx2 names the KTX2 encoding of the PNG/JPEG textures') };
    out.ktx2 = k;
  }
  if (args['extractTextures'] !== undefined) {
    if (typeof args['extractTextures'] !== 'boolean') return { ok: false, error: fieldType('/args/extractTextures', args['extractTextures'], 'boolean') };
    out.extractTextures = args['extractTextures'];
  }
  if (args['generateLods'] !== undefined) {
    if (typeof args['generateLods'] !== 'boolean') return { ok: false, error: fieldType('/args/generateLods', args['generateLods'], 'boolean') };
    out.generateLods = args['generateLods'];
  }
  if (args['partFor'] !== undefined) {
    if (typeof args['partFor'] !== 'string' || args['partFor'] === '') return { ok: false, error: fieldType('/args/partFor', args['partFor'], 'string (the model assetId whose rig the new models are parts of)') };
    out.partFor = args['partFor'];
  }
  return { ok: true, args: out };
}

/** A prepared item's refusal, its path naming the item. */
export function atPreparedItem(error: CommandError, i: number): CommandError {
  const path = (error as { path?: string }).path;
  return typeof path === 'string' && path.startsWith('/args') ? ({ ...error, path: `/prepared/items/${i}${path.slice('/args'.length)}` } as CommandError) : error;
}

/**
 * The records of prepared files new to the catalog. `ids`: every id taken (the
 * new ones are added to it); `labels`: every record gets them besides its
 * own; `rig`: the model whose parts the new models are.
 */
export function preparedAssetRecords(
  items: readonly PreparedAssetImportItem[],
  ids: Set<string>,
  revision: number,
  options: { labels?: readonly string[]; rig?: CommandAssetRecord } = {},
): { ok: true; records: CommandAssetRecord[] } | { ok: false; error: CommandError } {
  const { labels: shared = [], rig } = options;
  const records: CommandAssetRecord[] = [];
  for (const [i, item] of items.entries()) {
    const { labels = [], ...facts } = item;
    const v = validatePublishAssetArgs({ ...facts, mode: 'create' } as unknown as Record<string, unknown>);
    if (!v.ok) return { ok: false, error: atPreparedItem(v.error, i) };
    if (v.args.kind === undefined) return { ok: false, error: fieldMissing(`/prepared/items/${i}/kind`, 'kind') };
    if (ids.has(v.args.assetId)) return { ok: false, error: assetIdDuplicate(v.args.assetId) };
    ids.add(v.args.assetId);
    const all = [...shared, ...labels];
    if (!all.every(isAssetLabel)) return { ok: false, error: fieldValue(`/prepared/items/${i}/labels`, labels, 'labels', 'a sidecar names a label that is not one') };
    const created = createdAssetRecord(v.args, revision);
    const record = rig !== undefined && v.args.kind === 'model' ? ({ ...created, partFor: rig.assetId } as CommandAssetRecord) : created;
    // The host leaves out a file whose bones the rig lacks; one that reaches the command is refused whole.
    if (rig !== undefined && v.args.kind === 'model') {
      const refused = partBonesRefusal(record, rig);
      if (refused !== null) return { ok: false, error: refused };
    }
    records.push(all.length > 0 ? { ...record, labels: canonicalLabels(all) } : record);
  }
  return { ok: true, records };
}

export function applyImportAssets(input: OpInput, args: ImportAssetsArgs, prepared: PreparedAssetImport | undefined): OpOutcome {
  const catalog = contentOf(input.content);
  // The rig first: the host prepares nothing for a rig the catalog lacks.
  const rig = args.partFor === undefined ? undefined : (catalog.assets as unknown as CommandAssetRecord[]).find((a) => a.assetId === args.partFor);
  if (args.partFor !== undefined && rig === undefined) return { ok: false, error: assetNotFound(args.partFor) };
  if (rig !== undefined && assetKindOf(rig) !== 'model') return { ok: false, error: assetKindMismatch(rig.assetId, 'model', assetKindOf(rig)) };
  if (prepared === undefined || prepared.folder !== args.folder) {
    return {
      ok: false,
      error: fieldValue('/args/folder', args.folder, 'a folder the host prepared', 'the folder was not prepared for import (the backend reads its files when it receives the command)'),
    };
  }
  if (prepared.items.length === 0) return { ok: false, error: noChangeContent() };
  const made = preparedAssetRecords(prepared.items, new Set(catalog.assets.map((a) => a.assetId)), input.revision, { ...(args.labels !== undefined ? { labels: args.labels } : {}), ...(rig !== undefined ? { rig } : {}) });
  if (!made.ok) return made;
  const added = made.records;
  const nextContent = withAssets(catalog, added);
  const resultScene = { ...input.scene, revision: input.scene.revision + 1 };
  const gate = gateResultState({ scene: input.scene, content: catalog, manifest: input.manifest }, resultScene, nextContent);
  if (!gate.ok) return gate;
  const addedIds = new Set(added.map((a) => a.assetId));
  const next = deepClone(((gate.content ?? nextContent).assets as unknown as CommandAssetRecord[]).filter((a) => addedIds.has(a.assetId)));
  const change: ImportAssetsChange = { type: 'importAssets', folder: args.folder, added: next, removed: [] };
  const inverse: ImportAssetsInverse = { kind: 'importAssets', assetIds: next.map((a) => a.assetId) };
  return { ok: true, op: { scene: gate.scene, content: gate.content, change, inverse } };
}

/** The catalog with the `put` records in it (in place of the ones with their ids) and the `remove` ids gone, sorted by id as the catalog keeps them. */
export function withAssets(catalog: ContentDocument, put: readonly CommandAssetRecord[], remove: ReadonlySet<string> = new Set()): ContentDocument {
  const putIds = new Set(put.map((a) => a.assetId));
  const assets = [...(catalog.assets as unknown as CommandAssetRecord[]).filter((a) => !remove.has(a.assetId) && !putIds.has(a.assetId)), ...put].sort((a, b) =>
    a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : 0,
  );
  return { ...catalog, assets: assets as unknown as ContentDocument['assets'] };
}

/** The undo of an import: its records go (null: one is no longer there, so the history does not apply). */
export function undoImportAssets(scene: SceneDocument, content: ContentDocument, inverse: ImportAssetsInverse, forward: ImportAssetsChange): { scene: SceneDocument; content: ContentDocument; change: ImportAssetsChange } | null {
  const byId = new Map((content.assets as unknown as CommandAssetRecord[]).map((a) => [a.assetId, a]));
  const removed: CommandAssetRecord[] = [];
  for (const id of inverse.assetIds) {
    const r = byId.get(id);
    if (r === undefined) return null;
    removed.push(deepClone(r));
  }
  return {
    scene: { ...scene, revision: scene.revision + 1 },
    content: withAssets(content, [], new Set(inverse.assetIds)),
    change: { type: 'importAssets', folder: forward.folder, added: [], removed },
  };
}

/** The redo of an import: its recorded records come back (null: an id is taken again). */
export function redoImportAssets(scene: SceneDocument, content: ContentDocument, forward: ImportAssetsChange): { scene: SceneDocument; content: ContentDocument; change: ImportAssetsChange } | null {
  const ids = new Set(content.assets.map((a) => a.assetId));
  if (forward.added.some((a) => ids.has(a.assetId))) return null;
  return {
    scene: { ...scene, revision: scene.revision + 1 },
    content: withAssets(content, forward.added),
    change: { type: 'importAssets', folder: forward.folder, added: deepClone(forward.added), removed: [] },
  };
}
