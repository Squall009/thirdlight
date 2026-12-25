import { type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { makeDiagnosticsRequest, makeInputRelayRequest, makePlayStarted, playSnapshotPath, makeScreenshotRequest, parseAdminNoArgsBody, parseDiagnosticsRequest, parseInputRelayRequest, relayTypedField, parsePlayStartRequest, parseScreenshotRequest, parseStrictJsonBytes, SCREENSHOT_DATA_URL_MAX, sessionError, statusFor, WS_OUT_FRAME_MAX, makeGameControlRequest, makeGameObserveRequest, parseGameControlRequest, parseGameObserveRequest, relayAnswerWithinMs, GAME_CONTROL_BODY_MAX_BYTES, GAME_OBSERVE_BODY_MAX_BYTES, type RuntimeSnapshotDoc, type SessionError } from '@thirdlight/protocol';
import { type CommandError, type QueryResult, type WorkspaceService } from '@thirdlight/workspace';
import type { MissingPlayFile, NetEndpoint } from '@thirdlight/project-model';
import { netPlayerEndpointIds } from '@thirdlight/project-model/net-endpoints';
import { type BackendConfig } from './config';
import { createBehaviorCompilerPort } from './content';
import { PlayContentStore, sha256HexBytes, type PlayServed } from './play-content';
import { buildPlayContentM3 } from './play-m3';
import { contentWithoutRetired, referencedVoxelWorlds, sceneWithoutRetired, type ClosureTextureSlots } from '@thirdlight/exporter';
import { SessionRegistry, type SessionRecord } from './sessions';
import { PlayManager, type PlayRecord, type RelayOutcome, type InputRelayOutcome, type GameRelayOutcome, type GameRelayCode } from './play';
import type { PlaysLostToRestart } from './play-restart';
import type { HeadlessEditors } from './headless';
import { resolvePlayStart } from './play-start';
import type { NetSourceHost } from './net-sources';
import { startProgressRegistry } from './play-start-progress';
import { withSourceLocations } from './source-locations';
import type { PlayBuildCache } from './play-build';
import type { AssetFileCheckReport } from './asset-files';

// ---- ID / token allocation (hex, CSPRNG) ----------------------

import type { Problem } from './backend';
import { MAX_DIAGNOSTICS, hex, newPlaySessionId, newRelayId, utf8Len, type OriginDoc } from './util';

export interface PlayRoutesContext {
  readonly config: BackendConfig;
  readonly nowMs: () => number;
  /** The plays the backend's last run held live when it ended. */
  readonly lostPlays: PlaysLostToRestart;
  readonly logStartup: (message: string) => void;
  readonly behaviorCompiler: ReturnType<typeof createBehaviorCompilerPort>;
  readonly service: WorkspaceService;
  readonly sessions: SessionRegistry;
  readonly playContent: PlayContentStore;
  readonly plays: PlayManager;
  readonly relayTimeoutMs: () => number;
  readonly sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  readonly sendError: (res: ServerResponse, error: SessionError, statusOverride?: number) => void;
  readonly bearerToken: (req: IncomingMessage) => string | null;
  readonly tokenScope: (token: string | null, req?: IncomingMessage) => string | null;
  readonly badOriginError: (found: string) => SessionError;
  readonly requireAuth: (req: IncomingMessage, projectId: string, adminOnly: boolean) => SessionError | null;
  readonly readBody: (req: IncomingMessage) => Promise<{ ok: true; bytes: Uint8Array; } | { ok: false; error: SessionError; }>;
  readonly fullState: (projectId: string) => { ok: true; revision: number; manifest: Record<string, unknown>; scene: Record<string, unknown>; history: Record<string, unknown>; workspace: Record<string, unknown>; content?: Record<string, unknown>; } | { ok: false; error: SessionError; status: number; };
  readonly workspaceError: (e: CommandError) => SessionError;
  readonly connectedOwner: (rec: PlayRecord) => SessionRecord | undefined;
  readonly unavailableError: (playSessionId: string | undefined, hint: string) => SessionError;
  readonly recordProblem: (projectId: string, source: Problem["source"], code: string, message: string) => void;
  /** Opens a headless editor when no browser is connected. */
  readonly headless: HeadlessEditors;
  /** The prebuilt play scripts (the bundle served as `game.js`). */
  readonly playBuild: PlayBuildCache;
  /** Make the import cache whole before a build reads what the catalog records. */
  readonly ensureImported?: (projectId: string) => Promise<{ ok: true; report: AssetFileCheckReport } | { ok: false; code: string; message: string }>;
  /** The texture arrays of per-layer texture slots (assembled once, cached). */
  readonly textureSlots?: ClosureTextureSlots;
  /** The test servers of plays whose start names endpoint sources. */
  readonly netSources: NetSourceHost;
  /**
   * Waits until each layered world's compile has written the ring round its focus (with its media tail), calling
   * `regions` first with the regions still compiling; the rest goes on compiling while the game plays.
   */
  readonly layerStart?: (projectId: string, worlds: readonly string[], regions: (n: number) => void) => Promise<void>;
}

/** How long a project must be left alone after a file check before its next Play is built ahead. */
export const PLAY_BUILD_AHEAD_IDLE_MS = 1_000;

/**
 * A play's network endpoints: each one's Play address (its Play address, else its address; a player-chosen endpoint
 * only when it has a default), the player-chosen ids, and every declared id (a test server may stand in for any).
 */
function playNetOf(endpoints: readonly NetEndpoint[]): { netAddresses: Record<string, string>; netPlayer: string[]; netDeclared: string[] } {
  const netAddresses: Record<string, string> = {};
  for (const e of endpoints) {
    const address = e.playUrl ?? e.url;
    if (address !== undefined) netAddresses[e.id] = address;
  }
  return { netAddresses, netPlayer: netPlayerEndpointIds(endpoints), netDeclared: endpoints.map((e) => e.id) };
}

/** Each play's snapshot as JSON bytes, serialized once (the snapshot is frozen with the play; released when it ends). */
function snapshotBytesOf(rec: PlayRecord): Uint8Array {
  if (rec.snapshotBytes === undefined) rec.snapshotBytes = new TextEncoder().encode(JSON.stringify(rec.snapshot));
  return rec.snapshotBytes;
}

/** A UTC second stamp in the project model's timestamp format. */
const utcSecond = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * The project's live (active or presented) play with this id, or null after
 * sending `play_not_found`. For a play that ended, the error says why and
 * when (`ended: {reason, presented, at, detail?}`), not only that there is
 * no such play; one the backend's last run held live is `play_ended` with
 * reason `backend_restart`.
 */
export function findLivePlay(d: Pick<PlayRoutesContext, 'plays' | 'lostPlays' | 'sendError'>, res: ServerResponse, projectId: string, playSessionId: string): PlayRecord | null {
  const rec = d.plays.get(playSessionId);
  if (rec !== undefined && rec.projectId === projectId && (rec.state === 'active' || rec.state === 'presented')) return rec;
  const ended = rec !== undefined && rec.projectId === projectId ? d.plays.describeEnd(rec) : null;
  const lost = ended === null ? d.lostPlays.lost(projectId, playSessionId) : null;
  if (ended !== null) d.sendError(res, sessionError('play_not_found', 'not_found', ended.message, { playSessionId, ended: ended.end }), 404);
  else if (lost !== null) d.sendError(res, sessionError('play_ended', 'not_found', `the play ended ${lost.presented ? '' : 'before it was presented '}when the backend's last run ended (it restarted at ${lost.at}): start a new play`, { playSessionId, ended: lost }), 404);
  else d.sendError(res, sessionError('play_not_found', 'not_found', 'no active play session with this id', { playSessionId }), 404);
  return null;
}

/**
 * The play.started message. A snapshot that does not fit one WebSocket frame (1 MiB, WS_OUT_FRAME_MAX) goes by
 * reference: the editor fetches it from the play's snapshot route over HTTP. Nothing is held on the frame bound. A
 * snapshot over the bound on its own is not serialized into a message first.
 */
function playStartedPayload(rec: PlayRecord, startedBy: OriginDoc | null, snapshot: RuntimeSnapshotDoc, playContent: { contentId: string; buildId: string; path: string }, logStartup: (message: string) => void): string {
  const { playSessionId, projectId } = rec;
  const inline = snapshotBytesOf(rec).length <= WS_OUT_FRAME_MAX;
  const payload = inline ? makePlayStarted({ playSessionId, startedBy, snapshot, playContent }) : '';
  if (inline && utf8Len(payload) <= WS_OUT_FRAME_MAX) return payload;
  const bytes = snapshotBytesOf(rec).length;
  logStartup(`play.started: the ${bytes}-byte snapshot goes by reference (over the 1 MiB frame bound)`);
  return makePlayStarted({ playSessionId, startedBy, snapshot: { ref: { path: playSnapshotPath(projectId, playSessionId), bytes } }, playContent });
}

/** Play's wait for its layered worlds: the regions still compiling named first, then each world's start ring compiled. */
export async function layerStartRing(
  layers: { pending(projectId: string, world: string): Promise<{ regions: number } | null>; startRingReady(projectId: string, world: string): Promise<unknown> },
  projectId: string,
  worlds: readonly string[],
  regions: (n: number) => void,
): Promise<void> {
  let n = 0;
  for (const world of worlds) n += (await layers.pending(projectId, world))?.regions ?? 0;
  if (n === 0) return;
  regions(n);
  for (const world of worlds) await layers.startRingReady(projectId, world);
}

export function makePlayRoutes(ctx: PlayRoutesContext) {
  const { config, nowMs, logStartup, lostPlays, behaviorCompiler, service, sessions, playContent, plays, relayTimeoutMs, sendJson, sendError, bearerToken, tokenScope, badOriginError, requireAuth, readBody, fullState, workspaceError, connectedOwner, unavailableError, recordProblem, headless, playBuild, ensureImported, textureSlots, netSources, layerStart } = ctx;

  const livePlay = (res: ServerResponse, projectId: string, playSessionId: string): PlayRecord | null => findLivePlay({ plays, lostPlays, sendError }, res, projectId, playSessionId);

  /**
   * The prebuilt play bundle bytes served as `game.js`, and their digest.
   * From the play build (read and hashed once while the file
   * is unchanged — a rebuild of `dist/` is read again on the next Play).
   */
  const readGameBundle = (): { bytes: Uint8Array; digest: string } | null => playBuild.current()?.files.get('game.js') ?? null;

  /**
   * The Play build of the current revision, made ahead of the Play once a
   * file check has looked at every file (the editor asks for one when it
   * opens a project and when its window gets focus back). What the build
   * derives is remembered per capture, so the Play that follows derives
   * nothing again for unchanged content (and one after later edits only
   * what they touched); the build gives the event loop back between its
   * stages. It starts once the project has been left alone for
   * `PLAY_BUILD_AHEAD_IDLE_MS` (not while someone is editing: a stage can
   * hold a command for a few hundred ms at full size), waiting again for as
   * long as edits keep coming. A Play asked for meanwhile waits for it.
   */
  const warming = new Map<string, Promise<void>>();
  /** The revision each content object was last built ahead at (a project opened again has new ones). */
  const warmed = new WeakMap<object, number>();
  /** Projects with a Play start under way (a build ahead would only hold it up). */
  const starting = new Map<string, number>();
  const progress = startProgressRegistry({ requireAuth, sendError, sendJson });
  /** Projects whose build ahead waits for them to be left alone. */
  const waitingToWarm = new Set<string>();
  const warmPlay = (projectId: string): void => {
    if (waitingToWarm.has(projectId) || warming.has(projectId) || starting.has(projectId) || plays.activeFor(projectId) !== undefined) return;
    const before = service.readCapturedV3(projectId);
    if (!before.ok) return;
    waitingToWarm.add(projectId);
    let revision = before.read.revision;
    const later = (): void => void setTimeout(idle, PLAY_BUILD_AHEAD_IDLE_MS).unref();
    const idle = (): void => {
      if (warming.has(projectId) || starting.has(projectId) || plays.activeFor(projectId) !== undefined) {
        waitingToWarm.delete(projectId);
        return;
      }
      const captured = service.readCapturedV3(projectId);
      if (!captured.ok || captured.read.scenes === undefined) {
        waitingToWarm.delete(projectId);
        return;
      }
      // Edited meanwhile: wait until the edits stop.
      if (captured.read.revision !== revision) {
        revision = captured.read.revision;
        later();
        return;
      }
      waitingToWarm.delete(projectId);
      if (warmed.get(captured.read.content as object) === captured.read.revision) return;
      const bundle = readGameBundle();
      if (bundle === null) return;
      const run = buildPlayContentM3({
        service,
        compiler: behaviorCompiler,
        ...(textureSlots !== undefined ? { textureSlots } : {}),
        projectId,
        revision: captured.read.revision,
        capturedAt: utcSecond(nowMs()),
        scene: captured.read.scene as { schemaVersion: number; sceneId: string; revision: number; entities: ReadonlyArray<Record<string, unknown>> },
        content: captured.read.content as Record<string, unknown>,
        gameBundle: bundle.bytes,
        gameBundleDigest: bundle.digest,
        scenes: captured.read.scenes,
        startScenes: captured.read.startScenes ?? [],
        background: true,
      })
        .then((built) => {
          if (built.ok) warmed.set(captured.read.content as object, captured.read.revision);
        })
        .catch(() => undefined)
        .finally(() => warming.delete(projectId));
      warming.set(projectId, run);
    };
    later();
  };

  /**
   * `GET /api/v1/projects/:projectId/play/:playSessionId/snapshot`
   * — the running play's frozen runtime snapshot (owner token), for a
   * `play.started` that carries a `snapshotRef` because the snapshot does not
   * fit one WebSocket frame. The editor hands it to the preview through the
   * checked bridge exactly like an inline snapshot.
   */
  const playSnapshotRoute = (req: IncomingMessage, res: ServerResponse, projectId: string, playSessionId: string): void => {
    const authError = requireAuth(req, projectId, false);
    if (authError !== null) {
      sendError(res, authError);
      return;
    }
    const rec = livePlay(res, projectId, playSessionId);
    if (rec === null) return;
    const bytes = snapshotBytesOf(rec);
    res.statusCode = 200;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('content-length', String(bytes.length));
    res.setHeader('cache-control', 'no-store');
    res.end(bytes);
  };

  const playStartRoute = async (req: IncomingMessage, res: ServerResponse, projectId: string): Promise<void> => {
    starting.set(projectId, (starting.get(projectId) ?? 0) + 1);
    // Where the backend's part of the start goes (ms per stage; the closure's are `closure.*`), read meanwhile by `…/play/progress`.
    const under = progress.begin(projectId, performance.now());
    try {
      await playStart(req, res, projectId, under);
    } finally {
      progress.end(projectId, under);
      const n = (starting.get(projectId) ?? 1) - 1;
      void (n > 0 ? starting.set(projectId, n) : starting.delete(projectId));
    }
  };

  const playStart = async (req: IncomingMessage, res: ServerResponse, projectId: string, under: ReturnType<typeof progress.begin>): Promise<void> => {
    const authError = requireAuth(req, projectId, false);
    if (authError !== null) {
      sendError(res, authError);
      return;
    }
    const scope = tokenScope(bearerToken(req), req);
    const { startedAt: tStart, done: buildTimings, closure: closureTimings } = under;
    let tMark = tStart;
    const mark = (stage: string): void => {
      const t = performance.now();
      buildTimings[stage] = Math.round(t - tMark);
      tMark = t;
    };
    const body = await readBody(req);
    if (!body.ok) {
      sendError(res, body.error);
      return;
    }
    const strict = parseStrictJsonBytes(body.bytes.length === 0 ? new TextEncoder().encode('{}') : body.bytes);
    if (!strict.ok) {
      sendError(res, strict.error);
      return;
    }
    const parsedReq = parsePlayStartRequest(strict.value);
    if (!parsedReq.ok) {
      sendError(res, parsedReq.error);
      return;
    }
    // Preconditions, in order.
    const probe = service.query({ op: 'queryProject', projectId }) as QueryResult;
    if (!probe.ok) {
      sendError(res, workspaceError(probe.error), statusFor(probe.error.cls));
      return;
    }
    // No browser connected → the backend opens its own headless editor.
    if (sessions.sessionForProject(projectId)?.connected !== true && parsedReq.request.sessionId === undefined) {
      const opened = await headless.ensure(projectId);
      if (!opened.ok) logStartup(`headless: ${opened.reason}`);
    }
    mark('session');
    const session = sessions.sessionForProject(projectId);
    if (session === undefined) {
      sendError(res, unavailableError(undefined, 'connect the editor browser: no registered authoring session for this project (and no headless editor could start)'), 503);
      return;
    }
    if (parsedReq.request.sessionId !== undefined && parsedReq.request.sessionId !== session.sessionId) {
      sendError(res, sessionError('session_not_found', 'not_found', 'that browser session is not the active session for this project', { activeSessionId: session.sessionId }), 404);
      return;
    }
    const active = plays.activeFor(projectId);
    if (active !== undefined) {
      sendError(res, sessionError('play_already_active', 'conflict', 'a play session is already active for this project', { activePlaySessionId: active.playSessionId }), 409);
      return;
    }
    // What the import cache should hold (a converted model, a KTX2 encode) is made again if it went missing.
    mark('request');
    // What it imported again (old and new digests) goes back in the start result's `check`, as the file check's own report.
    const checked = await ensureImported?.(projectId);
    const check = checked?.ok === true ? checked.report : undefined;
    mark('check');
    // A build made ahead of this Play (after a file check) finishes first: this one then reuses what it derived.
    await warming.get(projectId);
    mark('warm');
    // Build the runtime snapshot at the CURRENT revision (the play's
    // revision is frozen from here).
    const state = fullState(projectId);
    if (!state.ok) {
      sendError(res, state.error, state.status);
      return;
    }
    const snapshotId = `${projectId}@r${state.revision}`;
    // The SCENE document's `schemaVersion` (1/2/3).
    // The full-state projection carries it.
    const sceneSchemaVersion =
      typeof state.scene.schemaVersion === 'number'
        ? state.scene.schemaVersion
        : state.content !== undefined
          ? 2
          : 1;
    const snapshot: RuntimeSnapshotDoc = {
      snapshotId,
      projectId,
      revision: state.revision,
      scene: {
        schemaVersion: sceneSchemaVersion,
        sceneId: state.scene.sceneId as string,
        revision: state.revision,
        entities: state.scene.entities as ReadonlyArray<Record<string, unknown>>,
      },
    };
    const playSessionId = newPlaySessionId();
    const now = nowMs();
    // Build the immutable runtime-content manifest + artifact set
    // BEFORE the play record exists (a failed build writes nothing and leaves
    // the previous artifact/locator untouched). Each branch
    // reads its own prebuilt play bundle (`preview.js` / `preview-m3.js`).
    // Play builds the SHARED closure from the captured v3 content (the
    // single acknowledged envelope read — readCapturedV3).
    // Only current (v3) projects play; older schema versions are refused.
    if (sceneSchemaVersion !== 3 && sceneSchemaVersion !== 4) {
      sendError(
        res,
        sessionError('play_build_unavailable', 'validation', `this project uses scene schema v${sceneSchemaVersion}; only v3 projects can play`, { reason: 'version_unsupported' }),
        409,
      );
      return;
    }
    let builtCore: { buildId: string; contentDigest: string; manifestBytes: Uint8Array; artifacts: readonly PlayServed[]; needsBasis: boolean; voxelWorlds: readonly string[]; netAddresses: Readonly<Record<string, string>>; netPlayer: readonly string[]; netDeclared: readonly string[] };
    // The compiled outputs' source maps (kept on the play record, never served).
    let playSourceMaps: ReadonlyMap<string, { behaviorId?: string; libraryId?: string; sourceMap: string }> | undefined;
    let startNotes: string[] = [];
    // The missing files this Play stands placeholders in for (a scene loaded later shows them).
    let placeholders: readonly MissingPlayFile[] = [];
    {
      mark('state');
      const captured = service.readCapturedV3(projectId);
      mark('capture');
      if (!captured.ok) {
        sendError(res, workspaceError(captured.error), statusFor(captured.error.cls));
        return;
      }
      // A test/debug start (scene, mode, variables, save), checked against the project.
      if (parsedReq.request.start !== undefined) {
        const resolved = resolvePlayStart(parsedReq.request.start, {
          content: captured.read.content as Record<string, unknown>,
          ...(captured.read.scenes !== undefined ? { scenes: captured.read.scenes, startScenes: captured.read.startScenes ?? [] } : {}),
          sceneId: state.scene.sceneId as string,
        });
        if (!resolved.ok) {
          sendError(res, resolved.error, statusFor(resolved.error.cls));
          return;
        }
        snapshot.start = resolved.start;
        startNotes = resolved.notes;
        for (const note of startNotes) logStartup(`play start: ${note}`);
      }
      if (captured.read.revision !== state.revision) {
        sendError(
          res,
          sessionError('play_build_unavailable', 'conflict', 'the captured revision changed before the play build', { reason: 'revision_conflict' }),
          409,
        );
        return;
      }
      // The v3 play bundle (the `preview-m3` wrapper entry — the single shared
      // createGameHost composition), served as the locator's game.js.
      const gameBundleM3 = readGameBundle();
      mark('bundle');
      if (gameBundleM3 === null) {
        sendError(
          res,
          sessionError('play_build_unavailable', 'unavailable', 'the prebuilt M3 play bundle is missing (run the workspace build)', {
            reason: 'game_bundle_missing',
          }),
          503,
        );
        return;
      }
      // A v4 project plays its start scenes (merged) and ships every scene for on-demand loading; without the formats
      // the voxel world retired (kept in the project, never built), as the build has it.
      const v4 = captured.read.scenes !== undefined;
      snapshot.scene = sceneWithoutRetired(v4 ? (captured.read.scene as RuntimeSnapshotDoc['scene']) : snapshot.scene);
      const builtM3 = await buildPlayContentM3({
        service,
        compiler: behaviorCompiler,
        ...(textureSlots !== undefined ? { textureSlots } : {}),
        projectId,
        revision: state.revision,
        capturedAt: utcSecond(now),
        scene: v4
          ? (captured.read.scene as { schemaVersion: number; sceneId: string; revision: number; entities: ReadonlyArray<Record<string, unknown>> })
          : {
              schemaVersion: 3,
              sceneId: state.scene.sceneId as string,
              revision: state.revision,
              entities: state.scene.entities as ReadonlyArray<Record<string, unknown>>,
            },
        content: captured.read.content as Record<string, unknown>,
        gameBundle: gameBundleM3.bytes,
        gameBundleDigest: gameBundleM3.digest,
        ...(v4 ? { scenes: captured.read.scenes!, startScenes: captured.read.startScenes ?? [] } : {}),
        ...(v4 && snapshot.start?.scenes !== undefined ? { drawnScenes: snapshot.start.scenes } : {}),
        timings: closureTimings,
      });
      mark('closure');
      for (const [k, v] of Object.entries(closureTimings)) buildTimings[`closure.${k}`] = v;
      if (!builtM3.ok) {
        recordProblem(projectId, 'play', builtM3.error.code, `Play build failed: ${builtM3.error.message}`);
        sendError(res, builtM3.error, statusFor(builtM3.error.cls));
        return;
      }
      // The tag registry, when the project defines tags (the
      // preview checks it against the manifest).
      const tags = (captured.read.content as { tags?: unknown[] }).tags;
      if (Array.isArray(tags) && tags.length > 0) (snapshot as { tags?: unknown }).tags = tags;
      builtCore = {
        buildId: builtM3.built.buildId,
        contentDigest: builtM3.built.contentDigest,
        manifestBytes: builtM3.built.manifestBytes,
        artifacts: builtM3.built.artifacts,
        needsBasis: builtM3.built.needsBasis,
        // Any scene may be loaded, so any world a scene names may be read; the endpoints at their Play addresses (the page's policy lists exactly these).
        voxelWorlds: referencedVoxelWorlds([snapshot.scene, ...(captured.read.scenes ?? [])]), ...playNetOf((captured.read.content as { netEndpoints?: NetEndpoint[] }).netEndpoints ?? []),
      };
      playSourceMaps = new Map(builtM3.built.sourceMaps.map((m) => [m.outputDigest, m] as const));
      placeholders = builtM3.built.placeholders;
      // The start's warnings (scene rules checked at Play, not per command): one Problems line each.
      for (const c of builtM3.built.checks) recordProblem(projectId, 'play', c.code, c.message);
      if (placeholders.length > 0) recordProblem(projectId, 'play', 'play_placeholders', `Play started with placeholders for ${placeholders.length} missing file${placeholders.length === 1 ? '' : 's'} no start scene draws: ${placeholders.slice(0, 4).map((p) => p.path ?? p.assetId).join(', ')}${placeholders.length > 4 ? ', …' : ''}`);
    }
    // A layered world's compile pending: Play reads the compiled files, so it waits for those round its start only.
    await (layerStart?.(projectId, builtCore.voxelWorlds, (n) => void (under.notes.layers = `compiling layers: ${n} region${n === 1 ? '' : 's'}`)) ?? Promise.resolve()).then(() => mark('layers'));
    // Test servers for the endpoints the start names (a recording, a mock script): Play connects to them instead.
    const sourced = await netSources.start(playSessionId, service.projectDir(projectId), parsedReq.request.start?.net ?? {}, builtCore.netDeclared);
    if (!sourced.ok) return void sendError(res, sourced.error, 400);
    builtCore = { ...builtCore, netAddresses: { ...builtCore.netAddresses, ...sourced.addresses } };
    const published = playContent.publish({
      playSessionId,
      projectId,
      revision: state.revision,
      snapshotId,
      ...builtCore,
    });
    mark('publish');
    if (!published.ok) {
      netSources.stop(playSessionId);
      sendError(res, published.error, statusFor(published.error.cls));
      return;
    }
    buildTimings['total'] = Math.round(performance.now() - tStart);
    const rec = plays.add(playSessionId, projectId, session.sessionId, snapshot, parsedReq.request.demo, builtCore.buildId, now);
    // The content is readable as long as the play runs (its answer's expiresAt is the play's).
    playContent.renew(playSessionId, rec.expiresAt);
    rec.buildTimings = buildTimings;
    if (playSourceMaps !== undefined && playSourceMaps.size > 0) rec.sourceMaps = playSourceMaps;
    session.playSessionId = playSessionId;
    // `startedBy` = who started the play. The one owner token is used by the
    // browser and by tools alike; a browser request carries an Origin
    // header, a tool/operator request does not.
    const startedBy: OriginDoc | null =
      scope === 'admin' && req.headers.origin === undefined ? { kind: 'admin', clientId: 'operator' } : { kind: 'browser', clientId: session.sessionId };
    const playContentRef = { contentId: published.contentId, buildId: builtCore.buildId, path: `/play-content/${published.contentId}/` };
    const payload = playStartedPayload(rec, startedBy, snapshot, playContentRef, logStartup);
    let delivered = false;
    if (session.connected && session.socket) {
      try {
        session.socket.send(payload);
        delivered = true;
      } catch {
        delivered = false;
      }
    }
    if (!delivered) {
      // Held for one-shot delivery on the owner's (re)attach.
      session.pendingPlayStarted = { playSessionId, payload };
    }
    sessions.record(session, 'play', playSessionId, rec.revision, now, 'started');
    sendJson(res, 200, {
      ok: true,
      playSessionId,
      playBase: `${config.previewOrigin}/`,
      snapshotId,
      revision: rec.revision,
      demo: rec.demo,
      // The resolved start (and what was ignored, e.g. a mode before the project has modes).
      ...(snapshot.start !== undefined ? { start: { ...snapshot.start, ...(startNotes.length > 0 ? { notes: startNotes } : {}) } } : {}),
      expiresAt: new Date(rec.expiresAt).toISOString(),
      ...(placeholders.length > 0 ? { placeholders } : {}),
      ...(check !== undefined ? { check } : {}),
      // The backend's part of the start (ms per stage).
      timings: buildTimings,
      playContent: {
        contentId: published.contentId,
        buildId: builtCore.buildId,
        path: `/play-content/${published.contentId}/`,
        manifestPath: 'manifest.json',
        expiresAt: new Date(published.set.expiresAtMs).toISOString(),
      },
    });
  };

  const playStopRoute = async (req: IncomingMessage, res: ServerResponse, projectId: string, playSessionId: string): Promise<void> => {
    const authError = requireAuth(req, projectId, false);
    if (authError !== null) {
      sendError(res, authError);
      return;
    }
    const body = await readBody(req);
    if (!body.ok) {
      sendError(res, body.error);
      return;
    }
    const strict = parseStrictJsonBytes(body.bytes.length === 0 ? new TextEncoder().encode('{}') : body.bytes);
    if (!strict.ok) {
      sendError(res, strict.error);
      return;
    }
    const noArgs = parseAdminNoArgsBody(strict.value);
    if (!noArgs.ok) {
      sendError(res, noArgs.error);
      return;
    }
    const rec = livePlay(res, projectId, playSessionId);
    if (rec === null) return;
    const owner = connectedOwner(rec);
    // A play that waits for its page ends here at once; the page hears of it when it connects again.
    if (owner === undefined && !rec.away) return sendError(res, unavailableError(rec.playSessionId, 'the editor browser must be connected to stop this play'), 503);
    if (owner !== undefined) sessions.record(owner, 'play', rec.playSessionId, rec.revision, nowMs(), 'stop_requested');
    plays.stop(rec, 'request');
    sendJson(res, 200, { ok: true, playSessionId });
  };

  const relayRoute = async (
    req: IncomingMessage,
    res: ServerResponse,
    projectId: string,
    playSessionId: string,
    kind: 'screenshot' | 'diagnostics',
  ): Promise<void> => {
    const authError = requireAuth(req, projectId, false);
    if (authError !== null) {
      sendError(res, authError);
      return;
    }
    const body = await readBody(req);
    if (!body.ok) {
      sendError(res, body.error);
      return;
    }
    const strict = parseStrictJsonBytes(body.bytes.length === 0 ? new TextEncoder().encode('{}') : body.bytes);
    if (!strict.ok) {
      sendError(res, strict.error);
      return;
    }
    let maxWidth: number | undefined;
    let ui: boolean | undefined;
    let sections: string[] | undefined;
    if (kind === 'screenshot') {
      const parsedReq = parseScreenshotRequest(strict.value);
      if (!parsedReq.ok) {
        sendError(res, parsedReq.error);
        return;
      }
      maxWidth = parsedReq.request.maxWidth;
      ui = parsedReq.request.ui;
    } else {
      const parsedReq = parseDiagnosticsRequest(strict.value);
      if (!parsedReq.ok) {
        sendError(res, parsedReq.error);
        return;
      }
      sections = parsedReq.request.sections;
    }
    // Preconditions, in order: exists → presented → owner WS
    // connected.
    const rec = livePlay(res, projectId, playSessionId);
    if (rec === null) return;
    if (rec.state !== 'presented') {
      sendError(res, unavailableError(rec.playSessionId, 'the preview is not ready: the play is not yet presented'), 503);
      return;
    }
    const owner = connectedOwner(rec);
    if (owner === undefined) {
      sendError(res, unavailableError(rec.playSessionId, 'the editor browser must be connected for this live action'), 503);
      return;
    }
    const relayId = newRelayId();
    const payload =
      kind === 'screenshot' ? makeScreenshotRequest(relayId, maxWidth, relayAnswerWithinMs(relayTimeoutMs()), ui) : makeDiagnosticsRequest(relayId, sections);
    const outcome: RelayOutcome = await plays.relay(rec.playSessionId, kind, relayId, payload);
    sessions.record(owner, kind, relayId, rec.revision, nowMs(), outcome.ok ? 'ok' : (outcome.ok ? undefined : outcome.code));
    if (outcome.ok && outcome.kind === 'screenshot') {
      if (outcome.dataUrl.length > SCREENSHOT_DATA_URL_MAX) {
        sendError(res, sessionError('relay_failed', 'unavailable', `screenshot dataUrl exceeds the ${SCREENSHOT_DATA_URL_MAX}-character bound`, { cause: 'dataUrl_too_large' }), 503);
        return;
      }
      sendJson(res, 200, {
        ok: true,
        playSessionId,
        snapshotId: rec.snapshotId,
        revision: rec.revision,
        width: outcome.width,
        height: outcome.height, ...(outcome.stale !== undefined ? { stale: outcome.stale } : {}),
        dataUrl: outcome.dataUrl,
      });
      return;
    }
    if (outcome.ok && outcome.kind === 'diagnostics') {
      if (utf8Len(JSON.stringify(outcome.diagnostics)) > MAX_DIAGNOSTICS) {
        sendError(res, sessionError('relay_failed', 'unavailable', 'diagnostics exceed the 16 KiB bound', { cause: 'diagnostics_too_large' }), 503);
        return;
      }
      sendJson(res, 200, {
        ok: true,
        playSessionId,
        snapshotId: rec.snapshotId,
        revision: rec.revision,
        // Script error and log locations mapped back to the project's source files.
        diagnostics: withSourceLocations(outcome.diagnostics, rec.sourceMaps),
        // The backend's part of this play's start (the preview's is diagnostics.startTimings).
        ...(rec.buildTimings !== undefined ? { buildTimings: rec.buildTimings } : {}),
      });
      return;
    }
    const code =
      outcome.code === 'screenshot_timeout' || outcome.code === 'diagnostics_timeout'
        ? outcome.code
        : 'relay_failed';
    sendError(
      res,
      // The preview's reason, when it gave one (e.g. why the capture failed).
      sessionError(code, 'unavailable', outcome.reason !== undefined ? `${kind} failed in the preview: ${outcome.reason}` : `${kind} relay ${outcome.code === 'relay_failed' ? 'failed' : 'timed out'}`, {
        relayId,
        ...(outcome.cause !== undefined ? { cause: outcome.cause } : {}),
      }),
      503,
    );
  };

  /**
   * `POST /api/v1/projects/:projectId/play/:playSessionId/input` — the bounded
   * input-exercise relay. The mode is exclusive: the frame
   * sequence is applied by the preview through the checked bridge, and the
   * result reports the applied step range plus the pinned snapshot/build
   * identity. No browser ⇒ the structured `session_unavailable` outcome.
   */
  const inputRelayRoute = async (
    req: IncomingMessage,
    res: ServerResponse,
    projectId: string,
    playSessionId: string,
  ): Promise<void> => {
    const authError = requireAuth(req, projectId, false);
    if (authError !== null) {
      sendError(res, authError);
      return;
    }
    const body = await readBody(req);
    if (!body.ok) {
      sendError(res, body.error);
      return;
    }
    // The 16 KiB body bound is checked before the strict parse.
    if (body.bytes.length > 16_384) {
      sendError(
        res,
        sessionError('input_relay_limits_exceeded', 'validation', 'the relay body exceeds the 16384-byte bound', {
          limit: 'body_bytes',
          current: body.bytes.length,
          max: 16_384,
        }),
        400,
      );
      return;
    }
    const strict = parseStrictJsonBytes(body.bytes.length === 0 ? new TextEncoder().encode('{}') : body.bytes);
    if (!strict.ok) {
      sendError(res, strict.error);
      return;
    }
    const parsedReq = parseInputRelayRequest(strict.value);
    if (!parsedReq.ok) {
      sendError(res, parsedReq.error, statusFor(parsedReq.error.cls));
      return;
    }
    const rec = livePlay(res, projectId, playSessionId);
    if (rec === null) return;
    const owner = connectedOwner(rec);
    if (owner === undefined) {
      sendError(res, unavailableError(rec.playSessionId, 'the editor browser must be connected for the input relay'), 503);
      return;
    }
    const requestId = `req-${hex(16)}`;
    const payload = makeInputRelayRequest(requestId, parsedReq.request.frames, parsedReq.request.restart === true, parsedReq.request.hold === true);
    // Run-length frames cover up to INPUT_RELAY_MAX_STEPS steps; the wait grows with the span
    // (at least 30 steps a second: a quarter of the default 120 Hz step, half of 60 Hz).
    const last = parsedReq.request.frames[parsedReq.request.frames.length - 1]!;
    const span = last.stepOffset + (last.steps ?? 1);
    const outcome: InputRelayOutcome = await plays.relayInput(rec.playSessionId, requestId, payload, Math.ceil((span * 1000) / 30));
    if (outcome.ok) {
      sessions.record(owner, 'play', requestId, rec.revision, nowMs(), 'input_relay');
      sendJson(res, 200, {
        ok: true,
        mode: 'exclusive-test',
        playSessionId,
        snapshotId: rec.snapshotId,
        buildId: rec.buildId,
        appliedFromStep: outcome.appliedFromStep,
        appliedToStep: outcome.appliedToStep,
        ...relayTypedField(parsedReq.request.frames),
        inputMode: 'test',
        clearedAt: new Date(nowMs()).toISOString(),
      });
      return;
    }
    const code = outcome.code;
    const cls = code === 'input_relay_conflict' ? 'conflict' : 'unavailable';
    const message = `input relay ${code === 'input_relay_timeout' ? 'timed out' : 'failed'}`;
    sendError(res, sessionError(code, cls, message, outcome.cause !== undefined ? { cause: outcome.cause } : {}), statusFor(cls));
  };

  /**
   * Surface a game relay failure as the closed-set session error. Unknown codes never leak through: they collapse to
   * `game_relay_rejected` (dropped and counted). No credential, capability,
   * absolute path or binary crosses.
   */
  const sendGameRelayFailure = (res: ServerResponse, code: GameRelayCode | 'bad_origin' | 'field_value' | 'play_not_found', cause?: string, runId?: string): void => {
    if (code === 'bad_origin') {
      sendError(res, badOriginError('forbidden'), 403);
      return;
    }
    const cls =
      code === 'game_run_stale' || code === 'input_relay_conflict'
        ? 'conflict'
        : code === 'play_not_found'
          ? 'not_found'
          : code === 'play_locator_expired' || code === 'game_relay_rejected' || code === 'game_relay_timeout' || code === 'session_unavailable'
            ? 'unavailable'
            : 'validation';
    const message =
      code === 'game_relay_timeout'
        ? 'the game relay timed out waiting for the preview'
        : code === 'session_unavailable'
          ? 'the editor browser must be connected and presenting for the game relay'
          : code === 'game_relay_rejected'
            ? 'the game relay was rejected (wrong source/nonce or a malformed result)'
            : `game relay failed (${code})`;
    sendError(
      res,
      sessionError(code, cls, message, {
        ...(cause !== undefined ? { cause } : {}),
        ...(runId !== undefined ? { runId } : {}),
      }),
      statusFor(cls),
    );
  };

  /** Resolve the play + its presented owner for a game relay (or send the error). */
  const resolveGameRelayPlay = (
    res: ServerResponse,
    projectId: string,
    playSessionId: string,
  ): { rec: PlayRecord; owner: SessionRecord } | null => {
    const rec = livePlay(res, projectId, playSessionId);
    if (rec === null) return null;
    if (nowMs() > rec.expiresAt) {
      sendGameRelayFailure(res, 'play_locator_expired');
      return null;
    }
    const owner = connectedOwner(rec);
    if (owner === undefined) {
      sendGameRelayFailure(res, 'session_unavailable', 'no registered browser');
      return null;
    }
    if (rec.state !== 'presented') {
      sendError(
        res,
        sessionError('session_unavailable', 'unavailable', 'the play exists but is not presented yet', {
          playSessionId,
          reason: 'not_presented',
        }),
        503,
      );
      return null;
    }
    return { rec, owner };
  };

  /**
   * `POST …/play/:playSessionId/control` — the bounded game-control relay.
   * The request is forwarded to the owner editor (which relays it to the
   * verified preview) and only the preview's exact result is returned. Without
   * a connected, presenting browser the contracted structured
   * `session_unavailable` is returned — never a fabricated success. No relay
   * request/result carries bytes, a token or a capability.
   */
  const gameControlRoute = async (req: IncomingMessage, res: ServerResponse, projectId: string, playSessionId: string): Promise<void> => {
    const authError = requireAuth(req, projectId, false);
    if (authError !== null) {
      sendError(res, authError);
      return;
    }
    const body = await readBody(req);
    if (!body.ok) {
      sendError(res, body.error);
      return;
    }
    if (body.bytes.length > GAME_CONTROL_BODY_MAX_BYTES) {
      sendError(
        res,
        sessionError('limits_exceeded', 'validation', 'the control body exceeds the 4096-byte bound', { limit: 'body_bytes', current: body.bytes.length, max: GAME_CONTROL_BODY_MAX_BYTES }),
        400,
      );
      return;
    }
    const strict = parseStrictJsonBytes(body.bytes.length === 0 ? new TextEncoder().encode('{}') : body.bytes);
    if (!strict.ok) {
      sendError(res, strict.error);
      return;
    }
    const parsedReq = parseGameControlRequest(strict.value);
    if (!parsedReq.ok) {
      sendError(res, parsedReq.error, statusFor(parsedReq.error.cls));
      return;
    }
    const found = resolveGameRelayPlay(res, projectId, playSessionId);
    if (found === null) return;
    const { rec, owner } = found;
    // A stale expectedRunId is refused with the current run identity and
    // NO command is applied (409 conflict).
    if (parsedReq.request.expectedRunId !== undefined && parsedReq.request.expectedRunId !== rec.gameRunId) {
      sendGameRelayFailure(res, 'game_run_stale', `${parsedReq.request.expectedRunId} != ${rec.gameRunId}`, rec.gameRunId);
      return;
    }
    const relayId = `relay-${hex(16)}`;
    // A replay answers once its restart is applied, or says it is pending while the relay still waits.
    const answerWithinMs = parsedReq.request.command === 'replay' ? relayAnswerWithinMs(relayTimeoutMs()) : undefined;
    const payload = makeGameControlRequest(relayId, parsedReq.request.command, parsedReq.request.expectedRunId, parsedReq.request.sceneId, parsedReq.request.name !== undefined ? { name: parsedReq.request.name, args: parsedReq.request.args ?? {} } : undefined, answerWithinMs, parsedReq.request.level);
    const outcome: GameRelayOutcome = await plays.relayGame(rec.playSessionId, 'control', relayId, payload, relayTimeoutMs());
    if (outcome.ok) {
      sessions.record(owner, 'play', relayId, rec.revision, nowMs(), 'game_control');
      sendJson(res, 200, outcome.result);
      return;
    }
    sendGameRelayFailure(res, outcome.code, outcome.cause, outcome.runId);
  };

  /**
   * `POST …/play/:playSessionId/observe` — the bounded observation relay.
   * The observation is read by the preview from the committed read-only
   * `GameView`; the backend performs no gameplay or observation math and only
   * validates the returned document's shape/bounds.
   */
  const gameObserveRoute = async (req: IncomingMessage, res: ServerResponse, projectId: string, playSessionId: string): Promise<void> => {
    const authError = requireAuth(req, projectId, false);
    if (authError !== null) {
      sendError(res, authError);
      return;
    }
    const body = await readBody(req);
    if (!body.ok) {
      sendError(res, body.error);
      return;
    }
    if (body.bytes.length > GAME_OBSERVE_BODY_MAX_BYTES) {
      sendError(
        res,
        sessionError('limits_exceeded', 'validation', 'the observe body exceeds the 4096-byte bound', { limit: 'body_bytes', current: body.bytes.length, max: GAME_OBSERVE_BODY_MAX_BYTES }),
        400,
      );
      return;
    }
    const strict = parseStrictJsonBytes(body.bytes.length === 0 ? new TextEncoder().encode('{}') : body.bytes);
    if (!strict.ok) {
      sendError(res, strict.error);
      return;
    }
    const parsedReq = parseGameObserveRequest(strict.value);
    if (!parsedReq.ok) {
      sendError(res, parsedReq.error, statusFor(parsedReq.error.cls));
      return;
    }
    const found = resolveGameRelayPlay(res, projectId, playSessionId);
    if (found === null) return;
    const { rec, owner } = found;
    const relayId = `relay-${hex(16)}`;
    const payload = makeGameObserveRequest(relayId, parsedReq.request.timeoutMs, parsedReq.request.entityId, parsedReq.request.sections, parsedReq.request.uiValues);
    const outcome: GameRelayOutcome = await plays.relayGame(rec.playSessionId, 'observe', relayId, payload, parsedReq.request.timeoutMs);
    if (outcome.ok) {
      sessions.record(owner, 'play', relayId, rec.revision, nowMs(), 'game_observe');
      sendJson(res, 200, outcome.result);
      return;
    }
    sendGameRelayFailure(res, outcome.code, outcome.cause, outcome.runId);
  };


  return { playStartRoute, playProgressRoute: progress.route, playStopRoute, playSnapshotRoute, relayRoute, inputRelayRoute, gameControlRoute, gameObserveRoute, warmPlay };
}
