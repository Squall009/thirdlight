/**
 * A stand-in for Thirdlight Studio in tests: the part of its server that
 * looks after games' assets, over real HTTP. What it would make now of each
 * delivery is what a test says it is (`makes`); how it answers, refuses and
 * keeps approvals is Studio's way. Its recipes: `studio-stand-in-recipes.ts`.
 */
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

import type { StudioFileSide } from '@thirdlight/protocol';

import { standInRecipes, type StandInRecipes } from './studio-stand-in-recipes';

export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const side = (bytes: Uint8Array): StudioFileSide => ({ sha256: sha256(bytes), bytes: bytes.length });

/** What Studio makes of one delivery now. */
export interface Making {
  readonly files?: Readonly<Record<string, Uint8Array>>;
  /** What the new receipt says, as JSON text (its numbers are to be kept as written). */
  readonly about?: string;
  readonly why?: readonly string[];
  /** It cannot be made (any more), and why. */
  readonly gone?: string;
  readonly fails?: string;
}

interface Item {
  readonly receipt: { readonly name: string; readonly kind: string; readonly files: readonly { readonly name: string; readonly sha256: string }[]; readonly made_with?: string; readonly recipe?: { readonly kind?: string } };
  readonly disk: Readonly<Record<string, StudioFileSide | null>>;
}

export interface StudioStandIn {
  readonly url: string;
  /** What it makes now, by the receipt's place in the game (absent: the same files again). */
  readonly makes: Map<string, Making>;
  /** Every request it got, as `METHOD path`. */
  readonly asked: string[];
  /** The bodies of the reports it got, as they were sent. */
  readonly reports: string[];
  /** The headers of the last request. */
  headers: IncomingMessage['headers'];
  /** Refusals told to it, by receipt. */
  readonly refusals: Map<string, string>;
  /** How many more answers say that there is something to compare. */
  comparing: number;
  /** Files it no longer keeps (made again when asked to compare). */
  readonly lost: Set<string>;
  readonly recipes: StandInRecipes;
  /** Other games it knows, and the saved recipe each of their assets is made by. */
  readonly others: Map<string, { readonly folder: string; readonly opens: readonly string[] }>;
  /** It has a Games page (false: a Studio from before it looked after games). */
  looksAfterGames: boolean;
  /** Told of each approval, before it is answered: a connector of Studio's own may be quicker than the engine. */
  onApproved: (paths: readonly string[]) => void;
  /** Stop answering, and start again at the same address. */
  stop(): Promise<void>;
  start(): Promise<void>;
}

export async function startStudioStandIn(): Promise<StudioStandIn> {
  let items: Record<string, Item> = {};
  let own = { name: '', folder: '' };
  const decisions = new Map<string, 'update' | 'leave'>();
  const files = new Map<string, Uint8Array>();

  const row = (path: string) => {
    const { receipt, disk } = items[path]!;
    const making = s.makes.get(path);
    const made = Object.entries(making?.files ?? {}).map(([name, bytes]) => ({ name, ...side(bytes) }));
    for (const b of Object.values(making?.files ?? {})) if (!s.lost.has(sha256(b))) files.set(sha256(b), b);
    const same = making?.files === undefined || JSON.stringify(made.map((f) => [f.name, f.sha256]).sort()) === JSON.stringify(receipt.files.map((f) => [f.name, f.sha256]).sort());
    const state = making?.gone !== undefined ? 'gone' : s.comparing > 0 && !same ? 'waiting' : making?.fails !== undefined ? 'failed' : same ? 'same' : 'changed';
    const after = new Map(state === 'changed' ? made.map((f) => [f.name, f]) : []);
    const names = [...new Set([...receipt.files.map((f) => f.name), ...after.keys()])];
    return {
      path, name: receipt.name, kind: receipt.kind, sort: receipt.recipe?.kind ?? null, state, opens: receipt.name,
      why: state === 'gone' ? [making!.gone!] : state === 'changed' ? (making!.why ?? ['The recipe was changed']) : [],
      error: state === 'failed' ? making!.fails! : (s.refusals.get(path) ?? null),
      files: names.map((name) => ({ name, before: disk[name] ?? null, after: after.has(name) ? { sha256: after.get(name)!.sha256, bytes: after.get(name)!.bytes } : null, shown: true })),
      edited: receipt.files.filter((f) => disk[f.name] != null && disk[f.name]!.sha256 !== f.sha256).map((f) => f.name),
      missing: receipt.files.filter((f) => disk[f.name] == null).map((f) => f.name),
      decision: state === 'changed' ? (decisions.get(path) ?? null) : null,
    };
  };
  const whole = () => {
    const rows = Object.keys(items).sort().map(row);
    const toCompare = rows.filter((r) => r.state === 'waiting').length;
    if (s.comparing > 0) s.comparing -= 1;
    return { name: 'game', items: rows, wants: [], to_compare: toCompare, watched: false };
  };

  const answer = (res: ServerResponse, status: number, body: unknown): void => {
    const bytes = body instanceof Uint8Array;
    res.writeHead(status, { 'content-type': bytes ? 'application/octet-stream' : 'application/json' });
    res.end(typeof body === 'string' || bytes ? body : JSON.stringify(body));
  };
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    const { method, url = '/' } = req;
    s.asked.push(`${method} ${url}`);
    s.headers = req.headers;
    const parts = url.split('/').slice(1).map(decodeURIComponent);
    if (url === '/health') return answer(res, 200, { ok: true, service: 'thirdlight-studio' });
    if (parts[0] === 'games' && !s.looksAfterGames) return answer(res, 404, { detail: 'Not Found' });
    if (parts[0] === 'games' && parts[1] === 'files' && method === 'GET') {
      const bytes = files.get(parts[2]!);
      return bytes === undefined ? answer(res, 404, { detail: 'This file is not kept (any more)' }) : answer(res, 200, bytes);
    }
    if (parts[0] === 'assets') {
      const r = s.recipes.handle(method!, parts, text);
      return answer(res, r.status, r.body);
    }
    if (url === '/games') return answer(res, 200, { games: [own, ...[...s.others].map(([name, { folder }]) => ({ name, folder }))] });
    if (parts[0] !== 'games' || parts[1] === undefined) return answer(res, 404, { detail: 'Not Found' });
    const other = s.others.get(parts[1]);
    if (other !== undefined) return answer(res, 200, { name: parts[1], to_compare: 0, items: other.opens.map((name) => ({ path: `${name}.studio.json`, name, kind: 'asset', state: 'same', files: [], opens: name })) });
    if (method === 'PUT') {
      s.reports.push(text);
      const told = JSON.parse(text) as { folder: string; items: Record<string, Item> };
      own = { name: parts[1], folder: told.folder };
      items = told.items;
      for (const [path, what] of decisions) if (what === 'update' && items[path] !== undefined && row(path).state === 'same') decisions.delete(path);
      return answer(res, 200, whole());
    }
    if (parts[2] === 'order') {
      const ready = [...decisions].filter(([path, what]) => what === 'update' && row(path).state === 'changed').map(([path]) => {
        const made = s.makes.get(path)!;
        return `{"path":${JSON.stringify(path)},"disk":${JSON.stringify(items[path]!.disk)},"files":${JSON.stringify(Object.entries(made.files!).map(([name, b]) => ({ name, ...side(b) })))},"about":${made.about ?? JSON.stringify({ kind: 'asset', name: items[path]!.receipt.name })}}`;
      });
      return answer(res, 200, `{"look":false,"preparing":0,"ready":[${ready.join(',')}]}`);
    }
    const body = (text === '' ? {} : JSON.parse(text)) as { paths?: string[] | Record<string, string>; what?: 'update' | 'leave' | null };
    if (parts[2] === 'refused') for (const [path, why] of Object.entries(body.paths as Record<string, string>)) (decisions.delete(path), s.refusals.set(path, `Not updated: ${why}`));
    else if (parts[2] === 'compare') s.lost.clear();
    else if (parts[2] === 'decide') {
      const paths = body.paths as string[];
      const odd = paths.find((p) => row(p).state !== 'changed');
      if (odd !== undefined && body.what !== null) return answer(res, 409, { detail: `${items[odd]!.receipt.name} is not known to be out of date (any more); look again` });
      for (const p of paths) if (body.what == null) decisions.delete(p); else (s.refusals.delete(p), decisions.set(p, body.what));
      if (body.what === 'update') s.onApproved(paths);
    }
    answer(res, 200, whole());
  };

  let server = createServer();
  let port = 0;
  const start = async (): Promise<void> => {
    server = createServer((req, res) => void handle(req, res));
    await new Promise<void>((go) => server.listen(port, '127.0.0.1', go));
    port = (server.address() as { port: number }).port;
  };
  const s: StudioStandIn = {
    get url() {
      return `http://127.0.0.1:${port}`;
    },
    makes: new Map(),
    asked: [],
    reports: [],
    headers: {},
    refusals: new Map(),
    comparing: 0,
    looksAfterGames: true,
    lost: new Set(),
    recipes: standInRecipes(),
    others: new Map(),
    onApproved: () => undefined,
    start,
    stop: () => new Promise((go) => {
      server.closeAllConnections();
      server.close(() => go());
    }),
  };
  await start();
  return s;
}
