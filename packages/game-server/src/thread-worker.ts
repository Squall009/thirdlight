/** One of Node's worker threads as a worker of the voxel pool. */
import { Worker } from 'node:worker_threads';

import type { PoolWorker } from '@thirdlight/voxel';

export function threadWorker(file: string): PoolWorker {
  const worker = new Worker(file, { name: 'voxels' });
  return {
    post: (message, transfer) => worker.postMessage(message, transfer),
    listen: (onMessage, onError) => {
      worker.on('message', onMessage);
      worker.on('error', onError);
    },
    terminate: () => void worker.terminate(),
  };
}
