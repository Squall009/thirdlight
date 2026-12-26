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
 * How far above its skin a grounded character may end a step before it is
 * settled onto the skin (m): above the controller's own sub-millimetre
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
 * Walking over flat ground (`groundWalk`): how much a step across may differ
 * from what the ground's face makes of it before it is swept again, how far
 * apart (m) two faces are the same ground, and how far over its height (m) a
 * character is there within rounding.
 */
export const WALK_TOLERANCE = 1e-3 as const;
export const SAME_GROUND = 1e-3 as const;
export const GROUND_ROUNDING = 1e-6 as const;

/**
 * Level ground: a contact whose normal points up at least this much. A
 * grounded character that touched it, and nothing steeper than it walks up,
 * has its way across free: one that got less than this share of it was
 * stopped by its own floor.
 */
export const LEVEL_GROUND = 1 - 1e-6;
export const LEVEL_WAY_SHARE = 0.999 as const;

/**
 * The friction of everything that is not a loose body: the most a loose
 * body's own can be. The smaller of the two counts at a contact, so a loose
 * body grips the level by its own value.
 */
export const LEVEL_FRICTION = 2 as const;

/**
 * The fastest a loose body moves (m/s) and spins (rad/s): faster ones pass
 * a wall's thickness many times over in a step, and a long thin body spun
 * faster than this by a bad contact tears itself loose from the floor.
 */
export const BODY_SPEED_MAX = 100 as const;
export const BODY_SPIN_MAX = 50 as const;

/** Below this height (m) a loose body has left the world: it is held there instead of falling for ever. */
export const BODY_LOST_Y = -10_000 as const;

/** The farthest a character looks for loose bodies round its capsule in one step (m). */
export const MEET_REACH_MAX = 3 as const;

/** Slower than this (m/s) a loose body leans on a character, or a character on it: neither ran into the other. */
export const MEET_LEAN_SPEED = 0.3 as const;

/** The most (m/s in a step) a character's push makes up for what the ground's grip takes from a sliding body: more is a wall behind it. */
export const MEET_GRIP_MAX = 1 as const;

/** The smallest change of speed (m/s) a body running into a character gives it: below it nobody would notice (a ball that rolls against its foot). */
export const MEET_SHOVE_MIN = 0.02 as const;

/**
 * A character's shoulders make themselves room: a loose body at its side (at
 * most this share of its way points at it), nearer than this over the gap
 * the sweep keeps (m), is nudged off, this fast (m/s). Pushed only as far as
 * the sweep just clears it, one on each side holds the sweep between them.
 */
export const ELBOW_SIDE = 0.5 as const;
export const ELBOW_ROOM = 0.005 as const;
export const ELBOW_SPEED = 0.5 as const;

/** A body lighter than this share of a character's weight is kicked on by its feet, where it would step on a heavier one. */
export const MEET_LIGHT_SHARE = 0.1 as const;

/** A contact this far below level (the down part of its direction) is with something lower than the round end of the capsule: it may be low enough to step onto. */
export const MEET_LOW = 0.02 as const;

/** The most of its own weight a loose body carries of the character standing on it: heavier loads make a light body shake under it. */
export const STAND_LOAD_SHARE = 8 as const;

/** How far the foot on a loose body moves before its load counts as a new one (m), which wakes a body at rest. */
export const STAND_LOAD_STEP = 0.01 as const;

/** A character whose foot is closer to the loose body it stands on than its skin by more than this (m) is lifted off it, no faster than this (m/s). */
export const STAND_SLACK = 0.001 as const;
export const STAND_LIFT = 2 as const;

/** Slower than this (m/s, rad/s) a loose body lies still under who stands on it. */
export const STILL_SPEED = 0.01 as const;

/** For how long (s) a body that reported a knock reports no other one, unless it is half as hard again (a box landing on its edge, then on its side). */
export const KNOCK_QUIET_SECONDS = 0.15 as const;
export const KNOCK_LOUDER = 1.5 as const;

/**
 * People and animals among the loose bodies (bystanders3d.ts): what lies no
 * higher than this over the ground they stand on (m; for a small animal this
 * share of its height) they walk over; they are in the solver's world while a
 * loose body is this near them (m), and for this long after (s); slower than
 * this (m/s) they stand still; what changes their speed (m/s) and their place
 * (m) by less than this in a step is the solver's rounding; and how a loose
 * body grips them.
 */
export const BYSTANDER_STEP = 0.15 as const;
export const BYSTANDER_STEP_SHARE = 0.2 as const;
export const BYSTANDER_MARGIN = 0.1 as const;
export const BYSTANDER_GONE_SECONDS = 0.5 as const;
export const BYSTANDER_STILL = 0.02 as const;
export const BYSTANDER_SHOVE_MIN = 1e-3 as const;
export const BYSTANDER_MOVE_MIN = 1e-4 as const;
export const BYSTANDER_GRIP = 0.3 as const;

/**
 * Loose bodies in a fluid (fluids3d.ts). As much of what a body pushes aside
 * moves with it as this share (half, as for a ball), told to the solver when
 * its weight changed by this share; a slow body in still water loses this much
 * of its speed (1/s), and one spinning about its own round axis this share of
 * that; and how strongly bobbing makes waves (of the speed at which a wave as
 * long as the body runs). Where the fluid or the body moves faster than this
 * (m/s, rad/s) the body does not come to rest; one at rest moves on when the
 * surface is not where it was by more than this (m).
 */
export const FLUID_ADDED_SHARE = 0.5 as const;
export const FLUID_ADDED_STEP = 0.02 as const;
export const FLUID_STILL_DRAG = 1 as const;
export const FLUID_ROUND_DRAG = 0.05 as const;
export const FLUID_SWELL = 0.4 as const;
export const FLUID_STREAM = 0.01 as const;
export const FLUID_LEVEL_CHANGED = 0.005 as const;

/**
 * What a character ran into is looked at from two points at least this far
 * apart (m; a contact ends a skin away from what it meets); on a heightfield
 * it is the face within this height of the character's contact point (m).
 */
export const CONTACT_POINT_EPS = 1e-4 as const;
export const FIELD_PROBE = 0.5 as const;

/**
 * Stepping up (step-up3d.ts): the room a character needs behind the step's
 * edge, and the body that looks for a tread to stand on, both as a share of
 * its radius (a tread is at least as deep as that body is wide to one side);
 * the smallest push into a step (m in a step of the world) that is one; and
 * the share of its way below which a character was stopped.
 */
export const STEP_ROOM = 0.9 as const;
export const STEP_FOOT = 0.5 as const;
export const STEP_PUSH_EPS = 1e-6 as const;
export const STEP_STOPPED = 0.5 as const;
