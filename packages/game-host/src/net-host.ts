/**
 * The host's side of `ctx.net`: the sockets of the scripts' connections.
 *
 * The runtime holds no socket; it hands its requests (open, send, close) to
 * a `NetPort` at the end of each step and takes the events back as input.
 * `NetHost` is that port wherever the simulation runs: in the simulation
 * worker (the default), in the page (single-thread mode), in Node (tests).
 * It looks each endpoint id up in the addresses the place it runs gives it
 * (Play: the project's Play addresses; an export: its deploy file) and opens
 * the link through a transport:
 *
 * - the socket transport (`net-socket.ts`): binary WebSocket messages, the
 *   constructor of the thread it runs in;
 * - the recorded transport (`recordedTransport`): a replay's, with no
 *   socket — the recording's frames carry the events, so its links report
 *   nothing and only count what the replay sends;
 * - a mock transport (later): the same interface with no socket.
 *
 * Every failure is an event, never an exception: an id with no address, a
 * thread with no transport, a link refused or dropped, a received message
 * over the size limit, a send the link's buffer has no room for.
 */
import { NET_MESSAGE_MAX_BYTES, NET_REASON_MAX_LENGTH, NET_SEND_BUFFER_BYTES, type NetEventRecord, type NetPort, type NetRequest } from '@thirdlight/runtime';

/** What a link reports (each callback may come at any time between steps). */
export interface NetLinkEvents {
  open(): void;
  message(data: Uint8Array): void;
  close(code: number, reason: string): void;
  error(message: string): void;
}

/** One open link. `send` says whether the message went, or why not. */
export interface NetLink {
  send(data: Uint8Array): 'sent' | 'full' | 'closed';
  close(code?: number, reason?: string): void;
}

/** Opens links to addresses (one implementation per kind of link). */
export interface NetTransport {
  connect(url: string, events: NetLinkEvents): NetLink;
}

/** What a replay's recorded transport was asked to send. */
export interface RecordedTransportCounts {
  readonly links: number;
  readonly messages: number;
  readonly bytes: number;
}

/**
 * The transport of a replay: no socket and no event (a recording's frames
 * carry what arrived when it was made); sends are counted, never sent.
 */
export function recordedTransport(): NetTransport & { readonly counts: RecordedTransportCounts } {
  const counts = { links: 0, messages: 0, bytes: 0 };
  return {
    counts,
    connect(): NetLink {
      counts.links += 1;
      return {
        send(data: Uint8Array): 'sent' {
          counts.messages += 1;
          counts.bytes += data.byteLength;
          return 'sent';
        },
        close(): void {
          /* nothing to close: the recording carries the close */
        },
      };
    },
  };
}

/** The close code of an abnormal close (no close frame: refused, dropped). */
const CLOSE_ABNORMAL = 1006;
/** The close code for a message over the size limit. */
const CLOSE_TOO_BIG = 1009;
/** The close code the host uses when the play ends. */
const CLOSE_NORMAL = 1000;

const clip = (text: string): string => (text.length > NET_REASON_MAX_LENGTH ? text.slice(0, NET_REASON_MAX_LENGTH) : text);

/** The network port of one play (see the module comment). */
export class NetHost implements NetPort {
  readonly endpoints: readonly string[];
  private sink: ((event: NetEventRecord) => void) | null = null;
  private readonly links = new Map<number, NetLink>();
  private disposed = false;

  constructor(
    private readonly addresses: Readonly<Record<string, string>>,
    private readonly transport: NetTransport | null,
    private readonly clock: () => number = () => performance.now(),
  ) {
    this.endpoints = Object.freeze(Object.keys(addresses).sort());
  }

  now(): number {
    return this.clock();
  }

  bind(sink: (event: NetEventRecord) => void): void {
    this.sink = sink;
  }

  /** Connections whose link is open or opening. */
  get open(): number {
    return this.links.size;
  }

  request(r: NetRequest): void {
    if (this.disposed) return;
    if (r.op === 'open') this.connect(r.conn, r.endpoint);
    else if (r.op === 'send') {
      const link = this.links.get(r.conn);
      // A connection closed meanwhile: its close event is on its way, the send goes nowhere.
      if (link === undefined) return;
      if (link.send(r.data) === 'full') this.emit({ c: r.conn, k: 'error', reason: `overflow: more than ${NET_SEND_BUFFER_BYTES} bytes wait to be sent; the message was not sent` });
    } else this.links.get(r.conn)?.close(r.code, r.reason);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const link of this.links.values()) link.close(CLOSE_NORMAL, 'the game ended');
    this.links.clear();
    this.sink = null;
  }

  private emit(e: { c: number; k: NetEventRecord['k']; d?: Uint8Array; code?: number; reason?: string }): void {
    this.sink?.({ ...e, t: this.clock() });
  }

  private fail(conn: number, message: string): void {
    this.emit({ c: conn, k: 'error', reason: clip(message) });
    this.emit({ c: conn, k: 'close', code: CLOSE_ABNORMAL, reason: '' });
  }

  private connect(conn: number, endpoint: string): void {
    const url = this.addresses[endpoint];
    if (url === undefined) return this.fail(conn, `no address for the endpoint "${endpoint}" where the game runs`);
    if (this.transport === null) return this.fail(conn, 'this thread cannot open network connections');
    let closed = false;
    const events: NetLinkEvents = {
      open: () => this.emit({ c: conn, k: 'open' }),
      message: (data) => {
        if (closed) return;
        if (data.byteLength <= NET_MESSAGE_MAX_BYTES) return this.emit({ c: conn, k: 'message', d: data });
        this.emit({ c: conn, k: 'error', reason: `a message of ${data.byteLength} bytes is over the ${NET_MESSAGE_MAX_BYTES}-byte limit` });
        this.links.get(conn)?.close(CLOSE_TOO_BIG, 'message too big');
      },
      close: (code, reason) => {
        if (closed) return;
        closed = true;
        this.links.delete(conn);
        this.emit({ c: conn, k: 'close', code: Number.isInteger(code) && code >= 0 && code <= 4999 ? code : CLOSE_ABNORMAL, reason: clip(reason) });
      },
      error: (message) => {
        if (!closed) this.emit({ c: conn, k: 'error', reason: clip(message) });
      },
    };
    try {
      this.links.set(conn, this.transport.connect(url, events));
    } catch (e) {
      this.fail(conn, e instanceof Error ? e.message : String(e));
    }
  }
}
