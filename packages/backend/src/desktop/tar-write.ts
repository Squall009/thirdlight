/**
 * A ustar writer into a gzip file, for the Linux desktop build: a tar keeps each file's mode, so the program and
 * `run.sh` unpack executable. Plain Node: headers built here, gzip by zlib in a stream pipeline (never on the event
 * loop as one blocking call), entry bodies streamed in. A path that ustar cannot hold (over 100 bytes with no split
 * into a 155-byte prefix and a 100-byte name) is refused by name, never cut.
 */
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';

const BLOCK = 512;
const NAME_LEN = 100;
const PREFIX_LEN = 155;
/** The ustar size field: 11 octal digits. */
const MAX_SIZE = 0o77777777777;

/** One entry of the archive. */
export interface TarEntry {
  /** Forward-slash path inside the archive; a directory ends with `/`. */
  readonly name: string;
  /** Permission bits (e.g. 0o755). */
  readonly mode: number;
  /** A file's size in bytes (0 for a directory). */
  readonly size: number;
  /** The file's bytes, whole or as a stream of exactly `size` bytes; none for a directory. */
  readonly body?: Uint8Array | AsyncIterable<Uint8Array>;
}

/** Split a path into ustar's prefix and name fields, or explain why it does not fit. */
export function tarNameSplit(path: string): { ok: true; prefix: string; name: string } | { ok: false; message: string } {
  const bytes = Buffer.byteLength(path, 'utf8');
  if (bytes <= NAME_LEN) return { ok: true, prefix: '', name: path };
  // The last slash that leaves both parts in their fields (a directory's trailing slash is part of its name).
  const body = path.endsWith('/') ? path.slice(0, -1) : path;
  for (let i = body.lastIndexOf('/'); i > 0; i = body.lastIndexOf('/', i - 1)) {
    const prefix = path.slice(0, i);
    const name = path.slice(i + 1);
    if (Buffer.byteLength(prefix, 'utf8') <= PREFIX_LEN && Buffer.byteLength(name, 'utf8') <= NAME_LEN && name !== '') return { ok: true, prefix, name };
    if (Buffer.byteLength(name, 'utf8') > NAME_LEN) break;
  }
  return { ok: false, message: `tar: "${path}" is ${bytes} bytes; ustar holds a 155-byte folder and a 100-byte name` };
}

function field(buf: Buffer, at: number, len: number, text: string): void {
  buf.write(text, at, len, 'utf8');
}

function octal(n: number, len: number): string {
  return `${n.toString(8).padStart(len - 1, '0')}\0`;
}

/** The 512-byte ustar header of an entry (`mtime` in seconds). */
export function tarHeader(e: TarEntry, mtime: number): Buffer {
  const split = tarNameSplit(e.name);
  if (!split.ok) throw new Error(split.message);
  if (e.size < 0 || e.size > MAX_SIZE) throw new Error(`tar: "${e.name}" is ${e.size} bytes; ustar holds at most 8 GiB`);
  const dir = e.name.endsWith('/');
  const h = Buffer.alloc(BLOCK);
  field(h, 0, NAME_LEN, split.name);
  field(h, 100, 8, octal(e.mode & 0o7777, 8));
  field(h, 108, 8, octal(0, 8));
  field(h, 116, 8, octal(0, 8));
  field(h, 124, 12, octal(dir ? 0 : e.size, 12));
  field(h, 136, 12, octal(Math.max(0, Math.floor(mtime)), 12));
  field(h, 148, 8, '        ');
  field(h, 156, 1, dir ? '5' : '0');
  field(h, 257, 6, 'ustar\0');
  field(h, 263, 2, '00');
  field(h, 345, PREFIX_LEN, split.prefix);
  let sum = 0;
  for (const b of h) sum += b;
  field(h, 148, 8, `${sum.toString(8).padStart(6, '0')}\0 `);
  return h;
}

async function* tarChunks(entries: Iterable<TarEntry> | AsyncIterable<TarEntry>, mtime: number): AsyncGenerator<Uint8Array> {
  for await (const e of entries) {
    yield tarHeader(e, mtime);
    if (e.name.endsWith('/')) continue;
    let n = 0;
    if (e.body instanceof Uint8Array) {
      n = e.body.length;
      yield e.body;
    } else if (e.body !== undefined) {
      for await (const c of e.body) {
        n += c.length;
        yield c;
      }
    }
    if (n !== e.size) throw new Error(`tar: "${e.name}" gave ${n} bytes, its header says ${e.size}`);
    const pad = (BLOCK - (n % BLOCK)) % BLOCK;
    if (pad > 0) yield Buffer.alloc(pad);
  }
  yield Buffer.alloc(BLOCK * 2);
}

/** Write `entries` as a gzip-compressed ustar file at `path`; resolves with the file's bytes written. */
export async function writeTarGz(path: string, entries: Iterable<TarEntry> | AsyncIterable<TarEntry>, mtime = 0): Promise<number> {
  const out = createWriteStream(path);
  await pipeline(Readable.from(tarChunks(entries, mtime)), createGzip(), out);
  return out.bytesWritten;
}
