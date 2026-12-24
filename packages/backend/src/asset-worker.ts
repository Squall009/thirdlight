/**
 * An import thread (built to `dist/backend/asset-worker.mjs`): one message
 * `{id, job, input}` in, one `{id, result}` out (`asset-jobs.ts`), in order.
 * A job that throws answers a refusal, so one unreadable file never ends the
 * thread the next one runs on.
 */
import { parentPort } from 'node:worker_threads';

import { ASSET_JOBS, type AssetJobName } from './asset-jobs';

let queue: Promise<void> = Promise.resolve();
parentPort?.on('message', (m: { id: number; job: AssetJobName; input: never }) => {
  queue = queue.then(async () => {
    let result: unknown;
    try {
      result = await ASSET_JOBS[m.job](m.input);
    } catch (e) {
      result = { ok: false, code: 'import_failed', message: e instanceof Error ? e.message : String(e) };
    }
    parentPort!.postMessage({ id: m.id, result });
  });
});
