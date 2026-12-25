/**
 * One edit of every chosen object, pure: which objects are chosen, what each
 * of them gets, and the command arguments that carry it. A command edits one
 * scene, so an edit of a selection over several scenes is one command for
 * each, joined as one undo step (`editScenes`).
 *
 * What an object gets is made from what it stores, never copied from the
 * object shown: moving one number of a position, or turning on one layer,
 * keeps every object's other values.
 */
import { transformFreedom } from '@thirdlight/project-model/transform-freedom';
import type { SessionClient } from './client';
import { deepEqual } from './descriptor-fields';
import type { ProjectedEntity } from './projection';

/** The chosen objects, the one shown first and the others in document order (empty: nothing is chosen). */
export function chosenObjects(entities: readonly ProjectedEntity[], shown: ProjectedEntity | null, ids: readonly string[]): ProjectedEntity[] {
  if (shown === null) return [];
  if (ids.length < 2) return [shown];
  const others = new Set(ids);
  others.delete(shown.id);
  return [shown, ...entities.filter((e) => others.has(e.id))];
}

/** What one object of an edit gets (null: the component goes). */
export interface ObjectEdit {
  readonly id: string;
  readonly value: Record<string, unknown> | null;
}

/**
 * An edit of one component as a function of its stored value: the partial
 * top-level value to store, or null when there is nothing to change (it is
 * as the edit leaves it, or the edit does not fit it).
 */
export type ComponentChange = (current: Readonly<Record<string, unknown>>, object: ProjectedEntity) => Record<string, unknown> | null;

/** What a change of a component (null: its removal) gives each of these objects; the ones it leaves as they are, or that carry none, get no edit. */
export function componentEdits(objects: readonly ProjectedEntity[], component: string, change: ComponentChange | null): ObjectEdit[] {
  return objects.flatMap((o) => {
    const current = o.components[component] as Record<string, unknown> | undefined;
    if (current === undefined) return [];
    const value = change === null ? null : change(current, o);
    return change !== null && value === null ? [] : [{ id: o.id, value }];
  });
}

/** What of a transform patch an object takes (null: none of it): a spawn point keeps its facing and size, a building its level and size, a round collider scales evenly. */
export function takenTransform(patch: Readonly<Record<string, unknown>>, object: ProjectedEntity): Record<string, unknown> | null {
  const { turn, scale } = transformFreedom(object.components);
  const { rotation, scale: size, ...rest } = patch as { rotation?: readonly number[]; scale?: readonly number[] };
  const turns = rotation !== undefined && (turn === 'free' || (turn === 'upright' && rotation[0] === 0 && rotation[2] === 0));
  const scales = size !== undefined && (scale === 'free' || (scale === 'uniform' && size.every((v) => v === size[0])));
  const taken = { ...rest, ...(turns ? { rotation } : {}), ...(scales ? { scale: size } : {}) };
  return Object.keys(taken).length > 0 ? taken : null;
}

/** `componentEdits` for a map component stored whole (a material mapping), which an object may not carry yet: the change gives the new map (null: none). */
export function mapEdits(objects: readonly ProjectedEntity[], component: string, change: (own: unknown) => Record<string, unknown> | null): ObjectEdit[] {
  return objects.flatMap((o) => {
    const own = o.components[component];
    const value = change(own);
    return deepEqual(value ?? undefined, own) ? [] : [{ id: o.id, value }];
  });
}

/**
 * The arguments that store these edits in one command: the first object is
 * the command's own, the others travel in `entityIds`, with their own values
 * under `each` only when they are not all the same. Null: nothing to store.
 */
export function editArgs(edits: readonly ObjectEdit[], value: string, each: string, more: Readonly<Record<string, unknown>> = {}): Record<string, unknown> | null {
  const [first, ...rest] = edits;
  if (first === undefined) return null;
  const alike = rest.every((e) => deepEqual(e.value, first.value));
  return {
    entityId: first.id,
    ...more,
    [value]: first.value,
    ...(rest.length > 0 ? { entityIds: rest.map((e) => e.id), ...(alike ? {} : { [each]: rest.map((e) => e.value) }) } : {}),
  };
}

/** The arguments of a command that does the same to each of these objects (`more`: what it does). Null: there are none. */
export function sameArgs(objects: readonly { readonly id: string }[], more: Readonly<Record<string, unknown>>): Record<string, unknown> | null {
  const [first, ...rest] = objects;
  return first === undefined ? null : { entityId: first.id, ...more, ...(rest.length > 0 ? { entityIds: rest.map((e) => e.id) } : {}) };
}

/** Objects by the scene they are in, in the order the scenes first appear. */
export function byScene<T extends { readonly sceneId?: string }>(objects: readonly T[]): T[][] {
  const scenes = new Map<string | undefined, T[]>();
  for (const o of objects) {
    const list = scenes.get(o.sceneId);
    if (list === undefined) scenes.set(o.sceneId, [o]);
    else list.push(o);
  }
  return [...scenes.values()];
}

/** The client an edit is sent through (inside a grouped action: its scope). */
export type EditClient = Pick<SessionClient, 'grouped'>;

/** An object as the editor holds it now: a scene's, or a part of the open prefab (undefined: gone). */
export type ObjectOf = (id: string) => ProjectedEntity | undefined;

/** These objects without those under another of them, which go where it goes. */
export function rootsOf(ids: readonly string[], objectOf: ObjectOf): ProjectedEntity[] {
  const all = new Set(ids);
  return [...all].flatMap((id) => {
    const object = objectOf(id);
    for (let up = object?.parentId ?? null; up !== null; up = objectOf(up)?.parentId ?? null) if (all.has(up)) return [];
    return object === undefined ? [] : [object];
  });
}

/**
 * Sends one edit of `ids`: a command for each scene they are in, together one
 * undo step. `argsFor` makes a scene's arguments from its objects as the
 * editor holds them (null: the edit changes none of them, and nothing is
 * sent); it is called again when the command goes out, so an edit made before
 * the last one came back starts from what that one left. Stops at the first
 * scene that refuses. True when nothing was refused.
 */
export async function editScenes<C extends EditClient>(
  client: C,
  objectOf: ObjectOf,
  ids: readonly string[],
  argsFor: (objects: ProjectedEntity[]) => Record<string, unknown> | null,
  send: (client: C, args: () => Record<string, unknown>) => Promise<boolean>,
): Promise<boolean> {
  const now = (of: readonly string[]): ProjectedEntity[] => of.flatMap((id) => objectOf(id) ?? []);
  const parts = byScene(now(ids)).flatMap((objects) => {
    const asked = argsFor(objects);
    return asked === null ? [] : [{ ids: objects.map((o) => o.id), asked }];
  });
  const run = async (c: C): Promise<boolean> => {
    for (const part of parts) {
      if (!(await send(c, () => argsFor(now(part.ids)) ?? part.asked))) return false;
    }
    return true;
  };
  return parts.length > 1 ? client.grouped((scope) => run(scope as unknown as C)) : run(client);
}

/**
 * A map with one entry set, or taken out (undefined), `path` naming it by its
 * key, or its keys in a map of maps (an object's parameters by material); a
 * map the entry leaves empty goes with it. Null when nothing is left.
 */
export function withEntry(map: unknown, path: readonly string[], value: unknown): Record<string, unknown> | null {
  const [key, ...rest] = path;
  const next: Record<string, unknown> = { ...(map !== null && typeof map === 'object' ? map : {}) };
  if (key !== undefined) {
    const entry = rest.length > 0 ? withEntry(next[key], rest, value) : (value ?? null);
    if (entry === null) delete next[key];
    else next[key] = entry;
  }
  return Object.keys(next).length > 0 ? next : null;
}
