/**
 * `deleteResources` on the host: what a request deletes, what stays and why.
 *
 * The request names items and folders. A folder means everything the project
 * holds in it; a file the project does not track is never deleted, so a
 * folder that holds one stays, with that file.
 *
 * What is still used is asked of the model, not of the project index (which
 * counts any text equal to an id): the selected records are taken out, the
 * content block and every scene are checked against the result, and each
 * reference that no longer resolves names a record that has to stay. It
 * stays, and the rest is tried again, until nothing dangles: a record used
 * only by others of the selection goes with them. What the rules do not read
 * (a prefab's objects, what a placed copy changes) counts too, and a script's
 * string literal keeps an asset, a prefab or a sprite sheet: as for a single
 * delete, which asks `usesUnchecked`.
 *
 * A model takes along what its import made for it (`import-made.ts`). Nobody
 * asked for those by name, so one that something else uses stays unsaid.
 *
 * The files follow after the command committed: the transaction removes the
 * resource files and the sidecars, `syncAssetFiles` takes the asset files
 * out, and `applyFolderDeletes` the folders that are empty then.
 */
import { lstatSync, mkdirSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

import { validateDeleteResourcesArgs, withoutRecords, type CommandError, type DeleteResourcesArgs, type FolderMove, type KeptItem, type PreparedDelete } from '@thirdlight/commands';
import { composeV4, uncheckedReferenceErrors, validateContentV4, type ContentCatalogV4, type ModelErrorV3, type SceneV4 } from '@thirdlight/project-model';

import { assetRoot, checkAssetFolder, fileOfRecord, isGameFolder, isLeftByFileBrowser, sidecarPath, type RecordLike } from './asset-files';
import { catalogV4Of, commandContentOf, projectRuleError } from './content-shapes';
import type { ContentContext } from './content-store';
import { pathRejected } from './errors';
import { madeByImports } from './import-made';
import type { ProjectIndex } from './project-index';
import { ENV_PRESETS, RESOURCE_KINDS } from './resource-files';
import { scriptLiterals, type ScriptLiterals } from './script-names';
import type { V4State } from './store-v4';

/** An item as a delete takes it: `asset` or a resource kind, and the id. */
interface Item {
  readonly kind: string;
  readonly id: string;
}

const ASSET_KINDS: ReadonlySet<string> = new Set(['asset', 'model', 'texture', 'audio', 'font']);
/** What scripts name by id in a string literal (`ctx.spawn("crate")`, `ctx.sprite(id).setSheet("cape")`): the kinds a single delete asks the scripts about. */
const NAMED_BY_SCRIPTS: ReadonlySet<string> = new Set(['asset', 'prefab', 'spritesheet']);
const KIND_BY_NAME = new Map(RESOURCE_KINDS.map((k) => [k.kind, k]));
const KIND_BY_LIST = new Map(RESOURCE_KINDS.map((k) => [k.list, k]));
const keyOf = (i: Item): string => `${i.kind}:${i.id}`;
const within = (path: string, folder: string): boolean => path.startsWith(`${folder}/`);

/** How many uses, and how many files left in a folder, a reason names. */
const NAMED_IN_A_REASON = 3;

function refused(path: string, message: string): { ok: false; error: CommandError } {
  return { ok: false, error: pathRejected(path, message) };
}

/** What the project's scripts say, and how a script's text is read (its container by digest). */
type ReadSource = (digest: string) => Uint8Array | null;

/**
 * What a request deletes, or why nothing of it can be (null: the request is
 * not well-formed; the command layer refuses it with the field at fault).
 */
export function prepareFileDeletes(ctx: ContentContext, state: V4State, index: ProjectIndex | undefined, args: Record<string, unknown>, read: ReadSource): { ok: true; prepared: PreparedDelete } | { ok: false; error: CommandError } | null {
  const v = validateDeleteResourcesArgs(args);
  if (!v.ok) return null;
  const selected = new Map<string, Item>();
  const kept: KeptItem[] = [];
  const scene = (id: string): void => void kept.push({ kind: 'scene', id, why: 'a scene is deleted on its own, once it is empty (deleteScene)' });
  const assets = new Map((state.content.assets as unknown as RecordLike[]).map((a) => [a.assetId, a]));
  for (const [i, item] of (v.args.items ?? []).entries()) {
    const at = `/args/items/${i}`;
    if (item.kind === 'scene') {
      if (!state.scenes.has(item.id)) return refused(at, `no scene "${item.id}" in this project`);
      scene(item.id);
      continue;
    }
    const isAsset = ASSET_KINDS.has(item.kind);
    if (!isAsset && !KIND_BY_NAME.has(item.kind)) return refused(`${at}/kind`, `${item.kind} is not asset, an asset kind (model, texture, audio, font) or a resource kind (${RESOURCE_KINDS.map((x) => x.kind).join(', ')})`);
    const there = isAsset ? assets.has(item.id) : state.resourcePaths.get(KIND_BY_NAME.get(item.kind)!.list)?.has(item.id) === true;
    if (!there) return refused(at, `no ${item.kind} "${item.id}" in this project`);
    const one = { kind: isAsset ? 'asset' : item.kind, id: item.id };
    selected.set(keyOf(one), one);
  }
  const folders = outermost(v.args.folders ?? []);
  for (const f of folders) {
    if (!isGameFolder(ctx, f)) return refused(f, `${f} is not a folder of the game folder`);
    // A hidden folder, .git/ and the project's own files are never emptied.
    const ok = checkAssetFolder(ctx, f);
    if (!ok.ok) return ok;
  }
  if (folders.length > 0) {
    for (const e of index?.entries.values() ?? []) {
      if (e.path === null || !folders.some((f) => within(e.path!, f))) continue;
      if (e.kind === 'scene') {
        // A scene in the project folder's own scenes/ is not in the game folder.
        if ((state.scenePaths.get(e.id) ?? '').startsWith('@game/')) scene(e.id);
        continue;
      }
      const one = { kind: KIND_BY_NAME.has(e.kind) ? e.kind : 'asset', id: e.id };
      selected.set(keyOf(one), one);
    }
  }
  const asked = new Set(selected.keys());
  const made = madeByImports(ctx, state.content, [...selected.values()].flatMap((i) => (i.kind === 'asset' && isModel(assets.get(i.id)!) ? [assets.get(i.id)!] : [])));
  for (const m of made) for (const i of m.items) if (!asked.has(keyOf(i))) selected.set(keyOf(i), i);
  const used = stillUsed(state, selected, read);
  if (!used.ok) return { ok: false, error: projectRuleError([...used.errors]) };
  for (const [key, why] of used.uses) if (asked.has(key)) kept.push({ ...selected.get(key)!, why });
  // What was made for a model goes only with one that goes.
  const along = made.filter((m) => !used.uses.has(keyOf({ kind: 'asset', id: m.model })));
  const goes = new Set([...asked, ...along.flatMap((m) => m.items.map(keyOf))]);
  const items = [...selected.values()].filter((i) => goes.has(keyOf(i)) && !used.uses.has(keyOf(i)));
  const files = filesOf(state, items, assets);
  const emptied = emptiedFolders(ctx, folders, files);
  kept.push(...emptied.kept);
  const pictures = emptiedFolders(ctx, outermost(along.flatMap((m) => m.folders)), files);
  // Parents before what is in them.
  const goneFolders = [...new Set([...emptied.folders, ...pictures.folders])].sort();
  if (items.length === 0 && goneFolders.length === 0) return { ok: false, error: nothingToDelete(kept) };
  return { ok: true, prepared: { items, folders: goneFolders, kept } };
}

const isModel = (a: RecordLike): boolean => (a.kind ?? 'model') === 'model';

/**
 * `deleteAsset` of a model whose import made something for it, as the batch
 * delete that is. Null: the delete of the one record says it all (nothing
 * goes along, it is no model, or it cannot go, which that delete refuses).
 */
export function prepareModelDelete(ctx: ContentContext, state: V4State, index: ProjectIndex | undefined, sent: Record<string, unknown>, read: ReadSource): { args: DeleteResourcesArgs; prepared: PreparedDelete } | null {
  const { assetId, ...others } = sent;
  const model = (state.content.assets as unknown as RecordLike[]).find((a) => a.assetId === assetId);
  // An argument too many is the command layer's to refuse.
  if (model === undefined || Object.keys(others).length > 0 || !isModel(model) || (model.materials === undefined && model.textures === undefined)) return null;
  const args = { items: [{ kind: 'asset', id: model.assetId }] };
  const r = prepareFileDeletes(ctx, state, index, args, read);
  return r?.ok === true && r.prepared.items.length + r.prepared.folders.length > 1 ? { args, prepared: r.prepared } : null;
}

/** The refusal of a request nothing of which can go: `reference_in_use`, naming the first ones and why. */
function nothingToDelete(kept: readonly KeptItem[]): CommandError {
  const first = kept[0]!;
  const named = kept
    .slice(0, NAMED_IN_A_REASON)
    .map((k) => `${k.kind} "${k.id}": ${k.why}`)
    .join('; ');
  const more = kept.length > NAMED_IN_A_REASON ? `; and ${kept.length - NAMED_IN_A_REASON} more` : '';
  return {
    code: 'reference_in_use',
    cls: 'validation',
    path: '/args',
    found: first.id,
    detailCount: kept.length,
    message: kept.length === 1 ? `${first.kind} "${first.id}" cannot be deleted: ${first.why}` : `none of the ${kept.length} selected items can be deleted (${named}${more})`,
    hint: 'remove those uses first (delete or change the objects, prefabs or documents that name them), or delete those too in the same command',
  };
}

/** The folders that are in no other of the list. */
function outermost(folders: readonly string[]): string[] {
  const all = [...new Set(folders)];
  return all.filter((f) => !all.some((g) => within(f, g)));
}

// ---- what is still used ------------------------------------------------------

type SceneList = readonly { readonly sceneId: string; readonly entities: readonly { readonly id: string; readonly name?: string; readonly components: object }[] }[];

/**
 * The selected items something outside the selection still uses (`kind:id`),
 * each with what uses it; or the project's own errors, when it breaks a rule
 * with nothing deleted (no command can be applied to it then).
 */
function stillUsed(state: V4State, selected: ReadonlyMap<string, Item>, read: ReadSource): { ok: true; uses: ReadonlyMap<string, string> } | { ok: false; errors: readonly ModelErrorV3[] } {
  const uses = new Map<string, string>();
  const content = commandContentOf(state.content);
  const scenes = [...state.scenes.values()];
  /** What the project without these items refers to that is not there any more (no errors: they can go). */
  const without = (going: readonly Item[]): { errors: readonly ModelErrorV3[]; content: ContentCatalogV4 } => {
    const taken = withoutRecords(content, going);
    // `deleteResources` refuses the item that is missing.
    if ('missing' in taken) return { errors: [], content: state.content };
    const next = catalogV4Of(taken.content);
    const checked = validateContentV4(next, state.content);
    if (!checked.ok) return { errors: checked.errors, content: next };
    const errors: ModelErrorV3[] = [];
    composeV4(scenes, checked.normalized, errors, state.revision + 1);
    return { errors, content: checked.normalized };
  };
  const alone = new Map<string, readonly ModelErrorV3[]>();
  const withoutOnly = (i: Item): readonly ModelErrorV3[] => {
    const key = keyOf(i);
    if (!alone.has(key)) alone.set(key, without([i]).errors);
    return alone.get(key)!;
  };
  let literals: ScriptLiterals[] | null = null;
  for (;;) {
    const going = [...selected.values()].filter((i) => !uses.has(keyOf(i)));
    if (going.length === 0) return { ok: true, uses };
    const byId = new Map<string, Item[]>();
    for (const i of going) {
      const same = byId.get(i.id);
      if (same === undefined) byId.set(i.id, [i]);
      else same.push(i);
    }
    const found = new Map<string, Set<string>>();
    const use = (i: Item, by: string): void => {
      const list = found.get(keyOf(i));
      if (list === undefined) found.set(keyOf(i), new Set([by]));
      else list.add(by);
    };
    const { errors, content: next } = without(going);
    for (const e of errors) for (const i of itemsNamed(e, next, scenes, byId, state.content, withoutOnly)) use(i, userOf(e, next, scenes));
    for (const e of uncheckedReferenceErrors(scenes, next, state.content.prefabs)) for (const i of itemsMissed(e, byId)) use(i, userOf(e, next, scenes));
    // An error that names no item is about one all the same: the list is halved until it is found.
    if (errors.length > 0 && found.size === 0) {
      const broken = without([]).errors;
      if (broken.length > 0) return { ok: false, errors: broken };
      use(firstBreaking(going, (items) => without(items).errors.length > 0), userOf(errors[0]!, next, scenes));
    }
    if (going.some((i) => NAMED_BY_SCRIPTS.has(i.kind))) {
      literals ??= scriptLiterals(read, state.content);
      for (const script of literals) {
        // A script that goes in the same delete keeps nothing.
        if (selected.has(script.owner) && !uses.has(script.owner)) continue;
        for (const id of script.literals()) for (const i of byId.get(id) ?? []) if (NAMED_BY_SCRIPTS.has(i.kind)) use(i, script.label);
      }
    }
    if (found.size === 0) return { ok: true, uses };
    for (const [key, by] of found) uses.set(key, usedBy([...by]));
  }
}

function usedBy(by: readonly string[]): string {
  return `used by ${by.slice(0, NAMED_IN_A_REASON).join(', ')}${by.length > NAMED_IN_A_REASON ? ` and ${by.length - NAMED_IN_A_REASON} more` : ''}`;
}

/** An item whose removal breaks a rule when the ones before it in the list are gone too. */
function firstBreaking(items: readonly Item[], breaks: (items: readonly Item[]) => boolean): Item {
  let fine = 0;
  let broken = items.length;
  while (broken - fine > 1) {
    const mid = (fine + broken) >> 1;
    if (breaks(items.slice(0, mid))) broken = mid;
    else fine = mid;
  }
  return items[broken - 1]!;
}

/** The kind a missing-reference code is about. */
const KIND_OF_CODE: Readonly<Record<string, string>> = { asset_reference_missing: 'asset', prefab_reference_missing: 'prefab', behavior_reference_missing: 'behavior' };
const KIND_BY_ID_KEY: ReadonlyMap<string, string> = new Map([['assetId', 'asset'], ...RESOURCE_KINDS.map((k) => [k.idKey, k.kind] as const)]);

/** The kind of record an error misses: its code's, or that of the id its rule expects (`a materialId in content.materials`) or its field is (`…/effectId`). */
function kindMissed(e: ModelErrorV3): string | undefined {
  const byCode = KIND_OF_CODE[e.code];
  if (byCode !== undefined) return byCode;
  const { expected } = e as { expected?: unknown };
  const words = `${typeof expected === 'string' ? expected : ''} ${(e.path ?? '').split('/').at(-1) ?? ''}`.split(/[^A-Za-z]+/);
  for (const w of words) {
    const kind = KIND_BY_ID_KEY.get(w);
    if (kind !== undefined) return kind;
  }
  return words.includes('graph') ? 'graph' : undefined;
}

/** The removed items whose id an error misses, of the kind its rule is about. */
function itemsMissed(e: ModelErrorV3, byId: ReadonlyMap<string, readonly Item[]>): Item[] {
  const kind = kindMissed(e);
  return [...new Set(stringsIn((e as { found?: unknown }).found))].flatMap((id) => byId.get(id) ?? []).filter((i) => i.kind === kind);
}

/** What still uses one item that a single delete takes out, where no rule of the project looks (`content`: the result without it). */
export function usesUnchecked(kind: string, id: string, scenes: readonly SceneV4[], content: ContentCatalogV4, prefabs: ContentCatalogV4['prefabs']): ModelErrorV3[] {
  const item = new Map([[id, [{ kind, id }]]]);
  return uncheckedReferenceErrors(scenes, content, prefabs).filter((e) => itemsMissed(e, item).length > 0);
}

/** Whether two errors are one rule broken by one value (a list's positions differ between two results). */
function sameRule(a: ModelErrorV3, b: ModelErrorV3): boolean {
  const at = (e: ModelErrorV3): string => (e.path ?? '').replace(/\/\d+(?=\/|$)/g, '/#');
  const found = (e: ModelErrorV3): string => JSON.stringify((e as { found?: unknown }).found ?? null);
  return a.code === b.code && at(a) === at(b) && found(a) === found(b);
}

/** The removed items an error is about: the one whose id it misses, or that the value at its path names. */
function itemsNamed(e: ModelErrorV3, content: ContentCatalogV4, scenes: SceneList, byId: ReadonlyMap<string, readonly Item[]>, before: ContentCatalogV4, alone: (item: Item) => readonly ModelErrorV3[]): Item[] {
  const kind = kindMissed(e);
  const named = (value: unknown): Item[] => {
    const all = [...new Set(stringsIn(value))].flatMap((id) => byId.get(id) ?? []);
    if (kind !== undefined) return all.filter((i) => i.kind === kind);
    // The rule says no kind, and the text may be another name (a style, a cell) equal to an id: taking the item out alone tells.
    return all.filter((i) => alone(i).some((x) => sameRule(x, e)));
  };
  const { found, sceneId } = e as { found?: unknown; sceneId?: string };
  const direct = named(found);
  if (direct.length > 0) return direct;
  // A voxel world's sea names its liquid by the material's voxel id.
  if (typeof found === 'number' && (e.path ?? '').endsWith('/material')) {
    const holds = (before.materials ?? []).filter((m) => (m as { voxel?: { id?: unknown } }).voxel?.id === found);
    return holds.flatMap((m) => (byId.get(m.materialId) ?? []).filter((i) => i.kind === 'material'));
  }
  return named(valueAt(sceneId === undefined ? content : scenes.find((s) => s.sceneId === sceneId), e.path ?? ''));
}

function* stringsIn(value: unknown): Generator<string> {
  if (typeof value === 'string') yield value;
  else if (Array.isArray(value)) for (const v of value) yield* stringsIn(v);
  else if (value !== null && typeof value === 'object') for (const v of Object.values(value)) yield* stringsIn(v);
}

const segmentsOf = (pointer: string): string[] => pointer.split('/').slice(1).map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));

function valueAt(doc: unknown, pointer: string): unknown {
  let v: unknown = doc;
  for (const seg of segmentsOf(pointer)) {
    if (v === null || typeof v !== 'object') return undefined;
    v = (v as Record<string, unknown>)[seg];
  }
  return v;
}

/** What holds the reference an error is about, for a person: `scene Main (Crate)`, `material rock`, `the project's shell`. */
function userOf(e: ModelErrorV3, content: ContentCatalogV4, scenes: SceneList): string {
  const segs = segmentsOf(e.path ?? '');
  const sceneName = (id: string): string => content.scenes.find((s) => s.sceneId === id)?.name ?? id;
  const { sceneId } = e as { sceneId?: string };
  if (sceneId !== undefined) {
    const object = segs[0] === 'entities' ? scenes.find((s) => s.sceneId === sceneId)?.entities[Number(segs[1])] : undefined;
    if (object === undefined) return `scene ${sceneName(sceneId)}`;
    // A placed copy that keeps its prefab's name stores none.
    const { prefab } = object.components as { prefab?: { prefabId?: string } };
    return `scene ${sceneName(sceneId)} (${object.name ?? (prefab?.prefabId === undefined ? object.id : `a copy of ${prefab.prefabId}`)})`;
  }
  if (segs[0] === 'lighting' && segs[1] !== undefined) return `the baked light of scene ${sceneName(segs[1])}`;
  const at = segs[0] === 'environment' && segs[1] === 'presets' ? { list: ENV_PRESETS, i: segs[2] } : { list: segs[0] ?? '', i: segs[1] };
  const record = valueAt(content, `/${at.list.replace('.', '/')}/${at.i ?? ''}`) as Record<string, unknown> | null | undefined;
  if (at.list === 'assets' && record != null) return `asset ${String(record['assetId'])}`;
  const k = KIND_BY_LIST.get(at.list);
  if (k !== undefined && record != null) return `${k.kind} ${String(record[k.idKey])}`;
  return at.list === '' ? 'the project' : `the project's ${at.list}`;
}

// ---- files and folders ---------------------------------------------------------

/** The game-folder files that go with these items (lowercase): asset files with their sidecars, resource files. */
function filesOf(state: V4State, items: readonly Item[], assets: ReadonlyMap<string, RecordLike>): ReadonlySet<string> {
  const out = new Set<string>();
  const going = new Set(items.filter((i) => i.kind === 'asset').map((i) => i.id));
  for (const i of items) {
    const path = i.kind === 'asset' ? fileOfRecord(assets.get(i.id)!) : (state.resourcePaths.get(KIND_BY_NAME.get(i.kind)!.list)?.get(i.id) ?? null);
    if (path === null) continue;
    out.add(path.toLowerCase());
    if (i.kind === 'asset') out.add(sidecarPath(path).toLowerCase());
  }
  // A file another asset names too stays with it.
  for (const [id, a] of assets) {
    const path = going.has(id) ? null : fileOfRecord(a);
    if (path !== null && out.delete(path.toLowerCase())) out.delete(sidecarPath(path).toLowerCase());
  }
  return out;
}

/** Every folder in (and including) the given ones that holds nothing but files that go, parents first; and the given ones that stay. */
function emptiedFolders(ctx: ContentContext, folders: readonly string[], going: ReadonlySet<string>): { folders: string[]; kept: KeptItem[] } {
  const root = assetRoot(ctx);
  const out: string[] = [];
  const kept: KeptItem[] = [];
  /** The files (and unreadable folders) that stay in a folder; the folders without any are added to `goes`. */
  const walk = (rel: string, goes: string[]): string[] => {
    const at = goes.push(rel) - 1;
    const stays: string[] = [];
    let entries;
    try {
      entries = readdirSync(join(root, ...rel.split('/')), { withFileTypes: true });
    } catch {
      entries = null;
    }
    if (entries === null) stays.push(rel);
    for (const e of entries ?? []) {
      const path = `${rel}/${e.name}`;
      if (e.isDirectory() && !e.name.startsWith('.')) for (const s of walk(path, goes)) stays.push(s);
      else if (!going.has(path.toLowerCase()) && !isLeftByFileBrowser(e.name)) stays.push(path);
    }
    if (stays.length > 0) goes.splice(at, 1);
    return stays;
  };
  for (const f of folders) {
    const stays = walk(f, out);
    if (stays.length === 0) continue;
    const names = stays.slice(0, NAMED_IN_A_REASON).map((p) => p.slice(f.length + 1) || p);
    kept.push({ kind: 'folder', id: f, why: `${stays.length} file${stays.length === 1 ? '' : 's'} in it stay${stays.length === 1 ? 's' : ''} (${names.join(', ')}${stays.length > names.length ? ', …' : ''}): still used, or not the project's` });
  }
  return { folders: out, kept };
}

/**
 * After a committed delete (or its undo or redo): the folders that go, the
 * deepest first, each only when it is empty; or the folders an undo brings
 * back. Returns the problems found (never fatal: the command is committed).
 */
export function applyFolderDeletes(ctx: ContentContext, folders: readonly FolderMove[]): string[] {
  const problems: string[] = [];
  const root = assetRoot(ctx);
  const abs = (rel: string): string => join(root, ...rel.split('/'));
  for (const f of folders) {
    if (f.from !== null || f.to === null) continue;
    try {
      mkdirSync(abs(f.to), { recursive: true, mode: 0o755 });
    } catch {
      problems.push(`${f.to} could not be made`);
    }
  }
  for (const f of [...folders].reverse()) {
    if (f.from === null || f.to !== null) continue;
    try {
      for (const name of readdirSync(abs(f.from))) if (isLeftByFileBrowser(name) && lstatSync(join(abs(f.from), name)).isFile()) unlinkSync(join(abs(f.from), name));
      rmdirSync(abs(f.from));
    } catch {
      if (isGameFolder(ctx, f.from)) problems.push(`${f.from} was kept: it is not empty`);
    }
  }
  return problems;
}
