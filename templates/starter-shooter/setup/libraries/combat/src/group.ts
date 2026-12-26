/**
 * Those who belong together: who is still up, and whose turn it is, so that
 * not all of them do the same at once (two fire while the others hide, one
 * goes round the side). Nobody hands the turns out: everyone hears the same
 * words in the same order, so each keeps the same lists.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

import { TELL } from './words';

export class Group {
  /** Everyone of the group who is up, and those who went down since the last step. */
  readonly up = new Set<string>();
  fell = 0;
  /** What is asked for, and by whom, the first first. */
  private readonly asked = new Map<string, string[]>();

  constructor(readonly name: string) {}

  /** Says that this object is one of them. */
  join(ctx: BehaviorContext): void {
    ctx.messages.send(TELL.there, this.name);
  }

  /** Hears what they said since the last step. */
  hear(ctx: BehaviorContext): void {
    this.fell = 0;
    for (const m of ctx.messages.received(TELL.there)) if (m.value === this.name) this.up.add(m.from);
    for (const m of ctx.messages.received(TELL.turn)) {
      const [what, group] = String(m.value).split(' ');
      if (group !== this.name) continue;
      const list = this.list(what.slice(1));
      const at = list.indexOf(m.from);
      if (what.startsWith('+') && at < 0) list.push(m.from);
      if (what.startsWith('-') && at >= 0) list.splice(at, 1);
    }
    for (const m of ctx.messages.received(TELL.down)) {
      if (!this.up.delete(m.from)) continue;
      this.fell += 1;
      for (const list of this.asked.values()) if (list.includes(m.from)) list.splice(list.indexOf(m.from), 1);
    }
  }

  private list(what: string): string[] {
    if (!this.asked.has(what)) this.asked.set(what, []);
    return this.asked.get(what);
  }

  /** Asks for a turn at something, or (`false`) gives it back. */
  ask(ctx: BehaviorContext, what: string, wants = true): void {
    if (this.list(what).includes(ctx.entityId) !== wants) ctx.messages.send(TELL.turn, `${wants ? '+' : '-'}${what} ${this.name}`);
  }

  /** Whether this object may do it now, when `most` may at once. */
  turn(ctx: BehaviorContext, what: string, most: number): boolean {
    const at = this.list(what).indexOf(ctx.entityId);
    return at >= 0 && at < most;
  }

  /** How many are at something or wait for it. */
  many(what: string): number {
    return this.list(what).length;
  }
}
