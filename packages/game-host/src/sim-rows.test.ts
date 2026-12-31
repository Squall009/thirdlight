import { describe, expect, it } from 'vitest';

import { NO_OBJECT, ObjectRows, RowsShown } from './sim-rows';

/** The page's list as it follows the rows, and what stands in each row on the sender's side. */
class Followed {
  readonly rows = new ObjectRows();
  private readonly shown = new RowsShown();
  readonly ids = this.shown.ids;
  private readonly held: string[] = [];
  /** How many ids the last frame told. */
  told = 0;

  frame(order: readonly string[]): void {
    this.rows.begin();
    for (const id of order) this.held[this.rows.next(id)] = id;
    const news = this.rows.end((from, to) => (this.held[to] = this.held[from]!));
    this.told = news === null ? 0 : news.ids.length + news.gone.length;
    if (news !== null) this.shown.take(news, () => undefined);
    expect([...this.shown.index].every(([id, row]) => this.ids[row] === id)).toBe(true);
    expect(this.shown.index.size).toBe(order.length);
    expect(this.ids.filter((id) => id !== NO_OBJECT)).toEqual(order);
    expect(this.ids.length).toBe(this.rows.count);
    this.ids.forEach((id, row) => {
      if (id !== NO_OBJECT) expect(this.held[row]).toBe(id);
    });
  }
}

describe('ObjectRows', () => {
  it('keeps every object in its row while others come and go', () => {
    const f = new Followed();
    f.frame(['a', 'b', 'c', 'd']);
    expect(f.told).toBe(4);
    f.frame(['a', 'b', 'c', 'd']);
    expect(f.told).toBe(0);
    f.frame(['a', 'c', 'd', 'e']);
    expect(f.ids).toEqual(['a', NO_OBJECT, 'c', 'd', 'e']);
    // The last ones go: their rows are taken again.
    f.frame(['a', 'c']);
    expect(f.ids).toEqual(['a', NO_OBJECT, 'c']);
    f.frame(['a', 'c', 'f']);
    expect(f.ids).toEqual(['a', NO_OBJECT, 'c', 'f']);
    // An order that put one in between is still followed (everything after it is told anew).
    f.frame(['a', 'x', 'c', 'f']);
    f.frame([]);
    expect(f.ids).toEqual([]);
    f.frame(['c']);
    expect(f.ids).toEqual(['c']);
  });

  it('follows a level in which things come and go all the time, and hears of a few at a time', () => {
    let seed = 7;
    const chance = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const f = new Followed();
    const level = Array.from({ length: 500 }, (_, i) => `l${i}`);
    let guests: string[] = [];
    f.frame(level);
    let most = 0;
    let sum = 0;
    for (let i = 0; i < 600; i += 1) {
      for (let k = chance(4); k > 0; k -= 1) guests.push(`g${i}-${k}`);
      // Some stay long, most go soon.
      guests = guests.filter((g) => chance(g.endsWith('-3') ? 200 : 12) !== 0);
      if (chance(150) === 0) level.splice(chance(level.length), 1);
      f.frame([...level, ...guests]);
      most = Math.max(most, f.told);
      sum += f.told;
    }
    expect(most).toBeLessThan(level.length / 2);
    expect(sum / 600).toBeLessThan(6);
    expect(f.rows.count).toBeLessThan(level.length + 2 * guests.length + 80);
  });
});
