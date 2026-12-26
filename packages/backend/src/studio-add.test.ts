/**
 * What is saved in Thirdlight Studio brought into a project, at the HTTP
 * boundary: a real backend, and a stand-in for Studio. It comes with its
 * receipt into a folder of its own and is set up as it is meant to be used;
 * one undo takes all of it back, the files and their folder too.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';

import type { StudioAddReport, StudioShelf } from '@thirdlight/protocol';
import { glbBytes, readGlb } from '@thirdlight/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { checker, packGlb, quadGlb } from './glb-fixtures';
import { startStudioStandIn, type StudioStandIn } from './studio-stand-in';
import type { StandInRecipe } from './studio-stand-in-recipes';
import { STUDIO_TEST_PROJECT as PID, studioProject, type StudioProject } from './studio-test-project';
import { startBackend, type TestBackend } from './test-helpers';

/** What the project is called in Studio. */
const NAME = 'demo_0001';

type Json = Record<string, unknown>;
type Entity = { id: string; name: string; parentId?: string; components: Record<string, Json> };

const saved = (name: string, kind = 'blade'): StandInRecipe => ({ name, kind, seed: 4, settings: kind === 'blade' ? { length: 1, edge: 0 } : { count: 3 }, materials: {} });
const text = (doc: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(doc));
const setup = (...commands: [op: string, args: Json][]): Uint8Array => text({ about: 'Commands for the engine', commands: [{ op: 'importAssets', args: { folder: '<the folder these files are in>' } }, ...commands.map(([op, args]) => ({ op, args }))] });
/** Where something is once it is put on the ground at a place: the models here are flat, and a flat one lies just over it. */
const flatAt = (x: number, z: number): number[] => [x, 0.02, z];
const picture = (shade: number): Uint8Array => checker(16, [shade, 90, 40], [100, 80, shade]);

/** A model whose leaves ask for the engine's own foliage material. */
function leaves(tag: string): Uint8Array {
  const parts = readGlb(quadGlb({ base: picture(60) }, tag));
  if (typeof parts === 'string') throw new Error(parts);
  const materials = (parts.json['materials'] as Json[]).map((m) => ({ ...m, name: 'blades' }));
  return glbBytes(JSON.stringify({ ...parts.json, materials, extras: { thirdlight: { import: { version: 1, materials: { blades: { shader: 'foliage', windDistance: 25 } } } } } }), parts.bin);
}

describe('something saved in Thirdlight Studio', () => {
  let studio: StudioStandIn;
  let tb: TestBackend;
  let project: StudioProject;

  beforeEach(async () => {
    studio = await startStudioStandIn();
    tb = await startBackend({ studioUrl: studio.url });
    project = studioProject(tb);
    project.put('assets/notes.txt', 'the folder is there already');
  });
  afterEach(async () => {
    await tb.teardown();
    await studio.stop();
  });

  /** Save something in Studio that is delivered as these files (none: as what its recipe makes). */
  const save = (name: string, files?: Record<string, Uint8Array>): void => {
    studio.recipes.saved.set(name, [saved(name)]);
    if (files !== undefined) studio.recipes.delivered.set(name, files);
  };
  const asked = (name: string, more: Json = {}) => project.ofProject('POST', '/add', { name, ...more });
  const add = async (name: string, more: Json = {}): Promise<StudioAddReport> => {
    const r = await asked(name, more);
    if (r.status !== 200) throw new Error(JSON.stringify(r.json));
    return (r.json as { added: StudioAddReport }).added;
  };
  const refusal = async (name: string, more: Json = {}): Promise<[status: number, message: string]> => {
    const r = await asked(name, more);
    return [r.status, (r.json as { error: { message: string } }).error.message];
  };
  const shelf = async (): Promise<StudioShelf> => ((await project.ofProject('GET', '/saved')).json as { shelf: StudioShelf }).shelf;
  const read = () => project.read() as unknown as { scenes: { sceneId: string; entities: Entity[] }[]; content: Record<string, Json[] | undefined> };
  const objects = (): Entity[] => read().scenes[0]!.entities;
  const main = (): string => read().scenes[0]!.sceneId;
  /** Every file below a folder of the game, with what is in it (null: there is no such folder). */
  const filesIn = (folder: string): Record<string, string | null> | null => {
    if (!existsSync(project.file(folder))) return null;
    const all = (readdirSync(project.file(folder), { recursive: true }) as string[]).filter((f) => statSync(project.file(`${folder}/${f}`)).isFile()).sort();
    return Object.fromEntries(all.map((f) => [f, project.digestAt(`${folder}/${f}`)]));
  };
  const everything = () => {
    const { materials = [], prefabs = [], voxelKits = [], dressings = [], spriteSheets = [] } = read().content;
    return structuredClone({ files: filesIn('assets'), assets: project.assets(), objects: objects(), records: { materials, prefabs, voxelKits, dressings, spriteSheets } });
  };
  const place = (position = [4, 0, 8]): Json => ({ place: { sceneId: main(), position } });

  /** Undone, all of it is gone, and done again it is back as it was. */
  const goesAndComesBack = async (before: unknown): Promise<void> => {
    const after = everything();
    await project.command('undo');
    expect(everything()).toEqual(before);
    await project.command('redo');
    expect(everything()).toEqual(after);
  };

  it('is listed, the newest first, with where it is when the project has it, and shown by a small picture', async () => {
    save('blade');
    studio.recipes.saved.set('stones', [saved('stones', 'stones'), saved('stones', 'stones')]);
    studio.recipes.saved.set('odd', [saved('odd', 'unheard of')]);
    studio.recipes.filed.set('stones', 'other_game');
    studio.recipes.pictures.set('blade', picture(200));
    // The blade is here under a name of its own, made for this project alone; of the stones only the files are left.
    project.deliver('our_blade', { 'our_blade.glb': studio.recipes.filesOf(saved('our_blade'))['our_blade.glb']! }, '"kind": "asset", "saved_as": "blade@1", "recipe": {"kind": "blade", "name": "our_blade"}');
    await project.command('importAssets', { folder: 'art' });
    project.deliver('stones', { 'stones.glb': packGlb(['a']) }, '"kind": "asset", "saved_as": "stones@1", "recipe": {"kind": "stones", "name": "stones"}');
    const { families, game, assets } = await shelf();
    expect([families, game]).toEqual([['weapons', 'rocks', 'Other'], NAME]);
    expect(assets.map((a) => [a.name, a.version, a.label, a.family, a.game, a.picture, a.here])).toEqual([
      ['odd', 1, 'unheard of', 'Other', null, false, null],
      ['stones', 2, 'Stones', 'rocks', 'other_game', false, null],
      ['blade', 1, 'Blade', 'weapons', null, true, 'art/our_blade.studio.json'],
    ]);
    const shown = await fetch(`${tb.authUrl}/api/v1/projects/${PID}/studio/pictures/blade`, { headers: { authorization: `Bearer ${tb.adminToken}` } });
    expect([shown.status, new Uint8Array(await shown.arrayBuffer())]).toEqual([200, picture(200)]);
    expect((await project.ofProject('GET', '/pictures/stones')).status).toBe(404);
    expect((await project.ofProject('GET', '/pictures/..%2Fblade')).status).toBe(404);
  });

  it('is a lamp: its model, lit by its light, as a prefab with a copy where it was put', async () => {
    save('lamp', {
      'lamp.glb': quadGlb({ base: picture(120) }, 'lamp'),
      'lamp_cookie.png': picture(250),
      'lamp_setup.json': setup(
        ['createEntity', { sceneId: '<the scene>', kind: 'model', name: 'lamp', model: { asset: { assetId: 'lamp' } } }],
        ['createEntity', { parentId: '<the id the command before gave>', kind: 'group', name: 'lamp light', transform: { position: [0, 2, 0] }, components: { light: { type: 'point', color: '#ffd8a0', intensity: 28, cookie: 'lamp_cookie' } } }],
        ['createPrefab', { prefabId: 'lamp', displayName: 'Lamp', sourceEntityId: '<the id of the model>' }],
      ),
    });
    const before = everything();
    const added = await add('lamp', place());
    expect(added).toMatchObject({ path: 'assets/lamp/lamp.studio.json', name: 'lamp', assetIds: ['lamp', 'lamp_cookie'], prefabId: 'lamp', materials: [], notes: [] });
    const [top, light] = objects().slice(-2);
    expect([top!.id, top!.components['prefab']!['prefabId'], top!.components['transform']!['position']]).toEqual([added.placed, 'lamp', flatAt(4, 8)]);
    expect([light!.parentId, light!.components['light']]).toEqual([top!.id, expect.objectContaining({ type: 'point', intensity: 28, cookie: 'lamp_cookie' })]);
    // Only the copy: what the prefab was made of is gone again.
    expect(objects()).toHaveLength(before.objects.length + 2);
    expect(Object.keys(filesIn('assets/lamp')!).filter((f) => !f.endsWith('.tlasset'))).toEqual(['lamp.glb', 'lamp.prefab.json', 'lamp.studio.json', 'lamp_cookie.png', 'lamp_setup.json', 'lamp_textures/albedo.png']);
    expect(JSON.parse(readFileSync(project.file('assets/lamp/lamp.studio.json'), 'utf8'))).toMatchObject({ kind: 'asset', name: 'lamp', saved_as: 'lamp@1', project: NAME, recipe: { name: 'lamp', kind: 'blade' } });
    await goesAndComesBack(before);
    // It is one of the project's assets from Studio from now on.
    expect((await project.look()).items.map((i) => [i.path, i.state])).toEqual([[added.path, 'same']]);
    expect((await shelf()).assets.map((a) => a.here)).toEqual([added.path]);
  });

  it('is something to strew or to build with: records under names that are free, and nothing in the scene', async () => {
    await project.command('setMaterial', { material: { materialId: 'grass-blades', name: 'Ours', shader: 'standard', params: { color: '#112233' }, textures: {} } });
    save('grass', {
      'grass.glb': leaves('grass'),
      'grass_setup.json': setup(
        ['setMaterial', { material: { materialId: 'grass-blades', name: 'Grass', shader: 'foliage', textures: {}, params: { windDistance: 40 } } }],
        ['setAssetOptions', { assetId: 'grass', materials: { blades: 'grass-blades' } }],
        ['setDressing', { dressing: { dressingFormat: 1, dressingId: 'grass', name: 'Grass', species: [{ model: 'grass', class: 'cover', density: 7 }] } }],
      ),
    });
    const kit = { kitFormat: 2, voxelKitId: 'inn', name: 'Inn', version: 1, materialType: 'timber', material: 'inn_trim', slots: { 'roof-ridge': { meshes: [{ mesh: { assetId: 'inn', digest: 'as it was made', node: 'ridge' } }] } } };
    const plain = { shader: 'standard', params: { color: '#ffffff' }, textures: {} };
    save('inn', {
      'inn.glb': packGlb(['ridge'], {}, 'inn'),
      'inn_trim_colour.png': picture(10),
      'inn_wall_colour.png': picture(20),
      'inn_wall_normal.png': picture(30),
      'inn_setup.json': setup(
        ['setMaterial', { material: { ...plain, materialId: 'inn_trim', name: 'Trim', textures: { map: 'inn_trim_colour' } } }],
        ['setVoxelKit', { kit }],
        ['setMaterial', { material: { ...plain, materialId: 'inn_wall', name: 'Wall', voxel: { use: 'construction', kit: 'inn', surfaces: { wall: { albedo: 'inn_wall_colour', normal: 'inn_wall_normal' } } } } }],
      ),
    });
    const before = everything();
    expect(await add('grass', place())).toMatchObject({ prefabId: null, placed: null, materials: [{ materialId: 'grass-blades-2', name: 'Grass', use: null }], dressings: ['grass'], voxelKits: [], notes: [] });
    // The leaves' material is the set-up's; the one the import makes for a leaf is not left lying about.
    expect(read().content['materials']!.map((m) => [m['materialId'], m['name']])).toEqual([['grass-blades', 'Ours'], ['grass-blades-2', 'Grass']]);
    expect(read().content['assets']!.find((a) => a['assetId'] === 'grass')).toMatchObject({ materials: { blades: 'grass-blades-2' } });
    await goesAndComesBack(before);

    const grown = everything();
    expect(await add('inn', { ...place(), folder: 'art/kits' })).toMatchObject({ path: 'art/kits/inn/inn.studio.json', placed: null, materials: [{ materialId: 'inn_trim', name: 'Trim', use: null }, { materialId: 'inn_wall', name: 'Wall', use: 'build' }], voxelKits: ['inn'], notes: [] });
    const { voxelKits, assets, materials } = read().content;
    const formats = assets!.filter((a) => String(a['assetId']).startsWith('inn_')).map((a) => [a['assetId'], ((a['versions'] as Json[])[0]!['metrics'] as Json)['format']]);
    // A voxel material takes compressed pictures only; the others stay as they came.
    expect(formats.sort()).toEqual([['inn_trim_colour', 'png'], ['inn_wall_colour', 'ktx2'], ['inn_wall_normal', 'ktx2']]);
    expect(materials!.find((m) => m['materialId'] === 'inn_wall')).toMatchObject({ voxel: { id: expect.any(Number), kit: 'inn', surfaces: { wall: { albedo: 'inn_wall_colour', normal: 'inn_wall_normal' } } } });
    const model = (assets!.find((a) => a['assetId'] === 'inn')!['versions'] as Json[])[0]!;
    expect(voxelKits![0]).toMatchObject({ slots: { 'roof-ridge': { meshes: [{ mesh: { assetId: 'inn', digest: model['sourceDigest'] } }] } } });
    expect(existsSync(project.file('art/kits/inn/inn_wall.material.json'))).toBe(true);
    const after = everything();
    await project.command('undo');
    expect([everything(), filesIn('art/kits/inn')]).toEqual([grown, null]);
    await project.command('redo');
    expect(everything()).toEqual(after);
  });

  it('is put together of its pieces, each with the sizes it is told, by itself where no prefab is made of it', async () => {
    const model = (piece: string, more: object = {}): Json => ({ asset: { assetId: 'cart' }, piece, ...more });
    save('cart', {
      'cart.glb': packGlb(['body', 'wheel'], {}, 'cart'),
      'cart_drive.ts': new TextEncoder().encode('export {}'),
      'cart_setup.json': text({
        commands: [
          { op: 'createEntities', args: { sceneId: '<the scene>', entities: [
            { ref: 'body', kind: 'model', name: 'cart', model: model('body') },
            { parentId: 'body', kind: 'model', name: 'left', model: model('wheel') },
            { parentId: 'body', kind: 'model', name: 'right', model: model('wheel') },
          ] } },
          { op: 'setComponent', args: { entityId: '<id of left>', component: 'model', value: model('wheel', { lod: { screenSizes: [0.2] } }), entityIds: ['<id of right>'] } },
        ],
        script: { about: 'what drives it' },
      }),
    });
    const before = everything();
    const added = await add('cart', place([1, 0, 2]));
    expect(added).toMatchObject({ prefabId: null, notes: [expect.stringContaining('The script that comes with it is not set up')] });
    const [body, left, right] = objects().slice(before.objects.length);
    expect([body!.id, body!.components['transform']!['position'], left!.parentId, right!.parentId]).toEqual([added.placed, flatAt(1, 2), added.placed, added.placed]);
    expect([body, left, right].map((o) => (o!.components['model']!['lod'] as Json | undefined)?.['screenSizes'])).toEqual([undefined, [0.2], [0.2]]);
    await goesAndComesBack(before);
  });

  it('is marks for the decal tool, one of them flat on the ground; or tiles, whose sheet is taken in with them', async () => {
    const mark = { shader: 'decal', params: {}, textures: {} };
    save('sign', {
      'sign_colour.png': picture(40),
      'sign_setup.json': setup(
        ['setMaterial', { material: { materialId: 'sign_1', name: 'Sign', ...mark, textures: { map: 'sign_colour' } } }],
        ['createEntity', { sceneId: '<the scene>', kind: 'group', name: 'sign', transform: { position: ['<x>', '<y>', '<z>'] }, components: { decal: { size: [1, 1, 0.5], mode: 'projected', material: 'sign_1' } } }],
      ),
    });
    const sheet = { spriteSheetFormat: 1, sheetId: 'tiles_sheet', name: 'Tiles', pixelsPerMetre: 16, pages: [{ color: 'tiles_sheet', size: [16, 16] }], frames: [['ground', 0, 0, 0, 16, 16]], animations: [] };
    save('tiles', { 'tiles_sheet.png': picture(80), 'tiles_sheet.spritesheet.json': text({ tlresource: 1, kind: 'spritesheet', id: 'tiles_sheet', data: sheet }), 'tiles_sheet.json': text({ tile: 16 }) });
    const before = everything();
    expect(await add('sign', place())).toMatchObject({ assetIds: ['sign_colour'], materials: [{ materialId: 'sign_1', name: 'Sign', use: 'mark' }], notes: [] });
    // Its picture's front, +Z, looks up.
    expect(objects().at(-1)!.components).toMatchObject({ decal: { material: 'sign_1' }, transform: { position: [4, 0, 8], rotation: [expect.closeTo(-Math.SQRT1_2), 0, 0, expect.closeTo(Math.SQRT1_2)] } });
    await goesAndComesBack(before);
    const marked = everything();
    expect(await add('tiles', place())).toMatchObject({ assetIds: ['tiles_sheet'], placed: null, notes: [] });
    expect(read().content['spriteSheets']!.map((s) => s['sheetId'])).toEqual(['tiles_sheet']);
    await goesAndComesBack(marked);
  });

  it('is refused when it is here, on its way, or in the way of something else, and nothing is left of it then', async () => {
    save('blade');
    const nowhere = await refusal('blade', { place: { sceneId: 'scene-none', position: [0, 0, 0] } });
    expect(nowhere).toEqual([409, 'there is no scene "scene-none" in this project']);
    project.put('assets/blade/blade.glb', 'somebody else\'s work');
    const before = everything();
    expect(await refusal('blade')).toEqual([409, expect.stringContaining('something else is at assets/blade/blade.glb')]);
    expect(everything()).toEqual(before);

    const [one, other] = await Promise.all([asked('blade', { folder: 'art' }), asked('blade', { folder: 'art' })]);
    expect([one.status, other.status].sort()).toEqual([200, 409]);
    expect(await refusal('blade')).toEqual([409, 'blade is in this project already, in art/blade']);
    // Deleted here, it can be brought again: what it left behind makes room.
    await project.command('deleteAsset', { assetId: 'blade' });
    expect(filesIn('art/blade')).toEqual({ 'blade.studio.json': expect.any(String) });
    studio.recipes.saved.set('blade', [saved('blade'), { ...saved('blade'), settings: { length: 2, edge: 0 } }]);
    expect(await add('blade', { folder: 'art' })).toMatchObject({ path: 'art/blade/blade.studio.json', assetIds: ['blade'] });
    expect(JSON.parse(readFileSync(project.file('art/blade/blade.studio.json'), 'utf8'))).toMatchObject({ saved_as: 'blade@2' });
  });

  it('is refused in Studio\'s own words, or because its files are no good, and leaves nothing behind', async () => {
    const before = everything();
    expect(await refusal('blade')).toEqual([409, expect.stringContaining('There is no saved recipe blade')]);
    save('broken', { 'broken.glb': new TextEncoder().encode('not a model'), 'broken_setup.json': text({ commands: [] }) });
    expect(await refusal('broken')).toEqual([409, expect.stringContaining('it could not be taken into the project')]);
    save('blade');
    studio.recipes.cutOff = true;
    expect((await asked('blade')).status).toBe(503);
    studio.recipes.cutOff = false;
    for (const body of [{}, { name: '../blade' }, { name: 'blade', folder: '../out' }, { name: 'blade', place: { sceneId: main() } }]) expect((await project.ofProject('POST', '/add', body)).status).toBe(400);
    await studio.stop();
    expect([(await asked('blade')).status, (await project.ofProject('GET', '/saved')).status]).toEqual([503, 503]);
    expect([everything(), filesIn('assets')]).toEqual([before, before.files]);
  });

  it('can be added from a Studio that does not look after games yet; only what that is for is said to need a newer one', async () => {
    studio.looksAfterGames = false;
    save('blade');
    expect(await add('blade', place())).toMatchObject({ assetIds: ['blade'], placed: expect.any(String), notes: [] });
    expect((await shelf()).assets).toEqual([expect.objectContaining({ name: 'blade', here: 'assets/blade/blade.studio.json' })]);
    const view = await project.look();
    expect([view.state, view.message]).toEqual(['unavailable', expect.stringMatching(/has no Games page yet.*Adding what is saved there works/)]);
    studio.looksAfterGames = true;
    expect(await project.look()).toMatchObject({ state: 'ready', message: null, items: [{ name: 'blade', state: 'same' }] });
  });

  it('cannot be had where no Studio is set up, and nothing asks for one', async () => {
    const bare = await startBackend();
    try {
      const { ofProject } = studioProject(bare);
      const all = await Promise.all([ofProject('GET', ''), ofProject('GET', '/saved'), ofProject('GET', '/pictures/blade'), ofProject('POST', '/add', { name: 'blade' })]);
      expect(all.map((r) => r.status)).toEqual([200, 503, 503, 503]);
      expect(all.map((r) => r.json)).toMatchObject([{ studio: null }, { error: { message: 'no Thirdlight Studio is set up on this server' } }, {}, {}]);
    } finally {
      await bare.teardown();
    }
  });
});
