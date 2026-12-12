/**
 * A voxel kit textured by a project material, and a kit naming a slot this
 * engine does not know, over HTTP against a real backend in Node with real
 * files on disk: an image-free GLB (the pieces' model, imported as every
 * model is) and three PNG maps (imported as every texture is); the kit
 * names a project material wearing those maps. The kit is stored at format
 * 2 with its material, its unknown slot kept; the kit check (the project's
 * Problems) names the unknown slot as a warning, never refusing it, and the
 * material as missing once it is deleted; an export of a scene holding a
 * voxel world ships the kit with its material, the material in the
 * manifest and the material's maps as content files (what the pieces draw:
 * the GLB itself has no image).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { chunkGrid, createWorldStore } from '@thirdlight/voxel';
import { readRuntimeContentSync, type VoxelKit } from '@thirdlight/project-model';
import { glbBytes } from '@thirdlight/shared';
import { writeVoxelWorld } from '@thirdlight/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { BackendClient } from '../../../packages/mcp-adapter/src/backend-client';
import { createMcpServer } from '../../../packages/mcp-adapter/src/server';
import { mustCommand, type CommandRoute } from '../../support/commands';
import { flatGround } from '../../../tools/voxel-bench/scenes';
import { placeholderPng, placeholderSet } from '../../../tools/voxel-bench/texture-sets';

const TOKEN = 'kit-material-token';
const ADMIN = 'kit-material-admin';
const PROJECT = 'kitmat';
const WORLD = 'town';
const REPO = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));

let root = '';
let backend: Backend;
let close: () => Promise<void>;
const base = (): string => `http://127.0.0.1:${backend.portAuthoring}`;
const auth = { authorization: `Bearer ${TOKEN}` };

/** One triangle with UVs and a material that names no image: Temporal's kind of kit model (its sheet is a project material). */
function imageFreeGlb(): Uint8Array {
  const positions = new Float32Array([-0.25, 0, -0.25, 0.25, 0, -0.25, -0.25, 0.25, 0.25]);
  const uv = new Float32Array([0, 0, 1, 0, 0, 1]);
  const bin = new Uint8Array(positions.byteLength + uv.byteLength);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(uv.buffer), positions.byteLength);
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Edge', mesh: 0 }],
    materials: [{ name: 'lab-sheet', pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1] } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-0.25, 0, -0.25], max: [0.25, 0.25, 0.25] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: uv.byteLength },
    ],
    buffers: [{ byteLength: bin.byteLength }],
  };
  return glbBytes(JSON.stringify(json), bin);
}

/** The project's command route (the envelope the editor and MCP send, tests/support/commands.ts). */
const route: CommandRoute = {
  projectId: PROJECT,
  command: async (body) => (await (await fetch(`${base()}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()) as Record<string, unknown>,
};
const query = (op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => route.command({ op, projectId: PROJECT, args });
const apply = (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => mustCommand(route, op, args, { clientId: null });
const kitProblems = async (): Promise<string[]> => ((await (await fetch(`${base()}/api/v1/projects/${PROJECT}/problems`, { headers: auth })).json()) as { problems: Array<{ code: string; message: string }> }).problems.filter((p) => p.code === 'voxel_kit_check').map((p) => p.message);

/** The kit check's lines that appear after `mark` lines and match `re` (the check runs shortly after a change). */
async function linesAfter(mark: number, re: RegExp): Promise<string[]> {
  let lines: string[] = [];
  for (let i = 0; i < 100 && lines.length === 0; i++) {
    await new Promise((r) => setTimeout(r, 20));
    lines = (await kitProblems()).slice(mark).filter((l) => re.test(l));
  }
  return lines;
}

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-kit-material-'));
  mkdirSync(join(root, 'exports'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), exportRoot: join(root, 'exports'), engineRoot: REPO, authoringOrigin: 'http://127.0.0.1:8501', previewOrigin: 'http://127.0.0.1:8502', authoringOrigins: ['http://127.0.0.1:8501'], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }, { token: ADMIN, scope: 'admin' }] });
  backend = tb.backend;
  close = () => tb.backend.close();
  expect(backend._test.service.createProject(PROJECT, 'Kit material').ok).toBe(true);
  const store = createWorldStore(chunkGrid(32));
  flatGround(store, -16, 16, -16, 16, 6, -3);
  writeVoxelWorld(join(backend._test.service.projectDir(PROJECT)!, 'voxels', WORLD), { worldId: '0123456789abcdef0123456789abcdef', edge: 32, layout: 'stacked', footprint: 512 }, store);
}, 60_000);

afterAll(async () => {
  await close();
  rmSync(root, { recursive: true, force: true });
}, 60_000);

describe('a voxel kit textured by a project material', () => {
  it('stores an image-free kit naming a material at format 2, keeps and reports an unknown slot, reports a missing material, and an export ships the material and its maps', async () => {
    const dir = backend._test.service.projectDir(PROJECT)!;
    // The pieces' model (no image) and the sheet's three maps, imported from files as every asset is.
    mkdirSync(join(dir, 'assets', 'kit'), { recursive: true });
    writeFileSync(join(dir, 'assets', 'kit', 'lab-edges.glb'), imageFreeGlb());
    const maps = placeholderSet('stone', 64);
    for (const m of ['albedo', 'normal', 'orm'] as const) writeFileSync(join(dir, 'assets', 'kit', `lab-${m}.png`), placeholderPng(maps[m], 64));
    await apply('importAssets', { folder: 'assets/kit' });
    const assets = ((await query('queryAssets', { limit: 100 })) as { assets: Array<{ assetId: string; kind: string; sourcePath?: string; textures?: Record<string, string> }> }).assets;
    const asset = (file: string) => assets.find((a) => a.sourcePath === `assets/kit/${file}`)!;
    const model = asset('lab-edges.glb');
    expect(model.kind).toBe('model');
    // The model's file has no image: nothing was extracted from it.
    expect(Object.keys(model.textures ?? {})).toEqual([]);
    const captured = backend._test.service.readCapturedV3(PROJECT);
    if (!captured.ok) throw new Error(captured.error.code);
    const digest = (captured.read.content as { assets: Array<{ assetId: string; versions: Array<{ sourceDigest: string }> }> }).assets.find((a) => a.assetId === model.assetId)!.versions[0]!.sourceDigest;
    const textures = { map: asset('lab-albedo.png').assetId, normalMap: asset('lab-normal.png').assetId, ormMap: asset('lab-orm.png').assetId };
    await apply('setMaterial', { material: { materialId: 'lab-sheet', name: 'Lab sheet', shader: 'standard', params: { roughness: 0.7 }, textures } });

    // The kit: one slot filled, one this engine has no case for, the material named (sent as format 1: written at 2).
    const mesh = { assetId: model.assetId, digest, node: 'Edge' };
    const kit: VoxelKit = { kitFormat: 1, voxelKitId: 'lab', name: 'Lab', version: 1, materialType: 'plaster', materials: [7], material: 'lab-sheet', slots: { 'edge-out-top': { meshes: [{ mesh }] }, 'seam-horizontal-someday': { meshes: [{ mesh }] } } };
    const mark = (await kitProblems()).length;
    await apply('setVoxelKit', { kit });
    const stored = ((await query('queryGameConfig'))['voxelKits'] as VoxelKit[])[0]!;
    expect(stored.kitFormat).toBe(2);
    expect(stored.material).toBe('lab-sheet');
    // The unknown slot is kept as sent, never refused.
    expect(Object.keys(stored.slots)).toEqual(['edge-out-top', 'seam-horizontal-someday']);
    const file = JSON.stringify(JSON.parse(readFileSync(join(dir, 'assets', 'voxel-kits', 'lab.voxelkit.json'), 'utf8')));
    for (const part of ['"kitFormat":2', '"material":"lab-sheet"', '"seam-horizontal-someday"']) expect(file).toContain(part);
    // Problems: the unknown slot is a warning (kept, not drawn); the material is fine (no line), and so is the image-free model.
    const lines = await linesAfter(mark, /\(lab\)/);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^Voxel kit "Lab" \(lab\) warning: 1 slots this engine does not know: seam-horizontal-someday: kept in the kit, never drawn by this engine/);

    // An export of a scene holding a voxel world: the kit ships with its material, the material and its maps with it.
    await apply('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'World', components: { voxelWorld: { world: WORLD } } });
    const r = await fetch(`${base()}/api/v1/admin/projects/${PROJECT}/export`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' }, body: '{}' });
    const done = (await r.json()) as Record<string, unknown>;
    expect(r.status, JSON.stringify(done)).toBe(200);
    const out = join(root, 'exports', String(done['outputDir']));
    const content = readRuntimeContentSync(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')), (path) => {
      try {
        return new Uint8Array(readFileSync(join(out, path)));
      } catch {
        return null;
      }
    }) as unknown as { voxelKits?: Array<Record<string, unknown>>; materials?: Array<{ materialId: string; textures: Record<string, string> }>; dependencies?: Array<{ assetId: string; path?: string; mipParts?: Array<{ path: string }> }> };
    expect(content.voxelKits?.map((k) => [k['voxelKitId'], k['material']])).toEqual([['lab', 'lab-sheet']]);
    const shipped = content.materials?.find((m) => m.materialId === 'lab-sheet');
    expect(shipped?.textures).toEqual(textures);
    for (const id of Object.values(textures)) {
      const row = content.dependencies?.find((d) => d.assetId === id);
      expect(row, id).toBeDefined();
      const files = row!.mipParts !== undefined ? row!.mipParts.map((p) => p.path) : [row!.path!];
      for (const f of files) expect(existsSync(join(out, f)), `${id}: ${f}`).toBe(true);
    }
    expect(content.dependencies?.some((d) => d.assetId === model.assetId)).toBe(true);
    rmSync(out, { recursive: true, force: true });

    // The material deleted: the kit check names it missing (the pieces draw their model's own look).
    const before = (await kitProblems()).length;
    await apply('deleteMaterial', { materialId: 'lab-sheet' });
    expect((await linesAfter(before, /\(lab\) error/))[0]).toMatch(/No project material lab-sheet/);
  }, 120_000);

  it('answers the whole kit check over HTTP and MCP: every row with ok and info, each slot mesh\'s triangles and textures, the totals', async () => {
    type KitReport = { voxelKitId: string; name: string; state: string; rows: Array<{ id: string; state: string; title: string }>; pieces: Array<{ caseId: string; mesh: number; triangles: number | null; textures: { count: number } }>; totals: { pieces: number; triangles: number } };
    const r = await fetch(`${base()}/api/v1/projects/${PROJECT}/content/voxel-kits?voxelKitId=lab`, { headers: auth });
    const body = (await r.json()) as { ok: boolean; total: number; voxelKits: KitReport[] };
    expect(r.status, JSON.stringify(body).slice(0, 400)).toBe(200);
    expect(body.total).toBe(1);
    const kit = body.voxelKits[0]!;
    // The material is gone (the test before): an error row, beside rows Problems never shows (ok and info).
    expect(kit.state).toBe('err');
    expect(kit.rows.find((x) => x.id === 'material')?.state).toBe('err');
    expect(kit.rows.some((x) => x.state === 'ok')).toBe(true);
    expect(kit.rows.find((x) => x.id === 'budget')).toMatchObject({ state: 'info', title: '2 slot meshes: 2 triangles' });
    expect(kit.pieces.map((p) => [p.caseId, p.mesh, p.triangles, p.textures.count])).toEqual([['edge-out-top', 0, 1, 0], ['seam-horizontal-someday', 0, 1, 0]]);
    expect(kit.totals).toMatchObject({ pieces: 2, triangles: 2 });
    // No such kit: none listed.
    const none = (await (await fetch(`${base()}/api/v1/projects/${PROJECT}/content/voxel-kits?voxelKitId=nope`, { headers: auth })).json()) as { total: number };
    expect(none.total).toBe(0);
    // MCP: the same report through tl_content_query.
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const server = createMcpServer({ client: new BackendClient({ authoringOrigin: base(), token: TOKEN }), projectId: PROJECT, clientId: 'kit-check-test' });
    await server.connect(st);
    const client = new Client({ name: 'kit-check-test', version: '1' });
    await client.connect(ct);
    try {
      const answer = JSON.parse(((await client.callTool({ name: 'tl_content_query', arguments: { target: 'voxelKits' } })) as { content: Array<{ text: string }> }).content[0]!.text) as { ok: boolean; voxelKits: KitReport[] };
      expect(answer.ok).toBe(true);
      expect(answer.voxelKits).toEqual(body.voxelKits);
    } finally {
      await client.close();
    }
  }, 60_000);

  it("checks the kit material's maps against the kit's sheet layout (T9): their real files' sizes", async () => {
    const assets = ((await query('queryAssets', { limit: 100 })) as { assets: Array<{ assetId: string; sourcePath?: string }> }).assets;
    const id = (file: string): string => assets.find((a) => a.sourcePath === `assets/kit/${file}`)!.assetId;
    const textures = { map: id('lab-albedo.png'), normalMap: id('lab-normal.png'), ormMap: id('lab-orm.png') };
    await apply('setMaterial', { material: { materialId: 'lab-sheet', name: 'Lab sheet', shader: 'standard', params: { roughness: 0.7 }, textures } });
    const kitNow = ((await query('queryGameConfig'))['voxelKits'] as VoxelKit[]).find((k) => k.voxelKitId === 'lab')!;
    const t9 = async (size: number): Promise<{ state: string; detail: string }> => {
      const sheetLayout = { size, pxPerMetre: size / 2, regions: [{ id: 'wall', kind: 'field' as const, metres: 1, y: [0, size / 2] as [number, number] }] };
      await apply('setVoxelKit', { kit: { ...kitNow, sheetLayout } });
      const body = (await (await fetch(`${base()}/api/v1/projects/${PROJECT}/content/voxel-kits?voxelKitId=lab`, { headers: auth })).json()) as { voxelKits: Array<{ rows: Array<{ id: string; state: string; detail: string }> }> };
      return body.voxelKits[0]!.rows.find((r) => r.id === 'trim:T9')!;
    };
    // The three 64 px maps on a 64 px sheet: ok.
    expect(await t9(64)).toMatchObject({ state: 'ok', detail: `map (${textures.map}) 64×64, normalMap (${textures.normalMap}) 64×64, ormMap (${textures.ormMap}) 64×64.` });
    // The same maps under a 1024 px sheet: a warning naming each and the density they draw at.
    const mark = (await kitProblems()).length;
    const small = await t9(1024);
    expect(small.state).toBe('warn');
    expect(small.detail).toMatch(/: the layout is 1024² at 512 px\/m, so its regions draw at 32 px\/m at 64 px/);
    // The warning reaches Problems as a line of its rule.
    expect((await linesAfter(mark, /T9/))[0]).toMatch(/^Voxel kit "Lab" \(lab\) warning: T9 \(the kit's layout\): material lab-sheet's maps are not the 1024² sheet/);
  }, 60_000);
});
