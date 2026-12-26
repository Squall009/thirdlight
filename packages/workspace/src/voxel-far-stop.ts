/**
 * The flag that stops far cache work part way: set by who no longer wants it, read by the thread that does it (its
 * memory is shared). A whole build reads it between columns and files (voxel-far-build.ts), a rebuild after a change
 * before each node it makes (voxel-far-cache.ts).
 */

/** Far cache work was stopped by its flag: what it left on disk is not the whole of it. */
export class FarBuildStopped extends Error {
  constructor() {
    super('the far build was stopped');
  }
}

/** A stop flag (shared with the thread that reads it): set with {@link stopFarBuild}. */
export function farBuildStop(): Int32Array {
  return new Int32Array(new SharedArrayBuffer(4));
}

/** Sets a stop flag: the work ends at its next step. */
export function stopFarBuild(flag: Int32Array): void {
  Atomics.store(flag, 0, 1);
}

/** Whether a stop flag is set. */
export function farBuildStopped(flag: Int32Array | undefined): boolean {
  return flag !== undefined && Atomics.load(flag, 0) !== 0;
}

/** Between two steps of far cache work: throws {@link FarBuildStopped} once its flag is set. */
export function farGoOn(flag: Int32Array | undefined): void {
  if (farBuildStopped(flag)) throw new FarBuildStopped();
}
