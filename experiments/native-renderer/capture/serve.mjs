// serve(trial, done, input): serves the exported game with the recorder in its page, on this machine only, and keeps what it captures. `done(ok)` once the capture is done or failed.
import { createServer } from 'node:http';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.css': 'text/css' };
const inside = (base, p) => { const f = resolve(join(base, normalize(p))); return f.startsWith(base + sep) ? f : null; };
export const serve = (trial, done, input) => new Promise((ready) => { const root = resolve(trial.export), out = resolve(trial.out), port = trial.port ?? 18777;
mkdirSync(out, { recursive: true }); const log = createWriteStream(join(out, 'capture.log'));
createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (req.method === 'POST' && path.startsWith('/__cap/')) { const f = inside(out, path.slice(7)); if (!f) { res.statusCode = 400; return res.end(); } mkdirSync(dirname(f), { recursive: true }); return void req.pipe(createWriteStream(f)).on('finish', () => res.end('ok')); }
  if (req.method === 'POST' && path === '/__input') { let b = ''; req.on('data', (d) => (b += d)); return void req.on('end', async () => { try { await input(JSON.parse(b)); } catch (e) { console.log(String(e)); } res.end('ok'); }); }
  if (req.method === 'POST' && path === '/__say') { let b = ''; req.on('data', (d) => (b += d)); return void req.on('end', () => { { const line = new Date().toISOString().slice(11, 19) + ' ' + b.slice(0, 1500); console.log(line); log.write(line + '\n'); } res.end('ok'); if (b === 'DONE' || b.startsWith('FAILED')) setTimeout(() => done(b === 'DONE'), 500); }); }
  res.setHeader('cross-origin-opener-policy', 'same-origin'); res.setHeader('cross-origin-embedder-policy', 'require-corp'); res.setHeader('cache-control', 'no-store');
  const f = path === '/' ? join(root, 'index.html') : inside(root, path);
  if (!f || !existsSync(f) || !statSync(f).isFile()) { res.statusCode = 404; return res.end(); }
  res.setHeader('content-type', TYPES[extname(f)] ?? 'application/octet-stream');
  if (f === join(root, 'index.html')) { const js = ['record.js', ...(trial.software ? ['hold.js'] : []), 'drive.js'].map((n) => `<script>${readFileSync(join(here, n), 'utf8').replaceAll('</script', '<\\/script')}</script>`).join('\n'); return res.end(readFileSync(f, 'utf8').replace(/<head[^>]*>/i, (h) => h + `\n<script>window.__trial = ${JSON.stringify(trial).replaceAll('<', '\\u003c')}</script>\n` + js)); }
  createReadStream(f).pipe(res);
}).listen(port, '127.0.0.1', () => ready(`http://127.0.0.1:${port}/?${trial.query ?? ''}`)); });
