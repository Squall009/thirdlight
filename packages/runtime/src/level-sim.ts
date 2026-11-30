/**
 * The level the simulation holds besides its voxel worlds: the splines (what
 * they make collides; `ctx.splines`) and, kept as read, generated
 * architecture's colliders.
 *
 * Their colliders are built in one batch point (`flushCollision`, before a
 * step's physics phase and at the end of the step); the splines' made data
 * they collide with arrives decoded from the page (`addSplineData`).
 *
 * Deterministic: the page and the simulation worker run the same code on
 * the same data.
 */
import type { ArchitectureGraphLike, EntityV3, ModelColliderTable } from '@thirdlight/project-model';

import type { PhysicsPort3D } from './ports';
import { RuntimeSplines, type SplineSimData } from './splines';
import { RuntimeArchitecture } from './architecture';

export class RuntimeLevel {
  /** The loaded splines (`ctx.splines`; what they make collides). */
  readonly splines: RuntimeSplines;
  /** Generated architecture's colliders (made from its parameters here). */
  readonly architecture: RuntimeArchitecture;

  constructor(private readonly collide: boolean, modelColliders?: ModelColliderTable, architectureStyles?: readonly ArchitectureGraphLike[]) {
    this.splines = new RuntimeSplines(collide, modelColliders);
    this.architecture = new RuntimeArchitecture(collide, modelColliders, architectureStyles);
  }

  /** The splines' made data, decoded on the page (by digest). */
  addSplineData(items: readonly SplineSimData[]): void {
    if (items.length > 0) this.splines.addMade(items);
  }

  /** The level parts of loaded entities. */
  add(entities: readonly EntityV3[]): void {
    this.splines.add(entities);
    this.architecture.add(entities);
  }

  /** Forget unloaded objects; returns their collider ids (the caller removes them from the port). */
  remove(ids: ReadonlySet<string>): string[] {
    return [...this.splines.remove(ids), ...this.architecture.remove(ids)];
  }

  /** Build the colliders of what changed since the last flush. */
  flushCollision(port: PhysicsPort3D | undefined): void {
    this.splines.flush(this.collide ? port : undefined);
    this.architecture.flush(this.collide ? port : undefined);
  }
}
