/**
 * The descriptor of the `spline` component (its own file, beside its
 * format). The registry (`descriptors.ts`) lists it with every other
 * component.
 *
 * Pure data.
 */
import { asset, bool, enm, int, json, list, num, obj, str, vec2, vec3, when, NAME } from './descriptor-builders';
import type { ComponentDescriptor } from './descriptor-types';
import { decalLayersField } from './decal-descriptor';
import { MATERIAL_ID_MAX, SPLINE_VOXEL_KINDS } from '@thirdlight/voxel';
import {
  SPLINE_FALLOFF_DEFAULT,
  SPLINE_FLOW_SPEED_MAX,
  SPLINE_LIMITS,
  SPLINE_MESH_KINDS,
  SPLINE_MESH_STEP_DEFAULT,
  SPLINE_RIVER_DEPTH_DEFAULT,
  SPLINE_SURFACE_OFFSET_DEFAULT,
  SPLINE_WATER_FLOW_DEFAULT,
  SPLINE_WATER_FOAM_DEFAULT,
  SPLINE_WIDTH_DEFAULT,
} from './spline';

const L = SPLINE_LIMITS;
const D = L.distanceMax;

// A new spline is a 40 m run along x: long enough to see what it makes, short enough to place by hand.
const POINTS_NEW = [{ at: [0, 0, 0] }, { at: [20, 0, 0] }, { at: [40, 0, 0] }];

export const spline: ComponentDescriptor = {
  name: 'spline',
  label: 'Spline',
  tooltip: 'A curve through points, each with its own width and roll: roads, paths and rivers written as voxels, meshes and models along it, and a path scripts read (ctx.splines).',
  category: 'Rendering',
  value: obj('spline', 'Spline', "A curve through points, as offsets from the object's position (its rotation and scale are not applied).", [
    list('points', 'Points', `${L.minPoints}-${L.maxPoints} points the curve passes through, in order.`, obj('*', 'Point', 'One point of the curve.', [
      vec3('at', 'At', 'Metres from the object.', { required: true, min: -L.coordinate, max: L.coordinate, step: 0.1, unit: 'm' }),
      vec3('tangent', 'Tangent', 'Direction and pull here (empty: smooth).', { min: -L.coordinate, max: L.coordinate, step: 0.1, unit: 'm' }),
      num('width', 'Width', 'Metres across here (empty: the spline\'s width).', { min: 0, max: L.widthMax, step: 0.1, unit: 'm' }),
      num('roll', 'Roll', 'Degrees the cross-section turns here, right side up.', { min: -L.rollMax, max: L.rollMax, step: 1, unit: 'deg' }),
    ]), { required: true, minItems: L.minPoints, maxItems: L.maxPoints, handle: 'spline', default: POINTS_NEW }),
    bool('closed', 'Closed', 'The curve runs back from the last point to the first (3 points or more).', { default: false, omitDefault: true }),
    num('width', 'Width', 'Metres across where a point names none.', { min: 0, max: L.widthMax, step: 0.1, unit: 'm', default: SPLINE_WIDTH_DEFAULT }),
    obj('mesh', 'Mesh', 'A mesh along it with levels of detail: a profile swept along, or a river\'s water. It wears Materials slot "spline" (or "*").', [
      enm('kind', 'Kind', 'A swept profile, or water with flow and foam.', SPLINE_MESH_KINDS, { default: 'surface', labels: { surface: 'Surface', water: 'Water' } }),
      list('profile', 'Profile', `The cross-section, left to right: ${L.profilePoints} points at most (empty: flat).`, vec2('*', 'Point', 'Across in half widths (-1 to 1), up in metres.', { min: -D, max: D, step: 0.05, labels: ['across', 'up'] }), { minItems: 2, maxItems: L.profilePoints }),
      num('offset', 'Offset', `Metres above the points (empty: ${SPLINE_SURFACE_OFFSET_DEFAULT} for a surface, 0 for water).`, { min: -D, max: D, step: 0.01, unit: 'm' }),
      num('tiling', 'Tiling', 'Metres along one texture repeat covers (empty: the width).', { min: 0.01, max: D, step: 0.5, unit: 'm' }),
      num('step', 'Step', 'Metres between cross-sections.', { min: 0.05, max: 100, step: 0.05, unit: 'm', default: SPLINE_MESH_STEP_DEFAULT }),
      bool('collision', 'Collision', 'Colliders from the mesh (empty: a surface yes, water no).'),
      bool('castShadow', 'Casts shadows', 'Blocks the directional light.', { default: true }),
      bool('receiveShadow', 'Receives shadows', 'Shows the shadows falling on it.', { default: true }),
      num('flow', 'Flow', 'Water: its speed along the curve.', { min: 0, max: 100, step: 0.1, unit: 'm/s', default: SPLINE_WATER_FLOW_DEFAULT, when: when('kind', 'water') }),
      num('foam', 'Foam', 'Water: metres the foam reaches in from the banks.', { min: 0, max: L.widthMax, step: 0.1, unit: 'm', default: SPLINE_WATER_FOAM_DEFAULT, when: when('kind', 'water') }),
    ]),
    list('pieces', 'Pieces', `Models repeated along it (fences, posts, walls), at most ${L.pieces} kinds.`, obj('*', 'Piece', 'A model repeated along the curve.', [
      obj('asset', 'Asset', 'The model repeated.', [
        asset('assetId', 'Model', 'The model file.', ['model'], { required: true }),
        str('piece', 'Piece', 'A named piece of the file (empty: all of it).', NAME),
      ], { required: true }),
      num('spacing', 'Spacing', 'Metres between pieces along the curve.', { required: true, min: 0.05, max: D, step: 0.1, unit: 'm', default: 2 }),
      num('start', 'Start', 'Metres to the first piece.', { min: 0, max: L.coordinate, step: 0.1, unit: 'm', default: 0 }),
      vec2('offset', 'Offset', '[across, up] metres from the curve.', { min: -D, max: D, step: 0.05, unit: 'm', labels: ['across', 'up'] }),
      num('yaw', 'Turn', 'Degrees each piece turns about up.', { min: -360, max: 360, step: 1, unit: 'deg', default: 0 }),
      bool('upright', 'Upright', 'Upright (off: they lean with slope and roll).', { default: true }),
      bool('collide', 'Collides', 'Pieces carry their model\'s _COL colliders.', { default: true }),
      bool('castShadow', 'Casts shadows', 'Blocks the directional light.', { default: true }),
    ]), { maxItems: L.pieces }),
    obj('voxels', 'Voxels', "Voxels it writes into its scene's voxel world: a road or path (surface, bed, shoulders, air above) or a river (liquid down its depth over its bed). The ground it replaced comes back when it moves or goes; one undo step with the edit. Exports ship the voxels and this section's kind and material, never the rest.", [
      enm('kind', 'Kind', 'A road or a path at the curve\'s height, or a river whose surface is the curve.', SPLINE_VOXEL_KINDS, { required: true, default: 'road', labels: { road: 'Road', path: 'Path', river: 'River' } }),
      int('material', 'Material', `The surface's voxel material, or a river's liquid (its id, 1-${MATERIAL_ID_MAX}).`, { required: true, min: 1, max: MATERIAL_ID_MAX, default: 1 }),
      obj('bed', 'Bed', 'What lies under a road (its depth), or a river\'s bed material and its depth.', [
        int('material', 'Material', `The bed's voxel material (1-${MATERIAL_ID_MAX}).`, { required: true, min: 1, max: MATERIAL_ID_MAX, default: 1 }),
        num('depth', 'Depth', `Metres: under a road's surface; a river's depth (empty bed: ${SPLINE_RIVER_DEPTH_DEFAULT} m).`, { required: true, min: 0, minExclusive: true, max: D, step: 0.5, unit: 'm', default: 1 }),
      ]),
      obj('shoulder', 'Shoulders', 'How the sides meet the ground: cut down or filled up to a slope.', [
        num('width', 'Width', 'Metres past the edge the ground is shaped.', { required: true, min: 0, minExclusive: true, max: D, step: 0.5, unit: 'm', default: 2 }),
        num('slope', 'Slope', 'Metres up or down a metre across (1: 45°).', { required: true, min: 0, minExclusive: true, max: 100, step: 0.1, default: 1 }),
      ]),
      num('clear', 'Clear', 'Metres of air cleared above it (a road through a hill).', { min: 0, max: D, step: 0.5, unit: 'm' }),
    ]),
    obj('flow', 'Flow guide', "The fluid along it flows its way (first point to last) at its speed, blending out past its width over the falloff: a river's current, or a guide drawn over a lake. Shipped in exports.", [
      num('speed', 'Speed', 'Metres a second along the curve.', { min: 0, max: SPLINE_FLOW_SPEED_MAX, step: 0.1, unit: 'm/s', default: SPLINE_WATER_FLOW_DEFAULT }),
      num('width', 'Width', 'Metres across (empty: the spline\'s width).', { min: 0, minExclusive: true, max: L.widthMax, step: 0.5, unit: 'm' }),
      num('falloff', 'Falloff', 'Metres past the half width over which the flow blends out.', { min: 0, max: D, step: 0.5, unit: 'm', default: SPLINE_FALLOFF_DEFAULT }),
    ]),
    decalLayersField(false),
    str('data', 'Made', 'SHA-256 of the mesh and pieces made from it (written by the host).', { format: 'sha256', minLength: 64, maxLength: 64, readOnly: true }),
  ]),
  add: { kind: 'menu', value: { points: POINTS_NEW } },
  create: [
    { label: 'Spline', menu: 'Level', value: { points: POINTS_NEW } },
    // A two-lane road: its surface mesh.
    { label: 'Road', menu: 'Level', value: { points: POINTS_NEW, width: 8, mesh: { tiling: 8 } } },
    // A river: water 0.3 m below its points.
    { label: 'River', menu: 'Level', value: { points: POINTS_NEW, width: 10, mesh: { kind: 'water', offset: -0.3 } } },
  ],
  handles: [{ kind: 'spline', label: 'Spline', bind: { points: 'points' }, space: 'local', loop: when('closed', true) }],
  icon: 'spline',
  // A water mesh is a river; any other mesh is a road (the menu's two presets).
  iconVariants: [
    { icon: 'river', label: 'River', when: [{ path: 'mesh.kind', in: ['water'] }] },
    { icon: 'road', label: 'Road', when: [{ path: 'mesh' }] },
  ],
  iconCount: { path: 'points', one: 'point', many: 'points' },
  excludes: [],
  prefab: true,
};
