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
import { RenderObjectRefreshType } from 'three/webgpu';

import { MOTION_TARGET } from './motion-vectors';
import type { NeedsRefresh, RefreshDraw } from './observer-refresh';
import { pageSearch } from './renderer-factory';

/** The page flag that leaves set draws to three's own compare (`?setStatic=off`: a diagnostic comparison). */
export const SET_STATIC_URL_PARAM = 'setStatic';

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

/** A shared value's look: polled once a frame (or a render, below), its stamp moved when it changed. */
interface Look {
  /** The frame or render it was last polled in ({@link pollMark}; lights and environment: the render). */
  renderId: number;
  stamp: number;
}

/** The page's drawn frames so far (0: no frame driver ticks them, and a look is polled once a render instead). */
let frames = 0;

/**
 * A frame is drawn (the adapter's frame driver, before its passes): the materials and geometries static draws wear are
 * looked at once in it, whatever number of passes draws them. A value written between two passes of a frame is seen
 * in the next frame.
 */
export function staticDrawsFrame(): void {
  frames += 1;
}

/** When a material's or geometry's look is due again: the frame, or the render without a frame driver. */
const pollMark = (renderId: number): number => (frames > 0 ? -frames : renderId);

// ---- materials

/** A texture's look as three compares it: identity, version, disposals, offset, repeat, centre, rotation, matrix. */
const TEXTURE_FIELDS = 19;
const disposals = new WeakMap<THREE.Texture, number>();

function disposalsOf(t: THREE.Texture): number {
  const n = disposals.get(t);
  if (n !== undefined) return n;
  disposals.set(t, 0);
  const target = (t as { renderTarget?: THREE.EventDispatcher<{ dispose: object }> | null }).renderTarget ?? null;
  const bump = (): void => void disposals.set(t, (disposals.get(t) ?? 0) + 1);
  if (target !== null) target.addEventListener('dispose', bump);
  else t.addEventListener('dispose', bump);
  return 0;
}

function textureInto(t: THREE.Texture, out: unknown[], at: number): boolean {
  const disp = disposalsOf(t);
  const ver = t.version;
  const ox = t.offset.x;
  const oy = t.offset.y;
  const rx = t.repeat.x;
  const ry = t.repeat.y;
  const cx = t.center.x;
  const cy = t.center.y;
  const rot = t.rotation;
  const e = t.matrix.elements;
  if (
    out[at] === t &&
    out[at + 1] === ver &&
    out[at + 2] === disp &&
    out[at + 3] === ox &&
    out[at + 4] === oy &&
    out[at + 5] === rx &&
    out[at + 6] === ry &&
    out[at + 7] === cx &&
    out[at + 8] === cy &&
    out[at + 9] === rot &&
    out[at + 10] === e[0] &&
    out[at + 11] === e[1] &&
    out[at + 12] === e[2] &&
    out[at + 13] === e[3] &&
    out[at + 14] === e[4] &&
    out[at + 15] === e[5] &&
    out[at + 16] === e[6] &&
    out[at + 17] === e[7] &&
    out[at + 18] === e[8]
  ) {
    return false;
  }
  out[at] = t;
  out[at + 1] = ver;
  out[at + 2] = disp;
  out[at + 3] = ox;
  out[at + 4] = oy;
  out[at + 5] = rx;
  out[at + 6] = ry;
  out[at + 7] = cx;
  out[at + 8] = cy;
  out[at + 9] = rot;
  out[at + 10] = e[0];
  out[at + 11] = e[1];
  out[at + 12] = e[2];
  out[at + 13] = e[3];
  out[at + 14] = e[4];
  out[at + 15] = e[5];
  out[at + 16] = e[6];
  out[at + 17] = e[7];
  out[at + 18] = e[8];
  return true;
}

type ValueLike = { equals(o: unknown): boolean; copy(o: unknown): unknown; clone(): ValueLike };

const isValueLike = (v: unknown): v is ValueLike => typeof v === 'object' && v !== null && typeof (v as ValueLike).equals === 'function' && typeof (v as ValueLike).copy === 'function' && typeof (v as ValueLike).clone === 'function' && (v as { isNode?: boolean }).isNode !== true;

/**
 * The material fields three's observer compares for a refresh (its `refreshUniforms` in r187): the values a material's
 * uniforms read. A field a material does not have is left out at its first look.
 */
const MATERIAL_VALUES: readonly string[] = [
  'alphaMap', 'alphaTest', 'anisotropy', 'anisotropyMap', 'anisotropyRotation', 'aoMap', 'aoMapIntensity',
  'attenuationColor', 'attenuationDistance', 'bumpMap', 'bumpScale', 'clearcoat', 'clearcoatMap',
  'clearcoatNormalMap', 'clearcoatNormalScale', 'clearcoatRoughness', 'clearcoatRoughnessMap', 'color', 'dashOffset',
  'dashSize', 'diffuseRoughness', 'diffuseRoughnessMap', 'dispersion', 'displacementBias', 'displacementMap',
  'displacementScale', 'emissive', 'emissiveIntensity', 'emissiveMap', 'envMap', 'envMapIntensity', 'envMapRotation',
  'gapSize', 'gradientMap', 'ior', 'iridescence', 'iridescenceIOR', 'iridescenceMap', 'iridescenceThicknessMap',
  'iridescenceThicknessMaximum', 'iridescenceThicknessMinimum', 'lightMap', 'lightMapIntensity', 'linewidth', 'map',
  'matcap', 'metalness', 'metalnessMap', 'normalMap', 'normalScale', 'opacity', 'reflectivity', 'refractionRatio',
  'retroreflectivity', 'rotation', 'roughness', 'roughnessMap', 'scale', 'sheen', 'sheenColor', 'sheenColorMap',
  'sheenRoughness', 'sheenRoughnessMap', 'shininess', 'size', 'specular', 'specularColor', 'specularColorMap',
  'specularIntensity', 'specularIntensityMap', 'specularMap', 'steps', 'thickness', 'thicknessMap', 'transmission',
  'transmissionMap', 'wireframe',
];

const KIND_PRIMITIVE = 0;
const KIND_VALUE = 1;
const KIND_TEXTURE = 2;

interface MaterialLook extends Look {
  readonly material: THREE.Material;
  /** The {@link MATERIAL_VALUES} it has. */
  readonly keys: string[];
  /** Per-key kind hint (`0` primitive/null, `1` valueLike, `2` texture) to avoid repeated checks. */
  readonly kinds: Uint8Array;
  /** Their values as last seen, {@link TEXTURE_FIELDS} slots a field: a texture's look, a colour's or vector's own copy, a number or flag. */
  readonly values: unknown[];
  version: number;
}

const materialLooks = new WeakMap<THREE.Material, MaterialLook>();

function materialLookOf(m: THREE.Material): MaterialLook {
  let look = materialLooks.get(m);
  if (look !== undefined) return look;
  const record = m as unknown as Record<string, unknown>;
  const keys = MATERIAL_VALUES.filter((k) => record[k] !== undefined);
  const kinds = new Uint8Array(keys.length);
  for (let i = 0; i < keys.length; i += 1) {
    const v = record[keys[i]!];
    if ((v as { isTexture?: boolean } | null | undefined)?.isTexture === true) kinds[i] = KIND_TEXTURE;
    else if (isValueLike(v)) kinds[i] = KIND_VALUE;
  }
  look = { material: m, keys, kinds, values: [], version: m.version, renderId: Number.NaN, stamp: 0 };
  pollMaterial(look);
  materialLooks.set(m, look);
  return look;
}

/** The material's values against its last look: true (and its stamp moved) when one changed. */
function pollMaterial(look: MaterialLook): boolean {
  const record = look.material as unknown as Record<string, unknown>;
  const keys = look.keys;
  const kinds = look.kinds;
  const out = look.values;
  let changed = look.version !== look.material.version;
  look.version = look.material.version;
  let at = 0;
  for (let i = 0; i < keys.length; i += 1) {
    const v = record[keys[i]!];
    const kind = kinds[i]!;
    if (kind === KIND_PRIMITIVE) {
      if (v === out[at]) {
        at += TEXTURE_FIELDS;
        continue;
      }
      if ((v as { isTexture?: boolean } | null | undefined)?.isTexture === true) {
        kinds[i] = KIND_TEXTURE;
        if (textureInto(v as THREE.Texture, out, at)) changed = true;
      } else if (isValueLike(v)) {
        kinds[i] = KIND_VALUE;
        out[at] = v.clone();
        changed = true;
      } else {
        out[at] = v;
        changed = true;
      }
    } else if (kind === KIND_VALUE) {
      const was = out[at];
      if (v !== null && typeof v === 'object' && was !== null && was !== undefined && v.constructor === was.constructor) {
        if (!(was as ValueLike).equals(v)) {
          (was as ValueLike).copy(v);
          changed = true;
        }
      } else if ((v as { isTexture?: boolean } | null | undefined)?.isTexture === true) {
        kinds[i] = KIND_TEXTURE;
        if (textureInto(v as THREE.Texture, out, at)) changed = true;
      } else if (isValueLike(v)) {
        out[at] = v.clone();
        changed = true;
      } else {
        kinds[i] = KIND_PRIMITIVE;
        out[at] = v;
        changed = true;
      }
    } else if ((v as { isTexture?: boolean } | null | undefined)?.isTexture === true) {
      if (textureInto(v as THREE.Texture, out, at)) changed = true;
    } else if (isValueLike(v)) {
      kinds[i] = KIND_VALUE;
      out[at] = v.clone();
      changed = true;
    } else {
      kinds[i] = KIND_PRIMITIVE;
      out[at] = v;
      changed = true;
    }
    at += TEXTURE_FIELDS;
  }
  if (changed) look.stamp += 1;
  return changed;
}

// ---- geometries

interface GeometryLook extends Look {
  readonly geometry: THREE.BufferGeometry;
  /** Per attribute: its buffer's identity and version, in the geometry's order; then the index's, then the draw range. */
  readonly seen: unknown[];
}

const geometryLooks = new WeakMap<THREE.BufferGeometry, GeometryLook>();

function geometryLookOf(g: THREE.BufferGeometry): GeometryLook {
  let look = geometryLooks.get(g);
  if (look === undefined) {
    look = { geometry: g, seen: [], renderId: Number.NaN, stamp: 0 };
    pollGeometry(look);
    geometryLooks.set(g, look);
  }
  return look;
}

function pollGeometry(look: GeometryLook): boolean {
  const g = look.geometry;
  const seen = look.seen;
  let at = 0;
  let changed = false;
  for (const name in g.attributes) {
    const a = g.attributes[name]!;
    const data = (a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute === true ? (a as THREE.InterleavedBufferAttribute).data : (a as THREE.BufferAttribute);
    const ver = data.version;
    if (seen[at] !== data) { seen[at] = data; changed = true; }
    at += 1;
    if (seen[at] !== ver) { seen[at] = ver; changed = true; }
    at += 1;
  }
  const idx = g.index;
  const idxVer = idx?.version ?? -1;
  const start = g.drawRange.start;
  const count = g.drawRange.count;
  if (seen[at] !== idx) { seen[at] = idx; changed = true; }
  at += 1;
  if (seen[at] !== idxVer) { seen[at] = idxVer; changed = true; }
  at += 1;
  if (seen[at] !== start) { seen[at] = start; changed = true; }
  at += 1;
  if (seen[at] !== count) { seen[at] = count; changed = true; }
  at += 1;
  if (seen.length !== at) {
    seen.length = at;
    changed = true;
  }
  if (changed) look.stamp += 1;
  return changed;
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
function lightsStamp(node: StaticDraw['lightsNode'], renderId: number): number {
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

/** The scene's environment as three's compare reads it (texture, its version, intensity, rotation). */
function environmentStamp(scene: THREE.Scene, renderId: number): number {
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
  material: MaterialLook;
  materialStamp: number;
  geometry: GeometryLook;
  geometryStamp: number;
  lights: number;
  environment: number;
  width: number;
  height: number;
  /** One more full refresh is owed (a change under a motion target). */
  again: boolean;
}

const drawn = new WeakMap<object, Drawn>();

/** The draw against its record (brought up to date): true when something three no longer compares changed. */
function changedSince(rec: Drawn, d: StaticDraw, renderId: number): boolean {
  let changed = false;
  const w = d.object.matrixWorld.elements;
  for (let i = 0; i < 16; i += 1) {
    if (rec.world[i] === w[i]) continue;
    rec.world[i] = w[i]!;
    changed = true;
  }
  if (rec.material.material !== d.material) {
    rec.material = materialLookOf(d.material);
    changed = true;
  }
  const at = pollMark(renderId);
  const m = rec.material;
  if (m.renderId !== at) {
    m.renderId = at;
    pollMaterial(m);
  }
  if (rec.materialStamp !== m.stamp) {
    rec.materialStamp = m.stamp;
    changed = true;
  }
  if (rec.geometry.geometry !== d.geometry) {
    rec.geometry = geometryLookOf(d.geometry);
    changed = true;
  }
  const g = rec.geometry;
  if (g.renderId !== at) {
    g.renderId = at;
    pollGeometry(g);
  }
  if (rec.geometryStamp !== g.stamp) {
    rec.geometryStamp = g.stamp;
    changed = true;
  }
  const lights = lightsStamp(d.lightsNode, renderId);
  const environment = environmentStamp(d.scene, renderId);
  if (rec.lights !== lights || rec.environment !== environment || rec.width !== d.context.width || rec.height !== d.context.height) {
    rec.lights = lights;
    rec.environment = environment;
    rec.width = d.context.width;
    rec.height = d.context.height;
    changed = true;
  }
  return changed;
}

/**
 * The `static-draws` refresh rule for a build of set draws: three's answer, or a full refresh when a static draw's
 * world, material values, geometry buffers, lights' shadow maps, environment or target size changed since its last
 * pass (and in its next pass too under a motion target). A draw not static keeps three's answer.
 */
export function refreshStaticDraw(base: NeedsRefresh): NeedsRefresh {
  const FULL = RenderObjectRefreshType.FULL;
  return (renderObject, frame) => {
    const refresh = base(renderObject, frame);
    if (renderObject.object.static !== true) return refresh;
    const d = renderObject as StaticDraw;
    const f = frame as DrawFrame;
    let rec = drawn.get(renderObject);
    if (rec === undefined) {
      const material = materialLookOf(d.material);
      const geometry = geometryLookOf(d.geometry);
      rec = { world: Float64Array.from(d.object.matrixWorld.elements), material, materialStamp: material.stamp, geometry, geometryStamp: geometry.stamp, lights: lightsStamp(d.lightsNode, f.renderId), environment: environmentStamp(d.scene, f.renderId), width: d.context.width, height: d.context.height, again: false };
      drawn.set(renderObject, rec);
      return refresh;
    }
    const owed = rec.again;
    rec.again = false;
    const changed = changedSince(rec, d, f.renderId);
    // three's own full answer is followed by the motion vectors' one more; a change only this rule saw is followed here.
    if (changed && refresh !== FULL && f.renderer.getMRT()?.has(MOTION_TARGET) === true) rec.again = true;
    return changed || owed ? FULL : refresh;
  };
}
