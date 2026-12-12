/** What scripts read of the fluids of the loaded voxel worlds (`ctx.water`). */

/** The fluid at a point (`ctx.water.at`). */
export interface WaterAt {
  /** The point is under the surface (the waves included). */
  readonly inFluid: boolean;
  /** The fluid's voxel material id (`ctx.voxels.materialOf` names it). */
  readonly material: number;
  /** The surface's height over the point with the waves the fluid draws (world metres). */
  readonly surfaceY: number;
  /** The surface's height as the cells hold it, without waves (world metres). */
  readonly stillY: number;
  /** How far the point is under the surface (metres; negative: over it). */
  readonly depth: number;
  /** The bottom of the fluid in the point's column (world metres): its bed. */
  readonly bedY: number;
  /** The fluid's flow at the surface over the point (m/s, x, y, z; y is 0 but in a fall). */
  readonly flow: readonly [number, number, number];
  /** Its speed (m/s). */
  readonly speed: number;
  /** The surface's normal there with the waves (unit). */
  readonly normal: readonly [number, number, number];
  /** The fluid's density (kg/m³, its material's physics). */
  readonly density: number;
}

/** The first fluid surface a ray crosses (`ctx.water.raycast`). */
export interface WaterHit {
  /** Where it crosses (world metres). */
  readonly point: readonly [number, number, number];
  /** The surface's normal there with the waves (unit, up out of the fluid). */
  readonly normal: readonly [number, number, number];
  /** Metres along the ray. */
  readonly distance: number;
  readonly material: number;
  /** The ray came up out of the fluid (it started under the surface). */
  readonly fromBelow: boolean;
}

/**
 * A body or character went into a fluid or came out of it (seen in the step after it happened, in `ctx.events` of
 * the scripts owning the object and in `ctx.water.events()`). Its lowest point is what crosses: a character's feet,
 * a gravity body's underside, the origin of another object with an `interactor` (what scripts move); it counts as in a tenth of a metre under the cells' level and out a tenth over it, so a
 * body bobbing at the surface does not go in and out.
 */
export interface FluidEventRecord {
  readonly type: 'fluidEnter' | 'fluidLeave';
  /** The object. */
  readonly entity: string;
  /** The fluid's voxel material id. */
  readonly material: number;
  /** Where it crossed: its lowest point's x and z, the surface's height with the waves (world metres). */
  readonly point: readonly [number, number, number];
  /** Its speed along Y as it crossed (m/s; negative: falling in). */
  readonly speed: number;
  readonly stepIndex: number;
}

/**
 * The fluids of the loaded voxel worlds: depth, surface height (with the waves the fluid draws), flow and the fluid at
 * a point, the first surface a ray crosses, and the objects that went in or came out. Reads give null where no world
 * is loaded there or no fluid is near.
 */
export interface BehaviorWater {
  /**
   * The fluid at a world position: in it, or under it within 4 m through open air (a point over a lake reads the lake
   * with a negative depth). Null where neither, or where the world is not loaded.
   * @graphNode skip a fluid's answer is an object, which a graph output cannot take yet
   */
  at(x: number, y: number, z: number): WaterAt | null;
  /**
   * The first fluid surface (with its waves) a ray from `origin` along `direction` crosses within `maxDistance`
   * metres (at most 256), from above or below. Null: none.
   * @graphNode skip a hit is an object, which a graph output cannot take yet
   */
  raycast(origin: readonly [number, number, number], direction: readonly [number, number, number], maxDistance: number): WaterHit | null;
  /**
   * Every object's fluid enter and leave events of the previous step, in order (characters, gravity bodies and other objects with an interactor).
   * @graphNode skip events are a list, which a graph output cannot take yet
   */
  events(): readonly FluidEventRecord[];
}
