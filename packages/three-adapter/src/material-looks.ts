/**
 * What a material's values are, looked at once a frame for all the draws that wear it: whoever keeps something made of
 * them (a draw's uniforms, `static-draws.ts` and `kept-draws.ts`; a copy of the values, `material-variant.ts`) asks for
 * a number that is another one once one of them is.
 *
 * Which values: those three's observer compares for a refresh, a texture's own among them (its version, how often it was
 * disposed, where the material looks into it), and the material's version. A plain standard material's are compared field
 * by field, any other's by the names it has.
 */
import { frameTurns, RESTLESS_FRAMES } from '@thirdlight/shared';
import type * as THREE from 'three';

import { textureDisposals, textureRecord, type TextureRecord } from './texture-disposals';

/** A shared value's look: polled once a frame (or a render, below), its stamp moved when it changed. */
export interface Look {
  /** The frame or render it was last polled in ({@link pollMark}; lights and environment: the render). */
  renderId: number;
  stamp: number;
}

/** Drawn frames per renderer (or global fallback when called without a renderer). */
const rendererFrames = new WeakMap<object, number>();
let globalFrames = 0;
let lastRenderer: object | null = null;
let lastFrame = 0;

/**
 * A frame is drawn (the adapter's frame driver, before its passes): the materials and geometries static draws wear are
 * looked at once in it, whatever number of passes draws them. A value written between two passes of a frame is seen
 * in the next frame.
 */
export function staticDrawsFrame(renderer?: object): void {
  if (renderer !== undefined) {
    // (From the second on: -1 is nobody's mark.)
    const next = (rendererFrames.get(renderer) ?? 1) + 1;
    rendererFrames.set(renderer, next);
    lastRenderer = renderer;
    lastFrame = next;
  } else {
    globalFrames += 1;
  }
}

/** When a material's or geometry's look is due again: the frame, or the render without a frame driver. */
export const pollMark = (renderer: object, renderId: number): number => {
  const f = renderer === lastRenderer ? lastFrame : (rendererFrames.get(renderer) ?? globalFrames);
  return f > 0 ? -f : renderId;
};

/** How often `t` was disposed so far. */
export function disposalsOf(t: THREE.Texture): number {
  return textureRecord(t).count;
}

/** A texture's look cached on its record, polled at most once per frame for all slots and materials sharing it. */
interface TextureLook {
  at: number;
  stamp: number;
  disp: number;
  ver: number;
  ox: number;
  oy: number;
  rx: number;
  ry: number;
  cx: number;
  cy: number;
  rot: number;
  m0: number;
  m1: number;
  m2: number;
  m3: number;
  m4: number;
  m5: number;
  m6: number;
  m7: number;
  m8: number;
}

/** A texture's look as compared per slot: identity, shared record, last seen disposal count, and stamp. */
interface TextureSlot {
  tex: THREE.Texture;
  record: TextureRecord;
  look: TextureLook;
  disp: number;
  stamp: number;
}

function textureStampAt(t: THREE.Texture, record: TextureRecord, at: number): number {
  let tl = record.look as TextureLook | undefined;
  if (tl === undefined) {
    const e = t.matrix.elements;
    tl = {
      at,
      stamp: 0,
      disp: record.count,
      ver: t.version - record.exchanges,
      ox: t.offset.x,
      oy: t.offset.y,
      rx: t.repeat.x,
      ry: t.repeat.y,
      cx: t.center.x,
      cy: t.center.y,
      rot: t.rotation,
      m0: e[0]!,
      m1: e[1]!,
      m2: e[2]!,
      m3: e[3]!,
      m4: e[4]!,
      m5: e[5]!,
      m6: e[6]!,
      m7: e[7]!,
      m8: e[8]!,
    };
    record.look = tl;
    return 0;
  }
  if (tl.at === at && tl.disp === record.count) return tl.stamp;
  tl.at = at;
  const disp = record.count;
  const ver = t.version - record.exchanges;
  const off = t.offset;
  const rep = t.repeat;
  const ctr = t.center;
  const rot = t.rotation;
  const e = t.matrix.elements;
  if (
    tl.ver !== ver ||
    tl.disp !== disp ||
    tl.ox !== off.x ||
    tl.oy !== off.y ||
    tl.rx !== rep.x ||
    tl.ry !== rep.y ||
    tl.cx !== ctr.x ||
    tl.cy !== ctr.y ||
    tl.rot !== rot ||
    tl.m0 !== e[0] ||
    tl.m1 !== e[1] ||
    tl.m2 !== e[2] ||
    tl.m3 !== e[3] ||
    tl.m4 !== e[4] ||
    tl.m5 !== e[5] ||
    tl.m6 !== e[6] ||
    tl.m7 !== e[7] ||
    tl.m8 !== e[8]
  ) {
    tl.disp = disp;
    tl.ver = ver;
    tl.ox = off.x;
    tl.oy = off.y;
    tl.rx = rep.x;
    tl.ry = rep.y;
    tl.cx = ctr.x;
    tl.cy = ctr.y;
    tl.rot = rot;
    tl.m0 = e[0]!;
    tl.m1 = e[1]!;
    tl.m2 = e[2]!;
    tl.m3 = e[3]!;
    tl.m4 = e[4]!;
    tl.m5 = e[5]!;
    tl.m6 = e[6]!;
    tl.m7 = e[7]!;
    tl.m8 = e[8]!;
    tl.stamp += 1;
  }
  return tl.stamp;
}

function makeTextureSlot(t: THREE.Texture, at: number): TextureSlot {
  const record = textureRecord(t);
  const stamp = textureStampAt(t, record, at);
  return { tex: t, record, look: record.look as TextureLook, disp: record.count, stamp };
}

function pollTextureSlot(slot: TextureSlot, t: THREE.Texture, at: number): boolean {
  if (slot.tex !== t) {
    const record = textureRecord(t);
    const stamp = textureStampAt(t, record, at);
    slot.tex = t;
    slot.record = record;
    slot.look = record.look as TextureLook;
    slot.disp = record.count;
    slot.stamp = stamp;
    return true;
  }
  const rec = slot.record;
  slot.disp = rec.count;
  const tl = slot.look;
  if (tl.at === at && tl.disp === rec.count) {
    if (slot.stamp === tl.stamp) return false;
    slot.stamp = tl.stamp;
    return true;
  }
  const stamp = textureStampAt(t, rec, at);
  if (slot.stamp === stamp) return false;
  slot.stamp = stamp;
  return true;
}

function anyDisposed(look: MaterialLook): boolean {
  const s = look.std;
  if (s !== null) {
    if (
      (s.map !== null && s.map.record.count !== s.map.disp) ||
      (s.metalnessMap !== null && s.metalnessMap.record.count !== s.metalnessMap.disp) ||
      (s.normalMap !== null && s.normalMap.record.count !== s.normalMap.disp) ||
      (s.roughnessMap !== null && s.roughnessMap.record.count !== s.roughnessMap.disp)
    ) return true;
    if (!s.hasExtraMaps) return false;
    return (
      (s.alphaMap !== null && s.alphaMap.record.count !== s.alphaMap.disp) ||
      (s.aoMap !== null && s.aoMap.record.count !== s.aoMap.disp) ||
      (s.bumpMap !== null && s.bumpMap.record.count !== s.bumpMap.disp) ||
      (s.displacementMap !== null && s.displacementMap.record.count !== s.displacementMap.disp) ||
      (s.emissiveMap !== null && s.emissiveMap.record.count !== s.emissiveMap.disp) ||
      (s.envMap !== null && s.envMap.record.count !== s.envMap.disp) ||
      (s.lightMap !== null && s.lightMap.record.count !== s.lightMap.disp)
    );
  }
  const slots = look.texSlots;
  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i]!;
    if (slot.record.count !== slot.disp) return true;
  }
  return false;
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

type StandardMaterialFields = THREE.MeshStandardMaterial;

interface StandardMaterialState {
  alphaTest: number;
  aoMapIntensity: number;
  bumpScale: number;
  displacementBias: number;
  displacementScale: number;
  emissiveIntensity: number;
  envMapIntensity: number;
  lightMapIntensity: number;
  metalness: number;
  opacity: number;
  roughness: number;
  wireframe: boolean;
  colorR: number;
  colorG: number;
  colorB: number;
  emissiveR: number;
  emissiveG: number;
  emissiveB: number;
  normalScaleX: number;
  normalScaleY: number;
  envRotX: number;
  envRotY: number;
  envRotZ: number;
  envRotOrder: string;
  hasExtraMaps: boolean;
  alphaMap: TextureSlot | null;
  aoMap: TextureSlot | null;
  bumpMap: TextureSlot | null;
  displacementMap: TextureSlot | null;
  emissiveMap: TextureSlot | null;
  envMap: TextureSlot | null;
  lightMap: TextureSlot | null;
  map: TextureSlot | null;
  metalnessMap: TextureSlot | null;
  normalMap: TextureSlot | null;
  roughnessMap: TextureSlot | null;
}

function isPlainStandardMaterial(m: THREE.Material): m is StandardMaterialFields {
  const f = m as { isMeshStandardMaterial?: boolean; isMeshPhysicalMaterial?: boolean };
  return f.isMeshStandardMaterial === true && f.isMeshPhysicalMaterial !== true;
}

function makeStandardState(m: StandardMaterialFields, at: number): StandardMaterialState {
  return {
    alphaTest: m.alphaTest,
    aoMapIntensity: m.aoMapIntensity,
    bumpScale: m.bumpScale,
    displacementBias: m.displacementBias,
    displacementScale: m.displacementScale,
    emissiveIntensity: m.emissiveIntensity,
    envMapIntensity: m.envMapIntensity,
    lightMapIntensity: m.lightMapIntensity,
    metalness: m.metalness,
    opacity: m.opacity,
    roughness: m.roughness,
    wireframe: m.wireframe,
    colorR: m.color.r,
    colorG: m.color.g,
    colorB: m.color.b,
    emissiveR: m.emissive.r,
    emissiveG: m.emissive.g,
    emissiveB: m.emissive.b,
    normalScaleX: m.normalScale.x,
    normalScaleY: m.normalScale.y,
    envRotX: m.envMapRotation.x,
    envRotY: m.envMapRotation.y,
    envRotZ: m.envMapRotation.z,
    envRotOrder: m.envMapRotation.order,
    hasExtraMaps: m.alphaMap !== null || m.aoMap !== null || m.bumpMap !== null || m.displacementMap !== null || m.emissiveMap !== null || m.envMap !== null || m.lightMap !== null,
    alphaMap: m.alphaMap !== null ? makeTextureSlot(m.alphaMap, at) : null,
    aoMap: m.aoMap !== null ? makeTextureSlot(m.aoMap, at) : null,
    bumpMap: m.bumpMap !== null ? makeTextureSlot(m.bumpMap, at) : null,
    displacementMap: m.displacementMap !== null ? makeTextureSlot(m.displacementMap, at) : null,
    emissiveMap: m.emissiveMap !== null ? makeTextureSlot(m.emissiveMap, at) : null,
    envMap: m.envMap !== null ? makeTextureSlot(m.envMap, at) : null,
    lightMap: m.lightMap !== null ? makeTextureSlot(m.lightMap, at) : null,
    map: m.map !== null ? makeTextureSlot(m.map, at) : null,
    metalnessMap: m.metalnessMap !== null ? makeTextureSlot(m.metalnessMap, at) : null,
    normalMap: m.normalMap !== null ? makeTextureSlot(m.normalMap, at) : null,
    roughnessMap: m.roughnessMap !== null ? makeTextureSlot(m.roughnessMap, at) : null,
  };
}

function pollStandardMaterial(m: StandardMaterialFields, s: StandardMaterialState, at: number): boolean {
  let changed = false;
  const col = m.color;
  const em = m.emissive;
  const ns = m.normalScale;
  const er = m.envMapRotation;
  if (
    s.alphaTest !== m.alphaTest ||
    s.aoMapIntensity !== m.aoMapIntensity ||
    s.bumpScale !== m.bumpScale ||
    s.displacementBias !== m.displacementBias ||
    s.displacementScale !== m.displacementScale ||
    s.emissiveIntensity !== m.emissiveIntensity ||
    s.envMapIntensity !== m.envMapIntensity ||
    s.lightMapIntensity !== m.lightMapIntensity ||
    s.metalness !== m.metalness ||
    s.opacity !== m.opacity ||
    s.roughness !== m.roughness ||
    s.wireframe !== m.wireframe ||
    s.colorR !== col.r ||
    s.colorG !== col.g ||
    s.colorB !== col.b ||
    s.emissiveR !== em.r ||
    s.emissiveG !== em.g ||
    s.emissiveB !== em.b ||
    s.normalScaleX !== ns.x ||
    s.normalScaleY !== ns.y ||
    s.envRotX !== er.x ||
    s.envRotY !== er.y ||
    s.envRotZ !== er.z ||
    s.envRotOrder !== er.order
  ) {
    s.alphaTest = m.alphaTest;
    s.aoMapIntensity = m.aoMapIntensity;
    s.bumpScale = m.bumpScale;
    s.displacementBias = m.displacementBias;
    s.displacementScale = m.displacementScale;
    s.emissiveIntensity = m.emissiveIntensity;
    s.envMapIntensity = m.envMapIntensity;
    s.lightMapIntensity = m.lightMapIntensity;
    s.metalness = m.metalness;
    s.opacity = m.opacity;
    s.roughness = m.roughness;
    s.wireframe = m.wireframe;
    s.colorR = col.r;
    s.colorG = col.g;
    s.colorB = col.b;
    s.emissiveR = em.r;
    s.emissiveG = em.g;
    s.emissiveB = em.b;
    s.normalScaleX = ns.x;
    s.normalScaleY = ns.y;
    s.envRotX = er.x;
    s.envRotY = er.y;
    s.envRotZ = er.z;
    s.envRotOrder = er.order;
    changed = true;
  }
  let t: THREE.Texture | null;
  if (s.hasExtraMaps || m.alphaMap !== null || m.aoMap !== null || m.bumpMap !== null || m.displacementMap !== null || m.emissiveMap !== null || m.envMap !== null || m.lightMap !== null) {
    t = m.alphaMap;
    if (s.alphaMap !== null || t !== null) {
      if (t === null) { s.alphaMap = null; changed = true; }
      else if (s.alphaMap === null) { s.alphaMap = makeTextureSlot(t, at); changed = true; }
      else if (pollTextureSlot(s.alphaMap, t, at)) changed = true;
    }
    t = m.aoMap;
    if (s.aoMap !== null || t !== null) {
      if (t === null) { s.aoMap = null; changed = true; }
      else if (s.aoMap === null) { s.aoMap = makeTextureSlot(t, at); changed = true; }
      else if (pollTextureSlot(s.aoMap, t, at)) changed = true;
    }
    t = m.bumpMap;
    if (s.bumpMap !== null || t !== null) {
      if (t === null) { s.bumpMap = null; changed = true; }
      else if (s.bumpMap === null) { s.bumpMap = makeTextureSlot(t, at); changed = true; }
      else if (pollTextureSlot(s.bumpMap, t, at)) changed = true;
    }
    t = m.displacementMap;
    if (s.displacementMap !== null || t !== null) {
      if (t === null) { s.displacementMap = null; changed = true; }
      else if (s.displacementMap === null) { s.displacementMap = makeTextureSlot(t, at); changed = true; }
      else if (pollTextureSlot(s.displacementMap, t, at)) changed = true;
    }
    t = m.emissiveMap;
    if (s.emissiveMap !== null || t !== null) {
      if (t === null) { s.emissiveMap = null; changed = true; }
      else if (s.emissiveMap === null) { s.emissiveMap = makeTextureSlot(t, at); changed = true; }
      else if (pollTextureSlot(s.emissiveMap, t, at)) changed = true;
    }
    t = m.envMap;
    if (s.envMap !== null || t !== null) {
      if (t === null) { s.envMap = null; changed = true; }
      else if (s.envMap === null) { s.envMap = makeTextureSlot(t, at); changed = true; }
      else if (pollTextureSlot(s.envMap, t, at)) changed = true;
    }
    t = m.lightMap;
    if (s.lightMap !== null || t !== null) {
      if (t === null) { s.lightMap = null; changed = true; }
      else if (s.lightMap === null) { s.lightMap = makeTextureSlot(t, at); changed = true; }
      else if (pollTextureSlot(s.lightMap, t, at)) changed = true;
    }
    s.hasExtraMaps = s.alphaMap !== null || s.aoMap !== null || s.bumpMap !== null || s.displacementMap !== null || s.emissiveMap !== null || s.envMap !== null || s.lightMap !== null;
  }
  t = m.map;
  if (s.map !== null || t !== null) {
    if (t === null) { s.map = null; changed = true; }
    else if (s.map === null) { s.map = makeTextureSlot(t, at); changed = true; }
    else if (pollTextureSlot(s.map, t, at)) changed = true;
  }
  t = m.metalnessMap;
  if (s.metalnessMap !== null || t !== null) {
    if (t === null) { s.metalnessMap = null; changed = true; }
    else if (s.metalnessMap === null) { s.metalnessMap = makeTextureSlot(t, at); changed = true; }
    else if (pollTextureSlot(s.metalnessMap, t, at)) changed = true;
  }
  t = m.normalMap;
  if (s.normalMap !== null || t !== null) {
    if (t === null) { s.normalMap = null; changed = true; }
    else if (s.normalMap === null) { s.normalMap = makeTextureSlot(t, at); changed = true; }
    else if (pollTextureSlot(s.normalMap, t, at)) changed = true;
  }
  t = m.roughnessMap;
  if (s.roughnessMap !== null || t !== null) {
    if (t === null) { s.roughnessMap = null; changed = true; }
    else if (s.roughnessMap === null) { s.roughnessMap = makeTextureSlot(t, at); changed = true; }
    else if (pollTextureSlot(s.roughnessMap, t, at)) changed = true;
  }
  return changed;
}

interface DrawFields {
  side: THREE.Side;
  transparent: boolean;
  visible: boolean;
  blending: THREE.Blending;
  depthTest: boolean;
  depthWrite: boolean;
  depthFunc: THREE.DepthModes;
  colorWrite: boolean;
  polygonOffset: boolean;
  polygonOffsetFactor: number;
  polygonOffsetUnits: number;
}

/** A material's values as they are looked at once a frame ({@link materialStamp}). */
export interface MaterialLook extends Look {
  readonly material: THREE.Material;
  /** Direct typed state for plain MeshStandardMaterial / MeshStandardNodeMaterial (null: generic partitioned path). */
  readonly std: StandardMaterialState | null;
  /** Partitioned material properties so steady polls run tight monomorphic loops with zero WeakMap lookups. */
  readonly primKeys: string[];
  readonly primVals: unknown[];
  readonly valKeys: string[];
  readonly valCopies: ValueLike[];
  readonly texKeys: string[];
  readonly texSlots: TextureSlot[];
  /** Draw-state fields shared across variants of this material (`materialDrawStampAt`). */
  draw: DrawFields | null;
  drawAt: number;
  drawStamp: number;
  version: number;
  /** How often another's values had been copied onto it when it was looked at ({@link COPIES_KEY}; undefined: its own). */
  copies: number | undefined;
  /** The frames it is looked at in without waiting for its turn: it changed not long ago. */
  restless: number;
  /** {@link textureDisposals} when it was looked at. */
  disposals: number;
}

/**
 * On a material whose values are another's (`material-variant.ts`): how often they were copied onto it. Nothing of it
 * changes from one copy to the next, and it is looked at once after each.
 */
export const COPIES_KEY = '_tlCopies';

interface MatLookCarrier extends THREE.Material {
  _tlMatLook?: MaterialLook;
}

const materialLooks = new WeakMap<THREE.Material, MaterialLook>();

function pushProperty(look: MaterialLook, key: string, v: unknown, at: number): void {
  if ((v as { isTexture?: boolean } | null | undefined)?.isTexture === true) {
    look.texKeys.push(key);
    look.texSlots.push(makeTextureSlot(v as THREE.Texture, at));
  } else if (isValueLike(v)) {
    look.valKeys.push(key);
    look.valCopies.push(v.clone());
  } else {
    look.primKeys.push(key);
    look.primVals.push(v);
  }
}

export function materialLookOf(m: THREE.Material): MaterialLook {
  let look = (m as MatLookCarrier)._tlMatLook;
  if (look !== undefined) return look;
  look = materialLooks.get(m);
  if (look !== undefined) {
    (m as MatLookCarrier)._tlMatLook = look;
    return look;
  }
  if (isPlainStandardMaterial(m)) {
    look = {
      material: m,
      std: makeStandardState(m, Number.NaN),
      primKeys: [],
      primVals: [],
      valKeys: [],
      valCopies: [],
      texKeys: [],
      texSlots: [],
      draw: null,
      drawAt: Number.NaN,
      drawStamp: 0,
      version: m.version,
      renderId: Number.NaN,
      stamp: 0,
      copies: undefined,
      restless: 0,
      disposals: textureDisposals(),
    };
    materialLooks.set(m, look);
    (m as MatLookCarrier)._tlMatLook = look;
    return look;
  }
  const record = m as unknown as Record<string, unknown>;
  look = {
    material: m,
    std: null,
    primKeys: [],
    primVals: [],
    valKeys: [],
    valCopies: [],
    texKeys: [],
    texSlots: [],
    draw: null,
    drawAt: Number.NaN,
    drawStamp: 0,
    version: m.version,
    renderId: Number.NaN,
    stamp: 0,
    copies: undefined,
    restless: 0,
    disposals: textureDisposals(),
  };
  for (let i = 0; i < MATERIAL_VALUES.length; i += 1) {
    const k = MATERIAL_VALUES[i]!;
    const v = record[k];
    if (v !== undefined) pushProperty(look, k, v, Number.NaN);
  }
  materialLooks.set(m, look);
  (m as MatLookCarrier)._tlMatLook = look;
  return look;
}

/** The material's values against its last look: true (and its stamp moved) when one changed. */
function pollMaterial(look: MaterialLook, at: number): boolean {
  let changed = look.version !== look.material.version;
  look.version = look.material.version;
  const std = look.std;
  if (std !== null) {
    if (pollStandardMaterial(look.material as StandardMaterialFields, std, at)) changed = true;
    if (changed) look.stamp += 1;
    return changed;
  }
  const record = look.material as unknown as Record<string, unknown>;
  const primKeys = look.primKeys;
  const primVals = look.primVals;
  const valKeys = look.valKeys;
  const valCopies = look.valCopies;
  const texKeys = look.texKeys;
  const texSlots = look.texSlots;

  // Snapshot lengths and walk backward so removing a reclassified key neither skips items nor revisits pushed ones.
  const pLen = primKeys.length;
  const vLen = valKeys.length;
  const tLen = texKeys.length;

  for (let i = pLen - 1; i >= 0; i -= 1) {
    const k = primKeys[i]!;
    const v = record[k];
    if (v === primVals[i]) continue;
    changed = true;
    if ((v as { isTexture?: boolean } | null | undefined)?.isTexture === true || isValueLike(v)) {
      primKeys.splice(i, 1);
      primVals.splice(i, 1);
      pushProperty(look, k, v, at);
    } else {
      primVals[i] = v;
    }
  }

  for (let i = vLen - 1; i >= 0; i -= 1) {
    const k = valKeys[i]!;
    const v = record[k];
    const was = valCopies[i]!;
    if (v !== null && typeof v === 'object' && v.constructor === was.constructor) {
      if (!was.equals(v)) {
        was.copy(v);
        changed = true;
      }
      continue;
    }
    changed = true;
    if (isValueLike(v)) {
      valCopies[i] = v.clone();
    } else {
      valKeys.splice(i, 1);
      valCopies.splice(i, 1);
      pushProperty(look, k, v, at);
    }
  }

  for (let i = tLen - 1; i >= 0; i -= 1) {
    const k = texKeys[i]!;
    const v = record[k];
    if ((v as { isTexture?: boolean } | null | undefined)?.isTexture === true) {
      if (pollTextureSlot(texSlots[i]!, v as THREE.Texture, at)) changed = true;
      continue;
    }
    changed = true;
    texKeys.splice(i, 1);
    texSlots.splice(i, 1);
    pushProperty(look, k, v, at);
  }

  if (changed) look.stamp += 1;
  return changed;
}

/** A number that is another one once `look`'s material has other values than it was last looked at with. */
export function materialStamp(look: MaterialLook, renderer: object, renderId: number): number {
  return materialStampAt(look, pollMark(renderer, renderId));
}

/**
 * The same at the frame or the render `at` ({@link pollMark}). A material that rests has its turn (`frame-turns.ts`): on
 * a fast display it is seen a frame or two late that it changed, and from then on in every frame. That a texture went is
 * seen at once, whoever wore it.
 */
export function materialStampAt(look: MaterialLook, at: number): number {
  if (look.renderId !== at) {
    look.renderId = at;
    const copies = (look.material as { [COPIES_KEY]?: number })[COPIES_KEY];
    if (copies === undefined) {
      const disposals = textureDisposals();
      if (look.restless > 0 || frameTurns.has(look.material.id)) {
        look.copies = copies;
        look.disposals = disposals;
        look.restless = pollMaterial(look, at) ? RESTLESS_FRAMES : Math.max(0, look.restless - 1);
      } else if (look.disposals !== disposals) {
        look.disposals = disposals;
        if (anyDisposed(look)) {
          look.restless = pollMaterial(look, at) ? RESTLESS_FRAMES : Math.max(0, look.restless - 1);
        }
      }
    } else if (copies !== look.copies) {
      look.copies = copies;
      look.disposals = textureDisposals();
      look.restless = pollMaterial(look, at) ? RESTLESS_FRAMES : Math.max(0, look.restless - 1);
    }
  }
  return look.stamp;
}

/** A number that moves whenever any of a material's draw-state fields changed, checked at most once per `at` (or always when `at === -1`). */
export function materialDrawStampAt(look: MaterialLook, at: number): number {
  const d = look.draw;
  if (d !== null && at !== -1 && look.drawAt === at) return look.drawStamp;
  const m = look.material;
  if (d === null) {
    look.draw = {
      side: m.side,
      transparent: m.transparent,
      visible: m.visible,
      blending: m.blending,
      depthTest: m.depthTest,
      depthWrite: m.depthWrite,
      depthFunc: m.depthFunc,
      colorWrite: m.colorWrite,
      polygonOffset: m.polygonOffset,
      polygonOffsetFactor: m.polygonOffsetFactor,
      polygonOffsetUnits: m.polygonOffsetUnits,
    };
    if (at !== -1) look.drawAt = at;
    return look.drawStamp;
  }
  if (
    d.side !== m.side ||
    d.transparent !== m.transparent ||
    d.visible !== m.visible ||
    d.blending !== m.blending ||
    d.depthTest !== m.depthTest ||
    d.depthWrite !== m.depthWrite ||
    d.depthFunc !== m.depthFunc ||
    d.colorWrite !== m.colorWrite ||
    d.polygonOffset !== m.polygonOffset ||
    d.polygonOffsetFactor !== m.polygonOffsetFactor ||
    d.polygonOffsetUnits !== m.polygonOffsetUnits
  ) {
    d.side = m.side;
    d.transparent = m.transparent;
    d.visible = m.visible;
    d.blending = m.blending;
    d.depthTest = m.depthTest;
    d.depthWrite = m.depthWrite;
    d.depthFunc = m.depthFunc;
    d.colorWrite = m.colorWrite;
    d.polygonOffset = m.polygonOffset;
    d.polygonOffsetFactor = m.polygonOffsetFactor;
    d.polygonOffsetUnits = m.polygonOffsetUnits;
    look.drawStamp += 1;
  }
  if (at !== -1) look.drawAt = at;
  return look.drawStamp;
}
