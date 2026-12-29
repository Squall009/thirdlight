/**
 * What a bake of the far field's light is told of the look shown now (`@thirdlight/voxel` far-light-trace.ts
 * `FarLightLook`), gathered where it is drawn so the bake lights as the picture does: the sun (the key light), the sky
 * and the ambient and hemisphere lights as one probe, the lamps whose bounce is saved (their mode is baked or mixed), and each material's far colour and glow. And the
 * page's worlds' baked light followed a frame ({@link WorldsFarLight}).
 */
import * as THREE from 'three';
import type { VoxelBakedLightMode } from '@thirdlight/project-model';
import { FAR_GLOW_MATERIALS, LIGHT_LAMP_WORDS, type FarGlowPalette, type FarLightLook, type FarPalette } from '@thirdlight/voxel';

import type { ClusterLights } from './cluster-build';
import { isProbeHeld } from './probe-lighting';
import { isSkyLightDue, SkyProbe } from './surface-probe-sky';
import { SH_E0, SH_E1 } from './surface-probes';
import { shownLookOf, type FarBakedLight } from './voxel-far-baked-light';
import type { VoxelGridRenderer } from './voxel-grid-store';
import { keyLight } from './voxel-light-volume';
import { volumeLampSet } from './voxel-light-volume-lamps';

/** Six decimals: a look is sent as text. */
const short = (v: number): number => Math.round(v * 1e6) / 1e6;
const EVERYWHERE = [[[-Infinity, -Infinity, -Infinity], [Infinity, Infinity, Infinity]]] as const;

/** How long the sky's probe stays as it is before it counts as the look's (ms: a preset's sky is made over some frames), and what is waited for at the least before it is given up: so long, and so many frames (one can take seconds while programs are built). */
const SKY_STILL_MS = 700;
const SKY_WAIT_MS = 60_000;
const SKY_WAIT_FRAMES = 120;

/** The scene's sky as a probe sees it, once it lights the scene and stops changing (`frame`: draws one); null: its light did not come in time. */
export async function settledSky(probe: SkyProbe, renderer: unknown, scene: THREE.Scene, frame: () => Promise<void>, now = (): number => performance.now()): Promise<Float32Array | null> {
  const t0 = now();
  let version = -1;
  let since = t0;
  for (let n = 1; ; n += 1) {
    await frame();
    const t = now();
    const due = isSkyLightDue(scene);
    probe.update(renderer, scene, t);
    if (due || probe.version !== version || probe.behind) {
      version = probe.version;
      since = t;
    }
    if (version > 0 && t - since > SKY_STILL_MS) return probe.coefficients.slice();
    if (t - t0 > SKY_WAIT_MS && n >= SKY_WAIT_FRAMES) return due ? null : probe.coefficients.slice();
  }
}

/**
 * The look: `sky` is the scene's sky probe (`SkyProbe.coefficients`: the environment and the lights a probe holds; the
 * ambient and hemisphere lights it leaves out are added here, since the bake stands for all of them), `ids` the
 * materials to tell, with their colour in `palette` and their glow.
 */
export function farLightLook(scene: THREE.Scene, sky: ArrayLike<number>, lamps: ClusterLights | null, ids: Iterable<number>, palette: FarPalette, glow: FarGlowPalette): FarLightLook {
  const sh = Array.from({ length: 12 }, (_, i) => sky[i]!);
  for (const o of scene.children) {
    const l = o as THREE.HemisphereLight & { isAmbientLight?: boolean };
    if (!l.visible || isProbeHeld(l) || (l.isAmbientLight !== true && l.isHemisphereLight !== true)) continue;
    const up = l.color.clone().multiplyScalar(l.intensity);
    const down = l.isHemisphereLight === true ? l.groundColor.clone().multiplyScalar(l.intensity) : up;
    [up.r, up.g, up.b].forEach((v, k) => {
      const w = [down.r, down.g, down.b][k]!;
      sh[k]! += (v + w) / 2 / SH_E0;
      sh[3 + k]! += (v - w) / 2 / SH_E1;
    });
  }
  const key = shiningSun(scene);
  const sun = key === null ? null : { dir: key.getWorldPosition(new THREE.Vector3()).sub(key.target.getWorldPosition(new THREE.Vector3())).normalize().toArray().map(short), colour: [key.color.r, key.color.g, key.color.b].map((c) => short(c * key.intensity)) };
  const set = volumeLampSet(lamps, EVERYWHERE, true);
  const materials: Record<string, number[]> = {};
  for (const id of ids) {
    if (id < 1 || id >= FAR_GLOW_MATERIALS) continue;
    materials[id] = [0, 1, 2].map((c) => short(palette[id * 4 + c]! / 255)).concat([0, 1, 2].map((c) => short(glow[id * 3 + c]!)));
  }
  return { sun: sun as FarLightLook['sun'], sky: sh.map(short), lamps: Array.from(set.data.subarray(0, set.count * LIGHT_LAMP_WORDS), short), materials };
}

/** The page flag for comparisons: `?farLight=off` draws the far field as without a bake. */
export const FAR_LIGHT_URL_PARAM = 'farLight';

/** The sun that shines now: the key light, else (it is switched off: a scene's day and night suns) another directional light that is on. */
function shiningSun(scene: THREE.Scene): THREE.DirectionalLight | null {
  const on = (l: THREE.DirectionalLight | null): boolean => l !== null && l.visible && l.intensity > 0;
  const key = keyLight(scene);
  return on(key) ? key : ((scene.children as THREE.DirectionalLight[]).find((l) => l.isDirectionalLight === true && on(l)) ?? null);
}

export interface WorldsFarLightHost {
  scene(): THREE.Scene | null;
  renderer(): VoxelGridRenderer | null;
  lamps(): ClusterLights | null;
  /** Whether any far light is drawn (a page with nowhere to read it from has none to follow). */
  readonly on: boolean;
  /** The worlds drawn here with a far field of their own, by name. */
  worlds(): Iterable<readonly [string, FarBakedLight]>;
  /** The voxel materials' ids. */
  ids(): Iterable<number>;
  /** How much of it the quality level draws (absent: all of it). */
  mode?(): VoxelBakedLightMode | undefined;
  /** A view drawing on demand draws a frame. */
  again(): void;
}

/** The far fields' baked light of a page's worlds: followed a frame, and what a bake of it is told. */
export class WorldsFarLight {
  private sky: SkyProbe | null = null;
  private readonly to = new THREE.Vector3();
  private readonly at = new THREE.Vector3();

  constructor(private readonly host: WorldsFarLightHost) {}

  /** Once a frame: each world's baked light for the look and the sun the scene has now. */
  frame(r: VoxelGridRenderer | null): void {
    const scene = this.host.scene();
    if (scene === null || r === null || !this.host.on) return;
    const shown = shiningSun(scene);
    const maps = (r as unknown as { shadowMap?: { enabled?: boolean } }).shadowMap?.enabled === true;
    const sun = shown === null ? null : { dir: this.to.setFromMatrixPosition(shown.matrixWorld).sub(this.at.setFromMatrixPosition(shown.target.matrixWorld)).normalize().toArray(), colour: [shown.color.r * shown.intensity, shown.color.g * shown.intensity, shown.color.b * shown.intensity], casts: maps && shown.castShadow };
    let more = false;
    for (const [, light] of this.host.worlds()) more = light.frame(shownLookOf(scene), sun, undefined, this.host.mode?.()) || more;
    if (more) this.host.again();
  }

  /** The look a world is shown with now, for a bake of its far light, once the sky has settled (`frame` draws one); why not, in words. */
  async look(world: string, frame: () => Promise<void>): Promise<FarLightLook | string> {
    const scene = this.host.scene();
    const r = this.host.renderer();
    const light = new Map(this.host.worlds()).get(world);
    if (scene === null || r === null || light === undefined) return `voxel world ${world} is not drawn here`;
    this.sky ??= new SkyProbe();
    const sky = await settledSky(this.sky, r, scene, frame);
    if (sky === null) return `the light of the scene's sky did not come: is its picture still loading?`;
    const colours = await light.colours();
    if (colours === null) return `voxel world ${world}'s far colours could not be drawn`;
    return farLightLook(scene, sky, this.host.lamps(), this.host.ids(), colours.palette, colours.glow);
  }

  /** A world's light was baked or taken away: its bakes are read again. */
  baked(world: string): void {
    void new Map(this.host.worlds()).get(world)?.again().then(() => this.host.again());
  }

  dispose(): void {
    this.sky?.dispose();
    this.sky = null;
  }
}
