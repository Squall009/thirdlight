/**
 * The course, seen from above (metres: x to the right, z toward the start,
 * the way goes toward −z):
 *
 *   −15          −3              6.6          15
 *     ┌───────────────────────────────────────┐ −36
 *     │ finish                                │
 *     │             5  the yard               │
 *     ├──────────────┐                        │ −24
 *     │              │                        │
 *     │  1  the      ├──────────────┐         │ −10.8
 *     │     range    │ boards, dummy│         │
 *     │              ├─ 4 ──────────┴─────────┤ −4.8
 *     │              │  sentries   3 doorway  │
 *     │              ├──────────────────      │  2.4
 *     │  start       ⇒ 2  low, crawl way      │
 *     └──────────────┴────────────────────────┘  6
 *
 * Every wall stands on whole pieces of the kit, so a part of it is moved or
 * copied in the editor by whole metres.
 */
import type { Vec3 } from '../../starter-motion/tools/math.mts';
import { folder, placer, type Command, type Placing } from './commands.mts';
import { ground, type Piece } from './kit.mts';

/** The yard's outer walls. */
const WEST = -15;
const EAST = 15;
const SOUTH = 6;
const NORTH = -36;
const MIDDLE = (SOUTH + NORTH) / 2;
/** Between the range and the course. */
const PARTING = -3;

/** What the pieces are made of, as the shots' sparks, dust, holes and sounds tell it apart (what has no tag here is stone). */
export const MADE: Readonly<Record<string, readonly string[]>> = {
  ...Object.fromEntries(['wall', 'wall-half', 'wall-door', 'wall-window', 'wall-low', 'crawl', 'crate', 'crate-small', 'counter', 'board'].map((id) => [`kit-${id}`, ['wood']])),
  ...Object.fromEntries(['gate', 'container', 'container-open', 'shelter', 'floodlight', 'ammunition', 'target-foot', 'target-plate', 'sentry-foot', 'sentry-head'].map((id) => [`kit-${id}`, ['metal']])),
  ...Object.fromEntries(['sandbags', 'dummy'].map((id) => [`kit-${id}`, ['soft']])),
};

/** How long each wall piece is. */
const LONG: Readonly<Record<string, number>> = { 'kit-wall': 2.4, 'kit-wall-half': 1.2, 'kit-wall-door': 2.4, 'kit-wall-window': 2.4, 'kit-wall-low': 2.4, 'kit-outer-wall': 6, 'kit-sandbags': 2, 'kit-barrier': 2 };

/** The ground under it all, its slabs and painted lines, in its own place (its middle is the course's middle). */
export function course(): Piece {
  const slab = (x0: number, x1: number, z0: number, z1: number): { at: Vec3; size: Vec3 } => ({ at: [(x0 + x1) / 2, 0, (z0 + z1) / 2 - MIDDLE], size: [Math.abs(x1 - x0) - 0.02, 0, Math.abs(z1 - z0) - 0.02] });
  return ground(
    [EAST - WEST + 1, 0, SOUTH - NORTH + 1],
    [
      slab(WEST, PARTING, 6, 0), slab(PARTING, 3, 6, 0), slab(3, 9, 6, 0), slab(9, EAST, 6, 0),
      slab(PARTING, 3, 0, -5.4), slab(3, 9, 0, -5.4), slab(9, EAST, 0, -5.4), slab(PARTING, 1.8, -5.4, -11), slab(1.8, 6.6, -5.4, -11),
      // In the yard: the way out, a pad under each container, the finish.
      slab(0.6, 5.4, -11, -14.6), slab(-14.4, -10.2, -29.4, -33.6),
    ],
    [
      // Ten, fifteen and twenty metres down the range, and the finish.
      ...[-8.4, -13.4, -18.4].map((z) => slab(WEST + 0.4, PARTING - 0.4, z + 0.06, z - 0.06)),
      slab(-14.1, -10.5, -29.7, -29.85), slab(-14.1, -10.5, -33.15, -33.3), slab(-14.1, -13.95, -29.85, -33.15), slab(-10.65, -10.5, -29.85, -33.15),
    ],
  );
}

export function level(kit: Readonly<Record<string, Piece>>): Command[] {
  const inFolder = (ref: string) => placer(kit, MADE, ref);
  /** Pieces side by side: from `from` along x or z, all fronts turned the same way. */
  const row = (place: ReturnType<typeof placer>, ids: readonly string[], from: readonly [x: number, z: number], along: 'x' | 'z', way: 1 | -1, turn: number, more: Placing = {}): Command[] => {
    let gone = 0;
    return ids.map((id) => {
      const long = LONG[id];
      if (long === undefined) throw new Error(`how long is "${id}"?`);
      const middle = way * (gone + long / 2);
      gone += long;
      return place(id, along === 'x' ? [from[0] + middle, 0, from[1]] : [from[0], 0, from[1] + middle], { ...more, turn });
    });
  };
  const panels = (n: number): string[] => Array.from({ length: n }, () => 'kit-outer-wall');
  const walls = (n: number): string[] => Array.from({ length: n }, () => 'kit-wall');

  const yard = inFolder('yard-walls');
  const range = inFolder('range');
  const house = inFolder('house');
  const cover = inFolder('yard');

  return [
    folder('Outer walls', 'yard-walls'),
    { op: 'createEntity', args: { sceneId: 'scene-main', kind: 'model', name: 'Ground', static: true, parentId: '$ref:yard-walls', model: { asset: { assetId: 'ground' } }, transform: { position: [0, 0, MIDDLE] }, components: { collider: { shape: { type: 'box', hx: 16, hy: 0.5, hz: 22, center: [0, -0.5, 0] } } } } },
    ...row(yard, panels(5), [WEST, SOUTH], 'x', 1, 180),
    ...row(yard, panels(5), [WEST, NORTH], 'x', 1, 0),
    ...row(yard, panels(7), [WEST, SOUTH], 'z', -1, 90),
    ...row(yard, panels(7), [EAST, SOUTH], 'z', -1, -90),
    ...row(yard, panels(4), [PARTING, 0], 'z', -1, -90),
    ...row(yard, panels(2), [WEST, -24], 'x', 1, 0),
    yard('kit-floodlight', [13.9, 0, -34.9], { turn: -45 }), yard('kit-floodlight', [-13.9, 0, -34.9], { turn: 45 }), yard('kit-floodlight', [13.9, 0, 4.9], { turn: -135 }),

    folder('1 Range', 'range'),
    range('kit-shelter', [-9, 0, 3.3]),
    range('kit-counter', [-11.4, 0, 1]), range('kit-counter', [-9, 0, 1]), range('kit-counter', [-6.6, 0, 1]),
    range('kit-barrier', [-13.75, 0, 1]), range('kit-barrier', [-4.2, 0, 1]),
    ...row(range, Array.from({ length: 6 }, () => 'kit-sandbags'), [WEST + 0.1, -23.3], 'x', 1, 0),
    range('kit-sign-1', [WEST + 0.115, 1.75, -5.1], { turn: 90 }),
    range('kit-sign-arrow', [PARTING - 0.075, 1.5, 1.4], { turn: -90 }),
    range('kit-crate', [-13.9, 0, 4.9], { turn: 8 }), range('kit-crate-small', [-13.8, 1.22, 4.8], { turn: 31 }),

    folder('2–4 Course', 'house'),
    // The gate out of the range, in a wall of boards.
    ...row(house, ['kit-wall-half'], [PARTING, SOUTH], 'z', -1, -90),
    ...row(house, ['kit-wall'], [PARTING, 2.4], 'z', -1, -90),
    // The lane with the low opening and the crawl way.
    ...row(house, walls(6), [PARTING, 2.4], 'x', 1, 0),
    ...row(house, ['kit-wall-low', 'kit-wall-half'], [1.8, SOUTH], 'z', -1, -90),
    house('kit-crawl', [6.6, 0, 4.8], { turn: -90 }),
    ...row(house, ['kit-wall-half'], [5.15, 3.6], 'z', -1, -90), ...row(house, ['kit-wall-half'], [8.05, 3.6], 'z', -1, 90),
    house('kit-sign-2', [1.74, 1.55, 4.8], { turn: -90 }),
    // The doorway to lean round, and the room of the sentries behind it.
    ...row(house, ['kit-wall', 'kit-wall-door', 'kit-wall'], [11.4, 2.4], 'z', -1, 90),
    house('kit-sign-3', [11.47, 1.3, 1.2], { turn: 90 }),
    ...row(house, ['kit-wall', 'kit-wall-door', ...walls(5), 'kit-wall-half'], [PARTING, -4.8], 'x', 1, 0),
    house('kit-crate', [5.4, 0, -3.9], { turn: 4 }), house('kit-barrier', [2.6, 0, 0.6], { turn: 90 }), house('kit-crate-small', [8.8, 0, 1.6], { turn: 20 }),
    house('kit-sign-4', [-1.2, 1.3, -4.73], { turn: 0 }),
    // Behind the boards.
    ...row(house, ['kit-wall', 'kit-wall', 'kit-wall-half'], [6.6, -4.8], 'z', -1, -90),
    ...row(house, ['kit-wall', 'kit-wall-window'], [PARTING, -10.8], 'x', 1, 180), ...row(house, ['kit-wall'], [4.2, -10.8], 'x', 1, 180),
    house('kit-sign-5', [5.4, 1.3, -10.74], { turn: 0 }),
    house('kit-crate-small', [5.9, 0, -9.9], { turn: 12 }), house('kit-crate-small', [5.8, 0.5, -9.95], { turn: 40 }),

    folder('5 Yard', 'yard'),
    cover('kit-barrier', [3, 0, -13.9]), cover('kit-sandbags', [-1, 0, -15.6]),
    cover('kit-container', [11, 0, -14.6], { turn: 90, name: 'Container, blue', wears: { paint: 'paint-blue' } }),
    cover('kit-crate', [7.6, 0, -13.2], { turn: 6 }), cover('kit-crate', [7.5, 0, -14.6], { turn: -3 }), cover('kit-crate-small', [7.5, 1.22, -14.5], { turn: 24 }),
    cover('kit-container-open', [5, 0, -22.4], { name: 'Container, green', wears: { paint: 'paint-green' } }),
    cover('kit-barrier', [-1.4, 0, -20.6], { turn: 90 }), cover('kit-barrier', [11.6, 0, -20.9]), cover('kit-sandbags', [12.2, 0, -27.2], { turn: 90 }),
    cover('kit-crate', [1.2, 0, -26.8], { turn: 14 }), cover('kit-crate', [8.6, 0, -30.2], { turn: -10 }), cover('kit-crate-small', [9.7, 0, -30.6], { turn: 33 }),
    cover('kit-container', [-3.6, 0, -30.8], { turn: 90, name: 'Container, orange', wears: { paint: 'paint-orange' } }),
    cover('kit-barrier', [2.6, 0, -33.2], { turn: 90 }), cover('kit-sandbags', [-8, 0, -27.4], { turn: 90 }), cover('kit-barrier', [-8.4, 0, -33.4], { turn: 90 }),
    cover('kit-crate', [-11, 0, -25.6], { turn: 5 }),
  ];
}

/** The player's place at the start, looking down the range. The character's origin is its middle. */
export const START: Vec3 = [-9, 0.91, 2.6];
