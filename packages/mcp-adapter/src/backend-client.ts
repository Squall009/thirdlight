/**
 * The MCP adapter's client to the backend's authoring HTTP API (the SAME
 * `/api/v1` surface the browser uses — decision 0001: "MCP is a client of
 * the same command services — never a second source of truth").
 *
 * Pure Node (`mcp-adapter` node: []) — uses the global
 * `fetch` (a Web global, not a Node builtin import) and the global `crypto`
 * (Web Crypto) for `requestId` generation. No `node:` imports.
 *
 * Every method returns the parsed JSON body of the backend response. Errors
 * are NOT thrown: the backend's structured `{ ok:false, error }` bodies are
 * returned as-is so the tool layer can surface them with their codes and
 * fields (revision, currentRevision, session IDs).
 */

import { CONTENT_STAGE_MAX, isFileWorkOp, type StudioKeep, type StudioRecipe } from '@thirdlight/protocol';

export interface BackendClientOptions {
  /** The backend authoring origin, e.g. `http://127.0.0.1:8501` (no trailing slash). */
  readonly authoringOrigin: string;
  /** A project-scoped `authoring:<projectId>` (or `admin`) bearer token. */
  readonly token: string;
  /** Bounded optional timeout for a single request (ms). */
  readonly timeoutMs?: number;
}

export interface BackendResponse {
  readonly status: number;
  readonly body: unknown;
}

/** Parse an HTTP response body (JSON when possible; a bounded error otherwise). */
async function readResponse(res: { status: number; text(): Promise<string> }): Promise<BackendResponse> {
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = text.length === 0 ? null : JSON.parse(text);
  } catch {
    parsed = { ok: false, error: { code: 'invalid_request', cls: 'internal', message: `non-JSON backend response (status ${res.status})`, raw: text.slice(0, 512) } };
  }
  return { status: res.status, body: parsed };
}

/** fetch's rejection for a socket the other side reset (its cause's code; "fetch failed" says nothing on its own). */
function isConnectionReset(err: unknown): boolean {
  const cause = typeof err === 'object' && err !== null ? (err as { cause?: { code?: unknown } }).cause : undefined;
  return typeof cause === 'object' && cause !== null && cause.code === 'ECONNRESET';
}

/** Whether a request was given up on by its own bound. */
export function isAborted(err: unknown): boolean {
  return (err instanceof Error ? err.message : String(err)).includes('abort');
}

function trimOrigin(origin: string): string {
  return origin.replace(/\/+$/, '');
}

/**
 * A narrow HTTP client bound to one backend origin + token. All methods hit
 * the authoring-origin routes documented in sessions.md.
 */
/** How long a Play start's progress read may take (it is read when a start outlasted the client's own bound). */
export const PLAY_PROGRESS_READ_MS = 10_000;

/**
 * How long a content request that converts may take (a KTX2 encode of a 4096² map runs minutes on one encoder
 * worker; an FBX conversion, a pack of layers, a job export): the backend answers when the work is done, and the
 * client's per-request bound would abort it first. The larger of this and the client's bound.
 */
export const CONTENT_CONVERT_WAIT_MS = 15 * 60_000;
/** The most bytes a call carries inline as base64 (a message is one string, which holds about 384 MiB of them at most): a larger file is imported from the game folder (`projectPath`). */
export const CONTENT_INLINE_BYTES_MAX = Math.min(CONTENT_STAGE_MAX, 256 * 1_048_576);

export class BackendClient {
  private readonly origin: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  /** The bound of a content request that may convert (`CONTENT_CONVERT_WAIT_MS`). */
  private readonly convertMs: number;

  constructor(opts: BackendClientOptions) {
    if (typeof opts.authoringOrigin !== 'string' || opts.authoringOrigin.length === 0) {
      throw new Error('authoringOrigin is required');
    }
    if (typeof opts.token !== 'string' || opts.token.length === 0) {
      throw new Error('token is required');
    }
    this.origin = trimOrigin(opts.authoringOrigin);
    this.token = opts.token;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.convertMs = Math.max(this.timeoutMs, CONTENT_CONVERT_WAIT_MS);
  }

  /**
   * One request. `resendable`: sending it twice does no harm (a GET; a command, which a query never changes anything
   * with and a mutation's request id keeps from being applied twice). Such a request whose connection is reset
   * before any answer is sent once more: fetch reuses an idle keep-alive socket, and when the backend's thread was
   * busy past its keep-alive time (a long synchronous step), the server's idle timer fires before it reads the
   * waiting request and resets the socket.
   */
  private async request(method: string, path: string, body?: unknown, resendable = method === 'GET', timeoutMs = this.timeoutMs): Promise<BackendResponse> {
    const url = `${this.origin}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const send = (): Promise<Response> => fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${this.token}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      let res: Response;
      try {
        res = await send();
      } catch (err) {
        if (!resendable || controller.signal.aborted || !isConnectionReset(err)) throw err;
        res = await send();
      }
      const text = await res.text();
      let parsed: unknown;
      try {
        parsed = text.length === 0 ? null : JSON.parse(text);
      } catch {
        // A non-JSON body (e.g. a static fallback) is returned verbatim, bounded.
        parsed = { ok: false, error: { code: 'invalid_request', cls: 'internal', message: `non-JSON backend response (status ${res.status})`, raw: text.slice(0, 512) } };
      }
      return { status: res.status, body: parsed };
    } finally {
      clearTimeout(timer);
    }
  }

  /** POST a commands.md envelope (mutation or query) to the project. The
   *  envelope body carries `projectId` (the backend resolves the project from
   *  the body, not the URL), so it is set here for every command. */
  command(projectId: string, envelope: Record<string, unknown>): Promise<BackendResponse> {
    const body: Record<string, unknown> = { ...envelope, projectId };
    // The files of an import are read, converted and encoded before its command runs.
    const bound = isFileWorkOp(envelope['op']) ? this.convertMs : this.timeoutMs;
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/commands`, body, true, bound);
  }

  /** The same client with another per-request timeout (a long input exercise waits for its span). */
  withTimeout(timeoutMs: number): BackendClient {
    return new BackendClient({ authoringOrigin: this.origin, token: this.token, timeoutMs });
  }

  /** GET the engine the backend runs. */
  engineInfo(): Promise<BackendResponse> {
    return this.request('GET', '/api/v1/engine');
  }

  /** GET the manual of the build the backend runs: a topic (page, section or reference topic), a search, or the contents. */
  docs(req: { topic?: string; query?: string; part?: number }): Promise<BackendResponse> {
    const qs = [
      ...(req.topic !== undefined ? [`topic=${encodeURIComponent(req.topic)}`] : []),
      ...(req.query !== undefined ? [`query=${encodeURIComponent(req.query)}`] : []),
      ...(req.part !== undefined ? [`part=${req.part}`] : []),
    ].join('&');
    return this.request('GET', `/api/v1/docs${qs.length > 0 ? `?${qs}` : ''}`);
  }

  /** POST a script source to the route the editor's Publish uses (publish, `check: true`, or `graph: true`). */
  behaviorSource(projectId: string, body: Record<string, unknown>): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/content/behaviors/source`, body);
  }

  /** GET the materials and their graph problems (paged). */
  contentMaterials(projectId: string, q: { limit?: number; offset?: number; materialId?: string; withProblems?: boolean }): Promise<BackendResponse> {
    const qs = new URLSearchParams();
    if (q.limit !== undefined) qs.set('limit', String(q.limit));
    if (q.offset !== undefined) qs.set('offset', String(q.offset));
    if (q.materialId !== undefined) qs.set('materialId', q.materialId);
    if (q.withProblems === true) qs.set('problems', '1');
    const t = qs.toString();
    return this.request('GET', `/api/v1/projects/${encodeURIComponent(projectId)}/content/materials${t.length > 0 ? `?${t}` : ''}`);
  }

  /** GET each voxel kit's whole check report (one kit with `voxelKitId`). */
  contentVoxelKits(projectId: string, q: { limit?: number; offset?: number; voxelKitId?: string }): Promise<BackendResponse> {
    const qs = new URLSearchParams();
    if (q.limit !== undefined) qs.set('limit', String(q.limit));
    if (q.offset !== undefined) qs.set('offset', String(q.offset));
    if (q.voxelKitId !== undefined) qs.set('voxelKitId', q.voxelKitId);
    const t = qs.toString();
    return this.request('GET', `/api/v1/projects/${encodeURIComponent(projectId)}/content/voxel-kits${t.length > 0 ? `?${t}` : ''}`);
  }

  /** GET the projects (a folder project's `folder`). */
  listProjects(): Promise<BackendResponse> {
    return this.request('GET', '/api/v1/projects');
  }

  /** Which registered folder project a server path belongs to (the backend walks up to thirdlight.json). */
  resolveFolder(path: string): Promise<BackendResponse> {
    return this.request('GET', `/api/v1/projects/resolve?path=${encodeURIComponent(path)}`);
  }

  /** POST problems/clear: takes the log's entries up to `upToSeq` (all held when absent) off it ({ok, cleared}). */
  clearProblems(projectId: string, upToSeq?: number): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/problems/clear`, upToSeq === undefined ? {} : { upToSeq });
  }

  /** GET the project's recent problems (bounded). */
  problems(projectId: string): Promise<BackendResponse> {
    return this.request('GET', `/api/v1/projects/${encodeURIComponent(projectId)}/problems`);
  }

  /** GET the (bounded) session list, optionally filtered to one project. */
  listSessions(projectId?: string): Promise<BackendResponse> {
    const q = projectId !== undefined ? `?projectId=${encodeURIComponent(projectId)}` : '';
    return this.request('GET', `/api/v1/sessions${q}`);
  }

  /** POST start a play session for the project (body: `{ options?: { demo? } }`). */
  startPlay(projectId: string, body: Record<string, unknown>): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/play`, body);
  }

  /** GET where the project's Play start is while its answer is awaited (`PlayStartProgress`). */
  playProgress(projectId: string): Promise<BackendResponse> {
    // Read after a start outlasted this client's bound: its own bound, as the backend may be busy with that start.
    return this.request('GET', `/api/v1/projects/${encodeURIComponent(projectId)}/play/progress`, undefined, true, Math.max(this.timeoutMs, PLAY_PROGRESS_READ_MS));
  }

  /** POST stop an active play session. */
  stopPlay(projectId: string, playSessionId: string): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/play/${encodeURIComponent(playSessionId)}/stop`, {});
  }

  /** POST capture a bounded screenshot from the play session's connected preview. */
  screenshot(projectId: string, playSessionId: string, maxWidth?: number, ui?: boolean): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/play/${encodeURIComponent(playSessionId)}/screenshot`, {
      ...(maxWidth !== undefined ? { maxWidth } : {}),
      ...(ui === false ? { ui: false } : {}),
    });
  }

  /** POST fetch bounded runtime diagnostics from the play session's connected preview (body: `{ sections? }`). */
  diagnostics(projectId: string, playSessionId: string, body: Record<string, unknown> = {}): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/play/${encodeURIComponent(playSessionId)}/diagnostics`, body);
  }

  /**
   * POST the bounded input-exercise relay: a step-indexed
   * semantic action sequence applied in exclusive test-input mode. With no
   * connected browser the backend returns the structured `session_unavailable`.
   */
  inputRelay(projectId: string, playSessionId: string, body: Record<string, unknown>): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/play/${encodeURIComponent(playSessionId)}/input`, body);
  }

  /**
   * POST the bounded game control relay to an explicitly
   * presented play session. With no connected/presenting browser the backend
   * returns its structured `session_unavailable` — never a fabricated success.
   */
  gameControl(projectId: string, playSessionId: string, body: Record<string, unknown>): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/play/${encodeURIComponent(playSessionId)}/control`, body);
  }

  /** POST the bounded game observation relay (body: `{ timeoutMs?, entityId?, sections? }`). */
  gameObserve(projectId: string, playSessionId: string, body: Record<string, unknown>): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/play/${encodeURIComponent(playSessionId)}/observe`, body);
  }

  /** A play's recording in the game folder as a playtest input script (its actions and pointer by run step). */
  playRecordingScript(projectId: string, file: string): Promise<BackendResponse> {
    return this.request('GET', `/api/v1/projects/${encodeURIComponent(projectId)}/play-recording?file=${encodeURIComponent(file)}`);
  }

  // ---- content services (the same /api/v1 surface) -----------------------

  /** POST create a bounded upload stage (the stage id is server-allocated). */
  createStage(projectId: string, body: Record<string, unknown> = {}): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/content/stages`, body);
  }

  /** PUT one bounded upload frame (raw bytes; `X-Thirdlight-Offset`/`-Total`). */
  async uploadFrame(projectId: string, stageId: string, offset: number, declaredTotal: number, bytes: Uint8Array): Promise<BackendResponse> {
    const url = `${this.origin}/api/v1/projects/${encodeURIComponent(projectId)}/content/stages/${encodeURIComponent(stageId)}/bytes`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${this.token}`,
          'content-type': 'application/octet-stream',
          'x-thirdlight-offset': String(offset),
          'x-thirdlight-total': String(declaredTotal),
        },
        body: bytes as unknown as BodyInit,
        signal: controller.signal,
      });
      return await readResponse(res);
    } finally {
      clearTimeout(timer);
    }
  }

  /** POST inspect a staged source (bounded import proposal). `body` may carry
   *  the additive `{ kind?, animation? }` request. */
  inspectStage(projectId: string, stageId: string, body: Record<string, unknown> = {}): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/content/stages/${encodeURIComponent(stageId)}/inspect`, body, false, this.convertMs);
  }

  /** POST write a fully uploaded stage into the game folder at `{ path }` (never over another file). */
  fileStage(projectId: string, stageId: string, path: string): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/content/stages/${encodeURIComponent(stageId)}/file`, { path });
  }

  /** GET one folder of the game folder (subfolders and importable files). */
  listProjectFiles(projectId: string, dir: string): Promise<BackendResponse> {
    const q = dir === '' ? '' : `?${new URLSearchParams({ dir }).toString()}`;
    return this.request('GET', `/api/v1/projects/${encodeURIComponent(projectId)}/content/project-files${q}`);
  }

  /** POST inspect a file already in the game folder, in place (`{ path, displayName?, kind?, animation? }`). */
  inspectProjectFile(projectId: string, body: Record<string, unknown>): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/content/project-files/inspect`, body, false, this.convertMs);
  }

  /** POST inspect an asset tool's job export (`{ path | stageId, displayName? }`: a folder or zip with a GLB and manifest.json). */
  inspectJobExport(projectId: string, body: Record<string, unknown>): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/content/job-exports/inspect`, body, false, this.convertMs);
  }

  /** POST pack a KTX2 texture (array) from texture assets (`{ layers, encoding, displayName? }`). */
  packTexture(projectId: string, body: Record<string, unknown>): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/content/textures/pack`, body, false, this.convertMs);
  }

  /** POST add an engine content pack (the Basic Kit) to the project as its own items, one undo step (`{ origin }`). */
  addPack(projectId: string, packId: string, body: Record<string, unknown>): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/packs/${encodeURIComponent(packId)}`, body);
  }

  /** POST one staged library patch, or discard a stage (`{ stageId, discard: true }`). */
  stageScriptLibrary(projectId: string, body: Record<string, unknown>): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/content/libraries/stage`, body);
  }

  /** POST publish an instance-set buffer (`{ transforms }` or `{ stageId }`). */
  publishInstanceBuffer(projectId: string, body: Record<string, unknown>): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/content/buffers`, body);
  }

  /**
   * GET an instance-set buffer's bytes (the copies' transforms, 10
   * little-endian float32 each), or the backend's error. Bounded by the
   * buffer cap (65536 copies = 2.5 MiB).
   */
  async readInstanceBuffer(projectId: string, digest: string): Promise<{ ok: true; floats: Float32Array } | { ok: false; response: BackendResponse }> {
    const url = `${this.origin}/api/v1/projects/${encodeURIComponent(projectId)}/content/buffers/${encodeURIComponent(digest)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, { method: 'GET', headers: { authorization: `Bearer ${this.token}` }, signal: controller.signal });
      if (!res.ok) return { ok: false, response: await readResponse(res) };
      const bytes = new Uint8Array(await res.arrayBuffer());
      const floats = new Float32Array(bytes.byteLength >> 2);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (let i = 0; i < floats.length; i += 1) floats[i] = view.getFloat32(i * 4, true);
      return { ok: true, floats };
    } finally {
      clearTimeout(timer);
    }
  }

  /** DELETE a stage (non-authoritative cleanup). */
  discardStage(projectId: string, stageId: string): Promise<BackendResponse> {
    return this.request('DELETE', `/api/v1/projects/${encodeURIComponent(projectId)}/content/stages/${encodeURIComponent(stageId)}`);
  }

  /** GET the bounded asset catalog page. */
  listAssets(projectId: string, limit?: number, offset?: number): Promise<BackendResponse> {
    const qs = new URLSearchParams();
    if (limit !== undefined) qs.set('limit', String(limit));
    if (offset !== undefined) qs.set('offset', String(offset));
    const q = qs.toString();
    return this.request('GET', `/api/v1/projects/${encodeURIComponent(projectId)}/content/assets${q.length > 0 ? `?${q}` : ''}`);
  }

  /** GET one asset record with its versions (never bytes). */
  contentAsset(projectId: string, assetId: string): Promise<BackendResponse> {
    return this.request('GET', `/api/v1/projects/${encodeURIComponent(projectId)}/content/assets/${encodeURIComponent(assetId)}`);
  }

  /** GET the bounded content integrity report. */
  contentIntegrity(projectId: string, page: { limit?: number; offset?: number; problems?: boolean } = {}): Promise<BackendResponse> {
    const q = [page.limit !== undefined ? `limit=${page.limit}` : '', page.offset !== undefined ? `offset=${page.offset}` : '', page.problems === true ? 'problems=true' : ''].filter((x) => x.length > 0).join('&');
    return this.request('GET', `/api/v1/projects/${encodeURIComponent(projectId)}/content/integrity${q.length > 0 ? `?${q}` : ''}`);
  }

  /** POST "check files": the catalog brought in step with the game folder, then the integrity report (paged like it). */
  checkFiles(projectId: string, page: { limit?: number; offset?: number; problems?: boolean } = {}): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/content/files/check`, page);
  }

  /** GET one bounded content job (job_not_found / job_expired). */
  /** Start "Bake lighting" of a scene in the project's editor (202 with its jobId). */
  bakeLighting(projectId: string, sceneId: string, far: boolean, near: boolean): Promise<BackendResponse> {
    return this.request('POST', `/api/v1/projects/${encodeURIComponent(projectId)}/lighting/bake`, { sceneId, ...(far ? { far } : {}), ...(near ? { near } : {}) });
  }

  /** A lighting bake's state. */
  bakeLightingJob(projectId: string, jobId: string): Promise<BackendResponse> {
    return this.request('GET', `/api/v1/projects/${encodeURIComponent(projectId)}/lighting/bake/${encodeURIComponent(jobId)}`);
  }

  contentJob(projectId: string, jobId: string): Promise<BackendResponse> {
    return this.request('GET', `/api/v1/projects/${encodeURIComponent(projectId)}/content/jobs/${encodeURIComponent(jobId)}`);
  }

  // ---- Thirdlight Studio ---------------------------------------------------

  private studioRoute(method: string, projectId: string, what: string, body?: unknown, timeoutMs = this.timeoutMs): Promise<BackendResponse> {
    return this.request(method, `/api/v1/projects/${encodeURIComponent(projectId)}/studio${what}`, body, method === 'GET', timeoutMs);
  }

  /** GET what is known of the assets Studio made for the project (`studio: null`: none is set up). */
  studio(projectId: string): Promise<BackendResponse> {
    return this.studioRoute('GET', projectId, '');
  }

  /** POST a look for what is out of date, waiting up to `wait` seconds for it; `again`: these made once more. */
  studioLook(projectId: string, wait: number, again?: readonly string[]): Promise<BackendResponse> {
    return this.studioRoute('POST', projectId, '/look', { wait, ...(again !== undefined ? { again } : {}) }, this.timeoutMs + wait * 1000);
  }

  /** POST keep these as they are, or offer them again. */
  studioLeave(projectId: string, paths: readonly string[], leave: boolean): Promise<BackendResponse> {
    return this.studioRoute('POST', projectId, '/leave', { paths, leave });
  }

  /** POST bring these up to date (their files are fetched, converted and encoded before the answer). */
  studioUpdate(projectId: string, paths: readonly string[], anyway: readonly string[]): Promise<BackendResponse> {
    return this.studioRoute('POST', projectId, '/update', { paths, anyway }, this.convertMs);
  }

  /** GET what is saved in Studio, and what of it the project has. */
  studioSaved(projectId: string): Promise<BackendResponse> {
    return this.studioRoute('GET', projectId, '/saved');
  }

  /** POST bring in what is saved there, set up, and into a scene at `place` if asked (Studio makes it before the answer). */
  studioAdd(projectId: string, what: { readonly name: string; readonly folder?: unknown; readonly place?: unknown }): Promise<BackendResponse> {
    return this.studioRoute('POST', projectId, '/add', what, this.convertMs);
  }

  /** POST what an asset is made by, with everything that can be set about it. */
  studioOpen(projectId: string, path: string): Promise<BackendResponse> {
    return this.studioRoute('POST', projectId, '/open', { path });
  }

  /** POST make an asset by a changed recipe and put it in the place of the one in the project. */
  studioChange(projectId: string, change: { readonly path: string; readonly recipe: StudioRecipe; readonly version: number | null; readonly keep?: StudioKeep; readonly anyway: boolean }): Promise<BackendResponse> {
    return this.studioRoute('POST', projectId, '/change', change, this.convertMs);
  }
}

/**
 * Generate a `requestId` (`req-` + 32 hex) from Web Crypto
 * (the global `crypto`, not a Node builtin). Falls back to a non-CSPRNG
 * source only if Web Crypto is unavailable (still 128 random bits).
 */
export function makeRequestId(): string {
  const bytes = new Uint8Array(16);
  const cryptoObj: { getRandomValues?: (a: Uint8Array) => Uint8Array } | undefined =
    (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (cryptoObj?.getRandomValues) {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return `req-${hex}`;
}