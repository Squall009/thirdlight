/**
 * Static batching: the meshes of objects that never move, merged into one
 * geometry per material and world cell.
 *
 * Automatic instancing (`batching.ts`) needs several copies of one mesh, so a
 * scene of unique placed models (a village of props placed once, mirrored
 * parts) still draws most of them one by one, in the main pass and again in
 * the shadow pass. Here the meshes of `static` objects that draw alone and
 * share a material, shadow flags, vertex layout, scene and world cell are
 * copied into one geometry in world space (Unity's static batching, Godot's
 * mesh merging) and drawn as one mesh per cell. The members stay where they
 * are — entities, picking, bounds, colliders and scripts keep working on them
 * — and only move to the batched layer, which cameras do not draw.
 *
 * - **Levels of detail:** a merged geometry holds every level of a member's
 *   LOD (the levels not drawn yet are copied with it), and its index lists
 *   only the levels attached now. A level switch, a hidden member or one
 *   that moves rewrites the cell's index, not its vertices.
 * - **Moving and hiding:** a member a script moves or hides leaves the merged
 *   draw at once (it is drawn on its own or not at all); after it has stayed
 *   put for {@link MERGE_QUIET_MS} its vertices are written again where they
 *   were and it rejoins.
 * - **Built when:** at load in Play and the export (all at once, before the
 *   frame is drawn); after that, and in the editor, in the background, a cell
 *   per frame within a time budget, the members drawn alone until it is
 *   ready. While members keep coming to a cell it is copied ever more rarely,
 *   and what it holds of those that stayed as they were is taken along.
 * - **Scenes:** the scope a host marks (its scene) is part of the key, so a
 *   scene unload or reload drops or rebuilds only its own cells; a host marks
 *   no object kept loaded across scenes.
 * - **Vertex paint:** a painted member's paint (`tlPaint`) is copied with its
 *   vertices; it is not part of the layout, so painted and unpainted members
 *   share a cell, the unpainted ones' paint 0. A cell without painted members
 *   has no paint attribute (the program it had).
 * - **Not merged:** materials that read the object's own frame (its origin or
 *   object-space position: the result would be the world's), vertex layouts
 *   that differ, morph targets — and everything instancing refuses.
 *
 * The merged copies cost GPU memory beside the sources (a source drawn only
 * through its cell is never uploaded); diagnostics report the bytes. There is
 * no count cap.
 */
import * as THREE from 'three';

import { LIGHT_LAYERS_ALL, type LocalLightMode } from '@thirdlight/project-model';
import { frameArbiter } from '@thirdlight/shared';

import type { BatchKeyParts } from './batching';
import { choosesWhatIsDrawn } from './draw-hooks';
import { STAND_INS_KEY } from './first-draws';
import { LIGHT_LAYERS_KEY, ROOM_KEY } from './light-layers';
import { SEE_THROUGH_KEY } from './see-through';
import { SEE_THROUGH_MEMBERS_KEY, type SeeThroughMembers } from './see-through-occluders';
import { LOCAL_LIGHTS_KEY } from './local-lights';
import { SURFACE_READ } from './surface-cache-lookup';
import { SURFACE_READ_KEY, SURFACE_SLOT_ATTRIBUTE, surfaceSlotOf } from './surface-cache-read';
import { LOD_OWNER_KEY } from './lod-switch';
import { OCCLUDER_EARLY_RENDER_ORDER, setOccluderMarks } from './occluders';
import { DECAL_LAYERS_KEY } from './projected-decals';
import { setCasterBoundsTest, STATIC_CASTER_KEY } from './shadow-casters';
import { takeOut } from './take-out';
import { dropMark } from './user-marks';
import { PAINT_ATTRIBUTE } from './vertex-paint-draw';
import { SphereSide, type CullView, type ViewCullable, type ViewCuller } from './view-cull';
import { ViewSlack } from './view-slack';

/** `mesh.userData[STATIC_KEY]`: the scope (a scene id) of a mesh whose object never moves; absent: not static. */
export const STATIC_KEY = '__tlStatic';

/** `material.userData[OBJECT_FRAME_KEY]`: the material reads the object's own frame (its origin, object-space position), so it is never merged. */
export const OBJECT_FRAME_KEY = '__tlObjectFrame';

/**
 * The render order of a merged cell: ahead of the other opaque objects (all
 * of order 0: a mesh with an order of its own is never merged), nearest
 * first among the cells. A cell is up to a cell wide, so its centre, which
 * three sorts by, says little about its nearest walls: by centre it was
 * drawn after the props in front of its far side, and every pixel of those
 * that its walls cover was shaded for nothing (the village class: 142 → 154
 * fps on WebGPU, GPU-bound). The level's dense static geometry is the
 * occluder; what stands in front of it still passes the depth test. An order,
 * not a sort function: a comparator reading a flag per comparison cost
 * 0.1 ms a frame in the sorts of a village-sized level.
 */
export const MERGED_RENDER_ORDER = OCCLUDER_EARLY_RENDER_ORDER;

/** How long a static member must stay put after a move before it rejoins its merged draw (ms). */
export const MERGE_QUIET_MS = 500;

/** Fewest members wanting a cell before it is built (one alone draws the same either way). */
export const MIN_MERGE = 2;

/**
 * A build copies all of a cell. Where members keep coming (a scene that joins the loaded ones), the cell is built again
 * after twice as long a rest each time, up to this many updates; one calm for {@link CALM_UPDATES} starts anew.
 */
const MAX_REST_UPDATES = 32;
const CALM_UPDATES = 600;

/** Mark every plain mesh under `root` as static within `scope` (the host's scene); its instanced meshes cast into the static shadow map. */
export function markStatic(root: THREE.Object3D, scope: string): void {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh !== true) return;
    if ((m as THREE.InstancedMesh).isInstancedMesh !== true) m.userData[STATIC_KEY] = scope;
    else m.userData[STATIC_CASTER_KEY] = true;
  });
}

/** What `root` holds is not static after all: the marks of {@link markStatic} go. */
export function unmarkStatic(root: THREE.Object3D): void {
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh !== true) return;
    dropMark(o.userData, STATIC_KEY);
    if ((o as THREE.InstancedMesh).isInstancedMesh === true) dropMark(o.userData, STATIC_CASTER_KEY);
  });
}

/** The static scope of a mesh (null: not static). */
export function staticScopeOf(mesh: THREE.Object3D): string | null {
  const s = mesh.userData[STATIC_KEY];
  return typeof s === 'string' ? s : null;
}

/** Attributes written in world space (always float); the rest are copied as stored. */
const TRANSFORMED: Readonly<Record<string, number>> = { position: 3, normal: 3, tangent: 4 };

const layouts = new WeakMap<THREE.BufferGeometry, string | null>();

/**
 * The vertex layout geometries must share to be merged: attribute names,
 * sizes and (for the copied ones) storage. Null: not mergeable (no
 * positions, morph targets, an attribute in an unexpected shape).
 */
export function mergeLayout(g: THREE.BufferGeometry): string | null {
  if (layouts.has(g)) return layouts.get(g)!;
  let out: string | null = null;
  const morph = Object.values(g.morphAttributes).some((list) => list.length > 0);
  if (!morph && g.getAttribute('position') !== undefined) {
    const parts: string[] = [];
    for (const name of Object.keys(g.attributes).sort()) {
      // Paint is copied where a member has it and 0 where not: members merge with or without it.
      if (name === PAINT_ATTRIBUTE) continue;
      const a = g.getAttribute(name) as THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
      const want = TRANSFORMED[name];
      if (want !== undefined) {
        if (a.itemSize !== want) {
          parts.length = 0;
          break;
        }
        parts.push(`${name}:${want}:f`);
      } else {
        const array = (a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute === true ? (a as THREE.InterleavedBufferAttribute).data.array : (a as THREE.BufferAttribute).array;
        parts.push(`${name}:${a.itemSize}:${array.constructor.name}:${a.normalized ? 1 : 0}`);
      }
    }
    if (parts.length > 0) out = parts.join(',');
  }
  layouts.set(g, out);
  return out;
}

/** Why a batchable mesh is not merged (null: it may be). */
export function mergeRefusal(mesh: THREE.Mesh): string | null {
  const mat = mesh.material as THREE.Material;
  if (mat.userData[OBJECT_FRAME_KEY] === true) return 'reads the object frame';
  if (mergeLayout(mesh.geometry) === null) return 'vertex layout';
  return null;
}

export interface StaticMergeDiagnostics {
  /** Merged cells drawn (each one draw per pass). */
  readonly cells: number;
  /**
   * Of those, the cells whose draw in the view's pass holds triangles: culled for the view with members in it, or not
   * culled for it (all drawn). A view looking at merged objects with this at 0 draws only their shadows.
   */
  readonly viewDrawn: number;
  /** Meshes drawn through them. */
  readonly merged: number;
  /** Meshes copied into them (every LOD level and member drawn alone or hidden now included). */
  readonly slots: number;
  /** Cells waiting to be built (their members drawn alone meanwhile). */
  readonly pending: number;
  /** GPU bytes of the merged copies: vertices and indices. */
  readonly vertexBytes: number;
  readonly indexBytes: number;
  /** Cells built in the last frame, since the batcher was made, and the last frame's build time (ms). */
  readonly builds: number;
  readonly buildsTotal: number;
  readonly buildMs: number;
}

export interface StaticMergerOptions {
  /** Side of a world cell, m. */
  readonly cellSize: number;
  /**
   * Build time per frame (ms; Infinity: every pending cell before the frame is drawn; absent: the frame arbiter's
   * `staticMerge` slice, the editor's and Play's background budget; at least one cell is built where a frame has any).
   */
  readonly budgetMs?: number;
  /**
   * Build time per frame once the first cells are built and none is left
   * waiting (absent: the arbiter's `staticMerge` slice): with an unlimited
   * `budgetMs` a run's level is merged before its first frame, while a later
   * dig or streamed chunk rebuilds its square over frames instead of in one.
   */
  readonly settledBudgetMs?: number;
  /** Where merged meshes are drawn. */
  readonly scene: THREE.Scene;
  /** A member started (or stopped) being drawn through its cell outside a `want` call (a cell was built or dropped). */
  readonly onMerged: (mesh: THREE.Mesh, on: boolean) => void;
  /** What a mesh would be grouped by (null: not batchable), for the levels of a LOD not attached yet. */
  readonly partsOf: (mesh: THREE.Mesh) => BatchKeyParts | null;
  readonly now?: () => number;
  /** Culls each cell's members against the view (`view-cull.ts`; absent: a cell draws all of them). */
  readonly viewCull?: ViewCuller;
  /** The entity a member draws for (null: none); a cell whose members all draw for one carries it ({@link mergedOwnerOf}). */
  readonly ownerOf?: (mesh: THREE.Mesh) => string | null;
}

export interface StaticMerger {
  /**
   * `mesh` (static, batchable, drawn alone, still) wants its cell: true when
   * it is drawn through it from this frame on, false while the cell is not
   * built yet (it is then announced through `onMerged`).
   */
  want(mesh: THREE.Mesh, parts: BatchKeyParts, scope: string): boolean;
  /** `mesh` is drawn alone (or not at all) from now: it leaves its cell's draw (its copy stays for later). */
  unwant(mesh: THREE.Mesh): void;
  /** `mesh` is gone for good: its copy goes with the next build of its cell. */
  drop(mesh: THREE.Mesh): void;
  /** The merged cell's draw `mesh` is drawn through now (null: none, it is drawn alone). */
  drawOf(mesh: THREE.Mesh): THREE.Mesh | null;
  /** Build what is pending (within the budget) and rewrite the changed indices; before the draw. */
  update(): void;
  /** Work is left for later frames (a host drawing on demand draws again). */
  pending(): boolean;
  diagnostics(): StaticMergeDiagnostics;
  dispose(): void;
}

interface Slot {
  readonly mesh: THREE.Mesh;
  readonly cell: Cell;
  readonly geometry: THREE.BufferGeometry;
  /** What its geometry held when its vertices were written ({@link contentStamp}). */
  stamp: number;
  /** Its vertices in the built geometry (-1: not built yet) and its range in the cell's full index. */
  vStart: number;
  vCount: number;
  iStart: number;
  iCount: number;
  /** The world matrix its vertices were written with, and whether its triangles were turned (a mirroring matrix). */
  readonly matrix: Float64Array;
  flipped: boolean;
  /** Its world-space bounding sphere as written (centre xyz, radius). */
  readonly sphere: Float64Array;
  wanted: boolean;
  /** In the drawn index. */
  active: boolean;
}

interface Built extends ViewCullable {
  readonly mesh: THREE.Mesh;
  readonly geometry: THREE.BufferGeometry;
  /** Every slot's triangles (vertex indices of the built geometry), in slot order. */
  readonly template: Uint32Array;
  readonly index: THREE.BufferAttribute;
  readonly vertices: number;
  readonly vertexBytes: number;
  /** The slots in the drawn index (in slot order), and the index entries they fill. */
  drawnSlots: Slot[];
  full: number;
  /** Bumped when a slot is moved in place (its vertices written again). */
  moves: number;
  /** Every vertex's bounds (the geometry's sphere is moved to sort the draw: `cullableCell`). */
  readonly bounds: THREE.Sphere;
  /** What the view's draw holds, as last culled for `camera` (null: not culled for it; it draws all). */
  viewDraw?(camera: THREE.Camera): MergedViewDraw | null;
}

/** What a merged cell's view draw holds: its index's leading `count` entries, inside `box` (world min xyz, max xyz) and `sphere` round it (centre xyz, radius). */
export interface MergedViewDraw {
  readonly count: number;
  readonly box: Float64Array;
  readonly sphere: Float64Array;
}

interface Cell {
  readonly key: string;
  readonly material: THREE.Material;
  readonly castShadow: boolean;
  readonly receiveShadow: boolean;
  /** The light layers of its members (one merged draw has one set of lights). */
  readonly lightLayers: number;
  /** Their local-light mode when set (one merged draw has one). */
  readonly localLights: LocalLightMode | undefined;
  /** Their room (one merged draw is lit by one room's lights and hidden with it). */
  readonly room: number | undefined;
  /** Their decal layers when set (one merged draw has one mask). */
  readonly decalLayers: number | undefined;
  /** Their render order as decals (null: not decals): one merged draw has one place among the decals. */
  readonly decalOrder: number | null;
  /** Their occluder marks (occluders.ts): one merged draw counts as an occluder or not. */
  readonly occluder: string;
  /** Whether they fade round see-through subjects (see-through.ts): one merged draw fades or not. */
  readonly seeThrough: boolean;
  /** The kind of static surface whose light they read from the surface cache (undefined: none): one merged draw reads one kind. */
  readonly surfaceRead: number | undefined;
  readonly slots: Set<Slot>;
  built: Built | null;
  /** Slots without vertices in the build, or too many dead ones. */
  needsBuild: boolean;
  /** Vertices of dropped slots still in the build. */
  dead: number;
  wanted: number;
  /** The update a slot was last added in, and how many without one a build in the background waits for (more may arrive). */
  addedAt: number;
  rest: number;
  /** The update it was last built in. */
  builtAt: number;
  unlisten: () => void;
}

/** Where a member is, while a shadow map asks for it. */
const memberCentre = new THREE.Vector3();

export const sameMatrix = (a: Float64Array, e: readonly number[]): boolean => {
  for (let k = 0; k < 16; k += 1) if (a[k] !== e[k]) return false;
  return true;
};

/** The source's triangles as vertex indices (its draw range; a non-indexed geometry's in order). */
export function sourceIndices(g: THREE.BufferGeometry): { read: (i: number) => number; start: number; count: number } {
  const index = g.getIndex();
  const total = index !== null ? index.count : g.getAttribute('position').count;
  const start = Math.max(0, g.drawRange.start);
  const count = Math.max(0, Math.min(total - start, g.drawRange.count));
  const n = count - (count % 3);
  return index !== null ? { read: (i) => index.getX(i), start, count: n } : { read: (i) => i, start, count: n };
}

const tmpM = new THREE.Matrix4();
const tmpN = new THREE.Matrix3();
const tmpR = new THREE.Matrix3();

/** An attribute's numbers as they lie in its array: `stride` apart from `offset` on (those stored in another form, as they read). */
function numbersOf(a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): { readonly array: ArrayLike<number>; readonly stride: number; readonly offset: number } {
  const size = a.itemSize;
  if (a.normalized || (a as { isFloat16BufferAttribute?: boolean }).isFloat16BufferAttribute === true) {
    const array = new Float32Array(a.count * size);
    for (let i = 0; i < a.count; i += 1) for (let k = 0; k < size; k += 1) array[i * size + k] = a.getComponent(i, k);
    return { array, stride: size, offset: 0 };
  }
  const woven = a as THREE.InterleavedBufferAttribute;
  return woven.isInterleavedBufferAttribute === true ? { array: woven.data.array, stride: woven.data.stride, offset: woven.offset } : { array: (a as THREE.BufferAttribute).array, stride: size, offset: 0 };
}

/** `n` positions brought into the world by `m` and written to `dst` from `at` on; `sphere`: that round their box. */
function placePositions(src: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, n: number, m: THREE.Matrix4, dst: { [i: number]: number }, at: number, sphere: Float64Array): void {
  const { array, stride, offset } = numbersOf(src);
  const [a, b, c, d, e, f, g, h, i, j, k, l, tx, ty, tz, tw] = m.elements;
  let x0 = Infinity;
  let y0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let z1 = -Infinity;
  for (let v = 0, o = offset, to = at; v < n; v += 1, o += stride, to += 3) {
    const px = array[o]!;
    const py = array[o + 1]!;
    const pz = array[o + 2]!;
    const w = 1 / (d * px + h * py + l * pz + tw);
    const x = (a * px + e * py + i * pz + tx) * w;
    const y = (b * px + f * py + j * pz + ty) * w;
    const z = (c * px + g * py + k * pz + tz) * w;
    dst[to] = x;
    dst[to + 1] = y;
    dst[to + 2] = z;
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (z < z0) z0 = z;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
    if (z > z1) z1 = z;
  }
  if (n === 0) sphere.fill(0);
  else {
    sphere[0] = (x0 + x1) / 2;
    sphere[1] = (y0 + y1) / 2;
    sphere[2] = (z0 + z1) / 2;
    sphere[3] = Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2;
  }
}

/** `n` directions turned by `m`, each of length 1, written to `dst` from `at` on (`size` 4: with their fourth number, turned round for a mirroring matrix). */
function placeDirections(src: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, n: number, m: THREE.Matrix3, dst: { [i: number]: number }, at: number, size: number, mirrored: boolean): void {
  const { array, stride, offset } = numbersOf(src);
  const [a, b, c, d, e, f, g, h, i] = m.elements;
  for (let v = 0, o = offset, to = at; v < n; v += 1, o += stride, to += size) {
    const px = array[o]!;
    const py = array[o + 1]!;
    const pz = array[o + 2]!;
    const x = a * px + d * py + g * pz;
    const y = b * px + e * py + h * pz;
    const z = c * px + f * py + i * pz;
    const l = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    dst[to] = x * l;
    dst[to + 1] = y * l;
    dst[to + 2] = z * l;
    // A mirroring matrix turns the bitangent's handedness (bitangent = w × cross(normal, tangent)).
    if (size === 4) dst[to + 3] = array[o + 3]! * (mirrored ? -1 : 1);
  }
}

/** Write a slot's vertices into the built attributes at its place, in world space. */
export function writeVertices(attrs: ReadonlyMap<string, THREE.BufferAttribute>, slot: Pick<Slot, 'geometry' | 'matrix' | 'vStart' | 'vCount' | 'sphere'> & { readonly mesh?: THREE.Object3D }): void {
  const g = slot.geometry;
  tmpM.fromArray(slot.matrix);
  tmpN.getNormalMatrix(tmpM);
  tmpR.setFromMatrix4(tmpM);
  const mirrored = tmpM.determinant() < 0;
  const n = slot.vCount;
  for (const [name, out] of attrs) {
    const src = g.getAttribute(name) as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
    const size = out.itemSize;
    const dst = out.array as unknown as { [i: number]: number; set(a: ArrayLike<number>, at: number): void; fill(v: number, start: number, end: number): void };
    const base = slot.vStart * size;
    // A static model's slot on each of its vertices: its pixels read the surface cache by it.
    if (name === SURFACE_SLOT_ATTRIBUTE) {
      dst.fill(slot.mesh === undefined ? 0 : surfaceSlotOf(slot.mesh), base, base + n * size);
      continue;
    }
    // An unpainted member of a cell with paint: no paint.
    if (src === undefined) {
      dst.fill(0, base, base + n * size);
      continue;
    }
    if (name === 'position') placePositions(src, n, tmpM, dst, base, slot.sphere);
    else if (name === 'normal' || name === 'tangent') placeDirections(src, n, name === 'normal' ? tmpN : tmpR, dst, base, size, mirrored);
    else if ((src as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute === true) {
      const ia = src as THREE.InterleavedBufferAttribute;
      const data = ia.data.array;
      const stride = ia.data.stride;
      for (let i = 0; i < n; i += 1) for (let k = 0; k < size; k += 1) dst[base + i * size + k] = data[i * stride + ia.offset + k]!;
    } else {
      dst.set((src as THREE.BufferAttribute).array.subarray(0, n * size), base);
    }
  }
}

/** What a geometry's attributes hold, as a number that changes when one of them is written again. */
function contentStamp(g: THREE.BufferGeometry): number {
  let sum = 0;
  for (const name in g.attributes) {
    const a = g.attributes[name] as THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
    sum += 1 + ((a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute === true ? (a as THREE.InterleavedBufferAttribute).data.version : (a as THREE.BufferAttribute).version);
  }
  return sum;
}

/** Take a slot's vertices from where they lie in an earlier build (`before`, from vertex `from` on), written there as they still are; its sphere holds. */
function takeVertices(attrs: ReadonlyMap<string, THREE.BufferAttribute>, slot: Slot, before: THREE.NormalBufferAttributes, from: number): void {
  const anew = new Map<string, THREE.BufferAttribute>();
  for (const [name, out] of attrs) {
    const was = before[name] as THREE.BufferAttribute | undefined;
    // (A slot of the surface cache may be another by now, and paint may have come to the cell with a new member.)
    if (was === undefined || name === SURFACE_SLOT_ATTRIBUTE || was.itemSize !== out.itemSize || was.array.constructor !== out.array.constructor) {
      anew.set(name, out);
      continue;
    }
    const size = out.itemSize;
    (out.array as Float32Array).set((was.array as Float32Array).subarray(from * size, (from + slot.vCount) * size), slot.vStart * size);
  }
  if (anew.size > 0) writeVertices(anew, slot);
}

/** A slot's triangles into the template at its place (turned for a mirroring matrix, so the front faces stay front). */
export function writeTriangles(template: Uint32Array, slot: Pick<Slot, 'geometry' | 'vStart' | 'iStart' | 'flipped'>): void {
  const { start, count } = sourceIndices(slot.geometry);
  const index = slot.geometry.getIndex()?.array ?? null;
  const o = slot.vStart;
  const [second, third] = slot.flipped ? [2, 1] : [1, 2];
  for (let t = 0, at = slot.iStart; t < count; t += 3, at += 3) {
    const from = start + t;
    template[at] = (index === null ? from : index[from]!) + o;
    template[at + second] = (index === null ? from + 1 : index[from + 1]!) + o;
    template[at + third] = (index === null ? from + 2 : index[from + 2]!) + o;
  }
}

/** The box and the sphere round what a merged geometry holds, as three works them out (its own way reads each vertex through a vector, three times over). */
function boundMerged(g: THREE.BufferGeometry): void {
  const p = g.getAttribute('position').array;
  const box = (g.boundingBox ??= new THREE.Box3()).makeEmpty();
  const { min, max } = box;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i]!;
    const y = p[i + 1]!;
    const z = p[i + 2]!;
    if (x < min.x) min.x = x;
    if (y < min.y) min.y = y;
    if (z < min.z) min.z = z;
    if (x > max.x) max.x = x;
    if (y > max.y) max.y = y;
    if (z > max.z) max.z = z;
  }
  const sphere = (g.boundingSphere ??= new THREE.Sphere());
  const { x: cx, y: cy, z: cz } = box.getCenter(sphere.center);
  let far = 0;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i]! - cx;
    const y = p[i + 1]! - cy;
    const z = p[i + 2]! - cz;
    const d = x * x + y * y + z * z;
    if (d > far) far = d;
  }
  sphere.radius = Math.sqrt(far);
}

/** New attributes for `vertices` vertices of `first`'s layout (the transformed ones as floats), with paint when `painted`. */
export function layoutAttributes(first: THREE.BufferGeometry, vertices: number, painted = false): Map<string, THREE.BufferAttribute> {
  const attrs = new Map<string, THREE.BufferAttribute>();
  if (painted && first.getAttribute(PAINT_ATTRIBUTE) === undefined) attrs.set(PAINT_ATTRIBUTE, new THREE.BufferAttribute(new Uint8Array(vertices * 4), 4, true));
  for (const name of Object.keys(first.attributes)) {
    const src = first.getAttribute(name) as THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
    const size = src.itemSize;
    if (TRANSFORMED[name] !== undefined) attrs.set(name, new THREE.BufferAttribute(new Float32Array(vertices * size), size));
    else {
      const like = (src as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute === true ? (src as THREE.InterleavedBufferAttribute).data.array : (src as THREE.BufferAttribute).array;
      const Ctor = like.constructor as new (n: number) => THREE.TypedArray;
      attrs.set(name, new THREE.BufferAttribute(new Ctor(vertices * size), size, src.normalized));
    }
  }
  return attrs;
}

/**
 * One geometry in world space from meshes that share a vertex layout
 * (`mergeLayout`): what a bake draws instead of the meshes one by one. All
 * their triangles are in its index (mirrored ones turned, so front faces stay
 * front); nothing of it is kept up to date.
 */
export function mergeWorldGeometry(parts: readonly { readonly geometry: THREE.BufferGeometry; readonly matrixWorld: THREE.Matrix4 }[]): THREE.BufferGeometry {
  let vertices = 0;
  let indices = 0;
  const slots = parts.map((p) => {
    const s = { geometry: p.geometry, vStart: vertices, vCount: p.geometry.getAttribute('position').count, iStart: indices, matrix: new Float64Array(p.matrixWorld.elements), flipped: p.matrixWorld.determinant() < 0, sphere: new Float64Array(4) };
    vertices += s.vCount;
    indices += sourceIndices(p.geometry).count;
    return s;
  });
  const geometry = new THREE.BufferGeometry();
  const attrs = layoutAttributes(parts[0]!.geometry, vertices);
  for (const [name, attr] of attrs) geometry.setAttribute(name, attr);
  const template = new Uint32Array(indices);
  for (const s of slots) {
    writeVertices(attrs, s);
    writeTriangles(template, s);
  }
  geometry.setIndex(new THREE.BufferAttribute(template, 1));
  boundMerged(geometry);
  return geometry;
}

/**
 * Write the drawn index from `list`'s triangles, in `order` (indices into
 * `list`) when given. Returns the index entries written.
 */
function fillIndex(b: Built, list: readonly Slot[], order: Uint32Array | null): number {
  const out = b.index.array as Uint16Array | Uint32Array;
  let n = 0;
  for (let k = 0; k < list.length; k += 1) {
    const s = list[order !== null ? order[k]! : k]!;
    out.set(b.template.subarray(s.iStart, s.iStart + s.iCount), n);
    n += s.iCount;
  }
  b.index.needsUpdate = true;
  return n;
}

/** The built cell behind each merged mesh, for tools that look inside a merged draw. */
const builtOf = new WeakMap<THREE.Mesh, Built>();
const cellOwners = new WeakMap<THREE.Object3D, string>();

/**
 * The one entity every member of a merged mesh draws for (a block layer's chunks), else null (members of several,
 * or not a merged mesh): an editor isolating that entity shows the cell, not only the members it draws alone.
 */
export function mergedOwnerOf(mesh: THREE.Object3D): string | null {
  return cellOwners.get(mesh) ?? null;
}

/** What the view's draw of a merged mesh holds for `camera` (null: not a merged mesh, or not culled for that camera). */
export function mergedViewDrawOf(mesh: THREE.Object3D, camera: THREE.Camera): MergedViewDraw | null {
  return builtOf.get(mesh as THREE.Mesh)?.viewDraw?.(camera) ?? null;
}

/**
 * The members a merged mesh draws now: each one's vertex range in the mesh's geometry (null: not a merged
 * mesh). Its index holds only these members' triangles, the view's in its leading part.
 */
export function mergedMembersOf(mesh: THREE.Object3D): { vStart: number; vCount: number }[] | null {
  const b = builtOf.get(mesh as THREE.Mesh);
  return b === undefined ? null : b.drawnSlots.map((s) => ({ vStart: s.vStart, vCount: s.vCount }));
}

/**
 * A built cell that culls its slots in the view: their triangles in view lead
 * the index, nearest first, and the view's pass draws only those
 * (`view-cull.ts`), every other pass all of them.
 */
function cullableCell(parts: Pick<Built, 'mesh' | 'geometry' | 'template' | 'index' | 'vertices' | 'vertexBytes' | 'bounds'>): Built {
  let culledFor: CullView | null = null;
  let culledStamp = -1;
  let inView = 0;
  /** Which slots were in view at the last cull, the drawn order and the depths it was sorted by. */
  let seen = new Uint8Array(0);
  let order = new Uint32Array(0);
  let depths = new Float32Array(0);
  let seenFor: Slot[] | null = null;
  /** How far the view may go on before one of them comes into it or leaves it. */
  const slack = new ViewSlack();
  /** The box over the members in view (min xyz, max xyz) and the sphere round it, made when asked (`boxed`: it is that of the last cull). */
  const box = new Float64Array(6);
  let boxed = false;
  const viewDrawn = { count: 0, box, sphere: new Float64Array(4) };
  const b: Built = {
    ...parts,
    drawnSlots: [],
    full: 0,
    moves: 0,
    cull(view) {
      if (culledFor === view && seenFor === b.drawnSlots && (culledStamp === view.stamp || slack.holds(view))) {
        culledStamp = view.stamp;
        return false;
      }
      culledFor = view;
      culledStamp = view.stamp;
      slack.begin(view);
      const list = b.drawnSlots;
      const fresh = seenFor !== list;
      if (fresh) {
        // The drawn slots changed (a level switch, a member leaving): the index is in slot order again.
        seenFor = list;
        if (seen.length < list.length) {
          seen = new Uint8Array(list.length);
          order = new Uint32Array(list.length);
          depths = new Float32Array(list.length);
        }
      }
      if (b.full === 0) {
        inView = 0;
        return false;
      }
      const all = b.bounds;
      const side = slack.side(view, all.center.x, all.center.y, all.center.z, all.radius);
      if (side === SphereSide.Outside) {
        inView = 0;
        boxed = false;
        seen.fill(0, 0, list.length);
        return false;
      }
      let changed = fresh;
      let n = 0;
      for (let i = 0; i < list.length; i += 1) {
        const sp = list[i]!.sphere;
        const v = side === SphereSide.Inside || slack.sees(view, sp[0]!, sp[1]!, sp[2]!, sp[3]!) ? 1 : 0;
        if (seen[i] !== v) {
          seen[i] = v;
          changed = true;
        }
        if (v === 1) n += list[i]!.iCount;
      }
      inView = n;
      boxed = false;
      if (!changed) return false;
      // In view first, nearest first (shaded once where they overlap), then the rest.
      let k = 0;
      for (let i = 0; i < list.length; i += 1) {
        if (seen[i] !== 1) continue;
        const sp = list[i]!.sphere;
        depths[i] = view.depth(sp[0]!, sp[1]!, sp[2]!);
        order[k++] = i;
      }
      order.subarray(0, k).sort((x, y) => depths[x]! - depths[y]!);
      const nearest = k > 0 ? list[order[0]!]!.sphere : null;
      for (let i = 0; i < list.length; i += 1) if (seen[i] !== 1) order[k++] = i;
      fillIndex(b, list, order);
      // three sorts the draw by its sphere's centre: at the nearest slot in view it is drawn about when that
      // object would be, not at the middle of the cell (the sphere still holds every vertex: culled by it in
      // every pass).
      const sphere = b.geometry.boundingSphere!;
      if (nearest === null) sphere.copy(all);
      else {
        sphere.center.set(nearest[0]!, nearest[1]!, nearest[2]!);
        sphere.radius = all.radius + sphere.center.distanceTo(all.center);
      }
      return true;
    },
  };
  const culledForView = (camera: THREE.Camera): boolean => culledFor !== null && culledStamp === culledFor.stamp && seenFor === b.drawnSlots && culledFor.is(camera);
  b.viewDraw = (camera) => {
    if (!culledForView(camera)) return null;
    viewDrawn.count = inView;
    if (!boxed) {
      // The members in view, bounded (an occlusion test of the view's draw needs no more than what it draws).
      boxed = true;
      box.fill(Infinity, 0, 3);
      box.fill(-Infinity, 3, 6);
      const list = b.drawnSlots;
      for (let i = 0; i < list.length; i += 1) {
        if (seen[i] !== 1) continue;
        const sp = list[i]!.sphere;
        for (let a = 0; a < 3; a += 1) {
          box[a] = Math.min(box[a]!, sp[a]! - sp[3]!);
          box[a + 3] = Math.max(box[a + 3]!, sp[a]! + sp[3]!);
        }
      }
      const s = viewDrawn.sphere;
      for (let a = 0; a < 3; a += 1) s[a] = (box[a]! + box[a + 3]!) / 2;
      s[3] = inView > 0 ? Math.hypot(box[3]! - box[0]!, box[4]! - box[1]!, box[5]! - box[2]!) / 2 : -1;
    }
    return viewDrawn;
  };
  // Per pass: the view draws the slots in view, any other camera (a shadow map) all of them.
  b.mesh.onBeforeRender = choosesWhatIsDrawn((_r, _s, camera) => {
    b.geometry.drawRange.count = culledForView(camera) ? inView : b.full;
  });
  return b;
}

export function createStaticMerger(options: StaticMergerOptions): StaticMerger {
  const now = options.now ?? (() => performance.now());
  const cells = new Map<string, Cell>();
  const slots = new Map<THREE.Mesh, Slot>();
  /** Cells to build, and cells whose drawn index changed this frame. */
  const queue = new Set<Cell>();
  const indexDirty = new Set<Cell>();
  /** Cells whose vertices were rewritten in place (uploaded and bounds again). */
  const vertexDirty = new Set<Cell>();
  let frame = 0;
  let builds = 0;
  let buildsTotal = 0;
  /** The first cells are built and nothing was left waiting: later builds take the settled budget. */
  let settled = false;
  let buildMs = 0;
  let disposed = false;

  const keyOf = (mesh: THREE.Mesh, parts: BatchKeyParts, scope: string): string | null => {
    if (mergeRefusal(mesh) !== null) return null;
    const e = mesh.matrixWorld.elements;
    const s = options.cellSize;
    const cell = `${Math.floor(e[12]! / s)},${Math.floor(e[13]! / s)},${Math.floor(e[14]! / s)}`;
    // A decal's sort order is part of the key: one draw has one place among the decals.
    const order = parts.decalOrder;
    return `${scope}|${parts.material.uuid}|${parts.castShadow ? 1 : 0}${parts.receiveShadow ? 1 : 0}${parts.lightLayers === LIGHT_LAYERS_ALL ? '' : `L${parts.lightLayers}`}${parts.localLights === undefined ? '' : `M${parts.localLights}`}${parts.room === undefined ? '' : `R${parts.room}`}${order === null ? '' : `D${order}`}${parts.decalLayers === undefined ? '' : `X${parts.decalLayers}`}${parts.occluder === '' ? '' : `O${parts.occluder}`}${parts.seeThrough ? '' : 'S0'}${parts.surfaceRead === undefined ? '' : `C${parts.surfaceRead}`}|${cell}|${mergeLayout(mesh.geometry)}`;
  };

  const releaseBuilt = (b: Built): void => {
    options.viewCull?.remove(b);
    takeOut(b.mesh);
    // Its render objects go with the object; the merged geometry is all its own.
    b.mesh.dispose();
    b.geometry.dispose();
  };

  const dropCell = (cell: Cell): void => {
    cells.delete(cell.key);
    queue.delete(cell);
    indexDirty.delete(cell);
    vertexDirty.delete(cell);
    cell.unlisten();
    for (const s of cell.slots) {
      slots.delete(s.mesh);
      if (s.active) options.onMerged(s.mesh, false);
    }
    cell.slots.clear();
    if (cell.built !== null) releaseBuilt(cell.built);
    cell.built = null;
  };

  const cellFor = (key: string, parts: BatchKeyParts): Cell => {
    let cell = cells.get(key);
    if (cell !== undefined) return cell;
    const c: Cell = { key, material: parts.material, castShadow: parts.castShadow, receiveShadow: parts.receiveShadow, lightLayers: parts.lightLayers, localLights: parts.localLights, room: parts.room, decalLayers: parts.decalLayers, decalOrder: parts.decalOrder, occluder: parts.occluder, seeThrough: parts.seeThrough, surfaceRead: parts.surfaceRead, slots: new Set(), built: null, needsBuild: false, dead: 0, wanted: 0, addedAt: frame, rest: 1, builtAt: Number.NEGATIVE_INFINITY, unlisten: () => undefined };
    // A material disposed (its last wearer went) takes its cells with it; the objects are drawn alone again.
    const onDispose = (): void => {
      if (cells.get(key) !== c) return;
      const b = c.built;
      c.built = null;
      if (b !== null) {
        // Its render objects go by the material's own event, still being dispatched: released after it.
        takeOut(b.mesh);
        queueMicrotask(() => releaseBuilt(b));
      }
      dropCell(c);
    };
    parts.material.addEventListener('dispose', onDispose);
    c.unlisten = () => parts.material.removeEventListener('dispose', onDispose);
    cells.set(key, c);
    cell = c;
    return cell;
  };

  const addSlot = (mesh: THREE.Mesh, cell: Cell): Slot => {
    const s: Slot = { mesh, cell, geometry: mesh.geometry, stamp: Number.NaN, vStart: -1, vCount: 0, iStart: 0, iCount: 0, matrix: new Float64Array(16), flipped: false, sphere: new Float64Array(4), wanted: false, active: false };
    slots.set(mesh, s);
    cell.slots.add(s);
    cell.needsBuild = true;
    cell.addedAt = frame;
    queue.add(cell);
    return s;
  };

  const removeSlot = (s: Slot): void => {
    const cell = s.cell;
    setWanted(s, false);
    slots.delete(s.mesh);
    cell.slots.delete(s);
    if (cell.slots.size === 0) {
      dropCell(cell);
      return;
    }
    if (s.vStart >= 0 && cell.built !== null) {
      cell.dead += s.vCount;
      // Mostly dead space: built again without it.
      if (cell.dead * 2 > cell.built.vertices) {
        cell.needsBuild = true;
        queue.add(cell);
      }
    }
  };

  const setWanted = (s: Slot, on: boolean): void => {
    if (s.wanted !== on) {
      s.wanted = on;
      s.cell.wanted += on ? 1 : -1;
      if (on && s.cell.needsBuild) queue.add(s.cell);
    }
    if (!on && s.active) {
      s.active = false;
      indexDirty.add(s.cell);
    }
  };

  /** The other levels of a LOD the mesh is a level of: copied with it, so a level switch needs no build. */
  const addLevels = (mesh: THREE.Mesh, scope: string): void => {
    const lod = mesh.userData[LOD_OWNER_KEY] as THREE.LOD | undefined;
    if (lod === undefined) return;
    for (const level of lod.levels) {
      level.object.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m === mesh || m.isMesh !== true || slots.has(m) || staticScopeOf(m) !== scope || m.userData[LOD_OWNER_KEY] !== lod) return;
        const p = options.partsOf(m);
        const key = p === null ? null : keyOf(m, p, scope);
        if (key !== null) addSlot(m, cellFor(key, p!));
      });
    }
  };

  const build = (cell: Cell): void => {
    const list = [...cell.slots];
    const first = list[0]!.geometry;
    let vertices = 0;
    let indices = 0;
    // Where the build before holds the vertices of a member as it still is: they are taken along (-1: written anew).
    const written = list.map((s): number => {
      const stamp = contentStamp(s.geometry);
      const at = s.stamp === stamp && s.vCount === s.geometry.getAttribute('position').count && sameMatrix(s.matrix, s.mesh.matrixWorld.elements) ? s.vStart : -1;
      s.stamp = stamp;
      return at;
    });
    for (const s of list) {
      s.vStart = vertices;
      s.vCount = s.geometry.getAttribute('position').count;
      s.iStart = indices;
      s.iCount = sourceIndices(s.geometry).count;
      s.matrix.set(s.mesh.matrixWorld.elements);
      s.flipped = s.mesh.matrixWorld.determinant() < 0;
      vertices += s.vCount;
      indices += s.iCount;
    }
    const geometry = new THREE.BufferGeometry();
    const attrs = layoutAttributes(first, vertices, list.some((s) => s.geometry.getAttribute(PAINT_ATTRIBUTE) !== undefined));
    // Static models' members read the surface cache by their objects' slots.
    if (cell.surfaceRead === SURFACE_READ.model) attrs.set(SURFACE_SLOT_ATTRIBUTE, new THREE.BufferAttribute(new Float32Array(vertices), 1));
    let vertexBytes = 0;
    for (const [name, attr] of attrs) {
      geometry.setAttribute(name, attr);
      vertexBytes += attr.array.byteLength;
    }
    const template = new Uint32Array(indices);
    const before = cell.built?.geometry.attributes ?? null;
    list.forEach((s, i) => {
      if (before === null || written[i]! < 0) writeVertices(attrs, s);
      else takeVertices(attrs, s, before, written[i]!);
      writeTriangles(template, s);
    });
    const index = new THREE.BufferAttribute(vertices > 65535 ? new Uint32Array(indices) : new Uint16Array(indices), 1);
    geometry.setIndex(index);
    boundMerged(geometry);
    const bounds = geometry.boundingSphere!.clone();
    const mesh = new THREE.Mesh(geometry, cell.material);
    mesh.name = `tl-merged:${cell.key}`;
    mesh.castShadow = cell.castShadow;
    mesh.receiveShadow = cell.receiveShadow;
    if (cell.lightLayers !== LIGHT_LAYERS_ALL) mesh.userData[LIGHT_LAYERS_KEY] = cell.lightLayers;
    if (cell.localLights !== undefined) mesh.userData[LOCAL_LIGHTS_KEY] = cell.localLights;
    if (cell.surfaceRead !== undefined) mesh.userData[SURFACE_READ_KEY] = cell.surfaceRead;
    if (cell.room !== undefined) mesh.userData[ROOM_KEY] = cell.room;
    if (cell.decalLayers !== undefined) mesh.userData[DECAL_LAYERS_KEY] = cell.decalLayers;
    setOccluderMarks(mesh, cell.occluder);
    if (!cell.seeThrough) mesh.userData[SEE_THROUGH_KEY] = false;
    // Vertices are in world space: the identity, never recomposed.
    mesh.matrixAutoUpdate = false;
    mesh.matrixWorldAutoUpdate = false;
    // Drawn only: picking goes to the members (they keep their entities); the batcher and the scene dump skip it.
    mesh.userData['tlBatch'] = true;
    mesh.userData[STAND_INS_KEY] = () => built.drawnSlots.map((s) => s.mesh);
    // Its members never move while they are drawn through it. A cell built, dropped or drawing other members
    // changes no shadow: a member is drawn through it or alone at the same place, and entering or leaving the
    // scene, or moving, is reported by the host.
    mesh.userData[STATIC_CASTER_KEY] = true;
    // A cell reaches over a good part of a town, its members do not: a shadow map asks for those it draws now.
    if (cell.castShadow) {
      setCasterBoundsTest(mesh, (meets, scratch) => {
        for (const { sphere: s } of built.drawnSlots) if (meets(scratch.set(memberCentre.set(s[0]!, s[1]!, s[2]!), s[3]!))) return true;
        return false;
      });
    }
    // A decal cell draws in its decal order, after the opaque scene (mesh-decals.ts).
    mesh.renderOrder = cell.decalOrder ?? MERGED_RENDER_ORDER;
    mesh.raycast = () => undefined;
    const owners = new Set(list.map((sl) => options.ownerOf?.(sl.mesh) ?? null));
    const owner = owners.size === 1 ? [...owners][0] : null;
    if (owner !== null && owner !== undefined) cellOwners.set(mesh, owner);
    if (cell.built !== null) releaseBuilt(cell.built);
    const built = cullableCell({ mesh, geometry, template, index, vertices, vertexBytes, bounds });
    cell.built = built;
    // See-through fades the members in front of a subject, by each one's own bounds (where its vertices were written), not the whole cell.
    const memberMatrix = new THREE.Matrix4();
    let stampSlots: readonly unknown[] | null = null;
    let slotLists = 0;
    const members: SeeThroughMembers = {
      count: () => built.drawnSlots.length,
      // The slots drawn (a new list whenever they change) and the moves in place.
      stamp: () => {
        if (built.drawnSlots !== stampSlots) {
          stampSlots = built.drawnSlots;
          slotLists += 1;
        }
        return `${slotLists}:${built.moves}`;
      },
      box: (i, out) => {
        const slot = built.drawnSlots[i];
        const g = slot?.mesh.geometry;
        if (g === undefined) return false;
        if (g.boundingBox === null) g.computeBoundingBox();
        if (g.boundingBox === null || g.boundingBox.isEmpty()) return false;
        out.copy(g.boundingBox).applyMatrix4(memberMatrix.fromArray(slot!.matrix));
        return true;
      },
    };
    mesh.userData[SEE_THROUGH_MEMBERS_KEY] = members;
    builtOf.set(mesh, built);
    options.viewCull?.add(built);
    cell.dead = 0;
    cell.needsBuild = false;
    options.scene.add(mesh);
    for (const s of list) {
      if (!s.wanted || s.active) continue;
      s.active = true;
      options.onMerged(s.mesh, true);
    }
    indexDirty.add(cell);
  };

  /** The drawn index: the triangles of the slots drawn now (the rest of the copy waits for a level switch or a return). */
  const writeIndex = (cell: Cell): void => {
    const b = cell.built;
    if (b === null) return;
    const list: Slot[] = [];
    for (const s of cell.slots) if (s.active && s.vStart >= 0) list.push(s);
    b.drawnSlots = list;
    const n = fillIndex(b, list, null);
    b.full = n;
    b.geometry.setDrawRange(0, n);
    b.mesh.visible = n > 0;
  };

  const api: StaticMerger = {
    want(mesh, parts, scope) {
      if (disposed) return false;
      const key = keyOf(mesh, parts, scope);
      let s = slots.get(mesh);
      if (key === null) {
        if (s !== undefined) setWanted(s, false);
        return false;
      }
      if (s !== undefined && (s.cell.key !== key || s.geometry !== mesh.geometry)) {
        removeSlot(s);
        s = undefined;
      }
      if (s === undefined) {
        s = addSlot(mesh, cellFor(key, parts));
        addLevels(mesh, scope);
      }
      setWanted(s, true);
      const cell = s.cell;
      if (s.vStart < 0 || cell.built === null) return false;
      // Moved since it was copied (and still now): written again in place.
      if (!sameMatrix(s.matrix, mesh.matrixWorld.elements)) {
        s.matrix.set(mesh.matrixWorld.elements);
        cell.built.moves += 1;
        const flipped = mesh.matrixWorld.determinant() < 0;
        if (flipped !== s.flipped) {
          s.flipped = flipped;
          writeTriangles(cell.built.template, s);
        }
        const attrs = new Map<string, THREE.BufferAttribute>();
        for (const [name, a] of Object.entries(cell.built.geometry.attributes)) attrs.set(name, a as THREE.BufferAttribute);
        writeVertices(attrs, s);
        vertexDirty.add(cell);
      }
      if (!s.active) {
        s.active = true;
        indexDirty.add(cell);
      }
      return true;
    },
    unwant(mesh) {
      const s = slots.get(mesh);
      if (s !== undefined) setWanted(s, false);
    },
    drop(mesh) {
      const s = slots.get(mesh);
      if (s !== undefined) removeSlot(s);
    },
    drawOf(mesh) {
      const s = slots.get(mesh);
      return s !== undefined && s.active ? (s.cell.built?.mesh ?? null) : null;
    },
    update() {
      if (disposed) return;
      builds = 0;
      const own = settled ? options.settledBudgetMs : options.budgetMs;
      let slice: number | null = null;
      const t0 = now();
      for (const cell of queue) {
        if (!cell.needsBuild || cells.get(cell.key) !== cell) {
          queue.delete(cell);
          continue;
        }
        // Waits for a partner (it is queued again when one wants it).
        if (cell.wanted < MIN_MERGE && cell.built === null) {
          queue.delete(cell);
          continue;
        }
        if (own !== Infinity) {
          // In the background: slots may still be arriving (a model's meshes over a few frames), and a frame's budget.
          if (frame - cell.addedAt < cell.rest) continue;
          slice ??= own ?? frameArbiter.grant('staticMerge');
          if (builds > 0 ? now() - t0 > slice : own === undefined && slice <= 0) break;
        }
        build(cell);
        cell.rest = frame - cell.builtAt < CALM_UPDATES ? Math.min(2 * cell.rest, MAX_REST_UPDATES) : 1;
        cell.builtAt = frame;
        queue.delete(cell);
        builds += 1;
      }
      if (own === undefined && builds > 0) frameArbiter.took('staticMerge', now() - t0);
      if (buildsTotal + builds > 0 && queue.size === 0) settled = true;
      buildsTotal += builds;
      buildMs = builds > 0 ? Math.round((now() - t0) * 100) / 100 : 0;
      for (const cell of vertexDirty) {
        const b = cell.built;
        if (b === null) continue;
        for (const a of Object.values(b.geometry.attributes)) (a as THREE.BufferAttribute).needsUpdate = true;
        boundMerged(b.geometry);
        b.bounds.copy(b.geometry.boundingSphere!);
        // Its slots' spheres moved with them: culled again from a fresh index.
        indexDirty.add(cell);
      }
      vertexDirty.clear();
      for (const cell of indexDirty) writeIndex(cell);
      indexDirty.clear();
      frame += 1;
    },
    pending: () => {
      for (const c of queue) if (c.needsBuild && (c.wanted >= MIN_MERGE || c.built !== null)) return true;
      return false;
    },
    diagnostics() {
      let drawn = 0;
      let viewDrawn = 0;
      const viewCamera = options.viewCull?.view.camera ?? null;
      let merged = 0;
      let pendingCells = 0;
      let vertexBytes = 0;
      let indexBytes = 0;
      for (const c of cells.values()) {
        if (c.needsBuild && (c.wanted >= MIN_MERGE || c.built !== null)) pendingCells += 1;
        const b = c.built;
        if (b === null) continue;
        vertexBytes += b.vertexBytes;
        indexBytes += b.index.array.byteLength;
        if (b.mesh.visible) {
          drawn += 1;
          const view = viewCamera === null ? null : (b.viewDraw?.(viewCamera) ?? null);
          if (view === null || view.count > 0) viewDrawn += 1;
        }
        for (const s of c.slots) if (s.active) merged += 1;
      }
      return { cells: drawn, viewDrawn, merged, slots: slots.size, pending: pendingCells, vertexBytes, indexBytes, builds, buildsTotal, buildMs };
    },
    dispose() {
      if (disposed) return;
      for (const c of [...cells.values()]) dropCell(c);
      disposed = true;
    },
  };
  return api;
}
