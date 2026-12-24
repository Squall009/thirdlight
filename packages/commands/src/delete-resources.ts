/**
 * `deleteResources`: many assets, resources and whole folders deleted in one
 * command, one revision and one undo however many files it takes out.
 *
 * A clean-up of a large project selects thousands of files, some of them
 * still used. Items that only use each other go together; an item something
 * outside the selection still uses stays, and the change lists it with what
 * uses it, so one forgotten texture does not stop the other thousands. The
 * request is refused (`reference_in_use`) only when nothing of it can go.
 *
 * What is under a folder, and what every scene and script still uses, is the
 * host's knowledge. So the host prepares the delete from the request, as it
 * prepares a move (`CommandState.preparedDelete`), and this op reads only
 * that: it takes the records out, validates the result like any edit and
 * records the change. The host then takes the files out of the game folder
 * and keeps their bytes for the undo.
 *
 * The change names what went, and what an undo brought back, by id only. The
 * records are in the undo's inverse (the objects themselves, which are
 * immutable values), so an answer, a retry record and a change event of a
 * delete of thousands stay small. A client reads the project again after an
 * undo, as it does when files made outside are adopted.
 */
import { ENV_PRESETS_LIST, isValidSourcePath, resourceKindDef } from '@thirdlight/project-model';

import { contentOf, type OpInput } from './content-ops';
import { fieldType, fieldUnexpected, fieldValue, isPlainObjectStrict, noChangeContent, type CommandError } from './errors';
import type { FolderMove, MoveItemRef } from './move-ops';
import { gateResultState, type OpOutcome } from './ops';
import type { ContentDocument, SceneDocument } from './types';

/** `deleteResources` args: the items, and the folders with everything the project holds in them. */
export interface DeleteResourcesArgs {
  items?: MoveItemRef[];
  folders?: string[];
}

/** One selected thing that stays (an item, or a folder that would not be empty), and why. */
export interface KeptItem {
  kind: string;
  id: string;
  why: string;
}

/** What the host prepared for one request. */
export interface PreparedDelete {
  /** The records that go: `asset` or a resource kind, and the id. */
  items: { kind: string; id: string }[];
  /** The folders that are empty once their files are gone: they go too. */
  folders: string[];
  kept: KeptItem[];
}

/** The records of one kind (`order`: the list's whole order before, for a list its author orders). */
export interface DeletedRecords {
  kind: string;
  records: Record<string, unknown>[];
  order?: string[];
}

/** The ids of one kind (`asset` or a resource kind). */
export interface KindIds {
  kind: string;
  ids: string[];
}

/** The change, in the direction applied: a delete has `removed`, its undo `restored`. */
export interface DeleteResourcesChange {
  type: 'deleteResources';
  removed: KindIds[];
  restored: KindIds[];
  /** The folders removed (`to` null) or made again by an undo (`from` null). */
  folders: FolderMove[];
  /** What was selected and stays, the first `KEPT_LISTED` of `keptCount`. */
  kept: KeptItem[];
  keptCount: number;
}

/** Undo of a delete: the records it took out, as they were. */
export interface DeleteResourcesInverse {
  kind: 'deleteResources';
  restore: DeletedRecords[];
}

/** The most kept items a change lists (`keptCount` says how many there are). */
export const KEPT_LISTED = 256;

type Rec = Record<string, unknown>;

export function validateDeleteResourcesArgs(args: Record<string, unknown>): { ok: true; args: DeleteResourcesArgs } | { ok: false; error: CommandError } {
  for (const k of Object.keys(args)) if (k !== 'items' && k !== 'folders') return { ok: false, error: fieldUnexpected(`/args/${k}`, k, 'items, folders') };
  const out: DeleteResourcesArgs = {};
  if (args['items'] !== undefined) {
    if (!Array.isArray(args['items'])) return { ok: false, error: fieldType('/args/items', args['items'], 'array of { kind, id }') };
    const items: MoveItemRef[] = [];
    for (let i = 0; i < args['items'].length; i++) {
      const v: unknown = args['items'][i];
      if (!isPlainObjectStrict(v)) return { ok: false, error: fieldType(`/args/items/${i}`, v, 'object { kind, id }') };
      for (const k of Object.keys(v)) if (k !== 'kind' && k !== 'id') return { ok: false, error: fieldUnexpected(`/args/items/${i}/${k}`, k, 'kind, id') };
      if (typeof v['kind'] !== 'string' || v['kind'] === '') return { ok: false, error: fieldType(`/args/items/${i}/kind`, v['kind'], 'string (asset, an asset kind or a resource kind)') };
      if (typeof v['id'] !== 'string' || v['id'] === '') return { ok: false, error: fieldType(`/args/items/${i}/id`, v['id'], 'string (an id)') };
      items.push({ kind: v['kind'], id: v['id'] });
    }
    out.items = items;
  }
  if (args['folders'] !== undefined) {
    if (!Array.isArray(args['folders'])) return { ok: false, error: fieldType('/args/folders', args['folders'], 'array of folder paths') };
    const folders: string[] = [];
    for (let i = 0; i < args['folders'].length; i++) {
      const f: unknown = args['folders'][i];
      if (typeof f !== 'string' || !isValidSourcePath(f)) return { ok: false, error: fieldValue(`/args/folders/${i}`, f, 'a folder of the game folder, relative, with forward slashes (e.g. assets/props)', 'folders names folders deleted with everything the project holds in them') };
      folders.push(f);
    }
    out.folders = folders;
  }
  if ((out.items ?? []).length === 0 && (out.folders ?? []).length === 0) return { ok: false, error: fieldValue('/args', args, 'items or folders with at least one entry', 'deleteResources deletes items or folders') };
  return { ok: true, args: out };
}

/** Where a kind's records are in the content block, and their id field (undefined: not a kind a delete takes). */
function listOfKind(kind: string): { list: string; idKey: string } | undefined {
  return kind === 'asset' ? { list: 'assets', idKey: 'assetId' } : resourceKindDef(kind);
}

function recordsAt(content: ContentDocument, list: string): readonly Rec[] {
  const c = content as unknown as Rec;
  const v = list === ENV_PRESETS_LIST ? (c['environment'] as { presets?: unknown } | undefined)?.presets : c[list];
  return Array.isArray(v) ? (v as Rec[]) : [];
}

function withRecordsAt(content: ContentDocument, list: string, records: readonly Rec[]): ContentDocument {
  const c = content as unknown as Rec;
  if (list === ENV_PRESETS_LIST) return { ...c, environment: { ...((c['environment'] as Rec | undefined) ?? {}), presets: records } } as unknown as ContentDocument;
  return { ...c, [list]: records } as unknown as ContentDocument;
}

/**
 * The content without these records, and the records taken out by kind; or
 * the first item that is not there. The records left stay the same objects,
 * so the model validates only what refers to a list that changed.
 */
export function withoutRecords(content: ContentDocument, items: readonly { kind: string; id: string }[]): { content: ContentDocument; removed: DeletedRecords[] } | { missing: { kind: string; id: string } } {
  const byKind = new Map<string, Set<string>>();
  for (const it of items) {
    const ids = byKind.get(it.kind);
    if (ids === undefined) byKind.set(it.kind, new Set([it.id]));
    else ids.add(it.id);
  }
  let next = content;
  const removed: DeletedRecords[] = [];
  for (const [kind, ids] of byKind) {
    const at = listOfKind(kind);
    if (at === undefined) return { missing: { kind, id: [...ids][0]! } };
    const all = recordsAt(content, at.list);
    const gone: Rec[] = [];
    const left: Rec[] = [];
    for (const r of all) (ids.has(String(r[at.idKey])) ? gone : left).push(r);
    if (gone.length !== ids.size) {
      const found = new Set(gone.map((r) => String(r[at.idKey])));
      return { missing: { kind, id: [...ids].find((id) => !found.has(id))! } };
    }
    next = withRecordsAt(next, at.list, left);
    // The presets are in the order their author gave them; every other list is in id order.
    removed.push({ kind, records: gone, ...(at.list === ENV_PRESETS_LIST ? { order: all.map((r) => String(r[at.idKey])) } : {}) });
  }
  return { content: next, removed };
}

/** The content with records put back where they were; null when one of their ids is taken. */
function withRecordsBack(content: ContentDocument, restore: readonly DeletedRecords[]): ContentDocument | null {
  let next = content;
  for (const { kind, records, order } of restore) {
    const at = listOfKind(kind);
    if (at === undefined) return null;
    const idOf = (r: Rec): string => String(r[at.idKey]);
    const all = recordsAt(next, at.list);
    const here = new Set(all.map(idOf));
    if (records.some((r) => here.has(idOf(r)))) return null;
    const place = order === undefined ? null : new Map(order.map((id, i) => [id, i]));
    const compare =
      place === null
        ? (a: Rec, b: Rec): number => (idOf(a) < idOf(b) ? -1 : 1)
        : (a: Rec, b: Rec): number => (place.get(idOf(a)) ?? place.size) - (place.get(idOf(b)) ?? place.size);
    next = withRecordsAt(next, at.list, [...all, ...records].sort(compare));
  }
  return next;
}

export function applyDeleteResources(input: OpInput, prepared: PreparedDelete | undefined): OpOutcome {
  if (prepared === undefined) return { ok: false, error: fieldValue('/args', null, 'a delete the host prepared', 'nothing was prepared: the host finds what is under each folder and what is still used') };
  if (prepared.items.length === 0 && prepared.folders.length === 0) return { ok: false, error: noChangeContent() };
  const catalog = contentOf(input.content);
  const taken = withoutRecords(catalog, prepared.items);
  if ('missing' in taken) return { ok: false, error: fieldValue('/args/items', taken.missing.id, `an existing ${taken.missing.kind}`, `no ${taken.missing.kind} "${taken.missing.id}" in this project`) };
  const resultScene = { ...input.scene, revision: input.scene.revision + 1 };
  const change: DeleteResourcesChange = {
    type: 'deleteResources',
    removed: idsOf(taken.removed),
    restored: [],
    folders: prepared.folders.map((from) => ({ from, to: null })),
    kept: prepared.kept.slice(0, KEPT_LISTED),
    keptCount: prepared.kept.length,
  };
  const inverse: DeleteResourcesInverse = { kind: 'deleteResources', restore: taken.removed };
  // Only empty folders: the content block is the same (the host removes them).
  if (prepared.items.length === 0) return { ok: true, op: { scene: resultScene, change, inverse } };
  const gate = gateResultState({ scene: input.scene, content: catalog, manifest: input.manifest }, resultScene, taken.content);
  if (!gate.ok) return gate;
  return { ok: true, op: { scene: gate.scene, content: gate.content, change, inverse } };
}

function idsOf(records: readonly DeletedRecords[]): KindIds[] {
  return records.map(({ kind, records: rs }) => ({ kind, ids: rs.map((r) => String(r[listOfKind(kind)!.idKey])) }));
}

type Stepped = { scene: SceneDocument; content: ContentDocument; change: DeleteResourcesChange };

/** The undo of a delete: its records and folders back (null: an id is taken again). */
export function undoDeleteResources(scene: SceneDocument, content: ContentDocument, inverse: DeleteResourcesInverse, forward: DeleteResourcesChange): Stepped | null {
  const next = withRecordsBack(content, inverse.restore);
  if (next === null) return null;
  return {
    scene: { ...scene, revision: scene.revision + 1 },
    content: next,
    change: { type: 'deleteResources', removed: [], restored: idsOf(inverse.restore), folders: forward.folders.map((f) => ({ from: f.to, to: f.from })).reverse(), kept: [], keptCount: 0 },
  };
}

/** The redo: the recorded ids out again (null: one is no longer there). */
export function redoDeleteResources(scene: SceneDocument, content: ContentDocument, forward: DeleteResourcesChange): Stepped | null {
  const taken = withoutRecords(content, forward.removed.flatMap(({ kind, ids }) => ids.map((id) => ({ kind, id }))));
  if ('missing' in taken) return null;
  return { scene: { ...scene, revision: scene.revision + 1 }, content: taken.content, change: { ...forward, kept: [], keptCount: 0 } };
}
