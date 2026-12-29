import { type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyLocatorPath, isContentId, redactContentId, sessionError, type SessionError } from '@thirdlight/protocol';
import { type BackendConfig } from './config';
import { decodersNeeded } from '@thirdlight/exporter';
import { isFileArtifact, PlayContentStore, type PlayContentSet, type PlayFileArtifact, type PlayServed } from './play-content';
import { BlobChangedError, type OpenBlobResult } from '@thirdlight/workspace';
import { etagMatches, KEPT_FOR_GOOD_S, sendFileBytes, sendText } from './http-send';
import { parsePlayBuildPath, type PlayBuildCache } from './play-build';
import { EDITOR_BUILD_PREFIX, type StaticFolder } from './static-folder';

import { hex } from './util';
import { playConnectSources, type PlayNetConfig } from './static-routes';

export interface PreviewRoutesContext {
  readonly config: BackendConfig;
  readonly logStartup: (message: string) => void;
  readonly playContent: PlayContentStore;
  readonly sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  readonly parseQuery: (qs: string) => Map<string, string>;
  readonly serveStatic: (res: ServerResponse, folder: StaticFolder, urlPath: string) => void;
  /** The editor's built files (its page names their build) and the preview origin's own. */
  readonly editorFiles: StaticFolder;
  readonly previewFiles: StaticFolder;
  readonly previewCsp: (nonce?: string, allowEval?: boolean, connect?: readonly string[]) => string;
  readonly locatorBaseHeaders: (res: ServerResponse) => void;
  readonly previewTemplate: () => string;
  readonly previewShellHtml: (playSessionId: string, contentId: string, nonce: string, roots?: { cacheRoot: string; buildRoot: string | null }, net?: PlayNetConfig) => string;
  /** The prebuilt play scripts at digest-keyed URLs. */
  readonly playBuild: PlayBuildCache;
  /** COOP + COEP when the deployment asks for cross-origin isolation (`embeddable`: the play page itself). */
  readonly isolationHeaders: (res: ServerResponse, embeddable?: boolean) => void;
  /** Open a project's file to send it (the workspace verifies it: by its stamp at open, by its hash while it is read). */
  readonly openFile: (projectId: string, file: PlayFileArtifact['file']) => OpenBlobResult;
  /** A served file no longer had its digest: the project's files are checked again (a changed file is imported again). */
  readonly onFileChanged: (projectId: string) => void;
  /** A project's voxel worlds as read files (voxel-routes.ts `reads`): served under a play's locator. */
  readonly voxels?: {
    info(res: ServerResponse, projectId: string, world: string): Promise<void>;
    region(req: IncomingMessage, res: ServerResponse, projectId: string, world: string, file: string, grid?: number, props?: boolean): Promise<void>;
    farInfo(res: ServerResponse, projectId: string, world: string, settle: string | undefined): Promise<void>;
    farFile(req: IncomingMessage, res: ServerResponse, projectId: string, world: string, level: string, file: string): Promise<void>;
    plants(res: ServerResponse, projectId: string, world: string, tiles: string | undefined): void;
    lightInfo(res: ServerResponse, projectId: string, world: string): Promise<void>;
    lightFile(req: IncomingMessage, res: ServerResponse, projectId: string, world: string, file: string): Promise<void>;
  };
}

/**
 * A play's voxel world routes on the preview origin: `/play-content/<contentId>/voxels/<world>` (the
 * manifest and file list) and `…/voxels/<world>/regions/<file>` (read by range; a structure grid's under
 * `…/voxels/<world>/grids/<id>/regions/<file>`), and its far cache under
 * `…/voxels/<world>/far[?settle=…]` (manifest) and `…/far/L<level>/<file>` (its nodes; `B<level>`: their baked bricks; `sea/sea.bin`: the sea mask), and
 * `…/voxels/<world>/plants[?tiles=tx,tz;…]` (its large plants by tile, overrides applied: the page draws them), and `…/voxels/<world>/light[/<file>]` (its baked far light, read by the page). Play's simulation streams the worlds its
 * scenes name from there as the backend has them now; another world of the project is not served under the
 * locator.
 */
const PLAY_VOXELS_RE = /^\/play-content\/([^/]+)\/voxels\/([^/]+)(?:\/(regions|props)\/([^/]+)|\/(far)(?:\/([LBQG]\d{1,2}|sea)\/([^/]+))?|\/grids\/(\d{1,10})\/(regions|props)\/([^/]+)|\/(plants)|\/(light)(?:\/([^/]+))?)?$/;

export function makePreviewRoutes(ctx: PreviewRoutesContext) {
  const { config, logStartup, playContent, sendJson, parseQuery, serveStatic, previewCsp, locatorBaseHeaders, previewTemplate, previewShellHtml, isolationHeaders, playBuild, openFile, onFileChanged, voxels, editorFiles, previewFiles } = ctx;

  /** The page's stable roots (the project's cache root, the play build). */
  const rootsOf = (set: PlayContentSet): { cacheRoot: string; buildRoot: string | null } => ({
    cacheRoot: `/play-content/${playContent.cacheIdFor(set.projectId)}/`,
    buildRoot: playBuild.current()?.root ?? null,
  });

  /**
   * One immutable, digest-named response — `ETag` the digest, a
   * year's `max-age` (the URL can never mean other bytes), 304 for a
   * revalidation that names it.
   */
  const sendImmutable = (res: ServerResponse, a: { bytes: Uint8Array; digest: string; contentType: string }, maxAge: number, connect: readonly string[] = []): void => {
    res.setHeader('x-thirdlight-digest', a.digest);
    locatorBaseHeaders(res);
    // A worker script runs under its own response's policy: a play's network addresses reach its simulation worker this way.
    if (connect.length > 0) res.setHeader('content-security-policy', previewCsp(undefined, false, connect));
    sendFileBytes(res, a, a.bytes.length, () => a.bytes, maxAge);
  };

  /**
   * One digest-named response from a project file on disk: the same headers
   * as held bytes, streamed. A file that no longer has the digest is refused
   * before anything is sent (and the files are checked again); one that
   * changes while it is sent ends the response short, so no client ever keeps
   * other bytes under the digest.
   */
  const sendFile = (req: IncomingMessage, res: ServerResponse, projectId: string, a: PlayFileArtifact, maxAge: number): void => {
    const etag = `"${a.digest}"`;
    if (etagMatches(req.headers['if-none-match'], etag)) {
      res.setHeader('etag', etag);
      res.setHeader('cache-control', `private, max-age=${maxAge}, immutable`);
      res.setHeader('x-thirdlight-digest', a.digest);
      locatorBaseHeaders(res);
      res.statusCode = 304;
      res.end();
      return;
    }
    const opened = openFile(projectId, a.file);
    if (!opened.ok) {
      if (opened.changed) onFileChanged(projectId);
      locatorError(res, sessionError('asset_source_changed', 'conflict', 'this file changed on disk since the play was built; the project files are checked again (start a new play)'), 409);
      return;
    }
    const blob = opened.blob;
    res.setHeader('etag', etag);
    res.setHeader('cache-control', `private, max-age=${maxAge}, immutable`);
    res.setHeader('x-thirdlight-digest', a.digest);
    locatorBaseHeaders(res);
    res.setHeader('content-type', a.contentType);
    res.setHeader('content-length', String(blob.byteLength));
    if (req.method === 'HEAD') {
      blob.close();
      res.end();
      return;
    }
    const chunks = blob.chunks();
    res.on('close', () => void chunks.return(undefined).catch(() => undefined));
    void (async () => {
      try {
        for await (const chunk of chunks) {
          if (res.destroyed) return;
          if (!res.write(chunk)) await new Promise<void>((resolve) => {
            const done = (): void => {
              res.off('drain', done);
              res.off('close', done);
              resolve();
            };
            res.on('drain', done);
            res.on('close', done);
          });
        }
        res.end();
      } catch (e) {
        if (e instanceof BlobChangedError) {
          logStartup(`play content: a file changed while it was sent (${a.digest.slice(0, 12)}…); the response was cut short`);
          onFileChanged(projectId);
        }
        res.destroy();
      }
    })();
  };

  /** Held bytes or a file, whichever the set has at this path. */
  const sendServed = (req: IncomingMessage, res: ServerResponse, projectId: string, a: PlayServed, maxAge: number): void => {
    if (isFileArtifact(a)) sendFile(req, res, projectId, a, maxAge);
    else sendImmutable(res, a, maxAge);
  };

  /**
   * The editor's page, made for each request: its base address is the build on disk now, so every script, worker, icon
   * and decoder it names comes from an address the browser keeps. `trusted`: the request came from a trusted network
   * (the editor then asks for no token).
   */
  const serveEditorPage = (res: ServerResponse, trusted = false): void => {
    let html: string;
    try {
      html = readFileSync(join(config.editorStaticDir, 'index.html'), 'utf8').replace('<head>', `<head>\n    <base href=".${EDITOR_BUILD_PREFIX}${editorFiles.build()}/" />`);
    } catch {
      sendJson(res, 404, { ok: false, error: sessionError('invalid_request', 'validation', 'no such file') });
      return;
    }
    const pageConfig = JSON.stringify({ v: 1, previewOrigin: config.previewOrigin, ...(trusted ? { trusted: true } : {}) }).replace(/</g, '\\u003c');
    const script = `<script>window.__thirdlightEditor = ${pageConfig};</script>`;
    const i = html.indexOf('<script src="./main.js">');
    res.setHeader('cache-control', 'no-store');
    sendText(res, 'text/html; charset=utf-8', i === -1 ? html.replace('</body>', `${script}</body>`) : html.slice(0, i) + script + '\n    ' + html.slice(i));
  };

  /**
   * The TTL/terminal verdict for a locator set. `null` ⇒ serveable; otherwise
   * the structured failure (`play_locator_expired`, cls unavailable).
   */
  const locatorStatus = (
    set: PlayContentSet,
  ): { error: SessionError; status: number } | null => {
    const status = playContent.status(set);
    if (status !== 'expired') return null;
    const expiresAt = new Date(playContent.deadline(set)).toISOString();
    return {
      error: sessionError('play_locator_expired', 'unavailable', 'this play-content locator has expired; start a new play', { expiresAt }),
      status: 503,
    };
  };

  /** Send a locator failure with the contentId redaction applied to the message/hint. */
  const locatorError = (res: ServerResponse, error: SessionError, status: number): void => {
    for (const contentId of playContent.allContentIds()) {
      error.message = redactContentId(error.message, contentId);
      if (error.hint !== undefined) error.hint = redactContentId(error.hint, contentId);
    }
    locatorBaseHeaders(res);
    sendJson(res, status, { ok: false, error });
  };

  /** Does this play ship a KTX2/Basis texture (the transcoder then needs 'unsafe-eval')? */
  const needsBasis = (set: PlayContentSet): boolean => set.needsBasis || decodersNeeded([...set.artifacts.values()].filter((a) => !isFileArtifact(a)) as { bytes: Uint8Array; contentType: string }[]).includes('basis');

  const servePlayVoxels = (req: IncomingMessage, res: ServerResponse, m: RegExpExecArray, query: ReadonlyMap<string, string>): void => {
    const contentId = m[1]!;
    const set = isContentId(contentId) ? playContent.get(contentId) : undefined;
    if (set === undefined) {
      locatorError(res, sessionError('play_locator_invalid', 'not_found', 'unknown or unpaired play-content locator'), 404);
      return;
    }
    const verdict = locatorStatus(set);
    if (verdict !== null) {
      locatorError(res, verdict.error, verdict.status);
      return;
    }
    let world: string;
    let file: string | undefined;
    let farFile: string | undefined;
    try {
      world = decodeURIComponent(m[2]!);
      file = m[4] !== undefined ? decodeURIComponent(m[4]) : m[10] !== undefined ? decodeURIComponent(m[10]) : undefined;
      farFile = m[7] !== undefined ? decodeURIComponent(m[7]) : undefined;
    } catch {
      locatorError(res, sessionError('path_rejected', 'validation', 'the voxel world path is not valid'), 400);
      return;
    }
    if (!set.voxelWorlds.has(world)) {
      locatorError(res, sessionError('invalid_request', 'not_found', 'no scene of this play names that voxel world'), 404);
      return;
    }
    locatorBaseHeaders(res);
    if (m[11] !== undefined) {
      // `?tiles=tx,tz;…`: the tiles within the page's reach (absent: every tile).
      voxels!.plants(res, set.projectId, world, query.get('tiles'));
      return;
    }
    const failed = (e: unknown): void => {
      logStartup(`play voxels: ${e instanceof Error ? e.message : String(e)}`);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: sessionError('invalid_request', 'internal', 'internal error') });
      else res.destroy();
    };
    if (m[12] !== undefined) {
      // Its file names are plain ASCII: one that needs decoding is none of them.
      (m[13] === undefined ? voxels!.lightInfo(res, set.projectId, world) : voxels!.lightFile(req, res, set.projectId, world, m[13])).catch(failed);
      return;
    }
    const far = m[5] !== undefined;
    // A lattice's prop overlay file (`…/props/<file>`, a grid's `…/grids/<id>/props/<file>`) beside its region files.
    const props = (m[3] ?? m[9]) === 'props';
    const sent = far ? (farFile === undefined ? voxels!.farInfo(res, set.projectId, world, query.get('settle')) : voxels!.farFile(req, res, set.projectId, world, m[6]!, farFile)) : file === undefined ? voxels!.info(res, set.projectId, world) : voxels!.region(req, res, set.projectId, world, file, m[8] !== undefined ? Number(m[8]) : undefined, props);
    sent.catch(failed);
  };

  const dispatchPreview = (req: IncomingMessage, res: ServerResponse): void => {
    const url = req.url ?? '';
    const qIdx = url.indexOf('?');
    const p = qIdx === -1 ? url : url.slice(0, qIdx);
    const query = parseQuery(qIdx === -1 ? '' : url.slice(qIdx + 1));
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: sessionError('invalid_request', 'validation', 'method not allowed', { expected: 'GET' }) });
      return;
    }
    // Every preview-origin response (the play page, its bundle, the worker script, artifacts).
    isolationHeaders(res);
    try {
      // The locator shell by play session.
      if (p === '/play' || p.startsWith('/play/')) {
        const psid = p === '/play' ? '' : p.slice('/play/'.length);
        const contentId = query.get('content');
        if (psid.length === 0 || !isContentId(contentId)) {
          locatorError(res, sessionError('play_locator_invalid', 'not_found', 'the play/content pairing is malformed'), 404);
          return;
        }
        const set = playContent.get(contentId);
        if (set === undefined || set.playSessionId !== psid) {
          locatorError(res, sessionError('play_locator_invalid', 'not_found', 'unknown or unpaired play-content locator'), 404);
          return;
        }
        const verdict = locatorStatus(set);
        if (verdict !== null) {
          locatorError(res, verdict.error, verdict.status);
          return;
        }
        const nonce = hex(16);
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.setHeader('content-security-policy', previewCsp(nonce, needsBasis(set), playConnectSources(set.netPlayer, set.netAddresses)));
        res.setHeader('referrer-policy', 'no-referrer');
        res.setHeader('cache-control', 'no-store');
        isolationHeaders(res, true);
        res.end(previewShellHtml(psid, contentId, nonce, rootsOf(set), { addresses: set.netAddresses, player: set.netPlayer }));
        return;
      }
      // The prebuilt play scripts, by the play build's digest.
      if (p.startsWith('/play-build/')) {
        const parsed = parsePlayBuildPath(p);
        const file = parsed === null ? undefined : playBuild.get(parsed.digest)?.files.get(parsed.name);
        if (file === undefined) {
          locatorError(res, sessionError('path_rejected', 'not_found', 'no such play build file (a rebuilt build has a new address)'), 404);
          return;
        }
        // A play with network endpoints asks for its scripts with `?content=` (its simulation worker connects under that policy).
        const netContent = query.get('content');
        const netSet = isContentId(netContent) ? playContent.get(netContent) : undefined;
        sendImmutable(res, file, KEPT_FOR_GOOD_S, netSet !== undefined ? playConnectSources(netSet.netPlayer, netSet.netAddresses) : []);
        return;
      }
      // A play's voxel worlds, read under its locator (the locator is the permission).
      const voxelPath = voxels !== undefined ? PLAY_VOXELS_RE.exec(p) : null;
      if (voxelPath !== null) {
        servePlayVoxels(req, res, voxelPath, query);
        return;
      }
      // The locator paths (artifact root + shell).
      if (p === '/play-content' || p.startsWith('/play-content/')) {
        const locator = classifyLocatorPath(p);
        if (locator.kind === 'invalid') {
          locatorError(res, sessionError('path_rejected', 'validation', 'no locator route matches this path (listing/traversal/undeclared path rejected)'), 400);
          return;
        }
        // A project's cache root serves its declared artifacts by digest (the same URL every Play).
        const cacheProject = playContent.cacheProject(locator.contentId);
        if (cacheProject !== undefined) {
          const digest = locator.kind === 'asset-digest' ? locator.digest : locator.kind === 'behavior' || locator.kind === 'library' ? locator.outputDigest : null;
          const artifact: PlayServed | undefined = digest === null ? undefined : playContent.artifactByDigest(cacheProject, digest);
          if (artifact === undefined) {
            locatorError(res, sessionError('path_rejected', 'not_found', 'no play of this project declares this artifact'), 404);
            return;
          }
          sendServed(req, res, cacheProject, artifact, KEPT_FOR_GOOD_S);
          return;
        }
        const set = playContent.get(locator.contentId);
        if (set === undefined) {
          locatorError(res, sessionError('play_locator_invalid', 'not_found', 'unknown or unpaired play-content locator'), 404);
          return;
        }
        if (locator.kind === 'shell') {
          const psid = query.get('play');
          if (psid !== undefined && psid !== set.playSessionId) {
            locatorError(res, sessionError('play_locator_invalid', 'not_found', 'unknown or unpaired play-content locator'), 404);
            return;
          }
          const verdict = locatorStatus(set);
          if (verdict !== null) {
            locatorError(res, verdict.error, verdict.status);
            return;
          }
          const nonce = hex(16);
          res.setHeader('content-type', 'text/html; charset=utf-8');
          res.setHeader('content-security-policy', previewCsp(nonce, needsBasis(set), playConnectSources(set.netPlayer, set.netAddresses)));
          res.setHeader('referrer-policy', 'no-referrer');
          res.setHeader('cache-control', 'no-store');
          isolationHeaders(res, true);
          res.end(previewShellHtml(set.playSessionId, set.contentId, nonce, rootsOf(set), { addresses: set.netAddresses, player: set.netPlayer }));
          return;
        }
        const verdict = locatorStatus(set);
        if (verdict !== null) {
          locatorError(res, verdict.error, verdict.status);
          return;
        }
        const artifact = playContent.artifactFor(set, locator);
        if (artifact === undefined) {
          // Undeclared artifact of a served set: never a filesystem fallback.
          locatorError(res, sessionError('path_rejected', 'validation', 'the requested artifact is not declared by the served manifest'), 400);
          return;
        }
        sendServed(req, res, set.projectId, artifact, playContent.remainingMaxAge(set));
        return;
      }
    } catch (err) {
      logStartup(`locator error: ${err instanceof Error ? err.message : String(err)}`);
      sendJson(res, 500, { ok: false, error: sessionError('invalid_request', 'internal', 'internal error') });
      return;
    }
    if (p === '/' || p === '/index.html') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.setHeader('content-security-policy', previewCsp());
      res.end(previewTemplate());
      return;
    }
    serveStatic(res, previewFiles, p);
  };


  return { serveEditorPage, dispatchPreview };
}
