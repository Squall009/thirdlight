/**
 * What of a scene a character may hold and pass over: the climb marks.
 *
 * `climbable` (a component of any object) — its colliders and those of the
 * objects under it (a nearer mark wins) can be held:
 * - `ledges`: the edges along its top, where a side meets it, can be grabbed
 *   and hung from (absent: true);
 * - `walls`: its sides can be climbed (absent: false: most props are not
 *   walls to climb);
 * - `vault`: a character jumps over it where it is low enough (absent: true).
 * With all three off it is left alone even by a character that takes
 * anything.
 *
 * `ledge` (a component of any object) — one edge placed by hand, for what has
 * no edge a ray finds (a sill carved in a mesh, a pipe, a rope): `length`
 * metres along the object's X, centred on it, held from its front (+Z).
 *
 * A voxel material's `climb` says the three things of its cells.
 *
 * What a character does with a mark is its controller's
 * (controller-parkour.ts). Pure value rules.
 */
import { isPlainObjectStrict } from '@thirdlight/shared';
import type { ModelErrorV2 } from './errors';
import { fieldMissing, fieldType, fieldValue, unexpectedField } from './validate';

/**
 * What counts as an edge to hang from and as a side to climb, by the height
 * part of a unit vector: a top's normal (no steeper than 45°, a roof: hands
 * lie on it), a side's normal (within 37° of upright: too steep to walk up,
 * as the sides of a smooth voxel mound two cells high are) and the edge's
 * own direction (no steeper than 30°: a body moves along it, not down it).
 * The game's probes and the Scene view's guides both read them.
 */
export const CLIMB_TOP_MIN_Y = 0.7;
export const CLIMB_SIDE_MAX_Y = 0.6;
export const CLIMB_EDGE_MAX_Y = 0.5;

/** The three things a mark says, in canonical order. */
export const CLIMB_MARK_FIELDS = ['ledges', 'walls', 'vault'] as const;

export interface ClimbMark {
  /** The edges along its top can be grabbed (absent: true). */
  ledges?: boolean;
  /** Its sides can be climbed (absent: false). */
  walls?: boolean;
  /** A character jumps over it where it is low enough (absent: true). */
  vault?: boolean;
}

/** What a mark says when it leaves something out. */
export const CLIMB_MARK_DEFAULTS: Readonly<Required<ClimbMark>> = Object.freeze({ ledges: true, walls: false, vault: true });

export interface LedgeComponent {
  /** Metres along the object's X, centred on it. */
  length: number;
}
export const LEDGE_FIELDS = ['length'] as const;
/** A ledge's length (m): the shortest takes two hands side by side; 200 m is a long parapet. */
export const LEDGE_LENGTH = { min: 0.2, max: 200, default: 2 } as const;

/** A mark with what it leaves out filled in. */
export function climbMarkOf(mark: ClimbMark): Readonly<Required<ClimbMark>> {
  const D = CLIMB_MARK_DEFAULTS;
  return { ledges: mark.ledges ?? D.ledges, walls: mark.walls ?? D.walls, vault: mark.vault ?? D.vault };
}

/** A climb mark's shape, on an object or a voxel material. */
export function validateClimbMark(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObjectStrict(value)) {
    errors.push(fieldType(path, value, 'object { ledges?, walls?, vault? }'));
    return;
  }
  for (const k of Object.keys(value)) if (!(CLIMB_MARK_FIELDS as readonly string[]).includes(k)) errors.push(unexpectedField(`${path}/${k}`, k, CLIMB_MARK_FIELDS.join(', ')));
  for (const k of CLIMB_MARK_FIELDS) if (value[k] !== undefined && typeof value[k] !== 'boolean') errors.push(fieldType(`${path}/${k}`, value[k], 'boolean'));
}

export function validateLedgeComponent(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObjectStrict(value)) {
    errors.push(fieldType(path, value, 'object { length }'));
    return;
  }
  for (const k of Object.keys(value)) if (!(LEDGE_FIELDS as readonly string[]).includes(k)) errors.push(unexpectedField(`${path}/${k}`, k, LEDGE_FIELDS.join(', ')));
  const length = value['length'];
  if (length === undefined) errors.push(fieldMissing(`${path}/length`, 'length'));
  else if (typeof length !== 'number' || !Number.isFinite(length) || length < LEDGE_LENGTH.min || length > LEDGE_LENGTH.max) errors.push(fieldValue(`${path}/length`, length, `a number ${LEDGE_LENGTH.min}-${LEDGE_LENGTH.max} (m)`, `a ledge is ${LEDGE_LENGTH.min}-${LEDGE_LENGTH.max} m long`));
}

export const canonicalClimbMark = (c: ClimbMark): ClimbMark => ({
  ...(c.ledges !== undefined ? { ledges: c.ledges } : {}),
  ...(c.walls !== undefined ? { walls: c.walls } : {}),
  ...(c.vault !== undefined ? { vault: c.vault } : {}),
});
export const canonicalLedge = (c: LedgeComponent): LedgeComponent => ({ length: c.length });
