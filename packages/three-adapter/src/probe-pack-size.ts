/**
 * How large a packed probe tile is (`probe-pack.ts` has the layout). This
 * module imports no three.js: the worker that reads saved lighting finds each
 * tile in the file by it.
 */
import { PROBE_ATLAS_PADDING, PROBE_GPU_TEXELS } from '@thirdlight/project-model';

/** A tile's depth in the packed texture (texels along z). */
export function packedProbeDepth(resolution: readonly number[]): number {
  return PROBE_GPU_TEXELS * (resolution[2]! + 2 * PROBE_ATLAS_PADDING);
}

/** Half floats of a packed tile. */
export function packedProbeHalves(resolution: readonly number[]): number {
  return resolution[0]! * resolution[1]! * 4 * packedProbeDepth(resolution);
}
