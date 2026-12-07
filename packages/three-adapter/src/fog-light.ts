/**
 * The light fog is drawn with: one term for every fog program (the gas hull and the eye's layer, the fog volumes'
 * post pass, and the march that replaces the first two), written once over `ScalarOps` so the shader and the CPU
 * reference run the same steps.
 *
 * - **The light at a fog point** ({@link fogLight}): the key light's colour by the sun field's shade there (the shade
 *   lines every caster leaves, as a point off the ground straight up reads them: the light reaches the fog's air, not
 *   a face), plus the ambient. The ambient is the light volume's where the page keeps one (medium and high) and the
 *   flat ambient and hemisphere light where it holds none, taken at the tier's indoor share under a roof by the same
 *   cover and share the surfaces' stand-in reads (`volumeStandInShare`), so fog in a room is as dim as the room. Low
 *   keeps no volume (direct light and shadows only): its fog reads the flat term alone and binds no volume texture.
 *   Both terms are irradiance as three's lights give it, taken through the Lambert factor (1/π) a matte surface's
 *   diffuse takes, so lit fog is as bright as a matte surface of its colour facing that light: noon's fog is no
 *   brighter than the ground beside it, and night's is as dark as the night.
 * - **A gas's colour by it** ({@link gasLitColour}): the material's `lit` share of its colour drawn by that light, the
 *   rest flat in its colour (`lit` 0 is the look before fog took light), and its `glow` × its colour added; the draw's
 *   blend takes the whole by the fog's opacity, so glow shows as much as the fog hides what is behind it and lights
 *   nothing else.
 *
 * What a program finds to read ({@link fogLightSources}): the scene's lights as three hands them to a build (the key
 * light, the ambient and hemisphere lights, the sun field's light, the light volume's or its stand-in's), so a
 * program is built again when the page's lights change, as a lit draw is. WebGPU only for the field and the volume
 * (WebGL 2 is not kept): elsewhere the sun is unshaded and the ambient flat.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import type { ScalarOps } from '@thirdlight/shared';

import type { N } from './effects-tsl';
import { TSL_SCALAR_OPS } from './field-ops';
import { VoxelIndoorLight } from './voxel-indoor-light';
import { VOLUME_STAND_IN_REACH_M, volumeStandInShare } from './voxel-light-volume-layout';
import { volumeOpenAirRead, VoxelVolumeLight } from './voxel-light-volume-read';
import { SunFieldLight, type SunField } from './voxel-sun-field';

const TSL: N = TSLTyped;
const { Fn, If, float, renderGroup, uniform, varying, vec3 } = TSL;

/** Three's Lambert factor: the share of the irradiance a matte surface sends toward the eye (a radiance a steradian). */
export const FOG_LAMBERT = 1 / Math.PI;

/**
 * The ambient at a fog point (a channel on the CPU, a colour node on the GPU): the flat term `flat` at the stand-in's
 * `share` under a roof for what the volume leaves, the volume's light `volume` by its `weight` (0 where none is read).
 */
export function fogAmbient<F, B>(o: ScalarOps<F, B>, flat: F, share: F, volume: F, weight: F): F {
  return o.add(o.mul(o.mul(flat, share), o.sub(o.n(1), weight)), o.mul(volume, weight));
}

/** The light at a fog point: the sun's colour `sun` by its `shade` (0 … 1) plus the `ambient`, through the Lambert factor. */
export function fogLight<F, B>(o: ScalarOps<F, B>, sun: F, shade: F, ambient: F): F {
  return o.mul(o.add(o.mul(sun, shade), ambient), o.n(FOG_LAMBERT));
}

/** A gas's colour `colour` in `light`: its `lit` share (0 … 1) lit, the rest flat, plus `glow` × its colour. */
export function gasLitColour<F, B>(o: ScalarOps<F, B>, colour: F, light: F, lit: F, glow: F): F {
  return o.mul(colour, o.add(o.add(o.mul(lit, light), o.sub(o.n(1), lit)), glow));
}

/** What one fog point reads, as numbers (linear RGB; the CPU reference of a fog program's term). */
export interface FogPointLight {
  readonly sun: readonly number[];
  readonly shade: number;
  readonly flat: readonly number[];
  /** 1 under a roof (the sun field's cover), else 0. */
  readonly covered: number;
  readonly indoorShare: number;
  /** The volume's read there (null: none read, as at low). */
  readonly volume: { readonly light: readonly number[]; readonly weight: number } | null;
}

/** The light at a fog point from what it reads (the CPU reference of {@link fogLightAt}). */
export function fogLightOf(p: FogPointLight, o: ScalarOps<number, boolean>): [number, number, number] {
  const share = volumeStandInShare(o, p.covered, p.indoorShare);
  return [0, 1, 2].map((c) => fogLight(o, p.sun[c]!, p.shade, fogAmbient(o, p.flat[c]!, share, p.volume?.light[c] ?? 0, p.volume?.weight ?? 0))) as [number, number, number];
}

/** A gas's drawn colour in `light` (the CPU reference of the gas programs' colour, before the blend). */
export function gasLitColourOf(colour: readonly number[], light: readonly number[], lit: number, glow: number, o: ScalarOps<number, boolean>): [number, number, number] {
  return [0, 1, 2].map((c) => gasLitColour(o, colour[c]!, light[c]!, lit, glow)) as [number, number, number];
}

/** The lights a fog program reads, found among a build's lights. */
export interface FogLightSources {
  /** The key light: the first visible shadow-casting directional light, else the first visible directional one. */
  readonly key: THREE.DirectionalLight | null;
  readonly ambient: readonly THREE.AmbientLight[];
  readonly hemisphere: readonly THREE.HemisphereLight[];
  readonly field: SunField | null;
  readonly volume: VoxelVolumeLight | null;
  readonly indoor: VoxelIndoorLight | null;
}

/** The fog's lights among `lights` (a build's, or a scene's). */
export function fogLightSources(lights: readonly THREE.Object3D[]): FogLightSources {
  let key: THREE.DirectionalLight | null = null;
  const ambient: THREE.AmbientLight[] = [];
  const hemisphere: THREE.HemisphereLight[] = [];
  let field: SunField | null = null;
  let volume: VoxelVolumeLight | null = null;
  let indoor: VoxelIndoorLight | null = null;
  for (const o of lights) {
    const l = o as THREE.Light & { isDirectionalLight?: boolean; isAmbientLight?: boolean; isHemisphereLight?: boolean };
    if (l.isDirectionalLight === true) {
      if (key === null || (!key.castShadow && l.castShadow)) key = l as THREE.DirectionalLight;
    } else if (l.isAmbientLight === true) ambient.push(l as THREE.AmbientLight);
    else if (l.isHemisphereLight === true) hemisphere.push(l as THREE.HemisphereLight);
    else if (o instanceof SunFieldLight) field = o.field;
    else if (o instanceof VoxelVolumeLight) volume = o;
    else if (o instanceof VoxelIndoorLight) indoor = o;
  }
  return { key, ambient, hemisphere, field, volume, indoor };
}

/** What a fog program built from `s` binds (a program is built again when it changes): the field, the volume, the stand-in. */
export function fogLightKey(s: FogLightSources): string {
  return `${s.field !== null ? 'f' : '-'}${s.volume !== null && s.volume.read ? 'v' : '-'}${s.indoor !== null ? 'i' : '-'}`;
}

/** The key light's colour × intensity now (black while it is hidden: scene-lights.ts turns a scene's light off so). */
export function fogSunColour(s: FogLightSources, out: THREE.Color): THREE.Color {
  const k = s.key;
  return k === null || !k.visible ? out.setRGB(0, 0, 0) : out.copy(k.color).multiplyScalar(k.intensity);
}

/** The flat ambient's irradiance now: each visible ambient light's colour × intensity, each hemisphere light's mean of sky and ground. */
export function fogFlatAmbient(s: FogLightSources, out: THREE.Color): THREE.Color {
  out.setRGB(0, 0, 0);
  for (const a of s.ambient) {
    if (!a.visible) continue;
    out.r += a.color.r * a.intensity;
    out.g += a.color.g * a.intensity;
    out.b += a.color.b * a.intensity;
  }
  for (const h of s.hemisphere) {
    if (!h.visible) continue;
    const k = h.intensity / 2;
    out.r += (h.color.r + h.groundColor.r) * k;
    out.g += (h.color.g + h.groundColor.g) * k;
    out.b += (h.color.b + h.groundColor.b) * k;
  }
  return out;
}

/** Whether a build may read the sun field and the volume (their buffers and textures are WebGPU's). */
const onWebGpu = (builder: N): boolean => builder?.renderer?.backend?.isWebGPUBackend === true;

/**
 * The light at world point `p` (a vec3 node) from `s`, the eye at `eye` (TSL; {@link fogLightOf} is its reference),
 * read at each pixel. `vertexAt`: the ambient (the cover's share and the volume, which vary slowly) read at each
 * vertex at that point instead and carried to the pixels, the sun's shade still at each pixel: a hull's quads are
 * metres across, and a shade line read at their corners would draw a shadow's edge as a gradient along their
 * diagonals.
 */
export function fogLightAt(s: FogLightSources, p: N, eye: N, webgpu: boolean, vertexAt: N | null = null): N {
  const o = TSL_SCALAR_OPS;
  const sunC = new THREE.Color();
  const flatC = new THREE.Color();
  const sun = uniform(sunC).setGroup(renderGroup).onRenderUpdate(() => fogSunColour(s, sunC));
  const flat = uniform(flatC).setGroup(renderGroup).onRenderUpdate(() => fogFlatAmbient(s, flatC));
  const field = webgpu ? s.field : null;
  const up = vec3(0, 1, 0);
  const ambientAt = (q: N): N =>
    Fn(() => {
      const at = vec3(q).toVar();
      let share: N = float(1);
      if (field !== null) share = volumeStandInShare(o, field.covered(at, up, eye, VOLUME_STAND_IN_REACH_M), s.volume?.indoorShare ?? s.indoor?.indoorShare ?? float(1));
      const read = webgpu && s.volume !== null ? volumeOpenAirRead(s.volume, at, eye) : null;
      return fogAmbient(o, flat, share, read?.light ?? vec3(0), read?.weight ?? float(0));
    })();
  const ambient = vertexAt === null ? ambientAt(p) : varying(ambientAt(vertexAt), 'tlFogAmbient');
  return Fn(() => {
    const shade = float(1).toVar();
    // As the key light's shadow reads it: nothing while the march is off (the tier's steps 0).
    if (field !== null)
      If(field.steps.greaterThan(0.5), () => {
        shade.assign(field.lit(vec3(p), up).all);
      });
    return fogLight(o, sun, shade, ambient);
  })();
}

/** A fog light node: its sources are the build's lights (a program in the scene) or a given list (a post pass's scene). */
class FogLightNode extends (THREE.Node as unknown as new (type?: string | null) => { [k: string]: unknown }) {
  static get type(): string {
    return 'FogLightNode';
  }

  constructor(
    readonly p: N,
    readonly eye: N,
    readonly lights: (() => readonly THREE.Object3D[]) | null,
    readonly vertexAt: N | null,
  ) {
    super('vec3');
  }

  getNodeType(): string {
    return 'vec3';
  }

  setup(builder: N): N {
    const lights = this.lights?.() ?? ((builder.lightsNode?.getLights?.() ?? []) as THREE.Light[]);
    return fogLightAt(fogLightSources(lights), this.p, this.eye, onWebGpu(builder), this.vertexAt);
  }
}

/**
 * The light at world point `p` with the eye at `eye`, its sources the build's lights, or `lights` where the program
 * draws no scene (a post pass: the scene's lights handed in; its program is built again only when the post stack is).
 * `vertexAt`: the ambient read at each vertex there ({@link fogLightAt}).
 */
export function fogLightNode(p: N, eye: N, lights: (() => readonly THREE.Object3D[]) | null = null, vertexAt: N | null = null): N {
  return TSL.nodeObject(new FogLightNode(TSL.nodeObject(p), TSL.nodeObject(eye), lights, vertexAt === null ? null : TSL.nodeObject(vertexAt)));
}
