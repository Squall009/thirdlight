/**
 * Who lives in the street and what they do all day: copies of the prefabs of
 * the Townspeople pack, and the places they go to. Everybody's day is a line
 * of text on them; every front door is somebody's home.
 */
import { STANDS } from '../../../packs/townspeople/tools/pieces.mts';
import { FAR, FRONT, GATE, KERB, KIDS, SCENE, SIDES, STALLS, floorAt, folder, houses, type Door } from './street.mts';
import { turned, type Command, type Vec3 } from '../../starter-motion/tools/pieces.mts';

type Json = Record<string, unknown>;

interface Copied {
  readonly name: string;
  readonly parent: string;
  readonly at: Vec3;
  readonly yaw?: number;
  readonly size?: number;
  /** What its script has other than the prefab's. */
  readonly values?: Json;
}
/** A copy of a prefab of the pack. */
const copy = (prefabId: string, { name, parent, at, yaw = 0, size = 1, values = {} }: Copied, ref?: string): Command => ({
  op: 'instantiatePrefab',
  args: {
    prefabId, name, sceneId: SCENE, parentId: `$ref:${parent}`, transform: { position: at, rotation: turned(yaw), ...(size !== 1 ? { scale: [size, size, size] } : {}) },
    ...(Object.keys(values).length > 0 ? { overrides: Object.entries(values).map(([key, value]) => ({ key, value })) } : {}),
  },
  ...(ref !== undefined ? { ref } : {}),
});
/** One edit of several objects. */
const several = ([first, ...rest]: readonly string[]): Json => ({ entityId: `$ref:${first}`, ...(rest.length > 0 ? { entityIds: rest.map((ref) => `$ref:${ref}`) } : {}) });
const on = (x: number, z: number, up = 0): Vec3 => [x, floorAt(x, z) + up, z];

// ---- places ------------------------------------------------------------------------------

/** Where people stand together: x, z, and room for how many. */
const MEETINGS: readonly (readonly [x: number, z: number, people: number])[] = [
  [2.4, 9.6, 2], [-2.0, 6.8, 3], [2.4, 5.0, 4], [-1.9, 2.2, 2], [2.4, 0.1, 3], [-1.95, -2.9, 4], [2.4, -5.0, 2],
  [4.6, 12.4, 2], [-4.7, -6.8, 3], [4.6, 2.2, 2], [-3.4, -15.6, 3], [3.5, -17.6, 4], [-3.2, -24.6, 2], [6.2, -20.4, 2],
];
/** Benches: x, z, and which way one looks from them. */
const BENCHES: readonly (readonly [x: number, z: number, yaw: number])[] = [
  [-FRONT + 0.45, 10.1, 90], [-FRONT + 0.45, -0.2, 90], [-FRONT + 0.45, -8.9, 90], [FRONT - 0.45, 14.4, -90], [FRONT - 0.45, 4.8, -90], [FRONT - 0.45, -8.9, -90],
  [-SIDES + 0.5, -21.2, 90], [SIDES - 0.5, -17, -90], [SIDES - 0.5, -21.2, -90], [8.6, FAR + 0.5, 0],
];
/** Shop windows to look into, on the wall of a house: x, z and the way it faces. */
const WINDOWS: readonly (readonly [x: number, z: number, yaw: number])[] = [
  [-FRONT, 20.5, 90], [-FRONT, 15.3, 90], [-FRONT, 4.4, 90], [-FRONT, -10.9, 90], [FRONT, 17.9, -90], [FRONT, 2.3, -90], [FRONT, -10.9, -90], [-7.5, FAR, 0], [-SIDES, -26.4, 90], [SIDES, -27.6, -90],
];
/** Points of a stroll: along both pavements, down the road and round the square. */
const STROLLS: readonly (readonly [x: number, z: number])[] = [
  ...[[19, 19], [11.6, 11.6], [3.4, 3.4], [-3.6, -6.4], [-11, -11.4]].flatMap(([l, r]): [number, number][] => [[-3.95, l!], [3.95, r!]]),
  [0.55, 13], [0.55, 4], [0.55, -7], [-7.7, -14.7], [6.4, -15], [0.6, -20], [-8.4, -19.6], [7.6, -24.6], [-6.4, -28.6], [4.4, -28.4], [9.6, -30],
];
const SWEEPS: readonly (readonly [x: number, z: number, yaw: number])[] = [[-4.6, 13.6, 200], [-4.5, 0.2, 160], [4.6, 16.4, 180], [4.5, -7.2, 150], [-7.6, -17.4, 60], [8.4, -26.4, -120], [-4.4, -19.8, 0]];
const WAITS: readonly (readonly [x: number, z: number, yaw: number])[] = [[-2.7, 9.2, 100], [2.75, 2.6, -80], [-5.6, 4.6, 90], [5.6, 8.9, -90], [-0.1, -15.2, 20], [9.6, -19.2, -120]];
/** Lamps, and which way who lights them stands. */
const LAMPS: readonly (readonly [x: number, z: number, yaw: number])[] = [
  ...([[-1, 17], [1, 10.7], [-1, 5.0], [1, -0.4], [-1, -4.9], [1, -10.4]] as const).map(([s, z]): [number, number, number] => [s * (KERB + 0.35), z, s * 90]),
  [-6.4, -19.2, 90], [8.2, -18.2, -90], [-8.2, -29.4, 60], [6, -26.8, -60], [-6.8, -13.4, 90], [6.4, -13.2, -90],
];

/** Metres between the middle of a stall and who keeps it, and who buys there. */
const [BEHIND, BEFORE] = [1.0, 0.5];
const KEEPERS = ['stall-1', 'stall-2', 'stall-3'];

function places(): Command[] {
  const place = (name: string, what: string, [x, z, yaw]: readonly [number, number, number], values: Json = {}, ref?: string): Command => copy('town-meeting', { name, parent: 'places', at: on(x, z), yaw, values: { what, people: 1, circle: false, ...values } }, ref);
  return [
    folder('Places', 'places'),
    ...MEETINGS.map(([x, z, people], i) => {
      // Two stand closer together than four, not shoulder to shoulder.
      const out = 0.52 + 0.07 * people;
      return copy('town-meeting', { name: `Meeting point for ${people}`, parent: 'places', at: on(x, z), yaw: (i * 137) % 360, values: { people, gap: Number((2 * out * Math.sin(Math.PI / people)).toFixed(2)) } });
    }),
    ...BENCHES.map(([x, z, yaw]) => copy('town-bench', { name: 'Bench', parent: 'places', at: on(x, z), yaw })),
    ...STROLLS.map(([x, z]) => copy('town-stroll', { name: 'Stroll point', parent: 'places', at: on(x, z) })),
    ...WINDOWS.map(([x, z, yaw]) => place('Shop window', 'looks', [x * 0.9999, z, yaw], { people: 2, gap: 0.85, before: 0.95, toward: true, from: 7, to: 21 })),
    ...WAITS.map((at) => place('Place to wait', 'waits', at)),
    ...SWEEPS.map((at) => place('Dusty corner', 'sweeps', at)),
    ...STALLS.flatMap(({ at: [x, , z], side }, i) => [
      place('Behind the stall', 'works', [x - side * BEHIND, z, side * 90], {}, KEEPERS[i]),
      place('Before the stall', 'shops', [x + side * BEFORE, z, side * 90], { people: 2, gap: 0.9, before: 0.42, toward: true, needs: `$ref:${KEEPERS[i]}` }),
    ]),
    // Two have room, for when one relieves the other.
    place('Gate post', 'guards', [GATE[0], GATE[1], 0], { people: 2, gap: 1.2 }, 'gate-post'),
    place('Playground', 'plays', [KIDS[0], KIDS[1], 20], { people: 5, circle: true, gap: 2 }),
    folder('Lamps', 'lamps'),
    ...LAMPS.map(([x, z, yaw]) => copy('town-lamp', { name: 'Street lamp', parent: 'lamps', at: on(x, z), yaw })),
  ];
}

// ---- people ------------------------------------------------------------------------------

/** What somebody's day may be, and the suit of those who have it. */
interface Life {
  readonly name: string;
  readonly suits: readonly string[];
  readonly days: readonly string[];
  readonly count: number;
  readonly values?: Json;
  /** What is different in how they stand and are pushed. */
  readonly body?: Json;
  readonly size?: number;
}

const LIVES: readonly Life[] = [
  {
    name: 'Townsperson', suits: ['suit-green', 'suit-purple', 'suit-brown'], count: 23,
    days: [
      '7 talks | walks, 9 talks, 12 sits | shops | talks, 14 talks | walks | looks, 18 talks | sits, 20:30 home',
      '6:30 shops | talks, 12 talks | sits, 15 looks | talks | walks, 19 home',
      '8 talks, 11 walks | shops, 13 talks | sits, 19 walks | talks, 22 home',
      '7:30 walks, 9 talks | waits, 12:30 sits, 14 talks | looks | walks, 21 home',
      '9 talks | looks, 13 sits | walks, 15 talks, 20 walks, 22:30 home',
    ],
  },
  // They keep an eye on what comes at them.
  { name: 'Somebody who looks out', suits: ['suit-yellow'], count: 8, days: ['8 talks | walks, 12 sits | talks, 15 talks | shops, 19:30 home', '7:30 talks, 13 looks | sits, 16 talks | walks, 21:30 home'], body: { stepAside: 0.5 } },
  { name: 'Passer-by', suits: ['suit-red'], count: 10, days: ['6:30 walks, 12 walks | shops, 14 walks, 19:30 walks | looks, 21 home', '7 walks, 13 sits | walks, 16 walks | shops, 20 home'], values: { changes: 60, walks: 1.5 } },
  { name: 'Somebody with time', suits: ['suit-brown', 'suit-purple'], count: 4, days: ['8 sits, 12 home, 14 sits | talks, 19 home'], values: { walks: 1.05, runs: 2.6 } },
  { name: 'Child', suits: ['suit-orange'], count: 5, days: ['8 plays, 12 home, 13 plays, 18:30 home'], values: { walks: 1.6, runs: 3.4 }, size: 0.68, body: { weight: 30 } },
];

/** Numbers that look thrown and are the same every time. */
function dice(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

function people(doors: readonly Door[]): Command[] {
  const throws = dice(7);
  const lodgers = new Map(doors.map((d) => [d, 0]));
  /** The front door of a house near by where there is still room. */
  const homeOf = ([x, , z]: Vec3): Door => {
    const cost = (d: Door): number => Math.hypot(d.at[0] - x, d.at[2] - z) + 8 * lodgers.get(d)!;
    const home = doors.reduce((a, b) => (cost(b) < cost(a) ? b : a));
    lodgers.set(home, lodgers.get(home)! + 1);
    return home;
  };
  const everybody: { readonly ref: string; readonly suit: string; readonly body?: Json }[] = [];
  const somebody = (name: string, suit: string, at: Vec3, yaw: number, values: Json, { size = 1, body, prefab = 'town-person' }: { size?: number; body?: Json; prefab?: string } = {}): Command => {
    const ref = `person-${everybody.length + 1}`;
    everybody.push({ ref, suit, ...(body !== undefined ? { body } : {}) });
    return copy(prefab, { name, parent: 'people', at: [at[0], at[1] + STANDS * size, at[2]], yaw, size, values: { home: `$ref:${homeOf(at).ref}`, ...values } }, ref);
  };
  /** What those who have the same get by one command. */
  const shared = (component: string, of: (p: (typeof everybody)[number]) => Json | undefined): Command[] => {
    const groups = new Map<string, string[]>();
    for (const p of everybody) {
      const value = JSON.stringify(of(p));
      if (value !== undefined) groups.set(value, [...(groups.get(value) ?? []), p.ref]);
    }
    return [...groups].map(([value, refs]) => ({ op: 'setComponent', args: { ...several(refs), component, value: JSON.parse(value) as Json } }));
  };
  // Where they stand in the editor; the day puts them where they are at its hour as soon as it begins.
  const spots = MEETINGS.flatMap(([x, z, count]) => Array.from({ length: count }, (_, i): readonly [Vec3, number] => {
    const [out, turn] = [0.52 + 0.07 * count, throws() * 40 + (i * 360) / count];
    return [on(x + out * Math.sin((turn * Math.PI) / 180), z + out * Math.cos((turn * Math.PI) / 180)), turn + 180];
  }));
  const onTheWay = (i: number): readonly [Vec3, number] => [on(...STROLLS[(i * 7) % STROLLS.length]!), throws() * 360];
  let n = 0;
  return [
    folder('People', 'people'),
    copy('town-day', { name: 'Day of the town', parent: 'people', at: [0, 0, 0], values: { begins: 10, minutes: 12, jumps: 'time', hours: '7, 12, 18, 21:30', looks: '4:45 night, 6:15 dawn, 8:15 day, 16 day, 18:45 dusk, 20 dusk, 21:15 night' } }, 'day'),
    ...LIVES.flatMap(({ name, suits, days, count, values, ...more }) => Array.from({ length: count }, (_, i) => {
      const [at, yaw] = name === 'Child' ? [on(KIDS[0] + 1.7 * Math.sin(i * 1.26), KIDS[1] + 1.7 * Math.cos(i * 1.26)), i * 72 + 180] as const : name === 'Passer-by' ? onTheWay(i) : spots[(n += 1) % spots.length]!;
      return somebody(name, suits[i % suits.length]!, at, yaw, { day: days[i % days.length]!, ...values }, more);
    })),
    ...STALLS.map(({ at: [x, , z], side }, i) => somebody('Stall keeper', 'suit-white', on(x - side * BEHIND, z), side * 90, { day: '7 work, 19:30 sits | talks, 20:30 home', work: `$ref:${KEEPERS[i]}` })),
    // One stands at the gate by day, the other by night.
    ...([['Guard', '6 work, 20 home', 0.6], ['Night guard', '6 home, 20 work', 1.8]] as const).map(([name, day, x]) => somebody(name, 'suit-black', on(GATE[0] - 0.6 + x, GATE[1]), 0, { day, work: '$ref:gate-post', helps: true, greets: false, punctual: 0.1 }, { body: { givesWay: false } })),
    somebody('Street sweeper', 'suit-green', on(-4.6, 13.6), 200, {}, { prefab: 'town-sweeper' }),
    // Twelve lamps are too many for one: one does the road, one the square.
    ...([[3.95, 19], [-6.2, -22]] as const).map(([x, z]) => somebody('Lamplighter', 'suit-purple', on(x, z), 180, {}, { prefab: 'town-lamplighter' })),
    { op: 'updateEntity', args: { ...several(everybody.map((p) => p.ref)), tags: ['movable'] } },
    ...shared('materials', (p) => ({ mat_Character: p.suit })),
    ...shared('characterBody', (p) => p.body),
  ];
}

/** The houses with a script at each front door, the places, and everybody. */
export function town(): Command[] {
  const { make, doors } = houses();
  // Not all go to bed at the same time.
  const opens = doors.map((d, i): Command => ({ op: 'setBehaviorProperties', args: { entityId: `$ref:${d.ref}`, behaviorId: 'town-door', values: { leaf: `$ref:${d.leaf}`, shuts: `$ref:${d.shuts}`, house: `$ref:${d.house}`, pane: `$ref:${d.leaf}`, opens: 88, lit_from: 17.5 + ((i * 7) % 5) / 4, lit_until: 21.75 + ((i * 11) % 8) / 4 } } }));
  return [make, ...opens, ...places(), ...people(doors)];
}
