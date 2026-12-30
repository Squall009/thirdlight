/**
 * WS event catalog (exhaustive).
 *
 * Server → client: builders emit strict JSON strings with the exact
 * field sets. Client → server: strict validators (unknown `type` ⇒
 * `unknown_event`; malformed/shape failure ⇒ `protocol_error` — both
 * counted by the connection's protocol-error tolerance).
 *
 * Every event carries `type`; unknown fields are rejected.
 * Pure: no I/O.
 */
import type { ChangeData, Origin } from '@thirdlight/commands';
import {
  isPlaySessionId,
  isRelayId,
  isRequestId,
} from './ids';
import {
  checkField,
  checkShape,
  isStringNoControl,
} from './strict';
import { isVoxelWorldName } from './bridge-voxels';
import { validateGameControlResult, validateGameObservation } from './m3';
import type { SessionError } from './errors';
import { SCREENSHOT_DATA_URL_MAX, SCREENSHOT_STALE_MAX, type PlayStartPlace } from './http';
import { PLAY_DIAGNOSTICS_MAX_BYTES, playDiagnosticsBytes } from './diagnostics-bound';
import { PLAY_PROBLEM_MESSAGE_MAX, playProblemProblem } from './play-problems';

// ---- catalog constants (the exhaustive allowlists) -----------

/** The complete server → client event type set. */
export const SERVER_EVENT_TYPES = [
  'attached',
  'pong',
  'mutation.applied',
  'play.started',
  'play.stop.request',
  'play.stopped',
  'screenshot.request',
  'play.diagnostics.request',
  'input.request',
  // The game control/observation relays forwarded to the owner editor.
  'game.control.request',
  'game.observe.request',
  // "Bake lighting" of a scene, asked of the project's editor (an agent's tl_bake_lighting).
  'lighting.bake.request',
  // A voxel world edit or undo applied (from any client): what the other open clients read again.
  'voxelsChanged',
  'error',
] as const;
export type ServerEventType = (typeof SERVER_EVENT_TYPES)[number];

/** The complete client → server event type set. */
export const CLIENT_EVENT_TYPES = [
  'ping',
  'play.preview.ready',
  'play.preview.failed',
  // The preview made progress while it starts (the present timeout counts from the last).
  'play.preview.progress',
  'play.stopped.ack',
  'screenshot.ack',
  'play.diagnostics.ack',
  'input.result',
  // The owner editor's answers to the game control/observation relays.
  'game.control.ack',
  'game.observe.ack',
  // The editor's answer to a lighting bake it was asked for.
  'lighting.bake.ack',
  // The editor's current selection (so tools can inspect "what is selected").
  'selection.changed',
  // The voxel world an edit mode of the editor is open on (null: none): the backend leaves its far cache alone until the mode is left.
  'voxels.editing',
  // A running play's problem for the Problems log (once per kind and play).
  'play.problem',
] as const;
export type ClientEventType = (typeof CLIENT_EVENT_TYPES)[number];

/** The `play.stopped` reason set. */
export const PLAY_STOP_REASONS = [
  'request',
  'preview_failed',
  'preview_timeout',
  'expired',
  'session_lost',
] as const;
export type PlayStopReason = (typeof PLAY_STOP_REASONS)[number];
export const PLAY_STOP_REQUEST_REASONS = ['request', 'expired'] as const;
export type PlayStopRequestReason = (typeof PLAY_STOP_REQUEST_REASONS)[number];

/**
 * The runtime snapshot document — structural type, kept
 * local so the protocol stays within its dependency edges (project-model +
 * commands only; the runtime is NOT an allowed edge).
 */
export interface RuntimeSnapshotDoc {
  snapshotId: string;
  projectId: string;
  revision: number;
  scene: {
    schemaVersion: number;
    sceneId: string;
    revision: number;
    entities: ReadonlyArray<Record<string, unknown>>;
  };
  /** v3: the project's game block (null = scene mode). */
  game?: unknown;
  /**
   * A test/debug start, resolved by the backend against the
   * project (a level, or start scenes and a spawn; a save; variables; a mode).
   * The preview hands it to the host; it is not part of the runtime snapshot.
   */
  start?: PlayStartResolved;
}

/** The resolved start of a play (`RuntimeSnapshotDoc.start`). */
export interface PlayStartResolved {
  /** The scene asked for (as given). */
  sceneId?: string;
  /** The scenes the game starts with, and the spawn the character starts at. */
  scenes?: string[];
  spawnId?: string;
  /** Where the character starts standing, in place of a spawn. */
  place?: PlayStartPlace;
  variables?: Record<string, unknown>;
  /** A project save document to load at the first step, or a project save slot (1–99) of the page. */
  projectSave?: Record<string, unknown>;
  projectSaveSlot?: number;
  /** A game mode (validated when the project defines modes). */
  mode?: string;
  /** Who is in the game when it starts, in place of the project's player settings' own start. */
  players?: readonly import('@thirdlight/project-model').RosterJoinEntry[];
  /** Where this play's simulation runs, over the project setting `sim_thread`. */
  threads?: 'worker' | 'single';
  /** The network link conditions of this play. */
  link?: import('@thirdlight/project-model').NetLinkConditions;
}

// ---- server → client builders ------------------------------------------

function emit(obj: Record<string, unknown>): string {
  return JSON.stringify(obj);
}

export function makeAttached(connId: string, revision: number): string {
  return emit({ type: 'attached', connId, revision });
}

export function makePong(): string {
  return emit({ type: 'pong' });
}

export function makeMutationApplied(payload: {
  requestId: string;
  revision: number;
  origin: Origin | null;
  change: ChangeData;
}): string {
  return emit({
    type: 'mutation.applied',
    requestId: payload.requestId,
    revision: payload.revision,
    origin: payload.origin,
    change: payload.change,
  });
}

/** A voxel world change as `voxelsChanged` carries it: the applied command's answer, without its timings and counters. */
export interface VoxelsChangedPayload {
  op: string;
  world: string;
  /** The world's revision before the change: a client holding it missed nothing. */
  before: number;
  /** The world's revision after the change (more than one past `before` when it was written in more than one step). */
  revision: number;
  /** The chunks whose content changed ([cx, cy, cz]): what a client re-reads. Empty with `reread`. */
  chunks: ReadonlyArray<readonly [number, number, number]>;
  /** `box`: the chunks are not listed (a heightmap import, its undo or redo): a client reads again what it holds in `box`. */
  reread?: 'box';
  /** The cells the change can have touched (inclusive): what a client derives again around. */
  box: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };
  /** The derived parts made stale (the voxel package's DERIVED_PART bits). */
  parts: number;
  /** The distinct material changes (the voxel package's `materialSwap`: from, to): whether a paint moves cells to another kit's pieces. */
  materialSwaps: readonly number[];
  /** The region files rewritten, with their new entity tags (null: the file is gone); a structure grid's as `grid-<id>/<name>`. */
  files: ReadonlyArray<{ name: string; etag: string | null }>;
  /** The structure grids' chunks whose content changed, by grid (absent: none): what a client re-reads of each grid. */
  grids?: ReadonlyArray<{ grid: number; chunks: ReadonlyArray<readonly [number, number, number]> }>;
  /** The water bodies a stroke followed after its edit (absent: none): their cells feed the liquid part alone, derived again round `box` in `chunks`. */
  water?: { box: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }; parts: number; chunks: ReadonlyArray<readonly [number, number, number]> };
  /** The large-plant tiles ([tx, tz]) whose drawn plants the change moved, added or took away (absent: none): what a client reads again. */
  plantTiles?: ReadonlyArray<readonly [number, number]>;
  /** The command's request id, so the client that sent it can tell its own change. */
  requestId: string | null;
  origin: Origin | null;
}

export function makeVoxelsChanged(p: VoxelsChangedPayload): string {
  return emit({ type: 'voxelsChanged', op: p.op, world: p.world, before: p.before, revision: p.revision, chunks: p.chunks, ...(p.reread !== undefined ? { reread: p.reread } : {}), box: p.box, parts: p.parts, materialSwaps: p.materialSwaps, files: p.files, ...(p.grids !== undefined ? { grids: p.grids } : {}), ...(p.water !== undefined ? { water: p.water } : {}), ...(p.plantTiles !== undefined ? { plantTiles: p.plantTiles } : {}), requestId: p.requestId, origin: p.origin });
}

/**
 * Where a snapshot too large for one WebSocket frame is fetched
 * (GET, owner token): `play.started` carries this reference instead of the
 * snapshot, so a large project's Play starts instead of waiting on a frame
 * the backend cannot send (`WS_OUT_FRAME_MAX`).
 */
export interface PlaySnapshotRef {
  /** Absolute path on the authoring origin: `/api/v1/projects/<projectId>/play/<playSessionId>/snapshot`. */
  path: string;
  /** The snapshot's UTF-8 JSON byte length. */
  bytes: number;
}

/** The authoring-origin path a play's out-of-band snapshot is served from. */
export function playSnapshotPath(projectId: string, playSessionId: string): string {
  return `/api/v1/projects/${projectId}/play/${playSessionId}/snapshot`;
}

export function makePlayStarted(payload: {
  playSessionId: string;
  startedBy: Origin | null;
  /** The snapshot inline, or a reference to fetch it by when it does not fit one frame. */
  snapshot: RuntimeSnapshotDoc | { ref: PlaySnapshotRef };
  /** The play-content locator, so an editor can present a play another client started. */
  playContent?: { contentId: string; buildId: string; path: string };
}): string {
  const snap = payload.snapshot as { ref?: PlaySnapshotRef };
  return emit({
    type: 'play.started',
    playSessionId: payload.playSessionId,
    startedBy: payload.startedBy,
    ...(snap.ref !== undefined ? { snapshotRef: snap.ref } : { snapshot: payload.snapshot }),
    ...(payload.playContent !== undefined ? { playContent: payload.playContent } : {}),
  });
}

export function makePlayStopRequest(playSessionId: string, reason: PlayStopRequestReason): string {
  return emit({ type: 'play.stop.request', playSessionId, reason });
}

export function makePlayStopped(payload: {
  playSessionId: string;
  reason: PlayStopReason;
  stopUnconfirmed?: true;
}): string {
  const obj: Record<string, unknown> = {
    type: 'play.stopped',
    playSessionId: payload.playSessionId,
    reason: payload.reason,
  };
  if (payload.stopUnconfirmed === true) obj.stopUnconfirmed = true;
  return emit(obj);
}

export function makeScreenshotRequest(relayId: string, maxWidth?: number, answerWithinMs?: number, ui?: boolean): string {
  const obj: Record<string, unknown> = { type: 'screenshot.request', relayId };
  if (maxWidth !== undefined) obj.maxWidth = maxWidth;
  // The UI layer is drawn over the frame unless asked not to.
  if (ui === false) obj.ui = false;
  if (answerWithinMs !== undefined) obj.answerWithinMs = answerWithinMs;
  return emit(obj);
}

export function makeDiagnosticsRequest(relayId: string, sections?: readonly string[]): string {
  // Only the asked parts (the page picks them before it trims the answer to its bound).
  return emit({ type: 'play.diagnostics.request', relayId, ...(sections !== undefined ? { sections: [...sections] } : {}) });
}

/**
 * The bounded input-exercise relay request.
 * Step-indexed semantic frames only: never DOM events, never `eval`.
 */
export function makeInputRelayRequest(
  requestId: string,
  frames: readonly { readonly stepOffset: number; readonly steps?: number; readonly actions?: Readonly<Record<string, unknown>>; readonly pointer?: unknown; readonly gamepad?: unknown; readonly ui?: readonly string[]; readonly text?: string; readonly players?: unknown; readonly roster?: unknown }[],
  restart = false,
  hold = false,
): string {
  return emit({
    type: 'input.request',
    requestId,
    // Restart the game first (the frames begin at the new run's first step).
    ...(restart ? { restart: true } : {}),
    // Hold the game right after the last step (until the next exercise).
    ...(hold ? { hold: true } : {}),
    // Optional frame fields (run length, actions, pointer, gamepad, UI edges, typed text, the other players) travel only when present.
    frames: frames.map((f) => ({
      stepOffset: f.stepOffset,
      ...(f.steps !== undefined ? { steps: f.steps } : {}),
      ...(f.actions !== undefined ? { actions: f.actions } : {}),
      ...(f.pointer !== undefined ? { pointer: f.pointer } : {}),
      ...(f.gamepad !== undefined ? { gamepad: f.gamepad } : {}),
      ...(f.ui !== undefined ? { ui: [...f.ui] } : {}),
      ...(f.text !== undefined ? { text: f.text } : {}),
      ...(f.players !== undefined ? { players: f.players } : {}),
      ...(f.roster !== undefined ? { roster: f.roster } : {}),
    })),
  });
}

/**
 * Game control request forwarded to the owner editor. Never carries bytes
 * or a capability.
 */
export function makeGameControlRequest(relayId: string, command: string, expectedRunId?: string, sceneId?: string, debug?: { name: string; args: Record<string, number | string | boolean> }, answerWithinMs?: number, level?: string): string {
  const obj: Record<string, unknown> = { type: 'game.control.request', relayId, command };
  // setQuality's level.
  if (level !== undefined) obj.level = level;
  if (expectedRunId !== undefined) obj.expectedRunId = expectedRunId;
  // A replay answers once its restart is applied, or as pending after this long (inside the relay's timeout).
  if (answerWithinMs !== undefined) obj.answerWithinMs = answerWithinMs;
  if (sceneId !== undefined) obj.sceneId = sceneId;
  // A debug command's name and arguments.
  if (debug !== undefined) {
    obj.name = debug.name;
    obj.args = debug.args;
  }
  return emit(obj);
}

/** The longest answer (characters) a lighting bake's ack carries. */
export const LIGHTING_BAKE_MESSAGE_MAX = 1024;

/** "Bake lighting" of `sceneId` (`far`: "Bake far light", its voxel worlds' far view, `near`: with their near light), asked of the project's editor (it answers with `lighting.bake.ack`). */
export function makeLightingBakeRequest(relayId: string, sceneId: string, far = false, near = false): string {
  return emit({ type: 'lighting.bake.request', relayId, sceneId, ...(far ? { far } : {}), ...(near ? { near } : {}) });
}

/** Game observation request forwarded to the owner editor. */
export function makeGameObserveRequest(relayId: string, timeoutMs: number, entityId?: string, sections?: readonly string[], uiValues?: readonly string[]): string {
  return emit({ type: 'game.observe.request', relayId, timeoutMs, ...(entityId !== undefined ? { entityId } : {}), ...(sections !== undefined ? { sections: [...sections] } : {}), ...(uiValues !== undefined ? { uiValues: [...uiValues] } : {}) });
}

export function makeErrorEvent(
  code: 'unknown_event' | 'protocol_error',
  frameHint?: string,
): string {
  const obj: Record<string, unknown> = { type: 'error', code };
  if (frameHint !== undefined) obj.frameHint = frameHint.slice(0, 64);
  return emit(obj);
}

// ---- client → server validation ----------------------------------------

export type InboundEvent =
  | { type: 'ping' }
  | { type: 'selection.changed'; entityIds: readonly string[] }
  | { type: 'voxels.editing'; world: string | null }
  | { type: 'play.preview.ready'; playSessionId: string }
  | { type: 'play.preview.progress'; playSessionId: string }
  | { type: 'play.preview.failed'; playSessionId: string; code: string; message?: string }
  | { type: 'play.problem'; playSessionId: string; code: string; message: string }
  | { type: 'play.stopped.ack'; playSessionId: string }
  | {
      type: 'screenshot.ack';
      relayId: string;
      ok: boolean;
      dataUrl?: string;
      width?: number;
      height?: number;
      /** The canvas may hold an older frame (GPU errors going on), with the frame numbers. */
      stale?: string;
      error?: { code: string; message?: string };
    }
  | {
      type: 'play.diagnostics.ack';
      relayId: string;
      ok: boolean;
      diagnostics?: unknown;
      error?: { code: string; message?: string };
    }
  | {
      type: 'input.result';
      requestId: string;
      ok: boolean;
      appliedFromStep?: number;
      appliedToStep?: number;
      error?: { code: string; message?: string };
    }
  | {
      type: 'game.control.ack';
      relayId: string;
      ok: boolean;
      result?: unknown;
      error?: { code: string; message?: string };
    }
  | {
      type: 'game.observe.ack';
      relayId: string;
      ok: boolean;
      result?: unknown;
      error?: { code: string; message?: string };
    }
  | {
      type: 'lighting.bake.ack';
      relayId: string;
      ok: boolean;
      /** What the bake did, in words (when ok). */
      message?: string;
      error?: { code: string; message?: string };
    };

/**
 * Validate one strict client → server event.
 * - unknown `type` ⇒ `{ ok: false, kind: 'unknown_event', type }`
 *   (the connection SURVIVES — the robustness rule);
 * - malformed shape / unknown field ⇒ `{ ok: false, kind: 'protocol_error' }`.
 */
export function parseInboundEvent(value: unknown):
  | { ok: true; event: InboundEvent }
  | { ok: false; kind: 'unknown_event'; type: string }
  | { ok: false; kind: 'protocol_error'; error: SessionError } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return {
      ok: false,
      kind: 'protocol_error',
      error: {
        code: 'protocol_error',
        cls: 'validation',
        message: 'WS frame must be a strict JSON object event',
        path: '',
      },
    };
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj.type !== 'string') {
    return {
      ok: false,
      kind: 'protocol_error',
      error: {
        code: 'protocol_error',
        cls: 'validation',
        message: 'event.type is required (string)',
        path: '/type',
      },
    };
  }
  const type = obj.type;
  if (!(CLIENT_EVENT_TYPES as readonly string[]).includes(type)) {
    return { ok: false, kind: 'unknown_event', type };
  }
  switch (type) {
    case 'ping': {
      const s = checkShape(obj, '', new Map([['type', '"ping"']]), ['type']);
      if (!s.ok) return { ok: false, kind: 'protocol_error', error: s.error };
      return { ok: true, event: { type: 'ping' } };
    }
    case 'selection.changed': {
      const s = checkShape(obj, '', new Map([['type', '"selection.changed"'], ['entityIds', 'array of ≤ 64 entity IDs']]), ['type', 'entityIds']);
      if (!s.ok) return { ok: false, kind: 'protocol_error', error: s.error };
      const ids = s.value.entityIds;
      if (!Array.isArray(ids) || ids.length > 64 || !ids.every((id) => typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id))) {
        return { ok: false, kind: 'protocol_error', error: { code: 'protocol_error', cls: 'validation', message: 'entityIds must be ≤ 64 entity IDs', path: '/entityIds' } };
      }
      return { ok: true, event: { type: 'selection.changed', entityIds: ids as string[] } };
    }
    case 'voxels.editing': {
      const s = checkShape(obj, '', new Map([['type', '"voxels.editing"'], ['world', 'a voxel world name, or null']]), ['type', 'world']);
      if (!s.ok) return { ok: false, kind: 'protocol_error', error: s.error };
      const world = s.value.world;
      if (world !== null && !isVoxelWorldName(world)) return { ok: false, kind: 'protocol_error', error: { code: 'protocol_error', cls: 'validation', message: 'world must be a voxel world name, or null', path: '/world' } };
      return { ok: true, event: { type: 'voxels.editing', world } };
    }
    case 'play.preview.ready':
    case 'play.preview.progress':
    case 'play.stopped.ack': {
      const s = checkShape(obj, '', new Map([['type', `"${type}"`], ['playSessionId', 'play- + 32 hex']]), ['type', 'playSessionId']);
      if (!s.ok) return { ok: false, kind: 'protocol_error', error: s.error };
      const id = checkField(s.value, 'playSessionId', '', 'play- + 32 hex', (v) =>
        isPlaySessionId(v) ? null : { problem: 'playSessionId must be play- + 32 hex', kind: 'value' },
      );
      if (!id.ok) return { ok: false, kind: 'protocol_error', error: id.error };
      return {
        ok: true,
        event: { type: type as 'play.preview.ready' | 'play.preview.progress' | 'play.stopped.ack', playSessionId: id.value as string },
      };
    }
    case 'play.preview.failed': {
      const s = checkShape(
        obj,
        '',
        new Map([
          ['type', '"play.preview.failed"'],
          ['playSessionId', 'play- + 32 hex'],
          ['code', 'string (the failure code)'],
          ['message', 'string ≤ 256 (optional)'],
        ]),
        ['type', 'playSessionId', 'code'],
      );
      if (!s.ok) return { ok: false, kind: 'protocol_error', error: s.error };
      const id = checkField(s.value, 'playSessionId', '', 'play- + 32 hex', (v) =>
        isPlaySessionId(v) ? null : { problem: 'playSessionId must be play- + 32 hex', kind: 'value' },
      );
      if (!id.ok) return { ok: false, kind: 'protocol_error', error: id.error };
      const code = checkField(s.value, 'code', '', 'non-empty string', (v) =>
        typeof v === 'string' && v.length >= 1 && v.length <= 256
          ? null
          : { problem: 'code must be a non-empty string ≤ 256', kind: 'type' },
      );
      if (!code.ok) return { ok: false, kind: 'protocol_error', error: code.error };
      let message: string | undefined;
      if (s.value.message !== undefined) {
        const m = checkField(s.value, 'message', '', 'string ≤ 256', (v) =>
          typeof v === 'string' && v.length <= 256
            ? null
            : { problem: 'message must be a string ≤ 256 chars', kind: 'type' },
        );
        if (!m.ok) return { ok: false, kind: 'protocol_error', error: m.error };
        message = m.value as string;
      }
      return {
        ok: true,
        event: { type: 'play.preview.failed', playSessionId: id.value as string, code: code.value as string, message },
      };
    }
    case 'play.problem': {
      const s = checkShape(
        obj,
        '',
        new Map([
          ['type', '"play.problem"'],
          ['playSessionId', 'play- + 32 hex'],
          ['code', 'lowercase code ≤ 64'],
          ['message', `string 1–${PLAY_PROBLEM_MESSAGE_MAX}`],
        ]),
        ['type', 'playSessionId', 'code', 'message'],
      );
      if (!s.ok) return { ok: false, kind: 'protocol_error', error: s.error };
      const id = checkField(s.value, 'playSessionId', '', 'play- + 32 hex', (v) =>
        isPlaySessionId(v) ? null : { problem: 'playSessionId must be play- + 32 hex', kind: 'value' },
      );
      if (!id.ok) return { ok: false, kind: 'protocol_error', error: id.error };
      const code = checkField(s.value, 'code', '', 'lowercase code ≤ 64', (v) => {
        const why = playProblemProblem(v, 'x');
        return why === null ? null : { problem: why, kind: 'value' };
      });
      if (!code.ok) return { ok: false, kind: 'protocol_error', error: code.error };
      const message = checkField(s.value, 'message', '', `string 1–${PLAY_PROBLEM_MESSAGE_MAX}`, (v) => {
        const why = playProblemProblem('x', v);
        return why === null ? null : { problem: why, kind: 'type' };
      });
      if (!message.ok) return { ok: false, kind: 'protocol_error', error: message.error };
      return { ok: true, event: { type: 'play.problem', playSessionId: id.value as string, code: code.value as string, message: message.value as string } };
    }
    case 'screenshot.ack': {
      const s = checkShape(
        obj,
        '',
        new Map([
          ['type', '"screenshot.ack"'],
          ['relayId', 'relay- + 32 hex'],
          ['ok', 'boolean'],
          ['dataUrl', 'data: URL (base64 PNG, ≤ 1 MiB decoded) — when ok'],
          ['width', 'integer ≥ 1 — when ok'],
          ['height', 'integer ≥ 1 — when ok'],
          ['stale', `string of 1–${SCREENSHOT_STALE_MAX} characters — when ok, the canvas may hold an older frame`],
          ['error', '{ code, message? } — when not ok'],
        ]),
        ['type', 'relayId', 'ok'],
      );
      if (!s.ok) return { ok: false, kind: 'protocol_error', error: s.error };
      const rid = checkField(s.value, 'relayId', '', 'relay- + 32 hex', (v) =>
        isRelayId(v) ? null : { problem: 'relayId must be relay- + 32 hex', kind: 'value' },
      );
      if (!rid.ok) return { ok: false, kind: 'protocol_error', error: rid.error };
      const ok = checkField(s.value, 'ok', '', 'boolean', (v) =>
        typeof v === 'boolean' ? null : { problem: 'ok must be a boolean', kind: 'type' },
      );
      if (!ok.ok) return { ok: false, kind: 'protocol_error', error: ok.error };
      const event: InboundEvent = {
        type: 'screenshot.ack',
        relayId: rid.value as string,
        ok: ok.value as boolean,
      };
      const err = checkAckFields(s.value, event);
      if (!err.ok) return { ok: false, kind: 'protocol_error', error: err.error };
      // Carry the capture payload through (the backend does the semantic
      // validation — data: URL prefix, dimensions).
      if (event.ok) {
        const v = s.value as Record<string, unknown>;
        const ev = event as { dataUrl?: string; width?: number; height?: number; stale?: string };
        if (v.dataUrl !== undefined) {
          if (typeof v.dataUrl !== 'string' || v.dataUrl.length < 1) {
            return { ok: false, kind: 'protocol_error', error: { code: 'protocol_error', cls: 'validation', message: 'dataUrl must be a non-empty string', path: '/dataUrl' } };
          }
          ev.dataUrl = v.dataUrl;
        }
        if (v.width !== undefined && !isPosInt(v.width)) {
          return { ok: false, kind: 'protocol_error', error: { code: 'protocol_error', cls: 'validation', message: 'width must be an integer >= 1', path: '/width' } };
        }
        if (v.height !== undefined && !isPosInt(v.height)) {
          return { ok: false, kind: 'protocol_error', error: { code: 'protocol_error', cls: 'validation', message: 'height must be an integer >= 1', path: '/height' } };
        }
        if (typeof v.width === 'number') ev.width = v.width;
        if (typeof v.height === 'number') ev.height = v.height;
        if (v.stale !== undefined) {
          if (typeof v.stale !== 'string' || v.stale.length < 1 || v.stale.length > SCREENSHOT_STALE_MAX) {
            return { ok: false, kind: 'protocol_error', error: { code: 'protocol_error', cls: 'validation', message: `stale must be a string of 1–${SCREENSHOT_STALE_MAX} characters`, path: '/stale' } };
          }
          ev.stale = v.stale;
        }
      } else if ((s.value as Record<string, unknown>).stale !== undefined) {
        return { ok: false, kind: 'protocol_error', error: { code: 'protocol_error', cls: 'validation', message: 'stale must be absent when ok is false', path: '/stale' } };
      }
      return { ok: true, event };
    }
    case 'play.diagnostics.ack': {
      const s = checkShape(
        obj,
        '',
        new Map([
          ['type', '"play.diagnostics.ack"'],
          ['relayId', 'relay- + 32 hex'],
          ['ok', 'boolean'],
          ['diagnostics', 'object ≤ 16 KiB JSON — when ok'],
          ['error', '{ code, message? } — when not ok'],
        ]),
        ['type', 'relayId', 'ok'],
      );
      if (!s.ok) return { ok: false, kind: 'protocol_error', error: s.error };
      const rid = checkField(s.value, 'relayId', '', 'relay- + 32 hex', (v) =>
        isRelayId(v) ? null : { problem: 'relayId must be relay- + 32 hex', kind: 'value' },
      );
      if (!rid.ok) return { ok: false, kind: 'protocol_error', error: rid.error };
      const okf = checkField(s.value, 'ok', '', 'boolean', (v) =>
        typeof v === 'boolean' ? null : { problem: 'ok must be a boolean', kind: 'type' },
      );
      if (!okf.ok) return { ok: false, kind: 'protocol_error', error: okf.error };
      const event: InboundEvent = {
        type: 'play.diagnostics.ack',
        relayId: rid.value as string,
        ok: okf.value as boolean,
      };
      if (s.value.diagnostics !== undefined) {
        if (typeof s.value.diagnostics !== 'object' || s.value.diagnostics === null || Array.isArray(s.value.diagnostics)) {
          return {
            ok: false,
            kind: 'protocol_error',
            error: {
              code: 'protocol_error',
              cls: 'validation',
              message: 'diagnostics must be a JSON object (≤ 16 KiB)',
              path: '/diagnostics',
            },
          };
        }
        if (playDiagnosticsBytes(s.value.diagnostics) > PLAY_DIAGNOSTICS_MAX_BYTES) {
          return {
            ok: false,
            kind: 'protocol_error',
            error: {
              code: 'protocol_error',
              cls: 'validation',
              message: 'diagnostics exceeds the 16 KiB bound',
              path: '/diagnostics',
            },
          };
        }
        event.diagnostics = s.value.diagnostics;
      }
      const err = checkAckFields(s.value, event);
      if (!err.ok) return { ok: false, kind: 'protocol_error', error: err.error };
      return { ok: true, event };
    }
    case 'input.result': {
      const s = checkShape(
        obj,
        '',
        new Map([
          ['type', '"input.result"'],
          ['requestId', 'req- + 32 hex'],
          ['ok', 'boolean'],
          ['appliedFromStep', 'integer ≥ 0 — when ok'],
          ['appliedToStep', 'integer ≥ appliedFromStep — when ok'],
          ['error', '{ code, message? } — when not ok'],
        ]),
        ['type', 'requestId', 'ok'],
      );
      if (!s.ok) return { ok: false, kind: 'protocol_error', error: s.error };
      const rid = checkField(s.value, 'requestId', '', 'req- + 32 hex', (v) =>
        isRequestId(v) ? null : { problem: 'requestId must be req- + 32 hex', kind: 'value' },
      );
      if (!rid.ok) return { ok: false, kind: 'protocol_error', error: rid.error };
      const okf = checkField(s.value, 'ok', '', 'boolean', (v) =>
        typeof v === 'boolean' ? null : { problem: 'ok must be a boolean', kind: 'type' },
      );
      if (!okf.ok) return { ok: false, kind: 'protocol_error', error: okf.error };
      const event: InboundEvent = { type: 'input.result', requestId: rid.value as string, ok: okf.value as boolean };
      const from = s.value.appliedFromStep;
      const to = s.value.appliedToStep;
      if (event.ok) {
        if (typeof from !== 'number' || !Number.isInteger(from) || from < 0) {
          return { ok: false, kind: 'protocol_error', error: { code: 'protocol_error', cls: 'validation', message: 'appliedFromStep must be an integer ≥ 0 when ok', path: '/appliedFromStep' } };
        }
        if (typeof to !== 'number' || !Number.isInteger(to) || to < from) {
          return { ok: false, kind: 'protocol_error', error: { code: 'protocol_error', cls: 'validation', message: 'appliedToStep must be an integer ≥ appliedFromStep when ok', path: '/appliedToStep' } };
        }
        event.appliedFromStep = from;
        event.appliedToStep = to;
        if (s.value.error !== undefined) {
          return { ok: false, kind: 'protocol_error', error: { code: 'protocol_error', cls: 'validation', message: 'error must be absent when ok is true', path: '/error' } };
        }
      } else if (s.value.error === undefined) {
        return { ok: false, kind: 'protocol_error', error: { code: 'protocol_error', cls: 'validation', message: 'error is required when ok is false', path: '/error' } };
      }
      const err = checkAckFields(s.value, event);
      if (!err.ok) return { ok: false, kind: 'protocol_error', error: err.error };
      return { ok: true, event };
    }
    case 'game.control.ack':
    case 'game.observe.ack': {
      const isControl = type === 'game.control.ack';
      const s = checkShape(
        obj,
        '',
        new Map([
          ['type', `"${type}"`],
          ['relayId', 'relay- + 32 hex'],
          ['ok', 'boolean'],
          ['result', isControl ? 'the control result (≤ 4 KiB) — when ok' : 'the observation document (≤ 16 KiB) — when ok'],
          ['error', '{ code, message? } — when not ok'],
        ]),
        ['type', 'relayId', 'ok'],
      );
      if (!s.ok) return { ok: false, kind: 'protocol_error', error: s.error };
      const rid = checkField(s.value, 'relayId', '', 'relay- + 32 hex', (v) =>
        isRelayId(v) ? null : { problem: 'relayId must be relay- + 32 hex', kind: 'value' },
      );
      if (!rid.ok) return { ok: false, kind: 'protocol_error', error: rid.error };
      const okf = checkField(s.value, 'ok', '', 'boolean', (v) =>
        typeof v === 'boolean' ? null : { problem: 'ok must be a boolean', kind: 'type' },
      );
      if (!okf.ok) return { ok: false, kind: 'protocol_error', error: okf.error };
      const event: InboundEvent = isControl
        ? { type: 'game.control.ack', relayId: rid.value as string, ok: okf.value as boolean }
        : { type: 'game.observe.ack', relayId: rid.value as string, ok: okf.value as boolean };
      if (event.ok) {
        // The editor relays the preview's exact result (never fabricates):
        // the control/observation shapes are validated here so a malformed result is a
        // bounded protocol_error, not a silent success.
        const verdict = isControl ? validateGameControlResult(s.value.result) : validateGameObservation(s.value.result);
        if (!verdict.ok) return { ok: false, kind: 'protocol_error', error: verdict.error };
        event.result = s.value.result;
      }
      const err = checkAckFields(s.value, event);
      if (!err.ok) return { ok: false, kind: 'protocol_error', error: err.error };
      return { ok: true, event };
    }
    case 'lighting.bake.ack': {
      const s = checkShape(
        obj,
        '',
        new Map([
          ['type', '"lighting.bake.ack"'],
          ['relayId', 'relay- + 32 hex'],
          ['ok', 'boolean'],
          ['message', `what the bake did, ≤ ${LIGHTING_BAKE_MESSAGE_MAX} characters — when ok`],
          ['error', '{ code, message? } — when not ok'],
        ]),
        ['type', 'relayId', 'ok'],
      );
      if (!s.ok) return { ok: false, kind: 'protocol_error', error: s.error };
      const rid = checkField(s.value, 'relayId', '', 'relay- + 32 hex', (v) => (isRelayId(v) ? null : { problem: 'relayId must be relay- + 32 hex', kind: 'value' }));
      if (!rid.ok) return { ok: false, kind: 'protocol_error', error: rid.error };
      const okf = checkField(s.value, 'ok', '', 'boolean', (v) => (typeof v === 'boolean' ? null : { problem: 'ok must be a boolean', kind: 'type' }));
      if (!okf.ok) return { ok: false, kind: 'protocol_error', error: okf.error };
      const event: InboundEvent = { type: 'lighting.bake.ack', relayId: rid.value as string, ok: okf.value as boolean };
      if (s.value.message !== undefined) {
        const m = checkField(s.value, 'message', '', `string ≤ ${LIGHTING_BAKE_MESSAGE_MAX}`, (v) => (typeof v === 'string' && v.length <= LIGHTING_BAKE_MESSAGE_MAX ? null : { problem: `message must be a string ≤ ${LIGHTING_BAKE_MESSAGE_MAX} chars`, kind: 'type' }));
        if (!m.ok) return { ok: false, kind: 'protocol_error', error: m.error };
        event.message = m.value as string;
      }
      const err = checkAckFields(s.value, event);
      if (!err.ok) return { ok: false, kind: 'protocol_error', error: err.error };
      return { ok: true, event };
    }
    default:
      return { ok: false, kind: 'protocol_error', error: { code: 'protocol_error', cls: 'validation', message: 'unreachable' } };
  }
}

/** Shared ok/error payload rules for the relay acks. */
function isPosInt(v: unknown): boolean {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1;
}

function checkAckFields(
  obj: Record<string, unknown>,
  event: { ok: boolean; error?: { code: string; message?: string } },
): { ok: true } | { ok: false; error: SessionError } {
  if (event.ok) {
    if (obj.error !== undefined) {
      return {
        ok: false,
        error: {
          code: 'protocol_error',
          cls: 'validation',
          message: 'error must be absent when ok is true',
          path: '/error',
        },
      };
    }
  } else if (obj.error === undefined) {
    return {
      ok: false,
      error: {
        code: 'protocol_error',
        cls: 'validation',
        message: 'error is required when ok is false',
        path: '/error',
      },
    };
  } else {
    const e = obj.error as Record<string, unknown>;
    if (typeof e !== 'object' || e === null || Array.isArray(e)) {
      return { ok: false, error: { code: 'protocol_error', cls: 'validation', message: 'error must be an object', path: '/error' } };
    }
    for (const k of Object.keys(e)) {
      if (k !== 'code' && k !== 'message') {
        return {
          ok: false,
          error: {
            code: 'protocol_error',
            cls: 'validation',
            message: `unknown error field "${k}"`,
            path: `/error/${k}`,
          },
        };
      }
    }
    if (typeof e.code !== 'string' || e.code.length < 1 || e.code.length > 128) {
      return { ok: false, error: { code: 'protocol_error', cls: 'validation', message: 'error.code must be a non-empty string ≤ 128', path: '/error/code' } };
    }
    if (e.message !== undefined && (typeof e.message !== 'string' || e.message.length > 256)) {
      return { ok: false, error: { code: 'protocol_error', cls: 'validation', message: 'error.message must be a string ≤ 256', path: '/error/message' } };
    }
    event.error = { code: e.code, ...(e.message !== undefined ? { message: e.message as string } : {}) };
  }
  return { ok: true };
}

/**
 * Frame bounds: incoming ≤ 64 KiB, EXCEPT `screenshot.ack` ≤ 1.5 MiB.
 * The check runs on the raw frame before validation: over the 64 KiB bound
 * only a `screenshot.ack`-shaped frame may proceed; anything else is
 * `frame_too_big` (close 1009).
 */
export const WS_IN_FRAME_MAX = 64 * 1024;
// The answer's data URL bound plus room for the rest of the frame (ids, error text, JSON).
export const WS_SCREENSHOT_ACK_MAX = SCREENSHOT_DATA_URL_MAX + 512 * 1024;
/**
 * Outgoing (server → client) frames are at most 1 MiB — a documented limit
 * that keeps one message from stalling the socket. Nothing is
 * silently held over it: a large Play snapshot goes by reference
 * (`PlaySnapshotRef`, fetched over HTTP), an oversized change record is
 * replaced by `workspace.resync` (the editor re-reads over HTTP), and any
 * other oversized frame is dropped with a visible problem.
 */
export const WS_OUT_FRAME_MAX = 1024 * 1024;

export function inboundFrameAllowed(frameLength: number): boolean {
  return frameLength <= WS_SCREENSHOT_ACK_MAX;
}

/**
 * Enforce the 64 KiB default bound for non-`screenshot.ack` frames.
 * `frame` is the strict-parsed value; a frame over the bound whose type is
 * not `screenshot.ack` ⇒ false (close 1009 `frame_too_big`).
 */
export function enforceDefaultFrameBound(frameLength: number, parsed: unknown): boolean {
  if (frameLength <= WS_IN_FRAME_MAX) return true;
  return (
    typeof parsed === 'object' &&
    parsed !== null &&
    !Array.isArray(parsed) &&
    (parsed as Record<string, unknown>).type === 'screenshot.ack'
  );
}