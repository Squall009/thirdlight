/**
 * Where each player has their part of the page, from the pictures there are or from how many play, and where on the page
 * the first player's pointer is.
 */
import { DEFAULT_VIEW_ID, PLAYER_SCREEN_DEFAULTS } from '@thirdlight/project-model';
import type { GameView, PlayerView, Runtime } from '@thirdlight/runtime';
import { describe, expect, it } from 'vitest';

import { asPointed, camerasObservation, createHostSeats, pointedAt, pointerAreaOf } from './host-seats';
import type { HostRenderAdapter, PicturePart } from './host-types';
import { hitUiTargets } from './ui-hit';

const LEFT = { left: 0, top: 0, width: 640, height: 720 };
const RIGHT = { left: 644, top: 0, width: 640, height: 720 };
const WHOLE = { left: 0, top: 0, width: 1284, height: 720 };

const player = (slot: number, local = true): PlayerView => ({ slot, id: `p${slot}`, name: `P${slot}`, local, entityId: null });

function game() {
  const now = {
    views: [{ id: DEFAULT_VIEW_ID, slot: 2 }, { id: 'player-5', slot: 5 }] as readonly GameView[],
    everybody: [player(1, false), player(2), player(5)] as readonly PlayerView[],
    here: [2, 5] as readonly number[],
    pictures: null as readonly PicturePart[] | null,
    page: { width: 1284, height: 720 },
  };
  const runtime = { players: { views: () => now.views, view: () => now.everybody, here: () => now.here } } as unknown as Runtime;
  const adapter = { pictureParts: () => now.pictures } as unknown as HostRenderAdapter;
  return { now, seats: createHostSeats({ runtime: () => runtime, adapter: () => adapter, screen: { ...PLAYER_SCREEN_DEFAULTS, line: 4 }, page: () => now.page }) };
}

describe('where each player has their part of the page', () => {
  it('has each at their own picture\'s, once it is there', () => {
    const { now, seats } = game();
    now.pictures = [{ view: DEFAULT_VIEW_ID, part: WHOLE, shown: WHOLE }];
    expect(seats()).toEqual([{ slot: 2, view: DEFAULT_VIEW_ID, part: WHOLE }]);
    now.pictures = [{ view: DEFAULT_VIEW_ID, part: LEFT, shown: LEFT }, { view: 'player-5', part: RIGHT, shown: RIGHT }];
    const both = seats();
    expect(both).toEqual([{ slot: 2, view: DEFAULT_VIEW_ID, part: LEFT }, { slot: 5, view: 'player-5', part: RIGHT }]);
    // The same list while they stay where they are.
    now.pictures = [...now.pictures];
    now.everybody = [...now.everybody];
    expect(seats()).toBe(both);
    // One shot for everybody: their parts are theirs, and each of them sees all of it.
    now.pictures = [{ view: DEFAULT_VIEW_ID, part: LEFT, shown: WHOLE }, { view: 'player-5', part: RIGHT, shown: null }];
    const seen = { middle: [642, 360], outline: [[0, 0], [1284, 0], [1284, 720], [0, 720]] };
    expect(seats()).toEqual([{ slot: 2, view: DEFAULT_VIEW_ID, part: LEFT, seen }, { slot: 5, view: 'player-5', part: RIGHT, seen }]);
    expect(seats()[0]!.seen).toBe(seats()[1]!.seen);
    // The half a turned line gives the first of them, round the middle of their view.
    const cut = { outline: [[1284, 0], [1284, 720], [0, 720]] as const, window: { left: 214, top: 120, width: 1284, height: 720 } };
    now.pictures = [{ view: DEFAULT_VIEW_ID, part: LEFT, shown: WHOLE, cut }, { view: 'player-5', part: RIGHT, shown: WHOLE, cut: { ...cut, outline: [[0, 0], [1284, 0], [0, 720]] } }];
    expect(seats().map((s) => s.seen)).toEqual([{ middle: [856, 480], outline: cut.outline }, { middle: [856, 480], outline: [[0, 0], [1284, 0], [0, 720]] }]);
    // The first left: the other is the first now.
    now.views = [{ id: DEFAULT_VIEW_ID, slot: 5 }];
    now.everybody = [player(1, false), player(5)];
    now.here = [5];
    now.pictures = [{ view: DEFAULT_VIEW_ID, part: WHOLE, shown: WHOLE }];
    expect(seats()).toEqual([{ slot: 5, view: DEFAULT_VIEW_ID, part: WHOLE }]);
    // Who comes after them with a lower number sits after them, and takes nobody's place.
    now.views = [{ id: DEFAULT_VIEW_ID, slot: 5 }, { id: 'player-2', slot: 2 }];
    now.everybody = [player(1, false), player(2), player(5)];
    now.here = [5, 2];
    now.pictures = [{ view: DEFAULT_VIEW_ID, part: LEFT, shown: LEFT }, { view: 'player-2', part: RIGHT, shown: RIGHT }];
    expect(seats()).toEqual([{ slot: 5, view: DEFAULT_VIEW_ID, part: LEFT }, { slot: 2, view: 'player-2', part: RIGHT }]);
  });

  it('shares one picture by how many play here, without a line; nobody has the whole of it', () => {
    const { now, seats } = game();
    const seen = { middle: [642, 360], outline: [[0, 0], [1284, 0], [1284, 720], [0, 720]] };
    expect(seats()).toEqual([{ slot: 2, view: DEFAULT_VIEW_ID, part: { ...LEFT, width: 642 }, seen }, { slot: 5, view: DEFAULT_VIEW_ID, part: { ...RIGHT, left: 642, width: 642 }, seen }]);
    now.page = { width: 1000, height: 720 };
    expect(seats().map((s) => s.part.left)).toEqual([0, 500]);
    now.everybody = [player(1, false)];
    now.here = [];
    now.views = [{ id: DEFAULT_VIEW_ID, slot: null }];
    expect(seats()).toEqual([{ slot: null, view: DEFAULT_VIEW_ID, part: { left: 0, top: 0, width: 1000, height: 720 } }]);
  });

  it('tells a test whose picture is where and what its camera shows, while there are several', () => {
    const { now } = game();
    const runtime = { players: { views: () => now.views }, cameraView: (view: string = DEFAULT_VIEW_ID) => (view === DEFAULT_VIEW_ID ? { live: 'chase' } : null) } as unknown as Runtime;
    const seen = (...pictures: PicturePart[]) => camerasObservation(runtime, pictures.length > 0 ? pictures : null, now.page);
    expect([seen(), seen({ view: DEFAULT_VIEW_ID, part: WHOLE, shown: WHOLE })]).toEqual([{ camera: { live: 'chase' } }, { camera: { live: 'chase' } }]);
    expect(seen({ view: DEFAULT_VIEW_ID, part: LEFT, shown: LEFT }, { view: 'player-5', part: RIGHT, shown: RIGHT })).toEqual({
      camera: { live: 'chase' },
      views: [
        { view: DEFAULT_VIEW_ID, player: 2, rect: [0, 0, 0.4984, 1], camera: { live: 'chase' } },
        { view: 'player-5', player: 5, rect: [0.5016, 0, 0.4984, 1] },
      ],
    });
    // One shot for everybody covers the page.
    expect(seen({ view: DEFAULT_VIEW_ID, part: LEFT, shown: WHOLE }, { view: 'player-5', part: RIGHT, shown: null }).views!.map((v) => v.rect)).toEqual([[0, 0, 1, 1], undefined]);
  });

  it('the pointer is measured in the first one\'s picture, and finds what the interface has under it on the page', () => {
    const page = { width: 1284, height: 720 };
    const area = pointerAreaOf([{ view: DEFAULT_VIEW_ID, part: LEFT, shown: LEFT }, { view: 'player-5', part: RIGHT, shown: RIGHT }], page);
    // A menu button in the middle of the page, over both pictures.
    const targets = [{ key: 'go', rect: [0.4, 0.5, 0.2, 0.1] as const }];
    const pointed = asPointed(targets, area);
    expect(hitUiTargets(pointed, 0.9, 0.55)?.key).toBe('go');
    expect(hitUiTargets(pointed, 0.5, 0.55)).toBeNull();
    expect(pointedAt(0.9, 0.55, area)).toEqual([(0.9 * 640) / 1284, 0.55]);
    // A picture as large as the page of which half is seen: from the middle of its view.
    const cut = { outline: [[642, 0], [1284, 0], [1284, 720], [642, 720]] as const, window: { left: 321, top: 0, width: 1284, height: 720 } };
    const half = pointerAreaOf([{ view: DEFAULT_VIEW_ID, part: LEFT, shown: RIGHT, cut }, { view: 'player-5', part: RIGHT, shown: LEFT }], page);
    expect([pointedAt(0.5, 0.5, half), pointedAt(0.25, 0.5, half)]).toEqual([[0.75, 0.5], [0.5, 0.5]]);
    // One picture over the page (alone, or one shot for everybody): the same place.
    for (const pictures of [null, [{ view: DEFAULT_VIEW_ID, part: WHOLE, shown: WHOLE }], [{ view: DEFAULT_VIEW_ID, part: LEFT, shown: WHOLE }, { view: 'player-5', part: RIGHT, shown: null }]]) {
      const whole = pointerAreaOf(pictures, page);
      expect([whole, asPointed(targets, whole), pointedAt(0.9, 0.55, whole)]).toEqual([null, targets, [0.9, 0.55]]);
    }
  });
});
