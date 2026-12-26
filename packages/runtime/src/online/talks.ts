/**
 * Conversations as a server knows them. A conversation is held where it is
 * read, at a player's machine; the server only hears what comes of it, so a
 * script there starts one and goes by its events as in a game of one player.
 *
 * One that a server's object starts is everybody's: each machine holds it for
 * itself. What happens in it counts once, when the first machine comes to it,
 * and it is over when the last one is through.
 */
import { isPlainObject } from '@thirdlight/shared';

import type { BehaviorDialogueEvent } from '../types-behavior-world';

const KINDS: ReadonlySet<unknown> = new Set<BehaviorDialogueEvent['kind']>(['start', 'lineStart', 'lineEnd', 'choice', 'chosen', 'signal', 'end']);
/** The longest text an event carries (a line as shown). */
const TEXT_MAX = 4096;
/** A machine that did not begin a conversation in this time does not hold it: its player is in another one (seconds of game time). */
const BEGIN_S = 5;

/** An event as it is told, whose conversation the server has to find. */
type TalkEvent = Omit<BehaviorDialogueEvent, 'player' | 'conversation'>;

interface Talk {
  readonly dialogueId: string;
  readonly since: number;
  /** The machines that hold it, or are about to: whether they began. */
  readonly at: Map<number, boolean>;
  /** How often each thing happened in it, here (`''`) and at each machine. */
  readonly times: Map<string, number>;
}

export class OnlineTalks {
  private readonly talks = new Map<number, Talk>();
  private now = 0;

  constructor(
    /** The next conversation's number. */
    private readonly next: () => number,
    /** The machines a script's conversation is held at now. */
    private readonly audience: () => ReadonlySet<number>,
  ) {}

  clear(): void {
    this.talks.clear();
    this.now = 0;
  }

  /** A script of the server's starts one: its number (0: nobody is there to hold it). */
  start(dialogueId: string): number {
    return this.open(dialogueId, [...this.audience()].map((m) => [m, false]));
  }

  private open(dialogueId: string, at: readonly (readonly [number, boolean])[]): number {
    if (at.length === 0) return 0;
    const serial = this.next();
    this.talks.set(serial, { dialogueId, since: this.now, at: new Map(at), times: new Map() });
    return serial;
  }

  running(conversation?: number): boolean {
    return conversation === undefined ? this.talks.size > 0 : this.talks.has(conversation);
  }

  /** The events of a step the server's scripts see: `heard` is what the machines told, with the player each is from. */
  step(dt: number, heard: readonly { readonly machine: number; readonly player: number; readonly event: TalkEvent }[]): BehaviorDialogueEvent[] {
    this.now += dt;
    const out: BehaviorDialogueEvent[] = [];
    for (const h of heard) {
      const e = this.heard(h.event, h.machine, h.player);
      if (e !== null) out.push(e);
    }
    for (const [serial, t] of this.talks) {
      if (this.now - t.since > BEGIN_S) for (const [m, began] of t.at) if (!began) t.at.delete(m);
      if (t.at.size === 0) out.push(this.over(serial, t, 0));
    }
    return out;
  }

  private heard(e: TalkEvent, machine: number, player: number): BehaviorDialogueEvent | null {
    let serial = this.of(machine, e);
    if (serial === null) {
      if (e.kind !== 'start') return null;
      // Its own script began it, the server's did not.
      serial = this.open(e.dialogueId, [[machine, true]]);
    }
    const t = this.talks.get(serial)!;
    if (e.kind === 'start') t.at.set(machine, true);
    if (e.kind === 'end') {
      t.at.delete(machine);
      return t.at.size === 0 ? this.over(serial, t, player, e.name) : null;
    }
    // The first machine to come to it is the one that counts.
    const what = [e.kind, e.nodeId, e.name, e.value, e.index].join('/');
    const count = (key: string): number => {
      const n = (t.times.get(key) ?? 0) + 1;
      t.times.set(key, n);
      return n;
    };
    if (count(`${machine}:${what}`) <= (t.times.get(what) ?? 0)) return null;
    count(what);
    return { ...e, conversation: serial, player };
  }

  /** The conversation a machine's event is of. */
  private of(machine: number, e: TalkEvent): number | null {
    for (const [serial, t] of this.talks) {
      const began = t.at.get(machine);
      if (began === undefined) continue;
      if (e.kind === 'start' ? !began && t.dialogueId === e.dialogueId : began) return serial;
    }
    return null;
  }

  private over(serial: number, t: Talk, player: number, why = 'stopped'): BehaviorDialogueEvent {
    this.talks.delete(serial);
    return { kind: 'end', conversation: serial, dialogueId: t.dialogueId, nodeId: '', speaker: '', text: '', name: why, value: '', index: -1, player };
  }

  /** A player's machine is gone, with the conversation it was in. */
  left(machine: number): void {
    for (const t of this.talks.values()) t.at.delete(machine);
  }
}

/** An event another machine told (null: nonsense). */
export function readTalkEvent(v: unknown): TalkEvent | null {
  if (!isPlainObject(v) || !KINDS.has(v['kind'])) return null;
  const text = (k: string): string => (typeof v[k] === 'string' ? (v[k] as string).slice(0, TEXT_MAX) : '');
  const index = v['index'];
  return { kind: v['kind'] as BehaviorDialogueEvent['kind'], dialogueId: text('dialogueId'), nodeId: text('nodeId'), speaker: text('speaker'), text: text('text'), name: text('name'), value: text('value'), index: Number.isInteger(index) ? (index as number) : -1 };
}
