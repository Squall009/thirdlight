/**
 * Edits of a sprite sheet as patches: what changed, not the whole sheet. An
 * edit of one step's time in a sheet of two thousand frames is then a few
 * bytes in the command, in the stored history and in the change every open
 * editor gets, and its undo is a patch of the same kind.
 *
 * A patch names frames by id and animations by name; removals come first, so
 * one patch can cut a page anew under the names it had. A patch may leave the
 * sheet wrong for a moment (a frame gone that an animation still shows): the
 * whole sheet is validated after it, never the patch alone.
 */
import type { ModelErrorV2 } from './errors';
import { type SpriteAnimation, type SpriteFrameRow, type SpritePage, type SpriteSheet } from './sprite-sheet';
import { isPlainObject, isValidName } from './validate';

export { canonicalSpriteSheet, SPRITE_DIRECTION_SETS, SPRITE_DIRECTIONS, SPRITE_LIMITS, SPRITE_PAGE_MAPS, spriteDirectionFrames, spriteFrame, spriteSheetTextures, validateSpriteSheet } from './sprite-sheet';
export { spriteTimings } from './sprite-timing';

export interface SpriteSheetPatch {
  name?: string;
  pixelsPerMetre?: number;
  /** Null: the sheet has none of its own (the middle of a frame's bottom edge). */
  pivot?: [number, number] | null;
  /** Null: the sheet is not an indexed one. */
  palette?: string | null;
  /** The whole list: a sheet has a handful of pages, and frames name them by their place. */
  pages?: SpritePage[];
  removeFrames?: string[];
  /** Frames added, or put in place of the one with their id. */
  frames?: SpriteFrameRow[];
  removeAnimations?: string[];
  /** Animations added, or put in place of the one with their name. */
  animations?: SpriteAnimation[];
}

export const SPRITE_PATCH_FIELDS: readonly (keyof SpriteSheetPatch)[] = ['name', 'pixelsPerMetre', 'pivot', 'palette', 'pages', 'removeFrames', 'frames', 'removeAnimations', 'animations'];

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** A list with some records out and others in, each in the place of the one with its id. */
function patched<T>(list: readonly T[], idOf: (v: T) => string, remove: readonly string[] | undefined, set: readonly T[] | undefined): T[] {
  const gone = new Set([...(remove ?? []), ...(set ?? []).map(idOf)]);
  return [...list.filter((v) => !gone.has(idOf(v))), ...copy(set ?? [])];
}

/** The sheet after a patch: neither validated nor canonical yet. */
export function applySpriteSheetPatch(sheet: SpriteSheet, patch: SpriteSheetPatch): SpriteSheet {
  const { pivot, palette, ...rest } = sheet;
  const nextPivot = patch.pivot === undefined ? pivot : (patch.pivot ?? undefined);
  const nextPalette = patch.palette === undefined ? palette : (patch.palette ?? undefined);
  return {
    ...rest,
    name: patch.name ?? sheet.name,
    pixelsPerMetre: patch.pixelsPerMetre ?? sheet.pixelsPerMetre,
    ...(nextPivot !== undefined ? { pivot: copy(nextPivot) } : {}),
    ...(nextPalette !== undefined ? { palette: nextPalette } : {}),
    pages: copy(patch.pages ?? sheet.pages),
    frames: patched(sheet.frames, (f) => f[0], patch.removeFrames, patch.frames),
    animations: patched(sheet.animations, (a) => a.name, patch.removeAnimations, patch.animations),
  };
}

/** What a list needs to become another: the ids to take out, the records to put in. */
function listDiff<T>(from: readonly T[], to: readonly T[], idOf: (v: T) => string): { remove: string[]; set: T[] } {
  const before = new Map(from.map((v) => [idOf(v), v]));
  const after = new Set(to.map(idOf));
  return { remove: from.map(idOf).filter((id) => !after.has(id)), set: to.filter((v) => !same(before.get(idOf(v)), v)) };
}

/** The smallest patch that turns one canonical sheet into another (the way back is the same with the two swapped). */
export function spriteSheetDiff(from: SpriteSheet, to: SpriteSheet): SpriteSheetPatch {
  const frames = listDiff(from.frames, to.frames, (f) => f[0]);
  const animations = listDiff(from.animations, to.animations, (a) => a.name);
  return copy({
    ...(from.name !== to.name ? { name: to.name } : {}),
    ...(from.pixelsPerMetre !== to.pixelsPerMetre ? { pixelsPerMetre: to.pixelsPerMetre } : {}),
    ...(!same(from.pivot, to.pivot) ? { pivot: to.pivot ?? null } : {}),
    ...(from.palette !== to.palette ? { palette: to.palette ?? null } : {}),
    ...(!same(from.pages, to.pages) ? { pages: to.pages } : {}),
    ...(frames.remove.length > 0 ? { removeFrames: frames.remove } : {}),
    ...(frames.set.length > 0 ? { frames: frames.set } : {}),
    ...(animations.remove.length > 0 ? { removeAnimations: animations.remove } : {}),
    ...(animations.set.length > 0 ? { animations: animations.set } : {}),
  });
}

/** An even grid of cells on one page: the short way to say hundreds of frames. */
export interface SpriteGrid {
  /** The page's place in the list (absent 0). */
  page?: number;
  /** A cell's width and height in pixels. */
  cell: [number, number];
  /** Pixels before the first cell, from the left and from the top (absent none). */
  margin?: [number, number];
  /** Pixels between two cells, across and down (absent none). */
  spacing?: [number, number];
  /** Columns and rows (absent: as many as fit). */
  count?: [number, number];
  /** The frames are called `<name>-<row>-<column>`, both from 0 (absent: `p<page>`). */
  name?: string;
}

const GRID_FIELDS = ['page', 'cell', 'margin', 'spacing', 'count', 'name'];

/** The frames a grid cuts from its page, line by line (empty with an error: the grid does not fit it). */
export function spriteGridFrames(grid: unknown, pages: readonly SpritePage[], path: string, errors: ModelErrorV2[]): SpriteFrameRow[] {
  const err = (at: string, message: string, found?: unknown, code = 'field_value'): SpriteFrameRow[] => {
    errors.push({ code, path: `${path}${at}`, message, ...(found !== undefined ? { found } : {}) } as ModelErrorV2);
    return [];
  };
  if (!isPlainObject(grid)) return err('', `a grid is {${GRID_FIELDS.join(', ')}}`, grid, 'field_type');
  for (const k of Object.keys(grid)) if (!GRID_FIELDS.includes(k)) return err(`/${k}`, `unknown grid field "${k}" (${GRID_FIELDS.join(', ')})`, k, 'field_unexpected');
  const at = grid['page'] ?? 0;
  const page = typeof at === 'number' ? pages[at] : undefined;
  if (page === undefined) return err('/page', `the sheet has no page ${String(at)}`, at, 'reference_missing');
  const pair = (key: string, min: number, absent?: [number, number]): [number, number] | null => {
    const v = grid[key] ?? absent;
    return Array.isArray(v) && v.length === 2 && v.every((n) => Number.isInteger(n) && (n as number) >= min) ? (v as [number, number]) : null;
  };
  const cell = pair('cell', 1);
  if (cell === null) return err('/cell', 'cell is a cell\'s [width, height] in whole pixels', grid['cell'], grid['cell'] === undefined ? 'field_missing' : 'field_value');
  const margin = pair('margin', 0, [0, 0]);
  if (margin === null) return err('/margin', 'margin is [left, top] in whole pixels', grid['margin']);
  const spacing = pair('spacing', 0, [0, 0]);
  if (spacing === null) return err('/spacing', 'spacing is [across, down] in whole pixels', grid['spacing']);
  const fit = ([0, 1] as const).map((i) => Math.max(0, Math.floor((page.size[i] - margin[i] + spacing[i]) / (cell[i] + spacing[i])))) as [number, number];
  const count = grid['count'] === undefined ? fit : pair('count', 1);
  if (count === null) return err('/count', 'count is [columns, rows], each at least 1', grid['count']);
  if (count[0] > fit[0] || count[1] > fit[1] || count[0] * count[1] === 0) {
    return err('', `page ${String(at)} is ${page.size[0]} × ${page.size[1]} pixels and holds ${fit[0]} × ${fit[1]} cells of ${cell[0]} × ${cell[1]}${grid['count'] === undefined ? '' : `, not ${count[0]} × ${count[1]}`}`, grid);
  }
  const name = grid['name'] ?? `p${String(at)}`;
  if (typeof name !== 'string' || !isValidName(`${name}-${count[1]}-${count[0]}`)) return err('/name', 'name starts the frames\' ids: without control characters, and an id is at most 128 characters', name);
  const rows: SpriteFrameRow[] = [];
  for (let r = 0; r < count[1]; r++) {
    for (let c = 0; c < count[0]; c++) rows.push([`${name}-${r}-${c}`, at as number, margin[0] + c * (cell[0] + spacing[0]), margin[1] + r * (cell[1] + spacing[1]), cell[0], cell[1]]);
  }
  return rows;
}
