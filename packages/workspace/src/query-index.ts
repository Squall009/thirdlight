/**
 * `queryIndex` — pages of the project index (project-index.ts) for the
 * editor's lists, pickers and search and for MCP: every asset, resource and
 * scene with its file, name, labels, address and the ids it references.
 *
 * Filters: `kind` or `kinds`, `id` or `ids` (a page of ids: a caller fetching
 * what it needs by id), `label`, `address`, `loadable` (an address or a
 * label, or neither), `referencing` (the entries that name an id) and `text`
 * (every word of it is in the name, the id or the file, in any case and
 * order), `labels` (every one of them), `folder` (the entries whose file is in
 * that folder of the game folder, `""` its top; `recursive: true` also in its
 * subfolders). `refs: false` leaves the reference lists out (a list or picker
 * needs none), `records: true` adds a resource's record (`record`; assets and
 * scenes have their own queries). `badges` (every one of them) keeps the
 * materials that have those badges (`materialBadges`: mesh, voxel, kit,
 * liquid, decal, graph; derived from the records, instances resolved), and
 * nothing else. `partFor` keeps the model assets whose record names that rig
 * as theirs (the parts a character with that model may wear).
 * Entries come in `kind:id` order, or by `sort` (`name`, `kind` then name,
 * `path`, or `match`: the names closest to `text` first, then by name;
 * `descending: true` the other way), paged.
 *
 * `folders: true` adds the subfolders of `folder` (the project window's
 * folder tree): the game folder's real folders, and a folder the project's
 * files are in (a project folder's own `scenes/`), each with whether it has
 * subfolders of its own.
 */
import { readdirSync, type Dirent } from 'node:fs';
import { join } from 'node:path';

import { INDEX_PAGE_DEFAULT, INDEX_PAGE_MAX, isValidSourcePath, MATERIAL_BADGES, materialBadges, resolveMaterialInstances, type MaterialDef } from '@thirdlight/project-model';
import { compareNames, hasEveryWord, NAME_RANKS, nameRank, searchText } from '@thirdlight/shared';

import type { QueryResult } from './types';
import { assetRoot, PROJECT_OWN_ENTRIES } from './asset-files';
import { contentCtx } from './service-content';

import { fieldTypeError, queryFieldUnexpected, fieldValueType, isSafeInt, pointerSegment } from './errors';
import { buildIndex, indexGeneration, orderedBy, sortedKeys, type IndexEntry, type IndexOrder, type ProjectIndex } from './project-index';
import { isSkippedFolderName, recordsOfKind, RESOURCE_KINDS } from './resource-files';
import type { ProjectSession } from './session';
import type { V4State } from './store-v4';


const ARGS = ['kind', 'kinds', 'id', 'ids', 'label', 'labels', 'badges', 'partFor', 'address', 'loadable', 'referencing', 'text', 'folder', 'recursive', 'folders', 'sort', 'descending', 'refs', 'records', 'limit', 'offset'];
const ORDERS: readonly (IndexOrder | 'match')[] = ['name', 'kind', 'path', 'match'];

/** One subfolder in a `folders: true` reply. */
interface FolderRow {
  path: string;
  name: string;
  hasFolders: boolean;
}

function listedDirs(root: string, rel: string, projectDir: string | null, dataRoot: boolean): Dirent[] {
  let names: Dirent[];
  try {
    names = readdirSync(rel === '' ? root : join(root, ...rel.split('/')), { withFileTypes: true });
  } catch {
    return [];
  }
  return names.filter((d) => d.isDirectory() && !isSkippedFolderName(d.name) && !(rel === '' && dataRoot && PROJECT_OWN_ENTRIES.has(d.name)) && !(projectDir !== null && join(root, ...(rel === '' ? [] : rel.split('/')), d.name) === projectDir) && isValidSourcePath(rel === '' ? d.name : `${rel}/${d.name}`));
}

/** The subfolders of a folder: on disk, and those the index's files are in. */
function subfolders(s: ProjectSession, index: ProjectIndex, folder: string): FolderRow[] {
  const ctx = contentCtx(s);
  const root = assetRoot(ctx);
  const dataRoot = ctx.gameFolder == null;
  const projectDir = dataRoot ? null : ctx.dir;
  const out = new Map<string, FolderRow>();
  for (const d of listedDirs(root, folder, projectDir, dataRoot)) {
    const path = folder === '' ? d.name : `${folder}/${d.name}`;
    out.set(path, { path, name: d.name, hasFolders: listedDirs(root, path, projectDir, dataRoot).length > 0 });
  }
  for (const f of indexFolders(index, folder)) {
    const row = out.get(f.path);
    if (row === undefined) out.set(f.path, f);
    else if (f.hasFolders && !row.hasFolders) out.set(f.path, { ...row, hasFolders: true });
  }
  return [...out.values()].sort((a, b) => compareNames(a.name, b.name));
}

/** The subfolders the index's files are in, per folder, made once per change of the index (the disk's are read each time). */
const folderRowsOf = new WeakMap<ProjectIndex, { generation: number; byFolder: Map<string, readonly FolderRow[]> }>();
function indexFolders(index: ProjectIndex, folder: string): readonly FolderRow[] {
  const generation = indexGeneration(index);
  let memo = folderRowsOf.get(index);
  if (memo === undefined || memo.generation !== generation) folderRowsOf.set(index, (memo = { generation, byFolder: new Map() }));
  const known = memo.byFolder.get(folder);
  if (known !== undefined) return known;
  const out = new Map<string, FolderRow>();
  const prefix = folder === '' ? '' : `${folder}/`;
  for (const e of index.entries.values()) {
    if (e.path === null || !e.path.startsWith(prefix)) continue;
    const rest = e.path.slice(prefix.length);
    const cut = rest.indexOf('/');
    if (cut <= 0) continue;
    const path = `${prefix}${rest.slice(0, cut)}`;
    const deeper = rest.indexOf('/', cut + 1) > 0;
    const row = out.get(path);
    if (row === undefined) out.set(path, { path, name: rest.slice(0, cut), hasFolders: deeper });
    else if (deeper && !row.hasFolders) out.set(path, { ...row, hasFolders: true });
  }
  const rows = [...out.values()];
  memo.byFolder.set(folder, rows);
  return rows;
}

/** Whether an entry's file is in a folder (or below it). */
function inFolder(path: string | null, folder: string, recursive: boolean): boolean {
  if (path === null) return false;
  if (folder === '') return recursive || !path.includes('/');
  if (!path.startsWith(`${folder}/`)) return false;
  return recursive || !path.includes('/', folder.length + 1);
}

function failure(projectId: string, error: import('@thirdlight/commands').CommandError): QueryResult {
  return { ok: false, op: 'queryIndex', projectId, error } as unknown as QueryResult;
}

/** What `text` is matched against, lower-cased once per entry (entries are replaced, never changed). */
const haystacks = new WeakMap<IndexEntry, string>();
function haystackOf(e: IndexEntry): string {
  let h = haystacks.get(e);
  if (h === undefined) {
    h = `${e.name}\u0000${e.id}\u0000${e.path ?? ''}`.toLowerCase();
    haystacks.set(e, h);
  }
  return h;
}

/** A resource list by id, made once per list (lists are replaced by the command that changes them). */
const byIdOfList = new WeakMap<readonly Record<string, unknown>[], Map<string, Record<string, unknown>>>();
function resourceRecord(state: V4State, kind: string, id: string): Record<string, unknown> | undefined {
  const k = RESOURCE_KINDS.find((x) => x.kind === kind);
  if (k === undefined) return undefined;
  const list = recordsOfKind(state.content, k);
  if (list === undefined) return undefined;
  let m = byIdOfList.get(list);
  if (m === undefined) {
    m = new Map(list.map((r) => [String(r[k.idKey]), r] as const));
    byIdOfList.set(list, m);
  }
  return m.get(id);
}

/**
 * Pages answered since the index last changed, by their arguments: the
 * editor asks for the same pages again after an edit that changed no entry
 * (a material's values, a scene's objects). Not kept: pages with records
 * (they change with their record); a page's folders are listed again (the
 * disk's are read each time).
 */
const answered = new WeakMap<ProjectIndex, { generation: number; pages: Map<string, { total: number; entries: readonly Record<string, unknown>[] }> }>();
/** Pages kept per index (the lists and pickers open at once ask for a handful). */
const ANSWERED_PAGES = 64;

const isStringList = (v: unknown, max: number): v is string[] => Array.isArray(v) && v.length >= 1 && v.length <= max && v.every((x) => typeof x === 'string');

/** The materials (resolved: an instance has its chain's use and graph) that have every one of `badges`. */
function materialsWithBadges(state: V4State, badges: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const m of resolveMaterialInstances((state.content.materials ?? []) as MaterialDef[])) {
    const has = materialBadges(m) as readonly string[];
    if (badges.every((b) => has.includes(b))) out.add(m.materialId);
  }
  return out;
}

export function serveQueryIndex(s: ProjectSession, state: V4State, projectId: string, a: Record<string, unknown>): QueryResult {
  for (const k of Object.keys(a)) if (!ARGS.includes(k)) return failure(projectId, queryFieldUnexpected(`/args/${pointerSegment(k)}`, k, ARGS.join(', ')));
  for (const k of ['kind', 'id', 'label', 'address', 'referencing', 'partFor', 'text', 'folder'] as const) if (a[k] !== undefined && typeof a[k] !== 'string') return failure(projectId, fieldTypeError(`/args/${k}`, a[k], 'string'));
  for (const k of ['loadable', 'refs', 'records', 'recursive', 'folders', 'descending'] as const) if (a[k] !== undefined && typeof a[k] !== 'boolean') return failure(projectId, fieldTypeError(`/args/${k}`, a[k], 'boolean'));
  if (a['sort'] !== undefined && !ORDERS.includes(a['sort'] as IndexOrder | 'match')) return failure(projectId, fieldValueType('/args/sort', a['sort'], ORDERS.join(' | '), 'sort orders the entries'));
  if (typeof a['folder'] === 'string' && a['folder'] !== '' && !isValidSourcePath(a['folder'])) return failure(projectId, fieldValueType('/args/folder', a['folder'], 'a folder of the game folder ("" its top)', 'folder is relative, with forward slashes'));
  if (a['badges'] !== undefined && (!isStringList(a['badges'], MATERIAL_BADGES.length) || !(a['badges'] as string[]).every((b) => (MATERIAL_BADGES as readonly string[]).includes(b)))) return failure(projectId, fieldValueType('/args/badges', a['badges'], MATERIAL_BADGES.join(' | '), 'badges lists material badges'));
  for (const k of ['kinds', 'ids', 'labels'] as const) {
    if (a[k] !== undefined && !isStringList(a[k], INDEX_PAGE_MAX)) return failure(projectId, fieldValueType(`/args/${k}`, a[k], `1-${INDEX_PAGE_MAX} strings`, `${k} lists 1 to ${INDEX_PAGE_MAX} strings`));
  }
  const limit = a['limit'] ?? INDEX_PAGE_DEFAULT;
  const offset = a['offset'] ?? 0;
  if (!isSafeInt(limit) || (limit as number) < 1 || (limit as number) > INDEX_PAGE_MAX) return failure(projectId, fieldValueType('/args/limit', limit, `integer 1-${INDEX_PAGE_MAX}`, 'limit pages the index'));
  if (!isSafeInt(offset) || (offset as number) < 0) return failure(projectId, fieldValueType('/args/offset', offset, 'integer >= 0', 'offset pages the index'));
  const index: ProjectIndex = s.index ?? buildIndex(state);
  // Badges come from the records, which an edit can change without changing the index: such a page is not kept.
  const reuse = a['records'] !== true && a['badges'] === undefined;
  const generation = indexGeneration(index);
  let memo = answered.get(index);
  if (memo === undefined || memo.generation !== generation) answered.set(index, (memo = { generation, pages: new Map() }));
  const memoKey = reuse ? JSON.stringify(ARGS.map((k) => a[k] ?? null)) : null;
  const known = memoKey !== null ? memo.pages.get(memoKey) : undefined;
  if (known !== undefined) {
    const folders = a['folders'] === true ? { folders: subfolders(s, index, typeof a['folder'] === 'string' ? a['folder'] : '') } : {};
    return { ok: true, projectId, revision: state.revision, total: known.total, entries: known.entries, ...folders } as unknown as QueryResult;
  }
  const kinds = a['kinds'] !== undefined ? new Set(a['kinds'] as string[]) : a['kind'] !== undefined ? new Set([a['kind'] as string]) : null;
  const ids = a['ids'] !== undefined ? new Set(a['ids'] as string[]) : a['id'] !== undefined ? new Set([a['id'] as string]) : null;
  // The keys to look at: a page of ids with their kinds named is looked up; otherwise the keys in order,
  // made once per change of the index's key set (a page is read from them, not sorted per query).
  let keys: readonly string[];
  // A part names its rig (`partFor`), so the rig's referrers hold every part of it.
  const partsOf = typeof a['partFor'] === 'string' ? new Set((state.content.assets as unknown as { assetId: string; partFor?: string }[]).filter((x) => x.partFor === a['partFor']).map((x) => x.assetId)) : null;
  if (typeof a['referencing'] === 'string') keys = [...(index.referrers.get(a['referencing']) ?? [])].sort();
  else if (partsOf !== null) keys = [...(index.referrers.get(a['partFor'] as string) ?? [])].sort();
  else if (ids !== null && kinds !== null) keys = [...kinds].flatMap((k) => [...ids].map((id) => `${k}:${id}`)).filter((key) => index.entries.has(key)).sort();
  else keys = a['sort'] !== undefined ? orderedBy(index, a['sort'] === 'match' ? 'name' : (a['sort'] as IndexOrder)) : sortedKeys(index);
  const folder = typeof a['folder'] === 'string' ? a['folder'] : null;
  const recursive = a['recursive'] === true;
  const labels = (a['labels'] as string[] | undefined) ?? null;
  const badged = a['badges'] !== undefined ? materialsWithBadges(state, a['badges'] as string[]) : null;
  const descending = a['descending'] === true;
  const text = typeof a['text'] === 'string' ? searchText(a['text']) : null;
  const withRefs = a['refs'] !== false;
  const withRecords = a['records'] === true;
  const from = offset as number;
  const to = from + (limit as number);
  let total = 0;
  const page: Record<string, unknown>[] = [];
  const show = (e: IndexEntry): void => {
    const record = withRecords ? resourceRecord(state, e.kind, e.id) : undefined;
    page.push({
      kind: e.kind,
      id: e.id,
      path: e.path,
      name: e.name,
      labels: [...e.labels],
      ...(e.address !== null ? { address: e.address } : {}),
      ...(withRefs ? { refs: [...e.refs] } : {}),
      ...(record !== undefined ? { record: JSON.parse(JSON.stringify(record)) as unknown } : {}),
    });
  };
  // By match: what is found is put in order before a page is cut from it, each rank by name.
  const ranked: IndexEntry[][] | null = a['sort'] === 'match' && text !== null ? Object.values(NAME_RANKS).map(() => []) : null;
  for (let n = 0; n < keys.length; n++) {
    const key = keys[descending ? keys.length - 1 - n : n]!;
    const e = index.entries.get(key);
    if (e === undefined) continue;
    if (kinds !== null && !kinds.has(e.kind)) continue;
    if (ids !== null && !ids.has(e.id)) continue;
    if (a['label'] !== undefined && !e.labels.includes(a['label'] as string)) continue;
    if (labels !== null && !labels.every((l) => e.labels.includes(l))) continue;
    if (partsOf !== null && (e.kind !== 'model' || !partsOf.has(e.id))) continue;
    if (badged !== null && (e.kind !== 'material' || !badged.has(e.id))) continue;
    if (folder !== null && !inFolder(e.path, folder, recursive)) continue;
    if (a['address'] !== undefined && e.address !== a['address']) continue;
    // Loadable: an address or a label (what a script may load by name).
    if (a['loadable'] !== undefined && (e.address !== null || e.labels.length > 0) !== a['loadable']) continue;
    if (text !== null && !hasEveryWord(text, haystackOf(e))) continue;
    if (ranked !== null) ranked[nameRank(text!, e.name)]!.push(e);
    else if (total >= from && total < to) show(e);
    total += 1;
  }
  if (ranked !== null) for (const e of (descending ? ranked.reverse() : ranked).flat().slice(from, to)) show(e);
  const folderRows = a['folders'] === true ? { folders: subfolders(s, index, folder ?? '') } : {};
  if (memoKey !== null) {
    if (memo.pages.size >= ANSWERED_PAGES) memo.pages.delete(memo.pages.keys().next().value!);
    memo.pages.set(memoKey, { total, entries: page });
  }
  return { ok: true, projectId, revision: state.revision, total, entries: page, ...folderRows } as unknown as QueryResult;
}
