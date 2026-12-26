/**
 * The import threads (the built `dist/backend/asset-worker.mjs`): files read,
 * hashed and inspected on several threads give what one thread gives, one
 * the importer refuses is answered for itself, and one that is not there
 * does not stop the others. A model's lighting shape and stamp are made there
 * too.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { pngBytes } from '@thirdlight/shared';
import { modelBricksBlob, modelBricksKey, propStampBlob, propStampKey, sha256HexNative } from '@thirdlight/workspace/import-files';

import { createAssetImport } from './asset-import';
import { factsOfBytes, stampImageDecode } from './asset-jobs';
import { createAssetWorkers } from './asset-workers';
import { startBackend, type TestBackend } from './test-helpers';

const WORKER = new URL('../../../dist/backend/asset-worker.mjs', import.meta.url);
const GLB = readFileSync(join(resolve(import.meta.dirname, '..', '..', '..'), 'fixtures', 'm2', 'assets', 'tiny-v1.glb'));
const PID = 'demo-0001';

function png(n: number): Uint8Array {
  const rows = new Uint8Array(1 + 3 * 1).map((_, i) => (i === 0 ? 0 : (n * i) & 255));
  return pngBytes({ width: 1, height: 1, bitDepth: 8, colorType: 2, idat: new Uint8Array(deflateSync(rows)) });
}

describe('import threads', () => {
  let tb: TestBackend;
  const files = [...Array.from({ length: 40 }, (_, i) => ({ path: `assets/many/p-${i}.png`, kind: 'texture' as const })), { path: 'assets/many/broken.png', kind: 'texture' as const }, { path: 'assets/many/box.glb', kind: 'model' as const }];

  beforeAll(async () => {
    tb = await startBackend();
    const dir = join(tb.root, 'data', 'projects', PID);
    mkdirSync(join(dir, 'assets', 'many'), { recursive: true });
    files.forEach((f, i) => writeFileSync(join(dir, ...f.path.split('/')), f.path.endsWith('broken.png') ? new Uint8Array([1, 2, 3]) : f.kind === 'model' ? GLB : png(i)));
  });
  afterAll(() => tb.teardown());

  it('answer what one thread answers, each file for itself', async () => {
    const workers = createAssetWorkers(WORKER, { threads: 3 });
    try {
      const imports = createAssetImport({ service: tb.backend._test.service, workers });
      const threaded = await Promise.all(files.map((f) => imports.importFile(PID, f.path, f.kind)));
      expect(threaded.map((r) => (r.ok ? r.facts : r.code))).toEqual(
        files.map((f) => {
          const facts = factsOfBytes(new Uint8Array(readFileSync(join(tb.root, 'data', 'projects', PID, ...f.path.split('/')))), f.kind);
          return 'code' in facts ? facts.code : facts;
        }),
      );
      expect(threaded.filter((r) => !r.ok)).toHaveLength(1);
    } finally {
      workers.dispose();
    }
  });

  it('refuse a file that is not there without stopping the others', async () => {
    const workers = createAssetWorkers(WORKER, { threads: 2 });
    try {
      const imports = createAssetImport({ service: tb.backend._test.service, workers });
      const [gone, box] = await Promise.all([imports.importFile(PID, 'assets/many/gone.png', 'texture'), imports.importFile(PID, 'assets/many/box.glb', 'model')]);
      expect(gone).toMatchObject({ ok: false, code: 'path_rejected' });
      expect(box!.ok).toBe(true);
    } finally {
      workers.dispose();
    }
  });

  it("make a model's lighting shape and stamp once, as this thread would", async () => {
    const service = tb.backend._test.service;
    const workers = createAssetWorkers(WORKER, { threads: 2 });
    try {
      const real = join(tb.root, 'data', 'projects', PID, 'assets', 'many', 'box.glb');
      const job = { place: service.importPlace(PID)!, real, digest: sha256HexNative(GLB) };
      const [bricks, stamp] = await Promise.all([workers.run(PID, 'modelBricks', job), workers.run(PID, 'modelStamp', job)]);
      expect([bricks, stamp]).toMatchObject([{ ok: true, made: true }, { ok: true, made: true }]);
      const kept = (key: Parameters<typeof service.locateImportedArtifact>[1]): Uint8Array => new Uint8Array(readFileSync(service.locateImportedArtifact(PID, key)!.real));
      const here = [modelBricksBlob(GLB), await propStampBlob(GLB, stampImageDecode)].map((r) => (r.ok ? r.bytes : r.message));
      expect([kept(modelBricksKey(job.digest)), kept(propStampKey(job.digest))]).toEqual(here);
      // Asked again, the kept ones are left alone; another file under that name is not taken for it.
      expect(await workers.run(PID, 'modelBricks', job)).toMatchObject({ ok: true, made: true, files: [] });
      expect(await workers.run(PID, 'modelBricks', { ...job, digest: '0'.repeat(64) })).toMatchObject({ ok: false, code: 'asset_source_changed' });
    } finally {
      workers.dispose();
    }
  });
});
