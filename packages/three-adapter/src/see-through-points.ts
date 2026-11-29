/**
 * Subjects that are points, not entities: a host names a point (world metres) under an id of its own
 * (`SeeThroughPatch.points`), and see-through measures it as a character standing there with the default
 * controller's capsule (its feet at the point). The editor's preview pins its subject at the cursor's point this
 * way, so the boxes it thins and cuts are the ones a character standing there would get in Play.
 */
import * as THREE from 'three/webgpu';
import { controllerCapsuleOf } from '@thirdlight/project-model';

import type { SeeThroughDeps } from './see-through';

/** A point subject's components: a controller with the default capsule. */
const STANDING = Object.freeze({ controller: Object.freeze({}) });

/** `d` with the points of `points` (by id) as subjects besides its entities: each a capsule standing on its point. */
export function withPointSubjects<D extends SeeThroughDeps>(d: D, points: ReadonlyMap<string, THREE.Vector3>): D {
  const half = controllerCapsuleOf(STANDING.controller).height / 2;
  return {
    ...d,
    // The capsule's middle is half its height over the feet.
    matrix: (id: string, out: THREE.Matrix4): boolean => {
      const p = points.get(id);
      if (p === undefined) return d.matrix(id, out);
      out.makeTranslation(p.x, p.y + half, p.z);
      return true;
    },
    drawn: (id: string): readonly THREE.Object3D[] => (points.has(id) ? [] : d.drawn(id)),
    components: (id: string): unknown => (points.has(id) ? STANDING : d.components(id)),
  };
}
