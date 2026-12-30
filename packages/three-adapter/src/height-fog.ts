/**
 * The scene's fog: the look's classic fog (linear or exp2, by view depth) and its exponential height fog, fog whose
 * density falls off with height above a base (`density · e^(−falloff · (y − height))` per metre), summed along each
 * view ray past a start distance, in a colour with an optional glow towards the sun (`inscatterColor`, narrowed by
 * `inscatterExponent`). It thickens with distance and lies low in valleys, so the far edge of a level (terrain at its
 * coarsest level, the end of the streaming rings) and the horizon fade into it.
 *
 * Drawn two ways from the same uniforms:
 * - on every material that takes fog, through the scene's fog node, to the
 *   fragment's own distance: the classic first, the height fog over it;
 * - the height fog also over the sky, by a dome round the camera just inside its far plane (real
 *   geometry, so every depth buffer kind tests it the same way): it shows
 *   only where nothing nearer was drawn, fogged to its own distance, so the
 *   ground at the edge of view and the sky above it meet in one colour.
 *
 * Everything a look sets is a uniform, but the node is part of every program that takes fog, so what it can draw (its
 * parts: the classic fog, the height fog, its glow) is an ability of those programs as the lights' are
 * (`light-abilities.ts`). A part is in once a look needs it, or one the game may go to has it, and stays while
 * anything is on the screen: with nothing to draw it costs a branch on a uniform, taking it out would cost all the
 * programs again. One that comes while frames are drawn rises once all of them have it.
 */
import { FOG_DEFAULTS } from '@thirdlight/runtime';
import { HEIGHT_FOG_DEFAULTS } from '@thirdlight/project-model';
import * as THREE from 'three';
import { abs, cameraFar, cameraPosition, clamp, densityFogFactor, dot, exp, float, Fn, If, length, max, min, mix, normalize, output, positionLocal, positionWorld, pow, rangeFogFactor, renderGroup, select, uniform, vec4 } from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';

import { LightAbilities, NO_TURNS, type TurnsLike } from './light-abilities';
import { heldDraw } from './quality-programs';

/** TSL nodes are loosely typed here (three's node typings are generic-heavy); values stay three objects. */
type N = any;

/** A look's height fog (project-model `HeightFogConfig`). */
export interface HeightFogLike {
  readonly density: number;
  readonly color: string;
  readonly height?: number;
  readonly falloff?: number;
  readonly start?: number;
  readonly inscatterColor?: string;
  readonly inscatterExponent?: number;
}

/** The classic fog, as the look gives it. */
export interface ClassicFogLike {
  readonly mode: 'none' | 'linear' | 'exp2';
  readonly color: string;
  readonly near?: number;
  readonly far?: number;
  readonly density?: number;
}

/** The fogs of a look, as an environment, a scene's look and a preset have them. */
export interface FogLook {
  readonly fog?: ClassicFogLike;
  readonly heightFog?: HeightFogLike;
}

export interface SceneFogOptions {
  /** The scene's turns (absent: its programs are built where they are first drawn). */
  readonly turns?: TurnsLike;
  /** The looks that may be drawn next without anything loaded for them: what their fogs need is in the programs already. */
  readonly toCome?: () => Iterable<FogLook>;
}

/** The parts of the fog the programs are built with. */
const FOG_PARTS = ['classic', 'height', 'glow'] as const;
type FogPart = (typeof FOG_PARTS)[number];

export interface SceneFog {
  /** The fogs of the look drawn now. */
  apply(look: FogLook | null): void;
  /** The direction towards the sun (world, unit; null: no sun — no glow). */
  setSun(towardSun: readonly [number, number, number] | null): void;
  /**
   * Before a frame is drawn or its programs are built: which parts these have, and how much of each is drawn.
   * Whether a part is still coming up (another frame is to be drawn).
   */
  frame(now: number): boolean;
  /** How much of each part is drawn (0: the look has none, or not every program on the screen can draw it yet). */
  readonly drawn: Readonly<Record<FogPart, number>>;
  dispose(): void;
}

/** The share of the far distance the sky dome stands at (inside the far plane at the corners of view too). */
const DOME_FAR_SHARE = 0.95;
/** Exponents past this give no more fog (or none) in 32-bit floats: clamped, so a ray far below the base or a steep one never overflows. */
const EXP_LIMIT = 80;
/** ms a part takes to come up where the look had it before the programs did. */
const FOG_RISE_MS = 500;
/** The linear fog's distances while the look has none: past everything drawn. */
const NO_LINEAR = { near: 1e9, far: 2e9 } as const;

const need = (into: Record<FogPart, boolean>, look: FogLook | null): void => {
  if (look?.fog !== undefined && look.fog.mode !== 'none') into.classic = true;
  if (look?.heightFog === undefined) return;
  into.height = true;
  if (look.heightFog.inscatterColor !== undefined) into.glow = true;
};

export function createSceneFog(scene: THREE.Scene, options: SceneFogOptions = {}): SceneFog {
  const turns = options.turns ?? NO_TURNS;
  // Uniforms of the render group: set once a frame, not per object drawn (every lit material reads them).
  const u: Record<'share' | 'density' | 'color' | 'height' | 'falloff' | 'start' | 'glow' | 'glowExponent' | 'sun' | 'classicShare' | 'classicColor' | 'classicNear' | 'classicFar' | 'classicDensity', N> = {
    share: uniform(0).setGroup(renderGroup),
    density: uniform(0).setGroup(renderGroup),
    color: uniform(new THREE.Color()).setGroup(renderGroup),
    height: uniform(0).setGroup(renderGroup),
    falloff: uniform(HEIGHT_FOG_DEFAULTS.falloff).setGroup(renderGroup),
    start: uniform(0).setGroup(renderGroup),
    glow: uniform(new THREE.Color(0, 0, 0)).setGroup(renderGroup),
    glowExponent: uniform(HEIGHT_FOG_DEFAULTS.inscatterExponent).setGroup(renderGroup),
    sun: uniform(new THREE.Vector3(0, 0, 0)).setGroup(renderGroup),
    classicShare: uniform(0).setGroup(renderGroup),
    classicColor: uniform(new THREE.Color()).setGroup(renderGroup),
    classicNear: uniform(NO_LINEAR.near).setGroup(renderGroup),
    classicFar: uniform(NO_LINEAR.far).setGroup(renderGroup),
    classicDensity: uniform(0).setGroup(renderGroup),
  };

  /** How much of the light from world point `p` the fog takes on its way to the camera (0–1). */
  const amount: N = Fn(([p]: [N]) => {
    const ray: N = p.sub(cameraPosition);
    const dist: N = length(ray).toVar();
    const dirY: N = ray.y.div(max(dist, 1e-4));
    const skip: N = min(u.start, dist);
    const along: N = dist.sub(skip);
    const y0: N = cameraPosition.y.add(dirY.mul(skip));
    const base: N = u.density.mul(exp(clamp(u.falloff.mul(y0.sub(u.height)).negate(), -EXP_LIMIT, EXP_LIMIT)));
    // ∫ e^(−k·dirY·s) ds over the ray, divided by its length: 1 when level (or no falloff).
    const t: N = clamp(u.falloff.mul(dirY).mul(along), -EXP_LIMIT, EXP_LIMIT).toVar();
    const shape: N = select(abs(t).lessThan(1e-3), float(1).sub(t.mul(0.5)), float(1).sub(exp(t.negate())).div(t));
    return float(1).sub(exp(base.mul(along).mul(shape).negate())).mul(u.share);
  });
  /** The fog's colour seen along the ray to `p` (the glow round the sun). */
  const tint = (glow: boolean): N =>
    Fn(([p]: [N]) => {
      if (!glow) return u.color;
      const dir: N = normalize(p.sub(cameraPosition));
      return u.color.add(u.glow.mul(pow(max(dot(dir, u.sun), 0), u.glowExponent)));
    });

  const parts = new LightAbilities<FogPart>(FOG_PARTS, turns, new Set(FOG_PARTS));
  /** The node by what it can draw: the same parts are the same programs. */
  const nodes = new Map<string, N>();
  let dome: THREE.Mesh | null = null;
  let look: FogLook | null = null;
  const drawn: Record<FogPart, number> = { classic: 0, height: 0, glow: 0 };
  /** How far each part has come up. */
  const risen: Record<FogPart, number> = { classic: 0, height: 0, glow: 0 };
  let lastAt = 0;

  const nodeOf = ({ classic, height, glow }: Readonly<Record<FogPart, boolean>>): N => {
    if (!classic && !height) return null;
    const key = `${classic}|${height}|${glow}`;
    let node: N = nodes.get(key);
    if (node === undefined) {
      const colour: N = tint(glow);
      node = (Fn as N)((builder: { readonly context: { readonly positionWorld?: N } }) => {
        // What a full-screen shade shows lies where its context says (the far bricks' hits), not on the quad at the camera.
        const at: N = builder.context.positionWorld ?? positionWorld;
        const rgb: N = (output.rgb as N).toVar();
        // One of the two gives nothing: a look has a linear fog or an exp2 one.
        if (classic) If(u.classicShare.greaterThan(0), () => void rgb.assign(mix(rgb, u.classicColor, max(rangeFogFactor(u.classicNear, u.classicFar), densityFogFactor(u.classicDensity)).mul(u.classicShare))));
        if (height) If(u.share.greaterThan(0), () => void rgb.assign(mix(rgb, colour(at), amount(at) as N)));
        return vec4(rgb, (output as N).a);
      })();
      nodes.set(key, node);
    }
    return node;
  };
  const domeOf = (): THREE.Mesh => {
    if (dome !== null) return dome;
    const m = new MeshBasicNodeMaterial();
    // A unit sphere round the camera, scaled to just inside the far plane.
    m.positionNode = positionLocal.mul(cameraFar.mul(DOME_FAR_SHARE)).add(cameraPosition);
    m.colorNode = tint(true)(positionWorld);
    m.opacityNode = amount(positionWorld);
    m.side = THREE.BackSide;
    m.transparent = true;
    m.depthWrite = false;
    m.fog = false;
    dome = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), m);
    dome.name = 'tl-height-fog-dome';
    dome.frustumCulled = false;
    dome.castShadow = false;
    dome.receiveShadow = false;
    // Last of the transparent things: fog over whatever sky shows behind them.
    dome.renderOrder = Number.MAX_SAFE_INTEGER;
    dome.matrixAutoUpdate = false;
    dome.raycast = () => undefined;
    return heldDraw(dome);
  };
  /** The programs built from now on draw these parts. */
  const build = (): void => {
    scene.fogNode = nodeOf(parts.asked) as THREE.Scene['fogNode'];
    if (parts.asked.height) scene.add(domeOf());
    else if (dome !== null) scene.remove(dome);
  };

  return {
    apply(next) {
      look = next;
      const h = next?.heightFog;
      if (h !== undefined) {
        u.density.value = h.density;
        u.color.value.set(h.color);
        u.height.value = h.height ?? HEIGHT_FOG_DEFAULTS.height;
        u.falloff.value = h.falloff ?? HEIGHT_FOG_DEFAULTS.falloff;
        u.start.value = h.start ?? HEIGHT_FOG_DEFAULTS.start;
        u.glowExponent.value = h.inscatterExponent ?? HEIGHT_FOG_DEFAULTS.inscatterExponent;
      }
      const f = next?.fog;
      const mode = f?.mode ?? 'none';
      if (f === undefined || mode === 'none') {
        scene.fog = null;
        return;
      }
      u.classicColor.value.set(f.color);
      u.classicNear.value = mode === 'linear' ? (f.near ?? FOG_DEFAULTS.near) : NO_LINEAR.near;
      u.classicFar.value = mode === 'linear' ? (f.far ?? FOG_DEFAULTS.far) : NO_LINEAR.far;
      u.classicDensity.value = mode === 'exp2' ? (f.density ?? FOG_DEFAULTS.density) : 0;
      // What a tool finds on the scene; the node is what is drawn.
      const cur = scene.fog;
      if (mode === 'linear') {
        const fog = cur instanceof THREE.Fog ? cur : new THREE.Fog(f.color);
        fog.color.set(f.color);
        fog.near = u.classicNear.value as number;
        fog.far = u.classicFar.value as number;
        scene.fog = fog;
      } else {
        const fog = cur instanceof THREE.FogExp2 ? cur : new THREE.FogExp2(f.color);
        fog.color.set(f.color);
        fog.density = u.classicDensity.value as number;
        scene.fog = fog;
      }
    },
    setSun(toward) {
      // No sun: a zero direction, so the glow term is nothing.
      if (toward === null) u.sun.value.set(0, 0, 0);
      else u.sun.value.set(toward[0], toward[1], toward[2]).normalize();
    },
    frame(now) {
      const wants: Record<FogPart, boolean> = { classic: false, height: false, glow: false };
      need(wants, look);
      const needs = { ...wants };
      for (const l of options.toCome?.() ?? []) need(needs, l);
      // With nothing on the screen the next picture has all its programs.
      const whole = turns.over(Number.POSITIVE_INFINITY);
      if (parts.follow(needs, now)) build();
      const rise = Math.max(0, now - lastAt) / FOG_RISE_MS;
      lastAt = now;
      let coming = false;
      for (const p of FOG_PARTS) {
        risen[p] = !parts.shown[p] ? 0 : whole || !wants[p] ? 1 : Math.min(1, risen[p] + rise);
        drawn[p] = wants[p] ? risen[p] : 0;
        coming ||= wants[p] && risen[p] < 1;
      }
      u.classicShare.value = drawn.classic;
      u.share.value = drawn.height;
      u.glow.value.set(look?.heightFog?.inscatterColor ?? '#000000').multiplyScalar(drawn.glow);
      // Without fog to draw the dome costs no draw, and keeps its program (it is built while the others are).
      if (dome !== null) dome.count = drawn.height > 0 && (u.density.value as number) > 0 ? 1 : 0;
      return coming;
    },
    drawn,
    dispose() {
      scene.fogNode = null;
      scene.fog = null;
      if (dome === null) return;
      scene.remove(dome);
      dome.geometry.dispose();
      (dome.material as THREE.Material).dispose();
      dome = null;
    },
  };
}
