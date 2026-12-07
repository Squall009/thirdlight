/**
 * The descriptor of the `fogBody` component (beside its format in
 * `fog-body.ts`): the box's size, the gas, its density and the fade. The
 * Inspector shows the editor's own section for it (a picker of the
 * project's gas materials) in place of these plain fields.
 *
 * Pure data.
 */
import { GAS_DENSITY_FULL, MATERIAL_ID_MAX } from '@thirdlight/voxel';
import { ID, int, num, obj, str, vec3 } from './descriptor-builders';
import type { ComponentDescriptor } from './descriptor-types';
import { FOG_BODY_FADE_DEFAULT_M, FOG_BODY_PATCH_METRES_DEFAULT, FOG_BODY_PATCH_METRES_MAX, FOG_BODY_PATCH_METRES_MIN } from './fog-body';

export const fogBody: ComponentDescriptor = {
  name: 'fogBody',
  label: 'Fog body',
  tooltip: 'A bank of fog as a box standing on the object: the editor writes its gas into the open cells inside the box, thinning toward its sides and top. Dig or build inside the box and the fog follows in the same undo step; it is never contained, so it never leaks.',
  category: 'Rendering',
  value: obj('fogBody', 'Fog body', 'Its box, its gas, its density and the fade; the box stands on the object’s position (its bottom centre).', [
    str('world', 'World', 'The voxel world it fills (a voxelWorld object of this scene names it).', { ...ID, required: true, readOnly: true }),
    vec3('size', 'Size', 'The box’s width, height and depth in metres, axis-aligned on the world’s grid; it stands on the object’s position.', { required: true, min: 0, minExclusive: true, step: 0.5, unit: 'm', labels: ['w', 'h', 'd'] }),
    int('material', 'Gas', `The gas's voxel material (its id, 1-${MATERIAL_ID_MAX}).`, { min: 1, max: MATERIAL_ID_MAX, required: true }),
    int('density', 'Density', `The density inside the box, 1-${GAS_DENSITY_FULL} (${GAS_DENSITY_FULL}: the material's full density).`, { min: 1, max: GAS_DENSITY_FULL, required: true }),
    num('fade', 'Fade', 'Metres over which the fog thins to none toward the box’s sides and top (0: a hard box). The bottom is not faded: fog lies on the ground.', { unit: 'm', min: 0, step: 0.5, default: FOG_BODY_FADE_DEFAULT_M }),
    num('patchiness', 'Patchiness', 'How far the fog thins in its patches: 0 an even fill, 1 patches that clear to nothing between them.', { min: 0, max: 1, step: 0.05, default: 0 }),
    num('patchMetres', 'Patch size', 'The size of a patch in metres (read while patchiness is above 0).', { unit: 'm', min: FOG_BODY_PATCH_METRES_MIN, max: FOG_BODY_PATCH_METRES_MAX, step: 1, default: FOG_BODY_PATCH_METRES_DEFAULT }),
  ]),
  add: { kind: 'tool', tool: 'The world editor’s Fill rail → Fog body (a drag on the ground lays the box), or createEntity / setComponent with the whole value' },
  handles: [],
  excludes: [],
  prefab: false,
  rules: [
    'A root object in the scene holding its world’s voxelWorld object; its position is the box’s bottom centre.',
    'The backend writes its gas voxels when it is made, changed, moved or deleted, and again after a ground edit or a structure written inside its box (ground, then buildings, then water, then fog); exports ship the voxels, never the definition.',
  ],
};
