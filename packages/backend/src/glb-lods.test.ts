/**
 * Generated levels of detail ("generate LODs", an import setting):
 *
 * - in the file: a mesh node becomes `<name>_LOD0` with coarser siblings that
 *   share its vertex data and say how far they lie from it; a dense mesh gets
 *   more of them, and none that would never be drawn; they are made for the
 *   mesh its morph targets make of it too; LOD0's triangles are put in
 *   another order only where nothing else reads them and none is lost;
 *   a node that cannot get simpler and a model with authored levels are left
 *   as they are; the importer accepts the result;
 * - over HTTP: a model published with `generateLods: true` is stored with its
 *   levels (`convertedFrom.lods`), one without bones published without is
 *   stored as it was, a re-import keeps the levels, the file check makes the
 *   same bytes again when the cache lost them, and a folder import generates
 *   them when asked (`tests/integration/parts/parts-import.test.ts`: models
 *   with bones, which get them unasked).
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { loadMeshSimplifier } from '@thirdlight/asset-pipeline';
import { LOD_ERROR_SCREEN, MESH_LOD_RATIOS_DEFAULT, MODEL_LOD_LEAST_TRIANGLES, MODEL_LOD_RATIOS } from '@thirdlight/project-model/limits';

import { createAssetInspector } from './asset-inspector';
import { glbBytes, readGlb } from '@thirdlight/shared';
import { generateGlbLods, type GlbLodReport } from './glb-lods';
import { api, mkRequestId, startBackend, type TestBackend } from './test-helpers';

const PID = 'demo-0001';

/** A welded UV sphere (radius 1). */
function sphere(seg: number, rings: number): { positions: number[]; indices: number[] } {
  const p: number[] = [0, 1, 0];
  for (let j = 1; j < rings; j++) {
    const v = (j / rings) * Math.PI;
    for (let i = 0; i < seg; i++) {
      const u = (i / seg) * Math.PI * 2;
      p.push(Math.sin(v) * Math.cos(u), Math.cos(v), Math.sin(v) * Math.sin(u));
    }
  }
  p.push(0, -1, 0);
  const bottom = p.length / 3 - 1;
  const at = (j: number, i: number): number => 1 + (j - 1) * seg + (i % seg);
  const idx: number[] = [];
  for (let i = 0; i < seg; i++) idx.push(0, at(1, i + 1), at(1, i));
  for (let j = 1; j < rings - 1; j++) for (let i = 0; i < seg; i++) idx.push(at(j, i), at(j, i + 1), at(j + 1, i), at(j, i + 1), at(j + 1, i + 1), at(j + 1, i));
  for (let i = 0; i < seg; i++) idx.push(bottom, at(rings - 1, i), at(rings - 1, i + 1));
  return { positions: p, indices: idx };
}
const QUAD = { positions: [-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1], indices: [0, 2, 1, 0, 3, 2] };
/** A flat sheet of `cells` × `cells` squares of side 1. */
function sheet(cells: number): { positions: number[]; indices: number[] } {
  const at = (x: number, z: number): number => z * (cells + 1) + x;
  const out = { positions: [] as number[], indices: [] as number[] };
  for (let z = 0; z <= cells; z++) for (let x = 0; x <= cells; x++) out.positions.push(x, 0, z);
  for (let z = 0; z < cells; z++) for (let x = 0; x < cells; x++) out.indices.push(at(x, z), at(x, z + 1), at(x + 1, z), at(x + 1, z), at(x, z + 1), at(x + 1, z + 1));
  return out;
}

/** A GLB of mesh nodes (each its own mesh with its morph targets, a root of the scene); `names` of `extraNodes` are plain empties. */
function meshGlb(nodes: { name: string; mesh: { positions: number[]; indices: number[]; targets?: number[][] } }[], tag: string, extraNodes: string[] = []): Uint8Array {
  const parts: Uint8Array[] = [];
  const views: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  let offset = 0;
  const view = (data: Uint8Array, target: number): number => {
    const pad = (4 - (data.length % 4)) % 4;
    views.push({ buffer: 0, byteOffset: offset, byteLength: data.length, target });
    parts.push(data, new Uint8Array(pad));
    offset += data.length + pad;
    return views.length - 1;
  };
  const meshes = nodes.map((n) => {
    const pos = new Float32Array(n.mesh.positions);
    const min = [0, 1, 2].map((c) => Math.min(...n.mesh.positions.filter((_, i) => i % 3 === c)));
    const max = [0, 1, 2].map((c) => Math.max(...n.mesh.positions.filter((_, i) => i % 3 === c)));
    accessors.push({ bufferView: view(new Uint8Array(pos.buffer), 34962), componentType: 5126, count: pos.length / 3, type: 'VEC3', min, max });
    const p = accessors.length - 1;
    accessors.push({ bufferView: view(new Uint8Array(new Uint16Array(n.mesh.indices).buffer), 34963), componentType: 5123, count: n.mesh.indices.length, type: 'SCALAR' });
    const indices = accessors.length - 1;
    const targets = (n.mesh.targets ?? []).map((moves) => ({ POSITION: accessors.push({ bufferView: view(new Uint8Array(new Float32Array(moves).buffer), 34962), componentType: 5126, count: pos.length / 3, type: 'VEC3' }) - 1 }));
    return { name: n.name, primitives: [{ attributes: { POSITION: p }, indices, ...(targets.length > 0 ? { targets } : {}) }] };
  });
  const bin = new Uint8Array(offset);
  let at = 0;
  for (const part of parts) {
    bin.set(part, at);
    at += part.length;
  }
  const allNodes = [...nodes.map((n, i) => ({ name: n.name, mesh: i, translation: [i * 3, 0, 0] })), ...extraNodes.map((name) => ({ name }))];
  const json = { asset: { version: '2.0', extras: { tag } }, scene: 0, scenes: [{ nodes: allNodes.map((_, i) => i) }], nodes: allNodes, meshes, accessors, bufferViews: views, buffers: [{ byteLength: bin.length }] };
  return glbBytes(JSON.stringify(json), bin);
}

type Json = Record<string, any>;
const jsonOf = (glb: Uint8Array): Json => {
  const parts = readGlb(glb);
  if (typeof parts === 'string') throw new Error(parts);
  return parts.json as Json;
};
/** The index list of a mesh's first primitive (16-bit). */
const trianglesOf = (glb: Uint8Array, mesh: number): number[] => {
  const { json, bin } = readGlb(glb) as { json: Json; bin: Uint8Array };
  const acc = json['accessors'][json['meshes'][mesh].primitives[0].indices];
  const from = json['bufferViews'][acc.bufferView].byteOffset + (acc.byteOffset ?? 0);
  return Array.from({ length: acc.count }, (_, i) => new DataView(bin.buffer, bin.byteOffset).getUint16(from + i * 2, true));
};
/** The triangles whatever their order, each from its lowest vertex on (its winding kept). */
const sortedTriangles = (indices: readonly number[]): string[] =>
  Array.from({ length: indices.length / 3 }, (_, t) => {
    const tri = indices.slice(t * 3, t * 3 + 3);
    const first = tri.indexOf(Math.min(...tri));
    return [...tri.slice(first), ...tri.slice(0, first)].join(' ');
  }).sort();
const inspect = (bytes: Uint8Array): { status: string; metrics?: { triangles: number } } => createAssetInspector()(bytes, { now: () => 0, isCancelled: () => false, proposalId: () => `p-${'0'.repeat(32)}`, stageId: () => 'extract', expiresAt: () => '2030-01-01T00:00:00Z' }, { kind: 'model' }) as never;

describe('generated levels in a GLB', () => {
  it('turns each mesh node that can get simpler into levels beside it, sharing its vertices; the importer accepts the file', async () => {
    const s = await loadMeshSimplifier();
    const ball = sphere(48, 24);
    const glb = meshGlb([{ name: 'rock', mesh: ball }, { name: 'plank', mesh: QUAD }], 'a', ['marker']);
    const made = generateGlbLods(glb, s);
    expect(made.glb).not.toBeNull();
    const report = made.report as GlbLodReport;
    expect(report.nodes).toBe(1);
    expect(report.skipped).toEqual([{ node: 'plank', reason: 'it cannot get simpler within the error bound' }]);
    const tris = ball.indices.length / 3;
    expect(report.triangles[0]).toBe(tris);
    expect(report.triangles).toHaveLength(1 + MESH_LOD_RATIOS_DEFAULT.length);
    report.triangles.slice(1).forEach((t, i) => expect(t).toBeLessThanOrEqual(Math.ceil(tris * MESH_LOD_RATIOS_DEFAULT[i]!) + 1));
    const json = jsonOf(made.glb!);
    expect(json['nodes'].map((n: Json) => n.name)).toEqual(['rock_LOD0', 'plank', 'marker', 'rock_LOD1', 'rock_LOD2', 'rock_LOD3']);
    // The levels stand where the node stands, in the scene's roots, and draw its vertex data with their own indices.
    expect(json['scenes'][0].nodes).toEqual([0, 1, 2, 3, 4, 5]);
    const levelMeshes = json['nodes'].slice(3).map((n: Json) => json['meshes'][n.mesh]);
    for (const n of json['nodes'].slice(3)) expect(n.translation).toEqual([0, 0, 0]);
    for (const m of levelMeshes) expect(m.primitives[0].attributes.POSITION).toBe(json['meshes'][0].primitives[0].attributes.POSITION);
    expect(levelMeshes.map((m: Json) => json['accessors'][m.primitives[0].indices].count / 3)).toEqual(report.triangles.slice(1));
    // What was in the file is at the start of the binary chunk, byte for byte but for the order of the triangles that got levels.
    const [before, after] = [glb, made.glb!].map((g) => readGlb(g) as { bin: Uint8Array });
    const list = json['bufferViews'][1] as { byteOffset: number; byteLength: number };
    expect(trianglesOf(made.glb!, 0)).not.toEqual(ball.indices);
    expect(sortedTriangles(trianglesOf(made.glb!, 0))).toEqual(sortedTriangles(ball.indices));
    for (const [from, to] of [[0, list.byteOffset], [list.byteOffset + list.byteLength, before!.bin.length]]) expect(Buffer.from(after!.bin.subarray(from, to)).equals(Buffer.from(before!.bin.subarray(from, to)))).toBe(true);
    const inspected = inspect(made.glb!);
    expect(inspected.status).toBe('ok');
    expect(inspected.metrics!.triangles).toBe(report.triangles.reduce((a, b) => a + b, 0) + 2);
  });

  it('each level says how far it lies from the full one; a dense mesh gets more levels, and none the next would always stand in for', async () => {
    const s = await loadMeshSimplifier();
    const levelsOf = (mesh: { positions: number[]; indices: number[] }): { triangles: number[]; errors: number[] } => {
      const made = generateGlbLods(meshGlb([{ name: 'body', mesh }], 'levels'), s);
      return { triangles: (made.report as GlbLodReport).triangles, errors: jsonOf(made.glb!)['nodes'].slice(1).map((n: Json) => n.extras.lodError) };
    };
    const light = levelsOf(sphere(48, 24));
    expect(light.triangles).toHaveLength(1 + MESH_LOD_RATIOS_DEFAULT.length);
    // With two triangles to a square of side h, their long side lies h² / 4 below a ball of radius 1 at its middle: a level is about that far off.
    light.errors.forEach((e, i) => {
      const below = (4 * Math.PI * 2) / light.triangles[i + 1]! / 4 / Math.hypot(2, 2, 2);
      expect(e / below).toBeGreaterThan(1);
      expect(e / below).toBeLessThan(4);
    });
    const dense = levelsOf(sphere(200, 100));
    const last = dense.triangles.at(-1)!;
    expect(last).toBeLessThan(dense.triangles[0]! * MESH_LOD_RATIOS_DEFAULT.at(-1)! * 0.6);
    expect(last).toBeGreaterThan(MODEL_LOD_LEAST_TRIANGLES * 0.8);
    for (const { errors } of [light, dense]) {
      expect(errors).toEqual([...errors].sort((a, b) => a - b));
      expect(errors.slice(1).every((e) => e > LOD_ERROR_SCREEN)).toBe(true);
    }
    // A quarter of its triangles are as good as all of them, however large it is drawn: there is no level of half.
    expect(dense.errors[0]).toBeLessThan(LOD_ERROR_SCREEN);
    expect(dense.triangles[1]).toBeLessThan(dense.triangles[0]! * 0.3);
    // A flat sheet is as good at its coarsest: one level.
    const flat = levelsOf(sheet(24));
    expect(flat.triangles).toHaveLength(2);
    expect(flat.errors[0]).toBeLessThan(LOD_ERROR_SCREEN / 10);
  });

  it('is made for what morph targets do to a mesh, a few of them or many: a sheet that is flat until one puffs it up is as close to itself puffed up as it says', async () => {
    const s = await loadMeshSimplifier();
    const flat = sheet(32);
    /** Every vertex up by what one target puffs the sheet up round a place. */
    const puff = (px: number, pz: number): number[] => flat.positions.map((_, i) => {
      if (i % 3 !== 1) return 0;
      const far = Math.hypot(flat.positions[i - 1]! - px, flat.positions[i + 1]! - pz) / 6;
      return far >= 1 ? 0 : 3 * Math.cos((far * Math.PI) / 2) ** 2;
    });
    /** How far off a level is with a target at work: the most any of the full sheet's vertices lies above or below it. */
    const off = (indices: readonly number[], moves: readonly number[]): number => {
      const at = (v: number): [number, number, number] => [flat.positions[v * 3]!, flat.positions[v * 3 + 2]!, moves[v * 3 + 1]!];
      const above = (v: number): number => {
        const [x, z, y] = at(v);
        for (let t = 0; t < indices.length; t += 3) {
          const [[ax, az, ay], [bx, bz, by], [cx, cz, cy]] = [at(indices[t]!), at(indices[t + 1]!), at(indices[t + 2]!)];
          const whole = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
          const b = ((x - ax) * (cz - az) - (cx - ax) * (z - az)) / whole;
          const c = ((bx - ax) * (z - az) - (x - ax) * (bz - az)) / whole;
          if (b >= -1e-6 && c >= -1e-6 && b + c <= 1 + 1e-6) return Math.abs(ay + b * (by - ay) + c * (cy - ay) - y);
        }
        throw new Error('the level has a hole');
      };
      return Math.max(...Array.from({ length: flat.positions.length / 3 }, (_, v) => above(v)));
    };
    const levelsWith = (targets: number[][]): { indices: number[]; says: number }[] => {
      const made = generateGlbLods(meshGlb([{ name: 'cheek', mesh: { ...flat, ...(targets.length > 0 ? { targets } : {}) } }], 'puffs'), s).glb!;
      return jsonOf(made)['nodes'].slice(1).map((n: Json) => ({ indices: trianglesOf(made, n.mesh), says: n.extras.lodError * Math.hypot(32, 32) }));
    };
    const puffs = Array.from({ length: 20 }, (_, i) => puff(6 + ((i * 11) % 21), 6 + ((i * 17) % 21)));
    const [unseen] = levelsWith([]);
    for (const count of [3, 20]) {
      const targets = puffs.slice(0, count);
      const levels = levelsWith(targets);
      expect(levels.length).toBeGreaterThan(1);
      for (const { indices, says } of levels) {
        const farthest = Math.max(...targets.map((t) => off(indices, t)));
        expect(farthest).toBeLessThan(3 * says);
        expect(says).toBeLessThan(3 * farthest + 0.001);
      }
      // As the flat sheet it is at rest it would be drawn with next to nothing of what they move, and said to be perfect.
      expect(Math.max(...targets.map((t) => off(unseen!.indices, t)))).toBeGreaterThan(1000 * unseen!.says);
    }
  });

  it('puts triangles in another order only where nothing else draws the same list, and never those of a see-through surface', async () => {
    const s = await loadMeshSimplifier();
    const ball = sphere(48, 24);
    const parts = readGlb(meshGlb(['glass', 'rock', 'half', 'patched'].map((name) => ({ name, mesh: ball })), 'e')) as { json: Json; bin: Uint8Array };
    const j = parts.json;
    j['materials'] = [{ alphaMode: 'BLEND' }];
    j['meshes'][0].primitives[0].material = 0;
    // The third draws the second half of the second's list through an accessor of its own.
    const [whole, half] = [1, 2].map((m) => j['accessors'][j['meshes'][m].primitives[0].indices]);
    Object.assign(half, { bufferView: whole.bufferView, byteOffset: (whole.count / 2) * 2, count: whole.count / 2 });
    // Of the fourth's an element is given apart (the first: vertex 0, as it is).
    const patched = j['accessors'][j['meshes'][3].primitives[0].indices];
    patched.sparse = { count: 1, indices: { bufferView: patched.bufferView, componentType: 5123 }, values: { bufferView: patched.bufferView } };
    const made = generateGlbLods(glbBytes(JSON.stringify(j), parts.bin), s);
    expect((made.report as GlbLodReport).nodes).toBe(4);
    expect(trianglesOf(made.glb!, 0)).toEqual(ball.indices);
    expect(trianglesOf(made.glb!, 1)).toEqual(ball.indices);
    expect(trianglesOf(made.glb!, 2)).toEqual(ball.indices.slice(ball.indices.length / 2));
    expect(trianglesOf(made.glb!, 3)).toEqual(ball.indices);
  });

  it('leaves a model with authored levels as it is, an animated node as it is, and says why nothing was made', async () => {
    const s = await loadMeshSimplifier();
    // A node an animation moves keeps its single level (a level beside it would stand still).
    const parts = readGlb(meshGlb([{ name: 'fan', mesh: sphere(32, 16) }], 'c')) as { json: Json; bin: Uint8Array };
    const animatedJson = { ...parts.json, animations: [{ channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }], samplers: [{ input: 0, output: 0 }] }] };
    const animated = generateGlbLods(glbBytes(JSON.stringify(animatedJson), parts.bin), s);
    expect(animated.glb).toBeNull();
    expect((animated.report as GlbLodReport).skipped).toEqual([{ node: 'fan', reason: 'an animation moves it' }]);
    const authored = generateGlbLods(meshGlb([{ name: 'tree_LOD0', mesh: sphere(16, 8) }, { name: 'tree_LOD1', mesh: QUAD }], 'b'), s);
    expect(authored.glb).toBeNull();
    expect((authored.report as GlbLodReport).authored).toBe(true);
    expect(generateGlbLods(new Uint8Array([1, 2, 3]), s)).toEqual({ glb: null, report: { error: 'the file is shorter than a GLB header' } });
  });
});

type AssetRow = { assetId: string; extractTextures?: true; versions: { version: number; sourceDigest: string; sourceByteLength: number; convertedFrom?: { format: string; lods?: number[]; sourcePath?: string } }[] };

describe('a mesh of several primitives', () => {
  /** One node drawing one mesh of two primitives: a ball that can get simpler and a quad that cannot. */
  const twoPrimitives = (): Uint8Array => {
    const parts = readGlb(meshGlb([{ name: 'ball', mesh: sphere(32, 16) }, { name: 'quad', mesh: QUAD }], 'd')) as { json: Json; bin: Uint8Array };
    const j = parts.json;
    j['meshes'] = [{ name: 'prop', primitives: [j['meshes'][0].primitives[0], j['meshes'][1].primitives[0]] }];
    j['nodes'] = [{ name: 'prop', mesh: 0 }];
    j['scenes'] = [{ nodes: [0] }];
    return glbBytes(JSON.stringify(j), parts.bin);
  };

  it('a primitive the simplifier gives no level keeps its own indices at every level', async () => {
    const s = await loadMeshSimplifier();
    const glb = twoPrimitives();
    const made = generateGlbLods(glb, s);
    expect(made.glb).not.toBeNull();
    const report = made.report as GlbLodReport;
    expect(report.nodes).toBe(1);
    expect(report.skipped).toEqual([]);
    const ballTris = sphere(32, 16).indices.length / 3;
    expect(report.triangles[0]).toBe(ballTris + 2);
    const json = jsonOf(made.glb!);
    const levels = json['nodes'].slice(1);
    expect(levels.length).toBeGreaterThan(0);
    expect(levels.length).toBe(report.triangles.length - 1);
    levels.forEach((n: Json, i: number) => {
      const prims = json['meshes'][n.mesh].primitives;
      expect(prims).toHaveLength(2);
      // The quad draws the accessor it always drew; the ball a new, smaller one.
      expect(prims[1].indices).toBe(json['meshes'][0].primitives[1].indices);
      expect(prims[0].indices).not.toBe(json['meshes'][0].primitives[0].indices);
      expect(json['accessors'][prims[0].indices].count / 3 + 2).toBe(report.triangles[i + 1]);
    });
    expect(inspect(made.glb!).status).toBe('ok');
  });

  it('a simplifier that throws gives a named reason, not an internal error', async () => {
    const real = await loadMeshSimplifier();
    const broken = { ...real, levels: () => { throw new Error('out of memory'); } };
    const made = generateGlbLods(twoPrimitives(), broken);
    expect(made.glb).toBeNull();
    expect((made.report as GlbLodReport).skipped).toEqual([{ node: 'prop', reason: 'the simplifier failed on a primitive: out of memory' }]);
    // A level whose index list cannot be read fails after the simplifier: the whole file gets a reason.
    const unreadable = Object.defineProperty({}, 'length', { get: () => { throw new Error('bad level'); } });
    const worse = { ...real, levels: () => [{ indices: unreadable, error: 0 }] } as never;
    const crashed = generateGlbLods(twoPrimitives(), worse);
    expect(crashed.glb).toBeNull();
    expect((crashed.report as { error: string }).error).toBe('levels of detail could not be made: bad level');
  });
});

describe('generate LODs over HTTP (a project in the data root)', () => {
  let tb: TestBackend;
  const dir = (): string => join(tb.root, 'data', 'projects', PID);
  const content = (): { assets: AssetRow[] } => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read.content as { assets: AssetRow[] };
  };
  const asset = (id: string): AssetRow => content().assets.find((a) => a.assetId === id)!;
  const current = (id: string): AssetRow['versions'][number] => asset(id).versions.at(-1)!;
  const stored = (id: string): Uint8Array => {
    const r = tb.backend._test.service.readBlob(PID, { assetId: id, version: current(id).version });
    if (!r.ok) throw new Error(r.error.code);
    return r.bytes;
  };
  const revision = (): number => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read.revision;
  };
  const command = (op: string, args: Record<string, unknown>) =>
    api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op, projectId: PID, expectedRevision: revision(), requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'lods-test' }, args }, token: tb.adminToken, origin: null });
  const upload = async (bytes: Uint8Array): Promise<{ sourceDigest: string; sourceByteLength: number; importRecipe: unknown; metrics: unknown }> => {
    const created = await api(`${tb.authUrl}/api/v1/projects/${PID}/content/stages`, { body: {}, token: tb.adminToken, origin: null });
    const stageId = (created.json as { stageId: string }).stageId;
    const res = await fetch(`${tb.authUrl}/api/v1/projects/${PID}/content/stages/${stageId}/bytes`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${tb.adminToken}`, 'content-type': 'application/octet-stream', 'x-thirdlight-offset': '0', 'x-thirdlight-total': String(bytes.length) },
      body: new Uint8Array(bytes),
    });
    expect(res.status).toBe(200);
    const inspected = await api(`${tb.authUrl}/api/v1/projects/${PID}/content/stages/${stageId}/inspect`, { body: {}, token: tb.adminToken, origin: null });
    expect(inspected.status, JSON.stringify(inspected.json)).toBe(200);
    return (inspected.json as { proposal: { sourceDigest: string; sourceByteLength: number; importRecipe: unknown; metrics: unknown } }).proposal;
  };
  const publish = async (assetId: string, bytes: Uint8Array, extra: Record<string, unknown>) => {
    const p = await upload(bytes);
    return command('publishAsset', { mode: 'create', assetId, kind: 'model', displayName: assetId, sourceDigest: p.sourceDigest, sourceByteLength: p.sourceByteLength, importRecipe: p.importRecipe, metrics: p.metrics, importedAt: '2026-10-01T00:00:00Z', folder: 'assets/props', ...extra });
  };
  const levelNames = (bytes: Uint8Array): string[] => jsonOf(bytes)['nodes'].map((n: Json) => n.name).filter((n: string) => /_LOD\d$/.test(n));

  beforeAll(async () => {
    tb = await startBackend();
  });
  afterAll(async () => {
    await tb.teardown();
  });

  it('a model published with generateLods is stored with its levels; one published without is stored as it was', async () => {
    const glb = meshGlb([{ name: 'boulder', mesh: sphere(48, 24) }], 'boulder');
    const r = await publish('boulder', glb, { generateLods: true });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const report = (r.json as { textureExtraction: { lods: GlbLodReport } }).textureExtraction.lods;
    expect(report.nodes).toBe(1);
    expect(current('boulder').convertedFrom).toMatchObject({ format: 'glb', sourcePath: 'assets/props/boulder.glb', lods: [...MODEL_LOD_RATIOS] });
    expect(levelNames(stored('boulder'))).toEqual(['boulder_LOD0', 'boulder_LOD1', 'boulder_LOD2', 'boulder_LOD3']);
    // Without the setting a model nothing but its own place moves is stored as it is.
    const plain = await publish('pebble', meshGlb([{ name: 'pebble', mesh: sphere(48, 24) }], 'pebble'), {});
    expect(plain.status, JSON.stringify(plain.json)).toBe(200);
    expect(current('pebble').convertedFrom).toBeUndefined();
    expect(levelNames(stored('pebble'))).toEqual([]);
  });

  it('a re-import keeps the levels; the file check makes the same bytes again when the import cache lost them', async () => {
    const changed = meshGlb([{ name: 'boulder', mesh: sphere(40, 20) }], 'boulder-2');
    writeFileSync(join(dir(), 'assets', 'props', 'boulder.glb'), changed);
    const check = async () => {
      const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/content/files/check`, { body: {}, token: tb.adminToken, origin: null });
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      return (r.json as { check: { reimported: { assetId: string }[]; rebuilt: { assetId: string }[]; failed: unknown[] } }).check;
    };
    const first = await check();
    expect(first.failed).toEqual([]);
    expect(first.reimported.map((x) => x.assetId)).toEqual(['boulder']);
    expect(current('boulder').version).toBe(2);
    expect(current('boulder').convertedFrom?.lods).toEqual([...MODEL_LOD_RATIOS]);
    const bytes = stored('boulder');
    expect(levelNames(bytes)).toHaveLength(4);
    // The cache loses the converted file: the check makes it again from the file, byte for byte.
    rmSync(join(dir(), 'cache', 'imported'), { recursive: true, force: true });
    const second = await check();
    expect(second.failed).toEqual([]);
    expect(second.rebuilt.map((x) => x.assetId)).toEqual(['boulder']);
    expect(current('boulder').version).toBe(2);
    expect(Buffer.from(stored('boulder')).equals(Buffer.from(bytes))).toBe(true);
  });

  it('a folder import generates the levels of its new models when asked', async () => {
    mkdirSync(join(dir(), 'assets', 'rocks'), { recursive: true });
    writeFileSync(join(dir(), 'assets', 'rocks', 'stone.glb'), meshGlb([{ name: 'stone', mesh: sphere(48, 24) }], 'stone'));
    const r = await command('importAssets', { folder: 'assets/rocks', generateLods: true });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const added = content().assets.find((a) => a.versions[0]!.convertedFrom?.sourcePath === 'assets/rocks/stone.glb')!;
    expect(added.versions[0]!.convertedFrom?.lods).toEqual([...MODEL_LOD_RATIOS]);
    expect(levelNames(stored(added.assetId))).toHaveLength(4);
  });
});
