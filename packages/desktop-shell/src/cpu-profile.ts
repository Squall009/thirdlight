/**
 * `--tl-cpu-profile` (with `--tl-capture` only): a V8 CPU profile of the game's page beside the first capture (or every capture with `=repeat`), to read
 * what the page's frame spends its time on below the engine's own spans (three's render, the browser's calls).
 *
 * The shell attaches Electron's debugger to the game window's page and to nothing else, and uses the `Profiler`
 * domain alone (no `Target`: the page's thread only, never a worker; no other domain; no remote debugging port).
 * Sampling every millisecond: a minute is 60,000 samples, plenty, and coarser sampling costs the frame less. The
 * capture's download drives it: when a capture is saved the profile so far is stopped, written under the shell's own
 * name with the capture's time (`thirdlight-cpu-<time>.cpuprofile`, a pair with `thirdlight-profile-<time>.json`)
 * into the same folder. Starting the profiler on a busy page can freeze it for hundreds of milliseconds,
 * so only an explicit repeat request starts another window. Writing is asynchronous. A failed attach, DevTools opening (one client at a time), the
 * window closing and quitting each end it with a log line; the game runs on. The file opens in Chrome's DevTools
 * (Performance, Load profile); an export's bundles are minified, so it is read against the same build's maps.
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PROFILE_CAPTURE_FILE_PATTERN } from '@thirdlight/shared';
import { CAPTURES_DIR, pruneCaptures } from './captures';

/** The sampling interval (µs). */
export const CPU_PROFILE_SAMPLING_US = 1000;
/** The only protocol methods the shell sends. */
export const CPU_PROFILE_METHODS = ['Profiler.enable', 'Profiler.setSamplingInterval', 'Profiler.start', 'Profiler.stop', 'Profiler.disable'] as const;
type ProfilerMethod = (typeof CPU_PROFILE_METHODS)[number];

/** The part of Electron's `webContents.debugger` the profiler uses. */
export interface ProfilerDebugger {
  attach(protocolVersion?: string): void;
  detach(): void;
  isAttached(): boolean;
  sendCommand(method: string, commandParams?: unknown): Promise<unknown>;
  on(event: 'detach', listener: (event: unknown, reason: string) => void): unknown;
}

/** The profile's file name for a capture's file name (null: not a capture's name). */
export function cpuProfileNameFor(captureName: string): string | null {
  if (!PROFILE_CAPTURE_FILE_PATTERN.test(captureName)) return null;
  return captureName.replace(/^thirdlight-profile-/, 'thirdlight-cpu-').replace(/\.json$/, '.cpuprofile');
}

export interface CpuProfiles {
  /** A capture was saved under `captureName`: write the profile so far beside it (and start the next only with `repeat`). */
  captured(captureName: string): Promise<void>;
  /** End profiling (the window closing, quitting): nothing more is written. */
  end(why: string): void;
  /** Profiles written so far. */
  readonly written: number;
  readonly running: boolean;
}

/**
 * Starts profiling the game's page through `dbg` (the game window's `webContents.debugger`), writing each profile
 * into `<userData>/captures/`.
 */
export function startCpuProfiles(dbg: ProfilerDebugger, userData: string, log: (line: string) => void, repeat = false): CpuProfiles {
  const dir = join(userData, CAPTURES_DIR);
  let running = false;
  let written = 0;
  let ended = false;
  const send = (method: ProfilerMethod, params?: unknown): Promise<unknown> => dbg.sendCommand(method, params);
  const begin = async (): Promise<void> => {
    await send('Profiler.setSamplingInterval', { interval: CPU_PROFILE_SAMPLING_US });
    await send('Profiler.start');
    running = true;
  };
  const end = (why: string): void => {
    if (ended) return;
    ended = true;
    running = false;
    log(`cpu profile: ended (${why})`);
    if (dbg.isAttached()) {
      try {
        dbg.detach();
      } catch {
        // Already gone with its page.
      }
    }
  };
  try {
    dbg.attach('1.3');
  } catch (e) {
    ended = true;
    log(`cpu profile: the debugger did not attach (${e instanceof Error ? e.message : String(e)}); no profile`);
    return { captured: async () => undefined, end: () => undefined, get written() { return 0; }, get running() { return false; } };
  }
  dbg.on('detach', (_e, reason) => end(`debugger detached: ${reason}`));
  void send('Profiler.enable')
    .then(begin)
    .then(
      () => log(`cpu profile: sampling every ${CPU_PROFILE_SAMPLING_US} µs, written beside each capture into ${dir}`),
      (e: unknown) => end(`could not start: ${e instanceof Error ? e.message : String(e)}`),
    );
  return {
    async captured(captureName) {
      const name = cpuProfileNameFor(captureName);
      if (ended || !running || name === null) return;
      running = false;
      try {
        const r = (await send('Profiler.stop')) as { profile?: unknown } | undefined;
        if (ended) return;
        if (repeat) await begin();
        else end('first capture complete');
        if (r?.profile === undefined) return;
        const path = join(dir, name);
        await writeFile(path, JSON.stringify(r.profile));
        written += 1;
        log(`cpu profile saved: ${path}`);
        for (const n of pruneCaptures(dir)) log(`deleted (keeping the newest of each kind): ${n}`);
      } catch (e) {
        log(`cpu profile: not written (${e instanceof Error ? e.message : String(e)})`);
        if (!repeat) end('capture failed');
        else if (!ended && !running) await begin().catch(() => end('could not start again'));
      }
    },
    end,
    get written() {
      return written;
    },
    get running() {
      return running;
    },
  };
}
