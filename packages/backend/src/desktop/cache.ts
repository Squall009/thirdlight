/**
 * The Electron release a desktop build is made from: one zip per platform, downloaded once into a cache folder
 * outside the repo and outside `/tmp`, and trusted only by the SHA-256 the repo pins (`electron-pin.json`), never by
 * a list fetched beside it. A download goes to `<name>.part` and is renamed only when its hash is the pinned one; a
 * cached zip is hashed again each time it is used, while it is read, so a file changed on disk is never packaged.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** The platforms a desktop build is made for. */
export const DESKTOP_PLATFORMS = ['windows-x64', 'linux-x64'] as const;
export type DesktopPlatform = (typeof DESKTOP_PLATFORMS)[number];

/** The pinned release: its version and the SHA-256 of each platform's zip, by the zip's file name. */
export interface ElectronPin {
  readonly version: string;
  readonly files: Readonly<Record<string, string>>;
}

/** Where Electron publishes its release zips (the version's folder is `v<version>`). */
export const ELECTRON_RELEASE_BASE = 'https://github.com/electron/electron/releases/download';

const PLATFORM_ZIP_SUFFIX: Record<DesktopPlatform, string> = { 'windows-x64': 'win32-x64', 'linux-x64': 'linux-x64' };

/** Where the pin sits in the engine's tree (the one place the version is written; check-deps reads it too). */
export const ELECTRON_PIN_PATH = 'packages/backend/src/desktop/electron-pin.json';

/** The engine's pin, read from its tree (the backend runs bundled, so the file is read where the engine is installed). */
export async function readElectronPin(engineRoot: string): Promise<ElectronPin> {
  const raw = JSON.parse(await readFile(join(engineRoot, ELECTRON_PIN_PATH), 'utf8')) as { version?: unknown; files?: unknown };
  if (typeof raw.version !== 'string' || raw.files === null || typeof raw.files !== 'object') throw new Error(`${ELECTRON_PIN_PATH} is not a pin`);
  return { version: raw.version, files: raw.files as Record<string, string> };
}

/** The release zip's file name for a platform. */
export function electronZipName(version: string, platform: DesktopPlatform): string {
  return `electron-v${version}-${PLATFORM_ZIP_SUFFIX[platform]}.zip`;
}

/** The cache folder when the backend config names none: `$XDG_CACHE_HOME/thirdlight/electron`, else `~/.cache/…`. */
export function defaultDesktopCacheRoot(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env['XDG_CACHE_HOME'];
  return join(xdg !== undefined && xdg !== '' ? xdg : join(homedir(), '.cache'), 'thirdlight', 'electron');
}

export type CacheResult = { ok: true; path: string; bytes: Buffer; downloaded: boolean } | { ok: false; code: 'desktop_electron_checksum' | 'desktop_electron_download'; message: string };

export interface ElectronCacheOptions {
  readonly cacheRoot: string;
  readonly platform: DesktopPlatform;
  /** The pin to check against (the engine's, `readElectronPin`). */
  readonly pin: ElectronPin;
  /** Where the release folders are (the GitHub release by default). */
  readonly releaseBase?: string;
}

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

/**
 * The platform's Electron zip, read whole and checked against the pin: downloaded first when the cache lacks it. A
 * download or cached file whose hash is not the pinned one is deleted and refused (`desktop_electron_checksum`).
 */
export async function electronZip(opts: ElectronCacheOptions): Promise<CacheResult> {
  const pin = opts.pin;
  const name = electronZipName(pin.version, opts.platform);
  const expected = pin.files[name];
  if (expected === undefined) return { ok: false, code: 'desktop_electron_checksum', message: `the Electron pin has no hash for ${name}` };
  const dir = join(opts.cacheRoot, pin.version);
  const path = join(dir, name);
  let downloaded = false;
  const present = await stat(path).then((s) => s.isFile(), () => false);
  if (!present) {
    let pending = inFlight.get(path);
    if (pending === undefined) {
      pending = (async () => {
        await mkdir(dir, { recursive: true });
        const part = `${path}.part`;
        const got = await download(`${opts.releaseBase ?? ELECTRON_RELEASE_BASE}/v${pin.version}/${name}`, part);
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
      if ((e as { checksum?: boolean }).checksum === true) return { ok: false, code: 'desktop_electron_checksum', message };
      return { ok: false, code: 'desktop_electron_download', message: `${name} could not be downloaded: ${message}` };
    }
  }
  let read: { bytes: Buffer; sha256: string };
  try {
    read = await readHashed(path);
  } catch (e) {
    return { ok: false, code: 'desktop_electron_download', message: `${name} could not be read from the cache: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (read.sha256 !== expected) {
    await rm(path, { force: true });
    return { ok: false, code: 'desktop_electron_checksum', message: `the cached ${name} has SHA-256 ${read.sha256}; the pin says ${expected} (deleted; the next build downloads it again)` };
  }
  return { ok: true, path, bytes: read.bytes, downloaded };
}
