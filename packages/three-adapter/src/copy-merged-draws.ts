/**
 * Merged render objects for stored copies' rows (WebGPU `first-instance` path).
 *
 * Rows that share the complete group key — material instance, canonical vertex
 * layout, pool chunk, world frame, occlusion role, shadow class, near-shadow
 * flag, `receiveShadow`, layers mask, material `side`, and `renderOrder` — draw
 * through one `THREE.Mesh` on the pool chunk's shared `BufferGeometry`. Before
 * each pass, each active group refills its kept per-pass `indirectOffset` array
 * with the argument offsets of its listed member rows; empty groups are never
 * handed to three for that pass.
 *
 * Rows that bind anything per object outside the key and per-draw table (paint
 * streams, depth pyramid reads), multi-material meshes, transparent draws, and
 * unpooled rows remain individual render objects. When `mergedPath` is
 * `per-row`, no merged group objects are created or handed.
 */
import * as THREE from 'three';
import { DECAL_LAYERS_ALL } from '@thirdlight/project-model';
import type { IndirectStorageBufferAttribute } from 'three/webgpu';

import { STATIC_ARGS_POOLED, STATIC_ARGS_STRIDE } from './copy-draw-table';
import { COPY_POOL_CHUNK_KEY, type CopyGeometryChunk } from './copy-geometry-pool';
import type { CopyRow } from './copy-rows';
import { COPY_MERGED_GROUP_KEY, COPY_ROW_KEY, COPY_ROW_TINT_KEY, COPY_ROWS_ATTRIBUTE, rowsPlacement, type CopyRowDraw, type CopyRowPools } from './copy-rows-draw';
import { SHARED_ROWS_KEY } from './copy-share';
import { COVER_DRAW_KEY } from './cover-gpu';
import { disposeSharingGeometry } from './dispose';
import { SET_UP_AGAIN_KEY } from './draw-hooks';
import { STAND_INS_KEY } from './first-draws';
import { INSTANCE_SET_KEY } from './instancing';
import { SHARED_MATERIAL_KEY } from './node-materials';
import type { CopyRowBinding } from './occlusion-instances';
import type { CopyMergedPath } from './occlusion-instances-rule';
import { DECAL_LAYERS_KEY } from './projected-decals';
import { FIXED_ORIGIN_WORLD_KEY, markStaticDraw } from './static-draws';
import { dropMark } from './user-marks';
import { PAINT_COPIES_KEY, PAINT_STREAM_KEY } from './vertex-paint-draw';
import { restTurns } from './view-cull';

export { COPY_MERGED_GROUP_KEY };

/** World key shared by model shares whose holder sits at the origin. */
export const SHARED_ORIGIN_WORLD_KEY = 'origin';

/** Occlusion pass role of a copy row. */
export type CopyOcclusionRole = 'first' | 'both' | 'second';

/** Shadow casting classification of a copy row. */
export type CopyShadowClass = 'static' | 'moving' | 'none';

/** Pass for which merged indirect offsets are gathered. */
export type CopyMergedPass = 'first' | 'second' | 'other' | 'static';

/** All fields that uniquely identify one merged render object group. */
export interface CopyMergedGroupKey {
  readonly materialId: number;
  readonly materialUuid: string;
  readonly colorMerged: boolean;
  readonly materialKey: string;
  readonly layoutKey: string;
  readonly chunkId: number;
  readonly worldKey: string;
  readonly occlusionRole: CopyOcclusionRole;
  readonly shadowClass: CopyShadowClass;
  readonly nearShadow: boolean;
  readonly receiveShadow: boolean;
  readonly layersMask: number;
  readonly side: THREE.Side;
  readonly renderOrder: number;
}

const STATIC_ARGS_STRIDE_BYTES = STATIC_ARGS_STRIDE * 4;
const STATIC_ARGS_POOLED_BYTES = STATIC_ARGS_POOLED * 4;

/**
 * Indirect argument layout constants supplied by the culled-instance table. A group draws from its pool chunk's
 * buffers, so it takes each row's arguments from `argsPooled` on: those before it are the row's own mesh's.
 */
export interface CopyMergedArgsLayout {
  readonly argsStride: number;
  readonly argsPass: number;
  readonly argsOther: number;
  readonly argsPooled: number;
}

/** Pass-level state used when collecting offsets for all active groups. */
export interface CopyMergedCollectOptions extends CopyMergedArgsLayout {
  readonly ran: boolean;
  readonly ranEarly: boolean;
  readonly ranLate: boolean;
  readonly bothPasses: (row: CopyRow) => boolean;
  readonly isRowListed?: (row: CopyRow, pass: CopyMergedPass) => boolean;
}

/** Pass-level buffers and flags supplied when preparing a group for drawing. */
export interface CopyMergedPassContext {
  readonly argsBuffer: IndirectStorageBufferAttribute;
  readonly staticArgsBuffer: IndirectStorageBufferAttribute;
  readonly ranEarly: boolean;
  readonly ranLate: boolean;
}

/** What all groups are drawn with in a pass. */
interface PassSetUp {
  indirect: IndirectStorageBufferAttribute | null;
  readonly mode: number;
  useList: boolean;
}

const setUpWith = (mode: number): PassSetUp => ({ indirect: null, mode, useList: false });

let nextObjectId = 1;
const materialIds = new WeakMap<THREE.Material, number>();
const textureIds = new WeakMap<THREE.Texture, number>();
const worldIds = new WeakMap<object, number>();

function materialIdOf(material: THREE.Material): number {
  let id = materialIds.get(material);
  if (id === undefined) {
    id = nextObjectId++;
    materialIds.set(material, id);
  }
  return id;
}

function textureIdOf(texture: THREE.Texture | null | undefined): number {
  if (texture === null || texture === undefined) return 0;
  let id = textureIds.get(texture);
  if (id === undefined) {
    id = nextObjectId++;
    textureIds.set(texture, id);
  }
  return id;
}

function worldIdOf(world: THREE.Matrix4): number {
  let id = worldIds.get(world);
  if (id === undefined) {
    id = nextObjectId++;
    worldIds.set(world, id);
  }
  return id;
}

interface MaterialMergeState {
  stamp: number;
  eligible: boolean;
  baseVersion: number;
  colorVersion: number;
  baseKey: string;
  colorR: number;
  colorG: number;
  colorB: number;
  matVersion: number;
  map: THREE.Texture | null;
  normalMap: THREE.Texture | null;
  roughnessMap: THREE.Texture | null;
  metalnessMap: THREE.Texture | null;
  aoMap: THREE.Texture | null;
  emissiveMap: THREE.Texture | null;
  alphaMap: THREE.Texture | null;
  bumpMap: THREE.Texture | null;
  displacementMap: THREE.Texture | null;
  envMap: THREE.Texture | null;
  lightMap: THREE.Texture | null;
  roughness: number;
  metalness: number;
  emissiveR: number;
  emissiveG: number;
  emissiveB: number;
  emissiveIntensity: number;
  normalMapType: THREE.NormalMapTypes;
  normalScaleX: number;
  normalScaleY: number;
  bumpScale: number;
  aoMapIntensity: number;
  lightMapIntensity: number;
  displacementScale: number;
  displacementBias: number;
  envMapIntensity: number;
  envMapRotationX: number;
  envMapRotationY: number;
  envMapRotationZ: number;
  envMapRotationOrder: THREE.EulerOrder;
  alphaTest: number;
  alphaHash: boolean;
  alphaToCoverage: boolean;
  opacity: number;
  side: THREE.Side;
  shadowSide: THREE.Side | null;
  flatShading: boolean;
  vertexColors: boolean;
  fog: boolean;
  toneMapped: boolean;
  dithering: boolean;
  wireframe: boolean;
  depthTest: boolean;
  depthWrite: boolean;
  depthFunc: THREE.DepthModes;
  colorWrite: boolean;
  blending: THREE.Blending;
  blendSrc: THREE.BlendingSrcFactor | THREE.BlendingDstFactor;
  blendDst: THREE.BlendingDstFactor | THREE.BlendingSrcFactor;
  blendEquation: THREE.BlendingEquation;
  polygonOffset: boolean;
  polygonOffsetFactor: number;
  polygonOffsetUnits: number;
  forceSinglePass: boolean;
  premultipliedAlpha: boolean;
  stencilWrite: boolean;
  stencilFunc: THREE.StencilFunc;
  stencilRef: number;
  stencilWriteMask: number;
  stencilFuncMask: number;
  stencilFail: THREE.StencilOp;
  stencilZFail: THREE.StencilOp;
  stencilZPass: THREE.StencilOp;
  clipShadows: boolean;
  clipIntersection: boolean;
}

const materialMergeStates = new WeakMap<THREE.Material, MaterialMergeState>();
const DEFAULT_CUSTOM_PROGRAM_CACHE_KEY = THREE.Material.prototype.customProgramCacheKey;
const DEFAULT_ON_BEFORE_COMPILE = THREE.Material.prototype.onBeforeCompile;
const INELIGIBLE_MATERIAL_STATE: MaterialMergeState = makeMaterialMergeState();

function isColorMergeEligibleMaterial(mat: THREE.Material, knownStandard = false): mat is THREE.MeshStandardMaterial {
  if (!knownStandard) {
    if (mat.type !== 'MeshStandardMaterial') return false;
    if ((mat as { isNodeMaterial?: boolean }).isNodeMaterial === true) return false;
  }
  if (mat.customProgramCacheKey !== DEFAULT_CUSTOM_PROGRAM_CACHE_KEY) return false;
  if (mat.onBeforeCompile !== DEFAULT_ON_BEFORE_COMPILE) return false;
  if (mat.clippingPlanes !== null && mat.clippingPlanes !== undefined && mat.clippingPlanes.length > 0) return false;
  const ud = mat.userData;
  for (const key in ud) {
    if (key !== SHARED_MATERIAL_KEY && key !== 'gltfExtensions' && Object.prototype.hasOwnProperty.call(ud, key)) return false;
  }
  return true;
}

function makeMaterialMergeState(): MaterialMergeState {
  return {
    stamp: -2,
    eligible: false,
    baseVersion: 0,
    colorVersion: 0,
    baseKey: '',
    colorR: 1,
    colorG: 1,
    colorB: 1,
    matVersion: -1,
    map: null,
    normalMap: null,
    roughnessMap: null,
    metalnessMap: null,
    aoMap: null,
    emissiveMap: null,
    alphaMap: null,
    bumpMap: null,
    displacementMap: null,
    envMap: null,
    lightMap: null,
    roughness: 0,
    metalness: 0,
    emissiveR: 0,
    emissiveG: 0,
    emissiveB: 0,
    emissiveIntensity: 0,
    normalMapType: THREE.TangentSpaceNormalMap,
    normalScaleX: 1,
    normalScaleY: 1,
    bumpScale: 1,
    aoMapIntensity: 1,
    lightMapIntensity: 1,
    displacementScale: 1,
    displacementBias: 0,
    envMapIntensity: 1,
    envMapRotationX: 0,
    envMapRotationY: 0,
    envMapRotationZ: 0,
    envMapRotationOrder: 'XYZ',
    alphaTest: 0,
    alphaHash: false,
    alphaToCoverage: false,
    opacity: 1,
    side: THREE.FrontSide,
    shadowSide: null,
    flatShading: false,
    vertexColors: false,
    fog: true,
    toneMapped: true,
    dithering: false,
    wireframe: false,
    depthTest: true,
    depthWrite: true,
    depthFunc: THREE.LessEqualDepth,
    colorWrite: true,
    blending: THREE.NormalBlending,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendEquation: THREE.AddEquation,
    polygonOffset: false,
    polygonOffsetFactor: 0,
    polygonOffsetUnits: 0,
    forceSinglePass: false,
    premultipliedAlpha: false,
    stencilWrite: false,
    stencilFunc: THREE.AlwaysStencilFunc,
    stencilRef: 0,
    stencilWriteMask: 0xff,
    stencilFuncMask: 0xff,
    stencilFail: THREE.KeepStencilOp,
    stencilZFail: THREE.KeepStencilOp,
    stencilZPass: THREE.KeepStencilOp,
    clipShadows: false,
    clipIntersection: false,
  };
}

function buildStandardMaterialBaseKey(s: MaterialMergeState): string {
  return [
    'std',
    `t:${textureIdOf(s.map)},${textureIdOf(s.normalMap)},${textureIdOf(s.roughnessMap)},${textureIdOf(s.metalnessMap)},${textureIdOf(s.aoMap)},${textureIdOf(s.emissiveMap)},${textureIdOf(s.alphaMap)},${textureIdOf(s.bumpMap)},${textureIdOf(s.displacementMap)},${textureIdOf(s.envMap)},${textureIdOf(s.lightMap)}`,
    s.roughness,
    s.metalness,
    s.emissiveR,
    s.emissiveG,
    s.emissiveB,
    s.emissiveIntensity,
    s.normalMapType,
    s.normalScaleX,
    s.normalScaleY,
    s.bumpScale,
    s.aoMapIntensity,
    s.lightMapIntensity,
    s.displacementScale,
    s.displacementBias,
    s.envMapIntensity,
    s.envMapRotationX,
    s.envMapRotationY,
    s.envMapRotationZ,
    s.envMapRotationOrder,
    s.alphaTest,
    s.alphaHash ? 1 : 0,
    s.alphaToCoverage ? 1 : 0,
    s.opacity,
    s.side,
    s.shadowSide ?? 'n',
    s.flatShading ? 1 : 0,
    s.vertexColors ? 1 : 0,
    s.fog ? 1 : 0,
    s.toneMapped ? 1 : 0,
    s.dithering ? 1 : 0,
    s.wireframe ? 1 : 0,
    s.depthTest ? 1 : 0,
    s.depthWrite ? 1 : 0,
    s.depthFunc,
    s.colorWrite ? 1 : 0,
    s.blending,
    s.blendSrc,
    s.blendDst,
    s.blendEquation,
    s.polygonOffset ? 1 : 0,
    s.polygonOffsetFactor,
    s.polygonOffsetUnits,
    s.forceSinglePass ? 1 : 0,
    s.premultipliedAlpha ? 1 : 0,
    s.stencilWrite ? 1 : 0,
    s.stencilFunc,
    s.stencilRef,
    s.stencilWriteMask,
    s.stencilFuncMask,
    s.stencilFail,
    s.stencilZFail,
    s.stencilZPass,
    s.clipShadows ? 1 : 0,
    s.clipIntersection ? 1 : 0,
  ].join(',');
}

function pollMergeMaterial(mat: THREE.Material, stamp: number): MaterialMergeState {
  if (mat.type !== 'MeshStandardMaterial') return INELIGIBLE_MATERIAL_STATE;
  let state = materialMergeStates.get(mat);
  if (state === undefined) {
    state = makeMaterialMergeState();
    materialMergeStates.set(mat, state);
  }
  if (stamp >= 0 && state.stamp === stamp) return state;
  if (stamp >= 0) state.stamp = stamp;

  if (!isColorMergeEligibleMaterial(mat, state.eligible)) {
    if (state.eligible) {
      state.eligible = false;
      state.baseVersion = (state.baseVersion + 1) | 0;
      state.baseKey = '';
    }
    return state;
  }

  const c = mat.color;
  if (!(state.colorR === c.r && state.colorG === c.g && state.colorB === c.b)) {
    state.colorR = c.r;
    state.colorG = c.g;
    state.colorB = c.b;
    state.colorVersion = (state.colorVersion + 1) | 0;
  }

  const em = mat.emissive;
  const ns = mat.normalScale;
  const er = mat.envMapRotation;
  const sameNonColor =
    state.eligible &&
    state.matVersion === mat.version &&
    state.map === mat.map &&
    state.normalMap === mat.normalMap &&
    state.roughnessMap === mat.roughnessMap &&
    state.metalnessMap === mat.metalnessMap &&
    state.aoMap === mat.aoMap &&
    state.emissiveMap === mat.emissiveMap &&
    state.alphaMap === mat.alphaMap &&
    state.bumpMap === mat.bumpMap &&
    state.displacementMap === mat.displacementMap &&
    state.envMap === mat.envMap &&
    state.lightMap === mat.lightMap &&
    state.roughness === mat.roughness &&
    state.metalness === mat.metalness &&
    state.emissiveR === em.r &&
    state.emissiveG === em.g &&
    state.emissiveB === em.b &&
    state.emissiveIntensity === mat.emissiveIntensity &&
    state.normalMapType === mat.normalMapType &&
    state.normalScaleX === ns.x &&
    state.normalScaleY === ns.y &&
    state.bumpScale === mat.bumpScale &&
    state.aoMapIntensity === mat.aoMapIntensity &&
    state.lightMapIntensity === mat.lightMapIntensity &&
    state.displacementScale === mat.displacementScale &&
    state.displacementBias === mat.displacementBias &&
    state.envMapIntensity === mat.envMapIntensity &&
    state.envMapRotationX === er.x &&
    state.envMapRotationY === er.y &&
    state.envMapRotationZ === er.z &&
    state.envMapRotationOrder === er.order &&
    state.alphaTest === mat.alphaTest &&
    state.alphaHash === mat.alphaHash &&
    state.alphaToCoverage === mat.alphaToCoverage &&
    state.opacity === mat.opacity &&
    state.side === mat.side &&
    state.shadowSide === mat.shadowSide &&
    state.flatShading === mat.flatShading &&
    state.vertexColors === mat.vertexColors &&
    state.fog === mat.fog &&
    state.toneMapped === mat.toneMapped &&
    state.dithering === mat.dithering &&
    state.wireframe === mat.wireframe &&
    state.depthTest === mat.depthTest &&
    state.depthWrite === mat.depthWrite &&
    state.depthFunc === mat.depthFunc &&
    state.colorWrite === mat.colorWrite &&
    state.blending === mat.blending &&
    state.blendSrc === mat.blendSrc &&
    state.blendDst === mat.blendDst &&
    state.blendEquation === mat.blendEquation &&
    state.polygonOffset === mat.polygonOffset &&
    state.polygonOffsetFactor === mat.polygonOffsetFactor &&
    state.polygonOffsetUnits === mat.polygonOffsetUnits &&
    state.forceSinglePass === mat.forceSinglePass &&
    state.premultipliedAlpha === mat.premultipliedAlpha &&
    state.stencilWrite === mat.stencilWrite &&
    state.stencilFunc === mat.stencilFunc &&
    state.stencilRef === mat.stencilRef &&
    state.stencilWriteMask === mat.stencilWriteMask &&
    state.stencilFuncMask === mat.stencilFuncMask &&
    state.stencilFail === mat.stencilFail &&
    state.stencilZFail === mat.stencilZFail &&
    state.stencilZPass === mat.stencilZPass &&
    state.clipShadows === mat.clipShadows &&
    state.clipIntersection === mat.clipIntersection;
  if (sameNonColor) return state;

  state.eligible = true;
  state.matVersion = mat.version;
  state.map = mat.map;
  state.normalMap = mat.normalMap;
  state.roughnessMap = mat.roughnessMap;
  state.metalnessMap = mat.metalnessMap;
  state.aoMap = mat.aoMap;
  state.emissiveMap = mat.emissiveMap;
  state.alphaMap = mat.alphaMap;
  state.bumpMap = mat.bumpMap;
  state.displacementMap = mat.displacementMap;
  state.envMap = mat.envMap;
  state.lightMap = mat.lightMap;
  state.roughness = mat.roughness;
  state.metalness = mat.metalness;
  state.emissiveR = em.r;
  state.emissiveG = em.g;
  state.emissiveB = em.b;
  state.emissiveIntensity = mat.emissiveIntensity;
  state.normalMapType = mat.normalMapType;
  state.normalScaleX = ns.x;
  state.normalScaleY = ns.y;
  state.bumpScale = mat.bumpScale;
  state.aoMapIntensity = mat.aoMapIntensity;
  state.lightMapIntensity = mat.lightMapIntensity;
  state.displacementScale = mat.displacementScale;
  state.displacementBias = mat.displacementBias;
  state.envMapIntensity = mat.envMapIntensity;
  state.envMapRotationX = er.x;
  state.envMapRotationY = er.y;
  state.envMapRotationZ = er.z;
  state.envMapRotationOrder = er.order;
  state.alphaTest = mat.alphaTest;
  state.alphaHash = mat.alphaHash;
  state.alphaToCoverage = mat.alphaToCoverage;
  state.opacity = mat.opacity;
  state.side = mat.side;
  state.shadowSide = mat.shadowSide;
  state.flatShading = mat.flatShading;
  state.vertexColors = mat.vertexColors;
  state.fog = mat.fog;
  state.toneMapped = mat.toneMapped;
  state.dithering = mat.dithering;
  state.wireframe = mat.wireframe;
  state.depthTest = mat.depthTest;
  state.depthWrite = mat.depthWrite;
  state.depthFunc = mat.depthFunc;
  state.colorWrite = mat.colorWrite;
  state.blending = mat.blending;
  state.blendSrc = mat.blendSrc;
  state.blendDst = mat.blendDst;
  state.blendEquation = mat.blendEquation;
  state.polygonOffset = mat.polygonOffset;
  state.polygonOffsetFactor = mat.polygonOffsetFactor;
  state.polygonOffsetUnits = mat.polygonOffsetUnits;
  state.forceSinglePass = mat.forceSinglePass;
  state.premultipliedAlpha = mat.premultipliedAlpha;
  state.stencilWrite = mat.stencilWrite;
  state.stencilFunc = mat.stencilFunc;
  state.stencilRef = mat.stencilRef;
  state.stencilWriteMask = mat.stencilWriteMask;
  state.stencilFuncMask = mat.stencilFuncMask;
  state.stencilFail = mat.stencilFail;
  state.stencilZFail = mat.stencilZFail;
  state.stencilZPass = mat.stencilZPass;
  state.clipShadows = mat.clipShadows;
  state.clipIntersection = mat.clipIntersection;
  state.baseVersion = (state.baseVersion + 1) | 0;
  state.baseKey = buildStandardMaterialBaseKey(state);
  return state;
}

/** Whether `matrix` is an exact identity transform (an unmoved holder at the origin). */
function isIdentityMatrix(matrix: THREE.Matrix4): boolean {
  const e = matrix.elements;
  if (e[12] !== 0 || e[13] !== 0 || e[14] !== 0 || e[0] !== 1 || e[5] !== 1 || e[10] !== 1 || e[15] !== 1) return false;
  return e[1] === 0 && e[2] === 0 && e[3] === 0 && e[4] === 0 && e[6] === 0 && e[7] === 0 && e[8] === 0 && e[9] === 0 && e[11] === 0;
}

/** Whether three draws `material` among the transparent draws. */
function isTransparentMaterial(material: THREE.Material): boolean {
  const m = material as THREE.Material & {
    transmission?: number;
    transmissionNode?: { isNode?: boolean } | null;
    backdropNode?: { isNode?: boolean } | null;
  };
  return (
    m.transparent ||
    (m.transmission ?? 0) > 0 ||
    m.transmissionNode?.isNode === true ||
    m.backdropNode?.isNode === true
  );
}

/** Canonical world key for a row: origin shares merge across models; own sets stay isolated. */
export function copyRowWorldKey(world: THREE.Matrix4, sharedWorld: boolean): string {
  if (sharedWorld && isIdentityMatrix(world)) return SHARED_ORIGIN_WORLD_KEY;
  return `w:${worldIdOf(world)}`;
}

/** Shadow class for a copy row. */
export function copyRowShadowClass(row: Pick<CopyRow, 'staticAll' | 'mesh'>): CopyShadowClass {
  if (!row.mesh.castShadow) return 'none';
  return row.staticAll ? 'static' : 'moving';
}

/** Occlusion role for a copy row. */
export function copyRowOcclusionRole(firstPass: boolean, bothPasses: boolean): CopyOcclusionRole {
  if (!firstPass) return 'second';
  return bothPasses ? 'both' : 'first';
}

/** Whether a copy row may join a merged render object group. */
export function isCopyRowMergeEligible(row: CopyRow): boolean {
  if (row.poolLease === null) return false;
  const mesh = row.mesh;
  if (Array.isArray(mesh.material)) return false;
  if (isTransparentMaterial(mesh.material)) return false;
  if (mesh.userData[PAINT_STREAM_KEY] !== undefined) return false;
  if (mesh.userData[PAINT_COPIES_KEY] !== undefined) return false;
  const decalLayers = mesh.userData[DECAL_LAYERS_KEY] as number | undefined;
  if (decalLayers !== undefined && decalLayers !== DECAL_LAYERS_ALL) return false;
  if (row.depth !== null) return false;
  return true;
}

/** Compute the complete group key for an eligible row, or null when it must stay unmerged. */
export function copyMergedGroupKeyOf(
  row: CopyRow,
  firstPass: boolean,
  bothPasses: boolean,
  matState?: MaterialMergeState,
): { key: string; parts: CopyMergedGroupKey } | null {
  if (!isCopyRowMergeEligible(row)) return null;
  const lease = row.poolLease!;
  const material = row.mesh.material as THREE.Material;
  const state = matState ?? pollMergeMaterial(material, -1);
  const materialId = materialIdOf(material);
  const colorMerged = state.eligible;
  const materialKey = colorMerged ? state.baseKey : `id:${materialId}:${material.uuid}`;
  const parts: CopyMergedGroupKey = {
    materialId,
    materialUuid: material.uuid,
    colorMerged,
    materialKey,
    layoutKey: lease.chunk.layout.key,
    chunkId: lease.chunk.id,
    worldKey: copyRowWorldKey(row.world, row.sharedWorld),
    occlusionRole: copyRowOcclusionRole(firstPass, bothPasses),
    shadowClass: copyRowShadowClass(row),
    nearShadow: row.otherOnly,
    receiveShadow: row.mesh.receiveShadow,
    layersMask: row.mesh.layers.mask,
    side: material.side,
    renderOrder: row.mesh.renderOrder,
  };
  const key = [
    colorMerged ? materialKey : `${parts.materialId}|${parts.materialUuid}`,
    parts.layoutKey,
    parts.chunkId,
    parts.worldKey,
    parts.occlusionRole,
    parts.shadowClass,
    parts.nearShadow ? 1 : 0,
    parts.receiveShadow ? 1 : 0,
    parts.layersMask,
    parts.side,
    parts.renderOrder,
  ].join('|');
  return { key, parts };
}

/** Build a lightweight geometry wrapper sharing a chunk's buffers with the row-draw marker attribute. */
function buildMergedGeometry(chunk: CopyGeometryChunk): THREE.InstancedBufferGeometry {
  const source = chunk.geometry;
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.name = `merged-chunk-${chunk.id}`;
  for (const [name, attr] of Object.entries(source.attributes)) {
    geometry.setAttribute(name, attr);
  }
  if (source.index !== null) geometry.setIndex(source.index);
  if (geometry.getAttribute(COPY_ROWS_ATTRIBUTE) === undefined) {
    const pos = geometry.getAttribute('position');
    if (pos !== undefined) geometry.setAttribute(COPY_ROWS_ATTRIBUTE, pos);
  }
  // Keep instanceCount >= 1 so three's draw parameter builder never skips the indirect draw whole.
  geometry.instanceCount = 1;
  geometry.userData[COPY_POOL_CHUNK_KEY] = chunk;
  return geometry;
}

/** One merged render object shared by every copy row matching {@link CopyMergedGroupKey}. */
export class CopyMergedGroup {
  readonly geometry: THREE.InstancedBufferGeometry;
  readonly material: THREE.Material;
  readonly ownsMaterial: boolean;
  readonly mesh: THREE.Mesh;
  readonly binding: CopyRowBinding = { mode: 0, list: 0, row: null };
  readonly members = new Set<CopyRow>();
  /** Flat mirror of {@link members} for tight indexed pass-offset loops. */
  readonly memberList: CopyRow[] = [];
  /**
   * Reused per-pass indirect byte offset arrays (refilled in place, never reallocated). The first pass's may name rows
   * that rest beside those in view ({@link CopyMergedGroup.listFirst}).
   */
  readonly offsets: Record<CopyMergedPass, number[]> = {
    first: [],
    second: [],
    other: [],
    static: [],
  };
  /** Rows of the first pass's list that are in view (0: it draws nothing, whatever its list names). */
  inView = 0;
  /** Generation stamps for lazy per-pass offset collection and emit deduplication. */
  readonly collectedGen: Record<CopyMergedPass, number> = { first: 0, second: 0, other: 0, static: 0 };
  readonly emittedGen: Record<CopyMergedPass, number> = { first: 0, second: 0, other: 0, static: 0 };
  private readonly world: THREE.Matrix4;
  private readonly originWorld: boolean;
  private boundsDirty = true;
  /** How the first pass had it when a recording was asked to take it (null: none was yet). */
  viewed: PassSetUp | null = null;

  constructor(
    readonly key: string,
    readonly keyParts: CopyMergedGroupKey,
    material: THREE.Material,
    readonly chunk: CopyGeometryChunk,
    world: THREE.Matrix4,
    getPools: () => CopyRowPools | null,
    mergedPath: CopyMergedPath,
  ) {
    this.world = world;
    this.originWorld = keyParts.worldKey === SHARED_ORIGIN_WORLD_KEY;
    if (keyParts.colorMerged) {
      const cloned = material.clone() as THREE.MeshStandardMaterial;
      cloned.color.setRGB(1, 1, 1);
      cloned.name = material.name !== '' ? `${material.name}:copy-merged` : 'copy-merged-standard';
      cloned.userData = { [COPY_ROW_TINT_KEY]: true };
      const baseKey = material.customProgramCacheKey.bind(material);
      cloned.customProgramCacheKey = () => `${baseKey()}|copy-row-tint`;
      this.material = cloned;
      this.ownsMaterial = true;
    } else {
      this.material = material;
      this.ownsMaterial = false;
    }
    this.geometry = buildMergedGeometry(chunk);
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = `copy-merged:${keyParts.chunkId}:${keyParts.occlusionRole}`;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = keyParts.shadowClass !== 'none';
    this.mesh.receiveShadow = keyParts.receiveShadow;
    this.mesh.layers.mask = keyParts.layersMask;
    this.mesh.renderOrder = keyParts.renderOrder;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.matrixWorldAutoUpdate = false;
    this.mesh.matrix.identity();
    this.mesh.matrixWorld.identity();
    this.syncWorld();
    markStaticDraw(this.mesh, true);
    if (this.originWorld) this.mesh.userData[FIXED_ORIGIN_WORLD_KEY] = true;

    const rowDraw: CopyRowDraw = {
      binding: this.binding,
      local: new THREE.Matrix4(),
      bend: 1,
      mergedPath,
      pools: getPools,
    };
    this.mesh.userData[COPY_ROW_KEY] = rowDraw;
    this.mesh.userData[COVER_DRAW_KEY] = rowsPlacement;
    this.mesh.userData[SHARED_ROWS_KEY] = true;
    this.mesh.userData[INSTANCE_SET_KEY] = true;
    this.mesh.userData[COPY_MERGED_GROUP_KEY] = this;
    this.mesh.userData[SET_UP_AGAIN_KEY] = () => void (this.viewed !== null && this.prepareFirst(this.viewed));
    // Its rows draw themselves until its program is there.
    this.mesh.userData[STAND_INS_KEY] = () => this.memberList.filter((r) => r.row >= 0).map((r) => r.mesh);
    // Picking always runs against the owning copy sets or shares, never the pool buffer.
    this.mesh.raycast = () => undefined;
  }

  /** Copy the group's world transform onto its mesh when the group does not sit at the origin. */
  syncWorld(): void {
    if (this.originWorld) return;
    this.mesh.matrix.copy(this.world);
    this.mesh.matrixWorld.copy(this.world);
  }

  /** Keep the wrapper geometry's bounding sphere from its members so decals never bound the raw pool chunk. */
  syncBounds(): void {
    const all = this.geometry.boundingSphere ?? new THREE.Sphere();
    all.makeEmpty();
    const list = this.memberList;
    for (let i = 0; i < list.length; i += 1) {
      const mg = list[i]!.mesh.geometry;
      if (mg.boundingSphere === null) mg.computeBoundingSphere();
      if (mg.boundingSphere !== null && !mg.boundingSphere.isEmpty()) all.union(mg.boundingSphere);
    }
    if (all.isEmpty()) all.set(new THREE.Vector3(), 0);
    this.geometry.boundingSphere = all;
    this.boundsDirty = false;
  }

  addMember(row: CopyRow): void {
    if (this.members.has(row)) return;
    this.members.add(row);
    this.memberList.push(row);
    this.binding.row ??= row;
    this.boundsDirty = true;
  }

  removeMember(row: CopyRow): void {
    if (!this.members.delete(row)) return;
    if (row.namedAt >= 0) {
      this.offsets.first.splice(this.offsets.first.indexOf(row.namedAt), 1);
      row.namedAt = -1;
    }
    const idx = this.memberList.indexOf(row);
    if (idx >= 0) {
      const last = this.memberList.length - 1;
      if (idx !== last) this.memberList[idx] = this.memberList[last]!;
      this.memberList.pop();
    }
    this.boundsDirty = true;
    if (this.binding.row === row) {
      this.binding.row = this.memberList.length > 0 ? this.memberList[0]! : null;
    }
  }

  /**
   * The first pass's list, once a pass (`filter`: which rows it takes besides). A recording of the group names its
   * rows' places, and holds while the list does: so one that has left the view stays in the list, where its place draws
   * nothing, and one that comes back finds itself there. The list is made anew for a row in view that it lacks, and
   * when most of what it names rests.
   */
  listFirst(opts: CopyMergedCollectOptions, filter: ((row: CopyRow, pass: CopyMergedPass) => boolean) | undefined): void {
    const { memberList: members } = this;
    const list = this.offsets.first;
    const stride = opts.argsStride * 4;
    const pooled = opts.argsPooled * 4;
    const ran = opts.ran;
    const hasFilter = filter !== undefined;
    let inView = 0;
    let holds = true;
    for (let m = 0; m < members.length; m += 1) {
      const row = members[m]!;
      // (One this frame lists for other passes alone would be drawn from its place.)
      if (row.row < 0) continue;
      const wanted = ran && row.cap > 0 && row.copies >= 0 && !row.otherOnly && row.firstPass && (!hasFilter || filter(row, 'first'));
      if (wanted) inView += 1;
      holds &&= row.namedAt === (wanted ? row.row * stride + pooled : -1);
    }
    this.inView = inView;
    const keeps = list.length - inView <= Math.max(RESTING_LEAST, inView);
    if (inView === 0 || (holds && keeps)) return;
    list.length = 0;
    for (let m = 0; m < members.length; m += 1) {
      const row = members[m]!;
      const named = row.row >= 0
        ? ran && row.cap > 0 && row.copies >= 0 && !row.otherOnly && row.firstPass && (!hasFilter || filter(row, 'first'))
        : keeps && row.place >= 0 && row.namedAt >= 0;
      row.namedAt = named ? row.place * stride + pooled : -1;
      if (named) list.push(row.namedAt);
    }
  }

  /** Clear every pass offset array in place (retaining allocated capacity). */
  resetOffsets(): void {
    for (let m = 0; m < this.memberList.length; m += 1) this.memberList[m]!.namedAt = -1;
    this.inView = 0;
    this.offsets.first.length = 0;
    this.offsets.second.length = 0;
    this.offsets.other.length = 0;
    this.offsets.static.length = 0;
  }

  /**
   * Bind pass-level mode, list flag, indirect buffer, and refilled offset array.
   * Returns false when this group has no offsets for `pass` and must not be handed to three.
   */
  prepareFirst(setUp: PassSetUp): boolean {
    const list = this.offsets.first;
    if (list.length === 0 || this.inView === 0) return false;
    this.binding.mode = setUp.mode;
    this.binding.list = setUp.useList ? 1 : 0;
    const g = this.geometry as THREE.BufferGeometry & {
      indirect: unknown;
      indirectOffset: number | number[];
      instanceCount: number;
    };
    g.indirect = setUp.indirect;
    g.indirectOffset = list;
    // Never let instanceCount reach 0, or three skips the indirect draw entirely.
    if (g.instanceCount < 1) g.instanceCount = 1;
    if (!this.originWorld) this.syncWorld();
    if (this.boundsDirty) this.syncBounds();
    return true;
  }

  preparePass(pass: CopyMergedPass, setUp: PassSetUp): boolean {
    const list = this.offsets[pass];
    if (list.length === 0 || (pass === 'first' && this.inView === 0)) return false;
    this.binding.mode = setUp.mode;
    this.binding.list = setUp.useList ? 1 : 0;
    const g = this.geometry as THREE.BufferGeometry & {
      indirect: unknown;
      indirectOffset: number | number[];
      instanceCount: number;
    };
    g.indirect = setUp.indirect;
    g.indirectOffset = list;
    // Never let instanceCount reach 0, or three skips the indirect draw entirely.
    if (g.instanceCount < 1) g.instanceCount = 1;
    if (!this.originWorld) this.syncWorld();
    if (this.boundsDirty) this.syncBounds();
    return true;
  }

  dispose(): void {
    this.resetOffsets();
    this.members.clear();
    this.memberList.length = 0;
    this.binding.row = null;
    dropMark(this.mesh.userData, COPY_MERGED_GROUP_KEY);
    dropMark(this.mesh.userData, STAND_INS_KEY);
    // What a build reads stays on the mesh: its program may still be waiting its turn, and three draws every later
    // group of this material and layout with it. Built without them it places no copy: each stands at the origin.
    // The renderer keeps what it made for a draw (its uniforms and bindings, a set a pass) until the draw says it is gone.
    this.mesh.dispose();
    disposeSharingGeometry(this.geometry, []);
    if (this.ownsMaterial) this.material.dispose();
  }
}

interface RowState {
  stamp: number;
  key: string;
  group: CopyMergedGroup | null;
  eligible: boolean;
  material: THREE.Material | null;
  matBaseVersion: number;
  matColorVersion: number;
  colorMerged: boolean;
  chunk: CopyGeometryChunk | null;
  world: THREE.Matrix4;
  worldIdentity: boolean;
  sharedWorld: boolean;
  firstPass: boolean;
  bothPasses: boolean;
  staticAll: boolean;
  castShadow: boolean;
  otherOnly: boolean;
  receiveShadow: boolean;
  layersMask: number;
  side: THREE.Side;
  renderOrder: number;
}

const NO_ROWS: readonly CopyRow[] = [];

/** Rows at rest that a first pass's list may name whatever it has in view (beyond them: as many as it has). */
const RESTING_LEAST = 16;

/** Which sides a material draws, and whether it blends (what a row is drawn together by besides {@link pollMergeMaterial}'s values). */
const drawnSides = (m: THREE.Material): number => m.side * 2 + (m.transparent ? 1 : 0);

function removeGroupFrom(list: CopyMergedGroup[], group: CopyMergedGroup): void {
  const idx = list.indexOf(group);
  if (idx < 0) return;
  const last = list.length - 1;
  if (idx !== last) list[idx] = list[last]!;
  list.pop();
}

/** Manages all active {@link CopyMergedGroup}s for one culled-instance table. */
export class CopyMergedDraws {
  private readonly byKey = new Map<string, CopyMergedGroup>();
  private readonly groupList: CopyMergedGroup[] = [];
  private readonly firstHideGroups: CopyMergedGroup[] = [];
  private readonly firstActiveGroups: CopyMergedGroup[] = [];
  private readonly secondHideGroups: CopyMergedGroup[] = [];
  private readonly byObject = new Map<THREE.Object3D, CopyMergedGroup>();
  private readonly rowState = new Map<CopyRow, RowState>();
  private readonly passGen: Record<CopyMergedPass, number> = { first: 0, second: 0, other: 0, static: 0 };
  private readonly passOpts: Record<CopyMergedPass, CopyMergedCollectOptions | undefined> = {
    first: undefined,
    second: undefined,
    other: undefined,
    static: undefined,
  };
  private readonly passFilter: Record<CopyMergedPass, ((row: CopyRow, pass: CopyMergedPass) => boolean) | undefined> = {
    first: undefined,
    second: undefined,
    other: undefined,
    static: undefined,
  };
  private readonly setUps: Record<CopyMergedPass, PassSetUp> = { first: setUpWith(0), second: setUpWith(0), other: setUpWith(2), static: setUpWith(1) };
  private syncStamp = 0;
  private issuedCount = 0;
  /** The rows last synced, with their states and what they wore, and their materials with what those said ({@link syncStill}); `wanted`: noted at the next sync. */
  private readonly still = { valid: false, wanted: false, turn: 0, bothLateSame: undefined as boolean | undefined, rows: [] as CopyRow[], states: [] as RowState[], worn: [] as THREE.Mesh['material'][], materials: [] as THREE.Material[], versions: [] as number[] };

  constructor(
    private readonly getPools: () => CopyRowPools | null,
    readonly mergedPath: CopyMergedPath,
    private readonly getPassContext?: () => CopyMergedPassContext,
    private readonly getCollectOpts?: () => CopyMergedCollectOptions,
    private readonly onRowColor?: (row: CopyRow, r: number, g: number, b: number) => void,
  ) {}

  private applyRowColor(row: CopyRow, r: number, g: number, b: number): void {
    if (row.tableIndex < 0) return;
    this.onRowColor?.(row, r, g, b);
  }

  /** Drop a row's merge state immediately when its draw-table slot is freed so no deferred reset touches a reused slot. */
  forgetRow(row: CopyRow): void {
    const state = this.rowState.get(row);
    if (state === undefined) return;
    this.dropStill();
    if (row.tableIndex < 0) state.colorMerged = false;
    this.detachFromGroup(row, state);
    this.rowState.delete(row);
  }

  /** The next frame's rows are synced anew (and none of the last ones is held on to). */
  private dropStill(): void {
    const s = this.still;
    s.valid = false;
    s.rows.length = s.states.length = s.worn.length = s.materials.length = s.versions.length = 0;
  }

  /** Number of active merged group render objects. */
  get size(): number {
    return this.groupList.length;
  }

  /** Total indirect offsets handed across passes during the current frame. */
  get offsetsIssued(): number {
    return this.issuedCount;
  }

  /** Reset per-frame diagnostics counters and per-pass emit tracking. */
  beginFrame(): void {
    this.issuedCount = 0;
    this.passGen.first = (this.passGen.first + 1) | 0;
    this.passGen.second = (this.passGen.second + 1) | 0;
    this.passGen.other = (this.passGen.other + 1) | 0;
    this.passGen.static = (this.passGen.static + 1) | 0;
  }

  /** Prepare lazy per-group offset collection and emit deduplication for `pass`. */
  beginPass(pass: CopyMergedPass, isRowListed?: (row: CopyRow, pass: CopyMergedPass) => boolean): void {
    this.passGen[pass] = (this.passGen[pass] + 1) | 0;
    this.passFilter[pass] = isRowListed;
    this.passOpts[pass] = this.mergedPath === 'first-instance' && this.getCollectOpts !== undefined ? this.getCollectOpts() : undefined;
  }

  /**
   * Hide visible leaf member meshes that `pass` will suppress anyway so three skips walking them.
   * Pass `'first'` collects offsets once for eligible first-pass groups and keeps each non-empty
   * group's first visible member; pass `'second'` hides only static role/near-shadow exclusions with
   * zero offset collection. A group whose mesh `recorded` takes is drawn otherwise in the first pass:
   * all its members are hidden, and those that cannot be are suppressed.
   */
  hideSuppressedForPass(pass: 'first' | 'second', hiddenOut: THREE.Object3D[], recorded: ((mesh: THREE.Mesh) => boolean) | null = null): void {
    if (this.mergedPath !== 'first-instance') return;
    if (pass === 'second') {
      const hidden = this.secondHideGroups;
      for (let g = 0; g < hidden.length; g += 1) {
        const members = hidden[g]!.memberList;
        for (let m = 0; m < members.length; m += 1) {
          const mesh = members[m]!.mesh;
          if (mesh.visible && mesh.children.length === 0) {
            mesh.visible = false;
            hiddenOut.push(mesh);
          }
        }
      }
      return;
    }

    const opts = this.passOpts.first;
    if (opts === undefined) return;
    const hidden = this.firstHideGroups;
    for (let g = 0; g < hidden.length; g += 1) {
      const members = hidden[g]!.memberList;
      for (let m = 0; m < members.length; m += 1) {
        const mesh = members[m]!.mesh;
        if (mesh.visible && mesh.children.length === 0) {
          mesh.visible = false;
          hiddenOut.push(mesh);
        }
      }
    }

    const gen = this.passGen.first;
    const filter = this.passFilter.first ?? opts.isRowListed;
    const active = this.firstActiveGroups;
    const ctx = recorded === null ? undefined : this.getPassContext?.();
    const setUp = ctx !== undefined ? this.setUpFor('first', ctx) : null;
    for (let g = 0; g < active.length; g += 1) {
      const group = active[g]!;
      const members = group.memberList;
      let firstVis = -1;
      for (let m = 0; m < members.length; m += 1) {
        if (members[m]!.mesh.visible) {
          firstVis = m;
          break;
        }
      }
      if (firstVis < 0) continue;
      group.listFirst(opts, filter);
      group.collectedGen.first = gen;
      if (group.inView === 0) {
        for (let m = firstVis; m < members.length; m += 1) {
          const mesh = members[m]!.mesh;
          if (mesh.visible && mesh.children.length === 0) {
            mesh.visible = false;
            hiddenOut.push(mesh);
          }
        }
        continue;
      }
      // (The first one in view stands for all of them, unless none has to.)
      let kept = false;
      if (setUp !== null) {
        group.viewed = setUp;
        if (recorded!(group.mesh)) {
          group.emittedGen.first = gen;
          this.issuedCount += group.offsets.first.length;
          kept = true;
        }
      }
      for (let m = firstVis; m < members.length; m += 1) {
        const mesh = members[m]!.mesh;
        if (!mesh.visible) continue;
        if (!kept) {
          kept = true;
          continue;
        }
        if (mesh.children.length === 0) {
          mesh.visible = false;
          hiddenOut.push(mesh);
        }
      }
    }
  }

  /** What `pass` draws all groups with. */
  private setUpFor(pass: CopyMergedPass, ctx: CopyMergedPassContext): PassSetUp {
    const set = this.setUps[pass];
    set.indirect = pass === 'static' ? ctx.staticArgsBuffer : ctx.argsBuffer;
    set.useList = pass === 'first' ? ctx.ranEarly : pass === 'second' && ctx.ranLate;
    return set;
  }

  /** Active merged group owning `object`, or null when `object` draws individually. */
  groupOfObject(object: THREE.Object3D): CopyMergedGroup | null {
    return this.byObject.get(object) ?? null;
  }

  /** All live merged groups. */
  groups(): IterableIterator<CopyMergedGroup> {
    return this.byKey.values();
  }

  /**
   * Synchronize group membership with the current frame's copy rows and any
   * static-only rows. On the `per-row` path, all groups are cleared so every
   * row keeps its own render object. Steady frames perform zero allocations
   * and zero key-string formatting.
   */
  sync(
    frameRows: readonly CopyRow[],
    opts: {
      firstPass(row: CopyRow): boolean;
      bothPasses(row: CopyRow): boolean;
      bothLateSame?: boolean;
      extraStaticRows?: readonly CopyRow[];
      /** Rows that rest: one drawn together with others stays with them (what it wears is asked when it is drawn again). */
      restingRows?: readonly CopyRow[];
    },
  ): void {
    if (this.mergedPath !== 'first-instance') {
      if (this.groupList.length > 0) this.clear();
      return;
    }

    const stamp = (this.syncStamp = (this.syncStamp + 1) | 0);
    const existing = this.rowState.size;
    let seenExisting = 0;
    for (let i = 0; i < frameRows.length; i += 1) {
      if (this.syncOneRow(frameRows[i]!, stamp, opts)) seenExisting += 1;
    }
    const extra = opts.extraStaticRows;
    if (extra !== undefined) {
      for (let i = 0; i < extra.length; i += 1) {
        if (this.syncOneRow(extra[i]!, stamp, opts)) seenExisting += 1;
      }
    }
    for (const row of opts.restingRows ?? NO_ROWS) {
      const state = this.rowState.get(row);
      if (state === undefined || state.stamp === stamp) continue;
      state.stamp = stamp;
      seenExisting += 1;
    }

    if (seenExisting !== existing) {
      for (const [row, state] of this.rowState) {
        if (state.stamp === stamp) continue;
        if (state.group !== null) this.detachFromGroup(row, state);
        this.rowState.delete(row);
      }
    }
    this.still.valid = false;
    if (this.still.wanted) this.noteStill(frameRows, extra, opts.bothLateSame);
  }

  /**
   * {@link sync} for a frame of the same rows, in the same passes and places, as the last one synced: what their draws
   * wear, cast and are hidden by is looked at for each of them, their materials' values once a material, and what
   * nobody changes on a drawn row (its paint, its decal layers, its world) in turns. False: there is no such frame to
   * go on from, or a material changed (nothing was done; {@link sync} them all).
   */
  syncStill(opts: { firstPass(row: CopyRow): boolean; bothPasses(row: CopyRow): boolean; bothLateSame?: boolean }): boolean {
    const s = this.still;
    if (!s.valid || s.bothLateSame !== opts.bothLateSame) {
      // (Noted only once a frame could have used it: while a view moves, few could.)
      s.wanted = true;
      return false;
    }
    const stamp = (this.syncStamp = (this.syncStamp + 1) | 0);
    const { rows, states, worn, materials, versions } = s;
    const matLen = materials.length;
    for (let i = 0; i < matLen; i += 1) {
      const m = materials[i]!;
      const now = pollMergeMaterial(m, stamp);
      const vBase = i * 3;
      if (now.baseVersion === versions[vBase] && now.colorVersion === versions[vBase + 1] && drawnSides(m) === versions[vBase + 2]) continue;
      s.valid = false;
      s.wanted = true;
      return false;
    }
    const turns = restTurns();
    s.turn = (s.turn + 1) % turns;
    let turn = s.turn;
    const rowLen = rows.length;
    for (let i = 0; i < rowLen; i += 1) {
      const row = rows[i]!;
      const was = states[i]!;
      const { mesh } = row;
      turn = turn === 0 ? turns - 1 : turn - 1;
      if (turn !== 0 && mesh.material === worn[i] && mesh.layers.mask === was.layersMask && mesh.castShadow === was.castShadow && mesh.receiveShadow === was.receiveShadow && mesh.renderOrder === was.renderOrder) continue;
      this.syncOneRow(row, stamp, opts);
      if (mesh.material === worn[i]) continue;
      // Another material: its values are looked at from the next frame on, with all of them.
      s.valid = false;
      s.wanted = true;
    }
    return true;
  }

  /** What {@link syncStill} goes on from: the rows last synced, with what they wear. */
  private noteStill(frameRows: readonly CopyRow[], extra: readonly CopyRow[] | undefined, bothLateSame: boolean | undefined): void {
    const s = this.still;
    s.rows.length = s.states.length = s.worn.length = s.materials.length = s.versions.length = 0;
    s.bothLateSame = bothLateSame;
    s.valid = true;
    s.wanted = false;
    const seen = new Set<THREE.Material>();
    for (let k = 0; k < 2; k += 1) {
      const list = k === 0 ? frameRows : (extra ?? NO_ROWS);
      for (let i = 0; i < list.length; i += 1) {
        const row = list[i]!;
        const state = this.rowState.get(row);
        // (A row that no key could be made for keeps no state: they are all asked anew every frame.)
        if (state === undefined) {
          this.dropStill();
          return;
        }
        const { material } = row.mesh;
        s.rows.push(row);
        s.states.push(state);
        s.worn.push(material);
        if (Array.isArray(material) || seen.has(material)) continue;
        seen.add(material);
        const now = pollMergeMaterial(material, this.syncStamp);
        s.materials.push(material);
        s.versions.push(now.baseVersion, now.colorVersion, drawnSides(material));
      }
    }
  }

  /** Sync a single row; returns true when it was already tracked before this stamp. */
  private syncOneRow(
    row: CopyRow,
    stamp: number,
    opts: { firstPass(row: CopyRow): boolean; bothPasses(row: CopyRow): boolean; bothLateSame?: boolean },
  ): boolean {
    const mesh = row.mesh;
    const chunk = row.poolLease?.chunk ?? null;
    const mat = Array.isArray(mesh.material) ? null : mesh.material;
    const matState = mat !== null ? pollMergeMaterial(mat, stamp) : null;
    const matBaseVersion = matState?.baseVersion ?? -1;
    const matColorVersion = matState?.colorVersion ?? -1;
    const ud = mesh.userData;
    const decalLayers = ud[DECAL_LAYERS_KEY] as number | undefined;
    const eligible =
      chunk !== null &&
      mat !== null &&
      row.depth === null &&
      !isTransparentMaterial(mat) &&
      ud[PAINT_STREAM_KEY] === undefined &&
      ud[PAINT_COPIES_KEY] === undefined &&
      (decalLayers === undefined || decalLayers === DECAL_LAYERS_ALL);
    const bothLateSame = opts.bothLateSame;
    const first = bothLateSame !== undefined ? row.firstPass : opts.firstPass(row);
    const both = bothLateSame !== undefined ? row.row >= 0 && first && bothLateSame : opts.bothPasses(row);
    const worldIdentity = row.sharedWorld && isIdentityMatrix(row.world);
    const side = mat !== null ? mat.side : THREE.FrontSide;
    const prev = this.rowState.get(row);
    if (prev !== undefined) {
      if (prev.stamp === stamp) return false;
      prev.stamp = stamp;
      if (
        prev.eligible === eligible &&
        prev.material === mat &&
        prev.matBaseVersion === matBaseVersion &&
        prev.chunk === chunk &&
        prev.world === row.world &&
        prev.worldIdentity === worldIdentity &&
        prev.sharedWorld === row.sharedWorld &&
        prev.firstPass === first &&
        prev.bothPasses === both &&
        prev.staticAll === row.staticAll &&
        prev.castShadow === mesh.castShadow &&
        prev.otherOnly === row.otherOnly &&
        prev.receiveShadow === mesh.receiveShadow &&
        prev.layersMask === mesh.layers.mask &&
        prev.side === side &&
        prev.renderOrder === mesh.renderOrder
      ) {
        if (prev.colorMerged && matState !== null && prev.matColorVersion !== matColorVersion) {
          prev.matColorVersion = matColorVersion;
          this.applyRowColor(row, matState.colorR, matState.colorG, matState.colorB);
        }
        return true;
      }
    }

    if (!eligible) {
      if (prev !== undefined) {
        if (prev.group !== null) this.detachFromGroup(row, prev);
        prev.eligible = false;
        prev.material = mat;
        prev.matBaseVersion = matBaseVersion;
        prev.matColorVersion = matColorVersion;
        prev.colorMerged = false;
        prev.chunk = chunk;
        prev.world = row.world;
        prev.worldIdentity = worldIdentity;
        prev.sharedWorld = row.sharedWorld;
        prev.firstPass = first;
        prev.bothPasses = both;
        prev.staticAll = row.staticAll;
        prev.castShadow = mesh.castShadow;
        prev.otherOnly = row.otherOnly;
        prev.receiveShadow = mesh.receiveShadow;
        prev.layersMask = mesh.layers.mask;
        prev.side = side;
        prev.renderOrder = mesh.renderOrder;
        return true;
      }
      this.rowState.set(row, {
        stamp,
        key: '',
        group: null,
        eligible: false,
        material: mat,
        matBaseVersion,
        matColorVersion,
        colorMerged: false,
        chunk,
        world: row.world,
        worldIdentity,
        sharedWorld: row.sharedWorld,
        firstPass: first,
        bothPasses: both,
        staticAll: row.staticAll,
        castShadow: mesh.castShadow,
        otherOnly: row.otherOnly,
        receiveShadow: mesh.receiveShadow,
        layersMask: mesh.layers.mask,
        side,
        renderOrder: mesh.renderOrder,
      });
      return false;
    }

    const computed = copyMergedGroupKeyOf(row, first, both, matState ?? undefined);
    if (computed === null) {
      if (prev?.group !== null && prev !== undefined) this.detachFromGroup(row, prev);
      return prev !== undefined;
    }
    const colorMerged = computed.parts.colorMerged;
    if (prev !== undefined) {
      if (prev.group !== null && prev.key !== computed.key) this.detachFromGroup(row, prev);
      if (prev.group === null) {
        const group = this.ensureGroup(computed.key, computed.parts, mat, chunk, row.world);
        group.addMember(row);
        prev.key = computed.key;
        prev.group = group;
        this.byObject.set(mesh, group);
      }
      prev.eligible = true;
      prev.material = mat;
      prev.matBaseVersion = matBaseVersion;
      prev.matColorVersion = matColorVersion;
      prev.colorMerged = colorMerged;
      prev.chunk = chunk;
      prev.world = row.world;
      prev.worldIdentity = worldIdentity;
      prev.sharedWorld = row.sharedWorld;
      prev.firstPass = first;
      prev.bothPasses = both;
      prev.staticAll = row.staticAll;
      prev.castShadow = mesh.castShadow;
      prev.otherOnly = row.otherOnly;
      prev.receiveShadow = mesh.receiveShadow;
      prev.layersMask = mesh.layers.mask;
      prev.side = side;
      prev.renderOrder = mesh.renderOrder;
      if (colorMerged && matState !== null) this.applyRowColor(row, matState.colorR, matState.colorG, matState.colorB);
      else this.applyRowColor(row, 1, 1, 1);
      return true;
    }

    const group = this.ensureGroup(computed.key, computed.parts, mat, chunk, row.world);
    group.addMember(row);
    this.byObject.set(mesh, group);
    this.rowState.set(row, {
      stamp,
      key: computed.key,
      group,
      eligible: true,
      material: mat,
      matBaseVersion,
      matColorVersion,
      colorMerged,
      chunk,
      world: row.world,
      worldIdentity,
      sharedWorld: row.sharedWorld,
      firstPass: first,
      bothPasses: both,
      staticAll: row.staticAll,
      castShadow: mesh.castShadow,
      otherOnly: row.otherOnly,
      receiveShadow: mesh.receiveShadow,
      layersMask: mesh.layers.mask,
      side,
      renderOrder: mesh.renderOrder,
    });
    if (colorMerged && matState !== null) this.applyRowColor(row, matState.colorR, matState.colorG, matState.colorB);
    else this.applyRowColor(row, 1, 1, 1);
    return false;
  }

  /**
   * Refill every group's per-pass `indirectOffset` arrays in place from the
   * current frame's listed rows (never allocating new arrays).
   */
  collectOffsets(opts: CopyMergedCollectOptions): void {
    this.collectPassOffsets('first', opts, opts.isRowListed);
    this.collectPassOffsets('second', opts, opts.isRowListed);
    this.collectPassOffsets('other', opts, opts.isRowListed);
    this.collectPassOffsets('static', opts, opts.isRowListed);
  }

  /** Refill one group's `indirectOffset` array for `pass` in place. */
  private fillGroupPass(
    group: CopyMergedGroup,
    pass: CopyMergedPass,
    opts: CopyMergedCollectOptions,
    filterOverride?: (row: CopyRow, pass: CopyMergedPass) => boolean,
  ): void {
    const isRowListed = filterOverride ?? opts.isRowListed;
    if (pass === 'first') {
      group.listFirst(opts, isRowListed);
      return;
    }
    const list = group.offsets[pass];
    list.length = 0;
    const members = group.memberList;

    if (pass === 'static') {
      for (let m = 0; m < members.length; m += 1) {
        const row = members[m]!;
        if (row.cap <= 0 || row.copies < 0 || !row.staticAll || row.rests) continue;
        if (isRowListed !== undefined && !isRowListed(row, 'static')) continue;
        list.push(row.tableIndex * STATIC_ARGS_STRIDE_BYTES + STATIC_ARGS_POOLED_BYTES);
      }
      return;
    }

    if (!opts.ran) return;
    const argsStrideBytes = opts.argsStride * 4;
    const pooledBytes = opts.argsPooled * 4;

    if (pass === 'other') {
      const argsOtherBytes = opts.argsOther * 4 + pooledBytes;
      for (let m = 0; m < members.length; m += 1) {
        const row = members[m]!;
        if (row.cap <= 0 || row.copies < 0 || row.row < 0) continue;
        if (isRowListed !== undefined && !isRowListed(row, 'other')) continue;
        list.push(row.row * argsStrideBytes + argsOtherBytes);
      }
      return;
    }

    // Until the pyramid's dispatch ran, the second pass draws what the first does.
    const passBytes = (opts.ranLate ? opts.argsPass * 4 : 0) + pooledBytes;
    const bothPasses = opts.bothPasses;
    for (let m = 0; m < members.length; m += 1) {
      const row = members[m]!;
      if (row.cap <= 0 || row.copies < 0 || row.row < 0 || row.otherOnly) continue;
      if (row.firstPass && !bothPasses(row)) continue;
      if (isRowListed !== undefined && !isRowListed(row, 'second')) continue;
      list.push(row.row * argsStrideBytes + passBytes);
    }
  }

  /**
   * Refill every group's `indirectOffset` array for one `pass` in place
   * (never allocating a new array).
   */
  collectPassOffsets(
    pass: CopyMergedPass,
    opts: CopyMergedCollectOptions,
    filterOverride?: (row: CopyRow, pass: CopyMergedPass) => boolean,
  ): void {
    const groups = this.groupList;
    const gen = this.passGen[pass];
    for (let g = 0; g < groups.length; g += 1) {
      const group = groups[g]!;
      this.fillGroupPass(group, pass, opts, filterOverride);
      group.collectedGen[pass] = gen;
    }
  }

  /**
   * Intercept a render-object call for `object` during `pass`:
   * - `'none'`: `object` does not belong to a merged group (draw it individually).
   * - `'suppress'`: its group was already emitted in this pass or has no offsets.
   * - `CopyMergedGroup`: first member seen in this pass with non-empty offsets;
   *   its pass state, indirect buffer, and offset array are ready to hand to three.
   */
  takeForPass(object: THREE.Object3D, pass: CopyMergedPass, ctxOverride?: CopyMergedPassContext): 'none' | 'suppress' | CopyMergedGroup {
    if (this.mergedPath !== 'first-instance') return 'none';
    const group = this.byObject.get(object);
    if (group === undefined) return 'none';
    const ctx = ctxOverride ?? this.getPassContext?.();
    if (ctx === undefined) return 'none';
    const gen = this.passGen[pass];
    if (group.emittedGen[pass] === gen) return 'suppress';
    group.emittedGen[pass] = gen;
    const opts = this.passOpts[pass];
    if (opts !== undefined && group.collectedGen[pass] !== gen) {
      this.fillGroupPass(group, pass, opts, this.passFilter[pass]);
      group.collectedGen[pass] = gen;
    }

    if (!group.preparePass(pass, this.setUpFor(pass, ctx))) return 'suppress';
    this.issuedCount += group.offsets[pass].length;
    return group;
  }

  /** Remove all groups and dispose their wrapper geometries. */
  clear(): void {
    this.dropStill();
    for (const [row, state] of this.rowState) {
      if (state.colorMerged) this.applyRowColor(row, 1, 1, 1);
    }
    for (let i = 0; i < this.groupList.length; i += 1) this.groupList[i]!.dispose();
    this.groupList.length = 0;
    this.firstHideGroups.length = 0;
    this.firstActiveGroups.length = 0;
    this.secondHideGroups.length = 0;
    this.byKey.clear();
    this.byObject.clear();
    this.rowState.clear();
    this.passOpts.first = undefined;
    this.passOpts.second = undefined;
    this.passOpts.other = undefined;
    this.passOpts.static = undefined;
    this.passFilter.first = undefined;
    this.passFilter.second = undefined;
    this.passFilter.other = undefined;
    this.passFilter.static = undefined;
    this.issuedCount = 0;
  }

  dispose(): void {
    this.clear();
  }

  private ensureGroup(
    key: string,
    parts: CopyMergedGroupKey,
    material: THREE.Material,
    chunk: CopyGeometryChunk,
    world: THREE.Matrix4,
  ): CopyMergedGroup {
    let group = this.byKey.get(key);
    if (group === undefined) {
      group = new CopyMergedGroup(key, parts, material, chunk, world, this.getPools, this.mergedPath);
      this.byKey.set(key, group);
      this.groupList.push(group);
      if (parts.nearShadow || parts.occlusionRole === 'second') this.firstHideGroups.push(group);
      else this.firstActiveGroups.push(group);
      if (parts.nearShadow || parts.occlusionRole === 'first') this.secondHideGroups.push(group);
    }
    return group;
  }

  private detachFromGroup(row: CopyRow, state: RowState): void {
    if (state.colorMerged) {
      this.applyRowColor(row, 1, 1, 1);
      state.colorMerged = false;
    }
    const group = state.group;
    state.group = null;
    state.key = '';
    if (group === null) return;
    this.byObject.delete(row.mesh);
    group.removeMember(row);
    if (group.members.size === 0) {
      this.byKey.delete(group.key);
      removeGroupFrom(this.groupList, group);
      if (group.keyParts.nearShadow || group.keyParts.occlusionRole === 'second') {
        removeGroupFrom(this.firstHideGroups, group);
      } else {
        removeGroupFrom(this.firstActiveGroups, group);
      }
      if (group.keyParts.nearShadow || group.keyParts.occlusionRole === 'first') {
        removeGroupFrom(this.secondHideGroups, group);
      }
      group.dispose();
    }
  }
}
