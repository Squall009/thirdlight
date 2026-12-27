/**
 * Those who belong together: who is still up, and whose turn it is, so that
 * not all of them do the same at once (two fire while the others hide, one
 * goes round the side). Nobody hands the turns out: everyone hears the same
 * words in the same order, so each keeps the same lists.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

import { TELL } from './words';

/** Every so many steps it looks who is no longer there: taken out of the game, or gone with their part of the level. */
const LOOKS = 30;

export class Group {
  /** Everyone of the group who is up. */
  readonly up = new Set<string>();
  /** How many went down since the last step. */
  fell = 0;
  /** What is asked for, and by whom, the first first. */
  private readonly asked = new Map<string, string[]>();
  /** The step in which this object said it is one of them. */
  private since = 0;

  constructor(readonly name: string) {}

  /** Says that this object is one of them, from now on or again. */
  join(ctx: BehaviorContext): void {
    this.up.add(ctx.entityId);
    this.since = ctx.stepIndex;
    ctx.messages.send(TELL.there, this.name);
  }

  /** Says that this object is down. */
  leave(ctx: BehaviorContext): void {
    ctx.messages.send(TELL.down, this.name);
  }

  /** Hears what they said since the last step. True for the one that was the last to go down: nobody of them is up any more. */
  hear(ctx: BehaviorContext): boolean {
    const me = ctx.entityId;
    let last = '';
    this.fell = 0;
    for (const m of ctx.messages.received(TELL.there)) {
      if (m.value !== this.name || this.up.has(m.from)) continue;
      this.up.add(m.from);
      // Whoever comes later does not know who is there already.
      if (this.up.has(me) && this.since < ctx.stepIndex - 1) ctx.messages.send(TELL.there, this.name, m.from);
    }
    for (const m of ctx.messages.received(TELL.turn)) {
      const said = String(m.value);
      const at = said.indexOf(' ');
      if (said.slice(at + 1) !== this.name) continue;
      const list = this.list(said.slice(1, at));
      const place = list.indexOf(m.from);
      if (said.startsWith('+') && place < 0) list.push(m.from);
      if (said.startsWith('-') && place >= 0) list.splice(place, 1);
    }
    for (const m of ctx.messages.received(TELL.down)) {
      if (m.value !== this.name || !this.up.has(m.from)) continue;
      this.fell += 1;
      this.drop(m.from);
      last = m.from;
    }
    if (ctx.stepIndex % LOOKS === 0) for (const id of [...this.up]) if (id !== me && ctx.entity(id)?.get('object')?.active !== true) this.drop(id);
    return last === me && this.up.size === 0;
  }

  private drop(id: string): void {
    this.up.delete(id);
    for (const list of this.asked.values()) if (list.includes(id)) list.splice(list.indexOf(id), 1);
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
