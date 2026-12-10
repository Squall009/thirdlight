/**
 * A connection's counters as tools and scripts read them (`ctx.stats.net`,
 * the `net` section of a game observation): its state, the round trip,
 * messages and bytes each way (in all and over the last second) and the
 * events still waiting for a step.
 *
 * They count what the simulation saw: a message in when a step delivered
 * it, a message out when a step sent it (a secret one by its length). The
 * second is one of game time (the fixed steps), so the counts are the same
 * in a replay, and a burst the step budget spread over steps shows as it
 * reached the scripts.
 */
import type { NetConnectionState } from './net';

/** One connection's counters (the endpoint's latest connection). */
export interface NetLinkStats {
  /** The endpoint id. */
  readonly endpoint: string;
  /** 'connecting', 'open', 'closing' or 'closed'. */
  readonly state: NetConnectionState;
  /** The smoothed round trip (ms) of the game's ping samples (`ctx.net.time.sample`), or null before the first. */
  readonly rttMs: number | null;
  /** Messages and bytes received since the connection opened. */
  readonly messagesIn: number;
  readonly bytesIn: number;
  /** Messages and bytes sent since the connection opened. */
  readonly messagesOut: number;
  readonly bytesOut: number;
  /** Messages and bytes each way over the last whole second of game time. */
  readonly messagesInPerSecond: number;
  readonly bytesInPerSecond: number;
  readonly messagesOutPerSecond: number;
  readonly bytesOutPerSecond: number;
  /** Events that arrived and wait for a step (the step budget's queue). */
  readonly queued: number;
}

/** The running counts of one connection. */
export class NetCounters {
  messagesIn = 0;
  bytesIn = 0;
  messagesOut = 0;
  bytesOut = 0;
  /** This second's counts so far, and the last whole second's. */
  private now = [0, 0, 0, 0];
  private last: readonly number[] = [0, 0, 0, 0];

  received(bytes: number): void {
    this.messagesIn += 1;
    this.bytesIn += bytes;
    this.now[0]! += 1;
    this.now[1]! += bytes;
  }

  sent(bytes: number): void {
    this.messagesOut += 1;
    this.bytesOut += bytes;
    this.now[2]! += 1;
    this.now[3]! += bytes;
  }

  /** A second of game time ended. */
  rotate(): void {
    this.last = this.now;
    this.now = [0, 0, 0, 0];
  }

  stats(endpoint: string, state: NetConnectionState, rttMs: number | null, queued: number): NetLinkStats {
    const [mi, bi, mo, bo] = this.last;
    return Object.freeze({
      endpoint,
      state,
      rttMs,
      messagesIn: this.messagesIn,
      bytesIn: this.bytesIn,
      messagesOut: this.messagesOut,
      bytesOut: this.bytesOut,
      messagesInPerSecond: mi!,
      bytesInPerSecond: bi!,
      messagesOutPerSecond: mo!,
      bytesOutPerSecond: bo!,
      queued,
    });
  }
}
