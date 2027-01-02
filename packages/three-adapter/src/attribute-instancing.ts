/**
 * Instancing that shares node programs.
 *
 * three r186 built a node program for every `InstancedMesh` on its own (the
 * render object's cache key held the instanced object's `uuid`): a scene whose
 * repeated objects form hundreds of instanced groups built hundreds of
 * identical programs before its first frame (573 builds, ~4.5 s of the large
 * benchmark's first frame on the GPU host). r187 shares them for meshes of at
 * most eight vertex buffers, but the columns here stay: the GPU culling lists
 * and the paint slots read the copies through them.
 *
 * Here the instance matrices are instead a vertex attribute of the drawn
 * geometry (an `InstancedBufferGeometry` that shares the source geometry's
 * vertex attributes and index, plus four `vec4` columns of one interleaved
 * instanced buffer, {@link INSTANCE_MATRIX_ATTRIBUTE}0–3), drawn by a plain
 * `THREE.Mesh`. The key then holds no object id: every group with the same
 * material and vertex layout shares one program. Every node material (also
 * the renderer's shadow-pass material) applies the matrices at the point
 * where three applies an `InstancedMesh`'s — before the material's own
 * `positionNode` — when the geometry it draws carries the columns
 * ({@link installAttributeInstancing}). Geometry without them is untouched.
 */
import * as THREE from 'three';
import { RenderObjectRefreshType } from 'three';
import { add, attribute, Fn, instanceIndex, mat3, mat4, normalLocal, positionLocal, positionPrevious, storage, tangentLocal, transformNormal, uint, uniform, vec3 } from 'three/tsl';
import { NodeMaterial, StorageBufferAttribute, type NodeBuilder } from 'three/webgpu';
import { morphed } from './batch-morphs';
import { disposeSharingGeometry } from './dispose';
import { BEFORE_PROGRAM_KEY, choosesWhatIsDrawn, type BeforeProgram } from './draw-hooks';
import type { N } from './effects-tsl';
import { instanceSphereBounds } from './instance-prepare';
import { lastMatrixOf } from './last-places';
import { sendWritten, type HeldBuffers } from './node-inputs';
import { addRefreshRule, watched, type NeedsRefresh } from './observer-refresh';
import { recounted, shifted, stirred, TELLS_KEY } from './object-news';
import { objectNumber, readsCopiesOnly } from './place-nodes';
import { uploadBufferRegion, type RegionBufferRenderer } from './region-texture';
import { SEE_THROUGH_MEMBERS_KEY, type SeeThroughMembers } from './see-through-occluders';
import { paletteMatrix, setActiveSkinFrame, SKIN_DRAW_KEY, SKIN_DRAW_NODES, skinDrawBind, type SkinDraw } from './skin-draw';
import { addStaticDrawScope, FIXED_ORIGIN_WORLD_KEY, markStaticDraw } from './static-draws';
import { takeOut } from './take-out';
import { dropMark } from './user-marks';
import { maxScaleOf, SphereSide, STATIC_SHADOW_CAMERA_KEY, VIEW_CULL_KEY, type CullView, type ViewCullable } from './view-cull';
import { ViewSlack } from './view-slack';

/** The name prefix of the four instance-matrix columns (`…0` to `…3`, `vec4` each). */
export const INSTANCE_MATRIX_ATTRIBUTE = 'tlInstanceMatrix';

/**
 * The marker of a draw whose instances carry paint slots (vertex-paint-draw.ts):
 * a view of each matrix's float 3 (the first column's `w`, the unused fourth
 * row of an affine matrix), never read by a shader. It is in the geometry so
 * the painted draw's vertex layout, and so its program, is its own.
 */
export const PAINT_SLOT_ATTRIBUTE = 'tlPaintSlot';
/** Floats an instance takes in a drawn buffer: its column-major matrix (the paint slot and marks ride in its fourth row). */
export const INSTANCE_MATRIX_FLOATS = 16;

/** Where in an instance's 16 floats its paint slot rides. */
const PAINT_SLOT_FLOAT = 3;
/** Where its surface-cache slot rides (the third column's `w`; `surface-cache-read.ts` reads it there). */
export const SURFACE_SLOT_FLOAT = 11;

/**
 * The marker of a draw whose copies are culled on the GPU (occlusion
 * culling's depth pyramid, `occlusion-instances.ts`): a view of each
 * matrix's float 7 (the second column's `w`, also unused), never read. Its
 * build reads the copy's matrix through the frame's compacted list when the
 * view draws it culled (a program of its own, made only while that culling
 * is on; every other draw keeps the program it had).
 */
export const CULLED_COPIES_ATTRIBUTE = 'tlCulledCopies';
const CULLED_MARKER_FLOAT = 7;

/**
 * The marker of a skinned batch (its members skinned from the palette pool, skin-palettes.ts): a view of each
 * matrix's float 7, where the member's palette base rides (the culled marker views the same float and never reads
 * it). Its build skins from the pool instead of applying the columns.
 */
export const PALETTE_BASE_ATTRIBUTE = 'tlPaletteBase';
const PALETTE_BASE_FLOAT = CULLED_MARKER_FLOAT;
/** Where the number of an instance's own row of values rides (a sprite's: sprite-material.ts reads it there). No draw has both this and a palette base. */
const ROW_NUMBER_FLOAT = PALETTE_BASE_FLOAT;

/**
 * The marker of a batch whose members may move: a view of each matrix's float 7 (it is neither a skinned batch nor one
 * of sprites, whose own last places come another way), where the number of the member's row among the last places rides
 * (last-places.ts). Its builds that draw motion vectors read where a member was drawn last there.
 */
export const LAST_PLACE_ATTRIBUTE = 'tlLastPlace';
const LAST_PLACE_FLOAT = PALETTE_BASE_FLOAT;

/**
 * The marker of a skinned batch whose geometry has morph targets: a view of each matrix's float 15 (the last column's
 * `w`), where the base of the member's weights in the palette pool rides (batch-morphs.ts). Its build moves each vertex
 * by them before it skins it.
 */
export const MORPH_BASE_ATTRIBUTE = 'tlMorphBase';
const MORPH_BASE_FLOAT = 15;

/** The columns' names. */
const COLUMNS = [0, 1, 2, 3].map((i) => `${INSTANCE_MATRIX_ATTRIBUTE}${i}`);

const geometryOfBuild = (builder: NodeBuilder): THREE.BufferGeometry | null => {
  const g = (builder as unknown as { geometry?: THREE.BufferGeometry | null }).geometry;
  return g !== null && g !== undefined && typeof g.getAttribute === 'function' ? g : null;
};

/** Whether a node build draws a geometry with instance-matrix columns. */
export function buildHasInstanceColumns(builder: NodeBuilder): boolean {
  return geometryOfBuild(builder)?.getAttribute(COLUMNS[3]!) !== undefined;
}

/** Whether a node build reads a copy's columns: an instance set's (its geometry's) or a copies draw's (its copy texture). */
export function buildReadsCopyColumns(builder: NodeBuilder): boolean {
  return buildHasInstanceColumns(builder) || gpuCopies?.has(builder) === true;
}

/** How a draw whose copies are placed from a copy texture (`copies-gpu.ts`) reads a copy's columns and its index. */
export interface GpuCopyColumns {
  has(builder: NodeBuilder): boolean;
  column(i: number): unknown;
  index(): unknown;
}

let gpuCopies: GpuCopyColumns | null = null;

/** Install the copy texture's column reader (once: the copies renderer's). */
export function setGpuCopyColumns(reader: GpuCopyColumns): void {
  gpuCopies = reader;
}

/** Whether a node build draws copies the GPU may cull (they are read through a list). */
function buildReadsCulledCopies(builder: NodeBuilder): boolean {
  return geometryOfBuild(builder)?.getAttribute(CULLED_COPIES_ATTRIBUTE) !== undefined;
}

/**
 * `mesh.userData[CULLED_COPIES_KEY]`: where a draw culled on the GPU reads its copies in the draw being made. The culler
 * says `stirred` of the draw when it is no longer drawn whole, and when the pools are others.
 */
export const CULLED_COPIES_KEY = '__tlCulledCopies';

/** What the vertex stage of a culled draw reads (set per draw, right before it, by the culler's {@link InstanceIndirect}). */
export interface CulledCopies {
  /**
   * Every culled draw's copies (four vec4 columns each, as drawn) by slot, each draw's drawn order (the slot at
   * each place) and the frame's compacted lists (places).
   */
  readonly matrices: StorageBufferAttribute;
  readonly slots: StorageBufferAttribute;
  readonly lists: StorageBufferAttribute;
  /** The draw's first place in `slots`, its first copy in `matrices`, and its capacity (the length of each of its two lists). */
  readonly base: number;
  readonly copies: number;
  readonly cap: number;
  /**
   * Where this draw's first pass list starts in `lists` (never 0); its second follows `cap` later. 0: the copies
   * are drawn from the columns in their order. `lists[0]` holds the pass the GPU is drawing (0: the first, 1:
   * the second), written by the culling dispatches, so a draw's uniforms stay the same in both passes.
   */
  readonly list: number;
  /**
   * This frame's depth pyramid's finest level, for a draw drawn after it that rejects its pixels by it (the far
   * field's march, {@link culledDepthAt}); null: none to read (any other pass, or not culled now).
   */
  readonly depth?: CulledDepth | null;
}

/** A frame's depth pyramid's finest level (the farthest depth over each 2 × 2 pixels of the first pass's depth). */
export interface CulledDepth {
  readonly storage: THREE.BufferAttribute;
  /** Its texels a row and its rows (the first pass's target, halved and rounded up). */
  readonly width: number;
  readonly height: number;
  /** Reversed depth: smaller is farther. */
  readonly reversed: boolean;
}

/** Bound where a draw has no pools (never read: its list is 0). */
const NO_MATRICES = new StorageBufferAttribute(new Float32Array(4), 4);
const NO_LISTS = new StorageBufferAttribute(new Uint32Array(4), 1);
const NO_SLOTS = new StorageBufferAttribute(new Uint32Array(4), 1);
const culledMatrices = storage(NO_MATRICES, 'vec4', 1).toReadOnly();
const culledSlots = storage(NO_SLOTS, 'uint', 1).toReadOnly();
const culledLists = storage(NO_LISTS, 'uint', 1).toReadOnly();
/** The drawn object's list (+1; 0: none), and on the way the pools its build binds. */
const culledList = readsCopiesOnly(uniform(0, 'uint').onObjectUpdate(({ object }) => {
  const c = object?.userData[CULLED_COPIES_KEY] as CulledCopies | undefined;
  culledMatrices.value = c?.matrices ?? NO_MATRICES;
  culledSlots.value = c?.slots ?? NO_SLOTS;
  culledLists.value = c?.lists ?? NO_LISTS;
  return c?.list ?? 0;
}));
const culledBase = objectNumber(0, 'uint', (o) => (o.userData[CULLED_COPIES_KEY] as CulledCopies | undefined)?.base ?? 0);
const culledFirstCopy = objectNumber(0, 'uint', (o) => (o.userData[CULLED_COPIES_KEY] as CulledCopies | undefined)?.copies ?? 0);
const culledCap = objectNumber(0, 'uint', (o) => (o.userData[CULLED_COPIES_KEY] as CulledCopies | undefined)?.cap ?? 0);
const NO_DEPTH = new StorageBufferAttribute(new Float32Array(4), 1);
const culledDepthLevel = storage(NO_DEPTH, 'float', 1).toReadOnly();
const depthShape = new THREE.Vector4();
/** The pyramid level's width, height, depth's sign (−1 reversed) and whether there is one (1), and on the way its buffer. */
const culledDepthShape = readsCopiesOnly(uniform(depthShape).onObjectUpdate(({ object }) => {
  const d = (object?.userData[CULLED_COPIES_KEY] as CulledCopies | undefined)?.depth ?? null;
  culledDepthLevel.value = (d?.storage as StorageBufferAttribute | undefined) ?? NO_DEPTH;
  return d === null ? depthShape.set(1, 1, 1, 0) : depthShape.set(d.width, d.height, d.reversed ? -1 : 1, 1);
}));

/**
 * Fragment stage: the first pass's farthest depth over the 2 × 2 pixels round `pixel` (the frame's pyramid, read
 * where a culled draw is drawn after it) times the depth's sign (z: −1 reversed) in x, and in y 1 when there is one
 * to read (0: none; x is then 0). A depth whose signed value is past x is hidden at that pixel by the first pass.
 */
export function culledDepthAt(pixel: N): N {
  return Fn((builder: NodeBuilder) => {
    if (!buildReadsCulledCopies(builder)) return vec3(0, 0, 1);
    const shape: N = culledDepthShape;
    const x: N = uint(pixel.x.mul(0.5).floor().min(shape.x.sub(1)));
    const y: N = uint(pixel.y.mul(0.5).floor().min(shape.y.sub(1)));
    const at: N = culledDepthLevel.element(y.mul(uint(shape.x)).add(x));
    return vec3(at.mul(shape.w), shape.w, shape.z);
  })() as N;
}
type U = ReturnType<typeof uint>;
/** The copy's place in the draw's drawn order: the instance itself, or the list's entry for it. */
const culledPlace = (): U => {
  const pass = culledLists.element(uint(0)) as unknown as U;
  const start = (culledList as unknown as U).add(pass.mul(culledCap as unknown as U));
  const listed = culledLists.element(start.add(instanceIndex)) as unknown as U;
  return (culledList as unknown as U).greaterThan(0).select(listed, instanceIndex) as unknown as U;
};

/**
 * The copy's per-instance vec4 `name` (vertex stage): the geometry's
 * attribute, or, in a draw the GPU culls, the same 4 floats from the pools at
 * the place the list names (vec4 `i` of the copy's 16 floats as drawn).
 */
export function culledCopyVec4(name: string, i: number): ReturnType<typeof attribute<'vec4'>> {
  return Fn((builder: NodeBuilder) => {
    const own = attribute<'vec4'>(name, 'vec4');
    if (!buildReadsCulledCopies(builder)) return own;
    // The pools hold copies by slot (written only when one changes); the draw's order says which slot a place holds.
    const base = culledBase as unknown as U;
    const slot = culledSlots.element(base.add(culledPlace())) as unknown as U;
    const fromPool = culledMatrices.element((culledFirstCopy as unknown as U).add(slot).mul(4).add(i));
    return (culledList as unknown as U).greaterThan(0).select(fromPool, own);
  })() as unknown as ReturnType<typeof attribute<'vec4'>>;
}

/**
 * Column `i` of this copy's matrix (vertex stage): the geometry's attribute,
 * or, in a draw the GPU culls, the same 4 floats from the pools (the columns'
 * values as drawn: the paint slot in float 3 comes with them).
 */
export function instanceColumn(i: number): ReturnType<typeof attribute<'vec4'>> {
  return Fn((builder: NodeBuilder) => (gpuCopies?.has(builder) === true ? gpuCopies.column(i) : culledCopyVec4(COLUMNS[i]!, i)))() as unknown as ReturnType<typeof attribute<'vec4'>>;
}

/** This copy's place in its draw's drawn order (what `instanceIndex` is for a draw drawn whole; vertex stage). */
export function instanceDrawnIndex(): U {
  return Fn((builder: NodeBuilder) => (gpuCopies?.has(builder) === true ? gpuCopies.index() : buildReadsCulledCopies(builder) ? culledPlace() : instanceIndex))() as unknown as U;
}

/** The instance matrix read from the geometry's columns (vertex stage). */
export function instanceMatrixFromColumns(): ReturnType<typeof mat4> {
  return mat4(instanceColumn(0), instanceColumn(1), instanceColumn(2), instanceColumn(3)) as unknown as ReturnType<typeof mat4>;
}

/** The instance's translation from the columns (vertex stage). */
export function instanceOriginFromColumns(): ReturnType<typeof vec3> {
  return (instanceColumn(3) as unknown as { xyz: ReturnType<typeof vec3> }).xyz;
}

/** Whether a node build draws a skinned batch: columns, the palette base and three's skin attributes. */
export function buildSkinsFromPool(builder: NodeBuilder): boolean {
  const g = geometryOfBuild(builder);
  return g !== null && g.getAttribute(COLUMNS[3]!) !== undefined && g.getAttribute(PALETTE_BASE_ATTRIBUTE) !== undefined && g.getAttribute('skinIndex') !== undefined && g.getAttribute('skinWeight') !== undefined;
}

type Nd = ReturnType<typeof mat4>;

/** The four joints' matrices of this vertex's character, this frame's or last frame's. */
function jointMatrices(base: U, joints: Nd, previous: boolean): [Nd, Nd, Nd, Nd] {
  const j = joints as unknown as { x: U; y: U; z: U; w: U };
  const m = (k: U): Nd => paletteMatrix(SKIN_DRAW_NODES as never, base as never, k as never, previous) as Nd;
  return [m(j.x), m(j.y), m(j.z), m(j.w)];
}

/** three's skinned position (its `getSkinnedPosition`), the pool's matrices being world space (see {@link applyPoolSkinning}). */
function skinnedPosition(mats: [Nd, Nd, Nd, Nd], position: unknown, weights: Nd): unknown {
  const w = weights as unknown as { x: Nd; y: Nd; z: Nd; w: Nd };
  const skinVertex = (skinDrawBind as unknown as { mul(v: unknown): Nd }).mul(position);
  const [x, y, z, ww] = mats.map((b) => b as unknown as { mul(v: unknown): { mul(v: unknown): Nd } });
  return (add(x!.mul(w.x).mul(skinVertex), y!.mul(w.y).mul(skinVertex), z!.mul(w.z).mul(skinVertex), ww!.mul(w.w).mul(skinVertex)) as unknown as { xyz: unknown }).xyz;
}

/**
 * A skinned batch's vertex stage: each member skinned from its character's palette in the pool, at the base its
 * instance carries. three's arithmetic: the bind matrix, then the four joints' matrices weighted and summed; three
 * then applies the bind matrix inverse and the mesh's world, which cancel for an attached bind (the pool holds
 * three's own world-space bone matrices), so neither is applied here: the position, normal and tangent come out in
 * world space, the batch's own world being the identity. Only for a normal do they not cancel (the world turns it by
 * its inverse transpose), so it takes both from the columns, the member's world: a character scaled by one axis is lit
 * as three lights it. The previous position (motion vectors) reads last frame's half of the pool.
 */
const applyPoolSkinning = Fn((builder: NodeBuilder) => {
  const base = uint((instanceColumn(1) as unknown as { w: unknown }).w as never) as unknown as U;
  const joints = attribute('skinIndex', 'uvec4') as unknown as Nd;
  const weights = attribute('skinWeight', 'vec4') as unknown as Nd;
  const b = builder as unknown as { needsPreviousData?: () => boolean; hasGeometryAttribute?: (name: string) => boolean };
  const hasNormal = b.hasGeometryAttribute?.('normal') === true;
  const morphs: N | null = geometryOfBuild(builder)?.getAttribute(MORPH_BASE_ATTRIBUTE) === undefined ? null : uint((instanceColumn(3) as N).w);
  // As three: the previous position first, from the vertex as it came.
  if (b.needsPreviousData?.() === true) {
    const before = morphs === null ? positionPrevious : morphed(morphs, true, positionPrevious, null).position;
    (positionPrevious as unknown as { assign(v: unknown): void }).assign(skinnedPosition(jointMatrices(base, joints, true), before, weights));
  }
  if (morphs !== null) {
    const moved = morphed(morphs, false, positionLocal, hasNormal ? normalLocal : null);
    (positionLocal as unknown as { assign(v: unknown): void }).assign(moved.position);
    if (hasNormal) (normalLocal as unknown as { assign(v: unknown): void }).assign(moved.normal);
  }
  const now = jointMatrices(base, joints, false);
  (positionLocal as unknown as { assign(v: unknown): void }).assign(skinnedPosition(now, positionLocal, weights));
  if (!hasNormal) return;
  const w = weights as unknown as { x: { mul(v: unknown): unknown }; y: { mul(v: unknown): unknown }; z: { mul(v: unknown): unknown }; w: { mul(v: unknown): unknown } };
  const skinMatrix = (add(w.x.mul(now[0]) as never, w.y.mul(now[1]) as never, w.z.mul(now[2]) as never, w.w.mul(now[3]) as never) as unknown as { mul(v: unknown): unknown }).mul(skinDrawBind);
  const turn = mat3(skinMatrix as never) as unknown as { mul(v: unknown): unknown };
  const worldInverse = (mat3(instanceMatrixFromColumns() as never) as unknown as { inverse(): { toVar(): { mul(v: unknown): unknown; transpose(): { mul(v: unknown): unknown } } } }).inverse().toVar();
  (normalLocal as unknown as { assign(v: unknown): void }).assign(worldInverse.transpose().mul(worldInverse.mul(turn.mul(normalLocal))));
  if (b.hasGeometryAttribute?.('tangent') === true) (tangentLocal as unknown as { assign(v: unknown): void }).assign(turn.mul(tangentLocal));
}, 'void');

/** What a skinned batch's draw last bound, per render object: the pool's buffer identity. */
const paletteSeen = new WeakMap<object, { attribute: THREE.BufferAttribute | null }>();
/** Last uploaded version of the instances' buffers of each renderer's skinned draws. */
const instancesUploaded = new WeakMap<object, WeakMap<object, number>>();
const DEFAULT_RENDERER = {};

function uploadedVersionsFor(renderer: object): WeakMap<object, number> {
  let map = instancesUploaded.get(renderer);
  if (map === undefined) {
    map = new WeakMap();
    instancesUploaded.set(renderer, map);
  }
  return map;
}

/** The buffer a render object's instances are read from. */
function instancesOf(renderObject: { readonly geometry?: THREE.BufferGeometry }): THREE.InterleavedBuffer | null {
  return (renderObject.geometry?.getAttribute(COLUMNS[0]!) as THREE.InterleavedBufferAttribute | undefined)?.data ?? null;
}

/**
 * A full refresh when a render object first binds a pool buffer or when the pool's buffer changes identity. What was
 * written into it (in every frame somebody moves) is sent before the first draw that reads it: a full refresh for that
 * alone would have one draw a frame worked out anew that nothing changed about.
 * One full refresh per (renderer, buffer version) of the draw's instances likewise: the shadow passes' lists are
 * written again between two passes of a frame (pass-casters.ts), which the compare of static draws, made once a frame,
 * does not see.
 */
function refreshOnPaletteChange(base: NeedsRefresh): NeedsRefresh {
  const refreshed: NeedsRefresh = (renderObject, frame) => {
    const pool = activePoolOf(renderObject.object);
    const d = renderObject as unknown as { geometry?: THREE.BufferGeometry; readonly _geometries: { readonly attributes: HeldBuffers } };
    const instances = instancesOf(d);
    let refresh = base(renderObject, frame);
    const uploaded = uploadedVersionsFor((frame as { renderer?: object } | null)?.renderer ?? DEFAULT_RENDERER);
    const was = paletteSeen.get(renderObject);
    if (was === undefined || was.attribute !== pool) {
      if (was === undefined) paletteSeen.set(renderObject, { attribute: pool });
      else was.attribute = pool;
      refresh = RenderObjectRefreshType.FULL;
    } else if (instances !== null && uploaded.get(instances) !== instances.version) refresh = RenderObjectRefreshType.FULL;
    if (refresh !== RenderObjectRefreshType.FULL) {
      if (pool !== null) sendWritten(d._geometries.attributes, pool);
    } else if (instances !== null) uploaded.set(instances, instances.version);
    return refresh;
  };
  // (What is written into the pool and into its instances, a kept draw has sent by itself.)
  return watched(refreshed, {
    own: ({ object }) => {
      const was = activePoolOf(object);
      return () => activePoolOf(object) === was;
    },
  });
}

/** The pool's buffer that a draw of `o` skins from (null: from none), whose frame the render's builds read from here on. */
function activePoolOf(o: THREE.Object3D): SkinDraw['pool']['attribute'] | null {
  const d = o.userData[SKIN_DRAW_KEY] as SkinDraw | undefined;
  if (d === undefined) return null;
  setActiveSkinFrame(d.pool.frameValue);
  return d.pool.attribute;
}

/** What three's `instance()` does for an `InstancedMesh`, with the matrix from the columns. */
const applyColumns = Fn((builder: NodeBuilder) => {
  const m = instanceMatrixFromColumns() as unknown as { mul(v: unknown): { xyz: unknown } };
  (positionLocal as unknown as { assign(v: unknown): void }).assign(m.mul(positionLocal).xyz);
  const b = builder as unknown as { needsPreviousData?: () => boolean; hasGeometryAttribute?: (name: string) => boolean };
  // Velocity passes: the columns say where a copy is now, and that is where it was unless its draw lists those that moved.
  if (b.needsPreviousData?.() === true) {
    const listed = geometryOfBuild(builder)?.getAttribute(LAST_PLACE_ATTRIBUTE) !== undefined;
    const last = listed ? (lastMatrixOf(m, (instanceColumn(1) as N).w) as typeof m) : m;
    (positionPrevious as unknown as { assign(v: unknown): void }).assign(last.mul(positionPrevious).xyz);
  }
  if (b.hasGeometryAttribute?.('normal') === true) (normalLocal as unknown as { assign(v: unknown): void }).assign(transformNormal(normalLocal, m as never));
  // A normal map's own frame turns with the copy (three's `instance()` leaves it, its `batch()` turns it).
  if (b.hasGeometryAttribute?.('tangent') === true) (tangentLocal as unknown as { assign(v: unknown): void }).assign((mat3(m as never) as unknown as { mul(v: unknown): unknown }).mul(tangentLocal));
}, 'void');

/** What a culled draw's vertex stage reads: its list, its range, the pools (each may be made anew). */
interface CulledReads {
  list: number;
  base: number;
  copies: number;
  cap: number;
  matrices: unknown;
  slots: unknown;
  lists: unknown;
  depth?: unknown;
}

const NOTHING_CULLED: CulledReads = { list: 0, base: 0, copies: 0, cap: 0, matrices: NO_MATRICES, slots: NO_SLOTS, lists: NO_LISTS };
const culledReadsOf = (o: THREE.Object3D): CulledReads => (o.userData[CULLED_COPIES_KEY] as CulledCopies | undefined) ?? NOTHING_CULLED;

/** Whether a draw of `o` reads what it read when `was` was taken. */
function readsAsCulled(was: CulledReads, o: THREE.Object3D): boolean {
  const c = culledReadsOf(o);
  return was.list === c.list && was.base === c.base && was.copies === c.copies && was.cap === c.cap && was.matrices === c.matrices && was.slots === c.slots && was.lists === c.lists && was.depth === (c.depth ?? null);
}

const takeCulled = (o: THREE.Object3D): CulledReads => {
  const { list, base, copies, cap, matrices, slots, lists, depth } = culledReadsOf(o);
  return { list, base, copies, cap, matrices, slots, lists, depth: depth ?? null };
};

/** What a culled draw's vertex stage last read, per render object (each camera's draw has its own). */
const culledSeen = new WeakMap<object, CulledReads>();

/** A full refresh whenever what the render object's culled draw reads changed since its last draw, else three's own answer. */
function refreshOnCulledChange(base: NeedsRefresh): NeedsRefresh {
  const refreshed: NeedsRefresh = (renderObject, frame) => {
    const refresh = base(renderObject, frame);
    const was = culledSeen.get(renderObject);
    if (was !== undefined && readsAsCulled(was, renderObject.object)) return refresh;
    culledSeen.set(renderObject, takeCulled(renderObject.object));
    return RenderObjectRefreshType.FULL;
  };
  return watched(refreshed, {
    own: ({ object }) => {
      const was = takeCulled(object);
      return () => readsAsCulled(was, object);
    },
    told: true,
  });
}

let installed = false;
/** Whether three's `setupObserver` was there to wrap: without the refresh, culled draws could keep pools that were replaced. */
let culledRefreshInstalled = false;

/** Whether a draw's copies may be culled on the GPU here (the refresh its vertex stage needs is installed). */
export function culledCopiesSupported(): boolean {
  installAttributeInstancing();
  return culledRefreshInstalled;
}

/**
 * Teach every node material to draw instance-matrix columns (idempotent).
 * three's `NodeMaterial.setupPosition` applies morphs, skinning,
 * displacement and an `InstancedMesh`'s matrices, then the material's
 * `positionNode`; the columns are applied first here, which is the same for
 * the geometry that carries them (batches take no displaced mesh, and a
 * skinned or morphed member only from the palette pool — `batchRefusal`). A
 * skinned batch's build morphs and skins from the pool instead (three skins
 * only a `SkinnedMesh`, which a batch's draw is not, and the draw's geometry
 * names no morph targets).
 */
export function installAttributeInstancing(): void {
  if (installed) return;
  installed = true;
  const proto = NodeMaterial.prototype as unknown as { setupPosition(builder: NodeBuilder): unknown };
  const base = proto.setupPosition;
  proto.setupPosition = function setupPositionWithColumns(this: unknown, builder: NodeBuilder): unknown {
    if (buildSkinsFromPool(builder)) applyPoolSkinning();
    else if (buildHasInstanceColumns(builder)) applyColumns();
    return base.call(this, builder);
  };
  addStaticDrawScope((builder, material) => buildSkinsFromPool(builder) || (material as { isShadowPassMaterial?: boolean }).isShadowPassMaterial === true);
  addRefreshRule('skin-palettes', (needs, builder) => (buildSkinsFromPool(builder) ? refreshOnPaletteChange(needs) : null));
  // three refreshes an object's own uniforms and bindings only when its observer sees a change it knows of; what a
  // culled draw's vertex stage reads (its list, its range, the pools, which may be made anew) is not among them.
  culledRefreshInstalled = addRefreshRule('culled-copies', (needs, builder) => (buildReadsCulledCopies(builder) ? refreshOnCulledChange(needs) : null));
}

/**
 * Which instances of a group are drawn at all, decided per view before it is
 * culled (an instance set's levels of detail and density per copy,
 * `instance-lod.ts`): an instance it leaves out is drawn by no pass.
 */
export interface InstanceFilter {
  /**
   * Bring the decisions up to date for `view` and the draw's world matrix; returns a number that changes whenever
   * they did. `sameWorld`: the world matrix is the one the draw passed last time.
   */
  prepare(view: CullView, world: ArrayLike<number>, sameWorld: boolean): number;
  /** Whether instance `slot` is drawn. */
  includes(slot: number): boolean;
  /** The slots drawn, ascending (the first `slotCount()`; valid until the decisions change). */
  slots(): Uint32Array;
  slotCount(): number;
  /** Whether the draw holds every instance in a pass that must not depend on the view (a cached static shadow map; else none there). */
  readonly full: boolean;
}

/**
 * Draws the view's passes leave hidden that a pass which must not depend on the view still draws: filtered draws the
 * view left empty, and static instance set draws no pass of the view needs now ({@link showForStaticPass}).
 */
const emptyDraws = new Set<THREE.Mesh>();

/** Static set draw `mesh`, hidden by its cull, is shown for a cached static shadow map's pass (`on`), or no longer. */
export function showForStaticPass(mesh: THREE.Mesh, on: boolean): void {
  if (on) emptyDraws.add(mesh);
  else emptyDraws.delete(mesh);
}

/**
 * Run `draw` (a pass whose draws must not depend on the view: a cached static
 * shadow map) with the hidden draws it takes shown: a filtered group draws by
 * `InstanceFilter.full`, not by what the view kept; a static set draw by
 * every copy. `reach`: whether the pass reaches a draw (absent: every one).
 * `draw` is told which are shown for it.
 */
export function withEmptyInstanceDraws(draw: (shown: readonly THREE.Mesh[]) => void, reach?: (m: THREE.Mesh) => boolean): void {
  const shown: THREE.Mesh[] = [];
  if (emptyDraws.size === 0) {
    draw(shown);
    return;
  }
  for (const m of emptyDraws) if (reach === undefined || reach(m)) shown.push(m);
  for (const m of shown) m.visible = true;
  try {
    draw(shown);
  } finally {
    for (const m of shown) m.visible = !emptyDraws.has(m);
  }
}

/**
 * What the view's draw holds for culling on the GPU: the first `count`
 * places of the drawn buffer (`drawn`, 16 floats a place) are in view, place
 * p holds slot `order[p]`, whose world sphere is `spheres[slot * 4 …]`.
 * `version` changes whenever the drawn buffer is written.
 */
export interface InstanceViewDraw {
  readonly version: number;
  readonly count: number;
  /** The copies a pass draws from the columns when it does not draw the list, where the columns do not lead with those in view (absent: `count`). */
  readonly whole?: number;
  readonly drawn: Float32Array;
  readonly order: Uint32Array;
  readonly spheres: Float32Array;
  /**
   * The copies by slot, where the draw has them: its first `count` slots' 16 floats as drawn (`write` puts them
   * at copy `at` of `target`) and their spheres. `version` changes when a slot's copy or sphere does, not when
   * the view only puts them in another order (a moving camera), so a culler keeps them by slot and takes only
   * the order each frame. Absent: only the drawn places are known (they are copied as drawn).
   */
  readonly slots?: {
    readonly version: number;
    readonly count: number;
    write(target: Float32Array, at: number): void;
    /**
     * Where slots change a few at a time: those changed since they were at `version`, as [start, end) pairs valid
     * until the next call (null: not known, take them all), and `write` for slots `start` to `end` alone (slot `start`
     * at copy `at + start`).
     */
    readonly parts?: { since(version: number): readonly number[] | null; write(target: Float32Array, at: number, start: number, end: number): void };
  };
}

/** How a draw culled on the GPU is drawn by one pass (the culler's; occlusion-instances.ts). */
export interface InstanceIndirect {
  /** Right before a draw: set `geometry`'s indirect slot (or none) and what the vertex stage reads; `view`: the view's culled draw. */
  draw(geometry: THREE.InstancedBufferGeometry, view: boolean): void;
  /** The draw is gone. */
  release(): void;
}

/** `scene.userData[INSTANCE_CULLER_KEY]`: a culler that adopts each draw whose copies it may cull before it is first drawn. */
export const INSTANCE_CULLER_KEY = '__tlInstanceCuller';
export interface InstanceCullerHost {
  adopt(draw: CullableCopies): void;
}

/**
 * A draw of copies the GPU may cull one by one: groups drawn through instance-matrix columns
 * ({@link AttributeInstancedMesh}, found by `VIEW_CULL_KEY`) and terrain pages' nodes (found by
 * {@link CULLABLE_COPIES_KEY}). Its vertex stage reads each copy's vec4s through {@link culledCopyVec4}.
 */
export interface CullableCopies {
  readonly mesh: THREE.Mesh;
  /** The most copies it holds (a draw that outgrows it is a new one). */
  readonly capacity: number;
  /**
   * What the view's draw holds, as culled for the current view (null: not culled for it; every pass draws all).
   * `asked`: another number for each frame's asking, in which neither the view nor the scene changes: draws with one
   * owner may have it look at them once (absent: it looks anew).
   */
  viewDraw(asked?: number): InstanceViewDraw | null;
  /** The culler drawing the view's draw on the GPU (null: none). */
  indirect: InstanceIndirect | null;
  /** Mark the geometry as culled on the GPU (or not): its builds read copies through a list ({@link CULLED_COPIES_ATTRIBUTE}). */
  markCulled(on: boolean): void;
  /** Its copies are tested as their world boxes, which each drawn copy carries in its floats from `COPY_BOX_FLOAT` (else as their spheres). */
  readonly boxes?: boolean;
  /**
   * It lies below the scene's drawables (a voxel world's kit pieces inside its chunk view), which the culler
   * lists from the scene: it is listed from its adoption on, every frame it is in the scene and shown.
   */
  readonly nested?: boolean;
  /**
   * Its cost is its fragments, not its triangles (a box ray-marched per pixel, the far field's): worth testing
   * whatever its triangle count (a draw of few triangles is otherwise drawn whole).
   */
  readonly fragmentBound?: boolean;
  /** Its fragments write the far draws' depth (far-depth.ts): its boxes are tested in that mapping. */
  readonly farDepth?: boolean;
}

/** `mesh.userData[CULLABLE_COPIES_KEY]`: the {@link CullableCopies} of a draw not culled inside by the view (a terrain page). */
export const CULLABLE_COPIES_KEY = '__tlCullableCopies';

/** One group drawn through instance-matrix columns (culled per instance in the view: `view-cull.ts`). */
export interface AttributeInstancedMesh extends ViewCullable, CullableCopies {
  /** The drawn mesh (a plain `THREE.Mesh`; its matrix is the identity). */
  readonly mesh: THREE.Mesh;
  /** Slots (16 floats each: a column-major matrix per instance). */
  readonly capacity: number;
  /** The instance matrices, `capacity × 16` (write, then {@link markChanged}). */
  readonly array: Float32Array;
  /** Instances drawn. */
  count: number;
  /** Instances the view's pass draws, as last culled (`count` when not culled). */
  readonly inView: number;
  /** Instances any other pass draws (a shadow map): those the filter keeps (`count` without one). */
  readonly included: number;
  /**
   * Upload the matrices, draw `count` instances and refit the bounds (for
   * culling); `bounds` (centre xyz, radius; radius < 0: empty) when they are
   * known already (made on a worker, or unchanged).
   */
  markChanged(bounds?: ArrayLike<number>): void;
  /**
   * Each slot's paint slot + 1 (0: unpainted), `capacity` long, on a draw made
   * `painted` (else null): written into the drawn buffer beside the matrices
   * at {@link markChanged}.
   */
  readonly paintSlots: Float32Array | null;
  /** Each slot's surface-cache slot (0: none), `capacity` long, on a draw made `surfaceSlots` (else null): written beside the matrices as the paint slots are. */
  readonly surfaceSlots: Float32Array | null;
  /** Each slot's palette base (its character's first matrix in the pool), `capacity` long, on a draw made `paletteBases` (else null): written beside the matrices as the paint slots are. */
  readonly paletteBases: Float32Array | null;
  /** The base of each slot's morph weights in the pool, `capacity` long, on a draw made `morphBases` (else null): written beside the matrices as the paint slots are. */
  readonly morphBases: Float32Array | null;
  /** The number of each slot's row of values, `capacity` long, on a draw made `rowNumbers` (else null): written beside the matrices as the paint slots are. */
  readonly rowNumbers: Float32Array | null;
  /** The number of each slot's row among the last places (0: it stands), `capacity` long, on a draw made `lastPlaces` (else null): written beside the matrices as the paint slots are. */
  readonly lastPlaces: Float32Array | null;
  /** Instance `i`'s matrix (mesh space). */
  getMatrixAt(i: number, out: THREE.Matrix4): THREE.Matrix4;
  /**
   * Put in order for `view` by what a list of many draws' instances found it to see (`sees[from + slot]`: 1), in place of
   * a cull of its own. That stands for as long as the list says so ({@link CullView.settled}) and nothing is written
   * here. (Of a draw without a filter.) True when it was put in order again.
   */
  arrange(view: CullView, sees: Uint8Array, from: number): boolean;
  /**
   * Slot `slot` alone was written, in {@link array} or beside it: its copy is written where it lies in the drawn buffer,
   * and that part of the buffer goes to the GPU by itself ({@link sendShifted}). Nothing else of the draw is another, so
   * nobody who keeps it hears of it, unless the copy left the bounds of all. False: that cannot be done here, or not now
   * ({@link markChanged} does it).
   */
  shift(slot: number): boolean;
  /** Before the frame is drawn: send what was written so. */
  sendShifted(renderer: RegionBufferRenderer): void;
  /** Each slot's world sphere now (centre xyz, radius; the first `count`): what a pass picks its instances by. */
  slotSpheres(): Float32Array;
  /** Bumped whenever a slot's matrix, rider or sphere changes. */
  readonly slotsVersion: number;
  /** What the view's draw holds, as culled for the current view (null: not culled for it; every pass draws all). */
  viewDraw(asked?: number): InstanceViewDraw | null;
  /** The culler drawing this group's view draw on the GPU (null: none). */
  indirect: InstanceIndirect | null;
  /** Mark the geometry as culled on the GPU (or not): its builds read copies through a list ({@link CULLED_COPIES_ATTRIBUTE}). */
  markCulled(on: boolean): void;
  /**
   * Free what this group made (its instance buffer, its geometry record, its
   * render objects); the source geometry's attributes stay with their owner.
   */
  dispose(): void;
}

/**
 * Slots per culling block: a block's sphere is tested first and decides its
 * slots when it is wholly in or out of view (a large set's slots are in
 * spatial order, `instance-prepare.ts`, so its blocks are compact).
 */
export const CULL_BLOCK = 64;
/** Instances put in order exactly up to this many; past it by depth buckets (front to back closely enough, in linear time). */
const SORT_EXACT_MAX = 512;
const DEPTH_BUCKETS = 256;
const bucketCounts = new Uint32Array(DEPTH_BUCKETS + 1);

/** Put the first `k` slots of `order` nearest first by `depths` (see {@link SORT_EXACT_MAX}). */
export function orderByDepth(order: Uint32Array, k: number, depths: Float32Array, scratch: Uint32Array): void {
  if (k <= SORT_EXACT_MAX) {
    order.subarray(0, k).sort((a, b) => depths[a]! - depths[b]!);
    return;
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (let j = 0; j < k; j += 1) {
    const d = depths[order[j]!]!;
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  if (!(hi > lo)) return;
  const scale = (DEPTH_BUCKETS - 1) / (hi - lo);
  bucketCounts.fill(0);
  for (let j = 0; j < k; j += 1) bucketCounts[((depths[order[j]!]! - lo) * scale) | 0]! += 1;
  // Each bucket's start, then the slots in, each bucket in slot order.
  let at = 0;
  for (let b = 0; b < DEPTH_BUCKETS; b += 1) {
    const c = bucketCounts[b]!;
    bucketCounts[b] = at;
    at += c;
  }
  for (let j = 0; j < k; j += 1) {
    const i = order[j]!;
    const b = ((depths[i]! - lo) * scale) | 0;
    scratch[bucketCounts[b]!] = i;
    bucketCounts[b]! += 1;
  }
  for (let j = 0; j < k; j += 1) order[j] = scratch[j]!;
}

const tmpMatrix = new THREE.Matrix4();
const tmpCenter = new THREE.Vector3();
const sphereSource = new Float64Array(4);
const sphereOut = new Float64Array(4);

/**
 * A group's instances as see-through members (the source's bounds at each instance's matrix, in world space), so
 * see-through fades the instances in front of a subject, not the whole group.
 */
function withInstanceMembers(handle: AttributeInstancedMesh, source: THREE.BufferGeometry): AttributeInstancedMesh {
  const m = new THREE.Matrix4();
  // The members' bounds change only when the matrices are marked changed.
  let changes = 0;
  const mark = handle.markChanged.bind(handle);
  handle.markChanged = (bounds) => {
    changes += 1;
    mark(bounds);
  };
  const shift = handle.shift.bind(handle);
  handle.shift = (slot) => {
    changes += 1;
    return shift(slot);
  };
  const members: SeeThroughMembers = {
    count: () => handle.count,
    box: (i, out) => {
      if (source.boundingBox === null) source.computeBoundingBox();
      const b = source.boundingBox;
      if (b === null || b.isEmpty()) return false;
      out.copy(b).applyMatrix4(m.fromArray(handle.array, i * INSTANCE_MATRIX_FLOATS).premultiply(handle.mesh.matrixWorld));
      return true;
    },
    stamp: () => changes,
  };
  handle.mesh.userData[SEE_THROUGH_MEMBERS_KEY] = members;
  return handle;
}

/** What an instanced draw is asked for that changes as it is culled and written. */
interface InstancedNow {
  readonly inView: () => number;
  readonly included: () => number;
  readonly slotsVersion: () => number;
}

/**
 * An instanced draw as its owner, the view's culler and the GPU's hold it. There are hundreds, read for every draw of
 * every frame, so they are of one class: an object written out with getters of its own shares its shape with no other,
 * and every read of one would be looked up by name.
 */
class InstancedDraw implements AttributeInstancedMesh {
  readonly mesh: THREE.Mesh;
  readonly group: ViewCullable | undefined;
  readonly capacity: number;
  readonly array: Float32Array;
  readonly paintSlots: Float32Array | null;
  readonly surfaceSlots: Float32Array | null;
  readonly paletteBases: Float32Array | null;
  readonly morphBases: Float32Array | null;
  readonly rowNumbers: Float32Array | null;
  readonly lastPlaces: Float32Array | null;
  count = 0;
  indirect: InstanceIndirect | null = null;
  cull: AttributeInstancedMesh['cull'];
  arrange: AttributeInstancedMesh['arrange'];
  markChanged: AttributeInstancedMesh['markChanged'];
  shift: AttributeInstancedMesh['shift'];
  sendShifted: AttributeInstancedMesh['sendShifted'];
  getMatrixAt: AttributeInstancedMesh['getMatrixAt'];
  slotSpheres: AttributeInstancedMesh['slotSpheres'];
  viewDraw: AttributeInstancedMesh['viewDraw'];
  markCulled: AttributeInstancedMesh['markCulled'];
  dispose: AttributeInstancedMesh['dispose'];

  constructor(
    of: Omit<AttributeInstancedMesh, keyof InstancedNow | 'count' | 'indirect'>,
    private readonly now: InstancedNow,
  ) {
    this.mesh = of.mesh;
    this.group = of.group;
    this.capacity = of.capacity;
    this.array = of.array;
    this.paintSlots = of.paintSlots;
    this.surfaceSlots = of.surfaceSlots;
    this.paletteBases = of.paletteBases;
    this.morphBases = of.morphBases;
    this.rowNumbers = of.rowNumbers;
    this.lastPlaces = of.lastPlaces;
    this.cull = of.cull;
    this.arrange = of.arrange;
    this.markChanged = of.markChanged;
    this.shift = of.shift;
    this.sendShifted = of.sendShifted;
    this.getMatrixAt = of.getMatrixAt;
    this.slotSpheres = of.slotSpheres;
    this.viewDraw = of.viewDraw;
    this.markCulled = of.markCulled;
    this.dispose = of.dispose;
  }

  get inView(): number {
    return this.now.inView();
  }

  get included(): number {
    return this.now.included();
  }

  get slotsVersion(): number {
    return this.now.slotsVersion();
  }
}

/** How an instanced draw is made. */
export interface AttributeInstancingOptions {
  readonly raycast?: boolean;
  readonly filter?: InstanceFilter;
  readonly group?: ViewCullable;
  /** The slots' matrices, written already (`capacity × 16`; taken, not copied). */
  readonly matrices?: Float32Array;
  /** The instances carry paint slots (`paintSlots`; a draw of its own program). */
  readonly painted?: boolean;
  /** The instances carry surface-cache slots (`surfaceSlots`: a draw reading static models' light). */
  readonly surfaceSlots?: boolean;
  /** The instances are skinned from the palette pool at the bases they carry (`paletteBases`; a draw of its own program). */
  readonly paletteBases?: boolean;
  /** Such instances also have morph targets, their weights at the bases they carry (`morphBases`; a draw of its own program). */
  readonly morphBases?: boolean;
  /** The instances' material reads a row of values each, by the number they carry (`rowNumbers`). */
  readonly rowNumbers?: boolean;
  /** The instances may move, and where they were drawn last is told by the rows they carry (`lastPlaces`; a draw of its own program under motion vectors). */
  readonly lastPlaces?: boolean;
  /**
   * The sphere each instance is culled and bounded by, in the instance's frame (absent: the source geometry's). Read
   * whenever the instances are: its owner may change it before marking them changed.
   */
  readonly sphere?: THREE.Sphere;
}

/** What rides in each copy's spare floats, as the draw's options ask (paint and surface-cache slots, palette and morph bases, row numbers, last places). */
export type Riders = Pick<AttributeInstancedMesh, 'paintSlots' | 'surfaceSlots' | 'paletteBases' | 'morphBases' | 'rowNumbers' | 'lastPlaces'>;

function makeRiders(capacity: number, o: AttributeInstancingOptions): Riders {
  const slots = (on: boolean | undefined): Float32Array | null => (on === true ? new Float32Array(capacity) : null);
  return { paintSlots: slots(o.painted), surfaceSlots: slots(o.surfaceSlots), paletteBases: slots(o.paletteBases), morphBases: slots(o.morphBases), rowNumbers: slots(o.rowNumbers), lastPlaces: slots(o.lastPlaces) };
}

/** Write one rider's values into `target` for `n` copies starting at `at`. */
function writeRider(target: Float32Array, at: number, n: number, slots: Float32Array, float: number, order?: Uint32Array): void {
  let dst = at * INSTANCE_MATRIX_FLOATS + float;
  if (order === undefined) {
    for (let i = 0; i < n; i += 1) {
      target[dst] = slots[i]!;
      dst += INSTANCE_MATRIX_FLOATS;
    }
  } else {
    for (let i = 0; i < n; i += 1) {
      target[dst] = slots[order[i]!]!;
      dst += INSTANCE_MATRIX_FLOATS;
    }
  }
}

/** The riders in their copies' spare floats, copied with them (`order`: the slot each place draws). */
export function writeRiders(target: Float32Array, at: number, n: number, riders: Riders, order?: Uint32Array): void {
  if (riders.paintSlots !== null) writeRider(target, at, n, riders.paintSlots, PAINT_SLOT_FLOAT, order);
  if (riders.surfaceSlots !== null) writeRider(target, at, n, riders.surfaceSlots, SURFACE_SLOT_FLOAT, order);
  if (riders.paletteBases !== null) writeRider(target, at, n, riders.paletteBases, PALETTE_BASE_FLOAT, order);
  if (riders.morphBases !== null) writeRider(target, at, n, riders.morphBases, MORPH_BASE_FLOAT, order);
  if (riders.rowNumbers !== null) writeRider(target, at, n, riders.rowNumbers, ROW_NUMBER_FLOAT, order);
  if (riders.lastPlaces !== null) writeRider(target, at, n, riders.lastPlaces, LAST_PLACE_FLOAT, order);
}

/** Slot `slot`'s matrix and riders, as copy `at` of `target`. */
function writeCopy(target: Float32Array, at: number, array: Float32Array, slot: number, riders: Riders): void {
  const from = slot * INSTANCE_MATRIX_FLOATS;
  const to = at * INSTANCE_MATRIX_FLOATS;
  target[to] = array[from]!;
  target[to + 1] = array[from + 1]!;
  target[to + 2] = array[from + 2]!;
  target[to + 3] = array[from + 3]!;
  target[to + 4] = array[from + 4]!;
  target[to + 5] = array[from + 5]!;
  target[to + 6] = array[from + 6]!;
  target[to + 7] = array[from + 7]!;
  target[to + 8] = array[from + 8]!;
  target[to + 9] = array[from + 9]!;
  target[to + 10] = array[from + 10]!;
  target[to + 11] = array[from + 11]!;
  target[to + 12] = array[from + 12]!;
  target[to + 13] = array[from + 13]!;
  target[to + 14] = array[from + 14]!;
  target[to + 15] = array[from + 15]!;
  if (riders.paintSlots !== null) target[to + PAINT_SLOT_FLOAT] = riders.paintSlots[slot]!;
  if (riders.surfaceSlots !== null) target[to + SURFACE_SLOT_FLOAT] = riders.surfaceSlots[slot]!;
  if (riders.paletteBases !== null) target[to + PALETTE_BASE_FLOAT] = riders.paletteBases[slot]!;
  if (riders.morphBases !== null) target[to + MORPH_BASE_FLOAT] = riders.morphBases[slot]!;
  if (riders.rowNumbers !== null) target[to + ROW_NUMBER_FLOAT] = riders.rowNumbers[slot]!;
  if (riders.lastPlaces !== null) target[to + LAST_PLACE_FLOAT] = riders.lastPlaces[slot]!;
}

/** The markers of the riders a draw's programs tell apart (paint, palette and morph bases, last places), views of their floats (never read). */
function addRiderMarkers(geometry: THREE.BufferGeometry, buffer: THREE.InterleavedBuffer, riders: Riders, columns: THREE.InterleavedBufferAttribute[]): void {
  for (const [slots, name, float] of [[riders.paintSlots, PAINT_SLOT_ATTRIBUTE, PAINT_SLOT_FLOAT], [riders.paletteBases, PALETTE_BASE_ATTRIBUTE, PALETTE_BASE_FLOAT], [riders.morphBases, MORPH_BASE_ATTRIBUTE, MORPH_BASE_FLOAT], [riders.lastPlaces, LAST_PLACE_ATTRIBUTE, LAST_PLACE_FLOAT]] as const) {
    if (slots === null) continue;
    const marker = new THREE.InterleavedBufferAttribute(buffer, 1, float);
    geometry.setAttribute(name, marker);
    columns.push(marker);
  }
}

/** A geometry drawing instances of a source through instance-matrix columns, and the buffer its columns view. */
export interface ColumnsGeometry {
  readonly geometry: THREE.InstancedBufferGeometry;
  /** What the GPU reads: an instance's 16 floats after another. */
  readonly drawn: Float32Array;
  readonly buffer: THREE.InstancedInterleavedBuffer;
  /** The attributes that are the draw's own (the others are the source's). */
  readonly columns: THREE.InterleavedBufferAttribute[];
}

/** `capacity` instances of `source`, none drawn yet: the source's attributes, index, groups and draw range are shared, not copied. */
export function columnsGeometry(source: THREE.BufferGeometry, capacity: number, riders: Riders): ColumnsGeometry {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.name = source.name;
  for (const [name, a] of Object.entries(source.attributes)) geometry.setAttribute(name, a);
  if (source.index !== null) geometry.setIndex(source.index);
  for (const g of source.groups) geometry.addGroup(g.start, g.count, g.materialIndex);
  geometry.setDrawRange(source.drawRange.start, source.drawRange.count);
  const drawn = new Float32Array(capacity * INSTANCE_MATRIX_FLOATS);
  // Static usage: three's WebGPURenderer uploads a dynamic-usage buffer on every draw whatever its version
  // (a scene of many instance sets: a hundred buffers a frame); this one is uploaded when its version is bumped.
  const buffer = new THREE.InstancedInterleavedBuffer(drawn, INSTANCE_MATRIX_FLOATS, 1);
  const columns = COLUMNS.map((name, i) => {
    const column = new THREE.InterleavedBufferAttribute(buffer, 4, i * 4);
    geometry.setAttribute(name, column);
    return column;
  });
  addRiderMarkers(geometry, buffer, riders, columns);
  geometry.instanceCount = 0;
  geometry.boundingSphere = new THREE.Sphere();
  geometry.boundingBox = new THREE.Box3();
  return { geometry, drawn, buffer, columns };
}

export function makeInstancedMesh(geometry: THREE.InstancedBufferGeometry, material: THREE.Material, paletteBases: boolean): THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material> {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.matrixAutoUpdate = false;
  if (paletteBases) {
    mesh.matrixWorldAutoUpdate = false;
    markStaticDraw(mesh, true);
    mesh.userData[FIXED_ORIGIN_WORLD_KEY] = true;
  }
  return mesh;
}

/** Instance `i`'s world sphere into `spheres`: `src` at its matrix and the mesh's world `w`, which scales by `ws`. */
function placeSphere(array: Float32Array, i: number, { center: { x: sx, y: sy, z: sz }, radius }: THREE.Sphere, w: ArrayLike<number>, ws: number, spheres: Float32Array): void {
  const o = i * INSTANCE_MATRIX_FLOATS;
  const lx = array[o]! * sx + array[o + 4]! * sy + array[o + 8]! * sz + array[o + 12]!;
  const ly = array[o + 1]! * sx + array[o + 5]! * sy + array[o + 9]! * sz + array[o + 13]!;
  const lz = array[o + 2]! * sx + array[o + 6]! * sy + array[o + 10]! * sz + array[o + 14]!;
  spheres[i * 4] = w[0]! * lx + w[4]! * ly + w[8]! * lz + w[12]!;
  spheres[i * 4 + 1] = w[1]! * lx + w[5]! * ly + w[9]! * lz + w[13]!;
  spheres[i * 4 + 2] = w[2]! * lx + w[6]! * ly + w[10]! * lz + w[14]!;
  spheres[i * 4 + 3] = radius * maxScaleOf(array, o) * ws;
}

/**
 * Each of the first `n` instances' world sphere (centre xyz, radius) into `spheres`: `src` at its matrix and the mesh's
 * world `w`; then the sphere round each block of {@link CULL_BLOCK} of them into `blocks` (round its instances'
 * centres, grown by the largest of their radii).
 */
function placeSpheres(array: Float32Array, n: number, src: THREE.Sphere, w: ArrayLike<number>, spheres: Float32Array, blocks: Float32Array): void {
  const ws = maxScaleOf(w);
  for (let i = 0; i < n; i += 1) placeSphere(array, i, src, w, ws, spheres);
  for (let b = 0; b * CULL_BLOCK < n; b += 1) {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity, r = 0;
    for (let i = b * CULL_BLOCK; i < Math.min(n, (b + 1) * CULL_BLOCK); i += 1) {
      const x = spheres[i * 4]!, y = spheres[i * 4 + 1]!, z = spheres[i * 4 + 2]!;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
      if (spheres[i * 4 + 3]! > r) r = spheres[i * 4 + 3]!;
    }
    blocks[b * 4] = (x0 + x1) / 2;
    blocks[b * 4 + 1] = (y0 + y1) / 2;
    blocks[b * 4 + 2] = (z0 + z1) / 2;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dz = z1 - z0;
    blocks[b * 4 + 3] = Math.sqrt(dx * dx + dy * dy + dz * dz) / 2 + r;
  }
}

/**
 * Into `order`: those of the `m` slots (of `slots`, or the first `m`) in view (`seen`: 1) first, nearest first (each pixel
 * is shaded once where they overlap), then the rest drawn (2: the shadow passes draw them all). Returns how many.
 */
function orderSeen(order: Uint32Array, seen: Uint8Array, slots: ArrayLike<number> | null, m: number, view: CullView, spheres: Float32Array, depths: Float32Array, scratch: Uint32Array): number {
  let k = 0;
  for (let j = 0; j < m; j += 1) {
    const i = slots !== null ? slots[j]! : j;
    if (seen[i] !== 1) continue;
    order[k] = i;
    depths[i] = view.depth(spheres[i * 4]!, spheres[i * 4 + 1]!, spheres[i * 4 + 2]!);
    k += 1;
  }
  orderByDepth(order, k, depths, scratch);
  for (let j = 0; j < m; j += 1) {
    const i = slots !== null ? slots[j]! : j;
    if (seen[i] === 2) order[k++] = i;
  }
  return k;
}

/** The first `len` slots of `order` as a drawn buffer holds them: their matrices, and each one's paint and surface slots with it. */
function writeInOrder(drawn: Float32Array, array: Float32Array, order: Uint32Array, len: number, riders: Riders): void {
  for (let at = 0; at < len; at += 1) {
    const from = order[at]! * INSTANCE_MATRIX_FLOATS;
    const to = at * INSTANCE_MATRIX_FLOATS;
    drawn[to] = array[from]!;
    drawn[to + 1] = array[from + 1]!;
    drawn[to + 2] = array[from + 2]!;
    drawn[to + 3] = array[from + 3]!;
    drawn[to + 4] = array[from + 4]!;
    drawn[to + 5] = array[from + 5]!;
    drawn[to + 6] = array[from + 6]!;
    drawn[to + 7] = array[from + 7]!;
    drawn[to + 8] = array[from + 8]!;
    drawn[to + 9] = array[from + 9]!;
    drawn[to + 10] = array[from + 10]!;
    drawn[to + 11] = array[from + 11]!;
    drawn[to + 12] = array[from + 12]!;
    drawn[to + 13] = array[from + 13]!;
    drawn[to + 14] = array[from + 14]!;
    drawn[to + 15] = array[from + 15]!;
  }
  writeRiders(drawn, 0, len, riders, order);
}

/** The first `len` instances are all that goes to the GPU of `buffer` (a large group's view moves every frame); `whole`: nor is anything written before still to go. */
function sendFirst(buffer: THREE.InterleavedBuffer, len: number, whole: boolean): void {
  if (whole) buffer.clearUpdateRanges();
  buffer.addUpdateRange(0, len * INSTANCE_MATRIX_FLOATS);
  buffer.needsUpdate = true;
}

/**
 * Like `InstancedMesh.raycast`: each drawn instance is hit as the source geometry at its matrix
 * (the hit names the instance: `instanceId`, and the mesh as its object). Its normals are turned
 * by the instance's matrix into the mesh's space, as any hit's are in its object's: the mesh
 * has no `getMatrixAt` a picker would know to apply, so a copy's rotation would be lost.
 */
function raycastCopies(handle: AttributeInstancedMesh, source: THREE.BufferGeometry, material: THREE.Material, filter: InstanceFilter | undefined): THREE.Mesh['raycast'] {
  const { mesh, array, capacity } = handle;
  const probe = new THREE.Mesh(source, material);
  const hits: THREE.Intersection[] = [];
  const world = new THREE.Matrix4();
  const bound = new THREE.Sphere();
  const turn = new THREE.Matrix3();
  return (raycaster, intersects) => {
    const n = Math.min(capacity, handle.count);
    const { boundingSphere } = mesh.geometry;
    if (n === 0 || boundingSphere === null || boundingSphere.isEmpty()) return;
    if (!raycaster.ray.intersectsSphere(bound.copy(boundingSphere).applyMatrix4(mesh.matrixWorld))) return;
    probe.material = mesh.material as THREE.Material;
    for (let i = 0; i < n; i += 1) {
      // Only what is drawn is picked (a copy at another level, or thinned out, is not here).
      if (filter !== undefined && !filter.includes(i)) continue;
      probe.matrixWorld = world.multiplyMatrices(mesh.matrixWorld, tmpMatrix.fromArray(array, i * INSTANCE_MATRIX_FLOATS));
      probe.raycast(raycaster, hits);
      if (hits.length > 0) turn.getNormalMatrix(tmpMatrix);
      for (const h of hits) {
        h.face?.normal.applyMatrix3(turn).normalize();
        h.normal?.applyMatrix3(turn).normalize();
        h.instanceId = i;
        h.object = mesh;
        intersects.push(h);
      }
      hits.length = 0;
    }
  };
}

/** The bounds of the first `n` instances of `src` into `bounds` (`known` when they are), and the box around that sphere into `box`: as conservative as it is. */
function boundCopies(array: Float32Array, n: number, src: THREE.Sphere, known: ArrayLike<number> | undefined, bounds: THREE.Sphere, box: THREE.Box3): void {
  if (known === undefined) {
    sphereSource[0] = src.center.x;
    sphereSource[1] = src.center.y;
    sphereSource[2] = src.center.z;
    sphereSource[3] = src.radius;
    instanceSphereBounds(array, n, sphereSource, sphereOut);
  } else for (let k = 0; k < 4; k += 1) sphereOut[k] = known[k]!;
  if (sphereOut[3]! < 0) bounds.makeEmpty();
  else bounds.set(tmpCenter.set(sphereOut[0]!, sphereOut[1]!, sphereOut[2]!), sphereOut[3]!);
  if (bounds.isEmpty()) box.makeEmpty();
  else bounds.getBoundingBox(box);
}

/**
 * A mesh drawing `capacity` instances of `source` with `material` through
 * instance-matrix columns ({@link columnsGeometry}).
 */
export function createAttributeInstancedMesh(source: THREE.BufferGeometry, material: THREE.Material, capacity: number, options: AttributeInstancingOptions = {}): AttributeInstancedMesh {
  const filter = options.filter;
  installAttributeInstancing();
  const riders = makeRiders(capacity, options);
  // `array` keeps its slots for writers; the drawn buffer holds the same matrices, those the view sees first.
  const array = options.matrices !== undefined && options.matrices.length >= capacity * INSTANCE_MATRIX_FLOATS ? options.matrices : new Float32Array(capacity * INSTANCE_MATRIX_FLOATS);
  const { geometry, drawn, buffer, columns } = columnsGeometry(source, capacity, riders);
  if (source.boundingSphere === null) source.computeBoundingSphere();
  const instanceSphere = (): THREE.Sphere => options.sphere ?? source.boundingSphere!;
  const mesh = makeInstancedMesh(geometry, material, options.paletteBases === true);
  let disposed = false;
  /** Instances in the drawn buffer, those of them drawn at all (the leading ones) and those the view sees (leading those). */
  let drawnCount = 0;
  let includedCount = 0;
  let inView = 0;
  /** The filter's answer when the order was made. */
  let filterVersion = Number.NaN;
  /** The view and its stamp the order was made for (null: not culled since the last change: all are drawn). */
  let culledFor: CullView | null = null;
  let culledStamp = -1;
  /** The order is that of a list ({@link AttributeInstancedMesh.arrange}): it holds for each view the list is settled for. */
  let byList = false;
  /** The matrices changed and a list is about to put them in order: nothing is written into the drawn buffer yet. */
  let unwritten = false;
  /** The drawn buffer holds the copies by slot: `order` is not of it. */
  let bySlots = true;
  /** The places in it of copies written where they stand and not sent yet: from the first of them to behind the last. */
  let shiftedFrom = Number.POSITIVE_INFINITY;
  let shiftedTo = 0;
  const culledNow = (): boolean => culledFor !== null && (culledStamp === culledFor.stamp || (byList && culledFor.settled === culledFor.stamp));
  /** Each slot at the last cull: in view (1), drawn but out of view (2), or left out by the filter (0); and the world matrix it was made with. */
  const seen = new Uint8Array(capacity);
  const world = new Float64Array(16);
  /** Each instance's world sphere (centre xyz, radius), and whether the matrices or the world moved since. */
  const spheres = new Float32Array(capacity * 4);
  /** Each block of {@link CULL_BLOCK} slots' sphere (world), and its side of the view in the current cull (-1: not tested yet). */
  const blocks = new Float32Array(Math.ceil(capacity / CULL_BLOCK) * 4);
  const blockSides = new Int8Array(Math.ceil(capacity / CULL_BLOCK));
  const sortScratch = new Uint32Array(capacity);
  /** The drawn order (slots), and each slot's depth in the view when it was put in order. */
  const order = new Uint32Array(capacity);
  const depths = new Float32Array(capacity);
  let spheresStale = true;
  /** Bumped whenever the drawn buffer is written (a culler on the GPU takes the order again). */
  let version = 0;
  /** Bumped whenever a slot's matrix, paint slot or sphere changes (a culler on the GPU copies the slots again). */
  let slotsVersion = 0;
  /** How far the view may go on before one of the slots comes into it or leaves it. */
  const slack = new ViewSlack();
  /** Every slot's world sphere, and its block's, brought up to date. */
  const spheresNow = (): void => {
    placeSpheres(array, drawnCount, instanceSphere(), mesh.matrixWorld.elements, spheres, blocks);
    slotsVersion += 1;
    spheresStale = false;
  };
  /** A program of it was looked for: three may keep one from here on. */
  let asked = false;
  /**
   * Where three sorts the draw among the opaque ones: by its bounding sphere's centre. The group's own centre is
   * somewhere amid members spread over the scene, so the draw came before or after the objects round it at
   * random and shaded pixels they cover again; at the nearest member in view it is drawn about when that member
   * would be. The sphere still holds every instance (three culls the draw by it in every pass).
   */
  const bounds = new THREE.Sphere();
  const sortAt = (slot: number): void => {
    const sphere = geometry.boundingSphere!;
    if (slot < 0 || bounds.isEmpty()) {
      sphere.copy(bounds);
      return;
    }
    const src = instanceSphere();
    sphere.center.copy(src.center).applyMatrix4(tmpMatrix.fromArray(array, slot * INSTANCE_MATRIX_FLOATS));
    sphere.radius = bounds.radius + sphere.center.distanceTo(bounds.center);
  };
  /** The bounds of every instance (three culls the mesh by its geometry's sphere). */
  const fitBounds = (known?: ArrayLike<number>): void => boundCopies(array, drawnCount, instanceSphere(), known, bounds, geometry.boundingBox!);
  /** The sphere of `slot` is another: its block's holds it too. */
  const withinBlock = (slot: number): void => {
    const b = (slot >> 6) * 4;
    const p = slot * 4;
    const dx = spheres[p]! - blocks[b]!;
    const dy = spheres[p + 1]! - blocks[b + 1]!;
    const dz = spheres[p + 2]! - blocks[b + 2]!;
    const need = Math.sqrt(dx * dx + dy * dy + dz * dz) + spheres[p + 3]!;
    if (need > blocks[b + 3]!) blocks[b + 3] = need;
  };
  /**
   * Whether the drawn buffer holds every instance, those the filter leaves out
   * last: only where a cached static shadow map draws the whole group (its
   * filter's first level, a mesh that casts). Else the rest are never
   * written, nor uploaded.
   */
  const holdsAll = (): boolean => filter === undefined || (filter.full && mesh.castShadow);
  /** What the drawn buffer held when it was last written. */
  let wroteAll = false;
  /** All of the drawn buffer goes to the GPU: those of its copies written since they were sent with it. */
  const wroteWhole = (inSlots: boolean): void => {
    bySlots = inSlots;
    unwritten = false;
    version += 1;
    shiftedFrom = Number.POSITIVE_INFINITY;
    shiftedTo = 0;
  };
  /** Write the drawn buffer in `order`: all of it, or only those drawn at all where no pass draws the others. */
  const writeOrder = (): void => {
    wroteAll = holdsAll();
    const len = wroteAll ? drawnCount : includedCount;
    writeInOrder(drawn, array, order, len, riders);
    sendFirst(buffer, len, filter === undefined);
    wroteWhole(false);
  };
  const copySlotOrder = (): void => {
    if (filter === undefined) {
      drawn.set(array.subarray(0, drawnCount * INSTANCE_MATRIX_FLOATS));
      writeRiders(drawn, 0, drawnCount, riders);
      sendFirst(buffer, drawnCount, true);
      wroteWhole(true);
      includedCount = drawnCount;
      wroteAll = true;
      return;
    }
    // Not culled yet: the filter's last decisions, those it keeps first.
    const slots = filter.slots();
    const m = filter.slotCount();
    seen.fill(0, 0, drawnCount);
    let k = 0;
    for (let j = 0; j < m; j += 1) {
      const i = slots[j]!;
      if (i >= drawnCount) continue;
      order[k++] = i;
      seen[i] = 2;
    }
    includedCount = k;
    if (holdsAll()) for (let i = 0; i < drawnCount; i += 1) if (seen[i] === 0) order[k++] = i;
    writeOrder();
    showIfDrawn();
  };
  /** What was {@link seen} of the `m` slots ({@link orderSeen}), then those the filter leaves out (no pass draws them; written only where the cached static shadow map draws the whole group). */
  const putInOrder = (view: CullView, slots: ArrayLike<number> | null, m: number): void => {
    let k = (includedCount = orderSeen(order, seen, slots, m, view, spheres, depths, sortScratch));
    if (holdsAll()) for (let i = 0; i < drawnCount; i += 1) if (seen[i] === 0) order[k++] = i;
    writeOrder();
    showIfDrawn();
    sortAt(inView > 0 ? order[0]! : -1);
    recounted(mesh);
  };
  // A culler on the GPU takes the draw before a program is first looked for (its build reads the copies by list).
  const meetCuller: BeforeProgram = (scene) => {
    if (asked) return;
    (scene?.userData[INSTANCE_CULLER_KEY] as InstanceCullerHost | undefined)?.adopt(handle);
    asked = true;
  };
  mesh.userData[BEFORE_PROGRAM_KEY] = meetCuller;
  // Per pass: the view draws those in view, any other camera (a shadow map) all that are drawn.
  mesh.onBeforeRender = choosesWhatIsDrawn((_r, scene, camera) => {
    meetCuller(scene);
    // (Drawn before the list came to it.)
    if (unwritten) copySlotOrder();
    const view = culledNow() && culledFor!.is(camera);
    if (view) geometry.instanceCount = inView;
    else if (filter !== undefined && camera.userData[STATIC_SHADOW_CAMERA_KEY] === true) geometry.instanceCount = filter.full && wroteAll ? drawnCount : 0;
    else geometry.instanceCount = includedCount;
    // The view's culled draw draws what the GPU kept of those in view; every other pass draws as above.
    handle.indirect?.draw(geometry, view);
  });
  const marker = new THREE.InterleavedBufferAttribute(buffer, 1, CULLED_MARKER_FLOAT);
  const bySlot = {
    version: 0,
    count: 0,
    write(target: Float32Array, at: number): void {
      target.set(array.subarray(0, drawnCount * INSTANCE_MATRIX_FLOATS), at * INSTANCE_MATRIX_FLOATS);
      // Each slot's paint and surface slots ride in its copy as they do in the drawn buffer.
      writeRiders(target, at, drawnCount, riders);
    },
  };
  const viewDrawn = { version: 0, count: 0, drawn, order, spheres, slots: bySlot };
  /**
   * A draw holding nothing in the frame's passes leaves three's walks (as a merged cell with nothing to draw
   * does): three sets up every visible object of a pass even when it draws no instance, and an instance set
   * with levels keeps a draw per level in every chunk, most of them empty. A cached static shadow map shows
   * them again while it is drawn ({@link withEmptyInstanceDraws}).
   */
  const showIfDrawn = (): void => {
    if (filter === undefined) return;
    mesh.visible = includedCount > 0;
    if (mesh.visible) emptyDraws.delete(mesh);
    else emptyDraws.add(mesh);
  };
  const kept: ConstructorParameters<typeof InstancedDraw>[0] = {
    mesh,
    ...(options.group !== undefined ? { group: options.group } : {}),
    capacity,
    array,
    ...riders,
    cull(view) {
      byList = false;
      const n = drawnCount;
      const w = mesh.matrixWorld.elements;
      let sameWorld = true;
      for (let k = 0; k < 16; k += 1) {
        if (world[k] !== w[k]) {
          sameWorld = false;
          break;
        }
      }
      const fv = filter !== undefined ? filter.prepare(view, w, sameWorld) : 0;
      if ((sameWorld && culledFor === view && (culledStamp === view.stamp || slack.holds(view)) && fv === filterVersion) || n === 0) {
        culledFor = view;
        culledStamp = view.stamp;
        return false;
      }
      slack.begin(view);
      const picksChanged = fv !== filterVersion;
      filterVersion = fv;
      if (!sameWorld) spheresStale = true;
      for (let k = 0; k < 16; k += 1) world[k] = w[k]!;
      const wasFor = culledFor;
      culledFor = view;
      culledStamp = view.stamp;
      const all = bounds;
      const ws = maxScaleOf(w);
      const cx = w[0]! * all.center.x + w[4]! * all.center.y + w[8]! * all.center.z + w[12]!;
      const cy = w[1]! * all.center.x + w[5]! * all.center.y + w[9]! * all.center.z + w[13]!;
      const cz = w[2]! * all.center.x + w[6]! * all.center.y + w[10]! * all.center.z + w[14]!;
      const side = all.isEmpty() ? SphereSide.Inside : slack.side(view, cx, cy, cz, all.radius * ws);
      if (side === SphereSide.Outside && filter === undefined) {
        // Nothing in view, every pass but the view's draws all: the order does not matter.
        const none = inView === 0;
        inView = 0;
        if (!none) recounted(mesh);
        seen.fill(2, 0, n);
        return false;
      }
      // Each instance's sphere (the source's, at its matrix and the mesh's), worked out once per change (the
      // depths sort them even when all are in view).
      if (spheresStale && side !== SphereSide.Outside) spheresNow();
      // A block wholly in or out of view decides its instances without a test each (worked out when first needed).
      blockSides.fill(-1);
      // Not culled since the matrices changed: the order is the slots', whatever was seen before.
      let changed = wasFor === null || holdsAll() !== wroteAll;
      let count = 0;
      // The slots drawn at all: every one, or the filter's list (a draw of one level loops over its own copies only).
      const slots = filter !== undefined ? filter.slots() : null;
      let m = filter !== undefined ? filter.slotCount() : n;
      if (filter !== undefined && picksChanged) {
        seen.fill(0, 0, n);
        changed = true;
      }
      if (slots !== null) while (m > 0 && slots[m - 1]! >= n) m -= 1;
      for (let j = 0; j < m; j += 1) {
        const i = slots !== null ? slots[j]! : j;
        let bs: number = side;
        if (side === SphereSide.Crossing) {
          const b = i >> 6;
          bs = blockSides[b]!;
          if (bs < 0) blockSides[b] = bs = slack.side(view, blocks[b * 4]!, blocks[b * 4 + 1]!, blocks[b * 4 + 2]!, blocks[b * 4 + 3]!);
        }
        const v = bs === SphereSide.Outside ? 2 : bs === SphereSide.Inside || slack.sees(view, spheres[i * 4]!, spheres[i * 4 + 1]!, spheres[i * 4 + 2]!, spheres[i * 4 + 3]!) ? 1 : 2;
        if (seen[i] !== v) {
          seen[i] = v;
          changed = true;
        }
        if (v === 1) count += 1;
      }
      inView = count;
      if (!changed) return false;
      putInOrder(view, slots, m);
      return true;
    },
    arrange(view, sees, from) {
      const n = drawnCount;
      const wasFor = culledFor;
      byList = true;
      culledFor = view;
      culledStamp = view.stamp;
      let count = 0;
      let changed = wasFor === null;
      for (let i = 0; i < n; i += 1) {
        const v = sees[from + i] === 1 ? 1 : 2;
        if (v === 1) count += 1;
        if (seen[i] === v) continue;
        seen[i] = v;
        changed = true;
      }
      if (count === 0) {
        // Nothing in view, every pass but the view's draws all: the order does not matter.
        const none = inView === 0;
        inView = 0;
        if (!none) recounted(mesh);
        if (unwritten) copySlotOrder();
        return false;
      }
      inView = count;
      if (!changed) return false;
      if (spheresStale) spheresNow();
      putInOrder(view, null, n);
      return true;
    },
    markChanged(known) {
      const n = Math.max(0, Math.min(capacity, handle.count));
      geometry.instanceCount = n;
      drawnCount = inView = n;
      slotsVersion += 1;
      // Matrices or the count changed: drawn in slot order (all of them) until the view culls them again; one left empty is not culled.
      if (byList) unwritten = true;
      else copySlotOrder();
      culledFor = null;
      spheresStale = true;
      stirred(mesh);
      fitBounds(known);
      geometry.boundingSphere!.copy(bounds);
    },
    shift(slot) {
      // (Where what is drawn is about to be written anew, or the card picks the copies, one of them is no news of its own.)
      if (!byList || culledFor === null || unwritten || spheresStale || handle.indirect !== null || handle.count !== drawnCount || slot >= drawnCount) return false;
      let at = slot;
      if (!bySlots) {
        at = -1;
        for (let k = 0; k < drawnCount; k += 1) if (order[k] === slot) { at = k; break; }
      }
      writeCopy(drawn, at, array, slot, riders);
      shiftedFrom = Math.min(shiftedFrom, at);
      shiftedTo = Math.max(shiftedTo, at + 1);
      version += 1;
      slotsVersion += 1;
      const p = slot * 4;
      const x = spheres[p]!, y = spheres[p + 1]!, z = spheres[p + 2]!, r = spheres[p + 3]!;
      const w = mesh.matrixWorld.elements;
      const ws = maxScaleOf(w);
      placeSphere(array, slot, instanceSphere(), w, ws, spheres);
      if (spheres[p] === x && spheres[p + 1] === y && spheres[p + 2] === z && spheres[p + 3] === r) return true;
      withinBlock(slot);
      // The bounds of all stand while it stays within them.
      tmpCenter.copy(bounds.center).applyMatrix4(mesh.matrixWorld);
      const bx = spheres[p]! - tmpCenter.x;
      const by = spheres[p + 1]! - tmpCenter.y;
      const bz = spheres[p + 2]! - tmpCenter.z;
      if (Math.sqrt(bx * bx + by * by + bz * bz) + spheres[p + 3]! <= bounds.radius * ws) return true;
      fitBounds();
      sortAt(inView > 0 && !bySlots ? order[0]! : -1);
      shifted(mesh);
      return true;
    },
    sendShifted(renderer) {
      if (shiftedTo > shiftedFrom) uploadBufferRegion(renderer, buffer, shiftedFrom * INSTANCE_MATRIX_FLOATS, (shiftedTo - shiftedFrom) * INSTANCE_MATRIX_FLOATS);
      shiftedFrom = Number.POSITIVE_INFINITY;
      shiftedTo = 0;
    },
    getMatrixAt(i, out) {
      return out.fromArray(array, i * INSTANCE_MATRIX_FLOATS);
    },
    slotSpheres() {
      if (spheresStale) spheresNow();
      return spheres;
    },
    viewDraw() {
      if (!culledNow()) return null;
      // One object, refreshed: asked for every draw every frame.
      viewDrawn.version = version;
      viewDrawn.count = inView;
      bySlot.version = slotsVersion;
      bySlot.count = drawnCount;
      return viewDrawn;
    },
    markCulled(on) {
      if ((geometry.getAttribute(CULLED_COPIES_ATTRIBUTE) !== undefined) === on) return;
      stirred(mesh);
      if (on) geometry.setAttribute(CULLED_COPIES_ATTRIBUTE, marker);
      else {
        geometry.deleteAttribute(CULLED_COPIES_ATTRIBUTE);
        geometry.indirect = null;
      }
      // three keeps a render object's program until its material's version changes.
      if (asked) (mesh.material as THREE.Material).needsUpdate = true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      handle.indirect?.release();
      handle.indirect = null;
      dropMark(mesh.userData, VIEW_CULL_KEY);
      emptyDraws.delete(mesh);
      takeOut(mesh);
      // The render objects go with the object. The geometry shares the source's attributes and index,
      // which a plain `dispose` would free on the GPU while the source and its other groups still draw them.
      (mesh as unknown as { dispose?: () => void }).dispose?.();
      disposeSharingGeometry(geometry, columns);
    },
  };
  const handle: AttributeInstancedMesh = new InstancedDraw(kept, { inView: () => (culledNow() ? inView : includedCount), included: () => includedCount, slotsVersion: () => slotsVersion });
  mesh.userData[VIEW_CULL_KEY] = handle;
  mesh.userData[TELLS_KEY] = true;
  if (options.raycast === true) mesh.raycast = raycastCopies(handle, source, material, filter);
  return withInstanceMembers(handle, source);
}
