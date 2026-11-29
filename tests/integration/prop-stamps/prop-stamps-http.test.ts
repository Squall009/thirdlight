/**
 * A model file's prop stamp as an import product, over HTTP against a real
 * backend and the real disk: made right after the model is imported, kept in
 * the import cache by the file's digest (found again by it), made again for
 * a re-imported file with another digest, never among the project's own
 * files, and not in an export that places the model; a model the stamp refused
 * (too large) ships no stamp materials in a build, so its row is not stamped.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { decodePropStamp, PROP_STAMP_SOLID } from '@thirdlight/voxel';
import { isStampedModelRow, propStampKey, readRuntimeContentSync } from '@thirdlight/project-model';
import { propStampBlob } from '@thirdlight/workspace';
import { stampImageDecode } from '../../../packages/backend/src/model-bricks';
import { api, startBackend, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { mustCommand, type CommandRoute } from '../../support/commands';
import { testTempBase } from '../../../packages/backend/src/testing';
import { rockGlb, testTreeGlb } from '../../../tools/voxel-bench/prop-stamp-models';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const PID = 'demo-0001';

/** Every file under `dir`, as paths. */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d)) {
      const full = join(d, e);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(full);
    }
  };
  walk(dir);
  return out;
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

describe('a model\'s prop stamp, an import product', () => {
  let tb: TestBackend;
  let exportRoot: string;
  const game = (...rel: string[]): string => join(tb.root, 'data', 'projects', PID, ...rel);
  const route: CommandRoute = { projectId: PID, command: async (body) => (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body, token: tb.adminToken, origin: null })).json as Record<string, unknown> };
  const send = (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => mustCommand(route, op, args, { clientId: 'prop-stamps-test' });
  type Asset = { assetId: string; kind: string; currentVersion: number };
  const models = (): Asset[] => (tb.backend._test.service.query({ op: 'queryAssets', projectId: PID, args: { limit: 50, offset: 0 } }) as unknown as { assets: Asset[] }).assets.filter((a) => a.kind === 'model');
  const stored = (a: Asset): { digest: string; bytes: Uint8Array } => {
    const r = tb.backend._test.service.readBlob(PID, { assetId: a.assetId, version: a.currentVersion });
    if (!r.ok) throw new Error(r.error.code);
    return { digest: r.digest, bytes: r.bytes };
  };

  beforeAll(async () => {
    exportRoot = mkdtempSync(join(testTempBase(), 'tl-prop-stamps-'));
    tb = await startBackend({ exportRoot, engineRoot: REPO });
    mkdirSync(game('assets', 'stamped'), { recursive: true });
    writeFileSync(game('assets', 'stamped', 'tree.glb'), testTreeGlb({ kind: 'cards', mask: 0.3 }));
    await send('importAssets', { folder: 'assets/stamped' });
  }, 120_000);
  afterAll(async () => {
    await tb.teardown();
    rmSync(exportRoot, { recursive: true, force: true });
  });

  it('is made right after the import into the import cache, found by the file\'s digest, never among the project\'s own files', async () => {
    await tb.backend._test.modelBricks.idle();
    const tree = models().find((a) => a.assetId.includes('tree'))!;
    const { digest, bytes } = stored(tree);
    const file = tb.backend._test.service.locateImportedArtifact(PID, propStampKey(digest));
    expect(file).not.toBeNull();
    const cached = new Uint8Array(readFileSync(file!.real));
    // The model file's own stamp, made from the stored file as the import made it.
    const made = await propStampBlob(bytes, stampImageDecode);
    expect(made.ok && made.bytes !== null).toBe(true);
    expect(sameBytes(cached, made.ok ? made.bytes! : new Uint8Array(0))).toBe(true);
    const stamp = decodePropStamp(cached);
    expect(stamp.cells.some((c) => (c & PROP_STAMP_SOLID) !== 0)).toBe(true);
    // In the import cache (cache/imported, git-ignored), keyed by digest and the stamp's version; no other file holds it.
    expect(relative(game(), file!.real).split(sep).slice(0, 3)).toEqual(['cache', 'imported', digest]);
    const elsewhere = filesUnder(game()).filter((f) => !relative(game(), f).startsWith(`cache${sep}`) && sameBytes(new Uint8Array(readFileSync(f)), cached));
    expect(elsewhere).toEqual([]);
  }, 120_000);

  it('is made again for a re-imported file with another digest, the first kept by its own', async () => {
    await tb.backend._test.modelBricks.idle();
    mkdirSync(game('assets', 'rocks'), { recursive: true });
    const a = rockGlb([0, 0, 0], [1, 1, 1]);
    const b = rockGlb([0, 0, 0], [1.5, 0.75, 1]);
    writeFileSync(game('assets', 'rocks', 'rock.glb'), a);
    await send('importAssets', { folder: 'assets/rocks' });
    await tb.backend._test.modelBricks.idle();
    const first = stored(models().find((x) => x.assetId.includes('rock'))!);
    expect(tb.backend._test.service.locateImportedArtifact(PID, propStampKey(first.digest))).not.toBeNull();
    writeFileSync(game('assets', 'rocks', 'rock.glb'), b);
    // The editor's "check files": a changed file is imported again.
    const reimported = await api(`${tb.authUrl}/api/v1/projects/${PID}/content/files/check`, { body: {}, token: tb.adminToken, origin: null });
    expect(reimported.status, JSON.stringify(reimported.json)).toBe(200);
    expect((reimported.json as { check: { reimported: unknown[] } }).check.reimported.length).toBe(1);
    await tb.backend._test.modelBricks.idle();
    const second = stored(models().find((x) => x.assetId.includes('rock'))!);
    expect(second.digest).not.toBe(first.digest);
    const again = tb.backend._test.service.locateImportedArtifact(PID, propStampKey(second.digest));
    expect(again, 'the re-imported file\'s stamp').not.toBeNull();
    const made = await propStampBlob(second.bytes, stampImageDecode);
    expect(sameBytes(new Uint8Array(readFileSync(again!.real)), made.ok ? made.bytes! : new Uint8Array(0))).toBe(true);
    expect(tb.backend._test.service.locateImportedArtifact(PID, propStampKey(first.digest)), 'the first file\'s, by its own digest').not.toBeNull();
  }, 120_000);

  it('is not in an export that places the model static; a model the stamp refused ships no stamp materials, so it is not stamped', async () => {
    // A cliff 48 × 20 × 48 m: over the stamp's cell cap, so the import makes no stamp of it.
    mkdirSync(game('assets', 'cliffs'), { recursive: true });
    writeFileSync(game('assets', 'cliffs', 'cliff.glb'), rockGlb([-24, 0, -24], [24, 20, 24], false, { min: [-24, 0, -24], max: [24, 20, 24] }));
    await send('importAssets', { folder: 'assets/cliffs' });
    await tb.backend._test.modelBricks.idle();
    const tree = models().find((a) => a.assetId.includes('tree'))!;
    const cliff = models().find((a) => a.assetId.includes('cliff'))!;
    expect(tb.backend._test.service.locateImportedArtifact(PID, propStampKey(stored(cliff).digest)), 'the cliff\'s stamp, refused').toBeNull();
    // Both name stamp materials, as a project can (set before the cap was met, or by hand).
    for (const a of [tree, cliff]) await send('setAssetOptions', { assetId: a.assetId, voxelStamp: { solid: 7, cover: 8 } });
    for (const a of [tree, cliff]) {
      const id = String((await send('createEntity', { sceneId: 'scene-main', kind: 'model', name: a.assetId, model: { asset: { assetId: a.assetId } } }))['createdId']);
      await send('updateEntity', { entityId: id, static: true });
    }
    const r = await api(`${tb.authUrl}/api/v1/admin/projects/${PID}/export`, { body: {}, token: tb.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const out = join(exportRoot, String((r.json as { outputDir: string }).outputDir));
    const cached = new Uint8Array(readFileSync(tb.backend._test.service.locateImportedArtifact(PID, propStampKey(stored(tree).digest))!.real));
    const files = filesUnder(out);
    expect(files.length).toBeGreaterThan(3);
    expect(files.filter((f) => sameBytes(new Uint8Array(readFileSync(f)), cached))).toEqual([]);
    // The build's asset facts: the tree's row is stamped, the cliff's is not (no stamp materials shipped for it).
    const content = readRuntimeContentSync(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')), (path) => {
      try {
        return new Uint8Array(readFileSync(join(out, path)));
      } catch {
        return null;
      }
    }) as unknown as { facts?: Array<Record<string, unknown>> };
    const fact = (assetId: string): Record<string, unknown> | undefined => content.facts?.find((f) => f['assetId'] === assetId);
    expect(fact(tree.assetId)?.['voxelStamp']).toEqual({ solid: 7, cover: 8 });
    expect(isStampedModelRow(fact(tree.assetId))).toBe(true);
    expect(fact(cliff.assetId)).toBeDefined();
    expect(fact(cliff.assetId)?.['voxelStamp']).toBeUndefined();
    expect(isStampedModelRow(fact(cliff.assetId))).toBe(false);
  }, 240_000);
});
