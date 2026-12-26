/**
 * Test fixtures for desktop builds: a small stand-in for an Electron release zip (a few files named as the real
 * ones are, with their unix modes on Linux), a published export folder whose `meta.json` records its real digest,
 * and a ustar reader to read a Linux build back. The real releases are 120–160 MB and never used in tests.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { digestEmittedClosure } from '@thirdlight/exporter';
import { BASIS_TRANSCODER_PATH } from '@thirdlight/shared';
import type { ServerPlatform } from '@thirdlight/protocol';
import { GAME_SERVER_DIR } from './assemble';
import { electronZipName, type DesktopPlatform, type ElectronPin } from './cache';
import { nodeArchiveName } from './node-release';
import type { ReleasePin } from './pinned-file';
import { writeTarGz } from './tar-write';
import { deflatedPayload, memoryZipSink, storedPayload, ZipWriter } from '../zip-write';

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

/** The stand-in release's files per platform: name, mode (Linux only) and bytes. */
export function fakeElectronFiles(platform: DesktopPlatform): { name: string; mode?: number; bytes: Uint8Array }[] {
  const fill = (n: number, seed: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * seed + (i >> 7)) & 0xff);
  if (platform === 'windows-x64') {
    return [
      { name: 'electron.exe', bytes: fill(70_000, 13) },
      { name: 'ffmpeg.dll', bytes: fill(5_000, 7) },
      { name: 'locales/en-US.pak', bytes: new TextEncoder().encode('en-US strings '.repeat(200)) },
      { name: 'resources/default_app.asar', bytes: fill(900, 3) },
      { name: 'LICENSE', bytes: new TextEncoder().encode('MIT\n') },
    ];
  }
  return [
    { name: 'electron', mode: 0o100755, bytes: fill(70_000, 13) },
    { name: 'chrome-sandbox', mode: 0o104755, bytes: fill(3_000, 5) },
    { name: 'chrome_crashpad_handler', mode: 0o100755, bytes: fill(2_000, 11) },
    { name: 'libffmpeg.so', mode: 0o100755, bytes: fill(5_000, 7) },
    { name: 'locales/en-US.pak', mode: 0o100644, bytes: new TextEncoder().encode('en-US strings '.repeat(200)) },
    { name: 'resources/default_app.asar', mode: 0o100644, bytes: fill(900, 3) },
    { name: 'icudtl.dat', mode: 0o100600, bytes: fill(1_200, 17) },
  ];
}

/** The stand-in release zip (deflated entries, a stored one, modes as made on unix for Linux). */
export async function fakeElectronZip(platform: DesktopPlatform): Promise<Uint8Array> {
  const sink = memoryZipSink();
  const zip = new ZipWriter(sink);
  for (const f of fakeElectronFiles(platform)) zip.add(f.name, f.name === 'LICENSE' ? storedPayload(f.bytes) : await deflatedPayload(f.bytes), f.mode);
  zip.finish();
  return sink.bytes();
}

/** A pin for the stand-in zips of `version`. */
export function fakePin(version: string, zips: Partial<Record<DesktopPlatform, Uint8Array>>): ElectronPin {
  const files: Record<string, string> = {};
  for (const [platform, bytes] of Object.entries(zips) as [DesktopPlatform, Uint8Array][]) files[electronZipName(version, platform)] = sha(bytes);
  return { version, files };
}

/** A stand-in engine tree with the game server's program in it (its files say their names). */
export function fakeEngine(root: string): string {
  mkdirSync(join(root, GAME_SERVER_DIR), { recursive: true });
  for (const f of ['server.mjs', 'voxel-worker.mjs']) writeFileSync(join(root, GAME_SERVER_DIR, f), `// ${f}\n`);
  return root;
}

/** Stand-in Node release archives in `cacheRoot`, laid out as the real ones are, and the pin for them. `node`: the program's bytes. */
export async function fakeNodeRelease(cacheRoot: string, version: string, node: Uint8Array, platforms: readonly ServerPlatform[]): Promise<ReleasePin> {
  const dir = join(cacheRoot, version);
  mkdirSync(dir, { recursive: true });
  const enc = new TextEncoder();
  const files: Record<string, string> = {};
  for (const platform of platforms) {
    const name = nodeArchiveName(version, platform);
    const top = name.replace(/\.(zip|tar\.gz)$/, '');
    const readme = enc.encode('# Node\n'.repeat(200));
    if (platform === 'windows-x64') {
      const sink = memoryZipSink();
      const zip = new ZipWriter(sink);
      for (const [f, bytes] of [['README.md', readme], ['node.exe', node], ['LICENSE', enc.encode('MIT\n')]] as const) zip.add(`${top}/${f}`, await deflatedPayload(bytes));
      zip.finish();
      writeFileSync(join(dir, name), sink.bytes());
    } else {
      const file = (f: string, mode: number, bytes: Uint8Array): { name: string; mode: number; size: number; body: Uint8Array } => ({ name: `${top}/${f}`, mode, size: bytes.length, body: bytes });
      await writeTarGz(join(dir, name), [{ name: `${top}/bin/`, mode: 0o755, size: 0 }, file('README.md', 0o644, readme), file('bin/node', 0o755, node), file('empty', 0o644, new Uint8Array(0)), file('LICENSE', 0o644, enc.encode('MIT\n')), file('share/doc', 0o644, readme)]);
    }
    files[name] = sha(readFileSync(join(dir, name)));
  }
  return { version, files };
}

/** A published export folder `<root>/<projectId>@r<revision>` whose meta.json records its files' digest. */
export function fakeExport(root: string, projectId: string, revision: number, opts: { debug?: boolean; basis?: boolean } = {}): { dir: string; files: Record<string, Uint8Array> } {
  const dirName = `${projectId}@r${revision}`;
  const dir = join(root, dirName);
  const enc = new TextEncoder();
  const files: Record<string, Uint8Array> = {
    'index.html': enc.encode('<!doctype html><meta charset="utf-8"><script type="module" src="./js/main.js"></script>\n'),
    'js/main.js': enc.encode(`console.log(${revision});\n`),
    'manifest.json': enc.encode(JSON.stringify({ projectId, revision, settings: opts.debug === true ? { debug_console: 1 } : {} })),
    'content/sha256/aa': Uint8Array.from({ length: 4_000 }, (_, i) => (i * 31) & 0xff),
  };
  if (opts.basis === true) files[BASIS_TRANSCODER_PATH] = enc.encode('var BASIS = function () {};\n');
  const rows = Object.entries(files).map(([path, bytes]) => ({ path, digest: sha(bytes), byteLength: bytes.length }));
  files['meta.json'] = enc.encode(JSON.stringify({ projectId, revision, outputDigest: digestEmittedClosure(rows), manifest: { buildId: `build-${revision}` } }));
  files['network.json'] = enc.encode('{"endpoints":{},"playerChosen":[]}\n');
  for (const [rel, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), bytes);
  }
  return { dir: dirName, files };
}

/** A small ustar reader: name (prefix + name), mode, type, size and bytes of each entry; `sumOk` per header. */
export function readTar(tar: Uint8Array): { name: string; mode: number; type: string; data: Uint8Array; sumOk: boolean; magic: string }[] {
  const out: { name: string; mode: number; type: string; data: Uint8Array; sumOk: boolean; magic: string }[] = [];
  const text = (at: number, len: number): string => Buffer.from(tar.subarray(at, at + len)).toString('utf8').replace(/\0.*$/s, '');
  let at = 0;
  while (at + 512 <= tar.length) {
    if (tar.subarray(at, at + 512).every((b) => b === 0)) break;
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += i >= 148 && i < 156 ? 32 : tar[at + i]!;
    const prefix = text(at + 345, 155);
    const name = prefix === '' ? text(at, 100) : `${prefix}/${text(at, 100)}`;
    const size = parseInt(text(at + 124, 12), 8);
    out.push({ name, mode: parseInt(text(at + 100, 8), 8), type: text(at + 156, 1), data: tar.slice(at + 512, at + 512 + size), sumOk: parseInt(text(at + 148, 8).trim(), 8) === sum, magic: text(at + 257, 6) });
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}
