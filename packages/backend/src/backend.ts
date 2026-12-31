/**
 * The backend: HTTP API, WebSocket sessions and static origins.
 *
 * One process, two listeners:
 * - the authoring origin `O_A`: the HTTP API (`/api/v1/…`), the WS channel
 *   (`/api/v1/ws`), and the editor static bundle;
 * - the preview origin `O_P`: the static preview page only — a small HTML
 *   template injecting the checked message-bridge config + the
 *   static bundle. No API endpoints, no WS, no credentials.
 *
 * All persistent changes delegate to the workspace service (the sole
 * command executor). The transport never mutates
 * files independently.
 *
 * Exported as `@thirdlight/backend/services` (the stable surface the MCP
 * adapter imports); the default subpath is the executable
 * bootstrap (the owner-deployment entry point).
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseStrictJsonBytes, sessionError, statusFor, type SessionError } from '@thirdlight/protocol';
import { openWorkspaceService, plantWorldDir, readMarker, StructureCommands, UndoTimeline, VoxelQueries, VoxelWorlds, type CommandError, type PlantFollowState, type WorkspaceService } from '@thirdlight/workspace';
import { mergeTimeouts, parseBackendConfig, type BackendConfig } from './config';
import { createAssetInspector } from './asset-inspector';
import { createBehaviorCompilerPort, type ContentRoutes } from './content';
import type { MaterialDef } from '@thirdlight/project-model';
import type { TextureSlotAssembler } from './texture-slots';
import { createContentServices } from './content-services';
import { makeFullState } from './full-state';
import { loadMeshSimplifier, type MeshSimplifier } from '@thirdlight/asset-pipeline';
import { makeMissingFilesRoute } from './missing-files';
import { createProblemLog, createProjectChecks } from './problems';
import type { VoxelSeamProblemChecker } from './voxel-seam-problems';
import { createWsChannel } from './ws-channel';
import { makeApiRouter } from './api-router';
import { makeLibraryRoutes } from './library-routes';
import { makeStudioRoutes } from './studio-routes';
import { makeSkillRefresh } from './skill-refresh';
import { makeProjectRoutes } from './project-routes';
import { threadsEnded } from './ending-threads';
import { createExternalEdits } from './external-edits';
import { makeDecalAtlasRoutes } from './decal-atlas';
import { createFarCacheJobs } from './far-cache-runner';
import { createLandscapeThreads } from './landscape-runner';
import { backupThread } from './backup-jobs';
import { createBackups } from './backups';
import { createLeftovers } from './leftovers';
import { shaderListsOf } from './shader-list-keeper';

/** A thread's script beside the bundle (null from source: its work is done in process). */
const besideBundle = (file: string): URL | null => {
  const url = new URL(file, import.meta.url);
  return url.protocol === 'file:' && existsSync(decodeURIComponent(url.pathname)) ? url : null;
};
const TYPE_CHECK_WORKER = besideBundle('./type-check-worker.mjs');
const FAR_CACHE_WORKER = besideBundle('./far-cache-worker.mjs');
const BACKUP_WORKER = besideBundle('./backup-worker.mjs');
const LANDSCAPE_WORKER = besideBundle('./landscape-worker.mjs');
/**
 * How long the backend keeps an idle keep-alive connection open (ms). At Node's default (5 s), against a fetch client
 * that keeps an idle socket 4 s, a request sent as the backend's event loop came back from a busy stretch (a long
 * import, compile or far build on the main thread) went out on a socket whose server timer had come due but not yet
 * run; the timer then closed it under the unread request, which ended in ECONNRESET. A minute above the client's hold,
 * only a busy stretch of about a minute could do that.
 */
export const BACKEND_KEEP_ALIVE_MS = 65_000;

/** An HTTP server that keeps idle connections {@link BACKEND_KEEP_ALIVE_MS}. */
function httpServer(): Server {
  const s = createServer();
  s.keepAliveTimeout = BACKEND_KEEP_ALIVE_MS;
  // Above the keep-alive time, as Node asks, so the headers timer never cuts a kept connection's next request.
  s.headersTimeout = BACKEND_KEEP_ALIVE_MS + 1_000;
  // A Connection header of our own keeps Node from sending its `Keep-Alive: timeout=` hint: a fetch client follows the
  // hint less a second, which would put its own drop just under the backend's again whatever the time is; left to its
  // default it drops an idle socket a minute before the backend does.
  s.prependListener('request', (_req, res: ServerResponse) => {
    if (res.shouldKeepAlive) res.setHeader('connection', 'keep-alive');
  });
  return s;
}
import { createAuth } from './auth';
import { badOriginError, bearerToken, parseQuery, readBody, sendError, sendJson, workspaceError } from './http';
import { PlayContentStore } from './play-content';
import { SessionRegistry, type SessionRecord } from './sessions';
import { PlayManager, type PlayRecord } from './play';
import { playsLostToRestart } from './play-restart';
import { makeSessionRoutes } from './session-routes';
import { makeVoxelRoutes } from './voxel-routes';
import { headlessEditorsOf } from './headless';
import { makePreviewRoutes } from './preview-routes';
import { createPlayBuildCache } from './play-build';
import { makeStaticRoutes } from './static-routes';
import { createStaticFolder, parseEditorBuildPath } from './static-folder';
import { makeAdminRoutes } from './admin-routes';
import type { ExportInto } from './export-into';
import { makeBehaviorSourceRoutes } from './behavior-source-routes';
import { loadManual, makeDocsRoute, manualSummary } from './docs';
import { findLivePlay, layerStartRing, makePlayRoutes } from './play-routes';
import { makePlayRecordingRoutes } from './play-recordings';
import { NetSourceHost } from './net-sources';
import { makeLightingBakeRoute } from './lighting-bake-route';
import { makeEngineInfo } from './engine';
import { makeHeightAlphaRoute } from './height-alpha';

import { MAX_DIAGNOSTICS, MAX_HTTP_BODY, SESSION_LIST_MAX, STARTUP_LOG_RING, utf8Len, type OriginDoc } from './util';
export { MAX_DIAGNOSTICS, MAX_HTTP_BODY, SESSION_LIST_MAX, STARTUP_LOG_RING };
import { stampImageDecode } from './asset-jobs';
import type { ModelBrickImports } from './model-bricks';
import { followVoxelContent } from './voxel-content-follow';
import { openHeightmap } from './heightmap-readers';
import { LAYER_BASE_MISFITS_PROBLEM, layerBaseMisfitsLine } from './spline-problems';

export interface SessionView {
  sessionId: string;
  projectId: string;
  connId: string;
  connected: boolean;
  lastActivityAt: number;
  playSessionId?: string;
  /** The editor's current selection. */
  selection: string[];
}

export interface Backend {
  readonly config: BackendConfig;
  /** Resolves once both listeners are bound; rejects on listen failure. */
  ready: Promise<Backend>;
  /** The bound ports (valid after `ready`). */
  readonly portAuthoring: number;
  readonly portPreview: number;
  close(): Promise<void>;
  /** Test observability (not part of the production surface). */
  readonly _test: {
    sessions: SessionRegistry;
    plays: PlayManager;
    startupLog: Array<{ ts: number; message: string }>;
    exportInto: ExportInto;
    service: WorkspaceService;
    contentRoutes: ContentRoutes;
    playContent: PlayContentStore;
    textureSlots: TextureSlotAssembler;
    decalPages: { readonly stats: { composed: number; cached: number; arrays: number } };
    modelBricks: ModelBrickImports;
    voxelWorlds: VoxelWorlds;
    voxelQueries: VoxelQueries;
    seams: VoxelSeamProblemChecker;
    /** The large plants' tiles made after the steps answered: resolves once none is due. */
    plantsIdle(projectId: string): Promise<PlantFollowState | null>;
    /** Where those tiles stand now. */
    plantFollowUps(projectId: string): PlantFollowState | null;
    /** Holds the next run of those tiles once it has begun (a step lands meanwhile by its own path), until released. */
    holdPlantRun(projectId: string): { readonly begun: Promise<void>; readonly release: () => void } | null;
  };
}

export type { Problem } from './problems';

export function createBackend(
  rawConfig: unknown,
): { ok: true; backend: Backend } | { ok: false; error: { message: string; missing: string[] } } {
  const parsed = parseBackendConfig(rawConfig);
  if (!parsed.ok) {
    return { ok: false, error: { message: parsed.error.message, missing: [parsed.error.path ?? ''] } };
  }
  const config = parsed.config;
  const timeouts = mergeTimeouts(config.timeouts);
  const nowMs = (): number => Date.now();

  // Startup static checks (missing bundle ⇒ structured
  // startup error, recorded in the bounded log).
  const missing: string[] = [];
  if (!existsSync(config.editorStaticDir) || !statSync(config.editorStaticDir).isDirectory()) missing.push('editorStaticDir');
  else if (!existsSync(join(config.editorStaticDir, 'index.html')) || !statSync(join(config.editorStaticDir, 'index.html')).isFile()) {
    missing.push('editorStaticDir/index.html');
  }
  if (!existsSync(config.previewStaticDir) || !statSync(config.previewStaticDir).isDirectory()) missing.push('previewStaticDir');
  const startupLog: Array<{ ts: number; message: string }> = [];
  const logStartup = (message: string): void => {
    startupLog.push({ ts: nowMs(), message });
    while (startupLog.length > STARTUP_LOG_RING) startupLog.shift();
  };
  if (missing.length > 0) {
    logStartup(`startup_invalid: static bundle check failed (${missing.join(', ')}); run the editor build (npm run build) first`);
    return { ok: false, error: { message: 'static bundle check failed — run the editor build (npm run build) first', missing } };
  }
  mkdirSync(config.dataRoot, { recursive: true });
  if (config.exportRoot !== undefined) mkdirSync(config.exportRoot, { recursive: true });

  // One compiler instance for both the injected workspace path and
  // the play build's deterministic behavior-output recompilation.
  const behaviorCompiler = createBehaviorCompilerPort(nowMs, TYPE_CHECK_WORKER);
  const assetInspector = createAssetInspector({ imagesApart: true });
  // The mesh simplifier (its WebAssembly module) is in before the backend serves: what a spline makes gets the same
  // levels of detail from the first command on.
  const meshSimplifier: { current: MeshSimplifier | null } = { current: null };
  const simplifierLoaded = loadMeshSimplifier().then(
    (s) => void (meshSimplifier.current = s),
    (e: unknown) => logStartup(`mesh simplifier unavailable (${e instanceof Error ? e.message : String(e)}): spline meshes get their finest level only`),
  );
  const service: WorkspaceService = openWorkspaceService({
    root: config.dataRoot,
    backendId: config.backendId,
    processMarker: config.processMarker,
    // The backend constructs the pure `asset-pipeline` inspector
    // and injects it into the workspace. The
    // workspace owns the staged-byte read; the transport never touches a file.
    assetInspector,
    // The backend constructs the pinned behavior-source compiler
    // (`behavior-build`) and injects it — the workspace's preparation layer
    // drives it; the compiler never reads a path or executes project source.
    behaviorCompiler,
    meshSimplifier,
    // The folder watch that lets file checks look only at changed files.
    ...(config.fileWatch !== undefined ? { fileWatch: config.fileWatch } : {}),
  });
  const sessions = new SessionRegistry();

  logStartup(
    `starting: dataRoot=${config.dataRoot} authoring=${config.authoringOrigin} preview=${config.previewOrigin}`,
  );

  // The immutable play-content artifact store.
  const playContent = new PlayContentStore({ now: nowMs, ttlMs: timeouts.playContentTtlSeconds * 1000, graceMs: timeouts.playContentGraceSeconds * 1000 });

  // The plays the last run held live when it ended: answered as lost to the restart.
  const lostPlays = playsLostToRestart(config.dataRoot, nowMs, logStartup);
  // The test servers (a recording, a mock script) plays connect their endpoints to.
  const netSources = new NetSourceHost(logStartup);
  const plays = new PlayManager({
    onLive: (rows) => lostPlays.live(rows),
    sendToOwner: (ownerSessionId, payload) => channel.sendToOwner(ownerSessionId, payload),
    logPlay: (ownerSessionId, ref, code) => {
      const s = sessions.sessionForSessionId(ownerSessionId);
      if (s) sessions.record(s, 'play', ref, undefined, nowMs(), code);
    },
    ttlMs: () => timeouts.inactivityTtlSeconds * 1000,
    relayTimeoutMs: () => timeouts.relayTimeoutSeconds * 1000,
    stopAckTimeoutMs: () => timeouts.stopAckTimeoutSeconds * 1000,
    presentTimeoutMs: () => timeouts.presentTimeoutSeconds * 1000,
    inputRelayTimeoutMs: () => 10_000,
    onTerminal: (playSessionId) => playContent.markTerminal(playSessionId),
    // Play content lasts as long as its play (a long play-test still loads scenes).
    onRenewed: (playSessionId, expiresAt) => playContent.renew(playSessionId, expiresAt),
    // A play that ended before it was presented is a project problem saying why
    // (a Stop is the user's own choice; a preview failure is recorded where it is reported).
    onEnded: (rec) => {
      netSources.stop(rec.playSessionId);
      // A play.started held for a detached owner is dropped with its play (it carries the snapshot).
      const owner = sessions.sessionForSessionId(rec.ownerSessionId);
      if (owner?.pendingPlayStarted?.playSessionId === rec.playSessionId) owner.pendingPlayStarted = null;
      if (rec.presented || rec.reason === 'request' || rec.reason === 'preview_failed') return;
      const ended = plays.describeEnd(rec);
      if (ended !== null) recordProblem(rec.projectId, 'play', `play_${rec.reason ?? 'ended'}`, `${rec.playSessionId}: ${ended.message}`);
    },
    nowMs,
  });

  /** The relay ack timeout (the game control relay shares it). */
  const relayTimeoutMs = (): number => timeouts.relayTimeoutSeconds * 1000;

  // MCP play without the owner's browser (a headless editor).
  const ownerToken = config.tokens.find((t) => t.scope === 'admin')?.token ?? '';
  const headless = headlessEditorsOf({
    config, ownerToken, log: logStartup, now: nowMs,
    connected: (projectId) => sessions.sessionForProject(projectId)?.connected === true,
    playing: (projectId) => plays.activeFor(projectId) !== undefined,
  });

  const authoringServer = httpServer();
  const previewServer = httpServer();
  let closed = false;

  const auth = createAuth(config);
  const { tokenScope, requireAuth, originRejected, trustedRequest } = auth;

  // The content side: imports, the game folder's file check, texture slots and decal pages, packs, the content transport.
  const { textureEncoder, assetWorkers, modelBricks, decalPages, heightChecks, textureSlots, textures, assetFiles, packs, fileCommands, studio, contentRoutes } = createContentServices({
    config, service, nowMs, behaviorCompiler, logStartup,
    recordProblem: (projectId, source, code, message) => recordProblem(projectId, source, code, message),
    sendToProject: (projectId, frame) => channel.sendToProject(projectId, frame),
    requireAuth,
    onApplied: (...args) => notifyMutationApplied(...args),
    // A full check is when a Play build is made ahead (the Play routes are made below).
    onChecked: (projectId) => {
      checks.missingFiles.refresh(projectId);
      warmPlay?.(projectId);
      shaderLists?.touched(projectId);
      void leftovers.afterCheck(projectId);
    },
  });
  let warmPlay: ((projectId: string) => void) | undefined;
  let shaderLists: ReturnType<typeof shaderListsOf> | undefined;
  const leftovers = createLeftovers({ service, requireAuth, log: logStartup });

  const sessionView = (s: SessionRecord): SessionView => {
    const v: SessionView = {
      sessionId: s.sessionId,
      projectId: s.projectId,
      connId: s.connId,
      connected: s.connected,
      lastActivityAt: s.lastActivityAt,
      selection: [...s.selection],
    };
    if (s.playSessionId !== null) v.playSessionId = s.playSessionId;
    return v;
  };

  const ownerSession = (rec: PlayRecord): SessionRecord | undefined => sessions.sessionForSessionId(rec.ownerSessionId);

  /**
   * The owner of the play: a connected owner session (else undefined —
   * the caller returns `session_unavailable`).
   */
  const connectedOwner = (rec: PlayRecord): SessionRecord | undefined => {
    const s = ownerSession(rec);
    if (!s || !s.connected || !s.socket) return undefined;
    return s;
  };

  /** `session_unavailable` with a hint. */
  const unavailableError = (playSessionId: string | undefined, hint: string): SessionError =>
    sessionError('session_unavailable', 'unavailable', hint, {
      ...(playSessionId !== undefined ? { playSessionId } : {}),
      hint,
    });

  // ---------- project problems log (editor Problems tab + MCP) and the checks that fill it ----------
  const problemLog = createProblemLog({ nowMs, sendToProject: (projectId, frame) => channel.sendToProject(projectId, frame) });
  const recordProblem = problemLog.record;
  // Structure objects through the commands (made below, with the voxel worlds and the undo line).
  let structureCommands: StructureCommands | undefined;
  const checks = createProjectChecks({ service, recordProblem, withdrawProblem: problemLog.withdraw, logStartup, closed: () => closed, textureEncoder, heightChecks, assetFiles, structuresDue: (projectId) => structureCommands?.outdated(projectId).length ?? 0, splinesDue: (projectId) => structureCommands?.staleSplines(projectId) ?? Promise.resolve([]) });
  const missingFilesRoute = makeMissingFilesRoute({ missingFiles: checks.missingFiles, requireAuth, sendJson, sendError });
  const heightAlphaRoute = makeHeightAlphaRoute({ problems: checks.heightProblems, requireAuth, sendJson, sendError });
  // The editor's decal atlas: the pages the build plans, composed on request (decal-atlas.ts).
  const decalAtlasRoute = makeDecalAtlasRoutes({ service, port: textureSlots, requireAuth, sendJson, sendError });
  const fullState = makeFullState({ service, checks });

  // ---------- The engine this process runs ----------
  const engineInfo = makeEngineInfo({ engineRoot: config.engineRoot, distDir: dirname(config.editorStaticDir), startedAtMs: Date.now() - process.uptime() * 1000 });
  // The manual of the build this process runs: read once now (dist/docs/ the build copied; else the checkout's docs/).
  const manual = loadManual([join(dirname(config.editorStaticDir), 'docs'), ...(config.engineRoot !== undefined ? [join(config.engineRoot, 'docs')] : [])]);
  const docsRoute = makeDocsRoute({ manual, authorized: (req) => tokenScope(bearerToken(req), req) !== null, sendJson });

  const notifyMutationApplied = (
    projectId: string,
    requestId: string,
    revision: number,
    origin: OriginDoc | null,
    change: unknown,
    sceneId?: string,
  ): void => {
    checks.changed(projectId, change);
    modelBricks.changed(projectId, change);
    // A model re-imported (by any path): the stamped objects' cells follow its new file.
    void structureCommands?.assetChanged(projectId, change).then((written) => {
      for (const v of written) voxels.applied(projectId, v, origin);
    }, (e: unknown) => logStartup(`prop overlays after a re-import: ${e instanceof Error ? e.message : String(e)}`));
    followVoxelContent(voxelWorlds, projectId, change, logStartup);
    studio.applied(projectId);
    channel.sendMutationApplied(projectId, requestId, revision, origin, change, sceneId);
    shaderLists?.touched(projectId);
  };

  // ---------- the editor's WebSocket channel ----------
  const channel = createWsChannel({ timeouts, nowMs, sessions, plays: () => plays, originRejected, logStartup, recordProblem, attachRevision: (projectId) => fullState(projectId), voxelsEditing: (projectId, world) => voxelWorlds.farHold(projectId, world), lightingBakeAck: (sessionId, ack) => lightingBake.resolveAck(sessionId, ack) });
  authoringServer.on('upgrade', channel.handleUpgrade);
  // External edits: while an editor is connected, its project's files are compared with what this backend wrote.
  const external = createExternalEdits({ service, sessions, recordProblem, sendToProject: channel.sendToProject, requireAuth });

  // ---------- routes ----------
  // The prebuilt play scripts (bundle, worker, physics), read once per build, at digest-keyed URLs.
  const playBuild = createPlayBuildCache(config.previewStaticDir);
  const { playStartRoute, playProgressRoute, playStopRoute, playSnapshotRoute, relayRoute, inputRelayRoute, gameControlRoute, gameObserveRoute, warmPlay: warmPlayBuild } = makePlayRoutes({ config, nowMs, logStartup, lostPlays, behaviorCompiler, service, sessions, playContent, plays, relayTimeoutMs, sendJson, sendError, bearerToken, tokenScope, badOriginError, requireAuth, readBody, fullState, workspaceError, connectedOwner, unavailableError, recordProblem, headless, playBuild, ensureImported: assetFiles.ensureImported, textureSlots, netSources, layerStart: (projectId, worlds, regions) => layerStartRing(voxelWorlds.layers, projectId, worlds, regions) });
  warmPlay = warmPlayBuild; const playRecordings = makePlayRecordingRoutes({ sendJson, sendError, requireAuth, projectDir: (projectId) => service.projectDir(projectId), livePlay: (res, projectId, id) => findLivePlay({ plays, lostPlays, sendError }, res, projectId, id) });
  const lightingBake = makeLightingBakeRoute({
    sessions,
    headless,
    sendToOwner: (sessionId, payload) => channel.sendToOwner(sessionId, payload),
    requireAuth,
    readBody,
    sendJson,
    sendError,
    hasScene: (projectId, sceneId) => {
      const captured = service.readCapturedV3(projectId);
      return captured.ok && ((captured.read.content as { scenes?: readonly { sceneId?: string }[] } | undefined)?.scenes ?? []).some((s) => s.sceneId === sceneId);
    },
    logStartup,
  });

  const { behaviorSourceRoute } = makeBehaviorSourceRoutes({ service, sessions, behaviorCompiler, sendJson, sendError, requireAuth, readBody, workspaceError, recordProblem, notifyMutationApplied });
  // A project's voxel worlds: region files served by range, edited by the voxel world commands; read again once their project is released or unregistered.
  const farJobs = createFarCacheJobs(FAR_CACHE_WORKER);
  /** A project's scenes as stored (what the worlds' structures, bodies and bake levels are read from). */
  const storedScenes = (projectId: string): readonly unknown[] => {
    const captured = service.readCapturedV3(projectId);
    return captured.ok ? [captured.read.scene, ...(captured.read.scenes ?? [])] : [];
  };
  const voxelWorlds = new VoxelWorlds({
    projectDir: (projectId) => service.projectDir(projectId),
    gameDir: (projectId) => service.gameDir(projectId),
    farJobs,
    onFilesRead: checks.voxelFilesRead,
    // The scenes name each world's bake level: its far cache bakes down to the finest any of them asks.
    scenes: storedScenes,
    // A large-plant brush add grows the species the materials' dressings hold.
    content: (projectId) => ((c) => (c.ok ? c.read.content : null))(service.readCapturedV3(projectId)),
    // A sea set again moves its composed cells: the feed names their chunks, as a stroke's are.
    onSeaChanged: (projectId, change) => voxels.applied(projectId, change, null),
    // A layered world's compile wrote a batch after its command: the feed names its chunks, as a stroke's are; its plant tiles follow by batch.
    onLayersCompiled: (projectId, change) => { voxels.applied(projectId, change, null); structureCommands?.compiled(projectId, change); }, onLayerMisfits: (projectId, world, misfits) => recordProblem(projectId, 'workspace', LAYER_BASE_MISFITS_PROBLEM, layerBaseMisfitsLine(world, misfits)),
  });
  const { adminCreateProject, adminRegisterProject, adminUnregisterProject, adminProjectOp, adminExportRoute, exportInto } = makeAdminRoutes({ config, behaviorCompiler, service, sendJson, sendError, requireAuth, readBody, workspaceError, recordProblem, ensureImported: assetFiles.ensureImported, textureSlots, packs, setupVoxels: { run: (projectId, envelope) => structureCommands!.voxelCommand(projectId, envelope), withProject: (projectId, envelope) => (structureCommands!.touches(projectId, envelope) ? structureCommands!.command(projectId, envelope) : null), forget: async (projectId) => { await structureCommands!.plantsIdle(projectId); undoTimeline.forget(projectId); } }, resolveExternal: external.resolve, beforeProjectClosed: (projectId) => undoTimeline.landscapesWritten(projectId), onProjectClosed: (projectId) => voxelWorlds.close(projectId), shaderListBehind: (projectId) => shaderLists?.behind(projectId) === true, voxelWorlds: { files: (projectId, world) => voxelWorlds.shippedFiles(projectId, world) } });
  shaderLists = shaderListsOf({ config, service, playing: (projectId) => plays.activeFor(projectId) !== undefined, draft: exportInto });

  const { serveStatic, previewCsp, locatorBaseHeaders, previewTemplate, previewShellHtml, isolationHeaders } = makeStaticRoutes({ config, sendJson });
  const editorFiles = createStaticFolder(config.editorStaticDir);

  // A Play file that no longer has its digest has the project's files checked again (one check waiting at a time).
  const recheckQueued = new Set<string>();
  const onFileChanged = (projectId: string): void => {
    if (recheckQueued.has(projectId)) return;
    recheckQueued.add(projectId);
    void assetFiles.check(projectId).finally(() => recheckQueued.delete(projectId));
  };
  const landscapes = createLandscapeThreads(LANDSCAPE_WORKER);
  // One undo for the project: every scene command and voxel stroke on one line, stepped by `undo` / `redo`.
  const undoTimeline = new UndoTimeline(service, voxelWorlds, (projectId, world) => {
    const play = plays.activeFor(projectId);
    return play !== undefined && playContent.forPlay(play.playSessionId)?.voxelWorlds.has(world) === true ? play.playSessionId : null;
  }, openHeightmap, landscapes);
  // The plants' tiles land after the step answered: their overlay writes go on the editors' feed as a step's do.
  structureCommands = new StructureCommands(service, voxelWorlds, undoTimeline, stampImageDecode, farJobs.plants?.bind(farJobs), (projectId, written) => {
    for (const v of written) voxels.applied(projectId, v, null);
  });
  // An agent's reads of the worlds, through the same open worlds the commands edit.
  const voxelQueries = new VoxelQueries({ worlds: voxelWorlds, projectDir: (projectId) => service.projectDir(projectId), gameDir: (projectId) => service.gameDir(projectId), scenes: storedScenes, materials: (projectId) => ((c) => (c.ok ? (c.read.content as { materials?: readonly MaterialDef[] }).materials ?? [] : []))(service.readCapturedV3(projectId)), jobs: landscapes });
  const voxels = makeVoxelRoutes({ worlds: voxelWorlds, worldDir: (projectId, world) => plantWorldDir(service.projectDir(projectId), world), projectDir: (projectId) => service.projectDir(projectId), requireAuth, sendJson, sendError, recordProblem, onApplied: (projectId, change) => {
    channel.sendVoxelsChanged(projectId, change);
    // A stroke can make (or take away) a seam two kits dress: Problems names it.
    checks.voxelsChanged(projectId, change);
  }, run: async (projectId, envelope) => {
    const r = await structureCommands!.voxelCommand(projectId, envelope);
    // A rewrite settles the splines the Problems named: their lines are checked again before the answer.
    if (envelope.op === 'rewriteSplines' && r.ok && r.duplicated !== true) await checks.splinesRewritten(projectId);
    return r;
  }, query: (projectId, args) => voxelQueries.query(projectId, args), onScenes: (projectId, results, origin) => {
      for (const m of results) if (m.ok && !m.duplicated) notifyMutationApplied(projectId, m.requestId, m.revision, (typeof origin === 'object' && origin !== null && !Array.isArray(origin) ? origin : null) as OriginDoc | null, m.change, (m as { sceneId?: string }).sceneId);
    } });
  const { serveEditorPage, dispatchPreview } = makePreviewRoutes({ config, logStartup, playContent, sendJson, parseQuery, serveStatic, editorFiles, previewFiles: createStaticFolder(config.previewStaticDir), previewCsp, locatorBaseHeaders, previewTemplate, previewShellHtml, isolationHeaders, playBuild, openFile: (projectId, file) => service.openBlobFile(projectId, file), onFileChanged, voxels: voxels.reads });
  const refreshSkill = makeSkillRefresh({ engineRoot: config.engineRoot, service, log: logStartup });
  const { establishSession, listSessions, sessionLog, commandRoute } = makeSessionRoutes({ timeouts, nowMs, service, sessions, sendJson, sendError, bearerToken, tokenScope, requireAuth, readBody, fullState, workspaceError, sessionView, recordProblem, notifyMutationApplied, headless, fileCommands, textures, voxelCommand: voxels.command, undoTimeline, structures: structureCommands, voxelApplied: voxels.applied, refreshSkill: refreshSkill.project, plays });
  const backups = createBackups({ config, service, thread: backupThread(BACKUP_WORKER), recordProblem, withdrawProblem: problemLog.withdraw, requireAuth, nowMs });
  const library = makeLibraryRoutes({ service, requireAuth });
  const project = makeProjectRoutes({ config, service, sessions, problems: problemLog, checks, backups, packs, requireAuth, authorized: auth.authorized, refreshSkill: refreshSkill.folder, engine: async () => ({ ...engineInfo(), manual: await manualSummary(manual) }) });

  const dispatch = makeApiRouter({
    originRejected,
    logStartup,
    content: {
      heightAlpha: heightAlphaRoute,
      decalAtlas: decalAtlasRoute,
      behaviorSource: behaviorSourceRoute,
      behaviorSourceRead: library.behaviorSourceRead,
      libraryStage: library.libraryStageRoute,
      libraryCheck: library.libraryCheckRoute,
      table: (req, res, method, parts, query) => contentRoutes.handle(req, res, method, parts, query),
      materials: project.materialsRoute,
      voxelKits: project.voxelKitsRoute,
    },
    sessions: { establish: establishSession, list: listSessions, log: sessionLog, command: commandRoute },
    catalog: { engine: project.engineRoute, docs: docsRoute, projects: project.listProjectsRoute, resolve: project.resolveRoute, templates: project.templatesRoute, packs: project.packsRoute },
    project: {
      historyGroup: project.historyGroupRoute,
      addPack: project.addPackRoute,
      exports: project.exportsRoute,
      problems: project.problemsRoute, problemsClear: project.problemsClearRoute,
      missingFiles: missingFilesRoute,
      externalResolve: external.resolveRoute,
    },
    studio: makeStudioRoutes({ studio, requireAuth }),
    voxels: { info: voxels.info, region: voxels.region, plants: voxels.plants, heldIds: voxels.heldIds, farInfo: voxels.farInfo, farRegion: voxels.farRegion, farBake: voxels.farBake, lightInfo: voxels.lightInfo, lightBake: voxels.lightBake, layerFocus: voxels.layerFocus, layerStack: voxels.layerStack, layerSelect: voxels.layerSelect, layerBiome: voxels.layerBiome },
    lighting: { bake: lightingBake.start, bakeJob: async (req, res, projectId, jobId) => lightingBake.read(req, res, projectId, jobId) },
    play: { start: playStartRoute, progress: playProgressRoute, stop: playStopRoute, snapshot: playSnapshotRoute, relay: relayRoute, input: inputRelayRoute, control: gameControlRoute, observe: gameObserveRoute, recording: playRecordings.fileRoute, recordingScript: playRecordings.scriptRoute },
    admin: { createProject: adminCreateProject, registerProject: adminRegisterProject, unregisterProject: adminUnregisterProject, projectOp: adminProjectOp, exportProject: adminExportRoute, backups: backups.listRoute, makeBackup: backups.makeRoute, restoreBackup: backups.restoreRoute, leftovers: leftovers.listRoute, removeLeftovers: leftovers.removeRoute },
    // Everything else is the editor's static bundle. The page gets its (non-secret) config injected here;
    // access tokens are never part of any served page. Cross-origin isolated when configured (Play may then
    // share memory with its worker).
    staticBundle: (req, res, path) => {
      isolationHeaders(res);
      if (path === '/' || path === '/index.html') return serveEditorPage(res, trustedRequest(req));
      const at = parseEditorBuildPath(path);
      serveStatic(res, editorFiles, at?.path ?? path, at?.build);
    },
  });
  authoringServer.on('request', (req, res) => {
    void dispatch(req, res);
  });
  previewServer.on('request', (req, res) => {
    dispatchPreview(req, res);
  });

  const backend: Backend = {
    config,
    ready: new Promise<Backend>((resolveP, rejectP) => {
      const fail = (err: Error): void => {
        rejectP(err);
      };
      authoringServer.once('error', fail);
      previewServer.once('error', fail);
      void simplifierLoaded.then(() =>
        authoringServer.listen(bindPort(config.authoringBind), bindHost(config.authoringBind), () => {
          previewServer.listen(bindPort(config.previewBind), bindHost(config.previewBind), () => {
            authoringServer.off('error', fail);
            previewServer.off('error', fail);
            logStartup('listening: both origins bound');
            resolveP(backend);
          });
        }),
      );
    }),
    get portAuthoring(): number {
      return (authoringServer.address() as { port: number } | null)?.port ?? 0;
    },
    get portPreview(): number {
      return (previewServer.address() as { port: number } | null)?.port ?? 0;
    },
    close: async () => {
      if (closed) return;
      closed = true;
      backups.dispose();
      shaderLists?.dispose();
      checks.dispose();
      modelBricks.dispose();
      void headless.dispose();
      channel.stopSweep();
      external.dispose();
      plays.dispose();
      netSources.dispose();
      lightingBake.dispose();
      contentRoutes.dispose();
      assetWorkers.dispose();
      playContent.dispose();
      // A landscape being made stops with its thread, and its command puts the files back before the projects are let go.
      landscapes.dispose();
      const putBack = undoTimeline.landscapesWritten();
      voxelWorlds.close();
      farJobs.close();
      for (const part of [channel, authoringServer, previewServer]) await new Promise<void>((ok) => void part.close(() => ok()));
      await putBack.then(threadsEnded); // A process that exits with a thread still ending may abort.
      service.close();
    },
    _test: { exportInto, sessions, plays, startupLog, service, contentRoutes, playContent, textureSlots, decalPages, modelBricks, voxelWorlds, voxelQueries, seams: checks.seams, plantsIdle: (projectId) => structureCommands!.plantsIdle(projectId), plantFollowUps: (projectId) => structureCommands!.plantFollowUps(projectId), holdPlantRun: (projectId) => structureCommands!.holdPlantRun(projectId) },
  };

  return { ok: true, backend };
}

/** `host:port` → the host to bind (tests bind port 0; the port part of the
 * configured bind is the deployment's). */
function bindHost(bind: string): string {
  const idx = bind.lastIndexOf(':');
  return idx === -1 ? bind : bind.slice(0, idx);
}

/** The configured port (port 0 ⇒ ephemeral — test behavior). */
function bindPort(bind: string): number {
  const idx = bind.lastIndexOf(':');
  return idx === -1 ? 0 : Number(bind.slice(idx + 1));
}

