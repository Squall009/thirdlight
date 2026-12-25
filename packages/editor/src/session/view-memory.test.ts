/** What the browser remembers of the Scene view between two openings of a project. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KEEP_VIEW_AFTER_MS, ViewMemory } from './view-memory';

const SPEEDS = { min: 0.25, max: 500, default: 10 };

function store(first: Record<string, string> = {}) {
  const held = new Map(Object.entries(first));
  let writes = 0;
  const storage = { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void (writes += 1, held.set(k, v)) };
  return { storage, held, writes: () => writes };
}

const HERE = { position: [1, 2, 3], target: [4, 5, 6] } as const;

describe('the view a project was left with', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('comes back on the next opening of that project, and of no other', () => {
    const s = store();
    const first = new ViewMemory(s.storage, 'one', SPEEDS);
    expect(first.view()).toBeNull();
    first.moved(HERE);
    first.keepNow();
    expect(new ViewMemory(s.storage, 'one', SPEEDS).view()).toEqual(HERE);
    expect(new ViewMemory(s.storage, 'two', SPEEDS).view()).toBeNull();
  });

  it('is written once the view stands, not at every step of a drag', () => {
    const s = store();
    const memory = new ViewMemory(s.storage, 'one', SPEEDS);
    for (let x = 0; x < 50; x += 1) {
      memory.moved({ position: [x, 0, 0], target: [x, 0, -5] });
      vi.advanceTimersByTime(16);
    }
    expect(s.writes()).toBe(0);
    vi.advanceTimersByTime(KEEP_VIEW_AFTER_MS);
    expect(s.writes()).toBe(1);
    expect(new ViewMemory(s.storage, 'one', SPEEDS).view()).toEqual({ position: [49, 0, 0], target: [49, 0, -5] });
    memory.keepNow();
    expect(s.writes()).toBe(1);
  });

  it('keeps the flying speed beside the view', () => {
    const s = store();
    const memory = new ViewMemory(s.storage, 'one', SPEEDS);
    expect(memory.flySpeed()).toBe(10);
    memory.moved(HERE);
    memory.setFlySpeed(40);
    const next = new ViewMemory(s.storage, 'one', SPEEDS);
    expect([next.flySpeed(), next.view()]).toEqual([40, HERE]);
  });

  it('opens as the first time on damaged or impossible values, and without storage', () => {
    const bad = ['{', '[]', '7', JSON.stringify({ position: [1, 2], target: [4, 5, 6] }), JSON.stringify({ position: [1, null, 3], target: [4, 5, 6] }), JSON.stringify({ position: [1, 1, 1], target: [1, 1, 1], flySpeed: 9000 })];
    for (const text of bad) {
      const memory = new ViewMemory(store({ 'thirdlight.view.one': text }).storage, 'one', SPEEDS);
      expect([memory.view(), memory.flySpeed()], text).toEqual([null, 10]);
    }
    const none = new ViewMemory(null, 'one', SPEEDS);
    none.moved(HERE);
    none.keepNow();
    expect(none.view()).toEqual(HERE);
  });
});
