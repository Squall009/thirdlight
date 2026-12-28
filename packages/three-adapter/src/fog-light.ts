/**
 * The light fog is drawn with: one term for every fog program (the gas's march, fog-march.ts, the far fog,
 * voxel-far-gas.ts, and the fog volumes' post pass), written once over `ScalarOps` so the shader and the CPU reference run the same steps.
 *
 * - **The light at a fog point** ({@link fogLight}): the key light's colour by the sun field's shade there (the shade
 *   lines every caster leaves, as a point off the ground straight up reads them: the light reaches the fog's air, not
 *   a face), plus the ambient. The ambient is the light volume's where the page keeps one (medium and high) and the
 *   flat ambient and hemisphere light where it holds none, taken at the tier's indoor share under a roof by the same
 *   cover and share the surfaces' stand-in reads (`volumeStandInShare`), so fog in a room is as dim as the room. Low
 *   keeps no volume (direct light and shadows only): its fog reads the flat term alone and binds no volume texture.
 *   And the local lights (point, spot and area lights) where a program reads them ({@link FogLightTerms.lampsAt},
 *   fog-lamps.ts): their irradiance through the clustered lists and shadow atlas lit surfaces read; the march at its
 *   row's lamp stride, the far fog and the fog volumes once a pixel at the point they read the sun at.
 *   Both terms are irradiance as three's lights give it, taken through the Lambert factor (1/π) a matte surface's
 *   diffuse takes, so lit fog is as bright as a matte surface of its colour facing that light: noon's fog is no
 *   brighter than the ground beside it, and night's is as dark as the night.
 * - **A gas's colour by it** ({@link gasLitColour}): the material's `lit` share of its colour drawn by that light, the
 *   rest flat in its colour (`lit` 0 is the look before fog took light), and its `glow` × its colour added; the draw's
 *   blend takes the whole by the fog's opacity, so glow shows as much as the fog hides what is behind it and lights
 *   nothing else.
 *
 * What a program finds to read ({@link fogLightSources}): the scene's lights as three hands them to a build (the key
 * light, the ambient and hemisphere lights, the sun field's light, the light volume's or its stand-in's, the clustered local lights), so a
 * program is built again when the page's lights change, as a lit draw is. A post pass's program is built again only
 * where it binds something else ({@link fogLightKey}): it looks for the sun, the ambient and the sky light in every
 * render. WebGPU only for the field and the volume (WebGL 2 is not kept): elsewhere the sun is unshaded and the ambient flat.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import type { ScalarOps } from '@thirdlight/shared';

import type { ClusterNodes } from './cluster-gpu';
import { isClusteredLights, type ClusteredLights } from './cluster-lights';
import type { N } from './effects-tsl';
import { TSL_SCALAR_OPS } from './field-ops';
import { fogClusterNodes, fogLampsNode } from './fog-lamps';
import { VoxelIndoorLight } from './voxel-indoor-light';
import { VOLUME_STAND_IN_REACH_M, volumeStandInShare } from './voxel-light-volume-layout';
import { volumeOpenAirRead, VoxelVolumeLight } from './voxel-light-volume-read';
import { SunFieldLight, type SunField } from './voxel-sun-field';

const TSL: N = TSLTyped;
const { Fn, If, float, renderGroup, uniform, vec3 } = TSL;

/** Three's Lambert factor: the share of the irradiance a matte surface sends toward the eye (a radiance a steradian). */
export const FOG_LAMBERT = 1 / Math.PI;

/**
 * The ambient at a fog point (a channel on the CPU, a colour node on the GPU): the flat term `flat` at the stand-in's
 * `share` under a roof for what the volume leaves, the volume's light `volume` by its `weight` (0 where none is read).
 */
export function fogAmbient<F, B>(o: ScalarOps<F, B>, flat: F, share: F, volume: F, weight: F): F {
  return o.add(o.mul(o.mul(flat, share), o.sub(o.n(1), weight)), o.mul(volume, weight));
}

/** The light at a fog point: the sun's colour `sun` by its `shade` (0 … 1) plus the `ambient` and the local lights' `lamps`, through the Lambert factor. */
export function fogLight<F, B>(o: ScalarOps<F, B>, sun: F, shade: F, ambient: F, lamps?: F): F {
  const sunAndSky = o.add(o.mul(sun, shade), ambient);
  return o.mul(lamps === undefined ? sunAndSky : o.add(sunAndSky, lamps), o.n(FOG_LAMBERT));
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
  /** The local lights' irradiance there (fog-lamps.ts `fogLampsOf`; absent: none). */
  readonly lamps?: readonly number[];
}

/** The light at a fog point from what it reads (the CPU reference of {@link fogLightAt}). */
export function fogLightOf(p: FogPointLight, o: ScalarOps<number, boolean>): [number, number, number] {
  const share = volumeStandInShare(o, p.covered, p.indoorShare);
  return [0, 1, 2].map((c) => fogLight(o, p.sun[c]!, p.shade, fogAmbient(o, p.flat[c]!, share, p.volume?.light[c] ?? 0, p.volume?.weight ?? 0), p.lamps?.[c] ?? 0)) as [number, number, number];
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
  /** The clustered local lights (point, spot and area lights), read through the lists lit surfaces read. */
  readonly clusters: ClusteredLights | null;
}

/** The fog's lights among `lights` (a build's, or a scene's). */
export function fogLightSources(lights: readonly THREE.Object3D[]): FogLightSources {
  let key: THREE.DirectionalLight | null = null;
  const ambient: THREE.AmbientLight[] = [];
  const hemisphere: THREE.HemisphereLight[] = [];
  let field: SunField | null = null;
  let volume: VoxelVolumeLight | null = null;
  let indoor: VoxelIndoorLight | null = null;
  let clusters: ClusteredLights | null = null;
  for (const o of lights) {
    const l = o as THREE.Light & { isDirectionalLight?: boolean; isAmbientLight?: boolean; isHemisphereLight?: boolean };
    if (l.isDirectionalLight === true) {
      if (key === null || (!key.castShadow && l.castShadow)) key = l as THREE.DirectionalLight;
    } else if (l.isAmbientLight === true) ambient.push(l as THREE.AmbientLight);
    else if (l.isHemisphereLight === true) hemisphere.push(l as THREE.HemisphereLight);
    else if (o instanceof SunFieldLight) field = o.field;
    else if (o instanceof VoxelVolumeLight) volume = o;
    else if (o instanceof VoxelIndoorLight) indoor = o;
    else if (isClusteredLights(o)) clusters = o;
  }
  return { key, ambient, hemisphere, field, volume, indoor, clusters };
}

/** The end of a {@link fogLightKey} with local lights. */
const LAMPS_KEY = '/c';

/**
 * What a post pass's fog program built from `s` binds: the field, the volume, the stand-in, and the local lights'
 * lists where there are any (with all that lamps may be: fog-lamps.ts).
 */
export function fogLightKey(s: FogLightSources): string {
  return `${s.field !== null ? 'f' : '-'}${s.volume !== null && s.volume.read ? 'v' : '-'}${s.indoor !== null ? 'i' : '-'}${s.clusters === null ? '' : LAMPS_KEY}`;
}

/** Whether a program built for the lights `built` draws those of `now` as well (keys: {@link fogLightKey}): the lists of lamps that left are empty. */
export function fogLightHolds(built: string, now: string): boolean {
  return built === now || built === now + LAMPS_KEY;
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

const targetScratch = new THREE.Vector3();

/** The unit direction from the key light's target toward the light now (straight up without a key light). */
export function fogToSun(s: FogLightSources, out: THREE.Vector3): THREE.Vector3 {
  const k = s.key;
  if (k === null) return out.set(0, 1, 0);
  k.getWorldPosition(out);
  out.sub(k.target.getWorldPosition(targetScratch));
  return out.lengthSq() > 0 ? out.normalize() : out.set(0, 1, 0);
}

/** Whether a build may read the sun field and the volume (their buffers and textures are WebGPU's). */
const onWebGpu = (builder: N): boolean => builder?.renderer?.backend?.isWebGPUBackend === true;

/** The fog term's parts a program builds from (one set of uniforms): the key light's colour, the ambient and the sun's shade at a point, and the light they make. */
export interface FogLightTerms {
  /** The key light's colour × intensity (a colour uniform). */
  readonly sun: N;
  /** The unit direction toward the key light (straight up without one): what a draw that shades its own fog toward the sun reads. */
  readonly toSun: N;
  /** The ambient at world point `q` (the cover's share and the volume, or the flat term). */
  ambientAt(q: N): N;
  /** The sun field's shade (0 … 1) at world point `p`; 1 without a field or while its march is off. */
  shadeAt(p: N): N;
  /** The light from a shade and an ambient ({@link fogLight} on nodes), and the local lights' irradiance where given. */
  light(shade: N, ambient: N, lamps?: N): N;
  /** Whether the local lights are read ({@link lampsAt} gives none otherwise). */
  readonly lamps: boolean;
  /** The local lights' irradiance (vec3) at world point `p` (fog-lamps.ts): the clusters' lists and shadow atlas, bound only by a program that calls it. */
  lampsAt(p: N): N;
}

/**
 * The fog term's parts from `s` with the eye at `eye` (TSL; {@link fogLightOf} is the reference of the whole), in a
 * program `builder` builds (null: none built yet, no local lights read). `lights`: where the sun, the ambient and the
 * sky light are looked for in each render, in a post pass's program (null: they are `s`'s for the program's life).
 */
export function fogLightTerms(s: FogLightSources, eye: N, webgpu: boolean, builder: N | null = null, lights: (() => readonly THREE.Object3D[]) | null = null): FogLightTerms {
  const o = TSL_SCALAR_OPS;
  const sunC = new THREE.Color();
  const flatC = new THREE.Color();
  let seen = s;
  let seenIn = -1;
  const now = (frame: { readonly renderId: number }): FogLightSources => {
    if (lights !== null && frame.renderId !== seenIn) {
      seenIn = frame.renderId;
      seen = fogLightSources(lights());
    }
    return seen;
  };
  const sun = uniform(sunC).setGroup(renderGroup).onRenderUpdate((frame: { renderId: number }) => fogSunColour(now(frame), sunC));
  const toSunV = new THREE.Vector3(0, 1, 0);
  const toSun = uniform(toSunV).setGroup(renderGroup).onRenderUpdate((frame: { renderId: number }) => fogToSun(now(frame), toSunV));
  const flat = uniform(flatC).setGroup(renderGroup).onRenderUpdate((frame: { renderId: number }) => fogFlatAmbient(now(frame), flatC));
  const field = webgpu ? s.field : null;
  const up = vec3(0, 1, 0);
  const clusters = builder !== null ? s.clusters : null;
  let lampNodes: ClusterNodes | null = null;
  return {
    sun,
    toSun,
    ambientAt: (q) =>
      Fn(() => {
        const at = vec3(q).toVar();
        let share: N = float(1);
        if (field !== null) share = volumeStandInShare(o, field.covered(at, up, eye, VOLUME_STAND_IN_REACH_M), s.volume?.indoorShare ?? s.indoor?.indoorShare ?? float(1));
        const read = webgpu && s.volume !== null ? volumeOpenAirRead(s.volume, at, eye, builder?.renderer ?? null) : null;
        return fogAmbient(o, flat, share, read?.light ?? vec3(0), read?.weight ?? float(0));
      })(),
    shadeAt: (p) =>
      Fn(() => {
        const shade = float(1).toVar();
        // As the key light's shadow reads it: nothing while the march is off (the tier's steps 0).
        if (field !== null)
          If(field.steps.greaterThan(0.5), () => {
            shade.assign(field.lit(vec3(p), up).all);
          });
        return shade;
      })(),
    light: (shade, ambient, lamps) => fogLight(o, sun, shade, ambient, lamps),
    lamps: clusters !== null,
    lampsAt: (p) => {
      if (clusters === null) return vec3(0);
      const t = (lampNodes ??= fogClusterNodes(clusters));
      // Built where it is read (a call's own stack), as the sun's and the ambient's reads are: its loop's statements
      // would otherwise land wherever the program stood when this node was set up (a post pass's term is set up
      // apart from the code that gathers its point).
      return Fn(() => fogLampsNode(builder, clusters, t, vec3(p), lights !== null))();
    },
  };
}

/** The light at world point `p` (a vec3 node) from `s`, the eye at `eye`, all of it read at each pixel. */
export function fogLightAt(s: FogLightSources, p: N, eye: N, webgpu: boolean): N {
  const t = fogLightTerms(s, eye, webgpu);
  return t.light(t.shadeAt(p), t.ambientAt(p));
}

/**
 * A node built from the fog term's parts: its sources the build's lights (a program in the scene) or a given list (a
 * post pass's scene, its program built again only when the post stack is), so whatever `build` makes of them binds
 * what those lights bind.
 */
class FogLitNode extends (THREE.Node as unknown as new (type?: string | null) => { [k: string]: unknown }) {
  static get type(): string {
    return 'FogLitNode';
  }

  constructor(
    readonly eye: N,
    readonly lights: (() => readonly THREE.Object3D[]) | null,
    readonly make: (terms: FogLightTerms, webgpu: boolean) => N,
    readonly outType: string,
  ) {
    super(outType);
  }

  getNodeType(): string {
    return this.outType;
  }

  setup(builder: N): N {
    const lights = this.lights?.() ?? ((builder.lightsNode?.getLights?.() ?? []) as THREE.Light[]);
    const webgpu = onWebGpu(builder);
    return this.make(fogLightTerms(fogLightSources(lights), this.eye, webgpu, builder, this.lights), webgpu);
  }
}

/** A node of type `type` built by `build` from the fog term's parts (the eye at `eye`; `lights` as {@link fogLightNode}'s). */
export function fogLitNode(eye: N, lights: (() => readonly THREE.Object3D[]) | null, type: string, build: (terms: FogLightTerms, webgpu: boolean) => N): N {
  return TSL.nodeObject(new FogLitNode(TSL.nodeObject(eye), lights, build, type));
}

/**
 * The light at world point `p` with the eye at `eye` (the sun, the ambient and the local lights), its sources the
 * build's lights, or `lights` where the program draws no scene (a post pass: the scene's lights handed in; its program
 * is built again only when the post stack is).
 */
export function fogLightNode(p: N, eye: N, lights: (() => readonly THREE.Object3D[]) | null = null): N {
  const at = TSL.nodeObject(p);
  return fogLitNode(eye, lights, 'vec3', (t) => t.light(t.shadeAt(at), t.ambientAt(at), t.lamps ? t.lampsAt(at) : undefined));
}
