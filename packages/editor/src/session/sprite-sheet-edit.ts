/**
 * What the sheet editor's gestures change, as patches of the sheet: each is
 * one `editSpriteSheet`, and names only what became another.
 *
 * An animation's directions share its steps, so a step that goes, comes or
 * moves does so in all of them; and a direction that is the mirror image of
 * another stays one, whatever happens to its frames.
 */
import type { SpriteAnimation, SpriteDirection, SpriteDirectionFrames, SpriteFrame, SpriteFrameRow, SpritePage, SpriteSheet, SpriteStepRow } from '@thirdlight/project-model';
import { SPRITE_DIRECTION_SETS, SPRITE_DIRECTIONS, SPRITE_LIMITS, spriteDirectionFrames, spriteFrame, type SpriteGrid, type SpriteSheetPatch } from '@thirdlight/project-model/sprite-sheet-edit';

import { inLines, type Rect } from './sprite-cut';

/** What `editSpriteSheet` takes beside the sheet's id: a page may leave its size to its image. */
export interface SpriteSheetEdit extends Omit<SpriteSheetPatch, 'pages'> {
  pages?: (Omit<SpritePage, 'size'> & { size?: [number, number] })[];
  grid?: SpriteGrid;
}

/** A step's time in an animation made here, milliseconds: ten pictures a second. */
export const NEW_STEP_MS = 100;

const clampMs = (ms: number): number => Math.min(SPRITE_LIMITS.stepMs.max, Math.max(SPRITE_LIMITS.stepMs.min, Math.round(ms)));

/** A name nothing of `taken` has: `base`, else `base-2` and on. */
export function freeName(base: string, taken: Iterable<string>): string {
  const has = new Set(taken);
  if (!has.has(base)) return base;
  let n = 2;
  while (has.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

const frameIds = (sheet: SpriteSheet): string[] => sheet.frames.map((f) => f[0]);
export const animationNames = (sheet: SpriteSheet): string[] => sheet.animations.map((a) => a.name);

// ---- the sheet ----------------------------------------------------------------

/** A new sheet, its first page the image `color` (null: it has none yet). Its pixels a metre are said when it is cut. */
export function newSpriteSheet(sheetId: string, name: string, color: string | null): Omit<SpriteSheet, 'pages'> & Required<Pick<SpriteSheetEdit, 'pages'>> {
  return { spriteSheetFormat: 1, sheetId, name, pixelsPerMetre: 32, pages: color === null ? [] : [{ color }], frames: [], animations: [] };
}

/** The pixels a metre that make the tallest of these frames, its clear room counted, `metres` high. */
export function pixelsForHeight(frames: readonly SpriteFrameRow[], metres: number): number {
  const { min, max } = SPRITE_LIMITS.pixelsPerMetre;
  const tallest = frames.reduce((most, f) => Math.max(most, spriteFrame(f).fullH), 1);
  return Math.min(max, Math.max(min, Math.round((tallest / metres) * 100) / 100));
}

/** What a sprite placed in a scene plays: a picture of rest by its name, else what goes round, else the first (null: the sheet has no animation). */
export function restingAnimation(sheet: SpriteSheet): string | null {
  const { animations } = sheet;
  return (animations.find((a) => /idle|stand|rest|wait/i.test(a.name)) ?? animations.find((a) => a.loop === true) ?? animations[0])?.name ?? null;
}

// ---- pages --------------------------------------------------------------------

/** One page more, as large as its image. */
export function addPage(sheet: SpriteSheet, color: string): SpriteSheetEdit {
  return { pages: [...sheet.pages, { color }] };
}

/** Other images for a page: another colour image keeps the size its frames were cut at, unless none were. */
export function editPage(sheet: SpriteSheet, at: number, change: Partial<Record<'color' | 'normal' | 'packed' | 'emissive', string | null>>): SpriteSheetEdit {
  const pages: SpriteSheetEdit['pages'] = sheet.pages.map((p, i) => {
    if (i !== at) return p;
    const next: Record<string, unknown> = { ...p, ...change };
    for (const [k, v] of Object.entries(change)) if (v === null) delete next[k];
    if (change.color !== undefined && !sheet.frames.some((f) => f[1] === at)) delete next['size'];
    return next as unknown as SpritePage;
  });
  return { pages };
}

/** A page out of the sheet, with its frames and the steps that show them. */
export function removePage(sheet: SpriteSheet, at: number): SpriteSheetEdit {
  const gone = sheet.frames.filter((f) => f[1] === at).map((f) => f[0]);
  const moved = sheet.frames.filter((f) => f[1] > at).map((f) => [f[0], f[1] - 1, ...f.slice(2)] as unknown as SpriteFrameRow);
  return { ...removeFrames(sheet, gone), pages: sheet.pages.filter((_, i) => i !== at), ...(moved.length > 0 ? { frames: moved } : {}) };
}

// ---- frames -------------------------------------------------------------------

/** The steps of an animation whose places are in `keep`, in that order (null: none is left). */
function withSteps(a: SpriteAnimation, keep: readonly number[]): SpriteAnimation | null {
  if (keep.length === 0) return null;
  const directions: Partial<Record<SpriteDirection, SpriteDirectionFrames>> = {};
  for (const [d, frames] of Object.entries(a.directions) as [SpriteDirection, SpriteDirectionFrames][]) directions[d] = Array.isArray(frames) ? keep.map((i) => frames[i]!) : frames;
  return { ...a, steps: keep.map((i) => a.steps[i]!), directions };
}

/** The animations that show one of `frames`. */
export function animationsShowing(sheet: SpriteSheet, frames: ReadonlySet<string>): SpriteAnimation[] {
  return sheet.animations.filter((a) => Object.values(a.directions).some((d) => Array.isArray(d) && d.some((f) => frames.has(f))));
}

/** Frames out of the sheet. A step that shows one goes with it, and an animation left with no step. */
export function removeFrames(sheet: SpriteSheet, ids: readonly string[]): SpriteSheetEdit {
  if (ids.length === 0) return {};
  const gone = new Set(ids);
  const animations: SpriteAnimation[] = [];
  const removeAnimations: string[] = [];
  for (const a of animationsShowing(sheet, gone)) {
    const lists = Object.values(a.directions).filter((d): d is string[] => Array.isArray(d));
    const next = withSteps(a, a.steps.flatMap((_, i) => (lists.some((l) => gone.has(l[i]!)) ? [] : [i])));
    if (next === null) removeAnimations.push(a.name);
    else animations.push(next);
  }
  return { removeFrames: [...ids], ...(animations.length > 0 ? { animations } : {}), ...(removeAnimations.length > 0 ? { removeAnimations } : {}) };
}

/** A frame under another name, in every animation that shows it (null: the name is taken). */
export function renameFrame(sheet: SpriteSheet, from: string, to: string): SpriteSheetEdit | null {
  const row = sheet.frames.find((f) => f[0] === from);
  if (row === undefined || to === from || frameIds(sheet).includes(to)) return null;
  const animations = animationsShowing(sheet, new Set([from])).map((a) => ({
    ...a,
    directions: Object.fromEntries(Object.entries(a.directions).map(([d, frames]) => [d, Array.isArray(frames) ? frames.map((f) => (f === from ? to : f)) : frames])),
  }));
  return { removeFrames: [from], frames: [[to, ...row.slice(1)] as unknown as SpriteFrameRow], ...(animations.length > 0 ? { animations } : {}) };
}

/** One more frame of a page. */
export function addFrame(sheet: SpriteSheet, page: number, r: Rect): { readonly edit: SpriteSheetEdit; readonly id: string } {
  const id = freeName('frame', frameIds(sheet));
  return { id, edit: { frames: [[id, page, r.x, r.y, r.w, r.h]] } };
}

/** Frames cut from a page's picture: named `<name>-<line>-<place>` as they are read, as a grid names its cells. */
export function framesFrom(rects: readonly Rect[], page: number, name: string): SpriteFrameRow[] {
  return inLines(rects).flatMap((line, i) => line.map((r, j): SpriteFrameRow => [`${name}-${i}-${j}`, page, r.x, r.y, r.w, r.h]));
}

/** A page cut anew: its frames are these from now on. What animations show of it stays by its name, and goes with a name no longer there. */
export function recut(sheet: SpriteSheet, page: number, frames: readonly SpriteFrameRow[]): SpriteSheetEdit {
  const names = new Set(frames.map((f) => f[0]));
  const old = sheet.frames.filter((f) => f[1] === page && !names.has(f[0])).map((f) => f[0]);
  return { ...removeFrames(sheet, old), ...(frames.length > 0 ? { frames: [...frames] } : {}) };
}

/** Nothing was trimmed off a frame. */
const isWhole = (f: SpriteFrame): boolean => f.trimX === 0 && f.trimY === 0 && f.fullW === f.w && f.fullH === f.h;

/** A frame's rectangle put elsewhere on its page, whole pixels, not past the page's edges. What was trimmed off stays where it is to the picture. */
export function placeFrame(row: SpriteFrameRow, to: Rect, size: readonly [number, number]): SpriteFrameRow {
  const f = spriteFrame(row);
  const w = Math.min(size[0], Math.max(1, Math.round(to.w)));
  const h = Math.min(size[1], Math.max(1, Math.round(to.h)));
  const x = Math.min(size[0] - w, Math.max(0, Math.round(to.x)));
  const y = Math.min(size[1] - h, Math.max(0, Math.round(to.y)));
  if (row.length === 6) return [f.id, f.page, x, y, w, h];
  if (isWhole(f)) return [f.id, f.page, x, y, w, h, 0, 0, w, h, ...row.slice(10)] as SpriteFrameRow;
  // The frame as it was drawn: a rectangle of the same size was moved, one of another was cut anew within it.
  const same = w === f.w && h === f.h;
  const [fullW, fullH] = [Math.max(f.fullW, w), Math.max(f.fullH, h)];
  const trimX = same ? f.trimX : Math.min(fullW - w, Math.max(0, f.trimX + x - f.x));
  const trimY = same ? f.trimY : Math.min(fullH - h, Math.max(0, f.trimY + y - f.y));
  return [f.id, f.page, x, y, w, h, trimX, trimY, fullW, fullH, ...row.slice(10)] as SpriteFrameRow;
}

/** A frame with a pivot of its own, or with the sheet's (null). */
export function withPivot(row: SpriteFrameRow, pivot: readonly [number, number] | null): SpriteFrameRow {
  const f = spriteFrame(row);
  const rect = [f.id, f.page, f.x, f.y, f.w, f.h] as const;
  const trim = [f.trimX, f.trimY, f.fullW, f.fullH] as const;
  if (pivot !== null) return [...rect, ...trim, pivot[0], pivot[1]];
  return isWhole(f) ? [...rect] : [...rect, ...trim];
}

/** Where a frame's pivot lies on its page (`pivot`: the sheet's own), and the pivot that lies at a place of the page. */
export function pivotOnPage(row: SpriteFrameRow, pivot?: readonly [number, number]): readonly [number, number] {
  const f = spriteFrame(row, pivot);
  return [f.x - f.trimX + f.fullW / 2 + f.pivotX, f.y - f.trimY + f.fullH - f.pivotY];
}
export function pivotFromPage(row: SpriteFrameRow, x: number, y: number): [number, number] {
  const f = spriteFrame(row);
  // To the half pixel: the middle of a frame an odd number of pixels wide is one.
  const half = (v: number): number => Math.round(v * 2) / 2 + 0;
  return [half(x - (f.x - f.trimX + f.fullW / 2)), half(f.y - f.trimY + f.fullH - y)];
}

// ---- directions ---------------------------------------------------------------

/** The side a mirror image of another shows (null: the front and the back are their own). */
export function mirrorOf(d: SpriteDirection): SpriteDirection | null {
  const at = SPRITE_DIRECTIONS.indexOf(d);
  return at % 4 === 0 ? null : SPRITE_DIRECTIONS[(8 - at) % 8]!;
}

/** The sides an animation has, in the order a figure turns. */
export function directionsOf(a: Pick<SpriteAnimation, 'directions'>): SpriteDirection[] {
  return SPRITE_DIRECTIONS.filter((d) => a.directions[d] !== undefined);
}

/** How many eighths of a turn two sides are apart. */
const turnBetween = (a: SpriteDirection, b: SpriteDirection): number => {
  const d = Math.abs(SPRITE_DIRECTIONS.indexOf(a) - SPRITE_DIRECTIONS.indexOf(b));
  return Math.min(d, 8 - d);
};

/** The frames an animation shows for a side it may not have: its own, the mirrored one's, or those of the side next to it. */
function framesToward(a: SpriteAnimation, d: SpriteDirection): readonly string[] {
  const own = spriteDirectionFrames(a, d);
  if (own !== null) return own.frames;
  const near = [...directionsOf(a)].sort((x, y) => turnBetween(x, d) - turnBetween(y, d))[0]!;
  return spriteDirectionFrames(a, near)!.frames;
}

/**
 * An animation with another set of sides. One it had stays; a new one is the
 * mirror image of the side across from it where there is one with frames of
 * its own, else it starts with the frames of the side next to it.
 */
export function withDirections(a: SpriteAnimation, set: readonly SpriteDirection[]): SpriteAnimation {
  const directions: Partial<Record<SpriteDirection, SpriteDirectionFrames>> = {};
  for (const d of set) if (Array.isArray(a.directions[d])) directions[d] = a.directions[d];
  for (const d of set) {
    // The right side comes before the left in every set: of a new pair it has the frames, and the left is its mirror image.
    const across = mirrorOf(d);
    directions[d] ??= across !== null && Array.isArray(directions[across]) ? { mirror: across } : [...framesToward(a, d)];
  }
  return { ...a, directions };
}

/** A side as the mirror image of the one across, or with frames of its own (those it showed). Null: the side across has none to mirror. */
export function setMirrored(a: SpriteAnimation, d: SpriteDirection, mirrored: boolean): SpriteAnimation | null {
  const across = mirrorOf(d);
  if (!mirrored) return { ...a, directions: { ...a.directions, [d]: [...framesToward(a, d)] } };
  return across !== null && Array.isArray(a.directions[across]) ? { ...a, directions: { ...a.directions, [d]: { mirror: across } } } : null;
}

/** The set of sides that has all of these, the smallest (null: none has). */
export function directionSetFor(named: readonly SpriteDirection[]): readonly SpriteDirection[] | null {
  return SPRITE_DIRECTION_SETS.find((set) => named.every((d) => set.includes(d))) ?? null;
}

// ---- animations ---------------------------------------------------------------

/** An animation of these frames, one a step, seen from every side alike. */
export function animationOf(name: string, frames: readonly string[], ms = NEW_STEP_MS): SpriteAnimation {
  return { name, loop: true, steps: frames.map((): SpriteStepRow => [clampMs(ms)]), directions: { front: [...frames] } };
}

/** The sides a sheet's lines most often stand for, by how many there are: the player picks others where they do not. */
export function usualSides(lines: number): SpriteDirection[] {
  if (lines === 2) return ['right', 'left'];
  if (lines === 3) return ['front', 'right', 'back'];
  if (lines === 4) return ['front', 'left', 'right', 'back'];
  if (lines === 5) return ['front', 'front-right', 'right', 'back-right', 'back'];
  return SPRITE_DIRECTIONS.slice(0, Math.max(1, Math.min(8, lines)));
}

/**
 * An animation whose sides are a sheet's lines (`sides[i]` for `lines[i]`). A
 * side no line shows is the mirror image of the one across from it. A text
 * says why it cannot be made.
 */
export function animationOfLines(name: string, lines: readonly (readonly string[])[], sides: readonly SpriteDirection[], ms = NEW_STEP_MS): SpriteAnimation | string {
  const steps = lines[0]?.length ?? 0;
  if (steps === 0) return 'choose the frames first';
  if (lines.some((l) => l.length !== steps)) return `each line is a side of the same animation and has as many frames: these have ${lines.map((l) => l.length).join(', ')}`;
  if (new Set(sides).size !== sides.length) return 'two lines cannot be the same side';
  const set = directionSetFor(sides)!;
  const directions: Partial<Record<SpriteDirection, SpriteDirectionFrames>> = {};
  sides.forEach((d, i) => (directions[d] = [...lines[i]!]));
  for (const d of set) {
    if (directions[d] !== undefined) continue;
    const across = mirrorOf(d);
    if (across === null || !sides.includes(across)) return `an animation of ${set.length} sides needs a line for the ${d}${across === null ? '' : ` or the ${across}`}`;
    directions[d] = { mirror: across };
  }
  return { name, loop: true, steps: lines[0]!.map((): SpriteStepRow => [clampMs(ms)]), directions };
}

/** The frames of these ids as they are read on their page, line by line. */
export function framesInLines(sheet: SpriteSheet, ids: ReadonlySet<string>): string[][] {
  const chosen = sheet.frames.filter((f) => ids.has(f[0])).map((f) => spriteFrame(f));
  const pages = [...new Set(chosen.map((f) => f.page))].sort((a, b) => a - b);
  return pages.flatMap((p) => inLines(chosen.filter((f) => f.page === p)).map((line) => line.map((f) => f.id)));
}

export const setAnimation = (a: SpriteAnimation): SpriteSheetEdit => ({ animations: [a] });

/** An animation under another name (null: the name is taken). */
export function renameAnimation(sheet: SpriteSheet, from: string, to: string): SpriteSheetEdit | null {
  const a = sheet.animations.find((x) => x.name === from);
  if (a === undefined || to === from || animationNames(sheet).includes(to)) return null;
  return { removeAnimations: [from], animations: [{ ...a, name: to }] };
}

/** The side whose list has the frames an animation shows for `d`: a mirror image shows those of the one it mirrors. */
export function listSide(a: SpriteAnimation, d: SpriteDirection): SpriteDirection {
  const own = a.directions[d];
  if (Array.isArray(own)) return d;
  return own !== undefined ? own.mirror : directionsOf(a).find((x) => Array.isArray(a.directions[x]))!;
}

/**
 * Frames put into an animation before the step at `at`, one new step each: in
 * the side `d`, and in the others the picture that stood there, until they get
 * their own. The new steps last as long as the one before them.
 */
export function insertSteps(a: SpriteAnimation, d: SpriteDirection, at: number, frames: readonly string[]): SpriteAnimation {
  const ms = a.steps[Math.max(0, at - 1)]?.[0] ?? NEW_STEP_MS;
  const into = <T>(list: readonly T[], added: readonly T[]): T[] => [...list.slice(0, at), ...added, ...list.slice(at)];
  const side = listSide(a, d);
  const directions = Object.fromEntries(
    Object.entries(a.directions).map(([k, list]) => [k, !Array.isArray(list) ? list : into(list, k === side ? frames : frames.map(() => list[Math.min(at, list.length - 1)]!))]),
  );
  return { ...a, steps: into(a.steps, frames.map((): SpriteStepRow => [ms])), directions };
}

/** Frames shown by the steps from `at` on, one each, in the side `d`; what goes past the last step makes new ones. */
export function replaceFrames(a: SpriteAnimation, d: SpriteDirection, at: number, frames: readonly string[]): SpriteAnimation {
  const longer = at + frames.length > a.steps.length ? insertSteps(a, d, a.steps.length, frames.slice(a.steps.length - at)) : a;
  const side = listSide(longer, d);
  const list = [...(longer.directions[side] as string[])];
  frames.forEach((f, i) => (list[at + i] = f));
  return { ...longer, directions: { ...longer.directions, [side]: list } };
}

/** An animation without the steps at these places (null: none is left). */
export function removeSteps(a: SpriteAnimation, places: ReadonlySet<number>): SpriteAnimation | null {
  return withSteps(a, a.steps.flatMap((_, i) => (places.has(i) ? [] : [i])));
}

/** Steps moved to stand before the one at `to`, in their order. */
export function moveSteps(a: SpriteAnimation, places: ReadonlySet<number>, to: number): SpriteAnimation {
  const all = a.steps.map((_, i) => i);
  const rest = (i: number): boolean => !places.has(i);
  return withSteps(a, [...all.slice(0, to).filter(rest), ...all.filter((i) => places.has(i)), ...all.slice(to).filter(rest)])!;
}

/** Another time for the steps at these places (none named: for every step). */
export function setStepMs(a: SpriteAnimation, places: ReadonlySet<number>, ms: number): SpriteAnimation {
  return { ...a, steps: a.steps.map((s, i) => (places.size === 0 || places.has(i) ? [clampMs(ms), ...(s.slice(1) as string[])] : s)) };
}

/** What a step sends as it starts. */
export function setStepEvents(a: SpriteAnimation, at: number, events: readonly string[]): SpriteAnimation {
  return { ...a, steps: a.steps.map((s, i) => (i === at ? [s[0], ...events] : s)) };
}
