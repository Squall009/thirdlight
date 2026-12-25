/**
 * A sprite: a flat figure standing in the 3D world, the `sprite` component.
 * It shows the pictures of a sprite sheet (`sprite-sheet.ts`). The object's
 * place is the point the figure stands on (the frame's pivot), its scale
 * makes the picture larger, and it needs no model, collider or animator.
 *
 * - What it shows: `animation` plays (absent: the sheet's first by name), or
 *   `frame` stands still, a prop cut out of a sheet. `speed` and
 *   `randomStart` say how the animation starts; a script goes on from there
 *   (`ctx.sprite`).
 * - Which side of the figure: `direction` says where the figure faces. As the
 *   object is turned (absent), the way it last moved, or one side that every
 *   view sees. Which side a view shows follows from where that view looks
 *   from, so two views may show two sides of one figure in the same frame.
 * - How the picture stands (`facing`): upright and turned to the view about
 *   the vertical (absent), parallel to the screen, or fixed as the object is
 *   turned, like a painted board.
 * - Its look: values a script may write while the game runs
 *   (`ctx.entity(id).set('sprite', …)`).
 *
 * A sheet the project lacks is refused. An animation, frame or direction the
 * sheet lacks is a line in Problems and one warning in the game, which shows
 * what the sheet has: a sheet drawn anew must not stop a project from opening.
 */
import { MAX_TEXTURE_EDGE } from './content-limits';
import type { ModelErrorV2 } from './errors';
import { validateLightLayerMask } from './light-layers';
import { SPRITE_DIRECTIONS, type SpriteDirection } from './sprite-sheet';
import { ID_RE, isPlainObject, isValidName } from './validate';

/** Where a figure faces when it is not one side fixed to every view. */
export const SPRITE_TURNS = ['object', 'movement'] as const;
export type SpriteTurn = (typeof SPRITE_TURNS)[number];

export const SPRITE_FACINGS = ['upright', 'camera', 'fixed'] as const;
export type SpriteFacing = (typeof SPRITE_FACINGS)[number];

export interface SpriteComponent {
  /** The sprite sheet's id. */
  sheet: string;
  /** The animation that plays from the start (absent: the sheet's first by name). */
  animation?: string;
  /** One frame of the sheet, shown instead of an animation. */
  frame?: string;
  /** How fast it plays (absent: 1; 0 holds the picture). */
  speed?: number;
  /** Starts anywhere in its animation, by the game's seed and the object's id. */
  randomStart?: true;
  direction?: SpriteTurn | SpriteDirection;
  facing?: SpriteFacing;
  /** Multiplies the picture's colours. */
  tint?: string;
  /** The colour a hit turns the figure to, by `flashAmount`. */
  flash?: string;
  flashAmount?: number;
  /** Where the picture's alpha is below it, nothing is drawn. */
  cutoff?: number;
  /** How far light reaches round the figure (0: as a flat board, 1: from every side alike). */
  lightWrap?: number;
  /** The row of the sheet's palette it is coloured by (sheets with a palette). */
  paletteRow?: number;
  /** Stays sharp whatever its distance, where depth of field blurs what is as far away. */
  inFocus?: boolean;
  castShadow?: boolean;
  receiveShadow?: boolean;
  lightLayers?: number;
}

/** The values a sprite has while its component leaves them out. */
export const SPRITE_DEFAULTS = Object.freeze({
  speed: 1,
  direction: 'object',
  facing: 'upright',
  tint: '#ffffff',
  flash: '#ffffff',
  flashAmount: 0,
  /** Half: a drawn edge stays where the artist put it, also between two pixels. */
  cutoff: 0.5,
  /** A figure lit from behind is darker than one lit from the front, not black. */
  lightWrap: 0.5,
  paletteRow: 0,
  inFocus: false,
} as const);

export const SPRITE_COMPONENT_LIMITS = Object.freeze({
  speed: { min: 0, max: 10 },
  flashAmount: { min: 0, max: 1 },
  cutoff: { min: 0, max: 1 },
  lightWrap: { min: 0, max: 1 },
  paletteRow: { min: 0, max: MAX_TEXTURE_EDGE - 1 },
});

/** The look values a script writes while the game runs, over the component's. */
export const SPRITE_LOOK_FIELDS = ['tint', 'flash', 'flashAmount', 'cutoff', 'lightWrap', 'paletteRow', 'inFocus'] as const;
export type SpriteLookOverride = Readonly<Partial<Pick<SpriteComponent, (typeof SPRITE_LOOK_FIELDS)[number]>>>;

const FIELDS = ['sheet', 'animation', 'frame', 'speed', 'randomStart', 'direction', 'facing', ...SPRITE_LOOK_FIELDS, 'castShadow', 'receiveShadow', 'lightLayers'] as const satisfies readonly (keyof SpriteComponent)[];
export const SPRITE_FIELDS: readonly string[] = FIELDS;

const COLOUR_RE = /^#[0-9a-fA-F]{6}$/;
const DIRECTION_VALUES: readonly string[] = [...SPRITE_TURNS, ...SPRITE_DIRECTIONS];

function err(errors: ModelErrorV2[], code: string, path: string, message: string, found?: unknown): void {
  errors.push({ code, path, message, ...(found !== undefined ? { found } : {}) } as ModelErrorV2);
}

export function validateSpriteComponent(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(value)) return err(errors, 'field_type', path, 'sprite is an object { sheet, animation?, … }', value);
  for (const k of Object.keys(value)) if (!SPRITE_FIELDS.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown sprite field "${k}" (${SPRITE_FIELDS.join(', ')})`, k);
  const sheet = value['sheet'];
  if (sheet === undefined) err(errors, 'field_missing', `${path}/sheet`, 'a sprite names the sprite sheet it shows');
  else if (typeof sheet !== 'string' || !ID_RE.test(sheet)) err(errors, 'id_invalid', `${path}/sheet`, 'sheet names a sprite sheet of this project', sheet);
  const animation = value['animation'];
  if (animation !== undefined && (typeof animation !== 'string' || !isValidName(animation))) err(errors, 'field_value', `${path}/animation`, "animation is the name of one of the sheet's animations", animation);
  const frame = value['frame'];
  if (frame !== undefined && (typeof frame !== 'string' || !isValidName(frame))) err(errors, 'field_value', `${path}/frame`, "frame is the id of one of the sheet's frames", frame);
  if (animation !== undefined && frame !== undefined) err(errors, 'field_value', `${path}/frame`, 'a sprite plays an animation or shows one frame', frame);
  if (value['randomStart'] !== undefined && value['randomStart'] !== true) err(errors, 'field_value', `${path}/randomStart`, 'randomStart is true or absent', value['randomStart']);
  const direction = value['direction'];
  if (direction !== undefined && !DIRECTION_VALUES.includes(direction as string)) err(errors, 'field_value', `${path}/direction`, `direction is one of ${DIRECTION_VALUES.join(', ')}`, direction);
  const facing = value['facing'];
  if (facing !== undefined && !(SPRITE_FACINGS as readonly unknown[]).includes(facing)) err(errors, 'field_value', `${path}/facing`, `facing is one of ${SPRITE_FACINGS.join(', ')}`, facing);
  for (const k of ['tint', 'flash'] as const) {
    if (value[k] !== undefined && (typeof value[k] !== 'string' || !COLOUR_RE.test(value[k]))) err(errors, 'field_value', `${path}/${k}`, `${k} is a colour like #ffffff`, value[k]);
  }
  for (const k of ['speed', 'flashAmount', 'cutoff', 'lightWrap', 'paletteRow'] as const) {
    const v = value[k];
    if (v === undefined) continue;
    const { min, max } = SPRITE_COMPONENT_LIMITS[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || (k === 'paletteRow' && !Number.isInteger(v))) {
      err(errors, 'field_value', `${path}/${k}`, `${k} is ${k === 'paletteRow' ? 'a whole number ' : ''}from ${min} to ${max}`, v);
    }
  }
  for (const k of ['inFocus', 'castShadow', 'receiveShadow'] as const) {
    if (value[k] !== undefined && typeof value[k] !== 'boolean') err(errors, 'field_type', `${path}/${k}`, `${k} is true or false`, value[k]);
  }
  validateLightLayerMask(value['lightLayers'], `${path}/lightLayers`, errors, 1);
}

export function canonicalSprite(c: SpriteComponent): SpriteComponent {
  const out: Record<string, unknown> = {};
  for (const k of FIELDS) {
    const v = c[k];
    if (v !== undefined) out[k] = k === 'tint' || k === 'flash' ? (v as string).toLowerCase() : v;
  }
  return out as unknown as SpriteComponent;
}
