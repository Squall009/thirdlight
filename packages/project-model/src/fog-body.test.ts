/**
 * The `fogBody` component through the whole scene validator: every field
 * kept by the canonical form, rebuilt field by field (the fade given its
 * default), unknown fields and bad values refused by their pointer, the
 * object kept at the scene's root or under a structure, out of prefabs and
 * scripts, and the bodies read back with where they stand (a structure's
 * child through the structure's frame).
 */
import { describe, expect, it } from 'vitest';
import { PREFAB_EXCLUDED_COMPONENTS } from './content-prefabs';
import { DESCRIPTORS } from './descriptors';
import { canonicalFogBody, FOG_BODY_FADE_DEFAULT_M, FOG_BODY_PATCH_METRES_DEFAULT, FOG_BODY_PATCH_METRES_MAX, FOG_BODY_PATCH_METRES_MIN, sceneFogBodies, type FogBodyComponent } from './fog-body';
import { validateSceneV4 } from './scene-v3';

const T = { position: [4, 6, -2], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const CAMERA = { id: 'cam-main', components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, virtualCamera: { rig: 'fixed' } } };
const WORLD = { id: 'world-000001', components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, voxelWorld: { world: 'town' } } };
const scene = (entities: unknown[]) => ({ schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities: [CAMERA, WORLD, ...entities] });
const FULL: FogBodyComponent = { world: 'town', size: [240, 6, 30], material: 41, density: 9, fade: 2.5 };
const bank = (c: unknown, extra: Record<string, unknown> = {}) => ({ id: 'fog-000001', components: { transform: T, fogBody: c }, ...extra });

function errorsOf(entities: unknown[]): Array<{ code: string; path: string }> {
  const r = validateSceneV4(scene(entities));
  return r.ok ? [] : (r.errors as unknown as Array<{ code: string; path: string }>);
}

describe('fogBody', () => {
  it('keeps every field through the scene validator, in canonical order; the fade defaults to 1 m and 0 stays a hard box', () => {
    const r = validateSceneV4(scene([bank(Object.fromEntries(Object.entries(FULL).reverse()))]));
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    const kept = (r.normalized.entities[2]!.components as { fogBody?: unknown }).fogBody;
    expect(kept).toEqual(FULL);
    expect(Object.keys(kept as object)).toEqual(['world', 'size', 'material', 'density', 'fade']);
    const { fade: _f, ...noFade } = FULL;
    const d = validateSceneV4(scene([bank(noFade)]));
    if (!d.ok) throw new Error(JSON.stringify(d.errors));
    expect((d.normalized.entities[2]!.components as { fogBody: FogBodyComponent }).fogBody.fade).toBe(FOG_BODY_FADE_DEFAULT_M);
    const hard = validateSceneV4(scene([bank({ ...FULL, fade: 0 })]));
    if (!hard.ok) throw new Error(JSON.stringify(hard.errors));
    expect((hard.normalized.entities[2]!.components as { fogBody: FogBodyComponent }).fogBody.fade).toBe(0);
  });

  it('rebuilds the record field by field: nothing it does not name passes the canonical form', () => {
    const odd = { ...FULL, size: [1, 2, 3, 4], extra: true } as unknown as FogBodyComponent;
    const c = canonicalFogBody(odd);
    expect(Object.keys(c)).toEqual(['world', 'size', 'material', 'density', 'fade']);
    expect(c.size).toEqual([1, 2, 3]);
  });

  it('refuses unknown fields and bad values by their pointer, and a body under a parent', () => {
    const at = (c: unknown) => errorsOf([bank(c)]).map((e) => e.path);
    const p = '/entities/2/components/fogBody';
    expect(at({ ...FULL, world: 'Bad World' })).toContain(`${p}/world`);
    expect(at({ ...FULL, size: [10, 0, 10] })).toContain(`${p}/size`);
    expect(at({ ...FULL, size: [10, 10] })).toContain(`${p}/size`);
    expect(at({ ...FULL, size: [10, Number.NaN, 10] })).toContain(`${p}/size`);
    expect(at({ ...FULL, material: 0 })).toContain(`${p}/material`);
    expect(at({ ...FULL, density: 0 })).toContain(`${p}/density`);
    expect(at({ ...FULL, density: 16 })).toContain(`${p}/density`);
    expect(at({ ...FULL, density: 2.5 })).toContain(`${p}/density`);
    expect(at({ ...FULL, fade: -1 })).toContain(`${p}/fade`);
    // Anything G8 does not name is refused: a rotation, a reach, a colour.
    for (const k of ['rotation', 'reach', 'color', 'level']) expect(at({ ...FULL, [k]: 1 })).toContain(`${p}/${k}`);
    for (const k of ['world', 'size', 'material', 'density'] as const) {
      const { [k]: _gone, ...without } = FULL;
      expect(errorsOf([bank(without)]).find((e) => e.path === `${p}/${k}`)?.code).toBe('field_missing');
    }
    const parented = errorsOf([{ id: 'group-000001', components: { transform: T } }, bank(FULL, { parentId: 'group-000001' })]);
    expect(parented.map((e) => e.path)).toContain('/entities/3/parentId');
  });

  it('keeps its patchiness and patch size, after the fade, and leaves them out when absent; refuses them out of range', () => {
    const patched = { ...FULL, patchiness: 0.6, patchMetres: 12 };
    const r = validateSceneV4(scene([bank(Object.fromEntries(Object.entries(patched).reverse()))]));
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    const kept = (r.normalized.entities[2]!.components as { fogBody?: unknown }).fogBody;
    expect(kept).toEqual(patched);
    expect(Object.keys(kept as object)).toEqual(['world', 'size', 'material', 'density', 'fade', 'patchiness', 'patchMetres']);
    // Absent stays absent (a body without them is unchanged byte for byte); a 0 is kept.
    expect(Object.keys(canonicalFogBody(FULL))).toEqual(['world', 'size', 'material', 'density', 'fade']);
    expect(canonicalFogBody({ ...FULL, patchiness: 0 })).toEqual({ ...FULL, patchiness: 0 });
    expect(sceneFogBodies([scene([bank(patched)])])[0]!.body).toEqual(patched);
    expect(FOG_BODY_PATCH_METRES_DEFAULT).toBe(8);
    const at = (c: unknown) => errorsOf([bank(c)]).find((e) => e.path.startsWith('/entities/2/components/fogBody/patch'));
    const p = '/entities/2/components/fogBody';
    for (const v of [-0.01, 1.01, '0.5', Number.NaN]) expect(at({ ...FULL, patchiness: v })).toMatchObject({ code: 'field_value', path: `${p}/patchiness` });
    for (const v of [FOG_BODY_PATCH_METRES_MIN - 0.01, FOG_BODY_PATCH_METRES_MAX + 1, null]) expect(at({ ...FULL, patchMetres: v })).toMatchObject({ code: 'field_value', path: `${p}/patchMetres` });
    for (const v of [0, 1]) expect(at({ ...FULL, patchiness: v })).toBeUndefined();
    for (const v of [FOG_BODY_PATCH_METRES_MIN, FOG_BODY_PATCH_METRES_MAX]) expect(at({ ...FULL, patchMetres: v })).toBeUndefined();
  });

  it('stays out of prefabs and scripts (authoring data)', () => {
    expect(PREFAB_EXCLUDED_COMPONENTS).toContain('fogBody');
    const c = DESCRIPTORS.components.find((x) => x.name === 'fogBody')!;
    expect(c.value.type === 'object' && c.value.fields.some((f) => 'scriptReadable' in f)).toBe(false);
    expect(c.value.type === 'object' && c.value.fields.map((f) => f.key)).toEqual(['world', 'size', 'material', 'density', 'fade', 'patchiness', 'patchMetres']);
  });

  it('reads the bodies of the scenes with where they stand, a scene given twice once', () => {
    const sc = scene([bank(FULL), { id: 'mist-000001', components: { fogBody: { world: 'town', size: [2, 2, 2], material: 42, density: 3 } } }, { id: 'odd-000001', components: { fogBody: { world: 'town', size: [2, 0, 2], material: 42, density: 3 } } }]);
    const bodies = sceneFogBodies([sc, sc]);
    expect(bodies.map((b) => [b.entityId, b.at, b.body.fade])).toEqual([
      ['fog-000001', [4, 6, -2], 2.5],
      ['mist-000001', null, FOG_BODY_FADE_DEFAULT_M],
    ]);
  });

  it('reads a structure\'s child body at its place turned and moved by the structure; under a folder, its own place', () => {
    const yaw = Math.PI / 2;
    const house = { id: 'house-000001', components: { transform: { position: [10, 2, 0], rotation: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], scale: [1, 1, 1] }, voxelStructure: { world: 'town', grid: 3 } } };
    const folder = { id: 'folder-000001', components: { folder: {} } };
    const local = { position: [1, 0.5, 2], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
    const sc = scene([house, folder, { id: 'fog-000002', parentId: 'house-000001', components: { transform: local, fogBody: FULL } }, { id: 'fog-000003', parentId: 'folder-000001', components: { transform: local, fogBody: FULL } }]);
    const [child, filed] = sceneFogBodies([sc]);
    // A quarter turn about up takes the frame's +x to the world's -z and its +z to the world's +x.
    expect(child!.at![0]).toBeCloseTo(12, 12);
    expect(child!.at![1]).toBeCloseTo(2.5, 12);
    expect(child!.at![2]).toBeCloseTo(-1, 12);
    expect(child!.structure).toBe('house-000001');
    expect(child!.grid).toBe(3);
    expect(filed!.at).toEqual([1, 0.5, 2]);
    expect(filed!.structure).toBeNull();
    expect(filed!.grid).toBeNull();
  });

  it('a folder under a structure is refused, so a body in a folder is never in a structure\'s frame; its parent is read past its folders, as the validation reads it', () => {
    const t = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
    const def = { footprint: [{ id: 'main', points: [[0, 0], [16, 0], [16, 12], [0, 12]] }], storeys: 1, storeyHeight: 6, foundationDepth: 2, roof: { shape: 'gable', overhang: 1, axis: 'x' }, materials: { wall: 10, floor: 14, roof: 13, foundation: 6, stair: 14 }, openings: [], stairs: [], generator: 1 };
    const house = { id: 'house-000001', components: { transform: t, voxelStructure: { world: 'town', grid: 3, ...def } } };
    const inHouse = { id: 'folder-000002', parentId: 'house-000001', components: { folder: {} } };
    const body = { id: 'fog-000004', parentId: 'folder-000002', components: { transform: t, fogBody: FULL } };
    const r = validateSceneV4(scene([house, inHouse, body]));
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r.ok ? null : r.errors)).toContain('folder_parent');
    // Read anyway (the writers read scenes as stored), the body's parent past its folder is the house: its frame and grid.
    const [read] = sceneFogBodies([scene([house, inHouse, body])]);
    expect([read!.structure, read!.grid]).toEqual(['house-000001', 3]);
    // Nested folders at the root: a root body.
    const outer = { id: 'folder-000003', components: { folder: {} } };
    const inner = { id: 'folder-000004', parentId: 'folder-000003', components: { folder: {} } };
    const filed = { ...body, parentId: 'folder-000004' };
    expect(validateSceneV4(scene([outer, inner, filed])).ok).toBe(true);
    expect(sceneFogBodies([scene([outer, inner, filed])]).map((b) => [b.structure, b.grid])).toEqual([[null, null]]);
  });
});
