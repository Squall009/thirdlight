/**
 * Setup for the unit files that share a worker (vitest.config.mts, project
 * `shared`). What a file leaves behind would reach the next file in the worker,
 * so after each file:
 * - esbuild's service process stops. A file that compiles scripts or exports
 *   starts it; in a fresh process a file it died with the file, in a shared
 *   worker it stayed (about 650 MB each, one per worker) and helped push a run
 *   past its memory cap. esbuild starts it again by itself on its next call.
 * - timers are real again, spies are restored (a spy on `performance.now`
 *   reaches every later file), and stubbed globals and environment variables
 *   are restored, in case a file faked or stubbed them without undoing it.
 *   A global replaced by plain assignment is not seen here: tests stub
 *   globals with vi.stubGlobal.
 * - the page's frame rate is unknown again, as in a fresh process: a file that
 *   drew frames at one leaves it set, and what has turns by it (frame-turns.ts)
 *   then skips frames in the files after it.
 */
import { afterAll, vi } from 'vitest';
import { frameArbiter } from '@thirdlight/shared';

afterAll(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  frameArbiter.setInterval(null);
  const esbuild = await import('esbuild');
  await esbuild.stop();
});
