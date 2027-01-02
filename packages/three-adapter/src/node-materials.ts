/**
 * The node-material (TSL) side of the project shading; the only one (every view draws with three's `WebGPURenderer`,
 * WebGPU or its WebGL 2 backend, which ignores `onBeforeCompile`). Every
 * shader hook of the archived WebGL path has a node equivalent here:
 *
 * - `toNodeMaterial`: the node-material version of a plain three material
 *   (same values; what `WebGPURenderer` would convert it to, but as an object
 *   we own so node hooks can go on it).
 * - `withoutAmbientLight`: a lightmapped copy whose bake holds the ambient /
 *   hemisphere light ignores those lights (the bake holds them);
 *   `withoutProbeLighting`: every lightmapped copy ignores the probe lighting.
 * - `cloneMaterial`: a per-mesh copy that keeps the hooks (both kinds).
 * - `instanceOrigin`: the instance's translation in an `InstancedMesh`
 *   (the kit's world-X UV shift works per instance).
 * - `setEntityLook` / `setSelectionHighlight`: a script's look override
 *   (`ctx.look`) and the editor's selection tint — per-mesh overrides that
 *   never change a shared project material.
 *
 * Pure three.js (`three/webgpu`, `three/tsl`); nothing here needs a GPU until
 * a renderer builds the nodes.
 */
import * as THREE from 'three';
import { buildReadsCopyColumns, instanceMatrixFromColumns, instanceOriginFromColumns } from './attribute-instancing';
import { installProjectedDecalSteps } from './projected-decals';
import { SOURCE_MATERIAL_KEY } from './material-keys';
import { dropMark } from './user-marks';
import { buffer, float, Fn, instancedBufferAttribute, instanceIndex, mat4, OnBeforeFrameUpdate, vec3, vec4 } from 'three/tsl';
import {
  MeshBasicNodeMaterial,
  MeshLambertNodeMaterial,
  MeshPhongNodeMaterial,
  MeshPhysicalNodeMaterial,
  MeshStandardNodeMaterial,
  MeshToonNodeMaterial,
  type NodeBuilder,
} from 'three/webgpu';

type AnyNodeMaterial = THREE.Material & { isNodeMaterial?: boolean };

/** True for a node material (three's `isNodeMaterial`). */
export function isNodeMaterial(m: unknown): boolean {
  return (m as AnyNodeMaterial | null)?.isNodeMaterial === true;
}

/**
 * The node-material classes for the plain materials the project uses, with
 * the plain class whose `copy` carries the values over (the node classes
 * have the same properties).
 */
const NODE_CLASSES: readonly [string, new () => THREE.Material, (target: THREE.Material, source: THREE.Material) => void][] = [
  ['MeshPhysicalMaterial', MeshPhysicalNodeMaterial as unknown as new () => THREE.Material, (t, s) => THREE.MeshPhysicalMaterial.prototype.copy.call(t as THREE.MeshPhysicalMaterial, s as THREE.MeshPhysicalMaterial)],
  ['MeshStandardMaterial', MeshStandardNodeMaterial as unknown as new () => THREE.Material, (t, s) => THREE.MeshStandardMaterial.prototype.copy.call(t as THREE.MeshStandardMaterial, s as THREE.MeshStandardMaterial)],
  ['MeshLambertMaterial', MeshLambertNodeMaterial as unknown as new () => THREE.Material, (t, s) => THREE.MeshLambertMaterial.prototype.copy.call(t as THREE.MeshLambertMaterial, s as THREE.MeshLambertMaterial)],
  ['MeshPhongMaterial', MeshPhongNodeMaterial as unknown as new () => THREE.Material, (t, s) => THREE.MeshPhongMaterial.prototype.copy.call(t as THREE.MeshPhongMaterial, s as THREE.MeshPhongMaterial)],
  ['MeshToonMaterial', MeshToonNodeMaterial as unknown as new () => THREE.Material, (t, s) => THREE.MeshToonMaterial.prototype.copy.call(t as THREE.MeshToonMaterial, s as THREE.MeshToonMaterial)],
  ['MeshBasicMaterial', MeshBasicNodeMaterial as unknown as new () => THREE.Material, (t, s) => THREE.MeshBasicMaterial.prototype.copy.call(t as THREE.MeshBasicMaterial, s as THREE.MeshBasicMaterial)],
];

/**
 * A node material with `material`'s values (a new object; the textures are
 * shared). A node material is cloned. Null for a material type without a
 * node version here (it keeps three's automatic conversion).
 */
export function toNodeMaterial(material: THREE.Material): THREE.Material | null {
  if (isNodeMaterial(material)) return cloneMaterial(material);
  const row = NODE_CLASSES.find(([type]) => material.type === type);
  if (row === undefined) return null;
  const m = new row[1]();
  row[2](m, material);
  return m;
}

/** The standard node material for a (plain or node) standard source, keeping a physical source physical. */
export function standardNodeMaterialFrom(source: THREE.Material | null): MeshStandardNodeMaterial {
  if (source !== null && (source as THREE.MeshStandardMaterial).isMeshStandardMaterial === true) {
    const m = toNodeMaterial(source);
    if (m !== null) return m as unknown as MeshStandardNodeMaterial;
  }
  return new MeshStandardNodeMaterial();
}

const NO_AMBIENT_KEY = 'tl-lightmap-no-ambient';
const NO_PROBES_KEY = 'tl-lightmap-no-probes';
const OWN_HOOKS = ['setupLighting', 'customProgramCacheKey', 'setupLightMap'] as const;

interface LightsNodeLike {
  getLights(): THREE.Light[];
}
interface BuilderLightsLike {
  lightsNode: LightsNodeLike | null;
  renderer: { lighting: { createNode(lights: THREE.Light[]): LightsNodeLike } };
}

/**
 * While this material builds its lighting, the scene's lights `leaveOut`
 * picks are left out. The program cache key says so (`key`), or three would
 * share the program of an identical material that keeps them.
 */
function withoutLights(material: THREE.Material, leaveOut: (l: THREE.Light) => boolean, key: string): void {
  // The decal steps go on three's prototypes first, so this hook wraps them.
  installProjectedDecalSteps();
  const m = material as THREE.Material & { setupLighting: (builder: NodeBuilder) => unknown };
  const base = m.setupLighting;
  const baseKey = m.customProgramCacheKey;
  m.setupLighting = function setupLightingWithout(builder: NodeBuilder) {
    const b = builder as unknown as BuilderLightsLike;
    const all = b.lightsNode;
    if (all === null || all === undefined) return base.call(this, builder);
    b.lightsNode = b.renderer.lighting.createNode(all.getLights().filter((l) => !leaveOut(l)));
    try {
      return base.call(this, builder);
    } finally {
      b.lightsNode = all;
    }
  };
  m.customProgramCacheKey = function cacheKeyWithout() {
    return `${baseKey.call(this)}|${key}`;
  };
}

/**
 * The node version of the lightmap's no-ambient hook: a lightmapped copy
 * whose bake holds the ambient / hemisphere light leaves those lights out.
 */
export function withoutAmbientLight(material: THREE.Material): void {
  withoutLights(material, (l) => (l as THREE.AmbientLight).isAmbientLight === true || (l as THREE.HemisphereLight).isHemisphereLight === true, NO_AMBIENT_KEY);
}

/** A lightmapped copy leaves the probe lighting out (probe-lighting.ts): its lightmap holds its indirect light. */
export function withoutProbeLighting(material: THREE.Material): void {
  withoutLights(material, (l) => (l as { isProbeLighting?: boolean }).isProbeLighting === true, NO_PROBES_KEY);
}

/**
 * `material.clone()` keeping the instance's own hooks: `Material.clone()`
 * drops them (the no-ambient hook is there).
 */
export function cloneMaterial<T extends THREE.Material>(material: T): T {
  const c = material.clone() as T;
  const src = material as unknown as Record<string, unknown>;
  const dst = c as unknown as Record<string, unknown>;
  for (const hook of OWN_HOOKS) {
    if (Object.prototype.hasOwnProperty.call(src, hook)) dst[hook] = src[hook];
  }
  return c;
}

/** Copy `source`'s values onto `copy` keeping `copy`'s own hooks (a lightmapped copy follows its source). */
export function copyMaterialKeepingHooks(copy: THREE.Material, source: THREE.Material): void {
  const dst = copy as unknown as Record<string, unknown>;
  const own = OWN_HOOKS.filter((h) => Object.prototype.hasOwnProperty.call(dst, h)).map((h) => [h, dst[h]] as const);
  if (isNodeMaterial(copy) && !isNodeMaterial(source)) {
    const row = NODE_CLASSES.find(([type]) => source.type === type);
    if (row !== undefined) row[2](copy, source);
  } else copy.copy(source);
  for (const [h, v] of own) dst[h] = v;
}

/**
 * Bring a copy up to date with its source, keeping its own hooks. `NodeMaterial.copy` copies INTO an object-valued
 * property it already holds (`this.map.copy(source.map)`): that throws for a texture the source lacks and would
 * overwrite a texture shared with other materials. Emptied first, every texture is taken over by reference.
 */
export function renewMaterialCopy(copy: THREE.Material, source: THREE.Material): void {
  const slots = copy as unknown as Record<string, unknown>;
  for (const k of Object.keys(slots)) if ((slots[k] as { isTexture?: boolean } | null)?.isTexture === true) slots[k] = null;
  copyMaterialKeepingHooks(copy, source);
}

// ---- the instance origin (kit world-X UV per instance) -------------------------------

/** A vec3 node, whatever made it. */
type Vec3 = ReturnType<typeof vec4>['xyz'];
type Vec4 = ReturnType<typeof vec4>;
type Mat4 = ReturnType<typeof mat4>;

/** An `InstancedMesh`'s matrix of the instance drawn, and its translation alone; `columns` their vertex buffer when they come from one. */
interface InstanceMatrix {
  readonly matrix: Mat4;
  readonly origin: Vec3;
  readonly columns: THREE.InstancedInterleavedBuffer | null;
}

/** The nodes that read an `InstancedMesh`'s matrices, by their attribute: a program binds them once, however often it reads them. */
const uniformMatrices = new WeakMap<THREE.InstancedBufferAttribute, InstanceMatrix>();
const columnMatrices = new WeakMap<THREE.InstancedBufferAttribute, InstanceMatrix>();

function uniformMatrix(im: THREE.InstancedBufferAttribute, count: number): InstanceMatrix {
  const matrix = (buffer(im.array as Float32Array, 'mat4', count) as unknown as { element(i: unknown): Mat4 }).element(instanceIndex);
  return { matrix, origin: matrix.mul(vec4(0, 0, 0, 1)).xyz, columns: null };
}

function columnMatrix(im: THREE.InstancedBufferAttribute): InstanceMatrix {
  const columns = new THREE.InstancedInterleavedBuffer(im.array as Float32Array, 16, 1);
  const [x, y, z, w] = [0, 4, 8, 12].map((at) => instancedBufferAttribute(columns as unknown as THREE.InstancedBufferAttribute, 'vec4', 16, at) as unknown as Vec4) as [Vec4, Vec4, Vec4, Vec4];
  return { matrix: mat4(x, y, z, w) as unknown as Mat4, origin: w.xyz, columns };
}

/** The matrix of the `InstancedMesh` being built (null: the mesh drawn is none). */
function instanceMatrixOf(builder: NodeBuilder): InstanceMatrix | null {
  const o = (builder as unknown as { object: THREE.Object3D }).object as THREE.InstancedMesh;
  const im = o !== null && o !== undefined && o.isInstancedMesh === true ? o.instanceMatrix : null;
  if (im === null || im.isInstancedBufferAttribute !== true) return null;
  // The program reads this mesh's own matrix buffer: three must not hand it to another instanced mesh of the material.
  (builder as unknown as { objectSpecific: boolean }).objectSpecific = true;
  const count = Math.max(im.count, 1);
  const fits = count * 16 * 4 <= (builder as unknown as { getUniformBufferLimit(): number }).getUniformBufferLimit();
  const known = fits ? uniformMatrices : columnMatrices;
  let nodes = known.get(im);
  if (nodes === undefined) known.set(im, (nodes = fits ? uniformMatrix(im, count) : columnMatrix(im)));
  const columns = nodes.columns;
  if (columns !== null)
    OnBeforeFrameUpdate(() => {
      if (columns.version !== im.version) columns.version = im.version;
    });
  return nodes;
}

/**
 * The instance's translation (object space) when the mesh drawn is an
 * `InstancedMesh` or an automatic batch (instance-matrix columns), else (0,0,0). Reads the instance matrices the way three's
 * instancing does (a uniform buffer while they fit, else an instanced
 * attribute kept in step with the matrices), so moving an instance moves its
 * UV shift. Vertex stage.
 */
export const instanceOrigin = Fn((builder: NodeBuilder) => {
  // An automatic batch's instances (instance-matrix columns of its geometry).
  if (buildReadsCopyColumns(builder)) return instanceOriginFromColumns();
  return (instanceMatrixOf(builder)?.origin as ReturnType<typeof vec3> | undefined) ?? vec3(0, 0, 0);
});

/**
 * A draw's copy root and bend factor, by the object being built. Keyed by the drawn object, not the builder: a
 * TSL function receives the builder behind a proxy made anew for each call, so the placement and the material's
 * position stage never see the same builder object. One build runs at a time, and a placement sets its draw's
 * values before the material's position stage reads them in the same build.
 */
const copyRoots = new WeakMap<object, { readonly root: unknown; readonly point: (p: unknown) => unknown }>();
const copyBends = new WeakMap<object, unknown>();
const drawOf = (builder: NodeBuilder): object | null => ((builder as unknown as { object?: object | null }).object ?? null);

/**
 * A placement tells the build where its copy stands, and where the copy has a point of the mesh (object space; inside
 * the placement, before the material's position node).
 */
export function setCopyRoot(builder: NodeBuilder, root: unknown, point: (p: unknown) => unknown): void {
  const o = drawOf(builder);
  if (o !== null) copyRoots.set(o, { root, point });
}

/**
 * Where the drawn copy stands (object space): a GPU placement's root, else
 * the instance's translation ({@link instanceOrigin}), else the object's
 * origin. What a vertex's height above its plant is measured from. Vertex stage.
 */
export const copyRoot = Fn((builder: NodeBuilder) => {
  const o = drawOf(builder);
  return ((o !== null ? copyRoots.get(o)?.root : undefined) as ReturnType<typeof vec3> | undefined) ?? instanceOrigin();
});

/** Where the drawn copy has the point `p` of its mesh (a vec3 node of the mesh's own space; object space), placed as its vertices are. Vertex stage. */
export function copyPoint(builder: NodeBuilder, p: Vec3): Vec3 {
  const o = drawOf(builder);
  const placed = o !== null ? copyRoots.get(o) : undefined;
  if (placed !== undefined) return placed.point(p) as Vec3;
  const matrix = buildReadsCopyColumns(builder) ? instanceMatrixFromColumns() : instanceMatrixOf(builder)?.matrix;
  return matrix === undefined ? p : matrix.mul(vec4(p, 1)).xyz;
}

/** A placement tells the build how readily its copies give way to subjects (a float node; inside the placement). */
export function setCopyBend(builder: NodeBuilder, bend: unknown): void {
  const o = drawOf(builder);
  if (o !== null) copyBends.set(o, bend);
}

/** The drawn copy's factor on the subjects' push (its scatter or cover rule's `bendAway`; else 1: a placed model, an instance set). Vertex stage. */
export const copyBend = Fn((builder: NodeBuilder) => {
  const o = drawOf(builder);
  return ((o !== null ? copyBends.get(o) : undefined) as ReturnType<typeof float> | undefined) ?? float(1);
});

/**
 * `material.userData[ROOT_COLOUR_KEY]`: the material blends its copies' bases toward the surface under them, so a
 * placement reads that colour only for a material that asks (the read costs a texel per vertex).
 */
export const ROOT_COLOUR_KEY = '__tlRootColour';

const copySurfaces = new WeakMap<object, unknown>();

/** A placement tells the build the surface's colour under its copy (a vec4 node: linear RGB, A 1 where known, else 0; vertex stage). */
export function setCopySurface(builder: NodeBuilder, surface: unknown): void {
  const o = drawOf(builder);
  if (o !== null) copySurfaces.set(o, surface);
}

/** The surface colour under the drawn copy (a vertex-stage vec4 node), or null where its placement knows none (a placed model, stored scatter, a block layer's points). */
export function copySurface(builder: NodeBuilder): ReturnType<typeof vec4> | null {
  const o = drawOf(builder);
  return ((o !== null ? copySurfaces.get(o) : undefined) as ReturnType<typeof vec4> | undefined) ?? null;
}

// ---- the normal map's green (tangent frames) ---------------------------------------

/**
 * Whether three.js derives a mesh's tangent frame from its texture
 * coordinates (it has no tangents). That frame's bitangent runs along +v; the
 * engine loads textures with v = 0 the top row (flipY off, as glTF), so +v
 * points down the image while a normal map's green points up it (OpenGL /
 * glTF convention): the green is turned around there. A mesh with tangents
 * (glTF's, the block mesher's) has its bitangent up the image already.
 */
export function derivesTangentFrame(geometry: { getAttribute(name: string): unknown } | null | undefined): boolean {
  return geometry === null || geometry === undefined || geometry.getAttribute('tangent') === undefined;
}

/**
 * The sign a tangent-space normal's y takes on the mesh being built: −1 where
 * the frame is derived from the texture coordinates, else 1 (see
 * {@link derivesTangentFrame}). three.js builds a program per vertex layout,
 * so one material draws right on meshes with and without tangents.
 */
export const normalGreenSign = Fn((builder: NodeBuilder) => float(derivesTangentFrame((builder as unknown as { geometry?: THREE.BufferGeometry | null }).geometry) ? -1 : 1));

// ---- per-mesh looks (never a shared material) ---------------------------------------

/** The selection tint of the editor's Scene view (emissive, on the entity's own material). */
export const SELECTION_HIGHLIGHT_EMISSIVE = 0x2a4a80;

type EmissiveCapable = THREE.Material & { emissive?: THREE.Color; emissiveIntensity?: number };

/**
 * The selection tint on a mesh's own (unshared) material: emissive on or
 * back to none. Works on both renderers (the node renderer reads `emissive`
 * each frame).
 */
export function setSelectionHighlight(material: THREE.Material | THREE.Material[] | undefined, on: boolean): void {
  if (material === undefined || Array.isArray(material)) return;
  const m = material as EmissiveCapable;
  if (m.emissive !== undefined) m.emissive.setHex(on ? SELECTION_HIGHLIGHT_EMISSIVE : 0x000000);
}

/** `mesh.userData[OWN_MATERIAL_KEY]`: the mesh wears its own copy of a shared material (a look override). */
export const OWN_MATERIAL_KEY = '__tlOwnMaterial';
/**
 * `material.userData[SHARED_MATERIAL_KEY] = true` marks a material
 * several objects draw with (deduplicated box materials, a model's material
 * shared by its placements): a per-object look copies it first.
 */
export const SHARED_MATERIAL_KEY = '__tlSharedMaterial';

/** The own copy a mesh wears for its look, the material it was taken from, and that one's version then (each change in place raises it). */
interface OwnCopy {
  readonly copy: THREE.Material;
  readonly source: THREE.Material;
  version: number;
}
const ownCopies = new WeakMap<THREE.Object3D, OwnCopy>();

/** Whether other objects may draw with the material a mesh wears. */
const wearsShared = (mesh: THREE.Mesh): boolean => mesh.userData[SOURCE_MATERIAL_KEY] !== undefined || (mesh.material as THREE.Material | undefined)?.userData?.[SHARED_MATERIAL_KEY] === true;

/** Take a mesh's own copy off: it wears the material the copy was taken from again. */
function dropOwnCopy(mesh: THREE.Mesh, own: OwnCopy): void {
  ownCopies.delete(mesh);
  dropMark(mesh.userData, OWN_MATERIAL_KEY);
  if (mesh.material === own.copy) mesh.material = own.source;
  own.copy.dispose();
}

/** A mesh wearing a shared material gets its own copy of it; one that has its copy gets it up to date. */
function wearOwnCopy(mesh: THREE.Mesh): void {
  const own = ownCopies.get(mesh);
  if (own !== undefined && own.copy === mesh.material) {
    if (own.version === own.source.version) return;
    renewMaterialCopy(own.copy, own.source);
    dropMark(own.copy.userData, SHARED_MATERIAL_KEY);
    own.copy.needsUpdate = true;
    own.version = own.source.version;
    return;
  }
  // Another material was put on since.
  if (own !== undefined) dropOwnCopy(mesh, own);
  if (!wearsShared(mesh)) return;
  const source = mesh.material as THREE.Material;
  const copy = cloneMaterial(source);
  dropMark(copy.userData, SHARED_MATERIAL_KEY);
  mesh.material = copy;
  mesh.userData[OWN_MATERIAL_KEY] = true;
  ownCopies.set(mesh, { copy, source, version: source.version });
}

/**
 * Whether the looks put on under `root` are behind its materials: one changed in place since (a texture that arrived
 * goes on the shared material, not on the own copies of it), or another was put on.
 */
export function entityLookBehind(root: THREE.Object3D): boolean {
  let behind = false;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (behind || mesh.isMesh !== true || Array.isArray(mesh.material)) return;
    const own = ownCopies.get(mesh);
    behind = own === undefined ? wearsShared(mesh) : own.copy !== mesh.material || own.version !== own.source.version;
  });
  return behind;
}

/**
 * Release the own copies `setEntityLook` made under `root` (the
 * object leaves the scene, or its materials change): its meshes wear the shared materials again (never disposed here).
 */
export function releaseEmissiveLooks(root: THREE.Object3D): void {
  root.traverse((o) => {
    const own = ownCopies.get(o);
    if (own !== undefined) dropOwnCopy(o as THREE.Mesh, own);
  });
}

/**
 * A look override on every mesh under `root` — an emissive
 * colour and intensity and/or a tint multiplied into each material's own
 * colour — or back to each material's own (`look` null; a field left out
 * keeps the material's own value). A mesh wearing a shared project material
 * (or a material marked shared) first gets its own copy (hooks
 * included), so nothing else changes. Works on
 * both renderers: the node materials read `color`, `emissive` and
 * `emissiveIntensity` as uniforms every frame.
 */
export function setEntityLook(root: THREE.Object3D, look: { emissive?: string; emissiveIntensity?: number; tint?: string } | null): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh === true && !Array.isArray(mesh.material)) wearOwnCopy(mesh);
    const mat = mesh.material as (EmissiveCapable & { color?: THREE.Color }) | EmissiveCapable[] | undefined;
    if (mat === undefined || Array.isArray(mat)) return;
    if (mat.emissive !== undefined) {
      if (mat.userData['baseEmissive'] === undefined) {
        mat.userData['baseEmissive'] = mat.emissive.getHex();
        mat.userData['baseEmissiveIntensity'] = mat.emissiveIntensity ?? 1;
      }
      if (look === null || (look.emissive === undefined && look.emissiveIntensity === undefined)) {
        mat.emissive.setHex(mat.userData['baseEmissive'] as number);
        mat.emissiveIntensity = mat.userData['baseEmissiveIntensity'] as number;
      } else {
        if (look.emissive !== undefined) mat.emissive.set(look.emissive);
        else mat.emissive.setHex(mat.userData['baseEmissive'] as number);
        mat.emissiveIntensity = look.emissiveIntensity ?? 1;
      }
    }
    // The tint multiplies the material's own colour (the base kept the first time).
    const color = (mat as { color?: THREE.Color }).color;
    if (color !== undefined && color.isColor === true) {
      if (look?.tint !== undefined) {
        if (mat.userData['baseColor'] === undefined) mat.userData['baseColor'] = color.getHex();
        color.setHex(mat.userData['baseColor'] as number).multiply(new THREE.Color(look.tint));
      } else if (mat.userData['baseColor'] !== undefined) {
        color.setHex(mat.userData['baseColor'] as number);
        delete mat.userData['baseColor'];
      }
    }
  });
}
