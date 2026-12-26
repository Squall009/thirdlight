/**
 * What an online game keeps the same for everybody: the `sharing` component,
 * and what happens to an object without one.
 *
 * Every machine of an online game runs the whole game. An object that must be
 * the same for everybody is decided by one machine, and the others show what
 * it tells: where the object is, whether it is seen, its health, its
 * animations. Its scripts run there and nowhere else. What is not shared runs
 * on every machine by itself.
 *
 * An object is shared with everything below it. Without the component it is
 * shared when the game turns on it (`SHARED_KINDS`: it moves by itself, has
 * health, can be collected, notices others, a player drives it), so a game
 * made for one machine needs no marks. The component is for the rest: an object only a
 * script moves, one that is better left to each machine, one a player's
 * machine decides.
 *
 * Pure data.
 */
import type { ModelErrorV2 } from './errors';
import { isPlainObject } from '@thirdlight/shared';
import { fieldType, fieldValue, pointerSegment, unexpectedField } from './validate';

/**
 * Who decides an object: the server; a player's machine (a character: the
 * player who plays it; a copy: the player whose script made it; else the
 * server until a script gives it to a player); or every machine by itself.
 */
export const SHARING_WAYS = ['server', 'player', 'none'] as const;
export type SharingWay = (typeof SHARING_WAYS)[number];

export interface SharingComponent {
  /** Who decides it (absent: the server). */
  by?: SharingWay;
}

export const SHARING_FIELDS = ['by'] as const;

/** The components that make an object shared, and who decides it then. */
export const SHARED_KINDS: Readonly<Record<string, Exclude<SharingWay, 'none'>>> = Object.freeze({
  // A player's character comes first: it answers to its player at once, whatever else it has.
  controller: 'player',
  mover: 'server',
  switch: 'server',
  health: 'server',
  collectible: 'server',
  patrol: 'server',
  walker: 'server',
  senses: 'server',
  gravity: 'server',
  physicsBody: 'server',
  characterBody: 'server',
});
const KINDS = Object.keys(SHARED_KINDS);

export function validateSharingComponent(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(value)) {
    errors.push(fieldType(path, value, 'object { by? }'));
    return;
  }
  for (const k of Object.keys(value)) if (!(SHARING_FIELDS as readonly string[]).includes(k)) errors.push(unexpectedField(`${path}/${pointerSegment(k)}`, k, SHARING_FIELDS.join(', ')));
  const by = value['by'];
  if (by !== undefined && !(SHARING_WAYS as readonly unknown[]).includes(by)) errors.push(fieldValue(`${path}/by`, by, SHARING_WAYS.join(' | '), 'who decides the object in an online game'));
}

export const canonicalSharing = (c: SharingComponent): SharingComponent => ({ ...(c.by !== undefined ? { by: c.by } : {}) });

/** Who decides an object with these components (null: they do not make it shared). */
export function sharingOf(components: Readonly<Record<string, unknown>>): SharingWay | null {
  const own = components['sharing'];
  if (isPlainObject(own)) return (own['by'] as SharingWay | undefined) ?? 'server';
  for (const k of KINDS) if (components[k] !== undefined) return SHARED_KINDS[k]!;
  return null;
}

/** An object that is the same for everybody. */
export interface SharedObject {
  /** The object it goes with (itself, or one above it): one machine decides all of it. */
  readonly root: string;
  readonly by: Exclude<SharingWay, 'none'>;
}

/** What the rule reads of an object. */
export interface SharingObject {
  readonly id: string;
  readonly parentId?: string;
  readonly components: Readonly<Record<string, unknown>>;
}

/**
 * The shared objects among these (a whole scene's, or a whole copy's, in any
 * order). An object that says itself who decides it stands for itself; every
 * other one below a shared object goes with that one.
 */
export function sharedObjects(objects: readonly SharingObject[]): ReadonlyMap<string, SharedObject> {
  const byId = new Map(objects.map((o) => [o.id, o]));
  const known = new Map<string, SharedObject | null>();
  const of = (id: string): SharedObject | null => {
    const before = known.get(id);
    if (before !== undefined) return before;
    // A parent chain that comes back to itself ends here.
    known.set(id, null);
    const o = byId.get(id)!;
    const own = sharingOf(o.components);
    const above = o.components['sharing'] === undefined && o.parentId !== undefined && byId.has(o.parentId) ? of(o.parentId) : null;
    const got = above ?? (own === null || own === 'none' ? null : { root: id, by: own });
    known.set(id, got);
    return got;
  };
  const out = new Map<string, SharedObject>();
  for (const o of objects) {
    const s = of(o.id);
    if (s !== null) out.set(o.id, s);
  }
  return out;
}
