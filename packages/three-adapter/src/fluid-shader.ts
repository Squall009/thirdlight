/**
 * The fluid shader: one TSL program for every liquid surface, a voxel
 * world's liquid part and a mesh of the `water` shader kind alike, drawn
 * from a fluid block (project-model `voxel-fluid.ts`, every field resolved).
 *
 * - **Order.** Transparent, so it sorts with the other blended draws (back
 *   to front by object), depth tested and writing depth (what is drawn after
 *   it, fog in front of it among them, is tested against the surface, and
 *   the reflections' rays start from it). Both faces, in one draw: the
 *   surface seen from below draws too (the fog under it is the post stack's
 *   underwater pass, fluid-underwater.ts).
 * - **Seen from below**: inside Snell's window ({@link FLUID_SNELL_COS})
 *   the world above shows through, bent by the normal; outside it the
 *   surface mirrors the water under it (total internal reflection), drawn
 *   as the fluid's underwater fog colour, unlit.
 * - **Waves**: project-model's wave sum ({@link waveSum}, the one
 *   definition the simulation's `ctx.water` reads), written in TSL by
 *   {@link TSL_WAVE_MATH} step for step, the tier's rows of the set summed
 *   (`waveRows`) and those past the fluid's count switched off. The wind is
 *   the material library's waves' wind (`WindField.waveSample`: the engine's
 *   gust pattern, as the simulation reads). The vertex stage moves a vertex
 *   by them times its share away from the shore ({@link
 *   FLUID_WAVE_SHORE_FADE_M}), so the waterline never leaves its bank; the
 *   normal is summed again at the pixel, where the still surface under it
 *   lies.
 * - **From near to far one surface.** The far field's water is drawn with
 *   this look too (fluid-far-shader.ts: the same waves, pattern, colours and
 *   foam on flat faces). A wave or a pattern too short for a pixel to show
 *   leaves its normal and widens its roughness instead, by the pixel's own
 *   footprint, and waves that do not move the vertices are read where a view
 *   ray would have met them (fluid-filter.ts), so both sides of a hand-over
 *   look alike; a surface that gives way to it says where ({@link
 *   FluidSurface.band}, fluid-band.ts).
 * - **Colour by depth.** The view ray's length through the liquid is the
 *   scene's depth behind the pixel (a copy of the depth buffer as drawn
 *   before transparent surfaces) less the surface's, as the gas draw reads
 *   it. Light through it falls as exp(−absorption × length); what is seen
 *   through is tinted toward the shallow colour as it fades, and the deep
 *   colour takes the share absorbed or scattered (`scattering`: haze). The
 *   deep colour is lit (the sun, lamps, the light volume); what is seen
 *   through is the scene as drawn (already lit), added unlit.
 * - **Refraction** (where the tier has it, project-model's `FluidTierSettings`): the
 *   scene behind read from a copy of the scene colour made before the first
 *   liquid draw of a render (`frame-copy.ts`: one copy a render, at
 *   the render's size, for every fluid program together), offset by the
 *   surface's normal and `refraction`; an
 *   offset that lands on something in front of the surface reads straight
 *   behind instead. Without it (the low tier) the liquid blends over the
 *   scene by its opacity: no copy is made.
 * - **Reflections** are the lit material's own: the sky and environment
 *   (screen-space reflections are for opaque surfaces); `fresnel` turns what
 *   is seen through toward the surface's own colour at grazing angles.
 * - **Normals moved by the flow**: a detail pattern (the fluid's normal map,
 *   else the engine's own: fluid-pattern.ts) read twice, half a period apart, each
 *   dragged along the flow and restarting while its weight is zero (the
 *   flow-map method), stretched by the flow's `stretch` and the constant
 *   `drift`; on tops only (sides and bottoms keep their face's normal).
 * - **Ripples** from the ripple field round the camera (`fluid-ripples.ts`:
 *   what moves through the water and splashes): their slope bends the
 *   normal of a top, scaled by the fluid's `foam.interaction` (how strongly
 *   things moving through it stir it; 0: never). Pixels only: the vertices
 *   lie half a metre apart, coarser than a ripple.
 * - **Foam** where the shore is near (within `foam.shoreWidth`, its band
 *   breathing in and out: the lapping; a voxel liquid's shore the farther
 *   of its cells' distance and the water's depth there, so the band follows
 *   the drawn waterline), where the flow runs faster than
 *   `foam.speedThreshold` and where the ripples are steep (what moves through
 *   it), broken up by the detail pattern.
 * - **Glow**: the material's emissive (colour × strength, when `look.glow`)
 *   times its deep colour, added unlit; the light volume takes a glowing
 *   liquid's cells as emitters by the voxel surfaces' rule
 *   (voxel-light-volume-liquid.ts).
 *
 * A material that names a graph draws the graph in place of this look, with
 * this shader's terms as the graph's `fluid` node ({@link fluidGraphInputs}).
 */
import { FLUID_DEFAULTS, WAVE_SET, waveFractions, waveHeightScale, waveSum, type FluidTierSettings, type ResolvedVoxelFluid, type WaveInputs, type WaveLine, type WaveMath, type WaveSum } from '@thirdlight/project-model';
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { MovingWaterRead } from './moving-water';
import type { N } from './effects-tsl';
import { bandWaves, nearKeeps, type FluidBand } from './fluid-band';
import { alongView2, facingEye, fluidFootprint, footprintAlong, footprintOn, raisedView, rougher, shownShare, type FluidFootprint, type RaisedView } from './fluid-filter';
import { fluidPattern } from './fluid-pattern';
import { frameColor, frameDepth } from './frame-copy';
import type { GraphFluid } from './material-graph-types';
import { pageSearch } from './renderer-factory';
import type { WaveWindSample } from './wind-field';

const TSL: N = TSLTyped;
const { Fn, If, abs, attribute, cameraFar, cameraNear, cameraPosition, cameraViewMatrix, clamp, dot, exp, float, fract, length, max, min, mix, modelWorldMatrix, modelWorldMatrixInverse, normalize, perspectiveDepthToViewZ, positionGeometry, positionView, positionWorld, pow, screenUV, select, sin, smoothstep, sqrt, texture, uniform, varying, vec2, vec3, vec4 } = TSL;

/**
 * Where a voxel liquid sorts among the transparent draws: before them all (three sorts by render order, then
 * distance). The liquid writes depth, so fog, glass and particles drawn after it are tested against its surface: fog
 * over water and water seen through fog both draw right whichever is nearer.
 */
export const FLUID_RENDER_ORDER = -1;

/**
 * Snell's window seen from below: light from above reaches the eye only within the critical angle of the surface's
 * normal (water's index 1.33: asin(1 / 1.33), about 48.6°), whose cosine this is; outside it the surface mirrors the
 * water under it (total internal reflection). The edge is softened over this much of the cosine.
 */
export const FLUID_SNELL_COS = Math.sqrt(1 - 1 / (1.33 * 1.33));
const FLUID_SNELL_EDGE = 0.04;

/** Metres from the shore over which the waves grow from nothing to their full height (the waterline stays on its bank). */
export const FLUID_WAVE_SHORE_FADE_M = 1;
/** The most liquid a view ray is coloured through (metres): past it the deep colour alone. */
export const FLUID_DEPTH_CAP_M = 64;
/** How far (screen share) a refracted read may move at a refraction of 1, over a metre of liquid or more. */
const FLUID_REFRACTION_UV = 0.04;
/**
 * The slope the engine's detail pattern (about −1 … 1 a component) is read at before `normalScale`:
 * a water normal map's typical slope, so a fluid without a map of its own glints in small sparkles, not in patches.
 */
const FLUID_NOISE_SLOPE = 0.2;
/** How long the detail pattern's own waves are, in repeats of it (the engine's noise; a normal map's), and the variance of its slopes at a `normalScale` of 1. */
const FLUID_NOISE_WAVE = 1.5;
const FLUID_MAP_WAVE = 0.5;
const FLUID_DETAIL_VARIANCE = 0.0035;
/** How long the gusts' patches are that the waves swell in (metres): their mean is drawn once a pixel covers most of one. */
const FLUID_GUST_M = 8;

/**
 * The page flag for comparisons: `?fluidLook=flat` draws the built-in look without its detail pattern (none of its
 * texture reads: flat normals and unbroken foam), so a measurement can tell what the pattern costs.
 */
export const FLUID_LOOK_URL_PARAM = 'fluidLook';

/** Whether a page's query string asks for the flat look (`flat`). */
export function fluidLookFlatFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(FLUID_LOOK_URL_PARAM) === 'flat';
}
/** Seconds of one flow-map period (each detail read restarts once a period, unseen). */
const FLUID_FLOW_PERIOD_S = 2;
/** How fast the shore's foam band breathes (radians a second) and how many crests a metre of it holds. */
const FLUID_LAP_RATE = 1.3;
const FLUID_LAP_PER_M = 2.5;
/** The foam's colour (linear) and how much of the surface it covers at its strongest. */
const FLUID_FOAM_ALBEDO = 0.85;
const FLUID_FOAM_COVER = 0.9;
/** The ripples' slope over which they foam fully (from a third of it), times the fluid's interaction strength. */
const FLUID_RIPPLE_FOAM_SLOPE = 0.6;
/** The rows of the wave set (the most a tier's `waveRows` sums; a fluid's count switches the rest off). */
const WAVE_ROWS = WAVE_SET.length;

/** What a fluid shader draws with besides its fluid: the material library's clock for fluids and the waves' wind. */
export interface FluidEnv {
  /** Seconds (the running game's clock, else the shared one: what the library's `tick` is given). */
  readonly time: N;
  /** The wind the waves read at a world ground point (vec2 x, z): vec4(direction x, z, strength with gusts, turbulence). */
  readonly wind: WaveWindSample;
  /** The ripple field round the camera (absent: flat ripples, as on a page without one). */
  readonly ripples?: FluidRipples;
  /** The surface of water that moves, near the eye (absent: water stands where its cells have it). */
  readonly moving?: MovingWaterRead;
}

/** What the shader reads of the ripple field at a world ground point (vec2 x, z). */
export interface FluidRipples {
  /** Metres over the still surface (0 off the field). */
  heightNode(p: N): N;
  /** The unit normal (world; straight up off the field). */
  normalNode(p: N): N;
}

/** {@link WaveMath} over TSL nodes: the shader's arithmetic in the order the CPU sums (32-bit floats). */
export const TSL_WAVE_MATH: WaveMath<N, N> = Object.freeze({
  num: (v: number) => float(v),
  add: (a: N, b: N) => a.add(b),
  sub: (a: N, b: N) => a.sub(b),
  mul: (a: N, b: N) => a.mul(b),
  div: (a: N, b: N) => a.div(b),
  neg: (a: N) => a.negate(),
  min: (a: N, b: N) => min(a, b),
  max: (a: N, b: N) => max(a, b),
  sqrt: (a: N) => TSL.sqrt(a),
  sin: (a: N) => sin(a),
  cos: (a: N) => TSL.cos(a),
  floor: (a: N) => TSL.floor(a),
  // WGSL leaves pow(0, y) undefined: 0 to the power 0 is 1, to any other power 0, as in JavaScript.
  pow: (a: N, b: N) => select(a.greaterThan(0), pow(max(a, 1e-30), b), select(b.equal(0), float(1), float(0))),
  greater: (a: N, b: N) => a.greaterThan(b),
  choose: (c: N, yes: N, no: N) => select(c, yes, no),
});

const TWO_PI = 2 * Math.PI;

const linear = (hex: string): THREE.Color => new THREE.Color(hex);

/** A fluid block as the shader's uniforms (one set a material; set again when its record changes, no program change). */
export class FluidUniforms {
  readonly deep = uniform(new THREE.Color());
  readonly shallow = uniform(new THREE.Color());
  readonly absorption = uniform(0);
  readonly scattering = uniform(0);
  readonly roughness = uniform(0);
  readonly refraction = uniform(0);
  readonly normalScale = uniform(0);
  readonly normalTiling = uniform(1);
  readonly fresnel = uniform(0);
  /** Linear radiance before the deep colour (0: no glow). */
  readonly glow = uniform(new THREE.Vector3());
  readonly stretch = uniform(1);
  readonly drift = uniform(new THREE.Vector2());
  readonly foamWidth = uniform(0);
  readonly foamSpeed = uniform(0);
  /** How strongly what moves through it stirs it (the ripples' and their foam's scale). */
  readonly interaction = uniform(1);
  /** The fog colour seen under the surface: what the surface mirrors from below outside Snell's window. */
  readonly underFog = uniform(new THREE.Color());
  /** Each wave's place in its period now (8, two vec4s), worked out on the page in double precision before each render. */
  private readonly fractionNodes: N[] = [];
  private wavelength = 1;
  readonly waves: WaveInputs<N> = {
    amplitude: uniform(0),
    wavelength: uniform(1),
    steepness: uniform(0),
    count: uniform(0),
    windTurn: uniform(0),
    windDrive: uniform(0),
  };

  constructor(f: ResolvedVoxelFluid = resolvedDefaults(), glow: readonly [number, number, number] | null = null) {
    this.set(f, glow);
  }

  /** A block's values (and the record's glow, linear, null: none) from now on. */
  set(f: ResolvedVoxelFluid, glow: readonly [number, number, number] | null): void {
    const L = f.look;
    (this.deep.value as THREE.Color).copy(linear(L.deepColor!));
    (this.shallow.value as THREE.Color).copy(linear(L.shallowColor!));
    this.absorption.value = L.absorption!;
    this.scattering.value = L.scattering!;
    this.roughness.value = L.roughness!;
    this.refraction.value = L.refraction!;
    this.normalScale.value = L.normalScale!;
    this.normalTiling.value = L.normalTiling!;
    this.fresnel.value = L.fresnel!;
    const g = L.glow !== false && glow !== null ? glow : [0, 0, 0];
    (this.glow.value as THREE.Vector3).set(g[0]!, g[1]!, g[2]!);
    this.stretch.value = f.flow.stretch!;
    (this.drift.value as THREE.Vector2).set(f.flow.drift![0], f.flow.drift![1]);
    this.foamWidth.value = f.foam.shoreWidth!;
    this.foamSpeed.value = f.foam.speedThreshold!;
    this.interaction.value = f.foam.interaction!;
    (this.underFog.value as THREE.Color).copy(linear(f.underwater.fogColor ?? FLUID_DEFAULTS.underwater.fogColor));
    const w = f.waves;
    const u = this.waves as unknown as Record<string, { value: number }>;
    u['amplitude']!.value = w.amplitude!;
    u['wavelength']!.value = w.wavelength!;
    this.wavelength = w.wavelength!;
    u['steepness']!.value = w.steepness!;
    u['count']!.value = w.count!;
    u['windTurn']!.value = w.windTurn!;
    u['windDrive']!.value = w.windDrive!;
  }

  /**
   * Wave `i`'s place in its period (a node), worked out from `clock`'s value (seconds: the library's clock uniform) on
   * the page before each render, in double precision as the CPU's sum works it.
   */
  fraction(clock: N, i: number): N {
    if (this.fractionNodes.length === 0) {
      const out = new Array<number>(WAVE_SET.length).fill(0);
      for (let q = 0; q < WAVE_SET.length / 4; q++) {
        const v = new THREE.Vector4();
        this.fractionNodes.push(
          uniform(v)
            .setGroup(TSL.renderGroup)
            .onRenderUpdate(() => {
              waveFractions(this.wavelength, (clock.value as number) ?? 0, out);
              return v.set(out[q * 4]!, out[q * 4 + 1]!, out[q * 4 + 2]!, out[q * 4 + 3]!);
            }),
        );
      }
    }
    return this.fractionNodes[i >> 2]!.element(i & 3);
  }
}

/** The engine's defaults as a resolved block (no record). */
function resolvedDefaults(): ResolvedVoxelFluid {
  const D = FLUID_DEFAULTS;
  return { look: { ...D.look }, waves: { ...D.waves }, flow: { ...D.flow, drift: [0, 0] }, foam: { ...D.foam }, caustics: { ...D.caustics }, underwater: { ...D.underwater }, sound: {} } as ResolvedVoxelFluid;
}

/** What a draw hands the shader of its surface, per vertex (nodes of the vertex stage). */
export interface FluidSurface {
  /** Metres from the vertex down to the bed (null: not known; the scene's depth alone). */
  readonly depth: N | null;
  /** Metres from the vertex to the shore (null: none known: no shore term, the waves everywhere). */
  readonly shore: N | null;
  /** The flow at the vertex (world, metres a second; vec3; null: none anywhere on it). */
  readonly flow: N | null;
  /** 1 where the waves move the vertex (a top), 0 where they do not (a side's foot, a bottom). */
  readonly waveOn: N;
  /** 1 on a surface facing up (detail normals and foam), 0 on a side or a bottom. */
  readonly top: N;
  /** Where the detail pattern is read (vec2; null: the world's x and z, in metres). */
  readonly uv: N | null;
  /** Where the surface gives way to the far water, and which of its vertices do (1; 0: they stay; fluid-band.ts; absent: nowhere). */
  readonly band?: FluidBand & { readonly held: N };
}

/** What a fluid's look is drawn from at a pixel ({@link fluidLook}). */
export interface FluidPixel {
  /** The surface's unit normal (world), of the slopes the eye sees of it (fluid-filter.ts `facingEye`), turned toward an eye below it. */
  readonly normalWorld: N;
  /** The variance of the surface's slopes the pixel is too wide to show (fluid-filter.ts). */
  readonly hidden: N;
  /** Metres of liquid the view ray crosses to what lies behind it (0 from below). */
  readonly thickness: N;
  readonly foam: N;
  /** 1 where the eye is under the surface, else 0. */
  readonly below: N;
}

/** The shader's terms as built for one program: what the graph's `fluid` node reads, and what the built-in look draws with. */
interface FluidTermsBuilt {
  readonly vertexOffset: N;
  readonly graph: GraphFluid;
  readonly fragment: FluidPixel;
  /** Whether a pixel is drawn (null: every one; a surface that gives way to the far water lets some go). */
  readonly keep: N | null;
}

/**
 * The frame before any liquid is drawn, one node each for every fluid program there is: the frame is copied once a
 * render for a node, so all the liquids of a render, near and far, read one copy of its depth and one of its colour.
 */
export const fluidSceneDepth: N = frameDepth();
const fluidSceneColour: N = frameColor();

/** The share of the gusts' own swing a pixel (or vertex) of footprint `foot` draws. */
export const gustShare = (foot: FluidFootprint): N => shownShare(foot.along2.div(FLUID_GUST_M * FLUID_GUST_M));

/** The share of their height the waves have `shore` metres from it. */
export const shoreCalm = (shore: N): N => smoothstep(0, FLUID_WAVE_SHORE_FADE_M, shore);

/** How steep one wave of the set is with the wind there (every one is as steep: the height over the length, a circle's turn), where `share` of its height is left. */
const waveSlope = (waves: WaveInputs<N>, height: N, share: N): N => height.mul(TWO_PI).div(waves.wavelength).mul(share);

/**
 * What the waves do to the vertex being placed: the still surface under it (world), the wind they swell with there, and
 * their sum with the share of it that moves the vertex; the share (0 … 1) that the water lays flat on its way to the
 * far water, which moves none, and the still point whose wave is seen there (world x and z; its own where none is flat).
 */
function vertexWaves(p: FluidUniforms, s: FluidSurface, env: FluidEnv, rows: number): { still: N; seen: N; wind: N; share: N; flat: N; sum: WaveSum<N> } {
  const still = modelWorldMatrix.mul(vec4(positionGeometry, 1)).xyz;
  const foot = fluidFootprint(still);
  const wind = env.wind(still.xz, gustShare(foot));
  const up = s.shore === null ? s.waveOn : s.waveOn.mul(shoreCalm(s.shore));
  const o = TSL_WAVE_MATH;
  const height = waveHeightScale(o, p.waves, wind.z);
  let along: N = float(0);
  const drawn = (i: number, line: WaveLine<N>): N => {
    const on = waveOn(p.waves, i);
    along = along.add(on.mul(alongView2(foot, line.ux, line.uz)));
    return on;
  };
  const sum = waveSum(o, p.waves, height, wind.x, wind.y, still.x, still.z, float(0), rowsDrawn(rows), drawn, (i) => p.fraction(env.time, i));
  if (s.band === undefined) return { still, seen: still.xz, wind, share: up, flat: float(0), sum };
  const raised = bandWaves(s.band, still);
  const flat = float(1).sub(raised);
  const slope = waveSlope(p.waves, height, up);
  const under = select(cameraPosition.y.lessThan(still.y), float(1), float(0));
  const { shift } = raisedView(foot, along.mul(slope).mul(slope).mul(0.5), sum.height.mul(up), sum.dx.mul(up), sum.dz.mul(up), under);
  return { still, seen: still.xz.sub(shift.mul(flat)), wind, share: up.mul(raised), flat, sum };
}

/**
 * The waves the vertex stage moves a still-surface point (x, z) by, for a fluid's waves and the wind there (its unit
 * direction and its strength with gusts), each wave's place in its period `fraction(i)` (worked out on the page):
 * project-model's sum in TSL over the set's first `rows` rows (a tier's `waveRows`; every row by default), those past
 * the count off.
 */
export function fluidWaveSum(waves: WaveInputs<N>, dirX: N, dirZ: N, amount: N, x: N, z: N, fraction: (i: number) => N, rows = WAVE_ROWS): WaveSum<N> {
  const o = TSL_WAVE_MATH;
  return waveSum(o, waves, waveHeightScale(o, waves, amount), dirX, dirZ, x, z, float(0), rowsDrawn(rows), (i) => waveOn(waves, i), fraction);
}

const rowsDrawn = (rows: number): number => Math.min(Math.max(Math.floor(rows), 1), WAVE_ROWS);
const waveOn = (waves: WaveInputs<N>, i: number): N => select(waves.count.greaterThan(i), float(1), float(0));

/** What a pattern of slopes comes to at a pixel, beside those it draws. */
export interface PixelSlopes {
  /** The variance (both ways over the ground together) of the slopes the pixel is too wide to show. */
  readonly hidden: N;
  /** The variance, along the view, of those an eye has yet to be shown as it would see them raised (fluid-filter.ts `facingEye`): these, and what the pixel shows of the pattern in its normal alone. */
  readonly flat2: N;
}

/**
 * The waves at a pixel of footprint `foot` over the still surface's point `ground` (vec2 x, z), with the wind there
 * (its unit direction, its strength with gusts; `below`: 1 where the eye is under them): the unit normal of those it is
 * narrow enough to show, how steep one wave is, and how the view ray meets those the surface is not raised by. The same
 * sum as the vertices' ({@link fluidWaveSum}), `share` of its height. `flat`: the share of the waves (0 … 1) that moves
 * no vertex. Where those are all of them the pixel looks for itself where the ray meets them, each standing `swell(i)`
 * times as high (1: as high as it is); without `swell` the vertices have looked ({@link vertexWaves}).
 */
export function pixelWaves(p: FluidUniforms, env: FluidEnv, rows: number, ground: N, wind: N, share: N, foot: FluidFootprint, below: N, flat: N, swell?: (i: number) => N): PixelSlopes & { normal: N; slope: N; view: RaisedView } {
  const o = TSL_WAVE_MATH;
  const waves = p.waves;
  const height = waveHeightScale(o, waves, wind.z);
  const slope = waveSlope(waves, height, share);
  // Each wave's part in the picture, worked out once: both sums ask for it.
  const parts: Array<{ readonly on2: N; readonly hidden: N; readonly way2: N; readonly drawn: N }> = [];
  const part = (i: number, line: WaveLine<N>): N => {
    if (parts[i] !== undefined) return parts[i]!.drawn;
    const way2 = alongView2(foot, line.ux, line.uz);
    const shown = shownShare(footprintAlong(foot, way2).mul(line.k).mul(line.k).div(TWO_PI * TWO_PI));
    const on = swell === undefined ? waveOn(waves, i) : waveOn(waves, i).mul(swell(i));
    const on2 = on.mul(on);
    parts[i] = { on2, way2, hidden: on2.mul(float(1).sub(shown.mul(shown))), drawn: on.mul(shown) };
    return parts[i]!.drawn;
  };
  const sumAt = (at: N): WaveSum<N> => waveSum(o, waves, height, wind.x, wind.y, at.x, at.y, float(0), rowsDrawn(rows), part, (i) => p.fraction(env.time, i));
  let sum = sumAt(ground);
  const each = slope.mul(slope).mul(0.5);
  const total = (of: (w: (typeof parts)[number]) => N): N => parts.reduce<N>((t, w) => t.add(of(w)), float(0));
  const moved = swell === undefined ? float(0) : share;
  const view = raisedView(foot, total((w) => w.on2.mul(w.way2)).mul(each), sum.height.mul(moved), sum.dx.mul(moved), sum.dz.mul(moved), below);
  if (swell !== undefined) sum = sumAt(ground.sub(view.shift));
  const lying = flat.mul(view.left);
  return {
    normal: normalize(mix(vec3(0, 1, 0), vec3(sum.nx, sum.ny, sum.nz), share)),
    hidden: total((w) => w.hidden).mul(each),
    flat2: total((w) => mix(w.hidden, w.on2, lying).mul(w.way2)).mul(each),
    slope,
    view,
  };
}

/** The engine's pattern as its two layers show it: read at `a` and at `b` (vec2) at `time`, each by its weight (`weights`, vec2); its slopes are those of a `normalScale` of 1. */
export const patternLayers = (a: N, b: N, time: N, weights: N, smooth: boolean): N => fluidPattern(a, time, 0, smooth).mul(weights.x).add(fluidPattern(b, time, 1, smooth).mul(weights.y)).mul(FLUID_NOISE_SLOPE);

/** {@link patternLayers} by the share of them that shows, not read where none does. */
const shownLayers = (smooth: boolean): ((...args: N[]) => N) =>
  Fn(([a, b, time, weights, share]: N[]): N => {
    const out = vec3(0).toVar();
    If(share.greaterThan(0), () => void out.assign(patternLayers(a, b, time, weights, smooth).mul(share)));
    return out;
  });
const layersUpClose = shownLayers(true);
const layersFarOff = shownLayers(false);

/**
 * The detail pattern over the waves (its slopes x and y, and a third value the foam is broken up by) read at `at`
 * (vec2), moving with `flow` (vec2 a second, in the same coordinates) and the drift: two reads half a period apart,
 * each restarting while it has no weight. `foot`: the pixel's footprint where `at` is in metres (null: it is not, and
 * the pattern is drawn whole); `flat` as the waves' ({@link pixelWaves}: up close the pattern leans as it will);
 * `farOff`: never seen from so near that a pixel is much narrower than the engine's pattern's texels.
 */
export function fluidDetail(p: FluidUniforms, env: FluidEnv, normalMap: THREE.Texture | null, at: N, flow: N | null, foot: FluidFootprint | null, flat: N, farOff = false): PixelSlopes & { pattern: N } {
  if (fluidLookFlatFromUrl(pageSearch())) return { pattern: vec3(0, 0, 0), hidden: float(0), flat2: float(0) };
  const phase = env.time.div(FLUID_FLOW_PERIOD_S);
  const tiling = p.normalTiling;
  const moving = flow === null ? p.drift : flow.mul(p.stretch).add(p.drift);
  const layer = (k: number): { at: N; w: N } => {
    const f = fract(phase.add(k));
    return { at: at.sub(moving.mul(f.mul(FLUID_FLOW_PERIOD_S))).mul(tiling).add(vec2(k * 0.37, k * 0.61)), w: float(1).sub(abs(f.mul(2).sub(1))) };
  };
  const a = layer(0);
  const b = layer(0.5);
  const wave = normalMap === null ? FLUID_NOISE_WAVE : FLUID_MAP_WAVE;
  const share = foot === null ? float(1) : shownShare(foot.along2.mul(tiling).mul(tiling).div(wave * wave));
  const all = p.normalScale.mul(p.normalScale).mul(FLUID_DETAIL_VARIANCE);
  const hidden = float(1).sub(share.mul(share)).mul(all);
  // It runs every way alike: half of its spread lies along the view.
  const slopes = { hidden, flat2: mix(hidden, all, flat).mul(0.5) };
  if (normalMap === null) return { pattern: (farOff ? layersFarOff : layersUpClose)(a.at, b.at, phase.mul(0.15), vec2(a.w, b.w), share), ...slopes };
  const map = (l: { at: N; w: N }): N => texture(normalMap, l.at).xyz.mul(2).sub(1).mul(l.w);
  return { pattern: map(a).add(map(b)).mul(share), ...slopes };
}

/**
 * The foam along a shore `shore` metres away: a band breathing in and out (the lapping). Where a pixel covers more than
 * the band is wide it takes the band's share of it, so a far shore keeps a pale line and does not glitter.
 */
export function fluidShoreFoam(p: FluidUniforms, env: FluidEnv, shore: N, foot: FluidFootprint): N {
  const lap = float(0.65).add(sin(env.time.mul(FLUID_LAP_RATE).sub(shore.mul(FLUID_LAP_PER_M))).mul(0.35));
  const width = max(p.foamWidth.mul(lap), 1e-3);
  const drawn = sqrt(width.mul(width).add(foot.along2.mul(0.5)));
  return float(1).sub(smoothstep(0, drawn, shore)).mul(width.div(drawn)).mul(select(p.foamWidth.greaterThan(0), float(1), float(0)));
}

/** `foam` (0 … 1) broken up by the detail pattern. */
export const brokenFoam = (foam: N, pattern: N): N => clamp(foam.mul(clamp(pattern.z.mul(0.5).add(0.6), 0, 1)), 0, 1);

/** 1 where the eye is under the surface at the pixel, else 0. */
export const eyeBelow = (): N => select(cameraPosition.y.lessThan(positionWorld.y), float(1), float(0));

/** The view ray's length through the liquid from the pixel to the scene behind it (metres, at most {@link FLUID_DEPTH_CAP_M}). */
export function sceneThickness(): N {
  const sceneZ = perspectiveDepthToViewZ(fluidSceneDepth.x, cameraNear, cameraFar);
  const along = length(positionView).div(max(positionView.z.negate(), 1e-3));
  return min(max(positionView.z.sub(sceneZ), 0).mul(along), FLUID_DEPTH_CAP_M);
}

/**
 * The waves' height over world point (x, z) (not over a still-surface point): project-model's `waveHeightAt` in TSL,
 * step for step (the still point whose moved place lies over (x, z), three fixed steps back), with the wind read at
 * the world point. What the underwater view splits the screen at.
 */
export function fluidWaveHeightAt(waves: WaveInputs<N>, dirX: N, dirZ: N, amount: N, x: N, z: N, fraction: (i: number) => N, steps = 3): N {
  let s = fluidWaveSum(waves, dirX, dirZ, amount, x, z, fraction);
  for (let i = 0; i < steps; i += 1) s = fluidWaveSum(waves, dirX, dirZ, amount, x.sub(s.dx), z.sub(s.dz), fraction);
  return s.height;
}

/** The ripples at a world ground point `at` (vec2 x, z): their height by the fluid's interaction strength, and their normal (flat without a field). */
function rippleRead(p: FluidUniforms, env: FluidEnv, at: N): { height: N; normal: N } {
  if (env.ripples === undefined) return { height: float(0), normal: vec3(0, 1, 0) };
  return { height: env.ripples.heightNode(at).mul(p.interaction), normal: env.ripples.normalNode(at) };
}

/** Builds the terms one program draws (vertex offset, the graph's inputs, the built-in look's pixel terms), its waves over `rows` rows. */
function fluidTerms(p: FluidUniforms, s: FluidSurface, env: FluidEnv, normalMap: THREE.Texture | null, rows: number): FluidTermsBuilt {
  const w = vertexWaves(p, s, env, rows);
  // Water that moves: its top's vertices go to where the simulation holds it now, their slope there with them.
  const risen = s.band === undefined || env.moving === undefined ? null : env.moving.riseNode(w.still).mul(s.top).toVar();
  // The move in world space, back to the mesh's own frame (a world placed with a yaw turns it).
  const waved = vec3(w.sum.dx, w.sum.height, w.sum.dz).mul(w.share);
  const offsetWorld = risen === null ? waved : waved.add(vec3(0, risen.x, 0));
  const vertexOffset = modelWorldMatrixInverse.mul(vec4(offsetWorld, 0)).xyz;
  // What the pixels read, interpolated, in as few values as they go in (a program may hand a pixel sixteen): the still
  // surface's point seen there (world x, z), its shore and whether it faces up; the wind the waves swell with there,
  // and the share of them it lays flat.
  const at = varying(vec4(w.seen.x, w.seen.y, s.shore ?? float(0), s.top));
  const wind = varying(vec4(w.wind.xyz, w.flat));
  const flat = wind.w;
  const top = at.w;
  // The flow as the derive wrote it (the fluid's speed scale is in it already).
  const flow = s.flow === null ? vec3(0, 0, 0) : varying(s.flow);
  const foot = fluidFootprint(positionWorld);
  const below = eyeBelow();
  const waves = pixelWaves(p, env, rows, at.xy, wind, s.shore === null ? float(1) : shoreCalm(at.z), foot, below, flat);
  const thickness = sceneThickness().mul(float(1).sub(below));
  // Metres down to what lies under the pixel: the ray's length times the cosine of its angle from straight down.
  const upView = cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz;
  const vertical = thickness.mul(abs(dot(normalize(positionView), upView)));
  // A surface without a shore of its own (a mesh) reads its foam's shore from how shallow it is there; a voxel
  // liquid's cells name a shore at their edge, but its top runs on under the bank to where the drawn ground crosses
  // it, so the farther of the two keeps the band on that waterline, never along the cells' edges.
  const shore = s.shore === null ? vertical : max(at.z, vertical);
  const detail = s.uv === null ? fluidDetail(p, env, normalMap, at.xy, s.flow === null ? null : flow.xz, footprintOn(foot, waves.normal, waves.flat2, below), flat) : fluidDetail(p, env, normalMap, varying(s.uv), null, null, flat);
  const bend = detail.pattern.xy.mul(p.normalScale);
  // The ripples' slope on a top, by the fluid's interaction strength (read where the pixel lies on the ground plane).
  const ripple = rippleRead(p, env, positionWorld.xz);
  const stirred = vec2(ripple.normal.x, ripple.normal.z).div(max(ripple.normal.y, 1e-3)).mul(p.interaction).mul(top);
  // A surge's slope bends and foams it as the ripples' do.
  const rippleSlope = risen === null ? stirred : stirred.sub(varying(risen.yz));
  const rippleNormal = normalize(vec3(rippleSlope.x, 1, rippleSlope.y));
  const geometryNormal = varying(TSL.normalWorld);
  const topNormal = facingEye(waves.normal.add(vec3(bend.x.add(rippleSlope.x), 0, bend.y.add(rippleSlope.y))), foot, waves.flat2.add(detail.flat2), below);
  const surfaceNormal = normalize(mix(geometryNormal, topNormal, top));
  const normalWorld = surfaceNormal.mul(select(below.greaterThan(0.5), float(-1), float(1)).mul(top).add(float(1).sub(top)));
  // Foam: the shore's band (breathing: the lapping) and fast flow, broken up by the pattern.
  const speed = length(flow);
  const speedFoam = smoothstep(p.foamSpeed, p.foamSpeed.mul(2).add(0.1), speed);
  const rippleFoam = smoothstep(FLUID_RIPPLE_FOAM_SLOPE / 3, FLUID_RIPPLE_FOAM_SLOPE, length(rippleSlope));
  const foam = brokenFoam(max(max(fluidShoreFoam(p, env, shore, foot), speedFoam), rippleFoam), detail.pattern).mul(top);
  const flowXZ = flow.xz;
  const flowLen = length(flowXZ);
  const vertexFlow = s.flow ?? vec3(0, 0, 0);
  const waveHeight = w.sum.height.mul(w.share);
  const graph: GraphFluid = {
    key: normalMap === null ? 'fluid' : 'fluid-map',
    fragment: {
      flowDirection: select(flowLen.greaterThan(1e-5), flowXZ.div(max(flowLen, 1e-5)), vec2(0, 0)),
      flowSpeed: speed,
      depth: max(s.depth === null ? float(0) : varying(s.depth), vertical),
      shoreDistance: shore,
      foam,
      rippleHeight: ripple.height,
      rippleNormal,
      waveHeight: varying(waveHeight),
      waveNormal: waves.normal,
      below,
    },
    vertex: {
      flowDirection: select(length(vertexFlow.xz).greaterThan(1e-5), vertexFlow.xz.div(max(length(vertexFlow.xz), 1e-5)), vec2(0, 0)),
      flowSpeed: length(vertexFlow),
      depth: s.depth ?? float(0),
      shoreDistance: s.shore ?? float(FLUID_DEPTH_CAP_M),
      foam: float(0),
      rippleHeight: rippleRead(p, env, w.still.xz).height,
      rippleNormal: rippleRead(p, env, w.still.xz).normal,
      waveHeight,
      waveNormal: normalize(mix(vec3(0, 1, 0), vec3(w.sum.nx, w.sum.ny, w.sum.nz), w.share)),
      below: select(cameraPosition.y.lessThan(w.still.y), float(1), float(0)),
    },
  };
  return {
    vertexOffset,
    graph,
    fragment: { normalWorld, hidden: waves.hidden.add(detail.hidden).mul(top), thickness, foam, below },
    // A fall's side has no far twin: only what faces up gives way.
    keep: s.band === undefined ? null : nearKeeps(s.band, positionWorld, varying(s.band.held.mul(s.top))),
  };
}

/** How a fluid draw shows what lies behind it: read where the normal bends it (`bent`), by its blend (`blended`), or not at all (`none`: water too deep to see through). */
export type FluidSeen = 'bent' | 'blended' | 'none';

/** The built-in look at a pixel: its colour (with its opacity), what it gives off unlit, its roughness and its normal (view space, as three's is). */
export function fluidLook(p: FluidUniforms, f: FluidPixel, seen: FluidSeen): { colour: N; emissive: N; roughness: N; normal: N } {
  const T = exp(p.absorption.negate().mul(f.thickness));
  const haze = float(1).sub(exp(p.scattering.negate().mul(f.thickness)));
  // The share of the deep colour: what the liquid absorbed or scattered, more at grazing angles (fresnel).
  const view = normalize(cameraPosition.sub(positionWorld));
  const facing = clamp(abs(dot(view, f.normalWorld)), 0, 1);
  const grazing = pow(float(1).sub(facing), p.fresnel);
  // From below: the world above shows through inside Snell's window; outside it the surface mirrors the water under it.
  const tir = f.below.mul(float(1).sub(smoothstep(FLUID_SNELL_COS - FLUID_SNELL_EDGE, FLUID_SNELL_COS + FLUID_SNELL_EDGE, facing)));
  const deepShare = mix(clamp(max(float(1).sub(T), haze).add(grazing.mul(T)), 0, 1), tir, f.below);
  const tint = mix(vec3(1, 1, 1), p.shallow, float(1).sub(T));
  const foamShare = f.foam.mul(FLUID_FOAM_COVER);
  const albedo = mix(p.deep.mul(deepShare).mul(float(1).sub(f.below)), vec3(FLUID_FOAM_ALBEDO), foamShare);
  // The mirrored water is the underwater fog's colour, unlit (as the underwater view's fog).
  const glow = p.glow.mul(p.deep).add(p.underFog.mul(tir));
  const seenThrough = float(1).sub(deepShare).mul(float(1).sub(foamShare));
  // View space, as three's normal node is; turned toward the eye from below already.
  const drawn = { roughness: rougher(p.roughness, f.hidden), normal: cameraViewMatrix.mul(vec4(f.normalWorld, 0)).xyz };
  if (seen === 'none') return { ...drawn, colour: vec4(albedo, 1), emissive: glow };
  // No copy of the scene: what lies behind shows through the blend, untinted.
  if (seen === 'blended') return { ...drawn, colour: vec4(albedo, float(1).sub(seenThrough)), emissive: glow };
  // The scene behind, read where the normal bends it; straight behind where that read lands in front of the surface.
  const bendUv = f.normalWorld.xz.mul(p.refraction).mul(FLUID_REFRACTION_UV).mul(max(min(f.thickness, 1), f.below));
  const bent = screenUV.add(bendUv);
  const bentZ = perspectiveDepthToViewZ(fluidSceneDepth.sample(bent).x, cameraNear, cameraFar);
  const uv = select(bentZ.lessThan(positionView.z), bent, screenUV);
  const behind = fluidSceneColour.sample(uv).rgb;
  return { ...drawn, colour: vec4(albedo, 1), emissive: behind.mul(tint).mul(seenThrough).add(glow) };
}

/** Gives `m` a fluid's look ({@link fluidLook}). */
export function wearFluidLook(m: THREE.MeshStandardNodeMaterial, look: ReturnType<typeof fluidLook>): void {
  m.metalness = 0;
  // Said in the program too: what the lighting works out for metals alone is left out of it.
  m.metalnessNode = float(0);
  m.colorNode = look.colour;
  m.emissiveNode = look.emissive;
  m.roughnessNode = look.roughness;
  m.normalNode = look.normal;
}

/**
 * Makes `m` the fluid shader's built-in look for fluid `p` on a surface `s`: transparent, depth tested and written,
 * both faces, its vertices moved by the waves. `terms` the tier's (`LIGHTING_TIER_SETTINGS[tier].fluid`: the
 * refraction, the waves' rows); `normalMap` the fluid's (null: the engine's pattern). Returns the terms' graph inputs
 * (what a graph drawn in its place reads).
 */
export function applyFluidShader(m: THREE.MeshStandardNodeMaterial, p: FluidUniforms, s: FluidSurface, env: FluidEnv, terms: FluidTierSettings, normalMap: THREE.Texture | null = null): GraphFluid {
  const t = fluidTerms(p, s, env, normalMap, terms.waveRows);
  fluidOrder(m);
  m.positionNode = positionGeometry.add(t.vertexOffset);
  m.maskNode = t.keep;
  wearFluidLook(m, fluidLook(p, t.fragment, terms.refraction ? 'bent' : 'blended'));
  return t.graph;
}

/**
 * The order every fluid draw keeps: blended with the transparent draws, depth tested and written, both faces in one
 * draw (three would draw a see-through material's back faces and then its front ones: a surface that writes its depth
 * and measures the liquid behind it by the scene's needs the nearest alone).
 */
export function fluidOrder(m: THREE.Material): void {
  m.transparent = true;
  m.depthWrite = true;
  m.depthTest = true;
  m.side = THREE.DoubleSide;
  m.forceSinglePass = true;
}

/** What a fluid's draw keeps whatever its graph draws. */
export interface FluidGraphDraw {
  /** The waves' move of its vertices (null: none, a flat surface). */
  readonly vertexOffset: N | null;
  /** Whether a pixel is drawn (null: every one). */
  readonly keep: N | null;
  /** Its clip position (null: the camera's own). */
  readonly clip?: N | null;
}

/**
 * The fluid terms a graph drawn in place of the built-in look reads (its `fluid` node), and what its draw keeps
 * whatever the graph draws, at the tier's `terms`.
 */
export function fluidGraphInputs(p: FluidUniforms, s: FluidSurface, env: FluidEnv, terms: FluidTierSettings): FluidGraphDraw & { graph: GraphFluid } {
  const t = fluidTerms(p, s, env, null, terms.waveRows);
  return { graph: t.graph, vertexOffset: t.vertexOffset, keep: t.keep };
}

/** A float attribute of the geometry as a node (the voxel draw's per-vertex data). */
export const fluidAttribute = (name: string, type: 'float' | 'vec2' | 'vec3' | 'vec4'): N => attribute(name, type);
