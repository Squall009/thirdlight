/**
 * Constants of the adapter: the approved pin, engine limits and numeric
 * tolerances. The step rate and the controller tuning are data (the
 * project's `fixed_step_hz`, the player's `controller`) handed to the port.
 */
import { MAX_LEN } from '@thirdlight/project-model/limits';

/** The approved physics pin. */
export const RAPIER_PIN = '0.20.0' as const;

/** The rates the solver may step at (`fixed_step_hz`; project-model's). */
export { FIXED_STEP_HZ_CHOICES as FIXED_HZ_CHOICES } from '@thirdlight/project-model/limits';

/**
 * The clearance probe's penetration epsilon: a
 * `contactShape` distance more negative than this is a real overlap (a
 * touch at distance ≈ 0 is not a block). 1e-6 matches the ground-normal
 * tolerance used elsewhere.
 */
export const CLEARANCE_PENETRATION_EPS = 1e-6 as const;

/**
 * The clearance probe's maximum downward support-search distance (gameplay.md
 * `no_support`): a static collider at or within this distance below the
 * capsule's lowest point counts as support. Far larger than the authored
 * spawn gap (the fixture spawn sits 0.01 m above the resting centre) so a
 * normal spawn always resolves as supported, while a spawn over a pit
 * (no collider below) resolves as `no_support`.
 */
export const CLEARANCE_SUPPORT_PROBE = 1000 as const;

/** The ray origin epsilon above the capsule's lowest point (avoids a surface-coincident origin). */
export const CLEARANCE_RAY_EPS = 1e-4 as const;

/**
 * How far below a one-way platform's top the feet
 * may be and still land on it (a step's fall plus the controller's skin); the
 * sweep and the spawn clearance probe use the same rule.
 */
export const ONE_WAY_LANDING_TOLERANCE = 0.06 as const;

/** The longest drop through one-way platforms one request asks for (steps: a second at 120 Hz). */
export const MAX_DROP_THROUGH_STEPS = 120 as const;

/** Ground-contact classification tolerance (the project model's, shared with the controller). */
export { GROUND_NORMAL_TOLERANCE } from '@thirdlight/project-model/limits';

/**
 * The 3D footprint probe's ball, as a share of the capsule's radius: a
 * little narrower than the capsule, so what it touches at its side (a wall)
 * is never taken for its ground while a rim under its edge still is.
 */
export const FOOTPRINT_BALL = 0.9 as const;

/** The largest collider dimension (project-model's collider vocabulary). */
export const MAX_SHAPE_VALUE = MAX_LEN;

/**
 * Internal edges: the ground-contact search reaches the skin and the snap
 * distance plus this slack; a contact normal counts as ground-like when its
 * up component exceeds `GROUND_UP_EPS`; a point is on another collider's
 * surface within `INTERNAL_EDGE_TOUCH_EPS` (f32 collider coordinates); the
 * normal-cone probe pushes the point out by `INTERNAL_EDGE_PROBE` and calls
 * the normal outside the cone when the projection back lands farther than
 * `INTERNAL_EDGE_CONE_EPS` from it.
 */
export const INTERNAL_EDGE_PREDICTION_SLACK = 0.05 as const;
export const GROUND_UP_EPS = 1e-3 as const;
export const INTERNAL_EDGE_TOUCH_EPS = 1e-4 as const;
export const INTERNAL_EDGE_PROBE = 1 as const;
export const INTERNAL_EDGE_CONE_EPS = 1e-3 as const;

/**
 * How far above or below its skin a grounded character may end a step before
 * it is put back on the skin (m): above the controller's own sub-millimetre
 * jitter on flat ground, below the centimetre a landing leaves.
 */
export const REST_SETTLE_TOLERANCE = 1e-3 as const;

/**
 * How far past its skin a grounded character stopped by its own floor is
 * lifted before its move across is swept again (m): Rapier's sweep stops it
 * at once while it stands at or inside the skin within f32 rounding
 * (measured: 0.2 µm over the skin on a mesh floor), and its ground snap takes
 * the lift back in the next step.
 */
export const SKIN_LIFT_MARGIN = 1e-4 as const;

/**
 * Level ground: a contact whose normal points up at least this much. A
 * grounded character that touched it, and nothing steeper than it walks up,
 * has its way across free: one that got less than this share of it was
 * stopped by its own floor.
 */
export const LEVEL_GROUND = 1 - 1e-6;
export const LEVEL_WAY_SHARE = 0.999 as const;

/**
 * A grounded character pushing into a wall at an angle that got less than
 * this share of its way along the wall lost the rest where the wall meets
 * the ground: it goes on from this far past both skins (m), along the line
 * where they meet. A cast alongside a surface still ends at it within f32
 * rounding of the skin: of 25,800 steps along walls of 60 m, 59 still ended
 * short from 0.1 mm past it, and one to three from 0.5 mm.
 */
export const ALONG_WALL_SHARE = 0.99 as const;
export const ALONG_WALL_MARGIN = 5e-4 as const;

/**
 * A wall contact's normal is read from two points at least this far apart
 * (m; a contact ends a skin away from what it meets). On a heightfield it is
 * the face within this height of the character's contact point (m).
 */
export const CONTACT_POINT_EPS = 1e-4 as const;
export const FIELD_PROBE = 0.5 as const;

/** Contacts of one step are of the same wall when the cosine between their normals is over this (2.6°). */
export const SAME_NORMAL = 0.999 as const;
