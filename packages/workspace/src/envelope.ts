/**
 * The single-file authoring-state envelope of a storage v3 project
 * (`scenes/main.json`) and the retry-record rules every
 * storage v4 file shares.
 *
 * - A v3 envelope is only READ now: the automatic v3 → v4 upgrade on open
 *   loads it (load pipeline, first failure wins: strict parse → root
 *   object → `storageVersion` → `type` → `projectId` → the six-key set → the
 *   version-combination check → the v3 content block and scene → the retry
 *   block; the manifest cross-checks need the separate manifest file and run
 *   in the session loader).
 * - Storage versions 1 and 2 are not supported: such an envelope is refused with `storage_version_unsupported`.
 * - `validateRetryBlock` / the record-result shape check are shared
 *   with the v4 files (`store-v4.ts`).
 */
import { DIGEST_RE, ID_RE, isDigest, REQUEST_ID_RE } from '@thirdlight/project-model';

import type { ContentCatalogV3, SceneV3 } from '@thirdlight/project-model';
import type { LoadDetail, UnavailableReason } from './errors';
import {
  parseDocumentBytes,
  upgradeAudioAssets,
  validateContentV3,
  validateSceneV3,
  validateSceneV4,
} from '@thirdlight/project-model';
import { MUTATION_OPS, type ChangeData, type MutationOp, type MutationSuccess } from '@thirdlight/commands';

import { isPlainObjectStrict, isSafeInt, pointerSegment } from './errors';

/** The constant recorded in every retry block. */
export const RETRY_RETENTION = 128;
/**
 * The retry-record format a storage-v4 file is written with.
 * Version 1 (no `recordVersion` key in the retry block) stores the success
 * payload; version 2
 * also stores the acknowledged `sceneId` (the scene the command edited;
 * absent for a scene-index change), so an identical retry replays the live
 * acknowledgement. Both are read; only version 2 is written. A v3 envelope's
 * retry block never carries the key.
 */
export const RETRY_RECORD_VERSION = 2;
/** The envelope discriminator. */
export const ENVELOPE_TYPE = 'authoring-state';

/** The project-model ID syntax (project/scene/entity IDs). */
export { ID_RE };

/** One durable retry record. */
export interface RetryRecord {
  requestId: string;
  digest: string;
  appliedRevision: number;
  /**
   * The full success payload as originally acked, `duplicated: false`;
   * in a record-version-2 block also the acked `sceneId`.
   */
  result: MutationSuccess;
}

/** Load-pipeline outcome for one v3 envelope byte blob. */
export type EnvelopeLoad =
  | {
      ok: true;
      storageVersion: 3;
      scene: SceneV3;
      content: ContentCatalogV3;
      records: RetryRecord[];
    }
  | {
      ok: false;
      reason: UnavailableReason;
      errors: readonly LoadDetail[];
      count: number;
    };

/**
 * Run the load validation pipeline over raw v3 envelope bytes
 * (step 8, the manifest + cross-document checks, needs the separate manifest
 * file and runs in the session loader). A storage v1/v2 envelope is refused
 * with `storage_version_unsupported`.
 */
export function validateEnvelope(bytes: Uint8Array, dirName: string): EnvelopeLoad {
  // 1. Strict parse.
  const parsed = parseDocumentBytes(bytes);
  if (!parsed.ok) {
    return { ok: false, reason: parsed.error.code, errors: [parsed.error], count: 1 };
  }
  // 2. Root is an object.
  const root = parsed.value;
  if (!isPlainObjectStrict(root)) {
    return fail('envelope_invalid', [
      {
        code: 'field_type',
        path: '',
        message: 'envelope root must be a JSON object',
        expected: 'object',
      },
    ]);
  }
  // 3. storageVersion 3 (the only single-file envelope still read); any
  //    other value stops deeper checks.
  const sv = root['storageVersion'];
  if (sv === 1 || sv === 2) {
    return fail('storage_version_unsupported', [
      {
        code: 'storage_version_unsupported',
        path: '/storageVersion',
        message: `this project is stored as storage version ${sv} (a single-scene format), which this version no longer opens`,
        found: sv,
        expected: '3 (upgraded to 4 on open) or a storage v4 project',
        hint: 'convert it with an earlier Thirdlight version (migrateProjectCopy / migrateProjectCopyV3 to storage v3), then open it here',
        knownVersions: [3, 4],
      },
    ]);
  }
  if (sv !== 3) {
    return fail('storage_version_unsupported', [
      {
        code: 'storage_version_unsupported',
        path: '/storageVersion',
        message: 'envelope storageVersion is not known (storage v3 envelopes are read and upgraded; v4 projects have no single envelope)',
        found: bounded(sv),
        expected: '3',
        knownVersions: [3, 4],
      },
    ]);
  }
  // 4. type discriminator (no auto-detection or fallback to a bare scene).
  if (root['type'] !== ENVELOPE_TYPE) {
    return fail('envelope_invalid', [
      {
        code: 'field_value',
        path: '/type',
        message: 'envelope type must be "authoring-state"',
        found: bounded(root['type']),
        expected: '"authoring-state"',
      },
    ]);
  }
  // 5. projectId equals the directory name.
  const pid = root['projectId'];
  if (typeof pid !== 'string' || !ID_RE.test(pid) || pid !== dirName) {
    return fail('envelope_project_mismatch', [
      {
        code: 'envelope_project_mismatch',
        path: '/projectId',
        message: 'envelope projectId must equal the project directory name',
        found: bounded(pid),
        expected: dirName,
      },
    ]);
  }
  return validateV3Envelope(root, pid);
}

/**
 * The `storageVersion` 3 branch. Normative order:
 * the six-key envelope set ⇒ `envelope_invalid`; the version-combination check
 * (`scene.schemaVersion` must be 3) **before** any scene/content field
 * validation ⇒ a single `version_combination_unsupported`; then the six-key
 * `content` block (`validateContentV3` — it enforces the canonical
 * `content_bytes` ≤ 1 048 576 and `game_bytes` ≤ 16 384 budgets) and the v3
 * scene (`validateSceneV3`), both evaluated and both error sets reported when
 * both fail; finally the retry block. The cross-block `validateProjectV3`
 * (game/cue/animation references) runs in the session loader, which holds the
 * manifest.
 */
function validateV3Envelope(root: Record<string, unknown>, pid: string): EnvelopeLoad {
  // The top-level six-key set.
  const WANT = ['storageVersion', 'type', 'projectId', 'scene', 'content', 'retry'] as const;
  for (const k of WANT) {
    if (!(k in root)) {
      return fail('envelope_invalid', [
        {
          code: 'field_missing',
          path: `/${k}`,
          message: `required envelope field '${k}' is missing`,
          expected: 'present',
        },
      ]);
    }
  }
  for (const k of Object.keys(root)) {
    if (!(WANT as readonly string[]).includes(k)) {
      return fail('envelope_invalid', [
        {
          code: 'field_unexpected',
          path: `/${pointerSegment(k)}`,
          message: 'unknown field is not permitted in the envelope (strict schema drops nothing)',
          found: k,
          expected: `known fields: ${WANT.join(', ')}`,
        },
      ]);
    }
  }
  // The version-combination check BEFORE any scene/content field
  // validation: a v3 envelope must carry a schemaVersion 3 scene.
  const sceneRaw = root['scene'];
  const sceneSchema = isPlainObjectStrict(sceneRaw) ? sceneRaw['schemaVersion'] : undefined;
  if (sceneSchema !== 3) {
    return fail('version_combination_unsupported', [
      {
        code: 'version_combination_unsupported',
        path: '/scene/schemaVersion',
        message: 'a storageVersion 3 envelope requires scene schemaVersion 3 (the only passable v3 combination)',
        found: bounded(sceneSchema),
        expected: '3',
      },
    ]);
  }
  // The content key set — exactly the six v3 keys; a missing or unknown
  // key is `envelope_invalid` (the envelope's own key-set rule, matching the
  // model's v3 envelope branch).
  const contentRaw = root['content'];
  if (!isPlainObjectStrict(contentRaw)) {
    return fail('envelope_invalid', [
      {
        code: 'field_type',
        path: '/content',
        message: 'the content block must be an object',
        found: bounded(contentRaw),
        expected: 'object',
      },
    ]);
  }
  const WANT_CONTENT = ['assets', 'prefabs', 'behaviors', 'settings', 'behaviorTrust', 'game'] as const;
  for (const k of WANT_CONTENT) {
    if (!(k in contentRaw)) {
      return fail('envelope_invalid', [
        {
          code: 'field_missing',
          path: `/content/${k}`,
          message: `required v3 content key '${k}' is missing`,
          expected: 'present',
        },
      ]);
    }
  }
  for (const k of Object.keys(contentRaw)) {
    // `tags` (the tag registry) is the one optional content key.
    if (!(WANT_CONTENT as readonly string[]).includes(k) && k !== 'tags') {
      return fail('envelope_invalid', [
        {
          code: 'field_unexpected',
          path: `/content/${pointerSegment(k)}`,
          message: 'unknown v3 content key is not permitted (the six-key set is exact)',
          found: k,
          expected: `known keys: ${WANT_CONTENT.join(', ')}`,
        },
      ]);
    }
  }
  // Content (six-key v3 block, incl. both byte budgets) and
  // scene; both are evaluated and both error sets are reported when both
  // fail.
  const sceneRes = validateSceneV3(sceneRaw);
  // Its audio records in the one-kind shape (the move to storage v4 writes them so).
  const contentRes = validateContentV3(upgradeAudioAssets(contentRaw).content);
  if (!sceneRes.ok || !contentRes.ok) {
    const errors: LoadDetail[] = [];
    let count = 0;
    if (!sceneRes.ok) {
      errors.push(...(sceneRes.errors.slice(0, 10) as readonly LoadDetail[]));
      count += sceneRes.errors.length;
    }
    if (!contentRes.ok) {
      errors.push(...(contentRes.errors.slice(0, 10) as readonly LoadDetail[]));
      count += contentRes.errors.length;
    }
    return {
      ok: false,
      reason: !sceneRes.ok ? 'scene_invalid' : 'content_invalid',
      errors,
      count,
    };
  }
  // Retry block (a record may carry any mutation op, `MUTATION_OPS`).
  const scene = sceneRes.normalized as SceneV3;
  const retryRes = validateRetryBlock(root['retry'], scene.revision, pid, 3);
  if (!retryRes.ok) {
    return { ok: false, reason: 'retry_records_invalid', errors: [retryRes.error], count: 1 };
  }
  return {
    ok: true,
    storageVersion: 3,
    scene,
    content: contentRes.normalized as ContentCatalogV3,
    records: retryRes.records,
  };
}

function fail(
  reason: Extract<EnvelopeLoad, { ok: false }>['reason'],
  errors: readonly LoadDetail[],
): EnvelopeLoad {
  return { ok: false, reason, errors, count: errors.length };
}

/** Bound a `found` value (same convention as the model layer). */
function bounded(v: unknown): unknown {
  if (typeof v === 'string') return v.length <= 256 ? v : `${v.slice(0, 256)}…`;
  if (Array.isArray(v)) return v.length <= 16 ? v : `[${v.length} elements]`;
  if (v !== null && typeof v === 'object') return v;
  return v;
}

// ---- retry block ---------------------------

/** A retry record the open left out (its historical entities fail today's scene rules): its request id, where it was and the rule's words. */
export interface DroppedRetryRecord {
  requestId: string;
  path: string;
  message: string;
}

/** The details `validateHistoricalEntities` gives (a record gone stale under a later model, not a corrupt one), with the scene rule's own words. */
const STALE_HISTORY = new WeakMap<LoadDetail, string>();

/** What every answer holds. */
const ANSWER_FIELDS = ['ok', 'op', 'projectId', 'requestId', 'revision', 'duplicated', 'change', 'history'] as const;

/**
 * What else an answer may hold, with the ops that answer it (`null`: any).
 * Typed over the answer: a field added to it does not compile until it is
 * listed here, so the loader never meets one it does not know.
 */
const FURTHER_ANSWER_FIELDS: Readonly<Record<Exclude<keyof MutationSuccess, (typeof ANSWER_FIELDS)[number]> | 'terrain', ReadonlySet<string> | null>> = {
  createdId: new Set(['createEntity', 'createEntities', 'pasteEntities', 'instantiatePrefab']),
  copies: new Set(['pasteEntities']),
  appliedOf: new Set(['undo', 'redo']),
  originOfApplied: new Set(['undo', 'redo']),
  terrain: new Set(['editTerrain']),
  warnings: null,
  sceneId: null,
};

/**
 * Whether the loader reads a record back as a file of storage v4 holds it.
 * One it refuses keeps the whole project shut, for an answer only a request
 * sent again needs: such a record is never written (`store-v4.ts`).
 */
export function readsBack(record: unknown, appliedRevision: number, projectId: string): boolean {
  return validateRetryBlock({ recordVersion: RETRY_RECORD_VERSION, retention: RETRY_RETENTION, records: [record] }, appliedRevision, projectId, 4).ok;
}

/**
 * Validate the retry block: `retention === 128`; `records` an array of
 * well-formed records (fields, types, digest shape, success-payload result
 * shape); `appliedRevision` strictly ascending and ≤
 * `scene.revision`; `requestId` values unique; ≤ 128 records (over the
 * retention bound ⇒ malformed — the project is blocked, never "repaired").
 * Every discriminator is validated as a PRIMITIVE before any coercion
 * (a JSON object such as `{"toString":0}` would make `String()` throw a
 * TypeError and abort the whole load).
 *
 * With `dropped`, a well-formed record whose historical entities the
 * current scene rules refuse (written before the model changed) is left out
 * and named there instead of blocking: a record is only a replay cache, so
 * dropping one loses nothing of the project, while a block would keep the
 * owner out of it.
 */
export function validateRetryBlock(
  retry: unknown,
  sceneRevision: number,
  projectId: string,
  storageVersion: 3 | 4,
  dropped?: DroppedRetryRecord[],
): { ok: true; records: RetryRecord[] } | { ok: false; error: LoadDetail } {
  if (!isPlainObjectStrict(retry)) {
    return bad('retry block must be an object', undefined, 'object', '/retry');
  }
  // A v4 block names its record format (absent = version 1).
  const blockKeys = storageVersion === 4 ? ['recordVersion', 'retention', 'records'] : ['retention', 'records'];
  for (const k of Object.keys(retry)) {
    if (!blockKeys.includes(k)) {
      return bad('unknown field in retry block', k, `known fields: ${blockKeys.join(', ')}`, `/retry/${pointerSegment(k)}`);
    }
  }
  let recordVersion = 1;
  if ('recordVersion' in retry) {
    const rv = retry['recordVersion'];
    if (!isSafeInt(rv) || rv !== RETRY_RECORD_VERSION) {
      return bad(`retry recordVersion must be ${RETRY_RECORD_VERSION} (version 1 omits the key)`, rv, String(RETRY_RECORD_VERSION), '/retry/recordVersion');
    }
    recordVersion = rv;
  }
  const retention = retry['retention'];
  if (!isSafeInt(retention) || retention !== RETRY_RETENTION) {
    return bad(
      'retry retention must be 128',
      retention,
      String(RETRY_RETENTION),
      '/retry/retention',
    );
  }
  const records = retry['records'];
  if (!Array.isArray(records)) {
    return bad('retry records must be an array', undefined, 'array', '/retry/records');
  }
  if (records.length > RETRY_RETENTION) {
    return bad(
      `retry block holds ${records.length} records, over the retention bound of ${RETRY_RETENTION}`,
      records.length,
      `<= ${RETRY_RETENTION}`,
      '/retry/records',
    );
  }
  const seen = new Set<string>();
  let prev = -1;
  const out: RetryRecord[] = [];
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    const at = `/retry/records/${i}`;
    if (!isPlainObjectStrict(r)) {
      return bad('retry record must be an object', undefined, 'object', at);
    }
    const keys = Object.keys(r);
    for (const k of keys) {
      if (!['requestId', 'digest', 'appliedRevision', 'result'].includes(k)) {
        return bad('unknown field in retry record', k, 'known fields: requestId, digest, appliedRevision, result', `${at}/${pointerSegment(k)}`);
      }
    }
    const rid = r['requestId'];
    if (typeof rid !== 'string' || !REQUEST_ID_RE.test(rid)) {
      return bad('record requestId must be req- plus 32 lowercase hex chars', rid, 'req-[0-9a-f]{32}', `${at}/requestId`);
    }
    if (seen.has(rid)) {
      return bad('duplicate requestId in retry records', rid, 'unique requestId', `${at}/requestId`);
    }
    seen.add(rid);
    const digest = r['digest'];
    if (!isDigest(digest)) {
      return bad('record digest must be 64 lowercase hex chars (SHA-256)', undefined, DIGEST_RE.source, `${at}/digest`);
    }
    const applied = r['appliedRevision'];
    if (!isSafeInt(applied) || applied < 0) {
      return bad('record appliedRevision must be a non-negative safe integer', applied, 'integer >= 0', `${at}/appliedRevision`);
    }
    if (applied > sceneRevision) {
      return bad(
        `record appliedRevision ${applied} exceeds the scene revision ${sceneRevision}`,
        applied,
        `<= ${sceneRevision}`,
        `${at}/appliedRevision`,
      );
    }
    if (applied <= prev) {
      return bad(
        `record appliedRevision ${applied} is not strictly ascending (previous: ${prev})`,
        applied,
        `> ${prev}`,
        `${at}/appliedRevision`,
      );
    }
    prev = applied;
    const resultErr = validateRecordResult(r['result'], rid, applied, projectId, storageVersion, recordVersion);
    const stale = resultErr !== null ? STALE_HISTORY.get(resultErr) : undefined;
    if (stale !== undefined && dropped !== undefined) {
      dropped.push({ requestId: rid, path: at, message: stale });
      continue;
    }
    if (resultErr !== null) {
      return { ok: false, error: resultErr };
    }
    out.push({
      requestId: rid,
      digest,
      appliedRevision: applied,
      result: r['result'] as MutationSuccess,
    });
  }
  return { ok: true, records: out };
}

function bad(message: string, found: unknown, expected: string, path: string): { ok: false; error: LoadDetail } {
  const e: LoadDetail = {
    code: 'retry_records_invalid',
    path,
    message,
    expected,
  };
  if (found !== undefined) e['found'] = found;
  return { ok: false, error: e };
}

// ---- record result shape --------------------------------

/**
 * Strict shape check of a recorded success payload (fields and types;
 * unknown fields rejected — envelope strictness).
 * Returns a LoadDetail describing the first problem, or null when well-formed.
 *
 * `storageVersion` selects the scene rules the historical entity
 * payloads are checked against; the content-op payloads are checked
 * structurally (record well-formedness).
 */
function validateRecordResult(
  result: unknown,
  recordRequestId: string,
  recordAppliedRevision: number,
  envelopeProjectId: string,
  storageVersion: 3 | 4,
  recordVersion: number,
): LoadDetail | null {
  if (!isPlainObjectStrict(result)) return rerr('record result must be an object', undefined, '/result');
  const keys = Object.keys(result);
  // A v3 envelope and a v4 file accept the same ops (the scene-index ops were never refused in a v3 record).
  const acceptedOps: readonly string[] = MUTATION_OPS;
  // The op discriminator must be a primitive string BEFORE any
  // coercion — a JSON object such as `{"toString":0}` is corrupt shape,
  // not a valid op.
  const opRaw = result['op'];
  if (typeof opRaw !== 'string' || !acceptedOps.includes(opRaw)) {
    return rerr('recorded result op is not a known mutation op', opRaw, '/result/op');
  }
  const op = opRaw;
  const known = (k: string): boolean => {
    if ((ANSWER_FIELDS as readonly string[]).includes(k)) return true;
    if (!Object.hasOwn(FURTHER_ANSWER_FIELDS, k)) return false;
    // Record version 2 also stores the acked scene id.
    if (k === 'sceneId') return recordVersion >= 2;
    const ops = FURTHER_ANSWER_FIELDS[k as keyof typeof FURTHER_ANSWER_FIELDS];
    return ops === null || ops.has(op);
  };
  for (const k of keys) {
    if (!known(k)) {
      return rerr('unknown field in recorded result', k, `${k}`, `/result/${pointerSegment(k)}`);
    }
  }
  for (const k of ANSWER_FIELDS) {
    if (!(k in result)) return rerr(`recorded result is missing required field '${k}'`, undefined, k, `/result/${k}`);
  }
  if (result['ok'] !== true) return rerr('recorded result ok must be true', result['ok'], '/result/ok');
  if (typeof result['projectId'] !== 'string' || !ID_RE.test(result['projectId'])) {
    return rerr('recorded result projectId must use the project-model ID syntax', result['projectId'], '/result/projectId');
  }
  // Enclosing-project consistency — the recorded result must belong
  // to the project this envelope belongs to (a record replayed into another
  // project is malformed, not foreign input to trust).
  if (result['projectId'] !== envelopeProjectId) {
    return rerr(
      'record result projectId must equal the envelope projectId (enclosing-project consistency)',
      result['projectId'],
      '/result/projectId',
    );
  }
  if (typeof result['requestId'] !== 'string' || !REQUEST_ID_RE.test(result['requestId'])) {
    return rerr('recorded result requestId must be req- plus 32 hex chars', result['requestId'], '/result/requestId');
  }
  if (result['requestId'] !== recordRequestId) {
    return rerr('record result requestId does not match the enclosing record', result['requestId'], '/result/requestId');
  }
  if (!isSafeInt(result['revision']) || (result['revision'] as number) < 0) {
    return rerr('recorded result revision must be a non-negative safe integer', result['revision'], '/result/revision');
  }
  if ((result['revision'] as number) !== recordAppliedRevision) {
    return rerr(
      'record result revision must equal the record appliedRevision',
      result['revision'],
      `/result/revision`,
    );
  }
  if (result['duplicated'] !== false) {
    return rerr('recorded result duplicated must be false (the originally acked payload)', result['duplicated'], '/result/duplicated');
  }
  const changeErr = validateChangeShape(result['change'], op, storageVersion);
  if (changeErr !== null) return changeErr;
  if ('sceneId' in result) {
    if (typeof result['sceneId'] !== 'string' || !ID_RE.test(result['sceneId'])) {
      return rerr('recorded result sceneId must use the project-model ID syntax', result['sceneId'], '/result/sceneId');
    }
    // A scene-index change names no scene (the live acknowledgement omits it).
    if ((result['change'] as { type?: unknown })['type'] === 'setSceneIndex') {
      return rerr('recorded result of a scene-index change carries no sceneId', result['sceneId'], '/result/sceneId');
    }
  }
  if (op === 'editTerrain' && 'terrain' in result) {
    const t = result['terrain'];
    const pairs = (v: unknown): boolean => Array.isArray(v) && v.every((p) => Array.isArray(p) && p.length === 2 && p.every((n) => isSafeInt(n)));
    if (!isPlainObjectStrict(t) || !pairs(t['tiles']) || !pairs(t['added']) || !isSafeInt(t['changed']) || (t['clamped'] !== undefined && !isSafeInt(t['clamped'])) || (t['scatter'] !== undefined && !pairs(t['scatter'])) || Object.keys(t).some((k) => !['tiles', 'added', 'changed', 'clamped', 'scatter'].includes(k))) {
      return rerr('recorded result terrain must be {tiles, added, changed, clamped?, scatter?}', undefined, '/result/terrain');
    }
  }
  if (op === 'createEntity' || 'createdId' in result) {
    const id = result['createdId'];
    if (typeof id !== 'string' || !ID_RE.test(id)) return rerr('createdId must use the project-model ID syntax', id, '/result/createdId');
    // A new object of a scene is the change's own; one made inside a prefab is a part of the copies (or the prefab) the change names.
    const change = result['change'] as { type?: unknown; id?: unknown };
    if (change.type === 'createEntity' && change.id !== id) return rerr('createdId must equal the change id', id, '/result/createdId');
  }
  if ('copies' in result) {
    const list = result['copies'];
    const id = (v: unknown): boolean => typeof v === 'string' && ID_RE.test(v);
    if (!Array.isArray(list) || !list.every((c) => isPlainObjectStrict(c) && id(c['from']) && id(c['id']))) {
      return rerr('recorded result copies must be a list of {from, id}', undefined, '/result/copies');
    }
  }
  if ('warnings' in result) {
    const list = result['warnings'];
    if (!Array.isArray(list) || !list.every((w) => isPlainObjectStrict(w) && typeof w['code'] === 'string' && typeof w['message'] === 'string')) {
      return rerr('recorded result warnings must be a list of {code, message}', undefined, '/result/warnings');
    }
  }
  if (op === 'undo' || op === 'redo') {
    if (typeof result['appliedOf'] !== 'string' || !REQUEST_ID_RE.test(result['appliedOf'])) {
      return rerr('appliedOf must be the original command requestId (undo/redo only)', result['appliedOf'], '/result/appliedOf');
    }
    const oo = result['originOfApplied'];
    if (oo !== null) {
      if (!isPlainObjectStrict(oo)) {
        return rerr('originOfApplied must be an origin object or null', oo, '/result/originOfApplied');
      }
      const okeys = Object.keys(oo);
      for (const k of okeys) {
        if (k !== 'kind' && k !== 'clientId') return rerr('unknown field in originOfApplied', k, k, `/result/originOfApplied/${pointerSegment(k)}`);
      }
      // The kind discriminator must be a primitive string before
      // coercion.
      if (typeof oo['kind'] !== 'string' || !['browser', 'mcp', 'admin'].includes(oo['kind'])) {
        return rerr('originOfApplied kind must be browser|mcp|admin', oo['kind'], '/result/originOfApplied/kind');
      }
      if (typeof oo['clientId'] !== 'string') {
        return rerr('originOfApplied clientId must be a string', undefined, '/result/originOfApplied/clientId');
      }
    }
  }
  const h = result['history'];
  if (!isPlainObjectStrict(h)) return rerr('recorded result history must be an object', undefined, '/result/history');
  const hkeys = Object.keys(h);
  for (const k of hkeys) {
    if (k !== 'undoDepth' && k !== 'redoDepth') return rerr('unknown field in recorded history', k, k, `/result/history/${pointerSegment(k)}`);
  }
  if (!isSafeInt(h['undoDepth']) || (h['undoDepth'] as number) < 0) {
    return rerr('history.undoDepth must be a non-negative safe integer', h['undoDepth'], '/result/history/undoDepth');
  }
  if (!isSafeInt(h['redoDepth']) || (h['redoDepth'] as number) < 0) {
    return rerr('history.redoDepth must be a non-negative safe integer', h['redoDepth'], '/result/history/redoDepth');
  }
  return null;
}

function rerr(
  message: string,
  found: unknown,
  expectedOrPath: string,
  path?: string,
): LoadDetail {
  // Two call conventions: rerr(message, found, path) and
  // rerr(message, found, expected, path).
  const e: LoadDetail = { code: 'retry_records_invalid', path: path ?? expectedOrPath, message };
  if (path !== undefined) e['expected'] = expectedOrPath;
  if (found !== undefined) e['found'] = found;
  return e;
}

/**
 * Structural change validation of a record result: the
 * change type, its op correspondence, exact key sets and primitive
 * discriminators; historical entity payloads are checked against the scene
 * rules (`validateHistoricalEntities`). Historical content records
 * (assets/behaviors/prefabs) are not re-validated here: the live content
 * block is validated separately.
 */
function validateChangeShape(change: unknown, op: string, storageVersion: 3 | 4): LoadDetail | null {
  if (!isPlainObjectStrict(change)) return rerr('recorded change must be an object', undefined, '/result/change');
  const t = change['type'];
  if (typeof t !== 'string' || !Object.hasOwn(V2_CHANGE_KEYS, t)) {
    return rerr('recorded change type is not a known change type', t, '/result/change/type');
  }
  // op ↔ change.type correspondence; undo/redo carry any inverse change type.
  if (op !== 'undo' && op !== 'redo') {
    const expected = CHANGE_TYPE_BY_OP[op as keyof typeof CHANGE_TYPE_BY_OP];
    // A graphEdit on an owner that stores its graph as its own data
    // (an animator controller) records that owner's change.
    // Records written before each material and controller became its own file carry the whole list.
    // A command naming a linked copy's part records the copy's change; so do the linked-copy commands.
    const alsoOk =
      t === 'prefabLinkEdit' ||
      (op === 'moveEntities' && t === 'moveEntitiesScene') ||
      (op === 'graphEdit' && (t === 'setAnimator' || t === 'setAnimators')) ||
      ((op === 'setMaterial' || op === 'deleteMaterial') && t === 'setMaterials') ||
      ((op === 'setAnimator' || op === 'deleteAnimator') && t === 'setAnimators');
    if (expected !== t && !alsoOk) {
      return rerr(`recorded change type does not match the recorded op '${op}'`, t, '/result/change/type');
    }
  }
  const keys = Object.keys(change);
  const required: readonly string[] | null = V2_CHANGE_KEYS[t as keyof typeof V2_CHANGE_KEYS];
  if (required !== null) {
    for (const k of required) {
      if (!(k in change)) {
        return rerr(`recorded ${t} change is missing required field '${k}'`, undefined, `/result/change/${k}`);
      }
    }
    const sometimes = (V2_CHANGE_OPTIONAL_KEYS as Readonly<Record<string, Readonly<Record<string, true>>>>)[t] ?? {};
    for (const k of keys) {
      // Any entity change may carry the block chunks its props' footprints were written to, and the components the host wrote with it.
      if (k === 'footprints' || k === 'follows') continue;
      if (!required.includes(k) && !Object.hasOwn(sometimes, k)) return rerr(`unknown field in recorded ${t} change`, k, `/result/change/${pointerSegment(k)}`);
    }
  }
  if (t === 'createEntity') {
    // The recorded entity must be the COMPLETE entity value.
    const ent = change['entity'];
    if (!isPlainObjectStrict(ent)) {
      return rerr('createEntity change entity must be the full entity value', undefined, '/result/change/entity');
    }
    const children = change['children'];
    if (children !== undefined && (!Array.isArray(children) || children.length === 0)) {
      return rerr('createEntity change children must be a non-empty array of entities', undefined, '/result/change/children');
    }
    const entErr = validateHistoricalEntities([ent, ...((children as unknown[] | undefined) ?? [])], '/result/change/entity', storageVersion);
    if (entErr !== null) return entErr;
    if (ent['id'] !== change['id']) return rerr('createEntity change entity id must equal change id', ent['id'], '/result/change/entity/id');
  }
  if (t === 'prefabLinkEdit') {
    // Both sides are stored objects at their places (linked copies' roots among them, which the scene rules check on replay).
    for (const side of ['previous', 'next'] as const) {
      const list = change[side];
      if (!Array.isArray(list) || !list.every((x) => isPlainObjectStrict(x) && Number.isInteger(x['index']) && isPlainObjectStrict(x['entity']) && typeof (x['entity'] as Record<string, unknown>)['id'] === 'string')) {
        return rerr(`prefabLinkEdit change ${side} must be an array of {index, entity}`, undefined, `/result/change/${side}`);
      }
    }
  }
  if (t === 'pasteEntities' || t === 'moveEntitiesScene') {
    const ents = change['entities'];
    if (!Array.isArray(ents) || ents.length === 0) return rerr(`${t} change entities must be a non-empty array`, undefined, '/result/change/entities');
    const entErr = validateHistoricalEntities(ents, '/result/change/entities', storageVersion);
    if (entErr !== null) return entErr;
  }
  return null;
}

/** The kinds of changes no command makes any more: a record written before may hold one. */
type RetiredChange = 'setMaterials' | 'setAnimators' | 'editBlocks';

/**
 * Every kind of change a record may carry, with the fields it always has
 * (structural well-formedness; `null`: not checked). Typed over the changes,
 * as `FURTHER_ANSWER_FIELDS` is over the answer: a new kind does not compile until it is listed.
 */
const V2_CHANGE_KEYS = {
  prefabLinkEdit: ['type', 'copyIds', 'previous', 'next', 'removedIds'],
  createEntity: ['type', 'id', 'entity'],
  setTransform: ['type', 'id', 'previous', 'next', 'changedFields'],
  deleteEntity: ['type', 'rootId', 'deletedIds'],
  restoreSubtree: ['type', 'rootId', 'entities'],
  publishAsset: ['type', 'mode', 'assetId', 'previous', 'next'],
  publishBehavior: ['type', 'behaviorId', 'previous', 'next'],
  setBehaviorProperties: ['type', 'id', 'previous', 'next', 'changedKeys'],
  setComponent: ['type', 'id', 'component', 'previous', 'next', 'changedFields'],
  setSettings: ['type', 'previous', 'next', 'changedKeys'],
  acknowledgeBehaviorTrust: ['type', 'sourceDigest', 'previous', 'next'],
  createPrefab: ['type', 'prefabId', 'definition'],
  removePrefab: ['type', 'prefabId'],
  updatePrefab: ['type', 'prefabId', 'previous', 'next'],
  instantiatePrefab: ['type', 'prefabId', 'rootId', 'entries', 'mapping'],
  applySurfacePreset: ['type', 'id', 'preset', 'previous', 'next', 'changedFields'],
  updateEntity: ['type', 'id', 'previous', 'next', 'changedFields', 'order'],
  moveEntities: ['type', 'parentId', 'beforeId', 'entities', 'order'],
  moveEntitiesScene: ['type', 'fromSceneId', 'toSceneId', 'parentId', 'entities', 'toOrder'],
  setTags: ['type', 'previous', 'next'],
  setSceneIndex: ['type', 'previous', 'next'],
  setAssetOptions: ['type', 'assetId', 'previous', 'next'],
  pasteEntities: ['type', 'entities'],
  setMaterial: null,
  setMaterials: ['type', 'previous', 'next'],
  setEnvironment: ['type', 'previous', 'next'],
  setLighting: ['type', 'sceneId', 'previous', 'next'],
  setScenePlane: ['type', 'sceneId', 'previous', 'next'],
  setAnimator: null,
  setAnimators: ['type', 'previous', 'next'],
  setInput: ['type', 'previous', 'next'],
  setCollisionLayers: ['type', 'previous', 'next'],
  setLightLayers: ['type', 'previous', 'next'],
  setNetEndpoints: ['type', 'previous', 'next'],
  setPlayers: ['type', 'previous', 'next'],
  setOnline: ['type', 'previous', 'next'],
  setSaveSchema: ['type', 'previous', 'next'],
  graphEdit: ['type', 'owner', 'ops'],
  setGraph: ['type', 'graphId', 'previous', 'next'],
  setEffect: ['type', 'effectId', 'previous', 'next'],
  setScriptLibrary: ['type', 'libraryId', 'previous', 'next', 'behaviors'],
  editBlocks: ['type', 'entityId', 'chunks', 'regions', 'cells'],
  setBlockType: ['type', 'blockId', 'previous', 'next'],
  setCellFields: ['type', 'previous', 'next'],
  setBlockStamp: ['type', 'stampId', 'previous', 'next'],
  setKit: ['type', 'kitId', 'previous', 'next'],
  setVoxelKit: ['type', 'voxelKitId', 'previous', 'next'],
  setDressing: ['type', 'dressingId', 'previous', 'next'],
  setSpriteSheet: ['type', 'sheetId', 'previous', 'next'],
  editSpriteSheet: ['type', 'sheetId', 'patch'],
  setBiome: ['type', 'biomeId', 'previous', 'next'],
  setMaterialProfile: ['type', 'profileId', 'previous', 'next'],
  setUi: ['type', 'uiKind', 'id', 'previous', 'next'],
  setDialogue: ['type', 'dialogueKind', 'id', 'previous', 'next'],
  setModes: ['type', 'previous', 'next'],
  setBehaviorGroups: ['type', 'previous', 'next'],
  setEventCues: ['type', 'previous', 'next'],
  setShell: ['type', 'previous', 'next'],
  setTimeline: ['type', 'timelineId', 'previous', 'next'],
  removeAsset: ['type', 'assetId', 'previous'],
  importAssets: ['type', 'folder', 'added', 'removed'],
  updateAssets: ['type', 'updated', 'replaced', 'added', 'removed', 'refused'],
  importResources: ['type', 'records', 'scenesAdded', 'scenesRemoved'],
  setScriptLibraries: ['type', 'libraries', 'behaviors'],
  setLabels: ['type', 'items'],
  setAddress: ['type', 'items'],
  moveResources: ['type', 'moves', 'folders'],
  deleteResources: ['type', 'removed', 'restored', 'folders', 'kept', 'keptCount'],
} as const satisfies Record<ChangeData['type'] | RetiredChange, readonly string[] | null>;


/** A change's field names, whichever of its forms it has. */
type FieldsOf<C> = C extends unknown ? keyof C : never;
/** The fields a kind of change has only sometimes: those `V2_CHANGE_KEYS` leaves out. */
type SometimesOf<T extends ChangeData['type']> = (typeof V2_CHANGE_KEYS)[T] extends readonly string[] ? Exclude<FieldsOf<Extract<ChangeData, { type: T }>>, (typeof V2_CHANGE_KEYS)[T][number]> : never;

/** The fields a change has only sometimes, by its kind (all of them, or this does not compile). */
const V2_CHANGE_OPTIONAL_KEYS: { readonly [T in ChangeData['type'] as [SometimesOf<T>] extends [never] ? never : T]: Readonly<Record<SometimesOf<T>, true>> } & { readonly editBlocks: { readonly rebased: true } } = {
  // The prefabs an apply changed.
  prefabLinkEdit: { prefabs: true, placed: true },
  // An animated model's reimport also moves its object to the new version.
  publishAsset: { animation: true },
  // A world-keeping reparent's transform; the further objects of an edit of several.
  updateEntity: { transform: true, others: true },
  // A folder created with its children in one transaction (a multi-piece model drop).
  createEntity: { children: true },
  // A scene's look (with sceneId), and the looks of the scenes a scene-index change adds or removes.
  setEnvironment: { sceneId: true },
  setSceneIndex: { environments: true },
  // Columns re-based by surface and sculpt edits.
  editBlocks: { rebased: true },
};

/** The kind of change each op makes (`alsoOk` above names the ones an op makes besides). */
const CHANGE_TYPE_BY_OP: Readonly<Record<Exclude<MutationOp, 'undo' | 'redo'>, ChangeData['type'] | RetiredChange>> = {
  createEntity: 'createEntity',
  setTransform: 'setTransform',
  deleteEntity: 'deleteEntity',
  publishAsset: 'publishAsset',
  publishBehavior: 'publishBehavior',
  setBehaviorProperties: 'setBehaviorProperties',
  setComponent: 'setComponent',
  setSettings: 'setSettings',
  acknowledgeBehaviorTrust: 'acknowledgeBehaviorTrust',
  createPrefab: 'createPrefab',
  createPrefabVariant: 'createPrefab',
  revertPrefabOverrides: 'prefabLinkEdit',
  applyPrefabOverrides: 'prefabLinkEdit',
  unpackPrefab: 'prefabLinkEdit',
  instantiatePrefab: 'instantiatePrefab',
  applySurfacePreset: 'applySurfacePreset',
  updateEntity: 'updateEntity',
  moveEntities: 'moveEntities',
  setTags: 'setTags',
  setAssetOptions: 'setAssetOptions',
  pasteEntities: 'pasteEntities',
  setMaterial: 'setMaterial',
  deleteMaterial: 'setMaterial',
  setEnvironment: 'setEnvironment',
  setScenePlane: 'setScenePlane',
  setLighting: 'setLighting',
  setAnimator: 'setAnimator',
  deleteAnimator: 'setAnimator',
  setInput: 'setInput',
  setCollisionLayers: 'setCollisionLayers',
  setLightLayers: 'setLightLayers',
  setNetEndpoints: 'setNetEndpoints',
  setPlayers: 'setPlayers',
  setOnline: 'setOnline',
  setSaveSchema: 'setSaveSchema',
  createScene: 'setSceneIndex',
  renameScene: 'setSceneIndex',
  deleteScene: 'setSceneIndex',
  setStartScenes: 'setSceneIndex',
  setGraph: 'setGraph',
  deleteGraph: 'setGraph',
  graphEdit: 'graphEdit',
  setEffect: 'setEffect',
  deleteEffect: 'setEffect',
  renameEffect: 'setEffect',
  setScriptLibrary: 'setScriptLibrary',
  deleteScriptLibrary: 'setScriptLibrary',
  editBlocks: 'editBlocks',
  setBlockType: 'setBlockType',
  deleteBlockType: 'setBlockType',
  setCellFields: 'setCellFields',
  setBlockStamp: 'setBlockStamp',
  deleteBlockStamp: 'setBlockStamp',
  setKit: 'setKit',
  deleteKit: 'setKit',
  setVoxelKit: 'setVoxelKit',
  deleteVoxelKit: 'setVoxelKit',
  setDressing: 'setDressing',
  deleteDressing: 'setDressing',
  setSpriteSheet: 'setSpriteSheet',
  editSpriteSheet: 'editSpriteSheet',
  deleteSpriteSheet: 'setSpriteSheet',
  setBiome: 'setBiome',
  deleteBiome: 'setBiome',
  setMaterialProfile: 'setMaterialProfile',
  deleteMaterialProfile: 'setMaterialProfile',
  setUiDocument: 'setUi',
  deleteUiDocument: 'setUi',
  setUiTheme: 'setUi',
  deleteUiTheme: 'setUi',
  setDialogue: 'setDialogue',
  deleteDialogue: 'setDialogue',
  setSpeaker: 'setDialogue',
  deleteSpeaker: 'setDialogue',
  setDialogueSettings: 'setDialogue',
  setModes: 'setModes',
  setBehaviorGroups: 'setBehaviorGroups',
  setEventCues: 'setEventCues',
  setShell: 'setShell',
  setTimeline: 'setTimeline',
  deleteTimeline: 'setTimeline',
  deleteAsset: 'removeAsset',
  deletePrefab: 'removePrefab',
  updatePrefab: 'updatePrefab',
  deleteBehavior: 'publishBehavior',
  revokeBehaviorTrust: 'acknowledgeBehaviorTrust',
  importAssets: 'importAssets',
  updateAssets: 'updateAssets',
  importResources: 'importResources',
  createEntities: 'pasteEntities',
  commitScriptLibraryStage: 'setScriptLibraries',
  setLabels: 'setLabels',
  setAddress: 'setAddress',
  moveResources: 'moveResources',
  renameFolder: 'moveResources',
  createFolder: 'moveResources',
  deleteResources: 'deleteResources',
  paintInstances: 'setComponent',
  paintVertices: 'setComponent',
  colliderFromModel: 'setComponent',
  editTerrain: 'setComponent',
};

/**
 * Strict validation of historical entity payload(s)
 * using the MODEL AUTHORITY (`validateSceneV3`/`validateSceneV4` — known
 * entity fields only, `components` present with validated component shapes,
 * cross-entity reference/cycle/order rules). Historical entities need NOT
 * exist in the current scene (they may have been deleted or undone since the
 * record was written), so reference-existence is validated against a
 * synthetic scene instead: a synthetic camera plus one placeholder folder per
 * referenced-but-missing parent id (and a placeholder spawn per referenced
 * spawn). The payload is rejected on ANY model error; nothing is rewritten —
 * a load failure blocks the project.
 */
const ZERO_TRANSFORM = {
  position: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  scale: [1, 1, 1],
} as const;

/** A historical entity holding a scene camera, read as the fixed shot the schemaVersion 7 upgrade makes of it. */
function asShotIfSceneCamera(e: unknown): unknown {
  if (!isPlainObjectStrict(e) || !isPlainObjectStrict(e['components']) || e['components']['camera'] === undefined) return e;
  const { camera: _camera, ...rest } = e['components'];
  return { ...e, components: { ...rest, virtualCamera: { rig: 'fixed' } } };
}

function validateHistoricalEntities(
  ents: readonly unknown[],
  base: string,
  storageVersion: 3 | 4,
): LoadDetail | null {
  // Ids already present in the payload: a parent that is part of the payload
  // is present; every other referenced parent id gets a placeholder.
  const present = new Set<string>();
  for (const e of ents) {
    if (isPlainObjectStrict(e) && typeof e['id'] === 'string') present.add(e['id']);
  }
  const placeholders: Record<string, unknown>[] = [];
  for (const e of ents) {
    if (!isPlainObjectStrict(e)) continue; // the model check below reports the shape.
    const pid = e['parentId'];
    if (typeof pid === 'string' && !present.has(pid) && !placeholders.some((p) => p['id'] === pid)) {
      // A v3 placeholder is a folder: it can hold folders and objects alike,
      // and filing into a folder keeps the spawn/physics root rules.
      placeholders.push({ id: pid, components: { folder: {} } });
    }
  }
  const used = new Set(present);
  for (const p of placeholders) used.add(String(p['id']));
  let camId = 'histcam';
  while (used.has(camId)) camId = `${camId}x`;
  const validate = storageVersion === 4 ? validateSceneV4 : validateSceneV3;
  const res = validate({
    schemaVersion: storageVersion,
    sceneId: 'scene-main',
    revision: 0,
    // A v3 scene needs its one camera. A v4 record written before the engine owned the view may hold a scene
    // camera: it is read as the shot the open made of it (the record is history, never applied as written).
    entities:
      storageVersion === 4
        ? [...placeholders, ...ents.map(asShotIfSceneCamera)]
        : [{ id: camId, components: { transform: ZERO_TRANSFORM, camera: {} } }, ...placeholders, ...ents],
  });
  if (res.ok) return null;
  const first = res.errors[0];
  if (first === undefined) return null; // unreachable: a failure carries ≥ 1 error
  const detail: LoadDetail = {
    code: 'retry_records_invalid',
    path: base,
    message: `historical entity payload is not a complete project-model entity: ${first.message}`,
    expected: 'a complete entity value (id, optional name, optional parentId, components)',
  };
  STALE_HISTORY.set(detail, `${first.path}: ${first.message}`);
  return detail;
}
