/**
 * The sky as the live probes see it (`surface-probe-wgsl.ts`'s `sky`): the
 * light from every direction where a probe ray meets nothing, as four RGB
 * first-order SH coefficients of radiance. It is what a probe bake sees
 * there: the scene's environment map (turned as the scene turns it, times
 * its intensity) or else its background colour, plus the ambient and
 * hemisphere lights the probes hold (baked or mixed: inside the probes'
 * tiles the probe lighting draws them in their place).
 *
 * The environment is taken as three's materials take it for diffuse light
 * (the map's roughest level, × π: the irradiance a surface facing each way
 * gets, `SKY_SAMPLES` directions on the GPU, read back), a sun in it held
 * down (`projectSky`), projected and turned back into radiance, so the
 * probes' sky lights a surface about as the environment would. Again only
 * when what it is made of changed.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { drawIntoOwnTarget, type OwnTargetRenderer } from './own-target-draw';
import { isProbeHeld } from './probe-lighting';
import { GOLDEN_ANGLE, SH_E0, SH_E1, SH_Y0, SH_Y1 } from './surface-probes';

const TSL: N = TSLTyped;
const { Fn, float, int, pmremTexture, screenCoordinate, uniform, vec3, vec4 } = TSL;

/** Directions the environment is projected over (an equal-area Fibonacci sphere). */
const SKY_SAMPLES = 512;
/** The roughness three's materials look the environment up at for their diffuse light. */
const SKY_ROUGHNESS = 1;
/** How often (ms) what the sky is made of is looked at again. */
export const SKY_CHECK_MS = 500;

/**
 * `texture.userData[ENVIRONMENT_BAKES_KEY]`: how many times an environment map kept in place was baked again (its
 * render target drawn anew: its uuid and version stay). A look's numbers change at once and its sky's light is baked
 * up to a second later, so the probe looks again when the bake lands, not only when the numbers changed: a probe that
 * projected between the two kept the old sky's light until the next change.
 */
export const ENVIRONMENT_BAKES_KEY = 'tlEnvironmentBakes';

/** An environment map baked (again, into the same target: its texture stays the same object), counted for the probes; returns it. */
export function countEnvironmentBake(t: THREE.Texture): THREE.Texture {
  t.userData[ENVIRONMENT_BAKES_KEY] = ((t.userData[ENVIRONMENT_BAKES_KEY] as number | undefined) ?? 0) + 1;
  return t;
}

/** How much the scene's colour sky lights the probes, where the lit programs keep the map of another sky turned down (`sky-light.ts`). */
const COLOUR_LIGHT = new WeakMap<THREE.Scene, number>();

/** The scene's sky is a colour (or none), `strength` of it light (null: its environment map says what the sky gives). */
export function lightByColour(scene: THREE.Scene, strength: number | null): void {
  if (strength === null) COLOUR_LIGHT.delete(scene);
  else COLOUR_LIGHT.set(scene, strength);
}
/** The scenes whose sky's light is still to come: its picture loads, or its map is being made (`sky-light.ts`). */
const LIGHT_DUE = new WeakSet<THREE.Scene>();

/** Whether the scene's sky will light it but does not yet: until then the probe sees no light of it. */
export const isSkyLightDue = (scene: THREE.Scene): boolean => LIGHT_DUE.has(scene);

export function skyLightDue(scene: THREE.Scene, due: boolean): void {
  if (due) LIGHT_DUE.add(scene);
  else LIGHT_DUE.delete(scene);
}
/** How far above the map's typical irradiance (the mean of its darker nine tenths) a direction's is held. */
const SKY_SPIKE = 3;

/** Direction i of the equal-area Fibonacci sphere (a TSL node: i a float node). */
function skyDirection(fi: N): N {
  const y = float(1).sub(fi.mul(2).add(1).div(SKY_SAMPLES));
  const r = y.mul(y).oneMinus().max(0).sqrt();
  const phi = fi.mul(GOLDEN_ANGLE / (2 * Math.PI)).fract().mul(2 * Math.PI);
  return vec3(r.mul(phi.cos()), y, r.mul(phi.sin()));
}

/**
 * Radiance SH (band 0, then y, z, x; RGB each) from irradiance samples
 * (RGBA, one a Fibonacci direction): each held to `SKY_SPIKE` × the typical
 * one, projected, then irradiance → radiance (band 0 ÷ π, band 1 ÷ 2π/3).
 */
export function projectSky(px: ArrayLike<number>): Float32Array {
  const n = Math.floor(px.length / 4);
  const lum = Array.from({ length: n }, (_, i) => px[i * 4]! + px[i * 4 + 1]! + px[i * 4 + 2]!).sort((a, b) => a - b);
  const keep = lum.slice(0, Math.max(1, Math.floor(n * 0.9)));
  const cap = SKY_SPIKE * (keep.reduce((a, b) => a + b, 0) / keep.length);
  const out = new Float32Array(12);
  for (let i = 0; i < n; i += 1) {
    const y = 1 - (2 * i + 1) / n;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const phi = ((i * GOLDEN_ANGLE) / (2 * Math.PI) % 1) * 2 * Math.PI;
    const d = [r * Math.cos(phi), y, r * Math.sin(phi)];
    const l = px[i * 4]! + px[i * 4 + 1]! + px[i * 4 + 2]!;
    const k = l > cap && l > 0 ? cap / l : 1;
    const basis = [SH_Y0, SH_Y1 * d[1]!, SH_Y1 * d[2]!, SH_Y1 * d[0]!];
    for (let b = 0; b < 4; b += 1) for (let q = 0; q < 3; q += 1) out[b * 3 + q]! += px[i * 4 + q]! * k * basis[b]!;
  }
  for (let b = 0; b < 4; b += 1) for (let q = 0; q < 3; q += 1) out[b * 3 + q]! *= ((4 * Math.PI) / n) * (b === 0 ? 1 / Math.PI : 3 / (2 * Math.PI));
  return out;
}

interface SkyRenderer extends OwnTargetRenderer {
  readRenderTargetPixelsAsync(t: THREE.RenderTarget, x: number, y: number, w: number, h: number): Promise<ArrayBufferView>;
}

export class SkyProbe {
  /** Radiance SH: band 0, then the y, z and x terms, RGB each. */
  readonly coefficients = new Float32Array(12);
  /** Bumped when the coefficients changed. */
  version = 0;
  private key = '';
  private checkedAt = -Infinity;
  private busy = false;
  private target: THREE.RenderTarget | null = null;
  private quad: THREE.QuadMesh | null = null;
  private env: THREE.Texture | null = null;
  private readonly intensity: N = uniform(1);
  private readonly turn: N = uniform(0);

  /** The environment and background as last looked at. */
  private seen = '';
  /** They changed since, within `SKY_CHECK_MS` of that look: a change waits for its turn. */
  private waiting = false;

  /**
   * A sky change not in the coefficients yet: one waiting for its turn or
   * being projected. A view drawn on demand draws on while it is, or the
   * frame drawn with the change keeps the old sky's light until something
   * else asks for a frame. (The held lights are looked at only on the turn:
   * finding them walks every object in the scene.)
   */
  get behind(): boolean {
    return this.busy || this.waiting;
  }

  /** Look at the scene's sky (cheap unless it changed), at most every `SKY_CHECK_MS`. */
  update(renderer: unknown, scene: THREE.Scene, now = performance.now()): void {
    if (this.busy) return;
    const colour = COLOUR_LIGHT.get(scene);
    const env = colour === undefined ? scene.environment : null;
    const strength = colour ?? scene.environmentIntensity;
    const bg = (scene.background as THREE.Color | null)?.isColor === true ? (scene.background as THREE.Color) : null;
    const sky = `${env?.uuid ?? ''}|${env?.version ?? 0}|${String(env?.userData?.[ENVIRONMENT_BAKES_KEY] ?? 0)}|${strength}|${scene.environmentRotation.y}|${bg?.getHex() ?? ''}`;
    if (now - this.checkedAt < SKY_CHECK_MS) {
      this.waiting = sky !== this.seen;
      return;
    }
    this.checkedAt = now;
    this.seen = sky;
    this.waiting = false;
    const held: { kind: 'ambient' | 'hemisphere'; sky: THREE.Color; ground: THREE.Color }[] = [];
    for (const o of scene.children) {
      const l = o as THREE.Light & { isAmbientLight?: boolean; isHemisphereLight?: boolean; groundColor?: THREE.Color };
      if (!l.visible || !isProbeHeld(l)) continue;
      if (l.isAmbientLight === true) held.push({ kind: 'ambient', sky: l.color.clone().multiplyScalar(l.intensity), ground: new THREE.Color(0) });
      else if (l.isHemisphereLight === true) held.push({ kind: 'hemisphere', sky: l.color.clone().multiplyScalar(l.intensity), ground: (l.groundColor ?? new THREE.Color(0)).clone().multiplyScalar(l.intensity) });
    }
    const key = JSON.stringify([sky, held.map((h) => [h.kind, h.sky.toArray(), h.ground.toArray()])]);
    if (key === this.key) return;
    this.key = key;
    const c = new Float32Array(12);
    for (const h of held) {
      // Irradiance as three gives it: an ambient light's colour × intensity everywhere; a hemisphere light's (sky + ground) / 2 + (sky − ground) / 2 · n.y.
      const mean = h.kind === 'ambient' ? h.sky : h.sky.clone().add(h.ground).multiplyScalar(0.5);
      const slope = h.kind === 'ambient' ? new THREE.Color(0) : h.sky.clone().sub(h.ground).multiplyScalar(0.5);
      [mean.r, mean.g, mean.b].forEach((v, k) => (c[k]! += v / SH_E0));
      [slope.r, slope.g, slope.b].forEach((v, k) => (c[3 + k]! += v / SH_E1));
    }
    if (env === null) {
      // A colour sky lights as much as the scene's sky lighting says (0: not at all), as an environment map does.
      if (bg !== null) [bg.r, bg.g, bg.b].forEach((v, k) => (c[k]! += v * strength * SH_Y0 * 4 * Math.PI));
      this.publish(c);
      return;
    }
    this.busy = true;
    this.project(renderer as SkyRenderer, env, strength, scene.environmentRotation.y).then(
      (e) => {
        this.busy = false;
        for (let k = 0; k < 12; k += 1) c[k]! += e[k]!;
        this.publish(c);
      },
      () => {
        this.busy = false;
        this.publish(c);
      },
    );
  }

  private publish(c: Float32Array): void {
    this.coefficients.set(c);
    this.version += 1;
  }

  /**
   * The environment's radiance SH: the irradiance three's materials take
   * from it, facing each of `SKY_SAMPLES` directions (one pixel each, read
   * back), projected here. A sun in the map is a narrow, very bright lobe
   * the first two bands cannot hold (it would light every way); the
   * directional light carries the sun, so samples are held to
   * `SKY_SPIKE` times the map's typical irradiance first.
   */
  private async project(renderer: SkyRenderer, env: THREE.Texture, intensity: number, turn: number): Promise<Float32Array> {
    if (this.quad === null || this.env !== env) {
      this.env = env;
      (this.quad?.material as THREE.Material | undefined)?.dispose();
      const material = new THREE.NodeMaterial();
      material.outputNode = Fn(() => {
        const d = skyDirection(float(int(screenCoordinate.x)));
        // The map as the scene shows it turned (Ry(θ)ᵀ·d).
        const cs = this.turn.cos();
        const sn = this.turn.sin();
        const look = vec3(d.x.mul(cs).sub(d.z.mul(sn)), d.y, d.x.mul(sn).add(d.z.mul(cs)));
        // The irradiance a surface facing d gets from the map, as three's EnvironmentNode gives it.
        return vec4(pmremTexture(env, look, float(SKY_ROUGHNESS)).rgb.mul(this.intensity).mul(Math.PI), 1);
      })();
      material.depthTest = false;
      material.depthWrite = false;
      this.quad = new THREE.QuadMesh(material);
      this.target ??= new THREE.RenderTarget(SKY_SAMPLES, 1, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, generateMipmaps: false });
    }
    this.intensity.value = intensity;
    this.turn.value = turn;
    drawIntoOwnTarget(renderer, this.target, () => this.quad!.render(renderer as unknown as THREE.Renderer));
    const px = (await renderer.readRenderTargetPixelsAsync(this.target!, 0, 0, SKY_SAMPLES, 1)) as Float32Array;
    return projectSky(px);
  }

  dispose(): void {
    (this.quad?.material as THREE.Material | undefined)?.dispose();
    this.target?.dispose();
    this.quad = null;
    this.target = null;
  }
}
