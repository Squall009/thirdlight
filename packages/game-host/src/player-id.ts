/**
 * Who plays at this page, as a game's servers know them: an id that stays in
 * the browser from one visit to the next, so whoever comes back gets their
 * place in the game back. Two open pages of one browser are two players, so a
 * page takes an id no other one holds (the browser's locks say so). Where
 * there are no locks nobody can tell, and every page is somebody new.
 */
import { isPlainObject } from '@thirdlight/shared';

import { writeStored, type SaveStorage } from './storage';

/** The browser's locks, as far as they are used here. */
export interface PageLocks {
  request(name: string, options: { readonly ifAvailable: true }, held: (lock: unknown) => unknown): Promise<unknown>;
}

export interface PagePlayer {
  readonly id: string;
  /** Nobody plays by it here any more. */
  release(): void;
}

/** Ids one browser keeps for a game: more pages of it than this at once are new players. */
const IDS_MAX = 16;
const ID_RE = /^[0-9a-f]{32}$/;

const newId = (): string => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

const pageLocks = (): PageLocks | null => (globalThis.navigator as unknown as { locks?: PageLocks } | undefined)?.locks ?? null;

/** Hold a name until released (null: another page holds it). */
function hold(locks: PageLocks, name: string): Promise<(() => void) | null> {
  return new Promise((resolve) => {
    locks
      .request(name, { ifAvailable: true }, (lock) => {
        if (lock === null) return resolve(null);
        return new Promise<void>((release) => resolve(release));
      })
      .catch(() => resolve(null));
  });
}

function kept(storage: SaveStorage | null, key: string): string[] {
  try {
    const raw: unknown = JSON.parse(storage?.get(key) ?? 'null');
    return isPlainObject(raw) && Array.isArray(raw['ids']) ? raw['ids'].filter((id): id is string => typeof id === 'string' && ID_RE.test(id)).slice(0, IDS_MAX) : [];
  } catch {
    return [];
  }
}

/** The player of this page: the first id of this browser that no other page of the game holds, else a new one. */
export async function pagePlayer(storage: SaveStorage | null, namespace: string, locks: PageLocks | null = pageLocks()): Promise<PagePlayer> {
  if (locks === null) return { id: newId(), release: () => undefined };
  const key = `${namespace}:players`;
  const ids = kept(storage, key);
  for (const id of [...ids, newId()]) {
    const release = await hold(locks, `${key}:${id}`);
    if (release === null) continue;
    if (!ids.includes(id) && storage !== null && ids.length < IDS_MAX) writeStored(storage, key, JSON.stringify({ ids: [...ids, id] }));
    return { id, release };
  }
  // (The browser refuses its locks.)
  return { id: newId(), release: () => undefined };
}
