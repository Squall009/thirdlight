/**
 * The link conditioner: a transport that wraps another and makes its links
 * worse on purpose — a delay each way, seeded jitter on it, a bandwidth
 * limit each way and a forced disconnect (`NetLinkConditions`, a Play and
 * playtest setting). It wraps any transport (the socket, a mock), so a game
 * is tried on a bad link without a bad network.
 *
 * Messages keep their order each way, as on a WebSocket: a message leaves
 * when the link has sent the ones before it (the bandwidth), and arrives its
 * delay plus a random share of the jitter later, never before the message
 * ahead of it. The randomness is one seeded stream per link, drawn in the
 * order messages are handed over, so the same traffic gets the same delays
 * again. A forced disconnect closes the link as a lost connection does
 * (1006), and what was still on the way is lost with it.
 */
import { NET_LINK_DEFAULT_SEED, NET_SEND_BUFFER_BYTES, type NetLinkConditions } from '@thirdlight/runtime';
import { mulberry32 } from '@thirdlight/shared';

import type { NetLink, NetLinkEvents, NetTransport } from './net-host';

/** One-shot timers and a clock (ms), injected by tests to drive the link by hand. */
export interface LinkClock {
  now(): number;
  after(ms: number, fn: () => void): void;
}

/** This thread's timers and clock. */
export const threadLinkClock: LinkClock = Object.freeze({
  now: () => performance.now(),
  after: (ms: number, fn: () => void): void => void setTimeout(fn, Math.max(0, ms)),
});

/** The close code of a link that dropped (no close frame). */
const CLOSE_LOST = 1006;

/** Whether the conditions change anything (an empty set leaves the transport as it is). */
export function conditionsChangeLink(c: NetLinkConditions | undefined): c is NetLinkConditions {
  return c !== undefined && ((c.delayMs ?? 0) > 0 || (c.jitterMs ?? 0) > 0 || c.bandwidthBytesPerSecond !== undefined || c.disconnectAfterS !== undefined);
}

/** `inner`, made worse by `conditions` when they change anything (null: this thread has no transport). */
export function linkTransport(inner: NetTransport | null, conditions: NetLinkConditions | undefined, clock?: LinkClock): NetTransport | null {
  return inner !== null && conditionsChangeLink(conditions) ? conditionedTransport(inner, conditions, clock) : inner;
}

/**
 * One direction of a link: when it is free to send again, when its last
 * message arrives, and what is on the way. Arrivals never go backwards, so
 * the queue is in arrival order; one timer at a time hands over everything
 * due (separate timers of different lengths may fire out of order).
 */
class Lane {
  private busyUntil = 0;
  private lastArrival = 0;
  private readonly queue: { at: number; fn: () => void }[] = [];
  private timer = false;

  constructor(
    private readonly c: NetLinkConditions,
    private readonly rand: () => number,
    private readonly clock: LinkClock,
  ) {}

  /** Hand `fn` over when a message of `bytes` handed over now arrives. */
  carry(bytes: number, fn: () => void): void {
    const now = this.clock.now();
    const bw = this.c.bandwidthBytesPerSecond;
    const sentAt = bw === undefined ? now : (this.busyUntil = Math.max(now, this.busyUntil) + (bytes * 1000) / bw);
    const jitter = (this.c.jitterMs ?? 0) > 0 ? this.rand() * this.c.jitterMs! : 0;
    this.lastArrival = Math.max(this.lastArrival, sentAt + (this.c.delayMs ?? 0) + jitter);
    this.queue.push({ at: this.lastArrival, fn });
    this.arm();
  }

  /** Forget what is on the way (the link dropped). */
  clear(): void {
    this.queue.length = 0;
  }

  private arm(): void {
    if (this.timer || this.queue.length === 0) return;
    this.timer = true;
    this.clock.after(this.queue[0]!.at - this.clock.now(), this.due);
  }

  private readonly due = (): void => {
    this.timer = false;
    // A timer may fire a fraction of a millisecond early: what is due within one is handed over now.
    const now = this.clock.now() + 1;
    while (this.queue.length > 0 && this.queue[0]!.at <= now) this.queue.shift()!.fn();
    this.arm();
  };
}

/** `inner` with its links made worse by `conditions` (see the module comment). */
export function conditionedTransport(inner: NetTransport, conditions: NetLinkConditions, clock: LinkClock = threadLinkClock): NetTransport {
  let links = 0;
  return {
    connect(url: string, events: NetLinkEvents): NetLink {
      // One stream per link, in the order links open: the same plays draw the same numbers.
      const rand = mulberry32((conditions.seed ?? NET_LINK_DEFAULT_SEED) + links++);
      const out = new Lane(conditions, rand, clock);
      const back = new Lane(conditions, rand, clock);
      let dropped = false;
      let closedByUs = false;
      /** Bytes handed over and not yet on the inner link (the bounded send buffer). */
      let waiting = 0;
      const arrive = (bytes: number, fn: () => void): void => back.carry(bytes, () => {
        if (!dropped) fn();
      });
      const link = inner.connect(url, {
        open: () => {
          arrive(0, () => {
            events.open();
            const after = conditions.disconnectAfterS;
            if (after !== undefined) clock.after(after * 1000, drop);
          });
        },
        message: (data) => arrive(data.byteLength, () => events.message(data)),
        close: (code, reason) => arrive(0, () => ((dropped = true), events.close(code, reason))),
        error: (message) => arrive(0, () => events.error(message)),
      });
      const drop = (): void => {
        if (dropped) return;
        dropped = true;
        out.clear();
        back.clear();
        link.close();
        events.close(CLOSE_LOST, 'the link conditioner dropped the connection');
      };
      return {
        send(data: Uint8Array): 'sent' | 'full' | 'closed' {
          if (dropped || closedByUs) return 'closed';
          if (waiting + data.byteLength > NET_SEND_BUFFER_BYTES) return 'full';
          waiting += data.byteLength;
          out.carry(data.byteLength, () => {
            waiting -= data.byteLength;
            if (!dropped) link.send(data);
          });
          return 'sent';
        },
        buffered: () => waiting + link.buffered(),
        close(code?: number, reason?: string): void {
          if (dropped || closedByUs) return;
          closedByUs = true;
          // The close goes after what was sent before it.
          out.carry(0, () => {
            if (!dropped) link.close(code, reason);
          });
        },
      };
    },
  };
}
