/**
 * The street, as the commands that make it: houses along a road that opens
 * into a square, what lies and stands about in it, and who is out and about.
 *
 * The road runs along Z, the square at its far end (-Z); the player starts at
 * the near end and looks down the road. Metres; what stands on a pavement is
 * its height higher.
 */
import { BAY, DEEP, heightOf, widthOf, type House } from './houses.mts';
import { box, object, type Command, type Vec3 } from '../../starter-motion/tools/pieces.mts';

const SCENE = 'scene-main';
export const CHARACTER = 'starter-character';
type Quat = readonly [number, number, number, number];
const turned = (yaw: number): Quat => [0, Math.sin((yaw * Math.PI) / 360), 0, Math.cos((yaw * Math.PI) / 360)];

// ---- houses and ground -------------------------------------------------------------------

/** From the middle of the road to the kerb, and to the houses. */
const KERB = 3.2;
const FRONT = 6.2;
const PAVEMENT = 0.12;
/** Where the road begins and opens into the square, how far the square goes, and how wide it is from its middle. */
const NEAR = 13 * BAY - 12;
const SQUARE = -12;
const FAR = SQUARE - 8 * BAY;
const SIDES = FRONT + DEEP;

const HOUSES = {
  a: { name: 'House with two shops', ground: ['shop', 'door', 'shop'], floors: 2, plaster: 0, roof: 'red tiles' },
  b: { name: 'Tall narrow house', ground: ['door', 'shop'], floors: 3, plaster: 1, roof: 'grey tiles' },
  c: { name: 'Tall house', ground: ['shop', 'shop', 'door'], floors: 3, plaster: 2, roof: 'red tiles' },
  d: { name: 'Small house', ground: ['shop', 'door'], floors: 2, plaster: 2, roof: 'grey tiles' },
  e: { name: 'Wide house', ground: ['door', 'shop', 'shop'], floors: 2, plaster: 1, roof: 'red tiles' },
  f: { name: 'Narrow house', ground: ['shop', 'door'], floors: 3, plaster: 0, roof: 'grey tiles' },
} as const satisfies Record<string, House>;
type Kind = keyof typeof HOUSES;
export const HOUSE_LIST: readonly (readonly [assetId: string, House])[] = Object.entries(HOUSES).map(([kind, h]) => [`house-${kind}`, h]);

/** A row of houses from `from` on along `way`, their fronts turned by `yaw`; a number is a gap of so many metres. */
function row(from: readonly [x: number, z: number], way: readonly [x: number, z: number], yaw: number, kinds: readonly (Kind | number)[]): Command[] {
  let at = 0;
  return kinds.flatMap((kind): Command[] => {
    const wide = typeof kind === 'number' ? kind : widthOf(HOUSES[kind]);
    const middle = at + wide / 2;
    at += wide;
    if (typeof kind === 'number') return [];
    const h = HOUSES[kind];
    const high = heightOf(h) / 2;
    return [{
      op: 'createEntity',
      args: {
        sceneId: SCENE, kind: 'model', name: h.name, static: true, model: { asset: { assetId: `house-${kind}` } },
        transform: { position: [from[0] + way[0] * middle, 0, from[1] + way[1] * middle], rotation: turned(yaw) },
        components: { materials: { '*': 'houses' }, collider: { shape: { type: 'box', hx: wide / 2, hy: high, hz: DEEP / 2, center: [0, high, -DEEP / 2] } } },
      },
    }];
  });
}

/** Boards across the opening between two houses, and the beam over them. */
const gate = (name: string, x: number, z: number): Command[] => [box(name, [x, 0, z], [2, 2.7, 0.16], 'boards'), box(`${name} beam`, [x, 2.7, z], [2, 0.5, 0.5], 'beam')];

function ground(): Command[] {
  const long = NEAR - SQUARE;
  const pavement = (s: 1 | -1, name: string): Command[] => [
    box(`${name} pavement`, [s * ((KERB + FRONT) / 2 + 0.1), 0, SQUARE + long / 2], [FRONT - KERB - 0.2, PAVEMENT, long], 'slabs'),
    box(`${name} kerb`, [s * (KERB + 0.1), 0, SQUARE + long / 2], [0.2, PAVEMENT + 0.01, long], 'kerb'),
  ];
  return [box('Ground', [0, -1, (NEAR + FAR) / 2], [2 * (SIDES + 1), 1, NEAR - FAR + 2], 'setts'), ...pavement(-1, 'Left'), ...pavement(1, 'Right')];
}

const houses = (): Command[] => [
  ...row([-FRONT, NEAR], [0, -1], 90, ['a', 'b', 'c', 'd', 'e']),
  ...row([FRONT, NEAR], [0, -1], -90, ['f', 'e', 'd', 'a', 'c']),
  ...row([-SIDES, SQUARE], [0, -1], 90, ['e', 'f', 'a']),
  ...row([SIDES, SQUARE], [0, -1], -90, ['c', 'b', 'e']),
  ...row([-SIDES, FAR], [1, 0], 0, ['c', 'b', 2, 'e']),
  ...row([-FRONT, NEAR], [1, 0], 180, ['d', 2, 'b']),
  ...gate('Gate', GATE[0], FAR - 0.1),
  ...gate('Near gate', 0, NEAR + 0.1),
];

// ---- things ------------------------------------------------------------------------------

export const BARREL = { radius: 0.36, high: 0.95 };
export const BALL = 0.2;
const BARREL_SHAPE = { type: 'cylinder', radius: BARREL.radius, height: BARREL.high };

/** A crate that can be knocked about: `side` metres each way, `kg` heavy. */
const crate = (name: string, at: Vec3, side: number, kg: number): Command => {
  const { op, args } = box(name, at, [side, side, side], 'crate', { components: { physicsBody: { mass: kg, impactSound: 'crate-knock' } } });
  return { op, args: { ...args, tags: ['movable'] } };
};
const model = (name: string, assetId: string, material: string, at: Vec3, components: Record<string, unknown>, more: { rotation?: Quat; tags?: readonly string[]; static?: true } = {}): Command => {
  const { rotation, ...rest } = more;
  return { op: 'createEntity', args: { sceneId: SCENE, kind: 'model', name, model: { asset: { assetId } }, transform: { position: at, ...(rotation !== undefined ? { rotation } : {}) }, components: { materials: { '*': material }, ...components }, ...rest } };
};

/** The ramp the barrels roll down: how high its platform is, where that ends, and where the slope meets the ground. */
const RAMP = { x: -1, wide: 3.6, high: 2.2, edge: FAR + 2.5, foot: FAR + 7.5 };
/** On their sides across the ramp, so that they roll down it: three in front, two behind. */
const barrels = (): Command[] =>
  ([[-1.1, 0.45], [0, 0.45], [1.1, 0.45], [-0.55, 1.35], [0.55, 1.35]] as const).map(([x, back]) =>
    model('Barrel', 'barrel', 'things', [RAMP.x + x, RAMP.high + BARREL.radius, RAMP.edge - back], { collider: { shape: BARREL_SHAPE }, physicsBody: { mass: 60, startAsleep: true, drag: 0.02, spinDrag: 0.02, impactSound: 'barrel-knock' } }, { rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2], tags: ['movable', 'ramp'] }));

function ramp(): Command[] {
  const [run, tilt] = [RAMP.foot - RAMP.edge, Math.atan2(RAMP.high, RAMP.foot - RAMP.edge)];
  const long = Math.hypot(run, RAMP.high);
  const lean: Quat = [Math.sin(tilt / 2), 0, 0, Math.cos(tilt / 2)];
  /** A plank along the slope, `up` metres over it. */
  const along = (name: string, x: number, wide: number, thick: number, up: number, material: string): Command => {
    const c = box(name, [0, 0, 0], [wide, thick, long], material);
    const over = up - thick / 2;
    c.args['transform'] = { position: [x, RAMP.high / 2 + over * Math.cos(tilt), RAMP.edge + run / 2 + over * Math.sin(tilt)], rotation: lean };
    return c;
  };
  const rail = RAMP.wide / 2 + 0.06;
  return [
    box('Ramp platform', [RAMP.x, 0, (FAR + RAMP.edge) / 2], [RAMP.wide, RAMP.high, RAMP.edge - FAR], 'boards'),
    along('Ramp', RAMP.x, RAMP.wide, 0.16, 0, 'boards'),
    along('Ramp rail left', RAMP.x - rail, 0.12, 0.5, 0.34, 'beam'),
    along('Ramp rail right', RAMP.x + rail, 0.12, 0.5, 0.34, 'beam'),
  ];
}

/** A wall of crates, a row shorter by one on top of each. */
const stack = (x: number, z: number, rows: number, side: number): Command[] =>
  Array.from({ length: rows }, (_, up) => Array.from({ length: rows - up }, (_n, i) => crate('Crate', [x + (i - (rows - up - 1) / 2) * (side + 0.02), up * side, z], side, 12))).flat();

/** A stall against the houses, its counter toward the road, with two boxes on it; `s`: which side of the road. */
function stall(name: string, s: 1 | -1, x: number, y: number, z: number): Command[] {
  return [
    model(name, 'stall', 'things', [s * x, y, z], { collider: { shape: { type: 'box', hx: 1.2, hy: 0.45, hz: 0.5, center: [0, 0.45, 0] } } }, { rotation: turned(-s * 90), static: true }),
    ...[-0.6, 0.45].map((along) => crate('Small crate', [s * (x - 0.1), y + 0.9, z + along], 0.36, 5)),
  ];
}

const things = (): Command[] => [
  ...ramp(),
  ...barrels(),
  ...stack(-1.95, 11, 4, 0.6),
  ...stack(8.6, SQUARE - 0.8, 3, 0.6),
  crate('Heavy crate', [-4.2, 0, -21], 1.1, 400),
  ...stall('Stall', -1, 4.95, PAVEMENT, 7.4),
  ...stall('Stall', 1, 4.95, PAVEMENT, -1.6),
  ...stall('Stall', -1, SIDES - 1.25, 0, -16),
  // Beside the stalls, on end.
  ...([[-5.4, PAVEMENT, 5.4], [-4.6, PAVEMENT, 5.2], [5.4, PAVEMENT, 0.4], [5.3, PAVEMENT, -3.6], [-SIDES + 0.8, 0, -18.2]] as const).map(([x, y, z]) => model('Barrel', 'barrel', 'things', [x, y + BARREL.high / 2, z], { collider: { shape: BARREL_SHAPE }, physicsBody: { mass: 45, impactSound: 'barrel-knock' } }, { tags: ['movable'] })),
  model('Ball', 'ball', 'ball', [KIDS[0] + 0.3, BALL, KIDS[1]], { collider: { shape: { type: 'sphere', radius: BALL } }, physicsBody: { mass: 0.6, bounce: 0.7, friction: 1, spinDrag: 0.3, impactSound: 'ball-knock' } }, { tags: ['movable'] }),
];

// ---- people ------------------------------------------------------------------------------

/** The character's origin is its middle: this much over the ground it stands on. */
export const STANDS = 0.91;
const CHILD = 0.68;
const GATE = [2.6, FAR + 0.75] as const;
const KIDS = [-6.8, -23.5] as const;

/** What somebody does who is not on their way (the animator's `stands`). */
export const STANDING = { idle: 0, talks: 1, listens: 2, waits: 3 } as const;
/** The suits, by what who wears them does when they are walked into. */
const STANDS_ABOUT = ['suit-green', 'suit-purple', 'suit-brown'] as const;

interface Who {
  readonly suit: string;
  readonly does?: keyof typeof STANDING;
  /** They say so when they are run into. */
  readonly cross?: true;
  readonly child?: true;
  readonly body?: Record<string, unknown>;
  /** Where they go: points from where they start, round and round. */
  readonly way?: { readonly points: readonly Vec3[]; readonly speed: number; readonly loop?: true };
}

/** Walking into somebody only moves them; from this speed on it is a bump they feel (m/s), and one that is heard. */
const FELT = 2.5;

function person(name: string, [x, y, z]: Vec3, yaw: number, who: Who): Command {
  const size = who.child === true ? CHILD : 1;
  return {
    op: 'createEntity',
    args: {
      sceneId: SCENE, kind: 'model', name, tags: ['movable'], model: { asset: { assetId: CHARACTER } },
      transform: { position: [x, y + STANDS * size, z], rotation: turned(yaw), ...(size !== 1 ? { scale: [size, size, size] } : {}) },
      components: {
        characterBody: { impactSpeed: FELT, impactSound: 'thump', ...(who.child === true ? { weight: 30 } : {}), ...(who.cross === true ? { returnDelay: 2.7 } : {}), ...who.body },
        animator: { controller: 'passer-by', randomStart: true, parameters: { stands: STANDING[who.does ?? 'idle'], ...(who.cross === true ? { cross: true } : {}) } },
        materials: { mat_Character: who.suit },
        ...(who.way !== undefined ? { patrol: { mode: 'waypoints', waypoints: who.way.points, ...(who.way.loop === true ? { loop: true } : {}), speed: who.way.speed, wait: 0 }, faceMovement: { mode: 'velocity', turnSeconds: 0.35 } } : {}),
      },
    },
  };
}

/** Numbers that look thrown and are the same every time. */
function dice(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

/** People round a point, looking at each other: one talks, the others listen. Every third keeps an eye on the road, others mind being run into. */
function groups(): Command[] {
  const throws = dice(7);
  const list: readonly (readonly [x: number, z: number, people: number])[] = [
    [2.4, 9.6, 2], [-2.0, 6.8, 3], [2.4, 5.0, 4], [-1.9, 2.2, 2], [2.4, 0.1, 3], [-1.95, -2.9, 4], [2.4, -5.0, 2],
    [4.6, 12.4, 2], [-4.7, -6.6, 3], [4.6, 3.3, 2], [-3.4, -15.6, 3], [3.5, -17.6, 4], [-3.2, -24.6, 2], [6.2, -20.4, 2],
  ];
  let n = 0;
  return list.flatMap(([x, z, people]) => {
    const [first, round] = [throws() * 360, 0.52 + 0.07 * people];
    return Array.from({ length: people }, (_, i): Command => {
      const around = first + (i * 360) / people + (throws() - 0.5) * 24;
      const [ox, oz] = [Math.sin((around * Math.PI) / 180) * round, Math.cos((around * Math.PI) / 180) * round];
      n += 1;
      const looks = n % 3 === 0;
      return person(looks ? 'Somebody who looks out' : 'Somebody', [x + ox, Math.abs(x) > KERB && z > SQUARE ? PAVEMENT : 0, z + oz], around + 180, {
        suit: looks ? 'suit-yellow' : STANDS_ABOUT[n % 3 === 1 ? Math.floor(throws() * 3) : n % 2]!,
        does: i === 0 ? 'talks' : 'listens',
        ...(looks ? { body: { stepAside: 0.5 } } : n % 3 === 1 ? { cross: true } : {}),
      });
    });
  });
}

/** Round and round between two lanes, everybody at the same pace, `count` of them evenly spread. */
function round(name: string, corners: readonly Vec3[], count: number, speed: number, from: number): Command[] {
  const legs = corners.map((c, i) => Math.hypot(corners[(i + 1) % corners.length]![0] - c[0], corners[(i + 1) % corners.length]![2] - c[2]));
  const all = legs.reduce((a, b) => a + b, 0);
  return Array.from({ length: count }, (_, k) => {
    let on = (((k + from) / count) * all) % all;
    let leg = 0;
    while (on > legs[leg]!) on -= legs[leg++]!;
    const [a, b] = [corners[leg]!, corners[(leg + 1) % corners.length]!];
    const at: Vec3 = [a[0] + ((b[0] - a[0]) * on) / legs[leg]!, a[1], a[2] + ((b[2] - a[2]) * on) / legs[leg]!];
    const points = corners.map((_c, i) => corners[(leg + 1 + i) % corners.length]!).map((c): Vec3 => [c[0] - at[0], 0, c[2] - at[2]]);
    return person(name, at, (Math.atan2(b[0] - a[0], b[2] - a[2]) * 180) / Math.PI, { suit: 'suit-red', way: { points, speed, loop: true } });
  });
}

function people(): Command[] {
  const waits = (x: number, z: number, yaw: number, who: Partial<Who> = {}): Command => person('Somebody who waits', [x, Math.abs(x) > KERB && z > SQUARE ? PAVEMENT : 0, z], yaw, { suit: 'suit-brown', does: 'waits', cross: true, ...who });
  const keeps = (x: number, y: number, z: number, yaw: number): Command => person('Stall keeper', [x, y, z], yaw, { suit: 'suit-white', does: 'waits' });
  return [
    ...groups(),
    waits(-2.7, 9.2, 100), waits(2.75, 2.6, -80, { suit: 'suit-green' }), waits(-5.6, 0.6, 90), waits(5.6, 7.2, -90, { suit: 'suit-purple' }), waits(-0.1, -15.2, 20, { suit: 'suit-yellow', cross: undefined, body: { stepAside: 0.5 } }), waits(9.6, -17.2, -120),
    keeps(-FRONT + 0.4, PAVEMENT, 7.4, 90), keeps(FRONT - 0.4, PAVEMENT, -1.6, -90), keeps(-SIDES + 0.45, 0, -16, 90),
    // Those who come toward the player do so down the middle of the road.
    ...round('Passer-by', [[1.1, 0, 14], [1.1, 0, -13], [0.05, 0, -13], [0.05, 0, 14]], 10, 1.3, 0.3),
    ...round('Passer-by', [[-3.8, PAVEMENT, 19], [-3.8, PAVEMENT, -11]], 3, 1.2, 0.2),
    ...round('Passer-by', [[3.8, PAVEMENT, 18], [3.8, PAVEMENT, -11]], 3, 1.25, 0.6),
    ...[0, 1, 2, 3].map((i) => {
      const a = (i * Math.PI) / 2 + 0.5;
      return person('Child', [KIDS[0] + 1.7 * Math.sin(a), 0, KIDS[1] + 1.7 * Math.cos(a)], (a * 180) / Math.PI + 180, { suit: 'suit-orange', child: true });
    }),
    person('Child', [1.2, 0, 7.2], 200, { suit: 'suit-orange', child: true, way: { points: [[-2.4, 0, -2.4], [0.4, 0, -6], [1.6, 0, -1.6]], speed: 1.9, loop: true } }),
    person('Guard', [GATE[0], 0, GATE[1]], 0, { suit: 'suit-black', body: { givesWay: false } }),
  ];
}

// ---- animals -----------------------------------------------------------------------------

/** An animal's file has its origin between its feet. */
const animal = (name: string, assetId: string, at: Vec3, yaw: number, body: { radius: number; height: number } & Record<string, unknown>, way?: Who['way'] & { readonly turn: number }): Command => {
  const { radius, height, ...rest } = body;
  return model(name, assetId, 'hides', at, {
    characterBody: { capsule: { radius, height, offset: [0, height / 2] }, impactSpeed: FELT, impactSound: 'thump', ...rest },
    animator: { controller: assetId, randomStart: true },
    ...(way !== undefined ? { patrol: { mode: 'waypoints', waypoints: way.points, loop: true, speed: way.speed, wait: 0 }, faceMovement: { mode: 'velocity', turnSeconds: way.turn } } : {}),
  }, { rotation: turned(yaw), tags: ['movable'] });
};
const COW = { radius: 0.36, height: 1.5, length: 2.3, weight: 600 };
const DOG = { radius: 0.17, height: 0.7, length: 1, weight: 30 };
const HEN = { radius: 0.12, height: 0.4, weight: 2.5, stepAside: 0.6 };

const animals = (): Command[] => [
  animal('Cow', 'cow', [2.15, 0, -9.4], 78, COW),
  animal('Cow', 'cow', [8.4, 0, -29.6], -90, COW, { points: [[-3.9, 0, 0], [-3.9, 0, 9.6], [0, 0, 9.6]], speed: 0.7, turn: 1.6 }),
  animal('Dog', 'dog', [-2.7, 0, 13], 90, DOG, { points: [[5.4, 0, -0.4], [5.6, 0, -9], [0.1, 0, -9.4]], speed: 2, turn: 0.4 }),
  animal('Dog', 'dog', [-9.6, 0, -27.5], 130, DOG),
  ...([[7.4, -14.6, 40], [8.7, -15.3, 200], [8.0, -16.4, 300], [9.5, -14.3, 120], [6.9, -15.9, 250]] as const).map(([x, z, yaw]) => animal('Hen', 'hen', [x, 0, z], yaw, HEN)),
  animal('Hen', 'hen', [9.9, 0, -18.6], 180, HEN, { points: [[0, 0, -4], [-1.6, 0, -4.6], [-1.6, 0, 0.5]], speed: 0.6, turn: 0.4 }),
];

// ---- the player --------------------------------------------------------------------------

/** The character's origin is its middle. */
export const START: Vec3 = [0, STANDS, 16];

/** Neither they nor their camera are kept through a reload: starting the street over puts them back too. */
const player = (): Command[] => [
  {
    op: 'createEntity',
    args: {
      sceneId: SCENE, kind: 'model', name: 'Player', model: { asset: { assetId: CHARACTER } }, transform: { position: START },
      components: { controller: { acceleration: 14, deceleration: 18, turnSpeed: 540 }, animator: { controller: 'player' }, materials: { mat_Character: 'suit-blue' } },
    },
    ref: 'player',
  },
  { op: 'setBehaviorProperties', args: { entityId: '$ref:player', behaviorId: 'street', values: {} } },
  object('Spawn', START, { playerSpawn: { yaw: 180 } }),
  object('Follow camera', [START[0], 3, START[2] + 5], { virtualCamera: { rig: 'follow', target: '$ref:player', targetOffset: [0, 0.45, 0], distance: 5, minDistance: 1.5, maxDistance: 14, pitch: 17, yawAction: 'look', damping: 0.12, fovY: 52, priority: 10 } }),
];

/** Every object of the street. */
export const street = (): Command[] => [...ground(), ...houses(), ...things(), ...people(), ...animals(), ...player()];
