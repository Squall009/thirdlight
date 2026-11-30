/**
 * The view worker's entry (bundled to dist/editor/mesh-worker.js for the
 * Scene view and dist/preview/mesh-worker.js for Play): the three-adapter's
 * terrain packer, ground cover generator, scatter set preparer and architecture generator on the worker's global. It loads no
 * three.js.
 */
import { meshWorkerGlobalEndpoint, runArchitectureWorker, runCoverWorker, runDecalClipWorker, runScatterWorker, runTerrainPackWorker } from '@thirdlight/three-adapter/mesh-worker-script';

// Terrain tiles, ground cover, scatter sets, generated architecture and clipped decals: each ignores the others' messages (a page starts a worker of this script for each).
const endpoint = meshWorkerGlobalEndpoint();
runTerrainPackWorker(endpoint);
runCoverWorker(endpoint);
runScatterWorker(endpoint);
runArchitectureWorker(endpoint);
runDecalClipWorker(endpoint);
