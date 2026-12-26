/**
 * What waits for the frame of a step: what the connections of an online game
 * brought, and what the host asked for. All of it rides on a frame, so a
 * recording holds it; a password stays beside it and is in no frame.
 */
import { takeNetEvents, type NetEventRecord } from '../net';
import { MAX_FRAME_ONLINE_ENTRIES, validateOnlineEntry, type OnlineEntry } from './entries';

/** Whether this machine goes into another one's game by it. */
const joins = (e: OnlineEntry): boolean => e.op === 'join' || (e.op === 'hosted' && e.address !== undefined);

export class OnlineInbox {
  private events: NetEventRecord[] = [];
  private entries: { readonly entry: OnlineEntry; readonly password: string }[] = [];
  /** Those of the joins the step's frame has, in order. */
  private readonly passwords: string[] = [];

  /** `recorded`: the input is a recording's, which says itself what was asked. */
  constructor(private readonly recorded: boolean) {}

  /** Whether anything waits for a frame. */
  get waiting(): boolean {
    return this.events.length > 0 || this.entries.length > 0;
  }

  get waitingEvents(): number {
    return this.events.length;
  }

  get waitingEntries(): number {
    return this.entries.length;
  }

  /** A join waits for a frame. */
  get joins(): boolean {
    return this.entries.some((w) => joins(w.entry));
  }

  takeEvents(room: number): NetEventRecord[] {
    return takeNetEvents(this.events, room);
  }

  takeEntries(room: number): OnlineEntry[] {
    const taken = this.entries.splice(0, room);
    for (const w of taken) if (joins(w.entry)) this.passwords.push(w.password);
    return taken.map((w) => w.entry);
  }

  /** A connection reports something. */
  heard(event: NetEventRecord): void {
    this.events.push(event);
  }

  /** The host asks for something (why it cannot be; null: it waits for a frame). */
  ask(raw: unknown, password = ''): string | null {
    if (this.recorded) return null;
    const checked = validateOnlineEntry(raw);
    if (!checked.ok) return checked.message;
    const { op } = checked.entry;
    // How its server is and which games there are is said whole each time: while the game stands still, only the last of it waits.
    if (op === 'hosted' || op === 'games') this.entries = this.entries.filter((w) => w.entry.op !== op);
    if (this.entries.length >= MAX_FRAME_ONLINE_ENTRIES) return 'too much was asked for at once';
    this.entries.push({ entry: checked.entry, password });
    return null;
  }

  /** The password of the join that takes effect now (a recording never had it). */
  password(): string {
    return this.passwords.shift() ?? '';
  }
}
