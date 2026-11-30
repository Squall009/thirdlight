/**
 * The exported game's view worker entry (`js/mesh-worker.js`): the
 * three-adapter's ground cover generator, scatter set preparer, architecture
 * generator and decal clipper on the worker's global. It loads no three.js.
 */
import { meshWorkerGlobalEndpoint, runArchitectureWorker, runCoverWorker, runDecalClipWorker, runScatterWorker } from '@thirdlight/three-adapter/mesh-worker-script';

// Ground cover, scatter sets, generated architecture and clipped decals: each ignores the others' messages (a page starts a worker of this script for each).
const endpoint = meshWorkerGlobalEndpoint();
runCoverWorker(endpoint);
runScatterWorker(endpoint);
runArchitectureWorker(endpoint);
runDecalClipWorker(endpoint);
