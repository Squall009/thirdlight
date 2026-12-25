import { SPRITE_DIRECTIONS, type SpriteSheet } from '@thirdlight/project-model';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { angleInPicture, firstPicture, groundRight, nearestSide, SheetPictures } from './sprite-pictures';

const side = (name: (typeof SPRITE_DIRECTIONS)[number]): number => SPRITE_DIRECTIONS.indexOf(name);
const deg = (d: number): number => (d * Math.PI) / 180;

/** Two pages of 64 × 32 and 128 × 128 pixels, 32 pixels a metre; the walk is trimmed and stands on a pivot of its own. */
const SHEET: SpriteSheet = {
  spriteSheetFormat: 1,
  sheetId: 'hero',
  name: 'hero',
  pixelsPerMetre: 32,
  pages: [{ color: 'a', size: [64, 32] }, { color: 'b', size: [128, 128] }],
  frames: [
    ['stand', 0, 0, 0, 32, 32],
    ['stand-side', 0, 32, 0, 32, 32],
    ['walk-1', 1, 64, 32, 16, 48, 8, 10, 32, 64, 4, 2],
    ['walk-2', 1, 0, 0, 32, 64],
  ],
  animations: [
    { name: 'idle', steps: [[100]], directions: { front: ['stand'], right: ['stand-side'], back: ['stand'], left: { mirror: 'right' } } },
    { name: 'walk', steps: [[100], [100]], directions: { right: ['walk-1', 'walk-2'], left: { mirror: 'right' } } },
  ],
};

describe('the side of a figure a view sees', () => {
  it('is the nearest one the animation has, by where the figure faces in the picture', () => {
    const all = SPRITE_DIRECTIONS.map((_, i) => i);
    expect(all.map((i) => nearestSide(deg(45 * i + 20), all))).toEqual(all);
    expect(all.map((i) => nearestSide(deg(45 * i - 20 - 360), all))).toEqual(all);
    const four = [0, 2, 4, 6];
    expect([0, 44, 46, 90, 134, 136, 180, -90, -46, -44].map((a) => nearestSide(deg(a), four))).toEqual([0, 0, 2, 2, 2, 4, 4, 6, 6, 0]);
    // Two sides: every way to the picture's right shows the right one, and the borders are its near and far way.
    expect([1, 90, 179, -1, -90, -179].map((a) => nearestSide(deg(a), [2, 6]))).toEqual([2, 2, 2, 6, 6, 6]);
    expect(nearestSide(deg(123), [0])).toBe(0);
    // Half way between two of four, the side view.
    expect([45, 135, 225, 315].map((a) => nearestSide(deg(a), four))).toEqual([2, 2, 6, 6]);
  });

  it('stays a little past its border, so nothing that trembles there flickers', () => {
    const all = SPRITE_DIRECTIONS.map((_, i) => i);
    // Eight sides: the border lies at 22.5 degrees, and the last side stays to 26.25.
    expect(nearestSide(deg(24), all)).toBe(1);
    expect(nearestSide(deg(24), all, 0)).toBe(0);
    expect(nearestSide(deg(21), all, 1)).toBe(1);
    expect(nearestSide(deg(27), all, 0)).toBe(1);
    // A side the animation no longer has is not kept.
    expect(nearestSide(deg(24), [0, 2, 4, 6], 1)).toBe(0);
    let shown = nearestSide(deg(10), all);
    const seen = new Set<number>();
    for (let i = 0; i < 50; i += 1) seen.add((shown = nearestSide(deg(22.5 + (i % 2 === 0 ? 2 : -2)), all, shown)));
    expect(seen.size).toBe(1);
  });

  it("comes from the view's right on the ground, whatever the view's height and also when it is rolled", () => {
    const at = (position: [number, number, number], target: [number, number, number], roll = 0): THREE.Matrix4 => {
      const c = new THREE.PerspectiveCamera();
      c.position.set(...position);
      c.lookAt(...target);
      c.rotateZ(roll);
      c.updateMatrixWorld();
      return c.matrixWorld;
    };
    const angle = (m: THREE.Matrix4, x: number, z: number): number => (angleInPicture(x, z, groundRight(m.elements, [0, 0])) * 180) / Math.PI;
    // In front of a figure that faces the camera; from its left hand (the picture's right) and from behind.
    expect(angle(at([0, 1, 5], [0, 1, 0]), 0, 1)).toBeCloseTo(0);
    expect(angle(at([0, 1, 5], [0, 1, 0]), 1, 0)).toBeCloseTo(90);
    expect(angle(at([-5, 1, 0], [0, 1, 0]), 0, 1)).toBeCloseTo(90);
    expect(Math.abs(angle(at([0, 1, -5], [0, 1, 0]), 0, 1))).toBeCloseTo(180);
    // From above, straight down, and rolled a quarter turn.
    expect(angle(at([0, 9, 5], [0, 1, 0]), 0, 1)).toBeCloseTo(0);
    expect(angle(at([0, 9, 1e-6], [0, 1, 0]), 0, 1)).toBeCloseTo(0);
    expect(angle(at([0, 1, 5], [0, 1, 0], Math.PI / 2), 0, 1)).toBeCloseTo(0);
    expect(angle(at([0, 1, 5], [0, 1, 0], -Math.PI / 2), 1, 0)).toBeCloseTo(90);
  });
});

describe("a sheet's pictures", () => {
  const s = new SheetPictures(SHEET);

  it('stand round the pivot in metres, on their page as shares of it', () => {
    const [stand, , walk] = s.frames;
    expect(stand).toEqual({ page: 0, on: [0, 0, 0.5, 1], at: [-0.5, 0, 1, 1] });
    // 16 × 48 pixels of a frame of 32 × 64, 8 from its left and 10 from its top; the pivot 4 to the right and 2 up.
    expect(walk).toEqual({ page: 1, on: [0.5, 0.25, 0.125, 0.375], at: [(8 - 16 - 4) / 32, (64 - 10 - 48 - 2) / 32, 0.5, 1.5] });
  });

  it('bound every frame at any turn', () => {
    expect(s.bounds).toEqual({ reach: Math.hypot(0.5, 2), side: 0.5, bottom: 0, top: 2 });
    const low = new SheetPictures({ ...SHEET, pivot: [0, 8] });
    expect(low.bounds.bottom).toBe(-0.25);
    expect(new SheetPictures({ ...SHEET, frames: [], animations: [] }).bounds).toEqual({ reach: 0, side: 0, bottom: 0, top: 0 });
  });

  it("show the step's frame from the side, mirrored where the sheet says so", () => {
    const walk = { sheet: 'hero', animation: 'walk', step: 1, frame: null, direction: 'object' } as const;
    expect(s.show(walk, side('right'))).toEqual({ frame: s.frames[3], mirrored: false });
    expect(s.show({ ...walk, step: 0 }, side('left'))).toEqual({ frame: s.frames[2], mirrored: true });
    expect(s.side(walk, deg(-70), -1)).toBe(side('left'));
    // One side to every view, whichever way the figure faces; one it lacks shows the nearest it has.
    expect(s.side({ ...walk, direction: 'left' }, deg(90), side('right'))).toBe(side('left'));
    expect(s.side({ ...walk, direction: 'back-left' }, 0, -1)).toBe(side('left'));
    expect(s.side({ ...walk, animation: 'idle', direction: 'back-left' }, 0, -1)).toBe(side('left'));
    expect(s.side({ ...walk, direction: 1.5 }, deg(90), side('left'))).toBe(side('right'));
  });

  it('show the first picture for what the sheet lacks', () => {
    const lost = { sheet: 'hero', animation: 'swim', step: 5, frame: null, direction: 'object' } as const;
    expect([s.has(lost), s.show(lost, side('right'))]).toEqual([false, { frame: s.frames[1], mirrored: false }]);
    expect(s.has({ animation: 'walk', frame: null })).toBe(true);
    const held = { ...lost, animation: null, step: 0 };
    expect(s.show({ ...held, frame: 'walk-2' }, 0)).toEqual({ frame: s.frames[3], mirrored: false });
    expect([s.has({ animation: null, frame: 'gone' }), s.show({ ...held, frame: 'gone' }, 0)]).toEqual([false, { frame: s.frames[0], mirrored: false }]);
    const props = new SheetPictures({ ...SHEET, animations: [] });
    expect(props.show(held, 0)).toEqual({ frame: props.frames[0], mirrored: false });
    expect(props.side(held, deg(90), -1)).toBe(0);
    expect(new SheetPictures({ ...SHEET, frames: [], animations: [] }).show(held, 0)).toBeNull();
  });

  it('start as the component says where no simulation runs', () => {
    expect(firstPicture({ sheet: 'hero' }, SHEET.animations)).toEqual({ sheet: 'hero', animation: 'idle', step: 0, frame: null, direction: 'object' });
    expect(firstPicture({ sheet: 'hero', animation: 'walk', direction: 'movement' }, SHEET.animations)).toMatchObject({ animation: 'walk', direction: 'object' });
    expect(firstPicture({ sheet: 'hero', animation: 'gone', direction: 'back' }, SHEET.animations)).toMatchObject({ animation: 'idle', direction: 'back' });
    expect(firstPicture({ sheet: 'hero', frame: 'stand' }, SHEET.animations)).toMatchObject({ animation: null, frame: 'stand' });
  });
});
