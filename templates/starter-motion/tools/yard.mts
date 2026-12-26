/**
 * The motion starter's yard: the climbing starter's course along two of its
 * sides, a ladder of ledges up the hall, and before that a square with people
 * who stand and walk about; posts to weave round, steps up to a deck, and
 * crates to push.
 */
import { WALKER } from './animators.mts';
import { box, plain, type Command, type Vec3 } from './pieces.mts';
import { course, courseColours, sill } from '../../starter-climb/tools/course.mts';

export const CHARACTER = 'starter-character';
export const SCENE = 'scene-main';
/** Whose animator goes over from one way to the other with the player's. */
export const PEOPLE = 'people';

/** The yard's side, metres. */
export const YARD = 44;
/** The character's origin is its middle, so it starts half its height over the floor. */
export const STANDS = 0.91;
/** The recorded people run slower than the climbing starter's character, and jump less high. */
const GAP = 2.6;
/** The hall's wall over the square: it stands behind the gap. */
const HALL = -7 - GAP;

const SUITS = [['suit-green', 'Suit: green', '#6f9468'], ['suit-purple', 'Suit: purple', '#7d6d96'], ['suit-brown', 'Suit: brown', '#94785c'], ['suit-red', 'Suit: on their way', '#b9483a'], ['suit-yellow', 'Suit: steps aside', '#dcac38'], ['suit-black', 'Suit: stands firm', '#2c2f36']] as const;

export const COLOURS: readonly Command[] = [
  plain('floor', 'Floor', '#ffffff', { tiling: [YARD / 2, YARD / 2] }, { map: 'floor-tiles' }),
  plain('border', 'Border', '#e7e3da'),
  ...courseColours('climbing-wall'),
  plain('post', 'Post', '#4f7fa8'),
  plain('deck', 'Deck', '#4f7fa8'),
  plain('crate', 'Crate', '#c9a25a'),
  plain('suit-blue', 'Suit: the player', '#2f6fd0'),
  ...SUITS.map(([id, name, colour]) => plain(id, name, colour)),
];

interface Who {
  readonly suit: string;
  readonly body?: Record<string, unknown>;
  /** Where they go, round and round, from where they start. */
  readonly way?: { readonly points: readonly Vec3[]; readonly speed: number };
}

/** m/s: from here on somebody who is walked into says so by the animator's `bumped`. */
const FELT = 1.2;

function person(name: string, [x, z]: readonly [number, number], yaw: number, who: Who): Command {
  const half = (yaw * Math.PI) / 360;
  return {
    op: 'createEntity',
    args: {
      sceneId: SCENE, kind: 'model', name, tags: [PEOPLE], model: { asset: { assetId: CHARACTER } },
      transform: { position: [x, STANDS, z], rotation: [0, Math.sin(half), 0, Math.cos(half)] },
      components: {
        // The recorded staggers lean by themselves.
        characterBody: { impactSpeed: FELT, sway: 0.3, ...who.body },
        animator: { controller: WALKER, randomStart: true },
        materials: { mat_Character: who.suit },
        ...(who.way !== undefined ? { patrol: { mode: 'waypoints', waypoints: who.way.points, loop: true, speed: who.way.speed, wait: 0 }, faceMovement: { mode: 'velocity', turnSeconds: 0.35 } } : {}),
      },
    },
  };
}

/** `count` people evenly spread on a way round. */
function round(corners: readonly (readonly [number, number])[], count: number, speed: number, suit: string): Command[] {
  const next = (i: number): readonly [number, number] => corners[i % corners.length]!;
  const legs = corners.map((c, i) => Math.hypot(next(i + 1)[0] - c[0], next(i + 1)[1] - c[1]));
  const all = legs.reduce((a, b) => a + b, 0);
  return Array.from({ length: count }, (_, k) => {
    let on = ((k + 0.5) / count) * all;
    let leg = 0;
    while (on > legs[leg]!) on -= legs[leg++]!;
    const [a, b] = [next(leg), next(leg + 1)];
    const at = [a[0] + ((b[0] - a[0]) * on) / legs[leg]!, a[1] + ((b[1] - a[1]) * on) / legs[leg]!] as const;
    const points = corners.map((_c, i): Vec3 => [next(leg + 1 + i)[0] - at[0], 0, next(leg + 1 + i)[1] - at[1]]);
    return person('Somebody on their way', at, (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI, { suit, way: { points, speed } });
  });
}

/** Some who stand together, and look at each other. */
const group = (x: number, z: number, first: number, suits: readonly string[]): Command[] =>
  suits.map((suit, i) => {
    const around = first + (i * 360) / suits.length;
    const [ox, oz] = [Math.sin((around * Math.PI) / 180) * 0.75, Math.cos((around * Math.PI) / 180) * 0.75];
    return person(suit === 'suit-yellow' ? 'Somebody who steps aside' : 'Somebody', [x + ox, z + oz], around + 180, { suit, ...(suit === 'suit-yellow' ? { body: { stepAside: 0.5 } } : {}) });
  });

const people = (): Command[] => [
  ...group(5.5, 8, 20, ['suit-green', 'suit-purple', 'suit-brown']),
  ...group(9.5, 3.4, 70, ['suit-brown', 'suit-green', 'suit-yellow', 'suit-purple']),
  person('Somebody', [3.2, 2.4], 150, { suit: 'suit-purple' }),
  person('Somebody who steps aside', [2.8, 6], 180, { suit: 'suit-yellow', body: { stepAside: 0.5 } }),
  person('Guard', [1.4, HALL + 1], 0, { suit: 'suit-black', body: { givesWay: false } }),
  ...round([[1.2, 11], [12, 11], [12, -3], [1.2, -3]], 7, 1.5, 'suit-red'),
];

export function yard(): Command[] {
  const edge = YARD / 2;
  const out = edge + 0.2;
  const ledge = (n: number, x: number, y: number): Command => sill(`Ledge ${n}`, [x, y, HALL + 0.1], [2.4, 0.2, 0.2]);
  return [
    box('Floor', [0, -1, 0], [YARD, 1, YARD], 'floor'),
    box('Wall north', [0, 0, -out], [YARD + 0.8, 1.1, 0.4], 'border'),
    box('Wall south', [0, 0, out], [YARD + 0.8, 1.1, 0.4], 'border'),
    box('Wall west', [-out, 0, 0], [0.4, 1.1, YARD], 'border'),
    box('Wall east', [out, 0, 0], [0.4, 1.1, YARD], 'border'),
    ...course(GAP),
    // Up the hall by its ledges: to the right, up twice, to the left, up again, and from there to the roof.
    ledge(1, 2.2, 2.5), ledge(2, 5.7, 2.5), ledge(3, 5.7, 4.2), ledge(4, 5.7, 5.9), ledge(5, 2.2, 5.9), ledge(6, 2.2, 7.5),
    // A row to weave through.
    ...Array.from({ length: 6 }, (_, i) => box(`Post ${i + 1}`, [17, 0, 12 - i * 3], [0.35, 2, 0.35], 'post')),
    // Steps up to a deck, each no higher than the character climbs without a jump.
    ...[1, 2, 3].map((n) => box(`Step ${n}`, [12 + n * 0.5, 0, -10], [0.5, n * 0.2, 4], 'deck')),
    box('Deck', [15.25, 0, -10], [3, 0.8, 4], 'deck'),
    ...([[6, 14.5], [7.4, 14.9], [6.6, 16]] as const).map(([x, z], i) => box(`Crate ${i + 1}`, [x, 0, z], [0.8, 0.8, 0.8], 'crate', { components: { physicsBody: { mass: 25 }, climbable: {} } })),
    ...people(),
  ];
}
