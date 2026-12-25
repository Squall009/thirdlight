/**
 * Command envelope + ack-loss retry discipline.
 *
 * The browser issues a mutation with a client-generated `requestId`. If the
 * ack is LOST (timeout / network drop), the browser retries with the SAME
 * `requestId` — the backend then either replays the recorded result
 * (`duplicated: true`) or executes it fresh; either way the envelope revision
 * advances EXACTLY ONCE. The browser adopts the
 * authoritative `revision` the backend returns (it never advances its own
 * counter independently).
 *
 * Pure: no DOM, no I/O, no Node builtins.
 */

import type { CommandError } from '@thirdlight/commands';
import { REQUEST_ID_RE } from '@thirdlight/protocol';

/** The origin of a command. */
export interface Origin {
  kind: 'browser' | 'mcp';
  clientId: string;
}

/** A full command envelope. */
export interface CommandEnvelope {
  op: string;
  projectId: string;
  requestId: string;
  expectedRevision: number;
  args?: unknown;
  origin: Origin;
}

/** A place a refused flood would leave its bound (metres in the scene), as the backend's error names it. */
export interface FloodLeakPlace {
  readonly at: readonly [number, number, number];
  readonly kind: 'reach' | 'world';
  readonly cells: number;
}

/** What the backend says of the files a command took in, beside its result or its refusal. */
export interface FileReports {
  /** A folder import: what its folder held besides the new assets. */
  folderImport?: import('./folder-upload').FolderImportView;
  /** Assets' files imported again: what became of each. */
  assetUpdate?: import('./asset-reimport').AssetUpdateView;
}

/** The file reports of an answer's body. */
export function fileReportsOf(body: FileReports): FileReports {
  return { ...(body.folderImport !== undefined ? { folderImport: body.folderImport } : {}), ...(body.assetUpdate !== undefined ? { assetUpdate: body.assetUpdate } : {}) };
}

/**
 * The backend's mutation response — the fields the
 * browser needs to advance its projection and decide retries.
 */
export type MutationResponse =
  | ({ ok: true; revision: number; duplicated: boolean; change: unknown } & FileReports)
  | ({
      ok: false;
      code: string;
      message?: string;
      currentRevision?: number;
      /** `flood_leaks`: the places a refused flood would leave its bound, metres in the scene. */
      leaks?: FloodLeakPlace[];
      /** `limits_exceeded` detail: the declared bound that was exceeded. */
      limit?: string;
      current?: number;
      max?: number;
      /** `behavior_trust_unacknowledged` — the digest to acknowledge. */
      sourceDigest?: string;
      /** A script library change a dependent script does not compile against. */
      behaviorId?: string;
      diagnostics?: import('./behavior-publication').CompileDiagnosticView[];
      /** A whole-document check: its first rule (message, path) and how many rules refused. */
      details?: { message?: string; path?: string }[];
      detailCount?: number;
      /** Where in the request the refusal points and the (bounded) value found there: a panel acts on what was refused by these, never by the message's words. */
      path?: string;
      found?: unknown;
    } & FileReports);

/** The first rule of a refusal's details (its message and path) and the count of all of them. */
function ruleDetails(details: readonly unknown[], count: number | undefined): { details: { message?: string; path?: string }[]; detailCount: number } {
  const first = details[0] as { message?: unknown; path?: unknown } | undefined;
  const view: { message?: string; path?: string } = {};
  if (typeof first?.message === 'string') view.message = first.message;
  if (typeof first?.path === 'string') view.path = first.path;
  return { details: first === undefined ? [] : [view], detailCount: count ?? details.length };
}

/** A backend refusal (its `error`, and what it says of the files beside it) as the panels read it. */
export function refusalResponse(error: CommandError, reports: FileReports = {}): Extract<MutationResponse, { ok: false }> {
  // `limits_exceeded` carries the declared bound (limit/current/max)
  // so the UI can surface the exact rejected limit
  // instead of a generic message.
  const details = error as { limit?: string; current?: number; max?: number; sourceDigest?: string; behaviorId?: string; diagnostics?: import('./behavior-publication').CompileDiagnosticView[] };
  return {
    ok: false,
    code: error.code,
    message: error.message,
    ...(details.limit !== undefined ? { limit: details.limit } : {}),
    ...(details.current !== undefined ? { current: details.current } : {}),
    ...(details.max !== undefined ? { max: details.max } : {}),
    // The digest to acknowledge / the dependent script that failed and why.
    ...(typeof details.sourceDigest === 'string' ? { sourceDigest: details.sourceDigest } : {}),
    ...(typeof details.behaviorId === 'string' ? { behaviorId: details.behaviorId } : {}),
    ...(Array.isArray(details.diagnostics) ? { diagnostics: details.diagnostics } : {}),
    // A whole-document check's rules: the first one (what and where) and how many there are, for the panels.
    ...(error.details !== undefined ? ruleDetails(error.details, error.detailCount) : {}),
    ...(typeof error.path === 'string' ? { path: error.path } : {}),
    // A refused flood: where it would leave its bound (the Scene view marks the places).
    ...(Array.isArray((error as { leaks?: unknown }).leaks) ? { leaks: (error as unknown as { leaks: FloodLeakPlace[] }).leaks } : {}),
    ...(error.found !== undefined ? { found: error.found } : {}),
    ...fileReportsOf(reports),
  };
}

/** A transport-level outcome for a command the browser sent. */
export type CommandOutcome =
  | { status: 'response'; response: MutationResponse }
  | { status: 'lost' }; // no response at all (timeout / drop)

/** A client-generated `requestId` (`req-` + 32 lowercase hex). */
export function makeRequestId(rng: () => number = Math.random): string {
  let hex = '';
  for (let i = 0; i < 32; i++) {
    hex += Math.floor(rng() * 16).toString(16);
  }
  return `req-${hex}`;
}

export function isValidRequestId(id: string): boolean {
  return REQUEST_ID_RE.test(id);
}

/** Build a command envelope. */
export function makeEnvelope(
  op: string,
  projectId: string,
  requestId: string,
  expectedRevision: number,
  args: unknown,
  origin: Origin,
): CommandEnvelope {
  return { op, projectId, requestId, expectedRevision, args, origin };
}

/** The establish request body. */
export interface EstablishBody {
  projectId: string;
  sessionId: string;
  clientInfo: { kind: 'browser'; label?: string };
  /** The play this page runs, when it connects again. */
  playSessionId?: string;
}

export function makeEstablishBody(projectId: string, sessionId: string, label = 'editor', playSessionId?: string): EstablishBody {
  return { projectId, sessionId, clientInfo: { kind: 'browser', label }, ...(playSessionId !== undefined ? { playSessionId } : {}) };
}

/** The browser adopts the authoritative backend revision (never self-advances). */
export function adoptRevision(current: number, response: MutationResponse): number {
  if (response.ok && response.revision !== undefined) {
    return Math.max(current, response.revision);
  }
  return current;
}

/** Whether a response is a duplicate replay (same requestId already applied). */
export function isDuplicateResponse(response: MutationResponse): boolean {
  return response.ok === true && response.duplicated === true;
}

export interface RetryDecision {
  /** Whether the browser should re-issue the command. */
  retry: boolean;
  /** The requestId to use on the (re-)issue — ALWAYS the original one. */
  requestId: string;
  /** Why (for the UI / logs). */
  reason: string;
}

/**
 * Decide what to do after a command outcome. The same
 * `requestId` is ALWAYS reused on retry (idempotency). A `lost` ack retries at
 * most once; a `revision_conflict` is NOT auto-retried here (the gesture
 * handles the bounded auto-rebase); any other error is surfaced.
 */
export function decideRetry(originalRequestId: string, outcome: CommandOutcome, alreadyRetried: boolean): RetryDecision {
  if (outcome.status === 'response') {
    const r = outcome.response;
    if (r.ok) {
      return { retry: false, requestId: originalRequestId, reason: r.duplicated ? 'duplicate replay accepted' : 'applied' };
    }
    if (r.code === 'revision_conflict') {
      // Handled by the gesture (bounded auto-rebase), not a blind retry.
      return { retry: false, requestId: originalRequestId, reason: 'revision_conflict — gesture auto-rebase path' };
    }
    return { retry: false, requestId: originalRequestId, reason: `surfaced error ${r.code}` };
  }
  // lost ack
  if (alreadyRetried) {
    return { retry: false, requestId: originalRequestId, reason: 'lost ack — single retry already used; surfacing' };
  }
  return { retry: true, requestId: originalRequestId, reason: 'lost ack — retrying with the same requestId (idempotent)' };
}