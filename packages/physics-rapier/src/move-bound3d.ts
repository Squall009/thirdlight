/**
 * The port's bound on a character's sweep: the correction applied is at
 * most the move asked plus an allowance (the snap and the skin when it
 * snapped to ground, a step's lift, a mover's push). A sweep past it is a
 * solver answer the port does not trust, never a reason to stop the game:
 * the move is cut back to the bound along its own direction (the depth of a
 * plane the character is locked to stays exact), counted, and the largest
 * one so far is kept for diagnostics with the bodies and the amounts.
 */
import type { PhysicsBoundOverrun, PhysicsDiagnostics, PhysicsPlane, PhysicsVec3 } from '@thirdlight/runtime';

/** The move cut back to the bound, and by how much it went past (null: within the bound). */
export function boundedMove(requested: PhysicsVec3, movement: PhysicsVec3, allowance: number, plane: PhysicsPlane | null): { movement: PhysicsVec3; excess: number } | null {
  const bound = Math.hypot(requested.x, requested.y, requested.z) + allowance;
  const len = Math.hypot(movement.x, movement.y, movement.z);
  if (!(len > bound + 1e-12)) return null;
  const k = bound / len;
  const cut = { x: movement.x * k, y: movement.y * k, z: movement.z * k };
  if (plane?.axis === 'x') cut.x = movement.x;
  if (plane?.axis === 'z') cut.z = movement.z;
  return { movement: cut, excess: len - bound };
}

/** What a world's sweeps went through: the steps begun inside a collider (the deepest kept) and the moves cut back to the bound (the largest kept). */
export class SweepStats {
  private penetrations = 0;
  private deepest: { entityId: string; depth: number; step: number } | null = null;
  private overruns = 0;
  private largest: PhysicsBoundOverrun | null = null;

  /** A step that began inside a collider (`step`: the port's step). */
  overlap(o: { entityId: string; depth: number }, step: number): void {
    this.penetrations += 1;
    if (this.deepest === null || o.depth > this.deepest.depth) this.deepest = { entityId: o.entityId, depth: o.depth, step };
  }

  /**
   * The move a sweep may apply: `movement` within the bound, else cut back
   * to it, the overrun counted with its bodies (`who`, asked only then).
   */
  bound(requested: PhysicsVec3, movement: PhysicsVec3, allowance: number, plane: PhysicsPlane | null, step: number, who: () => { characterId: string | undefined; entityId: string | null }): PhysicsVec3 | null {
    const over = boundedMove(requested, movement, allowance, plane);
    if (over === null) return null;
    const { characterId, entityId } = who();
    this.overruns += 1;
    if (this.largest === null || over.excess > this.largest.excess) this.largest = { ...(characterId !== undefined ? { characterId } : {}), entityId, requested: { ...requested }, applied: { ...movement }, allowance, excess: over.excess, step };
    return over.movement;
  }

  diagnostics(): Pick<PhysicsDiagnostics, 'penetrationCorrectedCount' | 'deepestOverlap' | 'boundOverrunCount' | 'largestBoundOverrun'> {
    return {
      penetrationCorrectedCount: this.penetrations,
      ...(this.deepest !== null ? { deepestOverlap: { ...this.deepest } } : {}),
      boundOverrunCount: this.overruns,
      ...(this.largest !== null ? { largestBoundOverrun: structuredClone(this.largest) } : {}),
    };
  }
}
