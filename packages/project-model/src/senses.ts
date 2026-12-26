/**
 * Somebody who notices others: the `senses` component. It sees who comes
 * into its view and is not behind anything, hears the noises scripts make,
 * and remembers for a while where it saw or heard somebody last. What it
 * makes of that is a script's (`ctx.senses`).
 *
 * It says how well it sees and hears, and whom it looks out for. How big the
 * others are, and so how much of them shows over a wall, is their own body.
 *
 * Every value is data with a genre-neutral default, written once here:
 *
 * - `sight` 25 m: somebody across a yard or a wide street is noticed, somebody
 *   at the end of the road is not.
 * - `angle` 130°: what a person sees clearly enough to notice somebody
 *   without turning the head.
 * - `near` 1.2 m: as near as one feels that somebody stands behind one.
 * - `hearing` 1: a noise is heard as far as whoever made it says it carries.
 * - `notices` 0.6 s: who shows for a moment only is missed; who stays in view
 *   is not.
 * - `remembers` 20 s: long enough to go and look, not for ever.
 * - `eyes`: at the height of its body's eyes; what has no body (a camera, a
 *   lamp) looks from its own origin.
 * - `players` true, no `tags`: it looks out for the players.
 *
 * Pure data.
 */
import { isPlainObject } from '@thirdlight/shared';
import type { ModelErrorV2 } from './errors';
import { TAG_NAME_RE } from './tag-name';

export interface SensesComponent {
  /** m: how far it sees (0: it is blind; absent: 25). */
  sight?: number;
  /** degrees: how wide it sees, from one side to the other (absent: 130). */
  angle?: number;
  /** m: this near it notices anybody at once, whichever way it looks (absent: 1.2). */
  near?: number;
  /** A noise reaches it from this many times as far as it carries (0: it is deaf; absent: 1). */
  hearing?: number;
  /** s: how long it takes to notice somebody who is half as far away as it sees (absent: 0.6). */
  notices?: number;
  /** s: how long it remembers where somebody was (absent: 20). */
  remembers?: number;
  /** m: where its eyes are, from its own origin and as it is turned (absent: as high as its character body's; without one its origin). */
  eyes?: [number, number, number];
  /** Whether it looks out for the players (absent: true). */
  players?: boolean;
  /** It looks out for the objects with one of these tags too. */
  tags?: string[];
}

/** The component's fields in canonical order. */
export const SENSES_FIELDS: readonly string[] = Object.freeze(['sight', 'angle', 'near', 'hearing', 'notices', 'remembers', 'eyes', 'players', 'tags']);

/** The values of absent fields (the header says why). */
export const SENSES_DEFAULTS = Object.freeze({ sight: 25, angle: 130, near: 1.2, hearing: 1, notices: 0.6, remembers: 20, players: true });

/** The number fields' ranges, how far off its eyes may be (m), and how many tags it takes. */
export const SENSES_LIMITS = Object.freeze({
  sight: Object.freeze({ min: 0, max: 1000 }),
  angle: Object.freeze({ min: 1, max: 360 }),
  near: Object.freeze({ min: 0, max: 100 }),
  hearing: Object.freeze({ min: 0, max: 100 }),
  notices: Object.freeze({ min: 0, max: 600 }),
  remembers: Object.freeze({ min: 0, max: 3600 }),
});
export const SENSES_EYES_MAX = 100;
export const SENSES_TAGS_MAX = 8;

type NumberField = keyof typeof SENSES_LIMITS;
const NUMBER_FIELDS = Object.keys(SENSES_LIMITS) as readonly NumberField[];
const UNITS: Readonly<Record<NumberField, string>> = { sight: 'm', angle: 'degrees', near: 'm', hearing: 'times as far', notices: 's', remembers: 's' };

function err(errors: ModelErrorV2[], code: string, path: string, message: string, found: unknown): void {
  errors.push({ code, path, message, found } as ModelErrorV2);
}

const isTag = (v: unknown): v is string => typeof v === 'string' && TAG_NAME_RE.test(v);

export function validateSensesComponent(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(value)) return err(errors, 'field_type', path, `senses is an object { ${SENSES_FIELDS.map((k) => `${k}?`).join(', ')} }`, value);
  for (const k of Object.keys(value)) if (!SENSES_FIELDS.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown senses field "${k}" (${SENSES_FIELDS.join(', ')})`, k);
  for (const k of NUMBER_FIELDS) {
    const { min, max } = SENSES_LIMITS[k];
    const v = value[k];
    if (v !== undefined && !(typeof v === 'number' && v >= min && v <= max)) err(errors, 'field_value', `${path}/${k}`, `${k} is ${min}-${max} (${UNITS[k]})`, v);
  }
  const { eyes, players, tags } = value;
  if (eyes !== undefined && !(Array.isArray(eyes) && eyes.length === 3 && eyes.every((n) => typeof n === 'number' && Math.abs(n) <= SENSES_EYES_MAX))) err(errors, 'field_value', `${path}/eyes`, `eyes is [x, y, z] in metres, each at most ${SENSES_EYES_MAX} from its origin`, eyes);
  if (players !== undefined && typeof players !== 'boolean') err(errors, 'field_type', `${path}/players`, 'players is true or false', players);
  if (tags === undefined) return;
  if (!Array.isArray(tags) || tags.length === 0 || tags.length > SENSES_TAGS_MAX || !tags.every(isTag)) err(errors, 'field_value', `${path}/tags`, `tags is 1-${SENSES_TAGS_MAX} names of the project's tags`, tags);
  else if (new Set(tags.map((t) => (t as string).toLowerCase())).size !== tags.length) err(errors, 'field_value', `${path}/tags`, 'each tag is named once', tags);
}

/** `senses` in canonical form, rebuilt field by field (absent fields left out). */
export function canonicalSenses(c: SensesComponent): SensesComponent {
  return {
    ...(c.sight !== undefined ? { sight: c.sight } : {}),
    ...(c.angle !== undefined ? { angle: c.angle } : {}),
    ...(c.near !== undefined ? { near: c.near } : {}),
    ...(c.hearing !== undefined ? { hearing: c.hearing } : {}),
    ...(c.notices !== undefined ? { notices: c.notices } : {}),
    ...(c.remembers !== undefined ? { remembers: c.remembers } : {}),
    ...(c.eyes !== undefined ? { eyes: [c.eyes[0], c.eyes[1], c.eyes[2]] } : {}),
    ...(c.players !== undefined ? { players: c.players } : {}),
    ...(c.tags !== undefined ? { tags: [...c.tags] } : {}),
  };
}

/** How somebody notices, as the running game reads it (null: their body, or their origin, says where their eyes are). */
export interface SensesSettings {
  readonly sight: number;
  readonly angle: number;
  readonly near: number;
  readonly hearing: number;
  readonly notices: number;
  readonly remembers: number;
  readonly eyes: readonly [number, number, number] | null;
  readonly players: boolean;
  readonly tags: readonly string[];
}

/** A stored `senses` with its defaults (a stored one is checked: malformed fields read as absent). */
export function sensesOf(component: unknown): SensesSettings {
  const c = isPlainObject(component) ? (component as SensesComponent) : {};
  return { ...SENSES_DEFAULTS, eyes: null, tags: [], ...canonicalSenses(c) };
}
