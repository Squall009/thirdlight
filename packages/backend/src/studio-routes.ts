/**
 * The routes about Thirdlight Studio (`studio.ts`): the server's setting,
 * and what of a project's assets came from there, what is out of date, and
 * bringing it up to date. An editor and an agent use the same ones.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';

import { STUDIO_LOOK_WAIT_MAX_SECONDS, parseStrictJsonBytes, sessionError, type SessionError } from '@thirdlight/protocol';
import { isPlainObject } from '@thirdlight/shared';

import { methodNotAllowed, readBody, sendError, sendJson } from './http';
import type { Studio } from './studio';
import type { StudioAnswer, StudioRefusal } from './studio-client';

export interface StudioRoutesDeps {
  readonly studio: Studio;
  readonly requireAuth: (req: IncomingMessage, projectId: string, adminOnly: boolean) => SessionError | null;
}

/** Studio away, or not to be understood, is no fault of the request; what it refuses is about the state things are in. */
const CLASS_OF: Readonly<Record<StudioRefusal['code'], SessionError['cls']>> = { studio_unavailable: 'unavailable', studio_unsupported: 'unavailable', studio_damaged: 'unavailable', studio_refused: 'conflict' };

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
    const [what, digest] = rest;
    const expected = what === undefined || what === 'files' ? 'GET' : 'POST';
    if ((req.method ?? 'GET') !== expected) return methodNotAllowed(res, expected);
    // GET …/studio — what there is to say (null: no Studio is set up)
    if (what === undefined) return sendJson(res, 200, { ok: true, studio: studio.view(projectId) });
    // GET …/studio/files/:digest — a new file of an asset that is out of date, to look at before it is taken
    if (what === 'files') return newFile(res, projectId, digest ?? '');
    const body = await bodyOf(req, res);
    if (body === null) return;
    // POST …/studio/look {wait?, again?} — look for what is out of date now
    if (what === 'look') return look(res, projectId, body);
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

  const newFile = async (res: ServerResponse, projectId: string, digest: string): Promise<void> => {
    const r = await studio.newFile(projectId, digest);
    if (r === null) return sendError(res, sessionError('blob_missing', 'not_found', 'no asset of this project has such a new file'));
    if (!r.ok) return refuse(res, r);
    res.statusCode = 200;
    res.setHeader('content-type', 'application/octet-stream');
    // The address names the bytes.
    res.setHeader('cache-control', 'private, max-age=86400, immutable');
    res.end(r.value);
  };

  return { setting, project };
}
