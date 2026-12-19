/**
 * The shell's CPU profile and trace window at their boundary: which protocol methods are sent, the files written
 * under the shell's names into the captures folder (real files), the keep rule counting a capture and its profile as
 * a pair, and the refusals (no attach without the flag, a failed attach a log line).
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CPU_PROFILE_FILE_PATTERN, PROFILE_CAPTURE_FILE_PATTERN, profileCaptureFileNameAt, TRACE_FILE_PATTERN } from '@thirdlight/shared';
import { CAPTURES_DIR, CAPTURES_KEPT, installCaptureSaves, type CaptureDownload } from './captures';
import { CPU_PROFILE_METHODS, CPU_PROFILE_SAMPLING_US, cpuProfileNameFor, startCpuProfiles, type ProfilerDebugger } from './cpu-profile';
import { GAME_HOST, GAME_SCHEME } from './policy';
import { traceOnce, type TraceRecorder } from './trace';

const roots: string[] = [];
const tempDir = (): string => {
  const base = process.env['TMPDIR'] ?? join(process.cwd(), '.tmp');
  mkdirSync(base, { recursive: true });
  const d = mkdtempSync(join(base, 'tl-cpu-'));
  roots.push(d);
  return d;
};
afterEach(() => {
  for (const d of roots.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Electron's debugger as the shell sees it: the methods sent, a detach to fire, an attach that may fail. */
function fakeDebugger(o: { attachFails?: boolean } = {}) {
  const sent: string[] = [];
  let attached = false;
  let onDetach: ((e: unknown, reason: string) => void) | null = null;
  let profiles = 0;
  const dbg: ProfilerDebugger & { sent: string[]; fireDetach(reason: string): void } = {
    sent,
    attach() {
      if (o.attachFails === true) throw new Error('Another debugger is already attached');
      attached = true;
    },
    detach() {
      attached = false;
    },
    isAttached: () => attached,
    async sendCommand(method: string, params?: unknown) {
      sent.push(params === undefined ? method : `${method} ${JSON.stringify(params)}`);
      if (method === 'Profiler.stop') return { profile: { nodes: [], startTime: 0, endTime: 1, n: (profiles += 1) } };
      return {};
    },
    on(_ev, l) {
      onDetach = l;
      return dbg;
    },
    fireDetach(reason) {
      attached = false;
      onDetach?.({}, reason);
    },
  };
  return dbg;
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};
const at = (minute: number): string => profileCaptureFileNameAt(new Date(Date.UTC(2026, 11, 18, 10, minute, 0)).toISOString());
const BLOB = `blob:${GAME_SCHEME}://${GAME_HOST}/5b1c7e2a-0000-4000-8000-000000000000`;

describe('the shell\'s CPU profile beside each capture', () => {
  it('saves one window and detaches by default, with no profiler restart on later captures', async () => {
    const userData = tempDir();
    mkdirSync(join(userData, CAPTURES_DIR), { recursive: true });
    const dbg = fakeDebugger();
    const p = startCpuProfiles(dbg, userData, () => undefined);
    await settle();
    await p.captured('unrelated.json');
    await p.captured(at(1));
    await p.captured(at(2));
    expect(readdirSync(join(userData, CAPTURES_DIR))).toEqual([cpuProfileNameFor(at(1))]);
    expect(dbg.sent.filter((m) => m === 'Profiler.start' || m === 'Profiler.stop')).toEqual(['Profiler.start', 'Profiler.stop']);
    expect(dbg.isAttached()).toBe(false);
    expect(p.running).toBe(false);
    expect(p.written).toBe(1);
  });

  it('attaches to the page given, sends only Profiler methods at 1 ms, writes one profile a capture under the capture\'s time', async () => {
    const userData = tempDir();
    const lines: string[] = [];
    const dbg = fakeDebugger();
    const p = startCpuProfiles(dbg, userData, (l) => lines.push(l), true);
    await settle();
    expect(dbg.isAttached()).toBe(true);
    expect(p.running).toBe(true);
    // The capture download drives it: the saves handler hands each capture's name on.
    const session: { l: ((e: unknown, item: CaptureDownload) => void) | null; on(ev: 'will-download', l: (e: unknown, item: CaptureDownload) => void): unknown } = { l: null, on(_e, l) { this.l = l; return this; } };
    const turns: Promise<void>[] = [];
    installCaptureSaves(session, 60, userData, () => undefined, (name) => void turns.push(p.captured(name)));
    for (const minute of [1, 2]) {
      const name = at(minute);
      session.l!({}, { getURL: () => BLOB, getFilename: () => name, setSavePath: (path) => writeFileSync(path, '{}'), once: () => undefined });
      await Promise.all(turns);
    }
    // Another download is no capture: no profile for it.
    await p.captured('save.json');
    await settle();
    const files = readdirSync(join(userData, CAPTURES_DIR)).sort();
    expect(files.filter((f) => CPU_PROFILE_FILE_PATTERN.test(f))).toEqual([cpuProfileNameFor(at(1)), cpuProfileNameFor(at(2))]);
    expect(files.filter((f) => PROFILE_CAPTURE_FILE_PATTERN.test(f))).toEqual([at(1), at(2)]);
    expect(JSON.parse(readFileSync(join(userData, CAPTURES_DIR, cpuProfileNameFor(at(2))!), 'utf8'))).toMatchObject({ n: 2 });
    expect(p.written).toBe(2);
    // Only the Profiler domain's methods, sampling every millisecond.
    expect(dbg.sent.every((m) => (CPU_PROFILE_METHODS as readonly string[]).includes(m.split(' ')[0]!))).toBe(true);
    expect(dbg.sent).toContain(`Profiler.setSamplingInterval {"interval":${CPU_PROFILE_SAMPLING_US}}`);
    expect(dbg.sent.filter((m) => m === 'Profiler.start')).toHaveLength(3);
    // DevTools takes the page: the profile ends with a log line and writes nothing more.
    dbg.fireDetach('replaced with devtools');
    await p.captured(at(3));
    expect(p.written).toBe(2);
    expect(lines.some((l) => l.includes('ended (debugger detached: replaced with devtools)'))).toBe(true);
    p.end('quitting');
    expect(lines.filter((l) => l.includes('ended'))).toHaveLength(1);
  });

  it('a failed attach is a log line and no profile; the game runs on', async () => {
    const userData = tempDir();
    const lines: string[] = [];
    const p = startCpuProfiles(fakeDebugger({ attachFails: true }), userData, (l) => lines.push(l));
    await p.captured(at(1));
    expect(p.running).toBe(false);
    expect(p.written).toBe(0);
    expect(lines).toEqual(['cpu profile: the debugger did not attach (Another debugger is already attached); no profile']);
  });

  it('the folder keeps the newest 30 of each kind: captures and their profiles go as pairs, other files stay', async () => {
    const userData = tempDir();
    const dir = join(userData, CAPTURES_DIR);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'notes.txt'), 'mine');
    const dbg = fakeDebugger();
    const p = startCpuProfiles(dbg, userData, () => undefined, true);
    await settle();
    for (let m = 0; m < CAPTURES_KEPT + 3; m += 1) {
      writeFileSync(join(dir, at(m)), '{}');
      await p.captured(at(m));
    }
    const files = readdirSync(dir).sort();
    const captures = files.filter((f) => PROFILE_CAPTURE_FILE_PATTERN.test(f));
    const profiles = files.filter((f) => CPU_PROFILE_FILE_PATTERN.test(f));
    expect(captures).toHaveLength(CAPTURES_KEPT);
    expect(profiles).toEqual(captures.map((c) => cpuProfileNameFor(c)));
    expect(files).toContain('notes.txt');
  });
});

describe('the shell\'s one trace window', () => {
  it('records the listed categories only, once, after the delay, into the captures folder under the shell\'s name', async () => {
    const userData = tempDir();
    const calls: string[] = [];
    const waits: number[] = [];
    const tracing: TraceRecorder = {
      async startRecording(o) {
        calls.push(`start ${o.included_categories.join(',')} -${o.excluded_categories.join(',')}`);
      },
      async stopRecording(path) {
        writeFileSync(path!, '{"traceEvents":[]}');
        calls.push('stop');
        return path!;
      },
    };
    const path = await traceOnce(tracing, 20, userData, () => undefined, (fn, ms) => { waits.push(ms); fn(); }, () => new Date(Date.UTC(2026, 11, 18, 10, 0, 0)));
    expect(waits).toEqual([30_000, 20_000]);
    expect(calls).toEqual(['start cc,viz,gpu,gpu.dawn,disabled-by-default-devtools.timeline.frame -*', 'stop']);
    expect(path).toBe(join(userData, CAPTURES_DIR, 'thirdlight-trace-2026-12-18T10-00-00Z.json'));
    expect(readdirSync(join(userData, CAPTURES_DIR)).filter((f) => TRACE_FILE_PATTERN.test(f))).toHaveLength(1);
  });

  it('a trace that cannot start is a log line and no file', async () => {
    const userData = tempDir();
    const lines: string[] = [];
    const tracing: TraceRecorder = { startRecording: () => Promise.reject(new Error('busy')), stopRecording: () => Promise.reject(new Error('never')) };
    expect(await traceOnce(tracing, 10, userData, (l) => lines.push(l), (fn) => fn())).toBeNull();
    expect(lines).toEqual(['trace: did not start (busy)']);
  });
});
