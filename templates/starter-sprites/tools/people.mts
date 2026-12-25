/**
 * The starter's three people, drawn texel by texel: a head for each side they are seen from, a body and legs for each
 * step of the walk, and a coat of colours for each person. A page holds one person: the sides front, right and back as
 * rows, the pictures of a side as columns.
 */
import { Drawing, hex, type Rgba } from './drawing.mts';

/** A picture's size, in texels. 16 texels are a metre, so a person is about 1.8 m. */
export const CELL = { w: 24, h: 32 } as const;
export const TEXELS_A_METRE = 16;

export const SIDES = ['front', 'right', 'back'] as const;
export type Side = (typeof SIDES)[number];
/** The pictures of a side: two of standing, the four of a step with each foot, one in the air. */
export const PICTURES = ['stand-1', 'stand-2', 'walk-1', 'walk-2', 'walk-3', 'walk-4', 'air'] as const;
export type Picture = (typeof PICTURES)[number];

/**
 * A letter is a colour of the person's own: `o` the outline; hair `H h i`, skin `S s z`, scarf or collar `R r q`, coat
 * `C c d`, trousers `T t u`, boots `B b n`, belt `w`, each from light to dark; `e` an eye.
 */
type Coat = Readonly<Record<string, string>>;

interface Person {
  readonly id: string;
  readonly colours: Coat;
  readonly heads: Readonly<Record<Side, readonly string[]>>;
  /** A long coat covers the legs down to the boots. */
  readonly long?: boolean;
}

/* ------------------------------------------------------------- bodies --- */

/** From the chin to the hem; the arms hang in `stand`, and swing in `step` (the arm at the left of the picture forward). */
const FRONT = {
  stand: [
    '....oRrrrqo...',
    '...oRrrrrrqo..',
    '..oCqRrrqqdo..',
    '.oCccCrqcccdo.',
    '.oCoCcrqccodo.',
    '.oCoCccccdodo.',
    '.oCoCccccdodo.',
    '.oCowwwwwwodo.',
    '.osoCccccdozo.',
    '..ooCccccdoo..',
    '...oCccccdo...',
    '...oCccccddo..',
  ],
  step: [
    '....oRrrrqo...',
    '...oRrrrrrqo..',
    '..oCqRrrqqdo..',
    '.oCccCrqccddo.',
    '.oCoCcrqccodo.',
    'oCcoCccccdodo.',
    'oCcoCccccdozo.',
    'oCdowwwwwwoo..',
    'ossoCccccdo...',
    '.oooCccccdo...',
    '...oCccccdo...',
    '...oCccccddo..',
  ],
} as const;

const BACK = {
  stand: [
    '....oRrrrqo...',
    '...oRrrrrrqo..',
    '..oCqrrrrqdo..',
    '.oCccqRrqccdo.',
    '.oCocCRrqdodo.',
    '.oCoCcRrcdodo.',
    '.oCoCcrqcdodo.',
    '.oCowwwwwwodo.',
    '.osoCccccdozo.',
    '..ooCccccdoo..',
    '...oCccccdo...',
    '...oCccccddo..',
  ],
  step: [
    '....oRrrrqo...',
    '...oRrrrrrqo..',
    '..oCqrrrrqdo..',
    '.oCccqRrqccdo.',
    '.oCocCRrqdodo.',
    'oCcoCcRrcdodo.',
    'oCcoCcrqcdozo.',
    'oCdowwwwwwoo..',
    'ossoCccccdo...',
    '.oooCccccdo...',
    '...oCccccdo...',
    '...oCccccddo..',
  ],
} as const;

/** Seen from its right: the near arm hangs, swings forward, swings back. */
const RIGHT = {
  stand: [
    '....oRrrqo....',
    '...oRrrrrqo...',
    '..oqRrrrrqo...',
    '..oCCccccdo...',
    '.oCcoCcododo..',
    '.oCcoCcododo..',
    '.oCcoCcododo..',
    '.owwoCcodwwo..',
    '.oCcoszodcdo..',
    '.oCccoocccdo..',
    '.oCcccccccdo..',
    '.oCccccccddo..',
  ],
  forward: [
    '....oRrrqo....',
    '..ooRrrrrqo...',
    '.oqqRrrrrqo...',
    '..oCCccccdo...',
    '.oCccoCcoodo..',
    '.oCcccoCcodo..',
    '.oCccccoCcoo..',
    '.owwwwwwoCcso.',
    '.oCcccccdooso.',
    '.oCccccccdoo..',
    '.oCcccccccdo..',
    '.oCccccccddo..',
  ],
  behind: [
    '....oRrrqo....',
    '...oRrrrrqo...',
    '..oqRrrrrqo...',
    '..oCCccccdo...',
    '.oCooCcccddo..',
    'oCcoCccccddo..',
    'oCooCccccddo..',
    'osowwwwwwwwo..',
    '.ooCccccccdo..',
    '..oCccccccdo..',
    '.oCcccccccdo..',
    '.oCccccccddo..',
  ],
} as const;

/* --------------------------------------------------------------- legs --- */

/** From the hem to the ground, by picture. `ahead`: the foot at the left of the picture is the one in front. */
const LEGS = {
  front: {
    stand: [
      '...oTtuoTtuo..',
      '...oTtuoTtuo..',
      '...oTtuoTtuo..',
      '...oTtuoTtuo..',
      '...oBbnoBbno..',
      '..oBbbnoBbbno.',
      '..oBbbnoBbbno.',
      '..oooooooooo..',
    ],
    ahead: [
      '...oTtuoTuuo..',
      '...oTtuoTuuo..',
      '...oTtuouuuo..',
      '...oTtuonnno..',
      '...oBbnobbno..',
      '..oBbbnoooo...',
      '..oBbbno......',
      '..ooooo.......',
    ],
    under: [
      '...oTtuoTtuo..',
      '...oTtuoTtuo..',
      '...oTtuouuuo..',
      '...oTtuobnno..',
      '...oBbnobbno..',
      '..oBbbnooooo..',
      '..oBbbno......',
      '..ooooo.......',
    ],
  },
  right: {
    stand: [
      '...oTttuuo....',
      '...oTttuuo....',
      '...oTttuuo....',
      '...oTttuuo....',
      '...oBbbnno....',
      '...oBbbbnno...',
      '...oBbbbbno...',
      '...ooooooo....',
    ],
    ahead: [
      '..oTtuooTtuo..',
      '..oTuo.oTtuo..',
      '.ouuo...oTtuo.',
      '.ouuo...oTtuo.',
      'onnno...oBbbno',
      'onnno...oBbbbn',
      '.onno....ooooo',
      '..oo..........',
    ],
    under: [
      '...oTttuuo....',
      '...oTttuuo....',
      '...oTtuouuo...',
      '...oTtuonno...',
      '...oBbnonno...',
      '...oBbbnoo....',
      '...oBbbbno....',
      '...oooooo.....',
    ],
  },
} as const;

/* -------------------------------------------------------------- heads --- */

const WALKER: Person = {
  id: 'walker',
  colours: {
    o: '#2a1a2e', H: '#b9764a', h: '#8f5136', i: '#5f3230', S: '#ffd9b0', s: '#eeb58a', z: '#c4805f', e: '#33202e',
    R: '#f26a4f', r: '#cf3f3f', q: '#8f2a3f', C: '#5a9bb0', c: '#3a7391', d: '#2a4f70', w: '#c79a5a',
    T: '#7b6a72', t: '#5c4c58', u: '#403442', B: '#94603f', b: '#6d4233', n: '#472a2a',
  },
  heads: {
    front: [
      '....oooooo....',
      '..ooHHHHHhoo..',
      '.oHHHhHHhhhio.',
      '.oHHhhhhhhhio.',
      'oHhhhhhhhhhhio',
      'oHhhhShhhshhio',
      'ohhhSssSsszhio',
      'oihsseSssezhio',
      '.oisseSssesio.',
      '.ozsssSssszzo.',
      '..ozSssssszo..',
      '...oozzzzoo...',
    ],
    right: [
      '....oooooo....',
      '..ooHHHHHhoo..',
      '.oHHHhhHHhhho.',
      '.oHhhhhhhhhhho',
      'oHhhhhhhhhhhho',
      'ohhhhhhhhShhso',
      'ohhhhhihSssSo.',
      'oihhhizsSsesso',
      '.oihiszssseso.',
      '.oiiizsssssso.',
      '..ooizzssszo..',
      '....oozzzoo...',
    ],
    back: [
      '....oooooo....',
      '..ooHHHHHhoo..',
      '.oHHHhHHhhhio.',
      '.oHHhhhhhhhio.',
      'oHhhhhhhhhhhio',
      'oHhhhhhhhhhhio',
      'ohhhhhhhhhhhio',
      'oihhhhhhhhhiio',
      '.oihhhhhhhiio.',
      '.oiihhihhiiio.',
      '..oiihiihiio..',
      '...ooziizoo...',
    ],
  },
};

const KEEPER: Person = {
  id: 'keeper',
  long: true,
  colours: {
    o: '#251a2c', H: '#e8e0d4', h: '#bdb4b4', i: '#857d8c', S: '#f6cfa8', s: '#dca27c', z: '#ac6f58', e: '#2c1c2a',
    R: '#e8d9a8', r: '#c2a974', q: '#8a7350', C: '#8a6fa8', c: '#654d86', d: '#453463', w: '#b98a4c',
    T: '#6a6276', t: '#4e465c', u: '#373045', B: '#6b5a58', b: '#4c3f42', n: '#332a30',
  },
  heads: {
    front: [
      '..............',
      '....oooooo....',
      '..ooSSSSszoo..',
      '.oSSSSsssszzo.',
      '.oSSssssssszo.',
      'oHSssssssszzio',
      'oHhhhsssshhhio',
      'ohiseesseesiio',
      '.ohssszsssiio.',
      '.oHhHHhhHhhio.',
      '..oHHhhhhhio..',
      '...oHHhhhio...',
    ],
    right: [
      '..............',
      '....oooooo....',
      '..ooSSSSszoo..',
      '.oSSSSsssszzo.',
      '.oSssssssssso.',
      'oHhhsssssssszo',
      'oHhhhhssshhho.',
      'ohhhhiszseesso',
      '.oihhiszssssso',
      '.oiihhHhHHhho.',
      '..ooihHhhhhio.',
      '....oohhhhio..',
    ],
    back: [
      '..............',
      '....oooooo....',
      '..ooSSSSszoo..',
      '.oSSSSsssszzo.',
      '.oSSssssssszo.',
      'oHHhhhhhhhhhio',
      'oHhhhhhhhhhhio',
      'ohhhhhhhhhhiio',
      '.ohhhhhhhhiio.',
      '.oihhhhhhiiio.',
      '..oiihhhiiio..',
      '...oziiiizo...',
    ],
  },
};

const GARDENER: Person = {
  id: 'gardener',
  long: true,
  colours: {
    o: '#2b1b26', H: '#f6dc8a', h: '#d8ac58', i: '#9a7038', S: '#d99a6c', s: '#b87450', z: '#8a4f3e', e: '#2a1820',
    R: '#f4efe0', r: '#d2c8bc', q: '#948a90', C: '#8fb25c', c: '#658a48', d: '#456340', w: '#e2d3b0',
    T: '#8a6a52', t: '#684c40', u: '#483230', B: '#8a5a44', b: '#653e34', n: '#432828',
  },
  heads: {
    front: [
      '.....oooo.....',
      '....oHHhio....',
      '...oHHhhhio...',
      '..oHHHhhhhio..',
      'ooHHhhhhhhhioo',
      'HHHhhhhhhhhhhi',
      'oiiiiiiiiiiiio',
      '.onbzesseznno.',
      '.onbSesseznno.',
      '.onbSssssznno.',
      '.onnzSsszznno.',
      '..onozzzzono..',
    ],
    right: [
      '.....oooo.....',
      '....oHHhio....',
      '...oHHhhhio...',
      '..oHHHhhhhio..',
      'ooHHhhhhhhhioo',
      'HHHhhhhhhhhhhi',
      'oiiiiiiiiiiiio',
      '.onnnzssSseso.',
      '.obnnzssssesso',
      '.obbnnssssso..',
      '..obnnzzsszo..',
      '..obnoozzoo...',
    ],
    back: [
      '.....oooo.....',
      '....oHHhio....',
      '...oHHhhhio...',
      '..oHHHhhhhio..',
      'ooHHhhhhhhhioo',
      'HHHhhhhhhhhhhi',
      'oiiiiiiiiiiiio',
      '.obnnnbnnnnno.',
      '.obbnnbbnnnno.',
      '.onbbnnbbnnno.',
      '..onbbnnbnno..',
      '...oonbbnoo...',
    ],
  },
};

export const PEOPLE: readonly Person[] = [WALKER, KEEPER, GARDENER];

/* ----------------------------------------------------------- pictures --- */

const flipped = (rows: readonly string[]): string[] => rows.map((r) => [...r].reverse().join(''));
/** The far leg is the darker one: with the other foot in front the two change colour. */
const legsChanged = (rows: readonly string[]): string[] => rows.map((r) => [...r].map((c) => ({ T: 'u', t: 'u', B: 'n', b: 'n', u: 't', n: 'b' })[c] ?? c).join(''));

/** What a picture is put together from: how far the body is lifted, the body's rows and the legs'. */
function partsOf(side: Side, picture: Picture): { up: number; breath: number; body: readonly string[]; legs: readonly string[] } {
  const bodies = side === 'back' ? BACK : FRONT;
  const other = picture === 'walk-3' || picture === 'walk-4';
  if (picture === 'stand-1' || picture === 'stand-2') {
    return { up: 0, breath: picture === 'stand-2' ? 1 : 0, body: side === 'right' ? RIGHT.stand : bodies.stand, legs: side === 'right' ? LEGS.right.stand : LEGS.front.stand };
  }
  const passing = picture === 'walk-2' || picture === 'walk-4';
  const up = passing ? 1 : 0;
  if (side === 'right') {
    const legs = passing ? LEGS.right.under : LEGS.right.ahead;
    return { up, breath: 0, body: passing ? RIGHT.stand : other || picture === 'air' ? RIGHT.forward : RIGHT.behind, legs: other ? legsChanged(legs) : legs };
  }
  // From the front and the back the other step is the same one, the other way round.
  const turn = (rows: readonly string[]): readonly string[] => (other ? flipped(rows) : rows);
  return { up, breath: 0, body: passing ? bodies.stand : turn(bodies.step), legs: turn(passing ? LEGS.front.under : LEGS.front.ahead) };
}

const HEAD_ROW = 1;
const BODY_ROW = 12;
const LEGS_ROW = 24;
const LEFT = 5;

/** A long coat: its skirt from the belt to the boots, in the place of the trousers. */
function skirt(d: Drawing, side: Side, picture: Picture, x: number, y: number, up: number): void {
  const swing = picture === 'walk-1' || picture === 'air' ? -1 : picture === 'walk-3' ? 1 : 0;
  const [from, to] = side === 'right' ? [1, 11] : [2, 11];
  const last = 5 + up;
  for (let row = 0; row < last; row += 1) {
    const wide = row > 2 ? 1 : 0;
    const shift = row > 2 ? swing : 0;
    const [a, b] = [from - wide + shift, to + wide + shift];
    for (let c = a; c <= b; c += 1) {
      const edge = c === a || c === b || row === last - 1;
      const share = (c - a) / (b - a);
      d.set(x + c, y + row, edge ? 'o' : share < 0.3 ? 'C' : share < 0.72 ? 'c' : 'd');
    }
  }
}

/** One picture of a person, its feet on the bottom row, in the middle. */
export function picture(person: Person, side: Side, name: Picture): Drawing {
  const d = new Drawing(CELL.w, CELL.h);
  const p = partsOf(side, name);
  d.stamp(p.legs, LEFT, LEGS_ROW);
  // Lifted, the hem no longer reaches the legs: they go on under it.
  if (p.up > 0) d.stamp(p.legs.slice(0, 1), LEFT, LEGS_ROW - p.up);
  if (person.long === true) skirt(d, side, name, LEFT, LEGS_ROW - p.up, p.up);
  d.stamp(p.body, LEFT, BODY_ROW - p.up);
  d.stamp(person.heads[side], LEFT, HEAD_ROW - p.up + p.breath);
  return d;
}

/** A person's page: a row a side, a column a picture. */
export function page(person: Person): { w: number; h: number; rgba: Uint8Array } {
  const w = CELL.w * PICTURES.length;
  const h = CELL.h * SIDES.length;
  const rgba = new Uint8Array(w * h * 4);
  const colours: Record<string, Rgba> = Object.fromEntries(Object.entries(person.colours).map(([k, v]) => [k, hex(v)]));
  SIDES.forEach((side, row) => PICTURES.forEach((name, col) => picture(person, side, name).draw(rgba, w, col * CELL.w, row * CELL.h, colours)));
  return { w, h, rgba };
}
