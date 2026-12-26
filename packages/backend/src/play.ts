/**
 * Play session state machine + relay timeouts.
 *
 * States (normative):
 *   active → presented → stopping → stopped
 *   active → (play.preview.failed) → stopping (reason "preview_failed")
 *   active → (present timeout 15 s) → stopping (reason "preview_timeout")
 *   active/presented → (inactivity TTL 30 min) → stop path (reason "expired")
 *   any → (the page that runs it went) → stop path (reason "session_lost")
 *
 * A page whose connection only broke (a line that dropped, a machine that
 * slept) still runs its game: the play waits for it (`away`), stopped by the
 * inactivity TTL when it does not come back. A play a person's own editor
 * shows does not run into that TTL ({@link PlayManager.keepFor}).
 *
 * Play revisions are frozen: the record's `revision`/`snapshotId` never
 * change after start. The stop path is how `preview_failed`,
 * `preview_timeout`, `expired`, and `session_lost` terminations are
 * delivered; if the owner WS is detached at that moment the play
 * is marked `stopped` (unconfirmed) directly — there is no relay path
 * through a dead editor.
 *
 * Interpretations:
 * - `expiresAt` (the inactivity TTL) is computed from `createdAt`
 *   and reset by activity (presented, relay acks, stop ack).
 * - A `*.ack` with `ok: true` but a missing/invalid payload is treated as
 *   a relay failure (`relay_failed`), not a timeout.
 * - The `play.stop.request` payload carries only `"request"` or
 *   `"expired"`; other terminations ride on `"request"` when the
 *   owner WS is alive.
 */
import type { RuntimeSnapshotDoc } from '@thirdlight/protocol';

/**
 * The `screenshot.ack` / `play.diagnostics.ack` payload shapes. Kept local (structural) so this module stays within the backend's
 * edge table; the protocol's strict parser is the authoritative validator.
 */
export interface ScreenshotAckDoc {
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
export interface DiagnosticsAckDoc {
  type: 'play.diagnostics.ack';
  relayId: string;
  ok: boolean;
  diagnostics?: unknown;
  error?: { code: string; message?: string };
}
/** `game.control.ack` (the preview's exact control result relayed back). */
export interface GameControlAckDoc {
  type: 'game.control.ack';
  relayId: string;
  ok: boolean;
  result?: unknown;
  error?: { code: string; message?: string };
}
/** `game.observe.ack` (the preview's exact observation relayed back). */
export interface GameObserveAckDoc {
  type: 'game.observe.ack';
  relayId: string;
  ok: boolean;
  result?: unknown;
  error?: { code: string; message?: string };
}
export type AckDoc = ScreenshotAckDoc | DiagnosticsAckDoc | GameControlAckDoc | GameObserveAckDoc;

export type PlayState = 'active' | 'presented' | 'stopping' | 'stopped';
export type PlayStopReason = 'request' | 'preview_failed' | 'preview_timeout' | 'expired' | 'session_lost';

export type RelayOutcome =
  | { ok: true; kind: 'screenshot'; dataUrl: string; width: number; height: number; stale?: string }
  | { ok: true; kind: 'diagnostics'; diagnostics: unknown }
  | {
      ok: false;
      kind: 'screenshot' | 'diagnostics';
      code: 'screenshot_timeout' | 'diagnostics_timeout' | 'relay_failed';
      cause?: string;
      /** The preview's own message (why the capture failed), when it sent one. */
      reason?: string;
    };

/** One bounded input-exercise relay frame. */export interface InputRelayFrame {
  stepOffset: number;
  /** Named input actions (frame version 2, no fixed move/jump channels). */
  actions?: Record<string, unknown>;
  /** What the other players do, by slot, and who comes, goes or drives something. */
  players?: Record<string, unknown>;
  roster?: readonly unknown[];
}

export type InputRelayOutcome =
  | { ok: true; appliedFromStep: number; appliedToStep: number }
  | { ok: false; code: 'input_relay_timeout' | 'input_relay_conflict' | 'relay_failed'; cause?: string };

export interface PendingInputRelay {
  requestId: string;
  resolve: (r: InputRelayOutcome) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export interface PendingRelay {
  kind: 'screenshot' | 'diagnostics';
  resolve: (r: RelayOutcome) => void;
  timer?: ReturnType<typeof setTimeout>;
}

/** The closed failure set a game relay may return (never a fabricated value). */
export type GameRelayCode =
  | 'game_relay_timeout'
  | 'game_relay_rejected'
  | 'session_unavailable'
  | 'play_locator_expired'
  | 'game_command_invalid'
  | 'game_run_stale'
  | 'input_relay_conflict'
  | 'limits_exceeded';

export type GameRelayOutcome =
  | { ok: true; kind: 'control' | 'observe'; result: unknown }
  | { ok: false; kind: 'control' | 'observe'; code: GameRelayCode; cause?: string; runId?: string };

/** A pending control/observation relay (it carries no bytes and no capability). */
export interface PendingGameRelay {
  kind: 'control' | 'observe';
  resolve: (r: GameRelayOutcome) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export interface PlayRecord {
  playSessionId: string;
  projectId: string;
  ownerSessionId: string;
  revision: number;
  snapshotId: string;
  /**
   * The frozen runtime snapshot while the play runs. Null
   * once the play has stopped — an ended record keeps only its `ended`
   * answer, not the scene.
   */
  snapshot: RuntimeSnapshotDoc | null;
  /** The backend's part of the start (ms per stage: session, state, capture, bundle, closure.*, publish, total). */
  buildTimings?: Record<string, number>;
  /**
   * The play's compiled outputs' source maps by output digest
   * (the diagnostics route maps script error and log locations back to the
   * source files with them; released when the play ends).
   */
  sourceMaps?: ReadonlyMap<string, { behaviorId?: string; libraryId?: string; sourceMap: string }>;
  /** The snapshot as JSON bytes, serialized once for the snapshot route (released with the snapshot). */
  snapshotBytes?: Uint8Array;
  demo: boolean;
  /** The immutable runtime-content manifest `buildId`. */
  buildId: string;
  /** The kinds of problem this play already wrote to the Problems log (one line each). */
  problemKinds?: Set<string>;
  /**
   * The last-known run identity `${snapshotId}#${replayEpoch}`. It starts at `${snapshotId}#0` and only ever advances from an
   * accepted control/observation result, so a stale `expectedRunId` is
   * detectable backend-side without a second channel.
   */
  gameRunId: string;
  state: PlayState;
  reason?: PlayStopReason;
  /** Why it ended, in words (a preview failure's code and message; who took the editor over). */
  endDetail?: string;
  /** Ms — when the stop began. */
  endedAt?: number;
  /** The preview presented it (play.preview.ready) at some point. */
  presented: boolean;
  stopUnconfirmed?: boolean;
  /** ms. */
  createdAt: number;
  /** ms — last activity (inactivity-TTL reset). */
  lastActivityAt: number;
  /** ms. */
  expiresAt: number;
  /** The connection of the page that runs it broke; the page may come back with the game still running. */
  away: boolean;
  presentTimer?: ReturnType<typeof setTimeout>;
  /** Load progress the preview reported before it presented (a timeout says where the start stood). */
  progress?: { count: number; lastAt: number };
  ttlTimer?: ReturnType<typeof setTimeout>;
  stopAckTimer?: ReturnType<typeof setTimeout>;
  relays: Map<string, PendingRelay>;
  /** At most one bounded input-exercise relay at a time. */
  inputRelay?: PendingInputRelay;
  /** At most one pending control/observation relay at a time. */
  gameRelay?: PendingGameRelay;
  /** The relayId of the pending game relay (ack routing idempotence). */
  gameRelayId?: string;
}

/** Map a preview-reported failure code into the closed game-relay set. */
function mapGameRelayCause(code: string | undefined): GameRelayCode {
  switch (code) {
    case 'game_command_invalid':
    case 'game_run_stale':
    case 'play_locator_expired':
    case 'input_relay_conflict':
    case 'limits_exceeded':
    case 'session_unavailable':
    case 'game_relay_timeout':
    case 'game_relay_rejected':
      return code;
    default:
      return 'game_relay_rejected';
  }
}

export interface PlayHooks {
  /** Deliver a JSON payload to the owner session's WS (false if unreachable). */
  sendToOwner(ownerSessionId: string, payload: string): boolean;
  /** Best-effort `play`-kind log entry for the owner session. */
  logPlay(ownerSessionId: string, ref: string, code?: string): void;
  ttlMs: () => number;
  relayTimeoutMs: () => number;
  stopAckTimeoutMs: () => number;
  presentTimeoutMs: () => number;
  inputRelayTimeoutMs: () => number;
  /** A play became terminal (drives the locator grace window). */
  onTerminal?: (playSessionId: string) => void;
  /** A play's activity pushed its expiry to `expiresAt` (its play content follows it). */
  onRenewed?: (playSessionId: string, expiresAt: number) => void;
  /** A play ended (its record carries the reason, the detail and whether it was presented). */
  onEnded?: (rec: PlayRecord) => void;
  /** The plays live now (started or presented), each time that changes until the manager is disposed (a restart names them). */
  onLive?: (rows: readonly { readonly playSessionId: string; readonly projectId: string; readonly presented: boolean }[]) => void;
  nowMs: () => number;
}

const DATA_URL_PREFIX = 'data:image/png;base64,';

/** How a play ended, as observe / diagnostics / control report it for an ended play. */
export interface PlayEnd {
  reason: PlayStopReason;
  /** The preview presented the play before it ended. */
  presented: boolean;
  /** ISO time the stop began. */
  at: string;
  detail?: string;
}

/** The end record of a play that is stopping or stopped (null while it is live). */
export function playEndOf(rec: PlayRecord): PlayEnd | null {
  if ((rec.state !== 'stopping' && rec.state !== 'stopped') || rec.reason === undefined) return null;
  return {
    reason: rec.reason,
    presented: rec.presented,
    at: new Date(rec.endedAt ?? rec.lastActivityAt).toISOString(),
    ...(rec.endDetail !== undefined ? { detail: rec.endDetail } : {}),
  };
}

/** Why a play ended, in one sentence (≤ 256 characters). */
export function playEndMessage(end: PlayEnd, timeouts: { presentSeconds: number; ttlSeconds: number }): string {
  const why =
    end.reason === 'request'
      ? 'it was stopped (the editor\'s Stop or tl_play_stop)'
      : end.reason === 'preview_failed'
        ? `the preview failed to start${end.detail !== undefined ? ` (${end.detail})` : ''}`
        : end.reason === 'preview_timeout'
          ? `the preview did not present it within ${timeouts.presentSeconds} s of its last progress${end.detail !== undefined ? ` (${end.detail})` : ''}`
          : end.reason === 'expired'
            ? (end.detail ?? `it had no activity for ${Math.round(timeouts.ttlSeconds / 60)} min`)
            : (end.detail ?? 'the editor page that ran it closed, reloaded or lost its connection');
  return `the play ended ${end.presented ? '' : 'before it was presented '}at ${end.at}: ${why}`.slice(0, 256);
}

/**
 * How many ended plays keep their `ended` answer, and for
 * how long. Past either bound the record is dropped and its id answers a bare
 * `play_not_found`. 64 covers any realistic burst of test Plays; an hour
 * covers a tool that polls a play it lost track of. Engine limits, not
 * tuning values.
 */
export const ENDED_PLAYS_KEPT = 64;
export const ENDED_PLAY_RETENTION_MS = 60 * 60 * 1000;

export class PlayManager {
  private plays = new Map<string, PlayRecord>();
  private byProject = new Map<string, string>(); // projectId → active/presented playSessionId
  /** The stopped plays still kept, oldest first. */
  private ended: string[] = [];
  /** Disposed at the backend's close: the live list stays as it was then (those plays end with the run). */
  private disposed = false;

  constructor(private readonly hooks: PlayHooks) {}

  /** The records held (live and ended), for the retention test. */
  counts(): { records: number; ended: number } {
    return { records: this.plays.size, ended: this.ended.length };
  }

  /** Drop ended records past the count or age bound. */
  private pruneEnded(): void {
    const cutoff = this.hooks.nowMs() - ENDED_PLAY_RETENTION_MS;
    while (this.ended.length > 0) {
      const id = this.ended[0]!;
      const rec = this.plays.get(id);
      const old = rec === undefined || (rec.endedAt ?? rec.lastActivityAt) < cutoff;
      if (this.ended.length <= ENDED_PLAYS_KEPT && !old) break;
      this.ended.shift();
      if (rec !== undefined && rec.state === 'stopped') this.plays.delete(id);
    }
  }

  /**
   * Create the record in state `active` (preconditions checked by the
   * caller) and start the present-timeout timer.
   */
  add(
    playSessionId: string,
    projectId: string,
    ownerSessionId: string,
    snapshot: RuntimeSnapshotDoc,
    demo: boolean,
    buildId: string,
    nowMs: number,
  ): PlayRecord {
    const rec: PlayRecord = {
      playSessionId,
      projectId,
      ownerSessionId,
      revision: snapshot.revision,
      snapshotId: snapshot.snapshotId,
      snapshot: snapshot,
      demo,
      buildId,
      gameRunId: `${snapshot.snapshotId}#0`,
      state: 'active',
      presented: false,
      createdAt: nowMs,
      lastActivityAt: nowMs,
      expiresAt: nowMs + this.hooks.ttlMs(),
      away: false,
      relays: new Map(),
    };
    this.pruneEnded();
    this.plays.set(playSessionId, rec);
    this.byProject.set(projectId, playSessionId);
    this.timePresent(rec);
    this.liveChanged();
    return rec;
  }

  /** The preview has the present timeout from now to show the play. */
  private timePresent(rec: PlayRecord): void {
    clearTimeout(rec.presentTimer);
    rec.presentTimer = setTimeout(() => this.presentTimeoutFired(rec), this.hooks.presentTimeoutMs());
  }

  private liveChanged(): void {
    if (this.disposed || this.hooks.onLive === undefined) return;
    const live = [...this.plays.values()].filter((r) => r.state === 'active' || r.state === 'presented');
    this.hooks.onLive(live.map((r) => ({ playSessionId: r.playSessionId, projectId: r.projectId, presented: r.presented })));
  }

  get(playSessionId: string): PlayRecord | undefined {
    this.pruneEnded();
    return this.plays.get(playSessionId);
  }

  /** An ended play's end record and its one-sentence reason (null while live). */
  describeEnd(rec: PlayRecord): { end: PlayEnd; message: string } | null {
    const end = playEndOf(rec);
    if (end === null) return null;
    return { end, message: playEndMessage(end, { presentSeconds: Math.round(this.hooks.presentTimeoutMs() / 1000), ttlSeconds: Math.round(this.hooks.ttlMs() / 1000) }) };
  }

  /**
   * The play owning a pending relay (by relayId) — the relay maps are
   * authoritative for ack routing (the ack carries the relayId).
   */
  findRelay(relayId: string): PlayRecord | undefined {
    for (const rec of this.plays.values()) {
      if (rec.relays.has(relayId)) return rec;
    }
    return undefined;
  }

  /** The active/presented play for a project (if any). */
  activeFor(projectId: string): PlayRecord | undefined {
    const id = this.byProject.get(projectId);
    if (id === undefined) return undefined;
    const rec = this.plays.get(id);
    if (rec === undefined || rec.state === 'stopped' || rec.state === 'stopping') return undefined;
    return rec;
  }

  /** The editor sent `play.preview.ready`. */
  markPresented(playSessionId: string): void {
    const rec = this.plays.get(playSessionId);
    if (rec === undefined || rec.state !== 'active') return;
    rec.state = 'presented';
    rec.presented = true;
    if (rec.presentTimer !== undefined) {
      clearTimeout(rec.presentTimer);
      rec.presentTimer = undefined;
    }
    this.touch(rec);
    this.liveChanged();
  }

  /**
   * The preview reported progress while it starts (a stage
   * done, bytes read): the present timeout counts from the last progress, so
   * a large project that keeps loading is not stopped while one that hangs
   * still is.
   */
  progressed(playSessionId: string): void {
    const rec = this.plays.get(playSessionId);
    if (rec === undefined || rec.state !== 'active' || rec.presentTimer === undefined) return;
    this.timePresent(rec);
    rec.progress = { count: (rec.progress?.count ?? 0) + 1, lastAt: this.hooks.nowMs() };
  }

  /** A runtime failure reported by the preview path. */
  previewFailed(playSessionId: string, code?: string, message?: string): void {
    const rec = this.plays.get(playSessionId);
    if (rec === undefined || rec.state === 'stopped' || rec.state === 'stopping') return;
    this.hooks.logPlay(rec.ownerSessionId, rec.playSessionId, code ?? 'preview_failed');
    this.stop(rec, 'preview_failed', `${code ?? 'preview_failed'}${message !== undefined && message !== '' ? `: ${message}` : ''}`);
  }

  /** An activity reset (presented / relay ack): re-arm the inactivity TTL. */
  touch(rec: PlayRecord): void {
    const nowMs = this.hooks.nowMs();
    rec.lastActivityAt = nowMs;
    rec.expiresAt = nowMs + this.hooks.ttlMs();
    if (rec.ttlTimer !== undefined) clearTimeout(rec.ttlTimer);
    rec.ttlTimer = setTimeout(() => this.ttlFired(rec), this.hooks.ttlMs());
    this.hooks.onRenewed?.(rec.playSessionId, rec.expiresAt);
  }

  /**
   * The stop sequence. Only valid from `active`/`presented`
   * (a second stop ⇒ `play_not_found`, handled by the caller). If the
   * owner WS is unreachable the play is marked `stopped` (unconfirmed)
   * directly.
   */
  stop(rec: PlayRecord, reason: PlayStopReason, detail?: string): void {
    if (rec.state !== 'active' && rec.state !== 'presented') return;
    rec.state = 'stopping';
    rec.reason = reason;
    rec.endedAt = this.hooks.nowMs();
    if (detail !== undefined && detail !== '') rec.endDetail = detail.slice(0, 160);
    this.liveChanged();
    if (rec.presentTimer !== undefined) {
      clearTimeout(rec.presentTimer);
      rec.presentTimer = undefined;
    }
    if (rec.ttlTimer !== undefined) {
      clearTimeout(rec.ttlTimer);
      rec.ttlTimer = undefined;
    }
    const delivered =
      reason !== 'session_lost' &&
      this.hooks.sendToOwner(
        rec.ownerSessionId,
        JSON.stringify({
          type: 'play.stop.request',
          playSessionId: rec.playSessionId,
          reason: reason === 'expired' ? 'expired' : 'request',
        }),
      );
    if (delivered) {
      rec.stopAckTimer = setTimeout(() => this.finishStop(rec, true), this.hooks.stopAckTimeoutMs());
    } else {
      this.finishStop(rec, true);
    }
  }

  /** `play.stopped.ack` from the editor. */
  onStoppedAck(playSessionId: string): void {
    const rec = this.plays.get(playSessionId);
    if (rec === undefined || rec.state !== 'stopping') return;
    if (rec.stopAckTimer !== undefined) {
      clearTimeout(rec.stopAckTimer);
      rec.stopAckTimer = undefined;
    }
    this.finishStop(rec, false);
  }

  /**
   * Relay a screenshot/diagnostics request to the owner and await the ack
   * (the 10 s timeout ⇒ `*_timeout`).
   */
  relay(
    playSessionId: string,
    kind: 'screenshot' | 'diagnostics',
    relayId: string,
    payload: string,
  ): Promise<RelayOutcome> {
    const rec = this.plays.get(playSessionId);
    if (rec === undefined || (rec.state !== 'active' && rec.state !== 'presented')) {
      return Promise.resolve({
        ok: false,
        kind,
        code: kind === 'screenshot' ? 'screenshot_timeout' : 'diagnostics_timeout',
      });
    }
    this.touch(rec);
    return new Promise((resolve) => {
      let timer: number = 0;
      const entry: PendingRelay = {
        kind,
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
      };
      entry.timer = setTimeout(() => {
        rec.relays.delete(relayId);
        entry.resolve({
          ok: false,
          kind,
          code: kind === 'screenshot' ? 'screenshot_timeout' : 'diagnostics_timeout',
        });
      }, this.hooks.relayTimeoutMs());
      rec.relays.set(relayId, entry);
      if (!this.hooks.sendToOwner(rec.ownerSessionId, payload)) {
        // Owner unreachable: fail fast as a timeout (no ack can arrive).
        clearTimeout(entry.timer);
        rec.relays.delete(relayId);
        entry.resolve({
          ok: false,
          kind,
          code: kind === 'screenshot' ? 'screenshot_timeout' : 'diagnostics_timeout',
        });
      }
    });
  }

  /** Resolve a pending relay from an ack frame (false: unknown relayId). */
  resolveRelay(playSessionId: string, relayId: string, ack: AckDoc): boolean {
    const rec = this.plays.get(playSessionId);
    if (rec === undefined) return false;
    const pending = rec.relays.get(relayId);
    if (pending === undefined) return false;
    rec.relays.delete(relayId);
    clearTimeout(pending.timer);
    const kind = pending.kind;
    if (ack.ok === true) {
      if (kind === 'screenshot') {
        const a = ack as ScreenshotAckDoc;
        const dataUrl = a.dataUrl;
        const width = a.width;
        const height = a.height;
        if (
          typeof dataUrl === 'string' && dataUrl.startsWith(DATA_URL_PREFIX) &&
          typeof width === 'number' && width >= 1 &&
          typeof height === 'number' && height >= 1
        ) {
          pending.resolve({ ok: true, kind: 'screenshot', dataUrl, width, height, ...(typeof a.stale === 'string' ? { stale: a.stale } : {}) });
        } else {
          pending.resolve({
            ok: false,
            kind: 'screenshot',
            code: 'relay_failed',
            cause: 'ack carried ok without a valid dataUrl/dimensions',
          });
        }
        return true;
      }
      const a = ack as DiagnosticsAckDoc;
      if (a.diagnostics !== undefined && typeof a.diagnostics === 'object' && a.diagnostics !== null && !Array.isArray(a.diagnostics)) {
        pending.resolve({ ok: true, kind: 'diagnostics', diagnostics: a.diagnostics });
        return true;
      }
      pending.resolve({
        ok: false,
        kind: 'diagnostics',
        code: 'relay_failed',
        cause: 'ack carried ok without a diagnostics object',
      });
      return true;
    }
    const cause =
      ack.error !== undefined && typeof ack.error === 'object' && ack.error !== null
        ? typeof (ack.error as { code?: unknown }).code === 'string'
          ? ((ack.error as { code: string }).code)
          : undefined
        : undefined;
    const message = ack.error !== undefined && typeof ack.error === 'object' && ack.error !== null ? (ack.error as { message?: unknown }).message : undefined;
    pending.resolve({ ok: false, kind, code: 'relay_failed', cause, ...(typeof message === 'string' && message.length > 0 ? { reason: message } : {}) });
    return true;
  }

  /** The play owning a pending input relay (by requestId). */
  findRelayByInput(requestId: string): PlayRecord | undefined {
    for (const rec of this.plays.values()) {
      if (rec.inputRelay?.requestId === requestId) return rec;
    }
    return undefined;
  }

  /** The play owning a pending game relay (by relayId). */
  findGameRelay(relayId: string): PlayRecord | undefined {
    for (const rec of this.plays.values()) {
      if (rec.gameRelay !== undefined && rec.gameRelayId === relayId) return rec;
    }
    return undefined;
  }

  /**
   * Relay one control or observation request to the owner editor and await
   * the preview's exact ack (never a fabricated value). At most one game relay
   * is pending per play; the caller's bounded `timeoutMs` drives the deadline.
   */
  relayGame(
    playSessionId: string,
    kind: 'control' | 'observe',
    relayId: string,
    payload: string,
    timeoutMs: number,
  ): Promise<GameRelayOutcome> {
    const rec = this.plays.get(playSessionId);
    if (rec === undefined || (rec.state !== 'active' && rec.state !== 'presented')) {
      return Promise.resolve({ ok: false, kind, code: 'session_unavailable', cause: 'play not active' });
    }
    if (rec.gameRelay !== undefined) {
      return Promise.resolve({ ok: false, kind, code: 'input_relay_conflict', cause: 'a game relay is already pending' });
    }
    this.touch(rec);
    rec.gameRelayId = relayId;
    return new Promise((resolve) => {
      const entry: PendingGameRelay = { kind, resolve: () => undefined };
      entry.resolve = (r: GameRelayOutcome) => {
        clearTimeout(entry.timer);
        if (rec.gameRelay === entry) rec.gameRelay = undefined;
        resolve(r);
      };
      entry.timer = setTimeout(() => entry.resolve({ ok: false, kind, code: 'game_relay_timeout' }), timeoutMs);
      rec.gameRelay = entry;
      if (!this.hooks.sendToOwner(rec.ownerSessionId, payload)) {
        entry.resolve({ ok: false, kind, code: 'session_unavailable', cause: 'owner unreachable' });
      }
    });
  }

  /**
   * Resolve a pending game relay from the owner editor's relayed ack
   * (`game.control.ack`/`game.observe.ack`). Returns false for an unknown/stale
   * relayId (the ack is dropped and the caller counts it).
   */
  resolveGameRelay(
    playSessionId: string,
    relayId: string,
    ack: GameControlAckDoc | GameObserveAckDoc,
    validate: (result: unknown) => boolean,
  ): boolean {
    const rec = this.plays.get(playSessionId);
    if (rec === undefined) return false;
    const pending = rec.gameRelay;
    if (pending === undefined || rec.gameRelayId !== relayId) return false;
    if (ack.ok === true && validate(ack.result)) {
      const result = ack.result as { runId?: unknown };
      if (typeof result.runId === 'string') this.advanceRunId(rec, result.runId);
      pending.resolve({ ok: true, kind: pending.kind, result: ack.result });
      return true;
    }
    // A malformed/!ok ack never becomes a success: the preview's own code is
    // mapped through when it is in the closed `GameRelayCode` set, else `game_relay_rejected`.
    const code = ack.ok === true ? 'game_relay_rejected' : mapGameRelayCause(ack.error?.code);
    pending.resolve({
      ok: false,
      kind: pending.kind,
      code,
      ...(ack.ok === true
        ? { cause: 'the relayed result failed the control result shape check' }
        : { cause: ack.error?.code ?? 'preview reported failure' }),
      ...(code === 'game_run_stale' ? { runId: rec.gameRunId } : {}),
    });
    return true;
  }

  /**
   * Advance the last-known run identity only forward (a strictly greater
   * `replayEpoch`), so a stale publication can never un-advance it.
   */
  private advanceRunId(rec: PlayRecord, runId: string): void {
    const epochOf = (id: string): number => {
      const i = id.lastIndexOf('#');
      if (i < 0) return -1;
      const n = Number(id.slice(i + 1));
      return Number.isInteger(n) && n >= 0 ? n : -1;
    };
    if (epochOf(runId) > epochOf(rec.gameRunId)) rec.gameRunId = runId;
  }

  /**
   * Relay a bounded input-exercise sequence to the owner editor. At
   * most one relay is active per play; a second one is `input_relay_conflict`.
   */
  relayInput(playSessionId: string, requestId: string, payload: string, extraMs = 0): Promise<InputRelayOutcome> {
    const rec = this.plays.get(playSessionId);
    if (rec === undefined || (rec.state !== 'active' && rec.state !== 'presented')) {
      return Promise.resolve({ ok: false, code: 'relay_failed', cause: 'play not active' });
    }
    if (rec.inputRelay !== undefined) {
      return Promise.resolve({ ok: false, code: 'input_relay_conflict', cause: 'a relay is already active' });
    }
    this.touch(rec);
    return new Promise((resolve) => {
      const entry: PendingInputRelay = { requestId, resolve: () => undefined };
      entry.resolve = (r: InputRelayOutcome) => {
        clearTimeout(entry.timer);
        if (rec.inputRelay === entry) rec.inputRelay = undefined;
        resolve(r);
      };
      entry.timer = setTimeout(() => {
        entry.resolve({ ok: false, code: 'input_relay_timeout' });
      }, this.hooks.inputRelayTimeoutMs() + Math.max(0, extraMs));
      rec.inputRelay = entry;
      if (!this.hooks.sendToOwner(rec.ownerSessionId, payload)) {
        entry.resolve({ ok: false, code: 'relay_failed', cause: 'owner unreachable' });
      }
    });
  }

  /** Resolve the pending input relay from an `input.result` ack. */
  resolveInputRelay(
    playSessionId: string,
    requestId: string,
    result: { ok: boolean; appliedFromStep?: number; appliedToStep?: number; error?: { code: string; message?: string } },
  ): boolean {
    const rec = this.plays.get(playSessionId);
    if (rec === undefined) return false;
    const pending = rec.inputRelay;
    if (pending === undefined || pending.requestId !== requestId) return false;
    if (result.ok && typeof result.appliedFromStep === 'number' && typeof result.appliedToStep === 'number') {
      pending.resolve({ ok: true, appliedFromStep: result.appliedFromStep, appliedToStep: result.appliedToStep });
    } else {
      pending.resolve({ ok: false, code: 'relay_failed', cause: result.error?.code ?? 'preview reported failure' });
    }
    return true;
  }

  private liveOf(ownerSessionId: string): PlayRecord[] {
    return [...this.plays.values()].filter((r) => r.ownerSessionId === ownerSessionId && (r.state === 'active' || r.state === 'presented'));
  }

  /**
   * The page that ran the session's play is gone: terminate it via
   * `session_lost` (direct and unconfirmed — no relay path).
   */
  onOwnerDisconnected(ownerSessionId: string, detail?: string): void {
    for (const rec of this.liveOf(ownerSessionId)) {
      this.hooks.logPlay(rec.ownerSessionId, rec.playSessionId, 'session_lost');
      this.stop(rec, 'session_lost', detail);
    }
  }

  /**
   * The page's connection broke: its game runs on there, so the play and its files wait for the page to come back, as
   * long as an unused play lasts.
   */
  onOwnerAway(ownerSessionId: string): void {
    for (const rec of this.liveOf(ownerSessionId)) {
      rec.away = true;
      this.touch(rec);
      // Whether the preview is late cannot be heard before the page is back.
      clearTimeout(rec.presentTimer);
      this.hooks.logPlay(rec.ownerSessionId, rec.playSessionId, 'owner_away');
    }
  }

  /** The page is connected (again): a play that waited for it goes on. */
  onOwnerConnected(ownerSessionId: string): void {
    for (const rec of this.liveOf(ownerSessionId)) {
      if (!rec.away) continue;
      rec.away = false;
      if (rec.state === 'active') this.timePresent(rec);
      this.touch(rec);
      this.hooks.logPlay(rec.ownerSessionId, rec.playSessionId, 'owner_back');
    }
  }

  /**
   * A page signs in for the project and runs `playSessionId` (undefined: no play). A live play that is not that one
   * has lost its page (loaded anew, or another browser's), unless its `play.started` still waits to be delivered
   * (`held`).
   */
  onOwnerRuns(projectId: string, ownerSessionId: string, playSessionId: string | undefined, held: string | undefined): void {
    const rec = this.activeFor(projectId);
    if (rec === undefined || (rec.ownerSessionId === ownerSessionId && (rec.playSessionId === playSessionId || rec.playSessionId === held))) return;
    this.onOwnerDisconnected(rec.ownerSessionId);
  }

  /** The person's editor is there and shows the session's play: its TTL is pushed on well before it ends (and its files' with it). */
  keepFor(ownerSessionId: string): void {
    for (const rec of this.liveOf(ownerSessionId)) if (rec.expiresAt - this.hooks.nowMs() < this.hooks.ttlMs() / 2) this.touch(rec);
  }

  /** The project no longer has this play as its active/presented one. */
  releaseProjectOwnership(rec: PlayRecord): void {
    if (this.byProject.get(rec.projectId) === rec.playSessionId) {
      this.byProject.delete(rec.projectId);
    }
  }

  /** Drop all timers (backend shutdown). */
  dispose(): void {
    this.disposed = true;
    for (const rec of this.plays.values()) {
      if (rec.presentTimer !== undefined) clearTimeout(rec.presentTimer);
      if (rec.ttlTimer !== undefined) clearTimeout(rec.ttlTimer);
      if (rec.stopAckTimer !== undefined) clearTimeout(rec.stopAckTimer);
      for (const p of rec.relays.values()) clearTimeout(p.timer);
      rec.relays.clear();
      if (rec.inputRelay !== undefined) clearTimeout(rec.inputRelay.timer);
      rec.inputRelay = undefined;
      if (rec.gameRelay !== undefined) clearTimeout(rec.gameRelay.timer);
      rec.gameRelay = undefined;
    }
  }

  private presentTimeoutFired(rec: PlayRecord): void {
    rec.presentTimer = undefined;
    if (rec.state !== 'active') return;
    this.hooks.logPlay(rec.ownerSessionId, rec.playSessionId, 'preview_timeout');
    const p = rec.progress;
    this.stop(rec, 'preview_timeout', p === undefined ? 'no load progress from the preview since the start' : `${p.count} load progress report${p.count === 1 ? '' : 's'}, the last ${Math.round((this.hooks.nowMs() - p.lastAt) / 1000)} s before`);
  }

  private ttlFired(rec: PlayRecord): void {
    rec.ttlTimer = undefined;
    if (rec.state === 'stopping' || rec.state === 'stopped') return;
    this.hooks.logPlay(rec.ownerSessionId, rec.playSessionId, 'expired');
    this.stop(rec, 'expired', rec.away ? `the editor page that ran it lost its connection and was not back within ${Math.round(this.hooks.ttlMs() / 60_000)} min` : undefined);
  }

  private finishStop(rec: PlayRecord, unconfirmed: boolean): void {
    if (rec.state === 'stopped') return;
    if (rec.stopAckTimer !== undefined) {
      clearTimeout(rec.stopAckTimer);
      rec.stopAckTimer = undefined;
    }
    rec.state = 'stopped';
    rec.stopUnconfirmed = unconfirmed;
    // Fail any pending relays: the play is ending (the cause says why).
    const cause = this.describeEnd(rec)?.message ?? 'play stopped';
    for (const p of rec.relays.values()) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, kind: p.kind, code: 'relay_failed', cause });
    }
    rec.relays.clear();
    if (rec.inputRelay !== undefined) {
      rec.inputRelay.resolve({ ok: false, code: 'relay_failed', cause });
      rec.inputRelay = undefined;
    }
    if (rec.gameRelay !== undefined) {
      rec.gameRelay.resolve({ ok: false, kind: rec.gameRelay.kind, code: 'session_unavailable', cause });
      rec.gameRelay = undefined;
    }
    const obj: Record<string, unknown> = {
      type: 'play.stopped',
      playSessionId: rec.playSessionId,
      reason: rec.reason,
    };
    if (unconfirmed) obj.stopUnconfirmed = true;
    this.hooks.sendToOwner(rec.ownerSessionId, JSON.stringify(obj));
    this.hooks.logPlay(rec.ownerSessionId, rec.playSessionId, rec.reason);
    this.hooks.onEnded?.(rec);
    this.hooks.onTerminal?.(rec.playSessionId);
    this.releaseProjectOwnership(rec);
    // An ended play keeps its end record, not its scene; the oldest ended records go.
    rec.snapshot = null;
    rec.snapshotBytes = undefined;
    delete rec.sourceMaps;
    this.ended.push(rec.playSessionId);
    this.pruneEnded();
  }
}