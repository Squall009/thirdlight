/**
 * Project materials and the environment.
 *
 * `setMaterial {material}` creates or replaces one material (by materialId);
 * `deleteMaterial {materialId}` removes one (refused while an object or an
 * asset still uses it — the resulting-state check reports the reference);
 * `setEnvironment {sceneId, environment}` replaces that scene's look (sky,
 * fog, post, wind); `setEnvironment {environment}` the project's part (the
 * default quality and the presets). Each is one undo; the change records
 * carry the whole block before and after.
 *
 * `setLighting {sceneId, lighting}` sets or clears one scene's
 * bake (`content.lighting[sceneId]`); the change carries that bake before and
 * after.
 */

import { canonicalAnimators, canonicalInput, validateAnimatorController, validateInput, type AnimatorController, type InputConfig } from '@thirdlight/project-model';
import { canonicalEnvironment, canonicalLighting, freeVoxelId, VOXEL_MATERIAL_LIMITS, canonicalSceneEnvironment, GRAPH_KINDS, graphDocumentsContext, sceneEnvironmentIsEmpty, validateEnvironment, validateLightingBake, validateMaterials, validateSceneEnvironment, type EnvironmentConfig, type GraphDocument, type LightingBake, MATERIAL_SLOT_ALL, type MaterialDef, type ModelErrorV2, type SceneEnvironment, VOXEL_SET_KTX2_HOW, voxelSetTextureRefusal, voxelSetTextures, type VoxelSetTextureRecord } from '@thirdlight/project-model';

import { fieldValue, type CommandError } from './errors';
import { contentOf, type OpInput } from './content-ops';
import { withListRecord } from './record-lists';
import { deepClone, gateResultState, type OpOutcome } from './ops';
import type { ContentDocument, SetAnimatorChange, SetEnvironmentChange, SetInputChange, SetLightingChange, SetMaterialChange } from './types';

type WithMaterials = ContentDocument & { materials?: MaterialDef[]; environment?: EnvironmentConfig; lighting?: Record<string, LightingBake>; animators?: AnimatorController[]; input?: InputConfig };

function modelError(e: ModelErrorV2, prefix: string): CommandError {
  return { code: e.code, cls: 'validation', path: `${prefix}${e.path ?? ''}`, message: e.message, ...(e.found !== undefined ? { found: e.found } : {}), ...(e.expected !== undefined ? { expected: e.expected } : {}) } as unknown as CommandError;
}

function commit(
  input: OpInput,
  next: WithMaterials,
  change: SetMaterialChange | SetEnvironmentChange | SetLightingChange | SetAnimatorChange | SetInputChange,
  inverse:
    | { kind: 'setMaterial'; materialId: string; restore: MaterialDef | null }
    | { kind: 'setEnvironment'; sceneId?: string; restore: EnvironmentConfig | SceneEnvironment | null }
    | { kind: 'setLighting'; sceneId: string; restore: LightingBake | null }
    | { kind: 'setAnimator'; controllerId: string; restore: AnimatorController | null }
    | { kind: 'setInput'; restore: InputConfig | null },
): OpOutcome {
  const catalog = contentOf(input.content);
  const resultScene = { ...input.scene, revision: input.scene.revision + 1 };
  const gate = gateResultState({ scene: input.scene, content: catalog, manifest: input.manifest }, resultScene, next);
  if (!gate.ok) return gate;
  return { ok: true, op: { scene: gate.scene, content: gate.content, change, inverse } };
}

/**
 * `setMaterial {material, assign: {entityId, slots?}}`: the material is also
 * put on that object for all of its materials (its `materials` component's
 * "*" slot, other slots kept; `slots`: named slots that take it too — a
 * named slot is drawn before "*", so replacing what an object draws with
 * through one names it) in the same transaction, so making a material for
 * an object and giving it to the object is one undo step (the terrain
 * editor's "Set up material", the vertex paint editor's "Make it
 * paintable"). The component is a follow-up of the change: undo puts the
 * object's mapping back before the material goes.
 */
export interface SetMaterialAssign {
  entityId: string;
  slots?: string[];
}

export function applySetMaterial(input: OpInput, args: { material: MaterialDef; assign?: SetMaterialAssign }): OpOutcome {
  const out = setMaterialOnly(input, args);
  if (!out.ok || args.assign === undefined) return out;
  const entityId = args.assign.entityId;
  type AnyEntity = { id: string; components: Record<string, unknown> };
  const entity = (out.op.scene.entities as unknown as AnyEntity[]).find((e) => e.id === entityId);
  if (entity === undefined) return { ok: false, error: fieldValue('/args/assign/entityId', entityId, 'an object of the edited scene', 'no object with this id in the edited scene') };
  const restore = entity.components['materials'] ?? null;
  const next: Record<string, string> = { ...((restore as Record<string, string> | null) ?? {}), [MATERIAL_SLOT_ALL]: args.material.materialId };
  for (const slot of args.assign.slots ?? []) next[slot] = args.material.materialId;
  const entities = (out.op.scene.entities as unknown as AnyEntity[]).map((e) => (e.id === entityId ? { ...e, components: { ...e.components, materials: next } } : e));
  const resultScene = { ...out.op.scene, entities };
  const gate = gateResultState({ scene: input.scene, content: contentOf(input.content), manifest: input.manifest }, resultScene, out.op.content);
  if (!gate.ok) return gate;
  const stored = (gate.scene.entities as unknown as AnyEntity[]).find((e) => e.id === entityId)?.components['materials'] ?? null;
  return { ok: true, op: { ...out.op, scene: gate.scene, content: gate.content, follows: [{ entityId, component: 'materials', restore: restore === null ? null : deepClone(restore), next: deepClone(stored) }] } };
}

/**
 * A voxel part sent without its `id` takes the id the material already has, else the smallest id no material
 * record and no world cell holds; the stored record always holds its id (null: every id is taken).
 */
function withVoxelId(material: MaterialDef, materials: readonly MaterialDef[], held: ReadonlySet<number> | undefined): MaterialDef | null {
  const voxel = (material as { voxel?: unknown }).voxel;
  if (voxel === null || typeof voxel !== 'object' || Array.isArray(voxel) || (voxel as { id?: unknown }).id !== undefined) return material;
  const own = materials.find((m) => m.materialId === material.materialId)?.voxel?.id;
  const id = own ?? freeVoxelId(materials, held);
  return id === null ? null : ({ ...material, voxel: { ...voxel, id } } as MaterialDef);
}

/**
 * A voxel set naming a texture that is not a single-image KTX2 with its whole mip chain is refused, with the reason.
 * Only a (map, texture) the material did not name before is checked: a project that bound an image before keeps
 * editing the material (that set draws flat and is named in Problems until the texture is a KTX2). A texture not
 * imported yet is not checked here: it draws flat until it is, and Problems names it then if it is not a KTX2.
 */
function voxelSetRefused(material: MaterialDef, previous: MaterialDef | undefined, catalog: WithMaterials): CommandError | null {
  const before = new Set(voxelSetTextures(previous?.voxel).map((u) => `${u.map}\u0000${u.texture}`));
  const assets = (catalog as { assets?: VoxelSetTextureRecord[] }).assets ?? [];
  for (const u of voxelSetTextures(material.voxel)) {
    if (before.has(`${u.map}\u0000${u.texture}`)) continue;
    const record = assets.find((a) => a.assetId === u.texture);
    const why = record === undefined ? null : voxelSetTextureRefusal(record);
    if (why !== null) return fieldValue('/args/material/voxel/surfaces', u.texture, 'a single-image KTX2 texture with its whole mip chain', `voxel textures are KTX2 only: the ${u.map} texture "${u.texture}" ${why}; ${VOXEL_SET_KTX2_HOW}`);
  }
  return null;
}

function setMaterialOnly(input: OpInput, args: { material: MaterialDef }): OpOutcome {
  const catalog = contentOf(input.content) as WithMaterials;
  const errors: ModelErrorV2[] = [];
  const material = withVoxelId(args.material, catalog.materials ?? [], input.heldVoxelIds);
  if (material === null) return { ok: false, error: fieldValue('/args/material/voxel/id', undefined, 'a voxel material id', `every voxel material id (${VOXEL_MATERIAL_LIMITS.idMin}–${VOXEL_MATERIAL_LIMITS.idMax}) is held by a material or a world's cells: give one`) };
  // A graph material's calls resolve against the project's material functions.
  validateMaterials([material], '', errors, graphDocumentsContext(GRAPH_KINDS, (catalog as { graphs?: GraphDocument[] }).graphs));
  if (errors.length > 0) return { ok: false, error: modelError(errors[0] as ModelErrorV2, '/args/material') };
  const id = material.materialId;
  const found = (catalog.materials ?? []).find((m) => m.materialId === id);
  const refused = voxelSetRefused(material, found, catalog);
  if (refused !== null) return { ok: false, error: refused };
  const previous = found !== undefined ? deepClone(found) : null;
  const out = commit(input, withMaterial(catalog, id, material) as WithMaterials, { type: 'setMaterial', materialId: id, previous, next: null }, { kind: 'setMaterial', materialId: id, restore: previous });
  // The change carries the material as stored (canonical).
  if (out.ok) {
    const stored = ((out.op.content as WithMaterials | undefined)?.materials ?? []).find((m) => m.materialId === id);
    (out.op.change as SetMaterialChange).next = stored !== undefined ? deepClone(stored) : null;
  }
  return out;
}

export function applyDeleteMaterial(input: OpInput, args: { materialId: string }): OpOutcome {
  const catalog = contentOf(input.content) as WithMaterials;
  const found = (catalog.materials ?? []).find((m) => m.materialId === args.materialId);
  if (found === undefined) {
    return { ok: false, error: fieldValue('/args/materialId', args.materialId, 'an existing materialId', 'no material with this id') };
  }
  const previous = deepClone(found);
  return commit(input, withMaterial(catalog, args.materialId, null) as WithMaterials, { type: 'setMaterial', materialId: args.materialId, previous, next: null }, { kind: 'setMaterial', materialId: args.materialId, restore: previous });
}

export function applySetEnvironment(input: OpInput, args: { environment: EnvironmentConfig | SceneEnvironment; sceneId?: string }): OpOutcome {
  const catalog = contentOf(input.content) as WithMaterials;
  const errors: ModelErrorV2[] = [];
  if (args.sceneId !== undefined) {
    // One scene's look: the edited scene is the one named (the workspace routes the command to it).
    if (input.scene.schemaVersion !== 4) return { ok: false, error: fieldValue('/args/sceneId', args.sceneId, 'a scene of a v4 project', 'a scene carries its own look only in a v4 project (one file per scene)') };
    if (input.scene.sceneId !== args.sceneId) return { ok: false, error: fieldValue('/args/sceneId', args.sceneId, 'an existing scene id', `no scene "${args.sceneId}" in this project`) };
    validateSceneEnvironment(args.environment, '', errors);
    if (errors.length > 0) return { ok: false, error: modelError(errors[0] as ModelErrorV2, '/args/environment') };
    const scene = input.scene as SceneWithLook;
    const previous = scene.environment !== undefined ? deepClone(scene.environment) : null;
    const next = sceneEnvironmentIsEmpty(args.environment as SceneEnvironment) ? null : canonicalSceneEnvironment(args.environment as SceneEnvironment);
    return commitScene(input, withSceneEnvironment(scene, next), { type: 'setEnvironment', sceneId: args.sceneId, previous, next }, { kind: 'setEnvironment', sceneId: args.sceneId, restore: previous });
  }
  validateEnvironment(args.environment, '', errors);
  if (errors.length > 0) return { ok: false, error: modelError(errors[0] as ModelErrorV2, '/args/environment') };
  const previous = catalog.environment !== undefined ? deepClone(catalog.environment) : null;
  const next = canonicalEnvironment(args.environment as EnvironmentConfig);
  return commit(input, { ...catalog, environment: next }, { type: 'setEnvironment', previous, next }, { kind: 'setEnvironment', restore: previous });
}

type SceneWithLook = OpInput['scene'] & { environment?: SceneEnvironment };

/** The scene with its look replaced (null: none, the engine defaults). */
export function withSceneEnvironment<S extends OpInput['scene']>(scene: S, look: SceneEnvironment | null): S {
  const out = { ...scene } as S & { environment?: SceneEnvironment };
  if (look !== null) out.environment = deepClone(look);
  else delete out.environment;
  return out;
}

/** A change to the edited scene alone (its look): the content is unchanged. */
function commitScene(input: OpInput, scene: OpInput['scene'], change: SetEnvironmentChange, inverse: { kind: 'setEnvironment'; sceneId: string; restore: SceneEnvironment | null }): OpOutcome {
  const catalog = contentOf(input.content);
  const resultScene = { ...scene, revision: input.scene.revision + 1 };
  const gate = gateResultState({ scene: input.scene, content: catalog, manifest: input.manifest }, resultScene, catalog);
  if (!gate.ok) return gate;
  return { ok: true, op: { scene: gate.scene, content: gate.content, change, inverse } };
}

export function applySetLighting(input: OpInput, args: { sceneId: string; lighting: LightingBake | null }): OpOutcome {
  const catalog = contentOf(input.content) as WithMaterials;
  let next: LightingBake | null = null;
  if (args.lighting !== null) {
    const errors: ModelErrorV2[] = [];
    validateLightingBake(args.lighting, '', errors);
    if (errors.length > 0) return { ok: false, error: modelError(errors[0] as ModelErrorV2, '/args/lighting') };
    next = canonicalLighting({ [args.sceneId]: args.lighting })[args.sceneId]!;
  }
  const previous = catalog.lighting?.[args.sceneId] !== undefined ? deepClone(catalog.lighting[args.sceneId]!) : null;
  if (previous === null && next === null) {
    return { ok: false, error: fieldValue('/args/lighting', null, 'a bake', 'this scene has no bake to clear') };
  }
  // Unknown scenes and non-texture atlases are refused by the resulting-state check.
  return commit(input, withLighting(catalog, args.sceneId, next) as WithMaterials, { type: 'setLighting', sceneId: args.sceneId, previous, next }, { kind: 'setLighting', sceneId: args.sceneId, restore: previous });
}

/** Create or replace one animator controller (by controllerId). */
export function applySetAnimator(input: OpInput, args: { controller: AnimatorController }): OpOutcome {
  const catalog = contentOf(input.content) as WithMaterials;
  const errors: ModelErrorV2[] = [];
  validateAnimatorController(args.controller, '', errors);
  if (errors.length > 0) return { ok: false, error: modelError(errors[0] as ModelErrorV2, '/args/controller') };
  const id = args.controller.controllerId;
  const found = (catalog.animators ?? []).find((c) => c.controllerId === id);
  const previous = found !== undefined ? deepClone(found) : null;
  const next = canonicalAnimators([args.controller])[0]!;
  return commit(input, withAnimator(catalog, id, next) as WithMaterials, { type: 'setAnimator', controllerId: id, previous, next: deepClone(next) }, { kind: 'setAnimator', controllerId: id, restore: previous });
}

/** Remove a controller (refused while an animator still uses it — the resulting-state check reports it). */
export function applyDeleteAnimator(input: OpInput, args: { controllerId: string }): OpOutcome {
  const catalog = contentOf(input.content) as WithMaterials;
  const found = (catalog.animators ?? []).find((c) => c.controllerId === args.controllerId);
  if (found === undefined) {
    return { ok: false, error: fieldValue('/args/controllerId', args.controllerId, 'an existing controllerId', 'no animator controller with this id') };
  }
  const previous = deepClone(found);
  return commit(input, withAnimator(catalog, args.controllerId, null) as WithMaterials, { type: 'setAnimator', controllerId: args.controllerId, previous, next: null }, { kind: 'setAnimator', controllerId: args.controllerId, restore: previous });
}

/** Replace the input actions (null = back to the defaults). */
export function applySetInput(input: OpInput, args: { input: InputConfig | null }): OpOutcome {
  const catalog = contentOf(input.content) as WithMaterials;
  let next: InputConfig | null = null;
  if (args.input !== null) {
    const errors: ModelErrorV2[] = [];
    validateInput(args.input, '', errors);
    if (errors.length > 0) return { ok: false, error: modelError(errors[0] as ModelErrorV2, '/args/input') };
    next = canonicalInput(args.input);
  }
  const previous = catalog.input !== undefined ? deepClone(catalog.input) : null;
  return commit(input, withInput(catalog, next) as WithMaterials, { type: 'setInput', previous, next }, { kind: 'setInput', restore: previous });
}

export function withInput(content: ContentDocument, value: InputConfig | null): ContentDocument {
  const c = { ...(content as WithMaterials) };
  if (value !== null) c.input = deepClone(value);
  else delete c.input;
  return c;
}

/** Set or remove one animator controller (the list's others unchanged). */
export function withAnimator(content: ContentDocument, controllerId: string, controller: AnimatorController | null): ContentDocument {
  const c = { ...(content as WithMaterials) };
  const list = withListRecord(c.animators, (x) => x.controllerId, controllerId, controller === null ? null : deepClone(controller));
  if (list.length > 0) c.animators = list;
  else delete c.animators;
  return c;
}

/** Set or remove one material (the list's others unchanged). */
export function withMaterial(content: ContentDocument, materialId: string, material: MaterialDef | null): ContentDocument {
  const c = { ...(content as WithMaterials) };
  const list = withListRecord(c.materials, (x) => x.materialId, materialId, material === null ? null : deepClone(material));
  if (list.length > 0) c.materials = list;
  else delete c.materials;
  return c;
}

export function withEnvironment(content: ContentDocument, env: EnvironmentConfig | null): ContentDocument {
  const c = { ...(content as WithMaterials) };
  if (env !== null) c.environment = deepClone(env);
  else delete c.environment;
  return c;
}

export function withLighting(content: ContentDocument, sceneId: string, bake: LightingBake | null): ContentDocument {
  const c = { ...(content as WithMaterials) };
  const map = { ...(c.lighting ?? {}) };
  if (bake !== null) map[sceneId] = deepClone(bake);
  else delete map[sceneId];
  if (Object.keys(map).length > 0) c.lighting = map;
  else delete c.lighting;
  return c;
}
