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

/** What a place to go to is to be like. */
export interface NavPlacesOptions {
  /** Half the width of who goes there, and how tall it is (m), as for `findPath`. */
  readonly radius?: number;
  readonly height?: number;
  /** No way to a place is longer (m; default 15, at most 50). */
  readonly within?: number;
  /** So many places at most (default 1, at most 16) ... */
  readonly count?: number;
  /** ... and so far from each other at least (m, default 1.5). */
  readonly gap?: number;
  /** Nobody who stands there is seen from these points (at most 8; world metres): the eyes of those one hides from. */
  readonly hiddenFrom?: readonly (readonly [number, number, number])[];
  /** How tall one is while one hides (m; default `height`): crouched, so that a low wall is enough. */
  readonly low?: number;
  /** All of these points (at most 8) are seen by one who stands there upright, or who hides there and takes a step aside. */
  readonly sees?: readonly (readonly [number, number, number])[];
  /** How high one's eyes are (m over the floor; default 0.93 of `height`). */
  readonly eyes?: number;
  /** No place is in one of these rounds (at most 16): where others stand or are going to, and too near to somebody. */
  readonly apart?: readonly { readonly at: readonly [number, number, number]; readonly radius: number }[];
  /** Only places on one side of a point: from `of` toward `toward`, and so many degrees round that way (1 to 360). To come at somebody from the side, or from behind. */
  readonly side?: { readonly of: readonly [number, number, number]; readonly toward: readonly [number, number, number]; readonly degrees: number };
  /** Ground the ways there rather go round (at most 8), as for `findPath`. */
  readonly avoid?: readonly NavAvoid[];
  /** The nearest first (`near`, the default), or any of them by chance (`any`): where somebody goes who strolls about. */
  readonly order?: 'near' | 'any';
}

/** A place `findPlaces` found. */
export interface NavPlace {
  /** Where one stands (world metres, on the floor). */
  readonly at: readonly [number, number, number];
  /** About how long the way there is (m). */
  readonly way: number;
  /** Where one stands to see the points of `sees`: at the place, upright, or a step beside it (null: nothing was to be seen). */
  readonly look: readonly [number, number, number] | null;
}

/** A `findPlaces` answered (in `ctx.nav.places` at a later step). */
export interface NavPlacesAnswer {
  /** The id `findPlaces` returned. */
  readonly search: number;
  /** What was found, the nearest first (empty: there is no such place, or `reason` says why nobody looked). */
  readonly places: readonly NavPlace[];
  /** As for a way: there is no floor to stand on where one is (`from`), a malformed point or option, too many questions at once, or no 3D physics world. */
  readonly reason?: 'from' | 'invalid' | 'busy' | 'no_physics';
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
   * Asks for places somebody at `from` can go to (world metres): the nearest by the way there, unless the options say
   * otherwise. With them it finds cover: out of sight of those one hides from, and where one sees them after a step
   * aside. Returns the question's id, answered in `ctx.nav.places` at a later step, most within a few tenths of a second.
   * @graphNode skip the options and the places found are objects and lists, which a graph cannot take yet
   */
  findPlaces(from: readonly [number, number, number], options?: NavPlacesOptions): number;
  /**
   * The places (`findPlaces`) found by this step's start, in the order asked.
   * @graphNode skip places are objects, which a graph output cannot take yet
   */
  readonly places: readonly NavPlacesAnswer[];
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
