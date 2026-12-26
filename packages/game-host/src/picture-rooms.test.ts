/** The see-through subjects of a split screen's pictures, asked of the voxel worlds in one list and answered to each. */
import { SEE_THROUGH_FOCUS_STRIDE, type FocusRoomsWire, type SeeThroughFocus } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';

import { PictureRooms } from './picture-rooms';

const subject = (x: number): SeeThroughFocus => ({ eye: [x, 8, 8], centre: [x, 1, 0], feet: 0, height: 1.8, radius: 0.3, circle: 2, padding: 0.5, perspective: true, cut: false, forward: [0, 0, -1] });
/** A world's answer to list `focus`: a room by the number of its point in the list. */
const answer = (focus: number, points: number): FocusRoomsWire => ({ focus, rooms: Array.from({ length: points }, (_, id) => ({ id, boxes: [id, 0, 0, id, 1, 1] })), cells: Array.from({ length: points }, () => ({}) as never) });

function asked() {
  const lists: { n: number; points: number }[] = [];
  const all = new PictureRooms((n, cells) => lists.push({ n, points: cells.length / SEE_THROUGH_FOCUS_STRIDE }));
  return { all, lists };
}
const ids = (w: FocusRoomsWire | null): unknown => (w === null ? null : [w.focus, w.rooms.map((r) => r!.id), w.cells.length]);

describe("the rooms of every picture's subjects", () => {
  it('are asked for one after the other, and each picture hears of its own by its own number', () => {
    const { all, lists } = asked();
    const [left, right] = [all.make(), all.make()];
    left.focus([subject(0)]);
    left.focus([subject(4)]);
    right.focus([null, subject(20), subject(24)]);
    expect(lists).toEqual([{ n: 1, points: 1 }, { n: 2, points: 1 }, { n: 3, points: 3 }]);
    expect(ids(all.of(left, answer(3, 3)))).toEqual([2, [0], 1]);
    expect(ids(all.of(right, answer(3, 3)))).toEqual([1, [1, 2], 2]);
    // An answer to what was asked before there was a second picture says nothing of its subjects.
    expect(ids(all.of(left, answer(2, 1)))).toEqual([2, [0], 1]);
    expect(all.of(right, answer(2, 1))).toBeNull();
  });

  it('go with their picture', () => {
    const { all, lists } = asked();
    const [left, right] = [all.make(), all.make()];
    left.focus([subject(0)]);
    right.focus([subject(20)]);
    all.drop(right);
    expect(lists.at(-1)).toEqual({ n: 3, points: 1 });
    expect(all.of(right, answer(3, 1))).toBeNull();
    // One that asked for nothing takes nothing with it.
    all.drop(all.make());
    expect(lists.length).toBe(3);
  });
});
