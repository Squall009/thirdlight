/**
 * The dressing check against real model files: the Basic Kit's tree (three
 * levels, 718 / 318 / 120 triangles), a one-level model and a model whose
 * last level is heavy, both made by code and written to disk. The workspace
 * check lists a row for a missing model, one for a one-level model over its
 * class's advised triangles (none for a cheap one-level card) and one for a
 * heavy last level, none for the tree, and none once each is fixed; it
 * reads a model version's file once. Over HTTP against a real backend, the
 * same rows reach the project's Problems, a deleted model's row appears (the
 * delete is not refused) and goes again with the undo, and a species changed
 * to a good model takes its row away.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { DRESSING_LAST_LEVEL_TRIANGLES_ADVISED, LOD_ERROR_SCREEN, lodDistanceForSize, modelLevelFacts, modelLevelSwitchDistances } from '@thirdlight/project-model';
import { glbBytes, readGlb } from '@thirdlight/shared';
import { DRESSING_MODEL_MISSING, DRESSING_MODEL_ONE_LEVEL, DRESSING_MODEL_TRIANGLES, dressingModelRows } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sphereMesh, testModelGlb } from '../../../tools/voxel-bench/prop-stamp-models';
import { commandEnvelope } from '../../support/commands';

const REPO = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const TREE_GLB = join(REPO, 'packs', 'basic-kit', 'assets', 'models', 'basic-tree.glb');
const LEAF = [{ name: 'leaves', colour: [0.2, 0.5, 0.2] as [number, number, number] }];
/** One level only: a 760-triangle shrub with no `_LOD<n>` nodes (over the advised count for a large plant's last level). */
const shrubGlb = (): Uint8Array => testModelGlb([{ name: 'shrub', mesh: sphereMesh([0, 1, 0], 1, 20, 20), material: 0 }], LEAF);
/** One level only and within every class's advised count: a 6-triangle card. */
const cardGlb = (): Uint8Array => testModelGlb([{ name: 'card', mesh: sphereMesh([0, 0.5, 0], 0.5, 2, 3), material: 0 }], LEAF);
/** Two levels, the last 760 triangles (over the advised count). */
const heavyGlb = (): Uint8Array => testModelGlb([{ name: 'heavy_LOD0', mesh: sphereMesh([0, 2, 0], 2, 30, 30), material: 0 }, { name: 'heavy_LOD1', mesh: sphereMesh([0, 2, 0], 2, 20, 20), material: 0 }], LEAF);

const species = (model: string): Record<string, unknown> => ({ model, class: 'large', density: 0.01 });
const woods = (models: readonly string[]): Record<string, unknown> => ({ dressingFormat: 1, dressingId: 'woods', name: 'Woods', species: models.map(species) });

describe('a species\' model checked (the workspace check, real files on disk)', () => {
  let dir = '';
  const files = new Map<string, string>();
  const reads: string[] = [];
  const read = (assetId: string, version: number): Uint8Array | null => {
    reads.push(`${assetId}@${version}`);
    const f = files.get(assetId);
    return f === undefined ? null : new Uint8Array(readFileSync(f));
  };
  const asset = (assetId: string): Record<string, unknown> => ({ assetId, kind: 'model', currentVersion: 1 });

  beforeAll(() => {
    dir = mkdtempSync(join(testTempBase(), 'tl-dressing-models-'));
    copyFileSync(TREE_GLB, join(dir, 'tree.glb'));
    writeFileSync(join(dir, 'shrub.glb'), shrubGlb());
    writeFileSync(join(dir, 'heavy.glb'), heavyGlb());
    files.set('tree', join(dir, 'tree.glb')).set('shrub', join(dir, 'shrub.glb')).set('heavy', join(dir, 'heavy.glb'));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('reads the levels from the file: the tree\'s three, the shrub\'s one, the heavy model\'s two; switch points from the shared rule', () => {
    const tree = modelLevelFacts(new Uint8Array(readFileSync(files.get('tree')!)), null)!;
    expect(tree.triangles).toEqual([718, 318, 120]);
    // The tree's collision node is not drawn: its piece alone reads the same.
    expect(modelLevelFacts(new Uint8Array(readFileSync(files.get('tree')!)), 'basic-tree')!.triangles).toEqual([718, 318, 120]);
    expect(modelLevelFacts(new Uint8Array(readFileSync(files.get('tree')!)), 'no-such-piece')!.triangles).toEqual([]);
    const d = modelLevelSwitchDistances(tree, undefined);
    expect(d).toHaveLength(2);
    expect(d[0]!).toBeGreaterThan(0);
    // The default screen sizes 8 % then 3 %: the second switch is 8/3 as far as the first.
    expect(d[1]! / d[0]!).toBeCloseTo(0.08 / 0.03, 6);
    // A model's own screen sizes move them.
    expect(modelLevelSwitchDistances(tree, { screenSizes: [0.16, 0.06] })[0]!).toBeCloseTo(d[0]! / 2, 6);
    expect(modelLevelFacts(new Uint8Array(readFileSync(files.get('shrub')!)), null)!.triangles).toEqual([760]);
    expect(modelLevelFacts(new Uint8Array(readFileSync(files.get('heavy')!)), null)!.triangles).toEqual([1740, 760]);
    expect(modelLevelFacts(new Uint8Array([1, 2, 3]), null)).toBeNull();
  });

  it('a level that says how far it lies from the first takes over where that is too small to see, as the renderer has it', () => {
    const { json, bin } = readGlb(new Uint8Array(readFileSync(files.get('tree')!))) as { json: { nodes: { name: string; extras?: Record<string, unknown> }[] }; bin: Uint8Array };
    json.nodes.find((n) => n.name === 'basic-tree_LOD1')!.extras = { lodError: 0.004 };
    writeFileSync(join(dir, 'said.glb'), glbBytes(JSON.stringify(json), bin));
    const said = modelLevelFacts(new Uint8Array(readFileSync(join(dir, 'said.glb'))), null)!;
    expect(said).toMatchObject({ triangles: [718, 318, 120], errors: [0.004, null] });
    const tree = modelLevelFacts(new Uint8Array(readFileSync(files.get('tree')!)), null)!;
    expect(tree.errors).toBeUndefined();
    // The next level says nothing and keeps the default size.
    expect(modelLevelSwitchDistances(said, undefined)).toEqual([lodDistanceForSize(said.radius, LOD_ERROR_SCREEN / 0.004), modelLevelSwitchDistances(tree, undefined)[1]]);
    // The model's own sizes win.
    expect(modelLevelSwitchDistances(said, { screenSizes: [0.16, 0.06] })).toEqual(modelLevelSwitchDistances(tree, { screenSizes: [0.16, 0.06] }));
  });

  it('lists a row for the missing, the one-level and the heavy model, none for the tree, and none once each is fixed', () => {
    reads.length = 0;
    const content = { assets: [asset('tree'), asset('shrub'), asset('heavy')], dressings: [woods(['tree', 'gone', 'shrub', 'heavy'])] };
    const first = dressingModelRows(content, read);
    expect(first.rows.map((r) => [r.code, r.species, r.model])).toEqual([
      [DRESSING_MODEL_MISSING, 1, 'gone'],
      [DRESSING_MODEL_ONE_LEVEL, 2, 'shrub'],
      [DRESSING_MODEL_TRIANGLES, 3, 'heavy'],
    ]);
    // Each names the dressing, the species and the model.
    expect(first.rows[0]!.line).toBe('Dressing "Woods" (woods), species 2: its model "gone" is not in the project, so it grows nothing; import the model again or pick another');
    expect(first.rows[1]!.line).toContain('species 3: its model "shrub" has one level only (no _LOD<n> nodes), so every copy draws all 760 triangles');
    expect(first.rows[2]!.line).toContain(`species 4: the last level (LOD1) of its model "heavy" is 760 triangles, over the ${DRESSING_LAST_LEVEL_TRIANGLES_ADVISED.large} advised for a large plant's last level`);
    expect(reads.sort()).toEqual(['heavy@1', 'shrub@1', 'tree@1']);
    // Checked again with what was read: no file opened.
    reads.length = 0;
    const again = dressingModelRows(content, read, first.levels);
    expect(again.rows).toEqual(first.rows);
    expect(reads).toEqual([]);
    // The fixes: the missing model imported, the shrub and the heavy model given levels (new versions of their files).
    writeFileSync(join(dir, 'gone.glb'), readFileSync(TREE_GLB));
    files.set('gone', join(dir, 'gone.glb'));
    writeFileSync(join(dir, 'shrub2.glb'), testModelGlb([{ name: 'shrub_LOD0', mesh: sphereMesh([0, 1, 0], 1), material: 0 }, { name: 'shrub_LOD1', mesh: sphereMesh([0, 1, 0], 1, 5, 8), material: 0 }], LEAF));
    writeFileSync(join(dir, 'heavy2.glb'), testModelGlb([{ name: 'heavy_LOD0', mesh: sphereMesh([0, 2, 0], 2, 30, 30), material: 0 }, { name: 'heavy_LOD1', mesh: sphereMesh([0, 2, 0], 2, 20, 20), material: 0 }, { name: 'heavy_LOD2', mesh: sphereMesh([0, 2, 0], 2), material: 0 }], LEAF));
    files.set('shrub', join(dir, 'shrub2.glb')).set('heavy', join(dir, 'heavy2.glb'));
    const fixed = { assets: [asset('tree'), asset('gone'), { ...asset('shrub'), currentVersion: 2 }, { ...asset('heavy'), currentVersion: 2 }], dressings: content.dressings };
    reads.length = 0;
    const after = dressingModelRows(fixed, read, again.levels);
    expect(after.rows).toEqual([]);
    expect(reads.sort()).toEqual(['gone@1', 'heavy@2', 'shrub@2']);
    // The advised count is the class's: the tree as cover ends over cover's (120 against 12).
    const asCover = dressingModelRows({ assets: [asset('tree')], dressings: [{ ...woods([]), species: [{ ...species('tree'), class: 'cover' }] }] }, read);
    expect(asCover.rows.map((r) => r.code)).toEqual([DRESSING_MODEL_TRIANGLES]);
    expect(asCover.rows[0]!.line).toContain(`is 120 triangles, over the ${DRESSING_LAST_LEVEL_TRIANGLES_ADVISED.cover} advised for a cover plant's last level`);
    // One level within the class's advised count is no row (a card has nothing to gain from levels); over it, one.
    writeFileSync(join(dir, 'card.glb'), cardGlb());
    files.set('card', join(dir, 'card.glb'));
    expect(modelLevelFacts(new Uint8Array(readFileSync(files.get('card')!)), null)!.triangles).toEqual([6]);
    for (const cls of ['cover', 'large']) expect(dressingModelRows({ assets: [asset('card')], dressings: [{ ...woods([]), species: [{ ...species('card'), class: cls }] }] }, read).rows).toEqual([]);
    writeFileSync(join(dir, 'bush.glb'), shrubGlb());
    files.set('bush', join(dir, 'bush.glb'));
    const coverShrub = dressingModelRows({ assets: [asset('bush')], dressings: [{ ...woods([]), species: [{ ...species('bush'), class: 'cover' }] }] }, read);
    expect(coverShrub.rows.map((r) => r.code)).toEqual([DRESSING_MODEL_ONE_LEVEL]);
    // A piece the file does not hold grows nothing: listed as missing.
    const piece = dressingModelRows({ assets: [asset('tree')], dressings: [{ ...woods([]), species: [{ ...species('tree'), piece: 'trunk' }] }] }, read);
    expect(piece.rows.map((r) => r.code)).toEqual([DRESSING_MODEL_MISSING]);
    expect(piece.rows[0]!.line).toContain('holds no piece "trunk"');
  });
});

describe('a species\' model checked (Problems over HTTP)', () => {
  const ORIGIN = 'http://127.0.0.1:8541';
  const TOKEN = 'dressing-models-token';
  const PROJECT = 'dressing-models';
  let root = '';
  let backend: Backend;
  let teardown: () => Promise<void>;
  const ids = new Map<string, string>();
  const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
  const auth = { authorization: `Bearer ${TOKEN}` };
  const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
    const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as Record<string, unknown> };
  };
  const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} })).json['revision'] as number;
  const ok = async (op: string, args: Record<string, unknown>): Promise<void> => {
    const r = await post(commandEnvelope(op, PROJECT, await revision(), args, null));
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
  };
  /** The dressing check's Problems lines, once `settled` holds of them (the check runs a moment after a change). */
  const rows = async (settled: (lines: { code: string; message: string }[]) => boolean): Promise<{ code: string; message: string }[]> => {
    let lines: { code: string; message: string }[] = [];
    for (let i = 0; i < 100; i++) {
      const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/problems`, { headers: auth });
      lines = ((await r.json()) as { problems: { code: string; message: string }[] }).problems.filter((p) => p.code.startsWith('dressing_model_'));
      if (settled(lines)) return lines;
      await new Promise((res) => setTimeout(res, 50));
    }
    return lines;
  };

  beforeAll(async () => {
    root = mkdtempSync(join(testTempBase(), 'tl-dressing-models-http-'));
    const tb = await createTestBackend({ dataRoot: join(root, 'data'), exportRoot: join(root, 'exports'), engineRoot: REPO, authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8542', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
    backend = tb.backend;
    teardown = tb.teardown;
    expect(backend._test.service.createProject(PROJECT, 'Dressing models').ok).toBe(true);
    const dir = backend._test.service.projectDir(PROJECT)!;
    mkdirSync(join(dir, 'assets', 'plants'), { recursive: true });
    copyFileSync(TREE_GLB, join(dir, 'assets', 'plants', 'tree.glb'));
    writeFileSync(join(dir, 'assets', 'plants', 'shrub.glb'), shrubGlb());
    writeFileSync(join(dir, 'assets', 'plants', 'heavy.glb'), heavyGlb());
    await ok('importAssets', { folder: 'assets/plants' });
    const listed = (await post({ op: 'queryAssets', projectId: PROJECT, args: { limit: 50, offset: 0 } })).json['assets'] as Array<{ assetId: string; kind: string; displayName?: string }>;
    for (const name of ['tree', 'shrub', 'heavy']) ids.set(name, listed.find((a) => a.kind === 'model' && (a.displayName ?? a.assetId).toLowerCase().includes(name))!.assetId);
  }, 120_000);
  afterAll(async () => {
    await teardown();
    rmSync(root, { recursive: true, force: true });
  }, 60_000);

  it('lists the rows in Problems, a deleted model\'s row with its undo gone again, and a fixed species\' row withdrawn', async () => {
    const tree = ids.get('tree')!;
    const shrub = ids.get('shrub')!;
    const heavy = ids.get('heavy')!;
    // Read once so the project's checks run, then the dressing.
    await rows(() => true);
    await ok('setDressing', { dressing: woods([tree, 'gone', shrub, heavy]) });
    const listed = await rows((l) => l.length === 3);
    expect(listed.map((l) => l.code)).toEqual([DRESSING_MODEL_MISSING, DRESSING_MODEL_ONE_LEVEL, DRESSING_MODEL_TRIANGLES]);
    expect(listed[0]!.message).toContain('species 2: its model "gone" is not in the project');
    expect(listed[1]!.message).toContain(`species 3: its model "${shrub}" has one level only`);
    expect(listed[2]!.message).toContain(`species 4: the last level (LOD1) of its model "${heavy}" is 760 triangles`);
    // The tree deleted: not refused for the reference; its species is listed, and the undo takes the row away.
    await ok('deleteAsset', { assetId: tree });
    const gone = await rows((l) => l.length === 4);
    expect(gone.filter((l) => l.message.includes(`species 1: its model "${tree}" is not in the project`))).toHaveLength(1);
    await ok('undo', {});
    expect((await rows((l) => l.length === 3)).map((l) => l.code)).toEqual([DRESSING_MODEL_MISSING, DRESSING_MODEL_ONE_LEVEL, DRESSING_MODEL_TRIANGLES]);
    // Every species changed to the tree: every row withdrawn.
    await ok('setDressing', { dressing: woods([tree, tree, tree, tree]) });
    expect(await rows((l) => l.length === 0)).toEqual([]);
  }, 120_000);
});
