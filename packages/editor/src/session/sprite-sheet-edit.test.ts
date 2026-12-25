import { describe, expect, it } from 'vitest';

import type { ModelErrorV2, SpriteAnimation, SpriteSheet } from '@thirdlight/project-model';
import { applySpriteSheetPatch, canonicalSpriteSheet, SPRITE_LIMITS, validateSpriteSheet, type SpriteSheetPatch } from '@thirdlight/project-model/sprite-sheet-edit';
import {
  addFrame, addPage, animationOf, animationOfLines, editPage, framesFrom, framesInLines, freeName, insertSteps, mirrorOf, moveSteps, newSpriteSheet, pivotFromPage, pivotOnPage, pixelsForHeight, placeFrame, recut, removeFrames, removePage,
  removeSteps, renameAnimation, renameFrame, replaceFrames, restingAnimation, setMirrored, setStepEvents, setStepMs, withDirections, withPivot, type SpriteSheetEdit,
} from './sprite-sheet-edit';

/** Two lines of three frames on the first page, one on the second; one animation of two sides, and one of one frame. */
const sheet = (): SpriteSheet => ({
  spriteSheetFormat: 1,
  sheetId: 'hero',
  name: 'Hero',
  pixelsPerMetre: 32,
  pages: [{ color: 'steps', size: [64, 64] }, { color: 'more', size: [32, 32] }],
  frames: [
    ['r0', 0, 0, 0, 16, 24], ['r1', 0, 16, 0, 16, 24], ['r2', 0, 32, 0, 16, 24],
    ['l0', 0, 0, 24, 16, 24], ['l1', 0, 16, 24, 16, 24], ['l2', 0, 32, 24, 16, 24],
    ['wave', 1, 0, 0, 16, 24],
  ],
  animations: [
    { name: 'walk', loop: true, steps: [[100], [120, 'step'], [100]], directions: { right: ['r0', 'r1', 'r2'], left: ['l0', 'l1', 'l2'] } },
    { name: 'wave', steps: [[200]], directions: { front: ['wave'] } },
  ],
});
const walk = (): SpriteAnimation => sheet().animations[0]!;

/** The sheet after an edit, as the command makes it: refused edits throw. */
function after(edit: SpriteSheetEdit | null, on = sheet()): SpriteSheet {
  const pages = edit!.pages?.map((p) => ({ size: [8, 8] as [number, number], ...p }));
  const next = applySpriteSheetPatch(on, { ...edit, ...(pages !== undefined ? { pages } : {}) } as SpriteSheetPatch);
  const errors: ModelErrorV2[] = [];
  validateSpriteSheet(next, '', errors);
  expect(errors).toEqual([]);
  return canonicalSpriteSheet(next);
}
const animation = (s: SpriteSheet, name: string): SpriteAnimation | undefined => s.animations.find((a) => a.name === name);
const only = (a: SpriteAnimation | string | null): SpriteSheet => after({ animations: [a as SpriteAnimation] });

describe('a new sheet', () => {
  it('is made from an image, and its figure is as high as it is said to be', () => {
    expect(newSpriteSheet('hero-2', 'Hero 2', 'steps')).toMatchObject({ sheetId: 'hero-2', name: 'Hero 2', pages: [{ color: 'steps' }], frames: [], animations: [] });
    expect(newSpriteSheet('empty', 'Empty', null).pages).toEqual([]);
    // The clear room round a frame that was cut to what is drawn counts too.
    const frames: SpriteSheet['frames'] = [['a', 0, 0, 0, 16, 24], ['b', 0, 16, 0, 10, 20, 3, 8, 16, 32]];
    expect([pixelsForHeight(frames, 2), pixelsForHeight(frames.slice(0, 1), 1.8), pixelsForHeight([], 1)]).toEqual([16, 13.33, 1]);
    expect(pixelsForHeight([['big', 0, 0, 0, 4000, 8000]], 0.001)).toBe(SPRITE_LIMITS.pixelsPerMetre.max);
  });

  it('is placed resting: by the name of an animation, else by one that goes round', () => {
    const s = (...names: [string, boolean?][]): SpriteSheet => ({ ...sheet(), animations: names.map(([name, loop]) => ({ name, steps: [[100]], directions: { front: ['r0'] }, ...(loop === true ? { loop } : {}) })) });
    expect(restingAnimation(s(['walk', true], ['Idle-down']))).toBe('Idle-down');
    expect(restingAnimation(s(['jump'], ['walk', true]))).toBe('walk');
    expect(restingAnimation(s(['jump'], ['fall']))).toBe('jump');
    expect(restingAnimation(s())).toBeNull();
  });
});

describe('frames', () => {
  it('that go take the steps that show them, in every side, and an animation with nothing left', () => {
    const s = after(removeFrames(sheet(), ['l1', 'wave']));
    expect(s.frames.map((f) => f[0]).sort()).toEqual(['l0', 'l2', 'r0', 'r1', 'r2']);
    expect(animation(s, 'walk')).toMatchObject({ steps: [[100], [100]], directions: { right: ['r0', 'r2'], left: ['l0', 'l2'] } });
    expect(animation(s, 'wave')).toBeUndefined();
  });

  it('keep their place in the animations under another name', () => {
    const s = after(renameFrame(sheet(), 'r1', 'stride'));
    expect(animation(s, 'walk')!.directions.right).toEqual(['r0', 'stride', 'r2']);
    expect(renameFrame(sheet(), 'r1', 'l1')).toBeNull();
  });

  it('drawn by hand get a free name', () => {
    const one = addFrame(sheet(), 1, { x: 0, y: 0, w: 4, h: 4 });
    expect(one.id).toBe('frame');
    expect(addFrame(after(one.edit), 1, { x: 4, y: 0, w: 4, h: 4 }).id).toBe('frame-2');
    expect(freeName('a', ['a', 'a-2'])).toBe('a-3');
  });

  it('cut anew keep the animations that show a name still there', () => {
    const rects = [{ x: 0, y: 0, w: 20, h: 24 }, { x: 24, y: 0, w: 20, h: 24 }, { x: 0, y: 30, w: 20, h: 24 }];
    const first = after(recut(sheet(), 0, framesFrom(rects, 0, 'p')));
    expect(first.frames.map((f) => f[0])).toEqual(['p-0-0', 'p-0-1', 'p-1-0', 'wave']);
    expect(first.animations.map((a) => a.name)).toEqual(['wave']);
    const shown = after({ animations: [animationOf('run', ['p-0-0', 'p-0-1'])] }, first);
    const again = after(recut(shown, 0, framesFrom(rects.map((r) => ({ ...r, w: 18 })), 0, 'p')), shown);
    expect(animation(again, 'run')!.directions.front).toEqual(['p-0-0', 'p-0-1']);
    expect(again.frames[0]).toEqual(['p-0-0', 0, 0, 0, 18, 24]);
  });

  it('stay on their page wherever they are put', () => {
    expect(placeFrame(['a', 0, 0, 0, 16, 24], { x: 60.4, y: -3, w: 16, h: 24 }, [64, 64])).toEqual(['a', 0, 48, 0, 16, 24]);
    // A trimmed one that is moved keeps what was trimmed off; one that is cut anew keeps the frame it was drawn in.
    const trimmed = ['a', 0, 10, 10, 8, 8, 4, 6, 20, 24, 1, 2] as const;
    expect(placeFrame([...trimmed], { x: 12, y: 10, w: 8, h: 8 }, [64, 64])).toEqual(['a', 0, 12, 10, 8, 8, 4, 6, 20, 24, 1, 2]);
    expect(placeFrame([...trimmed], { x: 8, y: 9, w: 10, h: 9 }, [64, 64])).toEqual(['a', 0, 8, 9, 10, 9, 2, 5, 20, 24, 1, 2]);
    // One with nothing trimmed off is its rectangle, with a pivot of its own or not.
    expect(placeFrame(['a', 0, 0, 0, 16, 24, 0, 0, 16, 24, 1, 2], { x: 0, y: 0, w: 12, h: 20 }, [64, 64])).toEqual(['a', 0, 0, 0, 12, 20, 0, 0, 12, 20, 1, 2]);
  });

  it('have a pivot of their own or the sheet\'s', () => {
    const own = withPivot(['a', 0, 0, 0, 16, 24], [2, 3]);
    expect(own).toEqual(['a', 0, 0, 0, 16, 24, 0, 0, 16, 24, 2, 3]);
    expect(withPivot(own, null)).toEqual(['a', 0, 0, 0, 16, 24]);
    expect(withPivot(['a', 0, 1, 1, 8, 8, 1, 1, 16, 24, 2, 3], null)).toEqual(['a', 0, 1, 1, 8, 8, 1, 1, 16, 24]);
  });

  it('have their pivot where the figure stands on the page, and back', () => {
    const row = ['a', 0, 10, 10, 8, 8, 4, 6, 20, 24] as [string, number, number, number, number, number, number, number, number, number];
    expect(pivotOnPage(row, [1, 2])).toEqual([10 - 4 + 10 + 1, 10 - 6 + 24 - 2]);
    expect(pivotFromPage(row, ...pivotOnPage(row, [1.5, -2]))).toEqual([1.5, -2]);
    expect(pivotFromPage(['a', 0, 0, 0, 15, 24], 7.4, 24)).toEqual([0, 0]);
  });
});

describe('pages', () => {
  it('that go take their frames, and the frames of later ones move up', () => {
    const s = after(removePage(sheet(), 0));
    expect(s.pages.map((p) => p.color)).toEqual(['more']);
    expect(s.frames).toEqual([['wave', 0, 0, 0, 16, 24]]);
    expect(s.animations.map((a) => a.name)).toEqual(['wave']);
  });

  it('take their size from their image until frames are cut from them', () => {
    expect(addPage(sheet(), 'third').pages![2]).toEqual({ color: 'third' });
    expect(editPage(sheet(), 0, { color: 'twice' }).pages![0]).toEqual({ color: 'twice', size: [64, 64] });
    expect(editPage({ ...sheet(), frames: [], animations: [] }, 0, { color: 'other' }).pages![0]).toEqual({ color: 'other' });
    expect(editPage({ ...sheet(), pages: [{ color: 'steps', size: [64, 64], normal: 'bumps' }] }, 0, { normal: null, packed: 'orm' }).pages![0]).toEqual({ color: 'steps', size: [64, 64], packed: 'orm' });
  });
});

describe('sides', () => {
  it('have a mirror image across from them, but for the front and the back', () => {
    expect((['front', 'front-right', 'right', 'back-right', 'back', 'back-left', 'left', 'front-left'] as const).map(mirrorOf)).toEqual([null, 'front-left', 'left', 'back-left', null, 'back-right', 'right', 'front-right']);
  });

  it('are added as mirror images or with the frames of the side next to them', () => {
    const one = animationOf('walk', ['r0', 'r1', 'r2']);
    expect(withDirections(one, ['right', 'left']).directions).toEqual({ right: ['r0', 'r1', 'r2'], left: { mirror: 'right' } });
    const four = withDirections(walk(), ['front', 'right', 'back', 'left']);
    expect(four.directions).toEqual({ front: ['r0', 'r1', 'r2'], right: ['r0', 'r1', 'r2'], back: ['r0', 'r1', 'r2'], left: ['l0', 'l1', 'l2'] });
    const eight = withDirections(withDirections(one, ['right', 'left']), ['front', 'front-right', 'right', 'back-right', 'back', 'back-left', 'left', 'front-left']);
    expect(eight.directions).toMatchObject({ 'front-right': ['r0', 'r1', 'r2'], 'front-left': { mirror: 'front-right' }, 'back-left': { mirror: 'back-right' }, left: { mirror: 'right' } });
    only(eight);
    // Only the left has frames of its own: the right is its mirror image.
    const left: SpriteAnimation = { ...walk(), directions: { right: { mirror: 'left' }, left: ['l0', 'l1', 'l2'] } };
    expect(withDirections(left, ['front', 'right', 'back', 'left']).directions).toEqual({ front: ['l0', 'l1', 'l2'], right: { mirror: 'left' }, back: ['l0', 'l1', 'l2'], left: ['l0', 'l1', 'l2'] });
    expect(withDirections(walk(), ['front']).directions).toEqual({ front: ['r0', 'r1', 'r2'] });
  });

  it('are mirror images only of a side with frames', () => {
    const m = setMirrored(walk(), 'left', true)!;
    expect(m.directions).toEqual({ right: ['r0', 'r1', 'r2'], left: { mirror: 'right' } });
    expect(setMirrored(m, 'right', true)).toBeNull();
    expect(setMirrored(m, 'left', false)!.directions.left).toEqual(['r0', 'r1', 'r2']);
  });
});

describe('animations made from chosen frames', () => {
  it('take the frames as they are read', () => {
    expect(framesInLines(sheet(), new Set(['l2', 'l0', 'r1', 'wave']))).toEqual([['r1'], ['l0', 'l2'], ['wave']]);
  });

  it('have a side for each line', () => {
    const lines = [['r0', 'r1', 'r2'], ['l0', 'l1', 'l2']];
    expect(animationOfLines('go', lines, ['right', 'left'])).toMatchObject({ steps: [[100], [100], [100]], directions: { right: lines[0], left: lines[1] } });
    const three = animationOfLines('go', [lines[0]!, lines[1]!, lines[0]!], ['front', 'right', 'back'], 80);
    expect(three).toMatchObject({ steps: [[80], [80], [80]], directions: { left: { mirror: 'right' } } });
    only(three);
    expect(animationOfLines('go', [['r0', 'r1'], ['l0']], ['right', 'left'])).toMatch(/2, 1/);
    expect(animationOfLines('go', lines, ['front', 'right'])).toMatch(/needs a line for the back/);
    expect(animationOfLines('go', lines, ['right', 'right'])).toMatch(/same side/);
  });

  it('keep their name to themselves', () => {
    expect(animation(after(renameAnimation(sheet(), 'walk', 'stroll')), 'stroll')!.steps).toHaveLength(3);
    expect(renameAnimation(sheet(), 'walk', 'wave')).toBeNull();
  });
});

describe('steps', () => {
  it('are put in for every side, which shows what stood there until it gets its own', () => {
    const a = insertSteps(walk(), 'right', 1, ['wave']);
    expect(a.steps).toEqual([[100], [100], [120, 'step'], [100]]);
    expect(a.directions).toEqual({ right: ['r0', 'wave', 'r1', 'r2'], left: ['l0', 'l1', 'l1', 'l2'] });
    // At the end, and in a side that is a mirror image: the frames go to the one it mirrors.
    const m = insertSteps(setMirrored(walk(), 'left', true)!, 'left', 3, ['l0', 'l1']);
    expect(m.directions).toEqual({ right: ['r0', 'r1', 'r2', 'l0', 'l1'], left: { mirror: 'right' } });
    only(m);
  });

  it('show other frames, and more of them where there are more', () => {
    const a = replaceFrames(walk(), 'left', 1, ['r0', 'r1', 'r2']);
    expect(a.directions).toEqual({ left: ['l0', 'r0', 'r1', 'r2'], right: ['r0', 'r1', 'r2', 'r2'] });
    expect(a.steps).toEqual([[100], [120, 'step'], [100], [100]]);
  });

  it('go, move and change in all sides at once', () => {
    expect(removeSteps(walk(), new Set([0, 1, 2]))).toBeNull();
    expect(removeSteps(walk(), new Set([1]))).toMatchObject({ steps: [[100], [100]], directions: { right: ['r0', 'r2'], left: ['l0', 'l2'] } });
    expect(moveSteps(walk(), new Set([1]), 0)).toMatchObject({ steps: [[120, 'step'], [100], [100]], directions: { right: ['r1', 'r0', 'r2'], left: ['l1', 'l0', 'l2'] } });
    expect(moveSteps(walk(), new Set([0, 1]), 3).directions.right).toEqual(['r2', 'r0', 'r1']);
    expect(setStepMs(walk(), new Set([1]), 40.4).steps).toEqual([[100], [40, 'step'], [100]]);
    expect(setStepMs(walk(), new Set(), 0).steps).toEqual([[1], [1, 'step'], [1]]);
    expect(setStepEvents(walk(), 0, ['swish', 'step']).steps[0]).toEqual([100, 'swish', 'step']);
  });
});
