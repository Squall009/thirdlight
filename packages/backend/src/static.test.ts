/**
 * The separate-origin preview listener + static serving + startup checks —
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer } from 'node:http';
import { mkdirSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createBackend } from './backend';
import { AUTHORING_ORIGIN, PREVIEW_ORIGIN, startBackend, type TestBackend } from './test-helpers';
import { testTempBase } from './testing';

function hex(n: number): string {
  let out = '';
  const b = randomBytes(n);
  for (let i = 0; i < b.length; i += 1) out += (b[i] ?? 0).toString(16).padStart(2, '0');
  return out;
}

function tempStaticDirs(): { root: string; editorDir: string; previewDir: string } {
  const root = join(testTempBase(), `tl-static-${process.pid}-${hex(6)}`);
  const editorDir = join(root, 'editor');
  const previewDir = join(root, 'preview');
  mkdirSync(editorDir, { recursive: true });
  mkdirSync(previewDir, { recursive: true });
  writeFileSync(join(editorDir, 'index.html'), '<!doctype html><html><body>editor</body></html>\n');
  writeFileSync(join(previewDir, 'preview.js'), 'console.log("preview bundle");\n');
  return { root, editorDir, previewDir };
}

describe('preview origin', () => {
  let tb: TestBackend;
  beforeAll(async () => {
    tb = await startBackend();
  });
  afterAll(async () => {
    await tb.teardown();
  });

  it('the preview root is a static note: no script, no credentials', async () => {
    const res = await fetch(`${tb.prevUrl}/`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Start Play in the editor');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('token');
    expect(html).not.toContain('/api/');
  });

  it('serves the static preview bundle', async () => {
    const res = await fetch(`${tb.prevUrl}/preview.js`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('preview bundle');
  });

  it('exposes no API endpoints (404 / 405, never the authoring API)', async () => {
    const post = await fetch(`${tb.prevUrl}/`, { method: 'POST', body: '{}' });
    expect(post.status).toBe(405);
    const apiRoute = await fetch(`${tb.prevUrl}/api/v1/sessions`, { method: 'GET' });
    expect(apiRoute.status).toBe(404);
    const ws = await fetch(`${tb.prevUrl}/api/v1/ws`, { method: 'GET' });
    expect(ws.status).toBe(404);
  });

  it('path traversal cannot escape the static dir', async () => {
    // Encoded `..` components decode to `/../../etc/passwd`; the handler
    // normalizes (collapsing `..` to the dir root) and containment-checks,
    // so it can never read outside the dir — 400 (explicit reject) or 404
    // (normalized path does not exist in-dir). Never 200, never file bytes.
    const res = await fetch(`${tb.prevUrl}/..%2f..%2fetc%2fpasswd`);
    expect([400, 404]).toContain(res.status);
    expect(await res.text()).not.toContain('root:');
    // Deeper escape attempt.
    const res2 = await fetch(`${tb.prevUrl}/..%2f..%2f..%2f..%2fetc%2fpasswd`);
    expect([400, 404]).toContain(res2.status);
    // A traversal that normalizes to an in-dir file is safe to serve
    // (normalize keeps it inside the dir) — this is the benign case.
    const res3 = await fetch(`${tb.prevUrl}/..%2fpreview.js`);
    expect([200, 400, 404]).toContain(res3.status);
  });

  it('a missing file ⇒ 404 JSON', async () => {
    const res = await fetch(`${tb.prevUrl}/nope.js`);
    expect(res.status).toBe(404);
    const j = (await res.json()) as { ok: boolean };
    expect(j.ok).toBe(false);
  });
});

describe('authoring static bundle', () => {
  it('serves the editor index at / on the authoring origin', async () => {
    const tb = await startBackend();
    try {
      const res = await fetch(`${tb.authUrl}/`);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('editor');
    } finally {
      await tb.teardown();
    }
  });
});

describe('the built files as they are sent', () => {
  let tb: TestBackend;
  let dir: string;
  const script = (mark: string): string => `// ${mark}\n${'export const value = 1;\n'.repeat(400)}`;
  const picture = randomBytes(6000);
  const get = (path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Response> => fetch(`${tb.authUrl}${path}`, { headers, method });
  /** The base address the page names: its build. */
  const base = async (): Promise<string> => /<head>\s*<base href="\.(\/editor-build\/[0-9a-f]{64}\/)" \/>/.exec(await (await get('/')).text())![1]!;
  const kept = 'private, max-age=31536000, immutable';

  beforeAll(async () => {
    tb = await startBackend();
    dir = join(tb.root, 'editor');
    mkdirSync(join(dir, 'icons'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html>\n<html>\n  <head>\n    <title>editor</title>\n  </head>\n  <body>\n    <script src="./main.js"></script>\n  </body>\n</html>\n');
    writeFileSync(join(dir, 'main.js'), script('first'));
    writeFileSync(join(dir, 'short.js'), 'export {};\n');
    writeFileSync(join(dir, 'icons', 'dot.png'), picture);
  });
  afterAll(async () => {
    await tb.teardown();
  });

  it('the page names its build as its base address, and the browser keeps what is there until a file changes', async () => {
    const before = await base();
    expect(await base()).toBe(before);
    const first = await get(`${before}main.js`);
    expect(first.headers.get('cache-control')).toBe(kept);
    expect(await first.text()).toBe(script('first'));

    writeFileSync(join(dir, 'main.js'), script('built again'));
    const after = await base();
    expect(after).not.toBe(before);
    expect((await get(`${after}main.js`)).headers.get('cache-control')).toBe(kept);
    // A page that is open over the rebuild gets the script there is now, and never keeps it as the old build's.
    const late = await get(`${before}main.js`);
    expect(late.headers.get('cache-control')).toBe('no-cache');
    expect(await late.text()).toBe(script('built again'));
    expect((await get(`${before}icons/dot.png`)).headers.get('cache-control')).toBe(kept);
    // A build this server never had promises nothing either.
    expect((await get(`/editor-build/${'0'.repeat(64)}/main.js`)).headers.get('cache-control')).toBe('no-cache');
  });

  it('at its plain address a file is asked for again, by its digest', async () => {
    const res = await get('/main.js');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    const again = await get('/main.js', { 'if-none-match': res.headers.get('etag')! });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe('');
    writeFileSync(join(dir, 'main.js'), script('changed since'));
    expect((await get('/main.js', { 'if-none-match': res.headers.get('etag')! })).status).toBe(200);
  });

  it.each([
    ['gzip, deflate, br, zstd', 'br'],
    ['gzip, deflate', 'gzip'],
    ['br;q=0, gzip;q=0.5', 'gzip'],
    ['identity', null],
  ])('a script goes to a reader that takes "%s" as %s', async (accept, coding) => {
    writeFileSync(join(dir, 'main.js'), script('sent'));
    for (let i = 0; i < 2; i += 1) {
      const res = await get('/main.js', { 'accept-encoding': accept });
      expect(res.headers.get('content-encoding')).toBe(coding);
      expect(res.headers.get('vary')).toBe('accept-encoding');
      const length = Number(res.headers.get('content-length'));
      if (coding === null) expect(length).toBe(script('sent').length);
      else expect(length).toBeLessThan(script('sent').length / 10);
      expect(await res.text()).toBe(script('sent'));
    }
  });

  it('a picture and a short file go as they are, and HEAD says what GET would', async () => {
    const dot = await get('/icons/dot.png');
    expect(dot.headers.get('content-encoding')).toBeNull();
    expect(Buffer.from(await dot.arrayBuffer()).equals(picture)).toBe(true);
    expect((await get('/short.js')).headers.get('content-encoding')).toBeNull();
    const head = await get('/main.js', {}, 'HEAD');
    expect(head.headers.get('content-length')).toBe((await get('/main.js')).headers.get('content-length'));
    expect(await head.text()).toBe('');
  });

  it('a long answer of the API is smaller on the way too', async () => {
    const res = await fetch(`${tb.authUrl}/api/v1/projects/demo-0001/commands`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${tb.adminToken}`, 'accept-encoding': 'br' },
      body: JSON.stringify({ op: 'queryGameConfig', projectId: 'demo-0001', args: { descriptors: true } }),
    });
    expect(res.headers.get('content-encoding')).toBe('br');
    const text = await res.text();
    expect(Number(res.headers.get('content-length'))).toBeLessThan(text.length / 4);
    expect((JSON.parse(text) as { ok: boolean }).ok).toBe(true);
  });

  it('a build address leads to no file outside the folder', async () => {
    const at = await base();
    expect([400, 404]).toContain((await get(`${at}..%2f..%2f..%2fdata%2fserver.json`)).status);
    writeFileSync(join(tb.root, 'outside.txt'), 'outside');
    symlinkSync(join(tb.root, 'outside.txt'), join(dir, 'link.txt'));
    expect((await get(`${at}link.txt`)).status).toBe(400);
    expect((await get('/')).status).toBe(200);
  });
});

describe('startup checks', () => {
  it('a missing preview bundle dir ⇒ the structured startup error (recorded in the bounded log)', () => {
    const { root, editorDir } = tempStaticDirs();
    const missingPreview = join(root, 'preview-missing');
    expect(existsSync(missingPreview)).toBe(false);
    const r = createBackend({
      dataRoot: join(root, 'data'),
      authoringOrigin: AUTHORING_ORIGIN,
      previewOrigin: PREVIEW_ORIGIN,
      authoringBind: '127.0.0.1:0',
      previewBind: '127.0.0.1:0',
      authoringOrigins: [AUTHORING_ORIGIN],
      editorStaticDir: editorDir,
      previewStaticDir: missingPreview,
      tokens: [{ token: hex(8), scope: 'admin' }],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.missing).toContain('previewStaticDir');
      expect(r.error.message).toMatch(/build/);
    }
  });

  it('an editor dir without index.html ⇒ the structured startup error', () => {
    const { root, editorDir, previewDir } = tempStaticDirs();
    const emptyEditor = join(root, 'editor-empty');
    mkdirSync(emptyEditor, { recursive: true });
    const r = createBackend({
      dataRoot: join(root, 'data'),
      authoringOrigin: AUTHORING_ORIGIN,
      previewOrigin: PREVIEW_ORIGIN,
      authoringBind: '127.0.0.1:0',
      previewBind: '127.0.0.1:0',
      authoringOrigins: [AUTHORING_ORIGIN],
      editorStaticDir: emptyEditor,
      previewStaticDir: previewDir,
      tokens: [{ token: hex(8), scope: 'admin' }],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.missing).toContain('editorStaticDir/index.html');
    }
  });

  it('config validation: wildcard origins and bad binds are rejected', () => {
    const { root, editorDir, previewDir } = tempStaticDirs();
    const base = {
      dataRoot: join(root, 'data'),
      authoringOrigin: AUTHORING_ORIGIN,
      previewOrigin: PREVIEW_ORIGIN,
      authoringBind: '127.0.0.1:0',
      previewBind: '127.0.0.1:0',
      editorStaticDir: editorDir,
      previewStaticDir: previewDir,
      tokens: [{ token: hex(8), scope: 'admin' }],
    };
    const wildcard = createBackend({ ...base, authoringOrigins: ['http://127.0.0.1:*'] });
    expect(wildcard.ok).toBe(false);
    const badBind = createBackend({ ...base, authoringBind: 'not a bind', authoringOrigins: [AUTHORING_ORIGIN] });
    expect(badBind.ok).toBe(false);
    const noTokens = createBackend({ ...base, authoringOrigins: [AUTHORING_ORIGIN], tokens: [] });
    expect(noTokens.ok).toBe(false);
  });

  it('a configured (non-zero) bind port is actually bound — a second backend on the same port fails listen', async () => {
    const { root, editorDir, previewDir } = tempStaticDirs();
    // Take a free port deterministically (bind :0, read it, release it).
    const probe = createServer();
    await new Promise<void>((res, rej) => {
      probe.once('error', rej);
      probe.listen(0, '127.0.0.1', () => res());
    });
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>((res) => probe.close(() => res()));
    const base = {
      dataRoot: join(root, 'data'),
      authoringOrigin: AUTHORING_ORIGIN,
      previewOrigin: PREVIEW_ORIGIN,
      authoringOrigins: [AUTHORING_ORIGIN],
      editorStaticDir: editorDir,
      previewStaticDir: previewDir,
      tokens: [{ token: hex(8), scope: 'admin' }],
    };
    const first = createBackend({ ...base, authoringBind: `127.0.0.1:${port}`, previewBind: '127.0.0.1:0' });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    try {
      await first.backend.ready;
      expect(first.backend.portAuthoring).toBe(port);
      const second = createBackend({
        ...base,
        dataRoot: join(root, 'data2'),
        authoringBind: `127.0.0.1:${port}`,
        previewBind: '127.0.0.1:0',
      });
      expect(second.ok).toBe(true); // config is valid — the failure is at listen time
      if (second.ok) {
        await expect(second.backend.ready).rejects.toThrow(/EADDRINUSE/);
        await second.backend.close().catch(() => undefined);
      }
    } finally {
      await first.backend.close();
    }
  });
});

describe('the /services surface', () => {
  it('exposes createBackend + config parsing + the PlayManager', async () => {
    const services = await import('./services/index');
    expect(typeof services.createBackend).toBe('function');
    expect(typeof services.parseBackendConfig).toBe('function');
    expect(typeof services.PlayManager).toBe('function');
    expect(services.STARTUP_LOG_RING).toBe(256);
    expect(services.SESSION_LIST_MAX).toBe(20);
  });
});