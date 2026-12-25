/** The plants, the door and the window of the starter's square, as pictures of one page. */
import { Drawing, hex, type Rgba } from './drawing.mts';
import { randoms } from './scenery.mts';

const LEAVES: Readonly<Record<string, Rgba>> = Object.fromEntries(
  Object.entries({
    // Leaves from light to dark, the bark, what is behind the leaves.
    1: '#b9c46a', 2: '#8fa653', 3: '#6a8748', 4: '#4b6a41', 5: '#34503b', o: '#22332f',
    B: '#8c6a50', b: '#684a3e', n: '#432f30',
    // Flowers.
    f: '#f3e2c4', g: '#e88a7c',
    // Wood, iron, glass and what stands behind it.
    W: '#a0744f', w: '#7d573f', v: '#573b32', k: '#2b2027', K: '#d6a94e',
    y: '#fff0b8', Y: '#ffd27a', x: '#f0a84e', X: '#c77a3c',
  }).map(([k, v]) => [k, hex(v)]),
);

/** A clump of leaves: a rough disc, light at its top left, dark at its bottom right. */
function clump(d: Drawing, r: () => number, cx: number, cy: number, rx: number, ry: number, lift: number): void {
  const bumps = Array.from({ length: 9 }, () => 0.86 + r() * 0.24);
  for (let y = Math.floor(cy - ry - 1); y <= cy + ry + 1; y += 1) {
    for (let x = Math.floor(cx - rx - 1); x <= cx + rx + 1; x += 1) {
      const [nx, ny] = [(x + 0.5 - cx) / rx, (y + 0.5 - cy) / ry];
      const turn = ((Math.atan2(ny, nx) / (2 * Math.PI) + 1) % 1) * bumps.length;
      const edge = bumps[Math.floor(turn)]! * (1 - (turn % 1)) + bumps[(Math.floor(turn) + 1) % bumps.length]! * (turn % 1);
      const far = Math.hypot(nx, ny) / edge;
      if (far > 1) continue;
      const light = -0.62 * nx - 0.78 * ny + lift + (r() - 0.5) * 0.34;
      d.set(x, y, light > 0.72 ? '1' : light > 0.28 ? '2' : light > -0.2 ? '3' : light > -0.62 ? '4' : '5');
    }
  }
}

/** Leaves have a dark edge where nothing is behind them. */
function outlined(d: Drawing): Drawing {
  const edge: [number, number][] = [];
  for (let y = 0; y < d.h; y += 1) {
    for (let x = 0; x < d.w; x += 1) {
      if (d.at(x, y) !== '.') continue;
      if ([[1, 0], [-1, 0], [0, 1], [0, -1]].some(([i, j]) => d.at(x + i!, y + j!) !== '.')) edge.push([x, y]);
    }
  }
  for (const [x, y] of edge) d.set(x, y, 'o');
  return d;
}

/** A broad tree, 4.5 m high. */
export function tree(): Drawing {
  const d = new Drawing(64, 74);
  const r = randoms(77);
  // The trunk, wider at its foot, and two boughs.
  for (let y = 44; y < 73; y += 1) {
    const wide = 3 + Math.max(0, y - 68) + (y > 60 ? 1 : 0);
    for (let x = 32 - wide; x < 32 + wide; x += 1) {
      const across = (x - (32 - wide)) / (2 * wide);
      d.set(x, y, across < 0.3 ? 'B' : across < 0.68 ? 'b' : 'n');
    }
    if (r() < 0.5) d.set(31 + Math.floor(r() * 3), y, 'n');
  }
  for (let i = 0; i < 12; i += 1) {
    d.set(29 - i, 50 - i, 'b'); d.set(29 - i, 51 - i, 'n');
    d.set(35 + i, 49 - i, 'b'); d.set(35 + i, 50 - i, 'n');
  }
  for (const [x, y, rx, ry, lift] of [
    [32, 40, 22, 11, -0.42], [15, 36, 13, 10, -0.26], [50, 35, 12, 10, -0.34],
    [22, 25, 15, 12, -0.02], [43, 24, 15, 12, -0.1], [32, 32, 15, 10, -0.08],
    [31, 14, 15, 12, 0.14], [14, 28, 9, 7, 0.14], [49, 27, 9, 7, 0.04], [25, 20, 9, 7, 0.24],
  ] as const) clump(d, r, x, y, rx, ry, lift);
  return outlined(d);
}

/** A low round bush with a few flowers. */
export function bush(): Drawing {
  const d = new Drawing(28, 18);
  const r = randoms(91);
  for (const [x, y, rx, ry, lift] of [[14, 12, 12, 6, -0.3], [8, 10, 7, 6, 0], [20, 10, 7, 6, -0.08], [14, 7, 8, 6, 0.18]] as const) clump(d, r, x, y, rx, ry, lift);
  for (let i = 0; i < 40; i += 1) {
    const [x, y] = [3 + Math.floor(r() * 22), 2 + Math.floor(r() * 12)];
    if (i % 5 === 0 && d.at(x, y) !== '.') { d.set(x, y, 'f'); d.set(x + 1, y, 'f'); d.set(x, y + 1, 'g'); }
  }
  for (let x = 0; x < d.w; x += 1) for (let y = 17; y < d.h; y += 1) d.set(x, y, '.');
  return outlined(d);
}

/** Long grass. */
export function tuft(): Drawing {
  const d = new Drawing(20, 13);
  const r = randoms(103);
  for (let i = 0; i < 11; i += 1) {
    const [root, high, lean] = [4 + i * 1.15, 6 + r() * 6, (i - 5) * 0.09 + (r() - 0.5) * 0.2];
    for (let k = 0; k < high; k += 1) d.set(Math.round(root + lean * k * (1 + k * 0.09)), 12 - k, k > high - 3 ? '1' : k > high * 0.4 ? '2' : i % 2 === 0 ? '3' : '4');
  }
  return d;
}

/** A plank door in its frame, 1.25 m wide and 2.25 m high. */
export function door(): Drawing {
  const [w, h] = [20, 36];
  const d = new Drawing(w, h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const frame = x < 3 || x >= w - 3 || y < 3;
      const edge = x === 0 || x === w - 1 || y === 0;
      if (frame) d.set(x, y, edge ? 'k' : x === 1 || y === 1 ? 'W' : x === 2 || y === 2 ? 'v' : x === w - 3 ? 'v' : 'w');
      else {
        const plank = (x - 3) % 5;
        d.set(x, y, plank === 4 ? 'v' : plank === 0 ? 'W' : 'w');
      }
    }
  }
  // Two iron bands, and a ring to pull it by.
  for (const y of [9, 27]) for (let x = 3; x < 13; x += 1) { d.set(x, y, 'k'); d.set(x, y + 1, 'k'); }
  for (const [x, y] of [[14, 19], [15, 19], [14, 20], [15, 20], [14, 21]] as const) d.set(x, y, y === 21 ? 'X' : 'K');
  for (let x = 3; x < w - 3; x += 1) d.set(x, h - 1, 'v');
  return d;
}

/** A window of small panes with a light behind it, 1.25 m by 1.25 m. */
export function lattice(): Drawing {
  const [w, h] = [20, 20];
  const d = new Drawing(w, h);
  const r = randoms(7);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const edge = x === 0 || x === w - 1 || y === 0 || y === h - 1;
      const frame = x < 3 || x >= w - 3 || y < 3 || y >= h - 3;
      if (frame) d.set(x, y, edge ? 'k' : x === 1 || y === 1 ? 'W' : 'v');
      else if (x === 9 || x === 10) d.set(x, y, 'v');
      else if (y === 9) d.set(x, y, 'v');
      else {
        const far = Math.hypot(x - 9.5, y - 12) / 9;
        const v = far + (r() - 0.5) * 0.2;
        d.set(x, y, v < 0.45 ? 'y' : v < 0.85 ? 'Y' : 'x');
      }
    }
  }
  // The sill.
  for (let x = 0; x < w; x += 1) { d.set(x, h - 3, 'W'); d.set(x, h - 2, 'w'); d.set(x, h - 1, 'k'); }
  return d;
}

export const GLASS: ReadonlySet<string> = new Set(['y', 'Y', 'x', 'X']);

export const PROPS: readonly { readonly id: string; readonly x: number; readonly y: number; readonly draw: () => Drawing }[] = [
  { id: 'tree', x: 0, y: 0, draw: tree },
  { id: 'bush', x: 64, y: 0, draw: bush },
  { id: 'long-grass', x: 64, y: 18, draw: tuft },
  { id: 'door', x: 64, y: 32, draw: door },
  { id: 'window', x: 84, y: 32, draw: lattice },
];
export const PROPS_PAGE = { w: 104, h: 74 } as const;

/** The page, and what of it shines (the window's glass), of the same layout. */
export function propsPage(): { w: number; h: number; colour: Uint8Array; glow: Uint8Array } {
  const { w, h } = PROPS_PAGE;
  const colour = new Uint8Array(w * h * 4);
  const glow = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i += 1) glow[i * 4 + 3] = 255;
  for (const p of PROPS) {
    const d = p.draw();
    d.draw(colour, w, p.x, p.y, LEAVES);
    for (let y = 0; y < d.h; y += 1) for (let x = 0; x < d.w; x += 1) if (GLASS.has(d.at(x, y))) glow.set(LEAVES[d.at(x, y)]!, ((p.y + y) * w + p.x + x) * 4);
  }
  return { w, h, colour, glow };
}
