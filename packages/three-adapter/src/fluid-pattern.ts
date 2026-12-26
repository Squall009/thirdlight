/**
 * The fine pattern on fluids that have no normal map of their own: three
 * softly varying values (gradient noise, as MaterialX's is) over the water's
 * two ways and time, read from a tile made once for the page.
 *
 * Worked out at the pixel it was more than half of all a water pixel took:
 * eight corners of a lattice to draw lots for and blend three values among,
 * for each of the flow's two layers. A read of a tile is the same few
 * texture reads however much work the pattern is.
 *
 * - **The tile** ({@link patternTile}) meets itself at its edges and after
 *   its last moment, so it is read at any place and time. Two layers read it
 *   turned apart ({@link fluidPattern} `layer`), so its repeats never lie in
 *   rows along the world's axes, nor one layer's on the other's.
 * - **Up close** one texel is many pixels wide, and a plain read's straight
 *   lines between texels would show in the water's reflections: there it is
 *   read as a smooth curve through them (`smooth`: a cubic B-spline of 4 × 4
 *   texels, in four reads). Where a pixel is about as wide as a texel one
 *   read is the same.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { texelTexture3D } from './texel-texture-node';

const TSL: N = TSLTyped;
const { float, floor, mix, vec2, vec3 } = TSL;

/** Cells of the lattice along a side of the tile (a swell of the pattern is about one and a half long), and those of time before it comes round. */
export const PATTERN_CELLS = 32;
export const PATTERN_TIME_CELLS = 2;
/** Texels a cell along a side, and along time (the pattern changes over seconds, so it may change in straight steps). */
const CELL_TEXELS = 6;
const TIME_CELL_TEXELS = 4;
/** The tile's texels along a side, and along time. */
export const PATTERN_SIDE = PATTERN_CELLS * CELL_TEXELS;
export const PATTERN_DEPTH = PATTERN_TIME_CELLS * TIME_CELL_TEXELS;
/** What the values are multiplied by: the noise's own scale, and what the reads between texels take off it. */
const PATTERN_SCALE = 0.982 * 1.08;
/** How far each layer's reads are turned from the world's axes (radians). */
const LAYER_TURNS = [0.46, -0.87] as const;

/** The slopes a lattice point may have: toward the middles of a cube's twelve edges. */
const EDGES: ReadonlyArray<readonly [number, number, number]> = [-1, 1].flatMap((a) => [-1, 1].flatMap((b) => [[a, b, 0], [a, 0, b], [0, a, b]] as const));

const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
/** How far a cell's texels lie past its lattice point (in cells), and how much of the next point's value they take. */
const OFFS = Float32Array.from({ length: CELL_TEXELS }, (_, i) => (i + 0.5) / CELL_TEXELS);
const SHARES = OFFS.map(fade);

/**
 * The tile: three values (−1 … 1) a texel, x first, then y, then time. A value is a lattice point's slope times the way
 * from it, blended among the eight points round it; within one moment and one row most of that is the same, so it is
 * worked out a way at a time.
 */
export function patternTile(): Float32Array {
  const points = PATTERN_CELLS * PATTERN_CELLS * 9;
  // A fixed sequence (the tile is the same on every page).
  let seed = 7;
  const slopes = new Float32Array(points * PATTERN_TIME_CELLS);
  for (let i = 0; i < slopes.length; i += 3) {
    seed = (seed * 16807) % 2147483647;
    slopes.set(EDGES[seed % EDGES.length]!, i);
  }
  const out = new Float32Array(PATTERN_SIDE * PATTERN_SIDE * PATTERN_DEPTH * 3);
  const moment = new Float32Array(points);
  const row = new Float32Array((PATTERN_CELLS + 1) * 6);
  for (let s = 0; s < PATTERN_DEPTH; s++) {
    const t = (s + 0.5) / TIME_CELL_TEXELS;
    const from = Math.floor(t);
    momentOf(slopes.subarray(from * points, (from + 1) * points), slopes.subarray(((from + 1) % PATTERN_TIME_CELLS) * points), t - from, moment);
    for (let y = 0; y < PATTERN_SIDE; y++) {
      rowOf(moment, Math.floor(y / CELL_TEXELS), y % CELL_TEXELS, row);
      texelsOf(row, out, (s * PATTERN_SIDE + y) * PATTERN_SIDE * 3);
    }
  }
  return out;
}

/** Each value at each lattice point `dt` of a cell after the slopes `a` and before `b`: its slopes along x and y, and its height there. */
function momentOf(a: Float32Array, b: Float32Array, dt: number, into: Float32Array): void {
  const later = fade(dt);
  const [now, then] = [PATTERN_SCALE * (1 - later), PATTERN_SCALE * later];
  for (let i = 0; i < into.length; i += 3) {
    into[i] = a[i]! * now + b[i]! * then;
    into[i + 1] = a[i + 1]! * now + b[i + 1]! * then;
    into[i + 2] = a[i + 2]! * dt * now + b[i + 2]! * (dt - 1) * then;
  }
}

/** Each value over the row of texels `at` of the lattice's row `cell`, at each lattice point along it (the first again at its end): its slope along x, and its height there. */
function rowOf(moment: Float32Array, cell: number, at: number, into: Float32Array): void {
  const n = PATTERN_CELLS;
  const dy = OFFS[at]!;
  const up = SHARES[at]!;
  for (let x = 0, k = 0; x <= n; x++) {
    let p = (cell * n + (x % n)) * 9;
    let q = (((cell + 1) % n) * n + (x % n)) * 9;
    for (let v = 0; v < 3; v++, p += 3, q += 3) {
      into[k++] = moment[p]! * (1 - up) + moment[q]! * up;
      into[k++] = (moment[p + 1]! * dy + moment[p + 2]!) * (1 - up) + (moment[q + 1]! * (dy - 1) + moment[q + 2]!) * up;
    }
  }
}

/** A row's texels, from `o` of the tile. */
function texelsOf(row: Float32Array, out: Float32Array, o: number): void {
  for (let x = 0; x < PATTERN_CELLS * 6; x += 6) {
    for (let i = 0; i < CELL_TEXELS; i++) {
      const dx = OFFS[i]!;
      const right = SHARES[i]!;
      for (let k = x; k < x + 6; k += 2) out[o++] = (row[k]! * dx + row[k + 1]!) * (1 - right) + (row[k + 6]! * (dx - 1) + row[k + 7]!) * right;
    }
  }
}

let tile: N | null = null;

/** The tile as a texture node (made with the first fluid drawn with it, one for the page). */
function patternTexture(): N {
  if (tile !== null) return tile;
  const values = patternTile();
  const data = new Uint8Array((values.length / 3) * 4);
  for (let i = 0, o = 0; i < values.length; i += 3, o += 4) for (let v = 0; v < 3; v++) data[o + v] = Math.round(Math.min(Math.max(values[i + v]! * 0.5 + 0.5, 0), 1) * 255);
  const texture = new THREE.Data3DTexture(data, PATTERN_SIDE, PATTERN_SIDE, PATTERN_DEPTH);
  texture.name = 'fluid pattern';
  texture.format = THREE.RGBAFormat;
  texture.type = THREE.UnsignedByteType;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return (tile = texelTexture3D(texture));
}

/**
 * The pattern's three values (vec3, −1 … 1) at `at` (vec2) and `time`, both in its cells, as its layer `layer` reads it;
 * `smooth` where a pixel is narrower than a texel. No value is told by the pixels beside it, so it may be read in a branch.
 */
export function fluidPattern(at: N, time: N, layer: 0 | 1, smooth: boolean): N {
  const [c, s] = [Math.cos(LAYER_TURNS[layer]), Math.sin(LAYER_TURNS[layer])];
  const turned = vec2(at.x.mul(c).sub(at.y.mul(s)), at.x.mul(s).add(at.y.mul(c)));
  const moment = time.div(PATTERN_TIME_CELLS);
  const read = (x: N, y: N): N => patternTexture().sample(vec3(x, y, moment)).level(float(0)).rgb;
  if (!smooth) {
    const p = turned.div(PATTERN_CELLS);
    return read(p.x, p.y).mul(2).sub(1);
  }
  const p = turned.mul(CELL_TEXELS).sub(0.5);
  const low = floor(p).toVar();
  const f = p.sub(low).toVar();
  const g = float(1).sub(f).toVar();
  // The four texels' weights along each way, taken two and two: a read between two texels is both, by where it lies.
  const outer = g.mul(g).mul(g).div(6);
  const first = outer.add(float(2 / 3).sub(f.mul(f).mul(float(2).sub(f)).mul(0.5))).toVar();
  const a = low.add(0.5).sub(outer.div(first)).div(PATTERN_SIDE).toVar();
  const b = low.add(1.5).add(f.mul(f).mul(f).div(6).div(float(1).sub(first))).div(PATTERN_SIDE).toVar();
  return mix(mix(read(b.x, b.y), read(a.x, b.y), first.x), mix(read(b.x, a.y), read(a.x, a.y), first.x), first.y).mul(2).sub(1);
}
