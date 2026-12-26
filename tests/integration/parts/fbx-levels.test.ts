/**
 * Levels of detail for models converted from FBX, over HTTP. Blender is stood
 * in for by a script that takes the GLB out of a file made for it, and notes
 * each time it runs; the GLBs are figures made in code
 * (`tests/support/skinned-figures.ts`).
 *
 * - A folder import gives a new character its levels in the GLB made of its
 *   FBX, records them, and says what was made; a prop gets none unasked.
 * - An import again gives and takes them as it is asked to, keeps them when the
 *   file changes, and leaves a model as it is that no level can be made of.
 * - A lost import cache is filled with the same bytes again.
 * - An uploaded FBX gets them at its publish, from the GLB made for its
 *   inspection: it is converted once.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { MODEL_LOD_RATIOS } from '@thirdlight/project-model/limits';
import { readGlb } from '@thirdlight/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { api, startBackend, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { testTempBase } from '../../../packages/backend/src/testing';
import { mustCommand, sendCommand, type CommandRoute } from '../../support/commands';
import { skinnedFigureGlb } from '../../support/skinned-figures';

type Json = Record<string, any>;
const PID = 'demo-0001';
const JOINTS = 8;
const VERSION = '5.3.1';
/** What the stand-in's files begin with, as a binary FBX does. */
const HEAD = new TextEncoder().encode('Kaydara FBX Binary  \0stand-in   ');
const STAND_IN = `#!/bin/sh
if [ "$1" = --version ]; then echo "Blender ${VERSION}"; exit 0; fi
while [ $# -gt 2 ]; do shift; done
echo run >> "$0.runs"
tail -c +${HEAD.length + 1} "$1" > "$2"
`;
const fbxOf = (glb: Uint8Array): Uint8Array => new Uint8Array([...HEAD, ...glb]);
const digestOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const figure = { jointCount: JOINTS, sides: 24, ringsPerJoint: 8 } as const;
const GUARD = 'assets/npcs/guard.fbx';
const CRATE = 'assets/npcs/crate.fbx';
const SCOUT = 'assets/npcs/scout.fbx';
const guard = fbxOf(skinnedFigureGlb({ ...figure, seed: 31 }));

describe('levels of models converted from FBX', () => {
  const blender = join(mkdtempSync(join(testTempBase(), 'tl-blender-')), 'blender');
  let tb: TestBackend;
  let route: CommandRoute;
  let project: string;
  const put = (rel: string, bytes: Uint8Array): void => {
    mkdirSync(join(project, ...rel.split('/').slice(0, -1)), { recursive: true });
    writeFileSync(join(project, ...rel.split('/')), bytes);
  };
  const runs = (): number => readFileSync(`${blender}.runs`, 'utf8').split('\n').length - 1;
  /** An asset's current version, found by the file it was converted from. */
  const versionOf = (file: string): Json & { assetId: string } => {
    const read = tb.backend._test.service.readCapturedV3(PID);
    if (!read.ok) throw new Error(read.error.code);
    for (const a of (read.read as unknown as { content: { assets: Json[] } }).content.assets) {
      const v = (a['versions'] as Json[]).find((x) => x['version'] === a['currentVersion'])!;
      if (v['convertedFrom']?.['sourcePath'] === file) return { ...v, assetId: a['assetId'] };
    }
    throw new Error(`${file} is not imported`);
  };
  /** The mesh nodes of the GLB kept for a version. */
  const pieces = (v: Json): string[] => {
    const at = join(project, 'cache', 'imported', v['convertedFrom']['sourceDigest']);
    const kept = readdirSync(at).map((k) => join(at, k, `${v['sourceDigest']}.bin`)).flatMap((p) => { try { return [new Uint8Array(readFileSync(p))]; } catch { return []; } });
    const { json } = readGlb(kept[0]!) as { json: Json };
    return (json['nodes'] as Json[]).filter((n) => n['mesh'] !== undefined).map((n) => n['name'] as string);
  };
  const again = async (args: Json): Promise<Json> => (await sendCommand(route, 'updateAssets', args)) as Json;

  beforeAll(async () => {
    writeFileSync(blender, STAND_IN, { mode: 0o755 });
    tb = await startBackend({ projectId: PID, blenderPath: blender });
    project = join(tb.root, 'data', 'projects', PID);
    route = { projectId: PID, command: async (b) => (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: b, token: tb.adminToken, origin: null })).json as Record<string, unknown> };
    put(GUARD, guard);
    put(CRATE, fbxOf(skinnedFigureGlb({ ...figure, seed: 32, skin: false, clip: false })));
  });
  afterAll(async () => {
    await tb.teardown();
    rmSync(join(blender, '..'), { recursive: true, force: true });
  });

  it('a folder import gives a new character levels and says so, and a prop none', async () => {
    const r = (await mustCommand(route, 'importAssets', { folder: 'assets/npcs' })) as Json;
    const v = versionOf(GUARD);
    expect(v['convertedFrom']).toEqual({ format: 'fbx', sourceDigest: digestOf(guard), sourceByteLength: guard.length, sourcePath: GUARD, converter: { name: 'blender', version: VERSION }, lods: [...MODEL_LOD_RATIOS] });
    expect(v['skin']).toEqual([{ joints: Array.from({ length: JOINTS }, (_, j) => `joint${j}`) }]);
    const levels = pieces(v);
    expect(levels.slice(0, 3)).toEqual(['figure_LOD0', 'figure_LOD1', 'figure_LOD2']);
    const [told, ...others] = (r['folderImport'] as Json)['extracted'] as Json[];
    expect(others).toEqual([]);
    expect(told).toMatchObject({ path: GUARD, images: [], lods: { nodes: 1, skipped: [] } });
    // What the record says the file holds is every level's triangles.
    expect((told!['lods']['triangles'] as number[]).reduce((a, b) => a + b, 0)).toBe(v['metrics']['triangles']);
    expect(told!['lods']['triangles']).toHaveLength(levels.length);

    const prop = versionOf(CRATE);
    expect(prop['convertedFrom']['lods']).toBeUndefined();
    expect(pieces(prop)).toEqual(['figure']);
  });

  it('an import again gives and takes them as asked, and keeps them when the file changes', async () => {
    const [npc, prop] = [versionOf(GUARD).assetId, versionOf(CRATE).assetId];
    const given = await again({ assetIds: [npc, prop], generateLods: true });
    // The character has them already: the prop alone is imported again.
    expect((given['assetUpdate'] as Json)['reimported']).toEqual([expect.objectContaining({ assetId: prop, reason: 'settings_changed' })]);
    expect((given['assetUpdate'] as Json)['extracted']).toEqual([expect.objectContaining({ assetId: prop, images: [], lods: expect.objectContaining({ nodes: 1 }) })]);
    expect(pieces(versionOf(CRATE))).toContain('figure_LOD1');

    await again({ assetIds: [npc, prop], generateLods: false });
    for (const file of [GUARD, CRATE]) {
      expect(versionOf(file)['convertedFrom']['lods']).toBeUndefined();
      expect(pieces(versionOf(file))).toEqual(['figure']);
    }
    // Taking the images out is nothing for an FBX.
    expect((await again({ assetIds: [npc], extractTextures: true }))['error']).toMatchObject({ code: 'no_change' });

    await again({ assetIds: [npc], generateLods: true });
    const before = versionOf(GUARD);
    put(GUARD, fbxOf(skinnedFigureGlb({ ...figure, seed: 33 })));
    await again({});
    const after = versionOf(GUARD);
    expect(after['sourceDigest']).not.toBe(before['sourceDigest']);
    expect(after['convertedFrom']['lods']).toEqual([...MODEL_LOD_RATIOS]);
    expect(pieces(after)).toContain('figure_LOD1');
  });

  it('a model no level can be made of stays as it is, and the answer says why', async () => {
    // Its own levels are in the file.
    put(SCOUT, fbxOf(skinnedFigureGlb({ ...figure, seed: 34, levels: 3 })));
    const r = (await mustCommand(route, 'importAssets', { folder: 'assets/npcs' })) as Json;
    expect((r['folderImport'] as Json)['extracted']).toEqual([expect.objectContaining({ path: SCOUT, lods: expect.objectContaining({ authored: true, nodes: 0 }) })]);
    const v = versionOf(SCOUT);
    expect(v['convertedFrom']['lods']).toBeUndefined();
    const refused = await again({ assetIds: [v.assetId], generateLods: true });
    expect((refused['assetUpdate'] as Json)['failed']).toEqual([expect.objectContaining({ assetId: v.assetId, code: 'conversion_failed', message: expect.stringContaining('no level of detail could be made of it') })]);
    expect(versionOf(SCOUT)).toEqual(v);
  });

  it('a lost import cache is filled with the same again', async () => {
    const v = versionOf(GUARD);
    rmSync(join(project, 'cache', 'imported', v['convertedFrom']['sourceDigest']), { recursive: true });
    const r = await again({});
    expect((r['assetUpdate'] as Json)['rebuilt']).toEqual([{ assetId: v.assetId, file: GUARD }]);
    expect(versionOf(GUARD)).toEqual(v);
    expect(pieces(v)).toContain('figure_LOD1');
  });

  it('an uploaded FBX gets them at its publish, without another conversion', async () => {
    const bytes = fbxOf(skinnedFigureGlb({ ...figure, seed: 35 }));
    const at = `${tb.authUrl}/api/v1/projects/${PID}/content/stages`;
    const { stageId } = (await api(at, { body: {}, token: tb.adminToken, origin: null })).json as { stageId: string };
    await fetch(`${at}/${stageId}/bytes`, { method: 'PUT', headers: { authorization: `Bearer ${tb.adminToken}`, 'content-type': 'application/octet-stream', 'x-thirdlight-offset': '0', 'x-thirdlight-total': String(bytes.length) }, body: bytes as Uint8Array<ArrayBuffer> });
    const { proposal: p, convertedFrom } = (await api(`${at}/${stageId}/inspect`, { body: { kind: 'model' }, token: tb.adminToken, origin: null })).json as { proposal: Json; convertedFrom: Json };
    expect(convertedFrom).toEqual({ format: 'fbx', sourceDigest: digestOf(bytes), sourceByteLength: bytes.length, converter: { name: 'blender', version: VERSION } });
    const before = runs();
    const facts = { sourceDigest: p['sourceDigest'], sourceByteLength: p['sourceByteLength'], importRecipe: p['importRecipe'], metrics: p['metrics'], skin: p['skin'], convertedFrom, importedAt: '2026-12-26T00:00:00Z' };
    const r = (await mustCommand(route, 'publishAsset', { mode: 'create', assetId: 'ranger', kind: 'model', displayName: 'ranger', folder: 'assets/npcs', ...facts })) as Json;
    expect(r['textureExtraction']).toMatchObject({ images: [], lods: { nodes: 1 } });
    const v = versionOf('assets/npcs/ranger.fbx');
    expect(v).toMatchObject({ assetId: 'ranger', convertedFrom: { lods: [...MODEL_LOD_RATIOS] } });
    expect(v['metrics']['triangles']).toBeGreaterThan(p['metrics']['triangles']);
    expect(pieces(v)).toContain('figure_LOD1');

    // Imported again as it is recorded, and without them when that is said.
    await mustCommand(route, 'publishAsset', { mode: 'reimport', assetId: 'ranger', ...facts, generateLods: false });
    expect(versionOf('assets/npcs/ranger.fbx')).toMatchObject({ sourceDigest: p['sourceDigest'], metrics: p['metrics'] });
    expect(runs()).toBe(before);
  });
});
