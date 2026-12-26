/**
 * The project window's items: how one is named in a selection, what a drag
 * of several carries, and which editor a double-click opens for a kind.
 *
 * Pure: no DOM.
 */
import type { DeleteResourcesChange } from '@thirdlight/commands';
import { ASSET_KINDS } from '@thirdlight/project-model/limits';

import { docKey } from './editor-window';

/** Items and folders dragged inside the project window (a move when dropped on a folder). */
export const PROJECT_DRAG_TYPE = 'application/x-thirdlight-project-items';

/** An asset, resource or scene by kind and id. */
export interface ProjectItem {
  readonly kind: string;
  readonly id: string;
}

/** What a cut or a drag carries: items, and folders with everything in them. */
export interface ProjectSelection {
  readonly items: readonly ProjectItem[];
  readonly folders: readonly string[];
}

const FOLDER_PREFIX = 'folder:';

/** A selection key: `kind:id` for an item, `folder:<path>` for a folder. */
export function itemKey(item: ProjectItem): string {
  return `${item.kind}:${item.id}`;
}
export function folderKey(path: string): string {
  return `${FOLDER_PREFIX}${path}`;
}

/** The items and folders a set of selection keys names. */
export function selectionOf(keys: Iterable<string>): ProjectSelection {
  const items: ProjectItem[] = [];
  const folders: string[] = [];
  for (const key of keys) {
    if (key.startsWith(FOLDER_PREFIX)) folders.push(key.slice(FOLDER_PREFIX.length));
    else {
      const at = key.indexOf(':');
      if (at > 0) items.push({ kind: key.slice(0, at), id: key.slice(at + 1) });
    }
  }
  return { items, folders };
}

/** A selection in words: `1 item`, `5,000 items and 2 folders`. */
export function countOf(sel: ProjectSelection): string {
  return countText(sel.items.length, sel.folders.length);
}
function countText(items: number, folders: number): string {
  const one = (n: number, what: string): string => `${n.toLocaleString('en-US')} ${what}${n === 1 ? '' : 's'}`;
  if (folders === 0) return one(items, 'item');
  return items === 0 ? one(folders, 'folder') : `${one(items, 'item')} and ${one(folders, 'folder')}`;
}

/** What a batch delete took out, asked by item and by folder (its change names every asset kind `asset`). */
export function goneIn(change: DeleteResourcesChange): { item(i: ProjectItem): boolean; folder(path: string): boolean } {
  const ids = new Map(change.removed.map((r) => [r.kind, new Set(r.ids)]));
  const folders = change.folders.flatMap((f) => (f.to === null && f.from !== null ? [f.from] : []));
  return {
    item: (i) => ids.get(isAssetKind(i.kind) ? 'asset' : i.kind)?.has(i.id) === true,
    folder: (path) => folders.some((f) => isWithin(path, f)),
  };
}

/** What the delete of one item took out: its own change, or the batch delete of a model that took along what its import made for it. */
export function takenOut(item: ProjectItem, change: { readonly type: string }): DeleteResourcesChange {
  if (change.type === 'deleteResources') return change as DeleteResourcesChange;
  return { type: 'deleteResources', removed: [{ kind: isAssetKind(item.kind) ? 'asset' : item.kind, ids: [item.id] }], restored: [], folders: [], kept: [], keptCount: 0 };
}

/** The selection keys a batch delete left: what was kept. */
export function keysLeft(keys: Iterable<string>, change: DeleteResourcesChange): string[] {
  const gone = goneIn(change);
  const { items, folders } = selectionOf(keys);
  return [...items.filter((i) => !gone.item(i)).map(itemKey), ...folders.filter((f) => !gone.folder(f)).map(folderKey)];
}

/** The question: what is about to go, with how many items the folders hold. */
export function deleteQuestion(sel: ProjectSelection, inside: number | null): string {
  if (sel.folders.length === 0) return `Delete ${countOf(sel)}?`;
  const one = sel.folders.length === 1;
  const held = inside === null ? 'everything' : `the ${countText(inside, 0)}`;
  const what = one && sel.items.length === 0 ? `the folder “${sel.folders[0]!}”` : countOf(sel);
  return inside === 0 ? `Delete ${what}?` : `Delete ${what} and ${held} in ${one ? 'it' : 'them'}?`;
}

/** What a delete did, in a sentence. */
export function deleteResult(change: DeleteResourcesChange): string {
  const items = change.removed.reduce((n, r) => n + r.ids.length, 0);
  return `Deleted ${countText(items, change.folders.length)}. One undo brings ${items + change.folders.length === 1 ? 'it' : 'them'} back.`;
}

/** What the delete of one model took along, in a sentence (null: it went alone, which its place in the list says). */
export function tookAlong(item: ProjectItem, change: DeleteResourcesChange): string | null {
  const count = (kind: string): number => change.removed.reduce((n, r) => n + (r.kind === kind ? r.ids.length : 0), 0);
  const parts = ([[count('material'), 'material'], [count('asset') - 1, 'picture']] as const).flatMap(([n, what]) => (n > 0 ? [`${n.toLocaleString('en-US')} ${what}${n === 1 ? '' : 's'}`] : []));
  return isAssetKind(item.kind) && parts.length > 0 ? `Deleted ${item.id} with the ${parts.join(' and ')} its import made for it. One undo brings them back.` : null;
}

/** A project drag's payload (null: not one). */
export function parseProjectDrag(raw: string): ProjectSelection | null {
  try {
    const v = JSON.parse(raw) as { items?: unknown; folders?: unknown };
    if (!Array.isArray(v.items) || !Array.isArray(v.folders)) return null;
    const items = v.items.filter((i): i is ProjectItem => typeof (i as ProjectItem)?.kind === 'string' && typeof (i as ProjectItem)?.id === 'string');
    const folders = v.folders.filter((f): f is string => typeof f === 'string');
    return { items, folders };
  } catch {
    return null;
  }
}

export function isAssetKind(kind: string): boolean {
  return (ASSET_KINDS as readonly string[]).includes(kind);
}

/** Whether a folder is `folder` or inside it. */
export function isWithin(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}

/** The folders from the top to a folder (`a/b/c` → `a`, `a/b`, `a/b/c`). */
export function folderTrail(folder: string): string[] {
  if (folder === '') return [];
  const parts = folder.split('/');
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

/** The folder a file is in (`""`: the top). */
export function folderOfPath(path: string): string {
  const at = path.lastIndexOf('/');
  return at < 0 ? '' : path.slice(0, at);
}

/** A name for a new folder that is not one of these (`New Folder`, `New Folder 2`, …). */
export function freeFolderName(taken: readonly string[], base = 'New Folder'): string {
  const lower = new Set(taken.map((t) => t.toLowerCase()));
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base} ${n}`;
    if (!lower.has(name.toLowerCase())) return name;
  }
}

/**
 * The editor tab a resource opens in (its document kind), or null when it
 * opens elsewhere (a scene in the Scene view, a prefab or an environment
 * preset in its panel, an asset in its preview). A behavior opens as a script;
 * the caller opens a visual script's graph instead.
 */
export function documentOfItem(item: ProjectItem): { kind: string; id: string } | null {
  const kind = DOCUMENT_KIND_OF[item.kind];
  return kind === undefined ? null : { kind, id: item.id };
}

const DOCUMENT_KIND_OF: Readonly<Record<string, string>> = {
  material: 'material',
  animator: 'animator',
  graph: 'graph',
  effect: 'effect',
  library: 'script-library',
  ui: 'ui-document',
  uitheme: 'ui-theme',
  dialogue: 'dialogue',
  timeline: 'timeline',
  spritesheet: 'sprite-sheet',
  behavior: 'script',
  kit: 'kit',
};

/** Every document kind the editor window opens, with the item kind it edits (a visual script is a behavior shown as a graph). */
export const ITEM_KIND_OF_DOCUMENT: Readonly<Record<string, string>> = {
  ...Object.fromEntries(Object.entries(DOCUMENT_KIND_OF).map(([item, doc]) => [doc, item])),
  'visual-script': 'behavior',
};

/** The tab keys an item's editors have (a behavior's: as a script and as a graph), open or not. */
export function docKeysOfItem(item: ProjectItem): string[] {
  return Object.entries(ITEM_KIND_OF_DOCUMENT).flatMap(([kind, of]) => (of === item.kind ? [docKey({ kind, id: item.id })] : []));
}

/** The picture kind of a document (its item's kind; a visual script has its own). */
export function iconKindOfDocument(docKind: string): string {
  return docKind === 'visual-script' ? 'visual-script' : (ITEM_KIND_OF_DOCUMENT[docKind] ?? docKind);
}

/** A lower-case id from a name (letters, digits, `-` and `_`), or `fallback` when the name has none. */
export function idFromName(name: string, fallback: string): string {
  return name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 56) || fallback;
}

/**
 * An id no item of a kind has: the name's id, else it numbered (`-2`, `-3`,
 * …). Candidates are looked up in batches through `taken` (the project index),
 * since the editor holds only the records it has read.
 */
export async function freeItemId(name: string, fallback: string, taken: (ids: readonly string[]) => Promise<ReadonlySet<string>>): Promise<string> {
  const base = idFromName(name, fallback);
  const batch = 64;
  for (let from = 1; ; from += batch) {
    const candidates = Array.from({ length: batch }, (_, i) => (from + i === 1 ? base : `${base}-${from + i}`));
    const used = await taken(candidates);
    const free = candidates.find((c) => !used.has(c));
    if (free !== undefined) return free;
  }
}
