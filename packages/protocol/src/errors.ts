/**
 * Session-layer error model.
 *
 * Error shape: `{ code, cls, message (≤ 256 chars, log-safe, no secrets),
 * hint?, …code-specific fields }`. HTTP status mapping (normative):
 * validation→400, conflict→409, not_found→404, unavailable→500→503,
 * internal→500; success→200. WS close codes: the `WS_CLOSE_*` constants below.
 *
 * Pure: no I/O.
 */

import { MESSAGE_LIMIT, clipMessage } from '@thirdlight/project-model/limits';

/** The stable session-layer error codes (normative). */
export const ERROR_CODES = [
  'unauthorized',
  'bad_origin',
  'invalid_request',
  'field_missing',
  'field_unexpected',
  'field_type',
  'field_value',
  'session_conflict',
  'session_not_found',
  'session_required',
  'ws_token_invalid',
  'ws_token_replayed',
  'unknown_event',
  'protocol_error',
  'project_not_found',
  'project_unavailable',
  'play_already_active',
  'play_not_found',
  // A play the backend held when its last run ended (a restart): `ended` {reason backend_restart, presented, at}.
  'play_ended',
  'session_unavailable',
  'screenshot_timeout',
  'diagnostics_timeout',
  'relay_failed',
  // Content transport (workspace codes surface through the routes
  // unchanged).
  'content_frame_invalid',
  'job_not_found',
  'job_expired',
  'stage_not_found',
  'thumbnail_not_found',
  'stage_expired',
  'stage_limits_exceeded',
  'import_rejected',
  'blob_missing',
  'blob_corrupt',
  'asset_source_missing',
  'asset_source_changed',
  // FBX import (headless Blender conversion).
  'converter_unavailable',
  'conversion_failed',
  // "Bake lighting", run by the project's editor.
  'bake_busy',
  'bake_failed',
  'bake_timeout',
  'scene_not_found',
  'scene_not_open',
  'path_rejected',
  'asset_not_found',
  'asset_version_not_found',
  'asset_id_duplicate',
  'content_quota_exceeded',
  'content_publish_failed',
  'content_invalid',
  'derived_cache_unavailable',
  // Play delivery + bounded input relay.
  'play_locator_invalid',
  'play_locator_expired',
  'play_content_not_ready',
  'play_build_unavailable',
  'input_relay_conflict',
  'input_relay_limits_exceeded',
  'input_relay_timeout',
  'scan_forbidden_content',
  // Game control/observation relay.
  'game_command_invalid',
  'game_run_stale',
  'game_relay_rejected',
  'game_relay_timeout',
  'limits_exceeded',
  // v2→v3 operator copy.
  'migration_version_unsupported',
  'migration_source_invalid',
  'migration_destination_exists',
  'migration_marker_conflict',
  'migration_resume_required',
  // A declared dependency (template/behavior/content) no module provides.
  'module_unresolved',
  // A route's body value out of its range (the problems clear's `upToSeq`).
  'validation_failed',
  // Thirdlight Studio, asked by the backend: not there, not willing, not one this engine can work with, or its file did not arrive whole.
  'studio_unavailable',
  'studio_refused',
  'studio_unsupported',
  'studio_damaged',
] as const;
export type SessionErrorCode = (typeof ERROR_CODES)[number];

export type ErrorClass =
  | 'validation'
  | 'conflict'
  | 'unavailable'
  | 'not_found'
  | 'internal';

/** One structured session-layer error object. */
export interface SessionError {
  code: SessionErrorCode;
  cls: ErrorClass;
  /** ≤ 256 chars, log-safe, no secrets/paths. */
  message: string;
  hint?: string;
  /** `bad_origin`: the Origin value (clipped ≤ 256). */
  found?: string;
  /** strict-shape failures: JSON Pointer into the payload. */
  path?: string;
  /** strict-shape failures. */
  expected?: string;
  /** `unknown_event`: the offending type (clipped ≤ 64). */
  type?: string;
  /** `session_conflict`. */
  activeSessionId?: string;
  lastActivityAt?: number;
  /** `session_not_found`. */
  sessionId?: string;
  /** `play_already_active`. */
  activePlaySessionId?: string;
  /** `project_not_found`. */
  projectId?: string;
  /** `project_unavailable` (a permitted reason). */
  reason?: string;
  holder?: unknown;
  details?: unknown;
  /** `session_unavailable`. */
  playSessionId?: string;
  /** `play_not_found` for a play that ended: why and when, and whether it was presented first. */
  ended?: { reason: string; presented: boolean; at: string; detail?: string };
  /** `play_locator_expired`: the locator deadline (truthful UI). */
  expiresAt?: string;
  /** `screenshot_timeout` / `diagnostics_timeout`. */
  relayId?: string;
  /** `asset_source_missing` / `blob_missing` refusing a Play or an export: every asset whose file is missing. */
  missingFiles?: readonly import('@thirdlight/project-model').MissingPlayFile[];
  /** `relay_failed`: the preview/bridge cause. The top-level `code` is
   *  fixed to `relay_failed`, so the cause travels under `cause`. */
  cause?: string;
  // ---- content transport code-specific fields -----------------
  /** `stage_*`, `import_rejected`, `job_*`: the stage/job identity. */
  stageId?: string;
  jobId?: string;
  /** `stage_limits_exceeded` / `limits_exceeded`: the failed bound. */
  limit?: string;
  /** `limits_exceeded`/quota: the current and maximum values. */
  current?: number;
  max?: number;
  /** `asset_*` / asset-byte reads. */
  assetId?: string;
  assetVersion?: number;
  /** `blob_*` / `import_rejected`: the digest and the bounded diagnostics. */
  sourceDigest?: string;
  byteLength?: number;
  diagnostics?: unknown;
  diagnosticCount?: number;
  /** `content_quota_exceeded`: `device_space` (the disk is short; the message gives the free space). */
  kind?: string;
  used?: number;
  needed?: number;
  /** `game_run_stale`: the current run identity, so a stale control is
   *  refused with the run the caller must re-derive against. Never a capability. */
  runId?: string;
}

// The message bound and its clip are the model's (the runtime clips its errors with them too).
export { MESSAGE_LIMIT, clipMessage };

/** Build a structured session-layer error (message always clipped). */
export function sessionError(
  code: SessionErrorCode,
  cls: ErrorClass,
  message: string,
  extra?: Partial<SessionError>,
): SessionError {
  return { code, cls, message: clipMessage(message), ...extra };
}

/**
 * HTTP status mapping (normative): validation→400, conflict→409,
 * not_found→404, unavailable→503, internal→500.
 */
export function statusFor(cls: ErrorClass): number {
  switch (cls) {
    case 'validation':
      return 400;
    case 'conflict':
      return 409;
    case 'not_found':
      return 404;
    case 'unavailable':
      return 503;
    case 'internal':
      return 500;
  }
}

/**
 * The WS close mapping for the upgrade-time failure codes.
 * (Runtime protocol closes: 1009 frame_too_big, 1008 protocol_error,
 * 1000 heartbeat_timeout — see ws-events.ts.)
 */
export const WS_CLOSE_UNAUTHORIZED = 1008;
export const WS_CLOSE_PROTOCOL = 1008;
export const WS_CLOSE_FRAME_TOO_BIG = 1009;
export const WS_CLOSE_NORMAL = 1000;