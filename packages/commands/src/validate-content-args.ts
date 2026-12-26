/**
 * Strict `args` schema validation for the non-prefab content mutation ops.
 *
 * Same conventions as the entity args pass (`validate-request.ts`): unknown
 * fields ⇒ `field_unexpected`; missing ⇒ `field_missing`; wrong JSON type ⇒
 * `field_type`; right type / wrong value ⇒ `field_value`. Structural checks
 * live here; the model remains the authority for document value rules, so
 * numeric ranges, recipe/metrics internals and timestamps are re-checked by
 * the resulting-document validation (step 5) unless the contract names an
 * op-level error (for example `setting_unknown` or `id_invalid`).
 *
 * Op-level precondition order (existence, reference resolution, compatibility)
 * is owned by the op implementations (`content-ops.ts`), not by this pass:
 * pipeline step 4 checks the revision BEFORE any argument validation.
 */

import {
  ID_RE,
  digestInvalid,
  fieldMissing,
  fieldType,
  fieldUnexpected,
  fieldValue,
  idInvalid,
  isPlainObjectStrict,
  isValidName,
  limitsExceeded,
  settingUnknown,
} from './errors';
import { COLLIDER_OPTIONAL_FIELDS, COLLIDER_SHAPE_TYPES, MAX_BEHAVIOR_SOURCE_BYTES, MAX_IMPORT_BYTES, isValidSourcePath, modelCapsuleProblems, modelLodProblems, type ModelCapsule, type ModelLodSettings, type PropertyValue, type SettingsKeySpec, DIGEST_RE } from '@thirdlight/project-model';
import { COMPONENT_FIELD_ORDER } from './v3';
import { RETIRED_COMPONENTS, SURFACE_PRESET_NAMES } from '@thirdlight/project-model';
import { retiredOpRefusal } from './retired-format-check';
import { furtherIdsError, ownListError } from './validate-selection';
import type {
  AcknowledgeBehaviorTrustArgs,
  ApplySurfacePresetArgs,
  CommandError,
  OwnedComponent,
  PublishAssetArgs,
  PublishBehaviorArgs,
  SetBehaviorPropertiesArgs,
  SetComponentArgs,
  SetSettingsArgs,
} from './types';

/** `^[a-z][a-z0-9_]{0,63}$` — property/settings key syntax. */
const KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;

const ASSET_ID_EXPECTED = 'project-model ID syntax: [a-z0-9][a-z0-9_-]{0,63}';

export interface ArgsOk<T> {
  ok: true;
  args: T;
}

export function validatePublishAssetArgs(
  args: Record<string, unknown>,
): ArgsOk<PublishAssetArgs> | { ok: false; error: CommandError } {
  const KNOWN =
    'mode, assetId, kind (required on create), displayName (optional), sourceDigest, sourceByteLength, sourcePath (optional), convertedFrom (optional), packedFrom (optional), importRecipe, metrics, importedAt, skin (model, optional), lod (model create, optional), capsule (model create, optional), materials (model create, optional), animation (reimport only), extractTextures (model, optional), generateLods (model, optional), textures (model, optional), bakeDecal (model create, optional)';
  for (const key of Object.keys(args)) {
    if (!['mode', 'assetId', 'kind', 'displayName', 'sourceDigest', 'sourceByteLength', 'sourcePath', 'convertedFrom', 'packedFrom', 'importRecipe', 'metrics', 'importedAt', 'skin', 'lod', 'capsule', 'materials', 'animation', 'extractTextures', 'generateLods', 'textures', 'bakeDecal'].includes(key)) {
      return { ok: false, error: fieldUnexpected(`/args/${key}`, key, KNOWN) };
    }
  }
  if (args['mode'] === undefined) return { ok: false, error: fieldMissing('/args/mode', 'mode') };
  if (typeof args['mode'] !== 'string' || (args['mode'] !== 'create' && args['mode'] !== 'reimport')) {
    return {
      ok: false,
      error: fieldValue(
        '/args/mode',
        args['mode'],
        '"create" or "reimport"',
        'mode must be "create" or "reimport"',
      ),
    };
  }
  // `kind` is required on create for a v3 state and optional
  // on reimport (where it must equal the record's kind). The state-aware
  // requirement is in the op — the accepted v2 fixtures create model
  // records without it.
  if (args['kind'] !== undefined && args['kind'] !== 'model' && args['kind'] !== 'audio' && args['kind'] !== 'texture' && args['kind'] !== 'font') {
    return {
      ok: false,
      error: fieldValue('/args/kind', args['kind'], '"model", "audio", "texture" or "font"', 'kind must be "model", "audio", "texture" or "font" (audio of any length is "audio")'),
    };
  }
  if (args['assetId'] === undefined) return { ok: false, error: fieldMissing('/args/assetId', 'assetId') };
  if (typeof args['assetId'] !== 'string') {
    return { ok: false, error: fieldType('/args/assetId', args['assetId'], 'string (asset ID)') };
  }
  if (!ID_RE.test(args['assetId'])) {
    return { ok: false, error: idInvalid('/args/assetId', args['assetId'], ASSET_ID_EXPECTED) };
  }
  const out: PublishAssetArgs = {
    mode: args['mode'],
    assetId: args['assetId'],
    sourceDigest: '',
    sourceByteLength: 0,
    importRecipe: {} as PublishAssetArgs['importRecipe'],
    metrics: {} as PublishAssetArgs['metrics'],
    importedAt: '',
  };
  if (args['kind'] !== undefined) out.kind = args['kind'] as PublishAssetArgs['kind'];
  if (args['displayName'] !== undefined) {
    if (typeof args['displayName'] !== 'string') {
      return { ok: false, error: fieldType('/args/displayName', args['displayName'], 'string') };
    }
    if (!isValidName(args['displayName'])) {
      return {
        ok: false,
        error: fieldValue(
          '/args/displayName',
          args['displayName'],
          'string, 1-128 chars, no control characters',
          'displayName must be 1-128 characters without control characters',
        ),
      };
    }
    out.displayName = args['displayName'];
  }
  if (args['sourceDigest'] === undefined) {
    return { ok: false, error: fieldMissing('/args/sourceDigest', 'sourceDigest') };
  }
  if (typeof args['sourceDigest'] !== 'string') {
    return { ok: false, error: fieldType('/args/sourceDigest', args['sourceDigest'], 'string (64 hex)') };
  }
  if (!DIGEST_RE.test(args['sourceDigest'])) {
    return { ok: false, error: digestInvalid('/args/sourceDigest', args['sourceDigest']) };
  }
  out.sourceDigest = args['sourceDigest'];
  if (args['sourceByteLength'] === undefined) {
    return { ok: false, error: fieldMissing('/args/sourceByteLength', 'sourceByteLength') };
  }
  const len = args['sourceByteLength'];
  if (typeof len !== 'number' || !Number.isInteger(len)) {
    return { ok: false, error: fieldType('/args/sourceByteLength', len, 'integer') };
  }
  if (len < 1 || len > MAX_IMPORT_BYTES) {
    return {
      ok: false,
      error: fieldValue(
        '/args/sourceByteLength',
        len,
        `integer in [1, ${MAX_IMPORT_BYTES}]`,
        'sourceByteLength must be a positive integer within the source-byte cap',
      ),
    };
  }
  out.sourceByteLength = len;
  // The asset's file in the game folder; the workspace checks at commit that
  // it exists inside the folder and has exactly these bytes. Absent for bytes
  // uploaded to the backend: the workspace writes them into the game folder
  // and records the path it chose.
  if (args['sourcePath'] !== undefined) {
    if (typeof args['sourcePath'] !== 'string') {
      return { ok: false, error: fieldType('/args/sourcePath', args['sourcePath'], 'string (path inside the game folder)') };
    }
    if (!isValidSourcePath(args['sourcePath'])) {
      return {
        ok: false,
        error: fieldValue(
          '/args/sourcePath',
          args['sourcePath'],
          'a relative path with forward slashes, no "..", "." or empty segments, no ":" or backslash',
          'sourcePath must be a relative path inside the game folder',
        ),
      };
    }
    out.sourcePath = args['sourcePath'];
  }
  // The original of a converted model (FBX); its fields are the model's to
  // validate (the resulting-content gate), the workspace re-verifies the file.
  if (args['convertedFrom'] !== undefined) {
    if (!isPlainObjectStrict(args['convertedFrom'])) {
      return { ok: false, error: fieldType('/args/convertedFrom', args['convertedFrom'], 'object { format, sourceDigest, sourceByteLength, sourcePath?, converter }') };
    }
    if (out.sourcePath !== undefined) {
      return { ok: false, error: fieldUnexpected('/args/convertedFrom', 'convertedFrom', KNOWN, 'a converted version is stored; it cannot also have a sourcePath') };
    }
    out.convertedFrom = args['convertedFrom'] as unknown as PublishAssetArgs['convertedFrom'];
  }
  // A packed texture's channel sources (the model validates them with the version).
  if (args['packedFrom'] !== undefined) {
    if (!isPlainObjectStrict(args['packedFrom'])) {
      return { ok: false, error: fieldType('/args/packedFrom', args['packedFrom'], 'object { layers, converter, encoding }') };
    }
    if (out.convertedFrom !== undefined) {
      return { ok: false, error: fieldUnexpected('/args/packedFrom', 'packedFrom', KNOWN, 'a packed version is its own KTX2 file; it has no convertedFrom') };
    }
    out.packedFrom = args['packedFrom'] as unknown as PublishAssetArgs['packedFrom'];
  }
  if (args['importRecipe'] === undefined) {
    return { ok: false, error: fieldMissing('/args/importRecipe', 'importRecipe') };
  }
  if (!isPlainObjectStrict(args['importRecipe'])) {
    return { ok: false, error: fieldType('/args/importRecipe', args['importRecipe'], 'object (ImportRecipe)') };
  }
  // Structural only; profile/recipeVersion/toolchain/extensions value rules are
  // the model's (re-checked by the resulting-content validation).
  out.importRecipe = args['importRecipe'] as unknown as PublishAssetArgs['importRecipe'];
  if (args['metrics'] === undefined) {
    return { ok: false, error: fieldMissing('/args/metrics', 'metrics') };
  }
  if (!isPlainObjectStrict(args['metrics'])) {
    return { ok: false, error: fieldType('/args/metrics', args['metrics'], 'object (AssetMetrics)') };
  }
  out.metrics = args['metrics'] as unknown as PublishAssetArgs['metrics'];
  if (args['importedAt'] === undefined) {
    return { ok: false, error: fieldMissing('/args/importedAt', 'importedAt') };
  }
  if (typeof args['importedAt'] !== 'string') {
    return { ok: false, error: fieldType('/args/importedAt', args['importedAt'], 'string (timestamp)') };
  }
  out.importedAt = args['importedAt'];
  // The model's "extract textures" import setting and the texture asset each
  // extracted image became (the model validates the ids with the catalog).
  const nonModel = args['kind'] === 'audio' || args['kind'] === 'texture' || args['kind'] === 'font';
  if (args['extractTextures'] !== undefined) {
    if (nonModel) return { ok: false, error: fieldUnexpected('/args/extractTextures', 'extractTextures', KNOWN, 'only a model extracts its images') };
    if (typeof args['extractTextures'] !== 'boolean') return { ok: false, error: fieldType('/args/extractTextures', args['extractTextures'], 'boolean') };
    out.extractTextures = args['extractTextures'];
  }
  // "Generate LODs" is the backend's: it reads the setting while it prepares the publish and sends the converted
  // model's facts without it. Asked for here, no host made the levels: refused rather than published without them.
  if (args['generateLods'] !== undefined) {
    if (nonModel) return { ok: false, error: fieldUnexpected('/args/generateLods', 'generateLods', KNOWN, 'only a model gets generated levels') };
    if (typeof args['generateLods'] !== 'boolean') return { ok: false, error: fieldType('/args/generateLods', args['generateLods'], 'boolean') };
    if (args['generateLods']) return { ok: false, error: fieldValue('/args/generateLods', true, 'a publish the backend prepared', 'levels of detail are generated by the backend as it prepares a model publish; this request reached the command layer without that step') };
  }
  // A skinned model's joint names, skin by skin (the importer reads them; the model validates their shape).
  if (args['skin'] !== undefined) {
    if (nonModel) return { ok: false, error: fieldUnexpected('/args/skin', 'skin', KNOWN, 'only a model has skins') };
    if (!Array.isArray(args['skin'])) return { ok: false, error: fieldType('/args/skin', args['skin'], 'array [{ joints: string[] }]') };
    out.skin = args['skin'] as PublishAssetArgs['skin'];
  }
  // What a new model's own file asks for (a re-import leaves the record's settings as they are).
  for (const key of ['lod', 'capsule', 'materials'] as const) {
    if (args[key] === undefined) continue;
    if (nonModel || args['mode'] !== 'create') return { ok: false, error: fieldUnexpected(`/args/${key}`, key, KNOWN, 'only a new model is published with it; setAssetOptions changes an existing one') };
  }
  if (args['lod'] !== undefined) {
    const problem = modelLodProblems(args['lod'], '/args/lod')[0];
    if (problem !== undefined) return { ok: false, error: { ...(problem as unknown as CommandError), cls: 'validation' } };
    out.lod = args['lod'] as ModelLodSettings;
  }
  if (args['capsule'] !== undefined) {
    const problem = modelCapsuleProblems(args['capsule'], '/args/capsule')[0];
    if (problem !== undefined) return { ok: false, error: { ...(problem as unknown as CommandError), cls: 'validation' } };
    out.capsule = args['capsule'] as ModelCapsule;
  }
  if (args['materials'] !== undefined) {
    if (!isPlainObjectStrict(args['materials'])) return { ok: false, error: fieldType('/args/materials', args['materials'], 'object { <material name or "*">: materialId }') };
    out.materials = { ...(args['materials'] as Record<string, string>) };
  }
  if (args['textures'] !== undefined) {
    if (nonModel) return { ok: false, error: fieldUnexpected('/args/textures', 'textures', KNOWN, 'only a model has extracted textures') };
    if (!isPlainObjectStrict(args['textures'])) return { ok: false, error: fieldType('/args/textures', args['textures'], 'object { <image index>: texture assetId }') };
    if (args['extractTextures'] === false) return { ok: false, error: fieldUnexpected('/args/textures', 'textures', KNOWN, 'a model that keeps its images inside has no extracted textures') };
    out.textures = { ...(args['textures'] as Record<string, string>) };
  }
  // `animation` is permitted only on a model reimport; its presence
  // rule and binding are the op's.
  if (args['animation'] !== undefined) {
    if (args['mode'] !== 'reimport' || args['kind'] === 'audio' || args['kind'] === 'texture' || args['kind'] === 'font') {
      return {
        ok: false,
        error: fieldUnexpected(
          '/args/animation',
          'animation',
          KNOWN,
          'animation is permitted only on a model reimport',
        ),
      };
    }
    const animation = args['animation'];
    if (!isPlainObjectStrict(animation)) {
      return { ok: false, error: fieldType('/args/animation', animation, 'object { entityId, roles }') };
    }
    for (const key of Object.keys(animation)) {
      if (key !== 'entityId' && key !== 'roles') {
        return { ok: false, error: fieldUnexpected(`/args/animation/${key}`, key, 'entityId, roles') };
      }
    }
    if (animation['entityId'] === undefined) {
      return { ok: false, error: fieldMissing('/args/animation/entityId', 'entityId') };
    }
    if (typeof animation['entityId'] !== 'string') {
      return { ok: false, error: fieldType('/args/animation/entityId', animation['entityId'], 'string (entity ID)') };
    }
    if (animation['roles'] === undefined) {
      return { ok: false, error: fieldMissing('/args/animation/roles', 'roles') };
    }
    if (!isPlainObjectStrict(animation['roles'])) {
      return { ok: false, error: fieldType('/args/animation/roles', animation['roles'], 'object { idle, run, airborne }') };
    }
    out.animation = animation as unknown as PublishAssetArgs['animation'];
  }
  // A clipped decal baked to the new model; what it names is the op's to check against the scene.
  if (args['bakeDecal'] !== undefined) {
    if (args['mode'] !== 'create' || args['kind'] !== 'model') {
      return { ok: false, error: fieldUnexpected('/args/bakeDecal', 'bakeDecal', KNOWN, 'bakeDecal is permitted only on a model create (kind "model")') };
    }
    const bake = args['bakeDecal'];
    if (!isPlainObjectStrict(bake)) return { ok: false, error: fieldType('/args/bakeDecal', bake, 'object { entityId }') };
    for (const key of Object.keys(bake)) {
      if (key !== 'entityId') return { ok: false, error: fieldUnexpected(`/args/bakeDecal/${key}`, key, 'entityId') };
    }
    if (bake['entityId'] === undefined) return { ok: false, error: fieldMissing('/args/bakeDecal/entityId', 'entityId') };
    if (typeof bake['entityId'] !== 'string') return { ok: false, error: fieldType('/args/bakeDecal/entityId', bake['entityId'], 'string (entity ID)') };
    out.bakeDecal = { entityId: bake['entityId'] };
  }
  return { ok: true, args: out };
}

/** `applySurfacePreset` args. */
export function validateApplySurfacePresetArgs(
  args: Record<string, unknown>,
): ArgsOk<ApplySurfacePresetArgs> | { ok: false; error: CommandError } {
  for (const key of Object.keys(args)) {
    if (key !== 'entityId' && key !== 'preset') {
      return { ok: false, error: fieldUnexpected(`/args/${key}`, key, 'entityId, preset') };
    }
  }
  if (args['entityId'] === undefined) {
    return { ok: false, error: fieldMissing('/args/entityId', 'entityId') };
  }
  if (typeof args['entityId'] !== 'string') {
    return { ok: false, error: fieldType('/args/entityId', args['entityId'], 'string (entity ID)') };
  }
  if (args['preset'] === undefined) {
    return { ok: false, error: fieldMissing('/args/preset', 'preset') };
  }
  const preset = args['preset'];
  if (typeof preset !== 'string' || !(SURFACE_PRESET_NAMES as readonly string[]).includes(preset)) {
    return {
      ok: false,
      error: fieldValue(
        '/args/preset',
        preset,
        '"matte-ground", "signal-red" or "emissive-accent"',
        `preset must be one of the three built-in surface presets`,
      ),
    };
  }
  return { ok: true, args: { entityId: args['entityId'], preset: preset as ApplySurfacePresetArgs['preset'] } };
}

export function validatePublishBehaviorArgs(
  args: Record<string, unknown>,
): ArgsOk<PublishBehaviorArgs> | { ok: false; error: CommandError } {
  const KNOWN = 'behaviorId, displayName, mode, declaration, source (source mode only), graph (declaration-create only)';
  for (const key of Object.keys(args)) {
    if (!['behaviorId', 'displayName', 'mode', 'declaration', 'source', 'graph'].includes(key)) {
      return { ok: false, error: fieldUnexpected(`/args/${key}`, key, KNOWN) };
    }
  }
  if (args['behaviorId'] === undefined) {
    return { ok: false, error: fieldMissing('/args/behaviorId', 'behaviorId') };
  }
  if (typeof args['behaviorId'] !== 'string') {
    return { ok: false, error: fieldType('/args/behaviorId', args['behaviorId'], 'string (behavior ID)') };
  }
  if (args['displayName'] === undefined) {
    return { ok: false, error: fieldMissing('/args/displayName', 'displayName') };
  }
  if (typeof args['displayName'] !== 'string') {
    return { ok: false, error: fieldType('/args/displayName', args['displayName'], 'string') };
  }
  if (args['mode'] === undefined) return { ok: false, error: fieldMissing('/args/mode', 'mode') };
  const mode = args['mode'];
  if (
    typeof mode !== 'string' ||
    (mode !== 'declaration-create' && mode !== 'declaration-update' && mode !== 'source')
  ) {
    return {
      ok: false,
      error: fieldValue(
        '/args/mode',
        mode,
        '"declaration-create", "declaration-update" or "source"',
        'mode must be one of the three behavior publication modes',
      ),
    };
  }
  if (args['source'] !== undefined && mode !== 'source') {
    return {
      ok: false,
      error: fieldUnexpected('/args/source', 'source', KNOWN, 'source is only permitted with mode "source"'),
    };
  }
  if (mode === 'source' && args['source'] === undefined) {
    return { ok: false, error: fieldMissing('/args/source', 'source') };
  }
  // A new behavior may start as a visual script (its graph; validated by the op).
  if (args['graph'] !== undefined && mode !== 'declaration-create') {
    return { ok: false, error: fieldUnexpected('/args/graph', 'graph', KNOWN, 'graph is only permitted with mode "declaration-create" (edit a visual script with graphEdit)') };
  }
  if (args['graph'] !== undefined && !isPlainObjectStrict(args['graph'])) {
    return { ok: false, error: fieldType('/args/graph', args['graph'], 'object { nodes, edges }') };
  }
  if (args['declaration'] === undefined) {
    return { ok: false, error: fieldMissing('/args/declaration', 'declaration') };
  }
  const declaration = args['declaration'];
  if (!isPlainObjectStrict(declaration)) {
    return { ok: false, error: fieldType('/args/declaration', declaration, 'object { properties: [...] }') };
  }
  for (const key of Object.keys(declaration)) {
    if (key !== 'properties') {
      return {
        ok: false,
        error: fieldUnexpected(`/args/declaration/${key}`, key, 'properties'),
      };
    }
  }
  if (declaration['properties'] === undefined) {
    return { ok: false, error: fieldMissing('/args/declaration/properties', 'properties') };
  }
  if (!Array.isArray(declaration['properties'])) {
    return {
      ok: false,
      error: fieldType('/args/declaration/properties', declaration['properties'], 'array of DeclaredProperty'),
    };
  }
  const out: PublishBehaviorArgs = {
    behaviorId: args['behaviorId'],
    displayName: args['displayName'],
    mode,
    declaration: declaration as unknown as PublishBehaviorArgs['declaration'],
    ...(args['graph'] !== undefined ? { graph: args['graph'] as unknown as NonNullable<PublishBehaviorArgs['graph']> } : {}),
  };
  if (args['source'] !== undefined) {
    if (!isPlainObjectStrict(args['source'])) {
      return { ok: false, error: fieldType('/args/source', args['source'], 'object { sourceDigest, sourceByteLength }') };
    }
    const s = args['source'];
    for (const key of Object.keys(s)) {
      if (key !== 'sourceDigest' && key !== 'sourceByteLength') {
        return { ok: false, error: fieldUnexpected(`/args/source/${key}`, key, 'sourceDigest, sourceByteLength') };
      }
    }
    const digest = s['sourceDigest'];
    if (digest === undefined) return { ok: false, error: fieldMissing('/args/source/sourceDigest', 'sourceDigest') };
    if (typeof digest !== 'string') {
      return { ok: false, error: fieldType('/args/source/sourceDigest', digest, '64 lowercase hex characters') };
    }
    if (!DIGEST_RE.test(digest)) return { ok: false, error: digestInvalid('/args/source/sourceDigest', digest) };
    const byteLength = s['sourceByteLength'];
    if (byteLength === undefined) {
      return { ok: false, error: fieldMissing('/args/source/sourceByteLength', 'sourceByteLength') };
    }
    if (typeof byteLength !== 'number' || !Number.isInteger(byteLength)) {
      return { ok: false, error: fieldType('/args/source/sourceByteLength', byteLength, `integer 1..${MAX_BEHAVIOR_SOURCE_BYTES}`) };
    }
    if (byteLength < 1 || byteLength > MAX_BEHAVIOR_SOURCE_BYTES) {
      return { ok: false, error: limitsExceeded('graph_bytes', byteLength, MAX_BEHAVIOR_SOURCE_BYTES) };
    }
    out.source = s as unknown as { sourceDigest: string; sourceByteLength: number };
  }
  return { ok: true, args: out };
}

export function validateSetBehaviorPropertiesArgs(
  args: Record<string, unknown>,
): ArgsOk<SetBehaviorPropertiesArgs> | { ok: false; error: CommandError } {
  for (const key of Object.keys(args)) {
    if (key !== 'entityId' && key !== 'behaviorId' && key !== 'values' && key !== 'entityIds') {
      return { ok: false, error: fieldUnexpected(`/args/${key}`, key, 'entityId, behaviorId, values and entityIds (optional)') };
    }
  }
  if (args['entityId'] === undefined) {
    return { ok: false, error: fieldMissing('/args/entityId', 'entityId') };
  }
  if (typeof args['entityId'] !== 'string') {
    return { ok: false, error: fieldType('/args/entityId', args['entityId'], 'string (entity ID)') };
  }
  if (args['behaviorId'] === undefined) {
    return { ok: false, error: fieldMissing('/args/behaviorId', 'behaviorId') };
  }
  const behaviorId = args['behaviorId'];
  if (behaviorId !== null && typeof behaviorId !== 'string') {
    return { ok: false, error: fieldType('/args/behaviorId', behaviorId, 'string (behavior ID) or null') };
  }
  const out: SetBehaviorPropertiesArgs = { entityId: args['entityId'], behaviorId };
  if (args['values'] !== undefined) {
    if (!isPlainObjectStrict(args['values'])) {
      return { ok: false, error: fieldType('/args/values', args['values'], 'object (declared-property map)') };
    }
    if (behaviorId === null && Object.keys(args['values']).length > 0) {
      return {
        ok: false,
        error: fieldValue(
          '/args/values',
          args['values'],
          'absent or empty when behaviorId is null',
          'removing the behavior component does not accept values',
        ),
      };
    }
    out.values = args['values'] as Record<string, PropertyValue>;
  }
  if (args['entityIds'] !== undefined) {
    const refused = furtherIdsError(args['entityIds'], out.entityId, 'setBehaviorProperties writes');
    if (refused !== null) return { ok: false, error: refused };
    out.entityIds = args['entityIds'] as string[];
  }
  return { ok: true, args: out };
}


const OWNED: readonly OwnedComponent[] = [
  'box',
  'model',
  'collider',
  'controller',
  'playerSpawn',
  'light',
  'surface',
  'modelAnimation',
  'instances',
  'materials',
  'fogVolume',
  'animator',
  'mover',
  'trigger',
  'switch',
  'health',
  'audioSource',
  'faceMovement',
  'materialParams',
  'effect',
  'virtualCamera',
  'cameraPath',
  'socketAttach',
  'viewAttach',
  'blockLayer',
  'blockFootprint',
  'behaviorGroup',
  'collectible',
  'patrol',
  'hitbox',
  'climbVolume',
  'gravity',
  'climbable',
  'ledge',
  'netObject',
  'netTransform',
  'cameraRegion',
  'probeVolume',
  'terrain',
  'spline',
  'architecture',
  'decal',
  'vertexPaint',
  'windZone',
  'interactor',
  'voxelWorld',
  'voxelStructure',
  'voxelPortal',
  'waterBody',
  'fogBody',
  'parts',
  'sprite',
  'physicsBody',
  'characterBody',
  'walker',
  'senses',
  'sharing',
];
// Box and model are added (a complete value) and removed
// like every other component (the Inspector's "+ Add component").
const REMOVABLE: readonly OwnedComponent[] = [
  'box',
  'model',
  'collider',
  'controller',
  'playerSpawn',
  'light',
  'surface',
  'modelAnimation',
  'instances',
  'materials',
  'fogVolume',
  'animator',
  'mover',
  'trigger',
  'switch',
  'health',
  'audioSource',
  'faceMovement',
  'materialParams',
  'effect',
  'virtualCamera',
  'cameraPath',
  'socketAttach',
  'viewAttach',
  'blockLayer',
  'blockFootprint',
  'behaviorGroup',
  'collectible',
  'patrol',
  'hitbox',
  'climbVolume',
  'gravity',
  'climbable',
  'ledge',
  'netObject',
  'netTransform',
  'cameraRegion',
  'probeVolume',
  'terrain',
  'spline',
  'architecture',
  'decal',
  'vertexPaint',
  'windZone',
  'interactor',
  'voxelWorld',
  'voxelStructure',
  'voxelPortal',
  'waterBody',
  'fogBody',
  'parts',
  'sprite',
  'physicsBody',
  'characterBody',
  'walker',
  'senses',
  'sharing',
];
/** The components whose ADD value may be `{}` (playerSpawn has no fields; the controller's capsule is optional). */
// A gravity body's fields are all optional too (the project's gravity on a 1 m body), a physics body's (a hollow box of its size),
// a character body's (an adult), a walker's (an adult in no hurry), the senses' (a person who looks out for the players),
// a climb mark's (its ledges can be held, and it can be vaulted) and an object's online sharing (the server decides it).
const MARKER_COMPONENTS: readonly string[] = ['controller', 'playerSpawn', 'gravity', 'physicsBody', 'characterBody', 'walker', 'senses', 'climbable', 'sharing'];
const UNOWNED = ['transform', 'behavior', 'prefab'];

/** Whether `setComponent` takes this component (createEntity's refusal names it). */
export function isSetComponentName(name: string): boolean {
  return (OWNED as readonly string[]).includes(name);
}

/**
 * The components `setComponent` adds, as one list: `createEntity` takes the
 * same ones in its `components` (bar those its `kind` makes), so an object
 * can be made whole in one command.
 */
export const SET_COMPONENT_NAMES: readonly OwnedComponent[] = OWNED;
const COMPONENT_EXPECTED =
  'one of "box", "model", "collider", "controller", "playerSpawn", "light", "surface", "modelAnimation", "instances", "materials", "materialParams", "effect"';


export function validateSetComponentArgs(
  args: Record<string, unknown>,
): ArgsOk<SetComponentArgs> | { ok: false; error: CommandError } {
  const { entityIds, ...one } = args;
  if (entityIds === undefined) return validateSetComponentOne(one);
  const refused = furtherIdsError(entityIds, one['entityId'], 'setComponent writes');
  if (refused !== null) return { ok: false, error: refused };
  const ids = entityIds as string[];
  const { values: own, ...first } = one;
  const r = validateSetComponentOne(first);
  if (!r.ok) return r;
  if (own === undefined) return { ok: true, args: { ...r.args, entityIds: ids } };
  const misfit = ownListError(own, ids.length, '/args/values', 'partial values');
  if (misfit !== null) return { ok: false, error: misfit };
  const values = own as unknown[];
  const checked: (Record<string, unknown> | null)[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = validateSetComponentOne({ entityId: ids[i], component: first['component'], value: values[i] });
    if (!v.ok) return { ok: false, error: { ...v.error, path: v.error.path?.replace(/^\/args\/value/, `/args/values/${i}`) } as CommandError };
    checked.push(v.args.value);
  }
  return { ok: true, args: { ...r.args, entityIds: ids, values: checked } };
}

function validateSetComponentOne(
  args: Record<string, unknown>,
): ArgsOk<SetComponentArgs> | { ok: false; error: CommandError } {
  for (const key of Object.keys(args)) {
    if (key !== 'entityId' && key !== 'component' && key !== 'value') {
      return { ok: false, error: fieldUnexpected(`/args/${key}`, key, 'entityId, component, value, entityIds and values (optional)') };
    }
  }
  if (args['entityId'] === undefined) {
    return { ok: false, error: fieldMissing('/args/entityId', 'entityId') };
  }
  if (typeof args['entityId'] !== 'string') {
    return { ok: false, error: fieldType('/args/entityId', args['entityId'], 'string (entity ID)') };
  }
  if (args['component'] === undefined) {
    return { ok: false, error: fieldMissing('/args/component', 'component') };
  }
  const component = args['component'];
  if (typeof component !== 'string') {
    return { ok: false, error: fieldType('/args/component', component, COMPONENT_EXPECTED) };
  }
  if (!(OWNED as readonly string[]).includes(component)) {
    // `transform`/`behavior`/`prefab` are owned elsewhere; anything else is
    // not a component name at all. Both are `field_value` at /args/component.
    return {
      ok: false,
      error: fieldValue(
        '/args/component',
        component,
        // The committed prefab failure fixture pins this string for the
        // unowned names (`transform`/`behavior`/`prefab`); genuinely unknown
        // names report the full v3 union.
        UNOWNED.includes(component)
          ? 'one of "box", "camera", "model", "collider", "controller"'
          : COMPONENT_EXPECTED,
        UNOWNED.includes(component)
          ? 'component is owned by another operation'
          : 'component must be one of the three owned component names',
      ),
    };
  }
  if (args['value'] === undefined) {
    return { ok: false, error: fieldMissing('/args/value', 'value') };
  }
  const value = args['value'];
  // `null` removes an add-capable component (every owned component,
  // box/camera/model included).
  if (value === null) {
    if (!(REMOVABLE as readonly string[]).includes(component)) {
      return {
        ok: false,
        error: fieldValue(
          '/args/value',
          null,
          `object (non-empty partial ${component})`,
          'value: null is a removal only for an add-capable component; box/camera/model are field edits',
        ),
      };
    }
    return { ok: true, args: { entityId: args['entityId'], component: component as OwnedComponent, value: null } };
  }
  // A retired component whose fields went with its system is refused as retired, before its fields are read.
  if ((RETIRED_COMPONENTS as readonly string[]).includes(component)) return { ok: false, error: retiredOpRefusal(`object ${args['entityId']} ${component}`) };
  if (!isPlainObjectStrict(value)) {
    return { ok: false, error: fieldType('/args/value', value, 'object (non-empty partial component)') };
  }
  const fields = (COMPONENT_FIELD_ORDER as Record<string, readonly string[] | undefined>)[component] ?? [];
  const keys = Object.keys(value);
  // The `controller`/`playerSpawn` markers have no fields, so their ADD value
  // is exactly `{}`; every other component requires a non-empty partial object.
  if (keys.length === 0 && !MARKER_COMPONENTS.includes(component)) {
    return {
      ok: false,
      error: fieldValue(
        '/args/value',
        {},
        `non-empty object: at least one of ${fields.join(', ')}`,
        'value must be a non-empty partial component (absent fields are unchanged)',
      ),
    };
  }
  for (const key of keys) {
    // A material mapping's keys are material names (the model validates them).
    if (component === 'materials' || component === 'materialParams') break;
    if (!fields.includes(key)) {
      return {
        ok: false,
        error: {
          code: 'field_unexpected',
          cls: 'validation',
          path: `/args/value/${key}`,
          found: value[key],
          expected: `one of ${fields.map((f) => `"${f}"`).join(', ')}`,
          message: 'unknown component field',
        },
      };
    }
  }
  // Structural field checks; value rules (ranges, color syntax, camera
  // constraints, box/camera exclusivity) are the model's, re-checked by the
  // resulting-document validation.
  if (component === 'box') {
    if (value['size'] !== undefined && !Array.isArray(value['size'])) {
      return { ok: false, error: fieldType('/args/value/size', value['size'], 'array of 3 finite numbers') };
    }
    if (value['material'] !== undefined) {
      if (!isPlainObjectStrict(value['material'])) {
        return { ok: false, error: fieldType('/args/value/material', value['material'], 'object { color }') };
      }
      for (const mk of Object.keys(value['material'])) {
        if (mk !== 'color') {
          return { ok: false, error: fieldUnexpected(`/args/value/material/${mk}`, mk, 'color') };
        }
      }
    }
  } else if (component === 'collider') {
    const shape = value['shape'];
    // An optional field alone is edited (the shape stays).
    if (shape === undefined && COLLIDER_OPTIONAL_FIELDS.some((f) => value[f] !== undefined)) return { ok: true, args: { entityId: args['entityId'], component: component as OwnedComponent, value } };
    if (!isPlainObjectStrict(shape)) {
      return { ok: false, error: fieldType('/args/value/shape', shape, 'object ({ type: "box"|"polygon"|"sphere"|"capsule"|"cylinder"|"convex"|"mesh"|"compound"|"model", ... })') };
    }
    // The 3D shapes (the project's physics dimension is the model's rule).
    if (!(COLLIDER_SHAPE_TYPES as readonly unknown[]).includes(shape['type'])) {
      return {
        ok: false,
        error: fieldValue(
          '/args/value/shape/type',
          shape['type'],
          '"box", "polygon", "sphere", "capsule", "cylinder", "convex", "mesh", "compound" or "model"',
          'collider.shape.type must be "box", "polygon", "sphere", "capsule", "cylinder", "convex", "mesh", "compound" or "model"',
        ),
      };
    }
    // Deeper shape rules (ranges, convexity, vertex caps) are the model's,
    // re-checked by the resulting-document validation (`collider_shape_invalid`).
  } else if (component === 'controller') {
    // `capsule` (an object, or null to go back to the default);
    // its values are the model's (re-checked by the resulting-document validation).
    const capsule = value['capsule'];
    if (capsule !== undefined && capsule !== null && !isPlainObjectStrict(capsule)) {
      return { ok: false, error: fieldType('/args/value/capsule', capsule, 'object { radius, height, offset? } or null') };
    }
  } else if (component === 'playerSpawn') {
    // `yaw` (degrees, or null for none); its range is the model's.
    const yaw = value['yaw'];
    if (yaw !== undefined && yaw !== null && typeof yaw !== 'number') {
      return { ok: false, error: fieldType('/args/value/yaw', yaw, 'number (degrees) or null') };
    }
  } else if (
    component === 'light' ||
    component === 'surface' ||
    component === 'modelAnimation' ||
    component === 'instances' ||
    component === 'materials' ||
    component === 'materialParams' ||
    component === 'effect' ||
    component === 'virtualCamera' ||
    component === 'cameraPath' ||
    component === 'socketAttach' ||
    component === 'viewAttach' ||
    component === 'blockLayer' ||
    component === 'blockFootprint' ||
    component === 'behaviorGroup' ||
    component === 'fogVolume' ||
    component === 'animator' ||
    component === 'mover' ||
    component === 'trigger' ||
    component === 'switch' ||
    component === 'health' ||
    component === 'audioSource' ||
    component === 'faceMovement' ||
    component === 'collectible' ||
    component === 'patrol' ||
    component === 'hitbox' ||
    component === 'climbVolume' ||
    component === 'gravity' ||
    component === 'climbable' ||
    component === 'ledge' ||
    component === 'netObject' ||
    component === 'netTransform' ||
    component === 'cameraRegion' ||
    component === 'probeVolume' ||
    component === 'terrain' ||
    component === 'spline' ||
    component === 'architecture' ||
    component === 'decal' ||
    component === 'vertexPaint' ||
    component === 'windZone' ||
    component === 'interactor' ||
    component === 'voxelWorld' ||
    component === 'voxelStructure' ||
    component === 'voxelPortal' ||
    component === 'waterBody' ||
    component === 'fogBody' ||
    component === 'parts' ||
    component === 'sprite' ||
    component === 'physicsBody' ||
    component === 'characterBody' ||
    component === 'walker' ||
    component === 'senses' ||
    component === 'sharing'
  ) {
    // The v3 field values (types, ranges, requiredness, the role-binding
    // stages) are the model's and the role-binding helper's; nothing structural is
    // re-implemented here.
  } else {
    // `piece` alone (a string, or null for the whole file) edits the piece.
    const piece = value['piece'];
    if (piece !== undefined && piece !== null && typeof piece !== 'string') {
      return { ok: false, error: fieldType('/args/value/piece', piece, 'string (piece name) or null') };
    }
    const asset = value['asset'];
    if (asset === undefined && piece !== undefined) return { ok: true, args: { entityId: args['entityId'], component: component as OwnedComponent, value } };
    if (!isPlainObjectStrict(asset)) {
      return { ok: false, error: fieldType('/args/value/asset', asset, 'object { assetId }') };
    }
    for (const ak of Object.keys(asset)) {
      if (ak !== 'assetId') {
        return { ok: false, error: fieldUnexpected(`/args/value/asset/${ak}`, ak, 'assetId') };
      }
    }
    if (typeof asset['assetId'] !== 'string') {
      return { ok: false, error: fieldType('/args/value/asset/assetId', asset['assetId'], 'string (asset ID)') };
    }
  }
  return { ok: true, args: { entityId: args['entityId'], component: component as OwnedComponent, value } };
}

export function validateSetSettingsArgs(
  args: Record<string, unknown>,
  registry: readonly SettingsKeySpec[],
): ArgsOk<SetSettingsArgs> | { ok: false; error: CommandError } {
  for (const key of Object.keys(args)) {
    if (key !== 'settings') {
      return { ok: false, error: fieldUnexpected(`/args/${key}`, key, 'settings') };
    }
  }
  if (args['settings'] === undefined) {
    return { ok: false, error: fieldMissing('/args/settings', 'settings') };
  }
  const settings = args['settings'];
  if (!isPlainObjectStrict(settings)) {
    return { ok: false, error: fieldType('/args/settings', settings, 'object (SettingsMap)') };
  }
  if (Object.keys(settings).length === 0) {
    return {
      ok: false,
      error: fieldValue(
        '/args/settings',
        {},
        'non-empty object of declared settings keys',
        'settings must be a non-empty partial map (a key cannot be removed)',
      ),
    };
  }
  for (const key of Object.keys(settings)) {
    if (!KEY_RE.test(key)) {
      return {
        ok: false,
        error: fieldValue(
          `/args/settings/${key}`,
          key,
          'key syntax ^[a-z][a-z0-9_]{0,63}$',
          'settings key does not use the declared key syntax',
        ),
      };
    }
    const spec = registry.find((s) => s.key === key);
    if (spec === undefined) return { ok: false, error: settingUnknown(key) };
    const v = settings[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return {
        ok: false,
        error: {
          code: 'field_type',
          cls: 'validation',
          path: `/args/settings/${key}`,
          key,
          found: v,
          expected: 'number',
          message: `setting '${key}' must be a number`,
        },
      };
    }
    const expected = settingsRangeText(spec);
    const belowMin =
      spec.min !== undefined && (spec.minExclusive === true ? v <= spec.min : v < spec.min);
    const aboveMax =
      spec.max !== undefined && (spec.maxExclusive === true ? v >= spec.max : v > spec.max);
    // Whole numbers / a choice of values (the step rate, the voice count).
    const notAllowed = (spec.integer === true && !Number.isInteger(v)) || (spec.values !== undefined && !spec.values.includes(v));
    if (belowMin || aboveMax || notAllowed) {
      return {
        ok: false,
        error: {
          code: 'field_value',
          cls: 'validation',
          path: `/args/settings/${key}`,
          key,
          found: v,
          expected,
          message: notAllowed ? `setting '${key}' is not one of its allowed values` : `setting '${key}' is outside its declared range`,
        },
      };
    }
  }
  return { ok: true, args: { settings: settings as SetSettingsArgs['settings'] } };
}

/** Human-readable range text for a settings spec (used in `field_value.expected`). */
export function settingsRangeText(spec: SettingsKeySpec): string {
  if (spec.values !== undefined) return `one of ${spec.values.join(', ')}`;
  const lo = spec.min === undefined ? '' : `${spec.minExclusive === true ? '(' : '['}${spec.min}, `;
  const hi = spec.max === undefined ? '' : `${spec.max}${spec.maxExclusive === true ? ')' : ']'}`;
  return `${spec.integer === true ? 'integer' : 'number'} in ${lo}${hi}`;
}

export function validateAcknowledgeBehaviorTrustArgs(
  args: Record<string, unknown>,
): ArgsOk<AcknowledgeBehaviorTrustArgs> | { ok: false; error: CommandError } {
  for (const key of Object.keys(args)) {
    if (key !== 'sourceDigest') {
      return { ok: false, error: fieldUnexpected(`/args/${key}`, key, 'sourceDigest') };
    }
  }
  if (args['sourceDigest'] === undefined) {
    return { ok: false, error: fieldMissing('/args/sourceDigest', 'sourceDigest') };
  }
  if (typeof args['sourceDigest'] !== 'string') {
    return { ok: false, error: fieldType('/args/sourceDigest', args['sourceDigest'], 'string (64 hex)') };
  }
  if (!DIGEST_RE.test(args['sourceDigest'])) {
    return { ok: false, error: digestInvalid('/args/sourceDigest', args['sourceDigest']) };
  }
  return { ok: true, args: { sourceDigest: args['sourceDigest'] } };
}
