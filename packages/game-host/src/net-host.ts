/**
 * The host's side of `ctx.net`: the sockets of the scripts' connections.
 *
 * The runtime holds no socket; it hands its requests (open, send, close) to
 * a `NetPort` at the end of each step and takes the events back as input.
 * `NetHost` is that port wherever the simulation runs: in the simulation
 * worker (the default), in the page (single-thread mode), in Node (tests).
 * It looks each endpoint id up in the addresses the place it runs gives it
 * (Play: the project's Play addresses; an export: its deploy file), or, for
 * an endpoint whose address the player chooses, takes the address the open
 * carries once the project model's address rules accept it (the last check
 * before a socket: the runtime passes the script's string through). It
 * opens the link through a transport:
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
import { netPlayerUrlProblem } from '@thirdlight/project-model';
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
  /** Bytes that wait to leave. */
  buffered(): number;
  close(code?: number, reason?: string): void;
}

/** Opens links to addresses (one implementation per kind of link). */
export interface NetTransport {
  connect(url: string, events: NetLinkEvents): NetLink;
  /** A replay's transport: the recording's frames carry every event, a refusal included, so the host adds none. */
  readonly recorded?: true;
}

/** Where a play's endpoints lead (see `NetHost`). */
export interface NetHostConfig {
  /** The addresses by endpoint id (a player-chosen endpoint's default, when it has one). */
  readonly addresses: Readonly<Record<string, string>>;
  /** The endpoint ids whose address the player chooses. */
  readonly player?: readonly string[];
  /** Play (a typed `ws://` may lead to localhost or 127.0.0.1); absent or false: an export (`wss://` only). */
  readonly inPlay?: boolean;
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
    recorded: true,
    connect(): NetLink {
      counts.links += 1;
      return {
        send(data: Uint8Array): 'sent' {
          counts.messages += 1;
          counts.bytes += data.byteLength;
          return 'sent';
        },
        buffered: () => 0,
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

/** The refusal of an address (`rule`: the address rule, `fixed`, or `none` for a missing one), within a close reason's length. */
const refusal = (rule: string, text: string): string => `address refused (${rule}): ${text}`;

const clip = (text: string): string => (text.length > NET_REASON_MAX_LENGTH ? text.slice(0, NET_REASON_MAX_LENGTH) : text);

/** The network port of one play (see the module comment). */
export class NetHost implements NetPort {
  readonly endpoints: readonly string[];
  readonly playerEndpoints: readonly string[];
  private readonly addresses: Readonly<Record<string, string>>;
  private readonly player: ReadonlySet<string>;
  private readonly inPlay: boolean;
  private sink: ((event: NetEventRecord) => void) | null = null;
  private readonly links = new Map<number, NetLink>();
  private disposed = false;

  constructor(
    config: NetHostConfig,
    private readonly transport: NetTransport | null,
    private readonly clock: () => number = () => performance.now(),
  ) {
    this.addresses = config.addresses;
    this.player = new Set(config.player ?? []);
    this.inPlay = config.inPlay === true;
    this.endpoints = Object.freeze(Object.keys(config.addresses).sort());
    this.playerEndpoints = Object.freeze([...this.player].sort());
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
    if (r.op === 'open') this.connect(r.conn, r.endpoint, r.url);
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
    // A replay's frames already hold this failure's events as they arrived when it was recorded.
    if (this.transport?.recorded === true) return;
    this.emit({ c: conn, k: 'error', reason: clip(message) });
    this.emit({ c: conn, k: 'close', code: CLOSE_ABNORMAL, reason: '' });
  }

  /** The address an open leads to, or the refusal's reason. */
  private addressOf(endpoint: string, typed: string | undefined): { url: string } | { refused: string } {
    const declared = this.addresses[endpoint];
    if (!this.player.has(endpoint)) {
      if (typed !== undefined) return { refused: refusal('fixed', `endpoint "${endpoint}" has a fixed address`) };
      return declared === undefined ? { refused: `no address for the endpoint "${endpoint}" where the game runs` } : { url: declared };
    }
    if (typed === undefined) return declared === undefined ? { refused: refusal('none', `endpoint "${endpoint}" has no default address; open it with a url`) } : { url: declared };
    const problem = netPlayerUrlProblem(typed, this.inPlay);
    // The parsed form goes to the socket, never the raw string.
    return problem !== null ? { refused: refusal(problem.rule, problem.text) } : { url: new URL(typed).href };
  }

  private connect(conn: number, endpoint: string, typed: string | undefined): void {
    const address = this.addressOf(endpoint, typed);
    if ('refused' in address) return this.fail(conn, address.refused);
    const url = address.url;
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
