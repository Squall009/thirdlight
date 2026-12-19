/**
 * `--tl-trace=<seconds>`: one browser trace window a run, to see where Chromium itself waits (begin-frames held back
 * behind a swap not yet acknowledged, the GPU process's present), which no page measure reaches. It starts
 * {@link TRACE_DELAY_MS} after the game's page loaded (past the load's work), records only the compositor's, the GPU
 * process's (including native Dawn scopes) and frame scheduling's categories, and is written under the shell's own name
 * (`thirdlight-trace-<time>.json`) into the captures folder, kept by the folder's rule. Nothing is sent anywhere. The
 * file opens in Perfetto or `chrome://tracing`.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { profileCaptureFileNameAt } from '@thirdlight/shared';
import { CAPTURES_DIR, pruneCaptures } from './captures';

/** How long after the page's load the window starts (ms). */
export const TRACE_DELAY_MS = 30_000;
/** The categories recorded: the compositor and frame scheduling (cc, viz), the GPU process (gpu), frame timing. */
export const TRACE_CATEGORIES: readonly string[] = Object.freeze(['cc', 'viz', 'gpu', 'gpu.dawn', 'disabled-by-default-devtools.timeline.frame']);

/** The part of Electron's `contentTracing` the trace uses. */
export interface TraceRecorder {
  startRecording(options: { included_categories: string[]; excluded_categories: string[] }): Promise<void>;
  stopRecording(resultFilePath?: string): Promise<string>;
}

/** The trace's file name for when it started (an ISO 8601 UTC time). */
export function traceFileNameAt(isoDate: string): string {
  return profileCaptureFileNameAt(isoDate).replace(/^thirdlight-profile-/, 'thirdlight-trace-');
}

/**
 * Records one window of `seconds` into `<userData>/captures/`, starting `delayMs` from now (the page's load).
 * `later` is the timer (the test's runs at once). Resolves with the file's path, or null when it failed (a log line).
 */
export function traceOnce(tracing: TraceRecorder, seconds: number, userData: string, log: (line: string) => void, later: (fn: () => void, ms: number) => void = (fn, ms) => void setTimeout(fn, ms), now: () => Date = () => new Date(), delayMs: number = TRACE_DELAY_MS): Promise<string | null> {
  const dir = join(userData, CAPTURES_DIR);
  return new Promise((resolve) => {
    later(() => {
      mkdirSync(dir, { recursive: true });
      const path = join(dir, traceFileNameAt(now().toISOString()));
      tracing
        .startRecording({ included_categories: [...TRACE_CATEGORIES], excluded_categories: ['*'] })
        .then(() => {
          log(`trace: recording ${seconds} s`);
          later(() => {
            tracing.stopRecording(path).then(
              (written) => {
                log(`trace saved: ${written}`);
                for (const n of pruneCaptures(dir)) log(`deleted (keeping the newest of each kind): ${n}`);
                resolve(written);
              },
              (e: unknown) => {
                log(`trace: not written (${e instanceof Error ? e.message : String(e)})`);
                resolve(null);
              },
            );
          }, seconds * 1000);
        })
        .catch((e: unknown) => {
          log(`trace: did not start (${e instanceof Error ? e.message : String(e)})`);
          resolve(null);
        });
    }, delayMs);
  });
}
