/**
 * What the course is built from: walls, containers, barriers, crates and
 * what stands about, each a model of its own to place, copy and turn in the
 * editor. A piece's origin is the middle of its underside, its front faces
 * +Z, and its colliders are the few boxes a player needs.
 *
 * Orange edges are as high as a crouched player: what is under one hides.
 */
import { scale, type Vec3 } from '../../starter-motion/tools/math.mts';
import { modelFile, moved, skinned, type Paint, type Sizes, type Skin } from './model.mts';
import { block, cut, placed, plate, rod, rounded, type Side, type Solid } from './solids.mts';
import { cushion, egg, lighter, rounded as roundedRod, surface, together, worn, type Net } from './soft.mts';
import { random } from './pictures.mts';

/** Crouched and lying down, as the player's controller is set, with room to spare over it. */
export const LOW = 1.36;
export const FLAT = 0.78;
/** The height of cover: it hides a crouched player, one that stands sees over it. */
export const COVER = 1.22;
/** The walls' height. */
export const WALL = 2.6;

export interface Box {
  readonly at: Vec3;
  readonly size: Vec3;
}
export interface Piece {
  readonly name: string;
  readonly skins: readonly Skin[];
  /** Solid to walk into and to hit (none: only to look at). */
  readonly boxes: readonly Box[];
}

/** What a viewer that does not know the project's materials shows; the names are the material slots. */
export const PAINTS: Readonly<Record<string, Paint>> = {
  wood: { color: '#d3b07c', rough: 0.8 },
  timber: { color: '#b98d58', rough: 0.85 },
  concrete: { color: '#9a9994', rough: 0.9 },
  gravel: { color: '#7f7c76', rough: 0.95 },
  canvas: { color: '#a8956e', rough: 0.95 },
  paint: { color: '#d8dad6', rough: 0.5 },
  mark: { color: '#e8762c', rough: 0.55 },
  dark: { color: '#33383d', rough: 0.5, metal: 0.4 },
  steel: { color: '#6f757a', rough: 0.4, metal: 0.8 },
  lamp: { color: '#ffffff', glow: '#fff2d8', strength: 3 },
  brass: { color: '#c79a4a', rough: 0.3, metal: 0.95 },
  streak: { color: '#000000', glow: '#ffc27a', strength: 10 },
};
/** How many metres of each its picture covers. */
export const SIZES: Sizes = { wood: [1.2, 2.4], timber: [1.2, 2.4], concrete: [4, 4], gravel: [3, 3], canvas: [0.25, 0.25], paint: [2, 2] };

const next = random(5);
const flat = (...solids: Solid[]): Solid => solids.flat();
const UP: Vec3 = [0, 1, 0];
const ACROSS: Vec3 = [1, 0, 0];
const AHEAD: Vec3 = [0, 0, 1];
/** A piece of wood, its grain along its length, cut from its own place in the picture. */
const beam = (size: Vec3, at: Vec3, paint = 'timber', bevel = 0.003, turn: Vec3 = [0, 0, 0]): Solid => {
  const long = size[0] >= size[1] && size[0] >= size[2] ? ACROSS : size[1] >= size[2] ? UP : AHEAD;
  return placed(cut(block(size, paint, bevel), long, [next() * 1.2, next() * 2.4]), at, turn);
};
const at = (y: number, box: Vec3, x = 0, z = 0): Box => ({ at: [x, y + box[1] / 2, z], size: box });

// ---- walls ----------------------------------------------------------------------------------

const PLY = 0.015;
const STUD = 0.09;
const THICK = PLY + STUD;

interface Opening { readonly from: number; readonly to: number; readonly low: number; readonly high: number }

/** A frame of studs with boards on its front, and an opening in it where there is one. */
function wall(width: number, opening?: Opening): Piece {
  const half = width / 2;
  const front = THICK / 2 - PLY / 2;
  const back = -PLY / 2;
  const o = opening;
  const solids: Solid[] = [];
  const board = (x0: number, x1: number, y0: number, y1: number): void => {
    if (x1 - x0 < 0.02 || y1 - y0 < 0.02) return;
    solids.push(beam([x1 - x0 - 0.004, y1 - y0 - 0.004, PLY], [(x0 + x1) / 2, (y0 + y1) / 2, front], 'wood', 0.0022));
    // Screws where the studs are, a hand apart.
    for (const x of [x0 + 0.03, (x0 + x1) / 2, x1 - 0.03]) {
      const n = Math.max(2, Math.round((y1 - y0) / 0.4));
      for (let i = 0; i < n; i += 1) solids.push(placed(rod([[0, 0.0045], [0.0008, 0.004]], 6, 'steel'), [x, y0 + 0.05 + ((y1 - y0 - 0.1) * i) / (n - 1), front + PLY / 2]));
    }
  };
  // Boards no wider than they are sold, their joints on a stud.
  const boards = (x0: number, x1: number, y0: number, y1: number): void => {
    const n = Math.max(1, Math.ceil((x1 - x0) / 1.21));
    for (let i = 0; i < n; i += 1) board(x0 + ((x1 - x0) * i) / n, x0 + ((x1 - x0) * (i + 1)) / n, y0, y1);
  };
  if (o === undefined) boards(-half, half, 0, WALL);
  else {
    boards(-half, o.from, 0, WALL);
    boards(o.to, half, 0, WALL);
    boards(o.from, o.to, 0, o.low);
    boards(o.from, o.to, o.high, WALL);
  }
  const studs = [-half + 0.0225, ...Array.from({ length: Math.round(width / 0.6) - 1 }, (_, i) => -half + (i + 1) * 0.6), half - 0.0225];
  for (const x of studs) {
    if (o !== undefined && x > o.from - 0.02 && x < o.to + 0.02) {
      if (o.low > 0.1) solids.push(beam([0.045, o.low - 0.09, STUD], [x, o.low / 2, back]));
      if (o.high < WALL - 0.1) solids.push(beam([0.045, WALL - o.high - 0.09, STUD], [x, (WALL + o.high) / 2, back]));
    } else solids.push(beam([0.045, WALL - 0.09, STUD], [x, WALL / 2, back]));
  }
  const plates = (y: number, x0: number, x1: number): Solid => beam([x1 - x0, 0.045, STUD], [(x0 + x1) / 2, y, back]);
  solids.push(plates(WALL - 0.0225, -half, half));
  if (o === undefined || o.low > 0.1) solids.push(plates(0.0225, -half, half));
  else solids.push(plates(0.0225, -half, o.from), plates(0.0225, o.to, half));
  if (o === undefined) solids.push(...studs.slice(1).map((x, i) => beam([x - studs[i]! - 0.045, 0.045, STUD], [(x + studs[i]!) / 2, i % 2 === 0 ? 1.28 : 1.36, back])));
  const boxes: Box[] = [];
  if (o === undefined) boxes.push(at(0, [width, WALL, THICK]));
  else {
    // A painted frame in the opening.
    const w = o.to - o.from;
    const mid = (o.from + o.to) / 2;
    const deep = THICK + 0.05;
    solids.push(placed(block([w + 0.12, 0.06, deep], 'mark', 0.004), [mid, o.high + 0.03, 0]));
    if (o.low > 0.1) solids.push(placed(block([w + 0.12, 0.06, deep], 'mark', 0.004), [mid, o.low - 0.03, 0]));
    for (const x of [o.from - 0.03, o.to + 0.03]) solids.push(placed(block([0.06, o.high - o.low, deep], 'mark', 0.004), [x, (o.high + o.low) / 2, 0]));
    if (o.from > -half + 0.01) boxes.push(at(0, [o.from + half, WALL, THICK], (o.from - half) / 2));
    if (o.to < half - 0.01) boxes.push(at(0, [half - o.to, WALL, THICK], (o.to + half) / 2));
    if (o.low > 0) boxes.push(at(0, [w, o.low, THICK], mid));
    if (o.high < WALL) boxes.push(at(o.high, [w, WALL - o.high, THICK], mid));
  }
  return { name: '', skins: skinned(flat(...solids), SIZES), boxes };
}

/** A way through that leaves no choice but to lie down: closed over it, `deep` metres long. */
function crawl(deep: number): Piece {
  const [width, wide] = [2.4, 1.3];
  const side = (width - wide) / 2;
  const solids: Solid[] = [];
  for (const z of [deep / 2 - PLY / 2, -deep / 2 + PLY / 2]) {
    const s = z > 0 ? 1 : -1;
    for (const x of [-(wide + side) / 2, (wide + side) / 2]) solids.push(beam([side - 0.004, WALL - 0.004, PLY], [x, WALL / 2, z], 'wood', 0.0022));
    solids.push(beam([wide - 0.004, WALL - FLAT - 0.004, PLY], [0, (WALL + FLAT) / 2, z], 'wood', 0.0022));
    solids.push(placed(block([wide + 0.12, 0.06, 0.05], 'mark', 0.004), [0, FLAT + 0.03, z + s * 0.012]));
    for (const x of [-wide / 2 - 0.03, wide / 2 + 0.03]) solids.push(placed(block([0.06, FLAT, 0.05], 'mark', 0.004), [x, FLAT / 2, z + s * 0.012]));
  }
  const inner = deep - 2 * PLY;
  // Its lining: two sides and a ceiling of planks, and a mat to lie on.
  for (const x of [-wide / 2 - 0.02, wide / 2 + 0.02]) for (let i = 0; i < 5; i += 1) solids.push(beam([0.04, FLAT / 5 - 0.006, inner], [x, ((i + 0.5) * FLAT) / 5, 0], 'timber', 0.004));
  const n = Math.round(inner / 0.2);
  for (let i = 0; i < n; i += 1) solids.push(beam([wide + 0.08, 0.035, inner / n - 0.008], [0, FLAT + 0.0175, -inner / 2 + ((i + 0.5) * inner) / n], 'timber', 0.004));
  solids.push(placed(block([wide - 0.1, 0.012, inner - 0.1], 'canvas', 0.004), [0, 0.006, 0]));
  solids.push(beam([width, 0.03, deep], [0, WALL - 0.015, 0], 'wood'));
  for (const x of [-width / 2 + PLY / 2, width / 2 - PLY / 2]) solids.push(beam([PLY, WALL - 0.03, inner], [x, WALL / 2, 0], 'wood'));
  return {
    name: '', skins: skinned(flat(...solids), SIZES),
    boxes: [at(0, [side, WALL, deep], -(wide + side) / 2), at(0, [side, WALL, deep], (wide + side) / 2), at(FLAT, [wide, WALL - FLAT, deep])],
  };
}

/** A panel of the yard's outer wall, a pillar at its left end. */
function outerWall(width: number, height: number): Piece {
  const solids = flat(
    placed(block([width - 0.02, height, 0.2], 'concrete', 0.012), [0, height / 2, 0]),
    placed(block([0.4, height + 0.12, 0.36], 'concrete', 0.02), [-width / 2, height / 2 + 0.06, 0]),
    placed(block([width, 0.1, 0.32], 'concrete', 0.02), [0, height + 0.05, 0]),
    placed(block([width - 0.4, 0.16, 0.012], 'mark', 0.002), [0.2, height - 0.42, 0.104]),
  );
  return { name: '', skins: skinned(solids, SIZES), boxes: [at(0, [width, height + 0.1, 0.24])] };
}

// ---- heavy things ----------------------------------------------------------------------------

/** A side view (z, y) given a length across. */
const along = (outline: readonly Side[], length: number, paint: string, bevel = 0.01): Solid => plate(outline, length, paint, { bevel });

/** A cast barrier: a wide foot, a slim wall. */
function barrier(length: number): Piece {
  const h = COVER;
  const solids = flat(
    along(rounded([[-0.29, 0], [-0.29, 0.09], [-0.13, 0.34], [-0.09, h - 0.07], [0.09, h - 0.07], [0.13, 0.34], [0.29, 0.09], [0.29, 0]], [0, 0.01, 0.03, 0, 0, 0.03, 0.01, 0]), length, 'concrete', 0.014),
    along(rounded([[-0.092, h - 0.07], [-0.088, h], [0.088, h], [0.092, h - 0.07]], [0, 0.014, 0.014, 0]), length, 'mark', 0.014),
    // Two pockets for the forks that carry it.
    ...[-length / 4, length / 4].map((x) => placed(block([0.24, 0.07, 0.582], 'dark', 0.004), [x, 0.036, 0])),
  );
  return { name: '', skins: skinned(solids, SIZES), boxes: [at(0, [length, 0.3, 0.5]), at(0, [length, h, 0.2])] };
}

/** A shipping container, its doors on +X; open: both ends off, to walk through. */
function container(open: boolean): Piece {
  const [L, H, W] = [6.06, 2.59, 2.44];
  const [x, z] = [L / 2, W / 2];
  const solids: Solid[] = [];
  // Its steel sides are folded: out, slant, in, slant.
  const folded = (length: number, height: number, deep: number, turnIn: 1 | -1): Solid => {
    const n = Math.round(length / 0.28);
    const step = length / n;
    const line: [number, number][] = Array.from({ length: n }, (_, i): [number, number][] => [[0, 0], [0.25, 0], [0.38, 1], [0.87, 1]].map(([k, d]): [number, number] => [-length / 2 + (i + k!) * step, -d! * deep])).flat();
    line.push([length / 2, 0]);
    return line.slice(1).map((b, i) => {
      const a = line[i]!;
      const points: Vec3[] = [[a[0], 0, a[1]], [b[0], 0, b[1]], [b[0], height, b[1]], [a[0], height, a[1]]];
      return { points: turnIn === 1 ? points : [...points].reverse(), paint: 'paint' };
    });
  };
  const inner = [L - 0.3, H - 0.3] as const;
  for (const s of [1, -1] as const) {
    solids.push(placed(folded(inner[0], inner[1], 0.036, 1), [0, 0.16, s * (z - 0.02)], [0, s === 1 ? 0 : 180, 0]));
    if (open) solids.push(placed(folded(inner[0], inner[1], 0.036, -1), [0, 0.16, s * (z - 0.026)], [0, s === 1 ? 0 : 180, 0]));
    solids.push(placed(block([L - 0.3, 0.16, 0.07], 'paint', 0.006), [0, 0.08, s * (z - 0.035)]), placed(block([L - 0.3, 0.12, 0.07], 'paint', 0.006), [0, H - 0.07, s * (z - 0.035)]));
    for (const e of [1, -1] as const) {
      solids.push(placed(block([0.16, H - 0.24, 0.16], 'paint', 0.008), [e * (x - 0.08), H / 2, s * (z - 0.08)]));
      for (const y of [0.06, H - 0.06]) solids.push(placed(block([0.18, 0.12, 0.17], 'dark', 0.008), [e * (x - 0.085), y, s * (z - 0.08)]));
    }
  }
  // The roof, folded the other way and nearly flat.
  solids.push(placed(folded(inner[0], W - 0.14, 0.02, 1), [0, H - 0.03, z - 0.07], [-90, 0, 0]));
  for (const e of [1, -1] as const) for (const [y, h] of [[0.08, 0.16], [H - 0.07, 0.12]] as const) solids.push(placed(block([0.09, h, W - 0.32], 'paint', 0.006), [e * (x - 0.05), y, 0]));
  if (open) {
    const n = 9;
    for (let i = 0; i < n; i += 1) solids.push(beam([L - 0.2, 0.03, (W - 0.12) / n - 0.004], [0, 0.145, -(W - 0.12) / 2 + ((i + 0.5) * (W - 0.12)) / n], 'timber', 0.003));
    solids.push(placed(folded(inner[0], W - 0.14, 0.02, -1), [0, H - 0.05, z - 0.07], [-90, 0, 0]));
    for (const e of [1, -1] as const) solids.push(placed(plate([[-0.5, 0], [0, 0.155], [0, 0]], W - 0.4, 'dark', { bevel: 0.004 }), [e * (x + 0.0), 0, 0], [0, e === 1 ? -90 : 90, 0]));
  } else {
    // Two doors with their bars and handles; the far end is folded like the sides.
    solids.push(placed(folded(W - 0.32, inner[1], 0.036, 1), [-x + 0.02, 0.16, 0], [0, -90, 0]));
    for (const s of [1, -1] as const) {
      solids.push(placed(block([0.05, H - 0.32, W / 2 - 0.18], 'paint', 0.006), [x - 0.055, H / 2, s * (W / 4 - 0.08)]));
      for (const k of [0.28, 0.78]) {
        const at2 = s * (0.05 + (W / 2 - 0.2) * k);
        solids.push(placed(rod([[-(H - 0.4) / 2, 0.016], [(H - 0.4) / 2, 0.016]], 8, 'steel'), [x - 0.012, H / 2, at2], [90, 0, 0]));
        solids.push(placed(block([0.02, 0.03, 0.2], 'steel', 0.004), [x + 0.012, 1.08, at2 - s * 0.08]));
        for (const y of [0.3, 0.9, 1.7, H - 0.34]) solids.push(placed(block([0.034, 0.05, 0.075], 'steel', 0.005), [x - 0.02, y, at2]));
      }
    }
  }
  return {
    name: '', skins: skinned(flat(...solids), SIZES),
    boxes: open
      ? [at(0, [L, H, 0.08], 0, z - 0.05), at(0, [L, H, 0.08], 0, -z + 0.05), at(H - 0.12, [L, 0.12, W]), at(0, [L, 0.16, W - 0.1]), at(0, [0.3, 0.08, W - 0.4], x + 0.15), at(0, [0.3, 0.08, W - 0.4], -x - 0.15)]
      : [at(0, [L, H, W])],
  };
}

/** A crate of planks, a cube of `s` metres. */
function crate(s: number): Piece {
  const [t, post] = [0.022 * Math.max(0.7, s), 0.07 * Math.max(0.6, s)];
  const half = s / 2;
  const planks = Math.max(3, Math.round(s / 0.2));
  const step = s / planks;
  const side: Solid[] = [];
  for (let i = 0; i < planks; i += 1) side.push(beam([s - t * 2, step - 0.006, t], [0, (i + 0.5) * step, half - t * 1.5], 'wood', 0.003));
  for (const x of [-1, 1]) side.push(beam([post, s, t], [x * (half - post / 2 - 0.001), half, half - t / 2], 'timber', 0.004));
  for (const y of [post / 2, s - post / 2]) side.push(beam([s - post * 2 - 0.004, post, t], [0, y, half - t / 2], y > half && s > 1 ? 'mark' : 'timber', 0.004));
  side.push(beam([Math.hypot(s - post * 2, s - post * 2) - post * 0.9, post, t * 0.96], [0, half, half - t / 2], 'timber', 0.004, [0, 0, 45]));
  const lid: Solid[] = Array.from({ length: planks }, (_, i) => beam([s - 0.004, t, step - 0.006], [0, s - t / 2 + 0.002, -half + (i + 0.5) * step], 'wood', 0.003));
  const solids = flat(...[0, 90, 180, 270].map((a) => placed(flat(...side), [0, 0, 0], [0, a, 0])), ...lid);
  return { name: '', skins: skinned(solids, SIZES), boxes: [at(0, [s, s, s])] };
}

/** Bags of sand laid like bricks. */
async function sandbags(length: number): Promise<Piece> {
  const [L, H, D] = [0.5, 0.15, 0.3];
  const bag = together(0.05, cushion([0, 0, 0], [L / 2 - 0.02, H / 2, D / 2], 0.065), roundedRod([-L / 2 + 0.03, 0.0, -D / 2 + 0.06], [-L / 2 + 0.03, 0.0, D / 2 - 0.06], 0.03), roundedRod([L / 2 - 0.03, 0.0, -D / 2 + 0.06], [L / 2 - 0.03, 0.0, D / 2 - 0.06], 0.03));
  const net = await lighter(surface(bag, [-L / 2 - 0.05, -H / 2 - 0.04, -D / 2 - 0.05], [L / 2 + 0.05, H / 2 + 0.04, D / 2 + 0.05], 0.02), 0.05, 0.014);
  const rows = Math.round(COVER / (H - 0.012));
  const skins: Skin[] = [];
  for (let r = 0; r < rows; r += 1) {
    const n = Math.round(length / (L - 0.02));
    const off = r % 2 === 0 ? 0 : 0.24;
    for (let i = 0; i < n; i += 1) {
      const x = -length / 2 + (L - 0.02) * (i + 0.5) + off - 0.12;
      for (const z of [-0.13, 0.13]) {
        const turn = (next() - 0.5) * 0.14;
        const tilt = (next() - 0.5) * 0.05;
        const paint = r === rows - 1 && i % 2 === 0 && z > 0 ? 'mark' : 'canvas';
        skins.push(...worn(net, () => paint).map((s) => mapped(moved(s, [x + (next() - 0.5) * 0.02, (r + 0.5) * (H - 0.012), z + (next() - 0.5) * 0.02], ([a, b, c]) => [a * Math.cos(turn) + c * Math.sin(turn) - b * tilt, b + a * tilt, c * Math.cos(turn) - a * Math.sin(turn)]))));
      }
    }
  }
  return { name: '', skins, boxes: [at(0, [length + 0.1, COVER, 0.5])] };
}

/** A soft shape's points on its picture: seen from the side each faces most. */
function mapped(s: Skin): Skin {
  const size = SIZES[s.paint];
  if (size === undefined) return s;
  const uv: number[] = [];
  for (let i = 0; i < s.position.length; i += 3) {
    const [x, y, z] = [s.position[i]!, s.position[i + 1]!, s.position[i + 2]!];
    const [a, b, c] = [Math.abs(s.normal[i]!), Math.abs(s.normal[i + 1]!), Math.abs(s.normal[i + 2]!)];
    const [u, v] = b > a && b > c ? [x, z] : a > c ? [z, -y] : [x, -y];
    uv.push(Number((u / size[0]).toFixed(4)), Number((v / size[1]).toFixed(4)));
  }
  return { ...s, uv };
}

// ---- the range and the course ------------------------------------------------------------------

/** The counter shooters stand at. */
function counter(length: number): Piece {
  const h = 0.98;
  const solids = flat(
    beam([length, 0.036, 0.62], [0, h - 0.018, 0], 'wood', 0.004),
    ...Array.from({ length: Math.round(length / 0.8) }, (_, i, n = Math.round(length / 0.8)) => beam([length / n - 0.006, h - 0.12, PLY], [-length / 2 + ((i + 0.5) * length) / n, h / 2 - 0.02, 0.24], 'wood')),
    placed(block([length, 0.05, 0.02], 'mark', 0.003), [0, h - 0.07, 0.258]),
    ...[-length / 2 + 0.06, 0, length / 2 - 0.06].flatMap((x) => [-0.22, 0.2].map((z) => placed(block([0.05, h - 0.036, 0.05], 'dark', 0.004), [x, (h - 0.036) / 2, z]))),
    placed(block([length - 0.1, 0.04, 0.03], 'dark', 0.004), [0, 0.16, -0.22]),
  );
  return { name: '', skins: skinned(solids, SIZES), boxes: [at(h - 0.05, [length, 0.05, 0.62]), at(0, [length, h - 0.05, 0.08], 0, 0.22)] };
}

const turnedPlate = (outline: readonly Side[], width: number, paint: string, place: Vec3, bevel = 0.002): Solid => placed(plate(outline, width, paint, { bevel }), place, [0, 90, 0]);
const disc = (r: number, y: number, z: number, paint: string, thick = 0.002): Solid => placed(rod([[0, r], [thick, r - 0.0006]], 28, paint), [0, y, z]);

/** The foot a target stands on: a flat steel box with a hinge. */
const targetFoot = (): Piece => ({
  name: '',
  skins: skinned(flat(
    placed(block([0.52, 0.09, 0.34], 'dark', 0.01), [0, 0.045, 0]),
    placed(block([0.46, 0.03, 0.03], 'steel', 0.004), [0, 0.105, 0]),
    ...[-0.2, 0.2].map((x) => placed(block([0.03, 0.09, 0.08], 'steel', 0.006), [x, 0.11, 0])),
    placed(block([0.4, 0.05, 0.006], 'mark', 0.001), [0, 0.045, 0.172]),
  ), SIZES),
  boxes: [at(0, [0.52, 0.12, 0.34])],
});

/** A steel figure on its hinge: its origin is the hinge, it falls backward. */
function targetPlate(): Piece {
  // Seen from the front, right half first: a waist, shoulders, a head.
  const half: Side[] = [[0.1, 0.0], [0.1, 0.32], [0.21, 0.5], [0.225, 1.0], [0.19, 1.12], [0.075, 1.17], [0.075, 1.2], [0.105, 1.26], [0.105, 1.38], [0.065, 1.45]];
  const outline = rounded([...half, ...half.map(([x, y]): Side => [-x, y]).reverse()], 0.022, 2);
  return {
    name: '',
    skins: skinned(flat(
      turnedPlate(outline, 0.012, 'paint', [0, 0, 0]),
      disc(0.13, 0.84, 0.006, 'mark'), disc(0.092, 0.84, 0.0076, 'paint'), disc(0.045, 0.84, 0.0092, 'mark'),
      disc(0.058, 1.315, 0.006, 'mark'), disc(0.03, 1.315, 0.0076, 'paint'),
      ...[-0.06, 0.06].map((x) => placed(block([0.03, 0.3, 0.02], 'steel', 0.003), [x, 0.15, -0.015])),
    ), SIZES),
    boxes: [{ at: [0, 0.74, 0], size: [0.42, 0.86, 0.05] }, { at: [0, 1.32, 0], size: [0.2, 0.26, 0.05] }, { at: [0, 0.16, 0], size: [0.2, 0.32, 0.05] }],
  };
}

/** What a moving target runs on. */
const track = (length: number): Piece => ({
  name: '',
  skins: skinned(flat(
    ...[-0.1, 0.1].map((z) => placed(block([length, 0.05, 0.03], 'steel', 0.004), [0, 0.045, z])),
    ...Array.from({ length: Math.round(length / 0.6) + 1 }, (_, i) => beam([0.12, 0.03, 0.42], [-length / 2 + 0.06 + (i * (length - 0.12)) / Math.round(length / 0.6), 0.012, 0])),
    ...[-1, 1].map((s) => placed(block([0.06, 0.16, 0.3], 'mark', 0.006), [s * (length / 2), 0.08, 0])),
  ), SIZES),
  boxes: [],
});

/** A roof on posts over the shooters' place. */
function shelter(width: number, depth: number): Piece {
  const h = 3;
  const solids: Solid[] = [];
  const boxes: Box[] = [];
  for (const x of [-width / 2 + 0.1, width / 2 - 0.1]) {
    for (const z of [-depth / 2 + 0.1, depth / 2 - 0.1]) {
      const top = h + (z > 0 ? 0.35 : 0);
      solids.push(placed(block([0.12, top, 0.12], 'dark', 0.006), [x, top / 2, z]), placed(block([0.26, 0.02, 0.26], 'dark', 0.003), [x, 0.01, z]));
      boxes.push(at(0, [0.12, top, 0.12], x, z));
    }
    solids.push(placed(block([0.09, 0.14, Math.hypot(depth, 0.35)], 'dark', 0.006), [x, h + 0.24, 0], [(-Math.atan2(0.35, depth - 0.2) * 180) / Math.PI, 0, 0]));
  }
  const n = Math.round(width / 0.25);
  const slope = Math.atan2(0.35, depth - 0.2);
  // Sheets with a round rib every hand's breadth.
  const sheet: Solid[] = Array.from({ length: n }, (_, i) => {
    const x = -width / 2 + ((i + 0.5) * width) / n;
    return flat(placed(block([width / n, 0.012, depth + 0.5], 'paint', 0), [x, 0, 0]), placed(block([0.05, 0.03, depth + 0.5], 'paint', 0.006), [x, 0.018, 0]));
  });
  solids.push(placed(flat(...sheet), [0, h + 0.33, 0], [(-slope * 180) / Math.PI, 0, 0]));
  for (const z of [-depth / 2 + 0.1, depth / 2 - 0.1]) solids.push(placed(block([width, 0.12, 0.06], 'dark', 0.006), [0, h + (z > 0 ? 0.4 : 0.06), z]));
  solids.push(placed(block([width + 0.02, 0.14, 0.02], 'mark', 0.003), [0, h + 0.1, -depth / 2 - 0.23]));
  boxes.push({ at: [0, h + 0.34, 0], size: [width, 0.2, depth] });
  return { name: '', skins: skinned(flat(...solids), SIZES), boxes };
}

/** A gate that slides aside. */
function gate(width: number): Piece {
  const [h, t] = [2.5, 0.05];
  const stripes: Solid[] = [];
  const n = Math.floor(width / 0.42);
  for (let i = 0; i < n; i += 1) {
    const x = -width / 2 + 0.2 + i * 0.42;
    stripes.push([{ points: [[x, 0.96, t / 2 + 0.004], [x + 0.2, 0.96, t / 2 + 0.004], [x + 0.42, 1.2, t / 2 + 0.004], [x + 0.22, 1.2, t / 2 + 0.004]], paint: 'mark' }]);
  }
  const front = flat(...stripes);
  const back = placed(front, [0, 0, 0], [0, 180, 0]);
  const solids = flat(
    placed(block([width, h, t], 'paint', 0.004), [0, h / 2 + 0.03, 0]),
    ...[-width / 2 + 0.05, width / 2 - 0.05].map((x) => placed(block([0.1, h, t + 0.05], 'dark', 0.006), [x, h / 2 + 0.03, 0])),
    ...[0.08, 1.28, h - 0.02].map((y) => placed(block([width, 0.1, t + 0.04], 'dark', 0.006), [0, y, 0])),
    front, back,
    placed(block([width + 0.3, 0.05, 0.03], 'steel', 0.004), [0, h + 0.1, -0.06]),
  );
  return { name: '', skins: skinned(solids, SIZES), boxes: [at(0, [width, h + 0.06, t + 0.04])] };
}

/** The strokes of the numbers, on a field 2 wide and 4 high. */
const STROKES: Readonly<Record<string, readonly (readonly [number, number, number, number])[]>> = {
  1: [[1, 0, 1, 4], [1, 4, 0.3, 3.3]],
  2: [[0, 4, 2, 4], [2, 4, 2, 2], [2, 2, 0, 2], [0, 2, 0, 0], [0, 0, 2, 0]],
  3: [[0, 4, 2, 4], [2, 4, 2, 2], [2, 2, 0.4, 2], [2, 2, 2, 0], [2, 0, 0, 0]],
  4: [[0, 4, 0, 2], [0, 2, 2, 2], [2, 4, 2, 0]],
  5: [[2, 4, 0, 4], [0, 4, 0, 2], [0, 2, 2, 2], [2, 2, 2, 0], [2, 0, 0, 0]],
  6: [[2, 4, 0, 4], [0, 4, 0, 0], [0, 0, 2, 0], [2, 0, 2, 2], [2, 2, 0, 2]],
  arrow: [[-0.9, 2, 2.9, 2], [2.9, 2, 1.8, 3.1], [2.9, 2, 1.8, 0.9]],
};

/** A board with a number or an arrow on it, to hang on a wall. */
function sign(what: string): Piece {
  const [w, h] = [0.86, 0.86];
  const unit2 = 0.135;
  const thick = 0.085;
  const strokes = STROKES[what]!.map(([x0, y0, x1, y1]) => {
    const [a, b] = [[(x0 - 1) * unit2, (y0 - 2) * unit2], [(x1 - 1) * unit2, (y1 - 2) * unit2]] as const;
    const long = Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!) + thick;
    return placed(block([long, thick, 0.008], 'paint', 0.002), [(a[0]! + b[0]!) / 2, h / 2 + (a[1]! + b[1]!) / 2, 0.018], [0, 0, (Math.atan2(b[1]! - a[1]!, b[0]! - a[0]!) * 180) / Math.PI]);
  });
  const solids = flat(turnedPlate(rounded([[-w / 2, 0], [-w / 2, h], [w / 2, h], [w / 2, 0]], 0.05, 3), 0.024, 'mark', [0, 0, 0], 0.004), ...strokes, ...[-1, 1].flatMap((x) => [0.06, h - 0.06].map((y) => placed(rod([[0, 0.012], [0.004, 0.01]], 8, 'steel'), [x * (w / 2 - 0.06), y, 0.012]))));
  return { name: '', skins: skinned(solids, SIZES), boxes: [] };
}

/** A lamp post, for the corners. */
const floodlight = (): Piece => ({
  name: '',
  skins: skinned(flat(
    placed(rod([[0, 0.075], [6.2, 0.05]], 12, 'dark'), [0, 0, 0], [-90, 0, 0]),
    placed(block([0.4, 0.04, 0.4], 'dark', 0.006), [0, 0.02, 0]),
    placed(block([1.5, 0.07, 0.07], 'dark', 0.006), [0, 6.1, 0]),
    ...[-0.5, 0.5].flatMap((x) => [placed(block([0.5, 0.34, 0.12], 'dark', 0.012), [x, 6.12, 0.12], [28, 0, 0]), placed(block([0.44, 0.28, 0.01], 'lamp', 0.002), [x, 6.09, 0.178], [28, 0, 0])]),
  ), SIZES),
  boxes: [at(0, [0.16, 6, 0.16])],
});

/** A padded figure on a round weighted foot, to strike at: it rocks and comes back. */
async function dummy(): Promise<Piece> {
  const body = together(
    0.05,
    cushion([0, 1.16, 0], [0.2, 0.3, 0.125], 0.11), egg([0, 0.82, 0], [0.165, 0.16, 0.13]), egg([0, 1.62, 0.005], [0.095, 0.125, 0.11]), roundedRod([0, 1.42, 0], [0, 1.54, 0], 0.06),
    roundedRod([-0.19, 1.36, 0], [-0.33, 1.1, 0.03], 0.066, 0.05), roundedRod([0.19, 1.36, 0], [0.33, 1.1, 0.03], 0.066, 0.05),
  );
  const net: Net = await lighter(surface(body, [-0.45, 0.58, -0.24], [0.45, 1.82, 0.24], 0.018), 0.22, 0.003);
  // Bands round the chest and the head where a blow counts.
  const band = (y: number, wide: number, deep: number, high: number, z = 0): Solid => placed(rod([[0, 1], [0.012, 1.02], [high - 0.012, 1.02], [high, 1]], 28, 'mark'), [0, 0, 0], [-90, 0, 0]).map((f) => ({ ...f, points: f.points.map((p): Vec3 => [p[0] * wide, p[1] + y, p[2] * deep + z]) }));
  const foot = flat(
    band(1.12, 0.21, 0.133, 0.1), band(1.6, 0.0985, 0.114, 0.055, 0.005),
    placed(rod([[0.0, 0.1], [0.03, 0.21], [0.1, 0.27], [0.17, 0.25], [0.22, 0.12], [0.24, 0.05]], 24, 'dark'), [0, 0, 0], [-90, 0, 0]),
    placed(rod([[0.22, 0.036], [0.74, 0.036]], 14, 'steel'), [0, 0, 0], [-90, 0, 0]),
  );
  return { name: '', skins: [...worn(net, () => 'canvas').map(mapped), ...skinned(foot, SIZES)], boxes: [{ at: [0, 1.2, 0], size: [0.44, 1.05, 0.28] }, { at: [0, 0.3, 0], size: [0.4, 0.6, 0.4] }] };
}

/** A steel box of ammunition. */
const ammunition = (): Piece => ({
  name: '',
  skins: skinned(flat(
    placed(block([0.62, 0.3, 0.34], 'dark', 0.014), [0, 0.15, 0]), placed(block([0.64, 0.05, 0.36], 'mark', 0.012), [0, 0.32, 0]),
    ...[-0.2, 0.2].map((x) => placed(block([0.05, 0.09, 0.02], 'steel', 0.004), [x, 0.27, 0.18])),
    ...[-0.12, 0, 0.12].map((x) => flat(placed(rod([[0, 0.022], [0.08, 0.022]], 10, 'brass'), [x, 0.08, 0.172], [-90, 0, 0]), placed(rod([[0.08, 0.022], [0.105, 0.017], [0.125, 0.006]], 10, 'paint'), [x, 0.08, 0.172], [-90, 0, 0]))),
  ), SIZES),
  boxes: [at(0, [0.64, 0.345, 0.36])],
});

/** A board across a doorway, and the two halves a blow leaves of it. */
function board(length: number, broken?: 1 | -1): Piece {
  const [h, t] = [0.2, 0.024];
  if (broken === undefined) {
    const nails = [-1, 1].flatMap((s) => [0.05, h - 0.05].map((y) => placed(rod([[0, 0.006], [0.002, 0.005]], 6, 'steel'), [s * (length / 2 - 0.06), y, t / 2])));
    return { name: '', skins: skinned(flat(beam([length, h, t], [0, h / 2, 0], 'timber', 0.003), ...nails), SIZES), boxes: [at(0, [length, h, 0.06])] };
  }
  // The break is a row of long splinters.
  const end: Side[] = [[0.02, 0], [-0.03, 0.02], [0.07, 0.045], [-0.02, 0.07], [0.1, 0.1], [0.0, 0.125], [0.05, 0.15], [-0.04, 0.175], [0.03, h]];
  const outline: Side[] = [[-length / 4, 0], ...end.map(([x, y]): Side => [x + length / 4 - 0.02, y]), [-length / 4, h]];
  const piece = placed(cut(plate(outline, t, 'timber', { bevel: 0.002 }), AHEAD, [next(), next()]), [0, 0, 0], [0, broken === 1 ? 90 : -90, 0]);
  return { name: '', skins: skinned(piece, SIZES), boxes: [at(0, [length / 2, h, 0.05])] };
}

/**
 * A training gun on three legs: its foot, the head that turns on it (its
 * origin is the pivot, it aims along +Z) and the eye in the head's front,
 * apart so that its colour can say what the gun is about to do.
 */
const SENTRY_PIVOT = 0.98;
/** It is drawn at the size of a real one and made larger, to be seen and hit across the yard. */
const SENTRY_SIZE = 1.3;
/** Where the head goes on the foot, and the eye on the head. */
export const SENTRY: { readonly head: Vec3; readonly eye: Vec3 } = { head: scale([0, SENTRY_PIVOT, 0], SENTRY_SIZE), eye: scale([0, 0.076, 0.222], SENTRY_SIZE) };
const larger = (p: Piece, k: number): Piece => ({ ...p, skins: p.skins.map((s) => ({ ...s, position: s.position.map((v) => v * k) })), boxes: p.boxes.map((b) => ({ at: scale(b.at, k), size: scale(b.size, k) })) });
const sentryFoot = (): Piece => ({
  name: '',
  skins: skinned(flat(
    placed(rod([[0, 0.05], [0.02, 0.055], [0.1, 0.045], [0.24, 0.03]], 16, 'dark'), [0, SENTRY_PIVOT - 0.3, 0], [-90, 0, 0]),
    ...[0, 120, 240].map((a) => placed(flat(
      placed(rod([[0, 0.018], [0.86, 0.015]], 8, 'steel'), [0, SENTRY_PIVOT - 0.26, 0.03], [58, 0, 0]),
      placed(rod([[0.34, 0.024], [0.44, 0.024]], 8, 'dark'), [0, SENTRY_PIVOT - 0.26, 0.03], [58, 0, 0]),
      placed(rod([[0, 0.05], [0.014, 0.046]], 12, 'mark'), [0, 0, 0.485], [-90, 0, 0]),
    ), [0, 0, 0], [0, a, 0])),
  ), SIZES),
  boxes: [at(0, [0.3, SENTRY_PIVOT - 0.16, 0.3])],
});
const sentryHead = (): Piece => ({
  name: '',
  skins: skinned(flat(
    // The yoke it nods in.
    placed(block([0.3, 0.03, 0.1], 'steel', 0.004), [0, -0.075, 0]), ...[-0.142, 0.142].map((x) => placed(block([0.016, 0.17, 0.09], 'steel', 0.005), [x, 0.0, 0])),
    placed(plate(rounded([[-0.21, -0.055], [-0.21, 0.09], [-0.16, 0.125], [0.16, 0.125], [0.235, 0.07], [0.235, -0.055]], 0.014, 2), 0.24, 'paint', { bevel: 0.008 }), [0, 0, 0]),
    placed(block([0.246, 0.03, 0.3], 'dark', 0.003), [0, 0.0, -0.02]),
    placed(rod([[0, 0.042], [0.05, 0.042], [0.052, 0.024], [0.33, 0.022], [0.332, 0.032], [0.39, 0.032], [0.392, 0.016], [0.36, 0.014]], 14, 'dark'), [0, -0.012, 0.225]),
    placed(rod([[0, 0.046], [0.016, 0.046], [0.018, 0.036], [0.008, 0.034]], 18, 'dark'), [0, 0.072, 0.212], [-32, 0, 0]),
    // Its ammunition, and a handle.
    placed(block([0.1, 0.15, 0.17], 'dark', 0.008), [-0.19, -0.02, -0.02]), placed(block([0.02, 0.02, 0.16], 'dark', 0.004), [0, 0.165, -0.04]), ...[-0.11, 0.03].map((z) => placed(block([0.02, 0.04, 0.02], 'dark', 0.004), [0, 0.142, z])),
  ), SIZES),
  boxes: [{ at: [-0.03, 0.03, 0.01], size: [0.34, 0.2, 0.46] }],
});
const sentryEye = (): Piece => ({ name: '', skins: skinned(rod([[0, 0.034], [0.006, 0.03], [0.01, 0.02]], 18, 'lamp'), SIZES), boxes: [] });

/** The ground of the whole course: crushed stone all over, cast slabs where `slabs` say, and lines painted on them. */
export function ground(size: Vec3, slabs: readonly { readonly at: Vec3; readonly size: Vec3 }[], lines: readonly { readonly at: Vec3; readonly size: Vec3 }[]): Piece {
  const sheet = (c: Vec3, [w, , d]: Vec3, y: number, paint: string): Solid => [{ points: [[c[0] - w / 2, y, c[2] + d / 2], [c[0] + w / 2, y, c[2] + d / 2], [c[0] + w / 2, y, c[2] - d / 2], [c[0] - w / 2, y, c[2] - d / 2]], paint }];
  const solids = flat(sheet([0, 0, 0], size, -0.03, 'gravel'), ...slabs.map((s) => placed(block([s.size[0], 0.12, s.size[2]], 'concrete', 0.01), [s.at[0], -0.06, s.at[2]])), ...lines.map((l) => sheet(l.at, l.size, 0.002, 'mark')));
  return { name: '', skins: skinned(solids, SIZES), boxes: [] };
}

/** Small things the effects throw: an empty case, a streak of light. Their size is 1: the effect says how large. */
const small = (what: 'case' | 'streak'): Piece => ({
  name: '',
  skins: skinned(what === 'case' ? rod([[-0.5, 0.13], [-0.44, 0.13], [-0.42, 0.1], [-0.38, 0.13], [0.3, 0.12], [0.36, 0.085], [0.5, 0.085]], 8, 'brass') : rod([[-1, 0.001], [-0.2, 0.006], [0, 0.003]], 5, 'streak'), SIZES),
  boxes: [],
});

/** Every piece by its asset's id. */
export async function kit(): Promise<Record<string, Piece>> {
  const door: Opening = { from: -0.6, to: 0.6, low: 0, high: 2.12 };
  const out: Record<string, Piece> = {
    'kit-wall': { ...wall(2.4), name: 'Wall' },
    'kit-wall-half': { ...wall(1.2), name: 'Wall, half' },
    'kit-wall-door': { ...wall(2.4, door), name: 'Wall with a doorway' },
    'kit-wall-window': { ...wall(2.4, { from: -0.6, to: 0.6, low: COVER, high: 2.0 }), name: 'Wall with a window' },
    'kit-wall-low': { ...wall(2.4, { from: -0.7, to: 0.7, low: 0, high: LOW }), name: 'Wall with a low opening' },
    'kit-crawl': { ...crawl(3), name: 'Crawl way' },
    'kit-outer-wall': { ...outerWall(6, 3.4), name: 'Outer wall' },
    'kit-gate': { ...gate(2.4), name: 'Gate' },
    'kit-barrier': { ...barrier(2), name: 'Barrier' },
    'kit-container': { ...container(false), name: 'Container' },
    'kit-container-open': { ...container(true), name: 'Container, open' },
    'kit-crate': { ...crate(COVER), name: 'Crate' },
    'kit-crate-small': { ...crate(0.5), name: 'Crate, small' },
    'kit-sandbags': { ...(await sandbags(2)), name: 'Sandbags' },
    'kit-counter': { ...counter(2.4), name: 'Counter' },
    'kit-shelter': { ...shelter(9.6, 5), name: 'Shelter' },
    'kit-floodlight': { ...floodlight(), name: 'Floodlight' },
    'kit-ammunition': { ...ammunition(), name: 'Ammunition' },
    'kit-dummy': { ...(await dummy()), name: 'Dummy' },
    'kit-target-foot': { ...targetFoot(), name: 'Target foot' },
    'kit-target-plate': { ...targetPlate(), name: 'Target plate' },
    'kit-track': { ...track(6), name: 'Target track' },
    'kit-sentry-foot': { ...larger(sentryFoot(), SENTRY_SIZE), name: 'Sentry foot' },
    'kit-sentry-head': { ...larger(sentryHead(), SENTRY_SIZE), name: 'Sentry head' },
    'kit-sentry-eye': { ...larger(sentryEye(), SENTRY_SIZE), name: 'Sentry eye' },
    'kit-board': { ...board(1.36), name: 'Board' },
    'kit-board-left': { ...board(1.36, -1), name: 'Broken board, left' },
    'kit-board-right': { ...board(1.36, 1), name: 'Broken board, right' },
    'kit-case': { ...small('case'), name: 'Empty case' },
    'kit-streak': { ...small('streak'), name: 'Streak of light' },
  };
  for (const what of Object.keys(STROKES)) out[`kit-sign-${what}`] = { ...sign(what), name: what === 'arrow' ? 'Sign, arrow' : `Sign ${what}` };
  return out;
}

export const pieceFile = (p: Piece): Uint8Array => modelFile(p.name.replaceAll(',', '').replaceAll(' ', '_'), [{ name: 'Mesh', skins: p.skins }], PAINTS);
