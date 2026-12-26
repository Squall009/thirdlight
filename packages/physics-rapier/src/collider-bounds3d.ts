/**
 * How far one collider reaches: from its centre in any direction, and in one
 * direction of the world as it lies now.
 */
import type { PhysicsVec3 } from '@thirdlight/runtime';
import * as RAPIER from '@dimforge/rapier3d-compat';

const dot = (a: PhysicsVec3, b: PhysicsVec3): number => a.x * b.x + a.y * b.y + a.z * b.z;

/** Rotate `v` by a unit quaternion. */
function turn(q: RAPIER.Rotation, v: PhysicsVec3): PhysicsVec3 {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return { x: v.x + q.w * tx + (q.y * tz - q.z * ty), y: v.y + q.w * ty + (q.z * tx - q.x * tz), z: v.z + q.w * tz + (q.x * ty - q.y * tx) };
}

/**
 * The lowest point along `u` of one collider (its world pose): exact for a
 * box, ball, capsule and cylinder; a hull's points; any other shape its
 * centre less its bounding radius (conservative: it counts as lower).
 */
export function colliderLowAlong(c: RAPIER.Collider, u: PhysicsVec3): number {
  const t = c.translation();
  const q = c.rotation();
  const centre = dot(t, u);
  const axisY = (): number => Math.abs(dot(turn(q, { x: 0, y: 1, z: 0 }), u));
  switch (c.shape.type) {
    case RAPIER.ShapeType.Cuboid: {
      const h = c.halfExtents() ?? { x: 0, y: 0, z: 0 };
      return centre - (h.x * Math.abs(dot(turn(q, { x: 1, y: 0, z: 0 }), u)) + h.y * axisY() + h.z * Math.abs(dot(turn(q, { x: 0, y: 0, z: 1 }), u)));
    }
    case RAPIER.ShapeType.Ball:
      return centre - c.radius();
    case RAPIER.ShapeType.Capsule:
      return centre - (c.halfHeight() * axisY() + c.radius());
    case RAPIER.ShapeType.Cylinder: {
      const a = axisY();
      return centre - (c.halfHeight() * a + c.radius() * Math.sqrt(Math.max(0, 1 - a * a)));
    }
    case RAPIER.ShapeType.ConvexPolyhedron: {
      const v = c.vertices();
      let low = Infinity;
      for (let i = 0; i + 2 < v.length; i += 3) low = Math.min(low, dot(turn(q, { x: v[i]!, y: v[i + 1]!, z: v[i + 2]! }), u));
      return centre + low;
    }
    default:
      return centre - colliderReach(c);
  }
}

/** A generous bounding radius of one collider around its own centre. */
export function colliderReach(c: RAPIER.Collider): number {
  switch (c.shape.type) {
    case RAPIER.ShapeType.Cuboid: {
      const h = c.halfExtents() ?? { x: 0, y: 0, z: 0 };
      return Math.hypot(h.x, h.y, h.z);
    }
    case RAPIER.ShapeType.Ball:
      return c.radius();
    case RAPIER.ShapeType.Capsule:
      return c.halfHeight() + c.radius();
    case RAPIER.ShapeType.Cylinder:
      return Math.hypot(c.halfHeight(), c.radius());
    case RAPIER.ShapeType.ConvexPolyhedron: {
      const v = c.vertices();
      let r = 0;
      for (let i = 0; i + 2 < v.length; i += 3) r = Math.max(r, Math.hypot(v[i]!, v[i + 1]!, v[i + 2]!));
      return r;
    }
    default:
      return 64;
  }
}
