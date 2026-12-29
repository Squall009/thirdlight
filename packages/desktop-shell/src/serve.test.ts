import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DESKTOP_ONLINE_PATH, DESKTOP_WINDOW_PATH, desktopOnlineQuery, desktopWindowQuery, readDesktopWindowQuery } from '@thirdlight/shared';
import { nodeServeFs, serveRequest, shellCsp, shellHeaders, type PageRules, type ServeFs } from './serve';

const PLAIN: PageRules = { allowEval: false, online: false };

/** Test roots on disk, never under /tmp (RAM on this host). */
function testBase(): string {
  const env = process.env['TMPDIR'];
  if (env !== undefined && env !== '' && !env.startsWith('/tmp')) return env;
  const base = join(process.env['HOME'] ?? '.', '.cache', 'tmp');
  mkdirSync(base, { recursive: true });
  return base;
}

let base = '';
let root = '';
/** Counts every file the handler opened, so a refusal is proven to have read nothing. */
const opened: string[] = [];
let fs: ServeFs;

beforeAll(() => {
  base = mkdtempSync(join(testBase(), 'tl-shell-serve-'));
  root = join(base, 'game');
  mkdirSync(join(root, 'js'), { recursive: true });
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>g</title>');
  writeFileSync(join(root, 'js', 'main.js'), 'export {};');
  writeFileSync(join(root, 'data', 'a.wasm'), new Uint8Array([0, 97, 115, 109]));
  writeFileSync(join(root, 'data', 'blob.xyz'), 'x');
  writeFileSync(join(base, 'secret.txt'), 'SECRET');
  symlinkSync(join(base, 'secret.txt'), join(root, 'out.txt'));
  symlinkSync(join(root, 'js', 'main.js'), join(root, 'in.js'));
  const real = nodeServeFs();
  fs = { ...real, open: (p) => (opened.push(p), real.open(p)) };
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

const get = (path: string, method = 'GET', allowEval = false): Promise<Response> => serveRequest({ method, url: `tlgame://game${path}` }, { root, fs, host: 'game', allowEval });

function expectShellHeaders(res: Response, allowEval = false): void {
  for (const [k, v] of Object.entries(shellHeaders({ ...PLAIN, allowEval }))) expect(res.headers.get(k), k).toBe(v);
}

describe('serve: the desktop shell answers one request for the game folder', () => {
  it('answers a file with its type, its length and every header', async () => {
    const res = await get('/js/main.js');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/javascript');
    expect(res.headers.get('content-length')).toBe('10');
    expect(await res.text()).toBe('export {};');
    expectShellHeaders(res);
    expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(res.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    // A build without the Basis transcoder never lets scripts build functions at run time.
    expect(shellCsp(PLAIN)).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(shellCsp(PLAIN)).not.toMatch(/ 'unsafe-eval'/);
    expect(shellCsp(PLAIN)).toContain('connect-src \'self\' blob: data: wss:');
    // The transcoder every KTX2 texture goes through builds functions at run time: a build that ships it allows that,
    // and nothing else of the policy changes.
    const evalRes = await get('/js/main.js', 'GET', true);
    expectShellHeaders(evalRes, true);
    expect(evalRes.headers.get('content-security-policy')).toContain("script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval';");
    expect(shellCsp({ ...PLAIN, allowEval: true }).replace(" 'unsafe-eval'", '')).toBe(shellCsp(PLAIN));
    expect((await get('/missing', 'GET', true)).headers.get('content-security-policy')).toBe(shellCsp({ ...PLAIN, allowEval: true }));
    const wasm = await get('/data/a.wasm');
    expect(wasm.headers.get('content-type')).toBe('application/wasm');
    expect((await get('/data/blob.xyz')).headers.get('content-type')).toBe('application/octet-stream');
  });

  it('serves index.html for / and a symlink that stays inside; HEAD sends no body', async () => {
    const res = await get('/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(await res.text()).toContain('<title>g</title>');
    expect(await (await get('/in.js')).text()).toBe('export {};');
    const head = await get('/index.html', 'HEAD');
    expect(head.status).toBe(200);
    expect(head.headers.get('content-length')).toBe('31');
    expect(head.body).toBeNull();
  });

  it('refuses every path out of the root, a directory, a NUL, another host and POST, with the headers and nothing read', async () => {
    opened.length = 0;
    const refused = [
      '/../secret.txt',
      '/%2e%2e/secret.txt',
      '/%2e%2e%2fsecret.txt',
      '/js/%2e%2e%2f%2e%2e%2fsecret.txt',
      '/..%5csecret.txt',
      `/${encodeURIComponent(join(base, 'secret.txt'))}`,
      '//etc/passwd',
      '/index.html%00.js',
      '/out.txt',
      '/js',
      '/js/',
      '/missing.js',
      '/%E0%A4%A',
    ];
    let notFound = 0;
    for (const p of refused) {
      const res = await get(p);
      expect(res.status, p).toBe(404);
      expectShellHeaders(res);
      expect(await res.text(), p).toBe('');
      notFound += 1;
    }
    expect(notFound).toBe(refused.length);
    const other = await serveRequest({ method: 'GET', url: 'tlgame://elsewhere/index.html' }, { root, fs, host: 'game', allowEval: false });
    expect(other.status).toBe(404);
    const post = await get('/index.html', 'POST');
    expect(post.status).toBe(405);
    expect(post.headers.get('allow')).toBe('GET, HEAD');
    expectShellHeaders(post);
    expect(opened).toEqual([]);
  });

  it('answers what the page of a game played online asks, and lets it open plain sockets', async () => {
    const asked: string[] = [];
    const state = { hosted: null, games: [] };
    const ask = (path: string, method = 'GET'): Promise<Response> => serveRequest({ method, url: `tlgame://game${path}` }, { root, fs, host: 'game', allowEval: false, online: (q) => (asked.push(q), state) });
    const res = await ask(`/${DESKTOP_ONLINE_PATH}?${desktopOnlineQuery({ look: 'b1' })}`);
    expect([res.status, res.headers.get('content-type'), res.headers.get('cache-control'), await res.json()]).toEqual([200, 'application/json', 'no-store', state]);
    expect(asked).toEqual(['?look=b1']);
    expect((await ask(`/${DESKTOP_ONLINE_PATH}`, 'POST')).status).toBe(405);
    expect(res.headers.get('content-security-policy')).toContain("connect-src 'self' blob: data: wss: ws:;");
    // Every file of such a game is under the same rules, and a game for one machine has nothing there.
    expect((await ask('/js/main.js')).headers.get('content-security-policy')).toBe(res.headers.get('content-security-policy'));
    expect((await get(`/${DESKTOP_ONLINE_PATH}`)).status).toBe(404);
    expect(asked.length).toBe(1);
  });

  it('answers what the page asks about its window', async () => {
    const asked: string[] = [];
    const res = await serveRequest({ method: 'GET', url: `tlgame://game/${DESKTOP_WINDOW_PATH}?${desktopWindowQuery(true)}` }, { root, fs, host: 'game', allowEval: false, window: (q) => (asked.push(q), { full: true }) });
    expect([res.status, await res.json(), asked.map(readDesktopWindowQuery)]).toEqual([200, { full: true }, [true]]);
  });
});
