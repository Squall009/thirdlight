/**
 * A streaming ring's radius bounds (metres): the rings a voxel world keeps
 * round its focus and its relief distance. In a module of its own with no
 * imports, so it is there whatever loads first.
 */

/** A ring's radius (metres). */
export const STREAMING_RADIUS_LIMITS = Object.freeze({ min: 1, max: 100_000 });
