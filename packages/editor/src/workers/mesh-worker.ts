/**
 * The view worker's entry (bundled to dist/editor/mesh-worker.js for the
 * Scene view and dist/preview/mesh-worker.js for Play): the three-adapter's
 * ground cover generator, scatter set preparer, decal clipper, file reader (a
 * play's content files, model files) and saved lighting's reader on the
 * worker's global. It loads no three.js.
 */
import { meshWorkerGlobalEndpoint, runCoverWorker, runDecalClipWorker, runModelFileWorker, runSavedLightWorker, runScatterWorker, type BuildFileReader } from '@thirdlight/three-adapter/mesh-worker-script';

/** A play's content files, under the folder its page names (no credentials: the folder's address is the play's own). */
const playFileReader: BuildFileReader = (root) => async (path) => {
  const res = await fetch(new URL(path, root), { credentials: 'omit' });
  if (!res.ok) throw new Error(`artifact read failed for ${path} (HTTP ${String(res.status)})`);
  return res.arrayBuffer();
};

// Ground cover, scatter sets, clipped decals, files and saved lighting: each ignores the others' messages (a page starts a worker of this script for each).
const endpoint = meshWorkerGlobalEndpoint();
runCoverWorker(endpoint);
runScatterWorker(endpoint);
runDecalClipWorker(endpoint);
runModelFileWorker(endpoint, playFileReader);
runSavedLightWorker(endpoint);
