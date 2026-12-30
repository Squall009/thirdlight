/**
 * The realized scenes' lights and shadows, for whatever draws them (a game
 * page, the editor's Scene view): one three.js light per light entity, which
 * of them are on, spot cookies, and the light values environment presets and
 * scripts set.
 *
 * - Directional, ambient and hemisphere lights ignore their entity's
 *   transform (a hemisphere light's sky is up, +Y, whatever its entity's
 *   turn), and theirs are never drawn themselves: they are the values the
 *   scene's one sun, one ambient light and one sky light take from the lights
 *   that are on (shown-lights.ts). Point and spot lights ride on their entity
 *   (the host places them, `place`).
 * - The lights that are on follow the loaded scenes (`select`,
 *   scene-lights.ts): the most recently loaded scene's directional, ambient
 *   and hemisphere light, and every point and spot light (within a quality
 *   level's budget when it sets one). A light whose entity is hidden is off.
 * - Point and spot lights are drawn by the light clusters
 *   (cluster-lights.ts), not by three.js light nodes; a three.js light still
 *   carries each one's place, values, masks, shadow flag and cookie (its
 *   `map`, which the cookie atlas draws from). A shadow is tiles of the
 *   shared shadow atlas (shadow-atlas-draw.ts: a spot's one, a point light's
 *   six faces), a cookie a tile of the cookie atlas (cookie-atlas.ts): no
 *   map, texture unit or program of their own.
 * - The directional light that is on is the key light: its realtime shadow
 *   is planned when it is realized (lighting.ts) and probed on the first
 *   frame that draws it; a renderer that cannot draw it turns shadows off
 *   (`shadow_unsupported`, soft degradation).
 * - A light a bake holds is not realtime (ambient and hemisphere lights
 *   always stay, for the dynamic objects).
 * - A point or spot light whose layer masks leave some objects out is a
 *   layered light (light-layers.ts); a script's mask change applies in place,
 *   or realizes the light again when it turns plain or layered.
 */
import * as THREE from 'three';
import { blendLight, type EnvironmentBlendView, type EnvironmentLightValues, type ResourceManager } from '@thirdlight/runtime';

import type { CachedShadowCounts, ShadowMaps, StaticShiftMode } from './cached-shadow';
import type { TurnsLike } from './light-abilities';
import { decideShadows, deriveShadowCamera, directionalShadowSettings, SHADOW_PROFILE, type AuthoredLight, type ShadowOutcome, type ShadowReason, type ShadowRegion } from './lighting';
import { selectSceneLights, type SceneLightEntry, type SceneLightKind, type SceneLightSelection } from './scene-lights';
import { sunReachesFar, type StaticShadowRevision } from './shadow-casters';
import { shownLightNeeds, ShownLights, type SunValues } from './shown-lights';
import { textureHolds } from './texture-holds';
import type { ShadowCover } from './view-cull';
import { markProbeHeld, markSavedLamp } from './probe-lighting';
import { pageSearch } from './renderer-factory';
import {
  isLayeredLight,
  LayeredAmbientLight,
  LayeredDirectionalLight,
  LayeredHemisphereLight,
  LayeredPointLight,
  LayeredSpotLight,
  lightMasksOf,
  needsLayeredLight,
  setLightCookie,
  setLightMasks,
  type LightMasks,
} from './light-layers';

/** The authored light component as the realization reads it. */
interface LightLike {
  readonly type: string;
  readonly color: string;
  readonly intensity: number;
  readonly range?: number;
  readonly decay?: number;
  readonly angle?: number;
  readonly penumbra?: number;
  readonly direction?: readonly number[];
  readonly groundColor?: string;
  readonly castShadow?: boolean;
  readonly mode?: string;
  readonly cookie?: string;
  readonly lightMask?: number;
  readonly shadowCasterMask?: number;
}

/** A realized entity as the lights read it. */

export interface LightEntityLike {
  readonly id: string;
  readonly components: unknown;
  readonly tags?: number;
}

export interface SceneLightsOptions {
  readonly scene: THREE.Scene;
  /** How the scene's draws come to other lights while frames go on (absent: at once, their programs built where they are first drawn). */
  readonly turns?: TurnsLike;
  /** Where cookies are decoded and held, and the decoder (null: cookies are not drawn). */
  readonly resources: ResourceManager;
  readonly loadCookie: ((assetId: string) => Promise<THREE.Texture | null>) | null;
  /** A light a bake holds (it stays out of realtime rendering). */
  readonly bakedLight: (entityId: string) => boolean;
  /** Hang a point or spot light on its entity (it moves with it). */
  readonly place: (entityId: string, light: THREE.Light) => void;
  /** A light changed the shading (a cookie arrived): its programs are built before the next present. */
  readonly shadingChanged: () => void;
  /** The project's tag registry (name → bit) presets name lights by. */
  readonly tagBits: ReadonlyMap<string, number>;
  /**
   * The static casters' revision: the key light's shadow is a cached static map with a dynamic one on top
   * (`cached-shadow.ts`). Null: one map of every caster, drawn every frame.
   */
  readonly staticShadows: StaticShadowRevision | null;
  /** Whether a static shadow map step shifts the previous target (`on`, `off`, or bench-only `check`). */
  readonly staticShift?: StaticShiftMode;
}

/** A loaded scene's sun: what the scene's one sun takes from it while it is on. */
interface SunRec extends SunValues {
  readonly authored: AuthoredLight;
  readonly outcome: ShadowOutcome;
  /** The authored direction, or the one an environment preset gives. */
  direction: readonly [number, number, number];
  maps: ShadowMaps;
}

/** Whether a light stands at a place of its own: it hangs on its entity and is drawn by the light clusters. */
const isLocal = (kind: SceneLightKind): boolean => kind === 'point' || kind === 'spot';

/** The way a light shines whose data says none. */
const DOWN: readonly [number, number, number] = [0, -1, 0];

/**
 * How far before its square the sun's maps hold casters (metres along the light). A house, a tree or a hill stands that
 * far off and still shades the ground at the square's middle: under a sun 27° high everything up to 46 m over it, and
 * lower down the lower the sun stands. What stands farther off shades through a voxel world's sun heights alone, which
 * know the columns' tops and are read where a mesh has its corners: enough for a tower's shade across a district, too
 * coarse for the next house's on the street in front of it.
 */
export const SUN_CASTER_REACH_M = 100;

/** A directional light's record: its shadow decided, and planned for the square it asks for, with the casters `reach` metres before it. */
function sunOf(l: AuthoredLight, masks: LightMasks, mapCap: number, reach: number): SunRec {
  const { mapSize, bias, normalBias, extent } = directionalShadowSettings(l);
  const direction = l.direction ?? DOWN;
  // Its size alone is read of the plan: where the square lies follows the camera.
  const region: ShadowRegion = { minX: -extent, maxX: extent, minY: -extent, maxY: extent };
  const outcome = decideShadows({ webgl2: true, castShadow: l.castShadow === true, probeOk: true, region, direction });
  // `outcome` always resolves `ok: true` here (webgl2: true).
  const { halfExtent, camera } = outcome.ok ? outcome.plan : deriveShadowCamera(region, direction);
  const light = new LayeredDirectionalLight(new THREE.Color(l.color), l.intensity);
  setLightMasks(light, masks);
  // The plan's light stands closer: what lies behind the square stays in the map all the same. A bias is a share of the
  // map's depth, authored for the plan's: the same length of the deeper map's.
  const far = camera.far + reach - SHADOW_PROFILE.distance;
  return {
    light, authored: l, outcome, direction, casts: outcome.ok && outcome.shadows === 'on',
    maps: { mapSize: Math.min(mapSize, mapCap), halfExtent, near: camera.near, far, distance: reach, bias: (bias * (camera.far - camera.near)) / (far - camera.near), normalBias, casters: masks.shadowCasterMask },
  };
}

/** A light's authored masks under the ones a script wrote (`w`; absent: none). */
function masksUnder(w: { lightMask?: number; shadowCasterMask?: number } | undefined, l: LightLike): LightMasks {
  const authored = lightMasksOf(l);
  return w === undefined ? authored : { lightMask: w.lightMask ?? authored.lightMask, shadowCasterMask: w.shadowCasterMask ?? authored.shadowCasterMask };
}

/** A light environment presets and scripts may change, with its authored values. */
type EnvLight = { light: THREE.Light; id: string; tags: number; type: string; authored: EnvironmentLightValues };

export interface LightsDiagnostics {
  shadows: 'on' | 'off';
  /** The key light's shadow map size (texels per side; absent: no key light shadow). */
  shadowMapSize?: number;
  shadowReason?: ShadowReason;
  /** The key light's static and dynamic shadow-map draws (absent: not cached, or no key light shadow). */
  shadowMaps?: CachedShadowCounts;
  lights?: { directional: string | null; ambient: string | null; hemisphere: string | null; local: number; cookies: number };
}

/** What a script may write over a realized light. */
export interface LightValueOverride {
  readonly color?: string;
  readonly intensity?: number;
  readonly range?: number;
  readonly lightMask?: number;
  readonly shadowCasterMask?: number;
}

export interface SceneLights {
  /** Realize an entity's light (none when it has none, or a bake holds it). */
  realize(e: LightEntityLike): void;
  /** Release an entity's light (a scene-level one leaves the scene; one on the entity goes with its node). */
  release(entityId: string): void;
  /** Whether the entity has a realized light. */
  has(entityId: string): boolean;
  /** Switch the lights on and off: scenes by load rank (entity → its scene's rank), hidden entities off. */
  select(rankOf: (entityId: string) => number, hidden: ReadonlySet<string>): void;
  /** The key light's direction now (a preset's or the authored one). */
  keyDirection(): readonly [number, number, number] | undefined;
  /** Each realized light (`visible`: on), with a directional's direction now (where its light travels). */
  forEachLight(cb: (id: string, kind: SceneLightKind, light: THREE.Light, direction: readonly number[] | null) => void): void;
  /**
   * The key light's shadow square follows the camera on the ground (its X and Z; Y is up), snapped to whole
   * shadow texels in the light's frame (no shimmer). The ground is the height its scene's shadow link knows under
   * the camera (a voxel world's top solid cell there), else the plane y = 0. With several cameras (each picture's, the
   * first picture's first) those near each other have one square, round the middle between them.
   */
  followCamera(of: THREE.Camera | readonly THREE.Camera[]): void;
  /** The picture `camera` sees is drawn next: it reads the key light's shadow of its own square. */
  enter(camera: THREE.Camera): void;
  /** The number of that square: pictures of the same one are drawn one after another, those of the first picture's (0) last. */
  squareOf(camera: THREE.Camera): number;
  /** Where the key light's shadow maps take casters from since the last {@link followCamera} (null: no key light shadow). */
  keyShadowCover(): ShadowCover | null;
  /**
   * Before a frame: the shadow map on when a light casts one, and the key
   * light's capability probe (true: this frame is the probe).
   */
  beforeFrame(renderer: { shadowMap: { enabled: boolean; type: THREE.ShadowMapType } }): boolean;
  /**
   * Build the programs `objects` (held draws of `scene`) take in the key light's shadow passes now, in a frame whose present is
   * held ({@link CachedShadowNode.warmCasters}). Returns the passes drawn (0: no key light shadow, or its maps are not
   * made yet).
   */
  warmShadowCasters(renderer: unknown, scene: THREE.Scene, objects: readonly THREE.Object3D[], pipelines?: Promise<void>[] | null): number;
  /** The probe frame failed: no light casts a shadow from now on. */
  disableShadows(renderer: { shadowMap: { enabled: boolean } }): void;
  /** The probe frame was not drawn (a precompile held it): it is the next one. */
  probeAgain(): void;
  /** A new renderer (its first one's device was lost): shadows are turned on there too, with no probe once they were drawn. */
  rendererReplaced(): void;
  /** Bumped when the set of lights presets may change changes. */
  readonly revision: number;
  /** The blended values of an environment preset view over `base` (the runtime's blend maths). */
  applyBlend(base: Parameters<typeof blendLight>[3], presets: Parameters<typeof blendLight>[4], view: EnvironmentBlendView): void;
  /** Back to the authored values (a blend ended). */
  restore(): void;
  /**
   * The values scripts wrote: colour and intensity become the authored ones, range a light's distance, the masks
   * its light layers. True when a light was realized again (a mask turned it plain or layered): the lights that
   * are on must be selected again.
   */
  applyOverrides(overrides: ReadonlyMap<string, LightValueOverride>, blending: boolean, rangeOf: (entityId: string) => number): boolean;
  /**
   * A quality level's limits: the key light's largest shadow map (null: the light's own size), and the sun's turn
   * (degrees, its tier's `staticShadowTurnDeg`; absent: as it is) past which its cached static map is drawn again.
   * Maps of another size are drawn beside the shown ones, as another sun's are, and no program changes. Point, spot and
   * area lights have no count: their shadows are shadow atlas tiles, a memory budget.
   */
  setLimits(limits: { readonly shadowMapSize: number | null; readonly staticShadowTurnDeg?: number }): void;
  /**
   * The page has rooms (or none any more): point and spot lights are realized
   * as layered lights, whose room test (light-layers.ts) keeps them in their
   * room. Realized again once, when rooms first load; they stay layered when
   * the rooms go (without a room they light everything).
   */
  setRoomLights(on: boolean): void;
  diagnostics(): LightsDiagnostics;
  dispose(): void;
}

/** A baked or mixed ambient/hemisphere light is in the probe bake (it is the sky the probes see): inside a tile the probes replace it. */
const probeHeldMode = (mode: string | undefined): boolean => mode === 'baked' || mode === 'mixed';

/** The values presets blend a light from: its data's. */
function authoredValues(l: LightLike): EnvironmentLightValues {
  const { type, color, intensity } = l;
  const d = l.direction ?? (type === 'spot' || type === 'directional' ? DOWN : undefined);
  return {
    color, intensity,
    ...(d !== undefined && type !== 'ambient' ? { direction: [d[0] ?? 0, d[1] ?? -1, d[2] ?? 0] as [number, number, number] } : {}),
    ...(type === 'hemisphere' ? { groundColor: l.groundColor ?? '#444444' } : {}),
  };
}

/**
 * Shadows turned on for the renderer that draws, and tried: the first frame drawn with them is the probe (one that
 * fails takes them away). A renderer made for a lost one has them turned on too, but with no probe once they were
 * drawn: a frame that fails there says nothing against shadows.
 */
class ShadowProbe {
  private on = false;
  private drawn = false;

  /** Before a frame with shadows: whether it is the probe. */
  frame(renderer: Parameters<SceneLights['beforeFrame']>[0]): boolean {
    if (this.on) {
      this.drawn = true;
      return false;
    }
    this.on = true;
    renderer.shadowMap.enabled = true;
    // three's `THREE.PCFShadowMap` (the frozen profile row).
    renderer.shadowMap.type = THREE.PCFShadowMap;
    return !this.drawn;
  }

  /** The next frame turns them on again (the last one was not drawn, or another renderer draws). */
  again(): void {
    this.on = false;
  }
}

export function createSceneLights(o: SceneLightsOptions): SceneLights {
  let disposed = false;
  /** A light that stays out of realtime rendering: held by a bake (ambient/hemisphere always stay). */
  const bakedAway = (id: string, l: { type: string; mode?: string }): boolean => l.mode === 'baked' && l.type !== 'ambient' && l.type !== 'hemisphere' && o.bakedLight(id);
  /** The quality level's largest shadow map (endless: each light's own size). */
  let shadowMapCap = Number.POSITIVE_INFINITY;
  const sunReach = sunReachesFar(pageSearch()) ? SUN_CASTER_REACH_M : SHADOW_PROFILE.distance;
  /** Every realized light by entity, switched on and off by `select`. */
  const switchable = new Map<string, { kind: SceneLightKind; light: THREE.Light }>();
  /** The lights presets and scripts may change. */
  const envLights = new Map<string, EnvLight>();
  let revision = 0;
  let envLightsTouched = false;
  /** The cookies drawn (a copy of the decoded texture each, the light's own: disposed with the light, which holds the decoded one). */
  const cookies = new Map<THREE.Light, THREE.Texture>();
  const cookieHolds = o.loadCookie === null ? null : textureHolds(o.resources, o.loadCookie);
  const attachCookie = (s: THREE.Light, assetId: string): void => {
    if (cookieHolds === null) return;
    void cookieHolds.get(assetId, s.uuid).then(
      (decoded) => {
        if (decoded === null) return;
        // Released meanwhile (its scene unloaded, the host disposed): not drawn.
        if (disposed || ![...switchable.values()].some((r) => r.light === s)) {
          cookieHolds.releaseHolder(s.uuid);
          return;
        }
        const tex = decoded.clone();
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.needsUpdate = true;
        setLightCookie(s, tex);
        cookies.set(s, tex);
        o.shadingChanged();
      },
      () => undefined,
    );
  };
  /** The page has rooms: point and spot lights are layered (their room test). */
  let roomLights = false;
  /** The last selection's inputs (lights realized again are switched as it said). */
  let lastSelect: { rankOf: (entityId: string) => number; hidden: ReadonlySet<string> } | null = null;
  /** Whether a point or spot light is realized as a layered light: its masks narrow it, or the page has rooms. */
  const wantsLayered = (masks: LightMasks): boolean => needsLayeredLight(masks) || roomLights;
  /** An entity's light (null: a kind that has none, or a bake holds it); a directional light has its record too. */
  const lightOf = (id: string, l: LightLike, masks: LightMasks): THREE.Light | null => {
    if (bakedAway(id, l)) return null;
    const colour = new THREE.Color(l.color);
    if (l.type === 'directional') {
      const sun = sunOf(l as AuthoredLight, masks, shadowMapCap, sunReach);
      suns.set(id, sun);
      return sun.light;
    }
    if (l.type === 'ambient' || l.type === 'hemisphere') {
      // No shadow, no position dependence; the intensity is used exactly as authored.
      const flat = l.type === 'ambient' ? new LayeredAmbientLight(colour, l.intensity) : new LayeredHemisphereLight(colour, new THREE.Color(l.groundColor ?? '#444444'), l.intensity);
      setLightMasks(flat, masks);
      markProbeHeld(flat, probeHeldMode(l.mode));
      return flat;
    }
    const layered = wantsLayered(masks);
    const lamp = realizeLamp(l, colour, layered, masks);
    if (lamp !== null) markSavedLamp(lamp, probeHeldMode(l.mode));
    return lamp;
  };
  /** A point or spot light's (null: another kind). */
  const realizeLamp = (l: LightLike, colour: THREE.Color, layered: boolean, masks: LightMasks): THREE.Light | null => {
    if (l.type === 'point') {
      const p = new (layered ? LayeredPointLight : THREE.PointLight)(colour, l.intensity, l.range ?? 0, l.decay ?? 2);
      setLightMasks(p, masks);
      p.castShadow = l.castShadow === true;
      if (typeof l.cookie === 'string') attachCookie(p, l.cookie);
      return p;
    }
    if (l.type === 'spot') {
      const s = new (layered ? LayeredSpotLight : THREE.SpotLight)(colour, l.intensity, l.range ?? 0, THREE.MathUtils.degToRad(l.angle ?? 30), l.penumbra ?? 0.2, l.decay ?? 2);
      setLightMasks(s, masks);
      // Three puts a new SpotLight at (0, 1, 0) (Object3D.DEFAULT_UP); at its entity's origin it shines along `direction`.
      s.position.set(0, 0, 0);
      const d = l.direction ?? DOWN;
      s.target.position.set(d[0] ?? 0, d[1] ?? -1, d[2] ?? 0);
      // The cone's target rides on the light (both at the entity's origin and turn), so it is placed with it.
      s.add(s.target);
      // Its shadow is drawn into the shadow atlas by the light clusters (no map of its own).
      s.castShadow = l.castShadow === true;
      if (typeof l.cookie === 'string') attachCookie(s, l.cookie);
      return s;
    }
    return null;
  };

  // --- The sun, the ambient and the sky light -----------------------------------
  const suns = new Map<string, SunRec>();
  /** The scene's own lights of these kinds, which shine as those that are on (`on`) say. */
  const shown = new ShownLights(o);
  const on = { sun: null as SunRec | null, ambient: null as LayeredAmbientLight | null, hemisphere: null as LayeredHemisphereLight | null, needs: shownLightNeeds([], false), castMaps: null as ShadowMaps | null };
  /** The realized lights changed since `on.needs` was read from them. */
  let needsStale = false;
  /** The first frame with shadows failed (soft degradation): no light casts a shadow from then on. */
  let shadowsUnsupported = false;
  /** The shadow state (the key light's), recorded when the key light changes (never per frame). */
  let shadowState: { shadows: 'on' | 'off'; reason?: ShadowReason } = { shadows: 'off', reason: 'cast_shadow_false' };
  const shadowProbe = new ShadowProbe();
  /** The shadow state follows the key light (a scene with a shadow-casting sun turns shadows on; the probe runs for it). */
  const applyKeyShadow = (): void => {
    const out = on.sun?.outcome;
    if (out === undefined || !out.ok) shadowState = { shadows: 'off', reason: 'cast_shadow_false' };
    else if (shadowsUnsupported && on.sun?.authored.castShadow === true) shadowState = { shadows: 'off', reason: 'shadow_unsupported' };
    else shadowState = out.shadows === 'on' ? { shadows: 'on' } : { shadows: 'off', reason: out.shadowReason ?? 'cast_shadow_false' };
  };

  let selection: SceneLightSelection | null = null;

  function setLightValues(rec: { light: THREE.Light; id: string; type: string }, v: EnvironmentLightValues): void {
    rec.light.color.set(v.color);
    rec.light.intensity = v.intensity;
    if (v.groundColor !== undefined && (rec.light as THREE.HemisphereLight).isHemisphereLight === true) (rec.light as THREE.HemisphereLight).groundColor.set(v.groundColor);
    const d = v.direction;
    if (d === undefined) return;
    const sun = suns.get(rec.id);
    if (sun !== undefined) sun.direction = [d[0], d[1], d[2]];
    else if ((rec.light as THREE.SpotLight).isSpotLight === true) (rec.light as THREE.SpotLight).target.position.set(d[0], d[1], d[2]);
  }
  const lightOriginals = new WeakMap<object, EnvironmentLightValues>();
  const disableShadows = (renderer: { shadowMap: { enabled: boolean } }): void => {
    try {
      renderer.shadowMap.enabled = false;
    } catch {
      /* best effort */
    }
    shown.withoutShadows();
    shadowsUnsupported = needsStale = true;
    shadowState = { shadows: 'off', reason: 'shadow_unsupported' };
  };

  /** The entity each realized light was made from (realized again when a script's mask turns it plain or layered). */
  const realizedFrom = new Map<string, LightEntityLike>();
  /** The masks scripts wrote, by light entity. */
  const maskOverrides = new Map<string, { lightMask?: number; shadowCasterMask?: number }>();
  /** A light's masks now: the authored ones under what a script wrote. */
  const masksOf = (id: string, l: LightLike): LightMasks => masksUnder(maskOverrides.get(id), l);
  /** Realize a point or spot light again from its entity (it leaves the entity's node first: release leaves it there). */
  function replaceLight(id: string): void {
    const e = realizedFrom.get(id);
    const lit = switchable.get(id);
    if (e === undefined) return;
    releaseLight(id);
    lit?.light.removeFromParent();
    lit?.light.dispose();
    realizeLight(e);
  }

  function realizeLight(e: LightEntityLike): void {
    const l = (e.components as { light?: LightLike }).light;
    if (l === undefined) return;
    realizedFrom.set(e.id, e);
    const light = lightOf(e.id, l, masksOf(e.id, l));
    if (light === null) return;
    const kind = l.type as SceneLightKind;
    switchable.set(e.id, { kind, light });
    needsStale = true;
    // Environment presets may set its colour, intensity, direction and ground colour.
    envLights.set(e.id, { light, id: e.id, tags: e.tags ?? 0, type: l.type, authored: authoredValues(l) });
    revision += 1;
    if (isLocal(kind)) o.place(e.id, light);
  }

  function releaseLight(entityId: string): void {
    realizedFrom.delete(entityId);
    if (envLights.delete(entityId)) revision += 1;
    const lit = switchable.get(entityId);
    if (lit === undefined) return;
    switchable.delete(entityId);
    needsStale = true;
    const cookie = cookies.get(lit.light);
    if (cookie !== undefined) {
      cookies.delete(lit.light);
      setLightCookie(lit.light, null);
      cookie.dispose();
    }
    cookieHolds?.releaseHolder(lit.light.uuid);
    // A light on its entity goes with the entity's node; one that is on gives nothing from here to the next `select`.
    suns.delete(entityId);
    if (on.sun?.light === lit.light) on.sun = null;
    if (on.ambient === lit.light) on.ambient = null;
    if (on.hemisphere === lit.light) on.hemisphere = null;
  }

  return {
    realize: realizeLight,

    release(entityId: string): void {
      releaseLight(entityId);
      maskOverrides.delete(entityId);
    },

    has: (entityId) => switchable.has(entityId),

    select(rankOf, hidden): void {
      lastSelect = { rankOf, hidden };
      const entries: SceneLightEntry[] = [];
      let order = 0;
      // A light whose object is hidden or switched off is off and counts for nothing (the previous scene's
      // light of its kind comes back).
      for (const [id, r] of switchable) {
        if (hidden.has(id)) {
          order++;
          continue;
        }
        entries.push({ id, kind: r.kind, rank: rankOf(id), order: order++ });
      }
      selection = selectSceneLights(entries);
      for (const [id, r] of switchable) r.light.visible = selection.active.has(id);
      const lightNow = <L extends THREE.Light>(id: string | null): L | null => (id === null ? null : ((switchable.get(id)?.light as L | undefined) ?? null));
      on.sun = (selection.directional !== null ? suns.get(selection.directional) : undefined) ?? null;
      on.ambient = lightNow<LayeredAmbientLight>(selection.ambient);
      on.hemisphere = lightNow<LayeredHemisphereLight>(selection.hemisphere);
      needsStale = true;
      applyKeyShadow();
    },

    keyDirection: () => on.sun?.direction,
    forEachLight(cb) {
      for (const [id, r] of switchable) cb(id, r.kind, r.light, suns.get(id)?.direction ?? null);
    },

    followCamera(of): void {
      if (needsStale) {
        needsStale = false;
        // On or not: a light that comes on finds its programs there.
        const caster = shadowsUnsupported ? undefined : [on.sun, ...suns.values()].find((r) => r?.casts === true);
        on.castMaps = caster?.maps ?? null;
        on.needs = shownLightNeeds(switchable.values(), on.castMaps !== null);
      }
      if (shown.follow((of as THREE.Camera).isCamera === true ? [of as THREE.Camera] : (of as readonly THREE.Camera[]), on, performance.now())) o.shadingChanged();
    },
    enter: (camera) => shown.enter(camera),
    squareOf: (camera) => shown.squareOf(camera),
    keyShadowCover: () => shown.cover,

    beforeFrame(renderer): boolean {
      shown.roll();
      // The first frame of a scene with shadows is the probe: shadows go on before it (and before a
      // precompile, so the programs are built with them). A scene with no shadow-casting light never
      // enables `shadowMap`.
      if (!shown.casts) return false;
      try {
        return shadowProbe.frame(renderer);
      } catch {
        disableShadows(renderer);
        return false;
      }
    },

    disableShadows,
    warmShadowCasters: (renderer, scene, objects, pipelines = null) => shown.warmCasters(renderer, scene, objects, pipelines),

    probeAgain: () => shadowProbe.again(),

    rendererReplaced(): void {
      shadowProbe.again();
      shown.invalidate();
    },

    get revision(): number {
      return revision;
    },

    applyBlend(base, presets, view): void {
      envLightsTouched = true;
      for (const rec of envLights.values()) setLightValues(rec, blendLight(rec.authored, rec, o.tagBits, base, presets, view));
    },

    restore(): void {
      if (!envLightsTouched) return;
      envLightsTouched = false;
      for (const rec of envLights.values()) setLightValues(rec, rec.authored);
    },

    applyOverrides(ov, blending, rangeOf): boolean {
      // The masks first: a light turning plain or layered is realized again (its values are set below).
      let replaced = false;
      for (const id of [...realizedFrom.keys()]) {
        const w = ov.get(id);
        const want = w?.lightMask === undefined && w?.shadowCasterMask === undefined ? undefined : { ...(w.lightMask !== undefined ? { lightMask: w.lightMask } : {}), ...(w.shadowCasterMask !== undefined ? { shadowCasterMask: w.shadowCasterMask } : {}) };
        const had = maskOverrides.get(id);
        if (had?.lightMask === want?.lightMask && had?.shadowCasterMask === want?.shadowCasterMask) continue;
        if (want === undefined) maskOverrides.delete(id);
        else maskOverrides.set(id, want);
        const lit = switchable.get(id);
        const l = (realizedFrom.get(id)!.components as { light?: LightLike }).light;
        if (lit === undefined || l === undefined) continue;
        const masks = masksOf(id, l);
        if (isLocal(lit.kind) && wantsLayered(masks) !== isLayeredLight(lit.light)) {
          replaceLight(id);
          replaced = true;
          continue;
        }
        setLightMasks(lit.light, masks);
        needsStale = true;
        // Other casters in the sun's shadow maps.
        const sun = suns.get(id);
        if (sun !== undefined) sun.maps = { ...sun.maps, casters: masks.shadowCasterMask };
      }
      for (const rec of envLights.values()) {
        let original = lightOriginals.get(rec);
        if (original === undefined) lightOriginals.set(rec, (original = rec.authored));
        const w = ov.get(rec.id);
        rec.authored = w === undefined ? original : { ...original, ...(w.color !== undefined ? { color: w.color } : {}), ...(w.intensity !== undefined ? { intensity: w.intensity } : {}) };
        if (!blending) setLightValues(rec, rec.authored);
      }
      for (const [id, r] of switchable) {
        const l = r.light as THREE.PointLight | THREE.SpotLight;
        if ((l as THREE.PointLight).isPointLight !== true && (l as THREE.SpotLight).isSpotLight !== true) continue;
        l.distance = ov.get(id)?.range ?? rangeOf(id);
      }
      return replaced;
    },

    setRoomLights(on): void {
      // Once layered, lights stay layered when the rooms go (a layered light with no room lights everything, as a
      // plain one does): rooms streaming out, or a door swapping scenes, then rebuild no lit program, and rooms
      // coming back find the lights as they left them.
      if (!on || roomLights) return;
      roomLights = true;
      const ids = [...switchable].filter(([, r]) => isLocal(r.kind)).map(([id]) => id);
      for (const id of ids) {
        const l = (realizedFrom.get(id)?.components as { light?: LightLike } | undefined)?.light;
        if (l !== undefined && wantsLayered(masksOf(id, l)) !== isLayeredLight(switchable.get(id)!.light)) replaceLight(id);
      }
      // Before the first selection the scene is still being realized: its programs are built after it anyway.
      if (lastSelect === null) return;
      this.select(lastSelect.rankOf, lastSelect.hidden);
      o.shadingChanged();
    },

    setLimits(limits): void {
      if (limits.staticShadowTurnDeg !== undefined) shown.setTurnDegrees(limits.staticShadowTurnDeg);
      shadowMapCap = limits.shadowMapSize ?? Number.POSITIVE_INFINITY;
      for (const r of suns.values()) {
        const mapSize = Math.min(directionalShadowSettings(r.authored).mapSize, shadowMapCap);
        if (mapSize !== r.maps.mapSize) r.maps = { ...r.maps, mapSize };
      }
      needsStale = true;
    },

    diagnostics(): LightsDiagnostics {
      const d: LightsDiagnostics = { shadows: shadowState.shadows };
      if (shadowState.shadows === 'on' && on.sun !== null) d.shadowMapSize = on.sun.maps.mapSize;
      // `shadowReason` is present iff `shadows === 'off'`.
      if (shadowState.shadows === 'off' && shadowState.reason !== undefined) d.shadowReason = shadowState.reason;
      const maps = shadowState.shadows === 'on' ? shown.mapCounts : null;
      if (maps !== null) d.shadowMaps = maps;
      if (selection !== null && !disposed) d.lights = { directional: selection.directional, ambient: selection.ambient, hemisphere: selection.hemisphere, local: selection.localTotal, cookies: cookies.size };
      return d;
    },

    dispose(): void {
      disposed = true;
      for (const light of cookies.keys()) cookieHolds?.releaseHolder(light.uuid);
      shown.dispose();
    },
  };
}
