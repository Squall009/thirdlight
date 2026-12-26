/** What the street's pictures are drawn with: colours, noise that is the same every time, wood grain, and the texture file. */
import { textureOf } from '../../starter-motion/tools/pieces.mts';

export type Rgb = readonly [number, number, number];

/** 0–1, the same for the same whole numbers. */
export const hash = (x: number, y: number): number => {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
};
export const mixed = (a: Rgb, b: Rgb, k: number): Rgb => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
export const lit = (c: Rgb, by: number): Rgb => [c[0] * by, c[1] * by, c[2] * by];
/** Hills between whole numbers, 0–1; it repeats after `wide` across and `high` down (absent: never). */
export function noise(x: number, y: number, wide: number, high = 65536): number {
  const [i, j] = [Math.floor(x), Math.floor(y)];
  const [u, v] = [x - i, y - j].map((t) => t * t * (3 - 2 * t)) as [number, number];
  const at = (a: number, b: number): number => hash(((a % wide) + wide) % wide, ((b % high) + high) % high);
  return (at(i, j) * (1 - u) + at(i + 1, j) * u) * (1 - v) + (at(i, j + 1) * (1 - u) + at(i + 1, j + 1) * u) * v;
}

/** A square picture as a texture file. */
export async function drawn(side: number, color: (x: number, y: number) => Rgb): Promise<Uint8Array> {
  const data = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y += 1) for (let x = 0; x < side; x += 1) data.set([...color(x, y).map((c) => Math.max(0, Math.min(255, Math.round(c)))), 255], (y * side + x) * 4);
  return await textureOf(side, data);
}

/** Wood that grows along `along`: streaks, and knots now and then. */
export function wood(along: number, across: number, base: Rgb, board: number): Rgb {
  const streak = 0.5 * noise(across * 0.9 + board * 31, along * 0.02, 4096) + 0.3 * noise(across * 0.35 + board * 17, along * 0.012, 4096) + 0.2 * hash(across, along >> 1);
  return lit(base, 0.76 + 0.36 * streak);
}
