/**
 * The voxel surfaces' texture arrays from material records: one slot list a
 * map, a layer per distinct set, each id's wall / floor / ceiling layer
 * (floor and ceiling falling back to the wall), neutral constants for a map
 * a set leaves out, at least two layers, the array limit, and the encodings
 * the assembly gets (the slot lists' keys, as Play, the export and the
 * views name the arrays).
 */
import { describe, expect, it } from 'vitest';
import { MAX_TEXTURE_LAYERS } from './content-limits';
import { FLAT_NORMAL_TEXEL, TEXTURE_ABSENT_VALUES } from './material-graph-kinds';
import { fillLayerId, textureSlotSetKey } from './texture-slots';
import type { MaterialVoxel } from './voxel-materials';
import { VOXEL_NO_LAYER, VOXEL_ORM_ABSENT, voxelMaterialFaces, voxelSurfaceTextures } from './voxel-surface-textures';

const mat = (voxel: MaterialVoxel, shader = 'standard'): { shader: string; voxel: MaterialVoxel } => ({ shader, voxel });

describe('the voxel surface texture arrays', () => {
  it('give each id its wall, floor and ceiling layer, sharing a layer between equal sets, and fill a map a set leaves out with its neutral constant', () => {
    const t = voxelSurfaceTextures([
      // Out of id order: layers are numbered by ascending id all the same.
      mat({ id: 12, use: 'construction', surfaces: { wall: { albedo: 'plaster-a', normal: 'plaster-n', orm: 'plaster-o' }, floor: { albedo: 'timber-a', normal: 'timber-n' } } }),
      mat({ id: 3, use: 'terrain', surfaces: { wall: { albedo: 'grass-a', orm: 'grass-o' } } }),
      // The same textures as 12's floor: the same layer.
      mat({ id: 11, use: 'construction', surfaces: { wall: { albedo: 'timber-a', normal: 'timber-n' } } }),
      // No texture set, an albedo-less set, a decal: no layers.
      mat({ id: 2, use: 'terrain' }),
      mat({ id: 5, use: 'construction', surfaces: { wall: { normal: 'x-n' } } }),
      mat({ id: 6, use: 'construction', surfaces: { wall: { albedo: 'decal-a' } } }, 'decal'),
      // A second record with id 3 is not drawn (the first decides).
      mat({ id: 3, use: 'terrain', surfaces: { wall: { albedo: 'other-a' } } }),
    ])!;
    expect([...t.layers]).toEqual([
      [3, [0, 0, 0]],
      [11, [1, 1, 1]],
      [12, [2, 1, 2]],
    ]);
    const flat = fillLayerId(FLAT_NORMAL_TEXEL);
    const orm = fillLayerId(VOXEL_ORM_ABSENT);
    // The albedo array is a height array (its A the height, a brightness height where a texture has none); the
    // normal and ORM arrays carry no height.
    expect(t.sets.albedo).toEqual({ layers: ['grass-a', 'timber-a', 'plaster-a'], mode: 'color', height: true });
    expect(t.sets.normal).toEqual({ layers: [flat, 'timber-n', 'plaster-n'], mode: 'normal' });
    expect(t.sets.orm).toEqual({ layers: ['grass-o', orm, 'plaster-o'], mode: 'data' });
    expect(t.dropped).toEqual([]);
    // The keys the arrays go by (the same layers and encoding are one assembled array everywhere).
    expect(textureSlotSetKey(t.sets.albedo)).toBe('color+height:grass-a,timber-a,plaster-a');
    expect(textureSlotSetKey(t.sets.normal!)).toBe(`normal:${flat},timber-n,plaster-n`);
  });

  it('are none without a set with an albedo; one set makes two layers (an array), and a map no set names has no array', () => {
    expect(voxelSurfaceTextures([])).toBeNull();
    expect(voxelSurfaceTextures([mat({ id: 4, use: 'terrain' }), { shader: 'standard' }])).toBeNull();
    const one = voxelSurfaceTextures([mat({ id: 4, use: 'terrain', surfaces: { wall: { albedo: 'sand-a' } } })])!;
    expect(one.sets.albedo.layers).toEqual(['sand-a', 'sand-a']);
    expect(one.sets.normal).toBeUndefined();
    expect(one.sets.orm).toBeUndefined();
    expect(one.layers.get(4)).toEqual([0, 0, 0]);
    // A ceiling of its own, the floor falling back to the wall.
    const c = voxelSurfaceTextures([mat({ id: 9, use: 'construction', surfaces: { wall: { albedo: 'w' }, ceiling: { albedo: 'c' } } })])!;
    expect(c.layers.get(9)).toEqual([0, 0, 1]);
    // Only a floor set: the wall and ceiling have none.
    const f = voxelSurfaceTextures([mat({ id: 9, use: 'construction', surfaces: { floor: { albedo: 'f' } } })])!;
    expect(f.layers.get(9)).toEqual([VOXEL_NO_LAYER, 0, VOXEL_NO_LAYER]);
  });

  it("fill a set without an ORM map with the graphs' absent ORM at A = 1 (the glow mask: glows whole), leaving the graphs' own absent ORM as it was", () => {
    // The voxel ORM's A is the glow mask: a set without an ORM map glows whole, as an ORM image without alpha does.
    expect(VOXEL_ORM_ABSENT).toEqual([1, 0.8, 0, 1]);
    expect(fillLayerId(VOXEL_ORM_ABSENT)).toBe('#ffcc00ff');
    // The layered surfaces', decals' and graphs' absent ORM keeps its A of 0, byte for byte.
    expect(TEXTURE_ABSENT_VALUES.orm).toEqual([1, 0.8, 0, 0]);
    expect(fillLayerId(TEXTURE_ABSENT_VALUES.orm)).toBe('#ffcc0000');
    const t = voxelSurfaceTextures([mat({ id: 1, use: 'terrain', surfaces: { wall: { albedo: 'a', orm: 'o' } } }), mat({ id: 2, use: 'terrain', surfaces: { wall: { albedo: 'b' } } })])!;
    expect(t.sets.orm).toEqual({ layers: ['o', '#ffcc00ff'], mode: 'data' });
  });

  it('stop at the array limit: a set past it has no layer and its id is listed', () => {
    const many = Array.from({ length: MAX_TEXTURE_LAYERS + 2 }, (_, i) => mat({ id: i + 1, use: 'terrain', surfaces: { wall: { albedo: `t${i}` } } }));
    const t = voxelSurfaceTextures(many)!;
    expect(t.sets.albedo.layers).toHaveLength(MAX_TEXTURE_LAYERS);
    expect(t.layers.get(MAX_TEXTURE_LAYERS)).toEqual([MAX_TEXTURE_LAYERS - 1, MAX_TEXTURE_LAYERS - 1, MAX_TEXTURE_LAYERS - 1]);
    expect(t.layers.has(MAX_TEXTURE_LAYERS + 1)).toBe(false);
    expect(t.dropped).toEqual([MAX_TEXTURE_LAYERS + 1, MAX_TEXTURE_LAYERS + 2]);
  });
});

describe("a voxel material's texture sets by side", () => {
  const set = (albedo: string) => ({ wall: { albedo } });
  const named = (materialId: string, voxel: MaterialVoxel) => ({ materialId, ...mat(voxel) });
  const broken = named('broken', { id: 2, use: 'construction', surfaces: set('broken-a') });
  const stone = named('stone', { id: 3, use: 'construction', surfaces: { ...set('stone-a'), floor: { albedo: 'stone-f' } } });

  it("bring what a break shows with the looks a cut wall wears, never with the whole wall", () => {
    const wall = named('wall', { id: 1, use: 'construction', surfaces: set('wall-a'), damage: { looks: [{ material: 'broken', from: 11 }], inside: 'stone' } });
    const faces = voxelMaterialFaces([wall, broken, stone]);
    const albedos = (id: number): (string | undefined)[] => faces.get(id)!.map((s) => s?.albedo);
    expect(albedos(1)).toEqual(['wall-a', 'wall-a', 'wall-a']);
    expect(albedos(2)).toEqual(['broken-a', 'broken-a', 'broken-a', 'stone-a']);
    expect(albedos(3)).toEqual(['stone-a', 'stone-f', 'stone-a']);
  });

  it('bring it with the wall where it wears no look, and nothing where the edge is square or it shows itself', () => {
    const bare = (damage: MaterialVoxel['damage']) => voxelMaterialFaces([named('wall', { id: 1, use: 'construction', surfaces: set('wall-a'), damage }), broken, stone]).get(1)!.length;
    expect([bare({ edge: 'ragged', inside: 'stone' }), bare({ edge: 'ragged' }), bare({ edge: 'square', inside: 'stone' }), bare(undefined)]).toEqual([4, 3, 3, 3]);
    // A wall that draws no texture of its own still asks for its inside's.
    expect(voxelMaterialFaces([named('wall', { id: 1, use: 'construction', damage: { edge: 'ragged', inside: 'stone' } }), stone]).get(1)!.map((s) => s?.albedo)).toEqual([undefined, undefined, undefined, 'stone-a']);
  });
});
