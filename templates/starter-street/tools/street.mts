/**
 * The street, as the commands that make it: houses along a road that opens
 * into a square, and what lies and stands about in it. Who lives there and
 * what they do all day is in `town.mts`.
 *
 * The road runs along Z, the square at its far end (-Z); the player starts at
 * the near end and looks down the road. Metres; what stands on a pavement is
 * its height higher.
 */
import { BAY, DEEP, DOORWAY, doorOf, heightOf, solidOf, widthOf, type House } from './houses.mts';
import { CHARACTER } from '../../../packs/townspeople/tools/pieces.mts';
import { AS_RECORDED, box, object, turned, type Command, type Vec3 } from '../../starter-motion/tools/pieces.mts';

export const SCENE = 'scene-main';

type Quat = ReturnType<typeof turned>;
export const folder = (name: string, ref: string): Command => ({ op: 'createEntity', args: { sceneId: SCENE, kind: 'folder', name }, ref });
/** Objects made by one command, which is many times quicker than one each; they name each other as they would then. */
export function together(commands: readonly Command[]): Command {
  const here = new Set(commands.map((c) => `$ref:${c.ref}`));
  const entities = commands.map(({ args: { sceneId: _scene, parentId, ...args }, ref }) => ({
    ...args,
    ...(typeof parentId === 'string' ? { parentId: here.has(parentId) ? parentId.slice('$ref:'.length) : parentId } : {}),
    ...(ref !== undefined ? { ref } : {}),
  }));
  return { op: 'createEntities', args: { sceneId: SCENE, entities } };
}
/** An object that others name, a model or an empty one. */
export const piece = (name: string, { ref, parent, at, yaw = 0, model: assetId, components = {}, more = {} }: { ref: string; parent: string; at: Vec3; yaw?: number; model?: string; components?: Record<string, unknown>; more?: Record<string, unknown> }): Command => ({
  op: 'createEntity',
  args: { sceneId: SCENE, kind: assetId === undefined ? 'group' : 'model', name, parentId: `$ref:${parent}`, ...(assetId !== undefined ? { model: { asset: { assetId } } } : {}), transform: { position: at, ...(yaw !== 0 ? { rotation: turned(yaw) } : {}) }, components, ...more },
  ref,
});

// ---- houses and ground -------------------------------------------------------------------

/** From the middle of the road to the kerb, and to the houses. */
export const KERB = 3.2;
export const FRONT = 6.2;
export const PAVEMENT = 0.12;
/** Where the road begins and opens into the square, how far the square goes, and how wide it is from its middle. */
const NEAR = 13 * BAY - 12;
const SQUARE = -12;
export const FAR = SQUARE - 8 * BAY;
export const SIDES = FRONT + DEEP;
/** How high the ground is somewhere. */
export const floorAt = (x: number, z: number): number => (Math.abs(x) > KERB && z > SQUARE ? PAVEMENT : 0);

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

/** A front door: its objects, the middle of its doorway on the ground before it, and which way it faces (degrees). */
export interface Door {
  readonly ref: string;
  readonly house: string;
  readonly leaf: string;
  readonly shuts: string;
  readonly at: Vec3;
  readonly yaw: number;
}

/** A row of houses from `from` on along `way`, their fronts turned by `yaw`; a number is a gap of so many metres. */
function row(name: string, from: readonly [x: number, z: number], way: readonly [x: number, z: number], yaw: number, kinds: readonly (Kind | number)[], doors: Door[]): Command[] {
  let at = 0;
  return kinds.flatMap((kind, i): Command[] => {
    const wide = typeof kind === 'number' ? kind : widthOf(HOUSES[kind]);
    const middle = at + wide / 2;
    at += wide;
    if (typeof kind === 'number') return [];
    const h = HOUSES[kind];
    const [ref, angle] = [`${name}-${i}`, (yaw * Math.PI) / 180];
    const [x, z] = [from[0] + way[0] * middle, from[1] + way[1] * middle];
    const [doorX, doorZ] = [x + doorOf(h) * Math.cos(angle), z - doorOf(h) * Math.sin(angle)];
    // What stands on a pavement begins that much higher, but the door goes down to the house's own floor.
    const y = floorAt(doorX, doorZ);
    const door: Door = { ref: `${ref}-door`, house: ref, leaf: `${ref}-leaf`, shuts: `${ref}-shuts`, at: [doorX, y, doorZ], yaw };
    doors.push(door);
    const wears = { materials: { '*': 'houses' } };
    return [
      piece(h.name, { ref, parent: 'houses', at: [x, 0, z], yaw, model: `house-${kind}`, components: { ...wears, collider: { shape: solidOf(h) } }, more: { static: true } }),
      piece('Front door', { ref: door.ref, parent: 'houses', at: door.at, yaw }),
      piece('Door', { ref: door.leaf, parent: door.ref, at: [-DOORWAY.wide / 2, -y, -0.01], model: `door-${h.plaster}`, components: wears }),
      piece('Keeps others out', { ref: door.shuts, parent: door.ref, at: [0, DOORWAY.high / 2 - y, -0.06], components: { collider: { shape: { type: 'box', hx: DOORWAY.wide / 2, hy: DOORWAY.high / 2, hz: 0.06 } } } }),
    ];
  });
}

/** Boards across the opening between two houses, and the beam over them. */
const gate = (name: string, x: number, z: number): Command[] => [box(name, [x, 0, z], [2, 2.7, 0.16], 'boards'), box(`${name} beam`, [x, 2.7, z], [2, 0.5, 0.5], 'beam')];

function ground(): Command[] {
  const long = NEAR - SQUARE;
  // The pavement goes on behind the front doors.
  const back = FRONT + DOORWAY.deep;
  const pavement = (s: 1 | -1, name: string): Command[] => [
    box(`${name} pavement`, [s * ((KERB + back) / 2 + 0.1), 0, SQUARE + long / 2], [back - KERB - 0.2, PAVEMENT, long], 'slabs'),
    box(`${name} kerb`, [s * (KERB + 0.1), 0, SQUARE + long / 2], [0.2, PAVEMENT + 0.01, long], 'kerb'),
  ];
  return [box('Ground', [0, -1, (NEAR + FAR) / 2], [2 * (SIDES + 1), 1, NEAR - FAR + 2], 'setts'), ...pavement(-1, 'Left'), ...pavement(1, 'Right')];
}

/** The houses, and the front doors in them that lead somewhere (one is behind the ramp). */
export function houses(): { readonly make: Command; readonly doors: readonly Door[] } {
  const doors: Door[] = [];
  const make = together([
    folder('Houses', 'houses'),
    ...row('left', [-FRONT, NEAR], [0, -1], 90, ['a', 'b', 'c', 'd', 'e'], doors),
    ...row('right', [FRONT, NEAR], [0, -1], -90, ['f', 'e', 'd', 'a', 'c'], doors),
    ...row('square-left', [-SIDES, SQUARE], [0, -1], 90, ['e', 'f', 'a'], doors),
    ...row('square-right', [SIDES, SQUARE], [0, -1], -90, ['c', 'b', 'e'], doors),
    ...row('far', [-SIDES, FAR], [1, 0], 0, ['c', 'b', 2, 'e'], doors),
    ...row('near', [-FRONT, NEAR], [1, 0], 180, ['d', 2, 'b'], doors),
    ...gate('Gate', GATE[0], FAR - 0.1),
    ...gate('Near gate', 0, NEAR + 0.1),
  ]);
  return { make, doors: doors.filter((d) => Math.abs(d.at[0] - RAMP.x) > 2.5 || d.at[2] > RAMP.foot) };
}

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

/** m: how deep a stall's counter is from its middle to its edges. */
const COUNTER = 0.5;
/** The stalls: their middles, and to which side their counters face (1: +X). There is room behind them for who keeps them. */
export const STALLS: readonly { readonly at: Vec3; readonly side: 1 | -1 }[] = [
  { at: [-4.7, PAVEMENT, 7.4], side: 1 },
  { at: [4.7, PAVEMENT, -2.6], side: -1 },
  { at: [-SIDES + 1.5, 0, -16], side: 1 },
];
/** A stall with two boxes on it. */
function stall({ at: [x, y, z], side }: (typeof STALLS)[number]): Command[] {
  return [
    model('Stall', 'stall', 'things', [x, y, z], { collider: { shape: { type: 'box', hx: 1.2, hy: 0.45, hz: COUNTER, center: [0, 0.45, 0] } } }, { rotation: turned(side * 90), static: true }),
    ...[-0.75, 0.75].map((along) => crate('Small crate', [x + side * 0.1, y + 0.9, z + along], 0.36, 5)),
  ];
}

const things = (): Command[] => [
  ...ramp(),
  ...barrels(),
  ...stack(-1.95, 11, 4, 0.6),
  ...stack(8.6, SQUARE - 0.8, 3, 0.6),
  crate('Heavy crate', [-4.2, 0, -21], 1.1, 400),
  ...STALLS.flatMap(stall),
  // Beside the stalls, on end.
  ...([[-5.6, PAVEMENT, 5.7], [-4.8, PAVEMENT, 5.55], [5.6, PAVEMENT, -4.5], [4.75, PAVEMENT, -4.6], [-SIDES + 0.8, 0, -18.3]] as const).map(([x, y, z]) => model('Barrel', 'barrel', 'things', [x, y + BARREL.high / 2, z], { collider: { shape: BARREL_SHAPE }, physicsBody: { mass: 45, impactSound: 'barrel-knock' } }, { tags: ['movable'] })),
  model('Ball', 'ball', 'ball', [KIDS[0] + 0.3, BALL, KIDS[1]], { collider: { shape: { type: 'sphere', radius: BALL } }, physicsBody: { mass: 0.6, bounce: 0.7, friction: 1, spinDrag: 0.3, impactSound: 'ball-knock' } }, { tags: ['movable'] }),
];

/** Where the guard stands, before the gate at the far end, and where the children play. */
export const GATE = [2.6, FAR + 0.75] as const;
export const KIDS = [-6.8, -23.5] as const;

// ---- animals -----------------------------------------------------------------------------

/** Where an animal goes: points from where it starts, round and round, and how many seconds a turn takes it. */
interface Way {
  readonly points: readonly Vec3[];
  readonly speed: number;
  readonly turn: number;
}
/** Walking into it only moves it; from this speed on it is a bump it feels (m/s), and one that is heard. */
const FELT = 2.5;
/** An animal's file has its origin between its feet. */
const animal = (name: string, assetId: string, at: Vec3, yaw: number, body: { radius: number; height: number } & Record<string, unknown>, way?: Way): Command => {
  const { radius, height, ...rest } = body;
  return model(name, assetId, 'hides', at, {
    characterBody: { capsule: { radius, height, offset: [0, height / 2] }, impactSpeed: FELT, impactSound: 'town-bump', ...rest },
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

/** The character's origin is its middle: this much over the ground it stands on. */
const STANDS = 0.91;
export const START: Vec3 = [0, STANDS, 16];

/** Neither they nor their camera are kept through a reload: starting the street over puts them back too. */
const player = (): Command[] => [
  {
    op: 'createEntity',
    args: {
      sceneId: SCENE, kind: 'model', name: 'Player', model: { asset: { assetId: CHARACTER } }, transform: { position: START },
      components: { controller: { ...AS_RECORDED }, animator: { controller: 'player' }, materials: { mat_Character: 'suit-blue' } },
    },
    ref: 'player',
  },
  // What it throws: it is put away until then.
  {
    op: 'createEntity',
    args: {
      sceneId: SCENE, kind: 'box', name: 'Firecracker', box: { size: [0.05, 0.16, 0.05] }, transform: { position: [START[0], 0.1, START[2] + 3] },
      components: { materials: { '*': 'firecracker' }, collider: { shape: { type: 'box', hx: 0.025, hy: 0.08, hz: 0.025 } }, physicsBody: { mass: 0.08, bounce: 0.35, friction: 0.9 } },
    },
    ref: 'firecracker',
  },
  object('Spawn', START, { playerSpawn: { yaw: 180 } }),
];

/** Every object of the street but its houses and its people. */
export const street = (): Command[] => [
  together([...ground(), ...things(), ...animals(), ...player()]),
  { op: 'setBehaviorProperties', args: { entityId: '$ref:player', behaviorId: 'street', values: { firecracker: '$ref:firecracker' } } },
  object('Follow camera', [START[0], 3, START[2] + 5], { virtualCamera: { rig: 'follow', target: '$ref:player', targetOffset: [0, 0.45, 0], distance: 5, minDistance: 1.5, maxDistance: 14, pitch: 17, yawAction: 'look', damping: 0.12, fovY: 52, priority: 10 } }),
];
