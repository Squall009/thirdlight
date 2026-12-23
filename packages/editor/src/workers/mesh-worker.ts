/**
 * The view worker's entry (bundled to dist/editor/mesh-worker.js for the
 * Scene view and dist/preview/mesh-worker.js for Play): the three-adapter's
 * ground cover generator, scatter set preparer, decal clipper and model file reader on the
 * worker's global. It loads no three.js.
 */
import { meshWorkerGlobalEndpoint, runCoverWorker, runDecalClipWorker, runModelFileWorker, runScatterWorker } from '@thirdlight/three-adapter/mesh-worker-script';

// Ground cover, scatter sets, clipped decals and model files: each ignores the others' messages (a page starts a worker of this script for each).
const endpoint = meshWorkerGlobalEndpoint();
runCoverWorker(endpoint);
runScatterWorker(endpoint);
runDecalClipWorker(endpoint);
runModelFileWorker(endpoint);
