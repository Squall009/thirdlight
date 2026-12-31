/** What nobody sees done a frame later has its turn in one of a few frames (frame-turns.ts). */
import { describe, expect, it } from 'vitest';

import { FrameTurns, SOON_LATE_MS, TURN_LATE_MS, turnsFromUrl } from './frame-turns';

/** One that draws `n` frames, each `ms(i)` after the one before it. */
class Drawer {
  now = 0;
  constructor(readonly turns: FrameTurns) {}

  draw(n: number, ms: (i: number) => number, each?: (i: number) => void): this {
    for (let i = 0; i < n; i += 1) {
      this.now += ms(i);
      this.turns.begin(this, this.now);
      each?.(i);
    }
    return this;
  }
}

const page = (intervalMs: number | null = 1000 / 120) => ({ intervalMs, unseen: false });
const at = (hz: number) => (): number => 1000 / hz;

describe('turns', () => {
  it('are in every frame of a slow picture, and in as many of a fast one as come before anybody could see it', () => {
    const of = (hz: number): number => {
      const turns = new FrameTurns(page());
      new Drawer(turns).draw(100, at(hz));
      return turns.of;
    };
    expect([24, 30, 47].map(of)).toEqual([1, 1, 1]);
    expect([48, 60, 72, 85, 100, 120, 144, 240].map(of)).toEqual([2, 2, 3, 3, 4, 5, 6, 9]);
    for (const hz of [48, 60, 75, 90, 120, 144, 165, 240]) expect((of(hz) * 1000) / hz).toBeLessThanOrEqual(TURN_LATE_MS);
  });

  it('come once in so many frames, one thing after the other', () => {
    const turns = new FrameTurns(page());
    const d = new Drawer(turns).draw(100, at(120));
    const had = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(() => 0);
    d.draw(15, at(120), () => {
      const now = had.map((_, one) => turns.has(one));
      expect(now.filter(Boolean)).toHaveLength(2);
      now.forEach((has, one) => (had[one]! += has ? 1 : 0));
    });
    expect(had).toEqual([3, 3, 3, 3, 3, 3, 3, 3, 3, 3]);
  });

  it('go by how fast the pictures come, not by the display; one long picture changes nothing, and neither does a rate that sways', () => {
    const turns = new FrameTurns(page(1000 / 240));
    const d = new Drawer(turns).draw(100, at(40));
    expect(turns.of).toBe(1);
    d.draw(200, at(120));
    expect(turns.of).toBe(5);
    d.draw(1, () => 180);
    expect(turns.of).toBe(5);
    d.draw(20, at(120));
    const seen = new Set<number>();
    d.draw(200, (i) => 1000 / (i % 40 < 20 ? 112 : 122), () => seen.add(turns.of));
    expect([...seen]).toEqual([5]);
    // It is slower for good: the turns follow.
    d.draw(100, at(40));
    expect(turns.of).toBe(1);
  });

  it('are each one’s own where two draw on one page', () => {
    const turns = new FrameTurns(page());
    const game = new Drawer(turns);
    const view = new Drawer(turns);
    const had = [0, 0, 0, 0, 0];
    for (let i = 0; i < 120; i += 1) {
      game.draw(1, at(120));
      if (i >= 90) had.forEach((_, one) => (had[one]! += turns.has(one) ? 1 : 0));
      expect(turns.of).toBeLessThanOrEqual(5);
      // (Its own pictures come a third as often.)
      if (i % 3 === 0) view.draw(1, at(40));
      if (i % 3 === 0) expect(turns.of).toBe(1);
    }
    expect(had).toEqual([6, 6, 6, 6, 6]);
  });

  it('are in every frame while nobody sees them, where no display sets the pace, and as the page says', () => {
    const p = { ...page(), unseen: true };
    const turns = new FrameTurns(p);
    new Drawer(turns).draw(100, at(120));
    expect([0, 1, 2].every((one) => turns.has(one))).toBe(true);
    p.unseen = false;
    expect(turns.of).toBe(5);
    expect(new Drawer(new FrameTurns(page(null))).draw(100, at(120)).turns.of).toBe(1);
    turns.fixed = 4;
    expect([0, 1, 2, 3].filter((one) => turns.has(one))).toHaveLength(1);
  });

  it('come soon for what follows the eye closely: in every frame of a 60 Hz display, in every second one of a 120 Hz display, some in the one and some in the other', () => {
    const of = (hz: number): number => {
      const turns = new FrameTurns(page());
      new Drawer(turns).draw(100, at(hz));
      return turns.soonOf;
    };
    expect([30, 60, 75, 82].map(of)).toEqual([1, 1, 1, 1]);
    expect([84, 100, 120, 144, 240].map(of)).toEqual([2, 2, 2, 3, 5]);
    for (const hz of [60, 84, 100, 120, 144, 165, 240]) expect((of(hz) * 1000) / hz).toBeLessThanOrEqual(SOON_LATE_MS);
    const turns = new FrameTurns(page());
    const d = new Drawer(turns).draw(100, at(120));
    const had = [0, 0, 0, 0];
    d.draw(20, at(120), () => {
      const now = had.map((_, one) => turns.soon(one));
      expect(now.filter(Boolean)).toHaveLength(2);
      now.forEach((has, one) => (had[one]! += has ? 1 : 0));
    });
    expect(had).toEqual([10, 10, 10, 10]);
    // A rate that sways round the step changes nothing, a slower one for good does; the address asks for all of it.
    d.draw(200, (i) => 1000 / (i % 40 < 20 ? 78 : 90), () => expect(turns.soonOf).toBe(2));
    d.draw(100, at(60));
    expect([turns.soon(0), turns.soon(1)]).toEqual([true, true]);
    d.draw(100, at(120));
    turns.fixed = 1;
    expect([turns.soon(0), turns.soon(1)]).toEqual([true, true]);
  });

  it('are read from the address', () => {
    expect(['', '?turns=', '?turns=x', '?turns=10'].map(turnsFromUrl)).toEqual([null, null, null, null]);
    expect(['?turns=off', '?turns=0', '?turns=1', '?turns=3', '?a=1&turns=9'].map(turnsFromUrl)).toEqual([1, 1, 1, 3, 9]);
  });
});
