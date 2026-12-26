/**
 * Finding one's way over the floors of a level, as scripts see it
 * (`ctx.nav`). What it stands on: `@thirdlight/nav`, fed from the physics
 * world (`nav-system.ts`).
 */

/** Ground a way goes round where it can. */
export interface NavAvoid {
  /** Its middle. */
  readonly at: readonly [number, number, number];
  /** How far from its middle it reaches (m). */
  readonly radius: number;
  /** How much longer the way round may be: a metre through its middle counts as so many metres more, less toward its rim. */
  readonly cost: number;
}

/** Who walks, and how. */
export interface NavPathOptions {
  /** Half the walker's width (m, 0.15 to 1.5; default 0.3): it goes through a gap twice as wide, and no narrower one. */
  readonly radius?: number;
  /** How tall it is (m, 0.3 to 8; default 1.8), taken up to the next tenth: what hangs lower than this over a floor is in its way. */
  readonly height?: number;
  /** Ground to rather go round (at most 8): in front of who is on guard, where a fight is, round somebody to come at from behind. */
  readonly avoid?: readonly NavAvoid[];
}

/**
 * How a question for a way ended: `found` (it leads to the point, or to the place nearest to it within 2 m where the
 * walker fits), `partial` (one cannot get there: it leads as near as one gets), `unreachable` (one cannot get any
 * nearer, or does not stand on a floor).
 */
export type NavPathStatus = 'found' | 'partial' | 'unreachable';

/** A `findPath` answered (in `ctx.nav.paths` at a later step). */
export interface NavPathAnswer {
  /** The id `findPath` returned. */
  readonly path: number;
  readonly status: NavPathStatus;
  /**
   * Why there is no way, or none to the very point: there is no floor to stand on near the start (`from`) or the end
   * (`to`), a malformed point or option (`invalid`), too many ways asked for at once (`busy`), or no 3D physics world,
   * whose colliders are what one walks on (`no_physics`).
   */
  readonly reason?: 'from' | 'to' | 'invalid' | 'busy' | 'no_physics';
  /** Where it turns (world metres, on the floor), start to end: between two of them one walks straight. */
  readonly points: readonly (readonly [number, number, number])[];
  /** How long it is (m). */
  readonly length: number;
}

/**
 * Finding one's way over what is solid in the level: the colliders of the scenes, voxel worlds, movers at rest and
 * crates that lie still. Doors that shut, crates that are pushed in the way and walls that come down are taken in as
 * they happen. People and animals are in nobody's way: they walk round each other.
 *
 * Nothing is prepared or saved: the floors are read around where somebody asks about them, a little every step.
 */
export interface BehaviorNav {
  /**
   * Asks for a way a walker goes from `from` to `to` (world metres; the floor under a point, down to 2 m, is meant).
   * Returns the question's id, answered in `ctx.nav.paths` at a later step: most within a few steps, the first ones in
   * a level after about half a second (two or three in a very crowded one). It leads through every gap the walker fits
   * through, up and down stairs and slopes it can climb, keeps some room to walls where there is room, and is at most
   * a few per cent longer than the shortest.
   * @graphNode skip a way's points are a list, which a graph output cannot take yet
   */
  findPath(from: readonly [number, number, number], to: readonly [number, number, number], options?: NavPathOptions): number;
  /**
   * The ways (`findPath`) answered at this step's start, in the order asked.
   * @graphNode skip a way is an object, which a graph output cannot take yet
   */
  readonly paths: readonly NavPathAnswer[];
  /**
   * The place nearest to a point where a walker can stand, at most `within` metres away (default 2, at most 5), on
   * the floor. Null when there is none, or the floor there has not been read yet: the first time somebody asks about
   * a place that takes a few steps. `radius` and `height` are the walker's, as for `findPath`.
   * @graphNode Nearest place to stand
   * @graphPure
   */
  nearest(point: readonly [number, number, number], within?: number, radius?: number, height?: number): readonly [number, number, number] | null;
  /**
   * Whether a walker gets from one point to another going straight: no wall, no ledge and nothing it does not fit
   * past in between (false also as long as the floor there has not been read). `radius` and `height` are the walker's,
   * as for `findPath`.
   * @graphNode Can walk straight
   * @graphPure
   */
  straight(from: readonly [number, number, number], to: readonly [number, number, number], radius?: number, height?: number): boolean;
}
