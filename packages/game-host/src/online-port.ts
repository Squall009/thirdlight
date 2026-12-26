/**
 * The sockets of a machine that joins servers (`SessionPort`): the address a
 * player gave is tried in every way it can be meant (`serverAddresses`), and
 * the first one that answers is the connection. The next way is tried as soon
 * as one fails, or when it takes long: a server that has no certificate may
 * leave a secure connection unanswered for many seconds.
 */
import { NET_MESSAGE_MAX_BYTES, nobodyAnswers, SESSION_CONNECT_MS, SESSION_NOT_TRIED, type NetEventRecord, type SessionPort } from '@thirdlight/runtime';

import type { NetLink, NetTransport } from './net-host';
import { threadLinkClock, type LinkClock } from './net-link';
import { serverAddresses, type ServerAddressOptions } from './online-address';

/** How long one way is tried before the next one starts beside it (ms). */
const NEXT_WAY_MS = 1500;
const CLOSE_LOST = 1006;

export class JoinPort implements SessionPort {
  private sink: (event: NetEventRecord) => void = () => undefined;
  /** The connections of the game: every link one is tried with, and the one that answered. */
  private readonly lines = new Map<number, { readonly links: Set<NetLink>; link: NetLink | null }>();

  constructor(private readonly transport: NetTransport | null, private readonly at: ServerAddressOptions, private readonly clock: LinkClock = threadLinkClock) {}

  bind(sink: (event: NetEventRecord) => void): void {
    this.sink = sink;
  }

  now(): number {
    return this.clock.now();
  }

  open(conn: number, address: string): void {
    const to = serverAddresses(address, this.at);
    if (this.transport === null || !to.ok) return this.ended(conn, SESSION_NOT_TRIED, to.ok ? 'This game can open no connections here.' : to.message);
    const line = { links: new Set<NetLink>(), link: null as NetLink | null };
    this.lines.set(conn, line);
    const ways = [...to.urls];
    const next = (): void => {
      const url = ways.shift();
      if (url === undefined || line.link !== null || this.lines.get(conn) !== line) return;
      this.dial(conn, line, url, () => (ways.length > 0 ? next() : line.links.size === 0 && this.over(conn)));
      if (ways.length > 0) this.clock.after(NEXT_WAY_MS, next);
    };
    next();
  }

  /** Try one address (`failed`: it is none, while no other one answered). */
  private dial(conn: number, line: { readonly links: Set<NetLink>; link: NetLink | null }, url: string, failed: () => void): void {
    const mine = (): boolean => link !== null && line.link === link && this.lines.get(conn) === line;
    let link: NetLink | null = null;
    try {
      link = this.transport!.connect(url, {
        open: () => {
          if (link === null || line.link !== null || this.lines.get(conn) !== line) return link?.close();
          line.link = link;
          for (const other of line.links) if (other !== link) other.close();
          this.sink({ c: conn, k: 'open', t: this.now() });
        },
        message: (d) => {
          if (!mine()) return;
          if (d.byteLength <= NET_MESSAGE_MAX_BYTES) this.sink({ c: conn, k: 'message', d, t: this.now() });
          else this.lose(conn);
        },
        close: (_code, reason) => {
          if (mine()) return this.over(conn, reason);
          if (link !== null) line.links.delete(link);
          if (line.link === null && this.lines.get(conn) === line) failed();
        },
        // The close that follows says it.
        error: () => undefined,
      });
      line.links.add(link);
    } catch {
      failed();
    }
  }

  send(conn: number, bytes: Uint8Array): void {
    // A message that has no room is missing for good: the connection starts again from the beginning.
    if (this.lines.get(conn)?.link?.send(bytes) === 'full') this.lose(conn);
  }

  close(conn: number, code?: number, reason?: string): void {
    const line = this.lines.get(conn);
    if (line === undefined) return;
    this.lines.delete(conn);
    for (const link of line.links) link.close(code, reason);
  }

  buffered(conn: number): number {
    return this.lines.get(conn)?.link?.buffered() ?? 0;
  }

  dispose(): void {
    for (const conn of [...this.lines.keys()]) this.close(conn, 1000, 'left');
  }

  /** The connection is of no more use. */
  private lose(conn: number): void {
    this.close(conn);
    this.ended(conn, CLOSE_LOST, '');
  }

  private over(conn: number, reason = ''): void {
    this.lines.delete(conn);
    this.ended(conn, CLOSE_LOST, reason);
  }

  private ended(conn: number, code: number, reason: string): void {
    this.sink({ c: conn, k: 'close', code, reason, t: this.now() });
  }
}

/** Asking whether a server is at an address. */
export interface Knock {
  /** Null: one answers there; else why none does, for the player. */
  readonly answer: Promise<string | null>;
  /** Nobody waits for the answer any more. */
  stop(): void;
}

/**
 * Whether a server answers at an address, without joining it: joining takes
 * steps of the game, and one that is paused should not go on just to find out
 * that nobody is there.
 */
export function knock(transport: NetTransport | null, address: string, at: ServerAddressOptions, clock: LinkClock = threadLinkClock): Knock {
  const port = new JoinPort(transport, at, clock);
  const answer = new Promise<string | null>((resolve) => {
    const is = (why: string | null): void => {
      port.dispose();
      resolve(why);
    };
    port.bind((e) => is(e.k === 'open' ? null : e.code === SESSION_NOT_TRIED ? (e.reason ?? '') : nobodyAnswers(e.reason)));
    port.open(1, address);
    clock.after(SESSION_CONNECT_MS, () => is(nobodyAnswers()));
  });
  return { answer, stop: () => port.dispose() };
}
