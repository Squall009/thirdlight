/**
 * A chunk's baked near light, traced (near-light.ts holds what it is and how it is stored; far-light-trace.ts the
 * tracer): each face of an open cell with a solid cell behind it, smoothed over its neighbours on the same surface, and
 * a colour a direction for each brick, traced where nothing in it faces that way.
 */
import { NEAR_LIGHT_QUALITY, type FarLightTracer } from './far-light-trace';
import { NEAR_LIGHT_NORMALS, type NearBrick, type NearLitBrick } from './near-light';

const BRICK = 4;
const CELLS = BRICK ** 3;
const FACES = 6;
const SIDE = 8;
/** A neighbour whose light is this much brighter or darker (a ratio) lies past an edge of light: it does not smooth. */
const SMOOTH_RATIO = 1.6;

/** The chunk (first cell `lo`, cells of the world) lit for one look. */
export function traceNearLight(tracer: FarLightTracer, lo: readonly number[], bricks: readonly NearBrick[]): NearLitBrick[] {
  const byIndex = new Map(bricks.map((b, i) => [b.index, i]));
  const raw = bricks.map(() => new Float32Array(CELLS * FACES * 3));
  const out = new Float64Array(3);
  const corner = (b: NearBrick): [number, number, number] => [(b.index >> 6) * BRICK, (b.index & 7) * BRICK, ((b.index >> 3) & 7) * BRICK];
  const seedOf = (x: number, y: number, z: number, f: number): number => (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791) ^ Math.imul(f + 1, 2654435761)) | 0;
  bricks.forEach((b, i) => {
    const [x0, y0, z0] = corner(b).map((v, a) => v + lo[a]!) as [number, number, number];
    for (let c = 0; c < CELLS; c++) for (let f = 0; f < FACES; f++) {
      if (((b.backed[c]! >> f) & 1) === 0) continue;
      const at = [x0 + (c & 3), y0 + ((c >> 2) & 3), z0 + (c >> 4)];
      if (tracer.air(at, NEAR_LIGHT_NORMALS[f]!, seedOf(at[0]!, at[1]!, at[2]!, f), NEAR_LIGHT_QUALITY, out)) raw[i]!.set(out, (c * FACES + f) * 3);
    }
  });
  /** A backed face's light by its cell of the chunk (null: none there). */
  const held = (x: number, y: number, z: number, f: number): Float32Array | null => {
    if (x < 0 || y < 0 || z < 0 || x >= SIDE * BRICK || y >= SIDE * BRICK || z >= SIDE * BRICK) return null;
    const i = byIndex.get(((x >> 2) * SIDE + (z >> 2)) * SIDE + (y >> 2));
    if (i === undefined) return null;
    const c = (x & 3) + BRICK * ((y & 3) + BRICK * (z & 3));
    if (((bricks[i]!.backed[c]! >> f) & 1) === 0) return null;
    const o = (c * FACES + f) * 3;
    return raw[i]!.subarray(o, o + 3);
  };
  return bricks.map((b, i): NearLitBrick => {
    const [x0, y0, z0] = corner(b);
    const light = raw[i]!.slice();
    const ways = new Float32Array(FACES * 3);
    for (let f = 0; f < FACES; f++) {
      const axis = f >> 1;
      const [ua, va] = axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1];
      let n = 0;
      for (let c = 0; c < CELLS; c++) {
        if (((b.backed[c]! >> f) & 1) === 0) continue;
        n++;
        const p = [x0 + (c & 3), y0 + ((c >> 2) & 3), z0 + (c >> 4)];
        const o = (c * FACES + f) * 3;
        const own = raw[i]!.subarray(o, o + 3);
        const sum = [own[0]! * 4, own[1]! * 4, own[2]! * 4];
        const mean = own[0]! + own[1]! + own[2]!;
        let weight = 4;
        for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) {
          if (u === 0 && v === 0) continue;
          const q = p.slice();
          q[ua]! += u;
          q[va]! += v;
          const h = held(q[0]!, q[1]!, q[2]!, f);
          if (h === null) continue;
          const m = h[0]! + h[1]! + h[2]!;
          if (m > mean * SMOOTH_RATIO + 1e-4 || mean > m * SMOOTH_RATIO + 1e-4) continue;
          const w = u === 0 || v === 0 ? 2 : 1;
          weight += w;
          for (let k = 0; k < 3; k++) sum[k]! += h[k]! * w;
        }
        for (let k = 0; k < 3; k++) {
          light[o + k] = sum[k]! / weight;
          ways[f * 3 + k]! += light[o + k]!;
        }
      }
      if (n > 0) for (let k = 0; k < 3; k++) ways[f * 3 + k]! /= n;
      else {
        const cells: number[] = [];
        for (let c = 0; c < CELLS; c++) if (((b.open[c >> 5]! >>> (c & 31)) & 1) === 1) cells.push(x0 + lo[0]! + (c & 3), y0 + lo[1]! + ((c >> 2) & 3), z0 + lo[2]! + (c >> 4));
        // The cells in an order of their own, so few rays still start all over the brick.
        const order = Array.from({ length: cells.length / 3 }, (_, k) => k).sort((a, d) => ((a * 37) % 64) - ((d * 37) % 64));
        if (tracer.air(order.flatMap((k) => cells.slice(k * 3, k * 3 + 3)), NEAR_LIGHT_NORMALS[f]!, seedOf(x0 + lo[0]!, y0 + lo[1]!, z0 + lo[2]!, f + 6), NEAR_LIGHT_QUALITY, out)) ways.set(out, f * 3);
      }
    }
    return { index: b.index, backed: b.backed, light, ways };
  });
}
