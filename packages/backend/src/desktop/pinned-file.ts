/**
 * A file of somebody else's release that a build is made from (Electron,
 * Node): downloaded once into a cache folder outside the repo and outside
 * `/tmp`, and trusted only by the SHA-256 the repo pins, never by a list
 * fetched beside it. A download goes to `<name>.part` and is renamed only when
 * its hash is the pinned one; a cached file is hashed again each time it is
 * used, while it is read, so a file changed on disk is never packed.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** A pinned release: its version and the SHA-256 of each file of it, by the file's name. */
export interface ReleasePin {
  readonly version: string;
  readonly files: Readonly<Record<string, string>>;
}

/** A pin, read from the engine's tree (the backend runs bundled, so the file is read where the engine is installed). */
export async function readReleasePin(engineRoot: string, path: string): Promise<ReleasePin> {
  const raw = JSON.parse(await readFile(join(engineRoot, path), 'utf8')) as { version?: unknown; files?: unknown };
  if (typeof raw.version !== 'string' || raw.files === null || typeof raw.files !== 'object') throw new Error(`${path} is not a pin`);
  return { version: raw.version, files: raw.files as Record<string, string> };
}

/** The cache folder of a release when the backend config names none: `$XDG_CACHE_HOME/thirdlight/<what>`, else `~/.cache/…`. */
export function releaseCacheRoot(what: string, env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env['XDG_CACHE_HOME'];
  return join(xdg !== undefined && xdg !== '' ? xdg : join(homedir(), '.cache'), 'thirdlight', what);
}

/** `checksum`: its hash is not the pinned one (it is deleted); `download`: it could not be had or read. */
export type PinnedFileResult = { ok: true; path: string; bytes: Buffer; downloaded: boolean } | { ok: false; code: 'checksum' | 'download'; message: string };

/** Read a file whole and hash it on the way, chunk by chunk (no one long blocking hash of 150 MB). */
async function readHashed(path: string): Promise<{ bytes: Buffer; sha256: string }> {
  const size = (await stat(path)).size;
  const bytes = Buffer.allocUnsafe(size);
  const hash = createHash('sha256');
  let at = 0;
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
    if (at + chunk.length > size) throw new Error(`${path} grew while it was read`);
    chunk.copy(bytes, at);
    hash.update(chunk);
    at += chunk.length;
  }
  if (at !== size) throw new Error(`${path} shrank while it was read`);
  return { bytes, sha256: hash.digest('hex') };
}

/** Download `url` to `part`, hashing the bytes as they are written. A cut transfer throws and leaves `part`. */
async function download(url: string, part: string): Promise<string> {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok || res.body === null) throw new Error(`${url} answered ${res.status}`);
  const hash = createHash('sha256');
  const tap = new Transform({
    transform(chunk: Buffer, _enc, done) {
      hash.update(chunk);
      done(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), tap, createWriteStream(part));
  return hash.digest('hex');
}

// One download per file at a time: a second build asking meanwhile waits for the first.
const inFlight = new Map<string, Promise<void>>();

/** The file `name` of `pin`'s release, read whole and checked against the pin: downloaded from `url` to `path` first when it is not there. */
export async function pinnedFile(pin: ReleasePin, name: string, url: string, path: string): Promise<PinnedFileResult> {
  const expected = pin.files[name];
  if (expected === undefined) return { ok: false, code: 'checksum', message: `the pin of ${pin.version} has no hash for ${name}` };
  let downloaded = false;
  const present = await stat(path).then((s) => s.isFile(), () => false);
  if (!present) {
    let pending = inFlight.get(path);
    if (pending === undefined) {
      pending = (async () => {
        await mkdir(dirname(path), { recursive: true });
        const part = `${path}.part`;
        const got = await download(url, part);
        if (got !== expected) {
          await rm(part, { force: true });
          throw Object.assign(new Error(`${name} downloaded with SHA-256 ${got}; the pin says ${expected}`), { checksum: true });
        }
        await rename(part, path);
      })().finally(() => inFlight.delete(path));
      inFlight.set(path, pending);
      downloaded = true;
    }
    try {
      await pending;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if ((e as { checksum?: boolean }).checksum === true) return { ok: false, code: 'checksum', message };
      return { ok: false, code: 'download', message: `${name} could not be downloaded: ${message}` };
    }
  }
  let read: { bytes: Buffer; sha256: string };
  try {
    read = await readHashed(path);
  } catch (e) {
    return { ok: false, code: 'download', message: `${name} could not be read from the cache: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (read.sha256 !== expected) {
    await rm(path, { force: true });
    return { ok: false, code: 'checksum', message: `the cached ${name} has SHA-256 ${read.sha256}; the pin says ${expected} (deleted; the next build downloads it again)` };
  }
  return { ok: true, path, bytes: read.bytes, downloaded };
}
