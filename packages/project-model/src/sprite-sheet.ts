/**
 * Sprite sheets (`content.spriteSheets`): the pictures of flat figures, cut
 * into frames and put together to animations. A sheet is its own file
 * (`<name>.spritesheet.json`) that names texture assets; it is not an asset
 * of its own, so a change of one frame's time is an edit with an undo and
 * never a new version of an image.
 *
 * - `pages`: the images the frames are cut from, so a sheet is not bound to
 *   one texture's largest edge. A page names a colour texture and, when the
 *   figure has them, a normal map, a packed map (occlusion in red, roughness
 *   in green, metalness in blue) and an emissive map of the same layout. It
 *   keeps the size in pixels its frames were cut at: the frames are fractions
 *   of the page, so an image drawn again at twice the size still fits.
 * - `frames`: short rows, not objects with names (a large sheet has
 *   thousands): `[id, page, x, y, w, h]`, then for a trimmed frame `trimX,
 *   trimY, fullW, fullH` (where the rectangle stands in the frame as it was
 *   drawn, and that frame's size), then for a frame with a pivot of its own
 *   `pivotX, pivotY`. Whole pixels, from the page's top left corner.
 * - `pivot`: the point the figure stands on, in pixels from the middle of the
 *   untrimmed frame's bottom edge, x to the right and y up. Absent: that
 *   middle itself. It is measured from there so that one value holds for
 *   frames of different sizes.
 * - `pixelsPerMetre`: how many of the page's pixels make a metre.
 * - `animations`: steps, each `[milliseconds, ...events]`, and for each
 *   direction the frame of every step. The directions share the steps, so a
 *   figure that turns, or a camera that goes round it, changes neither the
 *   timing nor the events. `loop` starts it again at its end; `pingPong`
 *   plays the steps back before that.
 * - a direction is the side of the figure the player sees: `front` looks at
 *   the player, `right` to the right of the picture. An animation has one
 *   (`front`), two (`left`, `right`), four (those with `back`) or eight. A
 *   direction is a list of frames, or `{mirror}`: another one flipped.
 * - `palette`: a texture that gives an indexed sheet its colours. The red
 *   value of a page's pixel (0-255) names the column; the sprite names the
 *   row. So variants of a figure share one sheet.
 *
 * What a sheet names inside itself is checked here (a direction's frames, a
 * rectangle inside its page). What its textures are is not: a missing or
 * changed image is a line in Problems (`sprite-sheet-check.ts`), never a
 * project that does not open.
 */
import { ANIMATOR_PARAM_RE } from './animator';
import { MAX_TEXTURE_EDGE } from './content-limits';
import type { ModelErrorV2 } from './errors';
import { ID_RE, isPlainObject, isValidName } from './validate';

export const SPRITE_SHEET_FORMAT = 1;

/** The directions in the order a figure turns through them, 45 degrees each, from facing the player to its left side. */
export const SPRITE_DIRECTIONS = ['front', 'front-right', 'right', 'back-right', 'back', 'back-left', 'left', 'front-left'] as const;
export type SpriteDirection = (typeof SPRITE_DIRECTIONS)[number];

/** The sets of directions an animation can have. */
export const SPRITE_DIRECTION_SETS: readonly (readonly SpriteDirection[])[] = [['front'], ['right', 'left'], ['front', 'right', 'back', 'left'], SPRITE_DIRECTIONS];

export const SPRITE_LIMITS = Object.freeze({
  /** Pixels a metre: from a frame of a few pixels as large as a house to one painted for a close camera. */
  pixelsPerMetre: { min: 0.01, max: 4096 },
  /** The untrimmed frame's edge: art may be drawn larger than the page it is packed into. */
  fullMax: 4 * MAX_TEXTURE_EDGE,
  /** A step's milliseconds (ten minutes: a picture that stays is an animation that ends on it). */
  stepMs: { min: 1, max: 600_000 },
});

export interface SpritePage {
  /** The colour texture's asset id; its alpha cuts the figure out. */
  color: string;
  /** The page's size in pixels as the frames were cut from it. */
  size: [number, number];
  normal?: string;
  packed?: string;
  emissive?: string;
}

type FrameRect = [id: string, page: number, x: number, y: number, w: number, h: number];
type FrameTrim = [trimX: number, trimY: number, fullW: number, fullH: number];
/** A frame as stored; {@link spriteFrame} reads it. */
export type SpriteFrameRow = FrameRect | [...FrameRect, ...FrameTrim] | [...FrameRect, ...FrameTrim, pivotX: number, pivotY: number];

/** A step as stored: its milliseconds, then the names of the events it sends as it starts. */
export type SpriteStepRow = [ms: number, ...events: string[]];

/** A direction's frames, one a step, or the direction it is the mirror image of. */
export type SpriteDirectionFrames = string[] | { mirror: SpriteDirection };

export interface SpriteAnimation {
  name: string;
  /** Starts again at its end (absent: it stops on its last picture). */
  loop?: true;
  /** Plays its steps back before it ends or starts again. */
  pingPong?: true;
  steps: SpriteStepRow[];
  directions: Partial<Record<SpriteDirection, SpriteDirectionFrames>>;
}

export interface SpriteSheet {
  spriteSheetFormat: typeof SPRITE_SHEET_FORMAT;
  sheetId: string;
  name: string;
  pixelsPerMetre: number;
  pivot?: [number, number];
  palette?: string;
  pages: SpritePage[];
  frames: SpriteFrameRow[];
  animations: SpriteAnimation[];
}

/** A frame's row with its values named and its defaults filled in. */
export interface SpriteFrame {
  readonly id: string;
  readonly page: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly trimX: number;
  readonly trimY: number;
  readonly fullW: number;
  readonly fullH: number;
  readonly pivotX: number;
  readonly pivotY: number;
}

/** Read a frame's row (`pivot`: the sheet's own). */
export function spriteFrame(row: SpriteFrameRow, pivot?: readonly [number, number]): SpriteFrame {
  const [id, page, x, y, w, h, trimX = 0, trimY = 0, fullW = w, fullH = h, pivotX = pivot?.[0] ?? 0, pivotY = pivot?.[1] ?? 0] = row;
  return { id, page, x, y, w, h, trimX, trimY, fullW, fullH, pivotX, pivotY };
}

/** The frames a direction shows, and whether they are flipped (null: the animation does not have the direction). */
export function spriteDirectionFrames(animation: Pick<SpriteAnimation, 'directions'>, direction: SpriteDirection): { readonly frames: readonly string[]; readonly mirrored: boolean } | null {
  const own = animation.directions[direction];
  if (own === undefined) return null;
  if (Array.isArray(own)) return { frames: own, mirrored: false };
  const of = animation.directions[own.mirror];
  return Array.isArray(of) ? { frames: of, mirrored: true } : null;
}

const SHEET_FIELDS = ['spriteSheetFormat', 'sheetId', 'name', 'pixelsPerMetre', 'pivot', 'palette', 'pages', 'frames', 'animations'];
const PAGE_FIELDS = ['color', 'size', 'normal', 'packed', 'emissive'];
/** A page's maps beside its colour texture. */
export const SPRITE_PAGE_MAPS = ['normal', 'packed', 'emissive'] as const;
const ANIMATION_FIELDS = ['name', 'loop', 'pingPong', 'steps', 'directions'];
const FRAME_ROW = '[id, page, x, y, w, h], then trimX, trimY, fullW, fullH, then pivotX, pivotY';
/** A row's lengths: the rectangle; with its trim; with a pivot of its own. */
const FRAME_ROW_LENGTHS = [6, 10, 12];

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const whole = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

function err(errors: ModelErrorV2[], code: string, path: string, message: string, found?: unknown, expected?: string): void {
  errors.push({ code, path, message, ...(found !== undefined ? { found } : {}), ...(expected !== undefined ? { expected } : {}) } as ModelErrorV2);
}

function onlyFields(v: Record<string, unknown>, known: readonly string[], what: string, path: string, errors: ModelErrorV2[]): void {
  for (const k of Object.keys(v)) if (!known.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown ${what} field "${k}"`, k, known.join(', '));
}

const textureId = (v: unknown): boolean => typeof v === 'string' && ID_RE.test(v);

function validatePivot(v: unknown, path: string, errors: ModelErrorV2[]): void {
  const L = SPRITE_LIMITS.fullMax;
  if (!Array.isArray(v) || v.length !== 2 || !v.every((n) => finite(n) && Math.abs(n) <= L)) {
    err(errors, 'field_value', path, "pivot is [x, y] in pixels from the middle of the untrimmed frame's bottom edge, x to the right and y up", v);
  }
}

function validatePage(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(v)) return err(errors, 'field_type', path, `a page is {${PAGE_FIELDS.join(', ')}}`, v, 'object');
  onlyFields(v, PAGE_FIELDS, 'page', path, errors);
  if (!textureId(v['color'])) err(errors, v['color'] === undefined ? 'field_missing' : 'id_invalid', `${path}/color`, "color names the page's colour texture (an asset id)", v['color']);
  const size = v['size'];
  if (!Array.isArray(size) || size.length !== 2 || !size.every((n) => whole(n, 1, MAX_TEXTURE_EDGE))) {
    err(errors, size === undefined ? 'field_missing' : 'field_value', `${path}/size`, `size is the page's [width, height] in pixels, each 1-${MAX_TEXTURE_EDGE}`, size);
  }
  for (const k of SPRITE_PAGE_MAPS) if (v[k] !== undefined && !textureId(v[k])) err(errors, 'id_invalid', `${path}/${k}`, `${k} names a texture asset`, v[k]);
}

/** The id of a row, for a message (its place when it has none). */
const frameLabel = (row: readonly unknown[], index: number): string => (typeof row[0] === 'string' ? `frame "${row[0]}"` : `frame ${index}`);

function validateFrame(row: unknown, index: number, pages: readonly unknown[], path: string, errors: ModelErrorV2[]): void {
  if (!Array.isArray(row)) return err(errors, 'field_type', path, `a frame is a row: ${FRAME_ROW}`, row, 'array');
  const label = frameLabel(row, index);
  if (!FRAME_ROW_LENGTHS.includes(row.length)) return err(errors, 'field_value', path, `${label} has ${row.length} values; a frame is a row of ${FRAME_ROW_LENGTHS.join(', ')}: ${FRAME_ROW}`, row.length);
  if (typeof row[0] !== 'string' || !isValidName(row[0])) err(errors, 'field_value', `${path}/0`, 'a frame starts with its id, 1-128 characters without control characters', row[0]);
  const [, page, x, y, w, h] = row as unknown[];
  if (!whole(page, 0, Math.max(0, pages.length - 1)) || pages.length === 0) {
    return err(errors, 'reference_missing', `${path}/1`, `${label} is on page ${String(page)}; the sheet has ${pages.length === 0 ? 'no pages' : `pages 0-${pages.length - 1}`}`, page);
  }
  if (!whole(x, 0, MAX_TEXTURE_EDGE) || !whole(y, 0, MAX_TEXTURE_EDGE) || !whole(w, 1, MAX_TEXTURE_EDGE) || !whole(h, 1, MAX_TEXTURE_EDGE)) {
    return err(errors, 'field_value', path, `${label} has the rectangle ${[x, y, w, h].map(String).join(', ')}; x, y, w and h are whole pixels, w and h at least 1`, [x, y, w, h]);
  }
  const size = (pages[page] as { size?: unknown } | null)?.size;
  if (Array.isArray(size) && finite(size[0]) && finite(size[1]) && (x + w > size[0] || y + h > size[1])) {
    err(errors, 'field_value', path, `${label} reaches past page ${page}: ${x}, ${y} with ${w} × ${h} pixels, the page is ${size[0]} × ${size[1]}`, [x, y, w, h]);
  }
  if (row.length >= 10) {
    const [trimX, trimY, fullW, fullH] = row.slice(6, 10) as unknown[];
    const L = SPRITE_LIMITS.fullMax;
    if (!whole(trimX, 0, L) || !whole(trimY, 0, L) || !whole(fullW, 1, L) || !whole(fullH, 1, L) || trimX + w > fullW || trimY + h > fullH) {
      err(errors, 'field_value', path, `${label} does not fit its untrimmed frame: ${w} × ${h} pixels at ${String(trimX)}, ${String(trimY)} of ${String(fullW)} × ${String(fullH)}`, row.slice(6, 10));
    }
  }
  if (row.length === 12) validatePivot(row.slice(10), path, errors);
}

function validateStep(step: unknown, path: string, where: string, errors: ModelErrorV2[]): void {
  const L = SPRITE_LIMITS.stepMs;
  if (!Array.isArray(step) || step.length === 0) return err(errors, 'field_type', path, `${where} is [milliseconds, ...events]`, step, 'array');
  if (!whole(step[0], L.min, L.max)) err(errors, 'field_value', `${path}/0`, `${where} lasts whole milliseconds, ${L.min}-${L.max}`, step[0]);
  step.slice(1).forEach((e, i) => {
    if (typeof e !== 'string' || !ANIMATOR_PARAM_RE.test(e)) err(errors, 'field_value', `${path}/${i + 1}`, `${where} names an event: a letter or _, then letters, digits or _`, e);
  });
}

function validateDirections(v: unknown, steps: number, frames: ReadonlySet<string>, name: string, path: string, errors: ModelErrorV2[]): void {
  const sets = SPRITE_DIRECTION_SETS.map((s) => s.join(', ')).join('; or ');
  if (!isPlainObject(v)) return err(errors, v === undefined ? 'field_missing' : 'field_type', path, `the directions of "${name}" are an object with the keys ${sets}`, v, 'object');
  const keys = Object.keys(v);
  if (!SPRITE_DIRECTION_SETS.some((s) => s.length === keys.length && s.every((d) => keys.includes(d)))) {
    return err(errors, 'field_value', path, `the directions of "${name}" are one of the sets: ${sets}`, keys, sets);
  }
  for (const key of keys) {
    const d = v[key];
    const at = `${path}/${key}`;
    if (Array.isArray(d)) {
      if (d.length !== steps) err(errors, 'field_value', at, `"${name}" has ${steps} step${steps === 1 ? '' : 's'} and ${d.length} frame${d.length === 1 ? '' : 's'} in its direction ${key}: one frame a step`, d.length);
      d.forEach((f, i) => {
        if (typeof f !== 'string' || !frames.has(f)) err(errors, 'reference_missing', `${at}/${i}`, `step ${i} of "${name}" in its direction ${key} names ${typeof f === 'string' ? `frame "${f}"` : 'no frame'}, which the sheet does not have`, f);
      });
      continue;
    }
    if (!isPlainObject(d) || Object.keys(d).length !== 1 || typeof d['mirror'] !== 'string') {
      err(errors, 'field_type', at, `the direction ${key} of "${name}" is a list of frame ids, or {mirror: another direction}`, d);
      continue;
    }
    if (d['mirror'] === key || !Array.isArray(v[d['mirror']])) err(errors, 'reference_missing', `${at}/mirror`, `the direction ${key} of "${name}" mirrors ${d['mirror']}, which has no frames of its own`, d['mirror']);
  }
}

function validateAnimation(v: unknown, frames: ReadonlySet<string>, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(v)) return err(errors, 'field_type', path, `an animation is {${ANIMATION_FIELDS.join(', ')}}`, v, 'object');
  onlyFields(v, ANIMATION_FIELDS, 'animation', path, errors);
  const name = v['name'];
  if (typeof name !== 'string' || !isValidName(name)) return err(errors, name === undefined ? 'field_missing' : 'field_value', `${path}/name`, 'an animation has a name of 1-128 characters without control characters', name);
  for (const k of ['loop', 'pingPong'] as const) if (v[k] !== undefined && typeof v[k] !== 'boolean') err(errors, 'field_type', `${path}/${k}`, `${k} is true or left out`, v[k], 'boolean');
  const steps = v['steps'];
  if (!Array.isArray(steps) || steps.length === 0) return err(errors, steps === undefined ? 'field_missing' : 'field_value', `${path}/steps`, `"${name}" needs at least one step: [milliseconds, ...events]`, steps);
  steps.forEach((s, i) => validateStep(s, `${path}/steps/${i}`, `step ${i} of "${name}"`, errors));
  validateDirections(v['directions'], steps.length, frames, name, `${path}/directions`, errors);
}

/** Ids used twice in a list, reported where each repeats. */
function eachOnce(list: readonly unknown[], idOf: (v: unknown) => unknown, at: (i: number) => string, what: string, errors: ModelErrorV2[]): Set<string> {
  const seen = new Set<string>();
  list.forEach((v, i) => {
    const id = idOf(v);
    if (typeof id !== 'string') return;
    if (seen.has(id)) err(errors, 'id_duplicate', at(i), `the ${what} "${id}" is there twice`, id);
    seen.add(id);
  });
  return seen;
}

/** Validate one sheet: its shape and what it names in itself, not its textures. */
export function validateSpriteSheet(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(v)) return err(errors, 'field_type', path, `a sprite sheet is {${SHEET_FIELDS.join(', ')}}`, v, 'object');
  // The format first: a newer sheet is refused whole, never read in part.
  const f = v['spriteSheetFormat'];
  if (f !== SPRITE_SHEET_FORMAT) {
    const newer = typeof f === 'number' && Number.isInteger(f) && f > SPRITE_SHEET_FORMAT;
    const message = newer ? `sprite sheet format ${f} is newer than this engine reads (${SPRITE_SHEET_FORMAT})` : `spriteSheetFormat is ${SPRITE_SHEET_FORMAT}`;
    return err(errors, f === undefined ? 'field_missing' : newer ? 'sprite_sheet_format_unsupported' : 'field_value', `${path}/spriteSheetFormat`, message, f, String(SPRITE_SHEET_FORMAT));
  }
  onlyFields(v, SHEET_FIELDS, 'sprite sheet', path, errors);
  if (typeof v['sheetId'] !== 'string' || !ID_RE.test(v['sheetId'])) err(errors, 'id_invalid', `${path}/sheetId`, 'sheetId uses the id syntax (lower case, digits, - and _)', v['sheetId']);
  if (typeof v['name'] !== 'string' || !isValidName(v['name'])) err(errors, 'field_value', `${path}/name`, 'name is 1-128 characters without control characters', v['name']);
  const ppm = v['pixelsPerMetre'];
  const P = SPRITE_LIMITS.pixelsPerMetre;
  if (!finite(ppm) || ppm < P.min || ppm > P.max) err(errors, ppm === undefined ? 'field_missing' : 'field_value', `${path}/pixelsPerMetre`, `pixelsPerMetre is ${P.min}-${P.max}`, ppm);
  if (v['pivot'] !== undefined) validatePivot(v['pivot'], `${path}/pivot`, errors);
  if (v['palette'] !== undefined && !textureId(v['palette'])) err(errors, 'id_invalid', `${path}/palette`, 'palette names a texture asset', v['palette']);
  const list = (key: 'pages' | 'frames' | 'animations'): readonly unknown[] | null => {
    if (Array.isArray(v[key])) return v[key] as unknown[];
    err(errors, v[key] === undefined ? 'field_missing' : 'field_type', `${path}/${key}`, `${key} is a list (it may be empty)`, v[key], 'array');
    return null;
  };
  const pages = list('pages');
  const frames = list('frames');
  const animations = list('animations');
  pages?.forEach((p, i) => validatePage(p, `${path}/pages/${i}`, errors));
  if (pages === null || frames === null) return;
  frames.forEach((r, i) => validateFrame(r, i, pages, `${path}/frames/${i}`, errors));
  const ids = eachOnce(frames, (r) => (Array.isArray(r) ? r[0] : undefined), (i) => `${path}/frames/${i}/0`, 'frame', errors);
  if (animations === null) return;
  animations.forEach((a, i) => validateAnimation(a, ids, `${path}/animations/${i}`, errors));
  eachOnce(animations, (a) => (isPlainObject(a) ? a['name'] : undefined), (i) => `${path}/animations/${i}/name`, 'animation', errors);
}

/** Validate the list (each sheet, and each id once); `trusted`: records a previous block already held. */
export function validateSpriteSheets(value: unknown, path: string, errors: ModelErrorV2[], trusted?: ReadonlySet<unknown>): void {
  if (!Array.isArray(value)) return err(errors, 'field_type', path, 'spriteSheets is a list', value, 'array of sprite sheets');
  value.forEach((s, i) => {
    if (trusted?.has(s) !== true) validateSpriteSheet(s, `${path}/${i}`, errors);
  });
  eachOnce(value, (s) => (isPlainObject(s) ? s['sheetId'] : undefined), (i) => `${path}/${i}/sheetId`, 'sheetId', errors);
}

function canonicalPage(p: SpritePage): SpritePage {
  const out: SpritePage = { color: p.color, size: [p.size[0], p.size[1]] };
  for (const k of SPRITE_PAGE_MAPS) if (p[k] !== undefined) out[k] = p[k];
  return out;
}

/** A row as short as it can be: no trim where nothing was trimmed. A frame's own pivot stays even where it is the sheet's, since the sheet's may change. */
function canonicalFrame(row: SpriteFrameRow): SpriteFrameRow {
  const f = spriteFrame(row);
  const rect: FrameRect = [f.id, f.page, f.x, f.y, f.w, f.h];
  const trim: FrameTrim = [f.trimX, f.trimY, f.fullW, f.fullH];
  if (row.length === 12) return [...rect, ...trim, f.pivotX, f.pivotY];
  return f.trimX === 0 && f.trimY === 0 && f.fullW === f.w && f.fullH === f.h ? rect : [...rect, ...trim];
}

function canonicalAnimation(a: SpriteAnimation): SpriteAnimation {
  const directions: SpriteAnimation['directions'] = {};
  for (const d of SPRITE_DIRECTIONS) {
    const v = a.directions[d];
    if (v !== undefined) directions[d] = Array.isArray(v) ? [...v] : { mirror: v.mirror };
  }
  return {
    name: a.name,
    ...(a.loop === true ? { loop: true as const } : {}),
    ...(a.pingPong === true ? { pingPong: true as const } : {}),
    steps: a.steps.map((s) => [...s] as SpriteStepRow),
    directions,
  };
}

/** A sheet's frames as they read on the pages: page by page, line by line. */
const byPlace = (a: SpriteFrameRow, b: SpriteFrameRow): number => a[1] - b[1] || a[3] - b[3] || a[2] - b[2] || cmp(a[0], b[0]);

/**
 * A sheet in canonical form: fields in a fixed order, defaults left out,
 * frames in the order they stand on the pages and animations by name, since
 * neither order means anything (the order of edits must not show in the file).
 */
export function canonicalSpriteSheet(s: SpriteSheet): SpriteSheet {
  const pivot = s.pivot !== undefined && (s.pivot[0] !== 0 || s.pivot[1] !== 0) ? ([s.pivot[0], s.pivot[1]] as [number, number]) : undefined;
  return {
    spriteSheetFormat: SPRITE_SHEET_FORMAT,
    sheetId: s.sheetId,
    name: s.name,
    pixelsPerMetre: s.pixelsPerMetre,
    ...(pivot !== undefined ? { pivot } : {}),
    ...(s.palette !== undefined ? { palette: s.palette } : {}),
    pages: s.pages.map(canonicalPage),
    frames: s.frames.map(canonicalFrame).sort(byPlace),
    animations: s.animations.map(canonicalAnimation).sort((a, b) => cmp(a.name, b.name)),
  };
}

/** The list in canonical form (by id). */
export function canonicalSpriteSheets(list: readonly SpriteSheet[]): SpriteSheet[] {
  return [...list].sort((a, b) => cmp(a.sheetId, b.sheetId)).map(canonicalSpriteSheet);
}

/** The textures a sheet names (its pages' maps and its palette), ascending, each once. */
export function spriteSheetTextures(s: Pick<SpriteSheet, 'pages' | 'palette'>): string[] {
  const ids = new Set<string>(s.palette !== undefined ? [s.palette] : []);
  for (const p of s.pages) for (const id of [p.color, p.normal, p.packed, p.emissive]) if (id !== undefined) ids.add(id);
  return [...ids].sort();
}
