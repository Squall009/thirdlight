/**
 * The find box: what is typed finds objects of the scenes and items of the
 * project at once, the closest names first. It reads the project window's
 * search words (`t:material`, `l:<label>`, `f:<badge>`, and words of the
 * name, id or file); an object is found by the words of its name or id, and
 * `t:object` finds objects alone.
 *
 * Items come from the project index a page at a time (the backend orders
 * them the same way), objects from the scenes the editor holds, the open
 * ones and the others.
 *
 * Pure: no DOM.
 */
import { compareNames, hasEveryWord, NAME_RANKS, nameRank, searchText } from '@thirdlight/shared';

import type { IndexEntryView, IndexPage, IndexQuery } from './catalog';
import { objectWords } from './hierarchy';
import { isSearching, OBJECT_TYPE, parseSearch, PROJECT_KINDS, searchQuery } from './project-search';
import type { ProjectedEntity } from './projection';

/** The rows the found objects and items share (a screenful to choose from; the Hierarchy and the project window list them all). */
export const FIND_ROWS = 16;

/** What is looked for. */
export interface FindQuery {
  /** The words an object is found by (null: objects are not looked for). */
  readonly objects: string | null;
  /** What the project index is asked (null: items are not looked for). */
  readonly items: IndexQuery | null;
}

/** What a typed text looks for (null: nothing was typed). */
export function findQuery(typed: string): FindQuery | null {
  const s = parseSearch(typed);
  if (!isSearching(s)) return null;
  // Labels and badges are an item's.
  const objects = s.labels.length === 0 && s.badges.length === 0 && (s.kinds === null || s.kinds.includes(OBJECT_TYPE));
  const items = s.kinds === null || s.kinds.some((k) => PROJECT_KINDS.includes(k));
  return { objects: objects ? s.text : null, items: items ? searchQuery(s, null) : null };
}

/** What was found of one kind of thing: how many, and the first of them. */
export interface Found<T> {
  readonly total: number;
  readonly first: readonly T[];
  /** How close the first one's name comes to what was typed (`NAME_RANKS`). */
  readonly rank: number;
}

/** The objects found. */
export interface FoundObjects extends Found<ProjectedEntity> {
  /** How many of them are in the open scenes (the Hierarchy lists those). */
  readonly inOpenScenes: number;
}

/** The first `max` of a list by name (ties in the list's order), without ordering all of it. */
function firstByName(list: readonly ProjectedEntity[], max: number): ProjectedEntity[] {
  const out: ProjectedEntity[] = [];
  for (const e of list) {
    let at = out.length;
    while (at > 0 && compareNames(e.name, out[at - 1]!.name) < 0) at -= 1;
    if (at >= max) continue;
    out.splice(at, 0, e);
    if (out.length > max) out.pop();
  }
  return out;
}

/**
 * The objects with every word of `words` in their name or id (no words: every object). Of two whose names come as
 * close, one in an open scene (`isOpen`) is first, then by name.
 */
export function findObjects(words: string, objects: readonly ProjectedEntity[], isOpen: (e: ProjectedEntity) => boolean, max = FIND_ROWS): FoundObjects {
  const text = searchText(words);
  // Two groups for each rank: in an open scene, and not.
  const groups: ProjectedEntity[][] = Object.values(NAME_RANKS).flatMap(() => [[], []]);
  let total = 0;
  let inOpenScenes = 0;
  for (const e of objects) {
    if (text !== null && !hasEveryWord(text, objectWords(e))) continue;
    const open = isOpen(e);
    groups[(text === null ? NAME_RANKS.same : nameRank(text, e.name)) * 2 + (open ? 0 : 1)]!.push(e);
    total += 1;
    if (open) inOpenScenes += 1;
  }
  const first: ProjectedEntity[] = [];
  for (const g of groups) if (first.length < max) first.push(...firstByName(g, max - first.length));
  return { total, inOpenScenes, first, rank: Math.floor(Math.max(0, groups.findIndex((g) => g.length > 0)) / 2) };
}

/** A page of the index as what was found. */
export function foundItems(typed: string, page: IndexPage): Found<IndexEntryView> {
  const text = searchText(parseSearch(typed).text);
  const first = page.entries[0];
  return { total: page.total, first: page.entries, rank: text === null || first === undefined ? NAME_RANKS.same : nameRank(text, first.name) };
}

/** One row of the box: a thing found, or the way to all of them (the Hierarchy filtered, the project window searched). */
export type FindRow =
  | { readonly type: 'object'; readonly object: ProjectedEntity }
  | { readonly type: 'item'; readonly item: IndexEntryView }
  | { readonly type: 'allObjects' | 'allItems'; readonly count: number };

/** The rows of one kind of thing, under its heading. */
export interface FindSection {
  readonly of: 'objects' | 'items';
  readonly total: number;
  readonly rows: readonly FindRow[];
}

/** How many rows one side shows: half of them at least, and what the other side leaves. */
const share = (own: number, other: number, rows: number): number => Math.min(own, Math.max(Math.ceil(rows / 2), rows - other));

/**
 * What the box lists: the side whose first name is closer comes first; when
 * both are as close, `itemsFirst` decides (an item is open in front, so the
 * scene is not what is being worked in).
 */
export function findSections(objects: FoundObjects | null, items: Found<IndexEntryView> | null, itemsFirst: boolean, rows = FIND_ROWS): FindSection[] {
  const out: (FindSection & { rank: number })[] = [];
  const [o, i] = [objects?.first.length ?? 0, items?.first.length ?? 0];
  if (objects !== null && o > 0) {
    const shown = objects.first.slice(0, share(o, i, rows));
    out.push({
      of: 'objects',
      total: objects.total,
      rank: objects.rank,
      rows: [...shown.map((object) => ({ type: 'object' as const, object })), ...(objects.total > shown.length && objects.inOpenScenes > 0 ? [{ type: 'allObjects' as const, count: objects.inOpenScenes }] : [])],
    });
  }
  if (items !== null && i > 0) {
    const shown = items.first.slice(0, share(i, o, rows));
    out.push({ of: 'items', total: items.total, rank: items.rank, rows: [...shown.map((item) => ({ type: 'item' as const, item })), ...(items.total > shown.length ? [{ type: 'allItems' as const, count: items.total }] : [])] });
  }
  const first = (s: { of: string }): number => ((s.of === 'items') === itemsFirst ? 0 : 1);
  return out.sort((a, b) => a.rank - b.rank || first(a) - first(b)).map(({ rank: _rank, ...s }) => s);
}

/** Where an object is: its scene (`sceneName`: null in a project of one) and the objects it is under, from the top. */
export function objectPlace(e: ProjectedEntity, get: (id: string) => ProjectedEntity | undefined, sceneName: string | null): string {
  const names: string[] = [];
  for (let up = e.parentId === null ? undefined : get(e.parentId); up !== undefined; up = up.parentId === null ? undefined : get(up.parentId)) names.unshift(up.name);
  return [...(sceneName === null ? [] : [sceneName]), ...names].join(' › ');
}
