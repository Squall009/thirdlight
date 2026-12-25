/**
 * The exported game's view worker entry (`js/mesh-worker.js`): the
 * three-adapter's ground cover generator, scatter set preparer, decal clipper,
 * file reader (the build's content files, model files) and saved lighting's
 * reader on the worker's global. It loads no three.js.
 */
import { meshWorkerGlobalEndpoint, runCoverWorker, runDecalClipWorker, runModelFileWorker, runSavedLightWorker, runScatterWorker } from '@thirdlight/three-adapter/mesh-worker-script';
import { exportContentReader } from './export-content-reader';

// Ground cover, scatter sets, clipped decals, files and saved lighting: each ignores the others' messages (a page starts a worker of this script for each).
const endpoint = meshWorkerGlobalEndpoint();
runCoverWorker(endpoint);
runScatterWorker(endpoint);
runDecalClipWorker(endpoint);
runModelFileWorker(endpoint, exportContentReader);
runSavedLightWorker(endpoint);
