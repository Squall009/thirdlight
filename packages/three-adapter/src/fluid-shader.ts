/**
 * The fluid shader: one TSL program for every liquid surface, a voxel
 * world's liquid part and a mesh of the `water` shader kind alike, drawn
 * from a fluid block (project-model `voxel-fluid.ts`, every field resolved).
 *
 * - **Order.** Transparent, so it sorts with the other blended draws (back
 *   to front by object), depth tested and writing depth (what is drawn after
 *   it, fog in front of it among them, is tested against the surface, and
 *   the reflections' rays start from it). Both faces: the surface seen from
 *   below draws too (the fog under it is the post stack's underwater pass,
 *   fluid-underwater.ts).
 * - **Seen from below**: inside Snell's window ({@link FLUID_SNELL_COS})
 *   the world above shows through, bent by the normal; outside it the
 *   surface mirrors the water under it (total internal reflection), drawn
 *   as the fluid's underwater fog colour, unlit.
 * - **Waves** in the vertex stage: project-model's wave sum ({@link waveSum},
 *   the one definition the simulation's `ctx.water` reads), written in TSL
 *   by {@link TSL_WAVE_MATH} step for step, the tier's rows of the set
 *   summed (`waveRows`) and those past the fluid's count switched off. The wind is the material
 *   library's waves' wind (`WindField.waveSample`: the engine's gust
 *   pattern, as the simulation reads). A vertex is moved by the waves times
 *   its share away from the shore ({@link FLUID_WAVE_SHORE_FADE_M}), so the
 *   waterline never leaves its bank; its normal is the sum's.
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
 *   liquid draw of a render (`frame-copy.ts`, one copy a render, at
 *   the render's size), offset by the surface's normal and `refraction`; an
 *   offset that lands on something in front of the surface reads straight
 *   behind instead. Without it (the low tier) the liquid blends over the
 *   scene by its opacity: no copy is made.
 * - **Reflections** are the lit material's own: the sky and environment, and
 *   the screen-space reflections where the tier draws them (they reach any
 *   surface under their roughness bound); `fresnel` turns what is seen
 *   through toward the surface's own colour at grazing angles.
 * - **Normals moved by the flow**: a detail pattern (the fluid's normal map,
 *   else three's MaterialX noise) read twice, half a period apart, each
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
import { FLUID_DEFAULTS, WAVE_SET, waveFractions, waveHeightScale, waveSum, type FluidTierSettings, type ResolvedVoxelFluid, type WaveInputs, type WaveMath, type WaveSum } from '@thirdlight/project-model';
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { frameColor, frameDepth } from './frame-copy';
import type { GraphFluid } from './material-graph-types';
import { pageSearch } from './renderer-factory';
import type { WindSample } from './wind-field';

const TSL: N = TSLTyped;
const { abs, attribute, cameraFar, cameraNear, cameraPosition, cameraViewMatrix, clamp, dot, exp, float, fract, length, max, min, mix, modelWorldMatrix, modelWorldMatrixInverse, mx_noise_vec3, normalize, perspectiveDepthToViewZ, positionGeometry, positionView, positionWorld, pow, screenUV, select, sin, smoothstep, texture, uniform, varying, vec2, vec3, vec4 } = TSL;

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
 * The slope the engine's detail pattern (MaterialX noise, about −1 … 1 a component) is read at before `normalScale`:
 * a water normal map's typical slope, so a fluid without a map of its own glints in small sparkles, not in patches.
 */
const FLUID_NOISE_SLOPE = 0.2;

/**
 * The page flag for comparisons: `?fluidLook=flat` draws the built-in look without its detail pattern (no noise or
 * normal-map reads: flat normals and unbroken foam), so a measurement can tell what the pattern costs.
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

/** What a fluid shader draws with besides its fluid: the material library's clock and the waves' wind. */
export interface FluidEnv {
  /** Seconds (the shared clock the library ticks). */
  readonly time: N;
  /** The wind the waves read at a world ground point (vec2 x, z): vec4(direction x, z, strength with gusts, turbulence). */
  readonly wind: WindSample;
  /** The ripple field round the camera (absent: flat ripples, as on a page without one). */
  readonly ripples?: FluidRipples;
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
  /** The flow at the vertex (world, metres a second; vec3). */
  readonly flow: N;
  /** 1 where the waves move the vertex (a top), 0 where they do not (a side's foot, a bottom). */
  readonly waveOn: N;
  /** 1 on a surface facing up (detail normals and foam), 0 on a side or a bottom. */
  readonly top: N;
  /** Where the detail pattern is read (vec2, metres; null: the world's x and z). */
  readonly uv: N | null;
  /** The flow in the detail pattern's coordinates (vec2 a second; null: the flow's x and z). */
  readonly uvFlow: N | null;
}

/** The shader's terms as built for one program: what the graph's `fluid` node reads, and what the built-in look draws with. */
interface FluidTermsBuilt {
  readonly vertexOffset: N;
  readonly graph: GraphFluid;
  readonly fragment: {
    readonly normalWorld: N;
    readonly thickness: N;
    /** The frame's depth before the liquid draws (`sample` it: one copy for all the draw's reads). */
    readonly behind: N;
    readonly foam: N;
    readonly below: N;
    readonly detail: N;
  };
}

/** The wave sum and its shore fade at the vertex being placed (world x, z of the still surface). */
function vertexWaves(p: FluidUniforms, s: FluidSurface, env: FluidEnv, rows: number): { still: N; fade: N; sum: WaveSum<N> } {
  const still = modelWorldMatrix.mul(vec4(positionGeometry, 1)).xyz;
  const fade = s.shore === null ? s.waveOn : s.waveOn.mul(smoothstep(0, FLUID_WAVE_SHORE_FADE_M, s.shore));
  const wind = env.wind(still.xz);
  return { still, fade, sum: fluidWaveSum(p.waves, wind.x, wind.y, wind.z, still.x, still.z, (i) => p.fraction(env.time, i), rows) };
}

/**
 * The waves the vertex stage moves a still-surface point (x, z) by, for a fluid's waves and the wind there (its unit
 * direction and its strength with gusts), each wave's place in its period `fraction(i)` (worked out on the page):
 * project-model's sum in TSL over the set's first `rows` rows (a tier's `waveRows`; every row by default), those past
 * the count off.
 */
export function fluidWaveSum(waves: WaveInputs<N>, dirX: N, dirZ: N, amount: N, x: N, z: N, fraction: (i: number) => N, rows = WAVE_ROWS): WaveSum<N> {
  const o = TSL_WAVE_MATH;
  return waveSum(o, waves, waveHeightScale(o, waves, amount), dirX, dirZ, x, z, float(0), Math.min(Math.max(Math.floor(rows), 1), WAVE_ROWS), (i) => select(waves.count.greaterThan(i), float(1), float(0)), fraction);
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
  const fade = w.fade;
  // The move in world space, back to the mesh's own frame (a world placed with a yaw turns it).
  const offsetWorld = vec3(w.sum.dx, w.sum.height, w.sum.dz).mul(fade);
  const vertexOffset = modelWorldMatrixInverse.mul(vec4(offsetWorld, 0)).xyz;
  const waveNormalV = normalize(mix(vec3(0, 1, 0), vec3(w.sum.nx, w.sum.ny, w.sum.nz), fade));
  // What the pixels read, interpolated (the sum is not run again per pixel).
  const waveHeight = varying(w.sum.height.mul(fade));
  const waveNormal = varying(waveNormalV);
  // The flow as the derive wrote it (the fluid's speed scale is in it already).
  const flow = varying(s.flow);
  const depthV = s.depth === null ? float(0) : varying(s.depth);
  const top = varying(s.top);
  const still = varying(s.uv === null ? w.still.xz : s.uv);
  const uvFlow = s.uvFlow === null ? flow.xz : varying(s.uvFlow);
  // Seen from below: the eye under the surface's height here.
  const below = select(cameraPosition.y.lessThan(positionWorld.y), float(1), float(0));
  // The view ray's length through the liquid: from the surface to the scene behind it (none when seen from below).
  const behind = frameDepth();
  const sceneZ = perspectiveDepthToViewZ(behind.x, cameraNear, cameraFar);
  const along = length(positionView).div(max(positionView.z.negate(), 1e-3));
  const thickness = min(max(positionView.z.sub(sceneZ), 0).mul(along), FLUID_DEPTH_CAP_M).mul(float(1).sub(below));
  // Metres down to what lies under the pixel: the ray's length times the cosine of its angle from straight down.
  const upView = cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz;
  const vertical = thickness.mul(abs(dot(normalize(positionView), upView)));
  // A surface without a shore of its own (a mesh) reads its foam's shore from how shallow it is there; a voxel
  // liquid's cells name a shore at their edge, but its top runs on under the bank to where the drawn ground crosses
  // it, so the farther of the two keeps the band on that waterline, never along the cells' edges.
  const shore = s.shore === null ? vertical : max(varying(s.shore), vertical);
  // The detail pattern, read twice half a period apart along the flow (stretched) and the drift.
  const phase = env.time.div(FLUID_FLOW_PERIOD_S);
  const tiling = p.normalTiling;
  const flat = fluidLookFlatFromUrl(pageSearch());
  const detailAt = (k: number): { n: N; w: N } => {
    if (flat) return { n: vec3(0, 0, 0), w: float(0) };
    const f = fract(phase.add(k));
    const move = uvFlow.mul(p.stretch).add(p.drift).mul(f.mul(FLUID_FLOW_PERIOD_S));
    const at = still.sub(move).mul(tiling).add(vec2(k * 0.37, k * 0.61));
    const n = normalMap !== null ? texture(normalMap, at).xyz.mul(2).sub(1) : mx_noise_vec3(vec3(at, phase.mul(0.15))).mul(FLUID_NOISE_SLOPE);
    return { n, w: float(1).sub(abs(f.mul(2).sub(1))) };
  };
  const d0 = detailAt(0);
  const d1 = detailAt(0.5);
  const detail = d0.n.mul(d0.w).add(d1.n.mul(d1.w));
  const bend = detail.xy.mul(p.normalScale).mul(top);
  // The ripples' slope on a top, by the fluid's interaction strength (read where the pixel lies on the ground plane).
  const ripple = rippleRead(p, env, positionWorld.xz);
  const rippleSlope = vec2(ripple.normal.x, ripple.normal.z).div(max(ripple.normal.y, 1e-3)).mul(p.interaction).mul(top);
  const rippleNormal = normalize(vec3(rippleSlope.x, 1, rippleSlope.y));
  const geometryNormal = varying(TSL.normalWorld);
  const surfaceNormal = normalize(mix(geometryNormal, waveNormal, top).add(vec3(bend.x, 0, bend.y)).add(vec3(rippleSlope.x, 0, rippleSlope.y)));
  const normalWorld = surfaceNormal.mul(select(below.greaterThan(0.5), float(-1), float(1)).mul(top).add(float(1).sub(top)));
  // Foam: the shore's band (breathing: the lapping) and fast flow, broken up by the pattern.
  const speed = length(flow);
  const lap = float(0.65).add(sin(env.time.mul(FLUID_LAP_RATE).sub(shore.mul(FLUID_LAP_PER_M))).mul(0.35));
  const shoreFoam = float(1).sub(smoothstep(0, max(p.foamWidth.mul(lap), 1e-3), shore)).mul(select(p.foamWidth.greaterThan(0), float(1), float(0)));
  const speedFoam = smoothstep(p.foamSpeed, p.foamSpeed.mul(2).add(0.1), speed);
  const rippleFoam = smoothstep(FLUID_RIPPLE_FOAM_SLOPE / 3, FLUID_RIPPLE_FOAM_SLOPE, length(rippleSlope));
  const breakUp = clamp(detail.z.mul(0.5).add(0.6), 0, 1);
  const foam = clamp(max(max(shoreFoam, speedFoam), rippleFoam).mul(breakUp), 0, 1).mul(top);
  const flowXZ = flow.xz;
  const flowLen = length(flowXZ);
  const graph: GraphFluid = {
    key: normalMap === null ? 'fluid' : 'fluid-map',
    fragment: {
      flowDirection: select(flowLen.greaterThan(1e-5), flowXZ.div(max(flowLen, 1e-5)), vec2(0, 0)),
      flowSpeed: speed,
      depth: max(depthV, vertical),
      shoreDistance: shore,
      foam,
      rippleHeight: ripple.height,
      rippleNormal,
      waveHeight,
      waveNormal,
      below,
    },
    vertex: {
      flowDirection: select(length(s.flow.xz).greaterThan(1e-5), s.flow.xz.div(max(length(s.flow.xz), 1e-5)), vec2(0, 0)),
      flowSpeed: length(s.flow),
      depth: s.depth ?? float(0),
      shoreDistance: s.shore ?? float(FLUID_DEPTH_CAP_M),
      foam: float(0),
      rippleHeight: rippleRead(p, env, w.still.xz).height,
      rippleNormal: rippleRead(p, env, w.still.xz).normal,
      waveHeight: w.sum.height.mul(fade),
      waveNormal: waveNormalV,
      below: select(cameraPosition.y.lessThan(w.still.y), float(1), float(0)),
    },
  };
  return { vertexOffset, graph, fragment: { normalWorld, thickness, behind, foam, below, detail } };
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
  m.metalness = 0;
  m.positionNode = positionGeometry.add(t.vertexOffset);
  m.roughnessNode = p.roughness;
  // View space, as three's normal node is; turned toward the eye from below already (the terms' `below`).
  m.normalNode = cameraViewMatrix.mul(vec4(t.fragment.normalWorld, 0)).xyz;
  const f = t.fragment;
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
  if (terms.refraction) {
    // The scene behind, read where the normal bends it; straight behind where that read lands in front of the surface.
    const bendUv = f.normalWorld.xz.mul(p.refraction).mul(FLUID_REFRACTION_UV).mul(max(min(f.thickness, 1), f.below));
    const bent = screenUV.add(bendUv);
    const bentZ = perspectiveDepthToViewZ(f.behind.sample(bent).x, cameraNear, cameraFar);
    const uv = select(bentZ.lessThan(positionView.z), bent, screenUV);
    const behind = frameColor(uv).rgb;
    m.colorNode = vec4(albedo, 1);
    m.emissiveNode = behind.mul(tint).mul(seenThrough).add(glow);
  } else {
    // No copy of the scene: what lies behind shows through the blend, untinted.
    m.colorNode = vec4(albedo, float(1).sub(seenThrough));
    m.emissiveNode = glow;
  }
  return t.graph;
}

/** The order every fluid draw keeps: blended with the transparent draws, depth tested and written, both faces. */
export function fluidOrder(m: THREE.Material): void {
  m.transparent = true;
  m.depthWrite = true;
  m.depthTest = true;
  m.side = THREE.DoubleSide;
}

/**
 * The fluid terms a graph drawn in place of the built-in look reads (its `fluid` node), and the vertex offset its
 * draw takes (the waves move the vertices whatever the graph draws), at the tier's `terms`.
 */
export function fluidGraphInputs(p: FluidUniforms, s: FluidSurface, env: FluidEnv, terms: FluidTierSettings): { graph: GraphFluid; vertexOffset: N } {
  const t = fluidTerms(p, s, env, null, terms.waveRows);
  return { graph: t.graph, vertexOffset: t.vertexOffset };
}

/** A float attribute of the geometry as a node (the voxel draw's per-vertex data). */
export const fluidAttribute = (name: string, type: 'float' | 'vec2' | 'vec3' | 'vec4'): N => attribute(name, type);
