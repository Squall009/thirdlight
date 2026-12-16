/**
 * The test servers a play's endpoints can connect to instead of their own
 * (Play and playtest `net` sources): a recorded run, or a mock server script
 * from the game folder. Each is a WebSocket server on this machine
 * (127.0.0.1, a free port) for the life of its play; Play is given its
 * address for the endpoint (a `ws://` localhost address, which Play's policy
 * allows), so the game's own code connects to it exactly as to its server.
 *
 * - A recording: every connection the game opens receives what the chosen
 *   connection of the recorded run received, at the same times after it
 *   opened (after the recording began, for a connection already open then),
 *   then the run's close. What the game sends is counted.
 * - A mock: the script is a Node module whose default export handles the
 *   links — `{ open?(link), message?(link, bytes), close?(link, code,
 *   reason) }`, `link` being `{ id, send(bytes), close(code?, reason?) }`.
 *   It runs on a worker thread of its own (ended with the play, so a script
 *   that loops never holds the backend), the sockets on this thread.
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';

import { WebSocketServer, type WebSocket } from 'ws';

import type { NetEndpointSource } from '@thirdlight/project-model';
import { NET_SOURCE_RECORDING_MAX_BYTES, recordingFileParts } from '@thirdlight/project-model/limits';
import { sessionError, type SessionError } from '@thirdlight/protocol';
import { isPlainObject, parseBytesJson } from '@thirdlight/shared';

/** One event a recorded connection received (ms after its open). */
interface RecordedEvent {
  readonly at: number;
  readonly k: 'message' | 'close';
  readonly d?: Uint8Array;
  readonly code?: number;
  readonly reason?: string;
}

/** A running source: its address and how to end it. */
interface Running {
  readonly url: string;
  stop(): Promise<void>;
}

/** What a recording source counted (tests). */
export interface RecordingSourceCounts {
  connections: number;
  received: number;
  sent: number;
}

/** A source refused: the start's `options.net.<id>` field. */
const bad = (id: string, message: string): SessionError => sessionError('field_value', 'validation', message, { path: `/options/net/${id}` });

/** The events the chosen connection of a recorded run received, timed from its open. */
export function recordedServerEvents(frames: unknown, connection?: number): { ok: true; events: RecordedEvent[]; connection: number } | { ok: false; message: string } {
  if (!Array.isArray(frames)) return { ok: false, message: 'a recording is a list of input frames' };
  const all: { c: number; k: string; t: number; d?: Uint8Array; code?: number; reason?: string }[] = [];
  // The recording's first step time on the network clock (a recording begun with a connection already open).
  let began: number | undefined;
  for (const f of frames) {
    if (!isPlainObject(f)) continue;
    if (began === undefined && typeof f['netTime'] === 'number') began = f['netTime'];
    if (!Array.isArray(f['net'])) continue;
    for (const e of f['net'] as unknown[]) if (isPlainObject(e) && Number.isSafeInteger(e['c']) && typeof e['k'] === 'string' && typeof e['t'] === 'number') all.push(e as never);
  }
  const c = connection ?? all.reduce((m, e) => Math.min(m, e.c), Number.POSITIVE_INFINITY);
  const mine = all.filter((e) => e.c === c);
  // Times count from the connection's open; one open before the recording began counts from the recording's start.
  const open = mine.find((e) => e.k === 'open') ?? (began !== undefined && mine.length > 0 ? { t: began } : undefined);
  if (open === undefined) return { ok: false, message: connection === undefined ? 'the recording holds no network connection' : `connection ${connection} is not in the recording` };
  const events: RecordedEvent[] = [];
  for (const e of mine) {
    if (e.k === 'message' && e.d instanceof Uint8Array) events.push({ at: Math.max(0, e.t - open.t), k: 'message', d: e.d });
    else if (e.k === 'close') {
      events.push({ at: Math.max(0, e.t - open.t), k: 'close', ...(e.code !== undefined ? { code: e.code } : {}), ...(e.reason !== undefined ? { reason: e.reason } : {}) });
      break;
    }
  }
  return { ok: true, events, connection: c };
}

/** Listen on a free localhost port. */
async function listen(): Promise<{ wss: WebSocketServer; url: string }> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: 1 << 20 });
  await new Promise<void>((ok, fail) => {
    wss.once('listening', () => ok());
    wss.once('error', fail);
  });
  return { wss, url: `ws://127.0.0.1:${(wss.address() as { port: number }).port}/` };
}

/** A close code a server may send (else the link is cut, as a lost connection is). */
const sendableClose = (code: number | undefined): boolean => code === undefined || code === 1000 || (code >= 3000 && code <= 4999) || (code >= 1001 && code <= 1003) || (code >= 1007 && code <= 1014);

const closeServer = (wss: WebSocketServer): Promise<void> =>
  new Promise((ok) => {
    for (const c of wss.clients) c.terminate();
    wss.close(() => ok());
  });

/** Serve a recorded run's connection to every connection made to it. */
export async function startRecordingSource(events: readonly RecordedEvent[], counts: RecordingSourceCounts = { connections: 0, received: 0, sent: 0 }): Promise<Running> {
  const { wss, url } = await listen();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  wss.on('connection', (ws: WebSocket) => {
    counts.connections += 1;
    ws.on('message', () => void (counts.received += 1));
    const began = Date.now();
    let i = 0;
    // One timer at a time: each due event in turn, in the recorded order.
    const next = (): void => {
      while (i < events.length && events[i]!.at <= Date.now() - began) {
        const e = events[i++]!;
        if (ws.readyState !== ws.OPEN) return;
        if (e.k === 'message') {
          ws.send(e.d!, { binary: true });
          counts.sent += 1;
        } else if (sendableClose(e.code)) ws.close(e.code, e.reason);
        else ws.terminate();
      }
      if (i >= events.length || ws.readyState !== ws.OPEN) return;
      const t = setTimeout(() => {
        timers.delete(t);
        next();
      }, Math.max(0, events[i]!.at - (Date.now() - began)));
      timers.add(t);
    };
    next();
  });
  return {
    url,
    stop: async () => {
      for (const t of timers) clearTimeout(t);
      await closeServer(wss);
    },
  };
}

/** The mock script's thread: it loads the module and turns the socket events into its handlers' calls. */
const MOCK_WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const { pathToFileURL } = require('node:url');
const links = new Map();
const linkOf = (id) => {
  let l = links.get(id);
  if (l === undefined) {
    l = Object.freeze({ id, send: (data) => parentPort.postMessage({ k: 'send', id, data: data instanceof Uint8Array ? data : new Uint8Array(data) }), close: (code, reason) => parentPort.postMessage({ k: 'close', id, code, reason }) });
    links.set(id, l);
  }
  return l;
};
import(pathToFileURL(workerData.path).href + '?t=' + workerData.mtime).then((m) => {
  const h = m.default ?? {};
  const call = (name, ...args) => {
    try { if (typeof h[name] === 'function') h[name](...args); } catch (e) { parentPort.postMessage({ k: 'error', message: String(e && e.stack || e) }); }
  };
  parentPort.on('message', (m) => {
    if (m.k === 'open') call('open', linkOf(m.id));
    else if (m.k === 'message') call('message', linkOf(m.id), m.data);
    else if (m.k === 'close') { call('close', linkOf(m.id), m.code, m.reason); links.delete(m.id); }
  });
  parentPort.postMessage({ k: 'ready' });
}, (e) => parentPort.postMessage({ k: 'failed', message: String(e && e.stack || e) }));
`;

/** Serve a mock server script (see the module comment). `log` hears the script's errors. */
export async function startMockSource(scriptPath: string, log: (message: string) => void): Promise<Running | { failed: string }> {
  const worker = new Worker(MOCK_WORKER, { eval: true, workerData: { path: scriptPath, mtime: statSync(scriptPath).mtimeMs } });
  const ready = await new Promise<string | null>((ok) => {
    worker.once('message', (m: { k: string; message?: string }) => ok(m.k === 'ready' ? null : (m.message ?? 'the script did not load')));
    worker.once('error', (e) => ok(e.message));
  });
  if (ready !== null) {
    await worker.terminate();
    return { failed: ready.slice(0, 512) };
  }
  const { wss, url } = await listen();
  const sockets = new Map<number, WebSocket>();
  let serial = 0;
  worker.on('message', (m: { k: string; id?: number; data?: Uint8Array; code?: number; reason?: string; message?: string }) => {
    const ws = m.id !== undefined ? sockets.get(m.id) : undefined;
    if (m.k === 'send') {
      if (ws !== undefined && ws.readyState === ws.OPEN) ws.send(m.data!, { binary: true });
    } else if (m.k === 'close' && ws !== undefined) {
      if (sendableClose(m.code)) ws.close(m.code, m.reason);
      else ws.terminate();
    } else if (m.k === 'error') log(`net mock: ${String(m.message)}`.slice(0, 512));
  });
  worker.on('error', (e) => {
    log(`net mock stopped: ${e.message}`.slice(0, 512));
    for (const ws of sockets.values()) ws.close(1011, 'the mock server failed');
  });
  wss.on('connection', (ws: WebSocket) => {
    const id = ++serial;
    sockets.set(id, ws);
    worker.postMessage({ k: 'open', id });
    ws.on('message', (d: Buffer) => worker.postMessage({ k: 'message', id, data: new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength)) }));
    ws.on('close', (code: number, reason: Buffer) => {
      sockets.delete(id);
      worker.postMessage({ k: 'close', id, code, reason: reason.toString() });
    });
  });
  return {
    url,
    stop: async () => {
      await closeServer(wss);
      await worker.terminate();
    },
  };
}

/** The test servers of every play that asked for them. */
export class NetSourceHost {
  private readonly plays = new Map<string, Running[]>();

  constructor(private readonly log: (message: string) => void) {}

  /**
   * Start a play's sources (`live` ones need nothing): the addresses Play takes for those endpoints, or why not (an
   * undeclared endpoint, a missing or unreadable file, a script that does not load). Nothing is left running on a
   * failure.
   */
  async start(playSessionId: string, projectDir: string | null, sources: Readonly<Record<string, NetEndpointSource>>, declared: readonly string[]): Promise<{ ok: true; addresses: Record<string, string> } | { ok: false; error: SessionError }> {
    const running: Running[] = [];
    const addresses: Record<string, string> = {};
    const fail = async (error: SessionError): Promise<{ ok: false; error: SessionError }> => {
      await Promise.all(running.map((r) => r.stop()));
      return { ok: false, error };
    };
    for (const [id, s] of Object.entries(sources)) {
      if (!declared.includes(id)) return fail(bad(id, `options.net names "${id}", which the project does not declare (Project Settings → Network)`));
      if (s.source === 'live') continue;
      if (projectDir === null) return fail(bad(id, `options.net.${id}: the project has no game folder to read ${s.source === 'recording' ? s.file : s.script} from`));
      const path = join(projectDir, s.source === 'recording' ? s.file : s.script);
      let size: number;
      try {
        size = statSync(path).size;
      } catch {
        return fail(bad(id, `options.net.${id}: no file ${s.source === 'recording' ? s.file : s.script} in the game folder`));
      }
      if (s.source === 'recording') {
        if (size > NET_SOURCE_RECORDING_MAX_BYTES) return fail(bad(id, `options.net.${id}: the recording is over ${NET_SOURCE_RECORDING_MAX_BYTES} bytes`));
        let frames: unknown;
        try {
          frames = recordingFileParts(parseBytesJson(readFileSync(path, 'utf8'))).frames;
        } catch (e) {
          return fail(bad(id, `options.net.${id}: the recording is not recording JSON (${e instanceof Error ? e.message : String(e)})`.slice(0, 512)));
        }
        const ev = recordedServerEvents(frames, s.connection);
        if (!ev.ok) return fail(bad(id, `options.net.${id}: ${ev.message}`));
        const r = await startRecordingSource(ev.events);
        running.push(r);
        addresses[id] = r.url;
      } else {
        const r = await startMockSource(path, (m) => this.log(`${playSessionId} ${id}: ${m}`));
        if ('failed' in r) return fail(bad(id, `options.net.${id}: the mock script did not load: ${r.failed}`));
        running.push(r);
        addresses[id] = r.url;
      }
    }
    if (running.length > 0) this.plays.set(playSessionId, running);
    return { ok: true, addresses };
  }

  /** The play ended: its sources stop. */
  stop(playSessionId: string): void {
    const running = this.plays.get(playSessionId);
    if (running === undefined) return;
    this.plays.delete(playSessionId);
    for (const r of running) void r.stop();
  }

  /** The backend stops. */
  dispose(): void {
    for (const id of [...this.plays.keys()]) this.stop(id);
  }
}
