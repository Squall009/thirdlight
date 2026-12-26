/**
 * The run's named counters (`ctx.game`): what is collected and what scripts
 * count. A name follows the counter rule and a value is a finite number,
 * whoever sets it: a script, a collectible, a project save or an online
 * game's server.
 */
import { isCounterName } from '@thirdlight/project-model';

export class GameCounters {
  private readonly values = new Map<string, number>();

  /** The counters as they change. */
  get now(): ReadonlyMap<string, number> {
    return this.values;
  }

  of(name: string): number {
    return this.values.get(name) ?? 0;
  }

  view(): Record<string, number> {
    return Object.fromEntries([...this.values].sort(([a], [b]) => (a < b ? -1 : 1)));
  }

  /** Add to a counter (false: the name breaks the rule or the amount is not a number; nothing changes). */
  add(name: string, delta: number): boolean {
    if (!isCounterName(name) || !Number.isFinite(delta)) return false;
    this.values.set(name, (this.values.get(name) ?? 0) + delta);
    return true;
  }

  /** A counter becomes what an online game's server says (undefined: it has none of the name). */
  follow(name: string, value: number | undefined): void {
    if (value === undefined) this.values.delete(name);
    else if (isCounterName(name)) this.values.set(name, value);
  }

  clear(): void {
    this.values.clear();
  }

  /**
   * The counters of a project save's components section, in place of every one
   * there was. Returns the names it skipped: a name the rule refuses or a
   * value that is not a number.
   */
  replace(values: Readonly<Record<string, unknown>>): string[] {
    this.values.clear();
    const skipped: string[] = [];
    for (const [k, v] of Object.entries(values)) {
      if (isCounterName(k) && typeof v === 'number' && Number.isFinite(v)) this.values.set(k, v);
      else skipped.push(k);
    }
    return skipped;
  }
}
