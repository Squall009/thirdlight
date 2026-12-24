import type { SkillRefresh } from './skill-refresh';
import type { FolderImport, FolderImportReport } from './folder-import';
import { bindAfterImport, type GraphBinding } from './glb-graph-materials';
import { prepareFolderMaterials } from './glb-import-settings';
import type { ExtractionCommandResult, TextureExtraction, TextureExtractionReport } from './model-textures';
import type { HeadlessEditors } from './headless';
import { randomBytes } from 'node:crypto';
import { type IncomingMessage, type ServerResponse } from 'node:http';
import { parseCommandEnvelope, parseEstablishRequest, parseStrictJsonBytes, sessionError, statusFor, isMutationOp, isStructureOp, isVoxelWorldOp, withBoundedAssembled, type SessionError } from '@thirdlight/protocol';
import { VOXEL_QUERY_OP, type CommandError, type MutationResult, type QueryResult, type StructureCommandOutcome, type StructureCommands, type UndoTimeline, type VoxelCommandApplied, type WorkspaceService } from '@thirdlight/workspace';
import { SessionRegistry, type SessionRecord } from './sessions';

import { SESSION_LIST_MAX, newConnId, newWsToken, type OriginDoc } from './util';

import type { Problem, SessionView } from './backend';

/** Commands an import needs ahead of its own (its textures, its foliage materials): each told to the project's clients, and the last refusal kept as it is. */
function commandsAhead(service: WorkspaceService, applied: (r: Extract<MutationResult, { ok: true }>) => void): { run: (request: Record<string, unknown>) => ExtractionCommandResult; refused: () => CommandError | null } {
  let refused: CommandError | null = null;
  return {
    run: (request) => {
      const r = service.runCommand(request);
      if (!r.ok) {
        refused = r.error;
        return { ok: false, code: r.error.code, message: r.error.message ?? r.error.code };
      }
      if (r.duplicated === false) applied(r);
      return { ok: true, revision: r.revision, change: r.change };
    },
    refused: () => refused,
  };
}

export interface SessionRoutesContext {
  readonly timeouts: { readonly wsTokenTtlSeconds: 60; readonly silentDropSeconds: 60; readonly presentTimeoutSeconds: 15; readonly inactivityTtlSeconds: number; readonly relayTimeoutSeconds: 10; readonly stopAckTimeoutSeconds: 5; readonly protocolErrorWindowSeconds: 60; readonly protocolErrorLimit: 10; };
  readonly nowMs: () => number;
  readonly service: WorkspaceService;
  readonly sessions: SessionRegistry;
  readonly sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  readonly sendError: (res: ServerResponse, error: SessionError, statusOverride?: number) => void;
  readonly bearerToken: (req: IncomingMessage) => string | null;
  readonly tokenScope: (token: string | null, req?: IncomingMessage) => string | null;
  readonly requireAuth: (req: IncomingMessage, projectId: string, adminOnly: boolean) => SessionError | null;
  readonly readBody: (req: IncomingMessage) => Promise<{ ok: true; bytes: Uint8Array; } | { ok: false; error: SessionError; }>;
  readonly fullState: (projectId: string) => { ok: true; revision: number; manifest: Record<string, unknown>; scene: Record<string, unknown>; history: Record<string, unknown>; workspace: Record<string, unknown>; content?: Record<string, unknown>; } | { ok: false; error: SessionError; status: number; };
  readonly workspaceError: (e: CommandError) => SessionError;
  readonly sessionView: (s: SessionRecord) => SessionView;
  readonly recordProblem: (projectId: string, source: Problem["source"], code: string, message: string) => void;
  /** Inspects a folder's files before its `importAssets` command (absent: the command refuses an unprepared folder). */
  readonly folderImport?: FolderImport;
  /** Extracts a model's images before its `publishAsset` (absent: models keep their images). */
  readonly textures?: TextureExtraction;
  readonly notifyMutationApplied: (projectId: string, requestId: string, revision: number, origin: OriginDoc | null, change: unknown, sceneId?: string) => void;
  /** Applies a voxel world command (they ride the command route; the workspace applies them to the world's region files). */
  readonly voxelCommand?: (res: ServerResponse, projectId: string, envelope: Record<string, unknown>) => Promise<void>;
  /** The project's one undo line: `undo` and `redo` step its newest step, a project entry or a voxel stroke. */
  readonly undoTimeline: UndoTimeline;
  /** Structure objects through the commands: their voxels written with the scene edit, one undo step (absent: none). */
  readonly structures?: StructureCommands;
  /** A voxel stroke undone or redone: the editor's feed tells open views what changed. */
  readonly voxelApplied?: (projectId: string, r: VoxelCommandApplied, origin: unknown) => void;
  /** The backend's headless editors (the owner's browser evicts them). */
  readonly headless: HeadlessEditors;
  /** Brings an older engine's copy of the agent skill in the project's folder up to date. */
  readonly refreshSkill: SkillRefresh['project'];
  /** The owner of a play went away (its play is stopped after the grace period). */
  readonly onOwnerLost: (sessionId: string, detail?: string) => void;
}

export function makeSessionRoutes(ctx: SessionRoutesContext) {
  const { timeouts, nowMs, service, sessions, sendJson, sendError, bearerToken, tokenScope, requireAuth, readBody, workspaceError, sessionView, recordProblem, notifyMutationApplied, headless, onOwnerLost, folderImport, textures, voxelCommand, undoTimeline, voxelApplied, structures } = ctx;
  // The undo depths a client starts from are the one line's (project entries and voxel strokes).
  const fullState: SessionRoutesContext['fullState'] = (projectId) => {
    const st = ctx.fullState(projectId);
    return st.ok ? { ...st, history: undoTimeline.depths(projectId) } : st;
  };

  const establishSession = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const scope = tokenScope(bearerToken(req), req);
    if (scope === null) {
      sendError(res, sessionError('unauthorized', 'validation', 'establishing a session requires a valid bearer token'));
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
    const parsedReq = parseEstablishRequest(strict.value);
    if (!parsedReq.ok) {
      sendError(res, parsedReq.error);
      return;
    }
    const { projectId, sessionId, clientInfo } = parsedReq.request;
    if (scope !== 'admin' && scope !== `authoring:${projectId}`) {
      sendError(res, sessionError('unauthorized', 'validation', 'the token scope does not cover this project'));
      return;
    }
    // The project must be loadable.
    const probe = service.query({ op: 'queryProject', projectId }) as QueryResult;
    if (!probe.ok) {
      sendError(res, workspaceError(probe.error), statusFor(probe.error.cls));
      return;
    }
    // The owner's browser takes the project over from a headless editor.
    const current = sessions.sessionForProject(projectId);
    if (current !== undefined && current.sessionId !== sessionId && clientInfo?.label !== 'headless' && current.clientInfo?.label === 'headless') {
      const old = current.sessionId;
      sessions.evictProject(projectId);
      onOwnerLost(old, "the owner's editor browser took the project over from the backend's headless editor that ran it");
      await headless.evict(projectId);
    }
    const est = sessions.establish(projectId, sessionId, clientInfo, newConnId(), nowMs());
    if (est.result === 'conflict') {
      const active = { activeSessionId: est.activeSessionId, lastActivityAt: est.lastActivityAt };
      sendError(res, sessionError('session_conflict', 'conflict', 'an active authoring session already exists for this project', active), 409);
      return;
    }
    ctx.refreshSkill(projectId);
    const wsToken = newWsToken();
    sessions.allocateWsToken(wsToken, est.session, timeouts.wsTokenTtlSeconds * 1000, nowMs());
    const state = fullState(projectId);
    if (!state.ok) {
      sendError(res, state.error, state.status);
      return;
    }
    sendJson(res, 200, {
      ok: true,
      sessionId: est.session.sessionId,
      connId: est.session.connId,
      wsToken,
      revision: state.revision,
      manifest: state.manifest,
      scene: state.scene,
      history: state.history,
      workspace: state.workspace,
      ...(state.content !== undefined ? { content: state.content } : {}),
    });
  };

  const listSessions = async (req: IncomingMessage, res: ServerResponse, query: Map<string, string>): Promise<void> => {
    const scope = tokenScope(bearerToken(req), req);
    if (scope === null) {
      sendError(res, sessionError('unauthorized', 'validation', 'a valid bearer token is required'));
      return;
    }
    // A project-scoped token sees its project only; the owner (admin) token
    // sees every project unless it filters.
    const filterProject = scope.startsWith('authoring:') ? scope.slice('authoring:'.length) : query.get('projectId') ?? undefined;
    const visible = sessions
      .all()
      .filter((s) => filterProject === undefined || s.projectId === filterProject)
      .slice(0, SESSION_LIST_MAX);
    sendJson(res, 200, { ok: true, sessions: visible.map(sessionView) });
  };

  const sessionLog = async (req: IncomingMessage, res: ServerResponse, sessionId: string, query: Map<string, string>): Promise<void> => {
    const s = sessions.sessionForSessionId(sessionId);
    if (s === undefined) {
      sendError(res, sessionError('session_not_found', 'not_found', 'no session with this id', { sessionId }), 404);
      return;
    }
    const authError = requireAuth(req, s.projectId, false);
    if (authError !== null) {
      sendError(res, authError);
      return;
    }
    const limitRaw = query.get('limit');
    const limit = limitRaw === undefined ? 32 : Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 128) {
      sendError(res, sessionError('field_value', 'validation', 'limit must be an integer 1–128'));
      return;
    }
    const entries = sessions.logEntries(s, limit);
    sendJson(res, 200, { ok: true, sessionId: s.sessionId, total: entries.total, entries: entries.entries });
  };

  const commandRoute = async (req: IncomingMessage, res: ServerResponse, projectId: string): Promise<void> => {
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
    // Strict parse of the bytes first, then the commands.md pipeline.
    const strict = parseStrictJsonBytes(body.bytes.length === 0 ? new TextEncoder().encode('{}') : body.bytes);
    if (!strict.ok) {
      sendError(res, strict.error);
      return;
    }
    const originOf = (env: Record<string, unknown>): OriginDoc | null => (typeof env.origin === 'object' && env.origin !== null && !Array.isArray(env.origin) ? (env.origin as OriginDoc) : null);
    // Caller binding: a browser-origin command must come from the
    // project's registered authoring session.
    const unbound = (origin: OriginDoc | null): boolean => {
      if (origin?.kind !== 'browser' || sessions.sessionForProject(projectId) !== undefined) return false;
      sendError(res, sessionError('session_required', 'validation', 'a browser-origin command requires a registered authoring session for the project'), 403);
      return true;
    };
    // A voxel world command (and the voxel query, read where the worlds are held open): the same route, envelope and caller binding.
    const raw = strict.value;
    if (voxelCommand !== undefined && typeof raw === 'object' && raw !== null && !Array.isArray(raw) && (isVoxelWorldOp((raw as Record<string, unknown>).op) || (raw as Record<string, unknown>).op === VOXEL_QUERY_OP)) {
      const venv = raw as Record<string, unknown>;
      if (unbound(originOf(venv))) return;
      const vsession = sessions.sessionForProject(projectId);
      if (vsession) sessions.touch(vsession, nowMs());
      await voxelCommand(res, projectId, venv);
      return;
    }
    // A structure op: the backend composes the project command it runs (its voxels written with it, one step).
    if (structures !== undefined && typeof raw === 'object' && raw !== null && !Array.isArray(raw) && isStructureOp((raw as Record<string, unknown>).op)) {
      const senv = raw as Record<string, unknown>;
      const sorigin = originOf(senv);
      if (unbound(sorigin)) return;
      const ssession = sessions.sessionForProject(projectId);
      if (ssession) sessions.touch(ssession, nowMs());
      const out = await structures.regenerateAll(projectId, senv);
      sendStructureOutcome(res, projectId, String(senv.op), out, sorigin, ssession);
      return;
    }
    const envelope = parseCommandEnvelope(strict.value);
    if (!envelope.ok) {
      sendError(res, envelope.error);
      return;
    }
    const env = strict.value as Record<string, unknown>;
    const envOrigin = originOf(env);
    if (unbound(envOrigin)) return;
    const session = sessions.sessionForProject(projectId);
    if (session) sessions.touch(session, nowMs());
    // Mutation envelopes go through the commands.md pipeline; query
    // envelopes are served by the workspace query path (never a mutation,
    // no revision advance, no mutation.applied, no history).
    const isMut = isMutationOp(envelope.op);
    if (isMut) {
      // A script library change republishes the published scripts
      // that import it in the same command; compile them against the library
      // set it will commit first (the command reads only those prepared facts).
      if (envelope.op === 'setScriptLibrary' && typeof env.args === 'object' && env.args !== null && !Array.isArray(env.args)) {
        const args = env.args as Record<string, unknown>;
        if (typeof args['libraryId'] === 'string') {
          const prep = await service.prepareScriptLibraryDependents(projectId, args as unknown as Parameters<WorkspaceService['prepareScriptLibraryDependents']>[1]);
          if (!prep.ok && prep.kind === 'compile') {
            const first = prep.failure.diagnostics[0]?.message ?? prep.failure.reason;
            const message = `script ${prep.behaviorId} does not compile against the changed library @lib/${args['libraryId']}: ${first}`.slice(0, 256);
            recordProblem(projectId, 'compile', prep.failure.code, message);
            sendJson(res, 400, { ok: false, error: { code: prep.failure.code, cls: 'validation', message, behaviorId: prep.behaviorId, diagnostics: prep.failure.diagnostics.slice(0, 32) } });
            return;
          }
          if (!prep.ok) {
            recordProblem(projectId, 'command', prep.error.code, `setScriptLibrary: ${prep.error.message ?? prep.error.code}`);
            sendJson(res, statusFor(prep.error.cls), { ok: false, error: prep.error });
            return;
          }
        }
      }
      // A staged commit compiles the dependents of every changed library once, against the committed set.
      let stagePrep: { dependents: { behaviorId: string; outputDigest: string }[]; compiled: number } | null = null;
      if (envelope.op === 'commitScriptLibraryStage' && typeof env.args === 'object' && env.args !== null && !Array.isArray(env.args) && typeof (env.args as Record<string, unknown>)['stageId'] === 'string') {
        const prep = await service.prepareScriptLibraryStage(projectId, (env.args as Record<string, string>)['stageId']!);
        if (!prep.ok && prep.kind === 'compile') {
          const first = prep.failure.diagnostics[0]?.message ?? prep.failure.reason;
          const message = `script ${prep.behaviorId} does not compile against the staged libraries: ${first}`.slice(0, 256);
          recordProblem(projectId, 'compile', prep.failure.code, message);
          sendJson(res, 400, { ok: false, error: { code: prep.failure.code, cls: 'validation', message, behaviorId: prep.behaviorId, diagnostics: prep.failure.diagnostics.slice(0, 32) } });
          return;
        }
        // A missing stage is the command's refusal (reference_missing), with its revision checks first.
        if (!prep.ok && prep.error.code !== 'reference_missing') {
          recordProblem(projectId, 'command', prep.error.code, `commitScriptLibraryStage: ${prep.error.message ?? prep.error.code}`);
          sendJson(res, statusFor(prep.error.cls), { ok: false, error: prep.error });
          return;
        }
        if (prep.ok) stagePrep = { dependents: prep.dependents, compiled: prep.compiled };
      }
      // A command an import needs ahead of its own (its textures, its foliage materials).
      const first = commandsAhead(service, (r) => notifyMutationApplied(projectId, r.requestId, r.revision, envOrigin, r.change, (r as { sceneId?: string }).sceneId));
      // A folder import: the backend inspects the folder's files first (the command reads only those facts); the graph materials they bring are bound after it.
      let folderReport: FolderImportReport | null = null;
      let graphs: { path?: string; bindings: GraphBinding[] }[] = [];
      if (envelope.op === 'importAssets' && folderImport !== undefined) {
        const prep = await folderImport.prepare(projectId, env.args);
        if (!prep.ok) {
          const error = { code: prep.code, cls: 'validation' as const, message: prep.message, ...(prep.path !== undefined ? { path: prep.path } : {}) };
          recordProblem(projectId, 'import', prep.code, `importAssets: ${prep.message}`);
          sendJson(res, 400, { ok: false, error });
          return;
        }
        folderReport = prep.report;
        graphs = prep.graphs ?? [];
        // Foliage materials the new models' files ask for come first (their own commands), the import after them.
        const made = prepareFolderMaterials(service, projectId, env, prep.settings ?? [], first.run);
        if (!made.ok) {
          recordProblem(projectId, 'import', made.code, `importAssets: ${made.message}`);
          sendJson(res, first.refused() !== null ? statusFor(first.refused()!.cls) : 400, { ok: false, error: first.refused() ?? { code: made.code, cls: 'validation', message: made.message } });
          return;
        }
      }
      // A model publish with "extract textures" on: its images become texture assets first (their own command).
      let extraction: TextureExtractionReport | null = null;
      if (envelope.op === 'publishAsset' && textures !== undefined) {
        const prep = await textures.beforePublish(projectId, env, first.run);
        if (prep !== null && !prep.ok) {
          recordProblem(projectId, 'import', prep.code, `publishAsset: ${prep.message}`);
          // The textures' own command's refusal as it is (a stale revision is the publish's too).
          const error = first.refused();
          sendJson(res, error !== null ? statusFor(error.cls) : 400, { ok: false, error: error !== null ? { ...error, message: prep.message } : { code: prep.code, cls: 'validation', message: prep.message } });
          return;
        }
        if (prep !== null) extraction = prep.report;
        if (prep?.graphs !== undefined) graphs = [{ bindings: prep.graphs }];
      }
      if (envelope.op === 'undo' || envelope.op === 'redo') {
        await stepRoute(res, projectId, envelope.op, env, envOrigin, session);
        return;
      }
      // A command that can change structure objects writes their voxels with it (one step on the project's line).
      if (structures !== undefined && extraction === null && folderReport === null && stagePrep === null && structures.touches(projectId, env)) {
        const out = await structures.command(projectId, env);
        sendStructureOutcome(res, projectId, envelope.op, out, envOrigin, session);
        return;
      }
      const result = service.runCommand(env);
      // A folder's files already imported that changed come in again after it (also when nothing in it was new).
      if (folderReport !== null && folderImport !== undefined && (result.ok ? result.duplicated === false : result.error.code === 'no_change')) await folderImport.reimportKnown(projectId, folderReport, env.args);
      // What was prepared for it is used once (a refused or replayed publish leaves nothing behind).
      if ((envelope.op === 'publishAsset' || envelope.op === 'importAssets') && typeof env['requestId'] === 'string') service.preparePublish(projectId, env['requestId'], null);
      if (result.ok && extraction !== null && result.duplicated === false) {
        if (session) sessions.record(session, 'command', result.requestId, result.revision, nowMs());
        notifyMutationApplied(projectId, result.requestId, result.revision, envOrigin, result.change, (result as { sceneId?: string }).sceneId);
        bindAfterImport(service, projectId, env, result.revision, graphs, first.run, extraction);
        sendJson(res, 200, withBoundedAssembled({ ...result, textureExtraction: extraction }));
        return;
      }
      if (!result.ok && folderReport !== null) {
        // The refusal says what the folder held besides it.
        sendJson(res, statusFor(result.error.cls), { ...result, folderImport: folderReport });
        return;
      }
      if (result.ok && folderReport !== null && result.duplicated === false) {
        if (session) sessions.record(session, 'command', result.requestId, result.revision, nowMs());
        notifyMutationApplied(projectId, result.requestId, result.revision, envOrigin, result.change, (result as { sceneId?: string }).sceneId);
        bindAfterImport(service, projectId, env, result.revision, graphs, first.run, folderReport);
        sendJson(res, 200, withBoundedAssembled({ ...result, folderImport: folderReport }));
        return;
      }
      if (result.ok && stagePrep !== null && result.duplicated === false) {
        if (session) sessions.record(session, 'command', result.requestId, result.revision, nowMs());
        notifyMutationApplied(projectId, result.requestId, result.revision, envOrigin, result.change, (result as { sceneId?: string }).sceneId);
        sendJson(res, 200, withBoundedAssembled({ ...result, libraryStage: stagePrep }));
        return;
      }
      if (result.ok) {
        if (result.duplicated === false) {
          notifyMutationApplied(projectId, result.requestId, result.revision, envOrigin, result.change, (result as { sceneId?: string }).sceneId);
          if (session) sessions.record(session, 'command', result.requestId, result.revision, nowMs());
        }
        // The result names the assembled objects a big prefab edit changed only up to a bound; the WS feed carries them all.
        sendJson(res, 200, withBoundedAssembled(result));
        return;
      }
      sendRefusal(res, projectId, envelope.op, result);
      return;
    }
    // Query envelope: served by the workspace query path (read-only).
    const qres = service.query(env);
    if (qres.ok) {
      // The project's undo depths are the one line's (project entries and voxel strokes).
      const history = env.op === 'queryProject' && 'history' in qres ? { history: undoTimeline.depths(projectId) } : {};
      // The large plants' tiles still being made after the steps answered (what a client waits on before reading them).
      const plants = env.op === 'queryProject' ? structures?.plantFollowUps(projectId) : undefined;
      sendJson(res, 200, { ...qres, ...history, ...(plants !== undefined && plants !== null ? { followUps: { plants } } : {}) });
      return;
    }
    sendJson(res, statusFor(qres.error.cls), { ok: false, error: qres.error });
  };


  const sendStructureOutcome = structureReplies({ sendJson, notifyMutationApplied, voxelApplied, record: (session, requestId, revision) => sessions.record(session, 'command', requestId, revision, nowMs()), refuse: (res, projectId, op, result) => sendRefusal(res, projectId, op, result) });

  /**
   * The raw commands.md refusal passed through as it is (it carries `currentRevision` etc.; a SessionError re-wrap
   * would drop those fields).
   */
  const sendRefusal = (res: ServerResponse, projectId: string, op: string, result: Extract<MutationResult, { ok: false }>, extra?: Record<string, unknown>): void => {
    if (result.error.code !== 'no_change') recordProblem(projectId, 'command', result.error.code, `${op}: ${result.error.message ?? result.error.code}`);
    sendJson(res, statusFor(result.error.cls), { ok: false, error: result.error, ...extra });
  };

  /**
   * `undo` / `redo`: the project's one line steps its newest step (or next undone one), a project entry through the
   * project pipeline or a voxel stroke through its world. A step whose store no longer holds it is skipped and named
   * (`skipped`, and on the problems list). A stroke's answer is `{ ok, op, requestId, revision (the project's,
   * unchanged), duplicated, voxels: the world's answer }`; a project step's is the pipeline's result as before.
   */
  const stepRoute = async (res: ServerResponse, projectId: string, op: 'undo' | 'redo', env: Record<string, unknown>, envOrigin: OriginDoc | null, session: SessionRecord | undefined): Promise<void> => {
    const step = structures !== undefined ? await structures.step(projectId, op, env) : await undoTimeline.step(projectId, op, env);
    const extra = { ...(step.skipped.length > 0 ? { skipped: step.skipped } : {}), ...(step.kind === 'project' && step.voxels !== undefined && step.voxels.length > 0 ? { voxels: step.voxels } : {}) };
    if (step.skipped.length > 0) recordProblem(projectId, 'command', 'undo_skipped', `${op} skipped ${step.skipped.length} step${step.skipped.length === 1 ? '' : 's'} no longer held: ${step.skipped.map((k) => k.reason).join('; ')}`.slice(0, 1024));
    if (step.kind === 'refused') {
      recordProblem(projectId, 'command', step.error.code, `${op}: ${step.error.message}`);
      sendJson(res, statusFor(step.error.cls), { ok: false, error: step.error, ...extra });
      return;
    }
    if (step.kind === 'voxel') {
      const r = step.result;
      if (!r.ok) {
        recordProblem(projectId, 'command', r.error.code, `${op}: ${r.error.message}`);
        sendJson(res, statusFor(r.error.cls), { ok: false, error: r.error, ...extra });
        return;
      }
      // A world's rename stepped: the scene edits it took back or applied again, each on the change feed first.
      const scenes = r.duplicated ? [] : (r.scenes ?? []).filter((m) => m.ok && !m.duplicated);
      for (const m of scenes) if (m.ok) notifyMutationApplied(projectId, m.requestId, m.revision, envOrigin, m.change, (m as { sceneId?: string }).sceneId);
      const revision = scenes.length > 0 ? (service.undoHistory(projectId)?.revision ?? step.revision) : step.revision;
      sendJson(res, 200, { ok: true, op, requestId: r.requestId, revision, duplicated: r.duplicated, voxels: r, ...extra });
      if (!r.duplicated) for (const a of [r, ...(r.followed ?? [])]) voxelApplied?.(projectId, a, envOrigin);
      return;
    }
    const result = step.result;
    if (!result.ok) {
      sendRefusal(res, projectId, op, result, extra);
      return;
    }
    let last = result;
    /** Why a group's undo/redo stopped part way (null: it took the whole step). */
    let stopped: { code: string; message: string } | null = null;
    if (result.duplicated === false) {
      notifyMutationApplied(projectId, result.requestId, result.revision, envOrigin, result.change, (result as { sceneId?: string }).sceneId);
      if (session) sessions.record(session, 'command', result.requestId, result.revision, nowMs());
      if (step.kind === 'project') for (const v of step.voxels ?? []) voxelApplied?.(projectId, v, envOrigin);
      // One user action that ran several commands (a content pack added) is one undo/redo step:
      // the rest of its group follows, each on the change feed; the answer is the last.
      const g0 = service.historyGroups(projectId);
      const group = op === 'undo' ? g0.redo : g0.undo;
      while (group !== null) {
        const g = service.historyGroups(projectId);
        if ((op === 'undo' ? g.undo : g.redo) !== group || undoTimeline.next(projectId, op) !== 'project') break;
        // Through the structures' step when there are any, so the voxels written from the records follow each entry.
        const genv = { op, projectId, expectedRevision: last.revision, requestId: `req-${randomBytes(16).toString('hex')}`, ...(envOrigin !== null ? { origin: envOrigin } : {}), args: {} };
        const s = structures !== undefined ? await structures.step(projectId, op, genv) : await undoTimeline.step(projectId, op, genv);
        const r = s.kind === 'project' ? s.result : null;
        if (r === null || !r.ok) {
          const why = r === null ? 'a step of another kind came first' : (r.error.message ?? r.error.code);
          stopped = { code: r === null ? 'history_moved' : r.error.code, message: `${op} stopped part way through the step: ${why}` };
          recordProblem(projectId, 'command', stopped.code, stopped.message);
          break;
        }
        notifyMutationApplied(projectId, r.requestId, r.revision, envOrigin, r.change, (r as { sceneId?: string }).sceneId);
        if (session) sessions.record(session, 'command', r.requestId, r.revision, nowMs());
        if (s.kind === 'project') for (const v of s.voxels ?? []) voxelApplied?.(projectId, v, envOrigin);
        last = r;
      }
    }
    // What ran is applied (the revision moved), so the answer stays a success; `groupIncomplete` says the step
    // was not taken whole, and the editor shows it.
    sendJson(res, 200, withBoundedAssembled({ ...(stopped !== null ? { ...last, groupIncomplete: stopped } : last), ...extra }));
  };

  return { establishSession, listSessions, sessionLog, commandRoute };
}

/**
 * A structure command's answer: the project result with the voxels it wrote (`voxels`, a world each: cells, kept and
 * absorbed overrides, misfits) and the far field built again under moved structures (`far`); each change on the
 * editor's feeds.
 */
function structureReplies(d: {
  readonly sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  readonly notifyMutationApplied: SessionRoutesContext['notifyMutationApplied'];
  readonly voxelApplied: SessionRoutesContext['voxelApplied'];
  readonly record: (session: SessionRecord, requestId: string, revision: number) => void;
  readonly refuse: (res: ServerResponse, projectId: string, op: string, result: Extract<MutationResult, { ok: false }>) => void;
}) {
  return (res: ServerResponse, projectId: string, op: string, out: StructureCommandOutcome, origin: OriginDoc | null, session: SessionRecord | undefined): void => {
    const result = out.result;
    if (!result.ok) {
      // The command applied and was taken back: each moved the revision, so the feeds hear of both before the refusal.
      for (const r of out.rolledBack ?? []) {
        if (!r.ok || r.duplicated !== false) continue;
        d.notifyMutationApplied(projectId, r.requestId, r.revision, origin, r.change, (r as { sceneId?: string }).sceneId);
        if (session) d.record(session, r.requestId, r.revision);
      }
      return d.refuse(res, projectId, op, result);
    }
    if (result.duplicated === false) {
      d.notifyMutationApplied(projectId, result.requestId, result.revision, origin, result.change, (result as { sceneId?: string }).sceneId);
      if (session) d.record(session, result.requestId, result.revision);
      // The commands run after it in its undo step (a model's first stamp materials), each on the feeds.
      for (const r of out.followed ?? []) {
        if (!r.ok || r.duplicated !== false) continue;
        d.notifyMutationApplied(projectId, r.requestId, r.revision, origin, r.change, (r as { sceneId?: string }).sceneId);
        if (session) d.record(session, r.requestId, r.revision);
      }
      for (const v of out.voxels) d.voxelApplied?.(projectId, v, origin);
    }
    // The project's revision after the step: the last follow-up that moved it (a refused overlay write moves none).
    const last = out.followed?.filter((r) => r.ok).at(-1);
    const extra = { ...(out.voxels.length > 0 ? { voxels: out.voxels } : {}), ...(out.far.length > 0 ? { far: out.far } : {}), ...(out.followed !== undefined && out.followed.length > 0 ? { followed: out.followed.map((r) => ({ op: r.op, ok: r.ok, ...(r.ok ? { requestId: r.requestId, revision: r.revision } : { error: r.error }) })), ...(last?.ok === true ? { stepRevision: last.revision } : {}) } : {}), ...(out.props !== undefined ? { props: out.props } : {}) };
    d.sendJson(res, 200, withBoundedAssembled({ ...result, ...extra }));
  };
}
