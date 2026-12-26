/**
 * The worker thread a server's voxel worlds make their chunks on: the same
 * jobs an exported game's own voxel worker serves (load, derive, edit, ground
 * cover), with the decoder of the region files a browser uses too.
 */
import { parentPort } from 'node:worker_threads';

import { voxelCoverJobHandlers } from '@thirdlight/project-model/voxel-cover';
import { serveJobs, streamJobHandlers, type JobEndpoint } from '@thirdlight/voxel';
import { decompress } from 'fzstd';

const codec = { decompress: (bytes: Uint8Array): Uint8Array => decompress(bytes) };
serveJobs(parentPort as unknown as JobEndpoint, { ...streamJobHandlers(codec), ...voxelCoverJobHandlers(codec) });
