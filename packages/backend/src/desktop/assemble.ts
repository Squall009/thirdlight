/**
 * A desktop build: a published export, byte for byte, inside the pinned Electron release with the desktop shell.
 * Windows gets a zip (`<Game>/<Game>.exe`, the program's name without spaces), Linux and the Steam Deck a tar.gz that keeps file modes
 * (`<game>/<game>`, `run.sh`). The game's files are checked against the export's recorded `outputDigest` before one
 * is copied, and the shell's own files get a small scan of their own; the game scan is the export's and is not run
 * again.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { digestEmittedClosure, EXPORT_FILES_OUTSIDE_DIGEST, textPatternCounts } from '@thirdlight/exporter';
import { BASIS_TRANSCODER_PATH } from '@thirdlight/shared';
import { zipEntries, zipRaw } from '../zip-read';
import { EXECUTABLE, PLAIN, textFile, writeArchive, type BuildFile } from './archive';
import type { DesktopPlatform } from './cache';
import { buildFormat, buildName, DESKTOP_BUILD_DIR, type BuildKind } from './prune';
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
  /** The port servers of the game listen at (absent: it is not played online). A game that is brings the server its player hosts with. */
  readonly onlinePort?: number;
  readonly engineRoot: string;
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

/** A build that may not be made, with the code its answer gives. */
export class BuildRefused<Code extends string = string> extends Error {
  constructor(readonly code: Code, message: string) {
    super(message);
  }
}

/** Why files the engine adds to a build may not ship (null: they may): an origin, a token or a web address outside the shell's allowlist (`addresses`: a program that holds some in its comments and messages, and reaches none of them). */
export function shellScanProblem(files: readonly { name: string; text: string; addresses?: boolean }[], p: ShellScanPatterns): string | null {
  for (const f of files) {
    const c = textPatternCounts(f.text, { authoringOrigin: p.authoringOrigin, previewOrigin: p.previewOrigin, tokenValues: p.tokenValues });
    if (c.a > 0) return `${f.name} holds the authoring origin`;
    if (c.b > 0) return `${f.name} holds the preview origin`;
    if (c.i > 0) return `${f.name} holds a token value`;
    if (f.addresses === true) continue;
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

/** What a build needs of the export: its record, and its files once they are proven to be the recorded ones. */
export interface CheckedExport {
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
export async function checkExport(dir: string): Promise<CheckedExport> {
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

/** The game server's program in the engine's tree (`npm run build` writes it; a build copies the files). */
export const GAME_SERVER_DIR = 'dist/game-server';
const GAME_SERVER_FILES = ['server.mjs', 'voxel-worker.mjs'];

/** The game server's program as a build has it, in the folder `under`. */
export async function gameServerFiles(engineRoot: string, under: string): Promise<BuildFile[]> {
  return Promise.all(GAME_SERVER_FILES.map(async (f) => ({ name: `${under}/${f}`, mode: PLAIN, from: new Uint8Array(await readFile(join(engineRoot, GAME_SERVER_DIR, f))) })));
}

/** The export's files as a build has them, in the folder `under`. */
export const gameFiles = (exportDir: string, ex: CheckedExport, under: string): BuildFile[] => ex.files.map((f) => ({ name: `${under}/${f.rel}`, mode: PLAIN, from: { path: join(exportDir, f.rel), bytes: f.bytes } }));

/**
 * Write one build of a published export into the folder of builds, under a temporary name and renamed into place: one
 * that fails leaves nothing behind.
 */
export async function publishBuild(exportRoot: string, ex: CheckedExport, kind: BuildKind, platform: string, top: string, files: Iterable<BuildFile>): Promise<{ file: string; bytes: number }> {
  const outDir = join(exportRoot, DESKTOP_BUILD_DIR);
  const file = buildName(ex.projectId, ex.revision, kind, platform);
  await mkdir(outDir, { recursive: true });
  const tmp = join(outDir, `.tmp-${randomBytes(6).toString('hex')}-${file}`);
  try {
    await writeArchive(tmp, buildFormat(platform), top, files);
    const bytes = (await stat(tmp)).size;
    await rename(tmp, join(outDir, file));
    return { file, bytes };
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** The shell's files of a build, beside the program and in `resources/app`, by their path under the top folder. */
function shellFiles(platform: DesktopPlatform, names: GameNames, ex: CheckedExport, bundle: string, onlinePort: number | undefined): { name: string; text: string; mode: number }[] {
  const version = SHELL_VERSION_RE.exec(bundle);
  if (version === null) throw new BuildRefused('desktop_build_failed', 'the shell bundle does not name the app.json version it reads');
  const app = { projectId: ex.projectId, name: names.display, revision: ex.revision, buildId: ex.buildId, debug: ex.debug, allowEval: ex.basis, online: onlinePort === undefined ? null : { port: onlinePort }, shellVersion: Number(version[1]) };
  // The game's compiled scripts are ES modules: the server beside the window imports them, and Node asks this file.
  const pkg = { name: ex.projectId, productName: names.display, version: `1.0.${ex.revision}`, private: true, ...(onlinePort === undefined ? {} : { type: 'module' }), main: 'main.cjs' };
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

/** The Electron files a build copies, with their names in the build (the program renamed, the default app left out). */
function electronFiles(zip: Uint8Array, platform: DesktopPlatform, names: GameNames): BuildFile[] {
  const listed = zipEntries(zip);
  if (!listed.ok) throw new BuildRefused('desktop_electron_unreadable', `the Electron zip cannot be read: ${listed.message}`);
  const program = platform === 'windows-x64' ? 'electron.exe' : 'electron';
  const out: BuildFile[] = [];
  let sawProgram = false;
  for (const entry of listed.value) {
    if (entry.name.endsWith('/') || entry.name === DEFAULT_APP) continue;
    if (entry.name.startsWith('/') || entry.name.split('/').includes('..')) throw new BuildRefused('desktop_electron_unreadable', `the Electron zip names "${entry.name}" outside its folder`);
    if (entry.method !== 0 && entry.method !== 8) throw new BuildRefused('desktop_electron_unreadable', `the Electron zip's "${entry.name}" uses compression method ${entry.method}`);
    const raw = zipRaw(zip, entry);
    if (!raw.ok) throw new BuildRefused('desktop_electron_unreadable', raw.message);
    const unixMode = (entry.externalAttrs >>> 16) & 0o7777;
    let mode = unixMode !== 0 ? unixMode : PLAIN;
    let { name } = entry;
    if (entry.name === program) {
      sawProgram = true;
      name = platform === 'windows-x64' ? `${names.program}.exe` : names.file;
      mode = EXECUTABLE;
    } else if (entry.name === CHROME_SANDBOX) mode = EXECUTABLE;
    out.push({ name, mode, from: { raw: raw.value, entry } });
  }
  if (!sawProgram) throw new BuildRefused('desktop_electron_unreadable', `the Electron zip has no ${program}`);
  return out;
}

/**
 * Make one platform's build of a published export into `<exportRoot>/desktop/`.
 */
export async function assembleDesktopBuild(input: DesktopBuildInput): Promise<DesktopBuildResult> {
  try {
    const exportDir = join(input.exportRoot, input.exportDir);
    const ex = await checkExport(exportDir);
    const names = gameNames(input.projectName, ex.projectId);
    const shell = shellFiles(input.platform, names, ex, await readFile(input.shellBundle, 'utf8'), input.onlinePort);
    const problem = shellScanProblem(shell, input.scan);
    if (problem !== null) throw new BuildRefused('desktop_shell_forbidden_content', `the desktop shell's files may not ship: ${problem}`);
    const server = input.onlinePort === undefined ? [] : await gameServerFiles(input.engineRoot, 'resources/app/server');
    const files = [...electronFiles(input.electronZip, input.platform, names), ...shell.map((f) => textFile(f.name, f.text, f.mode)), ...server, ...gameFiles(exportDir, ex, 'resources/app/game')];
    return { ok: true, ...(await publishBuild(input.exportRoot, ex, 'desktop', input.platform, input.platform === 'windows-x64' ? names.display : names.file, files)) };
  } catch (e) {
    if (e instanceof BuildRefused) return { ok: false, code: e.code as DesktopBuildCode, message: e.message };
    return { ok: false, code: 'desktop_build_failed', message: e instanceof Error ? e.message : String(e) };
  }
}
