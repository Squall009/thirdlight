/**
 * What is solid in the 3D world, for those who read a level's floors from it
 * (`PhysicsPort3D.solids`): each body whole and where it is now, and word of
 * those that came, went or moved.
 *
 * Somebody who is walked through, or whom others meet in its place, holds
 * nobody and is left out. While nobody listens nothing is told or kept.
 */
import type * as RAPIER from '@dimforge/rapier3d-compat';
import type { PhysicsQuat, PhysicsVec3, SolidBodies3D, StaticColliderSpec3D } from '@thirdlight/runtime';

export interface SolidsParts {
  readonly specs: ReadonlyMap<string, StaticColliderSpec3D>;
  readonly bodies: ReadonlyMap<string, RAPIER.RigidBody>;
  readonly collidersOf: ReadonlyMap<string, readonly RAPIER.Collider[]>;
  /** A spec with its shape's arrays, which the world's colliders hold once they are made. */
  whole(spec: StaticColliderSpec3D, colliders: readonly RAPIER.Collider[]): StaticColliderSpec3D;
}

/** A mover has moved when it is so far (m), or so much turned (1 less the cosine of half the angle: 0.05°), from where it was told to be. */
const MOVED = 1e-3;
const TURNED = 1e-7;

const holdsNobody = (spec: StaticColliderSpec3D): boolean => spec.yields === true || spec.among === true;
const moves = (spec: StaticColliderSpec3D): boolean => spec.kinematic === true || spec.dynamic !== undefined;

export class Solids3D implements SolidBodies3D {
  private listener: ((entityId: string) => void) | null = null;
  /** Where the movers were when there was last word of them: one that creeps along is told of too. */
  private readonly told = new Map<string, { position: PhysicsVec3; rotation: PhysicsQuat }>();

  constructor(private readonly d: SolidsParts) {}

  ids(): Iterable<string> {
    return this.d.specs.keys();
  }

  of(entityId: string): StaticColliderSpec3D | null {
    const at = this.at(entityId);
    if (at === null) return null;
    const spec = this.d.specs.get(entityId)!;
    const colliders = this.d.collidersOf.get(entityId);
    return { ...(colliders === undefined ? spec : this.d.whole(spec, colliders)), position: at.position, rotation: at.rotation };
  }

  at(entityId: string): { readonly position: PhysicsVec3; readonly rotation: PhysicsQuat } | null {
    const spec = this.d.specs.get(entityId);
    if (spec === undefined || holdsNobody(spec)) return null;
    const body = this.d.bodies.get(entityId);
    if (body === undefined || !moves(spec)) return spec;
    return body.isEnabled() ? poseOf(body) : null;
  }

  watch(changed: ((entityId: string) => void) | null): void {
    this.listener = changed;
    this.told.clear();
  }

  /** A body came, went or is somewhere else. */
  readonly changed = (entityId: string): void => {
    if (this.listener === null) return;
    this.told.delete(entityId);
    this.listener(entityId);
  };

  /** A mover goes to a pose with the next step. */
  posed(spec: StaticColliderSpec3D | undefined, body: RAPIER.RigidBody, position: Readonly<PhysicsVec3>, rotation: Readonly<PhysicsQuat>): void {
    if (this.listener === null || spec === undefined || holdsNobody(spec)) return;
    let at = this.told.get(spec.entityId);
    if (at === undefined) this.told.set(spec.entityId, (at = poseOf(body)));
    const { position: p, rotation: q } = at;
    const turned = 1 - Math.abs(q.x * rotation.x + q.y * rotation.y + q.z * rotation.z + q.w * rotation.w) > TURNED;
    if (!turned && Math.hypot(p.x - position.x, p.y - position.y, p.z - position.z) <= MOVED) return;
    Object.assign(p, position);
    Object.assign(q, rotation);
    this.listener(spec.entityId);
  }

  /** Every body that can be somewhere else than where it was made is back there (a run starts again). */
  restarted(): void {
    if (this.listener !== null) for (const [id, spec] of this.d.specs) if (moves(spec) && !holdsNobody(spec)) this.changed(id);
  }
}

function poseOf(body: RAPIER.RigidBody): { position: PhysicsVec3; rotation: PhysicsQuat } {
  const t = body.translation();
  const r = body.rotation();
  return { position: { x: t.x, y: t.y, z: t.z }, rotation: { x: r.x, y: r.y, z: r.z, w: r.w } };
}
