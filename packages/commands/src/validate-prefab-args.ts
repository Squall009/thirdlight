/**
 * Strict `args` schema validation for the prefab mutation ops.
 *
 * Same conventions as the entity and content args passes: unknown fields ⇒
 * `field_unexpected`; missing ⇒ `field_missing`; wrong JSON type ⇒
 * `field_type`; right type / wrong value ⇒ `field_value`. Structural checks
 * live here; the model remains the authority for document value rules, so
 * transform numbers and behavior values are re-checked by the resulting-state
 * validation (step 5) unless the contract names an op-level error.
 *
 * Op-level precondition order (existence, reference resolution, forbidden
 * capture contents, overrides) is owned by the op implementations
 * (`prefab-ops.ts`): pipeline step 4 checks the revision BEFORE any
 * argument validation.
 */

import {
  fieldMissing,
  fieldType,
  fieldUnexpected,
  fieldValue,
  isPlainObjectStrict,
  limitsExceeded,
} from './errors';
import { MAX_PREFAB_OVERRIDES as MAX_OVERRIDES, isPartKey } from '@thirdlight/project-model';
import type { CreatePrefabVariantArgs, PrefabOverrideTargetArgs, UnpackPrefabArgs } from './prefab-link-types';
import type {
  CommandError,
  CreatePrefabArgs,
  InstantiatePrefabArgs,
  UpdatePrefabArgs,
  PartialTransformArgs,
  PropertyOverride,
} from './types';

export interface PrefabArgsOk<T> {
  ok: true;
  args: T;
}

export { MAX_OVERRIDES };

const TRANSFORM_FIELDS = ['position', 'rotation', 'scale'] as const;

function validateTransform(
  value: unknown,
  path: string,
): PartialTransformArgs | { error: CommandError } {
  if (!isPlainObjectStrict(value)) {
    return { error: fieldType(path, value, 'object with optional position, rotation, scale') };
  }
  for (const key of Object.keys(value)) {
    if (!(TRANSFORM_FIELDS as readonly string[]).includes(key)) {
      return {
        error: fieldUnexpected(`${path}/${key}`, key, 'position, rotation, scale'),
      };
    }
  }
  const out: PartialTransformArgs = {};
  for (const f of TRANSFORM_FIELDS) {
    const v = value[f];
    if (v === undefined) continue;
    if (!Array.isArray(v)) {
      return {
        error: fieldType(
          `${path}/${f}`,
          v,
          f === 'rotation' ? 'array of 4 finite numbers' : 'array of 3 finite numbers',
        ),
      };
    }
    // Element values (finiteness, ranges, quaternion norm) are checked by the
    // project-model validation of the resulting scene.
    if (f === 'position') out.position = v.slice() as readonly number[];
    else if (f === 'rotation') out.rotation = v.slice() as readonly number[];
    else out.scale = v.slice() as readonly number[];
  }
  return out;
}

/** `createPrefab` args. */
export function validateCreatePrefabArgs(
  args: Record<string, unknown>,
): PrefabArgsOk<CreatePrefabArgs> | { ok: false; error: CommandError } {
  const KNOWN = 'prefabId, displayName, sourceEntityId';
  for (const key of Object.keys(args)) {
    if (!['prefabId', 'displayName', 'sourceEntityId'].includes(key)) {
      return { ok: false, error: fieldUnexpected(`/args/${key}`, key, KNOWN) };
    }
  }
  if (args['prefabId'] === undefined) {
    return { ok: false, error: fieldMissing('/args/prefabId', 'prefabId') };
  }
  if (typeof args['prefabId'] !== 'string') {
    return { ok: false, error: fieldType('/args/prefabId', args['prefabId'], 'string (prefab ID)') };
  }
  if (args['displayName'] === undefined) {
    return { ok: false, error: fieldMissing('/args/displayName', 'displayName') };
  }
  if (typeof args['displayName'] !== 'string') {
    return { ok: false, error: fieldType('/args/displayName', args['displayName'], 'string') };
  }
  if (args['sourceEntityId'] === undefined) {
    return { ok: false, error: fieldMissing('/args/sourceEntityId', 'sourceEntityId') };
  }
  if (typeof args['sourceEntityId'] !== 'string') {
    return {
      ok: false,
      error: fieldType('/args/sourceEntityId', args['sourceEntityId'], 'string (entity ID)'),
    };
  }
  return {
    ok: true,
    args: {
      prefabId: args['prefabId'],
      displayName: args['displayName'],
      sourceEntityId: args['sourceEntityId'],
    },
  };
}

/** `updatePrefab` args. */
export function validateUpdatePrefabArgs(
  args: Record<string, unknown>,
): PrefabArgsOk<UpdatePrefabArgs> | { ok: false; error: CommandError } {
  const KNOWN = 'prefabId, fromEntity (absent: a rename), displayName (optional)';
  for (const key of Object.keys(args)) {
    if (!['prefabId', 'fromEntity', 'displayName'].includes(key)) {
      return { ok: false, error: fieldUnexpected(`/args/${key}`, key, KNOWN) };
    }
  }
  for (const [key, what] of [['prefabId', 'prefab ID'], ['fromEntity', 'entity ID']] as const) {
    // Without fromEntity the contents stay: a rename, so the name is then required.
    if (args[key] === undefined && (key === 'prefabId' || args['displayName'] === undefined)) return { ok: false, error: fieldMissing(`/args/${key}`, key) };
    if (args[key] !== undefined && typeof args[key] !== 'string') return { ok: false, error: fieldType(`/args/${key}`, args[key], `string (${what})`) };
  }
  const displayName = args['displayName'];
  if (displayName !== undefined && typeof displayName !== 'string') {
    return { ok: false, error: fieldType('/args/displayName', displayName, 'string') };
  }
  const fromEntity = args['fromEntity'] as string | undefined;
  return {
    ok: true,
    args: {
      prefabId: args['prefabId'] as string,
      ...(fromEntity !== undefined ? { fromEntity } : {}),
      ...(displayName !== undefined ? { displayName } : {}),
    },
  };
}

/** `instantiatePrefab` args (overrides ≤ 64, pairs unique). */
export function validateInstantiatePrefabArgs(
  args: Record<string, unknown>,
): PrefabArgsOk<InstantiatePrefabArgs> | { ok: false; error: CommandError } {
  const KNOWN = 'prefabId, parentId (optional), name (optional), transform (optional), overrides (optional)';
  for (const key of Object.keys(args)) {
    if (!['prefabId', 'parentId', 'name', 'transform', 'overrides'].includes(key)) {
      return { ok: false, error: fieldUnexpected(`/args/${key}`, key, KNOWN) };
    }
  }
  if (args['prefabId'] === undefined) {
    return { ok: false, error: fieldMissing('/args/prefabId', 'prefabId') };
  }
  if (typeof args['prefabId'] !== 'string') {
    return { ok: false, error: fieldType('/args/prefabId', args['prefabId'], 'string (prefab ID)') };
  }
  const out: InstantiatePrefabArgs = { prefabId: args['prefabId'] };
  if (args['parentId'] !== undefined) {
    const parentId = args['parentId'];
    if (parentId !== null && typeof parentId !== 'string') {
      return {
        ok: false,
        error: fieldType('/args/parentId', parentId, 'existing entity ID or null'),
      };
    }
    out.parentId = parentId as string | null;
  }
  if (args['name'] !== undefined) {
    if (typeof args['name'] !== 'string') return { ok: false, error: fieldType('/args/name', args['name'], 'string') };
    out.name = args['name'];
  }
  if (args['transform'] !== undefined) {
    const t = validateTransform(args['transform'], '/args/transform');
    if ('error' in t) return { ok: false, error: t.error };
    out.transform = t;
  }
  if (args['overrides'] !== undefined) {
    const raw = args['overrides'];
    if (!Array.isArray(raw)) {
      return { ok: false, error: fieldType('/args/overrides', raw, 'array of { localId (optional), key, value }') };
    }
    if (raw.length > MAX_OVERRIDES) {
      return {
        ok: false,
        error: limitsExceeded('overrides', raw.length, MAX_OVERRIDES),
      };
    }
    const overrides: PropertyOverride[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < raw.length; i++) {
      const path = `/args/overrides/${i}`;
      const o = raw[i];
      if (!isPlainObjectStrict(o)) {
        return { ok: false, error: fieldType(path, o, 'object { localId (optional), key, value }') };
      }
      for (const key of Object.keys(o)) {
        if (!['localId', 'key', 'value'].includes(key)) {
          return { ok: false, error: fieldUnexpected(`${path}/${key}`, key, 'localId, key, value') };
        }
      }
      const localId = o['localId'];
      if (localId !== undefined && typeof localId !== 'string') {
        return { ok: false, error: fieldType(`${path}/localId`, localId, 'string (localId)') };
      }
      if (o['key'] === undefined) {
        return { ok: false, error: fieldMissing(`${path}/key`, 'key') };
      }
      if (typeof o['key'] !== 'string') {
        return { ok: false, error: fieldType(`${path}/key`, o['key'], 'string (declared key)') };
      }
      if (!Object.prototype.hasOwnProperty.call(o, 'value')) {
        return { ok: false, error: fieldMissing(`${path}/value`, 'value') };
      }
      const pair = `${localId ?? ''}\u0000${o['key']}`;
      if (seen.has(pair)) {
        return {
          ok: false,
          error: fieldValue(
            `${path}/key`,
            o['key'],
            'a unique (localId, key) pair',
            'an override may address each (localId, key) pair at most once',
          ),
        };
      }
      seen.add(pair);
      overrides.push({
        ...(localId !== undefined ? { localId } : {}),
        key: o['key'],
        value: o['value'] as PropertyOverride['value'],
      });
    }
    out.overrides = overrides;
  }
  return { ok: true, args: out };
}

/** Unknown fields refused, the named string fields required, the optional ones typed. */
function checkFields(
  args: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
): CommandError | null {
  const known = [...required, ...optional];
  for (const key of Object.keys(args)) {
    if (!known.includes(key)) return fieldUnexpected(`/args/${key}`, key, known.join(', '));
  }
  for (const key of required) {
    if (args[key] === undefined) return fieldMissing(`/args/${key}`, key);
    if (typeof args[key] !== 'string') return fieldType(`/args/${key}`, args[key], 'string');
  }
  return null;
}

/** `revertPrefabOverrides` / `applyPrefabOverrides` args: `{entityId, part?, path?, all?}`. */
export function validatePrefabOverrideTargetArgs(
  args: Record<string, unknown>,
): PrefabArgsOk<PrefabOverrideTargetArgs> | { ok: false; error: CommandError } {
  const bad = checkFields(args, ['entityId'], ['part', 'path', 'all']);
  if (bad !== null) return { ok: false, error: bad };
  for (const key of ['part', 'path'] as const) {
    if (args[key] !== undefined && typeof args[key] !== 'string') return { ok: false, error: fieldType(`/args/${key}`, args[key], 'string') };
  }
  if (typeof args['part'] === 'string' && !isPartKey(args['part'])) {
    return { ok: false, error: fieldValue('/args/part', args['part'], 'local ids joined by /', "part is a part's path in the copy's prefab") };
  }
  if (typeof args['path'] === 'string' && !/^(name|tags|components\/[^/]+(\/[^/]+)*)$/.test(args['path'])) {
    return { ok: false, error: fieldValue('/args/path', args['path'], 'name, tags or components/<component>[/<field>…]', 'path names a field of the part') };
  }
  if (args['all'] !== undefined && typeof args['all'] !== 'boolean') return { ok: false, error: fieldType('/args/all', args['all'], 'boolean') };
  if (args['all'] === true && (args['part'] !== undefined || args['path'] !== undefined)) {
    return { ok: false, error: fieldValue('/args/all', true, 'all alone, or part/path', 'all names every override: give it without part or path') };
  }
  const out: PrefabOverrideTargetArgs = { entityId: args['entityId'] as string };
  if (typeof args['part'] === 'string') out.part = args['part'];
  if (typeof args['path'] === 'string') out.path = args['path'];
  if (args['all'] === true) out.all = true;
  return { ok: true, args: out };
}

/** `unpackPrefab` args. */
export function validateUnpackPrefabArgs(args: Record<string, unknown>): PrefabArgsOk<UnpackPrefabArgs> | { ok: false; error: CommandError } {
  const bad = checkFields(args, ['entityId'], []);
  if (bad !== null) return { ok: false, error: bad };
  return { ok: true, args: { entityId: args['entityId'] as string } };
}

/** `createPrefabVariant` args. */
export function validateCreatePrefabVariantArgs(args: Record<string, unknown>): PrefabArgsOk<CreatePrefabVariantArgs> | { ok: false; error: CommandError } {
  const bad = checkFields(args, ['basePrefabId', 'prefabId', 'displayName'], []);
  if (bad !== null) return { ok: false, error: bad };
  return { ok: true, args: { basePrefabId: args['basePrefabId'] as string, prefabId: args['prefabId'] as string, displayName: args['displayName'] as string } };
}
