/**
 * A camera's queries of the physics world: the ray, the sphere cast and the
 * sphere overlap its pull-in asks (camera-pull-in.ts). They leave out the
 * camera's own ignored entity and every collider nothing draws (a voxel
 * world's barrier body: the host names it), so a camera never pulls in
 * before a wall the player cannot see. Only the camera's queries do:
 * characters, bodies and scripts' physics queries still meet those colliders.
 */
import type { CameraWorld } from './camera-brain';
import { ignoring, rayStoppedShort } from './camera-pull-in';
import type { PhysicsPort3D, PhysicsQueryFilter3D } from './ports';

/** The filter of a camera's query: not `ignore`'s colliders, and none `undrawn` names. */
export function cameraFilter(ignore: string | null | undefined, undrawn: (id: string) => boolean): PhysicsQueryFilter3D {
  const own = ignoring(ignore)?.accept;
  return { accept: (id) => (own === undefined || own(id)) && !undrawn(id) };
}

/** The camera's physics queries over the port `port()` gives now (undefined: none, nothing is met). */
export function cameraPhysics(port: () => PhysicsPort3D | undefined, undrawn: (id: string) => boolean): Required<Pick<CameraWorld, 'raycast' | 'castSphere' | 'sphereOverlaps'>> {
  return {
    raycast: (origin, direction, maxDistance, ignore) => {
      const p = port();
      if (p === undefined || typeof p.raycast !== 'function') return null;
      const hit = p.raycast({ x: origin[0], y: origin[1], z: origin[2] }, { x: direction[0], y: direction[1], z: direction[2] }, maxDistance, cameraFilter(ignore, undrawn));
      return hit === null ? null : { distance: hit.distance };
    },
    castSphere: (origin, direction, radius, maxDistance, ignore) => {
      const p = port();
      if (p === undefined) return null;
      if (typeof p.castSphere !== 'function') {
        // A port without sphere casts: the ray, stopped the radius short.
        const ray = typeof p.raycast === 'function' ? p.raycast({ x: origin[0], y: origin[1], z: origin[2] }, { x: direction[0], y: direction[1], z: direction[2] }, maxDistance + radius, cameraFilter(ignore, undrawn)) : null;
        return ray === null ? null : { distance: rayStoppedShort(ray.distance, radius) };
      }
      const hit = p.castSphere({ x: origin[0], y: origin[1], z: origin[2] }, { x: direction[0], y: direction[1], z: direction[2] }, radius, maxDistance, cameraFilter(ignore, undrawn));
      return hit === null ? null : { distance: hit.distance };
    },
    sphereOverlaps: (center, radius, ignore) => {
      const p = port();
      return p !== undefined && typeof p.overlap === 'function' && p.overlap({ type: 'sphere', radius }, { x: center[0], y: center[1], z: center[2] }, undefined, cameraFilter(ignore, undrawn)).length > 0;
    },
  };
}
