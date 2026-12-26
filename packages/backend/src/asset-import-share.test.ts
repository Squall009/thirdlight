/**
 * Two projects of one backend importing at once: one bringing in a folder of
 * pictures never keeps the other's one waiting for them all. Real files in
 * two game folders, read, encoded and kept by the real threads (the built
 * scripts, one of each, so everything is shared); the order the pictures come
 * out in is what counts, never the time.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';

import { pngBytes } from '@thirdlight/shared';
import { openWorkspaceService, type StageInspector } from '@thirdlight/workspace';

import { createAssetImport } from './asset-import';
import { createAssetWorkers } from './asset-workers';
import { createWorkerTextureEncoder } from './texture-encode';

const base = mkdtempSync(join(tmpdir(), 'tl-import-share-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const built = (name: string): URL => new URL(`../../../dist/backend/${name}`, import.meta.url);
const stubInspector: StageInspector = () => {
  throw new Error('not used');
};

/** A picture of 32 × 32 pixels like no other `seed`'s. */
function picture(seed: number): Uint8Array {
  const raw = new Uint8Array(32 * (1 + 32 * 3)).map((_, i) => (i % 97 === 0 ? 0 : (i * seed + (i >> 5)) & 255));
  return pngBytes({ width: 32, height: 32, bitDepth: 8, colorType: 2, idat: new Uint8Array(deflateSync(raw)) });
}

describe('projects importing at once', () => {
  it('a project\'s one picture is not kept waiting for all of another\'s', async () => {
    mkdirSync(join(base, 'data'), { recursive: true });
    const service = openWorkspaceService({ root: join(base, 'data'), assetInspector: stubInspector });
    for (const [n, id] of ['many', 'one'].entries()) {
      expect(service.createProjectInFolder(join(base, id), id, id).ok).toBe(true);
      const folder = join(service.gameDir(id)!, 'assets');
      mkdirSync(folder, { recursive: true });
      for (let i = 0; i < 8; i++) writeFileSync(join(folder, `p-${i}.png`), picture(3 + i * 2 + n * 101));
    }
    const workers = createAssetWorkers(built('asset-worker.mjs'), { threads: 1 });
    const textureEncoder = createWorkerTextureEncoder(built('ktx2-worker.mjs'), { threads: 1 });
    try {
      const imports = createAssetImport({ service, workers, textureEncoder });
      const came: string[] = [];
      const bring = async (id: string, n: number): Promise<void> => {
        const r = await imports.importFile(id, `assets/p-${n}.png`, 'texture', { ktx2: 'data' });
        came.push(r.ok ? id : `${id}: ${r.message}`);
      };
      await Promise.all([...Array.from({ length: 8 }, (_, n) => bring('many', n)), bring('one', 0)]);
      expect([...came].sort()).toEqual([...Array.from({ length: 8 }, () => 'many'), 'one']);
      // Asked for last, it comes after the ones in hand at most: the one encoded then and the one read ahead of it.
      expect(came.indexOf('one')).toBeLessThan(3);
    } finally {
      workers.dispose();
      textureEncoder.dispose?.();
    }
  }, 60_000);
});
