/**
 * A material's damage part through the real content validator and
 * canonicalizer: kept in canonical order, refused by shape at the record and
 * by its ranges and what it names over the list (instances folded in), and
 * what the runtime and the piece table read of it.
 */
import { describe, expect, it } from 'vitest';
import { brokenLookOf, valueOf, damageLookOf, VOXEL_ROLE, worldPieceTable } from '@thirdlight/voxel';
import { validateContentV4 } from './content';
import { resolveMaterial, type MaterialDef } from './materials';
import { VOXEL_DAMAGE_LIMITS, voxelBreakInsides } from './voxel-damage';
import { voxelDamageInfos, voxelDamageLooks, voxelMaterialInfos, type MaterialVoxel } from './voxel-materials';

type Obj = Record<string, unknown>;

const material = (materialId: string, voxel: Obj, more: Obj = {}): Obj => ({ materialId, name: materialId, shader: 'standard', params: {}, textures: {}, voxel, ...more });
const REST = [material('broken', { id: 41, use: 'construction' }), material('bars', { id: 42, use: 'construction' }), material('rubble', { id: 43, use: 'terrain' }), material('water', { id: 44, use: 'liquid' }), material('stone', { id: 45, use: 'construction' }), { materialId: 'mesh', name: 'Mesh', shader: 'standard', params: {}, textures: {} }];
const DAMAGE = { cracks: 14, looks: [{ material: 'broken', from: 11 }, { material: 'bars', from: 6 }], hole: 2, edge: 'rebar', inside: 'stone', rubble: { material: 'rubble', share: 0.4 } };

function load(materials: Obj[]): { ok: true; materials: MaterialDef[] } | { ok: false; errors: { code: string; path: string; message: string }[] } {
  const r = validateContentV4({ assets: [], prefabs: [], behaviors: [], settings: {}, behaviorTrust: { entries: [] }, scenes: [{ sceneId: 'main', name: 'Main' }], startScenes: ['main'], materials });
  return r.ok ? { ok: true, materials: (r.normalized as unknown as { materials: MaterialDef[] }).materials } : { ok: false, errors: r.errors as never };
}
function loaded(...materials: Obj[]): MaterialDef[] {
  const r = load([...materials, ...REST]);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.materials;
}
/** The stored list is sorted by id: the concrete of it. */
const concreteOf = (list: readonly MaterialDef[]): MaterialDef => list.find((m) => m.materialId === 'concrete')!;
const concrete = (damage: unknown, voxel: Obj = {}): Obj => material('concrete', { id: 40, use: 'construction', ...voxel, damage });
function refused(damage: unknown, voxel: Obj = {}): { code: string; path: string } {
  const r = load([concrete(damage, voxel), ...REST]);
  expect(r.ok, JSON.stringify(damage)).toBe(false);
  return (r as { errors: { code: string; path: string }[] }).errors[0]!;
}

describe("a material's damage part", () => {
  it('is kept in canonical order, an empty one left out, an absent field left absent', () => {
    const shuffled = { inside: 'stone', rubble: { share: 0.4, material: 'rubble' }, hole: 2, edge: 'rebar', looks: [{ from: 11, material: 'broken' }, { from: 6, material: 'bars' }], cracks: 14 };
    const kept = concreteOf(loaded(concrete(shuffled)));
    expect(JSON.stringify(kept.voxel!.damage)).toBe(JSON.stringify(DAMAGE));
    expect(concreteOf(loaded(kept as unknown as Obj))).toEqual(kept);
    expect(concreteOf(loaded(concrete({}))).voxel).toEqual({ id: 40, use: 'construction' });
    expect(concreteOf(loaded(concrete({ rubble: { material: 'rubble' } }))).voxel!.damage).toEqual({ rubble: { material: 'rubble' } });
  });

  it('is refused at a field for what it holds, at the part for how its integrities follow each other, and for what it names', () => {
    const at = '/materials/0/voxel/damage';
    const one = [{ material: 'broken', from: 11 }];
    const cases: [unknown, string, string][] = [
      [3, 'field_type', at],
      [{ holes: 2 }, 'field_unexpected', `${at}/holes`],
      [{ looks: 'broken' }, 'field_type', `${at}/looks`],
      [{ looks: ['broken'] }, 'field_type', `${at}/looks/0`],
      [{ looks: [{ material: 'broken' }] }, 'field_missing', `${at}/looks/0/from`],
      [{ looks: [{ from: 3 }] }, 'field_missing', `${at}/looks/0/material`],
      [{ looks: [{ material: 41, from: 3 }] }, 'field_type', `${at}/looks/0/material`],
      [{ looks: one, cracks: 'yes' }, 'field_type', `${at}/cracks`],
      [{ rubble: { share: 0.5 } }, 'field_missing', `${at}/rubble/material`],
      [{ rubble: { material: 'rubble', share: 1.01 } }, 'field_value', `${at}/rubble/share`],
      [{ rubble: { material: 'rubble', depth: 1 } }, 'field_unexpected', `${at}/rubble/depth`],
      [{ looks: [{ material: 'broken', from: 15 }] }, 'field_value', `${at}/looks/0/from`],
      [{ looks: [{ material: 'broken', from: 0 }] }, 'field_value', `${at}/looks/0/from`],
      [{ looks: one, cracks: 15 }, 'field_value', `${at}/cracks`],
      [{ looks: one, hole: 2.5 }, 'field_value', `${at}/hole`],
      [{ looks: one, edge: 'round' }, 'field_value', `${at}/edge`],
      [{ looks: one, inside: 45 }, 'field_type', `${at}/inside`],
      [{ looks: [] }, 'field_value', at],
      [{ looks: [{ material: 'broken', from: 6 }, { material: 'bars', from: 11 }] }, 'field_value', at],
      [{ looks: one, cracks: 11 }, 'field_value', at],
      [{ looks: one, hole: 11 }, 'field_value', at],
      [{ cracks: 14 }, 'field_value', at],
      [{ edge: 'ragged', hole: 2 }, 'field_value', at],
      [{ looks: [{ material: 'absent', from: 11 }] }, 'reference_missing', `${at}/looks/0/material`],
      [{ looks: [{ material: 'water', from: 11 }] }, 'field_value', `${at}/looks/0/material`],
      [{ edge: 'ragged', inside: 'absent' }, 'reference_missing', `${at}/inside`],
      [{ edge: 'ragged', inside: 'water' }, 'field_value', `${at}/inside`],
      [{ rubble: { material: 'mesh' } }, 'field_value', `${at}/rubble/material`],
    ];
    for (const [damage, code, path] of cases) expect(refused(damage), JSON.stringify(damage)).toMatchObject({ code, path });
    expect(refused(DAMAGE, { use: 'liquid' })).toMatchObject({ code: 'field_value', path: at });
  });

  it("is inherited field by field: a painted concrete breaks as the bare one, with cracks and an edge of its own over its parent's looks", () => {
    const painted = material('painted', { id: 50, damage: { cracks: 12, edge: 'ragged' } }, { instanceOf: 'concrete' });
    const list = loaded(concrete(DAMAGE), painted);
    expect((resolveMaterial(list, 'painted')!.voxel as MaterialVoxel).damage).toEqual({ ...DAMAGE, cracks: 12, edge: 'ragged' });
    expect(voxelDamageLooks(list)).toEqual([40, 50].map((m) => ({ material: m, looks: [{ material: 41, from: 11 }, { material: 42, from: 6 }], cracks: m === 40 ? 14 : 12, hole: 2, edge: m === 40 ? 'rebar' : 'ragged' })));
    // Ranges are read where the fields meet: these cracks lie under the parent's first look.
    const r = load([concrete(DAMAGE), material('painted', { id: 50, damage: { cracks: 9 } }, { instanceOf: 'concrete' }), ...REST]);
    expect(r).toMatchObject({ ok: false, errors: [{ code: 'field_value', path: '/materials/1/voxel/damage' }] });
  });

  it('answers the runtime with voxel ids and what it leaves out filled in, and decides the piece table', () => {
    const list = loaded(concrete({ looks: [{ material: 'broken', from: 11 }], rubble: { material: 'rubble' } }), material('brick', { id: 51, use: 'construction', damage: { rubble: { material: 'rubble', share: 0 } } }));
    const infos = voxelMaterialInfos(list);
    expect(infos.get(40)!.damage).toEqual({ cracks: VOXEL_DAMAGE_LIMITS.cracksDefault, looks: [{ material: 41, from: 11 }], hole: 0, edge: 'ragged', inside: 41, rubble: { material: 43, share: VOXEL_DAMAGE_LIMITS.rubbleShareDefault } });
    // Rubble alone: its kit's stages show, and it leaves what it says.
    expect(infos.get(51)!.damage).toEqual({ cracks: 0, looks: [], hole: 0, edge: 'square', inside: 0, rubble: { material: 43, share: 0 } });
    expect(infos.get(41)!.damage).toBeNull();
    const table = worldPieceTable([], 0, voxelDamageLooks(list));
    expect([brokenLookOf(table, 40), brokenLookOf(table, 51)]).toEqual([41, 0]);
    expect(damageLookOf(table, valueOf({ material: 40, role: VOXEL_ROLE.wall, shape: 4, wetness: 0 }))).toBe(41);
  });

  it("ends in a break by its edge alone, cut by its kit's stages, and shows itself inside where it names nothing", () => {
    const list = loaded(concrete({ edge: 'rebar' }), material('brick', { id: 51, use: 'construction', damage: { edge: 'ragged', inside: 'stone' } }), material('timber', { id: 52, use: 'construction', damage: { edge: 'square', inside: 'stone' } }), material('tin', { id: 53, use: 'construction', damage: { edge: 'sheet' } }));
    const infos = voxelMaterialInfos(list);
    expect([40, 51, 52, 53].map((id) => [infos.get(id)!.damage!.edge, infos.get(id)!.damage!.inside])).toEqual([['rebar', 40], ['ragged', 45], ['square', 0], ['sheet', 53]]);
    expect(voxelDamageLooks(list)).toEqual([{ material: 40, looks: [], edge: 'rebar' }, { material: 51, looks: [], edge: 'ragged' }, { material: 53, looks: [], edge: 'sheet' }]);
  });

  it('says what each material a cut wall is drawn in shows inside: the wall and its looks, the first wall that names a look deciding', () => {
    const looks = (...of: string[]) => of.map((m, k) => ({ material: m, from: 11 - 5 * k }));
    const list = loaded(concrete({ looks: looks('broken', 'bars'), inside: 'stone' }), material('brick', { id: 51, use: 'construction', damage: { looks: looks('broken') } }), material('timber', { id: 52, use: 'construction', damage: { looks: looks('bars'), edge: 'square' } }));
    // The list goes by name: the brick comes before the concrete, and the timber's square edge has no inside to show.
    expect([...voxelBreakInsides(voxelDamageInfos(list))].sort(([a], [b]) => a - b)).toEqual([[40, 45], [41, 41], [42, 45], [51, 41]]);
  });
});
