import { type ServerResponse } from 'node:http';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, normalize, resolve as pathResolve } from 'node:path';
import { sessionError } from '@thirdlight/protocol';
import { type BackendConfig } from './config';

import { MIME } from './util';

export interface StaticRoutesContext {
  readonly config: BackendConfig;
  readonly sendJson: (res: ServerResponse, status: number, body: unknown) => void;
}

export function makeStaticRoutes(ctx: StaticRoutesContext) {
  const { config, sendJson } = ctx;

  const serveStatic = (res: ServerResponse, dir: string, urlPath: string): void => {
    let p: string;
    try {
      p = decodeURIComponent(urlPath);
    } catch {
      sendJson(res, 400, { ok: false, error: sessionError('invalid_request', 'validation', 'bad path encoding') });
      return;
    }
    if (p.includes('\0')) {
      sendJson(res, 400, { ok: false, error: sessionError('invalid_request', 'validation', 'bad path') });
      return;
    }
    const rel = p === '/' ? 'index.html' : normalize(p).replace(/^\/+/, '');
    const full = pathResolve(dir, rel);
    if (full !== pathResolve(dir) && !full.startsWith(pathResolve(dir) + '/')) {
      sendJson(res, 400, { ok: false, error: sessionError('invalid_request', 'validation', 'path traversal rejected') });
      return;
    }
    try {
      if (!existsSync(full) || !statSync(full).isFile()) {
        sendJson(res, 404, { ok: false, error: sessionError('invalid_request', 'validation', 'no such file') });
        return;
      }
      const real = realpathSync(full);
      const realDir = realpathSync(dir);
      if (real !== realDir && !real.startsWith(realDir + '/')) {
        sendJson(res, 400, { ok: false, error: sessionError('invalid_request', 'validation', 'path escape rejected') });
        return;
      }
      const bytes = readFileSync(full);
      res.setHeader('content-type', MIME[extname(full)] ?? 'application/octet-stream');
      res.setHeader('content-length', String(bytes.length));
      res.end(bytes);
    } catch {
      sendJson(res, 500, { ok: false, error: sessionError('invalid_request', 'internal', 'static read failed') });
    }
  };

  /**
   * The preview-origin CSP. `script-src` carries the
   * per-response nonce for the shell's injected page config; the
   * artifact responses use the same policy without a nonce.
   */
  const previewCsp = (nonce?: string, allowEval = false, connect: readonly string[] = []): string =>
    // 'wasm-unsafe-eval': the game's physics (Rapier) is WebAssembly.
    // blob: (connect/img): GLTFLoader hands a GLB's embedded textures to the
    // image decoder as blob: URLs of bytes already in the page. worker-src
    // blob:: three's Draco/KTX2 decoders run in workers built from blob: URLs;
    // 'self': the game's simulation worker (/sim-worker.js). media-src 'self':
    // a streamed audio file plays through a media element from its
    // same-origin artifact URL (read as it plays, heard through Web Audio).
    // 'unsafe-eval' only for a play whose models carry KTX2/Basis textures:
    // three's Basis transcoder (Emscripten embind) builds functions at run
    // time, and its worker inherits this policy. `connect`: the play's declared network
    // addresses (its project's endpoints), each exactly, and no other.
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'" +
    (allowEval ? " 'unsafe-eval'" : '') +
    (nonce !== undefined ? ` 'nonce-${nonce}'` : '') +
    `; connect-src 'self' blob:${connect.map((u) => ` ${u}`).join('')}; img-src` +
    " 'self' data: blob:; media-src 'self'; style-src 'self'; font-src 'none'; worker-src 'self' blob:; " +
    "object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; " +
    `frame-ancestors ${config.authoringOrigin}`;

  /**
   * Cross-origin isolation (opt-in, `crossOriginIsolation`). The
   * editor page and everything on the preview origin get COOP same-origin +
   * COEP require-corp; the play page (a cross-origin iframe of the editor)
   * also says it may be embedded (CORP cross-origin). Then the play page is
   * `crossOriginIsolated` and its simulation worker shares memory.
   */
  const isolationHeaders = (res: ServerResponse, embeddable = false): void => {
    if (config.crossOriginIsolation !== true) return;
    res.setHeader('cross-origin-opener-policy', 'same-origin');
    res.setHeader('cross-origin-embedder-policy', 'require-corp');
    if (embeddable) res.setHeader('cross-origin-resource-policy', 'cross-origin');
  };

  const locatorBaseHeaders = (res: ServerResponse): void => {
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('cross-origin-resource-policy', 'same-origin');
    res.setHeader('content-security-policy', previewCsp());
  };

  /** The preview origin's root page: plays load from their own locator, so this only says so. */
  const previewTemplate = (): string =>
    '<!doctype html>\n<html>\n  <head>\n    <meta charset="utf-8" />\n    <title>Thirdlight Play Preview</title>\n  </head>\n  <body>\n' +
    '    <p>Thirdlight play preview. Start Play in the editor.</p>\n  </body>\n</html>\n';

  /**
   * The locator shell: the only dynamic page. It
   * injects the page config (no tokens, no API URLs) and loads the
   * pinned play bundle from the artifact root.
   */
  const previewShellHtml = (playSessionId: string, contentId: string, nonce: string, roots?: { cacheRoot: string; buildRoot: string | null }, net?: Readonly<Record<string, string>>): string => {
    const origin = config.authoringOrigin.replace(/"/g, '\\"');
    const root = `/play-content/${contentId}/`;
    // The project's cache root (declared artifacts by digest) and the play build (the bundle,
    // the worker and physics scripts) — URLs that stay the same from Play to Play, so the browser's caches hit.
    const cacheRoot = roots?.cacheRoot ?? null;
    const buildRoot = roots?.buildRoot ?? null;
    // The play's network addresses by endpoint id (checked addresses; `<` escaped so the JSON cannot end the script).
    const netJson = net !== undefined && Object.keys(net).length > 0 ? JSON.stringify(net).replace(/</g, '\\u003c') : null;
    const extra = `${cacheRoot !== null ? `window.__thirdlightCacheRoot = "${cacheRoot}";` : ''}${buildRoot !== null ? `window.__thirdlightBuildRoot = "${buildRoot}";` : ''}${netJson !== null ? `window.__thirdlightNet = ${netJson};` : ''}`;
    return (
      '<!doctype html>\n<html>\n  <head>\n    <meta charset="utf-8" />\n    <title>Thirdlight Play Preview</title>\n  </head>\n  <body>\n' +
      `    <script nonce="${nonce}">window.__thirdlightPreview = { v: 2, authoringOrigin: "${origin}", playSessionId: "${playSessionId}", contentId: "${contentId}", manifestPath: "./manifest.json" };window.__thirdlightContentRoot = "${root}";${extra}</script>\n` +
      `    <script src="${buildRoot ?? root}game.js"></script>\n` +
      '  </body>\n</html>\n'
    );
  };

  // ---------- request dispatch ----------


  return { serveStatic, previewCsp, locatorBaseHeaders, previewTemplate, previewShellHtml, isolationHeaders };
}
