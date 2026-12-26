/**
 * The port a game's server listens at: players' machines connect to it with
 * WebSockets, whose messages are the session's (`SessionPort`), and plain
 * requests are answered with the game's web version when there is one.
 *
 * It stands open to whoever finds it, so what a stranger can take is bounded
 * here, before the game hears of them: connections in all and from one
 * address, how much one sends in a second, and how often one address may be
 * wrong about the password. A connection from this machine is its owner's,
 * who is not counted, or comes through a web server in front of this one,
 * which says whose it is (`x-forwarded-for`; from anywhere else that is only
 * what a stranger claims).
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createSecureServer } from 'node:https';

import { NET_MESSAGE_MAX_BYTES, ONLINE_PATH, type NetEventRecord, type SessionPort } from '@thirdlight/runtime';
import { WebSocket, WebSocketServer } from 'ws';

/** What one connection may send: this much at once, and this much a second (bytes). A player's machine sends a few kilobytes a second, an edit of the world some hundreds. */
const BURST_BYTES = 8 * 1024 * 1024;
const BYTES_PER_SECOND = 1024 * 1024;
/** New connections one address may make in `COUNT_MS`. */
const ARRIVALS_MAX = 60;
/** Wrong passwords one address may give in `COUNT_MS`. */
const WRONG_MAX = 10;
const COUNT_MS = 60_000;
/** Connections beside those of players: whoever is on their way in or refused. */
const SPARE_CONNECTIONS = 32;
/** How long whoever asks for a page may take to say what they want (ms). */
const REQUEST_MS = 15_000;
/** How long a machine has to take the server's last words (ms). */
const STOP_MS = 1000;

export interface ListenerOptions {
  /** 0: any free one. */
  readonly port: number;
  /** Any free port will do when that one is taken. */
  readonly orAnyPort?: boolean;
  /** '' for all of this machine's addresses. */
  readonly address: string;
  /** With a certificate it speaks https and wss only. */
  readonly tls?: { readonly cert: string | Buffer; readonly key: string | Buffer };
  /** Answers plain requests (absent: nobody does). */
  readonly web?: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  readonly maxPlayers: number;
  readonly log: (line: string) => void;
}

interface Line {
  readonly socket: WebSocket;
  readonly address: string;
  /** How much it may send now (bytes), and when that was so. */
  room: number;
  at: number;
}

/** An address as limits count it: the network of an IPv6 one ('': one of this machine). */
export function countedAddress(remote: string | undefined): string {
  const a = (remote ?? '').replace(/^::ffff:/i, '').replace(/%.*$/, '');
  if (a === '::1' || a.startsWith('127.')) return '';
  return a.includes(':') ? expandedV6(a).slice(0, 4).join(':') : a;
}

/** Whose a request is, as limits count it. */
function addressOfRequest(req: IncomingMessage): string {
  const from = countedAddress(req.socket.remoteAddress);
  const said = from !== '' ? undefined : req.headers['x-forwarded-for'];
  // The last of them is the one the web server in front wrote itself.
  return said === undefined ? from : countedAddress(String(said).split(',').at(-1)!.trim());
}

function expandedV6(a: string): string[] {
  const [head = '', tail] = a.split('::');
  const before = head === '' ? [] : head.split(':');
  const after = tail === undefined || tail === '' ? [] : tail.split(':');
  return [...before, ...new Array<string>(tail === undefined ? 0 : Math.max(0, 8 - before.length - after.length)).fill('0'), ...after].map((x) => x.replace(/^0+(?=.)/, '').toLowerCase());
}

/** How often something happened from each address lately. */
class Counts {
  private readonly counts = new Map<string, { n: number; since: number }>();

  /** How often by now, with this time. */
  add(address: string, now: number): number {
    if (this.counts.size > 10_000) for (const [a, c] of this.counts) if (now - c.since > COUNT_MS) this.counts.delete(a);
    const c = this.counts.get(address);
    if (c === undefined || now - c.since > COUNT_MS) {
      this.counts.set(address, { n: 1, since: now });
      return 1;
    }
    return (c.n += 1);
  }

  of(address: string, now: number): number {
    const c = this.counts.get(address);
    return c === undefined || now - c.since > COUNT_MS ? 0 : c.n;
  }
}

/** Why the port could not be opened, for whoever runs the server. */
export function listenProblem(e: unknown, port: number, address: string): string {
  const code = (e as { code?: unknown }).code;
  if (code === 'EADDRINUSE') return `port ${port} is taken: this server runs already, or another program uses the port. Choose another one in the settings (network, port).`;
  if (code === 'EACCES') return `this account may not open port ${port}: ports below 1024 take an administrator's rights. Choose a higher one in the settings (network, port).`;
  if (code === 'EADDRNOTAVAIL') return `this machine has no address ${address} (settings: network, address)`;
  return `port ${port} could not be opened: ${e instanceof Error ? e.message : String(e)}`;
}

export class Listener implements SessionPort {
  private readonly server: Server;
  private readonly sockets = new WebSocketServer({ noServer: true, clientTracking: false, perMessageDeflate: false, maxPayload: NET_MESSAGE_MAX_BYTES });
  /** The connections the game has. */
  private readonly lines = new Map<number, Line>();
  /** Every socket until it is closed, those the game let go of too. */
  private readonly all = new Set<WebSocket>();
  private readonly arrivals = new Counts();
  private readonly wrong = new Counts();
  private readonly banned = new Set<string>();
  private sink: (event: NetEventRecord) => void = () => undefined;
  private last = 0;
  /** The port it listens at (0: not yet). */
  port = 0;
  /** Called with every connection that is taken up. */
  knocked: () => void = () => undefined;

  constructor(private readonly o: ListenerOptions) {
    const answer = (req: IncomingMessage, res: ServerResponse): void => void this.answer(req, res);
    const limits = { headersTimeout: REQUEST_MS, requestTimeout: REQUEST_MS, keepAliveTimeout: 5000 };
    this.server = o.tls !== undefined ? createSecureServer({ ...limits, cert: o.tls.cert, key: o.tls.key, minVersion: 'TLSv1.2' }, answer) : createServer(limits, answer);
    this.server.on('upgrade', (req, socket, head) => {
      // A line that breaks while it is taken up is nobody's.
      socket.on('error', () => socket.destroy());
      const address = addressOfRequest(req);
      const refusal = this.refusal(req, address);
      if (refusal !== null) return void socket.end(`HTTP/1.1 ${refusal}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      this.sockets.handleUpgrade(req, socket, head, (ws) => this.came(ws, address));
    });
  }

  /** Open the port. Throws a line for whoever runs the server when it cannot be. */
  listen(): Promise<number> {
    const { port, address } = this.o;
    const at = (p: number): void => void this.server.listen({ port: p, ...(address !== '' ? { host: address } : {}) });
    return new Promise((resolve, reject) => {
      let other = this.o.orAnyPort === true;
      const failed = (e: Error): void => {
        if (!other || (e as { code?: unknown }).code !== 'EADDRINUSE') return reject(new Error(listenProblem(e, port, address)));
        other = false;
        at(0);
      };
      this.server.on('error', failed);
      this.server.once('listening', () => {
        this.server.off('error', failed);
        this.server.on('error', (e) => this.o.log(`the port: ${e.message}`));
        const got = this.server.address();
        this.port = typeof got === 'object' && got !== null ? got.port : port;
        resolve(this.port);
      });
      at(port);
    });
  }

  private async answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (this.o.web === undefined) res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('A game\'s server. Join it from the game.\n');
      else await this.o.web(req, res);
    } catch {
      // Whoever asked went away in the middle of the answer.
      res.destroy();
    }
  }

  /** Why a connection is not taken up (null: it is). */
  private refusal(req: IncomingMessage, address: string): string | null {
    const path = (req.url ?? '').split('?', 1)[0];
    if (path !== ONLINE_PATH && path !== '/') return '404 Not Found';
    if (this.all.size >= this.o.maxPlayers + SPARE_CONNECTIONS) return '503 Service Unavailable';
    if (address === '') return null;
    if (this.banned.has(address)) return '403 Forbidden';
    const now = this.now();
    if (this.arrivals.add(address, now) > ARRIVALS_MAX || this.wrong.of(address, now) >= WRONG_MAX) return '429 Too Many Requests';
    return null;
  }

  private came(socket: WebSocket, address: string): void {
    const conn = (this.last += 1);
    const line: Line = { socket, address, room: BURST_BYTES, at: this.now() };
    this.lines.set(conn, line);
    this.all.add(socket);
    socket.on('message', (data: Buffer, binary: boolean) => {
      if (!this.lines.has(conn)) return;
      const now = this.now();
      line.room = Math.min(BURST_BYTES, line.room + ((now - line.at) / 1000) * BYTES_PER_SECOND) - data.byteLength;
      line.at = now;
      if (!binary || line.room < 0) {
        this.o.log(`a connection from ${address === '' ? 'this machine' : address} was closed: it ${binary ? 'sent too much' : 'speaks another language'}`);
        return socket.terminate();
      }
      this.sink({ c: conn, k: 'message', d: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), t: now });
    });
    // What is wrong with a line ends it, and `close` tells of it.
    socket.on('error', () => undefined);
    socket.on('close', () => {
      this.all.delete(socket);
      if (this.lines.delete(conn)) this.sink({ c: conn, k: 'close', t: this.now() });
    });
    this.sink({ c: conn, k: 'open', t: line.at });
    this.knocked();
  }

  /** The address of a connection as limits count it (undefined: it is gone). */
  addressOf(conn: number): string | undefined {
    return this.lines.get(conn)?.address;
  }

  /** Nobody comes in from this address any more. */
  ban(address: string): void {
    if (address !== '') this.banned.add(address);
  }

  // ---- The session's ----------------------------------------------------------

  bind(sink: (event: NetEventRecord) => void): void {
    this.sink = sink;
  }

  /** A server is joined; it joins nobody. */
  open(): void {}

  send(conn: number, bytes: Uint8Array): void {
    const line = this.lines.get(conn);
    if (line?.socket.readyState === WebSocket.OPEN) line.socket.send(bytes, { binary: true });
  }

  close(conn: number, code = 1000, reason = ''): void {
    const line = this.lines.get(conn);
    if (line === undefined) return;
    if (reason === 'password' && line.address !== '') this.wrong.add(line.address, this.now());
    this.lines.delete(conn);
    line.socket.close(code, reason);
  }

  buffered(conn: number): number {
    return this.lines.get(conn)?.socket.bufferedAmount ?? 0;
  }

  now(): number {
    return performance.now();
  }

  /** Close the port and every connection, once what was said last is out. */
  async stop(): Promise<void> {
    this.lines.clear();
    for (const socket of this.all) socket.close(1001);
    await new Promise<void>((resolve) => {
      const late = setTimeout(() => {
        for (const socket of this.all) socket.terminate();
        this.server.closeAllConnections();
      }, STOP_MS);
      this.server.close(() => {
        clearTimeout(late);
        resolve();
      });
      this.server.closeIdleConnections();
    });
  }
}
