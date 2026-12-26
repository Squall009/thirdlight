/**
 * A desktop build: a published export, byte for byte, inside the pinned Electron release with the desktop shell.
 * Windows gets a zip (`<Game>/<Game>.exe`), Linux and the Steam Deck a tar.gz that keeps file modes
 * (`<game>/<game>`, `run.sh`). Electron's zip is never unpacked on disk: its entries are copied straight into the
 * output (raw, CRC and all, zip to zip; inflated as a stream, zip to tar.gz). The game's files are checked against
 * the export's recorded `outputDigest` before one is copied, and the shell's own files get a small scan of their
 * own; the game scan is the export's and is not run again. Nothing here holds the event loop for long: hashing and
 * inflating go chunk by chunk, deflating on the thread pool.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createInflateRaw } from 'node:zlib';
import { digestEmittedClosure, EXPORT_FILES_OUTSIDE_DIGEST, textPatternCounts } from '@thirdlight/exporter';
import { BASIS_TRANSCODER_PATH } from '@thirdlight/shared';
import { zipEntries, zipRaw, type ZipEntry } from '../zip-read';
import { deflatedPayload, fileZipSink, ZipWriter } from '../zip-write';
import { writeTarGz, type TarEntry } from './tar-write';
import type { DesktopPlatform } from './cache';
import { DESKTOP_BUILD_DIR, desktopBuildName } from './prune';
import { desktopEntryText, flagsText, gameNames, readmeText, runShText, type GameNames } from './texts';

/** What the scan of the shell's files looks for besides web addresses: the backend's own origins and tokens. */
export interface ShellScanPatterns {
  readonly authoringOrigin: string;
  readonly previewOrigin: string;
  readonly tokenValues: readonly string[];
}

export interface DesktopBuildInput {
  readonly platform: DesktopPlatform;
  /** The pinned Electron zip for the platform, read whole (and checked against its pin). */
  readonly electronZip: Uint8Array;
  /** The export root and the published export folder's name in it (`<projectId>@r<revision>`). */
  readonly exportRoot: string;
  readonly exportDir: string;
  readonly projectName: string;
  /** The desktop shell's built bundle (`main.cjs`). */
  readonly shellBundle: string;
  readonly scan: ShellScanPatterns;
}

export type DesktopBuildResult = { ok: true; file: string; bytes: number } | { ok: false; code: DesktopBuildCode; message: string };
export type DesktopBuildCode = 'desktop_export_mismatch' | 'desktop_shell_forbidden_content' | 'desktop_electron_unreadable' | 'desktop_build_failed';

/**
 * Web addresses the shell may hold: its own deny-list of the schemes a game may not reach. Electron's release
 * address is the packager's, never in the shell.
 */
const SHELL_URL_ALLOWLIST = ['http://*/*', 'https://*/*'];
/** The shell bundle names the `app.json` version it reads here (the packager writes the same). */
const SHELL_VERSION_RE = /\bvar SHELL_VERSION = (\d+);/;
/** Electron's default app, which a packaged app does not use. */
const DEFAULT_APP = 'resources/default_app.asar';
/** Chromium's sandbox helper: 0755 (SUID does nothing without root ownership, which an unpacked folder lacks). */
const CHROME_SANDBOX = 'chrome-sandbox';
const EXECUTABLE = 0o755;
const PLAIN = 0o644;

class BuildRefused extends Error {
  constructor(readonly code: DesktopBuildCode, message: string) {
    super(message);
  }
}

/** Why the shell's files may not ship (null: they may): an origin, a token or a web address outside the allowlist. */
export function shellScanProblem(files: readonly { name: string; text: string }[], p: ShellScanPatterns): string | null {
  for (const f of files) {
    const c = textPatternCounts(f.text, { authoringOrigin: p.authoringOrigin, previewOrigin: p.previewOrigin, tokenValues: p.tokenValues });
    if (c.a > 0) return `${f.name} holds the authoring origin`;
    if (c.b > 0) return `${f.name} holds the preview origin`;
    if (c.i > 0) return `${f.name} holds a token value`;
    const urls = f.text.split('http://').length + f.text.split('https://').length - 2 - SHELL_URL_ALLOWLIST.reduce((n, u) => n + f.text.split(u).length - 1, 0);
    if (urls > 0) return `${f.name} holds ${urls} web address(es) outside the shell's allowlist`;
  }
  return null;
}

async function sha256File(path: string): Promise<{ digest: string; bytes: number }> {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { digest: hash.digest('hex'), bytes };
}

async function walk(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const r = rel === '' ? e.name : `${rel}/${e.name}`;
    if (e.isDirectory()) out.push(...(await walk(join(dir, e.name), r)));
    else if (e.isFile()) out.push(r);
    else throw new BuildRefused('desktop_export_mismatch', `the export holds ${r}, which is neither a file nor a folder`);
  }
  return out;
}

/** What the build needs of the export: its record, and its files once they are proven to be the recorded ones. */
interface CheckedExport {
  readonly projectId: string;
  readonly revision: number;
  readonly buildId: string;
  readonly debug: boolean;
  /** The export ships three's Basis transcoder, which needs `'unsafe-eval'` in the shell's policy. */
  readonly basis: boolean;
  /** Every file of the folder (relative, sorted) with its size. */
  readonly files: { rel: string; bytes: number }[];
}

/** Read the export's record and prove its files are the ones it recorded (its `outputDigest`). */
async function checkExport(dir: string): Promise<CheckedExport> {
  let meta: { projectId?: unknown; revision?: unknown; outputDigest?: unknown; manifest?: { buildId?: unknown } };
  let manifest: { settings?: Record<string, unknown> };
  try {
    meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8')) as typeof meta;
    manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as typeof manifest;
  } catch (e) {
    throw new BuildRefused('desktop_export_mismatch', `the export's meta.json or manifest.json cannot be read: ${e instanceof Error ? e.message : String(e)}`);
  }
  const { projectId, revision, outputDigest } = meta;
  const buildId = meta.manifest?.buildId;
  if (typeof projectId !== 'string' || typeof revision !== 'number' || typeof outputDigest !== 'string' || typeof buildId !== 'string') {
    throw new BuildRefused('desktop_export_mismatch', "the export's meta.json lacks its projectId, revision, buildId or outputDigest");
  }
  const files: { rel: string; bytes: number }[] = [];
  const rows: { path: string; digest: string; byteLength: number }[] = [];
  for (const rel of await walk(dir)) {
    if (EXPORT_FILES_OUTSIDE_DIGEST.includes(rel)) {
      files.push({ rel, bytes: (await stat(join(dir, rel))).size });
      continue;
    }
    const h = await sha256File(join(dir, rel));
    files.push({ rel, bytes: h.bytes });
    rows.push({ path: rel, digest: h.digest, byteLength: h.bytes });
  }
  const found = digestEmittedClosure(rows);
  if (found !== outputDigest) throw new BuildRefused('desktop_export_mismatch', `the export's files are not the ones it recorded (digest ${found.slice(0, 12)}…, recorded ${outputDigest.slice(0, 12)}…)`);
  return { projectId, revision, buildId, debug: manifest.settings?.['debug_console'] === 1, basis: files.some((f) => f.rel === BASIS_TRANSCODER_PATH), files };
}

/** The shell's files of a build, beside the program and in `resources/app`, by their path under the top folder. */
function shellFiles(platform: DesktopPlatform, names: GameNames, ex: CheckedExport, bundle: string): { name: string; text: string; mode: number }[] {
  const version = SHELL_VERSION_RE.exec(bundle);
  if (version === null) throw new BuildRefused('desktop_build_failed', 'the shell bundle does not name the app.json version it reads');
  const app = { projectId: ex.projectId, name: names.display, revision: ex.revision, buildId: ex.buildId, debug: ex.debug, allowEval: ex.basis, shellVersion: Number(version[1]) };
  const pkg = { name: ex.projectId, productName: names.display, version: `1.0.${ex.revision}`, private: true, main: 'main.cjs' };
  const files = [
    { name: 'resources/app/main.cjs', text: bundle, mode: PLAIN },
    { name: 'resources/app/package.json', text: `${JSON.stringify(pkg, null, 2)}\n`, mode: PLAIN },
    { name: 'resources/app/app.json', text: `${JSON.stringify(app, null, 2)}\n`, mode: PLAIN },
    { name: 'flags.txt', text: flagsText(platform), mode: PLAIN },
    { name: 'README.txt', text: readmeText(platform, names, ex.projectId, ex.revision), mode: PLAIN },
  ];
  if (platform === 'linux-x64') {
    files.push({ name: 'run.sh', text: runShText(names.file), mode: EXECUTABLE }, { name: `${names.file}.desktop.in`, text: desktopEntryText(names), mode: PLAIN });
  }
  return files;
}

/** The Electron entries a build copies, with their names in the build (the program renamed, the default app left out). */
function electronEntries(zip: Uint8Array, platform: DesktopPlatform, names: GameNames): { entry: ZipEntry; name: string; mode: number }[] {
  const listed = zipEntries(zip);
  if (!listed.ok) throw new BuildRefused('desktop_electron_unreadable', `the Electron zip cannot be read: ${listed.message}`);
  const program = platform === 'windows-x64' ? 'electron.exe' : 'electron';
  const out: { entry: ZipEntry; name: string; mode: number }[] = [];
  let sawProgram = false;
  for (const entry of listed.value) {
    if (entry.name.endsWith('/') || entry.name === DEFAULT_APP) continue;
    if (entry.name.startsWith('/') || entry.name.split('/').includes('..')) throw new BuildRefused('desktop_electron_unreadable', `the Electron zip names "${entry.name}" outside its folder`);
    if (entry.method !== 0 && entry.method !== 8) throw new BuildRefused('desktop_electron_unreadable', `the Electron zip's "${entry.name}" uses compression method ${entry.method}`);
    const unixMode = (entry.externalAttrs >>> 16) & 0o7777;
    let mode = unixMode !== 0 ? unixMode : PLAIN;
    let name = entry.name;
    if (entry.name === program) {
      sawProgram = true;
      name = platform === 'windows-x64' ? `${names.display}.exe` : names.file;
      mode = EXECUTABLE;
    } else if (entry.name === CHROME_SANDBOX) mode = EXECUTABLE;
    out.push({ entry, name, mode });
  }
  if (!sawProgram) throw new BuildRefused('desktop_electron_unreadable', `the Electron zip has no ${program}`);
  return out;
}

function rawOf(zip: Uint8Array, e: ZipEntry): Uint8Array {
  const raw = zipRaw(zip, e);
  if (!raw.ok) throw new BuildRefused('desktop_electron_unreadable', raw.message);
  return raw.value;
}

async function writeWindowsZip(tmp: string, top: string, zip: Uint8Array, electron: ReturnType<typeof electronEntries>, shell: ReturnType<typeof shellFiles>, exportDir: string, game: CheckedExport['files']): Promise<void> {
  const sink = fileZipSink(tmp);
  const out = new ZipWriter(sink);
  try {
    for (const { entry, name } of electron) {
      out.add(`${top}/${name}`, { method: entry.method as 0 | 8, crc: entry.crc, size: entry.size, data: rawOf(zip, entry) });
      await sink.flush();
    }
    for (const f of shell) {
      out.add(`${top}/${f.name}`, await deflatedPayload(new TextEncoder().encode(f.text)));
      await sink.flush();
    }
    for (const f of game) {
      out.add(`${top}/resources/app/game/${f.rel}`, await deflatedPayload(await readFile(join(exportDir, f.rel))));
      await sink.flush();
    }
    out.finish();
  } finally {
    await sink.close();
  }
}

async function* linuxEntries(top: string, zip: Uint8Array, electron: ReturnType<typeof electronEntries>, shell: ReturnType<typeof shellFiles>, exportDir: string, game: CheckedExport['files']): AsyncGenerator<TarEntry> {
  for (const { entry, name, mode } of electron) {
    const raw = rawOf(zip, entry);
    let body: Uint8Array | AsyncIterable<Uint8Array> = raw;
    if (entry.method === 8) {
      const inflate = createInflateRaw();
      Readable.from([Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)]).pipe(inflate);
      body = inflate;
    }
    yield { name: `${top}/${name}`, mode, size: entry.size, body };
  }
  for (const f of shell) {
    const bytes = new TextEncoder().encode(f.text);
    yield { name: `${top}/${f.name}`, mode: f.mode, size: bytes.length, body: bytes };
  }
  for (const f of game) yield { name: `${top}/resources/app/game/${f.rel}`, mode: PLAIN, size: f.bytes, body: createReadStream(join(exportDir, f.rel)) };
}

/**
 * Make one platform's build of a published export into `<exportRoot>/desktop/`, written under a temporary name and
 * renamed into place; a build that fails leaves nothing behind.
 */
export async function assembleDesktopBuild(input: DesktopBuildInput): Promise<DesktopBuildResult> {
  const outDir = join(input.exportRoot, DESKTOP_BUILD_DIR);
  let tmp: string | null = null;
  try {
    const exportDir = join(input.exportRoot, input.exportDir);
    const ex = await checkExport(exportDir);
    const names = gameNames(input.projectName, ex.projectId);
    const shell = shellFiles(input.platform, names, ex, await readFile(input.shellBundle, 'utf8'));
    const problem = shellScanProblem(shell, input.scan);
    if (problem !== null) throw new BuildRefused('desktop_shell_forbidden_content', `the desktop shell's files may not ship: ${problem}`);
    const electron = electronEntries(input.electronZip, input.platform, names);
    const file = desktopBuildName(ex.projectId, ex.revision, input.platform);
    await mkdir(outDir, { recursive: true });
    tmp = join(outDir, `.tmp-${randomBytes(6).toString('hex')}-${file}`);
    if (input.platform === 'windows-x64') await writeWindowsZip(tmp, names.display, input.electronZip, electron, shell, exportDir, ex.files);
    else await writeTarGz(tmp, linuxEntries(names.file, input.electronZip, electron, shell, exportDir, ex.files));
    const bytes = (await stat(tmp)).size;
    await rename(tmp, join(outDir, file));
    tmp = null;
    return { ok: true, file, bytes };
  } catch (e) {
    if (e instanceof BuildRefused) return { ok: false, code: e.code, message: e.message };
    return { ok: false, code: 'desktop_build_failed', message: e instanceof Error ? e.message : String(e) };
  } finally {
    if (tmp !== null) await rm(tmp, { force: true });
  }
}
