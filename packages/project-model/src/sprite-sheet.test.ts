import { describe, expect, it } from 'vitest';

import type { ModelErrorV2 } from './errors';
import { canonicalSpriteSheet, SPRITE_SHEET_FORMAT, spriteDirectionFrames, spriteFrame, spriteSheetTextures, validateSpriteSheet, validateSpriteSheets, type SpriteSheet } from './sprite-sheet';
import { closeSpriteFrames, spriteSheetProblems } from './sprite-sheet-check';
import { applySpriteSheetPatch, spriteGridFrames, spriteSheetDiff } from './sprite-sheet-edit';
import type { AssetRecordV3 } from './types-v3';

/** A packed sheet: two pages, trimmed frames with room between them, a frame with its own pivot, four directions with one mirrored. */
function hero(): SpriteSheet {
  return {
    spriteSheetFormat: SPRITE_SHEET_FORMAT,
    sheetId: 'hero',
    name: 'Hero',
    pixelsPerMetre: 32,
    pivot: [0, 2],
    pages: [
      { color: 'hero-a', size: [256, 128], normal: 'hero-a-n' },
      { color: 'hero-b', size: [64, 64] },
    ],
    frames: [
      ['front-0', 0, 4, 4, 20, 44, 6, 3, 32, 48],
      ['front-1', 0, 28, 4, 22, 43, 5, 4, 32, 48],
      ['right-0', 0, 54, 4, 18, 44, 7, 3, 32, 48],
      ['right-1', 0, 76, 4, 24, 42, 4, 5, 32, 48, 1.5, 2],
      ['back-0', 1, 0, 0, 32, 48],
      ['back-1', 1, 32, 0, 32, 48],
    ],
    animations: [
      {
        name: 'walk',
        loop: true,
        steps: [[120], [90, 'step', 'dust']],
        directions: { front: ['front-0', 'front-1'], right: ['right-0', 'right-1'], back: ['back-0', 'back-1'], left: { mirror: 'right' } },
      },
      { name: 'idle', loop: true, pingPong: true, steps: [[400], [200]], directions: { front: ['front-0', 'front-1'] } },
    ],
  };
}

const problems = (v: unknown): ModelErrorV2[] => {
  const errors: ModelErrorV2[] = [];
  validateSpriteSheet(v, '', errors);
  return errors;
};
/** A sheet with one thing changed. */
const bad = (change: (s: SpriteSheet) => void): string => {
  const s = hero();
  change(s);
  return problems(s).map((e) => `${e.code} ${e.path}: ${e.message}`).join('\n');
};

describe('the sprite sheet record', () => {
  it('a trimmed sheet of two pages and four directions comes back as it was', () => {
    expect(problems(hero())).toEqual([]);
    const stored = canonicalSpriteSheet(hero());
    // Through a file and read again: the same bytes, and nothing of the sheet lost.
    const again = canonicalSpriteSheet(JSON.parse(JSON.stringify(stored)) as SpriteSheet);
    expect(JSON.stringify(again)).toBe(JSON.stringify(stored));
    expect(problems(stored)).toEqual([]);
    const byId = (s: SpriteSheet) => new Map(s.frames.map((f) => [f[0], spriteFrame(f, s.pivot)]));
    expect(byId(stored)).toEqual(byId(hero()));
    expect(stored.animations.find((a) => a.name === 'walk')).toEqual(hero().animations[0]);
    expect(stored.pages).toEqual(hero().pages);
  });

  it('the order of edits does not show in the file, and what says nothing is left out', () => {
    const s = hero();
    const other: SpriteSheet = { ...s, frames: [...s.frames].reverse(), animations: [...s.animations].reverse() };
    // An untrimmed frame written with its trim, a loop said to be off, a pivot at the default place.
    other.frames = other.frames.map((f) => (f[0] === 'back-0' ? ['back-0', 1, 0, 0, 32, 48, 0, 0, 32, 48] : f));
    expect(JSON.stringify(canonicalSpriteSheet(other))).toBe(JSON.stringify(canonicalSpriteSheet(s)));
    const plain = canonicalSpriteSheet({ ...s, pivot: [0, 0], animations: [{ ...s.animations[1]!, loop: false as never }] });
    expect(plain).not.toHaveProperty('pivot');
    expect(plain.animations[0]).not.toHaveProperty('loop');
  });

  it('reads a frame: its own pivot, else the sheet\'s, else the middle of its bottom edge', () => {
    const s = hero();
    expect(spriteFrame(s.frames[3]!, s.pivot)).toMatchObject({ trimX: 4, trimY: 5, fullW: 32, fullH: 48, pivotX: 1.5, pivotY: 2 });
    expect(spriteFrame(s.frames[4]!, s.pivot)).toEqual({ id: 'back-0', page: 1, x: 0, y: 0, w: 32, h: 48, trimX: 0, trimY: 0, fullW: 32, fullH: 48, pivotX: 0, pivotY: 2 });
    expect(spriteFrame(s.frames[4]!)).toMatchObject({ pivotX: 0, pivotY: 0 });
  });

  it('a mirrored direction shows the frames of the other, flipped', () => {
    const walk = hero().animations[0]!;
    expect(spriteDirectionFrames(walk, 'right')).toEqual({ frames: ['right-0', 'right-1'], mirrored: false });
    expect(spriteDirectionFrames(walk, 'left')).toEqual({ frames: ['right-0', 'right-1'], mirrored: true });
    expect(spriteDirectionFrames(walk, 'front-left')).toBeNull();
  });

  it('names its textures once each', () => {
    expect(spriteSheetTextures({ ...hero(), palette: 'hero-colours' })).toEqual(['hero-a', 'hero-a-n', 'hero-b', 'hero-colours']);
  });

  it('refuses what cannot be drawn, by the name of the frame or animation', () => {
    expect(bad((s) => (s.frames[1] = ['front-1', 0, 240, 4, 22, 43]))).toBe('field_value /frames/1: frame "front-1" reaches past page 0: 240, 4 with 22 × 43 pixels, the page is 256 × 128');
    expect(bad((s) => (s.frames[4] = ['back-0', 2, 0, 0, 32, 48]))).toBe('reference_missing /frames/4/1: frame "back-0" is on page 2; the sheet has pages 0-1');
    expect(bad((s) => (s.frames[0] = ['front-0', 0, 4, 4, 20, 44, 13, 3, 32, 48]))).toContain('frame "front-0" does not fit its untrimmed frame: 20 × 44 pixels at 13, 3 of 32 × 48');
    expect(bad((s) => (s.frames[0] = ['front-0', 0, 4.5, 4, 20, 44]))).toContain('frame "front-0" has the rectangle 4.5, 4, 20, 44; x, y, w and h are whole pixels');
    expect(bad((s) => (s.frames[0] = ['front-0', 0, 4, 4, 20, 44, 6] as never))).toContain('frame "front-0" has 7 values');
    expect(bad((s) => (s.frames[1] = ['front-0', 0, 28, 4, 22, 43]))).toContain('id_duplicate /frames/1/0: the frame "front-0" is there twice');
    expect(bad((s) => (s.animations[1]!.name = 'walk'))).toContain('id_duplicate /animations/1/name: the animation "walk" is there twice');
    expect(bad((s) => void s.frames.splice(3, 1))).toBe('reference_missing /animations/0/directions/right/1: step 1 of "walk" in its direction right names frame "right-1", which the sheet does not have');
    expect(bad((s) => (s.animations[0]!.directions.back = ['back-0']))).toContain('"walk" has 2 steps and 1 frame in its direction back: one frame a step');
    expect(bad((s) => delete s.animations[0]!.directions.back)).toContain('field_value /animations/0/directions: the directions of "walk" are one of the sets: front; or right, left; or front, right, back, left; or ');
    expect(bad((s) => (s.animations[0]!.directions.right = { mirror: 'left' }))).toContain('the direction left of "walk" mirrors right, which has no frames of its own');
    expect(bad((s) => (s.animations[0]!.steps[0] = [0]))).toContain('step 0 of "walk" lasts whole milliseconds, 1-600000');
    expect(bad((s) => (s.animations[0]!.steps[0] = [16.7]))).toContain('step 0 of "walk" lasts whole milliseconds');
    expect(bad((s) => (s.animations[0]!.steps[1] = [90, 'foot step']))).toContain('step 1 of "walk" names an event');
    expect(bad((s) => (s.animations[1]!.steps = []))).toContain('"idle" needs at least one step');
    expect(bad((s) => (s.pixelsPerMetre = 0))).toContain('pixelsPerMetre is 0.01-4096');
    expect(bad((s) => (s.pages[0]!.size = [8192, 128]))).toContain('size is the page\'s [width, height] in pixels, each 1-4096');
    expect(bad((s) => ((s as unknown as Record<string, unknown>)['cells'] = 4))).toContain('unknown sprite sheet field "cells"');
  });

  it('refuses a newer format whole, and a list with the same sheet twice', () => {
    expect(problems({ ...hero(), spriteSheetFormat: 2, somethingNew: true }).map((e) => e.code)).toEqual(['sprite_sheet_format_unsupported']);
    const errors: ModelErrorV2[] = [];
    validateSpriteSheets([hero(), hero()], '/spriteSheets', errors);
    expect(errors.map((e) => `${e.code} ${e.path}`)).toEqual(['id_duplicate /spriteSheets/1/sheetId']);
  });

  it('an empty sheet is one still to be filled', () => {
    expect(problems({ spriteSheetFormat: 1, sheetId: 'new', name: 'New', pixelsPerMetre: 16, pages: [], frames: [], animations: [] })).toEqual([]);
  });
});

describe('edits of a sheet', () => {
  it('a patch holds what changed, and its inverse brings the sheet back', () => {
    const before = canonicalSpriteSheet(hero());
    const after = structuredClone(before);
    after.animations.find((a) => a.name === 'walk')!.steps[0] = [150];
    after.frames = after.frames.filter((f) => f[0] !== 'back-1');
    after.frames.push(['back-2', 1, 32, 0, 30, 48]);
    after.animations.find((a) => a.name === 'walk')!.directions.back = ['back-0', 'back-2'];
    delete after.pivot;
    after.palette = 'colours';
    const next = canonicalSpriteSheet(after);
    const patch = spriteSheetDiff(before, next);
    expect(patch).toEqual({ pivot: null, palette: 'colours', removeFrames: ['back-1'], frames: [['back-2', 1, 32, 0, 30, 48]], animations: [next.animations.find((a) => a.name === 'walk')] });
    expect(canonicalSpriteSheet(applySpriteSheetPatch(before, patch))).toEqual(next);
    expect(canonicalSpriteSheet(applySpriteSheetPatch(next, spriteSheetDiff(next, before)))).toEqual(before);
    expect(spriteSheetDiff(before, before)).toEqual({});
  });

  it('one step\'s time in a sheet of two thousand frames is a patch of a few bytes', () => {
    const errors: ModelErrorV2[] = [];
    const pages: SpriteSheet['pages'] = [{ color: 'big', size: [4096, 4096] }];
    const frames = spriteGridFrames({ cell: [64, 64], count: [50, 40] }, pages, '', errors);
    expect(errors).toEqual([]);
    expect(frames).toHaveLength(2000);
    const sheet = canonicalSpriteSheet({ ...hero(), pages, frames, animations: [{ name: 'idle', steps: [[100]], directions: { front: ['p0-0-0'] } }] });
    expect(problems(sheet)).toEqual([]);
    const next = canonicalSpriteSheet({ ...sheet, animations: [{ name: 'idle', steps: [[120]], directions: { front: ['p0-0-0'] } }] });
    expect(JSON.stringify(spriteSheetDiff(sheet, next)).length).toBeLessThan(120);
  });

  it('cuts a page by a grid with a margin and room between the cells', () => {
    const errors: ModelErrorV2[] = [];
    const pages: SpriteSheet['pages'] = [{ color: 'a', size: [64, 64] }, { color: 'b', size: [70, 38] }];
    expect(spriteGridFrames({ page: 1, cell: [16, 16], margin: [2, 1], spacing: [1, 4], name: 'walk' }, pages, '/grid', errors)).toEqual([
      ['walk-0-0', 1, 2, 1, 16, 16],
      ['walk-0-1', 1, 19, 1, 16, 16],
      ['walk-0-2', 1, 36, 1, 16, 16],
      ['walk-0-3', 1, 53, 1, 16, 16],
      ['walk-1-0', 1, 2, 21, 16, 16],
      ['walk-1-1', 1, 19, 21, 16, 16],
      ['walk-1-2', 1, 36, 21, 16, 16],
      ['walk-1-3', 1, 53, 21, 16, 16],
    ]);
    expect(errors).toEqual([]);
    expect(spriteGridFrames({ cell: [16, 16], count: [5, 4] }, pages, '/grid', errors)).toEqual([]);
    expect(errors.map((e) => `${e.path}: ${e.message}`)).toEqual(['/grid: page 0 is 64 × 64 pixels and holds 4 × 4 cells of 16 × 16, not 5 × 4']);
    errors.length = 0;
    for (const grid of [{ cell: [0, 16] }, { page: 2, cell: [16, 16] }, { cell: [80, 80] }, { cell: [16, 16], gap: 1 }, { cell: [16, 16], margin: [-1, 0] }]) spriteGridFrames(grid, pages, '/grid', errors);
    expect(errors.map((e) => `${e.code} ${e.path}`)).toEqual(['field_value /grid/cell', 'reference_missing /grid/page', 'field_value /grid', 'field_unexpected /grid/gap', 'field_value /grid/margin']);
  });
});

describe('sheets against the project\'s textures', () => {
  const texture = (assetId: string, width: number, height: number, format = 'png', more: Record<string, unknown> = {}): AssetRecordV3 =>
    ({ assetId, kind: 'texture', displayName: assetId, currentVersion: 1, versions: [{ version: 1, metrics: { format, width, height, decodedBytes: width * height * 4, ...more } }] }) as unknown as AssetRecordV3;
  const all = [texture('hero-a', 256, 128), texture('hero-a-n', 256, 128), texture('hero-b', 64, 64)];
  const lines = (assets: AssetRecordV3[], sheet = hero()): string[] => spriteSheetProblems({ spriteSheets: [sheet], assets }).map((r) => `${r.code} ${r.line}`);

  it('says nothing of a sheet whose images fit it, at any size of the same shape', () => {
    expect(lines(all)).toEqual([]);
    expect(lines([texture('hero-a', 512, 256), texture('hero-a-n', 512, 256), all[2]!])).toEqual([]);
  });

  it('names a missing image, one of another shape, and a map of another size', () => {
    expect(lines([all[0]!, all[1]!])).toEqual(['sprite_texture_missing Sprite sheet "Hero" (hero): the image of page 1, "hero-b" is not an image of the project: import it again or name another']);
    expect(lines([texture('hero-a', 256, 256), all[1]!, all[2]!])).toEqual([
      'sprite_page_changed Sprite sheet "Hero" (hero): page 0 was cut at 256 × 128 pixels and its image "hero-a" is now 256 × 256: its frames show other parts of it. Cut the page again',
      'sprite_map_size Sprite sheet "Hero" (hero): the normal map of page 0 is 256 × 128 pixels, its image 256 × 256: make them the same size',
    ]);
    expect(lines(all, { ...hero(), palette: 'colours' })[0]).toContain('the palette "colours" is not an image of the project');
    // A texture array is many images: a page is one.
    expect(lines([all[0]!, all[1]!, texture('hero-b', 64, 64, 'ktx2', { codec: 'uastc', levels: 7, layers: 4 })])[0]).toContain('sprite_texture_missing');
  });

  it('asks for room between frames only where compression mixes them', () => {
    // Page 1's two frames touch: harmless uncompressed, mixed in a compressed image's blocks.
    expect(lines(all)).toEqual([]);
    expect(lines([all[0]!, all[1]!, texture('hero-b', 64, 64, 'ktx2', { codec: 'etc1s', levels: 7 })])).toEqual([
      'sprite_frames_close Sprite sheet "Hero" (hero): the image "hero-b" is compressed and frames "back-0" and "back-1" are 0 pixels apart: each shows at the other\'s edge. Leave 4, or import it uncompressed',
    ]);
    // Page 0's stand 4 apart.
    expect(lines([texture('hero-a', 256, 128, 'ktx2', { codec: 'etc1s', levels: 7 }), all[1]!, all[2]!])).toEqual([]);
  });

  it('counts frames that are too near, and none that share their pixels', () => {
    expect(closeSpriteFrames([['a', 0, 0, 0, 16, 16], ['b', 0, 18, 0, 16, 16], ['c', 0, 0, 19, 16, 16], ['d', 0, 40, 40, 8, 8], ['e', 1, 0, 0, 16, 16]], 0, 4)).toEqual({ pairs: 3, first: ['a', 'b', 2], ids: new Set(['a', 'b', 'c']) });
    expect(closeSpriteFrames([['a', 0, 0, 0, 16, 16], ['same', 0, 0, 0, 16, 16], ['part', 0, 8, 8, 16, 16]], 0, 4)).toEqual({ pairs: 0, first: null, ids: new Set() });
  });
});
