/**
 * What the Scene view's clicks and boxes choose, and which of the chosen
 * objects a drag of the gizmo moves. Pure: the view says what is under the
 * pointer or inside the box, the shell holds the selection.
 */

/** The selection: the chosen objects and the one the Inspector shows (the last one chosen). */
export interface Selection {
  readonly ids: string[];
  readonly primary: string | null;
}

export const NOTHING_SELECTED: Selection = { ids: [], primary: null };

/** What a click does to the selection: a plain one replaces it, Ctrl/Cmd takes the object in or out, Shift takes it in. */
export type PickHow = 'replace' | 'toggle' | 'add';

export function pickHow(e: { readonly ctrlKey: boolean; readonly metaKey: boolean; readonly shiftKey: boolean }): PickHow {
  if (e.ctrlKey || e.metaKey) return 'toggle';
  return e.shiftKey ? 'add' : 'replace';
}

/**
 * The selection after a click on `hit` (null: on nothing, which only a plain
 * click takes as "choose nothing": a slip while adding objects keeps them).
 * The object taken in is the one shown; adding a chosen one shows it.
 */
export function pickedSelection(now: Selection, hit: string | null, how: PickHow): Selection {
  if (how === 'replace') return hit === null ? NOTHING_SELECTED : { ids: [hit], primary: hit };
  if (hit === null) return now;
  const others = now.ids.filter((id) => id !== hit);
  if (how === 'toggle' && others.length < now.ids.length) return { ids: others, primary: now.primary === hit ? (others.at(-1) ?? null) : now.primary };
  return { ids: [...others, hit], primary: hit };
}

/** The selection after a box around `ids` (`add`: beside what is chosen). The object shown stays when it is still chosen. */
export function boxedSelection(now: Selection, ids: readonly string[], add: boolean): Selection {
  const next = add ? [...new Set([...now.ids, ...ids])] : [...ids];
  return { ids: next, primary: now.primary !== null && next.includes(now.primary) ? now.primary : (next.at(-1) ?? null) };
}

/** The selection without the objects that are gone (the same one when none is). */
export function withoutGone(now: Selection, gone: (id: string) => boolean): Selection {
  if (!now.ids.some(gone)) return now;
  const ids = now.ids.filter((id) => !gone(id));
  return { ids, primary: now.primary !== null && !gone(now.primary) ? now.primary : (ids.at(-1) ?? null) };
}

/**
 * What the Scene view found in a box: for each object that draws something,
 * whether all of it is inside; for each that shows an icon, whether the icon
 * is. Objects a click cannot pick (hidden, locked) are in neither.
 */
export interface BoxContents {
  readonly drawn: ReadonlyMap<string, boolean>;
  readonly icons: ReadonlyMap<string, boolean>;
}

/**
 * The objects a box chooses, in document order (`objects`: parents before
 * their children): those that lie wholly inside, by what they draw or, when
 * they draw nothing, by their icon. A linked prefab copy counts as one thing:
 * it is chosen when all its parts are inside, never some of its parts alone,
 * so moving the choice moves copies and does not pull parts out of them.
 * With an outer copy sticking out, the copies nested in it count themselves.
 */
export function boxedObjects<E extends { readonly id: string; readonly parentId: string | null; readonly prefab?: unknown }>(
  objects: readonly E[],
  box: BoxContents,
  startsCopy: (object: E) => boolean,
): string[] {
  /** The copies each part belongs to, the outermost first; what is no part stands for itself. */
  const things = new Map<string, readonly string[]>();
  const drawn = new Map<string, boolean>();
  const icons = new Map<string, boolean>();
  const count = (all: Map<string, boolean>, thing: string, inside: boolean | undefined): void => {
    if (inside !== undefined) all.set(thing, inside && all.get(thing) !== false);
  };
  const isPart = new Set<string>();
  for (const o of objects) {
    const above = o.prefab !== undefined && o.parentId !== null && isPart.has(o.parentId) ? things.get(o.parentId)! : [];
    const of = above.length === 0 || startsCopy(o) ? [...above, o.id] : above;
    if (o.prefab !== undefined) isPart.add(o.id);
    things.set(o.id, of);
    for (const thing of of) {
      count(drawn, thing, box.drawn.get(o.id));
      count(icons, thing, box.icons.get(o.id));
    }
  }
  const chosen = new Set<string>();
  for (const { id } of objects) {
    const of = things.get(id)!;
    if (of.at(-1) === id && !of.some((thing) => chosen.has(thing)) && (drawn.get(id) ?? icons.get(id)) === true) chosen.add(id);
  }
  return [...chosen];
}

/**
 * The chosen objects a drag of the gizmo moves: the ones that can move,
 * without those under another of them (they go with it). First the one the
 * gizmo stands on: the object shown (or the chosen one above that takes it
 * along), else the last one chosen; one that can do what the gizmo does
 * (`canLead`) before one that only goes along.
 */
export function movedObjects(selection: Selection, parentOf: (id: string) => string | null, canMove: (id: string) => boolean, canLead: (id: string) => boolean = () => true): string[] {
  const movable = new Set(selection.ids.filter(canMove));
  /** The highest chosen object above `id`, or itself (null: neither is one that moves). */
  const carrier = (id: string): string | null => {
    let top: string | null = null;
    for (let at: string | null = id; at !== null; at = parentOf(at)) if (movable.has(at)) top = at;
    return top;
  };
  const roots = [...movable].filter((id) => carrier(id) === id);
  const shown = selection.primary !== null ? carrier(selection.primary) : null;
  const inTurn = [...(shown !== null ? [shown] : []), ...[...roots].reverse()];
  const lead = inTurn.find(canLead) ?? inTurn[0];
  return lead === undefined ? [] : [lead, ...roots.filter((id) => id !== lead)];
}
