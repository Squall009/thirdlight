/**
 * `entityIds`: the objects a command takes, alone or beside its `entityId`,
 * so an edit of a whole selection is one command (one revision, one undo
 * step). There is no count of them; the request's bytes bound it.
 */

import { fieldType, fieldValue } from './errors';
import type { CommandError } from './types';

/** Why `ids` is no list of different objects (null: it is one). `none`: why an empty one is refused; `distinct`: which ones it may name. */
export function entityIdsError(ids: unknown, none = 'the command names at least one entity', distinct = 'distinct entity IDs'): CommandError | null {
  if (!Array.isArray(ids)) return fieldType('/args/entityIds', ids, 'array of entity IDs');
  if (ids.length < 1) return fieldValue('/args/entityIds', ids.length, 'at least 1 entity ID', none);
  for (let i = 0; i < ids.length; i++) {
    if (typeof ids[i] !== 'string') return fieldType(`/args/entityIds/${i}`, ids[i], 'string (entity ID)');
  }
  return new Set(ids).size === ids.length ? null : fieldValue('/args/entityIds', ids, distinct, 'an entity is named twice');
}

/** Why `ids` cannot be the further objects of a command on `entityId` (null: they can). `does`: what the op does to them ("deleteEntity removes"). */
export function furtherIdsError(ids: unknown, entityId: unknown, does: string): CommandError | null {
  const others = 'distinct entity IDs other than entityId';
  const bad = entityIdsError(ids, `${does} at least one further entity`, others);
  if (bad !== null) return bad;
  return (ids as string[]).includes(entityId as string) ? fieldValue('/args/entityIds', ids, others, 'an entity is named twice') : null;
}

/** Why `own` cannot hold each further object's own values (null: it can: one entry per `entityIds` entry). */
export function ownListError(own: unknown, count: number, path: string, what: string): CommandError | null {
  return Array.isArray(own) && own.length === count ? null : fieldType(path, own, `array of ${count} ${what} (one per entityIds entry)`);
}
