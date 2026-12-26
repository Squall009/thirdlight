/**
 * A model imported again whose pictures changed, at the HTTP boundary (a
 * project in the data root): a new picture is the next version of the texture
 * the old one became, in the same file, and one undo brings the old one back.
 * It gets a file of its own where the old one is no longer only the import's:
 * painted over by somebody, or drawn by a model that keeps it.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAssetFileCheck } from './asset-files';
import { createAssetImport } from './asset-import';
import { createAssetUpdate } from './asset-update';
import { createAssetWorkers } from './asset-workers';
import { checker, quadGlb } from './glb-fixtures';
import { createModelExtraction } from './model-extraction';
import { api, mkRequestId, startBackend, type TestBackend } from './test-helpers';

const PID = 'demo-0001';
const NORMAL = checker(64, [128, 128, 255], [150, 128, 240]);

type Asset = { assetId: string; kind: string; currentVersion: number; textures?: Record<string, string>; versions: { version: number; sourcePath?: string; convertedFrom?: { sourcePath?: string; sourceDigest: string } }[] };

const digestOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
/** A base colour of its own per `n`. */
const paint = (n: number): Uint8Array => checker(64, [n, 90, 40], [20, n, 200]);

describe('the pictures of a model imported again', () => {
  let tb: TestBackend;
  const dir = (): string => join(tb.root, 'data', 'projects', PID);
  const put = (rel: string, bytes: Uint8Array): void => {
    mkdirSync(join(dir(), ...rel.split('/').slice(0, -1)), { recursive: true });
    writeFileSync(join(dir(), ...rel.split('/')), bytes);
  };
  const fileDigest = (rel: string): string => digestOf(readFileSync(join(dir(), ...rel.split('/'))));
  const pictures = (folder: string): string[] => readdirSync(join(dir(), ...folder.split('/'))).filter((f) => !f.endsWith('.tlasset')).sort();
  const read = () => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read as unknown as { revision: number; content: { assets: Asset[] } };
  };
  const asset = (id: string): Asset => read().content.assets.find((a) => a.assetId === id)!;
  /** What the texture a model draws image `n` with is made from: its asset, version, file and that file's digest. */
  const drawn = (model: string, n: number): [id: string, version: number, file: string, digest: string] => {
    const t = asset(asset(model).textures![String(n)]!);
    const from = t.versions[0]!.convertedFrom!;
    return [t.assetId, t.currentVersion, from.sourcePath!, from.sourceDigest];
  };
  const command = async (op: string, args: Record<string, unknown>) => {
    const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op, projectId: PID, expectedRevision: read().revision, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'pictures-test' }, args }, token: tb.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    return r.json as { assetUpdate?: { extracted: { assetId: string; images: Record<string, unknown>[] }[]; reimported: { assetId: string }[] } };
  };

  beforeAll(async () => {
    tb = await startBackend();
  });
  afterAll(async () => {
    await tb.teardown();
  });

  it('are the next versions of its textures, in the same files; one undo brings the old ones back', async () => {
    put('a/crate.glb', quadGlb({ base: paint(1), normal: NORMAL }, 'crate'));
    await command('importAssets', { folder: 'a' });
    const [first, normal] = [drawn('crate', 0), drawn('crate', 1)];
    expect(first.slice(1)).toEqual([1, 'a/crate_textures/albedo.png', digestOf(paint(1))]);

    for (const n of [2, 3]) {
      put('a/crate.glb', quadGlb({ base: paint(n), normal: NORMAL }, 'crate'));
      const { assetUpdate } = await command('updateAssets', {});
      expect(drawn('crate', 0)).toEqual([first[0], n, first[2], digestOf(paint(n))]);
      expect(drawn('crate', 1)).toEqual(normal);
      // The model is what was imported again; its report says what became of each picture.
      expect(assetUpdate!.reimported.map((r) => r.assetId)).toEqual(['crate']);
      expect(assetUpdate!.extracted[0]!.images).toMatchObject([{ file: first[2], replaced: true }, { file: normal[2], reused: true }]);
    }
    expect(pictures('a/crate_textures')).toEqual(['albedo.png', 'normal.png']);

    await command('undo', {});
    expect(drawn('crate', 0)).toEqual([first[0], 2, first[2], digestOf(paint(2))]);
    expect(fileDigest(first[2])).toBe(digestOf(paint(2)));
    await command('redo', {});
    expect(drawn('crate', 0)).toEqual([first[0], 3, first[2], digestOf(paint(3))]);
    expect(fileDigest(first[2])).toBe(digestOf(paint(3)));
  });

  it('leave a picture that somebody painted over, taken in or not, and get files of their own', async () => {
    put('b/barrel.glb', quadGlb({ base: paint(11), normal: NORMAL }, 'barrel'));
    await command('importAssets', { folder: 'b' });
    const [id, , file] = drawn('barrel', 0);
    put(file, paint(99));
    await command('updateAssets', {});
    expect(drawn('barrel', 0)).toEqual([id, 2, file, digestOf(paint(99))]);
    put('b/barrel.glb', quadGlb({ base: paint(12), normal: NORMAL }, 'barrel'));
    await command('updateAssets', {});
    const second = drawn('barrel', 0);
    expect(second).toEqual([expect.not.stringMatching(new RegExp(`^${id}$`)), 1, 'b/barrel_textures/albedo-2.png', digestOf(paint(12))]);

    // Painted over a moment ago, not looked at since.
    put(second[2], paint(98));
    put('b/barrel.glb', quadGlb({ base: paint(13), normal: NORMAL }, 'barrel'));
    await command('updateAssets', { assetIds: ['barrel'] });
    expect(drawn('barrel', 0).slice(1)).toEqual([1, 'b/barrel_textures/albedo-3.png', digestOf(paint(13))]);
    expect([file, second[2]].map(fileDigest)).toEqual([99, 98].map((n) => digestOf(paint(n))));
  });

  it('take the place of a picture two models share only when both bring the same one', async () => {
    for (const name of ['north', 'south']) put(`c/${name}.glb`, quadGlb({ base: paint(21) }, name));
    await command('importAssets', { folder: 'c' });
    const shared = drawn('north', 0);
    expect(drawn('south', 0)).toEqual(shared);
    for (const name of ['north', 'south']) put(`c/${name}.glb`, quadGlb({ base: paint(22) }, name));
    await command('updateAssets', {});
    const next = [shared[0], 2, shared[2], digestOf(paint(22))];
    expect([drawn('north', 0), drawn('south', 0)]).toEqual([next, next]);

    put('c/south.glb', quadGlb({ base: paint(23) }, 'south'));
    await command('updateAssets', {});
    expect(drawn('north', 0)).toEqual(next);
    expect(drawn('south', 0).slice(1)).toEqual([1, 'c/south_textures/albedo.png', digestOf(paint(23))]);
  });

  /** The import cache without what it kept of a model file. */
  const forget = (file: Uint8Array): void => rmSync(join(dir(), 'cache', 'imported', digestOf(file)), { recursive: true });

  it('are known by the file they come from when the import cache lost its list, while that file is held', async () => {
    const old = quadGlb({ base: paint(31) }, 'lamp');
    put('d/lamp.glb', old);
    await command('importAssets', { folder: 'd' });
    const first = drawn('lamp', 0);
    forget(old);
    expect(tb.backend._test.service.holdAssetBytes(PID, old).ok).toBe(true);
    put('d/lamp.glb', quadGlb({ base: paint(32) }, 'lamp'));
    await command('updateAssets', {});
    expect(drawn('lamp', 0)).toEqual([first[0], 2, first[2], digestOf(paint(32))]);
  });

  it('are known by their textures when nothing is kept of that file, as long as those are in their first version', async () => {
    const old = [1, 2].map((n) => quadGlb({ base: paint(50 + n), normal: NORMAL }, 'vase'));
    // The name was taken when the picture came in.
    put('f/vase_textures/albedo.png', paint(50));
    put('f/vase.glb', old[0]!);
    await command('importAssets', { folder: 'f' });
    const first = drawn('vase', 0);
    expect(first.slice(1)).toEqual([1, 'f/vase_textures/albedo-2.png', digestOf(paint(51))]);
    forget(old[0]!);
    put('f/vase.glb', old[1]!);
    await command('updateAssets', {});
    expect(drawn('vase', 0)).toEqual([first[0], 2, first[2], digestOf(paint(52))]);

    // A second version may be somebody's own work.
    forget(old[1]!);
    put('f/vase.glb', quadGlb({ base: paint(53), normal: NORMAL }, 'vase'));
    await command('updateAssets', {});
    expect(drawn('vase', 0).slice(1)).toEqual([1, 'f/vase_textures/albedo-3.png', digestOf(paint(53))]);
    expect(fileDigest(first[2])).toBe(digestOf(paint(52)));
  });

  it('stay as they were with a model that could not be taken in', async () => {
    put('e/jar.glb', quadGlb({ base: paint(41) }, 'jar'));
    await command('importAssets', { folder: 'e' });
    const [before, jar] = [drawn('jar', 0), asset('jar')];
    put('e/jar.glb', quadGlb({ base: paint(42) }, 'jar'));

    const { service } = tb.backend._test;
    const plain = createAssetImport({ service, workers: createAssetWorkers(null) });
    let written: string | null = null;
    // The model is saved once more just after it was converted.
    const run = (async (...args: Parameters<typeof plain.run>) => {
      const r = await plain.run(...args);
      if (args[1] === 'convertModel') {
        written = fileDigest(before[2]);
        put('e/jar.glb', quadGlb({ base: paint(43) }, 'jar'));
      }
      return r;
    }) as typeof plain.run;
    const imports = { ...plain, run };
    const extraction = createModelExtraction({ service, imports, now: Date.now });
    const files = createAssetFileCheck({ service, imports, updates: createAssetUpdate({ service, imports, extraction, now: Date.now }), onApplied: () => undefined });
    const checked = await files.reimportChanged(PID, ['jar']);
    expect(checked.ok && checked.report.failed.map((f) => [f.assetId, f.code])).toEqual([['jar', 'asset_source_changed']]);
    expect(written).toBe(digestOf(paint(42)));
    expect([asset('jar'), drawn('jar', 0), fileDigest(before[2])]).toEqual([jar, before, digestOf(paint(41))]);
    // The next look takes the last file in, its picture in the old one's place.
    await command('updateAssets', {});
    expect(drawn('jar', 0)).toEqual([before[0], 2, before[2], digestOf(paint(43))]);
  });
});
