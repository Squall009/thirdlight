/**
 * One request for the game's folder → one response. The desktop window loads the game from this handler only, so
 * it is where the build's headers live: cross-origin isolation (the simulation worker shares memory with the page
 * only when isolated), no type sniffing, and a content security policy that lets the game load nothing but its own
 * files, its workers and decoders' blob and data URLs, and its own sockets. A game that is played online asks at one
 * address more, for hosting and for the games on the local network (hosting.ts), and every game at one for its window
 * (game-window.ts).
 *
 * Pure over an injected file reader, so the same function serves the boot check's export over HTTP in Node and the
 * `tlgame://` scheme inside Electron. It never serves a path that resolves outside the root, symlinks included.
 */
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';

import { DESKTOP_ONLINE_PATH, DESKTOP_WINDOW_PATH, type DesktopOnlineState, type DesktopWindowState } from '@thirdlight/shared';

/** What a build's page may do beyond every build's. */
export interface PageRules {
  /**
   * It ships three's Basis transcoder (Emscripten embind), which every KTX2 texture goes through: that builds functions
   * at run time, and its worker inherits the page's policy. Scripts still come from the game's own folder only.
   */
  readonly allowEval: boolean;
  /** It is played online: most servers people run for each other have no certificate, so it may open plain sockets too. */
  readonly online: boolean;
}

/** The policy a desktop build's page runs under (blob workers and images for the loaders, data fonts for the UI layer). */
export function shellCsp({ allowEval, online }: PageRules): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval'${allowEval ? " 'unsafe-eval'" : ''}`,
    "worker-src 'self' blob:",
    `connect-src 'self' blob: data: wss:${online ? ' ws:' : ''}`,
    "img-src 'self' data: blob:",
    "media-src 'self' blob: data:",
    "font-src 'self' data: blob:",
    "style-src 'self' 'unsafe-inline'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-src 'none'",
  ].join('; ');
}

/** Sent on every answer, refusals included, so an error page is held to the same rules as the game. */
export function shellHeaders(rules: PageRules): Readonly<Record<string, string>> {
  return {
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-embedder-policy': 'require-corp',
    'cross-origin-resource-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
    'content-security-policy': shellCsp(rules),
  };
}

/** Content types by extension; anything else is `application/octet-stream` (nosniff keeps it from running). */
export const SHELL_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.map': 'application/json',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.woff2': 'font/woff2',
  '.ktx2': 'image/ktx2',
  '.bin': 'application/octet-stream',
  '.glb': 'model/gltf-binary',
});

/** What the handler needs of a file system. */
export interface ServeFs {
  /** The path with every symlink resolved, or null when it does not exist. */
  realpath(path: string): Promise<string | null>;
  /** What is at a (resolved) path. */
  kind(path: string): Promise<{ kind: 'file'; size: number } | { kind: 'dir' } | null>;
  /** A file's bytes as a stream (read as the response is sent, never whole in memory). */
  open(path: string): ReadableStream<Uint8Array>;
}

/** The real file system. */
export function nodeServeFs(): ServeFs {
  return {
    realpath: async (p) => {
      try {
        return await realpath(p);
      } catch {
        return null;
      }
    },
    kind: async (p) => {
      try {
        const st = await stat(p);
        if (st.isFile()) return { kind: 'file', size: st.size };
        return st.isDirectory() ? { kind: 'dir' } : null;
      } catch {
        return null;
      }
    },
    open: (p) => Readable.toWeb(createReadStream(p)) as unknown as ReadableStream<Uint8Array>,
  };
}

export interface ServeOptions {
  /** The game's folder. */
  root: string;
  fs: ServeFs;
  /** The build ships three's Basis transcoder (`PageRules.allowEval`). */
  allowEval: boolean;
  /** The game is played online: what answers its page's questions about it (`Hosting.ask`). */
  online?: (query: string) => DesktopOnlineState;
  /** What answers the page's questions about its window, and changes it (`GameWindow.ask`). */
  window?: (query: string) => DesktopWindowState;
  /** When set, a request for another host is not found (the desktop origin's host is fixed). */
  host?: string;
}

/** A request as both Electron's protocol handler and the boot check's server see it. */
export interface ServeRequest {
  readonly method: string;
  readonly url: string;
}

function answer(o: ServeOptions, status: number, extra: Record<string, string> = {}, body: ReadableStream<Uint8Array> | string | null = null): Response {
  return new Response(body, { status, headers: { ...shellHeaders({ allowEval: o.allowEval, online: o.online !== undefined }), ...extra } });
}

/** The content type for a file name. */
export function shellContentType(name: string): string {
  return SHELL_TYPES[extname(name).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * The file under `root` a request names, or null (not found). Refused: an undecodable path, a NUL, a path that
 * resolves empty, absolute or above the root, and (after symlinks) one that leaves the real root.
 */
export async function resolveServed(urlPath: string, root: string, fs: ServeFs): Promise<{ path: string; size: number } | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const wanted = decoded === '/' || decoded === '' ? 'index.html' : decoded.replace(/^[/\\]+/, '');
  if (wanted === '' || isAbsolute(wanted)) return null;
  const target = resolve(root, wanted);
  const rel = relative(root, target);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null;
  const realRoot = await fs.realpath(root);
  const real = await fs.realpath(target);
  if (realRoot === null || real === null || !real.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep)) return null;
  const what = await fs.kind(real);
  if (what === null || what.kind !== 'file') return null;
  return { path: real, size: what.size };
}

/** Answer one request for the game's folder: GET and HEAD of a file inside it; every answer carries the headers. */
export async function serveRequest(req: ServeRequest, o: ServeOptions): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return answer(o, 405, { allow: 'GET, HEAD' });
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    return answer(o, 404);
  }
  if (o.host !== undefined && url.host !== o.host) return answer(o, 404);
  const asked = url.pathname === `/${DESKTOP_ONLINE_PATH}` ? o.online : url.pathname === `/${DESKTOP_WINDOW_PATH}` ? o.window : undefined;
  if (asked !== undefined) {
    if (req.method !== 'GET') return answer(o, 405, { allow: 'GET' });
    return answer(o, 200, { 'content-type': SHELL_TYPES['.json']!, 'cache-control': 'no-store' }, JSON.stringify(asked(url.search)));
  }
  const file = await resolveServed(url.pathname, o.root, o.fs);
  if (file === null) return answer(o, 404);
  const headers = { 'content-type': shellContentType(file.path), 'content-length': String(file.size) };
  return answer(o, 200, headers, req.method === 'HEAD' ? null : o.fs.open(file.path));
}
