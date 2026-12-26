/**
 * Scripts' network connections — `ctx.net`.
 *
 * A script opens a connection to one of the project's endpoints by its id
 * (`ctx.net.open('game')`), never by an address: the host looks the address
 * up where the game runs (Play's Play address, an export's deploy file). The
 * runtime itself holds no socket. As with asset loads, what scripts ask for
 * (open, send, close) leaves the simulation at the end of the step
 * (`NetPort.request`), and what the host's socket reports (open, a message,
 * a close, an error) enters as entries of a later step's input frame
 * (`ActionFrame.net`), in arrival order with the time it arrived. So a
 * recording replays the events at the steps they arrived, the simulation
 * worker applies them at the same step as the page, and a script never
 * sees a socket callback in the middle of a step.
 *
 * Nothing here throws at a script: a refused call returns false or null and
 * says why in the play log; a failure of the link (refused, dropped, the
 * host's send buffer full) is an `error` or `close` event.
 *
 * An endpoint whose address the player chooses is opened with the address
 * (`ctx.net.open(id, { url })`, a string the game got at run time); the host
 * checks it and refuses it as an `error` and `close`, never here.
 *
 * One live connection per endpoint: opening an endpoint whose connection is
 * still connecting or open returns that connection (with the same address). Connections belong to
 * the play, not to a scene or a run.
 *
 * No I/O, no three.js.
 */

import { isPlainObject } from '@thirdlight/shared';

import { NetClocks } from './net-clock';
import { NetObjects, type BehaviorNetObjects, type NetObjectsHost } from './net-objects';
import { NetMessageLog, type NetMessageDecoder, type NetMessageLogView } from './net-log';
import { NetCounters, type NetLinkStats } from './net-stats';
import type { BehaviorStats } from './types-behavior-world';

/** A connection's state as a script reads it. */
export type NetConnectionState = 'connecting' | 'open' | 'closing' | 'closed';
/** What happened to a connection. */
export type NetEventKind = 'open' | 'message' | 'close' | 'error';

/** The longest message a script sends or receives (bytes). */
export const NET_MESSAGE_MAX_BYTES = 1 << 20;
/**
 * The bounded outgoing buffer of one connection (bytes): what a step's sends
 * may queue, and what the host's socket may hold unsent before it refuses a
 * send and reports the overflow as an `error` event.
 */
export const NET_SEND_BUFFER_BYTES = 1 << 20;
/** Events one input frame carries; more wait for the next frame. */
export const MAX_FRAME_NET_EVENTS = 256;
/**
 * Message bytes one input frame carries; the events past it wait for the
 * next frame, in order. The first waiting event always rides, so a message
 * up to the 1 MiB limit is never stuck. With the event count this is the
 * step's budget: a burst a server sends at once is spread over steps instead
 * of landing on one (256 KiB a step is 30 MiB a second at 120 Hz).
 */
export const NET_STEP_EVENT_BYTES = 256 * 1024;
/** Sends one step may make over all its connections (a recorded frame's `netSent` holds at most this many). */
export const MAX_FRAME_NET_SENDS = 1024;
/** A close reason's longest text (the WebSocket protocol's 123 bytes, kept as characters). */
export const NET_REASON_MAX_LENGTH = 123;

/** One network event as input (`ActionFrame.net`): the connection, the kind, the arrival time (ms, the host's clock). */
export interface NetEventRecord {
  /** The connection (`NetConnection.id`). */
  readonly c: number;
  readonly k: NetEventKind;
  /** When it arrived (ms on the host's clock). */
  readonly t: number;
  /** A message's bytes (message only). */
  readonly d?: Uint8Array;
  /** A close's code (close only). */
  readonly code?: number;
  /** A close's reason or an error's message. */
  readonly reason?: string;
}

/**
 * One message a step sent, as a recording keeps it (`ActionFrame.netSent`):
 * the connection, the length and the bytes, or for a secret send (a
 * password) the length only — a secret's bytes are never stored.
 */
export interface NetSentRecord {
  /** The connection (`NetConnection.id`). */
  readonly c: number;
  /** The message's length (bytes). */
  readonly n: number;
  /** The bytes (absent for a secret send). */
  readonly d?: Uint8Array;
  /** A secret send: only its length is kept. */
  readonly s?: true;
}

/** What the simulation asks of the host, in the order scripts asked. */
export type NetRequest =
  | { readonly op: 'open'; readonly conn: number; readonly endpoint: string; readonly url?: string }
  | { readonly op: 'send'; readonly conn: number; readonly data: Uint8Array; readonly secret: boolean }
  | { readonly op: 'close'; readonly conn: number; readonly code?: number; readonly reason?: string };

/**
 * The host's side: it carries out the requests (a socket per open
 * connection) and hands back what the sockets report. Absent: a game with
 * no network (every open is refused).
 */
export interface NetPort {
  /** The endpoint ids scripts may open (the project's). */
  readonly endpoints: readonly string[];
  /** The endpoint ids whose address the player chooses (an open may give one): each is also openable. */
  readonly playerEndpoints: readonly string[];
  /** Where the events go (the runtime binds it once, at its start). */
  bind(sink: (event: NetEventRecord) => void): void;
  /** One request, at the end of the step that made it. */
  request(r: NetRequest): void;
  /** The play ends: every socket is closed. */
  dispose?(): void;
  /** The clock events are stamped with (ms): a sampled step's local time (`ActionFrame.netTime`). Absent: none. */
  now?(): number;
}

/** One event as a script reads it. */
export interface NetEvent {
  /** The endpoint id of its connection. */
  readonly endpoint: string;
  /** 'open', 'message', 'close' or 'error'. */
  readonly kind: NetEventKind;
  /** When it arrived (ms on the host's clock). */
  readonly time: number;
  /** A message's bytes (null for the other kinds). */
  readonly data: Uint8Array | null;
  /** A close's code (0 for the other kinds). */
  readonly code: number;
  /** A close's reason or an error's message ('' when none). */
  readonly reason: string;
}

/** A connection a script opened. */
export interface NetConnection {
  /** The connection's number (unique for the play). */
  readonly id: number;
  /** The endpoint id it was opened by. */
  readonly endpoint: string;
  /** 'connecting', 'open', 'closing' or 'closed'. */
  readonly state: NetConnectionState;
  /**
   * Send one binary message (at most 1 MiB). Never blocks: the message leaves at the end of the step. False when
   * the connection is not open, the message is too long, the step's sends would pass the connection's buffer
   * (1 MiB) or the step already made 1,024 sends. `secret` marks a message a recording keeps only the length of
   * (a password).
   */
  send(data: Uint8Array, options?: { readonly secret?: boolean }): boolean;
  /** Close it (an optional code 1000 or 3000–4999 and a reason of up to 123 characters); its `close` event follows. */
  close(code?: number, reason?: string): void;
}

/** `ctx.net.time` — the local clock and the samples of the game's own ping and pong. */
export interface BehaviorNetTime {
  /**
   * This step's local time (ms, the clock events' `time` is on): the stamp a ping carries. Null until a connection
   * was opened.
   * @graphNode skip the clock is fed from code
   */
  now(): number | null;
  /**
   * One round trip of the game's ping: `sent` the local time the ping carried, `server` the server's time in its
   * answer, `received` the answer's arrival (absent: the newest message event of the endpoint this step). False
   * (said in the play log) for numbers that are not a round trip.
   * @graphNode skip the clock is fed from code
   */
  sample(endpoint: string, sent: number, server: number, received?: number): boolean;
}

/**
 * `ctx.net` — connections to the project's network endpoints. Events arrive as input: `events()` lists this
 * step's in the order they arrived; a script that keeps a connection reads its `state`.
 */
export interface BehaviorNet {
  /**
   * Open a connection to an endpoint by its id (one of the project's network endpoints), or return the endpoint's
   * connection while it is connecting or open. `url`: the address, only for an endpoint whose address the player
   * chooses (a server the player typed; absent: the endpoint's default). The engine accepts wss:// (in Play also
   * ws:// to localhost or 127.0.0.1); another address arrives as an `error` and a `close` naming the rule. Null (said
   * in the play log) for an id the project does not declare, a url for an endpoint with a fixed address, a url that
   * is not a string, or another url while the endpoint's connection is connecting or open (close it first).
   * @graphNode skip a connection is used from code
   */
  open(endpoint: string, options?: { readonly url?: string }): NetConnection | null;
  /**
   * The endpoint's latest connection (any state), or null when none was opened.
   * @graphNode skip a connection is used from code
   */
  connection(endpoint: string): NetConnection | null;
  /**
   * This step's events (of one endpoint, or of all), in the order they arrived.
   * @graphNode skip events carry bytes; read them from code
   */
  events(endpoint?: string): readonly NetEvent[];
  /** The local clock and the round trips that feed each endpoint's estimate of its server's clock. */
  readonly time: BehaviorNetTime;
  /** The objects with a network identity (`netObject`), and the snapshots and paths that move them. */
  readonly objects: BehaviorNetObjects;
  /**
   * The endpoint's server time now (ms on the server's clock: this step's local time plus the smoothed offset), or
   * null before its first sample.
   * @graphNode skip the clock is fed from code
   */
  serverTime(endpoint: string): number | null;
  /**
   * The endpoint's smoothed round trip (ms), or null before its first sample.
   * @graphNode skip the clock is fed from code
   */
  rtt(endpoint: string): number | null;
  /**
   * Name the endpoint's messages for tools (the message list of a game observation, the playtest's waits): `decode`
   * is given each message's bytes and direction ('in' or 'out') as it is received or sent and returns a short name,
   * or null. Null removes it. A secret send is never shown to it. False for an undeclared endpoint.
   * @graphNode skip a decoder is code
   */
  decoder(endpoint: string, decode: NetMessageDecoder | null): boolean;
}

interface Conn {
  readonly id: number;
  readonly endpoint: string;
  /** The address the script gave (absent: the declared one). */
  readonly url: string | undefined;
  state: NetConnectionState;
  /** Bytes this step's sends queued. */
  queued: number;
  view: NetConnection | null;
  readonly counters: NetCounters;
}

const KINDS: readonly NetEventKind[] = ['open', 'message', 'close', 'error'];
const NO_EVENTS: readonly NetEvent[] = Object.freeze([]);

/** Validate a frame's `net` entries (the host's events). */
export function validateNetEvents(value: unknown, of: 'net' | 'session' = 'net'): { ok: true; events: readonly NetEventRecord[] } | { ok: false; field: string; message: string } {
  if (!Array.isArray(value) || value.length > MAX_FRAME_NET_EVENTS) return { ok: false, field: of, message: `${of} is a list of at most ${MAX_FRAME_NET_EVENTS} events` };
  const out: NetEventRecord[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const e: unknown = value[i];
    const field = `${of}/${i}`;
    if (!isPlainObject(e) || !Number.isSafeInteger(e['c']) || (e['c'] as number) < 1 || !KINDS.includes(e['k'] as NetEventKind) || typeof e['t'] !== 'number' || !Number.isFinite(e['t'])) {
      return { ok: false, field, message: 'a net event is { c (a connection number), k: open | message | close | error, t (ms), d?, code?, reason? }' };
    }
    for (const k of Object.keys(e)) if (k !== 'c' && k !== 'k' && k !== 't' && k !== 'd' && k !== 'code' && k !== 'reason') return { ok: false, field, message: `unknown net event field "${k.slice(0, 32)}"` };
    const d = e['d'];
    if (d !== undefined && (!(d instanceof Uint8Array) || e['k'] !== 'message' || d.byteLength > NET_MESSAGE_MAX_BYTES)) return { ok: false, field, message: `d is a message's bytes (a Uint8Array of at most ${NET_MESSAGE_MAX_BYTES} bytes)` };
    const code = e['code'];
    if (code !== undefined && (!Number.isInteger(code) || (code as number) < 0 || (code as number) > 4999)) return { ok: false, field, message: 'code is a close code (0–4999)' };
    const reason = e['reason'];
    if (reason !== undefined && (typeof reason !== 'string' || reason.length > NET_REASON_MAX_LENGTH)) return { ok: false, field, message: `reason is text of at most ${NET_REASON_MAX_LENGTH} characters` };
    out.push(Object.freeze({ c: e['c'] as number, k: e['k'] as NetEventKind, t: e['t'], ...(d !== undefined ? { d: d as Uint8Array } : {}), ...(code !== undefined ? { code: code as number } : {}), ...(reason !== undefined ? { reason: reason as string } : {}) }));
  }
  return { ok: true, events: Object.freeze(out) };
}

/**
 * Up to `room` waiting events, oldest first, within the step's byte budget
 * (`NET_STEP_EVENT_BYTES`; the first always rides): they ride on the step's
 * input frame, the rest wait for the next.
 */
export function takeNetEvents(waiting: NetEventRecord[], room: number): NetEventRecord[] {
  let n = 0;
  let bytes = 0;
  while (n < room && n < waiting.length) {
    bytes += waiting[n]!.d?.byteLength ?? 0;
    if (n > 0 && bytes > NET_STEP_EVENT_BYTES) break;
    n += 1;
  }
  return waiting.splice(0, n);
}

/** Validate a recorded frame's `netSent` entries (what the step sent; a replay compares, never applies them). */
export function validateNetSent(value: unknown): { ok: true; sent: readonly NetSentRecord[] } | { ok: false; field: string; message: string } {
  if (!Array.isArray(value) || value.length > MAX_FRAME_NET_SENDS) return { ok: false, field: 'netSent', message: `netSent is a list of at most ${MAX_FRAME_NET_SENDS} sends` };
  const out: NetSentRecord[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const e: unknown = value[i];
    const field = `netSent/${i}`;
    const shape = 'a sent message is { c (a connection number), n (its length), d (its bytes) } or { c, n, s: true } (a secret: its length only)';
    if (!isPlainObject(e) || !Number.isSafeInteger(e['c']) || (e['c'] as number) < 1 || !Number.isSafeInteger(e['n']) || (e['n'] as number) < 0 || (e['n'] as number) > NET_MESSAGE_MAX_BYTES) return { ok: false, field, message: shape };
    for (const k of Object.keys(e)) if (k !== 'c' && k !== 'n' && k !== 'd' && k !== 's') return { ok: false, field, message: `unknown netSent field "${k.slice(0, 32)}"` };
    const d = e['d'];
    if (e['s'] === true ? d !== undefined : e['s'] !== undefined || !(d instanceof Uint8Array) || d.byteLength !== e['n']) return { ok: false, field, message: shape };
    out.push(Object.freeze({ c: e['c'] as number, n: e['n'] as number, ...(d !== undefined ? { d: d as Uint8Array } : { s: true as const }) }));
  }
  return { ok: true, sent: Object.freeze(out) };
}

/** Whether a script may close with this code (absent, 1000, or an application's 3000–4999). */
const closeCodeOk = (code: unknown): boolean => code === undefined || code === 1000 || (Number.isInteger(code) && (code as number) >= 3000 && (code as number) <= 4999);

/** The runtime's side of `ctx.net`: the connections, the requests for the host, the events from it. */
export class RuntimeNet {
  readonly api: BehaviorNet;
  /** The networked objects' table and motion. */
  readonly objects: NetObjects;
  private serial = 0;
  private readonly conns = new Map<number, Conn>();
  private readonly latest = new Map<string, Conn>();
  private out: NetRequest[] = [];
  /** This step's sends as a recording keeps them. */
  private sent: NetSentRecord[] = [];
  /** Events from the host, waiting for the next sampled step. */
  private waiting: NetEventRecord[] = [];
  /** This step's events. */
  private step: readonly NetEvent[] = NO_EVENTS;
  /** This step's local time (ms; null before a connection was opened). */
  private now: number | null = null;
  private readonly clocks = new NetClocks();
  /** Steps of the current second of game time (the counters' rates turn over each `stepsPerSecond`). */
  private stepOfSecond = 0;
  /** The counters as read this step (null: to be built). */
  private statsNow: readonly NetLinkStats[] | null = null;
  private merged: { base: BehaviorStats; net: readonly NetLinkStats[]; out: BehaviorStats } | null = null;
  private readonly declared: ReadonlySet<string>;
  /** The endpoints whose address the player chooses. */
  private readonly player: ReadonlySet<string>;
  /** The last messages each way, for tools. */
  private readonly messageLog: NetMessageLog;

  /**
   * `recorded`: the input is a recording (a replay), whose frames carry the
   * events as they arrived when it was made; the host's own events are not
   * taken on top of them.
   */
  constructor(
    private readonly port: NetPort | undefined,
    private readonly log: (message: string) => void,
    private readonly problem: (code: string, message: string) => void,
    private readonly recorded = false,
    private readonly stepsPerSecond = 120,
    objects?: Pick<NetObjectsHost, 'transform' | 'surfaceHeight'>,
  ) {
    this.player = new Set(port?.playerEndpoints ?? []);
    this.declared = new Set([...(port?.endpoints ?? []), ...this.player]);
    this.messageLog = new NetMessageLog(log);
    this.objects = new NetObjects({
      transform: (id) => objects?.transform(id),
      surfaceHeight: (x, y, z) => objects?.surfaceHeight(x, y, z) ?? null,
      serverTime: (space) => (this.now === null || !this.declared.has(space) ? null : this.clocks.serverTime(space, this.now)),
      rtt: (space) => (this.declared.has(space) ? this.clocks.rtt(space) : null),
      hz: stepsPerSecond,
      log,
      problem,
    });
    port?.bind((e) => {
      if (recorded) return;
      this.waiting.push(e);
      this.statsNow = null;
    });
    this.api = this.buildApi();
  }

  /** Events waiting for the next sampled step. */
  get pending(): number {
    return this.waiting.length;
  }

  take(room: number): NetEventRecord[] {
    return takeNetEvents(this.waiting, room);
  }

  /**
   * The local time a sampled step's frame carries (`ActionFrame.netTime`): the port's clock once a connection was
   * opened; undefined in a replay (its frames carry the time they ran at) or before any connection.
   */
  stamp(): number | undefined {
    if (this.recorded || this.serial === 0 || this.port?.now === undefined) return undefined;
    const t = this.port.now();
    return Number.isFinite(t) ? t : undefined;
  }

  /** The step's events and local time (applied before any script runs; a script reads them in the step they arrived). */
  deliver(events: readonly NetEventRecord[] | undefined, now?: number): void {
    if (now !== undefined) this.now = now;
    this.statsNow = null;
    if (events === undefined || events.length === 0) {
      this.step = NO_EVENTS;
      return;
    }
    const out: NetEvent[] = [];
    for (const e of events) {
      const c = this.conns.get(e.c);
      if (c === undefined) continue;
      if (e.k === 'message') {
        c.counters.received(e.d?.byteLength ?? 0);
        this.messageLog.add(e.t, c.endpoint, 'in', e.d ?? new Uint8Array(0), e.d?.byteLength ?? 0);
      }
      if (e.k === 'open' && c.state === 'connecting') c.state = 'open';
      else if (e.k === 'close') {
        c.state = 'closed';
        // Nothing more arrives for it (`connection()` still returns it as the endpoint's latest).
        this.conns.delete(c.id);
      }
      out.push(Object.freeze({ endpoint: c.endpoint, kind: e.k, time: e.t, data: e.d ?? null, code: e.code ?? 0, reason: e.reason ?? '' }));
    }
    this.step = Object.freeze(out);
  }

  /** The step ended: its requests go to the host, its send buffers empty. Returns the step's sends as a recording keeps them (undefined: none). */
  flush(): readonly NetSentRecord[] | undefined {
    this.statsNow = null;
    if (this.serial > 0 && ++this.stepOfSecond >= this.stepsPerSecond) {
      this.stepOfSecond = 0;
      for (const c of this.latest.values()) c.counters.rotate();
    }
    if (this.out.length === 0) return undefined;
    const out = this.out;
    const sent = this.sent;
    this.out = [];
    this.sent = [];
    for (const c of this.conns.values()) c.queued = 0;
    if (this.port !== undefined) for (const r of out) this.port.request(r);
    return sent.length > 0 ? Object.freeze(sent) : undefined;
  }

  /** Each endpoint's latest connection's counters (`ctx.stats.net`, a game observation's `net`), sorted by endpoint. */
  stats(): readonly NetLinkStats[] {
    if (this.statsNow !== null) return this.statsNow;
    const waiting = new Map<number, number>();
    for (const e of this.waiting) waiting.set(e.c, (waiting.get(e.c) ?? 0) + 1);
    const out: NetLinkStats[] = [];
    for (const [endpoint, c] of [...this.latest].sort((a, b) => (a[0] < b[0] ? -1 : 1))) out.push(c.counters.stats(endpoint, c.state, this.clocks.rtt(endpoint), waiting.get(c.id) ?? 0));
    this.statsNow = Object.freeze(out);
    return this.statsNow;
  }

  /** The page's frame statistics with the connections' counters (`ctx.stats`), one object while neither changes. */
  statsWith(base: BehaviorStats): BehaviorStats {
    const net = this.stats();
    const m = this.merged;
    if (m !== null && m.base === base && m.net === net) return m.out;
    const out = Object.freeze({ ...base, net });
    this.merged = { base, net, out };
    return out;
  }

  /** The newest messages each way (at most `limit`), oldest first. */
  messages(limit?: number): NetMessageLogView {
    return this.messageLog.view(limit);
  }

  /** The play ends: the host closes its sockets. */
  dispose(): void {
    this.port?.dispose?.();
  }

  /** The connections as digest text (null before any was opened). */
  digestText(): string | null {
    if (this.serial === 0) return null;
    let s = `${this.serial}`;
    for (const c of this.conns.values()) s += `|${c.id}:${c.endpoint}:${c.state}`;
    return s + this.clocks.digestText();
  }

  private viewOf(c: Conn): NetConnection {
    if (c.view !== null) return c.view;
    const send = (data: Uint8Array, options?: { readonly secret?: boolean }): boolean => {
      if (!(data instanceof Uint8Array)) {
        this.log(`ctx.net: send to "${c.endpoint}" takes a Uint8Array`);
        return false;
      }
      if (c.state !== 'open') return false;
      if (data.byteLength > NET_MESSAGE_MAX_BYTES) {
        this.log(`ctx.net: a message of ${data.byteLength} bytes to "${c.endpoint}" is over the ${NET_MESSAGE_MAX_BYTES}-byte limit`);
        return false;
      }
      if (c.queued + data.byteLength > NET_SEND_BUFFER_BYTES || this.sent.length >= MAX_FRAME_NET_SENDS) return false;
      c.queued += data.byteLength;
      c.counters.sent(data.byteLength);
      this.statsNow = null;
      // A copy: the script may reuse its array once send returns.
      const copy = data.slice();
      const secret = options?.secret === true;
      this.out.push(Object.freeze({ op: 'send' as const, conn: c.id, data: copy, secret }));
      this.sent.push(Object.freeze(secret ? { c: c.id, n: copy.byteLength, s: true as const } : { c: c.id, n: copy.byteLength, d: copy }));
      this.messageLog.add(this.now, c.endpoint, 'out', secret ? null : copy, copy.byteLength);
      return true;
    };
    const close = (code?: number, reason?: string): void => {
      if (c.state === 'closing' || c.state === 'closed') return;
      if (!closeCodeOk(code) || (reason !== undefined && (typeof reason !== 'string' || reason.length > NET_REASON_MAX_LENGTH))) {
        this.log(`ctx.net: close of "${c.endpoint}" takes a code of 1000 or 3000–4999 and a reason of up to ${NET_REASON_MAX_LENGTH} characters`);
        return;
      }
      c.state = 'closing';
      this.out.push(Object.freeze({ op: 'close' as const, conn: c.id, ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) }));
    };
    c.view = Object.freeze({
      id: c.id,
      endpoint: c.endpoint,
      get state(): NetConnectionState {
        return c.state;
      },
      send,
      close,
    });
    return c.view;
  }

  private buildApi(): BehaviorNet {
    return Object.freeze({
      open: (endpoint: string, options?: { readonly url?: string }): NetConnection | null => {
        const name = String(endpoint).slice(0, 40);
        if (typeof endpoint !== 'string' || !this.declared.has(endpoint)) {
          this.problem('net_endpoint_unknown', `ctx.net.open("${name}"): the project declares no network endpoint with that id (Project Settings → Network)`);
          return null;
        }
        const url: unknown = isPlainObject(options) ? options['url'] : undefined;
        if ((options !== undefined && !isPlainObject(options)) || (url !== undefined && typeof url !== 'string')) {
          this.problem('net_open_invalid', `ctx.net.open("${name}", options): options is { url?: a string }`);
          return null;
        }
        if (url !== undefined && !this.player.has(endpoint)) {
          this.problem('net_endpoint_fixed', `ctx.net.open("${name}", { url }): endpoint '${name}' has a fixed address (Project Settings → Network: player chooses)`);
          return null;
        }
        const live = this.latest.get(endpoint);
        if (live !== undefined && (live.state === 'connecting' || live.state === 'open')) {
          if (live.url === url) return this.viewOf(live);
          this.problem('net_open_invalid', `ctx.net.open("${name}", { url }): the endpoint's connection to another address is ${live.state}; close it first`);
          return null;
        }
        this.serial += 1;
        const c: Conn = { id: this.serial, endpoint, url, state: 'connecting', queued: 0, view: null, counters: new NetCounters() };
        this.conns.set(c.id, c);
        this.latest.set(endpoint, c);
        this.out.push(Object.freeze({ op: 'open' as const, conn: c.id, endpoint, ...(url !== undefined ? { url } : {}) }));
        return this.viewOf(c);
      },
      connection: (endpoint: string): NetConnection | null => {
        const c = this.latest.get(endpoint);
        return c === undefined ? null : this.viewOf(c);
      },
      events: (endpoint?: string): readonly NetEvent[] => (endpoint === undefined ? this.step : this.step.filter((e) => e.endpoint === endpoint)),
      time: Object.freeze({
        now: (): number | null => this.now,
        sample: (endpoint: string, sent: number, server: number, received?: number): boolean => this.sample(endpoint, sent, server, received),
      }),
      serverTime: (endpoint: string): number | null => (this.now === null ? null : this.clocks.serverTime(endpoint, this.now)),
      rtt: (endpoint: string): number | null => this.clocks.rtt(endpoint),
      objects: this.objects.api,
      decoder: (endpoint: string, decode: NetMessageDecoder | null): boolean => {
        if (typeof endpoint !== 'string' || !this.declared.has(endpoint) || (decode !== null && typeof decode !== 'function')) {
          this.log(`ctx.net.decoder("${String(endpoint).slice(0, 40)}"): a decoder is a declared endpoint and a function (or null)`);
          return false;
        }
        this.messageLog.setDecoder(endpoint, decode);
        return true;
      },
    });
  }

  private sample(endpoint: string, sent: number, server: number, received?: number): boolean {
    let at = received;
    if (at === undefined) {
      for (const e of this.step) if (e.endpoint === endpoint && e.kind === 'message') at = e.time;
    }
    const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    if (typeof endpoint !== 'string' || !this.declared.has(endpoint) || !finite(sent) || !finite(server) || !finite(at) || at < sent) {
      this.log(`ctx.net.time.sample("${String(endpoint).slice(0, 40)}"): a sample is a declared endpoint, the local time sent, the server's time and an arrival at or after the send (with no arrival given, the endpoint needs a message this step)`);
      return false;
    }
    this.clocks.add(endpoint, sent, at, server);
    return true;
  }
}
