/**
 * A model file's own import settings (`extras.thirdlight.import`) over HTTP, on a project in the data root:
 *
 * - `importAssets` gives a new model's record the file's LOD settings and binds its materials to a shared foliage
 *   material, made once for every file that asks for the same wind distance; undo takes the models back;
 * - a `publishAsset` create does the same, and what the request says itself goes first;
 * - a re-import leaves the record's settings as they are;
 * - a graph material becomes one project material and an instance a model, with the file's own images, bound after the
 *   import; the instance follows the images of a file imported again; one undo takes all of it back with the import;
 * - a file saved while the settings of its folder's models are read is left for the next import, and the others come in;
 * - settings that are not valid are left out and reported, and the file still comes in.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { glbBytes, readGlb } from '@thirdlight/shared';

import { createAssetImport } from './asset-import';
import { createAssetWorkers } from './asset-workers';
import { createFolderImport } from './folder-import';
import { encodeRgbaPng } from './image-thumbnail';
import { api, mkRequestId, startBackend, type TestBackend } from './test-helpers';

const GLB = new Uint8Array(readFileSync(join(resolve(import.meta.dirname, '..', '..', '..'), 'fixtures', 'm2', 'assets', 'tiny-v1.glb')));
const PID = 'demo-0001';

type Row = { assetId: string; textures?: Record<string, string>; lod?: unknown; materials?: Record<string, string>; currentVersion: number };

/** The fixture with a named material and these import settings (`mark`: other bytes, the same model). */
function model(settings: unknown, mark = ''): Uint8Array {
  const parts = readGlb(GLB);
  if (typeof parts === 'string') throw new Error(parts);
  const materials = (parts.json['materials'] as Record<string, unknown>[] | undefined) ?? [{}];
  const json = {
    ...parts.json,
    materials: materials.map((m, i) => ({ ...m, name: i === 0 ? 'leaves' : `m${i}` })),
    extras: { mark, ...(settings === undefined ? {} : { thirdlight: { import: settings } }) },
  };
  return glbBytes(JSON.stringify(json), parts.bin);
}

const TREE = { version: 1, lod: { screenSizes: [0.5, 0.25], cullSize: 0.01 }, materials: { leaves: { shader: 'foliage', windDistance: 40 } } };

/** A hair graph as the Studio writes one: a texture parameter sampled into the surface. */
const HAIR = {
  shader: 'graph',
  name: 'Hair',
  graph: {
    nodes: [
      { id: 'p', type: 'parameter', position: [0, 0], data: { key: 'colour' } },
      { id: 's', type: 'sampleTexture', position: [200, 0] },
      { id: 'out', type: 'unlit', position: [400, 0] },
    ],
    edges: [
      { id: 'e0', from: { node: 'p', port: 'value' }, to: { node: 's', port: 'tex' } },
      { id: 'e1', from: { node: 's', port: 'rgb' }, to: { node: 'out', port: 'color' } },
    ],
  },
  parameters: [{ key: 'colour', type: 'texture', default: '' }],
  textures: { colour: 'baseColorTexture' },
};

/** The fixture with a picture of one colour on its first material, and `ask` for that material. */
function pictured(rgb: [number, number, number], ask: unknown = HAIR): Uint8Array {
  const parts = readGlb(model({ version: 1, materials: { leaves: ask } }));
  if (typeof parts === 'string' || parts.bin === null) throw new Error('no fixture');
  const png = encodeRgbaPng(new Uint8Array(Array.from({ length: 16 }, () => [...rgb, 255]).flat()), 4, 4);
  const at = (parts.bin.length + 3) & ~3;
  const bin = new Uint8Array(at + ((png.length + 3) & ~3));
  bin.set(parts.bin);
  bin.set(png, at);
  const views = parts.json['bufferViews'] as unknown[];
  const [first, ...others] = parts.json['materials'] as Record<string, unknown>[];
  const json = {
    ...parts.json,
    buffers: [{ byteLength: bin.length }],
    bufferViews: [...views, { buffer: 0, byteOffset: at, byteLength: png.length }],
    images: [{ name: 'hair colour', mimeType: 'image/png', bufferView: views.length }],
    textures: [{ source: 0 }],
    materials: [{ ...first, pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }, ...others],
  };
  return glbBytes(JSON.stringify(json), bin);
}

describe('import settings a model file brings', () => {
  let tb: TestBackend;
  const dir = (): string => join(tb.root, 'data', 'projects', PID);
  const put = (rel: string, bytes: Uint8Array): void => {
    mkdirSync(join(dir(), ...rel.split('/').slice(0, -1)), { recursive: true });
    writeFileSync(join(dir(), ...rel.split('/')), bytes);
  };
  const read = () => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read as unknown as { revision: number; content: { assets: Row[]; materials?: { materialId: string; shader: string; params: Record<string, unknown>; graph?: unknown; instanceOf?: string; values?: Record<string, unknown> }[] } };
  };
  const row = (id: string): Row | undefined => read().content.assets.find((a) => a.assetId === id);
  const foliage = () => (read().content.materials ?? []).filter((m) => m.shader === 'foliage');
  const command = (op: string, args: Record<string, unknown>) =>
    api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op, projectId: PID, expectedRevision: read().revision, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'settings-test' }, args }, token: tb.adminToken, origin: null });

  beforeAll(async () => {
    tb = await startBackend();
  });
  afterAll(async () => {
    await tb.teardown();
  });

  it('gives a folder import its LOD settings and one shared foliage material', async () => {
    put('assets/trees/oak.glb', model(TREE, 'oak'));
    put('assets/trees/elm.glb', model(TREE, 'elm'));
    put('assets/trees/plain.glb', model(undefined, 'plain'));
    const r = await command('importAssets', { folder: 'assets/trees' });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(foliage()).toMatchObject([{ materialId: 'foliage-wind-40', params: { windDistance: 40 } }]);
    for (const id of ['oak', 'elm']) expect(row(id)).toMatchObject({ lod: TREE.lod, materials: { leaves: 'foliage-wind-40' } });
    expect(row('plain')).not.toHaveProperty('lod');
    expect(row('plain')).not.toHaveProperty('materials');
    expect((r.json as { revision: number }).revision).toBe(read().revision);

    expect((await command('undo', {})).status).toBe(200);
    expect(row('oak')).toBeUndefined();
    expect(foliage()).toHaveLength(1);
    // The material is there already: it is used as it is.
    expect((await command('importAssets', { folder: 'assets/trees' })).status).toBe(200);
    expect(foliage()).toHaveLength(1);
    expect(row('oak')).toMatchObject({ materials: { leaves: 'foliage-wind-40' } });
  });

  it('leaves the record as it is when a changed file comes in again', async () => {
    expect((await command('setAssetOptions', { assetId: 'oak', lod: { screenSizes: [0.3] }, materials: null })).status).toBe(200);
    put('assets/trees/oak.glb', model(TREE, 'oak, changed'));
    const again = await command('importAssets', { folder: 'assets/trees' });
    expect(JSON.stringify(again.json)).toContain('"reimported"');
    expect(row('oak')).toMatchObject({ currentVersion: 2, lod: { screenSizes: [0.3] } });
    expect(row('oak')).not.toHaveProperty('materials');
  });

  it('reads them on a single publish too, after what the request says', async () => {
    const bytes = model({ ...TREE, materials: { leaves: { shader: 'foliage', windDistance: 25 } } }, 'fern');
    put('assets/plants/fern.glb', bytes);
    const seen = tb.backend._test.service.inspectProjectFile(PID, 'assets/plants/fern.glb', { kind: 'model' });
    if (!seen.ok) throw new Error(seen.error.code);
    const p = seen.proposal as unknown as { importRecipe: unknown; metrics: unknown };
    const args = {
      mode: 'create', kind: 'model', sourcePath: 'assets/plants/fern.glb', sourceDigest: createHash('sha256').update(bytes).digest('hex'), sourceByteLength: bytes.length,
      importRecipe: p.importRecipe, metrics: p.metrics, importedAt: '2026-01-01T00:00:00Z',
    };
    const r = await command('publishAsset', { ...args, assetId: 'fern', lod: { screenSizes: [0.2] } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(row('fern')).toMatchObject({ lod: { screenSizes: [0.2] }, materials: { leaves: 'foliage-wind-25' } });
    // Only a new model takes them from a request.
    const again = await command('publishAsset', { ...args, mode: 'reimport', assetId: 'fern', lod: { screenSizes: [0.1] } });
    expect(again.status).toBe(400);
  });

  const material = (id: string | undefined) => (read().content.materials ?? []).find((m) => m.materialId === id);

  it('binds a graph material with the file\'s own images, shared by the files that bring the same graph', async () => {
    put('assets/people/anna.glb', pictured([200, 40, 40]));
    put('assets/people/bert.glb', pictured([40, 40, 200]));
    const r = await command('importAssets', { folder: 'assets/people' });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect((r.json as { folderImport: Record<string, unknown> }).folderImport).not.toHaveProperty('settingsIgnored');
    const [anna, bert] = ['anna', 'bert'].map((id) => material(row(id)?.materials?.['leaves']));
    expect(anna?.values).toEqual({ colour: row('anna')!.textures!['0'] });
    expect(bert?.values).toEqual({ colour: row('bert')!.textures!['0'] });
    expect(anna?.values).not.toEqual(bert?.values);
    expect(anna?.instanceOf).toBe(bert?.instanceOf);
    expect((read().content.materials ?? []).filter((m) => m.graph !== undefined)).toHaveLength(1);
  });

  it('lets the instance follow the images of a file imported again, unless its texture was changed by hand', async () => {
    const was = { ...row('anna')! };
    put('assets/people/anna.glb', pictured([40, 200, 40]));
    expect(JSON.stringify((await command('importAssets', { folder: 'assets/people' })).json)).toContain('"reimported"');
    const now = row('anna')!;
    expect(now.materials).toEqual(was.materials);
    expect(now.textures!['0']).not.toBe(was.textures!['0']);
    expect(material(now.materials!['leaves'])?.values).toEqual({ colour: now.textures!['0'] });

    // The same when an editor or an agent asks for the files to be imported again.
    put('assets/people/anna.glb', pictured([40, 200, 200]));
    const asked = await command('updateAssets', { folders: ['assets/people'] });
    expect(asked.status, JSON.stringify(asked.json)).toBe(200);
    expect(row('anna')!.textures!['0']).not.toBe(now.textures!['0']);
    expect(material(now.materials!['leaves'])?.values).toEqual({ colour: row('anna')!.textures!['0'] });

    const own = material(now.materials!['leaves'])!;
    const other = row('bert')!.textures!['0'];
    expect((await command('setMaterial', { material: { ...own, values: { colour: other } } })).status).toBe(200);
    put('assets/people/anna.glb', pictured([90, 90, 10]));
    await command('importAssets', { folder: 'assets/people' });
    expect(material(row('anna')!.materials!['leaves'])?.values).toEqual({ colour: other });
  });

  it('binds it on a single publish, and says why where it cannot', async () => {
    const publish = async (id: string, bytes: Uint8Array, more: Record<string, unknown> = {}) => {
      put(`assets/one/${id}.glb`, bytes);
      const seen = tb.backend._test.service.inspectProjectFile(PID, `assets/one/${id}.glb`, { kind: 'model' });
      if (!seen.ok) throw new Error(seen.error.code);
      const p = seen.proposal as unknown as { importRecipe: unknown; metrics: unknown };
      const r = await command('publishAsset', {
        mode: 'create', kind: 'model', assetId: id, sourcePath: `assets/one/${id}.glb`, sourceDigest: createHash('sha256').update(bytes).digest('hex'), sourceByteLength: bytes.length,
        importRecipe: p.importRecipe, metrics: p.metrics, importedAt: '2026-01-01T00:00:00Z', ...more,
      });
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      return (r.json as { textureExtraction?: { settingsIgnored?: string[] } }).textureExtraction?.settingsIgnored;
    };
    expect(await publish('carl', pictured([1, 2, 3]))).toBeUndefined();
    expect(material(row('carl')?.materials?.['leaves'])?.values).toEqual({ colour: row('carl')!.textures!['0'] });
    expect(await publish('dora', pictured([4, 5, 6]), { extractTextures: false })).toEqual([expect.stringContaining('extractTextures')]);
    expect(await publish('emil', pictured([7, 8, 9], { ...HAIR, textures: { colour: 'normalTexture' } }))).toEqual([expect.stringContaining('normalTexture')]);
    expect(await publish('fred', pictured([10, 11, 12], { ...HAIR, graph: { nodes: [{ id: 'x', type: 'nonsense', position: [0, 0] }], edges: [] } }))).toEqual([expect.stringContaining('plain material')]);
    for (const id of ['dora', 'emil', 'fred']) expect(row(id)).not.toHaveProperty('materials');
  });

  it('takes the materials made for an import back with it in one undo', async () => {
    const all = () => ({ assets: read().content.assets.map((a) => a.assetId), materials: (read().content.materials ?? []).map((m) => [m.materialId, m.values]) });
    /** One undo is back at `before`, one redo at what the work made. */
    const oneStep = async (before: ReturnType<typeof all>): Promise<void> => {
      const made = all();
      expect((await command('undo', {})).status).toBe(200);
      expect(all()).toEqual(before);
      expect((await command('redo', {})).status).toBe(200);
      expect(all()).toEqual(made);
    };
    put('assets/twins/gina.glb', pictured([11, 90, 90]));
    put('assets/twins/hans.glb', pictured([12, 90, 90]));
    const before = all();
    expect((await command('importAssets', { folder: 'assets/twins' })).status).toBe(200);
    expect(material(row('gina')?.materials?.['leaves'])?.values).toEqual({ colour: row('gina')!.textures!['0'] });
    await oneStep(before);

    const was = all();
    put('assets/twins/gina.glb', pictured([13, 90, 90]));
    expect((await command('updateAssets', { folders: ['assets/twins'] })).status).toBe(200);
    expect(all().materials).not.toEqual(was.materials);
    await oneStep(was);
  });

  it('leaves a file saved while the settings are read for the next import, and takes the others', async () => {
    const { service } = tb.backend._test;
    for (const id of ['late-a', 'late-b', 'late-c']) put(`assets/late/${id}.glb`, model(TREE, id));
    const imports = createAssetImport({ service, workers: createAssetWorkers(null) });
    const folderImport = createFolderImport({
      service,
      assetFiles: { reimportChanged: () => Promise.reject(new Error('not used')) },
      now: Date.now,
      // Whoever makes the models saves the second one while the first one's settings are read.
      imports: {
        ...imports,
        modelAsks: async (...args) => {
          const asks = await imports.modelAsks(...args);
          if ('path' in args[1] && args[1].path.endsWith('late-a.glb')) put('assets/late/late-b.glb', model(TREE, 'saved again'));
          return asks;
        },
      },
    });
    const prepared = await folderImport.prepare(PID, { folder: 'assets/late' });
    if (!prepared.ok) throw new Error(prepared.message);
    expect(prepared.report.rejected.map((r) => [r.path, r.code])).toEqual([['assets/late/late-b.glb', 'asset_source_changed']]);
    expect(prepared.asks?.map((a) => a.path)).toEqual(['assets/late/late-a.glb', 'assets/late/late-c.glb']);
    const run = service.runPreparedCommand({ op: 'importAssets', projectId: PID, expectedRevision: read().revision, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'settings-test' }, args: { folder: 'assets/late' } });
    expect(run.ok, JSON.stringify(run)).toBe(true);
    expect(['late-a', 'late-b', 'late-c'].map((id) => row(id)?.lod)).toEqual([TREE.lod, undefined, TREE.lod]);
  });

  it('gives a player made from a character the capsule its file brings, until it has one of its own', async () => {
    const capsule = { radius: 0.4, height: 1.7, offset: [0, 0.85, 0] };
    put('assets/people/walker.glb', model({ version: 1, capsule }, 'walker'));
    await command('importAssets', { folder: 'assets/people' });
    expect(row('walker')).toMatchObject({ capsule });
    const sceneId = 'scene-main';
    const controllerOf = (id: string): unknown => {
      const r = tb.backend._test.service.readCapturedV3(PID);
      const find = (v: unknown): Record<string, unknown> | undefined => {
        if (typeof v !== 'object' || v === null) return undefined;
        if ((v as { id?: unknown }).id === id && 'components' in v) return v.components as Record<string, unknown>;
        for (const x of Object.values(v)) {
          const found = find(x);
          if (found !== undefined) return found;
        }
        return undefined;
      };
      return find(r)?.['controller'];
    };
    const made = await command('createEntity', { sceneId, kind: 'model', model: { asset: { assetId: 'walker' } }, components: { controller: {} } });
    expect(controllerOf((made.json as { createdId: string }).createdId)).toEqual({ capsule });
    // The usual player: a group with the character below it, off its origin and scaled.
    const player = ((await command('createEntity', { sceneId, kind: 'group' })).json as { createdId: string }).createdId;
    await command('createEntity', { sceneId, kind: 'model', parentId: player, model: { asset: { assetId: 'walker' } }, transform: { position: [0, 0.1, 0], scale: [2, 2, 2] } });
    const set = await command('setComponent', { entityId: player, component: 'controller', value: {} });
    expect(set.status, JSON.stringify(set.json)).toBe(200);
    expect(controllerOf(player)).toEqual({ capsule: { radius: 0.8, height: 3.4, offset: [0, 1.8, 0] } });
    await command('setComponent', { entityId: player, component: 'controller', value: { capsule: null } });
    expect(controllerOf(player)).toEqual({});
    expect((await command('setAssetOptions', { assetId: 'walker', capsule: { radius: 1, height: 1 } })).status).not.toBe(200);
    await command('setAssetOptions', { assetId: 'walker', capsule: null });
    expect(row('walker')).not.toHaveProperty('capsule');
  });

  it('leaves out what is not valid, says so, and still imports the file', async () => {
    put('assets/odd/a.glb', model({ version: 1, lod: { screenSizes: [0.1, 0.5] }, materials: { nothing: { shader: 'foliage', windDistance: 40 }, leaves: { shader: 'foliage', windDistance: -1 } } }, 'a'));
    put('assets/odd/b.glb', model({ version: 99 }, 'b'));
    const r = await command('importAssets', { folder: 'assets/odd' });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const said = (r.json as { folderImport: { settingsIgnored: { path: string; settings: string[] }[] } }).folderImport.settingsIgnored;
    expect(said.map((s) => [s.path, s.settings.length])).toEqual([['assets/odd/a.glb', 3], ['assets/odd/b.glb', 1]]);
    expect(row('a')).not.toHaveProperty('lod');
    expect(row('a')).not.toHaveProperty('materials');
  });
});
