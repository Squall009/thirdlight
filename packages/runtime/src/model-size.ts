/** How large the models of a game's objects are. */
import type { EntityV3 } from '@thirdlight/project-model';

import { modelBoundsBox } from './prop-light-shape';
import type { ModelBounds, TransformState } from './types';
import { worldTransformOf } from './world-transform';

/** The objects as they stand. */
export interface Standing {
  readonly curr: ReadonlyMap<string, TransformState>;
  parentOf(id: string): string | null | undefined;
}

/** m: the largest side of an object's model where the object stands, by the bounds its asset was imported with (0: it has none). */
export function modelSizes(objects: Standing, bounds: Readonly<Record<string, ModelBounds>> | undefined): (e: EntityV3) => number {
  return (e) => {
    const world = worldTransformOf(e.id, objects.curr, (id) => objects.parentOf(id));
    const box = world === undefined ? null : modelBoundsBox(e.components as unknown as Readonly<Record<string, unknown>>, world, bounds);
    return box === null ? 0 : 2 * Math.max(...box.half);
  };
}
