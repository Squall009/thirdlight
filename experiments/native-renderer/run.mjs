// node run.mjs TRIAL.json: on a Windows PC, captures a frame of an exported game in the Electron its build already holds, then
// draws and measures it with the native program. Nothing is installed; everything written is under trial.out.
// TRIAL.json: { build: folder of the Windows build, out: new folder, width?, height?, query, world, pieces, settle, buttons, last, pause, bench, seconds, only?: "capture" | "draw" }
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url)); const trial = JSON.parse(readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, ''));
const build = resolve(trial.build), out = resolve(trial.out), app = join(build, 'resources', 'app'); mkdirSync(out, { recursive: true });
const run = (file, args, env, minutes) => new Promise((ok) => { let text = ''; const p = spawn(file, args, { env: { ...process.env, ...env }, cwd: out, stdio: ['ignore', 'pipe', 'pipe'] }); const t = setTimeout(() => { console.log('out of time, ended'); p.kill(); }, minutes * 60000); for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { text += d; process.stdout.write(d); }); p.on('error', (e) => console.log(String(e))); p.on('close', (code) => { clearTimeout(t); ok({ code, text }); }); });
if (trial.only !== 'draw') {
  const shell = join(out, 'shell'); const exe = readdirSync(build).filter((f) => f.endsWith('.exe')).sort((a, b) => statSync(join(build, b)).size - statSync(join(build, a)).size)[0];
  if (!existsSync(shell)) cpSync(build, shell, { recursive: true, filter: (f) => f !== app && !f.startsWith(app + sep) });
  cpSync(join(here, 'capture'), join(shell, 'resources', 'app'), { recursive: true });
  const conf = join(out, 'trial.json'); writeFileSync(conf, JSON.stringify({ minutes: 8, ...trial, export: join(app, 'game'), out, dir: 'frame' }));
  const r = await run(join(shell, exe), [], { TRIAL_CONFIG: conf, ELECTRON_RUN_AS_NODE: undefined }, 10);
  if (r.code !== 0 || !existsSync(join(out, 'frame', 'reference.png'))) { console.log(`the capture failed (${r.code}), see ${join(out, 'capture.log')}`); process.exit(1); }
}
if (trial.only !== 'capture') {
  const r = await run(join(here, 'windows', 'native-renderer-trial.exe'), [join(out, 'frame'), '--png', join(out, 'native.png'), '--own', '--own-png', join(out, 'native-own-loop.png'), '--bench', trial.bench ?? '=1:1,=8:1,1:1,2:1,4:1,8:1,8:2,8:4,1:4', '--seconds', String(trial.seconds ?? 8)], {}, 10);
  appendFileSync(join(out, 'native.txt'), `\n${new Date().toISOString()} exit ${r.code}\n${r.text}`); console.log(`written: ${join(out, 'native.txt')}`); process.exit(r.code ?? 1);
}
