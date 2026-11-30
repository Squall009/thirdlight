/**
 * What the view's worker script runs (the editor's and an export's
 * `mesh-worker.js`): a worker's own end of the channel and every job's
 * handler. A page starts a worker of the script for each job kind; each
 * handler ignores the others' messages.
 *
 * This module imports no three.js: the worker bundle stays small.
 */
export { meshWorkerGlobalEndpoint } from './worker-port';
export { runBlockMeshWorker } from './block-mesh-worker';
export { runTerrainPackWorker } from './terrain-pack-worker';
export { runCoverWorker } from './cover-worker';
export { runScatterWorker } from './scatter-worker';
export { runArchitectureWorker } from './architecture-worker';
export { runDecalClipWorker } from './decal-clip-worker';
