/**
 * The exported game's view worker reading the build's files: the shipped bundle in a real worker thread, real files on
 * disk served over HTTP by a plain static server (no backend), and the page's own reader checking what is handed over.
 */
import { createReadStream, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createVerifiedAssetReader, type DeclaredAssetRow } from '@thirdlight/game-host';
import { sha256Hex, sha256HexAsync } from '@thirdlight/shared';
import { createModelFileReader, type ModelFileReader } from '@thirdlight/three-adapter';
import { buildSimWorkerBundle } from '../../../packages/exporter/src/export-bundle';
import { testTempBase } from '@thirdlight/backend/testing';
import { exportContentReader } from '../../../packages/exporter/src/export-content-reader';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
/** A dedicated worker's global as the bundle expects it, over the thread's port. */
const BROWSER_WORKER = `const { parentPort } = require('node:worker_threads');
globalThis.postMessage = (m, t) => parentPort.postMessage(m, t);
globalThis.addEventListener = (type, on) => { if (type === 'message') parentPort.on('message', (data) => on({ data })); };
`;

let dir = '';
let script = '';
let server: Server;
let root = '';
/** Paths asked for, and answers held back until `let go`. */
const asked: string[] = [];
const held = new Map<string, () => void>();
let hold: (path: string) => boolean = () => false;
/** The next requests a proxy answers without its server (503). */
let away = 0;
const open: { files: ModelFileReader; worker: Worker }[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(testTempBase(), 'tl-file-worker-'));
  mkdirSync(join(dir, 'content', 'sha256'), { recursive: true });
  const built = await buildSimWorkerBundle(join(REPO_ROOT, 'packages/exporter/src/export-mesh-worker.ts'), undefined, { name: 'js/mesh-worker.js' });
  if (!built.ok) throw new Error('the view worker did not build');
  script = BROWSER_WORKER + new TextDecoder().decode(built.bytes);
  server = createServer((req, res) => {
    const path = (req.url ?? '').slice(1);
    asked.push(path);
    if (away > 0) {
      away--;
      res.writeHead(503, { 'content-type': 'text/html' }).end('<h1>Service Unavailable</h1>');
      return;
    }
    const send = (): void => void createReadStream(join(dir, path)).on('error', () => res.writeHead(404).end()).pipe(res);
    if (hold(path)) held.set(path, send);
    else send();
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}, 60000);

afterEach(async () => {
  for (const o of open.splice(0)) {
    o.files.dispose();
    await o.worker.terminate();
  }
  asked.length = 0;
  held.clear();
  hold = () => false;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  rmSync(dir, { recursive: true, force: true });
});

/** A file of `size` bytes on disk under its digest; `stored` puts other bytes there than the row names. */
function file(assetId: string, size: number, stored?: (bytes: Uint8Array) => Uint8Array): { row: DeclaredAssetRow; bytes: Uint8Array } {
  const bytes = Uint8Array.from({ length: size }, (_, i) => (i * 31 + size + assetId.length) & 255);
  const digest = sha256Hex(bytes);
  writeFileSync(join(dir, 'content', 'sha256', digest), stored?.(bytes) ?? bytes);
  return { row: { assetId, version: 1, kind: 'texture', path: `content/sha256/${digest}`, sourceDigest: digest, sourceByteLength: size }, bytes };
}

/** The page's reader over a worker of its own; `onPage` lists what the page read itself. */
function page(rows: readonly DeclaredAssetRow[]) {
  const worker = new Worker(script, { eval: true });
  const files = createModelFileReader(
    () => ({
      post: (m, t) => worker.postMessage(m, t === undefined ? [] : [...t]),
      listen: (on) => void worker.on('message', on),
      onError: (on) => void worker.on('error', (e) => on((e as Error).message)).on('exit', () => on('the worker ended')),
      terminate: () => void worker.terminate(),
    }),
    root,
  );
  open.push({ files, worker });
  const onPage: string[] = [];
  const here = exportContentReader(root);
  const reader = createVerifiedAssetReader(rows, { read: (path) => (onPage.push(path), here(path)), sha256Hex: sha256HexAsync, readDigested: (path) => files.file(path) });
  return { reader, files, worker, onPage };
}

const until = async (ready: () => boolean): Promise<void> => {
  while (!ready()) await new Promise((r) => setTimeout(r, 5));
};

describe('an export reads its files in the view worker', () => {
  it('every file arrives whole and as itself, whatever order they come in, and the page reads none', async () => {
    const all = [1, 700, 65_536, 300_001, 2_500_000].map((n, i) => file(`tex-${i}`, n));
    const p = page(all.map((f) => f.row));
    hold = (path) => path === all[0]!.row.path;
    const done: string[] = [];
    const reads = all.map((f) => p.reader.bytes(f.row.assetId, 1).then((b) => (done.push(f.row.assetId), b)));
    await Promise.all(reads.slice(1));
    expect(done).not.toContain('tex-0');
    held.get(all[0]!.row.path)!();
    const got = await Promise.all(reads);
    for (const [i, b] of got.entries()) expect(sha256Hex(new Uint8Array(b))).toBe(all[i]!.row.sourceDigest);
    expect(done.at(-1)).toBe('tex-0');
    expect(asked).toHaveLength(all.length);
    expect(p.onPage).toEqual([]);
  });

  it('refuses a file with other bytes, and one that is not there; a later ask reads it again', async () => {
    const changed = file('changed', 90_000, (b) => b.map((v, i) => (i === 77 ? v ^ 1 : v)));
    const gone = file('gone', 100);
    rmSync(join(dir, gone.row.path));
    const p = page([changed.row, gone.row]);
    await expect(p.reader.bytes('changed', 1)).rejects.toThrow(/changed: digest/);
    await expect(p.reader.bytes('gone', 1)).rejects.toThrow(/gone: read failed .*HTTP 404/);
    writeFileSync(join(dir, gone.row.path), gone.bytes);
    expect(new Uint8Array(await p.reader.bytes('gone', 1))).toEqual(gone.bytes);
    expect(p.onPage).toEqual([]);
    // The worker keeps the export's own rule: nothing outside its folder.
    await expect(p.files.file('../secret')).rejects.toThrow(/not a relative artifact path/);
  });

  it('comes through a server that is not there for a moment', async () => {
    const f = file('late', 40_000);
    const p = page([f.row]);
    away = 2;
    expect(new Uint8Array(await p.reader.bytes('late', 1))).toEqual(f.bytes);
    expect(asked.filter((a) => a === f.row.path)).toHaveLength(3);
    expect(p.onPage).toEqual([]);
  });

  it('a worker that ends leaves its files to the page', async () => {
    const f = file('left', 70_000);
    const p = page([f.row]);
    hold = () => true;
    const read = p.reader.bytes('left', 1);
    await until(() => held.size === 1);
    hold = () => false;
    await p.worker.terminate();
    expect(new Uint8Array(await read)).toEqual(f.bytes);
    expect(p.onPage).toEqual([f.row.path]);
  });

  it('a page that closes gets no more files and reads none itself', async () => {
    const f = file('late', 5_000);
    const p = page([f.row]);
    hold = () => true;
    const read = p.reader.bytes('late', 1);
    const refused = expect(read).rejects.toThrow(/the page closed/);
    await until(() => held.size === 1);
    p.files.dispose();
    await refused;
    await expect(p.files.file(f.row.path)).rejects.toThrow(/the page closed/);
    expect(p.onPage).toEqual([]);
  });
});
