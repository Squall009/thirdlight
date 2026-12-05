/**
 * The start wrapper's exit status, with real processes: a backend child that
 * dies by a signal nobody forwarded makes the wrapper fail (128 + the signal,
 * so systemd's Restart=on-failure restarts it), while a SIGTERM the wrapper
 * forwards still ends in the clean exit. The wrapper logs how its child ended.
 */
import { spawn } from 'node:child_process';
import { constants as osConstants } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { wrapperExitCode } from '../tools/start.mjs';

const START = pathToFileURL(join(resolve(import.meta.dirname, '..'), 'tools', 'start.mjs')).href;

/** A wrapper process running `supervise` over a child that runs `childCode`. */
const HARNESS = `
import { spawn } from 'node:child_process';
import { supervise } from ${JSON.stringify(START)};
const child = spawn(process.execPath, ['-e', process.env.CHILD_CODE], { stdio: ['ignore', 'inherit', 'inherit'] });
supervise(child);
`;

interface Ended {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

function runWrapper(childCode: string, onReady?: (pid: number) => void): Promise<Ended> {
  return new Promise((done, failed) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', HARNESS], {
      env: { ...process.env, CHILD_CODE: childCode },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (c: Buffer) => {
      stdout += c.toString();
      if (onReady && stdout.includes('ready')) {
        const ready = onReady;
        onReady = undefined;
        ready(p.pid!);
      }
    });
    p.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
    p.on('error', failed);
    p.on('close', (status, signal) => done({ status, signal, stdout, stderr }));
  });
}

describe('tools/start.mjs: the backend child ends', () => {
  it('a child that kills itself with SIGKILL makes the wrapper exit 128 + 9', async () => {
    const r = await runWrapper(`process.kill(process.pid, 'SIGKILL')`);
    expect(r.signal).toBeNull();
    expect(r.status).toBe(128 + osConstants.signals.SIGKILL);
    expect(r.stderr).toContain('start: the backend was killed by SIGKILL; exiting 137');
  });

  it('a forwarded SIGTERM the child handles ends in the clean exit, logged with its signal', async () => {
    // As the backend does: close on SIGTERM and exit 0 itself.
    const child = `process.on('SIGTERM', () => { process.stdout.write('closing\\n'); process.exit(0); }); process.stdout.write('ready\\n'); setInterval(() => {}, 1000);`;
    const r = await runWrapper(child, (pid) => process.kill(pid, 'SIGTERM'));
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('closing');
    expect(r.stderr).toContain('start: SIGTERM received; stopping the backend');
    expect(r.stderr).toContain('start: the backend exited with code 0; exiting 0');
  });

  it('a child killed by the very signal the wrapper forwarded is a clean stop', async () => {
    const r = await runWrapper(`process.stdout.write('ready\\n'); setInterval(() => {}, 1000);`, (pid) => process.kill(pid, 'SIGTERM'));
    expect(r.status).toBe(0);
    expect(r.stderr).toContain('was killed by SIGTERM (forwarded); exiting 0');
  });

  it('a child that fails with a code passes it on', async () => {
    const r = await runWrapper(`process.exit(3)`);
    expect(r.status).toBe(3);
  });

  it('the rule: an unforwarded signal is 128 + its number; nothing known is 1', () => {
    expect(wrapperExitCode(null, 'SIGSEGV', null)).toBe(128 + osConstants.signals.SIGSEGV);
    expect(wrapperExitCode(null, 'SIGTERM', 'SIGINT')).toBe(128 + osConstants.signals.SIGTERM);
    expect(wrapperExitCode(null, 'SIGINT', 'SIGINT')).toBe(0);
    expect(wrapperExitCode(0, null, null)).toBe(0);
    expect(wrapperExitCode(null, null, null)).toBe(1);
  });
});
