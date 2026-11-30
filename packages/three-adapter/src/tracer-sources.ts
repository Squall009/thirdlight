/**
 * The tracer's inputs made from what the engine already holds: a model's
 * distance-field bricks. Nothing is voxelized or resampled here; the tracer
 * reads the samples as they are.
 */
import type { DistanceBricks } from '@thirdlight/project-model';

import type { TraceModelInstance } from './tracer-objects';
import type { Affine } from './tracer-scene';

/** A model placed by `worldToLocal` (its world → root map): one instance per brick set, or only `piece`'s. */
export function traceModelInstancesOf(bricks: DistanceBricks, worldToLocal: Affine, piece: string | null = null): TraceModelInstance[] {
  return bricks.sets.filter((s) => piece === null || s.piece === piece).map((set) => ({ worldToLocal, set }));
}
