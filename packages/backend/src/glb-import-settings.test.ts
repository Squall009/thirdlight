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
 * - settings that are not valid are left out and reported, and the file still comes in;
 * - a deleted model takes along what its import made for it: its own material, the shared one with the last model that
 *   wears it, the pictures written out of its file. What anything else uses stays, and so does what somebody made or
 *   changed; one undo brings every byte back.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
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

/** A picture somebody made in the place of one an import wrote. */
const painted = (n: number): Uint8Array => encodeRgbaPng(new Uint8Array(Array.from({ length: 16 }, () => [n, 250, n, 255]).flat()), 4, 4);

type MaterialRow = { materialId: string; name: string; shader: string; params: Record<string, unknown>; graph?: { nodes: Record<string, unknown>[]; edges: unknown[] }; instanceOf?: string; values?: Record<string, unknown> };

/** One project of a backend of its own, on disk and over HTTP. */
function onDisk() {
  let tb: TestBackend;
  const dir = (): string => join(tb.root, 'data', 'projects', PID);
  const read = () => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read as unknown as { revision: number; content: { assets: Row[]; materials?: MaterialRow[] } };
  };
  beforeAll(async () => {
    tb = await startBackend();
  });
  afterAll(async () => {
    await tb.teardown();
  });
  return {
    service: () => tb.backend._test.service,
    dir,
    read,
    put(rel: string, bytes: Uint8Array): void {
      mkdirSync(join(dir(), ...rel.split('/').slice(0, -1)), { recursive: true });
      writeFileSync(join(dir(), ...rel.split('/')), bytes);
    },
    row: (id: string): Row | undefined => read().content.assets.find((a) => a.assetId === id),
    material: (id: string | undefined): MaterialRow | undefined => (read().content.materials ?? []).find((m) => m.materialId === id),
    command: (op: string, args: Record<string, unknown>) =>
      api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { op, projectId: PID, expectedRevision: read().revision, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'settings-test' }, args }, token: tb.adminToken, origin: null }),
  };
}

describe('import settings a model file brings', () => {
  const { service, put, read, row, material, command } = onDisk();
  const foliage = () => (read().content.materials ?? []).filter((m) => m.shader === 'foliage');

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
    const seen = service().inspectProjectFile(PID, 'assets/plants/fern.glb', { kind: 'model' });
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
    // Its new image is the next version of the texture the instance names.
    expect([now.materials, now.textures]).toEqual([was.materials, was.textures]);
    expect(row(now.textures!['0']!)!.currentVersion).toBe(2);
    expect(material(now.materials!['leaves'])?.values).toEqual({ colour: now.textures!['0'] });

    // An image somebody painted over stays; the file's new one is another texture, and the instance follows it there.
    put('assets/people/anna_textures/hair-colour.png', painted(1));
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
      const seen = service().inspectProjectFile(PID, `assets/one/${id}.glb`, { kind: 'model' });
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
    put('assets/twins/gina_textures/hair-colour.png', painted(2));
    put('assets/twins/gina.glb', pictured([13, 90, 90]));
    expect((await command('updateAssets', { folders: ['assets/twins'] })).status).toBe(200);
    expect(all().materials).not.toEqual(was.materials);
    await oneStep(was);
  });

  it('leaves a file saved while the settings are read for the next import, and takes the others', async () => {
    for (const id of ['late-a', 'late-b', 'late-c']) put(`assets/late/${id}.glb`, model(TREE, id));
    const imports = createAssetImport({ service: service(), workers: createAssetWorkers(null) });
    const folderImport = createFolderImport({
      service: service(),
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
    const run = service().runPreparedCommand({ op: 'importAssets', projectId: PID, expectedRevision: read().revision, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'settings-test' }, args: { folder: 'assets/late' } });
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
      const r = service().readCapturedV3(PID);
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

describe('deleting a model whose import made materials and pictures for it', () => {
  const { dir, put, read, row, material, command } = onDisk();
  type Change = { type: string; removed: { kind: string; ids: string[] }[]; folders: { from: string | null; to: string | null }[]; kept: { kind: string; id: string; why: string }[] };

  /** The hair graph in a version of its own: another shared material. */
  const hair = (n: number): unknown => ({ ...HAIR, graph: { ...HAIR.graph, nodes: HAIR.graph.nodes.map((x) => ({ ...x, position: [x.position[0], n] })) } });
  const done = async (op: string, args: Record<string, unknown>): Promise<Change> => {
    const r = await command(op, args);
    expect(r.status, JSON.stringify(r.json).slice(0, 900)).toBe(200);
    return (r.json as { change: Change }).change;
  };
  const gone = (c: Change): string[] => c.removed.flatMap((x) => x.ids.map((id) => `${x.kind}:${id}`)).sort();
  const folders = (c: Change): (string | null)[] => c.folders.map((f) => f.from);
  /** Every asset and material of the project. */
  const held = (): string[] => [...read().content.assets.map((a) => `asset:${a.assetId}`), ...(read().content.materials ?? []).map((m) => `material:${m.materialId}`)].sort();
  /** Every file of the game folder with its bytes' digest (the project's own bookkeeping left out). */
  const files = (): Record<string, string> => {
    const own = ['cache', 'content.json', 'project.json', 'scenes'];
    const paths = readdirSync(dir(), { recursive: true, withFileTypes: true }).flatMap((e) => (e.isFile() ? [relative(dir(), join(e.parentPath, e.name)).split(sep).join('/')] : []));
    return Object.fromEntries(paths.filter((f) => !f.startsWith('.') && !own.includes(f.split('/')[0]!)).sort().map((f) => [f, createHash('sha256').update(readFileSync(join(dir(), f))).digest('hex')]));
  };
  /** What an import made for a model, as `held` names it: its material, the material that is an instance of, its picture. */
  const madeFor = (id: string): { own: string; shared: string; picture: string } => {
    const own = row(id)!.materials!['leaves']!;
    return { own: `material:${own}`, shared: `material:${material(own)!.instanceOf!}`, picture: `asset:${row(id)!.textures!['0']!}` };
  };

  it('takes them along, and the shared material with the last model that wears it; each delete is one undo', async () => {
    put('cast/ada.glb', pictured([200, 40, 40], hair(1)));
    put('cast/bo.glb', pictured([40, 40, 200], hair(1)));
    await done('importAssets', { folder: 'cast' });
    const both = files();
    const [ada, bo] = [madeFor('ada'), madeFor('bo')];
    expect(ada.shared).toBe(bo.shared);

    const first = await done('deleteAsset', { assetId: 'ada' });
    expect(gone(first)).toEqual(['asset:ada', ada.own, ada.picture].sort());
    expect(folders(first)).toEqual(['cast/ada_textures']);
    expect(first.kept).toEqual([]);
    expect(held()).toEqual(['asset:bo', bo.own, bo.shared, bo.picture].sort());
    expect(existsSync(join(dir(), 'cast', 'ada_textures'))).toBe(false);
    const one = files();
    await done('undo', {});
    expect(files()).toEqual(both);
    await done('redo', {});
    expect(files()).toEqual(one);

    expect(gone(await done('deleteAsset', { assetId: 'bo' }))).toEqual(['asset:bo', bo.own, bo.shared, bo.picture].sort());
    expect(held()).toEqual([]);
    expect(files()).toEqual({});
    await done('undo', {});
    await done('undo', {});
    expect(files()).toEqual(both);
    expect(held()).toEqual(['asset:ada', 'asset:bo', ada.own, bo.own, ada.shared, ada.picture, bo.picture].sort());
  });

  it('empties a folder of such models, though their materials are elsewhere', async () => {
    put('crowd/carl.glb', pictured([1, 2, 3], hair(2)));
    put('crowd/dora.glb', pictured([4, 5, 6], hair(2)));
    const before = held();
    await done('importAssets', { folder: 'crowd' });
    const all = files();
    const c = await done('deleteResources', { folders: ['crowd'] });
    expect(c.kept).toEqual([]);
    expect(held()).toEqual(before);
    expect(existsSync(join(dir(), 'crowd'))).toBe(false);
    await done('undo', {});
    expect(files()).toEqual(all);
    await done('redo', {});
  });

  it('leaves what anything else uses, with all that needs', async () => {
    put('used/emil.glb', pictured([7, 8, 9], hair(3)));
    await done('importAssets', { folder: 'used' });
    const emil = madeFor('emil');
    const made = await command('createEntity', { sceneId: 'scene-main', kind: 'box' });
    const box = (made.json as { createdId: string }).createdId;
    await done('setComponent', { entityId: box, component: 'materials', value: { Body: emil.own.slice('material:'.length) } });
    // Nothing goes along: the delete of one record it always was.
    expect((await done('deleteAsset', { assetId: 'emil' })).type).toBe('removeAsset');
    for (const id of [emil.own, emil.shared, emil.picture]) expect(held()).toContain(id);
    await done('undo', {});

    // An object that draws the model keeps it, with the refusal of a single delete.
    const drawn = await command('createEntity', { sceneId: 'scene-main', kind: 'model', model: { asset: { assetId: 'emil' } } });
    const refused = await command('deleteAsset', { assetId: 'emil' });
    expect(refused.status).toBe(400);
    expect(refused.json).toMatchObject({ error: { code: 'reference_in_use', assetId: 'emil' } });
    await done('deleteEntity', { entityId: (drawn.json as { createdId: string }).createdId });
    await done('deleteEntity', { entityId: box });
    expect(gone(await done('deleteAsset', { assetId: 'emil' }))).toEqual(['asset:emil', emil.own, emil.shared, emil.picture].sort());
  });

  it('leaves a material somebody made, changed or gave other work, and what a script may load by its label', async () => {
    for (const [i, id] of ['fred', 'gina', 'hans', 'ines', 'jo'].entries()) put(`kept/${id}.glb`, pictured([10 + i, 11, 12], hair(40 + i)));
    await done('importAssets', { folder: 'kept' });
    const [fred, gina, hans, ines, jo] = [madeFor('fred'), madeFor('gina'), madeFor('hans'), madeFor('ines'), madeFor('jo')];

    // The shared material drawn another way since.
    const shared = material(fred.shared.slice('material:'.length))!;
    await done('setMaterial', { material: { ...shared, graph: { ...shared.graph, nodes: shared.graph!.nodes.map((n) => ({ ...n, position: [0, 99] })) } } });
    expect(gone(await done('deleteAsset', { assetId: 'fred' }))).toEqual(['asset:fred', fred.own, fred.picture].sort());
    expect(held()).toContain(fred.shared);

    // A model drawn with a material of somebody's own, made of the same shared one: that stays with its picture, the import's own goes.
    await done('setMaterial', { material: { ...material(gina.own.slice('material:'.length))!, materialId: 'golden-hair', name: 'Golden hair' } });
    await done('setAssetOptions', { assetId: 'gina', materials: { leaves: 'golden-hair' } });
    expect(gone(await done('deleteAsset', { assetId: 'gina' }))).toEqual(['asset:gina', gina.own].sort());
    for (const id of ['material:golden-hair', gina.shared, gina.picture]) expect(held()).toContain(id);

    await done('setLabels', { items: [{ kind: 'asset', id: hans.picture.slice('asset:'.length) }], add: ['strands'] });
    expect(gone(await done('deleteAsset', { assetId: 'hans' }))).toEqual(['asset:hans', hans.own, hans.shared].sort());
    expect(held()).toContain(hans.picture);
    await done('setLabels', { items: [{ kind: 'material', id: ines.own.slice('material:'.length) }], add: ['hair'] });
    // The ground of a voxel world: its cells hold the material's number.
    await done('setMaterial', { material: { ...material(jo.own.slice('material:'.length))!, voxel: { id: 9, use: 'terrain' } } });
    for (const [id, kept] of [['ines', ines], ['jo', jo]] as const) {
      expect((await done('deleteAsset', { assetId: id })).type).toBe('removeAsset');
      for (const k of [kept.own, kept.shared, kept.picture]) expect(held()).toContain(k);
    }
  });

  it('takes the pictures of the file\'s earlier versions too', async () => {
    put('redone/ida.glb', pictured([20, 0, 0], hair(7)));
    const before = held();
    await done('importAssets', { folder: 'redone' });
    for (const [red, name] of [[40, 'hair-colour'], [60, 'hair-colour-2']] as const) {
      // Painted over, so the next version's gets a file of its own.
      put(`redone/ida_textures/${name}.png`, painted(red));
      put('redone/ida.glb', pictured([red, 0, 0], hair(7)));
      await done('updateAssets', { folders: ['redone'] });
    }
    expect(readdirSync(join(dir(), 'redone', 'ida_textures')).filter((f) => !f.endsWith('.tlasset'))).toHaveLength(3);
    await done('deleteAsset', { assetId: 'ida' });
    expect(held()).toEqual(before);
    expect(readdirSync(join(dir(), 'redone'))).toEqual([]);
  });

  it('takes a picture several models share with the last of them, wherever the first one\'s import put it', async () => {
    put('north/jan.glb', pictured([30, 31, 32], hair(8)));
    put('south/kim.glb', pictured([30, 31, 32], hair(8)));
    const before = held();
    await done('importAssets', { folder: 'north' });
    await done('importAssets', { folder: 'south' });
    const { picture } = madeFor('jan');
    expect(madeFor('kim').picture).toBe(picture);
    await done('deleteAsset', { assetId: 'jan' });
    expect(held()).toContain(picture);
    expect(folders(await done('deleteAsset', { assetId: 'kim' }))).toEqual(['north/jan_textures']);
    expect(held()).toEqual(before);
  });

  it('takes the shared foliage material with the last plant, unless it was changed', async () => {
    const plant = (far: number, mark: string): Uint8Array => model({ version: 1, materials: { leaves: { shader: 'foliage', windDistance: far } } }, mark);
    put('plants/oak.glb', plant(40, 'oak'));
    put('plants/elm.glb', plant(40, 'elm'));
    put('plants/reed.glb', plant(12.5, 'reed'));
    await done('importAssets', { folder: 'plants' });
    await done('deleteAsset', { assetId: 'oak' });
    expect(material('foliage-wind-40')).toBeDefined();
    expect(gone(await done('deleteAsset', { assetId: 'elm' }))).toEqual(['asset:elm', 'material:foliage-wind-40']);
    const reed = material('foliage-wind-12-5')!;
    await done('setMaterial', { material: { ...reed, params: { ...reed.params, color: '#80a040' } } });
    await done('deleteAsset', { assetId: 'reed' });
    expect(material('foliage-wind-12-5')).toBeDefined();
  });
});
