#!/usr/bin/env node
/**
 * `npm run lint`: ESLint over the whole workspace, in several processes side
 * by side.
 *
 * The rules that read types need a package's whole program in memory, and one
 * process keeps every program it opened to its end: over all packages that
 * was more than 7 GB. So each package's sources get a process of their own,
 * and everything outside them (tools, tests, configurations: rules without
 * types) gets one more. The largest package goes first, so that the last
 * process to end is a small one.
 *
 * Options are ESLint's and go to every process (`npm run lint -- --fix`).
 * With `--cache` each process keeps a cache of its own, keyed by content, in
 * node_modules/.cache/eslint/: one file written by several would lose what
 * the others found.
 *
 * Every process's findings are printed; the exit code is 1 when any of them
 * failed.
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ESLINT = fileURLToPath(new URL('../node_modules/eslint/bin/eslint.js', import.meta.url));

/** Processes at once: the three largest packages together stay under 10 GB. One core is left to whoever else works here. */
const PROCESSES_MAX = 3;
/** Heap of one process (MB): the largest package needs about 3.5 GB. */
const HEAP_MB = 5120;

/** The bytes of the files under a folder. */
function bytesUnder(dir) {
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true, recursive: true })) if (e.isFile()) n += statSync(join(e.parentPath, e.name)).size;
  return n;
}

/** What each process lints, in the order they start: each package's sources (`paths` for ESLint), then the rest of the workspace. */
export function lintJobs(root) {
  const packages = readdirSync(join(root, 'packages'))
    .filter((name) => existsSync(join(root, 'packages', name, 'src')))
    .map((name) => ({ name, bytes: bytesUnder(join(root, 'packages', name, 'src')) }))
    .sort((a, b) => b.bytes - a.bytes);
  return [
    ...packages.map(({ name }) => ({ name, paths: [`packages/${name}/src`] })),
    { name: 'the rest', paths: ['.', '--ignore-pattern', 'packages/*/src/**'] },
  ];
}

/** Runs one job: its exit code, what it printed and how long it took. */
function run(root, job, options) {
  const cache = options.includes('--cache') ? ['--cache-strategy', 'content', '--cache-location', `node_modules/.cache/eslint/${job.name.replaceAll(' ', '-')}`] : [];
  return new Promise((done) => {
    const t0 = Date.now();
    const child = spawn(process.execPath, [`--max-old-space-size=${HEAP_MB}`, ESLINT, ...job.paths, ...options, ...cache], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    child.stdout.on('data', (b) => out.push(b));
    child.stderr.on('data', (b) => out.push(b));
    child.on('close', (code, signal) => done({ job, ok: code === 0, code: code ?? signal, ms: Date.now() - t0, text: Buffer.concat(out).toString('utf8') }));
  });
}

async function main(root, options) {
  const t0 = Date.now();
  const waiting = lintJobs(root);
  const results = [];
  const worker = async () => {
    for (let job = waiting.shift(); job !== undefined; job = waiting.shift()) {
      const r = await run(root, job, options);
      results.push(r);
      process.stdout.write(r.text);
      // An exit without findings (out of memory, a broken configuration) names its package too.
      if (!r.ok) console.error(`lint: errors in ${job.name} (exit ${String(r.code)})`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(PROCESSES_MAX, availableParallelism() - 1)) }, worker));
  const failed = results.filter((r) => !r.ok);
  const slowest = results.reduce((a, b) => (b.ms > a.ms ? b : a));
  console.log(`lint: ${failed.length === 0 ? 'clean' : `FAILED: ${failed.map((r) => r.job.name).join(', ')}`} in ${((Date.now() - t0) / 1000).toFixed(1)} s (${results.length} processes; the longest: ${slowest.job.name}, ${(slowest.ms / 1000).toFixed(1)} s)`);
  return failed.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.cwd(), process.argv.slice(2));
