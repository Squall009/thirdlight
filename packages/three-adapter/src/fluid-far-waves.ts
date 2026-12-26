/**
 * The waves of water seen from far: the near water's own (fluid-shader.ts)
 * at the hand-over, and from there on what a wide view of open water shows
 * that a handful of waves does not.
 *
 * - **Straying.** A few waves are a sea from a boat and a lattice from a
 *   hill: over hundreds of metres their crests cross in rows. With the
 *   distance their crests bend, each comes in groups, and patches of the
 *   water lie calmer than others ({@link strayWaves}).
 * - **Chop.** Open water has waves of every length, each about as steep, so
 *   a farther (wider) pixel finds as much to show in longer ones. A tile of
 *   crossing waves ({@link chopTile}) is read at the two sizes whose waves
 *   a pixel shows best, one size giving way to the next with the distance:
 *   the water keeps its grain to the horizon at two texture reads, where
 *   the near water's noise has long left the pixel. It takes its steepness
 *   from the fluid's waves and the wind, and gives them what it takes: calm
 *   water stays calm.
 *
 * All of it is worked out from the water's own place, so it stands still as
 * the eye moves over it.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { NO_FLUID_BAND_M, type FluidBand } from './fluid-band';
import { shownShare, type FluidFootprint } from './fluid-filter';
import type { FluidEnv, FluidUniforms, PixelSlopes } from './fluid-shader';

const TSL: N = TSLTyped;
const { dot, exp2, float, floor, length, log2, max, min, select, sin, smoothstep, sqrt, texture, vec2 } = TSL;

/** The distances, in ends of the near water, over which the waves stray and over which the chop comes in; and the end taken where near water has none (metres). */
const STRAY = [1, 3.5] as const;
const CHOP = [0.95, 2] as const;
const NEAR_END_M = 60;

/** How far a crest bends aside, in wavelengths; how much of a wave's height its groups and the water's patches take at most; and how much of it goes over to the chop. */
const STRAY_BEND = 0.7;
const STRAY_GROUPS = 0.85;
const STRAY_PATCHES = 0.45;
const STRAY_TO_CHOP = 0.5;
/** Radians a wavelength along x and z: the bends, the patches, and each wave's own groups (no simple ratio of each other). */
const BENDS = [[0.31, 0.83], [0.77, -0.24]] as const;
const PATCHES = [[0.17, 0.11], [-0.07, 0.19]] as const;
const GROUPS = [[0.62, 0.35], [-0.41, 0.72], [0.88, -0.29], [0.23, 1.02], [-1.09, 0.31], [0.51, -0.58], [0.74, 0.66], [-0.36, -1.21]] as const;
/** Radians a second the groups run on at. */
const GROUPS_RATE = 0.21;

/** The chop's tile: texels a side, how many of its waves lie side by side in it, and the spread of its slopes a texel's range holds. */
export const CHOP_TILE_TEXELS = 128;
const CHOP_WAVES = 9;
const CHOP_RANGE = 4;
/** The shortest chop (metres), how many of a pixel's footprints one wave is long, and how long along the view a pixel may be against it before it fades (as a share of a wave for {@link shownShare}). */
const CHOP_LEAST_M = 3;
const CHOP_PIXELS = 5;
const CHOP_ALONG = 2;
/** The chop's slope against one of the fluid's own waves', and the length, in the fluid's wavelengths, past which waves lie lower. */
const CHOP_STEEP = 1.35;
const CHOP_LONGEST = 2.5;
/** Tiles a second the shortest chop runs with the wind; waves twice as long run √2 times as fast, as open water's do. */
const CHOP_RATE = 0.05;

/** How far the far water has gone over from the near water's waves at a ground point (vec2 x, z). */
export interface FarWaves {
  /** 0 … 1: the waves strayed, the chop come in. */
  readonly stray: N;
  readonly chop: N;
  /** 0 … 1: how much of its height the water keeps in the patch it lies in. */
  readonly patch: N;
  /** Where the wave set is read for the point. */
  readonly at: N;
  /** How high wave `i` of the set stands there (1: as high as it is). */
  swell(i: number): N;
}

/** The far waves at a ground point (vec2 x, z), where near water ends at `band`. */
export function strayWaves(p: FluidUniforms, env: FluidEnv, band: FluidBand, ground: N): FarWaves {
  const ends = length(ground.sub(band.eye)).div(select(band.end.lessThan(NO_FLUID_BAND_M), band.end, float(NEAR_END_M)));
  const stray = smoothstep(STRAY[0], STRAY[1], ends);
  const chop = smoothstep(CHOP[0], CHOP[1], ends);
  const waves = ground.div(p.waves.wavelength);
  const turn = (k: readonly [number, number], faster = 1): N => dot(waves, vec2(k[0] * faster, k[1] * faster));
  const bend = vec2(sin(turn(BENDS[0]).add(sin(turn(PATCHES[0])))), sin(turn(BENDS[1]).add(sin(turn(PATCHES[1])))));
  const patch = float(1).sub(stray.mul(STRAY_PATCHES).mul(sin(turn(PATCHES[0], 1.7)).mul(sin(turn(PATCHES[1], 1.3))).mul(0.5).add(0.5)));
  const kept = float(1).sub(chop.mul(STRAY_TO_CHOP)).mul(patch);
  return {
    stray,
    chop,
    patch,
    at: ground.add(bend.mul(stray.mul(STRAY_BEND).mul(p.waves.wavelength))),
    swell: (i) => float(1).add(stray.mul(STRAY_GROUPS).mul(sin(turn(GROUPS[i]!).add(env.time.mul(GROUPS_RATE)).add(i * 2.4)))).mul(kept),
  };
}

/**
 * The chop at a pixel of footprint `foot` over a ground point (vec2 x, z): its slopes along x and z. `slope`: how steep
 * one of the fluid's own waves is there; `wind`: its way (unit x, z).
 */
export function farChop(env: FluidEnv, far: FarWaves, p: FluidUniforms, slope: N, ground: N, wind: N, foot: FluidFootprint): PixelSlopes & { slopes: N } {
  const rms = slope.mul(CHOP_STEEP).mul(far.chop).mul(far.patch);
  // The size (doublings of the shortest) whose waves are the wanted pixels long, between how wide and how long a pixel is.
  const size = log2(max(sqrt(sqrt(foot.across2.mul(foot.along2))).mul(CHOP_PIXELS / CHOP_LEAST_M), 1));
  const lower = floor(size).toVar();
  const over = smoothstep(0, 1, size.sub(lower));
  const along = vec2(dot(ground, wind), ground.y.mul(wind.x).sub(ground.x.mul(wind.y)));
  let slopes: N = vec2(0, 0);
  let shown2: N = float(0);
  for (const next of [0, 1]) {
    const k = lower.add(next);
    // One over the length of this size's waves (metres).
    const per = exp2(k.negate()).div(CHOP_LEAST_M);
    // Each size turned a little and set off from the others, so none of them line up.
    const c = TSL.cos(k.mul(1.9).add(0.4)).mul(0.35);
    const s = sqrt(float(1).sub(c.mul(c)));
    const turned = vec2(along.x.mul(s).sub(along.y.mul(c)), along.x.mul(c).add(along.y.mul(s)));
    const at = turned.mul(per.div(CHOP_WAVES)).add(vec2(k.mul(0.37).sub(env.time.mul(CHOP_RATE).mul(exp2(k.mul(-0.5)))), k.mul(0.61)));
    // The tile's level whose texels are as wide as the pixel: a wave is as many pixels long at every distance.
    const level = float(Math.log2(CHOP_TILE_TEXELS / CHOP_WAVES / CHOP_PIXELS)).add(size.sub(lower)).sub(next);
    const t = texture(chopTexture(), at).level(max(level, 0)).xy.mul(2 * CHOP_RANGE).sub(CHOP_RANGE);
    const short = per.mul(p.waves.wavelength).mul(CHOP_LONGEST);
    const short2 = short.mul(short);
    const share = (next === 0 ? float(1).sub(over) : over).mul(short2.div(short2.add(1))).mul(shownShare(foot.along2.mul(per).mul(per).div(CHOP_ALONG * CHOP_ALONG)));
    shown2 = shown2.add(share.mul(share));
    // Back from the tile's frame: its own turn, then the wind's.
    const q = vec2(t.x.mul(s).add(t.y.mul(c)), t.y.mul(s).sub(t.x.mul(c))).mul(share);
    slopes = slopes.add(vec2(q.x.mul(wind.x).sub(q.y.mul(wind.y)), q.x.mul(wind.y).add(q.y.mul(wind.x))));
  }
  const all = rms.mul(rms);
  return { slopes: slopes.mul(rms), hidden: all.mul(float(1).sub(min(shown2, 1))), flat2: all.mul(0.5) };
}

/** A tile of crossing waves (`n` texels a side): each texel's slope along x and along y, the spread of both together 1, meeting itself at its edges. */
export function chopTile(n = CHOP_TILE_TEXELS): { readonly x: Float32Array; readonly y: Float32Array } {
  const x = new Float32Array(n * n);
  const y = new Float32Array(n * n);
  // A fixed sequence (a tile is the same on every page).
  let seed = 7;
  const next = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const taken = new Set<string>();
  const top = Math.ceil(CHOP_WAVES * 1.45);
  while (taken.size < 60) {
    const kx = Math.floor(next() * (2 * top + 1)) - top;
    const ky = Math.floor(next() * (2 * top + 1)) - top;
    const k = Math.hypot(kx, ky);
    // Most of its crests lie across x (the wind's way), as many lengths as fit round the tile's own.
    const aside = Math.abs(Math.atan2(ky, kx));
    const off = Math.min(aside, Math.PI - aside);
    if (k < CHOP_WAVES * 0.55 || k > CHOP_WAVES * 1.45 || next() > Math.exp(-0.5 * (off / 0.8) ** 2) || taken.has(`${kx},${ky}`)) continue;
    taken.add(`${kx},${ky}`);
    const phase = next() * 2 * Math.PI;
    const row = Array.from({ length: n }, (_, i) => [Math.cos((2 * Math.PI * kx * i) / n), Math.sin((2 * Math.PI * kx * i) / n)] as const);
    for (let j = 0; j < n; j++) {
      const a = (2 * Math.PI * ky * j) / n + phase;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      for (let i = 0; i < n; i++) {
        const v = row[i]![0] * ca - row[i]![1] * sa;
        x[j * n + i]! += (v * kx) / k;
        y[j * n + i]! += (v * ky) / k;
      }
    }
  }
  let sum = 0;
  for (let i = 0; i < n * n; i++) sum += x[i]! * x[i]! + y[i]! * y[i]!;
  const scale = 1 / Math.sqrt(sum / (n * n));
  for (let i = 0; i < n * n; i++) {
    x[i]! *= scale;
    y[i]! *= scale;
  }
  return { x, y };
}

let chop: THREE.DataTexture | null = null;

/** The chop's tile as a texture (made with the first far water, one for the page). */
function chopTexture(): THREE.DataTexture {
  if (chop !== null) return chop;
  const n = CHOP_TILE_TEXELS;
  const { x, y } = chopTile(n);
  const data = new Uint8Array(n * n * 4);
  const byte = (v: number): number => Math.round(Math.min(Math.max((v / CHOP_RANGE) * 0.5 + 0.5, 0), 1) * 255);
  for (let i = 0; i < n * n; i++) data.set([byte(x[i]!), byte(y[i]!), 0, 255], i * 4);
  chop = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
  chop.name = 'far water chop';
  chop.wrapS = chop.wrapT = THREE.RepeatWrapping;
  chop.magFilter = THREE.LinearFilter;
  chop.minFilter = THREE.LinearMipmapLinearFilter;
  chop.generateMipmaps = true;
  chop.needsUpdate = true;
  return chop;
}
