/**
 * A project's voxel worlds over HTTP: the world's manifest and region files
 * (GET), each region file read by byte range, and the voxel world commands
 * the command route hands over (`editVoxels`, `writeKitTestScene`), applied
 * by the workspace through the project's undo timeline (the project's `undo`
 * and `redo` step strokes too: session-routes.ts). Clients never write files; they read ranges and re-read the
 * chunks a command answers changed.
 *
 * Region files are served with their entity tag (the hash of the bytes the
 * workspace last wrote): `If-Match` with another tag is refused (412), so a
 * client that wants a table and its chunks from one version of a file can
 * have that. One `bytes=` range per request (what the chunk source sends);
 * anything else gets the whole file, as RFC 9110 lets a server do.
 *
 * A world's large plants (`…/plants`) are answered as a page draws them:
 * the generated lists with the overrides applied, by tile; a change's feed
 * names the tiles whose plants changed, read again by `?tiles=`.
 *
 * A world's far cache (the far field's nodes, rebuilt by the workspace on
 * every change and built whole when missing) is served the same way under
 * `…/layers/focus` tells a layered world's compile where the Scene view looks;
 * `…/far`: its manifest and files, each file by range (`?settle=` says
 * whether the changes it waits for are built first); `…/far/bake` pauses,
 * resumes or cancels the world's far build and fine bake (the bake level is
 * the scene's).
 *
 * Play reads the same worlds on the preview origin under its play's
 * locator (`reads`, see preview-routes.ts): the locator is the permission
 * there, as for the play's other files, and no token reaches that origin.
 */
import { closeSync, createReadStream, fstatSync, openSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseStrictJsonBytes, sessionError, statusFor, type SessionError, type VoxelsChangedPayload } from '@thirdlight/protocol';
import { farLater, heldMaterialIds, parsePlantTilesQuery, plantTilesAnswer, VOXEL_QUERY_OP, type VoxelCommandApplied, type VoxelCommandResult, type VoxelQueryResult, type VoxelWorlds } from '@thirdlight/workspace';

import type { Problem } from './backend';
import { readBody } from './http';

export interface VoxelRoutesContext {
  readonly worlds: VoxelWorlds;
  readonly requireAuth: (req: IncomingMessage, projectId: string, adminOnly: boolean) => SessionError | null;
  readonly sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  readonly sendError: (res: ServerResponse, error: SessionError, statusOverride?: number) => void;
  readonly recordProblem: (projectId: string, source: Problem['source'], code: string, message: string) => void;
  /** A command applied (not an answer repeated for a request id seen before): the editor's feed tells open views. */
  readonly onApplied?: (projectId: string, change: VoxelsChangedPayload) => void;
  /** Applies a voxel command (the project's undo timeline, which records the stroke; default the worlds themselves). */
  readonly run?: (projectId: string, envelope: Record<string, unknown>) => Promise<VoxelCommandResult>;
  /** A world's folder (null: no such project, or not a world name): where its plant files are read from. */
  readonly worldDir?: (projectId: string, world: string) => string | null;
  /** The project's folder (null: no such project): where its worlds' held material ids are read from. */
  readonly projectDir?: (projectId: string) => string | null;
  /** Answers `queryVoxels` (the reads of the project's worlds; none: the op is refused). */
  readonly query?: (projectId: string, args: unknown) => Promise<VoxelQueryResult>;
  /** The project commands a voxel op ran with it (a world's rename pointing its objects at the new name): each on the project's change feed. */
  readonly onScenes?: (projectId: string, results: NonNullable<VoxelCommandApplied['scenes']>, origin: unknown) => void;
}

/** The single byte range a `Range` header asks for, against a file of `size` bytes. */
export function parseByteRange(header: string | undefined, size: number): { kind: 'whole' } | { kind: 'range'; start: number; end: number } | { kind: 'unsatisfiable' } {
  if (header === undefined) return { kind: 'whole' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (m === null || (m[1] === '' && m[2] === '')) return { kind: 'whole' };
  if (m[1] === '') {
    // A suffix: the last N bytes.
    const n = Number(m[2]);
    if (n === 0) return { kind: 'unsatisfiable' };
    return size === 0 ? { kind: 'unsatisfiable' } : { kind: 'range', start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === '' ? size - 1 : Math.min(size - 1, Number(m[2]));
  if (!Number.isSafeInteger(start) || start >= size) return { kind: 'unsatisfiable' };
  if (end < start) return { kind: 'whole' };
  return { kind: 'range', start, end };
}

/** The envelope's origin as the feed names it (the workspace refused a malformed one; the route bound a browser origin to its session). */
function originOf(v: unknown): VoxelsChangedPayload['origin'] {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as VoxelsChangedPayload['origin']) : null;
}

/** The most bytes of looks a light bake takes: every preset's lamps and materials in one request. */
const LIGHT_BODY_MAX = 32 * 1024 * 1024;

export function makeVoxelRoutes(ctx: VoxelRoutesContext) {
  const { worlds, requireAuth, sendJson, sendError, recordProblem, onApplied } = ctx;
  const run = ctx.run ?? ((projectId: string, envelope: Record<string, unknown>) => worlds.command(projectId, envelope));

  /** Tells the editor's feed what a voxel change (a stroke, or the project's undo or redo of one) changed. */
  const applied = (projectId: string, r: VoxelCommandApplied, origin: unknown): void => {
    onApplied?.(projectId, { op: r.op, world: r.world, before: r.before, revision: r.revision, chunks: r.chunks, ...(r.reread !== undefined ? { reread: r.reread } : {}), box: r.box, parts: r.parts, materialSwaps: r.materialSwaps, files: r.files, ...(r.grids !== undefined ? { grids: r.grids } : {}), ...(r.water !== undefined ? { water: { box: r.water.box, parts: r.water.parts, chunks: r.water.chunks } } : {}), ...(r.plantTiles !== undefined && r.plantTiles.length > 0 ? { plantTiles: r.plantTiles } : {}), requestId: r.requestId, origin: originOf(origin) });
  };

  /** The manifest and the region files with their tags (the caller checked who may read them). */
  const sendInfo = async (res: ServerResponse, projectId: string, world: string): Promise<void> => {
    const r = await worlds.info(projectId, world);
    if (!r.ok) sendJson(res, statusFor(r.error.cls), r);
    else sendJson(res, 200, r);
  };

  /** A region file of the world grid or of structure grid `grid`, whole or one byte range (the caller checked who may read it). */
  const sendRegion = async (req: IncomingMessage, res: ServerResponse, projectId: string, world: string, file: string, grid?: number, props = false): Promise<void> => {
    sendFile(req, res, await worlds.regionFile(projectId, world, file, grid, props), file);
  };

  /**
   * The world's large plants, overrides applied, by the tile each stands in (`tiles`: the query's `tx,tz;…`, each
   * answered; absent: every tile holding one): what a page draws. The caller checked who may read them.
   */
  const sendPlants = (res: ServerResponse, projectId: string, world: string, tiles: string | undefined, names = false): void => {
    const dir = ctx.worldDir?.(projectId, world) ?? null;
    if (dir === null) return sendError(res, sessionError('invalid_request', 'not_found', `no voxel world ${world}`), 404);
    const only = tiles === undefined ? undefined : parsePlantTilesQuery(tiles);
    if (only === null) return sendError(res, sessionError('invalid_request', 'validation', 'tiles is tx,tz;tx,tz…'));
    sendJson(res, 200, plantTilesAnswer(dir, world, only, names));
  };

  /**
   * The far cache's manifest and files with their tags (the caller checked who may read them). `settle`: the query's
   * `settle` field, what is built first of the changes it waits for (absent: all of them).
   */
  const sendFarInfo = async (res: ServerResponse, projectId: string, world: string, settle: string | undefined): Promise<void> => {
    if (settle !== undefined && settle !== 'unheld' && settle !== 'never') return sendError(res, sessionError('invalid_request', 'validation', 'settle is unheld or never (absent: what the far cache waits for is built first)', { path: '/settle' }));
    const r = await worlds.farInfo(projectId, world, settle ?? 'always');
    // A cache being built, or waiting for an edit mode to be left, is not a failure: 202 (the client asks again), so a
    // page's console stays clean meanwhile.
    sendJson(res, r.ok ? 200 : farLater(r.error) ? 202 : statusFor(r.error.cls), r);
  };

  /** A far cache file (`L<level>/<name>`), whole or one byte range (the caller checked who may read it). */
  const sendFarFile = async (req: IncomingMessage, res: ServerResponse, projectId: string, world: string, level: string, file: string): Promise<void> => {
    sendFile(req, res, await worlds.farFile(projectId, world, level, file), `${level}/${file}`);
  };

  /** The world's baked far light: its bakes and the one running (the caller checked who may read it). */
  const sendLightInfo = async (res: ServerResponse, projectId: string, world: string): Promise<void> => {
    const r = await worlds.light.info(projectId, world);
    sendJson(res, r.ok ? 200 : statusFor(r.error.cls), r);
  };

  /** A tile of the world's baked light (the caller checked who may read it). */
  const sendLightFile = async (req: IncomingMessage, res: ServerResponse, projectId: string, world: string, file: string): Promise<void> => {
    sendFile(req, res, await worlds.light.file(projectId, world, file), file);
  };

  /** A world file the workspace answered for, whole or one byte range, with its tag. */
  const sendFile = (req: IncomingMessage, res: ServerResponse, r: Awaited<ReturnType<VoxelWorlds['regionFile']>>, file: string): void => {
    if (!r.ok) {
      sendJson(res, statusFor(r.error.cls), r);
      return;
    }
    const tag = `"${r.etag}"`;
    const ifMatch = req.headers['if-match'];
    if (typeof ifMatch === 'string' && ifMatch.trim() !== '*' && !ifMatch.split(',').some((t) => t.trim() === tag)) {
      res.writeHead(412, { etag: tag, 'cache-control': 'no-cache' }).end();
      return;
    }
    // Opened in the same tick the tag was read: a command's replace of the file cannot fall between them.
    let fd: number;
    try {
      fd = openSync(r.path, 'r');
    } catch {
      sendError(res, sessionError('invalid_request', 'not_found', `region ${file} is gone`), 404);
      return;
    }
    const size = fstatSync(fd).size;
    const range = parseByteRange(typeof req.headers.range === 'string' ? req.headers.range : undefined, size);
    const headers = { etag: tag, 'accept-ranges': 'bytes', 'content-type': 'application/octet-stream', 'cache-control': 'no-cache' };
    if (range.kind === 'unsatisfiable') {
      closeSync(fd);
      res.writeHead(416, { ...headers, 'content-range': `bytes */${size}` }).end();
      return;
    }
    const start = range.kind === 'range' ? range.start : 0;
    const end = range.kind === 'range' ? range.end : size - 1;
    res.writeHead(range.kind === 'range' ? 206 : 200, { ...headers, 'content-length': String(Math.max(0, end - start + 1)), ...(range.kind === 'range' ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}) });
    if (size === 0) {
      closeSync(fd);
      res.end();
      return;
    }
    createReadStream('', { fd, start, end, autoClose: true }).pipe(res);
  };

  /** GET …/voxels/:world — the manifest and the region files with their tags. */
  const info = async (req: IncomingMessage, res: ServerResponse, projectId: string, world: string): Promise<void> => {
    const auth = requireAuth(req, projectId, false);
    if (auth !== null) sendError(res, auth);
    else await sendInfo(res, projectId, world);
  };

  /** GET …/voxels/:world/regions/:file (and …/grids/:grid/regions/:file, a structure grid's; `props/` for a lattice's prop overlay) — a region file, whole or one byte range. */
  const region = async (req: IncomingMessage, res: ServerResponse, projectId: string, world: string, file: string, grid?: number, props = false): Promise<void> => {
    const auth = requireAuth(req, projectId, false);
    if (auth !== null) sendError(res, auth);
    else await sendRegion(req, res, projectId, world, file, grid, props);
  };

  /** GET …/voxels/:world/plants[?tiles=tx,tz;…] — the world's large plants by tile, overrides applied. */
  const plants = (req: IncomingMessage, res: ServerResponse, projectId: string, world: string, tiles: string | undefined): void => {
    const auth = requireAuth(req, projectId, false);
    if (auth !== null) sendError(res, auth);
    // The editor's read names each plant and the hand edits there (its Plants rail); Play's locator is never told.
    else sendPlants(res, projectId, world, tiles, true);
  };

  /**
   * GET …/voxel-ids — every material id the cells of the project's worlds hold, recorded or not (ascending): what a new
   * voxel material's free id must also avoid.
   */
  const heldIds = (req: IncomingMessage, res: ServerResponse, projectId: string): void => {
    const auth = requireAuth(req, projectId, false);
    if (auth !== null) return sendError(res, auth);
    const dir = ctx.projectDir?.(projectId) ?? null;
    if (dir === null) return sendError(res, sessionError('invalid_request', 'not_found', `no project ${projectId}`), 404);
    sendJson(res, 200, { ok: true, ids: [...heldMaterialIds(dir)].sort((a, b) => a - b) });
  };

  /** GET …/voxels/:world/far[?settle=unheld|never] — the far cache's manifest and files with their tags. */
  const farInfo = async (req: IncomingMessage, res: ServerResponse, projectId: string, world: string, settle: string | undefined): Promise<void> => {
    const auth = requireAuth(req, projectId, false);
    if (auth !== null) sendError(res, auth);
    else await sendFarInfo(res, projectId, world, settle);
  };

  /** GET …/voxels/:world/far/:level/:file — a far cache file, whole or one byte range. */
  const farRegion = async (req: IncomingMessage, res: ServerResponse, projectId: string, world: string, level: string, file: string): Promise<void> => {
    const auth = requireAuth(req, projectId, false);
    if (auth !== null) sendError(res, auth);
    else await sendFarFile(req, res, projectId, world, level, file);
  };

  /**
   * POST …/voxels/:world/far/bake {run} | {cancel: true} — pauses (false) or resumes (true) the world's far work, its
   * whole far build and its fine bake, or cancels a whole build under way (its folder removed; paused until resumed).
   * Background jobs, not the project's state (the bake level itself is the scene's, set by its commands); answers the
   * far info with its state.
   */
  const farBake = async (req: IncomingMessage, res: ServerResponse, projectId: string, world: string): Promise<void> => {
    const auth = requireAuth(req, projectId, false);
    if (auth !== null) return sendError(res, auth);
    const body = await readBody(req);
    if (!body.ok) return sendError(res, body.error);
    const strict = parseStrictJsonBytes(body.bytes);
    const asked = strict.ok ? (strict.value as { run?: unknown; cancel?: unknown } | null) : null;
    const action = asked?.cancel === true && asked.run === undefined ? 'cancel' : typeof asked?.run === 'boolean' && asked.cancel === undefined ? (asked.run ? 'resume' : 'pause') : null;
    if (action === null) return sendError(res, sessionError('invalid_request', 'validation', 'the body is {"run": true | false} or {"cancel": true}'));
    const r = await worlds.farBakeControl(projectId, world, action);
    sendJson(res, r.ok ? 200 : farLater(r.error) ? 202 : statusFor(r.error.cls), r);
  };

  /** GET …/voxels/:world/light — the world's baked far light, and …/light/:file — one of its tiles. */
  const lightInfo = async (req: IncomingMessage, res: ServerResponse, projectId: string, world: string, file?: string): Promise<void> => {
    const auth = requireAuth(req, projectId, false);
    if (auth !== null) sendError(res, auth);
    else if (file === undefined) await sendLightInfo(res, projectId, world);
    else await sendLightFile(req, res, projectId, world, file);
  };

  /**
   * POST …/voxels/:world/light {looks, near?} | {cancel: true} | {clear: true, sceneId?, presetId?} — bakes the world's far
   * light (near: and its near light) for the looks sent (as the page's lights and sky are; voxel-light-bakes.ts), stops a bake, or takes bakes
   * away. A background job over derived files, not the project's state; answers the light info at once.
   */
  const lightBake = async (req: IncomingMessage, res: ServerResponse, projectId: string, world: string): Promise<void> => {
    const auth = requireAuth(req, projectId, false);
    if (auth !== null) return sendError(res, auth);
    const body = await readBody(req, LIGHT_BODY_MAX);
    if (!body.ok) return sendError(res, body.error);
    const strict = parseStrictJsonBytes(body.bytes);
    const b = strict.ok ? (strict.value as { looks?: unknown; near?: unknown; cancel?: unknown; clear?: unknown; sceneId?: unknown; presetId?: unknown } | null) : null;
    const word = (v: unknown): v is string | undefined => v === undefined || typeof v === 'string';
    if (b === null || [b.looks !== undefined, b.cancel === true, b.clear === true].filter(Boolean).length !== 1 || !word(b.sceneId) || !word(b.presetId) || (b.near !== undefined && typeof b.near !== 'boolean')) return sendError(res, sessionError('invalid_request', 'validation', 'the body is {"looks": […], "near"?}, {"cancel": true} or {"clear": true, "sceneId"?, "presetId"?}'));
    const r = b.cancel === true ? await worlds.light.cancel(projectId, world) : b.clear === true ? await worlds.light.clear(projectId, world, b.sceneId, b.presetId) : await worlds.light.start(projectId, world, b.looks as Parameters<typeof worlds.light.start>[2], b.near === true);
    sendJson(res, r.ok ? (b.looks !== undefined ? 202 : 200) : statusFor(r.error.cls), r);
  };

  /** `queryVoxels` from the command route: a read, so no revision, history or change feed. */
  const query = async (res: ServerResponse, projectId: string, envelope: Record<string, unknown>): Promise<void> => {
    const extra = Object.keys(envelope).find((k) => !['op', 'projectId', 'args'].includes(k));
    if (extra !== undefined) return sendError(res, sessionError('invalid_request', 'validation', `a query envelope is {op, projectId, args} (not ${extra})`));
    if (envelope.projectId !== projectId) return sendError(res, sessionError('invalid_request', 'validation', 'projectId must be the project of the route'));
    if (ctx.query === undefined) return sendError(res, sessionError('invalid_request', 'validation', 'this backend serves no voxel queries'));
    const r = await ctx.query(projectId, envelope.args);
    sendJson(res, r.ok ? 200 : statusFor(r.error.cls), r);
  };

  /**
   * POST …/voxels/:world/layers/focus {at: [x, z] | null} — where the Scene view looks over a layered world (world
   * cells; null: nowhere): its compile works the chunk columns nearest it first. A hint, not the project's state.
   */
  const layerFocus = async (req: IncomingMessage, res: ServerResponse, projectId: string, world: string): Promise<void> => {
    const auth = requireAuth(req, projectId, false);
    if (auth !== null) return sendError(res, auth);
    const body = await readBody(req);
    if (!body.ok) return sendError(res, body.error);
    const strict = parseStrictJsonBytes(body.bytes);
    const at = strict.ok ? (strict.value as { at?: unknown } | null)?.at : undefined;
    const ok = at === null || (Array.isArray(at) && at.length === 2 && at.every((v) => typeof v === 'number' && Number.isFinite(v)));
    if (!ok) return sendError(res, sessionError('invalid_request', 'validation', 'the body is {"at": [x, z] | null} (world cells)'));
    await worlds.layers.focus(projectId, world, at as [number, number] | null);
    sendJson(res, 200, { ok: true });
  };

  /** GET …/voxels/:world/layers — the world's stack (null: no stack yet) and its compile's progress: what the Layers panel lists. */
  const layerStack = async (req: IncomingMessage, res: ServerResponse, projectId: string, world: string): Promise<void> => {
    const auth = requireAuth(req, projectId, false);
    if (auth !== null) return sendError(res, auth);
    const r = await worlds.layers.stack(projectId, world);
    sendJson(res, r.ok ? 200 : statusFor(r.error.cls), r);
  };

  /**
   * POST …/voxels/:world/layers/select {layer: id | null} — the layer the editor's brush targets: the compile keeps the
   * composite below it cached. A hint, not the project's state.
   */
  const layerSelect = async (req: IncomingMessage, res: ServerResponse, projectId: string, world: string): Promise<void> => {
    const auth = requireAuth(req, projectId, false);
    if (auth !== null) return sendError(res, auth);
    const body = await readBody(req);
    if (!body.ok) return sendError(res, body.error);
    const strict = parseStrictJsonBytes(body.bytes);
    const layer = strict.ok ? (strict.value as { layer?: unknown } | null)?.layer : undefined;
    if (!(layer === null || (typeof layer === 'number' && Number.isInteger(layer) && layer >= 0))) return sendError(res, sessionError('invalid_request', 'validation', 'the body is {"layer": id | null}'));
    await worlds.layers.select(projectId, world, layer);
    sendJson(res, 200, { ok: true });
  };

  /**
   * GET …/voxels/:world/layers/biome?x&z[&layer] — what the world's biome layer (`layer`, else its topmost one on)
   * does at world column (x, z) (cells): the biome there, the rule that won and why the earlier ones did not. A read.
   */
  const layerBiome = async (req: IncomingMessage, res: ServerResponse, projectId: string, world: string, query: ReadonlyMap<string, string>): Promise<void> => {
    const auth = requireAuth(req, projectId, false);
    if (auth !== null) return sendError(res, auth);
    const int = (k: string): number | null => {
      const v = query.get(k);
      return v !== undefined && /^-?\d{1,9}$/.test(v) ? Number(v) : null;
    };
    const x = int('x');
    const z = int('z');
    const layer = query.has('layer') ? int('layer') : undefined;
    if (x === null || z === null || layer === null || (layer !== undefined && layer < 0)) return sendError(res, sessionError('invalid_request', 'validation', 'the query is x and z (world cells, integers) and an optional layer id'));
    const r = await worlds.layers.probe(projectId, world, x, z, layer);
    sendJson(res, r.ok ? 200 : statusFor(r.error.cls), r);
  };

  /** A voxel world command from the command route (envelope already parsed as strict JSON); the voxel query is answered beside them. */
  const command = async (res: ServerResponse, projectId: string, envelope: Record<string, unknown>): Promise<void> => {
    if (envelope.op === VOXEL_QUERY_OP) return query(res, projectId, envelope);
    const r = await run(projectId, envelope);
    if (r.ok) {
      if (!r.duplicated && r.scenes !== undefined && r.scenes.length > 0) ctx.onScenes?.(projectId, r.scenes, envelope.origin);
      sendJson(res, 200, r);
      if (!r.duplicated) for (const a of [r, ...(r.followed ?? [])]) applied(projectId, a, envelope.origin);
      return;
    }
    if (r.error.code !== 'no_change') recordProblem(projectId, 'command', r.error.code, `${String(envelope.op)}: ${r.error.message}`);
    sendJson(res, statusFor(r.error.cls), r);
  };

  return { info, region, plants, heldIds, farInfo, farRegion, farBake, lightInfo, lightBake, layerFocus, layerStack, layerSelect, layerBiome, command, applied, reads: { info: sendInfo, region: sendRegion, plants: sendPlants, farInfo: sendFarInfo, farFile: sendFarFile, lightInfo: sendLightInfo, lightFile: sendLightFile } };
}
