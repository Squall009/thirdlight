/**
 * Under a fluid's surface: the eye in a fluid and the post stack's
 * underwater pass (drawn where the fog volumes are, before depth of field
 * and bloom), kept by the material library's fluid side so the views that
 * draw liquid, the post stack and the page's sound all read one eye.
 *
 * - **The eye.** Each voxel view that draws liquid answers where the camera
 *   stands in its liquid (`liquidEyeIn` over its chunks' runs, as the gas
 *   eye reads the gas part's): in a fluid, or a little over one (so the
 *   waterline can cross the near plane). The first view with the eye inside
 *   wins, else the nearest surface under it. Its fluid block gives the pass
 *   its waves, fog, tint and caustics, and the listener its muffle. Each of
 *   several pictures (one a player at the machine) has its own: the pass's
 *   numbers are set for a picture just before it is drawn.
 * - **The waterline.** Each pixel's point on the near plane is under the
 *   fluid when it lies below the still surface plus the waves' height there
 *   (project-model's wave sum, the height over a world point as `ctx.water`
 *   reads it, {@link fluidWaveHeightAt}): the view splits where the near
 *   plane crosses the moving surface, with a thin dark line along it.
 * - **Under it.** What a pixel shows is seen through the fluid along its ray
 *   up to where the ray leaves the water through the still surface: its
 *   colour takes the fluid's tint as the light through it falls
 *   (exp(−absorption × metres)), then the fluid's underwater fog
 *   (1 − exp(−density × metres)) in the fog colour, by the daylight; the
 *   ground under the surface takes caustics (the fluid's `caustics` block,
 *   where the tier draws them: a moving web laid along the sun, fading with
 *   depth); light shafts are gathered in screen space toward the sun from
 *   where the surface or the sky is seen, in radial streaks.
 * - **Cost.** One more node in the post stack's output pass, drawn only
 *   while the eye is in or near a fluid (a uniform switch); shafts and
 *   caustics are switched by tier (the lighting tier table's `fluid` row:
 *   `shafts`, `caustics`).
 */
import { DEFAULT_LIGHTING_TIER, FLUID_DEFAULTS, LIGHTING_TIER_SETTINGS, type FluidTierSettings, type ResolvedVoxelFluid } from '@thirdlight/project-model';
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';

import { pageFlagOn } from '@thirdlight/shared';
import type { N } from './effects-tsl';
import { fluidWaveHeightAt, FluidUniforms, type FluidEnv } from './fluid-shader';

const TSL: N = TSLTyped;
const { abs, atan, clamp, exp, float, Fn, fwidth, getViewPosition, If, length, Loop, max, min, mix, mx_noise_float, mx_worley_noise_vec2, select, smoothstep, uniform, uv, vec2, vec3, vec4 } = TSL;

/**
 * The page flag for comparisons: `?fluidUnderwater=off` leaves the underwater stage out of the post output pass
 * whatever the views draw (what compiling it in costs, by comparison; under a fluid the view then shows no fog).
 */
export const FLUID_UNDERWATER_URL_PARAM = 'fluidUnderwater';

/** Whether a page's query string lets the underwater stage into the post output (anything but `off`, `0`, `false`). */
export function fluidUnderwaterFromUrl(search: string): boolean {
  return pageFlagOn(search, FLUID_UNDERWATER_URL_PARAM);
}

/** Depth reads a shaft pixel gathers toward the sun where the tier draws shafts. */
export const UNDERWATER_SHAFT_SAMPLES = 12;
/** How bright the shafts are at their fullest, against the fog colour. */
export const UNDERWATER_SHAFT_STRENGTH = 0.6;
/** The share of the way to the sun's point on the screen a shaft pixel gathers over. */
const SHAFT_REACH = 0.6;
/** Radial streaks round the sun's point: how many round the circle. */
const SHAFT_STREAKS = 48;
/** The most water a ray is seen through (metres): past it the fog alone. */
export const UNDERWATER_DISTANCE_CAP_M = 256;
/**
 * Caustics are sunlight focused by the waves: on their lines the ground takes this many times the fluid's `strength`
 * more light (water's default 0.5: the lines about two and a half times as bright as the ground between them).
 */
const CAUSTIC_GAIN = 3;
/** The light the fog and the shafts keep at night (a share of the day's): water is never pitch black where the sky is. */
const NIGHT_LIGHT = 0.08;
/** The waterline's line: its width in pixels, and how much it darkens. */
const WATERLINE_WIDTH_PX = 1.5;
const WATERLINE_DARK = 0.7;

/** What a view answers of the eye: whether it is in the fluid (else just over it), its voxel id, its still surface's world height and its fluid block. */
export interface FluidEyeAnswer {
  readonly inside: boolean;
  readonly material: number;
  readonly surfaceY: number;
  readonly fluid: ResolvedVoxelFluid;
}

/** The eye of a picture as it was last drawn: in a fluid or just over one, and how much the fluid muffles sound (what the listener's filter reads). */
export interface UnderwaterEye {
  readonly inside: boolean;
  readonly material: number;
  readonly surfaceY: number;
  readonly muffle: number;
}

/** A view that draws liquid: where the eye (a world point) stands in its liquid, or null. */
export type FluidEyeSource = (eye: THREE.Vector3) => FluidEyeAnswer | null;

/** The underwater pass as the post stack takes it: its node over the picture, and the camera before each frame. */
export interface UnderwaterStage {
  node(color: N, depth: N, invProjection: N, cameraWorld: N, reversedDepth: boolean): N;
  /** Before a frame: the eye looked up and the pass's numbers set (`keyLight`: the key light's direction, pointing away from the sun; null: none). */
  update(camera: THREE.Camera, keyLight: readonly [number, number, number] | null): void;
}

/**
 * A moving web of caustics at a ground point (vec2, metres) for a cell `scale` metres across, 0 … about 1: the
 * edges of two drifting Worley cell patterns (where the distances to the nearest two seeds meet).
 */
export function causticPattern(p: N, time: N, scale: N): N {
  const q = p.div(max(scale, 1e-3));
  const a = mx_worley_noise_vec2(q.add(vec2(time.mul(0.11), time.mul(0.07))));
  const b = mx_worley_noise_vec2(q.mul(1.37).add(vec2(5.2, 1.3)).sub(vec2(time.mul(0.08), time.mul(-0.12))));
  const webA = float(1).sub(smoothstep(0, 0.22, a.y.sub(a.x)));
  const webB = float(1).sub(smoothstep(0, 0.22, b.y.sub(b.x)));
  return clamp(webA.mul(webA).add(webB.mul(webB)).mul(0.7), 0, 1.2);
}

/** The pass's numbers (uniforms; set before each frame, no program change). */
class UnderwaterUniforms {
  /** 1 while the eye is in or near a fluid (the pass draws), else 0. */
  readonly active = uniform(0);
  /** 1 while the eye is in it (shafts and caustics are gathered), else 0. */
  readonly inside = uniform(0);
  readonly level = uniform(0);
  readonly fog = uniform(new THREE.Color());
  readonly density = uniform(0);
  readonly tint = uniform(new THREE.Color());
  /** The caustics' strength (0: none: off for the fluid or the tier). */
  readonly caustics = uniform(0);
  readonly causticScale = uniform(1);
  /** The shafts' strength (0: none). */
  readonly shafts = uniform(0);
  /** Toward the sun (world, unit) and its point on the screen (uv); how much it shines from in front (0 … 1). */
  readonly sunDir = uniform(new THREE.Vector3(0, 1, 0));
  readonly sunUv = uniform(new THREE.Vector2(0.5, 0));
  readonly sunShare = uniform(0);
  /** The daylight the fog and the shafts take (1 by day, {@link NIGHT_LIGHT} at night). */
  readonly light = uniform(1);
}

/**
 * The eye under a fluid's surface and the pass that draws it: the views register as sources ({@link watch}), the
 * post stack builds the stage ({@link stage}), the page's sound asks {@link eyeOf}.
 */
export class Underwater {
  private readonly sources = new Map<FluidEyeSource, { readonly drawing: () => boolean; readonly expects: () => boolean }>();
  /** The eye of each camera a picture was drawn with, as its last frame found it (absent: in no fluid and over none). */
  private readonly eyes = new WeakMap<THREE.Camera, UnderwaterEye>();
  readonly u = new UnderwaterUniforms();
  /** The eye's fluid's waves (and absorption) as the shader's uniforms. */
  readonly fluid = new FluidUniforms();
  private fluidKey = '';
  private readonly at = new THREE.Vector3();
  private readonly sun = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly eyePos = new THREE.Vector3();
  /**
   * Held at rest for a GPU measurement (the `fluids` category's hide): the stage stays in the post output (building the
   * stack again in every window would time the build, not the stage), its body skipped as with the eye near no fluid;
   * what compiling it in costs is the `?fluidUnderwater=off` comparison's.
   */
  hidden = false;

  constructor(
    private readonly env: FluidEnv,
    /** The tier's fluid settings now (the lighting tier table's `fluid` row). */
    private readonly terms: () => FluidTierSettings = () => LIGHTING_TIER_SETTINGS[DEFAULT_LIGHTING_TIER].fluid,
    /** Whether the page lets the stage in at all (`?fluidUnderwater=off`: never). */
    private readonly allowed = true,
  ) {}

  /**
   * A view answers the eye from now on, `drawing` saying whether it draws any liquid, `expects` whether it may come to
   * (its world has liquid materials); returns the release.
   */
  watch(source: FluidEyeSource, drawing: () => boolean, expects: () => boolean = () => false): () => void {
    this.sources.set(source, { drawing, expects });
    return () => void this.sources.delete(source);
  }

  /** Some view draws liquid (the post stack keeps the pass; a world with none draws as before). */
  get present(): boolean {
    for (const { drawing } of this.sources.values()) if (drawing()) return true;
    return false;
  }

  /** Some view may come to draw liquid: a stack drawn anyway holds the stage from the start, not built again when the first water arrives. */
  get expected(): boolean {
    if (!this.allowed) return false;
    for (const { expects } of this.sources.values()) if (expects()) return true;
    return false;
  }

  /** The post output takes the stage: some view draws liquid and the page's flag lets it in. */
  get included(): boolean {
    return this.allowed && this.present;
  }

  /** The eye at a world point: the first view with it inside its fluid, else the nearest surface under it; null: none. */
  eyeAt(p: THREE.Vector3): FluidEyeAnswer | null {
    let best: FluidEyeAnswer | null = null;
    for (const s of this.sources.keys()) {
      const a = s(p);
      if (a === null) continue;
      if (a.inside) return a;
      if (best === null || a.surfaceY > best.surfaceY) best = a;
    }
    return best;
  }

  /** The eye of the picture that `camera` sees, as its last frame found it (null: in no fluid and over none). */
  eyeOf(camera: THREE.Camera): UnderwaterEye | null {
    return this.eyes.get(camera) ?? null;
  }

  /** The stage the post stack draws. */
  stage(): UnderwaterStage {
    return { node: (color, depth, invProjection, cameraWorld, reversed) => this.node(color, depth, invProjection, cameraWorld, reversed), update: (camera, keyLight) => this.update(camera, keyLight) };
  }

  /** Before a frame: the eye looked up from the camera's place, and the pass's numbers set from its fluid, the tier and the sun. */
  update(camera: THREE.Camera, keyLight: readonly [number, number, number] | null): void {
    const e = camera.matrixWorld.elements;
    const a = this.eyeAt(this.eyePos.set(e[12]!, e[13]!, e[14]!));
    const u = this.u;
    if (a === null) {
      this.eyes.delete(camera);
      u.active.value = 0;
      u.inside.value = 0;
      return;
    }
    const f = a.fluid;
    const W = f.underwater;
    this.eyes.set(camera, { inside: a.inside, material: a.material, surfaceY: a.surfaceY, muffle: W.muffle ?? FLUID_DEFAULTS.underwater.muffle });
    const key = JSON.stringify([a.material, f]);
    if (key !== this.fluidKey) {
      this.fluidKey = key;
      this.fluid.set(f, null);
      (u.fog.value as THREE.Color).set(W.fogColor ?? FLUID_DEFAULTS.underwater.fogColor);
      (u.tint.value as THREE.Color).set(W.tint ?? FLUID_DEFAULTS.underwater.tint);
      u.density.value = W.density ?? FLUID_DEFAULTS.underwater.density;
      u.causticScale.value = f.caustics.scale ?? FLUID_DEFAULTS.caustics.scale;
    }
    const terms = this.terms();
    if (this.hidden) {
      u.active.value = 0;
      u.inside.value = 0;
      return;
    }
    u.active.value = 1;
    u.inside.value = a.inside ? 1 : 0;
    u.level.value = a.surfaceY;
    u.caustics.value = terms.caustics && f.caustics.on !== false ? (f.caustics.strength ?? FLUID_DEFAULTS.caustics.strength) : 0;
    u.shafts.value = terms.shafts ? UNDERWATER_SHAFT_STRENGTH : 0;
    // The sun: away from the key light; with none, straight overhead at full day.
    const sun = keyLight === null ? this.sun.set(0, 1, 0) : this.sun.set(-keyLight[0], -keyLight[1], -keyLight[2]).normalize();
    (u.sunDir.value as THREE.Vector3).copy(sun);
    u.light.value = keyLight === null ? 1 : NIGHT_LIGHT + (1 - NIGHT_LIGHT) * THREE.MathUtils.smoothstep(sun.y, -0.05, 0.3);
    // Its point on the screen, and how much it lies in front: shafts gather toward a sun ahead of the eye.
    this.forward.set(0, 0, -1).transformDirection(camera.matrixWorld);
    const ahead = this.forward.dot(sun);
    const p = this.at.copy(sun).multiplyScalar(1000).add(this.eyePos).project(camera);
    (u.sunUv.value as THREE.Vector2).set(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
    u.sunShare.value = THREE.MathUtils.smoothstep(ahead, 0, 0.35) * THREE.MathUtils.smoothstep(sun.y, 0, 0.2);
  }

  /**
   * The waterline's height (world) over a world point's x, z: the still surface plus the waves there, each wave's
   * place in its period `fraction(i)` (the fluid's, worked out on the page before each render).
   */
  waterlineNode(x: N, z: N, fraction: (i: number) => N = (i) => this.fluid.fraction(this.env.time, i)): N {
    const wind = this.env.wind(vec2(x, z));
    return fluidWaveHeightAt(this.fluid.waves, wind.x, wind.y, wind.z, x, z, fraction).add(this.u.level);
  }

  /** The pass over picture `base` (vec4) with the scene's depth: the picture as it was while the eye is near no fluid. */
  private node(base: N, depth: N, invProjection: N, cameraWorld: N, reversed: boolean): N {
    const u = this.u;
    const env = this.env;
    const toWorld = (coord: N, d: N): N => cameraWorld.mul(vec4(getViewPosition(coord, d, invProjection), 1)).xyz;
    return Fn(() => {
      const src = base.toVar();
      const out = src.toVar();
      If(u.active.greaterThan(0.5), () => {
        const coord = uv();
        // The pixel's point on the near plane: under the moving surface there, it sees under water.
        const near = toWorld(coord, float(reversed ? 1 : 0)).toVar();
        const off = near.y.sub(this.waterlineNode(near.x, near.z)).toVar();
        const under = select(off.lessThan(0), float(1), float(0));
        const line = float(1).sub(smoothstep(0, fwidth(off).mul(WATERLINE_WIDTH_PX), abs(off)));
        // What the pixel shows, and the water its ray runs through: up to where it rises out through the still surface.
        const world = toWorld(coord, depth.sample(coord).x).toVar();
        const ray = world.sub(near);
        const dist = length(ray);
        const dir = ray.div(max(dist, 1e-5));
        const leaves = select(dir.y.greaterThan(1e-4), u.level.sub(near.y).div(max(dir.y, 1e-4)), float(UNDERWATER_DISTANCE_CAP_M));
        const metres = clamp(min(dist, leaves), 0, UNDERWATER_DISTANCE_CAP_M);
        const c = src.rgb.toVar();
        If(u.inside.greaterThan(0.5).and(u.caustics.greaterThan(0)), () => {
          // On the ground under the surface (not the surface, not the sky), laid along the sun's slant, fading with depth.
          const below = u.level.sub(world.y);
          const solid = select(below.greaterThan(0.05).and(dist.lessThan(UNDERWATER_DISTANCE_CAP_M)), float(1), float(0));
          const at = world.xz.add(u.sunDir.xz.div(max(u.sunDir.y, 0.2)).mul(below));
          const k = causticPattern(at, env.time, u.causticScale).mul(u.caustics).mul(CAUSTIC_GAIN).mul(exp(this.fluid.absorption.negate().mul(below))).mul(u.light);
          c.mulAssign(k.mul(solid).add(1));
        });
        // The light through it falls toward the tint; then the fog.
        const T = exp(this.fluid.absorption.negate().mul(metres));
        c.assign(c.mul(mix(u.tint, vec3(1), T)));
        const fogShare = float(1).sub(exp(u.density.negate().mul(metres)));
        c.assign(mix(c, u.fog.mul(u.light), fogShare));
        If(u.inside.greaterThan(0.5).and(u.shafts.greaterThan(0)).and(u.sunShare.greaterThan(0)), () => {
          // Gathered toward the sun's point from where the surface or the sky is seen, in radial streaks. A sample past
          // the picture's edge sees nothing (clamped onto the edge, every pixel whose way left the picture within reach
          // read the edge's surface: the shafts ended at one straight line where that stopped).
          const toSun = u.sunUv.sub(coord);
          const lit = float(0).toVar();
          Loop(UNDERWATER_SHAFT_SAMPLES, ({ i }: { i: N }) => {
            const t = float(i).add(0.5).div(UNDERWATER_SHAFT_SAMPLES).mul(SHAFT_REACH);
            const p = coord.add(toSun.mul(t));
            const s = clamp(p, vec2(0), vec2(1));
            const onScreen = select(p.x.equal(s.x).and(p.y.equal(s.y)), float(1), float(0));
            const sw = toWorld(s, depth.sample(s).x);
            lit.addAssign(select(sw.y.greaterThan(u.level.sub(0.3)), float(1).sub(t), float(0)).mul(onScreen));
          });
          const angle = atan(coord.y.sub(u.sunUv.y), coord.x.sub(u.sunUv.x));
          const streak = mx_noise_float(vec2(angle.mul(SHAFT_STREAKS / (2 * Math.PI)), env.time.mul(0.15))).mul(0.5).add(0.5);
          const shafts = lit.div(UNDERWATER_SHAFT_SAMPLES).mul(streak).mul(u.shafts).mul(u.sunShare).mul(u.light);
          // The sunlight through the water: the tint's colour, over the fog between the eye and what it lights.
          c.addAssign(u.tint.mul(shafts).mul(float(1).sub(fogShare.mul(0.5))));
        });
        const shown = mix(src.rgb, c, under);
        out.assign(vec4(mix(shown, u.fog.mul(u.light).mul(1 - WATERLINE_DARK), line.mul(WATERLINE_DARK)), mix(src.a, float(1), max(under, line))));
      });
      return out;
    })();
  }
}
