import { describe, expect, it } from 'vitest';

import { pagePlayer, type PageLocks } from './player-id';
import type { SaveStorage } from './storage';

/** One browser: what it stores, and the locks its pages hold. */
function browser(): { storage: SaveStorage; locks: PageLocks; stored: Map<string, string> } {
  const stored = new Map<string, string>();
  const held = new Set<string>();
  return {
    stored,
    storage: { get: (k) => stored.get(k) ?? null, set: (k, v) => void stored.set(k, v), remove: (k) => void stored.delete(k) },
    locks: {
      request: async (name, _options, fn) => {
        if (held.has(name)) return fn(null);
        held.add(name);
        try {
          return await fn({ name });
        } finally {
          held.delete(name);
        }
      },
    },
  };
}
const NS = 'thirdlight:game-0001';

describe('who plays at a page', () => {
  it('is the same from one visit to the next, and somebody else in a second page', async () => {
    const { storage, locks } = browser();
    const first = await pagePlayer(storage, NS, locks);
    expect(first.id).toMatch(/^[0-9a-f]{32}$/);
    const second = await pagePlayer(storage, NS, locks);
    expect(second.id).not.toBe(first.id);
    // Another game of the same browser has players of its own.
    expect([first.id, second.id]).not.toContain((await pagePlayer(storage, 'thirdlight:other', locks)).id);
    first.release();
    await Promise.resolve();
    expect((await pagePlayer(storage, NS, locks)).id).toBe(first.id);
    expect((await pagePlayer(storage, NS, locks)).id).not.toBe(second.id);
  });

  it('is somebody new where the browser cannot tell, and keeps nothing it cannot read', async () => {
    const { storage, stored, locks } = browser();
    const ids = [await pagePlayer(storage, NS, null), await pagePlayer(storage, NS, null)].map((p) => p.id);
    expect([new Set(ids).size, stored.size]).toEqual([2, 0]);
    stored.set(`${NS}:players`, '{"ids":["not an id",3]}');
    const { id } = await pagePlayer(storage, NS, locks);
    expect(JSON.parse(stored.get(`${NS}:players`)!)).toEqual({ ids: [id] });
    const refuses: PageLocks = { request: () => Promise.reject(new Error('not allowed here')) };
    expect((await pagePlayer(storage, NS, refuses)).id).not.toBe(id);
    expect((await pagePlayer(null, NS, locks)).id).toMatch(/^[0-9a-f]{32}$/);
  });
});
