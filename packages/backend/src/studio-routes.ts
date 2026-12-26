/**
 * The routes about Thirdlight Studio (`studio.ts`): the server's setting,
 * what of a project's assets came from there, what is out of date and
 * bringing it up to date, changing one from here, and adding what is saved
 * there. An editor and an agent use the same ones.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

import { isValidSourcePath } from '@thirdlight/project-model/content-helpers';
import { STUDIO_LOOK_WAIT_MAX_SECONDS, parseStrictJsonBytes, sessionError, type SessionError } from '@thirdlight/protocol';
import { isPlainObject } from '@thirdlight/shared';

import { methodNotAllowed, readBody, sendError, sendJson } from './http';
import type { Studio } from './studio';
import type { StudioAddRequest } from './studio-add';
import { recipeOf, type StudioAnswer, type StudioRefusal } from './studio-client';

export interface StudioRoutesDeps {
  readonly studio: Studio;
  readonly requireAuth: (req: IncomingMessage, projectId: string, adminOnly: boolean) => SessionError | null;
}

/** Changing one asset from here, a request each. */
const CHANGING = ['open', 'shape', 'make', 'change'] as const;
/** What there is to read below `/api/v1/projects/:projectId/studio`: what is saved there, and files, by digest or by name. */
const READS: Readonly<Record<string, number>> = { saved: 1, files: 2, pictures: 2 };
/** What a project's Studio is asked to do, each a POST below the same. */
const ACTIONS: readonly string[] = ['look', 'leave', 'update', 'add', ...CHANGING];
/** Whether there is a route of a project's Studio at `rest`, the path's parts below the same. */
export const isStudioRoute = (rest: readonly string[]): boolean => rest.length === 0 || rest.length === (READS[rest[0]!] ?? (ACTIONS.includes(rest[0]!) ? 1 : 0));
/** How Studio names what is saved in it. */
const SAVED_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** Studio away, or not to be understood, is no fault of the request; what it refuses is about the state things are in. */
const CLASS_OF: Readonly<Record<StudioRefusal['code'], SessionError['cls']>> = { studio_unavailable: 'unavailable', studio_unsupported: 'unavailable', studio_damaged: 'unavailable', studio_refused: 'conflict' };

/** Where something is to be put (null: it does not say). */
function placeIn(v: unknown): StudioAddRequest['place'] | null {
  if (!isPlainObject(v) || typeof v['sceneId'] !== 'string' || !Array.isArray(v['position'])) return null;
  const at = v['position'] as unknown[];
  return at.length === 3 && at.every((x) => typeof x === 'number' && Number.isFinite(x)) ? { sceneId: v['sceneId'], position: at as [number, number, number] } : null;
}

export function makeStudioRoutes({ studio, requireAuth }: StudioRoutesDeps) {
  const refuse = (res: ServerResponse, r: StudioRefusal): void => sendError(res, sessionError(r.code, CLASS_OF[r.code], r.message));
  const answer = <T>(res: ServerResponse, r: StudioAnswer<T>, body: (value: T) => Record<string, unknown>): void => (r.ok ? sendJson(res, 200, { ok: true, ...body(r.value) }) : refuse(res, r));
  const bad = (res: ServerResponse, path: string, message: string): null => (sendError(res, sessionError('field_value', 'validation', message, { path })), null);

  /** The request's body, an object (null: it was answered). */
  const bodyOf = async (req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | null> => {
    const read = await readBody(req);
    if (!read.ok) return sendError(res, read.error), null;
    if (read.bytes.length === 0) return {};
    const parsed = parseStrictJsonBytes(read.bytes);
    return parsed.ok && isPlainObject(parsed.value) ? parsed.value : bad(res, '', 'the body must be a JSON object');
  };
  const pathsIn = (res: ServerResponse, body: Record<string, unknown>, field: string, required = true): readonly string[] | undefined | null => {
    const v = body[field];
    if (v === undefined && !required) return undefined;
    return Array.isArray(v) && (v.length > 0 || !required) && v.every((x) => typeof x === 'string') ? (v as string[]) : bad(res, `/${field}`, `${field} must list assets by "path", as the project's Studio list names them`);
  };

  /** GET, PUT /api/v1/studio {url} — where Thirdlight Studio is, for every project of this server (the owner's). */
  const setting = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'PUT') return methodNotAllowed(res, 'GET or PUT');
    const refused = requireAuth(req, '', true);
    if (refused !== null) return sendError(res, refused);
    if (method === 'GET') return sendJson(res, 200, { ok: true, studio: studio.setting() });
    const body = await bodyOf(req, res);
    if (body === null) return;
    const url = body['url'];
    if (url !== null && typeof url !== 'string') return void bad(res, '/url', 'url must be the address of Thirdlight Studio, or null for none');
    answer(res, await studio.set(url), (s) => ({ studio: s }));
  };

  /** The project routes below `/api/v1/projects/:projectId/studio`. */
  const project = async (req: IncomingMessage, res: ServerResponse, projectId: string, rest: readonly string[]): Promise<void> => {
    const refused = requireAuth(req, projectId, false);
    if (refused !== null) return sendError(res, refused);
    const [what, named] = rest;
    const expected = what === undefined || READS[what] !== undefined ? 'GET' : 'POST';
    if ((req.method ?? 'GET') !== expected) return methodNotAllowed(res, expected);
    // GET …/studio — what there is to say (null: no Studio is set up)
    if (what === undefined) return sendJson(res, 200, { ok: true, studio: studio.view(projectId) });
    // GET …/studio/files/:digest — a new file of an asset that is out of date, to look at before it is taken
    if (what === 'files') return newFile(res, projectId, named ?? '');
    // GET …/studio/saved — what is saved in Studio, and what of it is here already
    if (what === 'saved') return answer(res, await studio.shelf(projectId), (shelf) => ({ shelf }));
    // GET …/studio/pictures/:name — a small picture of one of those
    if (what === 'pictures') return picture(res, named ?? '');
    const body = await bodyOf(req, res);
    if (body === null) return;
    // POST …/studio/look {wait?, again?} — look for what is out of date now
    if (what === 'look') return look(res, projectId, body);
    if (what === 'add') return add(res, projectId, body);
    const changing = CHANGING.find((c) => c === what);
    if (changing !== undefined) return recipe(res, projectId, changing, body);
    const paths = pathsIn(res, body, 'paths');
    if (paths === null || paths === undefined) return;
    // POST …/studio/leave {paths, leave} — keep assets as they are, or not any more
    if (what === 'leave') {
      if (typeof body['leave'] !== 'boolean') return void bad(res, '/leave', 'leave must be true or false');
      return answer(res, await studio.leave(projectId, paths, body['leave']), (view) => ({ studio: view }));
    }
    // POST …/studio/update {paths, anyway?} — bring assets up to date
    const anyway = pathsIn(res, body, 'anyway', false);
    if (anyway === null) return;
    answer(res, await studio.update(projectId, { paths, ...(anyway !== undefined ? { anyway } : {}) }), (report) => ({ update: report }));
  };

  const look = async (res: ServerResponse, projectId: string, body: Record<string, unknown>): Promise<void> => {
    const again = pathsIn(res, body, 'again', false);
    if (again === null) return;
    const wait = body['wait'] ?? 0;
    if (typeof wait !== 'number' || !(wait >= 0 && wait <= STUDIO_LOOK_WAIT_MAX_SECONDS)) return void bad(res, '/wait', `wait must be 0 to ${STUDIO_LOOK_WAIT_MAX_SECONDS} seconds`);
    if (again !== undefined) {
      const r = await studio.again(projectId, again);
      if (!r.ok) return refuse(res, r);
    }
    const done = studio.look(projectId);
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (wait > 0) await Promise.race([done, new Promise<void>((go) => (timer = setTimeout(go, wait * 1000)))]).finally(() => clearTimeout(timer));
    sendJson(res, 200, { ok: true, studio: studio.view(projectId) });
  };

  /** Changing one asset (`path`: its receipt): its settings, how it looks by a changed recipe, and taking that. */
  const recipe = async (res: ServerResponse, projectId: string, what: (typeof CHANGING)[number], body: Record<string, unknown>): Promise<void> => {
    const { path, scenes, version, keep, anyway } = body;
    if (typeof path !== 'string') return void bad(res, '/path', 'path must name an asset, as the project\'s Studio list names it');
    // POST …/studio/open {path} — what the asset is made by, and what can be set about it
    if (what === 'open') return answer(res, await studio.open(projectId, path), (opened) => ({ opened }));
    const changed = recipeOf(body['recipe']);
    if (changed === null) return void bad(res, '/recipe', 'recipe must be a whole recipe, as "open" answers it, with other values in it');
    // POST …/studio/shape {path, recipe, scenes?} — its rough shape at once, a model file: what these scenes show of it (204: nothing), else all of it by itself
    if (what === 'shape') {
      if (scenes !== undefined && !(Array.isArray(scenes) && scenes.every((x) => typeof x === 'string'))) return void bad(res, '/scenes', 'scenes must list scenes by their ids');
      const r = await studio.shape(projectId, path, changed, (scenes as string[] | undefined) ?? null);
      if (!r.ok) return refuse(res, r);
      if (r.value !== null) return sendModel(res, r.value, 'no-store');
      res.statusCode = 204;
      return void res.end();
    }
    // POST …/studio/make {path, recipe} — the finished asset; its files are read by their digests
    if (what === 'make') return answer(res, await studio.make(projectId, path, changed), (made) => ({ made }));
    // POST …/studio/change {path, recipe, version, keep?, anyway?} — take it into the project, and save the recipe in Studio
    if (version !== null && typeof version !== 'number') return void bad(res, '/version', 'version must be the version "open" answered, or null for a recipe that is not saved in Studio');
    if (keep !== undefined && keep !== 'studio' && keep !== 'game') return void bad(res, '/keep', 'keep must be "studio" (the change is every game\'s) or "game" (this project\'s alone)');
    answer(res, await studio.change(projectId, { path, recipe: changed, version, ...(keep !== undefined ? { keep } : {}), anyway: anyway === true }), (report) => ({ update: report }));
  };

  /** POST …/studio/add {name, folder?, place?: {sceneId, position}} — bring in what is saved in Studio, set up, and put it into a scene at once if asked. */
  const add = async (res: ServerResponse, projectId: string, body: Record<string, unknown>): Promise<void> => {
    const { name, folder, place } = body;
    if (typeof name !== 'string' || !SAVED_NAME.test(name)) return void bad(res, '/name', 'name must be what the asset is saved as in Thirdlight Studio');
    if (folder !== undefined && !isValidSourcePath(folder)) return void bad(res, '/folder', 'folder must name a folder of the game folder, e.g. assets/props');
    const where = place === undefined ? undefined : placeIn(place);
    if (where === null) return void bad(res, '/place', 'place must be {sceneId, position: [x, y, z]}');
    answer(res, await studio.add(projectId, { name, ...(folder !== undefined ? { folder } : {}), ...(where !== undefined ? { place: where } : {}) }), (added) => ({ added }));
  };

  const send = (res: ServerResponse, bytes: Uint8Array, cache: string, type: string): void => {
    res.statusCode = 200;
    res.setHeader('content-type', type);
    res.setHeader('cache-control', cache);
    res.end(bytes);
  };
  const sendModel = (res: ServerResponse, bytes: Uint8Array, cache: string): void => send(res, bytes, cache, 'application/octet-stream');

  const picture = async (res: ServerResponse, name: string): Promise<void> => {
    const r = SAVED_NAME.test(name) ? await studio.picture(name) : null;
    if (r === null || (!r.ok && r.status === 404)) return sendError(res, sessionError('blob_missing', 'not_found', 'Thirdlight Studio has no picture of that'));
    if (!r.ok) return refuse(res, r);
    // Whoever asks says which version it is of, so another picture has another address.
    send(res, r.value, 'private, max-age=86400', 'image/webp');
  };

  const newFile = async (res: ServerResponse, projectId: string, digest: string): Promise<void> => {
    const r = await studio.newFile(projectId, digest);
    if (r === null) return sendError(res, sessionError('blob_missing', 'not_found', 'no asset of this project has such a new file'));
    if (!r.ok) return refuse(res, r);
    // The address names the bytes.
    sendModel(res, r.value, 'private, max-age=86400, immutable');
  };

  return { setting, project };
}
