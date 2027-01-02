/**
 * Instance sets' draws made three-static (`Object3D.static`), and the refresh rule that stands in for what three then
 * stops comparing.
 *
 * three's observer compares every drawn object each pass (`equals`: its world matrix, its material's values, its
 * geometry's attributes, the lights' shadow maps, the scene's environment) to decide whether its uniforms and bindings
 * are refreshed. An instance set draws ~1,500 meshes a frame in a town, nearly all unchanged, and that compare was the
 * largest single cost of their draws. For a static object three skips it (still answering a shared refresh once a
 * render, a full one on a first draw, a target change or a disposed buffer; a material or geometry change that moves
 * the cache key is still a new render object).
 *
 * What three no longer sees is compared here, cheaper: a draw's record holds what it was last refreshed with, and the
 * values that many draws share (a material's values, a geometry's buffers, the lights' shadow map sizes, the scene's
 * environment) are looked at once a render for all of them. The record answers a full refresh in the pass after any of
 * them changed. Under a target holding motion vectors it answers one more full refresh in the draw's next pass, so the
 * draw's last world matrix (what the motion is worked out from) catches up with the move, as the motion vectors' own
 * rule does for three's answers.
 *
 * A material with node properties, a skinned mesh or a velocity target three refreshes fully before its static test:
 * `static` changes nothing for those (a wind set, whose material bends its vertices, among them).
 */
import * as THREE from 'three';
import { RenderObjectRefreshType, type NodeBuilder } from 'three/webgpu';

import { MOTION_TARGET } from './motion-vectors';
import { NODE_INPUTS_URL_PARAM, refreshOnInputChange, setInputRefresh } from './node-inputs';
import { hearGeometry, hearWrites, type GeometryReader } from './geometry-news';
import { disposalsOf, materialLookOf, materialStamp, pollMark, type Look, type MaterialLook } from './material-looks';
import { addRefreshRule, asksInputs, FIXED_NODES_KEY, watched, type FixedNodesTracker, type NeedsRefresh, type RefreshDraw } from './observer-refresh';
import { pageSearch } from './renderer-factory';

export { FIXED_NODES_KEY, type FixedNodesTracker };

/** The page flag that leaves set draws to three's own compare (`?setStatic=off`: a diagnostic comparison). */
export const SET_STATIC_URL_PARAM = 'setStatic';

/** `object.userData[FIXED_ORIGIN_WORLD_KEY] = true`: origin-locked object whose world matrix never changes. */
export const FIXED_ORIGIN_WORLD_KEY = '__tlFixedOriginWorld';

let staticOn: boolean | null = null;

/** Whether set draws are made three-static on this page (read once). */
export function staticDrawsOn(): boolean {
  staticOn ??= new URLSearchParams(pageSearch()).get(SET_STATIC_URL_PARAM) !== 'off';
  return staticOn;
}

/** Mark a set's draw three-static (or not: a set that moves by itself is compared by three every pass). */
export function markStaticDraw(mesh: THREE.Object3D, on: boolean): void {
  mesh.static = on && staticDrawsOn();
}

const staticScopes: Array<(builder: NodeBuilder, material: THREE.Material) => boolean> = [];
let staticRuleInstalled = false;
let fixedNodesScopeInstalled = false;

/** Register a build predicate whose observers are wrapped by {@link refreshStaticDraw}. */
export function addStaticDrawScope(predicate: (builder: NodeBuilder, material: THREE.Material) => boolean): void {
  staticScopes.push(predicate);
  if (staticRuleInstalled) return;
  staticRuleInstalled = true;
  addRefreshRule('static-draws', (needs, builder, material) => {
    for (let i = 0; i < staticScopes.length; i += 1) {
      if (staticScopes[i]!(builder, material)) return refreshStaticDraw(needs);
    }
    return null;
  });
}

/** Marks `material` as a static node material tracked by `tracker`, installing the static-draws scope once. */
export function markFixedNodes(material: THREE.Material, tracker: FixedNodesTracker): void {
  material.userData[FIXED_NODES_KEY] = tracker;
  if (fixedNodesScopeInstalled) return;
  fixedNodesScopeInstalled = true;
  addStaticDrawScope((_builder, m) => m.userData[FIXED_NODES_KEY] !== undefined);
}

/** Refresh the draws of materials with nodes by what they read (`node-inputs.ts`), and compare their static ones here. */
export function installInputRefresh(): void {
  if (new URLSearchParams(pageSearch()).get(NODE_INPUTS_URL_PARAM) === 'off') return;
  // A material fixed by its own tracker, and a build whose draws are three's to refresh, keep their rule.
  // (What a program reads, a kept draw asks by itself: `kept-draws.ts`.)
  if (!addRefreshRule('node-inputs', (needs, builder) => (asksInputs(builder) ? watched(refreshOnInputChange(needs), {}) : null))) return;
  setInputRefresh(true);
  addStaticDrawScope(asksInputs);
}

/** What the rule reads of a render object beyond {@link RefreshDraw} (three's `RenderObject` fields, all public). */
interface StaticDraw extends RefreshDraw {
  readonly material: THREE.Material;
  readonly geometry: THREE.BufferGeometry;
  readonly scene: THREE.Scene;
  readonly lightsNode: { getLights(): readonly THREE.Light[] } | null;
  readonly context: { readonly width: number; readonly height: number };
}

interface DrawFrame {
  readonly renderId: number;
  readonly renderer: { getMRT(): { has(name: string): boolean } | null };
}

/** A number that is another one once `look`'s geometry has other buffers, contents or range than it was last looked at with. */
export function geometryStampAt(look: GeometryLook, at: number): number {
  if (look.renderId !== at) {
    look.renderId = at;
    const { range } = look;
    if (look.told || look.start !== range.start || look.count !== range.count || Math.abs(at) % READ_ANYWAY === look.turn) pollGeometry(look);
  }
  return look.stamp;
}

export function geometryStamp(look: GeometryLook, renderer: object, renderId: number): number {
  return geometryStampAt(look, pollMark(renderer, renderId));
}

// ---- geometries

/** A geometry that told nothing is read all the same once in so many frames, each in its turn (see `geometry-news.ts`). */
const READ_ANYWAY = 128;
let turns = 0;

export interface GeometryLook extends Look, GeometryReader {
  readonly geometry: THREE.BufferGeometry;
  self: WeakRef<GeometryReader> | null;
  /** The remainder of its frames' marks. */
  readonly turn: number;
  /** Its draw range, and what that was. */
  range: { readonly start: number; readonly count: number };
  start: number;
  count: number;
  /** As {@link Look.stamp}, but of which buffers it has alone, and of what was written into them. */
  buffers: number;
  writes: number;
  /** Per attribute: its buffer's identity and version, in the geometry's order; then the index's. */
  readonly seen: unknown[];
  /** Per buffer of those, what `writes` became when it was found written last. */
  readonly wrote: number[];
}

const geometryLooks = new WeakMap<THREE.BufferGeometry, GeometryLook>();

export function geometryLookOf(g: THREE.BufferGeometry): GeometryLook {
  let look = geometryLooks.get(g);
  if (look === undefined) {
    turns = (turns + 1) % READ_ANYWAY;
    look = { geometry: g, self: null, turn: turns, told: true, lists: null, range: g.drawRange, start: Number.NaN, count: Number.NaN, seen: [], wrote: [], renderId: Number.NaN, stamp: 0, buffers: 0, writes: 0 };
    look.self = new WeakRef(look);
    hearGeometry(g, look);
    pollGeometry(look);
    geometryLooks.set(g, look);
  }
  return look;
}

function pollGeometry(look: GeometryLook): void {
  const g = look.geometry;
  const { seen, wrote } = look;
  const self = look.self!;
  const next = look.writes + 1;
  look.told = false;
  let at = 0;
  let others = false;
  let written = false;
  let range = false;
  for (const name in g.attributes) {
    const a = g.attributes[name]!;
    const data = (a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute === true ? (a as THREE.InterleavedBufferAttribute).data : (a as THREE.BufferAttribute);
    const ver = data.version;
    if (seen[at] !== data) { seen[at] = data; others = true; hearWrites(data, look, self); }
    at += 1;
    if (seen[at] !== ver) { seen[at] = ver; written = true; wrote[at >> 1] = next; }
    at += 1;
  }
  const idx = g.index;
  const idxVer = idx?.version ?? -1;
  if (seen[at] !== idx) {
    seen[at] = idx;
    others = true;
    if (idx !== null) hearWrites(idx, look, self);
  }
  at += 1;
  if (seen[at] !== idxVer) { seen[at] = idxVer; written = true; wrote[at >> 1] = next; }
  at += 1;
  look.range = g.drawRange;
  const { start, count } = g.drawRange;
  if (look.start !== start || look.count !== count) {
    look.start = start;
    look.count = count;
    range = true;
  }
  if (seen.length !== at) {
    seen.length = at;
    others = true;
  }
  if (others) look.buffers += 1;
  if (written) look.writes = next;
  if (others || written || range) look.stamp += 1;
}

/** Each buffer of `look`'s geometry (its attributes', its index) found written since its `writes` was `since` (NaN: every one). */
export function eachWritten(look: GeometryLook, since: number, see: (buffer: object) => void): void {
  const { seen, wrote } = look;
  for (let at = 0; at < seen.length; at += 2) {
    const buffer = seen[at] as object | null;
    if (buffer !== null && !(wrote[at >> 1]! <= since)) see(buffer);
  }
}

// ---- lights and environment (one stamp for every static draw of a render)

interface SceneLook extends Look {
  readonly seen: unknown[];
}

const lightLooks = new WeakMap<object, SceneLook>();
const environmentLooks = new WeakMap<THREE.Scene, SceneLook>();
const NO_LOOK: SceneLook = { seen: [], renderId: Number.NaN, stamp: 0 };
/** The lights and the scene last asked of (a pass asks of the same ones for all its draws). */
const lastLights: { of: object | null; look: SceneLook } = { of: null, look: NO_LOOK };
const lastScene: { of: THREE.Scene | null; look: SceneLook } = { of: null, look: NO_LOOK };

function pollSeen(look: SceneLook, values: readonly unknown[]): void {
  let changed = look.seen.length !== values.length;
  for (let i = 0; i < values.length; i += 1) {
    if (look.seen[i] === values[i]) continue;
    look.seen[i] = values[i];
    changed = true;
  }
  look.seen.length = values.length;
  if (changed) look.stamp += 1;
}

/** The lights' shadow map sizes and spot maps (what three's compare reads of them). */
export function lightsStamp(node: StaticDraw['lightsNode'], renderId: number): number {
  if (node === null) return 0;
  // A pass's draws share its lights: the last answer is asked first.
  if (node === lastLights.of && lastLights.look.renderId === renderId) return lastLights.look.stamp;
  let look = lightLooks.get(node);
  if (look === undefined) {
    look = { seen: [], renderId: Number.NaN, stamp: 0 };
    lightLooks.set(node, look);
  }
  lastLights.of = node;
  lastLights.look = look;
  if (look.renderId === renderId) return look.stamp;
  look.renderId = renderId;
  const values: unknown[] = [];
  for (const light of node.getLights()) {
    const map = (light as THREE.SpotLight).isSpotLight === true ? (light as THREE.SpotLight).map : null;
    if (map !== null) values.push(map, map.version, disposalsOf(map));
    const shadow = (light as THREE.Light & { shadow?: THREE.LightShadow }).shadow;
    if (light.castShadow && shadow !== undefined) values.push(shadow.mapSize.width, shadow.mapSize.height);
  }
  pollSeen(look, values);
  return look.stamp;
}

/** The lights a draw's program reads: none in a shadow pass, whose draws stay as they are when a light comes or goes. */
const drawLightsStamp = (d: StaticDraw, renderId: number): number => ((d.material as { isShadowPassMaterial?: boolean }).isShadowPassMaterial === true ? 0 : lightsStamp(d.lightsNode, renderId));

/** The scene's environment as three's compare reads it (texture, its version, intensity, rotation). */
export function environmentStamp(scene: THREE.Scene, renderId: number): number {
  if (scene === lastScene.of && lastScene.look.renderId === renderId) return lastScene.look.stamp;
  let look = environmentLooks.get(scene);
  if (look === undefined) {
    look = { seen: [], renderId: Number.NaN, stamp: 0 };
    environmentLooks.set(scene, look);
  }
  lastScene.of = scene;
  lastScene.look = look;
  if (look.renderId === renderId) return look.stamp;
  look.renderId = renderId;
  const env = scene.environment;
  const r = scene.environmentRotation;
  pollSeen(look, [env, env?.version ?? -1, env === null ? 0 : disposalsOf(env), scene.environmentIntensity, r.x, r.y, r.z, r.order]);
  return look.stamp;
}

// ---- the rule

/** What a static draw's render object was last refreshed with. */
interface Drawn {
  readonly world: Float64Array;
  readonly fixedOrigin: boolean;
  material: MaterialLook;
  materialStamp: number;
  geometry: GeometryLook;
  geometryStamp: number;
  lights: number;
  environment: number;
  width: number;
  height: number;
  /** Tracked custom node state for `FIXED_NODES_KEY` materials (null: none). */
  fixedState: unknown[] | null;
  /** One more full refresh is owed (a change under a motion target). */
  again: boolean;
}

/** What a non-static draw with a `FIXED_NODES_KEY` material was last refreshed with. */
interface NonStaticFixed {
  readonly fixedState: unknown[];
  /** One more full refresh is owed (a change under a motion target). */
  again: boolean;
}

const drawn = new WeakMap<object, Drawn>();
const nonStaticFixed = new WeakMap<object, NonStaticFixed>();

/** The draw against its record (brought up to date): true when something three no longer compares changed. */
function changedSince(rec: Drawn, d: StaticDraw, renderer: object, renderId: number): boolean {
  let changed = false;
  if (!rec.fixedOrigin) {
    const w = d.object.matrixWorld.elements;
    for (let i = 0; i < 16; i += 1) {
      if (rec.world[i] === w[i]) continue;
      rec.world[i] = w[i]!;
      changed = true;
    }
  }
  if (rec.material.material !== d.material) {
    rec.material = materialLookOf(d.material);
    changed = true;
  }
  const material = materialStamp(rec.material, renderer, renderId);
  if (rec.materialStamp !== material) {
    rec.materialStamp = material;
    changed = true;
  }
  if (rec.geometry.geometry !== d.geometry) {
    rec.geometry = geometryLookOf(d.geometry);
    changed = true;
  }
  const geometry = geometryStamp(rec.geometry, renderer, renderId);
  if (rec.geometryStamp !== geometry) {
    rec.geometryStamp = geometry;
    changed = true;
  }
  const lights = drawLightsStamp(d, renderId);
  const environment = environmentStamp(d.scene, renderId);
  if (rec.lights !== lights || rec.environment !== environment || rec.width !== d.context.width || rec.height !== d.context.height) {
    rec.lights = lights;
    rec.environment = environment;
    rec.width = d.context.width;
    rec.height = d.context.height;
    changed = true;
  }
  const fixedTracker = d.material.userData[FIXED_NODES_KEY] as FixedNodesTracker | undefined;
  if (fixedTracker !== undefined) {
    if (rec.fixedState === null) rec.fixedState = [];
    if (fixedTracker.changed(d.object, rec.fixedState, d.camera)) changed = true;
  } else if (rec.fixedState !== null) {
    rec.fixedState = null;
    changed = true;
  }
  return changed;
}

/**
 * The `static-draws` refresh rule for a build of set draws: three's answer, or a full refresh when a static draw's
 * world, material values, geometry buffers, lights' shadow maps, environment or target size changed since its last
 * pass (and in its next pass too under a motion target). A non-static draw keeps three's answer, except when its
 * material carries `FIXED_NODES_KEY`, in which case its `FixedNodesTracker` is still checked (because the shared
 * observer clears `hasNode` for all meshes wearing that material).
 */
export function refreshStaticDraw(base: NeedsRefresh): NeedsRefresh {
  const FULL = RenderObjectRefreshType.FULL;
  const refreshed: NeedsRefresh = (renderObject, frame) => {
    const refresh = base(renderObject, frame);
    const d = renderObject as StaticDraw;
    const f = frame as DrawFrame;
    if (d.object.static !== true) {
      const fixedTracker = d.material.userData[FIXED_NODES_KEY] as FixedNodesTracker | undefined;
      if (fixedTracker === undefined) return refresh;
      let rec = nonStaticFixed.get(renderObject);
      if (rec === undefined) {
        const prior = drawn.get(renderObject);
        if (prior !== undefined) {
          drawn.delete(renderObject);
          if (prior.fixedState !== null) {
            const fixedState = prior.fixedState;
            const changed = fixedTracker.changed(d.object, fixedState, d.camera);
            const owed = prior.again;
            const again = changed && refresh !== FULL && f.renderer.getMRT()?.has(MOTION_TARGET) === true;
            nonStaticFixed.set(renderObject, { fixedState, again });
            return changed || owed ? FULL : refresh;
          }
        }
        const fixedState: unknown[] = [];
        fixedTracker.changed(d.object, fixedState, d.camera);
        nonStaticFixed.set(renderObject, { fixedState, again: false });
        return refresh;
      }
      const owed = rec.again;
      rec.again = false;
      const changed = fixedTracker.changed(d.object, rec.fixedState, d.camera);
      if (changed && refresh !== FULL && f.renderer.getMRT()?.has(MOTION_TARGET) === true) rec.again = true;
      return changed || owed ? FULL : refresh;
    }
    let rec = drawn.get(renderObject);
    if (rec === undefined) {
      const material = materialLookOf(d.material);
      const geometry = geometryLookOf(d.geometry);
      const fixedOrigin =
        d.object.userData[FIXED_ORIGIN_WORLD_KEY] === true &&
        !d.object.matrixAutoUpdate &&
        !d.object.matrixWorldAutoUpdate;
      const fixedTracker = d.material.userData[FIXED_NODES_KEY] as FixedNodesTracker | undefined;
      let fixedState: unknown[] | null = null;
      let changed = false;
      let owed = false;
      let again = false;
      if (fixedTracker !== undefined) {
        const prior = nonStaticFixed.get(renderObject);
        if (prior !== undefined) {
          nonStaticFixed.delete(renderObject);
          fixedState = prior.fixedState;
          owed = prior.again;
          changed = fixedTracker.changed(d.object, fixedState, d.camera);
          if (changed && refresh !== FULL && f.renderer.getMRT()?.has(MOTION_TARGET) === true) again = true;
        } else {
          fixedState = [];
          fixedTracker.changed(d.object, fixedState, d.camera);
        }
      }
      rec = { world: Float64Array.from(d.object.matrixWorld.elements), fixedOrigin, material, materialStamp: material.stamp, geometry, geometryStamp: geometry.stamp, lights: drawLightsStamp(d, f.renderId), environment: environmentStamp(d.scene, f.renderId), width: d.context.width, height: d.context.height, fixedState, again };
      drawn.set(renderObject, rec);
      return changed || owed ? FULL : refresh;
    }
    const owed = rec.again;
    rec.again = false;
    const changed = changedSince(rec, d, f.renderer, f.renderId);
    // three's own full answer is followed by the motion vectors' one more; a change only this rule saw is followed here.
    if (changed && refresh !== FULL && f.renderer.getMRT()?.has(MOTION_TARGET) === true) rec.again = true;
    return changed || owed ? FULL : refresh;
  };
  // (Its place, its material's values, its buffers, its lights: a kept draw compares those itself.)
  return watched(refreshed, {
    own: (d) => {
      const tracker = (d as StaticDraw).material.userData[FIXED_NODES_KEY] as FixedNodesTracker | undefined;
      if (tracker === undefined) return () => true;
      const check = tracker.keptChanged ?? tracker.changed;
      const state: unknown[] = [];
      check(d.object, state, d.camera);
      return () => !check(d.object, state, d.camera);
    },
  });
}
