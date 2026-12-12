/**
 * The Dressing card's edits: what each control sends, checked as the
 * backend reads it (the dressing through the project model's validator and
 * canonical form, the material's voxel part through its own).
 */
import type { DressingDef, MaterialDef } from '@thirdlight/project-model';
import { FOLIAGE_NEAR_METRES } from '@thirdlight/runtime';
import { canonicalDressing, validateDressing } from '@thirdlight/project-model/dressing';
import { validateMaterialVoxel } from '@thirdlight/project-model/voxel-materials';
import { DRESSING_CONDITIONS } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';

import { areaWith, CONDITION_RANGE_ROWS, conditionCount, newAreaBox, withCastShadow, withPiece, dressingUsers, materialWithDressing, newDressing, noiseWith, NOISE_SCALE_START, rangeWith, scaleWith, setWith, withCondition, withName, withSpecies, withSpeciesAdded, withSpeciesMoved, withSpeciesRemoved, speciesLevelLines, withSpeciesLod, screenSizesFromText } from './dressing-edits';

/** The dressing as `setDressing` stores it; fails on anything the validator refuses. */
function stored(d: DressingDef | null): DressingDef {
  expect(d).not.toBeNull();
  const errors: { path: string; message: string }[] = [];
  validateDressing(d, '/dressing', errors as never);
  expect(errors).toEqual([]);
  return canonicalDressing(d!);
}

const MEADOW = withSpeciesAdded(withSpeciesAdded(withSpeciesAdded(newDressing('meadow', 'Meadow'), 'grass'), 'flower'), 'reed');

describe('the dressing card: the dressing', () => {
  it('starts empty, takes a name, and adds a species as one cover plant a square metre with no condition', () => {
    expect(stored(newDressing('meadow', 'Meadow'))).toEqual({ dressingFormat: 1, dressingId: 'meadow', name: 'Meadow', species: [] });
    expect(stored(withName(MEADOW, 'Wild meadow')).name).toBe('Wild meadow');
    expect(stored(MEADOW).species).toEqual([
      { model: 'grass', class: 'cover', density: 1 },
      { model: 'flower', class: 'cover', density: 1 },
      { model: 'reed', class: 'cover', density: 1 },
    ]);
  });

  it('removes and reorders species, leaving the others as they were', () => {
    expect(stored(withSpeciesRemoved(MEADOW, 1)).species.map((s) => s.model)).toEqual(['grass', 'reed']);
    expect(stored(withSpeciesMoved(MEADOW, 2, 0)).species.map((s) => s.model)).toEqual(['reed', 'grass', 'flower']);
    expect(stored(withSpeciesMoved(MEADOW, 0, 1)).species.map((s) => s.model)).toEqual(['flower', 'grass', 'reed']);
    // No such move: nothing is sent.
    expect(withSpeciesMoved(MEADOW, 0, -1)).toBeNull();
    expect(withSpeciesMoved(MEADOW, 2, 3)).toBeNull();
    expect(withSpeciesMoved(MEADOW, 1, 1)).toBeNull();
    // A move carries the entry's own fields with it.
    const dense = withSpecies(MEADOW, 2, { density: 6, seed: 4 });
    expect(stored(withSpeciesMoved(dense, 2, 0)).species[0]).toEqual({ model: 'reed', class: 'cover', density: 6, seed: 4 });
  });

  it('patches one species: each placement field set, and an emptied field back to the format\'s default', () => {
    let d = withSpecies(MEADOW, 1, { model: 'daisy', class: 'large', density: 0.5, spacing: 12, scale: [0.8, 1.4], yaw: 90, align: 0.5, seed: 3 });
    expect(stored(d).species[1]).toEqual({ model: 'daisy', class: 'large', density: 0.5, spacing: 12, scale: [0.8, 1.4], yaw: 90, align: 0.5, seed: 3 });
    expect(stored(d).species[0]).toEqual({ model: 'grass', class: 'cover', density: 1 });
    // Back to cover: a spacing past the cover job's reach would be refused, so it is brought inside.
    d = withSpecies(d, 1, { class: 'cover' });
    expect(stored(d).species[1]!.spacing).toBe(8);
    d = withSpecies(d, 1, { spacing: undefined, scale: undefined, yaw: undefined, align: undefined, seed: undefined });
    expect(stored(d).species[1]).toEqual({ model: 'daisy', class: 'cover', density: 0.5 });
  });

  it('gives a scale range whose ends give way to each other', () => {
    expect(scaleWith(undefined, 0, 0.5)).toEqual([0.5, 1]);
    expect(scaleWith(undefined, 1, 2)).toEqual([1, 2]);
    expect(scaleWith(undefined, 0, 3)).toEqual([3, 3]);
    expect(scaleWith([0.8, 1.2], 1, 0.5)).toEqual([0.5, 0.5]);
    expect(scaleWith([0.8, 1.2], 0, undefined)).toEqual([1, 1.2]);
    expect(scaleWith([0.8, 1], 0, undefined)).toBeUndefined();
  });
});

describe('the dressing card: conditions', () => {
  it('sets each of the eleven and keeps them in the format\'s order whatever order they were set in', () => {
    let d = MEADOW;
    d = withCondition(d, 0, 'area', areaWith(undefined, 0, newAreaBox(0, 0, 0)));
    d = withCondition(d, 0, 'noise', noiseWith(undefined, { min: 0.6 }));
    d = withCondition(d, 0, 'construction', rangeWith(undefined, { min: 3 }));
    d = withCondition(d, 0, 'materialEdge', rangeWith(undefined, { max: 1.5, fade: 0.5 }));
    d = withCondition(d, 0, 'waterDepth', rangeWith(undefined, { max: 0 }));
    d = withCondition(d, 0, 'wetness', rangeWith(undefined, { min: 2 }));
    d = withCondition(d, 0, 'sky', true);
    d = withCondition(d, 0, 'height', rangeWith(undefined, { min: -10, max: 80 }));
    d = withCondition(d, 0, 'slope', rangeWith(undefined, { max: 35, fade: 10 }));
    d = withCondition(d, 0, 'role', setWith(undefined, 'terrain', true));
    d = withCondition(d, 0, 'material', setWith(setWith(undefined, 9, true), 3, true));
    const s = stored(d).species[0]!;
    expect(Object.keys(s.conditions!)).toEqual([...DRESSING_CONDITIONS]);
    expect(s.conditions).toEqual({
      material: [3, 9],
      role: ['terrain'],
      slope: { max: 35, fade: 10 },
      height: { min: -10, max: 80 },
      sky: true,
      wetness: { min: 2 },
      waterDepth: { max: 0 },
      materialEdge: { max: 1.5, fade: 0.5 },
      construction: { min: 3 },
      noise: { min: 0.6, scale: NOISE_SCALE_START },
      area: [newAreaBox(0, 0, 0)],
    });
    expect(conditionCount(d.species[0]!)).toBe(11);
    // The other species were not touched.
    expect(stored(d).species[1]).toEqual({ model: 'flower', class: 'cover', density: 1 });
  });

  it('takes a condition off when its fields are emptied, and the block with the last one', () => {
    let d = withCondition(MEADOW, 0, 'slope', rangeWith(undefined, { max: 35, fade: 10 }));
    d = withCondition(d, 0, 'sky', false);
    // An end emptied leaves the other; a fade alone bounds nothing.
    expect(rangeWith({ min: 1, max: 5, fade: 2 }, { min: undefined })).toEqual({ max: 5, fade: 2 });
    expect(rangeWith({ max: 5, fade: 2 }, { max: undefined })).toBeUndefined();
    expect(rangeWith({ max: 5, fade: 2 }, { fade: undefined })).toEqual({ max: 5 });
    d = withCondition(d, 0, 'slope', rangeWith(d.species[0]!.conditions!.slope, { max: undefined }));
    expect(stored(d).species[0]!.conditions).toEqual({ sky: false });
    d = withCondition(d, 0, 'sky', undefined);
    expect(stored(d).species[0]).toEqual({ model: 'grass', class: 'cover', density: 1 });
    expect(conditionCount(d.species[0]!)).toBe(0);
  });

  it('edits the noise: its range, scale and seed, gone with its last end', () => {
    const n = noiseWith(undefined, { min: 0.5 })!;
    expect(n).toEqual({ min: 0.5, scale: NOISE_SCALE_START });
    expect(noiseWith(n, { scale: 20 })).toEqual({ min: 0.5, scale: 20 });
    expect(noiseWith(noiseWith(n, { scale: 20 }), { seed: 7 })).toEqual({ min: 0.5, scale: 20, seed: 7 });
    expect(noiseWith({ min: 0.5, scale: 20, seed: 7 }, { max: 0.9, fade: 0.1 })).toEqual({ min: 0.5, max: 0.9, fade: 0.1, scale: 20, seed: 7 });
    expect(noiseWith({ min: 0.5, scale: 20, seed: 7 }, { seed: undefined })).toEqual({ min: 0.5, scale: 20 });
    expect(noiseWith({ min: 0.5, scale: 20 }, { min: undefined })).toBeUndefined();
    expect(stored(withCondition(MEADOW, 1, 'noise', noiseWith(undefined, { min: 0.5, fade: 0.1 }))).species[1]!.conditions).toEqual({ noise: { min: 0.5, fade: 0.1, scale: NOISE_SCALE_START } });
  });

  it('ticks a set\'s members in and out; none ticked is any', () => {
    expect(setWith(undefined, 'floor', true)).toEqual(['floor']);
    expect(setWith(['floor'], 'floor', true)).toEqual(['floor']);
    expect(setWith(['floor', 'roof'], 'floor', false)).toEqual(['roof']);
    expect(setWith(['roof'], 'roof', false)).toBeUndefined();
  });

  it('offers a row for each of the seven range conditions, every bound one the format takes', () => {
    expect(CONDITION_RANGE_ROWS.map((r) => r.name)).toEqual(DRESSING_CONDITIONS.filter((c) => c !== 'material' && c !== 'role' && c !== 'sky' && c !== 'area'));
    for (const row of CONDITION_RANGE_ROWS) {
      const range = { min: row.min, max: row.max };
      const value = row.name === 'noise' ? noiseWith(undefined, range) : range;
      stored(withCondition(MEADOW, 0, row.name, value as never));
    }
  });
});

describe('the dressing card: the material', () => {
  const voxelOk = (m: MaterialDef, instance: boolean): void => {
    const errors: unknown[] = [];
    validateMaterialVoxel(m.voxel, '/voxel', errors as never, instance);
    expect(errors).toEqual([]);
  };
  const GRASS: MaterialDef = { materialId: 'grass', name: 'Grass', shader: 'standard', params: {}, textures: {}, voxel: { id: 3, use: 'terrain', tileMetres: 2 } };
  const DRY: MaterialDef = { materialId: 'dry', name: 'Dry grass', shader: 'standard', params: {}, textures: {}, instanceOf: 'grass', voxel: { id: 4 } };
  const ROAD: MaterialDef = { materialId: 'road', name: 'Road', shader: 'standard', params: {}, textures: {}, voxel: { id: 5, use: 'terrain' } };

  it('names, changes and clears a material\'s dressing, keeping the rest of its voxel part', () => {
    const named = materialWithDressing(GRASS, 'meadow');
    expect(named.voxel).toEqual({ id: 3, use: 'terrain', tileMetres: 2, dressing: 'meadow' });
    voxelOk(named, false);
    expect(materialWithDressing(named, 'heath').voxel).toEqual({ id: 3, use: 'terrain', tileMetres: 2, dressing: 'heath' });
    const cleared = materialWithDressing(named, undefined);
    expect(cleared.voxel).toEqual({ id: 3, use: 'terrain', tileMetres: 2 });
    expect('dressing' in cleared.voxel!).toBe(false);
    // A material that is not a voxel material has no dressing to name.
    const mesh: MaterialDef = { materialId: 'm', name: 'M', shader: 'standard', params: {}, textures: {} };
    expect(materialWithDressing(mesh, 'meadow')).toBe(mesh);
  });

  it('gives a variant its own dressing (an override), and clearing it grows the parent\'s again', () => {
    const own = materialWithDressing(DRY, 'sparse');
    expect(own.voxel).toEqual({ id: 4, dressing: 'sparse' });
    expect(own.instanceOf).toBe('grass');
    voxelOk(own, true);
    expect(materialWithDressing(own, undefined).voxel).toEqual({ id: 4 });
  });

  it('lists who grows by a dressing: the materials naming it and the variants that take it from their parent', () => {
    const grass = materialWithDressing(GRASS, 'meadow');
    expect(dressingUsers([ROAD, DRY, grass], 'meadow')).toEqual([
      { materialId: 'grass', name: 'Grass', voxelId: 3, inherited: false },
      { materialId: 'dry', name: 'Dry grass', voxelId: 4, inherited: true },
    ]);
    // A variant naming its own no longer grows the parent's.
    const dry = materialWithDressing(DRY, 'sparse');
    expect(dressingUsers([ROAD, dry, grass], 'meadow').map((u) => u.materialId)).toEqual(['grass']);
    expect(dressingUsers([ROAD, dry, grass], 'sparse')).toEqual([{ materialId: 'dry', name: 'Dry grass', voxelId: 4, inherited: false }]);
    expect(dressingUsers([ROAD, dry, grass], 'heath')).toEqual([]);
  });
});

describe('the Dressing card: a piece and the area boxes', () => {
  const valid = (d: DressingDef): void => {
    const errors: unknown[] = [];
    validateDressing(d, '', errors as never);
    expect(errors).toEqual([]);
  };
  it('names a piece of the species\' model and takes it off again (the whole file), each a dressing the format takes', () => {
    const one = withPiece(MEADOW, 1, 'tuft');
    expect(one.species[1]).toEqual({ model: 'flower', piece: 'tuft', class: 'cover', density: 1 });
    valid(one);
    expect('piece' in withPiece(one, 1, undefined).species[1]!).toBe(false);
    // A new model starts with the whole file.
    expect('piece' in withSpecies(one, 1, { model: 'reed', piece: undefined }).species[1]!).toBe(false);
  });

  it('adds, edits and takes off area boxes, a corner moved past the other pushing it along, nothing left meaning anywhere', () => {
    const box = newAreaBox(100, 4, -20);
    expect(box).toEqual({ grow: 'outside', min: [92, -28, -28], max: [108, 36, -12] });
    const two = areaWith(areaWith(undefined, 0, box), 1, { ...box, grow: 'inside' })!;
    expect(two.map((b) => b.grow)).toEqual(['outside', 'inside']);
    const d = withCondition(MEADOW, 0, 'area', two);
    valid(d);
    expect(Object.keys(d.species[0]!.conditions!)).toEqual(['area']);
    // The least x typed past the greatest: the two swap, so min ≤ max holds.
    expect(areaWith(two, 0, { ...box, min: [120, -28, -28] })![0]).toEqual({ grow: 'outside', min: [108, -28, -28], max: [120, 36, -12] });
    expect(areaWith(areaWith(two, 0, null), 0, null)).toBeUndefined();
    expect(withCondition(d, 0, 'area', undefined).species[0]!.conditions).toBeUndefined();
    expect(canonicalDressing(d)).toEqual(d);
  });
});

describe('the Dressing card: how a species is drawn', () => {
  it('sets each drawing field of its class, an emptied field back to the path\'s default, each a dressing the format takes', () => {
    let d = withSpecies(MEADOW, 0, { sink: 0.05, bendAway: 0.5, coverDistance: 20 });
    expect(stored(d).species[0]).toEqual({ model: 'grass', class: 'cover', density: 1, sink: 0.05, coverDistance: 20, bendAway: 0.5 });
    d = withSpecies(d, 2, { class: 'large', blobShadow: 1.2, impostorSize: 0.02, sink: 0.3 });
    expect(stored(d).species[2]).toEqual({ model: 'reed', class: 'large', density: 1, sink: 0.3, blobShadow: 1.2, impostorSize: 0.02 });
    d = withSpecies(d, 0, { sink: undefined, bendAway: undefined, coverDistance: undefined });
    expect(stored(d).species[0]).toEqual({ model: 'grass', class: 'cover', density: 1 });
  });

  it('turns a large species\' shadow on near the camera (the foliage near ring) and off with its distance', () => {
    const large = withSpecies(MEADOW, 1, { class: 'large' });
    const on = withCastShadow(large, 1, true);
    expect(stored(on).species[1]).toEqual({ model: 'flower', class: 'large', density: 1, castShadow: true, shadowDistance: FOLIAGE_NEAR_METRES });
    // A distance already chosen is kept when it is turned on again.
    const custom = withCastShadow(withSpecies(on, 1, { shadowDistance: 25 }), 1, true);
    expect(stored(custom).species[1]!.shadowDistance).toBe(25);
    const off = withCastShadow(on, 1, false);
    expect(stored(off).species[1]).toEqual({ model: 'flower', class: 'large', density: 1 });
  });

  it('leaves the other class\'s drawing fields behind on a class change, so the format takes the species', () => {
    const large = withCastShadow(withSpecies(MEADOW, 1, { class: 'large', blobShadow: 1, impostorSize: 0.02, bendAway: 0.2, sink: 0.1 }), 1, true);
    const cover = withSpecies(large, 1, { class: 'cover' });
    // Its sink and bend are both classes': kept.
    expect(stored(cover).species[1]).toEqual({ model: 'flower', class: 'cover', density: 1, sink: 0.1, bendAway: 0.2 });
    const back = withSpecies(withSpecies(cover, 1, { coverDistance: 25, hang: '+z', float: true }), 1, { class: 'large' });
    expect(stored(back).species[1]).toEqual({ model: 'flower', class: 'large', density: 1, sink: 0.1, bendAway: 0.2 });
  });
});

describe('the Dressing card: a species\' model\'s levels', () => {
  it('lists triangles a level, where each takes over, and the last level against the advised count', () => {
    const tree = speciesLevelLines({ triangles: [718, 318, 120], distances: [8.04, 21.4] }, 'large')!;
    expect(tree.triangles).toBe('LOD0 718 · LOD1 318 · LOD2 120');
    expect(tree.switches).toBe('LOD1 from 8.0 m · LOD2 from 21 m');
    expect(tree.advice).toBe('The last level is 120 triangles, within the 300 advised for a large plant\'s last level, which most copies draw.');
    expect(speciesLevelLines({ triangles: [1740, 760], distances: [30] }, 'large')!.advice).toBe('The last level is 760 triangles, over the 300 advised for a large plant\'s last level, which most copies draw. Problems lists it (advice, not a limit).');
    // A cover plant's advised count is its own: the same 120 is over it.
    expect(speciesLevelLines({ triangles: [718, 318, 120], distances: [8.04, 21.4] }, 'cover')!.advice).toBe('The last level is 120 triangles, over the 12 advised for a cover plant\'s last level, which most copies draw. Problems lists it (advice, not a limit).');
    const one = speciesLevelLines({ triangles: [1288], distances: [] }, 'large')!;
    expect(one.switches).toBeNull();
    expect(one.advice).toBe('One level only (no _LOD<n> nodes): every copy draws all 1,288 triangles out to the reach. Problems lists it.');
    expect(speciesLevelLines({ triangles: [], distances: [] }, 'cover')).toBeNull();
  });
});

describe('a species\' own LOD switch points (the card\'s two rows)', () => {
  it('typed sizes and a cull size are the species\' lod as stored; clearing both is the model\'s again', () => {
    expect(screenSizesFromText('0.6, 0.35 0.18')).toEqual([0.6, 0.35, 0.18]);
    expect(screenSizesFromText('  ')).toEqual([]);
    expect(screenSizesFromText('0.6, big')).toBeNull();
    const sized = stored(withSpeciesLod(MEADOW, 1, { screenSizes: [0.6, 0.35, 0.18] }));
    expect(sized.species[1]!.lod).toEqual({ screenSizes: [0.6, 0.35, 0.18] });
    const culled = stored(withSpeciesLod(sized, 1, { cullSize: 0.01 }));
    expect(culled.species[1]!.lod).toEqual({ screenSizes: [0.6, 0.35, 0.18], cullSize: 0.01 });
    expect(culled.species[0]!.lod).toBeUndefined();
    const bare = stored(withSpeciesLod(withSpeciesLod(culled, 1, { screenSizes: [] }), 1, { cullSize: undefined }));
    expect('lod' in bare.species[1]!).toBe(false);
  });
});
