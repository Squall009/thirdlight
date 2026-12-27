/** What sets an asset from Thirdlight Studio up in a project: its own set-up file read, with the names and places of this project in it. */
import { describe, expect, it } from 'vitest';

import type { ModelPiece } from './model-shapes';
import { compressedPictures, studioSetup, type SetupContext, type StudioSetup } from './studio-setup';

type Json = Record<string, unknown>;

const piece = (name: string, low = 0, high = 1, solid = true): ModelPiece => ({ name, min: [-0.5, low, -0.5], max: [0.5, high, 0.5], solid });

/** A delivery named `name` read for a project where each file is the asset `in-<its name>`. */
function setup(name: string, files: Record<string, unknown>, pieces: readonly ModelPiece[], content: Json = {}): StudioSetup {
  const texts = new Map(Object.entries(files).map(([f, doc]) => [f, typeof doc === 'string' ? doc : JSON.stringify(doc)]));
  const ctx: SetupContext = { name, at: [4, 0, 8], content, assetOf: (stem) => (stem.startsWith(name) ? `in-${stem}` : undefined), digestOf: (id) => `digest of ${id}`, models: new Map(pieces.length > 0 ? [[`in-${name}`, pieces]] : []) };
  return studioSetup(texts, ctx);
}
const commands = (...list: [op: string, args: Json][]): Json => ({ about: 'Commands for the engine', commands: [{ op: 'importAssets', args: { folder: '<the folder these files are in>' } }, ...list.map(([op, args]) => ({ op, args }))] });

const lamp = (name: string): Json =>
  commands(
    ['createEntity', { sceneId: '<the scene>', kind: 'model', name, model: { asset: { assetId: name } }, transform: { position: [0, 0, 0] } }],
    ['createEntity', { parentId: '<the id the command before gave>', kind: 'group', name: `${name} light`, transform: { position: [0, -0.7, 0] }, components: { light: { type: 'point', intensity: 28, cookie: `${name}_cookie` } } }],
    ['createPrefab', { prefabId: name, displayName: name, sourceEntityId: '<the id of the model>' }],
  );

describe('an asset with a set-up of its own', () => {
  it('is a model with its light in a prefab, solid where its file has collision, and hangs above the place it is put', () => {
    const s = setup('lamp', { 'lamp_setup.json': lamp('lamp') }, [piece('lamp', -0.8, 0)], { prefabs: [{ prefabId: 'lamp' }, { prefabId: 'lamp-2' }] });
    expect(s.objects).toEqual([
      { ref: '0', kind: 'model', name: 'lamp', model: { asset: { assetId: 'in-lamp' } }, transform: { position: [0, 0, 0] }, components: { collider: { shape: { type: 'model' } } } },
      { ref: '1', parentId: '0', kind: 'group', name: 'lamp light', transform: { position: [0, -0.7, 0] }, components: { light: { type: 'point', intensity: 28, cookie: 'in-lamp_cookie' } } },
    ]);
    expect([s.prefab, s.at, s.records, s.left]).toEqual([{ prefabId: 'lamp-3', displayName: 'lamp', object: 0 }, [4, 0.8, 8], [], []]);
    expect(setup('lamp', { 'lamp_setup.json': lamp('lamp') }, [piece('lamp', 0, 3)]).at).toEqual([4, 0, 8]);
  });

  it('is put together of its pieces, each with the sizes it is told, and says what is left to a person', () => {
    const model = (p: string, more: object = {}): Json => ({ asset: { assetId: 'car' }, piece: p, ...more });
    const car = {
      ...commands(
        ['createEntities', { sceneId: '<the scene>', entities: [
          { ref: 'body', kind: 'model', name: 'car', model: model('body'), components: { collider: { shape: { type: 'model' } } } },
          { ref: 'hinge', parentId: 'body', kind: 'group', name: 'door' },
          { parentId: 'hinge', kind: 'model', name: 'door shape', model: model('door') },
          { parentId: 'body', kind: 'model', name: 'wheel', model: model('wheel') },
        ] }],
        ['setComponent', { entityId: '<id of door shape>', component: 'model', value: model('door', { lod: { screenSizes: [0.2] } }), entityIds: ['<id of wheel>'], values: [model('wheel', { lod: { screenSizes: [0.1] } })] }],
        ['createPrefab', { prefabId: 'car', displayName: 'car', sourceEntityId: '<id of car>' }],
        ['publishBehavior', { displayName: 'car drive' }],
      ),
      script: { about: 'the script that drives it' },
      crew: { commands: [] },
    };
    const s = setup('car', { 'car_setup.json': car, 'car_drive.ts': 'export {}' }, [piece('body'), piece('door'), piece('wheel', 0, 1, false)]);
    expect(s.objects.map((o) => [o['ref'], o['parentId'], (o['model'] as Json | undefined)?.['piece'], (o['components'] as Json | undefined)?.['collider'] !== undefined])).toEqual([['0', undefined, 'body', true], ['1', '0', undefined, false], ['2', '1', 'door', true], ['3', '0', 'wheel', false]]);
    expect(s.models).toEqual([{ object: 2, value: { asset: { assetId: 'in-car' }, piece: 'door', lod: { screenSizes: [0.2] } } }, { object: 3, value: { asset: { assetId: 'in-car' }, piece: 'wheel', lod: { screenSizes: [0.1] } } }]);
    expect(s.left).toEqual([expect.stringContaining('asks for "publishBehavior"'), expect.stringContaining('The script that comes with it is not set up'), expect.stringContaining('The people who sit in it are not set up')]);
  });

  it('brings its marks for the decal tool, under other names where the project has the names already, and one mark flat on the ground at the place', () => {
    const sign = commands(
      ['setMaterial', { material: { materialId: 'sign_sheet', shader: 'trim', textures: { map: 'sign_colour' } } }],
      ['setMaterial', { material: { materialId: 'sign_1', shader: 'decal', textures: {}, decal: { sheet: 'sign_sheet', cell: 'mark_1' } } }],
      ['createEntity', { sceneId: '<the scene>', kind: 'group', name: 'sign', transform: { position: ['<x>', '<y>', '<z>'] }, components: { decal: { size: [1, 1, 0.5], material: 'sign_1' } } }],
    );
    const s = setup('sign', { 'sign_setup.json': sign }, [], { materials: [{ materialId: 'sign_sheet' }, { materialId: 'sign_1' }] });
    expect(s.records.map((r) => r.args['material'])).toEqual([
      { materialId: 'sign_sheet-2', shader: 'trim', textures: { map: 'in-sign_colour' } },
      { materialId: 'sign_1-2', shader: 'decal', textures: {}, decal: { sheet: 'sign_sheet-2', cell: 'mark_1' } },
    ]);
    expect(s.objects).toEqual([{ ref: '0', kind: 'group', name: 'sign', transform: { position: [4, 0, 8], rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2] }, components: { decal: { size: [1, 1, 0.5], material: 'sign_1-2' } } }]);
  });

  it('is nothing to place when it is strewn or built with: only the records of that are made', () => {
    const grass = commands(
      ['setMaterial', { material: { materialId: 'grass-blades', shader: 'foliage', textures: {} } }],
      ['setAssetOptions', { assetId: 'grass', materials: { grass_blades: 'grass-blades' } }],
      ['setDressing', { dressing: { dressingId: 'grass', species: [{ model: 'grass', density: 7 }, { model: 'oak', density: 1 }] } }],
    );
    const strewn = setup('grass', { 'grass_setup.json': grass }, [piece('grass')], { materials: [{ materialId: 'grass-blades' }] });
    expect(strewn.records.slice(1)).toEqual([
      { op: 'setAssetOptions', args: { assetId: 'in-grass', materials: { grass_blades: 'grass-blades-2' } } },
      { op: 'setDressing', args: { dressing: { dressingId: 'grass', species: [{ model: 'in-grass', density: 7 }, { model: 'oak', density: 1 }] } } },
    ]);
    const lying = setup('rubble', { 'rubble_dressing.json': { dressingId: 'rubble', species: [{ model: 'rubble', piece: 'plank' }] } }, [piece('plank'), piece('stone')], { dressings: [{ dressingId: 'rubble' }] });
    expect(lying.records).toEqual([{ op: 'setDressing', args: { dressing: { dressingId: 'rubble-2', species: [{ model: 'in-rubble', piece: 'plank' }] } } }]);
    const slots = { top: { meshes: [{ mesh: { assetId: 'inn', digest: 'as delivered', node: 'top_v0' } }] } };
    const inn = commands(
      ['setMaterial', { material: { materialId: 'inn_trim', textures: { map: 'inn_trim_colour' } } }],
      ['setVoxelKit', { kit: { voxelKitId: 'inn', material: 'inn_trim', slots } }],
      ['setMaterial', { material: { materialId: 'inn_wall', textures: {}, voxel: { kit: 'inn', surfaces: { wall: { albedo: 'inn_wall_colour' } } } } }],
    );
    const built = setup('inn', { 'inn_setup.json': inn }, [piece('top_v0')], { materials: [{ materialId: 'inn_trim' }], voxelKits: [{ voxelKitId: 'inn' }] });
    expect(built.records.slice(1).map((r) => r.args['kit'] ?? r.args['material'])).toEqual([
      { voxelKitId: 'inn-2', material: 'inn_trim-2', slots: { top: { meshes: [{ mesh: { assetId: 'in-inn', digest: 'digest of in-inn', node: 'top_v0' } }] } } },
      { materialId: 'inn_wall', textures: {}, voxel: { kit: 'inn-2', surfaces: { wall: { albedo: 'in-inn_wall_colour' } } } },
    ]);
    expect([strewn, lying, built].map((s) => [s.objects.length, s.prefab])).toEqual([[0, null], [0, null], [0, null]]);
  });

  it('keeps a wall that breaks with what it breaks into, whatever of it has to take another name', () => {
    const breaks = (k: string): Json => ({ looks: [{ material: `concrete-broken${k}`, from: 11 }, { material: 'concrete-shattered', from: 6 }], edge: 'rebar', inside: `concrete-inside${k}`, rubble: { material: `concrete-rubble${k}`, share: 0.4 } });
    const names = ['concrete-inside', 'concrete-broken', 'concrete-shattered', 'concrete-rubble'];
    const wall = commands(...names.map((materialId): [string, Json] => ['setMaterial', { material: { materialId, voxel: {} } }]), ['setMaterial', { material: { materialId: 'concrete', voxel: { damage: breaks('') } } }]);
    const s = setup('concrete', { 'concrete_setup.json': wall }, [], { materials: ['concrete-inside', 'concrete-broken', 'concrete-rubble'].map((materialId) => ({ materialId })) });
    expect(s.records.map((r) => (r.args['material'] as Json)['materialId'])).toEqual(['concrete-inside-2', 'concrete-broken-2', 'concrete-shattered', 'concrete-rubble-2', 'concrete']);
    expect(s.records.at(-1)!.args['material']).toEqual({ materialId: 'concrete', voxel: { damage: breaks('-2') } });
  });

  it('has its pictures compressed where a voxel material takes them, and nowhere else', () => {
    const wall = { materialId: 'inn_wall', voxel: { surfaces: { wall: { albedo: 'inn_wall_colour', normal: 'inn_wall_normal', orm: 'inn_wall_orm' } } } };
    const inn = commands(['setMaterial', { material: { materialId: 'inn_trim', textures: { map: 'inn_trim_colour' } } }], ['setMaterial', { material: wall }], ['setMaterial', { material: { materialId: 'odd', voxel: { surfaces: 7 } } }]);
    expect(compressedPictures(new Map([['inn_setup.json', JSON.stringify(inn)], ['inn.glb', '']]))).toEqual(new Map([['inn_wall_colour', 'color'], ['inn_wall_normal', 'normal'], ['inn_wall_orm', 'data']]));
  });

  it('is an example of how its pieces go together, carried by one group, its floor just over the ground', () => {
    const at = (name: string, x: number): Json => ({ kind: 'model', name, model: { asset: { assetId: 'room' }, piece: name }, transform: { position: [x, 0, 0] } });
    const s = setup('room', { 'room_setup.json': commands(['createEntities', { sceneId: '<the scene>', entities: [at('floor', 0), at('wall', 2)] }]) }, [piece('floor', 0, 0), piece('wall', 0, 3, false)]);
    expect(s.objects.map((o) => [o['kind'], o['name'], o['parentId'], (o['transform'] as Json)['position'], o['components'] !== undefined])).toEqual([['group', 'room', undefined, [4, 0.02, 8], false], ['model', 'floor', 'all', [0, 0, 0], true], ['model', 'wall', 'all', [2, 0, 0], false]]);
  });
});

describe('an asset without one', () => {
  it('is its model: one thing, or its pieces in a row', () => {
    expect(setup('crate', {}, [piece('crate')]).objects).toEqual([{ kind: 'model', name: 'crate', model: { asset: { assetId: 'in-crate' } }, transform: { position: [4, 0, 8] }, components: { collider: { shape: { type: 'model' } } } }]);
    const [row] = setup('rocks', {}, [piece('a'), piece('b', 0, 1, false)]).objects;
    expect([row!['kind'], (row!['children'] as Json[]).map((c) => [c['name'], (c['transform'] as Json)['position'], c['components'] !== undefined])]).toEqual(['folder', [['a', [4.5, 0, 8], true], ['b', [6, 0, 8], false]]]);
    expect(setup('sheet', { 'sheet_tiles.json': { tile: 16 } }, []).objects).toEqual([]);
  });

  it('is the same when its set-up cannot be read; what of one is not understood is said', () => {
    expect(setup('crate', { 'crate_setup.json': '{"commands": [' }, [piece('crate')]).objects).toHaveLength(1);
    const odd = { commands: [{ op: 'setMaterial', args: { material: { name: 'no id' } } }, { op: 'createPrefab', args: { prefabId: 'crate', sourceEntityId: '<id of nothing>' } }, { op: 'deleteScene', args: { sceneId: 'main' } }, { args: {} }] };
    const s = setup('crate', { 'crate_setup.json': odd }, [piece('crate')]);
    expect([s.records, s.prefab, s.objects.length]).toEqual([[], null, 1]);
    expect(s.left).toEqual([
      'Part of crate_setup.json cannot be read (setMaterial) and was left out.',
      'Part of crate_setup.json cannot be read (createPrefab) and was left out.',
      'crate_setup.json also asks for "deleteScene", which was left out.',
      'Part of crate_setup.json cannot be read (undefined) and was left out.',
    ]);
  });
});
