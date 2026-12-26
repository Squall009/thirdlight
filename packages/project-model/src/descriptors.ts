/**
 * The component and content descriptor registry.
 *
 * One table, pure data, that says for every entity component and every
 * content block what its fields are: type, unit, range and step, default,
 * group, label, tooltip, when a field applies, and which Scene-view handle
 * edits it. The generic Inspector builds its sections from it, the
 * handle system finds its handles in it, MCP and the editor read it
 * over `queryGameConfig` (the editor may import project-model types only).
 *
 * The validators stay the rules; this table describes them. A unit test
 * (`descriptors.test.ts`) probes every validator with each descriptor's
 * values — min/max accepted, just outside refused, every enum value, every
 * required field — and checks that no field a validator knows lacks a
 * descriptor.
 *
 * Shape conventions:
 * - Every component and content block is one root `FieldDescriptor` (`value`),
 *   usually an `object` whose `fields` are the stored keys.
 * - `when` makes a field apply only for some values of a sibling (`key`) or,
 *   with `../key`, of a field of the enclosing object; conditions compare the
 *   sibling's effective value (its `default` when it is absent). A list of
 *   conditions must all hold. Outside its condition a field is not shown and
 *   the engine ignores it (the validator may refuse it).
 * - The same key may appear more than once in one `fields` list with
 *   conditions that never hold together (a light's `intensity` is in candela
 *   for point and spot lights, a plain factor otherwise).
 * - `default` is the value the engine uses when an optional field is absent
 *   (or, for a required field, a neutral starting value). `omitDefault`
 *   fields are stored only when they differ from their default.
 * - `readOnly` fields are written by a tool (the importer, a bake, the
 *   behavior compiler, a prefab capture), shown but not edited field by field.
 * - Handles are listed per component with the fields they edit, by role
 *   (see `HANDLE_ROLES`); the edited field also names its handle kind.
 *
 * Pure: no I/O, no three.js, no UI code.
 */

import { UI_DESCRIPTORS } from './ui-descriptors';
import { spline } from './spline-descriptor';
import { decal } from './decal-descriptor';
import { vertexPaint } from './vertex-paint-descriptor';
import { windZone } from './wind-descriptor';
import { interactor } from './interactor-descriptor';
import { characterBody } from './character-body-descriptor';
import { walker } from './walker-descriptor';
import { senses } from './senses-descriptor';
import { physicsBody } from './physics-body-descriptor';
import { voxelPortal } from './voxel-portal-descriptor';
import { voxelWorld } from './voxel-world-descriptor';
import { voxelStructure } from './voxel-structure-descriptor';
import { waterBody } from './water-body-descriptor';
import { fogBody } from './fog-body-descriptor';
import { parts } from './parts-descriptor';
import { sprite } from './sprite-descriptor';
import { climbable, ledge } from './descriptor-climb';
import { viewAttach } from './view-attach-descriptor';
import { sharing } from './sharing-descriptor';
import { SPRITE_LOOK_FIELDS } from './sprite';
import { COMPONENT_ICONS, type ComponentDescriptor, type DescriptorRegistry, type FieldDescriptor, HANDLE_KINDS, HANDLE_ROLES, type ObjectFieldDescriptor } from './descriptor-types';
import { animator, audioSource, behavior, behaviorGroupC, box, cameraPath, cameraRegion, climbVolume, collectible, collider, controller, effectComponent, ENTITY, faceMovement, fogVolume, folder, gravityC, health, hitbox, instances, light, materialParams, materials, model, modelAnimation, mover, netObject, netTransform, patrol, playerSpawn, prefab, probeVolume, socketAttach, surface, switchC, transform, trigger, virtualCamera } from './descriptor-components';
import { CONTENT, SCENE_ENVIRONMENT } from './descriptor-content';
import { deepFreeze } from '@thirdlight/shared';
export { HANDLE_KINDS, HANDLE_ROLES, ASSET_KINDS, IMPORT_EXTENSIONS, importKindOf, COMPONENT_ICONS } from './descriptor-types';
export type { DescriptorJson, DescriptorScalar, DescriptorUnit, HandleKind, DescriptorAssetKind, DescriptorRefTarget, DescriptorStringFormat, FieldCondition, NumberFieldDescriptor, IntFieldDescriptor, BoolFieldDescriptor, EnumOption, EnumFieldDescriptor, VecFieldDescriptor, QuatFieldDescriptor, ColorFieldDescriptor, AssetRefFieldDescriptor, EntityRefFieldDescriptor, SceneRefFieldDescriptor, RefFieldDescriptor, SignalFieldDescriptor, StringFieldDescriptor, ObjectFieldDescriptor, ListFieldDescriptor, MapFieldDescriptor, ComponentsFieldDescriptor, JsonFieldDescriptor, FieldDescriptor, FieldType, HandleDescriptor, ComponentAdd, ComponentIcon, IconCondition, IconCount, IconVariant, CreateEntryDescriptor, ComponentRelation, ComponentDescriptor, ContentBlockDescriptor, DescriptorRegistry } from './descriptor-types';

// ---- the registry -------------------------------------------------------------------

const COMPONENTS: readonly ComponentDescriptor[] = [
  transform,
  model,
  box,
  sprite,
  materials,
  materialParams,
  effectComponent,
  surface,
  instances,
  fogVolume,
  probeVolume,
  decal,
  vertexPaint,
  windZone,
  interactor,
  collider,
  physicsBody,
  controller,
  characterBody,
  walker,
  senses,
  virtualCamera,
  cameraPath,
  cameraRegion,
  socketAttach,
  viewAttach,
  light,
  playerSpawn,
  mover,
  trigger,
  switchC,
  health,
  collectible,
  patrol,
  hitbox,
  climbVolume,
  climbable,
  ledge,
  gravityC,
  audioSource,
  animator,
  parts,
  faceMovement,
  modelAnimation,
  behavior,
  prefab,
  folder,
  behaviorGroupC,
  sharing,
  netObject,
  netTransform,
  spline,
  voxelWorld,
  voxelStructure,
  waterBody,
  fogBody,
  voxelPortal,
];

// ---- What scripts read and write (ctx.entity) --------------------------

/**
 * Components scripts never read: a folder is not in the game, an instance
 * set's copies, a block layer's cells, a terrain's tiles and vertex paint are
 * bulk data (the block layers are read through `ctx.grid`), and a voxel
 * structure's, a water body's or a fog body's definition is authoring data an export
 * leaves out (a game reads its voxels, `ctx.voxels`).
 */
const SCRIPT_UNREADABLE: ReadonlySet<string> = new Set(['folder', 'instances', 'terrain', 'vertexPaint', 'voxelStructure', 'waterBody', 'fogBody']);
/** The object's own fields scripts read (`locked` is editor-only; `components` is the rest of the table). */
const SCRIPT_OBJECT_READ: ReadonlySet<string> = new Set(['id', 'name', 'parentId', 'active', 'visible', 'static', 'keepLoaded', 'tags']);
/**
 * The fields scripts may write while the game runs, each with its runtime
 * behavior (runtime `entity-access.ts`). `*`: the component's value itself (a
 * map). Everything the engine builds once — static batching, baked lighting,
 * static colliders, instancing, model and texture assets — stays fixed (a
 * swapped material is loaded by the renderer before it shows).
 */
const SCRIPT_WRITABLE: Readonly<Record<string, readonly string[]>> = {
  entity: ['active', 'visible', 'keepLoaded'],
  transform: ['position', 'rotation', 'scale'],
  light: ['color', 'intensity', 'range', 'lightMask', 'shadowCasterMask'],
  mover: ['speed', 'active'],
  // Which project material a slot wears: swapped once the material has loaded (the renderer waits for it).
  materials: ['*'],
  materialParams: ['*'],
  // Open or shut: the runtime closes the opening it stands in for what it stops, the same step.
  voxelPortal: ['open'],
  // A box's colour and thickness (a room's smoke thickening, a valley's mist turning red); its size and edges stay fixed.
  fogVolume: ['color', 'density'],
  // How hard it presses (a creature crouching, a vehicle's engine off); the renderer reads it the frame after.
  interactor: ['strength'],
  // Which part a slot wears (a chest, boots): the renderer loads it and keeps the old one until it is ready.
  parts: ['slots'],
  // How the figure looks: its colours, its palette row, its cut-off and how light reaches round it (what it plays: ctx.sprite).
  sprite: SPRITE_LOOK_FIELDS,
  // Its place in the picture (a tool raised, swung, put away) and its own field of view; which camera stays fixed.
  viewAttach: ['position', 'rotation', 'scale', 'fovY'],
};

function markField(f: FieldDescriptor, read: boolean, write: boolean): FieldDescriptor {
  if (!read && !write) return f;
  return { ...f, ...(read ? { scriptReadable: true as const } : {}), ...(write ? { runtimeWritable: true as const } : {}) };
}

/** A component with its script marks (every top-level field readable, the listed ones writable). */
/** Fields of readable components that are authoring data all the same (exports leave them out), by component. */
const SCRIPT_UNREADABLE_FIELDS: Readonly<Record<string, readonly string[]>> = { spline: ['voxels'] };

function withScriptAccess(c: ComponentDescriptor): ComponentDescriptor {
  if (SCRIPT_UNREADABLE.has(c.name)) return c;
  const writable = SCRIPT_WRITABLE[c.name] ?? [];
  const hidden = SCRIPT_UNREADABLE_FIELDS[c.name] ?? [];
  const root = c.value;
  if (root.type !== 'object') return { ...c, value: markField(root, true, writable.includes('*')) };
  return { ...c, value: { ...root, fields: root.fields.map((f) => markField(f, !hidden.includes(f.key), writable.includes(f.key))) } };
}

function withObjectScriptAccess(e: ObjectFieldDescriptor): ObjectFieldDescriptor {
  const writable = SCRIPT_WRITABLE['entity'] ?? [];
  return { ...e, fields: e.fields.map((f) => markField(f, SCRIPT_OBJECT_READ.has(f.key), writable.includes(f.key))) };
}

/**
 * The registry (deep-frozen). Plain JSON: `JSON.parse(JSON.stringify(DESCRIPTORS))`
 * equals it, which is how it travels to the editor (`queryGameConfig.descriptors`).
 */
export const DESCRIPTORS: DescriptorRegistry = deepFreeze({
  version: 1,
  handleKinds: [...HANDLE_KINDS],
  handleRoles: HANDLE_ROLES,
  entity: withObjectScriptAccess({ ...ENTITY, fields: ENTITY.fields.map((f) => (f.key === 'components' ? { ...f, allowed: COMPONENTS.map((c) => c.name) } : f)) }),
  components: COMPONENTS.map(withScriptAccess),
  icons: [...COMPONENT_ICONS],
  content: CONTENT,
  ui: UI_DESCRIPTORS,
  sceneEnvironment: SCENE_ENVIRONMENT,
});
