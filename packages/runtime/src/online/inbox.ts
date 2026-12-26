/**
 * What waits for the frame of a step: what the connections of an online game
 * brought, and what the host asked for. All of it rides on a frame, so a
 * recording holds it; a password stays beside it and is in no frame.
 */
import { takeNetEvents, type NetEventRecord } from '../net';
import { MAX_FRAME_ONLINE_ENTRIES, validateOnlineEntry, type OnlineEntry } from './entries';

export class OnlineInbox {
  private events: NetEventRecord[] = [];
  private entries: OnlineEntry[] = [];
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

  takeEvents(room: number): NetEventRecord[] {
    return takeNetEvents(this.events, room);
  }

  takeEntries(room: number): OnlineEntry[] {
    return this.entries.splice(0, room);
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
    if (this.entries.length >= MAX_FRAME_ONLINE_ENTRIES) return 'too much was asked for at once';
    this.entries.push(checked.entry);
    // Every entry that joins takes one out again.
    if (checked.entry.op === 'join' || (checked.entry.op === 'hosted' && checked.entry.address !== undefined)) this.passwords.push(password);
    return null;
  }

  /** The password of the join that takes effect now (a recording never had it). */
  password(): string {
    return this.passwords.shift() ?? '';
  }
}
