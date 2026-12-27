/**
 * The houses of the street: bays of a door, a shop or a window under a tiled
 * roof, all painted from one picture of sixteen fields. A second picture of
 * the same fields says what glows when there is light within. Where a door is
 * the wall is open, with room behind it: the door itself is a model of its
 * own, so that it can swing.
 */
import { MADE_BY, Model, PAINTED, type Paint } from './mesh.mts';
import { drawn, hash, lit, mixed, noise, wood, type Rgb } from './paint.mts';
import type { Vec3 } from '../../starter-motion/tools/math.mts';

// ---- the picture -------------------------------------------------------------------------

const SIDE = 1024;
const FIELD = SIDE / 4;
/** Round each field, what is in it goes on for this many pixels: a small picture of a far house mixes neighbours. */
const GUTTER = 14;
const PLASTERS: readonly Rgb[] = [[226, 200, 150], [214, 156, 126], [190, 202, 204]];
const SHUTTERS: readonly Rgb[] = [[78, 116, 92], [96, 104, 128], [150, 72, 56]];
const BAYS = ['window', 'door', 'shop', 'plain'] as const;
const PARTS = ['red tiles', 'grey tiles', 'bricks', 'timber'] as const;
export type Bay = (typeof BAYS)[number];
const at = (column: number, row: number): Paint => ({ from: [(column * FIELD + GUTTER) / SIDE, (row * FIELD + GUTTER) / SIDE], to: [((column + 1) * FIELD - GUTTER) / SIDE, ((row + 1) * FIELD - GUTTER) / SIDE] });
const bay = (plaster: number, what: Bay): Paint => at(plaster, BAYS.indexOf(what));
const part = (what: (typeof PARTS)[number]): Paint => at(3, PARTS.indexOf(what));

const STONE: Rgb = [168, 162, 150];
/** The door in its field, in its pixels: how wide it is, and where it begins from the left and from above. */
const LEAF = { wide: 98, left: 79, top: 59 };
const FRAME: Rgb = [240, 236, 226];
/** Inside a rectangle round (cx, cy), and how far inside its edge. */
const inside = (x: number, y: number, cx: number, cy: number, wide: number, high: number): number => Math.min(wide / 2 - Math.abs(x - cx), high / 2 - Math.abs(y - cy));

/** Glass: the sky in it, brighter toward its top, and what is dark behind it. */
const glass = (x: number, y: number, top: number, high: number): Rgb => mixed([116, 142, 166], [44, 54, 66], Math.min(1, (y - top) / high + 0.25 * noise(x / 26, y / 26, 4096)));

/** One bay of a wall, 256 pixels wide for 2.6 m: x to the right and y down from its upper left corner. */
function facade(kind: Bay, plaster: number, x: number, y: number): Rgb {
  // The same at both ends, so that a bare wall has no seams.
  const wall = lit(PLASTERS[plaster]!, 0.9 + 0.1 * noise(x / 32, y / 32, 8, 8) + 0.06 * noise(x / 4, y / 4, 64, 64));
  const shutter = SHUTTERS[plaster]!;
  if (kind === 'plain') return wall;
  // The ground floor stands on a base of stone.
  const base = (): Rgb => (y > 226 ? lit(STONE, (y < 229 ? 0.7 : 0.94) + 0.1 * noise(x / 6, y / 6, 4096)) : wall);
  if (kind === 'door') {
    const frame = inside(x, y, 128, 150, 122, 214);
    if (frame <= 0) return base();
    const door = inside(x, y, 128, 158, LEAF.wide, 198);
    if (door <= 0) return lit(STONE, frame < 2 ? 0.7 : 1.08);
    if (y < 92) return door < 4 || Math.abs(x - 128) < 2 ? FRAME : glass(x, y, 60, 60);
    if (Math.hypot(x - 164, y - 168) < 4) return [214, 178, 84];
    const board = Math.floor((x - 79) / 19.6);
    return lit(wood(y, x, shutter, 60 + board), door < 3 || (x - 79) % 19.6 < 1.6 || Math.abs(y - 96) < 3 ? 0.6 : 1.02);
  }
  if (kind === 'shop') {
    const sign = inside(x, y, 128, 44, 220, 34);
    if (sign > 0) return sign < 3 ? lit(shutter, 0.6) : wood(x, y, lit(shutter, 1.15), 71);
    const window = inside(x, y, 128, 134, 212, 128);
    if (window <= 0) return base();
    if (window < 7 || Math.abs(x - 92) < 3 || Math.abs(x - 164) < 3) return lit(shutter, window < 1.5 ? 0.6 : 1);
    // What is for sale lies behind the glass on two shelves.
    const shelf = y > 168 ? 190 : 146;
    const pile = Math.floor(x / 15);
    const thing = hash(pile, shelf);
    if (y <= shelf && y > shelf - 8 - 14 * thing && x % 15 > 2) return lit(([[206, 96, 60], [220, 178, 88], [122, 158, 86], [188, 150, 118]] as const)[Math.floor(thing * 97) % 4]!, 0.62);
    return y > shelf && y < shelf + 4 ? [96, 74, 54] : lit(glass(x, y, 74, 150), 0.86);
  }
  // Flowers on the sill, in front of the window.
  if (Math.abs(x - 128) < 50 && y > 170 && y <= 191) {
    const [i, j] = [Math.floor(x / 8), Math.floor(y / 7)];
    const bloom = hash(i, j);
    if (bloom > 0.5 && y > 173 && Math.hypot(x - i * 8 - 4, y - j * 7 - 3.5) < 3.4) return bloom > 0.8 ? [240, 204, 96] : [220, 62, 70];
    if (y > 172 + 12 * hash(i, 7)) return lit([78, 128, 66], 0.8 + 0.4 * hash(x >> 1, y >> 1));
  }
  const box = inside(x, y, 128, 200, 100, 18);
  if (box > 0) return lit([146, 96, 62], box < 2 ? 0.7 : 1);
  const window = inside(x, y, 128, 120, 92, 128);
  if (window > 0) {
    if (window < 6 || Math.abs(x - 128) < 3 || Math.abs(y - 104) < 2.5) return lit(FRAME, window < 1.5 ? 0.7 : 1);
    return glass(x, y, 56, 128);
  }
  for (const cx of [59, 197]) {
    const leaf = inside(x, y, cx, 120, 40, 132);
    if (leaf > 0) return lit(shutter, leaf < 2 ? 0.62 : leaf > 5 && Math.floor(y / 6) % 2 === 0 ? 0.8 : 1);
  }
  return wall;
}

function house(x: number, y: number): Rgb {
  const [column, row] = [Math.floor(x / FIELD), Math.floor(y / FIELD)];
  const within = (v: number): number => (((v % FIELD) - GUTTER) * FIELD) / (FIELD - 2 * GUTTER);
  // Walls, tiles and bricks go on at both ends; what stands in a wall goes on as it is at its upper and lower edge.
  const go = (v: number): number => (v + FIELD) % FIELD;
  const [px, py] = [go(within(x)), column < 3 && row < 3 ? Math.max(0, Math.min(FIELD - 1, within(y))) : go(within(y))];
  if (column < 3) return facade(BAYS[row]!, column, px, py);
  const kind = PARTS[row]!;
  if (kind === 'timber') return wood(px, py, [122, 88, 60], 80 + Math.floor(py / 64));
  if (kind === 'bricks') {
    const course = Math.floor(py / 16);
    const along = px / 32 + (course % 2) * 0.5;
    const joint = py % 16 < 2 || (along - Math.floor(along)) * 32 < 2;
    return joint ? [178, 168, 154] : lit([166, 88, 66], 0.8 + 0.35 * hash(Math.floor(along) % 8, course));
  }
  // Rows of tiles, each over the upper edge of the next one down.
  const down = Math.floor(py / 25.6);
  const across = px / 21.333 + (down % 2) * 0.5;
  const [u, v] = [across - Math.floor(across) - 0.5, (py / 25.6) % 1];
  const base: Rgb = kind === 'red tiles' ? [188, 92, 62] : [112, 118, 128];
  return lit(base, (0.82 + 0.3 * hash(Math.floor(across) % 12, down)) * (1.1 - 1.2 * u * u) * (v > 0.9 ? 0.55 : 0.86 + 0.2 * v));
}
export const houses = (): Promise<Uint8Array> => drawn(SIDE, house);

/** Light within, on a pixel of a bay: what of it is glass, brighter where the lamp is and with a curtain at the sides (black: nothing). */
function glow(kind: Bay, x: number, y: number): Rgb {
  const lamp = (cx: number, cy: number, wide: number): Rgb => lit([255, 196, 116], Math.max(0.45, 1.05 - (0.6 * Math.hypot(x - cx, y - cy)) / wide));
  if (kind === 'door') return y < 91 && inside(x, y, 128, 158, LEAF.wide, 198) > 4 && Math.abs(x - 128) > 2 ? lamp(128, 76, 60) : [0, 0, 0];
  if (kind === 'shop') return inside(x, y, 128, 134, 212, 128) > 7 && Math.abs(x - 92) > 3 && Math.abs(x - 164) > 3 && !(Math.abs((y > 168 ? 192 : 148) - y) < 4) ? lit(lamp(128, 96, 120), 0.8) : [0, 0, 0];
  if (kind !== 'window' || inside(x, y, 128, 120, 92, 128) < 6 || Math.abs(x - 128) < 3 || Math.abs(y - 104) < 2.5 || y > 170) return [0, 0, 0];
  const curtain = Math.abs(x - 128) > 24 + 6 * Math.sin(y / 30);
  return curtain ? lit([214, 126, 74], 0.62 + 0.12 * Math.sin(x * 1.3)) : lamp(128, 96, 80);
}
export const housesGlow = (): Promise<Uint8Array> => drawn(SIDE, (x, y) => {
  const [column, row] = [Math.floor(x / FIELD), Math.floor(y / FIELD)];
  const within = (v: number): number => Math.max(0, Math.min(FIELD - 1, (((v % FIELD) - GUTTER) * FIELD) / (FIELD - 2 * GUTTER)));
  return column < 3 ? glow(BAYS[row]!, within(x), within(y)) : [0, 0, 0];
});

// ---- the model ---------------------------------------------------------------------------

/** m: a bay's width, a floor's height, and how deep a house is. */
export const BAY = 2.6;
const FLOOR = 2.8;
export const DEEP = 5.2;
/** m: a doorway, in the middle of its bay, and how far one can go in. */
export const DOORWAY = { wide: (LEAF.wide / FIELD) * BAY, high: ((FIELD - LEAF.top) / FIELD) * FLOOR, deep: 1.5 };
/** A part of a field, its edges in the field's pixels. */
const cut = ({ from, to }: Paint, left: number, top: number, right: number, bottom: number): Paint => {
  const [u, v] = [(px: number) => from[0] + ((to[0] - from[0]) * px) / FIELD, (px: number) => from[1] + ((to[1] - from[1]) * px) / FIELD];
  return { from: [u(left), v(top)], to: [u(right), v(bottom)] };
};
/** m: how far the roof goes up over a metre, and out over the walls in front and at the sides. */
const PITCH = 0.9;
const EAVES = 0.4;
const VERGE = 0.12;
const THICK = 0.1;

export interface House {
  readonly name: string;
  /** What each bay of the ground floor is. */
  readonly ground: readonly Bay[];
  readonly floors: number;
  readonly plaster: number;
  readonly roof: 'red tiles' | 'grey tiles';
}
export const widthOf = (h: House): number => h.ground.length * BAY;
export const heightOf = (h: House): number => h.floors * FLOOR;
/** m: how far the middle of its doorway is to the right of its own middle, seen from outside. */
export const doorOf = (h: House): number => (h.ground.indexOf('door') + 0.5) * BAY - widthOf(h) / 2;

/** What of a house is solid: all but the room behind its door. */
export function solidOf(h: House): Record<string, unknown> {
  const [half, high, x, { wide, high: head, deep }] = [widthOf(h) / 2, heightOf(h), doorOf(h), DOORWAY];
  const from = (left: number, right: number, low: number, up: number, back: number, front: number): object => ({ type: 'box', hx: (right - left) / 2, hy: (up - low) / 2, hz: (front - back) / 2, center: [(left + right) / 2, (low + up) / 2, (back + front) / 2] });
  return { type: 'compound', shapes: [from(-half, x - wide / 2, 0, high, -deep, 0), from(x + wide / 2, half, 0, high, -deep, 0), from(x - wide / 2, x + wide / 2, head, high, -deep, 0), from(-half, half, 0, high, -DEEP, -deep)] };
}

/** The door of the houses with this plaster: its hinge at the origin, the leaf to the right of it seen from outside (+Z), its face in the wall's. */
export function doorModel(plaster: number): Uint8Array {
  const m = new Model('Door');
  const [w, h, z] = [DOORWAY.wide, DOORWAY.high, 0.05];
  const face = cut(bay(plaster, 'door'), LEAF.left, LEAF.top, LEAF.left + LEAF.wide, FIELD);
  const edge = cut(face, 8, 100, 40, 240);
  m.flat([[0, 0, 0], [w, 0, 0], [w, h, 0], [0, h, 0]], face);
  m.flat([[w, 0, -z], [0, 0, -z], [0, h, -z], [w, h, -z]], { from: [face.to[0], face.from[1]], to: [face.from[0], face.to[1]] });
  m.flat([[w, 0, 0], [w, 0, -z], [w, h, -z], [w, h, 0]], edge);
  m.flat([[0, 0, -z], [0, 0, 0], [0, h, 0], [0, h, -z]], edge);
  return m.glb(PAINTED, MADE_BY);
}

/** The bay with the door: the wall round the doorway, and the room behind it. */
function entrance(m: Model, h: House): void {
  const { wide, high, deep } = DOORWAY;
  const [x, half] = [doorOf(h), BAY / 2];
  const [left, right, field] = [x - wide / 2, x + wide / 2, bay(h.plaster, 'door')];
  m.wall([x - half, 0, 0], [half - wide / 2, 0, 0], [0, FLOOR, 0], [1, 1], () => cut(field, 0, 0, LEAF.left, FIELD));
  m.wall([right, 0, 0], [half - wide / 2, 0, 0], [0, FLOOR, 0], [1, 1], () => cut(field, LEAF.left + LEAF.wide, 0, FIELD, FIELD));
  m.wall([left, high, 0], [wide, 0, 0], [0, FLOOR - high, 0], [1, 1], () => cut(field, LEAF.left, 0, LEAF.left + LEAF.wide, LEAF.top));
  const boards = part('timber');
  m.wall([left, 0, 0], [0, 0, -deep], [0, high, 0], [1, 1], () => boards);
  m.wall([right, 0, -deep], [0, 0, deep], [0, high, 0], [1, 1], () => boards);
  m.wall([left, 0, -deep], [wide, 0, 0], [0, high, 0], [1, 1], () => boards);
  m.flat([[left, high, -deep], [right, high, -deep], [right, high, 0], [left, high, 0]], boards);
}

/** A house whose front stands over the origin and looks along +Z. */
export function houseModel(h: House): Uint8Array {
  const m = new Model(h.name);
  const [wide, high, ridge] = [widthOf(h) / 2, heightOf(h), heightOf(h) + (DEEP / 2) * PITCH];
  const bays = h.ground.length;
  const plain = bay(h.plaster, 'plain');
  m.wall([-wide, FLOOR, 0], [BAY, 0, 0], [0, FLOOR, 0], [bays, h.floors - 1], () => bay(h.plaster, 'window'));
  h.ground.forEach((what, i) => what !== 'door' && m.wall([-wide + i * BAY, 0, 0], [BAY, 0, 0], [0, FLOOR, 0], [1, 1], () => bay(h.plaster, what)));
  entrance(m, h);
  m.wall([wide, 0, -DEEP], [-BAY, 0, 0], [0, FLOOR, 0], [bays, h.floors], () => plain);
  for (const s of [1, -1] as const) {
    m.wall([s * wide, 0, s > 0 ? 0 : -DEEP], [0, 0, (-s * DEEP) / 2], [0, FLOOR, 0], [2, h.floors], () => plain);
    const top: Vec3 = [s * wide, ridge, -DEEP / 2];
    m.flat([[s * wide, high, s > 0 ? 0 : -DEEP], [s * wide, high, s > 0 ? -DEEP : 0], top, top], plain);
  }
  // The roof, a slope at a time: its tiles, what is seen of it from below, and its edges.
  const [x, out] = [wide + VERGE, DEEP / 2 + EAVES];
  const eaves = high - EAVES * PITCH;
  const [tiles, timber] = [part(h.roof), part('timber')];
  for (const s of [1, -1] as const) {
    const edge = (side: number, y: number): Vec3 => [side * x, y, -DEEP / 2 + s * out];
    const crest = (side: number, y: number): Vec3 => [side * x, y, -DEEP / 2];
    const step: Vec3 = [(s * 2 * x) / bays, 0, 0];
    const slope: Vec3 = [0, (ridge - eaves) / 2, (-s * out) / 2];
    m.wall([-s * x, eaves + THICK, edge(1, 0)[2]], step, slope, [bays, 2], () => tiles);
    m.flat([edge(s, eaves), edge(-s, eaves), crest(-s, ridge), crest(s, ridge)], timber);
    m.flat([edge(-s, eaves), edge(s, eaves), edge(s, eaves + THICK), edge(-s, eaves + THICK)], timber);
    m.flat([edge(s, eaves), crest(s, ridge), crest(s, ridge + THICK), edge(s, eaves + THICK)], timber);
    m.flat([crest(-s, ridge), edge(-s, eaves), edge(-s, eaves + THICK), crest(-s, ridge + THICK)], timber);
  }
  m.block([wide * 0.5, ridge + 0.1, -DEEP / 2 - 0.5], [0.32, 0, 0], [0, 0.75, 0], [0, 0, 0.32], part('bricks'));
  return m.glb(PAINTED, MADE_BY);
}
