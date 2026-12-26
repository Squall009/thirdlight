/**
 * Importing swappable parts, on real GLB files made in code
 * (`tests/support/skinned-figures.ts`):
 *
 * - The joint reader names a file's skin joints in skin order as three.js's
 *   loader names nodes; a bare skeleton without a skin gets its nodes in file
 *   order, each bound at its rest pose.
 * - The importer accepts skeleton-only files (with a skin and without),
 *   still refuses a file with nothing, and records the joints it read.
 * - Generated levels of a skinned mesh keep its skin and its joints and
 *   weights, and spare the rows it bends along; those of a face keep its
 *   morph targets, also as Blender writes them (sparse), and their names.
 * - Over HTTP: a publish records the proposal's joints, so the part check
 *   runs; a new model with bones gets generated levels unless its import says
 *   not to, and a reimport leaves both as they are until it asks.
 * - Over HTTP, a folder of parts in one `importAssets {folder, partFor}`:
 *   each new model is a part of the rig with skinned levels in its first
 *   version; a file whose bones the rig lacks is rejected alone and
 *   imported not at all; a known file the command names another rig for is
 *   rejected and keeps its versions; a rig the catalog lacks is refused.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { inspectGlb, loadMeshSimplifier } from '@thirdlight/asset-pipeline';
import { readModelSkins } from '@thirdlight/project-model';
import { MODEL_LOD_RATIOS } from '@thirdlight/project-model/limits';
import { composeMat4, invertMat4, mat4, mulMat4, readGlb } from '@thirdlight/shared';
import * as THREE from 'three';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAssetInspector } from '../../../packages/backend/src/asset-inspector';
import { generateGlbLods, type GlbLodReport } from '../../../packages/backend/src/glb-lods';
import { api, startBackend, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { mustCommand, sendCommand, type CommandRoute } from '../../support/commands';
import { packGlbBytes, skinnedFigureGlb } from '../../support/skinned-figures';

const JOINTS = 8;
const OPTIONS = { profile: 'gltf-glb', recipeVersion: 1, toolchain: { three: '0.186.0' } } as const;
type Json = Record<string, any>;
const jsonOf = (glb: Uint8Array): Json => {
  const parts = readGlb(glb);
  if (typeof parts === 'string') throw new Error(parts);
  return parts.json as Json;
};
const inspect = (bytes: Uint8Array): { status: string; skin?: { joints: string[] }[]; metrics?: { triangles: number }; diagnostics: { code: string }[] } =>
  createAssetInspector()(bytes, { now: () => 0, isCancelled: () => false, proposalId: () => `p-${'0'.repeat(32)}`, stageId: () => 'parts', expiresAt: () => '2030-01-01T00:00:00Z' }, { kind: 'model' }) as never;

describe('the joint reader', () => {
  it('names a skin\'s joints in skin order as the loader names nodes', () => {
    // Names with spaces and dots (the loader drops dots, turns spaces into _) and one repeated name (the loader adds _1).
    const names = ['Hips', 'Spine 01', 'Spine 01', 'Chest.L', 'Neck', 'Head', 'Head', 'Top'];
    const order = [3, 0, 1, 2, 7, 6, 5, 4];
    const glb = skinnedFigureGlb({ seed: 1, jointCount: JOINTS, jointName: (j) => names[j]!, skinOrder: order });
    const read = readModelSkins(glb);
    if (!read.ok) throw new Error(read.message);
    const loaderNames = ['Hips', 'Spine_01', 'Spine_01_1', 'ChestL', 'Neck', 'Head', 'Head_1', 'Top'];
    expect(read.fromNodes).toBe(false);
    expect(read.skins.map((s) => s.joints)).toEqual([order.map((j) => loaderNames[j])]);
    // The file's own inverse binds, in skin order.
    const segment = 1.6 / JOINTS;
    expect(read.skins[0]!.inverseBinds!.length).toBe(JOINTS * 16);
    order.forEach((j, k) => expect(read.skins[0]!.inverseBinds![k * 16 + 13]).toBeCloseTo(-j * segment, 6));
  });

  it('gives a bare skeleton without a skin its nodes in file order, bound at the inverse of their rest pose', () => {
    // A skeleton whose nodes are listed leaf first and carry a turn and a scale: file order, not hierarchy order.
    const rest = [
      { name: 'tip', translation: [0, 0.3, 0.1] },
      { name: 'mid', translation: [0, 0.5, 0], rotation: [0, Math.sin(0.3), 0, Math.cos(0.3)], children: [0] },
      { name: 'root', translation: [1, 0, -2], scale: [2, 2, 2], children: [1] },
    ];
    const glb = packGlbBytes({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [2] }], nodes: rest }, new Uint8Array(0));
    const read = readModelSkins(glb);
    if (!read.ok) throw new Error(read.message);
    expect(read.fromNodes).toBe(true);
    expect(read.skins.map((s) => s.joints)).toEqual([['tip', 'mid', 'root']]);
    const local = (n: (typeof rest)[number]): number[] => composeMat4(Array.from(mat4()), n.translation, (n as { rotation?: number[] }).rotation ?? [0, 0, 0, 1], (n as { scale?: number[] }).scale ?? [1, 1, 1]);
    const rootW = local(rest[2]!);
    const midW = mulMat4(Array.from(mat4()), rootW, local(rest[1]!));
    const tipW = mulMat4(Array.from(mat4()), midW, local(rest[0]!));
    const expected = [tipW, midW, rootW].flatMap((w) => invertMat4(Array.from(mat4()), w));
    read.skins[0]!.inverseBinds!.forEach((v, i) => expect(v).toBeCloseTo(expected[i]!, 9));
  });
});

describe('the importer and skeleton-only files', () => {
  it('records a skinned model\'s joints, accepts skeleton files with and without a skin, and still refuses an empty file', () => {
    const body = inspect(skinnedFigureGlb({ seed: 2, jointCount: JOINTS, skinOrder: [1, 0, 2, 3, 4, 5, 7, 6] }));
    expect(body.status).toBe('ok');
    expect(body.skin).toEqual([{ joints: ['joint1', 'joint0', 'joint2', 'joint3', 'joint4', 'joint5', 'joint7', 'joint6'] }]);

    const skinned = inspect(skinnedFigureGlb({ seed: 3, jointCount: JOINTS, mesh: false, clip: false }));
    expect(skinned.status).toBe('ok');
    expect(skinned.metrics?.triangles).toBe(0);
    expect(skinned.skin).toEqual([{ joints: Array.from({ length: JOINTS }, (_, j) => `joint${j}`) }]);

    const bare = inspect(skinnedFigureGlb({ seed: 4, jointCount: JOINTS, mesh: false, skin: false, clip: false }));
    expect(bare.status).toBe('ok');
    expect(bare.skin).toEqual([{ joints: Array.from({ length: JOINTS }, (_, j) => `joint${j}`) }]);

    // An unskinned mesh records no joints.
    const plain = inspect(skinnedFigureGlb({ seed: 5, jointCount: JOINTS, skin: false, clip: false }));
    expect(plain.status).toBe('ok');
    expect(plain.skin).toBeUndefined();

    const nothing = inspectGlb(packGlbBytes({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [] }], buffers: [{ byteLength: 0 }] }, new Uint8Array(0)), OPTIONS);
    expect(nothing.status).toBe('rejected');
    expect(nothing.diagnostics[0]!.code).toBe('asset_mesh_invalid');

    // A skeleton of more bones than a skin may have is refused by the same cap.
    const big = inspect(skinnedFigureGlb({ seed: 6, jointCount: 129, mesh: false, skin: false, clip: false }));
    expect(big.status).toBe('rejected');
    expect(big.diagnostics[0]!.code).toBe('asset_limits_exceeded');
  });
});

describe('generated levels of a skinned mesh', () => {
  it('keep the skin, the joints and the weights, with triangles falling by the ratios', async () => {
    const s = await loadMeshSimplifier();
    const glb = skinnedFigureGlb({ seed: 7, jointCount: JOINTS, sides: 24, ringsPerJoint: 8, clip: false });
    const made = generateGlbLods(glb, s, [0.5, 0.25]);
    expect(made.glb).not.toBeNull();
    const report = made.report as GlbLodReport;
    expect(report.nodes).toBe(1);
    const json = jsonOf(made.glb!);
    const levels = (json['nodes'] as Json[]).filter((n) => /^figure_LOD\d$/.test(n['name']));
    expect(levels.map((n) => n['name'])).toEqual(['figure_LOD0', 'figure_LOD1', 'figure_LOD2']);
    const base = (json['meshes'] as Json[])[0]!['primitives'][0]['attributes'];
    for (const n of levels) {
      expect(n['skin']).toBe(0);
      const attrs = (json['meshes'] as Json[])[n['mesh']]!['primitives'][0]['attributes'];
      expect(attrs['JOINTS_0']).toBe(base['JOINTS_0']);
      expect(attrs['WEIGHTS_0']).toBe(base['WEIGHTS_0']);
      expect(attrs['POSITION']).toBe(base['POSITION']);
    }
    const [t0, t1, t2] = report.triangles as [number, number, number];
    expect(t0).toBe(8 * 8 * 24 * 2);
    expect(t1).toBeLessThanOrEqual(Math.ceil(t0 * 0.5));
    expect(t2).toBeLessThanOrEqual(Math.ceil(t0 * 0.25));
    expect(t2).toBeLessThan(t1);
    // The importer takes the file with its levels and still reads one skin.
    const p = inspect(made.glb!);
    expect(p.status).toBe('ok');
    expect(p.skin).toEqual([{ joints: Array.from({ length: JOINTS }, (_, j) => `joint${j}`) }]);
  });

  it('keep the face: every level morphs by the targets of the mesh, as the file writes them, by the same names and from the same weights', async () => {
    const s = await loadMeshSimplifier();
    const targets = Array.from({ length: 9 }, (_, t) => `shape${t}`);
    // By bones and not; the weights are all a clip moves of the one without.
    for (const skin of [true, false]) {
      const glb = skinnedFigureGlb({ seed: 9, jointCount: JOINTS, sides: 24, ringsPerJoint: 8, skin, clip: false, face: { targets, rest: targets.map((_, t) => t / 10), sparse: true, talk: true } });
      const source = inspect(glb);
      expect(source.status, JSON.stringify(source.diagnostics)).toBe('ok');
      const made = generateGlbLods(glb, s);
      expect(made.report).toMatchObject({ nodes: 1, skipped: [] });
      expect(inspect(made.glb!).status).toBe('ok');
      const json = jsonOf(made.glb!);
      const levels = (json['nodes'] as Json[]).filter((n) => /^figure_LOD\d$/.test(n['name'])).map((n) => json['meshes'][n['mesh']] as Json);
      expect(levels.length).toBeGreaterThan(2);
      const [full] = jsonOf(glb)['meshes'] as Json[];
      expect(full!['primitives'][0].targets).toHaveLength(targets.length);
      for (const mesh of levels) {
        expect(mesh['primitives'][0].targets).toEqual(full!['primitives'][0].targets);
        expect(mesh['extras']).toEqual({ targetNames: targets });
        expect(mesh['weights']).toEqual(full!['weights']);
      }
      // What says how the targets move the vertices is still where it was, and what it was.
      const before = jsonOf(glb);
      expect((json['accessors'] as Json[]).slice(0, before['accessors'].length)).toEqual(before['accessors']);
    }
  });

  it('are made for the body bent: a straight tail stays closer to itself curled up than one simplified as a rigid tube, and its levels say how far off they are', async () => {
    const s = await loadMeshSimplifier();
    const coarsest = (skin: boolean): { indices: number[]; error: number; positions: Float32Array } => {
      const made = generateGlbLods(skinnedFigureGlb({ seed: 8, jointCount: JOINTS, sides: 24, ringsPerJoint: 8, radius: 0.08, skin, clip: false }), s);
      const { json, bin } = readGlb(made.glb!) as { json: Json; bin: Uint8Array };
      const node = (json['nodes'] as Json[]).filter((n) => /^figure_LOD\d$/.test(n['name'])).at(-1)!;
      const prim = json['meshes'][node['mesh']]['primitives'][0];
      const bytes = (i: number, size: number): Uint8Array => bin.slice(json['bufferViews'][json['accessors'][i]['bufferView']]['byteOffset']).slice(0, json['accessors'][i]['count'] * size);
      return { indices: [...new Uint16Array(bytes(prim['indices'], 2).buffer)], error: node['extras']['lodError'], positions: new Float32Array(bytes(prim['attributes']['POSITION'], 12).buffer) };
    };
    const [bends, rigid] = [coarsest(true), coarsest(false)];
    for (const { indices } of [bends, rigid]) expect(indices.length / 3).toBeLessThanOrEqual((JOINTS * 8 * 24 * 2) / 8);
    // The tail curled up: every joint turned a quarter of a right angle on the one below, a vertex between two of them carried by both.
    const segment = 1.6 / JOINTS;
    const turn = (j: number): THREE.Matrix4 => new THREE.Matrix4().makeRotationX(j * (Math.PI / 8));
    const joints: THREE.Vector3[] = [new THREE.Vector3()];
    for (let j = 1; j < JOINTS; j += 1) joints.push(new THREE.Vector3(0, segment, 0).applyMatrix4(turn(j - 1)).add(joints[j - 1]!));
    const curled = Array.from({ length: bends.positions.length / 3 }, (_, v) => {
      const rest = new THREE.Vector3().fromArray(bends.positions, v * 3);
      const below = Math.min(JOINTS - 1, Math.floor(rest.y / segment + 1e-6));
      const above = Math.min(JOINTS - 1, below + 1);
      const by = (j: number): THREE.Vector3 => rest.clone().setY(rest.y - j * segment).applyMatrix4(turn(j)).add(joints[j]!);
      return by(below).lerp(by(above), Math.min(1, Math.max(0, rest.y / segment - below)));
    });
    /** How far the full tail's vertices lie from a level's surface, curled (m, the mean of the squares' root). */
    const off = (indices: readonly number[]): number => {
      const triangles = Array.from({ length: indices.length / 3 }, (_, t) => new THREE.Triangle(curled[indices[t * 3]!], curled[indices[t * 3 + 1]!], curled[indices[t * 3 + 2]!]));
      const near = new THREE.Vector3();
      const squares = curled.map((p) => Math.min(...triangles.map((t) => t.closestPointToPoint(p, near).distanceToSquared(p))));
      return Math.sqrt(squares.reduce((a, b) => a + b, 0) / squares.length);
    };
    const [found, asRigid] = [off(bends.indices), off(rigid.indices)];
    expect(found).toBeLessThan(asRigid / 2);
    const says = bends.error * Math.hypot(0.16, 1.6, 0.16);
    expect(says / found).toBeGreaterThan(1);
    expect(says / found).toBeLessThan(3);
    expect(rigid.error * 1.6).toBeLessThan(asRigid / 20);
  });
});

describe('importing parts over HTTP', () => {
  const PID = 'demo-0001';
  let tb: TestBackend;
  let route: CommandRoute;
  const body = skinnedFigureGlb({ seed: 11, jointCount: JOINTS, sides: 24, ringsPerJoint: 8 });
  const chest = skinnedFigureGlb({ seed: 12, jointCount: JOINTS, from: 3, to: 6, sides: 24, ringsPerJoint: 8, clip: false, radius: 0.24 });
  const skeleton = skinnedFigureGlb({ seed: 13, jointCount: JOINTS, mesh: false, skin: false });

  /** Stage and inspect the bytes; the proposal's facts as a publish's args (its joints included). */
  async function facts(bytes: Uint8Array): Promise<Record<string, unknown>> {
    const made = (await api(`${tb.authUrl}/api/v1/projects/${PID}/content/stages`, { body: {}, token: tb.adminToken, origin: null })).json as { stageId: string };
    const put = await fetch(`${tb.authUrl}/api/v1/projects/${PID}/content/stages/${made.stageId}/bytes`, { method: 'PUT', headers: { authorization: `Bearer ${tb.adminToken}`, 'content-type': 'application/octet-stream', 'x-thirdlight-offset': '0', 'x-thirdlight-total': String(bytes.length) }, body: bytes as Uint8Array<ArrayBuffer> });
    expect(put.status).toBe(200);
    const p = ((await api(`${tb.authUrl}/api/v1/projects/${PID}/content/stages/${made.stageId}/inspect`, { body: { kind: 'model' }, token: tb.adminToken, origin: null })).json as { proposal: Record<string, unknown> }).proposal;
    expect(p['status']).toBe('ok');
    return { sourceDigest: p['sourceDigest'], sourceByteLength: p['sourceByteLength'], importRecipe: p['importRecipe'], metrics: p['metrics'], ...(p['skin'] !== undefined ? { skin: p['skin'] } : {}) };
  }
  const versionOf = (assetId: string): Json => {
    const read = tb.backend._test.service.readCapturedV3(PID);
    if (!read.ok) throw new Error('no project');
    const a = ((read.read as unknown as { content: { assets: Json[] } }).content.assets).find((x) => x['assetId'] === assetId)!;
    return (a['versions'] as Json[]).find((v) => v['version'] === a['currentVersion'])!;
  };

  beforeAll(async () => {
    tb = await startBackend({ projectId: PID });
    route = { projectId: PID, command: async (b) => (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: b, token: tb.adminToken, origin: null })).json as Record<string, unknown> };
    const at = '2026-12-13T00:00:00Z';
    await mustCommand(route, 'publishAsset', { mode: 'create', assetId: 'body', kind: 'model', displayName: 'body', ...(await facts(body)), importedAt: at });
    await mustCommand(route, 'publishAsset', { mode: 'create', assetId: 'chest', kind: 'model', displayName: 'chest', ...(await facts(chest)), generateLods: false, importedAt: at });
    await mustCommand(route, 'publishAsset', { mode: 'create', assetId: 'skeleton', kind: 'model', displayName: 'skeleton', ...(await facts(skeleton)), importedAt: at });
  }, 120_000);
  afterAll(async () => {
    await tb.teardown();
  });

  it('records the joints the inspection read, so a part of a skeleton-only rig is checked by name', async () => {
    const joints = Array.from({ length: JOINTS }, (_, j) => `joint${j}`);
    expect(versionOf('body')['skin']).toEqual([{ joints }]);
    expect(versionOf('skeleton')['skin']).toEqual([{ joints }]);
    await mustCommand(route, 'setAssetOptions', { assetId: 'body', partFor: 'skeleton' });
    await mustCommand(route, 'setAssetOptions', { assetId: 'chest', partFor: 'skeleton' });
  });

  it('gives a new model with bones levels unless its import says not to, and leaves both as they are on a reimport that says nothing', async () => {
    const joints = Array.from({ length: JOINTS }, (_, j) => `joint${j}`);
    const own = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
    /** An asset's current version: its levels' shares (null: none), and whether it is stored as its file is. */
    const now = (assetId: string, bytes: Uint8Array): { lods: number[] | null; asItIs: boolean; skin: unknown } => {
      const v = versionOf(assetId);
      return { lods: v['convertedFrom']?.['lods'] ?? null, asItIs: v['sourceDigest'] === own(bytes), skin: v['skin'] };
    };
    const [levelled, plain] = [{ lods: [...MODEL_LOD_RATIOS], asItIs: false, skin: [{ joints }] }, { lods: null, asItIs: true, skin: [{ joints }] }];
    expect(now('body', body)).toEqual(levelled);
    expect(now('chest', chest)).toEqual(plain);
    // A skeleton has bones and nothing to draw: it is stored as it is.
    expect(now('skeleton', skeleton)).toEqual(plain);

    const again = async (assetId: string, bytes: Uint8Array, at: string, asked: Json = {}): Promise<void> => {
      const r = await sendCommand(route, 'publishAsset', { mode: 'reimport', assetId, ...(await facts(bytes)), ...asked, importedAt: `2026-12-13T00:00:${at}Z` });
      // The same bytes again are no change, or a new version of the same bytes.
      expect(r['ok'] === true || (r['error'] as { code?: string }).code === 'no_change', JSON.stringify(r['error'])).toBe(true);
    };
    await again('body', body, '01');
    await again('chest', chest, '01');
    expect(now('body', body)).toEqual(levelled);
    expect(now('chest', chest)).toEqual(plain);
    await again('body', body, '02', { generateLods: false });
    await again('chest', chest, '02', { generateLods: true });
    expect(now('body', body)).toEqual(plain);
    expect(now('chest', chest)).toEqual(levelled);
  });
});

describe('importing a folder of parts over HTTP', () => {
  const PID = 'demo-0001';
  let tb: TestBackend;
  type Asset = { assetId: string; partFor?: string; currentVersion: number; versions: Json[] };
  const put = (rel: string, bytes: Uint8Array): void => {
    const dir = join(tb.root, 'data', 'projects', PID);
    mkdirSync(join(dir, ...rel.split('/').slice(0, -1)), { recursive: true });
    writeFileSync(join(dir, ...rel.split('/')), bytes);
  };
  const assets = (): Asset[] => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return (r.read as unknown as { content: { assets: Asset[] } }).content.assets;
  };
  const fileOf = (a: Asset): string | undefined => {
    const v = a.versions.find((x) => x['version'] === a.currentVersion)!;
    return v['convertedFrom']?.['sourcePath'] ?? v['sourcePath'];
  };
  const byFile = (path: string): Asset | undefined => assets().find((a) => fileOf(a) === path);
  let parts: CommandRoute;
  const importFolder = (args: Record<string, unknown>): Promise<Json> => sendCommand(parts, 'importAssets', args) as Promise<Json>;
  const figure = { jointCount: JOINTS, sides: 24, ringsPerJoint: 8, clip: false } as const;
  const PARTS = ['assets/parts/legs.glb', 'assets/parts/chest.glb', 'assets/parts/helm.glb'];
  const ALIEN = 'assets/parts/tail.glb';

  beforeAll(async () => {
    tb = await startBackend({ projectId: PID });
    parts = { projectId: PID, command: async (b) => (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: b, token: tb.adminToken, origin: null })).json as Record<string, unknown> };
    put('assets/rigs/hero.glb', skinnedFigureGlb({ seed: 21, jointCount: JOINTS, mesh: false, skin: false }));
    put('assets/rigs/beast.glb', skinnedFigureGlb({ seed: 22, jointCount: JOINTS, mesh: false, skin: false, clip: false }));
    expect((await importFolder({ folder: 'assets/rigs' }))['ok']).toBe(true);
    put(PARTS[0]!, skinnedFigureGlb({ ...figure, seed: 23, from: 0, to: 3 }));
    put(PARTS[1]!, skinnedFigureGlb({ ...figure, seed: 24, from: 3, to: 6, radius: 0.24 }));
    put(PARTS[2]!, skinnedFigureGlb({ ...figure, seed: 25, from: 6, to: 8 }));
    // Bones the rigs lack.
    put(ALIEN, skinnedFigureGlb({ ...figure, seed: 26, jointName: (j) => `tail${j}` }));
  }, 120_000);
  afterAll(async () => {
    await tb.teardown();
  });

  it('makes every new model a part with skinned levels in its first version; a file the rig cannot wear is rejected alone', async () => {
    const hero = byFile('assets/rigs/hero.glb')!.assetId;
    const before = assets().length;
    const r = await importFolder({ folder: 'assets/parts', partFor: hero });
    expect(r['ok']).toBe(true);
    const report = r['folderImport'] as Json;
    expect(report['rejected']).toEqual([expect.objectContaining({ path: ALIEN, code: 'part_bones_missing' })]);
    expect(byFile(ALIEN)).toBeUndefined();
    expect(assets().length).toBe(before + 3);
    for (const path of PARTS) {
      const a = byFile(path)!;
      expect(a.partFor).toBe(hero);
      expect(a.currentVersion).toBe(1);
      const v = a.versions.find((x) => x['version'] === 1)!;
      expect(v['metrics']['triangles']).toBeGreaterThan(300);
      expect(v['convertedFrom']['lods']).toEqual([...MODEL_LOD_RATIOS]);
      expect(v['skin']).toEqual([{ joints: Array.from({ length: JOINTS }, (_, j) => `joint${j}`) }]);
    }
  });

  it('rejects a known file the command names another rig for, and leaves it as it is', async () => {
    const beast = byFile('assets/rigs/beast.glb')!.assetId;
    const hero = byFile('assets/rigs/hero.glb')!.assetId;
    // A changed file that would otherwise come in again.
    put(PARTS[0]!, skinnedFigureGlb({ ...figure, seed: 27, from: 0, to: 4 }));
    const versions = PARTS.map((p) => byFile(p)!.versions.length);
    const before = assets().length;
    const r = await importFolder({ folder: 'assets/parts', partFor: beast });
    const report = r['folderImport'] as Json;
    const rejected = report['rejected'] as Json[];
    for (const path of PARTS) expect(rejected).toContainEqual(expect.objectContaining({ path, code: 'part_for_differs' }));
    expect(rejected).toContainEqual(expect.objectContaining({ path: ALIEN, code: 'part_bones_missing' }));
    expect(report['reimported'] ?? []).toEqual([]);
    expect(assets().length).toBe(before);
    PARTS.forEach((p, i) => {
      expect(byFile(p)!.versions.length).toBe(versions[i]);
      expect(byFile(p)!.partFor).toBe(hero);
    });
    // The same rig as the record's: the changed file comes in again, still a part.
    const again = await importFolder({ folder: 'assets/parts', partFor: hero });
    expect(((again['folderImport'] as Json)['reimported'] as Json[]).map((x) => x['path'])).toEqual([PARTS[0]]);
    expect(byFile(PARTS[0]!)!.partFor).toBe(hero);
  });

  it('refuses a rig the catalog lacks before reading the folder', async () => {
    const before = assets().length;
    const r = await importFolder({ folder: 'assets/parts', partFor: 'no-such-rig' });
    expect(r['ok']).toBe(false);
    expect((r['error'] as Json)['code']).toBe('asset_not_found');
    expect(assets().length).toBe(before);
  });
});
