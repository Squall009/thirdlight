/**
 * The game's web version, handed out at the server's own address: whoever
 * opens it in a browser gets the game's page, and the page the server to
 * join. The files are answered as a desktop build's window answers them
 * (`@thirdlight/desktop-shell/serve`), with what a line over the internet
 * needs on top: a browser that has a file is told so instead of getting it
 * again, and texts travel compressed.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { nodeServeFs, serveRequest } from '@thirdlight/desktop-shell/serve';
import { BASIS_TRANSCODER_PATH, JOIN_QUERY } from '@thirdlight/shared';

/** A file named by what is in it never changes. */
const NAMED_BY_CONTENT = /[0-9a-f]{64}/;
const SMALLER_COMPRESSED = /^(?:text\/|application\/(?:json|wasm))/;

/** Answers requests for the game's folder; `build`: what all its files are of. */
export function webGame(root: string, build: string): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const options = { root, fs: nodeServeFs(), allowEval: existsSync(join(root, BASIS_TRANSCODER_PATH)) };
  const tag = `"${build}"`;
  return async (req, res) => {
    const url = req.url ?? '/';
    // The page is told to join the server it came from.
    if (url === '/') return void res.writeHead(302, { location: `/?${JOIN_QUERY}`, 'cache-control': 'no-store' }).end();
    const reading = req.method === 'GET' || req.method === 'HEAD';
    if (reading && req.headers['if-none-match'] === tag) return void res.writeHead(304, { etag: tag }).end();
    const answer = await serveRequest({ method: req.method ?? 'GET', url: `http://game${url}` }, options);
    const headers = new Headers(answer.headers);
    let { body } = answer;
    if (answer.status === 200) {
      headers.set('etag', tag);
      headers.set('cache-control', NAMED_BY_CONTENT.test(url) ? 'public, max-age=31536000, immutable' : 'no-cache');
      if (SMALLER_COMPRESSED.test(headers.get('content-type') ?? '')) {
        headers.set('vary', 'accept-encoding');
        if (/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
          headers.set('content-encoding', 'gzip');
          headers.delete('content-length');
          body = body?.pipeThrough(new CompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>) ?? null;
        }
      }
    }
    res.writeHead(answer.status, Object.fromEntries(headers));
    if (body === null) res.end();
    else await pipeline(Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]), res);
  };
}
