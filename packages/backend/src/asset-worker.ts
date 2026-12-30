/**
 * An import thread (built to `dist/backend/asset-worker.mjs`): one message
 * `{id, job, input}` in, one `{id, result}` out (`asset-jobs.ts`), in order.
 */
import { parentPort } from 'node:worker_threads';

import { guardCompression } from './ending-threads';
import { runAssetJob, type AssetJobName } from './asset-jobs';

guardCompression();

let queue: Promise<void> = Promise.resolve();
parentPort?.on('message', (m: { id: number; job: AssetJobName; input: never }) => {
  queue = queue.then(async () => {
    parentPort!.postMessage({ id: m.id, result: await runAssetJob(m.job, m.input) });
  });
});
