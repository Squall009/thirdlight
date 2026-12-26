/**
 * `updateAssets`: the files of many assets imported again, in one command,
 * one revision and one undo.
 *
 * The files are the assets, and they change outside the editor: a drawing
 * program saves two hundred textures, a checkout replaces half a game folder,
 * a folder is moved in the file manager. The host prepares them all from the
 * files themselves, as it prepares a folder import
 * (`CommandState.preparedAssetUpdate`): what each changed file holds now,
 * where each moved file is, and the textures taken out of changed models that
 * the project does not have yet. This op reads only that, never facts a
 * caller sends.
 *
 * The request names what to look at: some assets, whole folders, or every
 * asset whose file changed; and optionally an import setting to import those
 * assets with from now on, whether their files changed or not.
 *
 * An asset the project cannot take as it is now stays as it was, and the
 * change says why (a KTX2 texture an interface draws as an image): one such
 * file never keeps the others out. The command is refused only when nothing
 * is left of it.
 */
import type { ModelErrorV3 } from '@thirdlight/project-model';

import { contentOf, reimportedAssetRecord, type OpInput } from './content-ops';
import { assetNotFound, fieldMissing, fieldType, fieldUnexpected, fieldValue, noChangeContent, resultSceneError, type CommandError } from './errors';
import { atPreparedItem, preparedAssetRecords, withAssets, type PreparedAssetImportItem } from './import-assets';
import { validateFolderList } from './move-ops';
import { gateResultState, type OpOutcome } from './ops';
import type { CommandAssetRecord, ContentDocument, PublishAssetArgs, SceneDocument } from './types';
import { validatePublishAssetArgs } from './validate-content-args';

/** `updateAssets` args. */
export interface UpdateAssetsArgs {
  /** The assets to look at (absent, and no folders either: every asset whose file changed). */
  assetIds?: string[];
  /** Folders of the game folder: the assets whose files are in them, at any depth. */
  folders?: string[];
  /** How the named PNG, JPEG and WebP textures are imported from now on: encoded to KTX2 with this encoding, or `none` (as they are). */
  ktx2?: 'none' | 'color' | 'normal' | 'data';
  /** Whether the named models' images are texture assets from now on. */
  extractTextures?: boolean;
  /** Whether the named models get generated levels of detail from now on. */
  generateLods?: boolean;
}

/** One asset's prepared facts: a `publishAsset` re-import's. */
export type PreparedAssetUpdateItem = Omit<PublishAssetArgs, 'mode' | 'kind' | 'animation' | 'bakeDecal'>;

/** What the host prepared for one request. */
export interface PreparedAssetUpdate {
  /** The new textures of changed models, each a `publishAsset` create. */
  added: PreparedAssetImportItem[];
  items: PreparedAssetUpdateItem[];
  /** Assets whose file is somewhere else now, with the bytes it had. */
  moved: { assetId: string; sourcePath: string }[];
  /**
   * Assets whose new files only suit each other (a model, and the texture
   * its new picture took the place of the old one in): each group comes in
   * whole, or its assets stay as they were.
   */
  together?: readonly (readonly string[])[];
}

/** An asset that stays as it was, and why. */
export interface RefusedUpdate {
  assetId: string;
  code: string;
  message: string;
}

/** The change, in the direction applied. */
export interface UpdateAssetsChange {
  type: 'updateAssets';
  /** The records the command changed, as they are after it. */
  updated: CommandAssetRecord[];
  /** The versions those records had before, where another one took their place. */
  replaced: { assetId: string; version: number; sourceDigest: string }[];
  /** The records it added: textures of changed models. */
  added: CommandAssetRecord[];
  /** The assets an undo forgets (their files stay). */
  removed: string[];
  /** The assets the project could not take as their files are now: they stay as they were. */
  refused: RefusedUpdate[];
}

/** Undo of an update: the records as they were, and the ids it added. */
export interface UpdateAssetsInverse {
  kind: 'updateAssets';
  previous: CommandAssetRecord[];
  added: string[];
}

const KNOWN = 'assetIds (optional), folders (optional), ktx2 (optional), extractTextures (optional), generateLods (optional)';
const SETTINGS = ['ktx2', 'extractTextures', 'generateLods'] as const;

export function validateUpdateAssetsArgs(args: Record<string, unknown>): { ok: true; args: UpdateAssetsArgs } | { ok: false; error: CommandError } {
  for (const k of Object.keys(args)) if (k !== 'assetIds' && k !== 'folders' && !(SETTINGS as readonly string[]).includes(k)) return { ok: false, error: fieldUnexpected(`/args/${k}`, k, KNOWN) };
  const out: UpdateAssetsArgs = {};
  const ids = args['assetIds'];
  if (ids !== undefined) {
    if (!Array.isArray(ids)) return { ok: false, error: fieldType('/args/assetIds', ids, 'array of asset ids') };
    const bad = ids.findIndex((id) => typeof id !== 'string' || id === '');
    if (bad >= 0) return { ok: false, error: fieldType(`/args/assetIds/${bad}`, ids[bad], 'string (an asset id)') };
    if (ids.length === 0) return { ok: false, error: fieldValue('/args/assetIds', 0, 'at least one asset id', 'name the assets, or leave assetIds out for every asset whose file changed') };
    out.assetIds = [...new Set(ids as string[])];
  }
  if (args['folders'] !== undefined) {
    const folders = validateFolderList(args['folders'], 'folders names folders whose assets are imported again');
    if (!folders.ok) return folders;
    if (folders.folders.length > 0) out.folders = folders.folders;
  }
  // A setting changes every asset it is given for: never the whole project by leaving the list out.
  const setting = SETTINGS.find((k) => args[k] !== undefined);
  if (setting !== undefined && ids === undefined && out.folders === undefined) return { ok: false, error: fieldMissing('/args/assetIds', 'assetIds') };
  const k = args['ktx2'];
  if (k !== undefined) {
    if (k !== 'none' && k !== 'color' && k !== 'normal' && k !== 'data') return { ok: false, error: fieldValue('/args/ktx2', k, '"none", "color", "normal" or "data"', 'ktx2 names the KTX2 encoding of the PNG, JPEG and WebP textures') };
    out.ktx2 = k;
  }
  for (const key of ['extractTextures', 'generateLods'] as const) {
    const v = args[key];
    if (v === undefined) continue;
    if (typeof v !== 'boolean') return { ok: false, error: fieldType(`/args/${key}`, v, 'boolean') };
    out[key] = v;
  }
  return { ok: true, args: out };
}

/** The record with its current version's file at another path. */
export function movedAssetRecord(record: CommandAssetRecord, sourcePath: string): CommandAssetRecord {
  type Version = CommandAssetRecord['versions'][number] & { sourcePath?: string; convertedFrom?: { sourcePath?: string } };
  const versions = (record.versions as Version[]).map((v) => {
    if (v.version !== record.currentVersion) return v;
    return v.convertedFrom !== undefined ? { ...v, convertedFrom: { ...v.convertedFrom, sourcePath } } : { ...v, sourcePath };
  });
  return { ...record, versions: versions as CommandAssetRecord['versions'] };
}

/** An asset the update changes: its record after it, the new textures the record names, whether its file is `imported` again, and (its file moved too) the record with only that. */
interface Updated {
  readonly record: CommandAssetRecord;
  readonly textures: readonly string[];
  readonly imported: boolean;
  readonly moved?: CommandAssetRecord;
}

/** Each asset of these groups with every other its groups tie it to, near or far. */
function partnersOf(groups: readonly (readonly string[])[]): Map<string, readonly string[]> {
  const of = new Map<string, Set<string>>();
  for (const group of groups) {
    const all = new Set(group.flatMap((id) => [id, ...(of.get(id) ?? [])]));
    for (const id of all) of.set(id, all);
  }
  return new Map([...of].map(([id, all]) => [id, [...all].filter((x) => x !== id)]));
}

/** `projectErrors`: the rules across the project's scenes a content block breaks (the host has the other scenes). */
export function applyUpdateAssets(input: OpInput, prepared: PreparedAssetUpdate | undefined, projectErrors?: (content: ContentDocument) => readonly ModelErrorV3[]): OpOutcome {
  if (prepared === undefined) return { ok: false, error: fieldValue('/args', null, 'files the host prepared', 'the assets were not prepared (the backend reads their files when it receives the command)') };
  if (prepared.items.length === 0 && prepared.moved.length === 0) return { ok: false, error: noChangeContent() };
  const catalog = contentOf(input.content);
  const before = catalog.assets as unknown as CommandAssetRecord[];
  const current = new Map(before.map((a) => [a.assetId, a]));
  const made = preparedAssetRecords(prepared.added, new Set(current.keys()), input.revision);
  if (!made.ok) return made;
  const newIds = new Set(made.records.map((a) => a.assetId));

  const refused = new Map<string, RefusedUpdate>();
  const refuse = (assetId: string, e: CommandError | ModelErrorV3): void => {
    refused.set(assetId, { assetId, code: e.code, message: e.path !== undefined && e.path !== '' ? `${e.message ?? e.code} (${e.path})` : (e.message ?? e.code) });
  };
  const next = new Map<string, Updated>();
  for (const { assetId, sourcePath } of prepared.moved) {
    const record = current.get(assetId);
    if (record === undefined) refuse(assetId, assetNotFound(assetId));
    else next.set(assetId, { record: movedAssetRecord(record, sourcePath), textures: [], imported: false });
  }
  // A binding of a model's clips by version needs its roles chosen again: that model is published alone.
  const bound = new Set(input.scene.entities.map((e) => (e.components as { modelAnimation?: { assetId?: string } }).modelAnimation?.assetId));
  for (const [i, item] of prepared.items.entries()) {
    const { assetId } = item;
    const moved = next.get(assetId)?.record;
    const record = moved ?? current.get(assetId);
    const v = validatePublishAssetArgs({ ...item, mode: 'reimport' } as unknown as Record<string, unknown>);
    if (record === undefined) refuse(assetId, assetNotFound(assetId));
    else if (!v.ok) refuse(assetId, atPreparedItem(v.error, i));
    else if (bound.has(assetId)) refuse(assetId, fieldMissing(`/prepared/items/${i}/animation`, 'animation'));
    else next.set(assetId, { record: reimportedAssetRecord(record, v.args, input.revision, []), textures: Object.values(item.textures ?? {}).filter((id) => newIds.has(id)), imported: true, ...(moved !== undefined ? { moved } : {}) });
  }

  /** What is left of an asset that stays as it was: a moved file is still followed. */
  const asItWas = (u: Updated): Updated[] => (u.moved !== undefined ? [{ record: u.moved, textures: [], imported: false }] : []);
  const partners = partnersOf(prepared.together ?? []);
  /** Without the assets that only come in with one that stays as it was. */
  const whole = (list: readonly Updated[]): Updated[] => {
    const imported = new Set(list.flatMap((u) => (u.imported ? [u.record.assetId] : [])));
    return list.flatMap((u) => {
      const { assetId } = u.record;
      const left = u.imported ? partners.get(assetId)?.find((id) => !imported.has(id)) : undefined;
      if (left === undefined) return [u];
      const why = refused.get(left);
      refused.set(assetId, { assetId, code: why?.code ?? 'reference_missing', message: `it comes in together with "${left}", which stays as it was${why !== undefined ? `: ${why.message}` : ''}` });
      return asItWas(u);
    });
  };

  let taken = whole([...next.values()]);
  let gate: ReturnType<typeof gateResultState>;
  for (;;) {
    if (taken.length === 0) return { ok: false, error: nothingTaken([...refused.values()]) };
    // A new texture only models that stay as they were would draw with is not brought in.
    const used = new Set(taken.flatMap((u) => u.textures));
    const content = withAssets(catalog, [...taken.map((u) => u.record), ...made.records.filter((a) => used.has(a.assetId))]);
    gate = gateResultState({ scene: input.scene, content: catalog, manifest: input.manifest }, { ...input.scene, revision: input.scene.revision + 1 }, content);
    if (gate.ok) {
      const errors = projectErrors?.(gate.content ?? content) ?? [];
      if (errors.length === 0) break;
      gate = { ok: false, error: resultSceneError(errors), errors };
    }
    // The assets the broken rules name stay as they were (a moved file is still followed), and the others are tried again.
    const named = new Map<unknown, ModelErrorV3>();
    for (const e of gate.errors ?? []) if (!named.has(e.found)) named.set(e.found, e);
    const left = taken.flatMap((u): Updated[] => {
      const e = [u.record.assetId, ...u.textures].map((id) => named.get(id)).find((x) => x !== undefined);
      if (e === undefined) return [u];
      refuse(u.record.assetId, e);
      return asItWas(u);
    });
    if (left.every((u, i) => u === taken[i]) && left.length === taken.length) return gate;
    taken = whole(left);
  }
  const takenIds = new Set(taken.map((u) => u.record.assetId));
  const after = (gate.content ?? catalog).assets as unknown as CommandAssetRecord[];
  const added = after.filter((a) => newIds.has(a.assetId));
  const updated = after.filter((a) => takenIds.has(a.assetId));
  const change: UpdateAssetsChange = { type: 'updateAssets', updated, replaced: replacedVersions(before, updated), added, removed: [], refused: [...refused.values()] };
  const inverse: UpdateAssetsInverse = { kind: 'updateAssets', previous: before.filter((a) => takenIds.has(a.assetId)), added: added.map((a) => a.assetId) };
  return { ok: true, op: { scene: gate.scene, content: gate.content, change, inverse } };
}

/** The current versions of `before` that `updated` puts others in the place of. */
function replacedVersions(before: readonly CommandAssetRecord[], updated: readonly CommandAssetRecord[]): UpdateAssetsChange['replaced'] {
  const next = new Map(updated.map((a) => [a.assetId, a.currentVersion]));
  return before.flatMap((a) => {
    const v = next.has(a.assetId) && next.get(a.assetId) !== a.currentVersion ? a.versions.find((x) => x.version === a.currentVersion) : undefined;
    return v === undefined ? [] : [{ assetId: a.assetId, version: v.version, sourceDigest: v.sourceDigest }];
  });
}

/** The refusal of an update of which nothing is left: one asset's own reason, or the first ones of many. */
function nothingTaken(refused: readonly RefusedUpdate[]): CommandError {
  const first = refused[0];
  if (first === undefined) return noChangeContent();
  const details = refused.map((r): ModelErrorV3 => ({ code: r.code as ModelErrorV3['code'], path: '/assets', message: r.message, found: r.assetId }));
  return { ...resultSceneError(details), message: refused.length === 1 ? `"${first.assetId}" stays as it was: ${first.message}` : `none of the ${refused.length} assets could be taken in: "${first.assetId}": ${first.message}` };
}

interface Replayed {
  scene: SceneDocument;
  content: ContentDocument;
  change: UpdateAssetsChange;
}

/** The undo of an update: every record as it was (null: one is no longer there, so the history does not apply). */
export function undoUpdateAssets(scene: SceneDocument, content: ContentDocument, inverse: UpdateAssetsInverse): Replayed | null {
  const ids = new Set(content.assets.map((a) => a.assetId));
  if (![...inverse.added, ...inverse.previous.map((a) => a.assetId)].every((id) => ids.has(id))) return null;
  return {
    scene: { ...scene, revision: scene.revision + 1 },
    content: withAssets(content, inverse.previous, new Set(inverse.added)),
    change: { type: 'updateAssets', updated: inverse.previous, replaced: replacedVersions(content.assets as unknown as CommandAssetRecord[], inverse.previous), added: [], removed: inverse.added, refused: [] },
  };
}

/** The redo of an update: its records again (null: one is gone, or an added id is taken). */
export function redoUpdateAssets(scene: SceneDocument, content: ContentDocument, forward: UpdateAssetsChange): Replayed | null {
  const ids = new Set(content.assets.map((a) => a.assetId));
  if (!forward.updated.every((a) => ids.has(a.assetId)) || forward.added.some((a) => ids.has(a.assetId))) return null;
  return {
    scene: { ...scene, revision: scene.revision + 1 },
    content: withAssets(content, [...forward.updated, ...forward.added]),
    change: { type: 'updateAssets', updated: forward.updated, replaced: replacedVersions(content.assets as unknown as CommandAssetRecord[], forward.updated), added: forward.added, removed: [], refused: [] },
  };
}
