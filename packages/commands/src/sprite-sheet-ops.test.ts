/**
 * Sprite sheets through the commands: a whole sheet set, replaced and
 * deleted; parts of one edited, with a change that holds only what differs;
 * a page cut by a grid the command expands; undo and redo of each; and what
 * is refused, by name and with nothing changed.
 */
import { describe, expect, it } from 'vitest';
import { canonicalSpriteSheet, type SceneV4, type SpriteSheet } from '@thirdlight/project-model';

import { applyMutation, createCommandState, spriteSheetsOf } from './index';
import type { CommandState, EditSpriteSheetChange, MutationSuccess } from './index';
import { m2EnvelopeV4 } from './test-fixtures';

const BEFORE = m2EnvelopeV4('contracts/commands/prefab-scenario.before.json');
type State = CommandState<SceneV4>;

let counter = 0;
function run(state: State, op: string, args: Record<string, unknown>): { state: State; result: Record<string, unknown> } {
  counter += 1;
  const out = applyMutation(state, { op, projectId: BEFORE.projectId, expectedRevision: state.scene.revision, requestId: `req-${(0x59000 + counter).toString(16).padStart(32, '0')}`, args });
  return { state: ((out as { state?: State }).state ?? state) as State, result: out.result as unknown as Record<string, unknown> };
}
function ok(state: State, op: string, args: Record<string, unknown>): { state: State; change: unknown } {
  const r = run(state, op, args);
  expect(r.result.ok, JSON.stringify(r.result)).toBe(true);
  return { state: r.state, change: (r.result as unknown as MutationSuccess).change };
}
const refused = (state: State, op: string, args: Record<string, unknown>): string => {
  const r = run(state, op, args);
  expect(r.result.ok, `${op} was accepted`).toBe(false);
  expect(r.state).toBe(state);
  const e = r.result['error'] as { code: string; path?: string; message: string };
  return `${e.code} ${e.path ?? ''}: ${e.message}`;
};

const CONTENT = BEFORE.content as unknown as { assets: Record<string, unknown>[] };
const VERSION = (CONTENT.assets.find((a) => a['kind'] === 'model')!['versions'] as Record<string, unknown>[])[0]!;
/** An imported PNG, as its asset record holds it. */
const image = (assetId: string, width: number, height: number): Record<string, unknown> => ({
  assetId,
  kind: 'texture',
  displayName: assetId,
  currentVersion: 1,
  versions: [{ ...VERSION, version: 1, importRecipe: { profile: 'image', recipeVersion: 1, toolchain: { 'asset-pipeline': '0.1.0' } }, metrics: { format: 'png', width, height, decodedBytes: width * height * 4 } }],
});
const fresh = (): State =>
  createCommandState(structuredClone(BEFORE.scene), structuredClone({ ...CONTENT, assets: [...CONTENT.assets, image('hero-image', 128, 96), image('hero-more', 64, 48)] }) as never) as State;

const HERO: SpriteSheet = {
  spriteSheetFormat: 1,
  sheetId: 'hero',
  name: 'Hero',
  pixelsPerMetre: 32,
  pages: [{ color: 'hero-image', size: [128, 96] }],
  frames: [['b', 0, 32, 0, 32, 48], ['a', 0, 0, 0, 32, 48]],
  animations: [{ name: 'walk', loop: true, steps: [[100], [100, 'step']], directions: { right: ['a', 'b'], left: { mirror: 'right' } } }],
};
const sheets = (s: State): SpriteSheet[] => spriteSheetsOf(s.content!);
const withHero = (): State => ok(fresh(), 'setSpriteSheet', { sheet: HERO }).state;
const undone = (s: State): State => ok(s, 'undo', {}).state;
const redone = (s: State): State => ok(s, 'redo', {}).state;

describe('a whole sheet', () => {
  it('is created in canonical form, replaced and deleted, each one undo step, and done again', () => {
    const start = fresh();
    const created = ok(start, 'setSpriteSheet', { sheet: HERO });
    const stored = canonicalSpriteSheet(HERO);
    expect(created.change).toEqual({ type: 'setSpriteSheet', sheetId: 'hero', previous: null, next: stored });
    expect(sheets(created.state)).toEqual([stored]);
    expect(undone(created.state).content).toEqual(start.content);
    expect(sheets(redone(undone(created.state)))).toEqual([stored]);

    const replaced = ok(created.state, 'setSpriteSheet', { sheet: { ...HERO, name: 'Heroine' } });
    expect(sheets(replaced.state)[0]!.name).toBe('Heroine');
    expect(sheets(undone(replaced.state))).toEqual([stored]);
    expect(refused(replaced.state, 'setSpriteSheet', { sheet: { ...HERO, name: 'Heroine' } })).toContain('no_change');

    const gone = ok(created.state, 'deleteSpriteSheet', { sheetId: 'hero' });
    expect(gone.state.content).not.toHaveProperty('spriteSheets');
    expect(sheets(undone(gone.state))).toEqual([stored]);
    expect(refused(gone.state, 'deleteSpriteSheet', { sheetId: 'hero' })).toBe('reference_missing /args/sheetId: no sprite sheet with this id');
  });

  it('takes a page\'s size from its image, and says when there is none to take', () => {
    const page = { color: 'hero-image' };
    expect(sheets(ok(fresh(), 'setSpriteSheet', { sheet: { ...HERO, pages: [page] } }).state)).toEqual([canonicalSpriteSheet(HERO)]);
    expect(refused(fresh(), 'setSpriteSheet', { sheet: { ...HERO, pages: [{ color: 'not-yet' }] } })).toContain('field_missing /args/sheet/pages/0/size');
    // With its size said, a sheet may be made before its image is.
    expect(sheets(ok(fresh(), 'setSpriteSheet', { sheet: { ...HERO, pages: [{ color: 'not-yet', size: [128, 96] }] } }).state)).toHaveLength(1);
  });

  it('refuses a wrong one by the name of what is wrong', () => {
    expect(refused(fresh(), 'setSpriteSheet', { sheet: { ...HERO, frames: [['a', 0, 0, 0, 32, 48]] } })).toBe(
      'reference_missing /args/sheet/animations/0/directions/right/1: step 1 of "walk" in its direction right names frame "b", which the sheet does not have',
    );
    expect(refused(fresh(), 'setSpriteSheet', { sheet: { ...HERO, spriteSheetFormat: 2 } })).toContain('sprite_sheet_format_unsupported');
    expect(refused(fresh(), 'setSpriteSheet', { sheet: 'hero' })).toContain('/args/sheet');
    expect(refused(fresh(), 'setSpriteSheet', {})).toContain('field_missing /args/sheet');
  });
});

describe('an edit of parts', () => {
  it('records what differs, and its undo is the patch back', () => {
    const start = withHero();
    const slower = { ...HERO.animations[0]!, steps: [[140], [100, 'step']] as [number, ...string[]][] };
    const edit = ok(start, 'editSpriteSheet', { sheetId: 'hero', pivot: [0, 3], animations: [slower, { name: 'idle', steps: [[500]], directions: { front: ['a'] } }] });
    expect(edit.change).toEqual({ type: 'editSpriteSheet', sheetId: 'hero', patch: { pivot: [0, 3], animations: [{ name: 'idle', steps: [[500]], directions: { front: ['a'] } }, slower] } });
    expect(sheets(edit.state)[0]!.animations.map((a) => a.name)).toEqual(['idle', 'walk']);
    const undo = ok(edit.state, 'undo', {});
    expect(undo.change).toEqual({ type: 'editSpriteSheet', sheetId: 'hero', patch: { pivot: null, removeAnimations: ['idle'], animations: [HERO.animations[0]] } });
    expect(sheets(undo.state)).toEqual(sheets(start));
    expect(sheets(redone(undo.state))).toEqual(sheets(edit.state));
  });

  it('cuts a page by a grid, and one command can add the page it cuts', () => {
    const cut = ok(withHero(), 'editSpriteSheet', { sheetId: 'hero', pages: [HERO.pages[0], { color: 'hero-more' }], grid: { page: 1, cell: [32, 24], name: 'jump' }, animations: [{ name: 'jump', steps: [[80], [80]], directions: { front: ['jump-0-0', 'jump-1-1'] } }] });
    const sheet = sheets(cut.state)[0]!;
    expect(sheet.pages[1]).toEqual({ color: 'hero-more', size: [64, 48] });
    expect(sheet.frames.filter((f) => f[1] === 1)).toEqual([['jump-0-0', 1, 0, 0, 32, 24], ['jump-0-1', 1, 32, 0, 32, 24], ['jump-1-0', 1, 0, 24, 32, 24], ['jump-1-1', 1, 32, 24, 32, 24]]);
    expect(sheets(undone(cut.state))).toEqual(sheets(withHero()));
    expect(refused(withHero(), 'editSpriteSheet', { sheetId: 'hero', grid: { cell: [48, 48], count: [3, 2] } })).toBe('field_value /args/grid: page 0 is 128 × 96 pixels and holds 2 × 2 cells of 48 × 48, not 3 × 2');
  });

  it('a page is cut anew under the names it had: frames go before frames come', () => {
    const again = ok(withHero(), 'editSpriteSheet', { sheetId: 'hero', removeFrames: ['a', 'b'], frames: [['a', 0, 0, 0, 40, 48], ['b', 0, 44, 0, 40, 48]] });
    expect(sheets(again.state)[0]!.frames).toEqual([['a', 0, 0, 0, 40, 48], ['b', 0, 44, 0, 40, 48]]);
    expect(sheets(undone(again.state))).toEqual(sheets(withHero()));
  });

  it('refuses, by name, what would leave the sheet wrong', () => {
    const s = withHero();
    expect(refused(s, 'editSpriteSheet', { sheetId: 'hero', removeFrames: ['b'] })).toContain('step 1 of "walk" in its direction right names frame "b", which the sheet does not have');
    expect(refused(s, 'editSpriteSheet', { sheetId: 'hero', removeFrames: ['a', 'c'] })).toBe('reference_missing /args/removeFrames/1: the sheet has no frame "c"');
    expect(refused(s, 'editSpriteSheet', { sheetId: 'hero', removeAnimations: ['run'] })).toBe('reference_missing /args/removeAnimations/0: the sheet has no animation "run"');
    expect(refused(s, 'editSpriteSheet', { sheetId: 'hero', frames: [['c', 0, 120, 0, 32, 48]] })).toContain('frame "c" reaches past page 0');
    expect(refused(s, 'editSpriteSheet', { sheetId: 'ghost', name: 'Ghost' })).toBe('reference_missing /args/sheetId: no sprite sheet with this id');
    expect(refused(s, 'editSpriteSheet', { sheetId: 'hero', name: 'Hero' })).toContain('no_change');
    // Shapes, before the sheet is asked.
    expect(refused(s, 'editSpriteSheet', { sheetId: 'hero' })).toContain('field_missing /args');
    expect(refused(s, 'editSpriteSheet', { sheetId: 'hero', frames: { a: 1 } })).toContain('field_type /args/frames');
    expect(refused(s, 'editSpriteSheet', { sheetId: 'hero', frames: [['c', 0, 0, 0, 8, 8], null] })).toContain('field_type /args/frames/1');
    expect(refused(s, 'editSpriteSheet', { sheetId: 'hero', animations: [{ steps: [] }] })).toContain('field_type /args/animations/0');
    expect(refused(s, 'editSpriteSheet', { sheetId: 'hero', tiles: 4 })).toContain('field_unexpected /args/tiles');
    expect(refused(s, 'editSpriteSheet', { sheetId: 'hero', pixelsPerMetre: 'many' })).toContain('/args/pixelsPerMetre');
  });
});
