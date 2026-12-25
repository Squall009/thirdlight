/**
 * Sprite sheets (`content.spriteSheets`).
 *
 * - `setSpriteSheet {sheet}` creates or replaces one whole sheet.
 * - `editSpriteSheet {sheetId, …}` changes parts of one: its settings and
 *   pages, frames by id, animations by name, and `grid`, a page cut into even
 *   cells here rather than by the caller, so hundreds of frames are one short
 *   command. The change records what differs before and after as a patch, and
 *   its undo is the patch back; a large sheet is not written into the history
 *   for one step's time.
 * - `deleteSpriteSheet {sheetId}` removes one no object shows. Its textures stay.
 *
 * A page given without its `size` gets its image's. Whether the images fit
 * the sheet is not checked here: Problems says so, and a sheet may be made
 * before its images are.
 */
import {
  applySpriteSheetPatch, canonicalSpriteSheet, SPRITE_PATCH_FIELDS, spriteGridFrames, spriteSheetDiff, validateSpriteSheet,
  type ModelErrorV2, type SpriteAnimation, type SpriteFrameRow, type SpriteGrid, type SpritePage, type SpriteSheet, type SpriteSheetPatch,
} from '@thirdlight/project-model';

import { contentOf, type OpInput } from './content-ops';
import { refusedByGate } from './delete-content-ops';
import { fieldMissing, fieldType, fieldUnexpected, fieldValue, isPlainObjectStrict, type CommandError } from './errors';
import { deepClone, gateResultState, type OpOutcome } from './ops';
import { withListRecord } from './record-lists';
import type { ContentDocument, ForwardChange, InverseSpec } from './types';

/** `editSpriteSheet`'s args: a patch, whose pages may leave their size out, and a grid to cut. */
export interface EditSpriteSheetArgs extends Omit<SpriteSheetPatch, 'pages'> {
  sheetId: string;
  pages?: (Omit<SpritePage, 'size'> & { size?: [number, number] })[];
  grid?: SpriteGrid;
}

type WithSheets = ContentDocument & { spriteSheets?: SpriteSheet[] };

export const spriteSheetsOf = (content: ContentDocument): SpriteSheet[] => (content as WithSheets).spriteSheets ?? [];

/** The content with one sheet set (or removed when null); the list stays canonical and is absent when empty. */
export function withSpriteSheet(content: ContentDocument, sheetId: string, sheet: SpriteSheet | null): ContentDocument {
  const c = { ...(content as WithSheets) };
  const list = withListRecord(c.spriteSheets, (s) => s.sheetId, sheetId, sheet === null ? null : canonicalSpriteSheet(sheet));
  if (list.length > 0) c.spriteSheets = list;
  else delete c.spriteSheets;
  return c as ContentDocument;
}

function modelError(e: ModelErrorV2, prefix: string): CommandError {
  return { code: e.code, cls: 'validation', path: `${prefix}${e.path ?? ''}`, message: e.message, ...(e.found !== undefined ? { found: e.found } : {}), ...(e.expected !== undefined ? { expected: e.expected } : {}) } as unknown as CommandError;
}

/** Pages as the record holds them: one given without a size takes its image's. */
function sizedPages(pages: unknown, content: ContentDocument): unknown {
  if (!Array.isArray(pages)) return pages;
  return pages.map((p: unknown) => {
    if (!isPlainObjectStrict(p) || p['size'] !== undefined) return p;
    const a = content.assets.find((x) => x.assetId === p['color'] && (x.kind as string) === 'texture');
    const m = a?.versions.find((v) => v.version === a.currentVersion)?.metrics as { width?: unknown; height?: unknown } | undefined;
    return typeof m?.width === 'number' && typeof m.height === 'number' ? { ...p, size: [m.width, m.height] } : p;
  });
}

function commit(input: OpInput, sheetId: string, sheet: SpriteSheet | null, change: ForwardChange, inverse: InverseSpec): OpOutcome {
  const catalog = contentOf(input.content);
  const gate = gateResultState({ scene: input.scene, content: catalog, manifest: input.manifest }, { ...input.scene, revision: input.scene.revision + 1 }, withSpriteSheet(catalog, sheetId, sheet));
  return gate.ok ? { ok: true, op: { scene: gate.scene, content: gate.content, change, inverse } } : gate;
}

/** `setSpriteSheet`: create or replace one sheet. */
export function applySetSpriteSheet(input: OpInput, args: { sheet: SpriteSheet }): OpOutcome {
  const catalog = contentOf(input.content);
  const given = { ...args.sheet, pages: sizedPages(args.sheet.pages, catalog) } as SpriteSheet;
  const errors: ModelErrorV2[] = [];
  validateSpriteSheet(given, '', errors);
  if (errors.length > 0) return { ok: false, error: modelError(errors[0]!, '/args/sheet') };
  const next = canonicalSpriteSheet(given);
  const { sheetId } = next;
  const previous = spriteSheetsOf(catalog).find((s) => s.sheetId === sheetId) ?? null;
  return commit(input, sheetId, next, { type: 'setSpriteSheet', sheetId, previous: deepClone(previous), next }, { kind: 'setSpriteSheet', sheetId, restore: deepClone(previous) });
}

const missingSheet = (sheetId: string): OpOutcome => ({ ok: false, error: { ...fieldValue('/args/sheetId', sheetId, 'an existing sheetId', 'no sprite sheet with this id'), code: 'reference_missing' } });

/** The first name to remove that the sheet does not have (null: it has them all). */
function missingNames(sheet: SpriteSheet, args: EditSpriteSheetArgs): CommandError | null {
  const check = (key: 'removeFrames' | 'removeAnimations', what: string, has: ReadonlySet<string>): CommandError | null => {
    const at = (args[key] ?? []).findIndex((n) => !has.has(n));
    return at < 0 ? null : { ...fieldValue(`/args/${key}/${at}`, args[key]![at], `a ${what} of the sheet`, `the sheet has no ${what} "${args[key]![at]}"`), code: 'reference_missing' };
  };
  return check('removeFrames', 'frame', new Set(sheet.frames.map((f) => f[0]))) ?? check('removeAnimations', 'animation', new Set(sheet.animations.map((a) => a.name)));
}

/** `editSpriteSheet`: change parts of one sheet. */
export function applyEditSpriteSheet(input: OpInput, args: EditSpriteSheetArgs): OpOutcome {
  const catalog = contentOf(input.content);
  const { sheetId, grid, ...rest } = args;
  const previous = spriteSheetsOf(catalog).find((s) => s.sheetId === sheetId);
  if (previous === undefined) return missingSheet(sheetId);
  const missing = missingNames(previous, args);
  if (missing !== null) return { ok: false, error: missing };
  const patch = { ...rest, ...(rest.pages !== undefined ? { pages: sizedPages(rest.pages, catalog) } : {}) } as SpriteSheetPatch;
  const errors: ModelErrorV2[] = [];
  // The grid cuts the pages as they are after the edit: one command can add an image and cut it.
  if (grid !== undefined) patch.frames = [...(patch.frames ?? []), ...spriteGridFrames(grid, patch.pages ?? previous.pages, '/grid', errors)];
  const edited = applySpriteSheetPatch(previous, patch);
  // The sheet as a whole: a frame taken out may still be shown, a frame put in may lie outside its page.
  if (errors.length === 0) validateSpriteSheet(edited, '', errors);
  if (errors.length > 0) return { ok: false, error: modelError(errors[0]!, '/args') };
  const next = canonicalSpriteSheet(edited);
  return commit(input, sheetId, next, { type: 'editSpriteSheet', sheetId, patch: spriteSheetDiff(previous, next) }, { kind: 'editSpriteSheet', sheetId, patch: spriteSheetDiff(next, previous) });
}

/** The sheets with one patch replayed on a sheet of the history (null: it is not there any more). */
export function replaySpriteSheetPatch(content: ContentDocument, sheetId: string, patch: SpriteSheetPatch): ContentDocument | null {
  const sheet = spriteSheetsOf(content).find((s) => s.sheetId === sheetId);
  return sheet === undefined ? null : withSpriteSheet(content, sheetId, applySpriteSheetPatch(sheet, patch));
}

/** `deleteSpriteSheet`: remove one sheet no object shows. */
export function applyDeleteSpriteSheet(input: OpInput, args: { sheetId: string }): OpOutcome {
  const { sheetId } = args;
  const previous = spriteSheetsOf(contentOf(input.content)).find((s) => s.sheetId === sheetId);
  if (previous === undefined) return missingSheet(sheetId);
  const out = commit(input, sheetId, null, { type: 'setSpriteSheet', sheetId, previous: deepClone(previous), next: null }, { kind: 'setSpriteSheet', sheetId, restore: deepClone(previous) });
  return out.ok ? out : { ok: false, error: refusedByGate('sprite sheet', sheetId, out.error) };
}

const EDIT_FIELDS: readonly string[] = ['sheetId', ...SPRITE_PATCH_FIELDS, 'grid'];
const FRAME_LIST = 'array of frame rows [id, page, x, y, w, h, …]';

/** `editSpriteSheet`'s args by their shapes; the values are the sheet's own check, after the edit. */
export function validateEditSpriteSheetArgs(args: Record<string, unknown>): { ok: true; validated: { op: 'editSpriteSheet'; args: EditSpriteSheetArgs } } | { ok: false; error: CommandError } {
  const refuse = (error: CommandError): { ok: false; error: CommandError } => ({ ok: false, error });
  for (const k of Object.keys(args)) if (!EDIT_FIELDS.includes(k)) return refuse(fieldUnexpected(`/args/${k}`, k, EDIT_FIELDS.join(', ')));
  if (args['sheetId'] === undefined) return refuse(fieldMissing('/args/sheetId', 'sheetId'));
  if (typeof args['sheetId'] !== 'string') return refuse(fieldType('/args/sheetId', args['sheetId'], 'string (sheetId)'));
  if (Object.keys(args).length === 1) return refuse(fieldMissing('/args', EDIT_FIELDS.slice(1).join(' | ')));
  const list = (key: string, expected: string, ok: (v: unknown) => boolean): CommandError | null => {
    const v = args[key];
    if (v === undefined) return null;
    if (!Array.isArray(v)) return fieldType(`/args/${key}`, v, expected);
    const at = v.findIndex((x) => !ok(x));
    return at < 0 ? null : fieldType(`/args/${key}/${at}`, v[at], expected);
  };
  const string = (v: unknown): boolean => typeof v === 'string';
  const error =
    list('pages', 'array of pages {color, size?, normal?, packed?, emissive?}', isPlainObjectStrict) ??
    list('frames', FRAME_LIST, (f) => Array.isArray(f) && typeof (f as SpriteFrameRow)[0] === 'string') ??
    list('removeFrames', 'array of frame ids', string) ??
    list('animations', 'array of animations {name, loop?, pingPong?, steps, directions}', (a) => isPlainObjectStrict(a) && typeof (a as unknown as SpriteAnimation).name === 'string') ??
    list('removeAnimations', 'array of animation names', string);
  return error !== null ? refuse(error) : { ok: true, validated: { op: 'editSpriteSheet', args: args as unknown as EditSpriteSheetArgs } };
}
