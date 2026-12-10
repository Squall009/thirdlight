/**
 * A connection's estimate of its server's clock — `ctx.net.time`,
 * `ctx.net.serverTime`, `ctx.net.rtt`.
 *
 * The engine knows no protocol, so it sends no ping of its own: the game's
 * ping and pong feed it. A script stamps its ping with the local clock
 * (`ctx.net.time.now()`); when the pong arrives it hands the stamp it sent
 * and the server's time from the pong to `sample`, and the pong's arrival
 * time (the event's `time`) closes the round trip. Each sample gives a
 * round trip and an offset (the server's time at the middle of the trip
 * minus the local time there). A trip that waited long on one leg gives a
 * skewed offset, so the estimate is the mean offset of the quicker half of
 * the last samples (a long wait on either leg drops out, symmetric jitter
 * averages away), and the round trip their median.
 *
 * The local clock is the one network events are stamped with (the host's,
 * ms). A step reads it from its input frame (`ActionFrame.netTime`), and
 * every other number comes from a script reading recorded messages, so a
 * replay rebuilds the same estimate at the same steps.
 */

/**
 * Samples kept per endpoint (the window the estimate is taken over): at four
 * pings a second, 12 s. Fewer let 150 ms of jitter move the estimate past
 * 20 ms too often (a simulated link: 16 kept within 20 ms 89 % of the time, 32 kept 97 %, 48 kept 99.5 %).
 */
export const NET_CLOCK_SAMPLES = 48;

interface Sample {
  readonly rtt: number;
  readonly offset: number;
}

interface Estimate {
  readonly samples: Sample[];
  offset: number;
  rtt: number;
}

/** The per-endpoint clock estimates of one play. */
export class NetClocks {
  private readonly byEndpoint = new Map<string, Estimate>();

  /** Add one round trip: sent and received on the local clock, `server` the server's time in its answer (all ms). */
  add(endpoint: string, sent: number, received: number, server: number): void {
    let e = this.byEndpoint.get(endpoint);
    if (e === undefined) {
      e = { samples: [], offset: 0, rtt: 0 };
      this.byEndpoint.set(endpoint, e);
    }
    const rtt = received - sent;
    e.samples.push({ rtt, offset: server + rtt / 2 - received });
    if (e.samples.length > NET_CLOCK_SAMPLES) e.samples.shift();
    // The quickest trips (ties kept in arrival order: the same samples give the same estimate).
    const byRtt = e.samples.map((s, i) => ({ s, i })).sort((a, b) => a.s.rtt - b.s.rtt || a.i - b.i);
    const best = Math.max(1, Math.ceil(byRtt.length / 2));
    let sum = 0;
    for (let i = 0; i < best; i += 1) sum += byRtt[i]!.s.offset;
    e.offset = sum / best;
    const mid = byRtt.length >> 1;
    e.rtt = byRtt.length % 2 === 1 ? byRtt[mid]!.s.rtt : (byRtt[mid - 1]!.s.rtt + byRtt[mid]!.s.rtt) / 2;
  }

  /** The server's time at local time `now` (ms), or null before the endpoint's first sample. */
  serverTime(endpoint: string, now: number): number | null {
    const e = this.byEndpoint.get(endpoint);
    return e === undefined ? null : now + e.offset;
  }

  /** The smoothed round trip (ms), or null before the endpoint's first sample. */
  rtt(endpoint: string): number | null {
    return this.byEndpoint.get(endpoint)?.rtt ?? null;
  }

  /** The estimates as digest text ('' before any sample). */
  digestText(): string {
    let s = '';
    for (const [k, e] of this.byEndpoint) s += `|${k}:${e.offset}:${e.rtt}:${e.samples.length}`;
    return s;
  }
}
