/**
 * The course: islands of one size, laid out like a board, and what one player does on them for the others.
 *
 *              goal            the lift takes everybody up to it
 *   left 2 -  middle  - right 2
 *     |                   |    a bridge each, held up from the other way
 *   left 1 -   gate   - right 1
 *              start           a gate between the two, held open by either of two plates
 *
 * A plate and what it moves have one color. The two ways are far enough apart that the picture splits.
 */
import { box, object, plain, type Command, type Vec3 } from '../../starter-motion/tools/pieces.mts';

/** An island's side (m). */
const SIDE = 8;
/** From one island's middle to the next one's across a gap: nobody jumps the 4 m between them. */
const NEXT = 12;
/** How high the goal lies over the rest (m). */
const HIGH = 4;
/** The middle of a character that stands on y = 0. */
const MIDDLE = 0.91;

/** The colors of what belongs together; each names its material and the signal of its plates. */
const COLORS = { yellow: '#f5c542', turquoise: '#2fc9bb', pink: '#f0679e' } as const;
type Color = keyof typeof COLORS;

export const START: Vec3 = [0, MIDDLE, 14];

export const courseMaterials = (tiles: string): Command[] => [
  plain('ground', 'Ground', '#a8dc6c', { tiling: [SIDE / 2, SIDE / 2] }, { map: tiles }),
  plain('stone', 'Stone', '#e8c08a'),
  plain('sea', 'Sea', '#2d6f9e'),
  plain('gold', 'Gold', '#ffcf4a', { emissive: '#ffb300', emissiveIntensity: 0.35 }),
  ...Object.entries(COLORS).map(([id, color]) => plain(id, `${id[0]!.toUpperCase()}${id.slice(1)}`, color)),
];

/** Hangs under the course: its script hears what happens to it, and online the server decides it. (What moves is the server's by itself.) */
const PART = { parent: 'course' } as const;

const island = (name: string, x: number, z: number, y = 0): Command => box(`Island: ${name}`, [x, y - 1, z], [SIDE, 1, SIDE], 'ground');

/** A plate sends its color's signal in every step while somebody is on it, and `<color>-off` when the last one leaves. */
const plate = (name: string, at: Vec3, color: Color): Command[] => {
  const ref = `plate-${name}`;
  return [
    box(`Plate: ${name}`, at, [1.8, 0.08, 1.8], color, { ...PART, ref, components: { trigger: { shape: 'box', size: [1.8, 1.2, 1.8], signal: color, exitSignal: `${color}-off`, mode: 'stay' } } }),
    { op: 'setBehaviorProperties', args: { entityId: `$ref:${ref}`, behaviorId: 'plate', values: { glow: COLORS[color] } } },
  ];
};

/** What the plates of a color move: away from where it stands while one of them is held, and back. */
const moved = (name: string, at: Vec3, size: Vec3, color: Color, by: Vec3, speed: number): Command =>
  box(name, at, size, color, { components: { mover: { waypoints: [by], speed, mode: 'once', easing: 'smooth', startOn: color, returnOn: `${color}-off` } } });

const coin = ([x, y, z]: Vec3): Command => ({
  op: 'createEntity',
  args: {
    sceneId: 'scene-main', kind: 'box', name: 'Coin', parentId: '$ref:course', box: { size: [0.34, 0.34, 0.34] },
    // On one of its corners.
    transform: { position: [x, y, z], rotation: [0.3647, 0, 0.2798, 0.8881] },
    components: { materials: { '*': 'gold' }, collectible: { counter: 'coins', size: [1, 1.8, 1] } },
  },
});

const sign = (name: string, at: Vec3, reach: number, text: string): Command[] => [
  object(`Sign: ${name}`, at, {}, { ref: `sign-${name}` }),
  { op: 'setBehaviorProperties', args: { entityId: `$ref:sign-${name}`, behaviorId: 'sign', values: { text, reach } } },
];

/** Where the coins lie: over the ground, over the bridges, over the stones that move, and at the goal. */
const COINS: readonly Vec3[] = [
  [2.5, 0.9, 13], [2.5, 0.9, 11.5], [2.5, 0.9, 10],
  ...[-1, 1].flatMap((side): Vec3[] => [
    [5.3 * side, 0.9, 4], [6.8 * side, 0.9, 4],
    [NEXT * side, 0.9, -1], [NEXT * side, 0.9, -3],
    [(NEXT + 2.6) * side, 0.9, -6], [(NEXT - 2) * side, 0.9, -10.4],
    [6 * side, 1.6, -8],
    [2.6 * side, 0.9, -5.6],
    [2.6 * side, HIGH + 0.9, -18], [3 * side, HIGH + 0.9, -22],
  ]),
];
export const COIN_COUNT = COINS.length;

/** A way to one side (-1: left): over to its first island, by the bridge to its second, and by the stone to the middle. */
const way = (side: -1 | 1, name: string, bridge: Color, holds: Color, at: Vec3): Command[] => [
  island(`${name} 1`, NEXT * side, 4),
  island(`${name} 2`, NEXT * side, -8),
  box(`Path: ${name}`, [6 * side, -0.4, 4], [4, 0.4, 2], 'stone'),
  // Low enough that somebody left on it counts as fallen.
  moved(`Bridge: ${name}`, [NEXT * side, -6.4, -2], [2.4, 0.4, 4], bridge, [0, 6, 0], 6),
  ...plate(name, at, holds),
  box(`Stone: ${name}`, [6 * side, -0.4, -8 + 2.4 * side], [1.9, 0.4, 1.9], 'stone', { components: { mover: { waypoints: [[0, 0, -4.8 * side]], speed: 1.6, mode: 'pingpong', wait: 0.6, easing: 'smooth' } } }),
];

export function course(): Command[] {
  const wall = (side: -1 | 1): Command => box('Wall', [3.3 * side, 0, 8], [4, 1.5, 0.5], 'stone');
  return [
    // As far as the camera sees from anywhere on the course, on the widest screen and at its farthest.
    box('Sea', [0, -9, -40], [200, 1, 160], 'sea', { look: true }),
    object('Start', START, { playerSpawn: { yaw: 180 } }, { ref: 'start' }),
    object('Course', [0, 0, 0], { sharing: { by: 'server' } }, { ref: 'course' }),

    island('start', 0, NEXT),
    island('gate', 0, 4),
    wall(-1),
    wall(1),
    moved('Gate', [0, 0, 8], [2.6, 1.5, 0.3], 'yellow', [0, -1.6, 0], 3),
    ...plate('before the gate', [-2.4, 0, 10.4], 'yellow'),
    ...plate('behind the gate', [2.4, 0, 3.2], 'yellow'),

    // Each way holds the other one's bridge: the right one from its first island, the left one from its second.
    ...way(-1, 'left', 'turquoise', 'pink', [-NEXT, 0, -8]),
    ...way(1, 'right', 'pink', 'turquoise', [NEXT, 0, 4]),

    island('middle', 0, -8),
    box('Lift', [0, -0.4, -14], [4, 0.4, 3.9], 'gold', { ref: 'lift', components: { mover: { waypoints: [[0, HIGH, 0]], speed: 1.8, mode: 'once', easing: 'smooth', startOn: 'lift', returnOn: 'lift-down' } } }),
    island('goal', 0, -20, HIGH),
    box('Goal', [0, HIGH, -20.5], [4, 0.06, 4], 'gold', { ref: 'goal' }),
    ...[-1, 1].map((side) => box('Post', [2.3 * side, HIGH, -23], [0.4, 3.2, 0.4], 'stone')),
    box('Beam', [0, HIGH + 3.2, -23], [5.4, 0.4, 0.5], 'gold'),

    ...COINS.map(coin),
    { op: 'setBehaviorProperties', args: { entityId: '$ref:course', behaviorId: 'course', values: { start: '$ref:start', lift: '$ref:lift', goal: '$ref:goal' } } },

    ...sign('start', [0, 2, 12.4], 3, '[b]Start[/b] on a free gamepad: a friend joins. [b]Select[/b]: they leave.'),
    ...sign('plate', [-2.4, 2.4, 10.4], 3.8, 'Stand here to hold the yellow gate open for the others.'),
    ...sign('ways', [0, 1.4, 0], 4.5, 'Part here: each way has the plate for the other one\'s bridge.'),
    ...sign('goal', [0, HIGH + 2.1, -22.6], 6.5, 'Everybody onto the gold!'),
  ];
}
