/**
 * How an answer's bytes go out.
 *
 * - A text is smaller on the way: it goes in the best coding its reader takes
 *   (brotli, else gzip) when its kind shrinks (scripts, JSON, wasm; pictures,
 *   sounds and models are packed already) and it is long enough to be worth
 *   it. The levels take about as long as writing the JSON itself, for a
 *   quarter of a script's bytes and less than a tenth of a long list's.
 * - A file carries its SHA-256 as `ETag`, so a browser that has it is
 *   answered in a line, and a file many requests get (the editor's and Play's
 *   scripts) is coded once, off the main thread.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { brotliCompress, brotliCompressSync, constants, gzip, gzipSync } from 'node:zlib';

/** How long a browser keeps what an address can never mean other bytes than: a year. */
export const KEPT_FOR_GOOD_S = 31_536_000;

type Coding = 'br' | 'gzip';

/** A shorter answer goes as it is: it fits a few packets either way. */
const CODED_FROM_BYTES = 4096;
const SHRINKS = /^(?:text\/|application\/(?:json|javascript|wasm)\b|image\/svg\+xml)/;
const BROTLI = { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } };
const GZIP = { level: 4 };

const shrinks = (contentType: string, size: number): boolean => size >= CODED_FROM_BYTES && SHRINKS.test(contentType);

/** The best coding of the ones made here that the request takes (null: none). */
function acceptedCoding(req: IncomingMessage): Coding | null {
  const taken = new Set<string>();
  for (const part of String(req.headers['accept-encoding'] ?? '').toLowerCase().split(',')) {
    const [name = '', ...params] = part.split(';').map((s) => s.trim());
    if (!params.some((p) => /^q=0(?:\.0*)?$/.test(p))) taken.add(name);
  }
  return taken.has('br') ? 'br' : taken.has('gzip') ? 'gzip' : null;
}

function finish(res: ServerResponse, coding: Coding | null, bytes: Uint8Array): void {
  if (coding !== null) res.setHeader('content-encoding', coding);
  res.setHeader('content-length', String(bytes.length));
  res.end(res.req.method === 'HEAD' ? undefined : bytes);
}

/** Ends an answer made for this request. */
export function sendText(res: ServerResponse, contentType: string, text: string): void {
  const bytes = Buffer.from(text);
  let coding: Coding | null = null;
  if (shrinks(contentType, bytes.length)) {
    res.setHeader('vary', 'accept-encoding');
    coding = acceptedCoding(res.req);
  }
  res.setHeader('content-type', contentType);
  finish(res, coding, coding === null ? bytes : coding === 'br' ? brotliCompressSync(bytes, BROTLI) : gzipSync(bytes, GZIP));
}

/** The coded bytes of each file, by the record that stands for it. */
const coded = new WeakMap<object, Map<Coding, Promise<Uint8Array>>>();

const codedLater = (coding: Coding, bytes: Uint8Array): Promise<Uint8Array> =>
  new Promise((resolve, reject) => {
    const done = (e: Error | null, out: Uint8Array): void => (e === null ? resolve(out) : reject(e));
    if (coding === 'br') brotliCompress(bytes, BROTLI, done);
    else gzip(bytes, GZIP, done);
  });

function codedOnce(file: object, coding: Coding, read: () => Uint8Array): Promise<Uint8Array> {
  let codings = coded.get(file);
  if (codings === undefined) coded.set(file, (codings = new Map()));
  let bytes = codings.get(coding);
  if (bytes === undefined) codings.set(coding, (bytes = codedLater(coding, read())));
  return bytes;
}

/**
 * Ends an answer with a file of `size` bytes (a 304 to a browser that has it).
 * `file` stands for these very bytes for as long as it is held; `read` is asked
 * for them only when they are needed, and nothing is set on the answer when it
 * throws.
 * The browser keeps the file for `keepS` seconds without asking (0: it asks
 * each time, by the digest it has).
 */
export function sendFileBytes(res: ServerResponse, file: { readonly digest: string; readonly contentType: string }, size: number, read: () => Uint8Array, keepS: number): void {
  const etag = `"${file.digest}"`;
  const varies = shrinks(file.contentType, size);
  const coding = varies ? acceptedCoding(res.req) : null;
  const body = etagMatches(res.req.headers['if-none-match'], etag) ? null : coding === null ? read() : codedOnce(file, coding, read);
  // The coded bytes are the same file, not the same bytes: a weak tag.
  res.setHeader('etag', coding === null ? etag : `W/${etag}`);
  res.setHeader('cache-control', keepS > 0 ? `private, max-age=${keepS}, immutable` : 'no-cache');
  if (varies) res.setHeader('vary', 'accept-encoding');
  if (body === null) {
    res.statusCode = 304;
    res.end();
    return;
  }
  res.setHeader('content-type', file.contentType);
  if (body instanceof Promise) {
    body.then((bytes) => finish(res, coding, bytes), () => {
      coded.delete(file);
      res.destroy();
    });
  } else finish(res, null, body);
}

/** Whether a request's `If-None-Match` names this entity tag (a weak or strong match, or `*`). */
export function etagMatches(header: string | string[] | undefined, etag: string): boolean {
  if (header === undefined) return false;
  const value = Array.isArray(header) ? header.join(',') : header;
  return value.split(',').some((t) => {
    const tag = t.trim();
    return tag === '*' || tag === etag || tag === `W/${etag}`;
  });
}
