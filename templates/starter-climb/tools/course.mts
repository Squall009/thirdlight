/**
 * What the character templates' climbing courses are built of, and the first half of the climbing starter's, which the
 * motion starter has too: over a fence and a low wall, up a terrace, across a gap, round a tower by its sill, and up a
 * climbing wall to the roof of a hall. `tests/integration/parkour/course.ts` and `tests/integration/motion/yard.test.ts`
 * play it: a change may need one there.
 */
import { box, plain, type Command, type Vec3 } from '../../starter-motion/tools/pieces.mts';

/** Orange edges hold hands, green is climbed, yellow is jumped over. `wall`: the climbing wall's picture. */
export const courseColours = (wall: string): Command[] => [
  plain('stone', 'Stone', '#7f8b98'),
  plain('top', 'Stone top', '#aab3bd'),
  plain('edge', 'Edge to hold', '#e0662f'),
  plain('over', 'To jump over', '#e8b63a'),
  plain('climb', 'Wall to climb', '#ffffff', { tiling: [2, 2] }, { map: wall }),
];

/** How high the orange along a block's top edges is, and how wide it lies on the top. */
const LIP = 0.12;
/**
 * A grey block whose top edges can be held: an orange slab lies on it, and a thinner grey one on that, both only to
 * look at. The block's own collider is as high as all of it; feet stand a centimetre over a floor, so on the grey.
 */
export function block(name: string, at: Vec3, size: Vec3, components: Record<string, unknown> = {}): Command[] {
  const ref = name.toLowerCase().replaceAll(' ', '-');
  const [w, h, d] = size;
  const under = h - LIP;
  const solid = { shape: { type: 'box', hx: w / 2, hy: h / 2, hz: d / 2, center: [0, LIP / 2, 0] } };
  return [
    box(name, at, [w, under, d], 'stone', { ref, components: { collider: solid, climbable: { vault: false }, ...components } }),
    box(`${name} edges`, [0, under / 2, 0], [w, LIP, d], 'edge', { parent: ref, look: true }),
    box(`${name} top`, [0, under / 2 + LIP - 0.01, 0], [w - 2 * LIP, 0.02, d - 2 * LIP], 'top', { parent: ref, look: true }),
  ];
}
/** A narrow ledge along a wall: hands hold it, and there is no room to stand on it. */
export const sill = (name: string, at: Vec3, size: Vec3): Command => box(name, at, size, 'edge', { components: { climbable: { vault: false } } });

/** The gap in the way: farther than a jump goes at the speed people run, but not than a jump and two hands (m). */
const GAP = 2.6;
/** The gap begins at the terrace's edge; what is behind it, by how far. */
const EDGE = -2;
const behind = (z: number): number => EDGE - GAP - z;
/** The hall's front, toward the yard (z). */
export const HALL = behind(5);

/** The course from the first fence to the roof of the hall, along the west side of a yard and its north side. */
export const course = (): Command[] => [
  // Jumped over at a walk or a run.
  box('Fence', [-9, 0, 13], [6, 1, 0.15], 'over', { components: { climbable: { ledges: false } } }),
  box('Low wall', [-9, 0, 9], [6, 1.1, 0.7], 'over', { components: { climbable: {} } }),
  // Higher than a person: up the wall to its edge, and up onto it.
  ...block('Terrace', [-9, 0, EDGE + 3.5], [10, 2.6, 7]),
  ...block('Landing', [-9, 0, behind(2)], [5, 3.9, 4]),
  // Round the tower by its sill, over the drop, to the balcony behind it.
  box('Tower', [-9, 0, behind(6.5)], [4, 9.2, 5], 'stone'),
  sill('Tower sill', [-9, 6, behind(6.5)], [4.3, 0.2, 5.3]),
  ...block('Balcony', [-5.5, 0, behind(11.5)], [11, 3.9, 5]),
  // The climbing wall, from the balcony to the roof of the hall.
  ...block('Hall', [4, 0, HALL - 5], [8, 9, 10]),
  box('Climbing wall', [-0.1, 3.9, behind(11.5)], [0.2, 5.1, 5], 'climb', { components: { climbable: { walls: true, vault: false } } }),
];
