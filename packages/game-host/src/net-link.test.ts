/**
 * The link conditioner on a driven clock over a stand-in link: the same seed
 * gives the same order and the same delays twice (another seed other
 * delays), messages keep their order each way, each arrives no sooner than
 * its delay and no later than its delay, jitter and the bandwidth's wait
 * allow, and a forced disconnect closes the link as a lost connection and
 * loses what was on the way.
 */
import { describe, expect, it } from 'vitest';

import { mulberry32 } from '@thirdlight/shared';

import type { NetLinkEvents, NetTransport } from './net-host';
import { conditionedTransport, linkTransport, type LinkClock } from './net-link';

type Arrival = readonly [dir: 'in' | 'out', id: number, at: number];

/** A clock whose timers run when the test advances it. */
function drivenClock(): LinkClock & { run(until: number): void } {
  let now = 0;
  let seq = 0;
  const timers: { at: number; seq: number; fn: () => void }[] = [];
  return {
    now: () => now,
    after: (ms, fn) => void timers.push({ at: now + Math.max(0, ms), seq: seq++, fn }),
    run(until) {
      for (;;) {
        timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
        const t = timers[0];
        if (t === undefined || t.at > until) break;
        timers.shift();
        now = t.at;
        t.fn();
      }
      now = until;
    },
  };
}

/**
 * 300 messages each way (sizes 16 B to 4 KiB), handed over at steady times;
 * returns when each arrived and what closed.
 */
function traffic(seed: number, extra: { disconnectAfterS?: number } = {}) {
  const clock = drivenClock();
  const arrivals: Arrival[] = [];
  const handed = new Map<string, number>();
  const sizes = new Map<number, number>();
  const closes: [number, string][] = [];
  let innerClosed = 0;
  let serverEvents: NetLinkEvents | null = null;
  const inner: NetTransport = {
    connect(_url, events) {
      serverEvents = events;
      return {
        send: (d) => (arrivals.push(['out', d[0]! | (d[1]! << 8), clock.now()]), 'sent'),
        buffered: () => 0,
        close: () => void (innerClosed += 1),
      };
    },
  };
  const conditions = { delayMs: 40, jitterMs: 60, bandwidthBytesPerSecond: 256 * 1024, seed, ...extra };
  const t = conditionedTransport(inner, conditions, clock);
  let opened = false;
  const link = t.connect('wss://x', {
    open: () => void (opened = true),
    message: (d) => arrivals.push(['in', d[0]! | (d[1]! << 8), clock.now()]),
    close: (code, reason) => void closes.push([code, reason]),
    error: () => undefined,
  });
  serverEvents!.open();
  const size = mulberry32(99);
  const sent: ('sent' | 'full' | 'closed')[] = [];
  for (let i = 0; i < 300; i++) {
    clock.run(i * 5);
    const n = 16 + Math.floor(size() * 4080);
    sizes.set(i, n);
    const msg = new Uint8Array(n);
    msg[0] = i & 255;
    msg[1] = i >> 8;
    handed.set(`out:${i}`, clock.now());
    sent.push(link.send(msg));
    handed.set(`in:${i}`, clock.now());
    serverEvents!.message(msg.slice());
  }
  clock.run(60_000);
  return { arrivals, handed, sizes, closes, innerClosed, opened, sent, conditions };
}

describe('the link conditioner', () => {
  it('delays each way by the seed: the same order and times twice, others with another seed', () => {
    const a = traffic(7);
    const b = traffic(7);
    const c = traffic(8);
    expect(a.opened).toBe(true);
    expect(a.arrivals).toHaveLength(600);
    expect(b.arrivals).toEqual(a.arrivals);
    expect(c.arrivals).not.toEqual(a.arrivals);
    expect(c.arrivals).toHaveLength(600);
  });

  it('keeps order each way, never early, and no later than delay, jitter and the bandwidth wait allow', () => {
    const { arrivals, handed, sizes, conditions } = traffic(3);
    for (const dir of ['in', 'out'] as const) {
      const seen = arrivals.filter((x) => x[0] === dir);
      expect(seen.map((x) => x[1])).toEqual(Array.from({ length: 300 }, (_, i) => i));
      let bytes = 0;
      for (const [, id, at] of seen) {
        bytes += sizes.get(id)!;
        const from = handed.get(`${dir}:${id}`)!;
        expect(at - from).toBeGreaterThanOrEqual(conditions.delayMs);
        // Everything handed over so far had to pass the bandwidth before this one could leave.
        const wire = (bytes * 1000) / conditions.bandwidthBytesPerSecond;
        expect(at).toBeLessThanOrEqual(from + wire + conditions.delayMs + conditions.jitterMs + 1e-6);
      }
      // The bandwidth: the last of ~600 KiB arrives no sooner than its wire time.
      expect(seen.at(-1)![2]).toBeGreaterThanOrEqual((bytes * 1000) / conditions.bandwidthBytesPerSecond);
    }
  });

  it('drops the link after its time: a lost connection (1006), the rest lost, later sends refused', () => {
    const { arrivals, closes, innerClosed, sent } = traffic(5, { disconnectAfterS: 0.5 });
    expect(closes).toEqual([[1006, 'the link conditioner dropped the connection']]);
    expect(innerClosed).toBe(1);
    // Nothing arrives after the drop (half a second after the open arrived, 40-100 ms in).
    for (const [, , at] of arrivals) expect(at).toBeLessThanOrEqual(600);
    expect(arrivals.length).toBeLessThan(600);
    expect(sent.at(-1)).toBe('closed');
    expect(sent.filter((s) => s === 'closed').length).toBeGreaterThan(150);
  });

  it('leaves a transport alone when the conditions change nothing', () => {
    const inner: NetTransport = { connect: () => ({ send: () => 'sent', buffered: () => 0, close: () => undefined }) };
    expect(linkTransport(inner, undefined)).toBe(inner);
    expect(linkTransport(inner, { seed: 4 })).toBe(inner);
    expect(linkTransport(inner, { delayMs: 1 })).not.toBe(inner);
    expect(linkTransport(null, { delayMs: 1 })).toBeNull();
  });
});
