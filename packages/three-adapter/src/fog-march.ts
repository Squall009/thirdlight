/**
 * Fog's march: gas (a `gas` voxel: fog, smoke, mist) drawn by marching each
 * pixel's view ray through fog's density window (fog-density-window.ts), a
 * stage of the post stack placed before the fog volumes.
 *
 * - **Where it marches**: from the eye (or where the ray enters) to the
 *   scene's depth behind the pixel, inside the window's box tightened to the
 *   chunks holding gas. So a bank standing free ends where its gas ends, a
 *   small blob round the eye fogs only the metres of it the ray crosses, and
 *   the march ends at the window's edge (fog past it is the far fog's).
 * - **Density**: the window's filtered (trilinear) read, so a bank thins
 *   over its last cells toward its edges and ends in the air instead of at a
 *   cell's face; faded to none over the window's outer texel (the texture
 *   repeats, and its neighbour across the seam is the window's other side).
 *   A gas's `noiseMetres` breaks it up with noise of that size
 *   ({@link FOG_NOISE_STRENGTH}, the engine's one strength), read from one
 *   repeating tile (fog-noise.ts).
 * - **Steps**: the tier's `marchSteps` spread evenly over the span it
 *   crosses, each started at a per-pixel offset that changes every frame
 *   where the stack resolves frames over time (the temporal upscale), so the
 *   steps' banding averages away; a still offset elsewhere. A ray stops once
 *   almost nothing behind shows through ({@link FOG_MARCH_CLEAR}). A ray
 *   whose steps would lie closer than what there is to see between them (a
 *   window's texel; less in a gas so dense or a noise so fine that it shows:
 *   {@link fogFinestStep}) takes fewer: a wall 8 m away needs no 64. Where
 *   a ray has only thin gases near it (a haze over a street,
 *   {@link fogThinGas}), one read stands for as many of its steps as those
 *   need no closer ({@link fogThinStep}, {@link fogStepsAtOnce}): so little
 *   of one shows that no single step can be told, and a haze fills the
 *   picture. How near another gas is, the window's empty air says.
 * - **Light**: fog-light.ts's one term. The sun's shade by the sun field at
 *   each step and, at `sunSamples` above 0 (medium and high), the gas
 *   toward the sun from each step (a few reads, each twice as far as the
 *   last), so fog in a building's shadow and behind thicker fog is dark and
 *   the sun falls through gaps in shafts. A gas too thin to darken itself
 *   ({@link FOG_THIN_SUN}) takes one read for them all. At low the shade is read once a
 *   ray, at the middle of the fog it crossed (no shafts). The ambient is read
 *   once a ray there. The local lights (fog-lamps.ts) are read once for every
 *   run of `lampStride` reads of the gas, where the pixel's offset falls in
 *   the fog the run holds ({@link fogLampReadAt}), and that light stands for
 *   the run's fog: neither a thin sheet nor the front of a thick bank goes
 *   unlit or is lit from beside it, and over the frames the reads mean what
 *   one in every step would. Every pixel reads them at the same rounds of its
 *   loop, so a GPU's thread group makes the reads together: a run of 2 or 4
 *   halves or quarters their cost. A ray crossing two gases takes their weighed mean
 *   colour, lit share and glow ({@link fogResolve}).
 * - **Resolution**: drawn into its own target at the tier's `marchScale` of
 *   the scene pass's size, colour premultiplied and the light let through,
 *   then laid over the picture at full size by a four-texel upsample weighed
 *   by how near the depth each texel marched to is to the pixel's (fog does
 *   not bleed across a wall's silhouette). Below full size a texel marches to
 *   the nearest of the four pixels it covers and the next one to the farthest,
 *   as on a chessboard ({@link fogTexelDepth}), so a pixel of a thing thinner
 *   than a texel (a branch, a post) finds a texel that ended at it, and the
 *   pixel beside it one that went past. It reads the scene pass's own depth
 *   target: no copy of the depth buffer.
 * - **Order**: over everything the scene pass drew, transparent draws
 *   included (none writes depth, so the fog behind a pane is laid over the
 *   pane too); liquid is opaque and in the depth, so fog over water is exact.
 *   The fog volumes and the underwater view come after it.
 * - **The density overlay** (the editor's switch): each pixel in a colour for
 *   the densest gas its ray crosses (blue the thinnest, magenta half, yellow
 *   the full density), nearly opaque.
 * - **Interactive fog** (a gas whose material is `interactive`, at a tier
 *   whose row runs it): a density is thinned where fog's presence field
 *   (fog-presence.ts) says a mover passed, within the band it passed in,
 *   filling back over the material's `regrowSeconds`. The field runs only
 *   once something pressed into a window holding such a gas; where a world's
 *   records have one, the march's program reads it from the start (a uniform
 *   tested a step in such gas), so the first step into it builds no program.
 * - **Cost**: nothing while no view's window holds gas: the stage is not in
 *   the post stack (no program built), which is built again when gas
 *   arrives or leaves and when the tier's row changes.
 *
 * The arithmetic is written once over {@link FogOps} (`ScalarOps` with an
 * exponential): the shader runs it on nodes and {@link fogMarchReference}
 * on numbers, over a window's bytes as the texture holds them.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { CPU_SCALAR_OPS, pageFlagOn, type ScalarOps } from '@thirdlight/shared';
import type { FogTierSettings } from '@thirdlight/project-model';
import { GAS_WINDOW_SLOTS } from '@thirdlight/voxel';

import { drawnTexture } from './drawn-texture';
import type { N } from './effects-tsl';
import { TSL_SCALAR_OPS } from './field-ops';
import type { FogDensityWindow } from './fog-density-window';
import { AIR_BLOCK_TEXELS, fogAirSteps, fogClearBlocks } from './fog-empty-air';
import { fogLight, fogLitNode, gasLitColour, type FogLightTerms } from './fog-light';
import { FOG_NOISE_TILE, fogNoiseTexture } from './fog-noise';
import { FogPresence } from './fog-presence';
import { gpuPassHides } from './gpu-pass-hides';
import type { InteractionField } from './interaction-field';
import { PerGroup } from './picture-groups';
import { drawInPart, partTexture, type PictureRooms } from './picture-part';
import { pageSearch } from './renderer-factory';

const TSL: N = TSLTyped;
const { Break, Fn, If, Loop, abs, clamp, float, floor, getViewPosition, int, interleavedGradientNoise, ivec2, ivec3, length, max, min, mix, mod, outputStruct, round, screenCoordinate, select, texture, texture3D, uniform, uniformArray, uv, vec2, vec3, vec4 } = TSL;

/** How far a gas's detail noise moves its density either way (a share of it): the engine's one strength. */
export const FOG_NOISE_STRENGTH = 0.7;

/** The light let through below which a ray stops marching: nothing behind shows any more. */
export const FOG_MARCH_CLEAR = 0.01;

/** The density overlay's opacity and its colours from the thinnest density through half to the full one. */
export const FOG_OVERLAY_ALPHA = 0.85;
const FOG_OVERLAY_RAMP: ReadonlyArray<readonly [number, number, number]> = [
  [0.05, 0.2, 1],
  [0.9, 0.08, 0.65],
  [1, 0.9, 0.1],
];

/** How sharply the upsample prefers texels at the pixel's depth: a texel 1/k of the distance off weighs half. */
const UPSAMPLE_DEPTH_SHARPNESS = 40;

/** The farthest a texel's march is written down as going to (metres; what a half float holds). */
const FARTHEST_END_M = 60_000;

/** `ScalarOps` with the exponential the march's light falloff takes. */
export interface FogOps<F, B> extends ScalarOps<F, B> {
  exp(a: F): F;
}

export const CPU_FOG_OPS: FogOps<number, boolean> = { ...CPU_SCALAR_OPS, exp: Math.exp };
export const TSL_FOG_OPS: FogOps<N, N> = { ...TSL_SCALAR_OPS, exp: (a) => TSL.exp(a) };

/** Where a ray from `a` along `d` (one axis) is between `lo` and `hi`: its entry and exit distances (a ray along the slab: ±a large number). */
export function fogSlab<F, B>(o: FogOps<F, B>, a: F, d: F, lo: F, hi: F): [F, F] {
  const eps = o.n(1e-6);
  const safe = o.select(o.lt(d, o.n(0)), o.min(d, o.sub(o.n(0), eps)), o.max(d, eps));
  const t0 = o.div(o.sub(lo, a), safe);
  const t1 = o.div(o.sub(hi, a), safe);
  return [o.min(t0, t1), o.max(t0, t1)];
}

/**
 * A pixel's offset (0 … 1) for the points a fog program reads along its ray: interleaved gradient noise over the
 * screen, moved every `frame` where the stack resolves frames over time (`temporal`), so the points' spacing leaves no
 * bands and the frames between average to the whole span.
 */
export function fogPixelJitter(temporal: boolean, frame: N): N {
  return interleavedGradientNoise(screenCoordinate.xy.add(temporal ? vec2(TSL.float(frame).mul(5.588238)) : vec2(0)));
}

/**
 * The share of what the eye sees of a ray's fog that one step holds (its optical depth `od`), the light of the steps
 * before it having passed with `seen` (1 where the fog begins); and what passes it on. Points read along a ray are
 * weighed by it, so fog seen through fog counts for less.
 */
export function fogStepShare<F, B>(o: FogOps<F, B>, seen: F, od: F): { readonly w: F; readonly seen: F } {
  const pass = o.exp(o.sub(o.n(0), od));
  return { w: o.mul(seen, o.sub(o.n(1), pass)), seen: o.mul(seen, pass) };
}

/**
 * The depth a texel of a march below full size goes to, of the `four` pixels it covers: the least, or on every other
 * square of a chessboard (`other`) the greatest. A post, a rail or a gap thinner than a texel is then in every second
 * texel along it and so is what is beside it, and through leaves both are always near. A line along the squares' own
 * diagonal can lie on the wrong ones alone: the temporal upscale's shifts put it on both from frame to frame. (Taking
 * whichever fewer of the four are at finds that line, and loses what is behind leaves.)
 */
export function fogTexelDepth<F, B>(o: FogOps<F, B>, four: readonly [F, F, F, F], other: B): F {
  const [a, b, c, d] = four;
  return o.select(other, o.max(o.max(a, b), o.max(c, d)), o.min(o.min(a, b), o.min(c, d)));
}

/**
 * What a texel that marched to `end` metres counts for in the fog of a pixel at `z` metres, `near` its share by place
 * alone: less by how far the two are apart against the nearer, so a wrong one counts as little behind a thin thing as
 * on it.
 */
export function fogTexelWeight<F, B>(o: FogOps<F, B>, near: F, end: F, z: F): F {
  const off = o.div(o.max(o.sub(end, z), o.sub(z, end)), o.max(o.min(end, z), o.n(1e-3)));
  return o.add(o.div(near, o.add(o.mul(off, o.n(UPSAMPLE_DEPTH_SHARPNESS)), o.n(1))), o.n(1e-5));
}

/** Smoothstep of `x` over 0 … 1 (clamped). */
export function fogSmoothstep<F, B>(o: FogOps<F, B>, x: F): F {
  const c = o.min(o.max(x, o.n(0)), o.n(1));
  return o.mul(o.mul(c, c), o.sub(o.n(3), o.mul(o.n(2), c)));
}

/** The window's edge fade on one axis at window texel coordinate `w` of `n`: none in the outer half texel, whole a texel further in. */
export function fogEdgeFade<F, B>(o: FogOps<F, B>, w: F, n: F): F {
  return o.min(o.n(1), o.max(o.n(0), o.sub(o.min(w, o.sub(n, w)), o.n(0.5))));
}

/** The detail noise's factor on a density: `n01` the noise (0 … 1), `on` 1 where the gas has noise, else 0. */
export function fogNoiseFactor<F, B>(o: FogOps<F, B>, n01: F, on: F): F {
  return o.max(o.n(0), o.add(o.n(1), o.mul(o.mul(on, o.n(FOG_NOISE_STRENGTH)), o.sub(o.mul(o.n(2), n01), o.n(1)))));
}

/** One step through gas of extinction `sigma` a metre over `dt` metres with `T` let through before it: its weight and what is let through after it. */
export function fogStep<F, B>(o: FogOps<F, B>, T: F, sigma: F, dt: F): { readonly w: F; readonly T: F } {
  const through = o.exp(o.sub(o.n(0), o.mul(sigma, dt)));
  return { w: o.mul(T, o.sub(o.n(1), through)), T: o.mul(T, through) };
}

/**
 * A ray's colour, premultiplied by its opacity, from its sums over its steps: `W` the weights' sum (its opacity), and
 * the weighed sums of the gas's colour `sc`, lit share `slit`, glow `sglow`, the sun's shade `sshade` and the local
 * lights' irradiance `slamp`; `sun` the key light's colour, `ambient` the ambient at the ray's fog. A colour channel
 * each on the CPU, a vec3 on the GPU.
 */
export function fogResolve<F, B>(o: FogOps<F, B>, W: F, sc: F, slit: F, sglow: F, sshade: F, sun: F, ambient: F, slamp: F): F {
  const k = o.div(o.n(1), o.max(W, o.n(1e-6)));
  const light = fogLight(o, sun, o.mul(sshade, k), ambient, o.mul(slamp, k));
  return o.mul(gasLitColour(o, o.mul(sc, k), light, o.mul(slit, k), o.mul(sglow, k)), W);
}

/** The steps a ray's count is a whole multiple of: pixels beside each other then end their rays at the same rounds of the loop. */
const FOG_STEP_RUN = 4;
/** The most reads of the gas between two reads of the local lights: what one vector keeps the fog of. */
const FOG_LAMP_RUN = 4;

/**
 * Where a run of reads of the gas reads the local lights that stand for all of it, in steps from its start: where `x`
 * (0 … 1, the pixel's offset) of its fog lies before, `held` what the eye sees of the fog of each read and `spans` the
 * steps it stands for. So a read counts as often as its fog does, and pixels' and frames' offsets, evenly spread, fall
 * evenly over an even fog. A run without fog has nothing to light.
 */
export function fogLampReadAt<F, B>(o: FogOps<F, B>, held: readonly F[], spans: readonly F[], x: F): F {
  const before: F[] = [o.n(0)];
  const starts: F[] = [o.n(0)];
  for (let k = 0; k < held.length; k++) {
    before.push(o.add(before[k]!, held[k]!));
    starts.push(o.add(starts[k]!, spans[k]!));
  }
  const share = o.mul(x, before.at(-1)!);
  let at: F = starts.at(-1)!;
  for (let k = held.length - 1; k >= 0; k--) {
    const into = o.min(o.div(o.sub(share, before[k]!), o.max(held[k]!, o.n(1e-9))), o.n(1));
    at = o.select(o.lt(share, before[k + 1]!), o.add(starts[k]!, o.mul(into, spans[k]!)), at);
  }
  return at;
}

/** The page flag that has every ray of fog take all of the tier's steps and reads toward the sun (`?fogSpares=off`: what sparing them saves, by comparison). */
export const FOG_SPARES_URL_PARAM = 'fogSpares';

/** The page flag that has every ray of fog read the air it goes through step by step (`?fogAir=off`: what stepping over it saves, by comparison). */
export const FOG_AIR_URL_PARAM = 'fogAir';

/** Whether a page's query string lets rays spare steps and reads (anything but `off`). */
export function fogSparesFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(FOG_SPARES_URL_PARAM) !== 'off';
}

/**
 * The page flag that sets the optical depth one read of thin gas may stand for (`?fogThin=off`: the gas is read at every
 * step everywhere, to compare; a number: that depth in place of {@link FOG_THIN_DEPTH}).
 */
export const FOG_THIN_URL_PARAM = 'fogThin';

/** The optical depth a page's query string lets one read of thin gas stand for (0: none is taken for thin). */
export function fogThinFromUrl(search: string): number {
  const asked = new URLSearchParams(search).get(FOG_THIN_URL_PARAM);
  if (asked === 'off') return 0;
  return Number(asked) > 0 ? Number(asked) : FOG_THIN_DEPTH;
}

/** The optical depth one step may hold of the densest gas near before a short ray's steps are set closer than the window's texels. */
const FOG_STEP_DEPTH = 0.1;
/** A step's share of a gas's detail noise's size, at the most. */
const FOG_STEP_NOISE = 0.25;
/** The optical depth one read may stand for of a thin gas at its full density: what it can get wrong of the picture, before frames and neighbours even it out. */
const FOG_THIN_DEPTH = 0.02;
/** The window's texels a gas's own longest step spans before it counts as thin. */
const FOG_THIN_TEXELS = 2;
/** The optical depth a gas can hold toward the sun (all its reads' length, full density) below which one read stands for them all. */
export const FOG_THIN_SUN = 0.15;

/**
 * The step (metres) no ray needs to go below, for a window of `texelM` a texel holding gases of `looks`: a texel,
 * and less where a gas is so dense or its noise so fine that a texel's step would show.
 */
export function fogFinestStep(texelM: number, looks: Iterable<Pick<FogSlotLook, 'perMetre' | 'noiseMetres'>>): number {
  let step = texelM;
  for (const g of looks) {
    if (g.perMetre > 0) step = Math.min(step, FOG_STEP_DEPTH / g.perMetre);
    if (g.noiseMetres > 0) step = Math.min(step, g.noiseMetres * FOG_STEP_NOISE);
  }
  return step;
}

/**
 * The longest way (metres) one read may stand for where a gas of look `g` is alone, in a window of `texelM` a texel: what
 * it adds or hides there at most `depth` of the picture (its glow counted), its noise still met four times over, no
 * farther than a block of the window's empty air.
 */
export function fogThinStep(texelM: number, g: Pick<FogSlotLook, 'perMetre' | 'glow' | 'noiseMetres'>, depth = FOG_THIN_DEPTH): number {
  let step = AIR_BLOCK_TEXELS * texelM;
  if (g.perMetre > 0) step = Math.min(step, depth / (g.perMetre * Math.max(1, g.glow)));
  if (g.noiseMetres > 0) step = Math.min(step, g.noiseMetres * FOG_STEP_NOISE);
  return step;
}

/** Whether a gas is thin: where none but such are near, one read stands for more than the window's texels ({@link fogThinStep}). */
export function fogThinGas(texelM: number, g: Pick<FogSlotLook, 'perMetre' | 'glow' | 'noiseMetres'>, depth = FOG_THIN_DEPTH): boolean {
  return fogThinStep(texelM, g, depth) >= FOG_THIN_TEXELS * texelM;
}

/**
 * How many steps a ray takes over `span` metres: the tier's `most` where that sets them `finest` metres apart or
 * farther, fewer over a shorter span (0: always `most`), in whole runs ({@link FOG_STEP_RUN}).
 */
export function fogRaySteps<F, B>(o: FogOps<F, B>, span: F, finest: F, most: number): F {
  const runs = o.add(o.floor(o.div(span, o.mul(o.max(finest, o.n(1e-6)), o.n(FOG_STEP_RUN)))), o.n(1));
  return o.select(o.lt(o.n(0), finest), o.min(o.mul(runs, o.n(FOG_STEP_RUN)), o.n(most)), o.n(most));
}

/** The most steps of `dt` metres one read of the gas may stand for where thin gases alone are near, `thinM` the way they allow ({@link fogThinStep}; 0: no gas is thin). */
export function fogLongestRead<F, B>(o: FogOps<F, B>, thinM: F, dt: F): F {
  return o.max(o.floor(o.div(thinM, dt)), o.n(1));
}

/**
 * How many steps the next read of the gas stands for: up to `longest` ({@link fogLongestRead}) as long as they stay
 * clear of gas that needs short steps, `clear` blocks of the empty air away from where they begin (0: it is there), a
 * step going `reach` blocks along the axis it goes furthest on.
 */
export function fogStepsAtOnce<F, B>(o: FogOps<F, B>, clear: F, reach: F, longest: F): F {
  const free = o.floor(o.div(fogClearBlocks(o, clear), o.max(reach, o.n(1e-6))));
  return o.select(o.lt(clear, o.n(0.5)), o.n(1), o.max(o.min(free, longest), o.n(1)));
}

/** The one read toward the sun that stands for the first `n` of {@link fogSunRead}: their whole length, read at its middle. */
export function fogSunWhole(n: number): { readonly at: number; readonly len: number } {
  const len = 2 ** (n + 1) - 2;
  return { at: len / 2, len };
}

/** Toward the sun, read `k` (0 …): its middle and its length in window texels (lengths 2, 4, 8, 16: each twice the last). */
export function fogSunRead(k: number): { readonly at: number; readonly len: number } {
  return { at: 3 * 2 ** k - 2, len: 2 ** (k + 1) };
}

/** A gas's look as the march reads it by its window slot. */
export interface FogSlotLook {
  readonly colour: readonly [number, number, number];
  /** Its extinction a metre at the full density. */
  readonly perMetre: number;
  readonly lit: number;
  readonly glow: number;
  /** Its detail noise's size in metres (0: none). */
  readonly noiseMetres: number;
  /** Seconds a spot a mover cleared takes to fill back: 0 where the material is not `interactive` (nothing clears it). */
  readonly regrowSeconds: number;
}

/** A density window as numbers (the CPU reference's): its bytes as the texture holds them (RG8, x fastest, then y, then z). */
export interface FogWindowBytes {
  readonly size: readonly [number, number, number];
  readonly texelM: number;
  /** The window's first corner (metres, the ray's frame) and where it lies in the texture (texels). */
  readonly boxMin: readonly [number, number, number];
  readonly phase: readonly [number, number, number];
  readonly data: Uint8Array;
}

/** The window's filtered density at window texel coordinate `w` (repeat-wrapped, as the GPU's linear sampler reads it), 0 … 1. */
export function fogWindowDensity(win: FogWindowBytes, w: readonly number[]): number {
  const [nx, ny, nz] = win.size;
  const at = [0, 1, 2].map((a) => w[a]! + win.phase[a]! - 0.5);
  const i = at.map(Math.floor);
  const f = at.map((v, a) => v - i[a]!);
  const m = (v: number, n: number): number => ((v % n) + n) % n;
  let sum = 0;
  for (let c = 0; c < 8; c++) {
    const x = m(i[0]! + (c & 1), nx);
    const y = m(i[1]! + ((c >> 1) & 1), ny);
    const z = m(i[2]! + ((c >> 2) & 1), nz);
    const k = (c & 1 ? f[0]! : 1 - f[0]!) * ((c >> 1) & 1 ? f[1]! : 1 - f[1]!) * ((c >> 2) & 1 ? f[2]! : 1 - f[2]!);
    sum += k * win.data[2 * (x + nx * (y + ny * z))]!;
  }
  return sum / 255;
}

/**
 * The slot a filtered read at window texel coordinate `w` takes its gas from: the nearest texel's, or where that holds
 * none (the outer half texel of a bank's rim, which the filtered read still reaches) the highest of the eight texels
 * the read blends.
 */
export function fogWindowSlot(win: FogWindowBytes, w: readonly number[]): number {
  const [nx, ny, nz] = win.size;
  const m = (v: number, n: number): number => ((v % n) + n) % n;
  const at = (x: number, y: number, z: number): number => win.data[2 * (m(x + win.phase[0], nx) + nx * (m(y + win.phase[1], ny) + ny * m(z + win.phase[2], nz))) + 1]!;
  const near = at(Math.floor(w[0]!), Math.floor(w[1]!), Math.floor(w[2]!));
  if (near !== 0) return near;
  const i = w.map((v) => Math.floor(v - 0.5));
  let most = 0;
  for (let c = 0; c < 8; c++) most = Math.max(most, at(i[0]! + (c & 1), i[1]! + ((c >> 1) & 1), i[2]! + ((c >> 2) & 1)));
  return most;
}

/** What one reference ray marches with. */
export interface FogMarchCase {
  /** The eye and the ray's direction (unit), in the window's frame; the scene's distance along it (metres). */
  readonly eye: readonly [number, number, number];
  readonly dir: readonly [number, number, number];
  readonly sceneM: number;
  readonly steps: number;
  /** The first step's offset in a step (0 … 1). */
  readonly jitter: number;
  /** Reads toward the sun a step (0: the shade once a ray), toward the sun (unit). */
  readonly sunSamples: number;
  /** The finest step ({@link fogFinestStep}; absent: every ray takes all `steps`) and the thin gases' bound ({@link FOG_THIN_SUN}; absent: every read toward the sun is taken). */
  readonly finestM?: number;
  readonly thinSun?: number;
  /** The way one read may stand for where thin gases alone are near ({@link fogThinStep}; absent: every step is read). */
  readonly thinM?: number;
  readonly sunDir?: readonly [number, number, number];
  /** Where gas may be (metres; absent: the window's box). */
  readonly bounds?: { readonly lo: readonly number[]; readonly hi: readonly number[] };
  /** The key light's colour, the ambient (a constant here), the sun field's shade at a point (absent: 1). */
  readonly sun: readonly [number, number, number];
  readonly ambient: readonly [number, number, number];
  readonly shadeAt?: (p: readonly number[]) => number;
  /** The detail noise (0 … 1) at a point over a gas's noise size (absent: 0.5, no change). */
  readonly noise?: (p: readonly number[]) => number;
  /** How much the presence field thins interactive gas at a point (0 … 1; absent: none). */
  readonly thin?: (p: readonly number[]) => number;
  /** The local lights' irradiance at a point (absent: none), read once for every `lampStride` reads of the gas (absent: 1). */
  readonly lamps?: (p: readonly number[]) => readonly number[];
  readonly lampStride?: number;
  /** How far the window's blocks are from the nearest gas, and from one that is not thin (fog-empty-air.ts; absent: every step is read, no gas is known to be thin). */
  readonly far?: Uint8Array;
}

/** A reference ray's result: its colour premultiplied, what it lets through, the span it marched (metres; null: none). */
export interface FogMarchResult {
  readonly colour: [number, number, number];
  readonly through: number;
  readonly span: readonly [number, number] | null;
}

/** The march of one ray on the CPU: {@link FogMarch}'s program's steps over numbers. */
export function fogMarchReference(win: FogWindowBytes, slots: ReadonlyMap<number, FogSlotLook>, c: FogMarchCase, o: FogOps<number, boolean> = CPU_FOG_OPS): FogMarchResult {
  const lo = c.bounds?.lo ?? win.boxMin;
  const hi = c.bounds?.hi ?? win.boxMin.map((v, a) => v + win.size[a]! * win.texelM);
  let tNear = 0;
  let tFar = c.sceneM;
  for (let a = 0; a < 3; a++) {
    const [t0, t1] = fogSlab(o, c.eye[a]!, c.dir[a]!, lo[a]!, hi[a]!);
    tNear = o.max(tNear, t0);
    tFar = o.min(tFar, t1);
  }
  if (!(tFar > tNear)) return { colour: [0, 0, 0], through: 1, span: null };
  const inWindow = (p: readonly number[]): number[] => p.map((v, a) => (v - win.boxMin[a]!) / win.texelM);
  // Blocks of the empty air a metre goes along the axis the ray goes furthest on.
  const across = Math.max(...c.dir.map(Math.abs)) / (win.texelM * AIR_BLOCK_TEXELS);
  const airAt = (w: readonly number[]): number => {
    const b = w.map((v, a) => Math.floor((((v + win.phase[a]!) % win.size[a]!) + win.size[a]!) % win.size[a]! / AIR_BLOCK_TEXELS));
    return c.far?.[b[0]! + (win.size[0] / AIR_BLOCK_TEXELS) * (b[1]! + (win.size[1] / AIR_BLOCK_TEXELS) * b[2]!)] ?? 0;
  };
  const steps = fogRaySteps(o, o.sub(tFar, tNear), c.finestM ?? 0, c.steps);
  const dt = o.div(o.sub(tFar, tNear), steps);
  const longest = fogLongestRead(o, c.thinM ?? 0, dt);
  const density = (p: readonly number[]): { d: number; w: number[] } => {
    const w = inWindow(p);
    const fade = o.min(o.min(fogEdgeFade(o, w[0]!, win.size[0]), fogEdgeFade(o, w[1]!, win.size[1])), fogEdgeFade(o, w[2]!, win.size[2]));
    return { d: o.mul(fogWindowDensity(win, w), fade), w };
  };
  let T = 1;
  let W = 0;
  const sc = [0, 0, 0];
  let slit = 0;
  let sglow = 0;
  let sshade = 0;
  const sp = [0, 0, 0];
  // The lamps' weighed sum; of the run of reads they are read for next, the fog of each and the steps it stands for, and its first step.
  const sl = [0, 0, 0];
  const stride = c.lamps === undefined ? 0 : Math.min(c.lampStride ?? 1, FOG_LAMP_RUN);
  const held = Array.from({ length: stride }, () => 0);
  const spans = [...held];
  let first = 0;
  const reach = o.mul(across, dt);
  const placeAt = (step: number): number[] => [0, 1, 2].map((a) => c.eye[a]! + c.dir[a]! * o.add(tNear, o.mul(step, dt)));
  for (let i = 0, next = 0, reads = 0; i < steps; i = next, reads++) {
    // The steps this read stands for.
    const k = longest > 1.5 ? o.min(fogStepsAtOnce(o, o.floor(o.div(airAt(inWindow(placeAt(i))), 16)), reach, longest), steps - i) : 1;
    const p = placeAt(o.add(i, o.mul(c.jitter, k)));
    const { d, w } = density(p);
    const far = airAt(w) % 16;
    next = i + (far > 0 ? o.max(k, fogAirSteps(o, far, reach)) : k);
    if (stride > 0) spans[reads % stride] = k;
    if (far === 0 && d > 0) {
      const look = slots.get(fogWindowSlot(win, w));
      if (look !== undefined) {
        const n = look.noiseMetres > 0 ? (c.noise?.(p.map((v) => v / look.noiseMetres)) ?? 0.5) : 0.5;
        const keep = look.regrowSeconds > 0 ? o.sub(o.n(1), c.thin?.(p) ?? 0) : 1;
        const sigma = o.mul(o.mul(o.mul(d, keep), look.perMetre), fogNoiseFactor(o, n, look.noiseMetres > 0 ? 1 : 0));
        let shade = 1;
        if (c.sunSamples > 0) {
          let tau = 0;
          const whole = fogSunWhole(c.sunSamples);
          const thin = look.perMetre * whole.len * win.texelM < (c.thinSun ?? 0);
          for (const r of thin ? [whole] : Array.from({ length: c.sunSamples }, (_, k) => fogSunRead(k))) {
            const q = p.map((v, a) => v + c.sunDir![a]! * r.at * win.texelM);
            tau = o.add(tau, o.mul(o.mul(density(q).d, look.perMetre), o.n(r.len * win.texelM)));
          }
          shade = o.mul(c.shadeAt?.(p) ?? 1, o.exp(o.sub(0, tau)));
        }
        const s = fogStep(o, T, sigma, o.mul(dt, k));
        T = s.T;
        W = o.add(W, s.w);
        for (let a = 0; a < 3; a++) {
          sc[a] = o.add(sc[a]!, o.mul(s.w, look.colour[a]!));
          sp[a] = o.add(sp[a]!, o.mul(s.w, p[a]!));
        }
        slit = o.add(slit, o.mul(s.w, look.lit));
        sglow = o.add(sglow, o.mul(s.w, look.glow));
        sshade = o.add(sshade, o.mul(s.w, shade));
        if (stride > 0) held[reads % stride] = s.w;
      }
    }
    // A run ends after `stride` reads, before a stretch of air, and with the ray.
    if (stride > 1 && (reads + 1) % stride !== 0 && next - i <= k && next < steps) continue;
    const fog = held.reduce((x, w) => o.add(x, w), 0);
    if (fog > 0) {
      const lamp = c.lamps!(placeAt(o.add(first, fogLampReadAt(o, held, spans, c.jitter))));
      for (let a = 0; a < 3; a++) sl[a] = o.add(sl[a]!, o.mul(fog, lamp[a]!));
    }
    held.fill(0);
    spans.fill(0);
    first = next;
    if (T < FOG_MARCH_CLEAR) break;
  }
  if (c.sunSamples === 0) {
    const mid = sp.map((v) => v / Math.max(W, 1e-6));
    sshade = o.mul(W, c.shadeAt?.(mid) ?? 1);
  }
  const colour = [0, 1, 2].map((a) => fogResolve(o, W, sc[a]!, slit, sglow, sshade, c.sun[a]!, c.ambient[a]!, sl[a]!)) as [number, number, number];
  return { colour, through: T, span: [tNear, tFar] };
}

/** What a page's views may come to hold, as their worlds' material records say: gas, and gas that movers clear. */
export interface FogExpects {
  gas(): boolean;
  interactive(): boolean;
}

/** A view whose gas the march draws: its density window and the frame it is placed in. */
export interface FogMarchSource {
  /** The density window (null: none: no gas). */
  readonly window: FogDensityWindow | null;
  /** The one round the eye of the picture `camera` sees (absent: one serves all pictures). */
  windowOf?(camera: THREE.Camera): FogDensityWindow | null;
  /** The view's root: the window's box and bounds are in its frame. */
  readonly root: THREE.Object3D;
  /** The view's floating origin in metres (the detail noise is laid on the world's grid). */
  originM(): readonly [number, number, number];
  /** Whether the density overlay draws. */
  readonly overlay: boolean;
  /** A gas material's look (by its material id). */
  gasLook(material: number): FogSlotLook;
  /** Before a frame the march draws it (the eye's place for the view's diagnostics). */
  frame?(camera: THREE.Camera): void;
}

/** What the post stack hands the stage: the picture so far, the scene pass's depth, the drawn camera's matrices, the scene's lights. */
export interface FogMarchInput {
  readonly color: N;
  readonly depth: N;
  readonly invProjection: N;
  readonly cameraWorld: N;
  readonly lights: () => readonly THREE.Object3D[];
  /** The scene pass's render scale now. */
  readonly scale: number;
  /** The sizes textures drawn at a share of the scene pass's are made at (absent or null: the picture's own, made again when it changes). */
  readonly rooms?: PictureRooms | null;
  /** Whether the stack resolves frames over time (the start offset changes every frame). */
  readonly temporal: boolean;
}

/** The stage's nodes as built: the composite over the picture, and the node that draws the march into its own target (its program is that quad's). */
export interface FogMarchBuilt {
  readonly node: N;
  readonly target: N;
  setScale(scale: number): void;
  dispose(): void;
}

/** The stage as the post stack takes it. */
export interface FogMarchStage {
  /** The march's tier row it was built for (the stack is built again when it changes). */
  readonly key: string;
  build(input: FogMarchInput): FogMarchBuilt;
  /** Before `camera`'s picture is drawn: its window's uniforms, the slots' looks and the sun's direction (`keyLight`: away from the sun). */
  update(camera: THREE.Camera, keyLight: readonly [number, number, number] | null): void;
}

/** The stage's numbers (uniforms; set before each frame, no program change). */
class FogMarchUniforms {
  /** 1 while a window holds gas to draw (and the pass is not hidden). */
  readonly active = uniform(0);
  readonly overlay = uniform(0);
  /** The window's first corner (the root's frame, metres), its texels, where its corner lies in the texture (w: metres a texel). */
  readonly boxMin = uniform(new THREE.Vector3());
  readonly size = uniform(new THREE.Vector3(1, 1, 1));
  readonly phase = uniform(new THREE.Vector4(0, 0, 0, 1));
  /** The chunks holding gas, met with the window (the root's frame, metres). */
  readonly lo = uniform(new THREE.Vector3());
  readonly hi = uniform(new THREE.Vector3());
  /** World to the root's frame; the floating origin (metres); toward the sun in the root's frame. */
  readonly toRoot = uniform(new THREE.Matrix4());
  readonly originM = uniform(new THREE.Vector3());
  readonly sunDir = uniform(new THREE.Vector3(0, 1, 0));
  /** The finest step a ray takes (metres; 0: every ray takes the tier's steps), and the thin gases' bound toward the sun (0: none is thin). */
  readonly finestM = uniform(0);
  readonly thinSun = uniform(0);
  /** The way one read may stand for where thin gases alone are near (metres; 0: every step is read). */
  readonly thinM = uniform(0);
  /** 1: the march steps over air at once; 0: every step is read. */
  readonly overAir = uniform(1);
  /** A frame count for the start offset. */
  readonly frame = uniform(0);
  /** Each slot's colour and extinction a metre, and its lit share, glow and noise size. */
  readonly looks: N = uniformArray(Array.from({ length: GAS_WINDOW_SLOTS + 1 }, () => new THREE.Vector4()), 'vec4');
  readonly lights: N = uniformArray(Array.from({ length: GAS_WINDOW_SLOTS + 1 }, () => new THREE.Vector4()), 'vec4');
}

/** The scene's depth a pixel of the march's target (`share` of the scene pass's size) goes to: its own, or below full size {@link fogTexelDepth}. */
function texelDepth(depth: N, share: number): N {
  if (share >= 1) return depth.sample(uv()).x;
  const size = ivec2(depth.size(int(0))).toVar();
  // The four pixels round the texel's middle, which at half size is the corner between them.
  const first = ivec2(floor(uv().mul(vec2(size)).sub(0.5))).toVar();
  const at = (x: number, y: number): N => depth.load(min(first.add(ivec2(x, y)), size.sub(1))).x;
  const texel = ivec2(screenCoordinate.xy);
  return fogTexelDepth(TSL_FOG_OPS, [at(0, 0), at(1, 0), at(0, 1), at(1, 1)], texel.x.add(texel.y).bitAnd(1).equal(1));
}

/** Frames a stage built with no gas near draws its pass for all the same: what makes its programs (three makes some a frame later). */
const IDLE_DRAWS = 4;

/** A 1-texel window in the stage's texture until a window's texture is there (its format and kind are the window's; `texel`: one of its empty air). */
function blankWindow(texel: 'gas' | 'air' = 'gas'): THREE.Data3DTexture {
  const t = new THREE.Data3DTexture(new Uint8Array(texel === 'gas' ? 2 : 1), 1, 1, 1);
  t.format = texel === 'gas' ? THREE.RGFormat : THREE.RedFormat;
  t.type = THREE.UnsignedByteType;
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

/** The window of `s` drawn in the picture `camera` sees (absent: the first's). */
const drawnWindow = (s: FogMarchSource, camera?: THREE.Camera): FogDensityWindow | null => {
  const w = camera === undefined ? s.window : (s.windowOf?.(camera) ?? s.window);
  return w === null || w.texture === null ? null : w;
};

/**
 * The march and the views that hand it their gas: the views register as sources ({@link watch}), the post stack takes
 * the stage while one's window holds gas ({@link included}). One window is drawn: the first source's that holds gas
 * (a page draws one voxel world's gas).
 */
export class FogMarch {
  private readonly sources = new Map<() => Iterable<FogMarchSource>, FogExpects>();
  /**
   * Of each picture, by its camera: its frames marched, and those at rest since a stage's nodes were last made (past
   * {@link IDLE_DRAWS} its target is not drawn).
   */
  private counts = new WeakMap<THREE.Camera, { marched: number; idle: number }>();
  /** The targets of the stages built and not disposed. */
  private readonly targets = new Set<N>();
  readonly u = new FogMarchUniforms();
  private readonly blank = blankWindow();
  /** The texture node every read of the window derives from (its value the drawn window's texture). */
  private readonly windowTex: N = texture3D(this.blank);
  /** The same of the drawn window's empty air (blank: a texel at no distance, so every step is read). */
  private readonly blankAir = blankWindow('air');
  private readonly airTex: N = texture3D(this.blankAir);
  /** The gases' noise (made with the first program that reads it). */
  private noise: THREE.Data3DTexture | null = null;
  /** Held at rest for a GPU measurement (the `fog` category's hide): the stage stays in the stack, its body skipped. */
  hidden = false;
  /** Short rays take fewer steps and thin gases one read toward the sun; false (`?fogSpares=off`): all of the tier's everywhere, to compare. */
  spares = fogSparesFromUrl(pageSearch());
  /** The optical depth one read of thin gas may stand for; 0 (`?fogThin=off`): the gas is read at every step, to compare. */
  thinDepth = fogThinFromUrl(pageSearch());
  /** The march steps over the air between gases at once; false (`?fogAir=off`): it reads every step, to compare. */
  overAir = pageFlagOn(pageSearch(), FOG_AIR_URL_PARAM);
  /** Where movers cleared interactive fog, round each group of pictures near each other: the march reads them through the first (null: no interaction field on this page, WebGL 2's). */
  private readonly presences: PerGroup<FogPresence> | null;
  private readonly sun = new THREE.Vector3();
  private readonly m = new THREE.Matrix4();
  private readonly offGpu: () => void;
  private readonly offPresenceGpu: () => void;

  constructor(
    /** The tier's fog row now. */
    private readonly terms: () => FogTierSettings,
    private readonly changed: () => void = () => undefined,
    private readonly interactions: PerGroup<InteractionField> | null = null,
  ) {
    const presence = (): FogPresence => new FogPresence(interactions!.first, (p) => this.regrowRateNode(p));
    this.presences = interactions === null ? null : new PerGroup(presence(), presence, (field) => field.dispose());
    this.offGpu = gpuPassHides.register({
      category: 'fog',
      name: 'voxel fog march',
      present: () => this.included,
      hide: (h) => {
        this.hidden = h;
        this.changed();
      },
    });
    this.offPresenceGpu = gpuPassHides.register({
      category: 'fog',
      name: 'fog presence field',
      present: () => this.presence?.isLive() === true,
      hide: (h) => {
        for (const field of this.presences?.all ?? []) field.hidden = h;
        this.changed();
      },
    });
  }

  /** The presence field the march reads (null: none on this page). */
  get presence(): FogPresence | null {
    return this.presences?.first ?? null;
  }

  /** A page's views hand their gas to the march from now on (`views`: those drawing now); returns the release. */
  watch(views: () => Iterable<FogMarchSource>, expects: FogExpects = { gas: () => false, interactive: () => false }): () => void {
    this.sources.set(views, expects);
    return () => void this.sources.delete(views);
  }

  /** The source drawn: the first whose window holds gas and has its texture. */
  current(): FogMarchSource | null {
    for (const views of this.sources.keys())
      for (const s of views()) {
        const w = s.window;
        if (w !== null && w.texture !== null && w.gasChunks > 0) return s;
      }
    return null;
  }

  /** The post stack takes the stage: some view's window holds gas. */
  get included(): boolean {
    return this.current() !== null;
  }

  /**
   * Some view may come to hold gas: a stack drawn anyway holds the stage from the start, at rest, so walking up to the
   * first fog builds no stack again in that frame.
   */
  get expected(): boolean {
    for (const expects of this.sources.values()) if (expects.gas()) return true;
    return false;
  }

  /** The stage the post stack draws (its key the tier's march row, and whether it reads the presence field). */
  stage(): FogMarchStage {
    const t = this.terms();
    const presence = this.presenceRead(t) ? this.presence : null;
    return {
      key: `${t.marchSteps}/${t.marchScale}/${t.sunSamples}/${t.lampStride}${presence !== null ? '/presence' : ''}`,
      build: (input) => this.build(input, t, presence),
      update: (camera, keyLight) => this.update(camera, keyLight),
    };
  }

  /**
   * The longest regrow time (s) of the interactive gases the window drawn for `camera`'s picture (absent: the first's)
   * holds (0: none, or the tier runs no interactive fog).
   */
  longestRegrow(t: FogTierSettings = this.terms(), camera?: THREE.Camera): number {
    const s = t.interactive ? this.current() : null;
    const w = s === null ? null : drawnWindow(s, camera);
    if (s === null || w === null) return 0;
    let most = 0;
    for (let slot = 1; slot <= GAS_WINDOW_SLOTS; slot++) {
      const material = w.slotMaterials[slot]!;
      if (material === 0) continue;
      most = Math.max(most, s.gasLook(material).regrowSeconds);
    }
    return most;
  }

  /** Whether the march's program reads the presence field: a view may come to hold interactive gas, at a tier that runs it. */
  private presenceRead(t: FogTierSettings): boolean {
    if (this.presence === null || !t.interactive) return false;
    for (const expects of this.sources.values()) if (expects.interactive()) return true;
    return false;
  }

  /**
   * The frame's step of the presence field, after the interaction field's pass, for pictures seen by `cameras` (`now`
   * seconds, its clock; `wind` the global wind's velocity, m/s x and z): it runs only while the window drawn there holds
   * interactive gas.
   */
  presenceFrame(renderer: Parameters<FogPresence['update']>[0], cameras: readonly THREE.Camera[], now: number, wind: readonly [number, number]): void {
    const { presences, interactions } = this;
    if (presences === null) return;
    presences.follow(cameras, presences.first.window.side / 2, 0, (field, from) => field.startFrom(renderer, from));
    presences.each((field, { middle, cameras: of }) => {
      const longest = this.longestRegrow(this.terms(), of[0]);
      if (longest <= 0) return field.rest();
      // Its pass reads the gases' regrow rates where movers cleared them.
      this.aim(of[0]!);
      if (field.update(renderer, [middle.x, middle.y, middle.z], now, wind, longest, interactions!.of(of[0]!))) this.changed();
    }, (field) => field.rest());
  }

  /** The picture `camera` sees is drawn next: the march reads what was cleared round it. */
  enter(camera: THREE.Camera): void {
    this.presence?.show(this.presences!.of(camera));
  }

  /** The regrow rate (1/s; 0: none or not interactive) of the gas the drawn window holds at a world point (vec3), in a shader. */
  private regrowRateNode(world: N): N {
    const u = this.u;
    const w = u.toRoot.mul(vec4(world, 1)).xyz.sub(u.boxMin).div(u.phase.w).toVar();
    const inBox = w.x.greaterThanEqual(0).and(w.y.greaterThanEqual(0)).and(w.z.greaterThanEqual(0)).and(w.x.lessThan(u.size.x)).and(w.y.lessThan(u.size.y)).and(w.z.lessThan(u.size.z));
    const slot = int(round(this.windowTex.load(ivec3(mod(floor(w).add(u.phase.xyz), u.size))).g.mul(255)));
    const regrow = u.lights.element(slot).w;
    return select(inBox.and(u.active.greaterThan(0.5)).and(regrow.greaterThan(0)), float(1).div(max(regrow, 1e-3)), float(0));
  }

  /** Before a picture is drawn: its window's uniforms and texture, its slots' looks, the sun. */
  update(camera: THREE.Camera, keyLight: readonly [number, number, number] | null): void {
    const u = this.u;
    const s = this.aim(camera);
    const count = this.counts.get(camera) ?? { marched: 0, idle: 0 };
    this.counts.set(camera, count);
    if (s === null) {
      // At rest the march's pass is not drawn once its programs were made: the picture's composite does not read it.
      count.idle += 1;
      this.setDrawn(count.idle <= IDLE_DRAWS);
      return;
    }
    this.setDrawn(true);
    s.frame?.(camera);
    u.overlay.value = s.overlay ? 1 : 0;
    const o = s.originM();
    (u.originM.value as THREE.Vector3).set(o[0], o[1], o[2]);
    const sun = keyLight === null ? this.sun.set(0, 1, 0) : this.sun.set(-keyLight[0], -keyLight[1], -keyLight[2]);
    (u.sunDir.value as THREE.Vector3).copy(sun.transformDirection(this.m));
    u.frame.value = count.marched = (count.marched + 1) % 1024;
  }

  /** What reads the window reads the one round `camera`'s eye from here on: its place, its texture and its slots' looks. Returns whose it is (null: no gas is drawn there). */
  private aim(camera: THREE.Camera): FogMarchSource | null {
    const u = this.u;
    const s = this.current();
    const w = s === null ? null : drawnWindow(s, camera);
    if (s === null || w === null) {
      u.active.value = 0;
      // The window's texture is disposed with it: a program still in the stack reads the blank one.
      if (this.windowTex.value !== this.blank) this.windowTex.value = this.blank;
      if (this.airTex.value !== this.blankAir) this.airTex.value = this.blankAir;
      return null;
    }
    u.active.value = this.hidden ? 0 : 1;
    if (this.windowTex.value !== w.texture) this.windowTex.value = w.texture;
    const air = w.airTexture ?? this.blankAir;
    if (this.airTex.value !== air) this.airTex.value = air;
    const box = w.box.value as THREE.Vector4;
    const phase = w.phase.value as THREE.Vector4;
    (u.boxMin.value as THREE.Vector3).set(box.x, box.y, box.z);
    (u.size.value as THREE.Vector3).set(w.size[0], w.size[1], w.size[2]);
    (u.phase.value as THREE.Vector4).copy(phase);
    const b = w.gasBounds();
    (u.lo.value as THREE.Vector3).set(b.lo[0], b.lo[1], b.lo[2]);
    (u.hi.value as THREE.Vector3).set(b.hi[0], b.hi[1], b.hi[2]);
    s.root.updateWorldMatrix(true, false);
    (u.toRoot.value as THREE.Matrix4).copy(this.m.copy(s.root.matrixWorld).invert());
    const looks = u.looks.array as THREE.Vector4[];
    const lights = u.lights.array as THREE.Vector4[];
    const held: FogSlotLook[] = [];
    for (let slot = 1; slot <= GAS_WINDOW_SLOTS; slot++) {
      const material = w.slotMaterials[slot]!;
      if (material === 0) continue; // A freed slot is a hole: the window frees the slots of gases it no longer holds.
      const g = s.gasLook(material);
      held.push(g);
      looks[slot]!.set(g.colour[0], g.colour[1], g.colour[2], g.perMetre);
      lights[slot]!.set(g.lit, g.glow, g.noiseMetres, g.regrowSeconds);
    }
    const thin = this.spares && this.thinDepth > 0 ? held.filter((g) => fogThinGas(phase.w, g)) : [];
    u.thinM.value = thin.reduce((step, g) => Math.min(step, fogThinStep(phase.w, g, this.thinDepth)), thin.length === 0 ? 0 : Infinity);
    // (Thin gases alone in the whole window: the steps themselves are as long, no read needs to look for another.)
    u.finestM.value = !this.spares ? 0 : thin.length > 0 && thin.length === held.length ? u.thinM.value : fogFinestStep(phase.w, held);
    u.thinSun.value = this.spares ? FOG_THIN_SUN : 0;
    u.overAir.value = this.overAir ? 1 : 0;
    return s;
  }

  private setDrawn(on: boolean): void {
    for (const t of this.targets) t.autoUpdate = on;
  }

  /** The march's target and its composite over `input.color`. */
  private build(input: FogMarchInput, t: FogTierSettings, presence: FogPresence | null): FogMarchBuilt {
    const { depth, invProjection, cameraWorld } = input;
    const eye = cameraWorld.mul(vec4(0, 0, 0, 1)).xyz;
    const march = fogLitNode(eye, input.lights, 'vec4', (terms) => this.marchNode(terms, input, t, presence));
    // Beside the fog, how far its texel marched: what the composite weighs it by.
    const endM = min(getViewPosition(uv(), texelDepth(depth, t.marchScale), invProjection).z.negate(), FARTHEST_END_M);
    const target: N = drawnTexture(outputStruct(march, vec4(endM, 0, 0, 1)), { type: THREE.HalfFloatType, count: 2, resolutionScale: input.scale * t.marchScale });
    const drawnInto = target.renderTarget as THREE.RenderTarget;
    const endTexture = drawnInto.textures[1]!;
    endTexture.format = THREE.RedFormat;
    endTexture.minFilter = endTexture.magFilter = THREE.NearestFilter;
    const part = input.rooms != null ? drawInPart(drawnInto, input.rooms.at(t.marchScale)) : null;
    const marched: N = part !== null ? partTexture(drawnInto.texture, part, target) : target;
    const ends: N = part !== null ? partTexture(endTexture, part, target) : texture(endTexture);
    this.targets.add(target);
    this.counts = new WeakMap();
    const u = this.u;
    const base = input.color;
    const node = Fn(() => {
      const src = vec4(base).toVar();
      const out = src.toVar();
      If(u.active.greaterThan(0.5), () => {
        const coord = uv();
        const z = getViewPosition(coord, depth.sample(coord).x, invProjection).z.negate().toVar();
        const lowSize = vec2(marched.size(int(0)));
        const p = coord.mul(lowSize).sub(0.5);
        const i = floor(p);
        const f = p.sub(i);
        const sum = vec4(0).toVar();
        const weight = float(0).toVar();
        for (const [cx, cy] of [
          [0, 0],
          [1, 0],
          [0, 1],
          [1, 1],
        ] as const) {
          const at = i.add(vec2(cx, cy)).add(0.5).div(lowSize);
          const bil = (cx === 1 ? f.x : f.x.oneMinus()).mul(cy === 1 ? f.y : f.y.oneMinus());
          const k = fogTexelWeight(TSL_FOG_OPS, bil, ends.sample(at).x, z);
          sum.addAssign(marched.sample(at).mul(k));
          weight.addAssign(k);
        }
        const fog = sum.div(weight);
        out.assign(vec4(src.rgb.mul(fog.a).add(fog.rgb), src.a.mul(fog.a).add(fog.a.oneMinus())));
      });
      return out;
    })();
    return {
      node,
      target,
      setScale: (scale) => target.setResolutionScale(scale * t.marchScale),
      dispose: () => {
        this.targets.delete(target);
        target.dispose();
      },
    };
  }

  /** One pixel's march (vec4: its colour premultiplied, the light let through). */
  private marchNode(terms: FogLightTerms, input: FogMarchInput, t: FogTierSettings, presence: FogPresence | null): N {
    const o = TSL_FOG_OPS;
    const u = this.u;
    const win = this.windowTex;
    const air = this.airTex;
    const noiseTex: N = texture3D((this.noise ??= fogNoiseTexture()));
    const { depth, invProjection, cameraWorld } = input;
    return Fn(() => {
      const out = vec4(0, 0, 0, 1).toVar();
      If(u.active.greaterThan(0.5), () => {
        const coord = uv();
        const view = getViewPosition(coord, texelDepth(depth, t.marchScale), invProjection);
        const eye = cameraWorld.mul(vec4(0, 0, 0, 1)).xyz.toVar();
        const toScene = cameraWorld.mul(vec4(view, 1)).xyz.sub(eye);
        const sceneM = length(toScene).toVar();
        const dir = toScene.div(max(sceneM, 1e-5)).toVar();
        const eyeL = u.toRoot.mul(vec4(eye, 1)).xyz.toVar();
        const dirL = u.toRoot.mul(vec4(dir, 0)).xyz.toVar();
        const tNear = float(0).toVar();
        const tFar = sceneM.toVar();
        for (const a of ['x', 'y', 'z'] as const) {
          const [t0, t1] = fogSlab(o, eyeL[a], dirL[a], u.lo[a], u.hi[a]);
          tNear.assign(max(tNear, t0));
          tFar.assign(min(tFar, t1));
        }
        If(tFar.greaterThan(tNear), () => {
          const texelM = u.phase.w;
          const winAt = (pL: N): N => pL.sub(u.boxMin).div(texelM);
          const airAt = (w: N): N => round(air.load(ivec3(min(floor(mod(w.add(u.phase.xyz), u.size).div(AIR_BLOCK_TEXELS)), u.size.div(AIR_BLOCK_TEXELS).sub(1)))).r.mul(255));
          // Blocks of the empty air a metre goes along the axis the ray goes furthest on.
          const across = max(max(abs(dirL.x), abs(dirL.y)), abs(dirL.z)).div(texelM.mul(AIR_BLOCK_TEXELS)).toVar();
          const steps = int(fogRaySteps(o, tFar.sub(tNear), u.finestM, t.marchSteps)).toVar();
          const dt = tFar.sub(tNear).div(float(steps)).toVar();
          const longest = fogLongestRead(o, u.thinM, dt).toVar();
          const jitter = fogPixelJitter(input.temporal, u.frame).toVar();
          const density = (w: N): N => {
            const fade = o.min(o.min(fogEdgeFade(o, w.x, u.size.x), fogEdgeFade(o, w.y, u.size.y)), fogEdgeFade(o, w.z, u.size.z));
            return win.sample(w.add(u.phase.xyz).div(u.size)).r.mul(fade);
          };
          const T = float(1).toVar();
          const W = float(0).toVar();
          const sc = vec3(0).toVar();
          const slit = float(0).toVar();
          const sglow = float(0).toVar();
          const sshade = float(0).toVar();
          const sp = vec3(0).toVar();
          const most = float(0).toVar();
          // The local lights: their weighed sum; of the run of reads they are read for next, the fog of each and the steps it stands for, and its first step.
          const stride = terms.lamps ? Math.min(t.lampStride, FOG_LAMP_RUN) : 0;
          const sl = vec3(0).toVar();
          const held = vec4(0).toVar();
          const spans = vec4(0).toVar();
          const first = int(0).toVar();
          const reads = int(0).toVar();
          const each = (v: N): N[] => [v.x, v.y, v.z, v.w].slice(0, stride);
          // Blocks a step goes along the axis it goes furthest on.
          const reach = across.mul(dt).toVar();
          const alongAt = (step: N): N => tNear.add(step.mul(dt));
          const i = int(0).toVar();
          Loop(i.lessThan(steps), () => {
            // The steps this read stands for: more than one where thin gases alone are near.
            const k = float(1).toVar();
            If(longest.greaterThan(1.5), () => {
              const clear = floor(airAt(winAt(eyeL.add(dirL.mul(alongAt(float(i)))))).div(16)).toVar();
              k.assign(min(fogStepsAtOnce(o, clear, reach, longest), float(steps.sub(i))));
            });
            const next = i.add(int(k)).toVar();
            const tt = alongAt(float(i).add(jitter.mul(k))).toVar();
            const pL = eyeL.add(dirL.mul(tt)).toVar();
            const w = winAt(pL).toVar();
            const far = mod(airAt(w), 16).mul(u.overAir).toVar();
            const d = float(0).toVar();
            if (stride > 0) spans.element(reads.mod(stride)).assign(k);
            // Air as far as `far` says: on to the first step that may lie in gas.
            If(far.greaterThan(0.5), () => {
              next.assign(i.add(int(max(k, fogAirSteps(o, far, reach)))));
            }).Else(() => {
              d.assign(density(w));
            });
            If(d.greaterThan(0), () => {
              const slotAt = (t: N): N => win.load(ivec3(mod(t.add(u.phase.xyz), u.size))).g;
              const near = slotAt(floor(w)).toVar();
              // The rim's outer half texel: the nearest texel holds none, the highest of the eight the read blends.
              If(near.lessThan(0.5 / 255), () => {
                const i = floor(w.sub(0.5));
                for (let c = 0; c < 8; c++) near.assign(max(near, slotAt(i.add(vec3(c & 1, (c >> 1) & 1, (c >> 2) & 1)))));
              });
              const slot = int(round(near.mul(255)));
              const look = u.looks.element(slot);
              const light = u.lights.element(slot);
              const p = eye.add(dir.mul(tt)).toVar();
              // (Each worked out only where its gas has it: a thin haze without either crosses many pixels.)
              const noise = float(1).toVar();
              If(light.z.greaterThan(0), () => {
                noise.assign(fogNoiseFactor(o, noiseTex.sample(pL.add(u.originM).div(light.z.mul(FOG_NOISE_TILE))).level(0).r, float(1)));
              });
              // Interactive gas is thinned where a mover passed (its material's regrow time above 0).
              const kept = d.toVar();
              if (presence !== null) {
                If(light.w.greaterThan(0), () => {
                  kept.mulAssign(presence.thinNode(p).oneMinus());
                });
              }
              const sigma = kept.mul(look.w).mul(noise);
              let shade: N = float(1);
              if (t.sunSamples > 0) {
                const tau = float(0).toVar();
                const read = (r: { readonly at: number; readonly len: number }): void => {
                  tau.addAssign(density(winAt(pL.add(u.sunDir.mul(texelM.mul(r.at))))).mul(look.w).mul(texelM.mul(r.len)));
                };
                const whole = fogSunWhole(t.sunSamples);
                If(look.w.mul(texelM.mul(whole.len)).lessThan(u.thinSun), () => read(whole)).Else(() => {
                  for (let k = 0; k < t.sunSamples; k++) read(fogSunRead(k));
                });
                shade = terms.shadeAt(p).mul(o.exp(tau.negate()));
              }
              const s = fogStep(o, T, sigma, dt.mul(k));
              const sw = s.w.toVar();
              T.assign(s.T);
              W.addAssign(sw);
              sc.addAssign(look.xyz.mul(sw));
              slit.addAssign(light.x.mul(sw));
              sglow.addAssign(light.y.mul(sw));
              sshade.addAssign(shade.mul(sw));
              sp.addAssign(p.mul(sw));
              most.assign(max(most, d));
              if (stride > 0) held.element(reads.mod(stride)).assign(sw);
            });
            const runEnds = (): void => {
              if (stride > 0) {
                const fog = each(held).reduce((x, w) => x.add(w)).toVar();
                If(fog.greaterThan(0), () => {
                  const at = alongAt(float(first).add(fogLampReadAt(o, each(held), each(spans), jitter)));
                  sl.addAssign(terms.lampsAt(eye.add(dir.mul(at))).mul(fog));
                });
                held.assign(vec4(0));
                spans.assign(vec4(0));
                first.assign(next);
              }
              If(T.lessThan(FOG_MARCH_CLEAR), () => {
                Break();
              });
            };
            // A run ends after `stride` reads, before a stretch of air, and with the ray.
            if (stride <= 1) runEnds();
            else {
              If(reads.add(1).mod(stride).equal(0).or(next.sub(i).greaterThan(int(k))).or(next.greaterThanEqual(steps)), runEnds);
            }
            reads.addAssign(1);
            i.assign(next);
          });
          const mid = sp.div(max(W, 1e-6)).toVar();
          if (t.sunSamples === 0) sshade.assign(W.mul(terms.shadeAt(mid)));
          const colour = fogResolve(o, W, sc, slit, sglow, sshade, terms.sun, terms.ambientAt(mid), sl);
          const [thin, half, full] = FOG_OVERLAY_RAMP.map((c) => vec3(...c));
          const ramp = mix(mix(thin, half, min(most.mul(2), 1)), full, max(most.mul(2).sub(1), 0));
          const shown = select(most.greaterThan(0), float(FOG_OVERLAY_ALPHA), float(0));
          out.assign(select(u.overlay.greaterThan(0.5), vec4(ramp.mul(shown), shown.oneMinus()), vec4(colour, T)));
        });
      });
      return out;
    })();
  }

  dispose(): void {
    this.offGpu();
    this.offPresenceGpu();
    for (const field of this.presences?.all ?? []) field.dispose();
    this.blank.dispose();
    this.blankAir.dispose();
    this.noise?.dispose();
  }
}
