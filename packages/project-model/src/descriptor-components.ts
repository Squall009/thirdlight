/**
 * The component descriptors: every component an object may carry, its fields,
 * handles, rules and create-menu entries, and the object's own fields.
 */

import { DEFAULT_PROBE_SPACING, PROBE_SPACING_MAX, PROBE_SPACING_MIN } from './probe-grids';
import { INSTANCE_DENSITY_END_DEFAULT, INSTANCE_DENSITY_MIN_NEW, INSTANCE_DENSITY_SIZE_MIN, INSTANCE_DENSITY_START_DEFAULT, LOD_SCREEN_SIZES_MAX } from './model-lod';
import { LOOK_AT_LIMITS, MAX_ANIMATOR_PARAMETERS } from './animator';
import { BLOCK_DEFAULTS, BLOCK_TUNING_LIMITS, HITBOX_SHAPES, GRAVITY_SCALE, NET_ID_MAX, NET_TRANSFORM_DEFAULTS, NET_TRANSFORM_LIMITS, MOVER_EASINGS, MOVER_MODES, PATROL_MODES, PRIMITIVE_DEFAULTS, PRIMITIVE_LIMITS, SWITCH_MODES, SWITCH_DEFAULT_ACTION, FACE_MOVEMENT_MODES, MAX_TRANSITION_FADE, MAX_TRANSITION_UNLOADS, TRIGGER_HEIGHT, TRIGGER_MODES, TRIGGER_RADIUS, TRIGGER_SHAPES } from './blocks';
import {
  CAPSULE_LIMITS,
  CHARACTER_3D_LIMITS,
  CHARACTER_MOVE_FRAMES,
  CONTROLLER_PROFILES,
  COLLIDER_3D_LIMITS,
  CONTROLLER_ACTION_DEFAULTS,
  CONTROLLER_MOVEMENT_LIMITS,
  CONTROLLER_STANCE_LIMITS,
  CONTROLLER_SWIM_LIMITS,
  DEFAULT_CONTROLLER_SWIM,
  DEFAULT_CONTROLLER_MOVEMENT,
  CONTROLLER_TUNING_LIMITS,
  DEFAULT_CHARACTER_3D,
  DEFAULT_CONTROLLER_CAPSULE,
  DEFAULT_CONTROLLER_STANCE,
  DEFAULT_CONTROLLER_TUNING,
  MAX_COLLIDER_EXTENT,
  MAX_POLYGON_VERTICES,
} from './components';
import { EFFECT_LIMITS } from './effects';
import { decalLayersField } from './decal-descriptor';
import { instancePaintField } from './vertex-paint-descriptor';
import { controllerParkourFields } from './descriptor-climb';
import { MAX_MATERIAL_PARAMETERS, MAX_MATERIAL_SLOTS } from './materials';
import { COLLIDER_CAMERA_MODES, COLLIDER_SIGHT_MODES } from './collider-fields';
import { DEFAULT_COLLIDER_DEPTH, MAX_COLLIDER_DEPTH } from './shape-2d-3d';
import { SOCKET_ATTACH_CONFLICTS, SOCKET_ATTACH_LIMITS } from './sockets';
import { heldInViewExcludes } from './view-attach-descriptor';
import { walkerExcludes } from './walker-descriptor';
import { MODEL_SKELETON_MODES } from './parts';
import { MODE_BLENDS, MODE_DEFAULTS, MODE_LIMITS, MODE_PHYSICS, MODE_UNGROUPED } from './modes';
import { CAMERA_BLENDS, CAMERA_EXPOSURE_METERING, CAMERA_OCCLUSION_MODES, CAMERA_PATH_LIMITS, CAMERA_RAIL_MODES, CAMERA_REGION_DEFAULTS, CAMERA_REGION_LIMITS, FIRST_PERSON_PITCH_DEFAULTS as FPD, VIRTUAL_CAMERA_DEFAULTS as VCD, VIRTUAL_CAMERA_LIMITS as VCL, VIRTUAL_CAMERA_RIGS } from './cameras';
import { CONTROLLER_PUSH_LIMITS, DEFAULT_CONTROLLER_PUSH } from './controller-push';
import { MAX_PLAYERS } from './players';
import { MAX_LEN } from './validate';
import { LOCAL_LIGHT_MODES } from './local-lights';
import { SCATTER_LIMITS } from './scatter';
import { SPRING_WIND_MAX } from './springs';

/** How the local-light modes read in the Inspector. */
const LOCAL_LIGHT_LABELS = { pixel: 'Per pixel', none: 'None' } as const;
import { DIRECTIONAL_SHADOW_DEFAULTS, DIRECTIONAL_SHADOW_LIMITS, GLOW_MODE_DEFAULT, LIGHT_MODES, MAX_ABS_V3, MAX_EMISSIVE_INTENSITY, MAX_INTENSITY, MAX_LOCAL_INTENSITY, SURFACE_DEFAULTS } from './scene-v3';
import { AREA_LIGHT_DEFAULTS, AREA_LIGHT_SHAPES, AREA_LIGHT_SIZE_MAX } from './area-lights';
import { LIGHT_TYPES, MAX_INSTANCES } from './types-v3';
import { type ComponentDescriptor, type FieldDescriptor, type ObjectFieldDescriptor } from './descriptor-types';
import { asset, bool, color, enm, entity, ID, int, json, lightLayerMask, list, map, NAME, num, obj, ref, scene, seeThroughField, signal, str, vec2, vec3, when } from './descriptor-builders';

// ---- components ------------------------------------------------------------------

/** The model's length bound and its v3 number bound. */
const POSITION_LIMIT = MAX_LEN;
const V3_LIMIT = MAX_ABS_V3;

const PHYSICS_RULES = ['A collider takes any rotation and the scale its shape can (a sphere, capsule or cylinder a uniform one); the player controller stays at unit scale and upright; the player controller and a mover are root objects; a collider on a child follows its parent.'];
const MARKER_RULES = ['A zone or player spawn is a root object at unit scale with no rotation.'];
/** Why something that moves by itself and a collider do not go together, on an object without a character body. */
const TAKES_NONE = (what: string): string => `${what} takes no collider along: give it a hitbox, or a Character body first`;

export const transform: ComponentDescriptor = {
  name: 'transform',
  label: 'Transform',
  tooltip: 'Where the object is, how it is turned and how big it is (relative to its parent).',
  category: 'Object',
  value: obj('transform', 'Transform', 'Position, rotation and scale relative to the parent.', [
    vec3('position', 'Position', 'Offset from the parent (metres).', { min: -POSITION_LIMIT, max: POSITION_LIMIT, step: 0.1, unit: 'm', default: [0, 0, 0] }),
    { type: 'quat', key: 'rotation', label: 'Rotation', tooltip: 'Orientation as a unit quaternion [x, y, z, w] (the Inspector shows degrees).', default: [0, 0, 0, 1] },
    vec3('scale', 'Scale', 'Size multiplier per axis (above 0).', { min: 0, minExclusive: true, max: POSITION_LIMIT, step: 0.1, unit: '×', default: [1, 1, 1] }),
  ]),
  add: { kind: 'never', reason: 'every object has a transform (a folder has none)' },
  handles: [],
  excludes: [],
  prefab: true,
};

export const model: ComponentDescriptor = {
  name: 'model',
  label: 'Model',
  tooltip: 'Shows an imported 3D model (a whole file or one named piece of it).',
  category: 'Rendering',
  value: obj('model', 'Model', 'The model asset and, for a multi-piece file, the piece.', [
    obj('asset', 'Asset', 'The model asset.', [asset('assetId', 'Model', 'The imported model file.', ['model'], { required: true })], { required: true }),
    str('piece', 'Piece', 'One named piece of a multi-piece file (absent: the whole file).', NAME),
    // True by default — solid geometry blocks the light and shows the shadows falling on it in any genre.
    bool('castShadow', 'Casts shadows', 'Blocks the directional light: casts a realtime shadow (off for decals, glows, backdrops).', { default: true, omitDefault: true }),
    bool('stampNoCollide', 'Stamped cells do not collide', "On: a stamped object's cells still stop light, block the walk graph, colour the far field and keep cover off, but bodies do not collide with them: give the object its own collider (a deck, stairs, a railing), which is what bodies walk on. Off, the default: its cells collide as whole 0.5 m cells.", { default: false, omitDefault: true }),
    bool('receiveShadow', 'Receives shadows', 'Shows the realtime shadows falling on it.', { default: true, omitDefault: true }),
    lightLayerMask('lightLayers', 'Light layers', 'The light layers it is in: only lights whose light mask shares one of them light it, and it casts shadows only for lights whose shadow caster mask shares one.', 1),
    enm('localLights', 'Local lights', 'Point, spot and effect lights per pixel or none (—: as its material says, else per pixel).', LOCAL_LIGHT_MODES, { labels: LOCAL_LIGHT_LABELS }),
    decalLayersField(true),
    bool('occluder', 'Occluder', 'Hides what is behind it from the view for occlusion culling. Off for what should never hide anything (it is drawn after the occluders are tested).', { default: true, omitDefault: true }),
    seeThroughField(),
    json('scatter', 'Ground cover', 'Cover rules ({cover: true, …}, the scatter rule format) on its faces that look up, made near the camera (the Ground cover panel).', { readOnly: true, shape: 'ScatterRule[]' }),
    bool('affectsLighting', 'Affects lighting', "Blocks light in a voxel world: its shape is stamped into the world's lighting occupancy (never its voxels). On for large static props (boulders, trees); off for small ones, which only receive light.", { default: false, omitDefault: true }),
    bool('stamp', 'Stamped', "Off: a Static object never stamps its model's cells into a voxel world's prop overlay (on, the default: a Static object whose model has a stamp does).", { default: true, omitDefault: true }),
    obj('lod', 'Levels of detail', "This object's own switch points in place of its model's (absent: the model's Levels of detail): a piece that shares a file with larger pieces switches at its own sizes.", [
      list('screenSizes', 'Switch sizes', `Below each screen size (the share of the view's height the piece covers) the next level takes over; decreasing, each in (0, 1], 1-${LOD_SCREEN_SIZES_MAX}.`, num('*', 'Size', 'A screen size.', { min: 0, minExclusive: true, max: 1, step: 0.001 }), { minItems: 1, maxItems: LOD_SCREEN_SIZES_MAX }),
      num('cullSize', 'Cull size', 'Below this screen size the object is not drawn (absent: always drawn; less than 1).', { min: 0, minExclusive: true, max: 1, maxExclusive: true, step: 0.001 }),
    ]),
    enm('skeleton', 'Skeleton', 'Retired: every model draws all its skinned meshes from one skeleton. Kept on an object that has it, read by nothing.', MODEL_SKELETON_MODES, { labels: { shared: 'Shared' }, retired: true }),
    obj('springs', 'Swinging parts', "How much the model's spring joints swing here, when its file has any (a character's hair, cloak, skirt; a curtain, a banner): 0 is off, 1 is as the file says.", [
      num('hair', 'Hair', 'How much hair swings (0: only as the clips move it).', { min: 0, max: 1, step: 0.05, default: 1 }),
      num('cloth', 'Cloth', 'How much cloaks, skirts and curtains swing (0: only as the clips move them).', { min: 0, max: 1, step: 0.05, default: 1 }),
      num('body', 'Body', 'How much soft tissue moves, where the file has it (0: not at all).', { min: 0, max: 1, step: 0.05, default: 1 }),
      num('wind', 'Wind', "How much of the scene's wind and wind zones reaches them (1: as it blows; 0: only their own movement).", { min: 0, max: SPRING_WIND_MAX, step: 0.1, default: 1 }),
    ]),
  ]),
  add: { kind: 'pick', value: { asset: {} }, pick: ['asset/assetId'] },
  handles: [],
  icon: 'model',
  excludes: [
    { component: 'box', reason: 'an object shows a model, a box or a sprite' },
    { component: 'sprite', reason: 'an object shows a model, a box or a sprite' },
    { component: 'instances', reason: 'an instance set places its own model many times' },
  ],
  prefab: true,
};

export const box: ComponentDescriptor = {
  name: 'box',
  label: 'Box',
  tooltip: 'A simple coloured box (blocking out a level, placeholders).',
  category: 'Rendering',
  value: obj('box', 'Box', 'A box mesh.', [
    vec3('size', 'Size', 'Width, height and depth in metres.', { min: 0, minExclusive: true, max: POSITION_LIMIT, step: 0.1, unit: 'm', default: [1, 1, 1], handle: 'box3', labels: ['w', 'h', 'd'] }),
    obj('material', 'Material', 'The box colour (a project material overrides it).', [color('color', 'Colour', 'The box colour.', { default: '#b0b0b0' })], { default: { color: '#b0b0b0' } }),
    // True by default — solid geometry blocks the light and shows the shadows falling on it in any genre.
    bool('castShadow', 'Casts shadows', 'Blocks the directional light: casts a realtime shadow (off for decals, glows, backdrops).', { default: true, omitDefault: true }),
    bool('receiveShadow', 'Receives shadows', 'Shows the realtime shadows falling on it.', { default: true, omitDefault: true }),
    lightLayerMask('lightLayers', 'Light layers', 'The light layers it is in: only lights whose light mask shares one of them light it, and it casts shadows only for lights whose shadow caster mask shares one.', 1),
    enm('localLights', 'Local lights', 'Point, spot and effect lights per pixel or none (—: as its material says, else per pixel).', LOCAL_LIGHT_MODES, { labels: LOCAL_LIGHT_LABELS }),
    decalLayersField(false),
    bool('occluder', 'Occluder', 'Hides what is behind it from the view for occlusion culling. Off for what should never hide anything (it is drawn after the occluders are tested).', { default: true, omitDefault: true }),
    seeThroughField(),
  ]),
  add: { kind: 'menu', value: { size: [1, 1, 1], material: { color: '#b0b0b0' } } },
  handles: [{ kind: 'box3', label: 'Size', bind: { size: 'size' }, space: 'local', follows: 'transform' }],
  icon: 'box',
  excludes: [
    { component: 'model', reason: 'an object shows a model, a box or a sprite' },
    { component: 'sprite', reason: 'an object shows a model, a box or a sprite' },
    { component: 'instances', reason: 'an instance set places its own model many times' },
  ],
  prefab: true,
};

export const behavior: ComponentDescriptor = {
  name: 'behavior',
  label: 'Script',
  tooltip: 'Runs a published behavior (script) on this object with per-object property values.',
  category: 'Scripting',
  value: obj('behavior', 'Script', 'The behavior and this object\'s property values.', [
    ref('behaviorId', 'Behavior', 'The published behavior.', 'behavior', { required: true }),
    map('values', 'Properties', 'Values for the behavior\'s declared properties (absent: the declared default).', 'Property', json('*', 'Value', 'A value of the declared property type.', { typedBy: 'behaviorDeclaration' }), { required: true, keyFormat: 'identifier', default: {} }),
  ]),
  add: { kind: 'pick', value: { values: {} }, pick: ['behaviorId'] },
  handles: [],
  excludes: [],
  prefab: true,
};

export const prefab: ComponentDescriptor = {
  name: 'prefab',
  label: 'Prefab link',
  tooltip: 'Which prefab this object is a copy of: a linked copy (its parts made from the prefab and its overrides), or one part of a placed copy.',
  category: 'Organisation',
  value: obj('prefab', 'Prefab link', 'Written when a prefab is placed.', [
    ref('prefabId', 'Prefab', 'The prefab this object came from.', 'prefab', { required: true, readOnly: true }),
    str('localId', 'Prefab entity', 'The prefab entity this object is a copy of (absent on a linked copy, which is the whole prefab).', { ...ID, readOnly: true }),
    json('overrides', 'Overrides', "A linked copy's differences from its prefab, each on one part (by its local-id path): a changed, added or removed field or component, or a removed part.", { shape: 'PrefabOverride[]', readOnly: true }),
    json('partIds', 'Part ids', "A linked copy's parts that keep the ids they had as plain objects (by local-id path; a copy made by the schema 8 upgrade). Absent: each part's id is derived from the copy's id and its path.", { shape: 'Record<string, string>', readOnly: true }),
  ]),
  add: { kind: 'tool', tool: 'instantiatePrefab' },
  handles: [],
  icon: 'prefab',
  excludes: [],
  prefab: false,
};

/**
 * The fields of one primitive collider shape (by its type) and where it sits
 * in its object's frame; a collider's shape and every shape of a compound
 * use them.
 */
function colliderPrimitiveFields(): FieldDescriptor[] {
  const primitives = ['box', 'polygon', 'sphere', 'capsule', 'convex', 'mesh'] as const;
  return [
    num('hx', 'Half width', 'Half the box width.', { required: true, when: when('type', 'box'), min: 0, minExclusive: true, max: POSITION_LIMIT, step: 0.05, unit: 'm', default: 0.5, handle: 'box2' }),
    num('hy', 'Half height', 'Half the box height.', { required: true, when: when('type', 'box'), min: 0, minExclusive: true, max: POSITION_LIMIT, step: 0.05, unit: 'm', default: 0.5, handle: 'box2' }),
    // The depth. Absent: a flat box, as deep as the collider's depth (a side-view piece).
    num('hz', 'Half depth', 'Half the box depth along Z (absent: a flat box, the collider\'s depth deep).', { when: when('type', 'box'), min: 0, minExclusive: true, max: POSITION_LIMIT, step: 0.05, unit: 'm', handle: 'box2' }),
    list('vertices', 'Vertices', `3–${MAX_POLYGON_VERTICES} corners [x, y], counter-clockwise, convex.`, vec2('*', 'Vertex', 'A corner [x, y] from the object origin.', { min: -POSITION_LIMIT, max: POSITION_LIMIT, step: 0.05, unit: 'm' }), {
      required: true,
      when: when('type', 'polygon'),
      minItems: 3,
      maxItems: MAX_POLYGON_VERTICES,
      handle: 'polygon',
    }),
    // The 3D shapes. A capsule stands along the object's Y, its height the controller's convention (end caps included).
    num('radius', 'Radius', 'The sphere\'s radius.', { required: true, when: when('type', 'sphere'), min: 0, minExclusive: true, max: MAX_COLLIDER_EXTENT, step: 0.05, unit: 'm', default: 0.5, handle: 'radius' }),
    num('radius', 'Radius', 'The capsule\'s radius.', { required: true, when: when('type', 'capsule'), min: 0, minExclusive: true, max: MAX_COLLIDER_EXTENT, step: 0.05, unit: 'm', default: 0.5, handle: 'capsule' }),
    num('height', 'Height', 'The capsule\'s total height along the object\'s Y (end caps included; at least twice the radius).', { required: true, when: when('type', 'capsule'), min: 0, minExclusive: true, max: 2 * MAX_COLLIDER_EXTENT, step: 0.05, unit: 'm', default: 2, handle: 'capsule' }),
    num('radius', 'Radius', 'The cylinder\'s radius.', { required: true, when: when('type', 'cylinder'), min: 0, minExclusive: true, max: MAX_COLLIDER_EXTENT, step: 0.05, unit: 'm', default: 0.5 }),
    num('height', 'Height', 'The cylinder\'s full height along the object\'s Y.', { required: true, when: when('type', 'cylinder'), min: 0, minExclusive: true, max: 2 * MAX_COLLIDER_EXTENT, step: 0.05, unit: 'm', default: 1 }),
    // Generated from a model (its _COL node, else its geometry) and stored as data; shown read-only.
    list('points', 'Hull points', `4–${COLLIDER_3D_LIMITS.convexPoints} points [x, y, z] whose convex hull is the shape (made from a model).`, vec3('*', 'Point', 'A point [x, y, z] from the object origin.', { min: -MAX_COLLIDER_EXTENT, max: MAX_COLLIDER_EXTENT, unit: 'm' }), {
      required: true,
      when: when('type', 'convex'),
      minItems: 4,
      maxItems: COLLIDER_3D_LIMITS.convexPoints,
      readOnly: true,
    }),
    list('vertices', 'Mesh vertices', `3–${COLLIDER_3D_LIMITS.meshVertices} vertices [x, y, z] (made from a model).`, vec3('*', 'Vertex', 'A vertex [x, y, z] from the object origin.', { min: -MAX_COLLIDER_EXTENT, max: MAX_COLLIDER_EXTENT, unit: 'm' }), {
      required: true,
      when: when('type', 'mesh'),
      minItems: 3,
      maxItems: COLLIDER_3D_LIMITS.meshVertices,
      readOnly: true,
    }),
    list('triangles', 'Mesh triangles', `1–${COLLIDER_3D_LIMITS.meshTriangles} triangles [a, b, c] (vertex indices; made from a model).`, vec3('*', 'Triangle', 'Three different vertex indices [a, b, c].'), {
      required: true,
      when: when('type', 'mesh'),
      minItems: 1,
      maxItems: COLLIDER_3D_LIMITS.meshTriangles,
      readOnly: true,
    }),
    // Where the shape sits in the object's frame (absent: centred, unrotated).
    vec3('center', 'Center', 'The shape\'s centre from the object origin (metres).', { when: when('type', ...primitives), min: -MAX_COLLIDER_EXTENT, max: MAX_COLLIDER_EXTENT, step: 0.05, unit: 'm' }),
    { type: 'quat', key: 'rotation', label: 'Rotation', tooltip: 'The shape\'s rotation in the object\'s frame (a unit quaternion; the Inspector shows degrees).', when: when('type', ...primitives) },
  ];
}

export const collider: ComponentDescriptor = {
  name: 'collider',
  label: 'Collider',
  tooltip: 'A solid shape the player stands on and bumps into (a box, a sphere, a capsule, a cylinder, a convex hull, a triangle mesh, or a 2D box or polygon given its depth), placed anywhere in the object\'s frame; several shapes as a compound, or the convex parts of its model\'s _COL node.',
  category: 'Physics',
  value: obj('collider', 'Collider', 'The collision shape.', [
    obj('shape', 'Shape', 'A box (half extents), a sphere, a capsule, a cylinder, a convex hull or a triangle mesh; a compound of several; or the model\'s _COL parts.', [
      enm('type', 'Shape', 'Box, polygon (a prism the collider\'s depth deep), sphere, capsule, cylinder, convex hull or mesh; a compound of shapes; or the convex parts of the model\'s _COL node (read when the game is built).', ['box', 'polygon', 'sphere', 'capsule', 'cylinder', 'convex', 'mesh', 'compound', 'model'], { required: true, default: 'box' }),
      ...colliderPrimitiveFields(),
      list('shapes', 'Shapes', 'The compound\'s shapes (one body), each with its own centre and rotation.', obj('*', 'Shape', 'One shape of the compound.', [
        enm('type', 'Shape', 'Box, polygon (a prism), sphere, capsule, cylinder, convex hull or mesh.', ['box', 'polygon', 'sphere', 'capsule', 'cylinder', 'convex', 'mesh'], { required: true, default: 'box' }),
        ...colliderPrimitiveFields(),
      ]), { required: true, when: when('type', 'compound'), minItems: 1 }),
    ], { required: true, rules: ['A polygon is convex, counter-clockwise, has no repeated corner, an area of at least 1e-6 m² and stays within 64 m of the origin.', 'A mesh is static level geometry (not on a mover).', 'A box without hz and a polygon (a prism) are the collider\'s depth deep.', 'A model shape needs a model on the same object; a build makes one convex hull of each mesh part of its _COL node.'] }),
    bool('oneWay', 'One-way', 'The player can jump up through it and land on top (a platform): it holds only from the side its +Y faces.', { default: false, omitDefault: true }),
    num('depth', 'Depth', 'How deep a box without hz or a polygon is on the 3D backend (absent: 1 m).', { min: 0, minExclusive: true, max: MAX_COLLIDER_DEPTH, step: 0.1, unit: 'm', default: DEFAULT_COLLIDER_DEPTH, omitDefault: true }),
    // Absent = the implicit "default" layer (every collider is in one layer; none has to be named).
    list('layers', 'Collision layers', `The collision layers it is in (3D; absent: "default"). Script queries filter by layer; name layers in the project's collision layers.`, str('*', 'Layer', 'A collision layer: "default" or one the project names.', { format: 'identifier', minLength: 1, maxLength: 32 }), { minItems: 1, maxItems: 16, unique: true }),
    enm('camera', 'Follow camera', 'What a follow camera does when this comes between it and its target: stops in front of it, or looks past it and stays where it is. Absent: it looks past people, animals and loose objects (a physics body) and stops at everything else.', COLLIDER_CAMERA_MODES, { labels: { stop: 'Stops in front', pass: 'Looks past' } }),
    enm('sight', 'Eyes', 'Whether those who notice others (Senses) see through it: a pane of glass, a fence, a net. Absent: it hides who is behind it.', COLLIDER_SIGHT_MODES, { labels: { stop: 'Stop at it', pass: 'See through it' } }),
    num('muffle', 'Muffles sound', 'Share of sound lost behind it (0 fence, 1 silent; absent: by size or 0.5).', { min: 0, max: 1, step: 0.05 }),
    num('echo', 'Echo', 'Echo (0 soft, 1 bright; absent: 0.4).', { min: 0, max: 1, step: 0.05 }),
  ]),
  add: { kind: 'menu', value: { shape: { type: 'box', hx: 0.5, hy: 0.5 } } },
  // A 3 × 0.2 × 2 m shelf (a platform to land on, thin enough to jump up through), free or on a plane.
  create: [{ label: 'One-way platform', menu: 'Gameplay', box: { size: [3, 0.2, 2], color: '#8fb573' }, value: { shape: { type: 'box', hx: 1.5, hy: 0.1, hz: 1 }, oneWay: true } }],
  presets: [
    // A 1 m box, a 0.5 m sphere, a 2 m capsule, a 1 m cylinder, a 1 m cube's hull and a 1 m floor quad as starting shapes;
    // a flat box and a polygon are outlines in the object's XY, their collider's depth deep (side-view level pieces).
    { label: 'Flat box (depth)', value: { shape: { type: 'box', hx: 0.5, hy: 0.5 } } },
    { label: 'Polygon (prism)', value: { shape: { type: 'polygon', vertices: [[-0.5, -0.5], [0.5, -0.5], [0, 0.5]] } } },
    { label: 'Box', value: { shape: { type: 'box', hx: 0.5, hy: 0.5, hz: 0.5 } } },
    { label: 'Sphere', value: { shape: { type: 'sphere', radius: 0.5 } } },
    { label: 'Capsule', value: { shape: { type: 'capsule', radius: 0.5, height: 2 } } },
    { label: 'Cylinder', value: { shape: { type: 'cylinder', radius: 0.5, height: 1 } } },
    { label: 'Convex hull', value: { shape: { type: 'convex', points: [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5], [-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]] } } },
    { label: 'Mesh', value: { shape: { type: 'mesh', vertices: [[-0.5, 0, -0.5], [0.5, 0, -0.5], [0.5, 0, 0.5], [-0.5, 0, 0.5]], triangles: [[0, 2, 1], [0, 3, 2]] } } },
    // The model's own _COL parts, read when the game is built (an object with a model).
    { label: "Model's _COL parts", value: { shape: { type: 'model' } }, requires: ['model'] },
  ],
  handles: [
    { kind: 'box2', label: 'Box size', bind: { halfX: 'shape/hx', halfY: 'shape/hy', halfZ: 'shape/hz' }, space: 'local', when: when('shape/type', 'box'), follows: 'rotationZ' },
    { kind: 'polygon', label: 'Polygon', bind: { vertices: 'shape/vertices' }, space: 'local', when: when('shape/type', 'polygon'), follows: 'rotationZ' },
    // The 3D shapes turn and scale with the object (a 3D collider takes its whole transform).
    { kind: 'radius', label: 'Sphere radius', bind: { radius: 'shape/radius' }, space: 'local', when: when('shape/type', 'sphere'), follows: 'transform' },
    { kind: 'capsule', label: 'Capsule', bind: { radius: 'shape/radius', height: 'shape/height' }, space: 'local', when: when('shape/type', 'capsule'), follows: 'transform' },
  ],
  excludes: [
    { component: 'socketAttach', reason: 'a socket poses the object every step; a physics body is posed by physics' },
    heldInViewExcludes('collider'),
    { component: 'controller', reason: 'the player controller has its own capsule' },
    { component: 'playerSpawn', reason: 'a player spawn is a marker' },
    { component: 'instances', reason: 'an instance set is scenery without its own body' },
    { component: 'patrol', reason: TAKES_NONE('a patroller'), unless: 'characterBody' },
    { component: 'gravity', reason: TAKES_NONE('a gravity body'), unless: 'characterBody' },
  ],
  prefab: true,
  rules: PHYSICS_RULES,
};

const CT = DEFAULT_CONTROLLER_TUNING;
const TL = CONTROLLER_TUNING_LIMITS;
const C3 = DEFAULT_CHARACTER_3D;
const C3L = CHARACTER_3D_LIMITS;
const CML = CONTROLLER_MOVEMENT_LIMITS;
const CSL = CONTROLLER_SWIM_LIMITS;
const CSD = DEFAULT_CONTROLLER_SWIM;
const CMD = DEFAULT_CONTROLLER_MOVEMENT;
const CTL = CONTROLLER_STANCE_LIMITS;
const CTD = DEFAULT_CONTROLLER_STANCE;
const BD = BLOCK_DEFAULTS;
const BL = BLOCK_TUNING_LIMITS;

export const controller: ComponentDescriptor = {
  name: 'controller',
  label: 'Player controller',
  tooltip: 'Makes this object the player: it runs, jumps and collides with a capsule.',
  category: 'Physics',
  value: obj('controller', 'Player controller', 'The player character.', [
    obj('capsule', 'Capsule', `The collision capsule every system uses: physics, spawns, triggers, collectibles and hitboxes (absent: ${DEFAULT_CONTROLLER_CAPSULE.radius} m radius, ${DEFAULT_CONTROLLER_CAPSULE.height} m tall — an adult human).`, [
      num('radius', 'Radius', 'Half the capsule width.', { required: true, min: CAPSULE_LIMITS.minRadius, max: CAPSULE_LIMITS.maxRadius, step: 0.01, unit: 'm', default: DEFAULT_CONTROLLER_CAPSULE.radius, handle: 'capsule' }),
      num('height', 'Height', 'Total height, both end caps included (at least twice the radius).', { required: true, min: CAPSULE_LIMITS.minHeight, max: CAPSULE_LIMITS.maxHeight, step: 0.01, unit: 'm', default: DEFAULT_CONTROLLER_CAPSULE.height, handle: 'capsule' }),
      // [x, y] or [x, y, z] — z places the capsule in depth.
      vec3('offset', 'Offset', 'The capsule centre from the object origin (z absent: 0).', { min: -CAPSULE_LIMITS.maxOffset, max: CAPSULE_LIMITS.maxOffset, step: 0.01, unit: 'm', default: [...DEFAULT_CONTROLLER_CAPSULE.offset], handle: 'capsule', optionalLast: true }),
    ], { group: 'Collision', rules: ['height ≥ 2 × radius'] }),
    // The movement tuning (absent: the engine defaults, the values every project played with before).
    num('acceleration', 'Acceleration', 'How fast it speeds up toward the run speed (40: a 4 m/s run in 0.1 s).', { group: 'Movement', ...TL.acceleration, step: 1, unit: 'm/s²', default: CT.acceleration }),
    num('deceleration', 'Deceleration', 'How fast it slows down when the input eases or stops.', { group: 'Movement', ...TL.deceleration, step: 1, unit: 'm/s²', default: CT.deceleration }),
    num('coyoteTime', 'Coyote time', 'A jump still starts this long after walking off an edge.', { group: 'Jump', ...TL.coyoteTime, step: 0.01, unit: 's', default: CT.coyoteTime }),
    num('jumpBuffer', 'Jump buffer', 'A jump pressed this long before landing still happens on landing.', { group: 'Jump', ...TL.jumpBuffer, step: 0.01, unit: 's', default: CT.jumpBuffer }),
    num('jumpRelease', 'Jump release', 'Share of the upward speed kept when jump is released early (1: a fixed jump height).', { group: 'Jump', ...TL.jumpRelease, step: 0.05, unit: '×', default: CT.jumpRelease }),
    num('groundSnap', 'Ground snap', 'Pulls the character down onto ground this close below it (walking down slopes and bumps).', { group: 'Collision', ...TL.groundSnap, step: 0.01, unit: 'm', default: CT.groundSnap }),
    num('skin', 'Skin', 'The small gap the character keeps from walls and floors.', { group: 'Collision', ...TL.skin, step: 0.001, unit: 'm', default: CT.skin }),
    // Autostep (the arcade profile's); the character profile steps up with `stepHeight` instead.
    bool('autostep', 'Autostep', 'Climb low steps without jumping (arcade profile; a character uses its step-up height).', { group: 'Collision', default: CT.autostep }),
    num('autostepHeight', 'Step height', 'The highest step it climbs.', { group: 'Collision', when: when('autostep', true), ...TL.autostepHeight, step: 0.01, unit: 'm', default: CT.autostepHeight }),
    // The character profile's movement (the arcade profile reads the acceleration and jump fields above instead).
    num('walkSpeed', 'Walk speed', 'Speed with the move input fully pushed (2: a brisk walk).', { group: 'Movement', ...C3L.walkSpeed, step: 0.1, unit: 'm/s', default: C3.walkSpeed }),
    num('runSpeed', 'Run speed', 'Speed while the "run" input action is held (absent: the project run speed setting).', { group: 'Movement', ...C3L.runSpeed, step: 0.1, unit: 'm/s' }),
    num('airControl', 'Air control', 'Share of the acceleration it has in the air (0: no steering mid-jump, 1: as on the ground).', { group: 'Movement', ...C3L.airControl, step: 0.05, unit: '×', default: C3.airControl }),
    num('gravityScale', 'Gravity scale', 'Multiplies the project gravity for this character.', { group: 'Movement', ...C3L.gravityScale, step: 0.1, unit: '×', default: C3.gravityScale }),
    num('turnSpeed', 'Turn speed', 'How fast it turns to face where it moves, or where the view looks (0: at once).', { group: 'Movement', ...C3L.turnSpeed, step: 10, unit: 'deg/s', default: C3.turnSpeed }),
    bool('faceMovement', 'Face movement', 'Turn the object about its up axis to face the direction it moves (its +Z forward).', { group: 'Movement', default: C3.faceMovement }),
    bool('faceView', 'Face the view', 'Face where the live camera looks, moving or not, while that camera follows it: it strafes and walks backwards, as in a first person or over-the-shoulder view. While another camera is live it faces its movement as set above.', { group: 'Movement', default: C3.faceView }),
    enm('moveFrame', 'Move relative to', 'What the move input is read against: the live camera\'s heading (up walks away from the camera; world axes while no camera is live) or the world axes (up pushes along −Z, right along +X).', CHARACTER_MOVE_FRAMES, { group: 'Movement', default: C3.moveFrame, labels: { view: 'Camera', world: 'World axes' } }),
    enm('profile', 'Movement profile', 'A walking character (walk and run speeds, air control, step-up) or arcade (one run speed, autostep, a jump cut on release). Either works free or on a plane.', CONTROLLER_PROFILES, { group: 'Movement', default: 'character', labels: { character: 'Character', arcade: 'Arcade' } }),
    bool('jump', 'Can jump', 'The jump input makes it jump (off: a character that only walks).', { group: 'Jump', default: C3.jump }),
    num('jumpSpeed', 'Jump speed', 'Upward speed at a jump (absent: the project jump velocity setting).', { group: 'Jump', when: when('jump', true), ...C3L.jumpSpeed, step: 0.1, unit: 'm/s' }),
    num('slopeLimit', 'Slope limit', 'The steepest slope it walks up (absent: the project max_slope_climb_deg setting).', { group: 'Collision', ...C3L.slopeLimit, step: 1, unit: 'deg' }),
    num('stepHeight', 'Step-up height', 'Steps up to this height are climbed without a jump (0.3: a stair riser; 0: off). The ground snap is at least this, so it walks down them too.', { group: 'Collision', ...C3L.stepHeight, step: 0.01, unit: 'm', default: C3.stepHeight, handle: 'height' }),
    bool('ledgeClimb', 'Ledge climb', 'Pushing against a ledge higher than a step pulls the character up onto it.', { group: 'Collision', default: C3.ledgeClimb }),
    num('ledgeHeight', 'Ledge height', 'The highest ledge it climbs (above its feet).', { group: 'Collision', when: when('ledgeClimb', true), ...C3L.ledgeHeight, step: 0.05, unit: 'm', default: C3.ledgeHeight, handle: 'height' }),
    num('ledgeClimbTime', 'Climb time', 'How long a ledge climb takes.', { group: 'Collision', when: when('ledgeClimb', true), ...C3L.ledgeClimbTime, step: 0.05, unit: 's', default: C3.ledgeClimbTime }),
    // The input actions it reads (the input frame has no fixed move/jump channels).
    str('moveAction', 'Move action', 'The input action (an axis) that moves it.', { format: 'identifier', minLength: 1, maxLength: 32, group: 'Input', default: CONTROLLER_ACTION_DEFAULTS.moveAction }),
    str('jumpAction', 'Jump action', 'The input action (a button) that makes it jump.', { format: 'identifier', minLength: 1, maxLength: 32, group: 'Input', default: CONTROLLER_ACTION_DEFAULTS.jumpAction }),
    str('runAction', 'Run action', 'The input action (a button) that makes it run while held.', { format: 'identifier', minLength: 1, maxLength: 32, group: 'Input', default: CONTROLLER_ACTION_DEFAULTS.runAction }),
    bool('runToggle', 'Run switches', 'A press of the run input switches the run on and off, and letting go of the move input ends it (off: it lasts while the input is held).', { group: 'Input', default: C3.runToggle }),
    // Who drives it, in a game of several players (Project settings → Players).
    int('player', 'Player', 'The number of the player who drives it (1: the first). In a game of several players it waits outside the game until that player joins, and reads that player\'s devices.', { group: 'Input', min: 1, max: MAX_PLAYERS, default: 1 }),
    // Climbing (inside a climb volume) and walls (both off by default), either profile.
    num('climbSpeed', 'Climb speed', 'How fast it moves inside a climb volume (up/down along it, sideways across it; jump leaves) and over a wall it climbs.', { group: 'Climbing and walls', ...CML.climbSpeed, step: 0.1, unit: 'm/s', default: CMD.climbSpeed }),
    str('climbAction', 'Climb action', 'The input action (an axis) that climbs: its value, or a 2D axis\' up/down (absent: the move action\'s up/down — a 2D project whose move is left/right only names another action here).', { format: 'identifier', minLength: 1, maxLength: 32, group: 'Climbing and walls' }),
    bool('wallSlide', 'Wall slide', 'Falling while pushing into a wall, it slides down no faster than the wall slide speed.', { group: 'Climbing and walls', default: CMD.wallSlide }),
    num('wallSlideSpeed', 'Wall slide speed', 'The fastest it slides down a wall.', { group: 'Climbing and walls', when: when('wallSlide', true), ...CML.wallSlideSpeed, step: 0.1, unit: 'm/s', default: CMD.wallSlideSpeed }),
    bool('wallJump', 'Wall jump', 'In the air, jump pushes it off a wall it touches (away from the wall and up).', { group: 'Climbing and walls', default: CMD.wallJump }),
    num('wallJumpAway', 'Wall jump away', 'Speed away from the wall at a wall jump (absent: its run speed).', { group: 'Climbing and walls', when: when('wallJump', true), ...CML.wallJumpAway, step: 0.1, unit: 'm/s' }),
    num('wallJumpUp', 'Wall jump up', 'Upward speed at a wall jump (absent: its jump speed).', { group: 'Climbing and walls', when: when('wallJump', true), ...CML.wallJumpUp, step: 0.1, unit: 'm/s' }),
    num('wallJumpLock', 'Wall jump lock', 'How long after a wall jump the input does not steer (absent: until the top of the jump; 0: steers at once; a landing always ends it).', { group: 'Climbing and walls', when: when('wallJump', true), ...CML.wallJumpLock, step: 0.05, unit: 's' }),
    // Swimming (in a fluid deep enough), either profile.
    num('swimDepth', 'Swim depth', 'Swims where a fluid stands this share of its height over its feet (wades below it).', { group: 'Swimming', ...CSL.swimDepth, step: 0.05, unit: '×', default: CSD.swimDepth }),
    num('swimFloat', 'Float depth', 'Share of its height under the surface while it floats.', { group: 'Swimming', ...CSL.swimFloat, step: 0.05, unit: '×', default: CSD.swimFloat }),
    num('swimSpeed', 'Swim speed', 'How fast it swims (up with jump held, down with the climb action pushed down when one is named).', { group: 'Swimming', ...CSL.swimSpeed, step: 0.1, unit: 'm/s', default: CSD.swimSpeed }),
    num('swimClimbOut', 'Climb-out height', 'The highest bank over the surface it pulls itself out onto when it swims against it.', { group: 'Swimming', ...CSL.swimClimbOut, step: 0.05, unit: 'm', default: CSD.swimClimbOut }),
    // Stances (both low ones off by default), either profile.
    bool('crouch', 'Can crouch', 'The crouch input lowers it: it passes under what is over its head, moves slower, and gets up again where it has room.', { group: 'Stances', default: CTD.crouch }),
    num('crouchHeight', 'Crouched height', 'Its whole height crouched, its feet staying where they are (never under twice its radius, never over its height).', { group: 'Stances', when: when('crouch', true), ...CTL.crouchHeight, step: 0.01, unit: 'm', default: CTD.crouchHeight, handle: 'height' }),
    num('crouchSpeed', 'Crouched speed', 'How fast it moves crouched (running makes no difference there).', { group: 'Stances', when: when('crouch', true), ...CTL.crouchSpeed, step: 0.1, unit: 'm/s', default: CTD.crouchSpeed }),
    bool('crouchToggle', 'Crouch switches', 'A press of the crouch input switches the crouch on and off (off: it lasts while the input is held).', { group: 'Stances', when: when('crouch', true), default: CTD.crouchToggle }),
    str('crouchAction', 'Crouch action', 'The input action (a button) that crouches.', { format: 'identifier', minLength: 1, maxLength: 32, group: 'Stances', when: when('crouch', true), default: CTD.crouchAction }),
    bool('prone', 'Can lie down', 'The prone input lays it down: lower and slower than a crouch, and it does not jump.', { group: 'Stances', default: CTD.prone }),
    num('proneHeight', 'Lying height', 'Its whole height lying down (never under twice its radius, never over its height).', { group: 'Stances', when: when('prone', true), ...CTL.proneHeight, step: 0.01, unit: 'm', default: CTD.proneHeight, handle: 'height' }),
    num('proneSpeed', 'Crawl speed', 'How fast it moves lying down.', { group: 'Stances', when: when('prone', true), ...CTL.proneSpeed, step: 0.1, unit: 'm/s', default: CTD.proneSpeed }),
    bool('proneToggle', 'Lying down switches', 'A press of the prone input switches lying down on and off (off: it lasts while the input is held).', { group: 'Stances', when: when('prone', true), default: CTD.proneToggle }),
    str('proneAction', 'Prone action', 'The input action (a button) that lays it down.', { format: 'identifier', minLength: 1, maxLength: 32, group: 'Stances', when: when('prone', true), default: CTD.proneAction }),
    num('stanceTime', 'Stance time', 'How long it takes from one stance to another (0: at once).', { group: 'Stances', ...CTL.stanceTime, step: 0.05, unit: 's', default: CTD.stanceTime }),
    // Ledges, walls and obstacles, either profile.
    ...controllerParkourFields,
    // What it does to the physics bodies it walks into, either profile.
    num('weight', 'Weight', 'What it hits things with, what a rolling boulder has to move, and what presses on the raft it stands on.', { group: 'Pushing', ...CONTROLLER_PUSH_LIMITS.weight, step: 1, unit: 'kg', default: DEFAULT_CONTROLLER_PUSH.weight }),
    num('pushStrength', 'Push strength', 'The heaviest physics body it shoves along flat ground (one of half this goes along at speed; 0: it only bumps them).', { group: 'Pushing', ...CONTROLLER_PUSH_LIMITS.pushStrength, step: 5, unit: 'kg', default: DEFAULT_CONTROLLER_PUSH.pushStrength }),
  ], { rules: ['The steepest walkable slope is the project setting max_slope_climb_deg; run speed, jump speed and gravity are project settings too (a 3D character may override them).'] }),
  add: { kind: 'menu', value: {} },
  handles: [
    { kind: 'capsule', label: 'Capsule', bind: { radius: 'capsule/radius', height: 'capsule/height', offset: 'capsule/offset' }, space: 'local' },
    // 3D: the step-up and ledge heights above the capsule's feet.
    { kind: 'height', label: 'Step-up height', bind: { height: 'stepHeight' }, space: 'local', from: 'capsule' },
    { kind: 'height', label: 'Ledge height', bind: { height: 'ledgeHeight' }, space: 'local', from: 'capsule', when: when('ledgeClimb', true) },
    // How tall it is crouched and lying down.
    { kind: 'height', label: 'Crouched height', bind: { height: 'crouchHeight' }, space: 'local', from: 'capsule', when: when('crouch', true) },
    { kind: 'height', label: 'Lying height', bind: { height: 'proneHeight' }, space: 'local', from: 'capsule', when: when('prone', true) },
  ],
  excludes: [
    { component: 'socketAttach', reason: 'a socket poses the object every step; the player is moved by its controller' },
    heldInViewExcludes('controller'),
    { component: 'collider', reason: 'the player controller has its own capsule' },
    { component: 'mover', reason: 'the player moves by input, not along waypoints' },
    { component: 'playerSpawn', reason: 'the spawn marks where the player starts' },
    { component: 'instances', reason: 'an instance set is scenery' },
    { component: 'collectible', reason: 'the character collects; it is not collected' },
    { component: 'patrol', reason: 'the character moves by input, not by itself' },
    { component: 'climbVolume', reason: 'the character climbs in a climb volume; it is not one' },
    { component: 'climbable', reason: 'the character climbs; it is not climbed' },
    { component: 'ledge', reason: 'the character holds a ledge; it is not one' },
    { component: 'gravity', reason: 'the character falls under its own controller' },
    { component: 'netTransform', reason: 'the character moves by input, not by its server' },
    { component: 'characterBody', reason: 'the controller says how big, heavy and strong the character is' },
    walkerExcludes('controller'),
  ],
  prefab: true,
  rules: PHYSICS_RULES,
};

export const playerSpawn: ComponentDescriptor = {
  name: 'playerSpawn',
  label: 'Player spawn',
  tooltip: 'Where the player starts (a level names its spawn).',
  category: 'Gameplay',
  value: obj('playerSpawn', 'Player spawn', 'A spawn marker.', [
    // A facing in any direction (3D too): the character's yaw on arrival (replaces the left/right facing).
    num('yaw', 'Yaw', 'The way the character faces on arrival, degrees about +Y (0: facing +Z; absent: as it was).', { min: -360, max: 360, step: 5, unit: 'deg' }),
  ]),
  add: { kind: 'menu', value: {} },
  create: [{ label: 'Spawn point' }],
  icon: 'spawn',
  handles: [],
  excludes: [
    { component: 'collider', reason: 'a player spawn is a marker' },
    { component: 'controller', reason: 'the spawn marks where the player starts' },
    { component: 'instances', reason: 'an instance set is scenery' },
  ],
  prefab: true,
  rules: MARKER_RULES,
};

// The camera framework (defaults and their reasons: project-model VIRTUAL_CAMERA_DEFAULTS).
const ORBITING = when('rig', 'follow', 'orbitPoint');
const TRACKING = when('rig', 'follow', 'orbitPoint', 'topDown');
/** The rigs that lag behind a target by `damping` (the track rig's smoothing). */
const DAMPED = when('rig', 'follow', 'orbitPoint', 'topDown', 'track');
const TRACK = when('rig', 'track');
const FIRST_PERSON = when('rig', 'firstPerson');
const STICK_TURNED = when('rig', 'follow', 'orbitPoint', 'firstPerson');
const ACTION_NAME = { format: 'identifier' as const, minLength: 1, maxLength: 32 };
export const virtualCamera: ComponentDescriptor = {
  name: 'virtualCamera',
  label: 'Virtual camera',
  tooltip: 'A camera shot the game cuts or blends to: follow/orbit a target, orbit a point in snapped turns, top-down, fixed/look-at, along a rail, track a target with a dead zone and bounds, or through a character\'s eyes. The live one is the enabled camera with the highest priority (on a tie the one activated last); it is what the game shows (without one the view holds a default pose and Play warns).',
  category: 'Camera',
  value: obj('virtualCamera', 'Virtual camera', 'One camera shot and how the view blends to it.', [
    enm('rig', 'Rig', 'How the camera moves: follow/orbit a target, orbit a point, straight down onto the target, fixed where it is placed, along a camera path, track a target without turning (dead zone, bounds), or through the target\'s eyes.', VIRTUAL_CAMERA_RIGS, { required: true, default: 'follow', labels: { follow: 'Follow / orbit', orbitPoint: 'Orbit a point', topDown: 'Top-down', fixed: 'Fixed / look-at', rail: 'Rail (path)', track: 'Track (dead zone)', firstPerson: 'First person' } }),
    int('priority', 'Priority', 'The enabled camera with the highest priority is live (on a tie: the one activated last, then the first in the scene).', { min: VCL.priority.min, max: VCL.priority.max, default: VCD.priority }),
    bool('enabled', 'Enabled at start', 'Takes part from the start; scripts activate and deactivate cameras (ctx.camera).', { default: VCD.enabled }),
    entity('target', 'Target', 'The object it follows, circles or looks at (none: the rig centres on where the camera is placed; fixed and rail cameras look ahead).', { anyScene: true }),
    vec3('targetOffset', 'Target offset', 'Added to the target\'s position (e.g. a character\'s head height); first person: added to the eyes, turned with the view (+Z ahead).', { min: VCL.offset.min, max: VCL.offset.max, step: 0.1, unit: 'm', default: [...VCD.targetOffset] }),
    num('distance', 'Distance', 'How far from the target (or point) it sits; top-down: the height above it.', { when: TRACKING, min: VCL.distance.min, max: VCL.distance.max, step: 0.5, unit: 'm', default: VCD.distance }),
    num('minDistance', 'Min distance', 'The closest it zooms (a wall pulls it in closer when it must: it never sits inside one).', { when: ORBITING, min: VCL.minDistance.min, max: VCL.minDistance.max, step: 0.1, unit: 'm', default: VCD.minDistance }),
    num('maxDistance', 'Max distance', 'The farthest it zooms out.', { when: ORBITING, min: VCL.maxDistance.min, max: VCL.maxDistance.max, step: 1, unit: 'm', default: VCD.maxDistance }),
    num('yaw', 'Yaw', 'The heading around the target (0: on its +Z side looking toward −Z).', { when: TRACKING, min: VCL.yaw.min, max: VCL.yaw.max, step: 5, unit: 'deg', default: VCD.yaw }),
    num('pitch', 'Pitch', 'How far above the target it looks down (negative: from below).', { when: ORBITING, min: VCL.pitch.min, max: VCL.pitch.max, step: 1, unit: 'deg', default: VCD.pitch }),
    num('pitchMin', 'Pitch min', 'The lowest a player tilts it.', { when: ORBITING, min: VCL.pitch.min, max: VCL.pitch.max, step: 1, unit: 'deg', default: VCD.pitchMin }),
    num('pitchMax', 'Pitch max', 'The highest a player tilts it.', { when: ORBITING, min: VCL.pitch.min, max: VCL.pitch.max, step: 1, unit: 'deg', default: VCD.pitchMax }),
    // First person: the heading it starts with, and how far up and down it looks.
    num('yaw', 'Yaw', 'The heading it starts with (0: looking toward −Z). Absent: the way its target faces, so a spawn\'s facing decides.', { when: FIRST_PERSON, min: VCL.yaw.min, max: VCL.yaw.max, step: 5, unit: 'deg' }),
    num('pitch', 'Pitch', 'How far down it looks at the start (negative: up).', { when: FIRST_PERSON, min: VCL.pitch.min, max: VCL.pitch.max, step: 1, unit: 'deg', default: FPD.pitch }),
    num('pitchMin', 'Pitch min', 'How far up it can look (negative).', { when: FIRST_PERSON, min: VCL.pitch.min, max: VCL.pitch.max, step: 1, unit: 'deg', default: FPD.pitchMin }),
    num('pitchMax', 'Pitch max', 'How far down it can look.', { when: FIRST_PERSON, min: VCL.pitch.min, max: VCL.pitch.max, step: 1, unit: 'deg', default: FPD.pitchMax }),
    num('eyeDrop', 'Eyes below the top', 'How far under the top of its target\'s capsule the eyes are (the capsule as tall as it is now: crouching lowers them). A target that is no character: its position and the target offset.', { when: FIRST_PERSON, min: VCL.eyeDrop.min, max: VCL.eyeDrop.max, step: 0.01, unit: 'm', default: VCD.eyeDrop }),
    num('stepSmoothing', 'Step smoothing', 'How long the view takes to settle when the ground under its target changes height, on stairs and kerbs (0: at once).', { when: FIRST_PERSON, min: VCL.stepSmoothing.min, max: VCL.stepSmoothing.max, step: 0.01, unit: 's', default: VCD.stepSmoothing }),
    bool('showTarget', 'Show target', 'Draws the target itself in this view. Off: the eyes are inside its head, so its body is left out (its shadow still falls).', { when: FIRST_PERSON, default: VCD.showTarget }),
    str('yawAction', 'Turn action', 'An input action (axis) that turns it (a 2D axis: x turns, y tilts; first person: up looks up).', { ...ACTION_NAME, when: when('rig', 'follow', 'firstPerson'), group: 'Input' }),
    str('pitchAction', 'Tilt action', 'An input action (axis) that tilts it.', { ...ACTION_NAME, when: when('rig', 'follow', 'orbitPoint', 'firstPerson'), group: 'Input' }),
    num('pointerSpeed', 'Mouse speed', 'How far 100 pixels of mouse movement turn it; less while the view is zoomed in, so the picture moves as far.', { when: FIRST_PERSON, min: VCL.pointerSpeed.min, max: VCL.pointerSpeed.max, step: 0.5, unit: 'deg', default: VCD.pointerSpeed, group: 'Input' }),
    num('pointerSpeed', 'Mouse speed', 'How far 100 pixels of mouse movement turn it. Absent: the turn speed, by the share of the view the pointer crossed.', { when: when('rig', 'follow'), min: VCL.pointerSpeed.min, max: VCL.pointerSpeed.max, step: 0.5, unit: 'deg', group: 'Input' }),
    num('rotateSpeed', 'Turn speed', 'Turning speed at full input, and the tilting speed too unless that has its own (degrees per second).', { when: when('rig', 'follow', 'orbitPoint', 'firstPerson'), min: VCL.rotateSpeed.min, max: VCL.rotateSpeed.max, step: 10, unit: 'deg', default: VCD.rotateSpeed, group: 'Input' }),
    num('tiltSpeed', 'Tilt speed', 'Tilting speed at full input. Absent: the turn speed.', { when: STICK_TURNED, ...VCL.rotateSpeed, step: 10, unit: 'deg', group: 'Input' }),
    num('lookCurve', 'Stick curve', 'How the turn grows with the stick: 1 evenly; above it a small push turns finer and the rim as fast (2: half a push turns a quarter as fast); below it a small push turns faster.', { when: STICK_TURNED, ...VCL.lookCurve, step: 0.1, default: VCD.lookCurve, group: 'Input' }),
    num('rimBoost', 'Faster at the rim', 'How many times faster it turns while the stick is held at its rim (1: no faster). Only sideways, and not for the mouse.', { when: when('rig', 'follow', 'firstPerson'), ...VCL.rimBoost, step: 0.1, unit: '×', default: VCD.rimBoost, group: 'Input' }),
    num('rimTime', 'Rim time', 'How long the stick is at the rim until it turns that much faster.', { when: when('rig', 'follow', 'firstPerson'), ...VCL.rimTime, step: 0.05, unit: 's', default: VCD.rimTime, group: 'Input' }),
    str('zoomAction', 'Zoom action', 'An input action (axis) that moves it closer (negative) or farther (positive).', { ...ACTION_NAME, when: ORBITING, group: 'Input' }),
    num('zoomSpeed', 'Zoom speed', 'Zoom speed at full input.', { when: ORBITING, min: VCL.zoomSpeed.min, max: VCL.zoomSpeed.max, step: 1, unit: 'm/s', default: VCD.zoomSpeed, group: 'Input' }),
    // Leaning round a corner.
    str('leanAction', 'Lean action', 'An input action (axis; two keys, for example) that leans the view: negative to the left, positive to the right.', { ...ACTION_NAME, when: FIRST_PERSON, group: 'Lean' }),
    num('leanDistance', 'Lean distance', 'How far to the side a full lean moves the eyes; a wall stops it short.', { when: FIRST_PERSON, min: VCL.leanDistance.min, max: VCL.leanDistance.max, step: 0.05, unit: 'm', default: VCD.leanDistance, group: 'Lean' }),
    num('leanAngle', 'Lean angle', 'How far a full lean tilts the view.', { when: FIRST_PERSON, min: VCL.leanAngle.min, max: VCL.leanAngle.max, step: 1, unit: 'deg', default: VCD.leanAngle, group: 'Lean' }),
    num('leanTime', 'Lean time', 'How long a full lean takes.', { when: FIRST_PERSON, min: VCL.leanTime.min, max: VCL.leanTime.max, step: 0.05, unit: 's', default: VCD.leanTime, group: 'Lean' }),
    num('collisionRadius', 'Lean clearance', 'The radius of the sphere moved to the side when it leans: how far the eyes stay from a wall.', { when: FIRST_PERSON, min: VCL.collisionRadius.min, max: VCL.collisionRadius.max, step: 0.05, unit: 'm', default: VCD.collisionRadius, group: 'Lean' }),
    str('turnLeftAction', 'Turn left action', 'An input action (button): each press turns one step to the left.', { ...ACTION_NAME, when: when('rig', 'orbitPoint'), group: 'Input' }),
    str('turnRightAction', 'Turn right action', 'An input action (button): each press turns one step to the right.', { ...ACTION_NAME, when: when('rig', 'orbitPoint'), group: 'Input' }),
    num('yawStep', 'Turn step', 'How far one press turns (the yaw snaps to whole steps).', { when: when('rig', 'orbitPoint'), min: VCL.yawStep.min, max: VCL.yawStep.max, step: 5, unit: 'deg', default: VCD.yawStep }),
    num('turnTime', 'Turn time', 'How long a snapped turn takes (0: at once).', { when: when('rig', 'orbitPoint'), min: VCL.turnTime.min, max: VCL.turnTime.max, step: 0.05, unit: 's', default: VCD.turnTime }),
    vec3('point', 'Point', 'The world point it circles (absent: the target, else where the camera is placed).', { when: when('rig', 'orbitPoint'), min: VCL.point.min, max: VCL.point.max, step: 0.5, unit: 'm', handle: 'point' }),
    // What stands between the camera and its target.
    enm('occlusion', 'Occlusion', 'Between it and its target: pull in front of colliders (follow rig), see through it (and cut the room over the target), or none. Absent: see through if Rendering → See-through is on, else pull in.', CAMERA_OCCLUSION_MODES, { when: when('rig', 'follow', 'orbitPoint', 'topDown', 'fixed', 'rail', 'track'), default: VCD.occlusion, labels: { pullIn: 'Pull in', seeThrough: 'See through', cutAway: 'Cut away', none: 'None' }, group: 'Occlusion' }),
    num('collisionRadius', 'Collision radius', 'The radius of the sphere pulled in: its clearance from walls.', { when: [when('rig', 'follow'), when('occlusion', 'pullIn')], min: VCL.collisionRadius.min, max: VCL.collisionRadius.max, step: 0.05, unit: 'm', default: VCD.collisionRadius, group: 'Occlusion' }),
    num('pullInTime', 'Pull-in time', 'The time to move in across its whole distance (0: at once); never behind or inside a collider.', { when: [when('rig', 'follow'), when('occlusion', 'pullIn')], min: VCL.pullTime.min, max: VCL.pullTime.max, step: 0.05, unit: 's', default: VCD.pullInTime, group: 'Occlusion' }),
    num('pullHoldTime', 'Hold time', 'How long it holds once clear, before it eases out.', { when: [when('rig', 'follow'), when('occlusion', 'pullIn')], min: VCL.pullTime.min, max: VCL.pullTime.max, step: 0.05, unit: 's', default: VCD.pullHoldTime, group: 'Occlusion' }),
    num('pullOutTime', 'Ease-out time', 'How long it eases back out.', { when: [when('rig', 'follow'), when('occlusion', 'pullIn')], min: VCL.pullTime.min, max: VCL.pullTime.max, step: 0.05, unit: 's', default: VCD.pullOutTime, group: 'Occlusion' }),
    bool('collision', 'Collision', 'The older pull-in switch: off reads as Occlusion none while Occlusion is not set.', { when: [when('rig', 'follow'), when('occlusion', 'pullIn')], default: VCD.collision, group: 'Occlusion' }),
    // How it exposes the picture (eye adaptation).
    bool('autoExposure', 'Auto exposure', 'Adapts the exposure to what it sees (eye adaptation), within the limits below; off: the look\'s fixed exposure.', { default: VCD.autoExposure, group: 'Exposure' }),
    num('exposureMin', 'Min exposure', 'The lowest exposure it adapts to (a multiplier, as the look\'s exposure): how far a bright scene is turned down.', { when: when('autoExposure', true), min: VCL.exposure.min, max: VCL.exposure.max, step: 0.05, unit: '×', default: VCD.exposureMin, group: 'Exposure' }),
    num('exposureMax', 'Max exposure', 'The highest exposure it adapts to: a night or a cellar stays this dark.', { when: when('autoExposure', true), min: VCL.exposure.min, max: VCL.exposure.max, step: 0.05, unit: '×', default: VCD.exposureMax, group: 'Exposure' }),
    num('exposureBrightenSpeed', 'Brighten speed', 'How fast it opens up in the dark (per second, of the gap in stops; about 3 / speed seconds to settle; 0: never).', { when: when('autoExposure', true), min: VCL.exposureSpeed.min, max: VCL.exposureSpeed.max, step: 0.1, unit: '/s', default: VCD.exposureBrightenSpeed, group: 'Exposure' }),
    num('exposureDarkenSpeed', 'Darken speed', 'How fast it closes down in the light (per second, of the gap in stops; 0: never).', { when: when('autoExposure', true), min: VCL.exposureSpeed.min, max: VCL.exposureSpeed.max, step: 0.1, unit: '/s', default: VCD.exposureDarkenSpeed, group: 'Exposure' }),
    enm('exposureMetering', 'Metering', 'What it measures: the middle of the frame counted most, or the whole frame alike.', CAMERA_EXPOSURE_METERING, { when: when('autoExposure', true), default: VCD.exposureMetering, labels: { centerWeighted: 'Centre-weighted', average: 'Average' }, group: 'Exposure' }),
    num('exposureCompensation', 'Compensation', 'Stops brighter (positive) or darker than middle grey.', { when: when('autoExposure', true), min: VCL.exposureCompensation.min, max: VCL.exposureCompensation.max, step: 0.1, unit: 'EV', default: VCD.exposureCompensation, group: 'Exposure' }),
    // The track rig — its offset from the framed point, the dead zone and the bounds (world axes).
    vec3('trackOffset', 'Offset', 'Where the camera sits relative to the point it frames (absent: where it is placed relative to the target at the start).', { when: TRACK, min: VCL.offset.min, max: VCL.offset.max, step: 0.5, unit: 'm' }),
    vec3('deadZone', 'Dead zone', 'The box (width, height, depth) around the framed point the target moves in before the camera follows (0: always follows).', { when: TRACK, min: VCL.deadZone.min, max: VCL.deadZone.max, step: 0.1, unit: 'm', default: [0, 0, 0], labels: ['w', 'h', 'd'], handle: 'box3' }),
    vec3('boundsMin', 'Bounds min', 'The framed point never goes below this on any axis (absent: no limit).', { when: TRACK, min: VCL.bounds.min, max: VCL.bounds.max, step: 0.5, unit: 'm', handle: 'bounds' }),
    vec3('boundsMax', 'Bounds max', 'The framed point never goes above this on any axis (absent: no limit).', { when: TRACK, min: VCL.bounds.min, max: VCL.bounds.max, step: 0.5, unit: 'm', handle: 'bounds' }),
    // Look-ahead (per axis; a vertical look-ahead is [0, t, 0]).
    vec3('lookAhead', 'Look-ahead', 'Frames this many seconds of the target\'s movement ahead of it, per axis (0: none; a vertical look-ahead [0, t, 0] shows the ground below a fall).', { when: TRACK, min: VCL.lookAhead.min, max: VCL.lookAhead.max, step: 0.05, unit: 's', default: [0, 0, 0], labels: ['x', 'y', 'z'] }),
    vec3('lookAheadMax', 'Look-ahead max', 'The farthest it looks ahead, per axis.', { when: TRACK, min: VCL.lookAheadMax.min, max: VCL.lookAheadMax.max, step: 0.5, unit: 'm', default: [...VCD.lookAheadMax], labels: ['x', 'y', 'z'] }),
    num('lookAheadSmoothing', 'Look-ahead smoothing', 'How long a change of the target\'s speed takes to show in the look-ahead (0: at once).', { when: TRACK, min: VCL.lookAheadSmoothing.min, max: VCL.lookAheadSmoothing.max, step: 0.05, unit: 's', default: VCD.lookAheadSmoothing }),
    num('damping', 'Damping', 'How long it lags behind a moving target (0: rigid; the track rig\'s smoothing).', { when: DAMPED, min: VCL.damping.min, max: VCL.damping.max, step: 0.05, unit: 's', default: VCD.damping }),
    entity('path', 'Path', 'The object carrying the camera path it rides (none: it stays where it is placed).', { when: when('rig', 'rail'), component: 'cameraPath', anyScene: true }),
    num('progress', 'Progress', 'Where along the path it starts (0: the first point, 1: the end).', { when: when('rig', 'rail'), min: VCL.progress.min, max: VCL.progress.max, step: 0.01, default: VCD.progress }),
    num('railSpeed', 'Rail speed', 'How fast it rides the path (negative: backwards; 0: stays until a script moves it).', { when: when('rig', 'rail'), min: VCL.railSpeed.min, max: VCL.railSpeed.max, step: 0.5, unit: 'm/s', default: VCD.railSpeed }),
    enm('railMode', 'At the end', 'Stop at the end, loop to the start, or ride back and forth.', CAMERA_RAIL_MODES, { when: when('rig', 'rail'), default: VCD.railMode, labels: { once: 'Stop', loop: 'Loop', pingpong: 'Back and forth' } }),
    num('pixelsPerMetre', 'Pixels per metre', "Moves the picture in whole pixels of this many a metre, at the target's distance (the sprite sheet's own number): a slow pan steps as pixel art does. It moves along with its target smoothly. Absent: smoothly always.", { min: VCL.pixelsPerMetre.min, max: VCL.pixelsPerMetre.max, step: 1 }),
    num('fovY', 'Field of view', 'Vertical field of view (absent: the project\'s camera setting).', { min: VCL.fovY.min, max: VCL.fovY.max, step: 1, unit: 'deg', group: 'Lens' }),
    num('near', 'Near', 'The near clipping plane (absent: the project\'s camera setting).', { min: VCL.near.min, max: VCL.near.max, step: 0.01, unit: 'm', group: 'Lens' }),
    num('far', 'Far', 'The far clipping plane (absent: the project\'s camera setting).', { min: VCL.far.min, max: VCL.far.max, step: 10, unit: 'm', group: 'Lens' }),
    enm('blend', 'Blend in', 'How the view moves to this camera when it goes live: a cut, a constant-speed move or an eased move.', CAMERA_BLENDS, { default: VCD.blend, group: 'Blend' }),
    num('blendTime', 'Blend time', 'How long the move to this camera takes.', { when: when('blend', 'linear', 'eased'), min: VCL.blendTime.min, max: VCL.blendTime.max, step: 0.1, unit: 's', default: VCD.blendTime, group: 'Blend' }),
    num('letterbox', 'Letterbox', 'Black bars over the top and bottom while it is live (each a share of the view height).', { min: VCL.letterbox.min, max: VCL.letterbox.max, step: 0.01, default: VCD.letterbox, group: 'Effects' }),
    num('shakeAmplitude', 'Shake', 'A constant shake while it is live (0: none).', { min: VCL.shakeAmplitude.min, max: VCL.shakeAmplitude.max, step: 0.01, unit: 'm', default: VCD.shakeAmplitude, group: 'Effects' }),
    num('shakeFrequency', 'Shake frequency', 'How fast it shakes.', { min: VCL.shakeFrequency.min, max: VCL.shakeFrequency.max, step: 0.5, unit: 'Hz', default: VCD.shakeFrequency, group: 'Effects' }),
    num('shakeRotation', 'Shake rotation', 'How much the shake also turns it.', { min: VCL.shakeRotation.min, max: VCL.shakeRotation.max, step: 0.5, unit: 'deg', default: VCD.shakeRotation, group: 'Effects' }),
  ], { rules: ['pitchMin ≤ pitchMax, minDistance ≤ maxDistance and near < far when both are set'] }),
  // A new camera follows at the defaults (5 m away, 20° above); its target is picked next.
  add: { kind: 'menu', value: { rig: 'follow' } },
  presets: [
    { label: 'Follow / orbit', value: { rig: 'follow' } },
    { label: 'Orbit a point (snapped turns)', value: { rig: 'orbitPoint', distance: 15, pitch: 45 } },
    { label: 'Top-down', value: { rig: 'topDown', distance: 15 } },
    { label: 'Fixed / look-at', value: { rig: 'fixed' } },
    // Frames its target as placed, following once it leaves a 2 × 1 m box (about a body's reach), with a short 0.2 s lag.
    { label: 'Track (dead zone)', value: { rig: 'track', deadZone: [2, 1, 2], damping: 0.2 } },
    { label: 'First person', value: { rig: 'firstPerson' } },
  ],
  // The track rig's shot as its own object (the target is picked in the Inspector; without one it frames where it is placed).
  // A plain shot: the view from where it is placed (the scene's own camera before the engine owned the view).
  create: [
    { label: 'Camera', menu: 'Cameras', value: { rig: 'fixed' } },
    { label: 'Camera track', menu: 'Cameras', value: { rig: 'track', deadZone: [2, 1, 2], damping: 0.2 } },
    { label: 'First person camera', menu: 'Cameras', value: { rig: 'firstPerson' } },
  ],
  icon: 'camera',
  handles: [
    { kind: 'point', label: 'Orbit point', bind: { point: 'point' }, space: 'world', when: when('rig', 'orbitPoint') },
    // The track rig's dead zone (around its target, where it frames it at the start) and bounds (world corners).
    { kind: 'box3', label: 'Dead zone', bind: { size: 'deadZone' }, space: 'local', when: TRACK, anchor: { entity: 'target', offset: 'targetOffset' } },
    { kind: 'bounds', label: 'Bounds', bind: { min: 'boundsMin', max: 'boundsMax' }, space: 'world', when: TRACK },
  ],
  excludes: [heldInViewExcludes('virtualCamera')],
  prefab: true,
};

export const cameraPath: ComponentDescriptor = {
  name: 'cameraPath',
  label: 'Camera path',
  tooltip: 'A path rail cameras ride (points as offsets from where this object is placed).',
  category: 'Camera',
  value: obj('cameraPath', 'Camera path', 'Points a rail camera rides through.', [
    list('points', 'Points', `${CAMERA_PATH_LIMITS.minPoints}–${CAMERA_PATH_LIMITS.maxPoints} points, as offsets from where the object is placed.`, vec3('*', 'Point', 'An offset [x, y, z].', { min: -CAMERA_PATH_LIMITS.coordinate, max: CAMERA_PATH_LIMITS.coordinate, step: 0.1, unit: 'm' }), { required: true, minItems: CAMERA_PATH_LIMITS.minPoints, maxItems: CAMERA_PATH_LIMITS.maxPoints, handle: 'path', default: [[0, 0, 0], [6, 0, 0]] }),
    bool('closed', 'Closed', 'The path runs back from the last point to the first.', { default: false }),
    bool('smooth', 'Smooth', 'A smooth curve through the points (off: straight segments).', { default: true }),
  ]),
  // A new path is a 6 m straight run sideways (a dolly move across a small set).
  add: { kind: 'menu', value: { points: [[0, 0, 0], [6, 0, 0]] } },
  handles: [{ kind: 'path', label: 'Path', bind: { points: 'points' }, space: 'local', loop: when('closed', true) }],
  excludes: [],
  prefab: true,
};

// A place where track cameras frame differently.
const CRD = CAMERA_REGION_DEFAULTS;
const CRL = CAMERA_REGION_LIMITS;
export const cameraRegion: ComponentDescriptor = {
  name: 'cameraRegion',
  label: 'Camera region',
  tooltip: 'While a track camera\'s target is inside this box, the camera uses the region\'s dead zone, bounds and distance (each absent: the camera\'s own); entering or leaving blends between them. A room, a corridor, an arena, a vista: any place that frames differently.',
  category: 'Camera',
  value: obj('cameraRegion', 'Camera region', 'How track cameras frame while their target is inside.', [
    vec3('size', 'Size', 'Width, height (and depth; absent: every depth), centred on the object along the world axes (its rotation is not used).', { required: true, min: CRL.size.min, max: CRL.size.max, step: 0.5, unit: 'm', default: [10, 6], labels: ['w', 'h', 'd'], handle: 'box2', optionalLast: true }),
    entity('camera', 'Camera', 'The track camera it applies to (none: every track camera).', { component: 'virtualCamera', anyScene: true }),
    int('priority', 'Priority', 'Where regions overlap the highest wins (on a tie: the one entered last).', { min: VCL.priority.min, max: VCL.priority.max, default: CRD.priority }),
    vec3('deadZone', 'Dead zone', 'The camera\'s dead zone in here (absent: its own).', { min: VCL.deadZone.min, max: VCL.deadZone.max, step: 0.1, unit: 'm', labels: ['w', 'h', 'd'], handle: 'box3' }),
    vec3('boundsMin', 'Bounds min', 'The framed point stays at or above this in here, from the region\'s position (absent: the camera\'s own).', { min: VCL.bounds.min, max: VCL.bounds.max, step: 0.5, unit: 'm', handle: 'bounds' }),
    vec3('boundsMax', 'Bounds max', 'The framed point stays at or below this in here, from the region\'s position (absent: the camera\'s own).', { min: VCL.bounds.min, max: VCL.bounds.max, step: 0.5, unit: 'm', handle: 'bounds' }),
    num('distance', 'Distance', 'The camera\'s distance from the framed point in here, along its offset (absent: its own offset).', { min: VCL.distance.min, max: VCL.distance.max, step: 0.5, unit: 'm' }),
    num('blendTime', 'Blend time', 'How long entering or leaving blends the camera to its new framing (0: at once).', { min: VCL.blendTime.min, max: VCL.blendTime.max, step: 0.1, unit: 's', default: CRD.blendTime }),
  ]),
  // 10 × 6 m: a room about two storeys high (the default 1.8 m character several strides from wall to wall).
  add: { kind: 'menu', value: { size: [10, 6] } },
  create: [
    { label: 'Camera region', menu: 'Cameras', value: { size: [10, 6, 10] } },
  ],
  icon: 'camera',
  handles: [
    { kind: 'box2', label: 'Size', bind: { size: 'size' }, space: 'local', follows: 'position' },
    { kind: 'bounds', label: 'Bounds', bind: { min: 'boundsMin', max: 'boundsMax' }, space: 'local' },
    { kind: 'box3', label: 'Dead zone', bind: { size: 'deadZone' }, space: 'local' },
  ],
  excludes: [],
  prefab: true,
};

// An object riding on a node of another object's model.
export const socketAttach: ComponentDescriptor = {
  name: 'socketAttach',
  label: 'Socket',
  tooltip: 'Rides on a named node (a bone or any node) of another object\'s model, with an offset: equipment in a hand, a rider on a mount, a pilot in a cockpit. The simulation places it every step, following the target\'s animation; scripts attach and detach at run time (ctx.sockets).',
  category: 'Object',
  value: obj('socketAttach', 'Socket', 'The node this object rides on and its offset from it.', [
    entity('target', 'Target', 'The object whose model carries the node.', { required: true, component: 'model' }),
    str('node', 'Node', 'The node (or bone) of the target\'s model it rides on (the list shows the model\'s nodes).', { required: true, minLength: 1, maxLength: SOCKET_ATTACH_LIMITS.nodeName, format: 'socketNode' }),
    vec3('position', 'Offset', 'The offset from the node, in the node\'s space.', { min: -SOCKET_ATTACH_LIMITS.offset, max: SOCKET_ATTACH_LIMITS.offset, step: 0.05, unit: 'm', default: [0, 0, 0] }),
    { type: 'quat', key: 'rotation', label: 'Rotation offset', tooltip: 'The rotation from the node\'s (the Inspector shows degrees).', default: [0, 0, 0, 1] },
    vec3('scale', 'Scale', 'Scale relative to the node.', { min: SOCKET_ATTACH_LIMITS.scaleMin, max: SOCKET_ATTACH_LIMITS.scaleMax, step: 0.05, default: [1, 1, 1] }),
    bool('attached', 'Attached at start', 'Rides on the node from the start (off: a script attaches it later with ctx.sockets.attach).', { default: true }),
  ]),
  // A socket needs its target (picked first; the node starts as a placeholder name picked from the target's list next).
  add: { kind: 'pick', value: {}, pick: ['target'] },
  handles: [],
  excludes: [...SOCKET_ATTACH_CONFLICTS.map((c) => ({ component: c, reason: 'a physics body is posed by physics, not by a socket' })), heldInViewExcludes('socketAttach'), walkerExcludes('socketAttach'), { component: 'characterBody', reason: 'what rides a socket is held, not pushed aside' }],
  prefab: true,
};

export const light: ComponentDescriptor = {
  name: 'light',
  label: 'Light',
  tooltip: 'A light: directional (the sun), ambient, point, spot, hemisphere (sky and ground) or area (a panel or strip with a size, shining toward the object\'s local −Y: unrotated, a ceiling panel shining down).',
  category: 'Lighting',
  value: obj('light', 'Light', 'A light source.', [
    enm('type', 'Type', 'The kind of light.', LIGHT_TYPES, { required: true, default: 'point' }),
    color('color', 'Colour', 'The light colour (a hemisphere light: the sky colour).', { required: true, default: '#ffffff' }),
    num('intensity', 'Intensity', 'Brightness.', { required: true, when: when('type', 'directional', 'ambient', 'hemisphere'), min: 0, max: MAX_INTENSITY, step: 0.05, default: 1 }),
    num('intensity', 'Intensity', 'Brightness in candela (an area light: the whole light along its facing axis).', { required: true, when: when('type', 'point', 'spot', 'area'), min: 0, max: MAX_LOCAL_INTENSITY, step: 1, unit: 'cd', default: 30 }),
    vec3('direction', 'Direction', 'Where the light shines (need not be unit length; not all 0).', { required: true, when: when('type', 'directional'), min: -1, max: 1, step: 0.05, nonZero: true, handle: 'direction', default: [0.4, -1, -0.3] }),
    vec3('direction', 'Direction', 'Where the spot points (not all 0).', { required: true, when: when('type', 'spot'), min: -1, max: 1, step: 0.05, nonZero: true, handle: 'cone', default: [0, -1, 0] }),
    bool('castShadow', 'Cast shadows', 'The light casts shadows.', { when: when('type', 'directional', 'point', 'spot'), default: false }),
    bool('castShadow', 'Cast shadows', 'The light casts soft shadows (its size softens them).', { when: when('type', 'area'), default: AREA_LIGHT_DEFAULTS.castShadow }),
    // The sun's shadow map as data (defaults and their reasons: project-model DIRECTIONAL_SHADOW_DEFAULTS).
    int('shadowMapSize', 'Shadow map size', 'Shadow resolution in texels per side (sharper, more memory).', { when: when('type', 'directional'), values: [...DIRECTIONAL_SHADOW_LIMITS.mapSizes], default: DIRECTIONAL_SHADOW_DEFAULTS.mapSize, omitDefault: true }),
    num('shadowBias', 'Shadow bias', 'Depth offset of the shadow test (more negative: less acne, shadows may detach).', { when: when('type', 'directional'), min: DIRECTIONAL_SHADOW_LIMITS.bias.min, max: DIRECTIONAL_SHADOW_LIMITS.bias.max, step: 0.0001, default: DIRECTIONAL_SHADOW_DEFAULTS.bias, omitDefault: true }),
    num('shadowNormalBias', 'Shadow normal bias', 'Offset along the surface normal (removes stripes on grazing surfaces).', { when: when('type', 'directional'), min: DIRECTIONAL_SHADOW_LIMITS.normalBias.min, max: DIRECTIONAL_SHADOW_LIMITS.normalBias.max, step: 0.005, unit: 'm', default: DIRECTIONAL_SHADOW_DEFAULTS.normalBias, omitDefault: true }),
    num('shadowExtent', 'Shadow extent', 'Half the side of the shadowed square around the camera (v4 games; a v3 game uses its level bounds).', { when: when('type', 'directional'), min: DIRECTIONAL_SHADOW_LIMITS.extent.min, max: DIRECTIONAL_SHADOW_LIMITS.extent.max, step: 1, unit: 'm', default: DIRECTIONAL_SHADOW_DEFAULTS.extent, omitDefault: true }),
    num('range', 'Range', 'Light reaches this far (0: unlimited).', { when: when('type', 'point'), min: 0, max: 1000, step: 0.5, unit: 'm', default: 0, handle: 'radius' }),
    num('range', 'Range', 'Light reaches this far (0: unlimited).', { when: when('type', 'spot'), min: 0, max: 1000, step: 0.5, unit: 'm', default: 0, handle: 'cone' }),
    num('range', 'Range', 'Light reaches this far (0: unlimited).', { when: when('type', 'area'), min: 0, max: 1000, step: 0.5, unit: 'm', default: 0 }),
    num('decay', 'Decay', 'How fast it fades with distance (2: physically correct).', { when: when('type', 'point', 'spot'), min: 0, max: 4, step: 0.1, default: 2 }),
    num('angle', 'Angle', 'Half-angle of the spot cone.', { when: when('type', 'spot'), min: 1, max: 89, step: 1, unit: 'deg', default: 30, handle: 'cone' }),
    num('penumbra', 'Soft edge', 'How soft the cone edge is (0: hard).', { when: when('type', 'spot'), min: 0, max: 1, step: 0.05, default: 0.2 }),
    // A spot or point light's cookie (directional lights get none).
    asset('cookie', 'Cookie', 'A texture the light is tinted and masked by. A spot projects it through its cone (a window frame, leaves, a logo). A point light projects it all round itself and turns it with its object: an octahedral picture, straight down in its middle, +X to its right, +Z to its bottom, straight up in its corners (a lantern, a chandelier).', ['texture'], { when: when('type', 'spot', 'point') }),
    color('groundColor', 'Ground colour', 'The colour from below.', { when: when('type', 'hemisphere'), default: '#444444' }),
    // An area light's size; where it faces is the object's rotation (it has no direction field).
    enm('shape', 'Shape', 'A rect (a panel in the object\'s local XZ plane, centred on it) or a line (a strip along its local X).', AREA_LIGHT_SHAPES, { when: when('type', 'area'), default: AREA_LIGHT_DEFAULTS.shape }),
    num('width', 'Width', 'The rect\'s side along the object\'s local X, or the line\'s length.', { when: when('type', 'area'), min: 0, minExclusive: true, max: AREA_LIGHT_SIZE_MAX, step: 0.05, unit: 'm', default: AREA_LIGHT_DEFAULTS.width }),
    num('height', 'Height', 'The rect\'s side along the object\'s local Z (rect only).', { when: [when('type', 'area'), when('shape', 'rect')], min: 0, minExclusive: true, max: AREA_LIGHT_SIZE_MAX, step: 0.05, unit: 'm', default: AREA_LIGHT_DEFAULTS.height }),
    bool('twoSided', 'Two-sided', 'Shines from both faces (off: only toward the object\'s local −Y).', { when: when('type', 'area'), default: AREA_LIGHT_DEFAULTS.twoSided }),
    enm('mode', 'Mode', 'Realtime (live only), baked (saved by the lighting bake), or mixed (bounce saved, direct light live).', LIGHT_MODES, { default: 'realtime', omitDefault: true }),
    lightLayerMask('lightMask', 'Light mask', 'The light layers it lights: an object is lit only when it is in one of them.', 0),
    lightLayerMask('shadowCasterMask', 'Shadow caster mask', 'Only objects in one of these light layers cast its shadow.', 0, { when: when('type', 'directional', 'point', 'spot', 'area') }),
  ]),
  add: { kind: 'menu', value: { type: 'point', color: '#ffd9a0', intensity: 30, range: 8, decay: 2 } },
  // Genre-neutral reasons (the GameObject menu creates these too):
  // - directional and ambient = a new project's starter lights: a white key from
  //   above-front at 1.2 casting shadows (a lone key without shadows flattens any
  //   scene) over a cool fill at 0.6 (shadowed sides stay readable, not black).
  // - point: a warm lamp (most placed point lights stand for a lamp, torch or
  //   candle), 30 cd reaching 8 m (a room); spot: white 80 cd, a 30° cone 12 m
  //   long pointing down (a ceiling spot or a stage light).
  // - hemisphere: a pale sky over a neutral grey ground (#444444, the field
  //   default; it was an earth brown, which assumes an outdoor ground).
  // - area: a ceiling panel (1.2 × 0.6 m, the size of a common fixture),
  //   slightly warm white at 40 cd reaching 10 m (a room), casting the soft
  //   shadows an area light is for.
  presets: [
    { label: 'Directional light', value: { type: 'directional', color: '#ffffff', intensity: 1.2, direction: [0.4, -1, -0.3], castShadow: true } },
    { label: 'Ambient light', value: { type: 'ambient', color: '#8090a8', intensity: 0.6 } },
    { label: 'Point light', value: { type: 'point', color: '#ffd9a0', intensity: 30, range: 8, decay: 2 } },
    { label: 'Spot light', value: { type: 'spot', color: '#ffffff', intensity: 80, range: 12, decay: 2, angle: 30, penumbra: 0.3, direction: [0, -1, 0] } },
    { label: 'Hemisphere light', value: { type: 'hemisphere', color: '#bcd7ff', groundColor: '#444444', intensity: 0.8 } },
    { label: 'Area light', value: { type: 'area', color: '#fff4e0', intensity: 40, shape: 'rect', width: 1.2, height: 0.6, range: 10, castShadow: true } },
  ],
  handles: [
    { kind: 'direction', label: 'Direction', bind: { direction: 'direction' }, space: 'world', when: when('type', 'directional') },
    { kind: 'cone', label: 'Cone', bind: { direction: 'direction', angle: 'angle', range: 'range' }, space: 'local', when: when('type', 'spot'), follows: 'rotation' },
    { kind: 'radius', label: 'Range', bind: { radius: 'range' }, space: 'local', when: when('type', 'point') },
  ],
  // The menu's default type; the variants name each type's own icon.
  icon: 'point',
  iconVariants: [
    { icon: 'sun', label: 'Directional light', when: [{ path: 'type', in: ['directional'] }] },
    { icon: 'ambient', label: 'Ambient light', when: [{ path: 'type', in: ['ambient'] }] },
    { icon: 'spot', label: 'Spot light', when: [{ path: 'type', in: ['spot'] }] },
    { icon: 'hemisphere', label: 'Hemisphere light', when: [{ path: 'type', in: ['hemisphere'] }] },
    { icon: 'area', label: 'Area light', when: [{ path: 'type', in: ['area'] }] },
    { icon: 'point', label: 'Point light', when: [{ path: 'type', in: ['point'] }] },
  ],
  excludes: [{ component: 'instances', reason: 'an instance set is scenery' }],
  prefab: true,
  rules: [
    'At most one directional, one ambient and one hemisphere light per scene; point, spot and area lights have no count (each pixel loops over the lights of its cluster); any scene may hold any light.',
    'With scenes loaded together, the most recently loaded scene\'s directional, ambient and hemisphere light is on (each kind on its own); the others come back when it unloads.',
    'Every point, spot and area light of the loaded scenes is drawn; shadowed ones share the shadow atlas (largest on screen get the larger tiles, one without room lights unshadowed).',
    'An area light lights static surfaces through the surface cache (on WebGPU at medium and high quality its light and soft shadows are traced into the cache; WebGL 2 draws the cache\'s saved light) and moving objects per pixel on both renderers.',
  ],
};

export const surface: ComponentDescriptor = {
  name: 'surface',
  label: 'Surface',
  tooltip: 'Simple look overrides for a box or model: colour, roughness, metalness and glow.',
  category: 'Rendering',
  value: obj('surface', 'Surface', 'Surface look.', [
    color('color', 'Colour', 'Base colour.', { default: SURFACE_DEFAULTS.color }),
    num('roughness', 'Roughness', '0: mirror-like, 1: matte.', { min: 0, max: 1, step: 0.05, default: SURFACE_DEFAULTS.roughness }),
    num('metalness', 'Metalness', '0: plastic/wood/stone, 1: metal.', { min: 0, max: 1, step: 0.05, default: SURFACE_DEFAULTS.metalness }),
    color('emissive', 'Glow colour', 'Light it gives off.', { default: SURFACE_DEFAULTS.emissive }),
    num('emissiveIntensity', 'Glow strength', 'How strongly it glows.', { min: 0, max: MAX_EMISSIVE_INTENSITY, step: 0.1, default: SURFACE_DEFAULTS.emissiveIntensity }),
    enm('emissiveMode', 'Glow mode', 'A static glowing box lights its surroundings as a light of this mode: baked (saved by the lighting bake, drawn on WebGL 2 and the low tier), mixed (its bounce saved, its direct light live only) or realtime (live only).', LIGHT_MODES, { default: GLOW_MODE_DEFAULT, omitDefault: true }),
  ]),
  add: { kind: 'menu', value: { ...SURFACE_DEFAULTS } },
  handles: [],
  requiresAnyOf: { components: ['box', 'model'], reason: 'a surface colours a box or a model' },
  excludes: [],
  prefab: true,
};

export const modelAnimation: ComponentDescriptor = {
  name: 'modelAnimation',
  label: 'Model animation (old)',
  tooltip: 'The old idle/run/airborne clip roles. Projects are moved to an animator when opened; this stays only where the clips could not be measured.',
  category: 'Animation',
  value: obj('modelAnimation', 'Model animation (old)', 'Idle, run and airborne clips.', [
    asset('assetId', 'Model', 'The entity\'s model asset.', ['model'], { required: true, readOnly: true }),
    int('version', 'Version', 'The model version the roles were made for.', { required: true, min: 1, readOnly: true }),
    obj('roles', 'Roles', 'The clip per role.', [
      json('idle', 'Idle', 'The idle clip binding.', { required: true, readOnly: true }),
      json('run', 'Run', 'The run clip binding.', { required: true, readOnly: true }),
      json('airborne', 'Airborne', 'The airborne clip binding.', { required: true, readOnly: true }),
    ], { required: true, readOnly: true }),
  ]),
  add: { kind: 'never', reason: 'replaced by the animator (kept for old data)' },
  handles: [],
  requiresAnyOf: { components: ['model'], reason: 'it animates the object\'s model' },
  excludes: [{ component: 'instances', reason: 'an instance set is not animated' }],
  prefab: true,
  legacy: true,
};

export const folder: ComponentDescriptor = {
  name: 'folder',
  label: 'Folder',
  tooltip: 'Organises objects in the Hierarchy; carries nothing else.',
  category: 'Organisation',
  value: obj('folder', 'Folder', 'A folder (no fields).', []),
  add: { kind: 'tool', tool: 'createFolder' },
  handles: [],
  excludes: [],
  prefab: false,
  rules: ['A folder carries no transform and no other component.'],
};

export const instances: ComponentDescriptor = {
  name: 'instances',
  label: 'Instance set',
  tooltip: 'One model placed many times (grass, rocks, trees), stored as a binary transform buffer.',
  category: 'Rendering',
  value: obj('instances', 'Instance set', 'A model and its copies.', [
    obj('asset', 'Asset', 'The model placed.', [
      asset('assetId', 'Model', 'The model file.', ['model'], { required: true }),
      str('piece', 'Piece', 'One named piece of a multi-piece file (absent: the whole file).', NAME),
    ], { required: true }),
    str('buffer', 'Buffer', 'The SHA-256 of the copies\' transforms (written by the brush and import tools).', { format: 'sha256', minLength: 64, maxLength: 64, required: true, readOnly: true }),
    int('count', 'Copies', 'How many copies the buffer holds.', { min: 1, max: MAX_INSTANCES, required: true, readOnly: true }),
    // Off by default: an instance set is mostly foliage and scatter, whose many small shadows cost a shadow pass
    // more than they show; a set of rocks or trees that should cast turns it on.
    bool('castShadow', 'Casts shadows', 'Blocks the directional light: casts a realtime shadow (off unless set: foliage and scatter rarely need one).', { default: false, omitDefault: true }),
    bool('receiveShadow', 'Receives shadows', 'Shows the realtime shadows falling on it.', { default: true, omitDefault: true }),
    lightLayerMask('lightLayers', 'Light layers', 'The light layers it is in: only lights whose light mask shares one of them light it, and it casts shadows only for lights whose shadow caster mask shares one.', 1),
    enm('localLights', 'Local lights', 'Point, spot and effect lights per pixel or none (—: as the material says, else per pixel).', LOCAL_LIGHT_MODES, { labels: LOCAL_LIGHT_LABELS }),
    decalLayersField(false),
    seeThroughField(),
    // Absent = the project's Instance chunk size (32 m unless set).
    num('chunkSize', 'Chunk size', 'The copies are culled in chunks about this wide, each hidden when out of view (absent: the project\'s Instance chunk size). The draws stay one per mesh and level of the model.', { min: 1, max: 4096, step: 1, unit: 'm' }),
    // Off by default: a block straddling a switch point is then drawn by the draws of both levels (more vertex work).
    bool('lodPerCopy', 'Level per copy', 'Each copy picks its own level of detail by its own distance and size, instead of the level its block of copies picks at its centre: truer where a block spans a switch point, at more vertex work there (no more draws).', { default: false, omitDefault: true }),
    // Thinning is off unless densityMin is set (model-lod.ts): sets made before it existed keep every copy; the
    // scatter dialog makes new sets with it on.
    num('densityStart', 'Thinning starts at', `Copies start thinning out where they cover less than this share of the screen height (absent: ${INSTANCE_DENSITY_START_DEFAULT}).`, { min: INSTANCE_DENSITY_SIZE_MIN, max: 1, step: 0.001 }),
    num('densityEnd', 'Thinnest at', `Below this share of the screen height only the "Thinnest density" share of copies is drawn (absent: ${INSTANCE_DENSITY_END_DEFAULT}).`, { min: INSTANCE_DENSITY_SIZE_MIN, max: 1, step: 0.001 }),
    num('densityMin', 'Thinnest density', `The share of copies drawn where they are smallest (1 or absent: no thinning; new sets from the scatter dialog start at ${INSTANCE_DENSITY_MIN_NEW}).`, { min: 0, max: 1, step: 0.05 }),
    // Off unless set: an impostor's atlas is a share of the tier's `impostors` memory budget (low holds about four models').
    num('impostorSize', 'Impostor size', 'A copy smaller on screen than this share of the view\'s height is drawn as an octahedral impostor, one quad baked from the model, out to where the copies end by their size in the scene\'s voxel world, never past it (absent: its meshes all the way). Past the budget for impostors the far copies keep the model\'s last level and Problems says so.', { min: SCATTER_LIMITS.impostorSize.min, max: SCATTER_LIMITS.impostorSize.max, step: 0.005 }),
    instancePaintField,
  ]),
  add: { kind: 'tool', tool: 'instance brush or instance import' },
  handles: [],
  icon: 'instances',
  iconCount: { path: 'count', one: 'copy', many: 'copies' },
  excludes: [
    ...['box', 'model', 'sprite', 'collider', 'controller', 'modelAnimation', 'playerSpawn', 'light'].map((c) => ({ component: c, reason: 'an instance set is one model placed many times, with nothing of its own' })),
  ],
  prefab: false,
};

export const materials: ComponentDescriptor = {
  name: 'materials',
  label: 'Materials',
  tooltip: 'Which project material each of the object\'s materials uses ("*": all of them).',
  category: 'Rendering',
  value: map('materials', 'Materials', 'Material slot → project material.', 'Slot', ref('*', 'Material', 'A project material.', 'material'), { keyFormat: 'materialSlot', minEntries: 1, maxEntries: MAX_MATERIAL_SLOTS }),
  add: { kind: 'pick', value: {}, pick: ['*'] },
  handles: [],
  requiresAnyOf: { components: ['model', 'box', 'instances', 'spline'], reason: 'materials dress a model, a box, an instance set or a spline\'s mesh ("spline")' },
  excludes: [],
  prefab: true,
};

// Per-object overrides of graph-material parameters (extends the material mapping).
export const materialParams: ComponentDescriptor = {
  name: 'materialParams',
  label: 'Material parameters',
  tooltip: 'This object\'s values for the public parameters of its graph materials (the materials keep their own values elsewhere).',
  category: 'Rendering',
  value: map(
    'materialParams',
    'Material parameters',
    'Graph material → its overridden parameters.',
    'Material',
    map('*', 'Parameters', 'Parameter → value (only public parameters).', 'Parameter', json('*', 'Value', 'A value of the parameter\'s type (number, 2–4 numbers, "#rrggbb" or a texture asset id).', { typedBy: 'materialParameter' }), { keyFormat: 'identifier', minEntries: 1, maxEntries: MAX_MATERIAL_PARAMETERS }),
    { keyRef: 'material', minEntries: 1, maxEntries: MAX_MATERIAL_SLOTS },
  ),
  add: { kind: 'tool', tool: 'Materials section of the Inspector (override a public parameter)' },
  handles: [],
  requiresAnyOf: { components: ['model', 'box', 'instances', 'spline'], reason: 'material parameters belong to the materials of a model, a box, an instance set or a spline' },
  excludes: [],
  prefab: true,
};

// A visual effect played from the entity.
export const effectComponent: ComponentDescriptor = {
  name: 'effect',
  label: 'Effect',
  tooltip: 'Plays a visual effect (particles) from this object. Visual only: it never changes the game simulation.',
  category: 'Rendering',
  value: obj('effect', 'Effect', 'The effect and this object\'s values for its public parameters.', [
    ref('effectId', 'Effect', 'The project effect.', 'effect', { required: true }),
    bool('playOnStart', 'Play on start', 'Starts when the scene starts (off: a trigger or script plays it).', { default: true, omitDefault: true }),
    map('params', 'Parameters', 'Values for the effect\'s public parameters (absent: the effect\'s defaults).', 'Parameter', json('*', 'Value', 'A value of the parameter\'s type (a number, 3 numbers or "#rrggbb").', { typedBy: 'effectParameter' }), { keyFormat: 'identifier', maxEntries: EFFECT_LIMITS.parameters }),
    // triggers.
    signal('signal', 'Play on signal', 'Starts (or restarts) the effect when this signal is sent (a switch, trigger or script).'),
    signal('stopSignal', 'Stop on signal', 'Stops spawning when this signal is sent; living particles finish.'),
  ]),
  add: { kind: 'pick', value: {}, pick: ['effectId'] },
  handles: [],
  icon: 'effect',
  excludes: [],
  prefab: true,
};

export const fogVolume: ComponentDescriptor = {
  name: 'fogVolume',
  label: 'Fog volume',
  tooltip: 'A box of fog (mist in a valley, smoke in a room).',
  category: 'Rendering',
  value: obj('fogVolume', 'Fog volume', 'A fog box.', [
    vec3('size', 'Size', 'Width, height and depth.', { required: true, min: 0, minExclusive: true, max: 1000, step: 0.5, unit: 'm', default: [6, 3, 4], labels: ['w', 'h', 'd'], handle: 'box3' }),
    num('density', 'Density', 'How thick the fog is.', { required: true, min: 0, max: 1, step: 0.01, default: 0.25 }),
    color('color', 'Colour', 'The fog colour.', { required: true, default: '#dfe7ef' }),
    num('falloff', 'Soft edges', '0: a hard box, 1: fades from the centre.', { min: 0, max: 1, step: 0.05, default: 0.5 }),
    num('heightFalloff', 'Height falloff', 'How fast the fog thins with height above the bottom (0: even).', { min: 0, max: 10, step: 0.05, unit: '1/m', default: 0 }),
  ]),
  // A room-sized 6 × 3 × 4 m box of light grey-blue haze at a quarter density with soft edges — visible
  // at once, easy to resize; no setting assumed (valley mist, room smoke, steam).
  add: { kind: 'menu', value: { size: [6, 3, 4], density: 0.25, color: '#dfe7ef', falloff: 0.5 } },
  create: [{ label: 'Fog volume', menu: 'Light' }],
  icon: 'fog',
  handles: [{ kind: 'box3', label: 'Size', bind: { size: 'size' }, space: 'local' }],
  excludes: [],
  prefab: true,
  rules: ['At most 16 fog volumes per scene.'],
};

export const probeVolume: ComponentDescriptor = {
  name: 'probeVolume',
  label: 'Probe volume',
  tooltip: 'A box the earlier probe bake filled with light probes. Not read now: the live probes, and what Bake lighting saves of them, stand where the scene\'s geometry and rooms put them.',
  category: 'Rendering',
  value: obj('probeVolume', 'Probe volume', 'A box of light probes.', [
    vec3('size', 'Size', 'Width, height and depth (axis-aligned in the world).', { required: true, min: 0, minExclusive: true, max: 100000, step: 1, unit: 'm', default: [16, 6, 16], labels: ['w', 'h', 'd'], handle: 'box3' }),
    num('spacing', 'Spacing', 'Meters between probes horizontally (half that vertically near the bottom). Absent: the bake\'s spacing.', { min: PROBE_SPACING_MIN, max: PROBE_SPACING_MAX, step: 0.25, unit: 'm', default: DEFAULT_PROBE_SPACING }),
  ]),
  // A room-to-courtyard sized box: easy to see and resize over the part of a level that needs its own probes.
  add: { kind: 'menu', value: { size: [16, 6, 16] } },
  create: [{ label: 'Probe volume', menu: 'Light' }],
  icon: 'probes',
  handles: [{ kind: 'box3', label: 'Size', bind: { size: 'size' }, space: 'local' }],
  excludes: [],
  prefab: true,
};

// The behavior group an object's behavior belongs to (game modes tick groups).
export const behaviorGroupC: ComponentDescriptor = {
  name: 'behaviorGroup',
  label: 'Behavior group',
  tooltip: 'The group this object\'s behavior belongs to. A game mode lists the groups that tick while it is active; the others pause (their scripts do not run).',
  category: 'Scripting',
  value: obj('behaviorGroup', 'Behavior group', 'The group of this object\'s behavior.', [
    ref('group', 'Group', 'One of the project\'s behavior groups (Game modes panel).', 'behaviorGroup', { required: true }),
  ]),
  // The group is picked when the component is added (the project's first group as a start).
  add: { kind: 'pick', value: {}, pick: ['group'] },
  handles: [],
  excludes: [],
  prefab: true,
};

// One game mode (the Game modes panel edits it; setModes stores the whole list).
const MODE_TRANSITION_FIELDS: readonly FieldDescriptor[] = [
  enm('blend', 'Camera blend', 'How the view moves to the mode\'s camera (absent: the camera\'s own blend).', MODE_BLENDS),
  num('blendTime', 'Blend time', 'Seconds of the camera blend (absent: the camera\'s own).', { min: 0, max: MODE_LIMITS.blendTimeMax, step: 0.05, unit: 's' }),
  ref('fade', 'Fade document', 'A UI document shown from the switch for the fade time — its show and hide tweens are the fade.', 'uiDocument'),
  num('fadeTime', 'Fade time', 'Seconds the fade document stays.', { min: MODE_LIMITS.fadeTimeMin, max: MODE_LIMITS.fadeTimeMax, step: 0.05, unit: 's', default: MODE_DEFAULTS.fadeTime }),
];
export const MODE_ITEM: FieldDescriptor = obj('*', 'Game mode', 'One game mode.', [
  str('modeId', 'Id', 'Scripts (ctx.modes.switch) and UI mode actions name it.', { required: true, format: 'id', minLength: 1, maxLength: 64 }),
  str('name', 'Name', 'Shown in the editor and the Play toolbar.', { required: true, minLength: 1, maxLength: MODE_LIMITS.nameLength }),
  list('inputMaps', 'Input maps', 'The input maps active in the mode (absent: every map). Actions of other maps read as released.', ref('*', 'Map', 'gameplay, ui or one of the project\'s maps.', 'inputMap'), { unique: true }),
  entity('camera', 'Camera', 'A virtual camera that is live while the mode is, over the priorities (absent: the priority rule).', { component: 'virtualCamera', anyScene: true }),
  list('ui', 'UI documents', 'Shown while the mode is active, hidden when it ends.', ref('*', 'Document', 'A UI document.', 'uiDocument'), { unique: true }),
  list('groups', 'Ticking groups', 'The behavior groups whose scripts run (absent: every group). The other groups pause.', ref('*', 'Group', 'A behavior group.', 'behaviorGroup'), { unique: true }),
  enm('ungrouped', 'Ungrouped behaviors', 'Behaviors of objects without a behavior group.', MODE_UNGROUPED, { default: MODE_DEFAULTS.ungrouped }),
  bool('pause', 'Pause allowed', 'The engine pause (the pause key, a pause button) may be used in this mode.', { default: MODE_DEFAULTS.pause }),
  ref('pauseScreen', 'Pause screen', 'A UI document drawn while the game is paused in this mode (absent: the engine\'s pause panel).', 'uiDocument'),
  num('timeScale', 'Time scale', 'Simulation speed: fewer or more fixed steps per second (each step unchanged).', { min: MODE_LIMITS.timeScaleMin, max: MODE_LIMITS.timeScaleMax, step: 0.05, default: MODE_DEFAULTS.timeScale }),
  enm('physics', 'Physics', 'Physics, the character, movers and triggers step (run) or stand still (hold).', MODE_PHYSICS, { default: MODE_DEFAULTS.physics }),
  obj('enter', 'Transition in', 'How entering this mode looks (a script\'s switch may pass its own).', MODE_TRANSITION_FIELDS),
]);

/** One bone of the look-at chain: its name (picked from this object's model) and its turn limits. */
const LOOK_BONE = (key: string, label: string, tooltip: string, required: boolean) =>
  obj(key, label, tooltip, [
    str('bone', 'Bone', 'A bone (node) of this object\'s model (the list shows its nodes).', { required: true, ...NAME, format: 'ownBone' }),
    num('yaw', 'Yaw limit', 'How far it turns left or right.', { required: true, min: 0, max: LOOK_AT_LIMITS.yawMax, step: 5, unit: 'deg', default: 45 }),
    num('pitch', 'Pitch limit', 'How far it tilts up or down.', { required: true, min: 0, max: LOOK_AT_LIMITS.pitchMax, step: 5, unit: 'deg', default: 30 }),
  ], required ? { required: true } : {});

export const animator: ComponentDescriptor = {
  name: 'animator',
  label: 'Animator',
  tooltip: 'Plays the animations of the object\'s model or sprite with an animator controller (a state machine).',
  category: 'Animation',
  value: obj('animator', 'Animator', 'The controller and this object\'s starting parameter values.', [
    ref('controller', 'Controller', 'The animator controller: one whose states play a model\'s clips on a model, one whose states play a sprite\'s animations on a sprite.', 'animator', { required: true }),
    map('parameters', 'Parameters', 'Starting values for the controller\'s parameters (absent: the controller\'s defaults).', 'Parameter', json('*', 'Value', 'A number or true/false.', { typedBy: 'animatorParameter' }), { keyRef: 'animatorParameter', maxEntries: MAX_ANIMATOR_PARAMETERS }),
    num('startTime', 'Start time', 'Where the entry states start, in normalized time (0–1 of their length).', { min: 0, max: 1, step: 0.05, when: when('randomStart', false) }),
    bool('randomStart', 'Random start', 'Start at a random time from the game\'s seeded random numbers (the project\'s random seed and this object\'s id), so copies do not move in step and a replay starts them alike.', { default: false }),
    obj('lookAt', 'Look at', 'On a model: turns the head (and the neck and chest) toward a target after the clips pose them; scripts set the target and the weight (ctx.animator(id)?.setLookTarget / setLookWeight).', [
      LOOK_BONE('head', 'Head', 'The head bone: it ends facing the target (within the limits).', true),
      LOOK_BONE('neck', 'Neck', 'An optional neck bone that takes part of the turn.', false),
      LOOK_BONE('chest', 'Chest', 'An optional chest bone that takes part of the turn.', false),
      entity('target', 'Target', 'The object looked at (its origin; none: the point, or nothing).', { anyScene: true }),
      vec3('point', 'Point', 'A world position looked at when there is no target object.', { min: -LOOK_AT_LIMITS.pointMax, max: LOOK_AT_LIMITS.pointMax, step: 0.1, unit: 'm' }),
      num('weight', 'Weight', 'How much of the turn applies (0: the clip pose alone).', { min: 0, max: 1, step: 0.05, default: 1 }),
      ref('weightParameter', 'Weight parameter', 'A float parameter of the controller (0–1) the weight is multiplied by.', 'animatorParameter', { paramTypes: ['float'] }),
      num('turnSpeed', 'Turn speed', 'How fast the head turns to a new target and back.', { min: LOOK_AT_LIMITS.turnSpeedMin, max: LOOK_AT_LIMITS.turnSpeedMax, step: 10, unit: 'deg/s', default: LOOK_AT_LIMITS.turnSpeedDefault }),
    ]),
  ]),
  add: { kind: 'pick', value: {}, pick: ['controller'] },
  handles: [],
  requiresAnyOf: { components: ['model', 'sprite'], reason: 'an animator plays the object\'s model or sprite' },
  excludes: [],
  prefab: true,
};

export const mover: ComponentDescriptor = {
  name: 'mover',
  label: 'Mover',
  tooltip: 'Moves the object along waypoints (a moving platform, a door); with a collider it carries the player.',
  category: 'Gameplay',
  value: obj('mover', 'Mover', 'Waypoint movement.', [
    list('waypoints', 'Waypoints', '1–16 points, as offsets from where the object is placed (the start is not listed).', vec3('*', 'Point', 'An offset [x, y, z].', { min: -1000, max: 1000, step: 0.1, unit: 'm' }), { required: true, minItems: 1, maxItems: 16, handle: 'path', default: [[4, 0, 0]] }), // 4 m: a few character widths, visibly a trip
    num('speed', 'Speed', 'Travel speed.', { required: true, min: 0.01, max: 50, step: 0.1, unit: 'm/s', default: 2 }),
    enm('mode', 'Mode', 'Loop back to the start, go back and forth, or move once.', MOVER_MODES, { required: true, default: 'pingpong', labels: { pingpong: 'Back and forth' } }),
    num('wait', 'Wait', 'Pause at each point.', { min: 0, max: 60, step: 0.1, unit: 's', default: 0 }),
    // Gravity — constant acceleration from each point (the stretch takes as long as at its speed).
    enm('easing', 'Easing', 'Constant speed, smooth starts and stops, or gravity: from rest at each point, speeding up evenly until the next (each stretch takes as long as at its speed).', MOVER_EASINGS, { default: 'linear' }),
    signal('startOn', 'Start on signal', 'Wait for this signal before moving (absent: moves from the start).'),
    num('maxPush', 'Max push', 'The fastest it shoves a player out of its way (a safety limit that keeps the player out of the platform).', { ...BL.maxPush, step: 1, unit: 'm/s', default: BD.maxPush }),
    // A held mover stays where it is (it still collides and carries) until a script switches it on.
    bool('active', 'Moving', 'Off: it holds where it is (still solid) until a script, its start signal or its toggle signal moves it.', { default: true, omitDefault: true }),
    // More signals (seen one step after they are sent, like startOn).
    signal('stopOn', 'Stop on signal', 'This signal holds it where it is (still solid); its start or toggle signal moves it again.'),
    signal('toggleOn', 'Toggle on signal', 'This signal moves it if it is held, and holds it if it moves.'),
    signal('reverseOn', 'Reverse on signal', 'This signal turns it around, back the way it came (a finished once-mover goes back to its start).'),
    signal('returnOn', 'Return on signal', 'This signal sends it back to its start from wherever it is; its start signal then sends it out again, and wins when both come at once (a door that a plate holds open).', { when: when('mode', 'once') }),
  ], { rules: ['startOn, stopOn, toggleOn and returnOn name different signals.'] }),
  // A new mover goes 4 m sideways and back at 2 m/s (a brisk walk), pausing 0.5 s at each end (reads as a stop, not a bounce).
  add: { kind: 'menu', value: { waypoints: [[4, 0, 0]], speed: 2, mode: 'pingpong', wait: 0.5 } },
  // Placeholder boxes against the engine's default 1.8 m character: a 2 m platform to stand on and a 3 m door
  // to walk through (it rises 3 m when "open" is sent — the switch's default signal); each with its box collider.
  create: [
    { label: 'Moving platform', menu: 'Gameplay', box: { size: [2, 0.4, 2], color: '#c9a36a' }, with: { collider: { shape: { type: 'box', hx: 1, hy: 0.2, hz: 1 } } } },
    { label: 'Door (opens on "open")', name: 'Door', menu: 'Gameplay', box: { size: [0.6, 3, 2], color: '#7a5230' }, value: { waypoints: [[0, 3, 0]], speed: 3, mode: 'once', startOn: 'open' }, with: { collider: { shape: { type: 'box', hx: 0.3, hy: 1.5, hz: 1 } } } },
  ],
  icon: 'mover',
  handles: [{ kind: 'path', label: 'Waypoints', bind: { points: 'waypoints' }, space: 'local', loop: when('mode', 'loop') }],
  excludes: [{ component: 'controller', reason: 'the player moves by input, not along waypoints' }, { component: 'socketAttach', reason: 'a socket poses the object every step; a mover follows its waypoints' }, { component: 'patrol', reason: 'a mover and a patrol would both move it' }, { component: 'gravity', reason: 'a mover sets its position itself' }, { component: 'netTransform', reason: 'a mover and its server would both move it' }, { component: 'physicsBody', reason: 'a mover follows its waypoints, whatever is in its way' }, heldInViewExcludes('mover'), walkerExcludes('mover')],
  prefab: true,
};

export const trigger: ComponentDescriptor = {
  name: 'trigger',
  label: 'Trigger',
  tooltip: 'Sends a signal when the player enters an area (a box, a sphere or a capsule; a [w, h] box is as deep as it is wide, a circle a sphere).',
  category: 'Gameplay',
  value: obj('trigger', 'Trigger', 'An area that emits signals.', [
    enm('shape', 'Shape', 'A box, a circle (the sphere of its radius), a sphere or a capsule.', TRIGGER_SHAPES, { default: 'box' }),
    // The depth (d) is the third component (absent: as deep as it is wide).
    vec3('size', 'Size', 'Width, height and depth of the box (absent depth: the width).', { required: true, when: when('shape', 'box'), min: 0.05, max: 500, step: 0.1, unit: 'm', default: [2, 2], labels: ['w', 'h', 'd'], handle: 'box2', optionalLast: true }),
    num('radius', 'Radius', 'Radius of the circle or sphere.', { required: true, when: when('shape', 'circle', 'sphere'), min: TRIGGER_RADIUS.min, max: TRIGGER_RADIUS.max, step: 0.05, unit: 'm', default: 1, handle: 'radius' }),
    num('radius', 'Radius', 'Radius of the capsule.', { required: true, when: when('shape', 'capsule'), min: TRIGGER_RADIUS.min, max: TRIGGER_RADIUS.max, step: 0.05, unit: 'm', default: 0.5, handle: 'capsule' }),
    num('height', 'Height', 'The capsule\'s total height along the object\'s Y (end caps included; at least twice the radius).', { required: true, when: when('shape', 'capsule'), min: TRIGGER_HEIGHT.min, max: TRIGGER_HEIGHT.max, step: 0.05, unit: 'm', default: 2, handle: 'capsule' }),
    signal('signal', 'Signal', 'Sent when the player enters.', { required: true, default: 'trigger' }),
    signal('exitSignal', 'Exit signal', 'Sent when the player leaves (absent: none).'),
    enm('mode', 'Mode', 'Enter: once per entry. Stay: every step while inside.', TRIGGER_MODES, { default: 'enter' }),
    bool('once', 'Once', 'Only the first time.', { default: false }),
    // The generic scene exit — a trigger that moves the character to another scene.
    obj('sceneTransition', 'Scene transition', 'Entering loads a scene and moves the character to a spawn in it (absent: no transition).', [
      scene('scene', 'Load scene', 'The scene loaded when the character enters.', { required: true }),
      entity('spawn', 'Arrive at', 'The player spawn the character is moved to once the scene is loaded (in that scene or this one; absent: it stays where it is).', { component: 'playerSpawn', anyScene: true }),
      list('unload', 'Unload scenes', 'Scenes unloaded once the loaded scene is in (they stay in view until then).', scene('*', 'Scene', 'A scene to unload.'), { maxItems: MAX_TRANSITION_UNLOADS, unique: true }),
      // An optional fade over the swap.
      num('fade', 'Fade', 'Seconds the view fades out before the swap and back in after it (absent or 0: no fade; the old scene stays in view until the new one is drawn).', { min: 0, max: MAX_TRANSITION_FADE, step: 0.05 }),
      color('fadeColor', 'Fade colour', 'The colour the view fades to (absent: black).'),
    ]),
  ]),
  // A 2 m square (the default 1.8 m character fits inside) sending the neutral signal name "trigger".
  add: { kind: 'menu', value: { size: [2, 2], signal: 'trigger' } },
  // A 2 m cube, a 1 m sphere and a 2 m capsule — the default 1.8 m character fits in each.
  presets: [
    { label: 'Box', value: { size: [2, 2, 2], signal: 'trigger' } },
    { label: 'Sphere', value: { shape: 'sphere', radius: 1, signal: 'trigger' } },
    { label: 'Capsule', value: { shape: 'capsule', radius: 0.5, height: 2, signal: 'trigger' } },
  ],
  // An area, and an area that moves the character to another scene (its first spawn picked in the Inspector).
  create: [
    { label: 'Trigger', menu: 'Gameplay', value: { size: [2, 2, 2], signal: 'trigger' } },
    { label: 'Scene transition', menu: 'Gameplay', value: { size: [2, 2, 2], signal: 'transition', sceneTransition: { scene: '' } }, otherScene: ['sceneTransition/scene'] },
  ],
  icon: 'sensor',
  handles: [
    { kind: 'box2', label: 'Size', bind: { size: 'size' }, space: 'local', when: when('shape', 'box') },
    { kind: 'radius', label: 'Radius', bind: { radius: 'radius' }, space: 'local', when: when('shape', 'circle') },
    // The 3D areas turn with the object (its own rotation; a trigger ignores scale).
    { kind: 'radius', label: 'Sphere radius', bind: { radius: 'radius' }, space: 'local', when: when('shape', 'sphere'), follows: 'rotation' },
    { kind: 'capsule', label: 'Capsule', bind: { radius: 'radius', height: 'height' }, space: 'local', when: when('shape', 'capsule'), follows: 'rotation' },
  ],
  excludes: [],
  prefab: true,
};

export const switchC: ComponentDescriptor = {
  name: 'switch',
  label: 'Switch',
  tooltip: 'A lever or button (interact) or a pressure plate (stand) that sends a signal.',
  category: 'Gameplay',
  value: obj('switch', 'Switch', 'A switch.', [
    enm('mode', 'Mode', 'Interact: press its action nearby. Stand: step on it.', SWITCH_MODES, { required: true, default: 'interact' }),
    signal('signal', 'Signal', 'Sent when used.', { required: true, default: 'open' }),
    vec3('size', 'Size', 'The area the player must be in: width, height (and depth; absent: the width), centred on the object and turned with it.', { required: true, min: 0.05, max: 100, step: 0.1, unit: 'm', default: [1, 1], labels: ['w', 'h', 'd'], handle: 'box2', optionalLast: true }),
    bool('once', 'Once', 'Only the first time.', { default: false }),
    // The input action that works an interact switch (absent: interact).
    str('action', 'Action', 'The input action pressed nearby to use it.', { ...ACTION_NAME, when: when('mode', 'interact'), default: SWITCH_DEFAULT_ACTION }),
  ]),
  // A 1 m square pressed with the interact action, sending "open" (the door preset waits for it).
  add: { kind: 'menu', value: { mode: 'interact', signal: 'open', size: [1, 1] } },
  // A 0.6 m pad.
  create: [{ label: 'Switch', menu: 'Gameplay', box: { size: [0.6, 0.2, 0.6], color: '#d9534f' } }],
  icon: 'switch',
  handles: [{ kind: 'box2', label: 'Size', bind: { size: 'size' }, space: 'local' }],
  excludes: [],
  prefab: true,
};

export const health: ComponentDescriptor = {
  name: 'health',
  label: 'Health',
  // Any object's health; scripts take and give it (ctx.health) and read its damaged/died events.
  tooltip: 'The object\'s health (any object): scripts damage and heal it and hear when it is damaged or reaches 0; a hitbox with damage takes some on contact.',
  category: 'Gameplay',
  value: obj('health', 'Health', 'Health.', [
    int('max', 'Maximum', 'The most health it can have.', { required: true, min: 1, max: 1000, default: 3 }),
    int('start', 'Start', 'Health at the start of a run (absent: the maximum).', { min: 1, max: 1000 }),
  ], { rules: ['start ≤ max'] }),
  // 3 hits (the common small health pool).
  add: { kind: 'menu', value: { max: 3 } },
  // A 1 m box that can be damaged (scripts or a hitbox with damage take its health).
  create: [{ label: 'Object with health', menu: 'Gameplay', box: { size: [1, 1, 1], color: '#b0b7c3' }, value: { max: 3 } }],
  icon: 'health',
  handles: [],
  excludes: [],
  prefab: true,
};

// ---- Generic primitives -------------------------------------------------

const PD = PRIMITIVE_DEFAULTS;
const PL = PRIMITIVE_LIMITS;

export const collectible: ComponentDescriptor = {
  name: 'collectible',
  label: 'Collectible',
  tooltip: 'The character touching it adds an amount to a named counter; it hides, sends a signal and may come back after a while.',
  category: 'Gameplay',
  value: obj('collectible', 'Collectible', 'Adds to a counter when touched.', [
    str('counter', 'Counter', 'The counter it adds to (any name: a letter or _, then letters, digits or _).', { required: true, format: 'counter', minLength: 1, maxLength: 32, default: 'items' }),
    num('amount', 'Amount', 'Added to the counter when collected (negative takes away).', { ...PL.amount, step: 1, default: PD.collectibleAmount }),
    // Its depth (d): absent, the width.
    vec3('size', 'Size', 'The area that collects it: width, height and depth (absent: the width).', { min: PL.size.min, max: PL.size.max, step: 0.05, unit: 'm', default: [...PD.collectibleSize], labels: ['w', 'h', 'd'], handle: 'box2', optionalLast: true }),
    signal('onCollect', 'On collect', 'A signal sent when it is collected (absent: none).'),
    num('respawn', 'Comes back after', 'Seconds until it comes back after being collected (0: never).', { ...PL.respawn, step: 0.5, unit: 's', default: 0 }),
  ]),
  // A neutral counter name; one of something over the default 1 m area.
  add: { kind: 'menu', value: { counter: 'items' } },
  // A 0.4 m token (small enough to read as an item next to the default 1.8 m character).
  create: [{ label: 'Collectible', menu: 'Gameplay', box: { size: [0.4, 0.4, 0.4], color: '#f2c230' } }],
  icon: 'collectible',
  handles: [{ kind: 'box2', label: 'Size', bind: { size: 'size' }, space: 'local' }],
  excludes: [{ component: 'controller', reason: 'the character collects; it is not collected' }],
  prefab: true,
};

export const patrol: ComponentDescriptor = {
  name: 'patrol',
  label: 'Patrol',
  tooltip: 'Walks by itself: along waypoints, or straight ahead turning around at walls and ledges.',
  category: 'Gameplay',
  value: obj('patrol', 'Patrol', 'Walks by itself.', [
    enm('mode', 'Mode', 'Waypoints: along points placed from where it starts. Edges: straight ahead, turning at a wall or a ledge.', PATROL_MODES, { required: true, default: 'edges', labels: { waypoints: 'Waypoints', edges: 'Edge to edge' } }),
    list('waypoints', 'Waypoints', '1–16 points, as offsets from where the object is placed (the start is not listed).', vec3('*', 'Point', 'An offset [x, y, z].', { min: -1000, max: 1000, step: 0.1, unit: 'm' }), { required: true, when: when('mode', 'waypoints'), minItems: 1, maxItems: 16, handle: 'path', default: [[4, 0, 0]] }),
    bool('loop', 'Loop', 'From the last point straight back to the start (off: back and forth).', { when: when('mode', 'waypoints'), default: false }),
    num('speed', 'Speed', 'Walking speed.', { required: true, ...PL.speed, step: 0.1, unit: 'm/s', default: 1.5 }),
    num('wait', 'Wait', 'Pause at each waypoint, or after turning around.', { ...PL.wait, step: 0.1, unit: 's', default: 0 }),
    vec3('direction', 'Start direction', 'The way it starts walking along the ground (with a y part it moves up or down and does not look for ledges).', { when: when('mode', 'edges'), min: -1, max: 1, step: 0.1, default: [...PD.patrolDirection], nonZero: true, handle: 'direction' }),
    vec3('size', 'Body', 'Its body, centred on its position: width, height (and depth in 3D); the probes look from its front and underside. Absent on a character body: that body.', { when: when('mode', 'edges'), min: PL.size.min, max: PL.size.max, step: 0.05, unit: 'm', default: [...PD.patrolSize], labels: ['w', 'h', 'd'], handle: 'box2', optionalLast: true }),
    num('wallProbe', 'Wall probe', 'How far past its front it looks for a wall to turn at.', { group: 'Probes', when: when('mode', 'edges'), ...PL.wallProbe, step: 0.01, unit: 'm', default: PD.wallProbe }),
    num('ledgeProbe', 'Ledge probe', 'How far down, from 0.1 m above its underside, it looks for floor just past its front (0.4: a drop deeper than 0.3 m is a ledge).', { group: 'Probes', when: when('mode', 'edges'), ...PL.ledgeProbe, step: 0.05, unit: 'm', default: PD.ledgeProbe }),
  ]),
  // 1.5 m/s: an unhurried walk; edge to edge needs no further setup.
  add: { kind: 'menu', value: { mode: 'edges', speed: 1.5 } },
  // A 0.8 m body walking edge to edge.
  create: [{ label: 'Patrolling object', menu: 'Gameplay', box: { size: [0.8, 0.8, 0.8], color: '#8e3fb0' } }],
  icon: 'patrol',
  presets: [
    { label: 'Edge to edge', value: { mode: 'edges', speed: 1.5 } },
    { label: 'Waypoints', value: { mode: 'waypoints', waypoints: [[4, 0, 0]], speed: 1.5 } },
  ],
  handles: [
    { kind: 'path', label: 'Waypoints', bind: { points: 'waypoints' }, space: 'local', when: when('mode', 'waypoints'), loop: when('loop', true) },
    { kind: 'box2', label: 'Body', bind: { size: 'size' }, space: 'local', when: when('mode', 'edges') },
    { kind: 'direction', label: 'Start direction', bind: { direction: 'direction' }, space: 'local', when: when('mode', 'edges') },
  ],
  excludes: [
    { component: 'controller', reason: 'the character moves by input, not by itself' },
    { component: 'mover', reason: 'a mover and a patrol would both move it' },
    { component: 'collider', reason: TAKES_NONE('a patroller'), unless: 'characterBody' },
    { component: 'netTransform', reason: 'a patrol and its server would both move it' },
    heldInViewExcludes('patrol'),
  ],
  prefab: true,
};

// ---- Climb volumes and gravity bodies --------------------------------

export const climbVolume: ComponentDescriptor = {
  name: 'climbVolume',
  label: 'Climb volume',
  tooltip: 'A box the character climbs in (a ladder, a vine, a net, a climbing wall): up/down moves it along the box\'s up axis, sideways across it, at its climb speed and without gravity; jump or moving out leaves.',
  category: 'Gameplay',
  value: obj('climbVolume', 'Climb volume', 'Climbed in.', [
    // Its depth (d): absent, the width. It turns with the object (its +Y is "up").
    vec3('size', 'Size', 'Width, height and depth (absent: the width), centred on the object and turned with it.', { required: true, min: PL.size.min, max: PL.size.max, step: 0.05, unit: 'm', default: [1, 4], labels: ['w', 'h', 'd'], handle: 'box2', optionalLast: true }),
  ]),
  // 1 m wide and 4 m tall: a ladder up one storey (about 3 m) and a little over the top, for the default 1.8 m character.
  add: { kind: 'menu', value: { size: [1, 4] } },
  create: [
    { label: 'Climb volume', menu: 'Gameplay', value: { size: [1, 4, 1] } },
  ],
  icon: 'sensor',
  handles: [{ kind: 'box2', label: 'Size', bind: { size: 'size' }, space: 'local', follows: 'rotation' }],
  excludes: [{ component: 'controller', reason: 'the character climbs in a climb volume; it is not one' }],
  prefab: true,
};

export const gravityC: ComponentDescriptor = {
  name: 'gravity',
  label: 'Gravity',
  tooltip: 'The object (not a character: a patroller, an item) falls under the project\'s gravity until its body rests on a collider below it, and falls again when the floor goes.',
  category: 'Gameplay',
  value: obj('gravity', 'Gravity', 'Falls onto colliders.', [
    num('scale', 'Scale', 'Multiplies the project gravity (0: it does not fall).', { ...GRAVITY_SCALE, step: 0.1, unit: '×', default: 1 }),
    vec3('size', 'Body', 'Its body, centred on its position: width, height (and depth in 3D); its underside rests on the floor. Absent on a character body: that body.', { min: PL.size.min, max: PL.size.max, step: 0.05, unit: 'm', default: [...PD.patrolSize], labels: ['w', 'h', 'd'], handle: 'box2', optionalLast: true }),
  ]),
  // The project's gravity on a 1 m body (a patroller's default body).
  add: { kind: 'menu', value: {} },
  handles: [{ kind: 'box2', label: 'Body', bind: { size: 'size' }, space: 'local' }],
  excludes: [
    { component: 'controller', reason: 'the character falls under its own controller' },
    { component: 'mover', reason: 'a mover sets its position itself' },
    { component: 'collider', reason: TAKES_NONE('a gravity body'), unless: 'characterBody' },
    { component: 'netTransform', reason: 'its server sets its height' },
    heldInViewExcludes('gravity'),
  ],
  prefab: true,
};

export const hitbox: ComponentDescriptor = {
  name: 'hitbox',
  label: 'Hitbox',
  tooltip: 'An area whose contacts with other hitboxes and the character are events for scripts (the other object and the contact normal); may take health on contact.',
  category: 'Gameplay',
  value: obj('hitbox', 'Hitbox', 'Contact events.', [
    enm('shape', 'Shape', 'A box or a sphere.', HITBOX_SHAPES, { default: 'box' }),
    vec3('size', 'Size', 'Width, height and depth (absent: the width).', { required: true, when: when('shape', 'box'), min: PL.size.min, max: PL.size.max, step: 0.05, unit: 'm', default: [1, 1], labels: ['w', 'h', 'd'], handle: 'box2', optionalLast: true }),
    num('radius', 'Radius', 'Radius of the sphere (or circle).', { required: true, when: when('shape', 'sphere'), ...PL.radius, step: 0.05, unit: 'm', default: 0.5, handle: 'radius' }),
    int('damage', 'Damage', 'Health a new contact takes from the other object (its own health, or its nearest parent\'s; 0: none).', { ...PL.damage, default: 0 }),
  ]),
  // A 1 m box: about a person-sized object's reach.
  add: { kind: 'menu', value: { size: [1, 1] } },
  create: [
    { label: 'Hitbox', menu: 'Gameplay', value: { size: [1, 1, 1] } },
  ],
  icon: 'hitbox',
  // A 1 m box and a 0.5 m sphere.
  presets: [
    { label: 'Box', value: { size: [1, 1, 1] } },
    { label: 'Sphere', value: { shape: 'sphere', radius: 0.5 } },
  ],
  handles: [
    { kind: 'box2', label: 'Size', bind: { size: 'size' }, space: 'local', when: when('shape', 'box') },
    { kind: 'radius', label: 'Radius', bind: { radius: 'radius' }, space: 'local', when: when('shape', 'sphere') },
  ],
  excludes: [],
  prefab: true,
};

export const audioSource: ComponentDescriptor = {
  name: 'audioSource',
  label: 'Audio source',
  tooltip: 'A looping sound here, louder as the player comes near (along X), or panned around the camera (the project\'s Audio sources setting; 3D projects).',
  category: 'Audio',
  value: obj('audioSource', 'Audio source', 'A positional loop.', [
    asset('assetId', 'Sound', 'An audio asset (any length: short sounds, music, ambience).', ['audio'], { required: true }),
    num('volume', 'Volume', 'Volume at full strength.', { required: true, min: 0, max: 1, step: 0.05, default: 0.8 }),
    num('range', 'Range', 'Heard within this distance (full volume within a quarter of it). Panned: its max distance.', { required: true, min: 0.5, max: 500, step: 0.5, unit: 'm', default: 12, handle: 'radius' }),
    // The panner model's distance fade (the project's Audio sources setting; 3D projects by default).
    enm('distanceModel', 'Distance model', 'Panned: how the volume falls with distance — linear (silent at the range), inverse or exponential (natural falloff, quieter but never silent within the range).', ['linear', 'inverse', 'exponential'], { default: 'linear', group: 'Panned' }),
    num('refDistance', 'Full volume within', 'Panned: full volume within this distance (absent: a quarter of the range).', { min: 0.01, max: 500, step: 0.25, unit: 'm', default: 3, group: 'Panned' }),
    num('rolloff', 'Rolloff', 'Panned: how fast the volume falls (1: the model\'s natural rate).', { min: 0, max: 10, step: 0.1, default: 1, group: 'Panned' }),
    num('muffle', 'Muffle', 'Panned: always this muffled, 0 never. Absent: by the walls between it and the listener.', { min: 0, max: 1, step: 0.05, group: 'Panned' }),
    num('echo', 'Echo', 'Panned: how much of it the listener\'s room echoes (0: none).', { min: 0, max: 1, step: 0.05, default: 1, group: 'Panned' }),
  ]),
  // 0.8 volume (headroom under the effects) heard within 12 m (about a screen width at the default camera).
  add: { kind: 'pick', value: { volume: 0.8, range: 12 }, pick: ['assetId'] },
  icon: 'audio',
  handles: [{ kind: 'radius', label: 'Range', bind: { radius: 'range' }, space: 'local', along: 'x' }],
  excludes: [],
  prefab: true,
};

export const faceMovement: ComponentDescriptor = {
  name: 'faceMovement',
  label: 'Face movement',
  tooltip: 'Turns this model to face where its parent (or, at the top, itself) is going: to one of two yaws by the side it moves to, or toward its motion in any direction.',
  category: 'Animation',
  value: obj('faceMovement', 'Face movement', 'Yaw from the motion.', [
    // `velocity` faces the horizontal motion in any direction (3D too); `sides` (absent) picks one of two yaws by the sign of X.
    enm('mode', 'Mode', 'Sides: one yaw moving right, another moving left. Velocity: faces the way it moves, in any direction.', FACE_MOVEMENT_MODES, { default: 'sides', omitDefault: true, labels: { sides: 'Two sides', velocity: 'Face velocity' } }),
    num('yawRight', 'Yaw moving right', 'Rotation about +Y while the parent moves right.', { required: true, when: when('mode', 'sides'), min: -360, max: 360, step: 5, unit: 'deg', default: 90 }),
    num('yawLeft', 'Yaw moving left', 'Rotation about +Y while the parent moves left.', { required: true, when: when('mode', 'sides'), min: -360, max: 360, step: 5, unit: 'deg', default: -90 }),
    num('yawOffset', 'Yaw offset', 'Added to the motion\'s yaw (0: the model is authored facing +Z).', { when: when('mode', 'velocity'), min: -360, max: 360, step: 5, unit: 'deg', default: 0 }),
    num('turnSeconds', 'Turn time', 'Time to turn around (a half turn).', { min: 0, max: 5, step: 0.01, unit: 's', default: 0.12 }),
  ]),
  // A model authored facing +Z turns ±90° to face +X / −X, turning around in 0.12 s (quick, still visible).
  add: { kind: 'menu', value: { yawRight: 90, yawLeft: -90, turnSeconds: 0.12 } },
  presets: [
    { label: 'Two sides', value: { yawRight: 90, yawLeft: -90, turnSeconds: 0.12 } },
    // A model authored facing +Z faces its motion (a 3D walker, a top-down character).
    { label: 'Face velocity', value: { mode: 'velocity', turnSeconds: 0.12 } },
  ],
  handles: [],
  excludes: [{ component: 'physicsBody', reason: 'physics turns it' }, heldInViewExcludes('faceMovement')],
  prefab: true,
};

// ---- Networked objects ------------------------------------------------

const NTD = NET_TRANSFORM_DEFAULTS;
const NTL = NET_TRANSFORM_LIMITS;

export const netObject: ComponentDescriptor = {
  name: 'netObject',
  label: 'Network object',
  tooltip: "The object's network identity: an id the game's server knows it by, inside a space (an endpoint, or a set of objects the game names). Scripts find it by the pair (ctx.net.objects.find).",
  category: 'Scripting',
  value: obj('netObject', 'Network object', 'A network id in a space.', [
    // A space is named as an endpoint id is (lower-case letters, digits, _ and -).
    str('space', 'Space', "The space its id is unique in: an endpoint id (its server's clock times its snapshots and paths) or a name for a set of objects.", { required: true, format: 'identifier', minLength: 1, maxLength: 32, default: 'game' }),
    int('netId', 'Network id', 'Its id in the space (0–4294967295); two loaded objects with one id in a space: the second is refused.', { required: true, min: 0, max: NET_ID_MAX, default: 0 }),
  ]),
  // The endpoint id a project's first connection is usually given, and id 0.
  add: { kind: 'menu', value: { space: 'game', netId: 0 } },
  handles: [],
  excludes: [],
  prefab: true,
};

export const netTransform: ComponentDescriptor = {
  name: 'netTransform',
  label: 'Network transform',
  tooltip: "The engine moves the object from its server: snapshots drawn a little behind the server's clock, or a path followed at a speed from a start time (ctx.net.objects.snapshots / paths).",
  category: 'Scripting',
  value: obj('netTransform', 'Network transform', 'Moved by its server.', [
    num('delay', 'Draw delay', "How far behind the server's clock its snapshots are drawn (two snapshots of the server's rate keeps it between two).", { ...NTL.delay, step: 0.01, unit: 's', default: NTD.delay }),
    num('extrapolate', 'Extrapolate', 'How long past its newest snapshot it carries on at its last velocity before it stops.', { ...NTL.extrapolate, step: 0.01, unit: 's', default: NTD.extrapolate }),
    num('snap', 'Snap distance', 'Two snapshots further apart than this are a jump (a teleport): it is not slid across.', { ...NTL.snap, step: 0.5, unit: 'm', default: NTD.snap }),
    bool('ground', 'Stand on the ground', "It stands on the world's surface under it: a path's points, its snapshots and its predicted moves (a server's flat positions follow the terrain).", { default: NTD.ground }),
    // Named as an animator parameter is; "" feeds none.
    str('speedParam', 'Speed parameter', "The animator's float parameter that gets its ground speed (m/s) every step, on it and its children (empty: none).", { maxLength: 64, default: NTD.speedParam, group: 'Animator' }),
    str('movingParam', 'Moving parameter', "The animator's bool parameter that says whether it moves (empty: none).", { maxLength: 64, default: NTD.movingParam, group: 'Animator' }),
    bool('predict', 'Predict', 'The object the local player drives: the game\'s predicted moves (ctx.net.objects.predict) move it in the step they are given, and its server corrects it.', { default: NTD.predict, group: 'Prediction' }),
    num('correctDistance', 'Correct within', 'An error its server finds up to this far is corrected smoothly; past it the object is put where the server says at once.', { ...NTL.correctDistance, step: 0.1, unit: 'm', default: NTD.correctDistance, group: 'Prediction' }),
    num('correctTime', 'Correction time', 'How long a smooth correction takes.', { ...NTL.correctTime, step: 0.05, unit: 's', default: NTD.correctTime, group: 'Prediction' }),
  ]),
  add: { kind: 'menu', value: {} },
  handles: [],
  requiresAnyOf: { components: ['netObject'], reason: 'it moves an object with a network identity' },
  excludes: [
    { component: 'controller', reason: 'the character moves by input, not by its server' },
    { component: 'mover', reason: 'a mover and its server would both move it' },
    { component: 'patrol', reason: 'a patrol and its server would both move it' },
    { component: 'gravity', reason: 'its server sets its height' },
    { component: 'physicsBody', reason: 'its server moves it, not physics' },
    heldInViewExcludes('netTransform'),
    walkerExcludes('netTransform'),
  ],
  prefab: true,
};

// ---- the entity's own fields ------------------------------------------------------

export const ENTITY: ObjectFieldDescriptor = obj('entity', 'Object', 'An object in a scene.', [
  str('id', 'Id', 'The stable object id.', { ...ID, required: true, readOnly: true }),
  str('name', 'Name', 'The name shown in the Hierarchy.', NAME),
  entity('parentId', 'Parent', 'The parent object (none: a scene root).', { nullable: true, default: null }),
  str('parentPart', 'Parent part', "Under a linked copy: the path of the copy's part this object hangs from (none: the copy's root).", { readOnly: true }),
  bool('active', 'Active', 'Inactive objects are not in the game (an object a script switches off stays loaded but is not drawn, collides with nothing, fires no trigger and does not tick).', { default: true, omitDefault: true }),
  // The stored value is how the object starts; scripts, timelines and collectibles show and hide it while the game runs.
  bool('visible', 'Visible', 'Drawn (with its children, their lights and effects). Off: the object starts hidden until a script or a timeline shows it; it still collides, triggers and ticks while hidden.', { default: true, omitDefault: true }),
  bool('locked', 'Locked', 'Cannot be selected in the Scene view.', { default: false, omitDefault: true }),
  bool('static', 'Static', 'Never moves (baked lighting, cheaper rendering).', { default: false, omitDefault: true }),
  bool('keepLoaded', 'Keep loaded', 'Survives scene changes (with its children and scripts): loading, unloading or reloading its scene, or loading a save, never destroys it. On a root object (or one in folders).', { default: false, omitDefault: true }),
  int('tags', 'Tags', 'The tag bits (a 32-bit mask of the project\'s tags).', { min: 0, max: 0xffffffff, default: 0, omitDefault: true }),
  { type: 'components', key: 'components', label: 'Components', tooltip: 'What the object is and does.', required: true, allowed: [] },
]);