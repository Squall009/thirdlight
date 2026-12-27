/**
 * The scene's one sun, one ambient light and one sky light, shining as the loaded scenes' lights say.
 *
 * Three builds every lit program for the light objects of the scene, by their ids. A scene with a sun and an ambient
 * light of its own used to have every program on the screen built again at its border, and its sun's shadow map drawn
 * whole in the same frame. Here the directional, ambient and hemisphere lights of the loaded scenes (`scene-lights.ts`
 * picks the ones that are on) are never in the scene: they are numbers. What is in it is one light of each kind that
 * takes the numbers of the one that is on, so a border, a hidden sun, a preset or an edit changes no program.
 *
 * What the programs must be able to do (a sun at all, its shadow, layers a light leaves out) follows every loaded
 * light of a kind, on or not (`light-abilities.ts`). When that changes, another light object takes the place of the
 * shown one, and the draws turn to it while the frames go on (`lighting-turns.ts`). The one that left is out of the
 * scene and shines on as the new one does, for the draws that still have it, until the last of them turned.
 *
 * The sun's light and its shadows change together, in one frame. All its light objects have the same shadow maps, and
 * those of a sun that jumped, or that was dark, are drawn beside the frames first ({@link CachedShadowNode.takes}).
 * Until they are there the sun stays as it was: the last one goes on shining, or it is dark still. A sun that gives no
 * light draws no map.
 *
 * Several pictures of the scene read the sun's maps where they are seen from: near each other of one square, else of
 * one each (`sun-squares.ts`). The light and its shade stand before the square of the picture that is drawn
 * ({@link ShownLights.enter}).
 */
import * as THREE from 'three';
import { shadow } from 'three/tsl';
import { DEFAULT_STATIC_SHADOW_TURN_DEG } from '@thirdlight/project-model';

import { CachedShadowNode, staticReachFromUrl, staticShiftFromUrl, type CachedShadowCounts, type ShadowMaps, type StaticShiftMode } from './cached-shadow';
import { snapToLightGrid } from './cached-shadow-schedule';
import { shadowSeesCutaways } from './cutaway-layer';
import { heldShadowed, type ShadowMapNode } from './held-shade';
import { LightAbilities, NO_TURNS, type TurnsLike } from './light-abilities';
import { LayeredAmbientLight, LayeredDirectionalLight, LayeredHemisphereLight, needsLayeredLight, setLightMasks, type LightMasks } from './light-layers';
import { withContactShadows } from './post-contact-shadows';
import { isProbeHeld, markProbeHeld } from './probe-lighting';
import { pageSearch } from './renderer-factory';
import type { SceneLightKind } from './scene-lights';
import { sceneShadowsOf, type StaticShadowRevision } from './shadow-casters';
import { SunSquares } from './sun-squares';
import type { ShadowCover } from './view-cull';
import { shadowViewFromUrl } from './shadow-view-footprint';
import { sunShadowed, type SunShadowed } from './voxel-sun-field';

/** What the lit programs can do with the sun, the ambient and the sky light. */
export const SHOWN_LIGHT_ABILITIES = ['sun', 'sunLayered', 'sunShadow', 'ambient', 'ambientLayered', 'hemisphere', 'hemisphereLayered'] as const;
export type ShownLightAbility = (typeof SHOWN_LIGHT_ABILITIES)[number];

/**
 * Those that cost a program next to nothing where no light uses them: kept while anything is on the screen. A sun, and
 * more so its shadow, is work at every pixel: a level under the ground gets programs without them after a while.
 */
const KEPT_ABILITIES: ReadonlySet<ShownLightAbility> = new Set<ShownLightAbility>(['sunLayered', 'ambient', 'ambientLayered', 'hemisphere', 'hemisphereLayered']);

/** Frames the sun stays as it was while its next shadow maps are drawn, at most: maps nothing on the screen reads are never done. */
export const SUN_WAIT_FRAMES = 12;

/** The sun of a loaded scene, as the shown one is to shine while it is on. */
export interface SunValues {
  /** Its colour, strength and masks now. */
  readonly light: LayeredDirectionalLight;
  /** The way its light travels. */
  readonly direction: readonly [number, number, number];
  readonly casts: boolean;
  /** Its shadow maps (one that casts none still stands before the square they would cover). */
  readonly maps: ShadowMaps;
}

/** The lights that are on, and what every loaded one needs of the programs. */
export interface LightsOn {
  readonly sun: SunValues | null;
  readonly ambient: LayeredAmbientLight | null;
  readonly hemisphere: LayeredHemisphereLight | null;
  readonly needs: Readonly<Record<ShownLightAbility, boolean>>;
  /** The maps of a loaded sun that casts (null: none does). */
  readonly castMaps: ShadowMaps | null;
}

/** What `lights` (every realized one, on or not) need of the lit programs; `casts`: whether one of their suns has a shadow. */
export function shownLightNeeds(lights: Iterable<{ readonly kind: SceneLightKind; readonly light: THREE.Light }>, casts: boolean): Record<ShownLightAbility, boolean> {
  const n = { sun: false, sunLayered: false, sunShadow: casts, ambient: false, ambientLayered: false, hemisphere: false, hemisphereLayered: false };
  for (const { kind, light } of lights) {
    if (kind === 'point' || kind === 'spot') continue;
    const of = kind === 'directional' ? 'sun' : kind;
    n[of] = true;
    if (needsLayeredLight(light as THREE.Light & LightMasks)) n[`${of}Layered`] = true;
  }
  return n;
}

export interface ShownLightsDeps {
  readonly scene: THREE.Scene;
  readonly turns?: TurnsLike;
  /** The static casters' revision: the sun's shadow is a cached static map with a dynamic one on top. Null: one map of every caster, drawn every frame. */
  readonly staticShadows: StaticShadowRevision | null;
  readonly staticShift?: StaticShiftMode;
}

/** A light object of the scene and its shape: what its programs can do. */
interface ShownLight<L extends THREE.Light = THREE.Light> {
  readonly light: L;
  readonly shape: string;
}

/** The sun's: its shade over the maps (null: its programs have none). */
interface ShownSun extends ShownLight<THREE.DirectionalLight> {
  readonly shade: SunShadowed | null;
}

/** One kind's light object in the scene, and those that left it with draws that still have them. */
class Seat<S extends ShownLight> {
  now: S | null = null;
  /** Each with a mark of the time it left: one that came back meanwhile is not let go for it. */
  private readonly left = new Map<S, object>();

  constructor(
    private readonly scene: THREE.Scene,
    private readonly turns: TurnsLike,
    private readonly gone: (s: S) => void,
  ) {}

  /** The one of `shape` sits here from now on (null: none): one that left and is still there, or a new one. */
  take(shape: string | null, make: (shape: string) => S): void {
    const was = this.now;
    if ((was?.shape ?? null) === shape) return;
    this.now = shape === null ? null : ([...this.left.keys()].find((s) => s.shape === shape) ?? make(shape));
    if (this.now !== null) {
      this.left.delete(this.now);
      this.scene.add(this.now.light);
    }
    if (was === null) return;
    was.light.removeFromParent();
    const time = {};
    this.left.set(was, time);
    this.turns.retire(() => {
      if (this.left.get(was) !== time) return;
      this.left.delete(was);
      this.gone(was);
    });
  }

  /** Each one something may be drawn with. */
  each(f: (s: S) => void): void {
    if (this.now !== null) f(this.now);
    for (const s of this.left.keys()) f(s);
  }

  dispose(): void {
    const all: S[] = [];
    this.each((s) => void all.push(s));
    this.now?.light.removeFromParent();
    this.now = null;
    this.left.clear();
    for (const s of all) this.gone(s);
  }
}

/** The ambient light's seat, or the sky light's. */
interface FlatSeat {
  readonly now: ShownLight<THREE.AmbientLight | THREE.HemisphereLight> | null;
  each(f: (s: ShownLight<THREE.AmbientLight | THREE.HemisphereLight>) => void): void;
}

/** Whether `light` gives any. */
const gives = (l: THREE.Light): boolean => l.intensity > 0 && l.color.r + l.color.g + l.color.b > 0;
const shapeOf = (layered: boolean, casts = false): string => `${layered ? 'layered' : 'plain'}${casts ? ' casting' : ''}`;

const toward = new THREE.Vector3();

export class ShownLights {
  readonly abilities: LightAbilities<ShownLightAbility>;
  /** Where the sun's shadow maps take casters from since the last {@link follow} (null: it shades nothing). */
  cover: ShadowCover | null = null;
  private readonly turns: TurnsLike;
  private readonly sun: Seat<ShownSun>;
  private readonly ambient: Seat<ShownLight<THREE.AmbientLight>>;
  private readonly hemisphere: Seat<ShownLight<THREE.HemisphereLight>>;
  /** The sun's maps, one pair for all its light objects (null: none casts, or no static map is kept). */
  private cached: CachedShadowNode | null = null;
  private turnDegrees = DEFAULT_STATIC_SHADOW_TURN_DEG;
  /** Which pictures read its maps of the same square, where each picture is seen from on the ground, and each square's centre in whole shadow texels. */
  private readonly squares = new SunSquares();
  private readonly points: THREE.Vector3[] = [];
  private readonly centres = this.squares.squares.map(() => new THREE.Vector3());
  /** The square the light objects stand before, the maps they were last placed for (null: nowhere yet) and along what. */
  private standing = 0;
  private standsFor: ShadowMaps | null = null;
  private readonly along = new THREE.Vector3();
  /** The sun as it is seen (intensity 0: dark), and whether it has its shade. */
  private readonly seen = { color: new THREE.Color(), intensity: 0, direction: new THREE.Vector3(0, -1, 0), masks: { lightMask: 0, shadowCasterMask: 0 }, maps: null as ShadowMaps | null, shades: false };
  /** Frames the sun has stayed as it was for the maps of the one that is on. */
  private waited = 0;
  /** The renderer cannot draw the shadow. */
  private unsupported = false;

  constructor(private readonly d: ShownLightsDeps) {
    this.turns = d.turns ?? NO_TURNS;
    this.abilities = new LightAbilities(SHOWN_LIGHT_ABILITIES, this.turns, KEPT_ABILITIES);
    this.sun = new Seat(d.scene, this.turns, (s) => this.sunGone(s));
    this.ambient = new Seat(d.scene, this.turns, (s) => s.light.dispose());
    this.hemisphere = new Seat(d.scene, this.turns, (s) => s.light.dispose());
  }

  /** Whether the sun in the scene has a shadow (its programs do; the one that is on may cast none). */
  get casts(): boolean {
    return this.sun.now?.light.castShadow === true;
  }

  /** The sun's static and dynamic shadow map draws (null: no cached maps). */
  get mapCounts(): CachedShadowCounts | null {
    return this.cached?.diagnostics() ?? null;
  }

  /**
   * The lights of the frame about to be drawn from `cameras` (each picture's, the first picture's first; before it is
   * culled and drawn): they shine as `on` says. Whether the lit programs are to be others. Asked again within the frame
   * once nothing is on the screen any more (`LightingTurns.cut`), everything is shown at once.
   */
  follow(cameras: readonly THREE.Camera[], on: LightsOn, now: number): boolean {
    const changed = this.abilities.follow(on.needs, now);
    if (changed) this.seat(on.castMaps);
    const { shown } = this.abilities;
    this.followSun(cameras, on.sun);
    this.followFlat(this.ambient, on.ambient, shown.ambient);
    this.followFlat(this.hemisphere, on.hemisphere, shown.hemisphere);
    return changed;
  }

  /** The number of the square whose shadow maps `camera`'s picture reads (0: the first picture's). */
  squareOf(camera: THREE.Camera): number {
    return this.squares.of(camera);
  }

  /** The picture `camera` sees is drawn next: the sun stands before its square. */
  enter(camera: THREE.Camera): void {
    const n = this.squares.of(camera);
    if (n === this.standing || this.standsFor === null) return;
    this.stand(n, this.standsFor);
    this.cached?.enter(n);
  }

  /** Before the frame's draws: the static casters' changes go to the sun's cached map (none: they are forgotten). */
  roll(): void {
    if (this.cached !== null) this.cached.roll();
    else this.d.staticShadows?.drain(null);
  }

  /** Build the programs `objects` take in the sun's shadow passes ({@link CachedShadowNode.warmCasters}). */
  warmCasters(renderer: unknown, scene: THREE.Scene, objects: readonly THREE.Object3D[], pipelines: Promise<void>[] | null): number {
    return this.casts && this.cached !== null ? this.cached.warmCasters(renderer, scene, objects, pipelines) : 0;
  }

  /** The renderer cannot draw the sun's shadow: none is asked of it from now on. */
  withoutShadows(): void {
    this.unsupported = true;
    this.sun.each((s) => void (s.light.castShadow = false));
  }

  /** The sun's maps are drawn again (another renderer). */
  invalidate(): void {
    this.cached?.invalidate();
  }

  /** The sun's turn (degrees) past which its static map is drawn again. */
  setTurnDegrees(degrees: number): void {
    this.turnDegrees = degrees;
    this.cached?.setTurnDegrees(degrees);
  }

  dispose(): void {
    this.sun.dispose();
    this.ambient.dispose();
    this.hemisphere.dispose();
  }

  /** The light objects whose programs can do what is asked of them now. */
  private seat(castMaps: ShadowMaps | null): void {
    const { asked } = this.abilities;
    this.sun.take(asked.sun ? shapeOf(asked.sunLayered, asked.sunShadow) : null, (shape) => this.makeSun(shape, asked.sunLayered, asked.sunShadow ? castMaps : null));
    this.ambient.take(asked.ambient ? shapeOf(asked.ambientLayered) : null, (shape) => ({ shape, light: new (asked.ambientLayered ? LayeredAmbientLight : THREE.AmbientLight)(0xffffff, 0) }));
    this.hemisphere.take(asked.hemisphere ? shapeOf(asked.hemisphereLayered) : null, (shape) => ({ shape, light: new (asked.hemisphereLayered ? LayeredHemisphereLight : THREE.HemisphereLight)(0xffffff, 0xffffff, 0) }));
  }

  private makeSun(shape: string, layered: boolean, maps: ShadowMaps | null): ShownSun {
    const light = new (layered ? LayeredDirectionalLight : THREE.DirectionalLight)(0xffffff, 0);
    if (maps === null) return { shape, light, shade: null };
    light.castShadow = !this.unsupported;
    // What a block layer cuts away from the view still casts.
    shadowSeesCutaways(light.shadow.camera);
    const { staticShadows, staticShift } = this.d;
    if (staticShadows !== null && this.cached === null) {
      // They outlast each of the sun's light objects: the light they are made for is their own.
      this.cached = new CachedShadowNode(new THREE.DirectionalLight(), staticShadows, { ...maps, turnDegrees: this.turnDegrees }, { reach: staticReachFromUrl(pageSearch()), shift: staticShift ?? staticShiftFromUrl(pageSearch()), view: shadowViewFromUrl(pageSearch()) });
    }
    // Past the map (and toward the sun past its casters) a voxel world's sun heights shade it, where a build has them.
    const read = this.cached ?? shadow(light, light.shadow);
    const shade = sunShadowed(withContactShadows(heldShadowed(read, () => this.cached?.map ?? (read as unknown as ShadowMapNode))));
    (light.shadow as { shadowNode?: unknown }).shadowNode = shade.node;
    return { shape, light, shade };
  }

  private sunGone(s: ShownSun): void {
    s.light.dispose();
    let read = false;
    this.sun.each((o) => void (read ||= o.shade !== null));
    if (read) return;
    this.cached?.dispose();
    this.cached = null;
  }

  private followSun(cameras: readonly THREE.Camera[], on: SunValues | null): void {
    const { seen, cached } = this;
    const { shown } = this.abilities;
    const lights = on !== null && shown.sun && gives(on.light);
    const shades = lights && on.casts && !this.unsupported;
    if (on !== null) towardOf(on.direction, toward);
    let ready = true;
    if (shades) {
      ready = shown.sunShadow && (cached === null || cached.takes(on.maps, toward, seen.intensity > 0 && seen.shades, this.waited >= SUN_WAIT_FRAMES || this.turns.over(Number.POSITIVE_INFINITY)));
      // The turn that gives every program the shadow is not counted: before it no map is drawn.
      this.waited = ready || !shown.sunShadow ? 0 : this.waited + 1;
    } else {
      cached?.rest();
      this.waited = 0;
    }
    if (!lights) seen.intensity = 0;
    else if (ready) {
      seen.color.copy(on.light.color);
      seen.intensity = on.light.intensity;
      seen.direction.copy(toward);
      seen.masks.lightMask = on.light.lightMask;
      seen.masks.shadowCasterMask = on.light.shadowCasterMask;
      seen.maps = on.maps;
      seen.shades = shades;
    }
    this.cover = null;
    const lit = seen.intensity > 0;
    const maps = lit ? seen.maps : (on?.maps ?? null);
    if (maps !== null) this.placeSun(cameras, lit ? seen.direction : toward, maps, lit && seen.shades, shades && !ready && shown.sunShadow);
    this.sun.each(({ light, shade }) => {
      light.color.copy(seen.color);
      light.intensity = seen.intensity;
      setLightMasks(light, seen.masks);
      shade?.setAmount(seen.shades ? 1 : 0);
    });
  }

  /**
   * The sun's squares onto the ground under the cameras, snapped to its shadow texels (its maps and the sun march's
   * hand-over follow them), and the scene's sun heights onto the first camera. `shades`: its shadow is in the picture;
   * `comes`: the maps for the sun that is on are being drawn.
   */
  private placeSun(cameras: readonly THREE.Camera[], direction: THREE.Vector3, maps: ShadowMaps, shades: boolean, comes: boolean): void {
    const { scene } = this.d;
    const { cached, centres, points } = this;
    const { squares } = this.squares;
    for (let i = 0; i < cameras.length; i += 1) groundUnder(scene, cameras[i]!, (points[i] ??= new THREE.Vector3()));
    const drawn = shades || comes;
    // A picture goes to another square once its maps are there; with maps that are not drawn, or for another sun, none does.
    this.squares.follow(cameras, points, maps.halfExtent, cached === null ? () => true : drawn && !comes ? (n) => cached.comes(n, direction) : null);
    for (let n = 0; n < squares.length; n += 1) {
      const q = squares[n]!;
      if (n > 0 && q.cameras.length === 0) cached?.leave(n);
      else snapToLightGrid(q.point, direction, (2 * maps.halfExtent) / maps.mapSize, centres[n]!);
    }
    this.standsFor = maps;
    this.along.copy(direction);
    this.stand(0, maps);
    if (drawn) {
      const { point } = squares[0]!;
      cached?.follow(point, centres[0]!, direction, squares[0]!.cameras);
      let beside: (readonly [number, number, number])[] | undefined;
      for (let n = 1; n < squares.length; n += 1) {
        const q = squares[n]!;
        if (q.cameras.length === 0) continue;
        cached?.followFurther(n, q.point, centres[n]!, direction, q.cameras);
        (beside ??= []).push(q.point.toArray());
      }
      // Square maps: their farthest texel across the light lies a half side times √2 from the followed point. While the
      // map of another light is drawn beside the shown one, casters are taken from anywhere.
      const across = cached === null ? maps.halfExtent : cached.changing ? Number.POSITIVE_INFINITY : cached.coverHalf();
      this.cover = {
        point: point.toArray(), direction: direction.toArray(), across: Math.SQRT2 * across, moving: shades ? Math.SQRT2 * maps.halfExtent : 0,
        ...(beside !== undefined ? { beside } : {}),
      };
    }
    // The map holds casters as far toward the sun as its near plane, which lies this far across from its centre.
    const { x, z } = cameras[0]!.position;
    sceneShadowsOf(scene)?.sunField?.follow(x, z, direction, (maps.distance - maps.near) * Math.hypot(direction.x, direction.z));
  }

  /** The sun's light objects and their shades stand before square `n` from here on, for `maps`. */
  private stand(n: number, maps: ShadowMaps): void {
    const direction = this.along;
    const centre = this.centres[n]!;
    this.standing = n;
    this.sun.each(({ light, shade }) => {
      light.target.position.copy(centre);
      light.position.copy(centre).addScaledVector(direction, -maps.distance);
      // Neither the target nor a light that left is in the scene: nothing else brings them up to date.
      light.target.updateMatrixWorld();
      light.updateMatrixWorld();
      if (shade === null) return;
      sizeShadow(light.shadow, maps);
      shade.follow(centre, direction, maps.halfExtent, maps.distance);
    });
  }

  private followFlat(seat: FlatSeat, on: LayeredAmbientLight | LayeredHemisphereLight | null, shown: boolean): void {
    seat.each(({ light }) => {
      light.intensity = on !== null && shown ? on.intensity : 0;
      if (on === null) return;
      light.color.copy(on.color);
      if ('groundColor' in light && 'groundColor' in on) light.groundColor.copy(on.groundColor);
      setLightMasks(light, on);
    });
    // Whether a bake holds its light orders the terms of a program: one more thing the programs are built again for.
    if (on !== null && seat.now !== null) markProbeHeld(seat.now.light, isProbeHeld(on));
  }
}

/** The unit direction of `d` (straight down where it has none). */
function towardOf(d: readonly [number, number, number], out: THREE.Vector3): void {
  out.set(d[0], d[1], d[2]);
  if (out.lengthSq() < 1e-12) out.set(0, -1, 0);
  out.normalize();
}

/** A sun's own shadow as three has it, sized for `p`: what is drawn without cached maps, and what tools read of the light. */
function sizeShadow(s: THREE.DirectionalLightShadow, p: ShadowMaps): void {
  s.mapSize.set(p.mapSize, p.mapSize);
  s.bias = p.bias;
  s.normalBias = p.normalBias;
  const c = s.camera;
  if (c.right === p.halfExtent && c.near === p.near && c.far === p.far) return;
  c.left = c.bottom = -p.halfExtent;
  c.right = c.top = p.halfExtent;
  c.near = p.near;
  c.far = p.far;
  c.updateProjectionMatrix();
}

/**
 * The ground under the camera, into `out`: walking moves the sun's square, the camera's height does not. A world whose
 * ground lies far from y = 0 (a voxel world's hills, a cave under them) tells it through the scene's shadow link, else
 * its casters fall outside the shadow camera's depth range there; its top solid cell (not the camera's height) keeps
 * what stands over a cave or a room in range. Without it, the plane y = 0.
 */
function groundUnder(scene: THREE.Scene, camera: THREE.Camera, out: THREE.Vector3): THREE.Vector3 {
  const ground = sceneShadowsOf(scene)?.ground?.(camera.position.x, camera.position.z) ?? null;
  return out.set(camera.position.x, ground ?? 0, camera.position.z);
}
