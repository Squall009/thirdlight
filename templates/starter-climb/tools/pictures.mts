/** The climbing wall's picture, drawn from numbers: panels with bolt holes, and holds in four colours screwed onto them. */
import { textureOf } from '../../starter-motion/tools/pieces.mts';

type Rgb = readonly [number, number, number];

const SIDE = 512;
const PANEL: Rgb = [47, 133, 137];
const HOLDS: readonly Rgb[] = [[232, 178, 58], [214, 92, 58], [236, 232, 220], [120, 178, 88]];

/** The same numbers every time, so the file's bytes do not change from one run to the next. */
function numbers(seed: number): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

interface Hold { readonly x: number; readonly y: number; readonly wide: number; readonly high: number; readonly turn: number; readonly dents: number; readonly color: Rgb }

/** One hold in each field of a grid, moved about in it: spread evenly, and never two on each other. */
function holds(): Hold[] {
  const random = numbers(7);
  const across = 5;
  const field = SIDE / across;
  return Array.from({ length: across * across }, (_, i) => ({
    x: ((i % across) + 0.3 + random() * 0.4) * field,
    y: (Math.floor(i / across) + 0.3 + random() * 0.4) * field,
    wide: 15 + random() * 13,
    high: 9 + random() * 7,
    turn: (random() - 0.5) * 1.6,
    dents: random() * 6.28,
    color: HOLDS[Math.floor(random() * HOLDS.length)]!,
  }));
}

/** How far a point is from a hold's edge, in hold sizes (below 0: on it), the picture repeating at its borders. */
function outside(h: Hold, x: number, y: number): number {
  const wrap = (d: number): number => d - Math.round(d / SIDE) * SIDE;
  const [dx, dy] = [wrap(x - h.x), wrap(y - h.y)];
  const [c, s] = [Math.cos(h.turn), Math.sin(h.turn)];
  const [u, v] = [(dx * c + dy * s) / h.wide, (dy * c - dx * s) / h.high];
  return Math.hypot(u, v) - 1 - 0.12 * Math.sin(3 * Math.atan2(v, u) + h.dents);
}

const lit = (c: Rgb, by: number): Rgb => [c[0] * by, c[1] * by, c[2] * by];

export async function climbingWall(): Promise<Uint8Array> {
  const data = new Uint8Array(SIDE * SIDE * 4);
  const all = holds();
  const half = SIDE / 2;
  const hole = SIDE / 16;
  for (let y = 0; y < SIDE; y += 1) {
    for (let x = 0; x < SIDE; x += 1) {
      let color = PANEL;
      if (Math.hypot((x % hole) - hole / 2, (y % hole) - hole / 2) < 1.6) color = lit(PANEL, 0.55);
      if (x % half < 2 || y % half < 2) color = lit(PANEL, 0.6);
      // The light comes from above: a shadow under each hold, its upper side brighter than its lower one.
      if (all.some((h) => outside(h, x - 1, y - 6) < 0.05)) color = lit(color, 0.62);
      const on = all.find((h) => outside(h, x, y) < 0);
      if (on !== undefined) color = lit(on.color, outside(on, x, y - 4) > 0 ? 1.12 : outside(on, x, y + 4) > 0 ? 0.7 : 0.94);
      data.set([...color.map((c) => Math.min(255, Math.round(c))), 255], (y * SIDE + x) * 4);
    }
  }
  return await textureOf(SIDE, data);
}
