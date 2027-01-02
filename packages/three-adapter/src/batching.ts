/**
 * Automatic instancing of repeated objects (Play, export and the
 * editor Scene view).
 *
 * Objects that draw the same geometry with the same material and the same
 * shadow flags are drawn together: one instanced draw per group, its
 * instance matrices copied from the members' world matrices. The members
 * stay as they are — hierarchy, transforms, picking, bounds, saved lighting
 * and per-object overrides keep working on them — they only move to
 * {@link BATCHED_LAYER}, which cameras do not draw (the shadow cameras take
 * the main camera's layers, so the members cast no second shadow), and a host
 * that lists them may take them out of the scene's children meanwhile
 * (`park`: three's per-pass walks skip them). A picker that must still hit
 * them enables that layer on its raycaster and asks the host for them.
 *
 * Static members drawn alone merge into static cells (`static-merge.ts`):
 * one world-space geometry per material and cell.
 *
 * Opt-in: only meshes a host marked with {@link BATCH_KEY} take part (a box,
 * the meshes of a placed model, a sprite) — helpers, gizmos, effects and the
 * sky never do. A marked mesh is drawn on its own whenever it is not
 * batchable this frame: hidden, transparent (it needs back-to-front sorting;
 * a mesh decal does not: its group draws in its decal order, `mesh-decals.ts`),
 * skinned or morphed outside the palette pool (or bound otherwise than its
 * group, or wearing its own material copy or one that reads object space or the
 * instance's number), several materials, a custom `onBeforeRender`, a render
 * order, other layers, per-object material parameters (a graph material's
 * `materialParams` are per-object uniforms, as are the values scripts set
 * while the game runs), a see-through subject's (`see-through.ts`; a sprite's
 * has a batch to itself), or no partner. A per-object
 * override that gives a mesh its own material copy (the selection highlight,
 * a look override, a lightmap) takes it out of its group by
 * itself — the material is part of the key.
 *
 * A skinned member of a character on the palette pool (`skin-palettes.ts`)
 * is drawn instanced too: its batch skins each instance from its character's
 * palette (`attribute-instancing.ts`), its face moved by its own morph weights
 * (`batch-morphs.ts`), and is culled by the largest character sphere of its
 * members, not by the geometry's bind-pose sphere.
 *
 * Sprites are always drawn through a batch, also a single one: each instance
 * carries the number of its sprite's row (`sprite-rows.ts`), so another
 * picture or colour changes no group. A sprite whose next picture is on another
 * page of its sheet changes its group; the one it leaves empty is kept for the
 * next picture on that page and goes with its material.
 *
 * The key is (draw geometry, material, casts shadow, receives shadow, light
 * layers), plus, where a group's copies are not culled one by one (no
 * `viewCull`), a coarse cell of the world for detailed geometry
 * (≥ `detailedTriangles` triangles): one group per cell keeps the frustum
 * culling of a large scene for meshes whose off-screen vertices are worth
 * culling, while cheap geometry (boxes) stays one draw for the whole scene.
 * A host may give a mesh a shared draw geometry and a scale (`{ geometry,
 * scale }`): every box draws the one unit box scaled by its size, so boxes of
 * any size batch.
 *
 * Nothing is re-derived per frame. The host tells the batcher what entered
 * or left the scene (a new object, a LOD level switched in or out, a hidden
 * object), whose world matrix it wrote, and which objects had their
 * material, shadow flags or marks changed (`touch`); groups are kept between
 * frames, only those members are grouped again, and only the matrices of
 * members that moved are copied. An idle frame of a static scene does
 * neither (diagnostics count both per frame).
 *
 * The motion vectors ask where a member was drawn last, which a group's
 * columns do not say once it moved: a member that moves is listed with the
 * matrix it had (`last-places.ts`) for as long as the frame is not drawn.
 *
 * A group is drawn through instance-matrix columns of its own
 * geometry (`attribute-instancing.ts`), not a `THREE.InstancedMesh`: three
 * builds a node program for every instanced object on its own, while groups
 * drawn through columns share one per material and vertex layout (the large
 * benchmark's 573 groups built 573 programs before its first frame). A
 * group's mesh is kept across frames; it grows by doubling (a new geometry,
 * the same program) and is released when the group is gone.
 */
import * as THREE from 'three';

import { LIGHT_LAYERS_ALL, type LocalLightMode } from '@thirdlight/project-model';
import { emptied, grownCapacity } from '@thirdlight/shared';

import { createAttributeInstancedMesh, type AttributeInstancedMesh, type AttributeInstancingOptions } from './attribute-instancing';
import { morphsInBatch, morphTableOf } from './batch-morphs';
import { LAST_PLACES_KEY, LastPlaces } from './last-places';
import { motionVectorsInstalled } from './motion-vectors';
import type { MoveHearer } from './object-news';
import type { RegionBufferRenderer, RegionUploadRenderer } from './region-texture';
import { updateSceneMatrices } from './scene-matrices';
import { CUTAWAY_MESH_KEY } from './cutaway-layer';
import { STAND_INS_KEY } from './first-draws';
import { heldSightOf } from './held-sight';
import { LIGHT_LAYERS_KEY, objectLightLayers, ROOM_KEY, ROOM_VERTEX_KEYS, roomKeyOf } from './light-layers';
import { objectSeeThrough, SEE_THROUGH_KEY, SUBJECT_DRAW_KEY } from './see-through';
import { LOCAL_LIGHTS_KEY, objectLocalLights } from './local-lights';
import { SURFACE_READ } from './surface-cache-lookup';
import { SURFACE_READ_KEY, surfaceSlotOf } from './surface-cache-read';
import { meshDecalRenderOrder } from './mesh-decals';
import { OCCLUDER_EARLY_RENDER_ORDER, occluderMarksOf, setOccluderMarks } from './occluders';
import { DECAL_LAYERS_KEY, objectDecalLayers } from './projected-decals';
import { OWN_DRAW_KEY, OVERRIDES_KEY, RUNTIME_VALUES_KEY } from './material-graph';
import { OWN_MATERIAL_KEY } from './node-materials';
import { batchMembersOf, membersAreOthers } from './batch-members';
import { castByPass } from './pass-casters';
import { SKIN_DRAW_KEY, type SkinDraw } from './skin-draw';
import { groupBindOf, SKIN_POOL_KEY, type SkinPalettes } from './skin-palettes';
import { isStaticCaster, STATIC_CASTER_KEY } from './shadow-casters';
import { SPRITE_ROW_KEY } from './sprite-rows';
import { createStaticMerger, MERGE_QUIET_MS, mergeRefusal, staticScopeOf, type StaticMergeDiagnostics, type StaticMerger } from './static-merge';
import { takeOut } from './take-out';
import { dropMark } from './user-marks';
import { meshPaintOf, paintBaseOf, paintStream, PAINT_PREVIEW_KEY, PAINT_STREAM_KEY, type PaintStream } from './vertex-paint-draw';
import { VIEW_CULL_KEY, type ViewCuller } from './view-cull';

/** The layer batched members move to (cameras draw layer 0 only; pickers enable this one). */
export const BATCHED_LAYER = 30;

/** `mesh.userData[BATCH_KEY]`: `true`, or a draw geometry and a scale (a box: the unit box times its size). */
export const BATCH_KEY = '__tlBatch';

/** What a host puts under {@link BATCH_KEY}. */
export type BatchHint = true | { readonly geometry: THREE.BufferGeometry; readonly scale: readonly [number, number, number] | readonly number[] };

/** `mesh.userData[ISOLATED_DRAW_KEY]`: the mesh belongs to an object an edit mode isolates (isolation-view.ts) or the view is inside of (left-out-view.ts): drawn on its own meanwhile. */
export const ISOLATED_DRAW_KEY = '__tlIsolatedDraw';

/** Where a member's own layer mask is kept while it is batched. */
const LAYERS_KEY = '__tlBatchLayers';

/** Mark every plain mesh under `root` (a placed model) as batchable. */
export function markBatchable(root: THREE.Object3D): void {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh === true && (m as THREE.InstancedMesh).isInstancedMesh !== true && m.userData[BATCH_KEY] === undefined) m.userData[BATCH_KEY] = true;
  });
}

/** One unit box (1 × 1 × 1, lightmap UV1 like every box) that boxes draw through, scaled by their size. */
export function unitBoxGeometry(addLightmapUv: (g: THREE.BufferGeometry) => void): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(1, 1, 1);
  addLightmapUv(g);
  return g;
}

export interface BatchKeyParts {
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
  readonly castShadow: boolean;
  readonly receiveShadow: boolean;
  readonly scale: readonly number[] | null;
  /** The light layers it is in (light-layers.ts): one draw has one set of lights. */
  readonly lightLayers: number;
  /** Its local-light mode when set (local-lights.ts): one draw has one mode. */
  readonly localLights: LocalLightMode | undefined;
  /** The room it is in (light-layers.ts; undefined: none): one draw is lit by one room's lights and hidden with its room. */
  readonly room: number | undefined;
  /** Its decal layers when set (projected-decals.ts; undefined: the default): one draw has one mask. */
  readonly decalLayers: number | undefined;
  /** Its render order as a decal (mesh-decals.ts; null: not a decal): one draw has one place among the decals. */
  readonly decalOrder: number | null;
  /** Its occluder marks (occluders.ts; '': counts as its material says): one draw counts as an occluder or not. */
  readonly occluder: string;
  /** Whether it fades round see-through subjects (see-through.ts): one draw fades or not. */
  readonly seeThrough: boolean;
  /** The kind of static surface whose light it reads from the surface cache (surface-cache-read.ts; undefined: none): one draw reads one kind. */
  readonly surfaceRead: number | undefined;
  /** Skinned from the palette pool: its own program, and it walks with its wearer, so it never splits by world cell. */
  readonly skinned: boolean;
  /**
   * A sprite, which draws by its own row of values (null: none): `still` while its shadow stays as it is, `live` else.
   * One draw casts into one of the sun's maps, and a figure that walks must not take the trees' shadows out of theirs.
   */
  readonly sprite: 'still' | 'live' | null;
  /**
   * The mesh this draw is for and no other (null: whatever shares the rest): a sprite that is a see-through subject
   * ({@link drawnForItself}).
   */
  readonly own: THREE.Mesh | null;
}

/**
 * Whether `mesh` is a sprite nobody may share a draw with: a see-through subject never fades itself, which only a draw
 * of its own can tell. It gets a batch to itself: drawn as a plain mesh it would need another program than the one that
 * drew it so far, and be missing from the picture until that is built.
 */
const drawnForItself = (mesh: THREE.Mesh): boolean => mesh.userData[SUBJECT_DRAW_KEY] === true && mesh.userData[SPRITE_ROW_KEY] !== undefined;

/**
 * What a batch's draw takes from its members as they are now: whether it casts into the static shadow map, (a batch
 * made `surfaceSlots`) each static model copy's slot, by which it reads the surface cache, (a skinned batch) where each
 * member's bones and morph weights begin in the palette pool, and (sprites) the number of each one's row.
 */
function markMembersDraw(inst: AttributeInstancedMesh, staticCaster: boolean, members: readonly { readonly mesh: THREE.Mesh; readonly slot: number }[]): void {
  if (staticCaster) inst.mesh.userData[STATIC_CASTER_KEY] = true;
  else dropMark(inst.mesh.userData, STATIC_CASTER_KEY);
  membersAreOthers(inst.mesh);
  const slots = inst.surfaceSlots;
  if (slots !== null) for (const m of members) if (m.slot < slots.length) slots[m.slot] = surfaceSlotOf(m.mesh);
  const { paletteBases: bases, morphBases } = inst;
  if (bases !== null) {
    for (const m of members) {
      const skinned = m.mesh as THREE.SkinnedMesh;
      const pool = skinned.userData[SKIN_POOL_KEY] as SkinPalettes | undefined;
      if (m.slot >= bases.length) continue;
      bases[m.slot] = pool?.baseOf(skinned.skeleton) ?? 0;
      if (morphBases !== null) morphBases[m.slot] = pool?.morphBaseOf(skinned.morphTargetInfluences!) ?? 0;
    }
  }
  const rows = inst.rowNumbers;
  if (rows === null) return;
  for (const m of members) if (m.slot < rows.length) rows[m.slot] = m.mesh.userData[SPRITE_ROW_KEY] as number;
  // It may have rested without any (`restsEmpty`).
  inst.mesh.visible = true;
}

/**
 * The sphere a skinned group's instances are culled by, in a member's frame: every member's character sphere joined
 * (the sphere its parts realization put on each of its skinned meshes; else the geometry's).
 */
function characterSphereOf(members: readonly { readonly mesh: THREE.Mesh }[], out: THREE.Sphere): THREE.Sphere {
  out.makeEmpty();
  for (const m of members) {
    const own = (m.mesh as THREE.SkinnedMesh).boundingSphere;
    if (own !== null && own !== undefined) out.union(own);
    else {
      if (m.mesh.geometry.boundingSphere === null) m.mesh.geometry.computeBoundingSphere();
      out.union(m.mesh.geometry.boundingSphere!);
    }
  }
  return out;
}

/** A group's draw carries what its members share and the draws after it read off the object (light layers, modes, room, decal layers, occluder marks, see-through, surface-cache reading). */
export function markGroupDraw(mesh: THREE.Mesh, parts: BatchKeyParts): void {
  if (parts.lightLayers !== LIGHT_LAYERS_ALL) mesh.userData[LIGHT_LAYERS_KEY] = parts.lightLayers;
  if (parts.localLights !== undefined) mesh.userData[LOCAL_LIGHTS_KEY] = parts.localLights;
  if (parts.surfaceRead !== undefined) mesh.userData[SURFACE_READ_KEY] = parts.surfaceRead;
  if (parts.room !== undefined) mesh.userData[ROOM_KEY] = parts.room;
  if (parts.decalLayers !== undefined) mesh.userData[DECAL_LAYERS_KEY] = parts.decalLayers;
  setOccluderMarks(mesh, parts.occluder);
  if (!parts.seeThrough) mesh.userData[SEE_THROUGH_KEY] = false;
}


const DEFAULT_ON_BEFORE_RENDER = THREE.Object3D.prototype.onBeforeRender;

/** Whether a mesh has morph targets. */
const isMorphed = (mesh: THREE.Mesh): boolean => mesh.morphTargetInfluences !== undefined && mesh.morphTargetInfluences.length > 0;

/**
 * Why a skinned mesh is not drawn from the palette pool (null: it may be): its character is not on the pool, or only
 * past the device's limit (or its morph weights are); its bind is not attached (the pool's world-space palettes stand
 * for an attached bind) or not its group's; it wears its own material copy (a look override: drawn as its character's
 * own) or one that reads its vertices in its own space (a batch's come out of the palettes in the world's) or its
 * number in the draw; its morph targets are of a kind no batch reads.
 */
function poolRefusal(mesh: THREE.SkinnedMesh): string | null {
  const pool = mesh.userData[SKIN_POOL_KEY] as SkinPalettes | undefined;
  if (pool === undefined || mesh.skeleton === undefined) return 'skinned';
  if (pool.baseOf(mesh.skeleton) === null) return pool.isAlone(mesh.skeleton) ? 'palette limit' : 'skinned';
  if (mesh.bindMode !== THREE.AttachedBindMode) return 'bind';
  const bind = groupBindOf(mesh.geometry);
  if (bind === null || !bind.equals(mesh.bindMatrix)) return 'bind';
  if (mesh.userData[OWN_MATERIAL_KEY] === true) return 'own material';
  if ((mesh.material as THREE.Material | undefined)?.userData?.[OWN_DRAW_KEY] === true) return 'reads object space or index';
  if (!isMorphed(mesh)) return null;
  if (!morphsInBatch(mesh.geometry)) return 'morph targets';
  return pool.morphBaseOf(mesh.morphTargetInfluences!) === null ? 'palette limit' : null;
}

/**
 * Why a marked mesh is not batchable this frame (null: it is). Pure; the
 * member's layer mask is read from the saved copy while it is batched.
 * `ordered`: asked by who keeps see-through ones in their order (`transparent-runs.ts`).
 */
export function batchRefusal(mesh: THREE.Mesh, ordered = false): string | null {
  const hint = mesh.userData[BATCH_KEY] as BatchHint | undefined;
  if (hint === undefined) return 'not marked';
  if ((mesh as THREE.InstancedMesh).isInstancedMesh === true || (mesh as unknown as { isBatchedMesh?: boolean }).isBatchedMesh === true || mesh.userData[VIEW_CULL_KEY] !== undefined) return 'already instanced';
  if ((mesh as THREE.SkinnedMesh).isSkinnedMesh === true) {
    const why = poolRefusal(mesh as THREE.SkinnedMesh);
    if (why !== null) return why;
  } else if (isMorphed(mesh)) return 'morph targets';
  const mat = mesh.material;
  if (Array.isArray(mat) || mat === undefined || mat === null) return 'several materials';
  // A mesh decal is transparent but needs no sorting among its own: drawn together, in its decal order.
  const decalOrder = meshDecalRenderOrder(mesh);
  if (mat.transparent === true && decalOrder === null && !ordered) return 'transparent';
  if (mat.visible === false) return 'material hidden';
  // The columns are applied before three's displacement (batches draw no displaced mesh).
  if ((mat as { displacementMap?: unknown }).displacementMap != null) return 'displacement map';
  // A static early occluder (a block chunk) keeps its order in a merged cell, which draws at that order.
  const earlyStatic = mesh.renderOrder === OCCLUDER_EARLY_RENDER_ORDER && staticScopeOf(mesh) !== null;
  if (mesh.renderOrder !== 0 && mesh.renderOrder !== decalOrder && !earlyStatic) return 'render order';
  if (mesh.onBeforeRender !== DEFAULT_ON_BEFORE_RENDER) return 'custom onBeforeRender';
  const layers = (mesh.userData[LAYERS_KEY] as number | undefined) ?? mesh.layers.mask;
  if (layers !== 1) return 'layers';
  if (mesh.userData[OVERRIDES_KEY] !== undefined) return 'per-object material parameters';
  // Values a script set on this object (per-object uniforms, its own data texture).
  if (mesh.userData[RUNTIME_VALUES_KEY] !== undefined) return 'run-time material parameters';
  if (mesh.userData[PAINT_PREVIEW_KEY] === true) return 'vertex paint preview';
  // Held in the view, it is drawn by rules of its own (held-draws.ts).
  if (heldSightOf(mesh) !== undefined) return 'held in the view';
  // Batches and merged cells draw for several objects: isolation hides them whole.
  if (mesh.userData[ISOLATED_DRAW_KEY] === true) return 'isolated';
  // A see-through subject never fades itself, which only a draw of its own can tell.
  if (mesh.userData[SUBJECT_DRAW_KEY] === true && !drawnForItself(mesh)) return 'see-through subject';
  // Lit per vertex by the rooms its faces look into (a block chunk across rooms): one draw has one room.
  if (mesh.userData[ROOM_VERTEX_KEYS] !== undefined) return 'spans rooms';
  // A cut-away hides it from the view by its layers, which a merged cell drawing it would not follow.
  if (mesh.userData[CUTAWAY_MESH_KEY] === true) return 'cut-away';
  const geometry = hint === true ? mesh.geometry : hint.geometry;
  if (geometry === undefined || geometry.getAttribute('position') === undefined) return 'no geometry';
  return null;
}

/** The geometry a batchable mesh is drawn through: its hint's, else its own (a painted model mesh's model geometry: its paint goes in the batch's stream). */
function drawGeometryOf(mesh: THREE.Mesh, hint: BatchHint): THREE.BufferGeometry {
  return hint === true ? paintBaseOf(mesh.geometry) : hint.geometry;
}

/** The parts a batchable mesh is grouped by (null when it is not batchable, {@link batchRefusal}). */
export function batchKeyParts(mesh: THREE.Mesh, ordered = false): BatchKeyParts | null {
  if (batchRefusal(mesh, ordered) !== null) return null;
  const hint = mesh.userData[BATCH_KEY] as BatchHint;
  const skinned = (mesh as THREE.SkinnedMesh).isSkinnedMesh === true;
  return {
    geometry: drawGeometryOf(mesh, hint),
    material: mesh.material as THREE.Material,
    castShadow: mesh.castShadow,
    receiveShadow: mesh.receiveShadow,
    scale: hint === true ? null : hint.scale,
    lightLayers: objectLightLayers(mesh),
    localLights: objectLocalLights(mesh),
    room: roomKeyOf(mesh),
    // A skinned mesh's default is not its batch's, which is no `SkinnedMesh`: said on the draw.
    decalLayers: skinned ? objectDecalLayers(mesh) : (mesh.userData[DECAL_LAYERS_KEY] as number | undefined),
    decalOrder: meshDecalRenderOrder(mesh),
    occluder: occluderMarksOf(mesh),
    seeThrough: objectSeeThrough(mesh),
    surfaceRead: mesh.userData[SURFACE_READ_KEY] as number | undefined,
    skinned,
    sprite: mesh.userData[SPRITE_ROW_KEY] === undefined ? null : isStaticCaster(mesh) ? 'still' : 'live',
    own: drawnForItself(mesh) ? mesh : null,
  };
}

/** Triangles a geometry draws (indexed or not). */
export function triangleCount(g: THREE.BufferGeometry): number {
  const index = g.getIndex();
  const n = index !== null ? index.count : (g.getAttribute('position')?.count ?? 0);
  return Math.floor(n / 3);
}

/** Small stable ids for keys (material ids are not in three's typings; one counter for both kinds). */
const keyIds = new WeakMap<object, number>();
let nextKeyId = 1;
const keyIdOf = (o: object): number => {
  let id = keyIds.get(o);
  if (id === undefined) {
    id = nextKeyId++;
    keyIds.set(o, id);
  }
  return id;
};

/**
 * Whether a group splits by world cell: detailed geometry does, so a view
 * culls most of a large scene's; a skinned member never does, since a
 * character crossing a cell would regroup every part it wears.
 */
export function splitsByCell(parts: BatchKeyParts, triangles: number, detailedTriangles: number): boolean {
  return !parts.skinned && triangles >= detailedTriangles;
}

/** The group key of a batchable mesh: geometry, material, shadow flags, light layers and (detailed geometry not skinned only) the world cell. */
export function batchKey(parts: BatchKeyParts, worldPosition: readonly [number, number, number] | null, cellSize: number): string {
  const flags = `${parts.skinned ? 'K' : ''}${parts.sprite === 'still' ? 'T' : ''}${parts.castShadow ? 1 : 0}${parts.receiveShadow ? 1 : 0}${parts.lightLayers === LIGHT_LAYERS_ALL ? '' : `L${parts.lightLayers}`}${parts.localLights === undefined ? '' : `M${parts.localLights}`}${parts.room === undefined ? '' : `R${parts.room}`}${parts.decalLayers === undefined ? '' : `X${parts.decalLayers}`}${parts.decalOrder === null ? '' : `D${parts.decalOrder}`}${parts.occluder === '' ? '' : `O${parts.occluder}`}${parts.seeThrough ? '' : 'S0'}${parts.surfaceRead === undefined ? '' : `C${parts.surfaceRead}`}${parts.own === null ? '' : `A${keyIdOf(parts.own)}`}`;
  const base = `${keyIdOf(parts.geometry)}|${keyIdOf(parts.material)}|${flags}`;
  if (worldPosition === null || parts.skinned) return base;
  return `${base}|${Math.floor(worldPosition[0] / cellSize)},${Math.floor(worldPosition[1] / cellSize)},${Math.floor(worldPosition[2] / cellSize)}`;
}

/**
 * Fewest instance slots of a chunked instance set's `InstancedMesh`: one more
 * than three's 64 KiB uniform buffer holds (1024 matrices; the WebGL 2 and
 * default WebGPU limit). Below it three reads the matrices from a uniform
 * array named after the node, so every instanced mesh would compile its own
 * shader program; above it they are instanced vertex attributes and every
 * chunk of a material shares one shader. The price is 64 KiB of matrices
 * per chunk. (Automatic batches draw through instance-matrix columns and
 * start at {@link MIN_BATCH_CAPACITY}.)
 */
export const MIN_INSTANCE_CAPACITY = 1025;

/** The instance slots a chunk of `n` gets: at least {@link MIN_INSTANCE_CAPACITY}, doubling beyond it. */
export function instanceCapacity(n: number): number {
  return grownCapacity(MIN_INSTANCE_CAPACITY, n);
}

/** Fewest slots of an automatic batch (its columns share the program at any size). */
export const MIN_BATCH_CAPACITY = 16;

/** The slots a batch of `n` gets: at least {@link MIN_BATCH_CAPACITY}, doubling beyond it. */
export function batchCapacity(n: number): number {
  return grownCapacity(MIN_BATCH_CAPACITY, n);
}

/**
 * Fewest members a group needs to be drawn instanced where they merge into
 * the static cells else (static-merge.ts): a pair or a triple costs nothing
 * there, and here a draw.
 */
export const BATCH_MIN_GROUP = 4;
/**
 * Fewest members a group needs whose members merge into nothing: they move,
 * or their material reads the object's own frame (plants in the wind). Drawn
 * alone, each of a street's trees is a draw a part, in the picture and in
 * each shadow map; the instanced draws of a material share one program.
 */
export const BATCH_MIN_UNMERGED_GROUP = 2;
/**
 * Fewest members a skinned group (characters' parts on the palette pool)
 * needs: one. A skinned mesh drawn by itself has a program for its rig's bone
 * count (three sizes the bone uniform by it, and keys the program by it) and
 * uploads its bones again for every part and pass, so each new kind of
 * character walking into view stopped the frame for several node builds; from
 * the pool, every rig and part of one material shape shares one program and
 * its character's bones are uploaded once.
 */
export const BATCH_MIN_SKINNED_GROUP = 1;
/** Fewest members a group of sprites needs: one, so one program draws every sprite, however many of them show the same page. */
export const BATCH_MIN_SPRITE_GROUP = 1;
/**
 * Side of a world cell for merged static cells, and for detailed geometry
 * where its copies are not culled one by one (no `viewCull`), m: a scene is
 * cut into a few cells a view usually sees one or two of, so the rest is
 * culled, while a group still holds many objects.
 */
export const BATCH_CELL_SIZE_M = 64;
/** Triangles from which a geometry is split by cell: below that, off-screen vertices cost less than extra draws. */
export const BATCH_DETAILED_TRIANGLES = 256;

export interface AutoBatcherOptions {
  /** Fewest members a group needs to be drawn instanced (default `BATCH_MIN_GROUP`; skinned groups, sprites and what merges into nothing have their own: `BATCH_MIN_SKINNED_GROUP`, `BATCH_MIN_SPRITE_GROUP`, `BATCH_MIN_UNMERGED_GROUP`). */
  readonly minGroup?: number;
  /** Side of a world cell for detailed geometry, m (default `BATCH_CELL_SIZE_M`). */
  readonly cellSize?: number;
  /** Triangles from which a geometry is split by cell (default `BATCH_DETAILED_TRIANGLES`; with a `viewCull` none is). */
  readonly detailedTriangles?: number;
  /**
   * Static batching (`static-merge.ts`): the meshes of static objects drawn
   * alone are merged per material and cell. `load` (default) builds every
   * cell before the first frames are drawn (Play, the export), later ones (a
   * dig, a streamed chunk) within the time budget; `background` within a
   * time budget per frame, the members drawn alone until it is ready (the
   * editor); `off` merges nothing.
   */
  readonly merging?: 'load' | 'background' | 'off';
  /** Build time per frame in the background, and in `load` once loaded (ms; default the frame arbiter's `staticMerge` slice). */
  readonly mergeBudgetMs?: number;
  /** The clock a moved member's quiet time is measured on (tests). */
  readonly now?: () => number;
  /**
   * A listed object is drawn through a batch or a merged cell (`on`), or on
   * its own again: the host takes it out of the scene's children (three's
   * per-pass walks skip it) or puts it back. Members keep their layer change
   * too.
   */
  readonly park?: (o: THREE.Object3D, on: boolean, sideBySide?: boolean) => void;
  /** The entity a mesh draws for (null: none): merged cells of one entity's meshes carry it (`mergedOwnerOf`). */
  readonly drawOwner?: (mesh: THREE.Mesh) => string | null;
  /**
   * What the static shadow casters draw changed here (the cached static shadow map is drawn again): a static member
   * touched (its material or marks: `where` is the member). Entering, leaving and moving are the host's to report; a
   * member drawn through a batch or a merged cell instead of alone changes no shadow.
   */
  readonly staticChanged?: (where: THREE.Object3D | null) => void;
  /** Static members of a batch that others of it move are drawn by themselves, or in a batch that is static, from now on; they cast what they did. */
  readonly staticApart?: () => void;
  /** The same of a mesh that is no static caster: it was touched where it stands. */
  readonly changedInPlace?: (mesh: THREE.Object3D) => void;
  /** Culls the batches' members and the merged cells' objects against the view (`view-cull.ts`). */
  readonly viewCull?: ViewCuller;
  /** A skinned batch's draw was made (its program is its own: a host builds it ahead of its first draw). */
  readonly skinnedMade?: (mesh: THREE.Mesh) => void;
  /** The same for a batch of sprites. */
  readonly spritesMade?: (mesh: THREE.Mesh) => void;
  /** Who else draws meshes together, and goes by what the batcher is told of them. */
  readonly follower?: BatchFollower | null;
}

/** Hears of each mesh whose group is looked at anew (what decides it may have changed), of each gone for good, and of the batcher's end. */
export interface BatchFollower {
  regrouped(mesh: THREE.Mesh): void;
  dropped(mesh: THREE.Mesh): void;
  dispose(): void;
}

export interface AutoBatcherDiagnostics {
  /** Instanced groups drawn this frame. */
  readonly groups: number;
  /** Meshes drawn through them. */
  readonly batched: number;
  /** Marked meshes drawn on their own (not batchable, no partner, not merged). */
  readonly single: number;
  /** Groups a member joined or left in the last frame. */
  readonly regroups: number;
  /** Member matrices copied into a batch in the last frame. */
  readonly matrixCopies: number;
  /** Both since the batcher was made. */
  readonly regroupsTotal: number;
  readonly matrixCopiesTotal: number;
  /** Static batching (absent when off). */
  readonly merging?: StaticMergeDiagnostics;
}

/**
 * What the batcher is told about the scene. It never walks the scene: the
 * host announces what enters and leaves it and whose world matrix it wrote,
 * so an idle frame costs nothing.
 */
export interface BatchMembership {
  /** `o` entered the scene: it and the meshes below it may be batched. */
  listed(o: THREE.Object3D): void;
  /** `o` left the scene: its meshes leave their groups. `byLevel`: the thing it is one level of detail of is drawn in another from now on, or in none, from as far off as it is. */
  unlisted(o: THREE.Object3D, byLevel?: boolean): void;
  /** `o`'s world matrix (and those below it) was written this frame. */
  moved(o: THREE.Object3D): void;
  /**
   * What is kept of `o`, which is listed, goes into `into`: whoever places it in every frame tells those, for as long as it is
   * listed, and nobody has to look for them each time. (Absent: {@link moved} is told.)
   */
  hears?(o: THREE.Object3D, into: MoveHearer[]): void;
  /** `o` (listed or not now: a LOD level not drawn) is gone for good: what was copied of it goes. */
  dropped(o: THREE.Object3D): void;
}

export interface AutoBatcher extends BatchMembership {
  /**
   * Update the scene's world matrices, regroup what changed and copy the
   * matrices of members that moved; call right before rendering (after the
   * transform sync). A host that calls it before every render may set
   * `scene.matrixWorldAutoUpdate = false` (the renderer's own pass would
   * repeat the work).
   */
  update(camera: THREE.Camera): void;
  /** Send the members that moved, and where they were drawn last (after {@link update}, before the frame is drawn). */
  upload(renderer: RegionUploadRenderer & RegionBufferRenderer): void;
  /** The frame prepared by the last {@link update} is on the screen: what moves from now on moves from there. */
  drawn(): void;
  /**
   * Something that decides the group of the meshes under `o` may have
   * changed — a material, the shadow flags, the layers, per-object material
   * parameters, `visible`, the batch mark: they are grouped again next frame.
   */
  touch(o: THREE.Object3D): void;
  /** Every member is grouped again next frame (a change that reaches every object: new bakes, materials redefined). */
  touchAll(): void;
  diagnostics(): AutoBatcherDiagnostics;
  /** The batch or merged cell a mesh is drawn through now (null: it is drawn alone, or not a member). */
  drawOf(mesh: THREE.Mesh): THREE.Object3D | null;
  /** Work is left for later frames (static cells built in the background, members waiting to rejoin): a host drawing on demand draws again. */
  pending(): boolean;
  /** Off: every member goes back to drawing on its own. */
  setEnabled(on: boolean): void;
  /** Restore every member and release the instanced meshes (geometry and materials stay the host's). */
  dispose(): void;
}

/** A mesh in the scene the batcher knows of (batchable or not). */
interface Member {
  readonly mesh: THREE.Mesh;
  /** The listed object it came in with. */
  root: THREE.Object3D;
  group: Group | null;
  /** Its slot in the group's members (and instance array). */
  slot: number;
  scale: readonly number[] | null;
  /** Its world cell (detailed geometry only). */
  cx: number;
  cy: number;
  cz: number;
  /** Carries the batch mark (counted as single while not batched). */
  marked: boolean;
  /** Drawn through its group's batch. */
  batched: boolean;
  /** Its static scope, and what it is grouped by (null: not batchable now), as of its last regroup. */
  scope: string | null;
  parts: BatchKeyParts | null;
  /** Wants its merged cell, and is drawn through it. */
  wanting: boolean;
  merged: boolean;
  /** Its layers moved (drawn through a batch or a merged cell). */
  layered: boolean;
  /** When it last moved (static members rejoin their cell after a quiet time), and whether it was listed this frame (its first placing is no move). */
  movedAt: number;
  fresh: boolean;
  /** Its vertex paint as of its last regroup (null: none). */
  paint: Uint8Array | null;
  /** The number of its row among the last places (0: it has not moved since the last drawn frame). */
  lastPlace: number;
  /** It was placed since the last frame was prepared, and its copy is to be written this frame. */
  placed: boolean;
  noted: boolean;
}

/** The members of a listed object. */
class Listing implements MoveHearer {
  readonly members: Member[] = [];

  constructor(private readonly moves: MovedMembers) {}

  moved(): void {
    for (const m of this.members) this.moves.placed(m);
  }
}

interface Group {
  readonly key: string;
  readonly parts: BatchKeyParts;
  readonly detailed: boolean;
  readonly members: Member[];
  /** The batch, while the group has enough members. */
  inst: AttributeInstancedMesh | null;
  /** Stops listening to the batch material's `dispose`. */
  unlisten: () => void;
  /** Every member casts into the static shadow map, so the batch does too. */
  staticCaster: boolean;
  /** The batch draws its members' paint (made so: a draw of its own program), and the stream it reads. */
  painted: boolean;
  stream: PaintStream | null;
  /** A skinned group's character sphere (the batch reads it; null: not skinned). */
  readonly sphere: THREE.Sphere | null;
  /** The members whose copies are written this frame and nothing else of the batch, and the texture of last places it was sent with ({@link MovedMembers}). */
  readonly shifted: Member[];
  places: THREE.Texture | null;
}

/** The groups by their key, and by the material they wear: one changed in place is found without a look at each group. */
class Groups extends Map<string, Group> {
  /** Each material's `version` when its members were last grouped (a change may make them unbatchable), and its groups. */
  private readonly worn = new Map<THREE.Material, { version: number; readonly groups: Set<Group> }>();

  override set(key: string, g: Group): this {
    const { material } = g.parts;
    let of = this.worn.get(material);
    if (of === undefined) this.worn.set(material, (of = { version: material.version, groups: new Set() }));
    of.groups.add(g);
    return super.set(key, g);
  }

  override delete(key: string): boolean {
    const g = this.get(key);
    if (g === undefined) return false;
    const { material } = g.parts;
    const { groups } = this.worn.get(material)!;
    groups.delete(g);
    if (groups.size === 0) this.worn.delete(material);
    return super.delete(key);
  }

  override clear(): void {
    this.worn.clear();
    super.clear();
  }

  /** Each member whose material was changed in place (`needsUpdate`: transparency, visibility, maps) since the last time. */
  eachChanged(see: (m: Member) => void): void {
    for (const [material, of] of this.worn) {
      if (material.version === of.version) continue;
      of.version = material.version;
      for (const { inst, members } of of.groups) {
        // (The lamps that keep its shadow are to see what it looks like now.)
        if (inst !== null) membersAreOthers(inst.mesh);
        for (const m of members) see(m);
      }
    }
  }
}

/** The groups drawn instanced, and the members they draw. */
function countGroups(groups: Iterable<Group>): { groups: number; batched: number; single: number } {
  let n = 0;
  let batched = 0;
  for (const g of groups) {
    if (g.inst === null || g.members.length === 0) continue;
    n += 1;
    batched += g.members.length;
  }
  return { groups: n, batched, single: 0 };
}

/** What a group's draw is made with for its kind: a skinned group's character sphere, joined anew from its members, and whether they morph; the rows of sprites; any other's last places. All but sprites are culled together. */
function kindDrawOptions(scene: THREE.Scene, g: Group): Pick<AttributeInstancingOptions, 'paletteBases' | 'morphBases' | 'sphere' | 'rowNumbers' | 'lastPlaces' | 'group'> {
  if (g.parts.sprite !== null) return { rowNumbers: true };
  const group = batchMembersOf(scene);
  if (g.sphere === null) return { lastPlaces: true, group };
  characterSphereOf(g.members, g.sphere);
  return { paletteBases: true, morphBases: morphTableOf(g.parts.geometry) !== null, sphere: g.sphere, group };
}

/**
 * A group's draw that has a program of its own kind is handed to the host. A skinned one reads its members' pool,
 * their bind and what their morph targets do (they share all three: a member bound otherwise is not one). Each shadow
 * map draws the members it takes, of any but sprites (they say themselves what of their shadows changes).
 */
function markKindDraw(scene: THREE.Scene, g: Group, inst: AttributeInstancedMesh, made: Pick<AutoBatcherOptions, 'skinnedMade' | 'spritesMade'>): void {
  const { mesh } = inst;
  if (g.parts.sprite !== null) {
    made.spritesMade?.(mesh);
    return;
  }
  const memberIn = (slot: number): THREE.Mesh | undefined => g.members[slot]?.mesh;
  if (mesh.castShadow) castByPass(inst, g.parts.geometry, memberIn);
  batchMembersOf(scene).add(inst, memberIn);
  if (g.sphere === null) return;
  const first = g.members[0]!.mesh;
  const draw: SkinDraw = { pool: first.userData[SKIN_POOL_KEY] as SkinPalettes, bind: groupBindOf(first.geometry)!, morphs: morphTableOf(g.parts.geometry) };
  mesh.userData[SKIN_DRAW_KEY] = draw;
  made.skinnedMade?.(mesh);
}

/** Whether who goes along the scene's list of batches finds `m` in it: figures are asked for themselves (each is as large as it is posed), sprites and what is merged are in none. */
const isSideBySide = (m: Member): boolean => m.batched && m.group?.sphere === null && m.group.parts.sprite === null;

/** Fewest members group `g` needs to be drawn instanced (`minGroup`: the batcher's for groups of neither kind, `merging`: whether still ones merge into cells). */
function leastOf(g: Group, minGroup: number, merging: boolean): number {
  if (g.parts.sprite !== null) return BATCH_MIN_SPRITE_GROUP;
  if (g.sphere !== null) return BATCH_MIN_SKINNED_GROUP;
  return merging && g.members.every((m) => m.scope !== null && mergeRefusal(m.mesh) === null) ? minGroup : Math.min(minGroup, BATCH_MIN_UNMERGED_GROUP);
}

/**
 * Whether group `g` keeps its batch though nothing is drawn through it: sprites whose pictures are on another page now
 * come back to this one, and a batch made and let go for every such picture would be built again and again.
 */
function restsEmpty(g: Group): boolean {
  if (g.parts.sprite === null || g.inst === null || g.members.length > 0) return false;
  g.inst.mesh.visible = false;
  return true;
}

/** The batches a sprite had to itself ({@link drawnForItself}) go once it shares its draws again, or is no member any more: also those that rested for its other pages. */
function endOwnBatches(groups: Map<string, Group>, isMember: (mesh: THREE.Mesh) => boolean, release: (g: Group) => void): void {
  for (const [key, g] of groups) {
    const { own } = g.parts;
    if (own === null || g.members.length > 0 || (isMember(own) && drawnForItself(own))) continue;
    release(g);
    groups.delete(key);
  }
}

/** Copy member `m`'s draw matrix (its world matrix, scaled as its batch mark says) into its slot of `array`; true when it changed. */
function writeDrawMatrix(array: Float32Array, m: Member): boolean {
  const e = m.mesh.matrixWorld.elements;
  const scale = m.scale;
  const sx = scale === null ? 1 : (scale[0] ?? 1);
  const sy = scale === null ? 1 : (scale[1] ?? 1);
  const sz = scale === null ? 1 : (scale[2] ?? 1);
  const o = m.slot * 16;
  let changed = false;
  for (let k = 0; k < 16; k += 1) {
    const s = k < 3 ? sx : k < 7 && k > 3 ? sy : k < 11 && k > 7 ? sz : 1;
    // Compared as stored (float32): a float64 product never equals its stored copy, which would re-upload every frame.
    const v = Math.fround(e[k]! * s);
    if (array[o + k] !== v) {
      array[o + k] = v;
      changed = true;
    }
  }
  return changed;
}

/** The most copies of a batch sent by themselves: past it all of it is. */
const MOST_SHIFTED = 8;

/**
 * The members that moved since the last drawn frame, listed with where they were drawn then (`last-places.ts`). They
 * are listed before their slots are written, so also one that leaves its batch for another one's keeps its last place.
 *
 * Of most batches in which something moves it is one copy, a lamp that swings among the others that hang there. It is
 * written where it lies and sent by itself: the batch is what it was, and whoever keeps a record of it (the recordings of
 * its draw, the order its copies were put in for the view, the list of all members) goes on with that. A batch that
 * changes in any other way, or in which many move, is sent whole and told of.
 */
class MovedMembers {
  readonly places = new LastPlaces();
  /** The members placed since the last frame was prepared, each once. */
  private readonly now: Member[] = [];
  private readonly listed: Member[] = [];
  /** The groups with a member whose copy is written. */
  private readonly groups: Group[] = [];
  /** The batches with a copy to be sent by itself. */
  private readonly sending: AttributeInstancedMesh[] = [];
  /** A slot as it was before its member's matrix was written. */
  private readonly before = new Float32Array(16);

  /** Before a frame is prepared: those listed for a frame drawn meanwhile stand where they are drawn, which their copies are to say. */
  begin(): void {
    if (!this.places.next()) return;
    for (const m of this.listed) {
      m.lastPlace = 0;
      if (m.group !== null) this.note(m.group, m);
    }
    this.listed.length = 0;
  }

  placed(m: Member): void {
    if (m.placed || m.group === null) return;
    m.placed = true;
    this.now.push(m);
  }

  /** All that were placed go to `see` (one that left meanwhile is in no group any more): they are none from then on. */
  take(see: (m: Member) => void): void {
    for (const m of this.now) {
      m.placed = false;
      see(m);
    }
    this.now.length = 0;
  }

  /** The copy of `m`, one of `g`'s, is to be written. */
  note(g: Group, m: Member): void {
    if (m.noted) return;
    m.noted = true;
    if (g.shifted.length === 0) this.groups.push(g);
    g.shifted.push(m);
  }

  /** Copy `m`'s draw matrix into its slot of its batch, and list it when that moves it (a skinned batch or one of sprites asks for no list); true when it did. */
  move(inst: AttributeInstancedMesh, m: Member): boolean {
    const { array } = inst;
    const o = m.slot * 16;
    for (let k = 0; k < 16; k += 1) this.before[k] = array[o + k]!;
    if (!writeDrawMatrix(array, m)) return false;
    if (m.lastPlace > 0 || inst.lastPlaces === null || !motionVectorsInstalled()) return true;
    m.lastPlace = this.places.add(this.before, 0);
    this.listed.push(m);
    return true;
  }

  /** All that moved is written into its slot: each copy that is all that is another of its batch (`written`: those of which more is) is sent by itself, the other batches join `written`. */
  settle(written: Set<Group>): void {
    for (const g of this.groups) {
      const { inst, shifted } = g;
      if (inst !== null && !written.has(g)) {
        // (Once the list outgrew its texture, whatever moves in the batch is looked for in another one than it is drawn with.)
        const alone = shifted.length <= MOST_SHIFTED && (inst.lastPlaces === null || g.places === this.places.texture) && shifted.every((m) => this.shift(inst, m));
        if (alone) this.sending.push(inst);
        else written.add(g);
      }
      for (const m of shifted) m.noted = false;
      shifted.length = 0;
    }
    this.groups.length = 0;
  }

  private shift(inst: AttributeInstancedMesh, m: Member): boolean {
    if (inst.lastPlaces !== null) inst.lastPlaces[m.slot] = m.lastPlace;
    return inst.shift(m.slot);
  }

  /** The batch of `g` (if it has one) is another: all of it is sent, with which of its copies moved, and from where. */
  sendWhole(g: Group): void {
    const { inst, members } = g;
    if (inst === null) return;
    if (inst.lastPlaces !== null) {
      for (const m of members) inst.lastPlaces[m.slot] = m.lastPlace;
      inst.mesh.userData[LAST_PLACES_KEY] = this.places;
      g.places = this.places.texture;
    }
    inst.count = members.length;
    inst.markChanged();
  }

  /** Send where those that moved were drawn last, and the copies that go by themselves. */
  upload(renderer: RegionUploadRenderer & RegionBufferRenderer): void {
    this.places.upload(renderer);
    for (const inst of this.sending) inst.sendShifted(renderer);
    this.sending.length = 0;
  }
}

/** Drawn as far as the scene is concerned: it and its parents up to what was listed are visible. */
function shown(m: Member): boolean {
  for (let o: THREE.Object3D | null = m.mesh; o !== null; o = o.parent) {
    if (!o.visible) return false;
    if (o === m.root) break;
  }
  return true;
}

/** A batch's draw, and the members drawn in its place until its program is built (first-draws.ts; a sprite drawn by itself has another program to wait for). */
function markBatch(g: Group, mesh: THREE.Object3D): void {
  mesh.userData['tlBatch'] = true;
  // (It stands at the scene's origin for good: no walk has anything to work out for it.)
  mesh.matrixWorldAutoUpdate = false;
  if (g.parts.sprite === null) mesh.userData[STAND_INS_KEY] = () => g.members.map((m) => m.mesh);
}

/** The shadow maps hear that `o`, if it is a mesh, was touched where it stands. */
function tellShadows(o: THREE.Object3D, { staticChanged, changedInPlace }: AutoBatcherOptions): void {
  if ((o as THREE.Mesh).isMesh === true) (isStaticCaster(o) ? staticChanged : changedInPlace)?.(o);
}

/** Triangles from which a geometry is split by cell: copies that are culled one by one need no cells, so what one draw can hold of a town is one. */
function splitFrom(options: AutoBatcherOptions): number {
  return options.viewCull === undefined ? (options.detailedTriangles ?? BATCH_DETAILED_TRIANGLES) : Number.POSITIVE_INFINITY;
}

/** Who asks the batches of `scene` what draws an object is told by `batcher`, until that is let go of. */
function answersFor(scene: THREE.Scene, batcher: AutoBatcher): AutoBatcher {
  const members = batchMembersOf(scene);
  const dispose = batcher.dispose.bind(batcher);
  members.drawOf = (o) => batcher.drawOf(o as THREE.Mesh);
  return Object.assign(batcher, {
    dispose: () => {
      members.drawOf = null;
      dispose();
    },
  });
}

export function createAutoBatcher(scene: THREE.Scene, options: AutoBatcherOptions = {}): AutoBatcher {
  const minGroup = Math.max(2, options.minGroup ?? BATCH_MIN_GROUP);
  const cellSize = options.cellSize ?? BATCH_CELL_SIZE_M;
  const detailedTriangles = splitFrom(options);
  const members = new Map<THREE.Mesh, Member>();
  const byRoot = new Map<THREE.Object3D, Listing>();
  const groups = new Groups();
  /** Members to group again, groups whose members changed. */
  let dirty = new Set<Member>();
  let changedGroups = new Set<Group>();
  /** Groups whose instance matrices changed this frame (uploaded once). */
  let writtenGroups = new Set<Group>();
  const moves = new MovedMembers();
  let enabled = true;
  let disposed = false;
  let marked = 0;
  /** This frame's work so far (a member leaving between frames counts in the next one), and the last frame's. */
  let regroups = 0;
  let copies = 0;
  let lastRegroups = 0;
  let lastCopies = 0;
  let regroupsTotal = 0;
  let copiesTotal = 0;
  let counts = { groups: 0, batched: 0, single: 0 };
  const now = options.now ?? (() => performance.now());
  const mergeMode = options.merging ?? 'load';
  /** Members to check against their merged cell after this frame's regroups, and moved ones waiting to rejoin. */
  let mergeCheck = new Set<Member>();
  const waiting = new Set<Member>();
  let mergedCount = 0;
  const makeMerger = (): StaticMerger | null =>
    mergeMode === 'off'
      ? null
      : createStaticMerger({
          scene,
          cellSize,
          ...(mergeMode === 'load' ? { budgetMs: Infinity } : options.mergeBudgetMs !== undefined ? { budgetMs: options.mergeBudgetMs } : {}), ...(options.mergeBudgetMs !== undefined ? { settledBudgetMs: options.mergeBudgetMs } : {}),
          now,
          partsOf: batchKeyParts,
          ...(options.viewCull !== undefined ? { viewCull: options.viewCull } : {}), ...(options.drawOwner !== undefined ? { ownerOf: options.drawOwner } : {}),
          onMerged: (mesh, on) => {
            const m = members.get(mesh);
            if (m !== undefined && (!on || m.wanting)) setMerged(m, on);
          },
        });
  let merger = makeMerger();

  /** Drawn through a batch or a merged cell: its own draw moves to the batched layer. */
  const relayer = (m: Member): void => {
    const want = m.batched || m.merged;
    if (m.mesh === m.root) options.park?.(m.mesh, want, isSideBySide(m));
    if (want === m.layered) return;
    m.layered = want;
    if (want) {
      m.mesh.userData[LAYERS_KEY] = m.mesh.layers.mask;
      m.mesh.layers.set(BATCHED_LAYER);
      return;
    }
    const saved = m.mesh.userData[LAYERS_KEY] as number | undefined;
    if (saved !== undefined) {
      m.mesh.layers.mask = saved;
      dropMark(m.mesh.userData, LAYERS_KEY);
    }
  };
  const batch = (m: Member): void => {
    if (m.batched) return;
    m.batched = true;
    relayer(m);
    mergeCheck.add(m);
  };
  const unbatch = (m: Member): void => {
    if (!m.batched) return;
    m.batched = false;
    relayer(m);
    mergeCheck.add(m);
  };
  function setMerged(m: Member, on: boolean): void {
    if (m.merged === on) return;
    m.merged = on;
    mergedCount += on ? 1 : -1;
    relayer(m);
  }
  /** A static member drawn alone and still wants its merged cell; otherwise it leaves it. */
  const checkMerge = (m: Member, t: number): void => {
    if (merger === null || !members.has(m.mesh)) return;
    const candidate = m.scope !== null && m.parts !== null && !m.batched;
    if (candidate && t - m.movedAt < MERGE_QUIET_MS) waiting.add(m);
    if (candidate && t - m.movedAt >= MERGE_QUIET_MS) {
      m.wanting = true;
      setMerged(m, merger.want(m.mesh, m.parts!, m.scope!));
      return;
    }
    if (m.wanting) {
      m.wanting = false;
      merger.unwant(m.mesh);
    }
    setMerged(m, false);
  };
  /** The group draws its members on their own again; its batch goes. */
  const release = (g: Group): void => {
    if (g.inst === null) return;
    for (const m of g.members) unbatch(m);
    g.unlisten();
    g.unlisten = () => undefined;
    options.viewCull?.remove(g.inst);
    // Its render objects and its instance buffer go too (the source geometry stays its owner's).
    g.inst.dispose();
    g.inst = null;
    g.stream?.dispose();
    g.stream = null;
  };

  /**
   * A painted batch's stream: its painted members' paint one after another,
   * each member's slot pointing at its run (0: unpainted). Made again when the
   * group or a member's paint changed (members move between slots when one
   * leaves).
   */
  const writeGroupPaint = (g: Group): void => {
    const inst = g.inst!;
    const slots = inst.paintSlots!;
    slots.fill(0);
    g.stream?.dispose();
    g.stream = null;
    dropMark(inst.mesh.userData, PAINT_STREAM_KEY);
    const vertices = g.parts.geometry.getAttribute('position').count;
    const painted = g.members.filter((m) => m.paint !== null && m.paint.length >= vertices * 4 && m.slot < inst.capacity);
    const bytes = new Uint8Array(painted.length * vertices * 4);
    painted.forEach((m, k) => {
      bytes.set(m.paint!.subarray(0, vertices * 4), k * vertices * 4);
      slots[m.slot] = k + 1;
    });
    const stream = paintStream(bytes, vertices, painted.length);
    if (stream === null) {
      slots.fill(0);
      return;
    }
    g.stream = stream;
    inst.mesh.userData[PAINT_STREAM_KEY] = stream;
  };

  /** Copy member `m`'s draw matrix into its slot; true when it changed. */
  const writeMatrix = (g: Group, m: Member): boolean => {
    copies += 1;
    return writeDrawMatrix(g.inst!.array, m);
  };

  const join = (g: Group, m: Member, scale: readonly number[] | null): void => {
    m.group = g;
    m.slot = g.members.length;
    m.scale = scale;
    g.members.push(m);
    changedGroups.add(g);
    // A batch with room takes it now; a full one is made again larger when the frame's changes are in.
    if (g.inst !== null && m.slot < g.inst.capacity) {
      writeMatrix(g, m);
      batch(m);
    }
  };
  const leave = (m: Member): void => {
    const g = m.group;
    if (g === null) return;
    const last = g.members.pop()!;
    if (last !== m) {
      // The last member takes its slot (its matrix moves along: no other slot changes).
      g.members[m.slot] = last;
      const from = last.slot;
      last.slot = m.slot;
      if (g.inst !== null && from < g.inst.capacity) {
        g.inst.array.copyWithin(m.slot * 16, from * 16, from * 16 + 16);
        copies += 1;
      }
    }
    m.group = null;
    m.slot = -1;
    unbatch(m);
    changedGroups.add(g);
  };

  const cellOf = (m: Member): void => {
    const e = m.mesh.matrixWorld.elements;
    m.cx = Math.floor(e[12]! / cellSize);
    m.cy = Math.floor(e[13]! / cellSize);
    m.cz = Math.floor(e[14]! / cellSize);
  };

  /** Put a member in the group its key names now (or none). */
  const regroup = (m: Member): void => {
    options.follower?.regrouped(m.mesh);
    const isMarked = m.mesh.userData[BATCH_KEY] !== undefined;
    if (isMarked !== m.marked) {
      m.marked = isMarked;
      marked += isMarked ? 1 : -1;
    }
    const parts = isMarked && shown(m) ? batchKeyParts(m.mesh) : null;
    m.parts = parts;
    const paint = meshPaintOf(m.mesh);
    const paintChanged = paint !== m.paint;
    m.paint = paint;
    m.scope = staticScopeOf(m.mesh);
    mergeCheck.add(m);
    if (parts === null || m.mesh.renderOrder === OCCLUDER_EARLY_RENDER_ORDER) { // an early occluder merges or draws alone: a batch draws at order 0
      leave(m);
      return;
    }
    const detailed = splitsByCell(parts, triangleCount(parts.geometry), detailedTriangles);
    if (detailed) cellOf(m);
    const e = m.mesh.matrixWorld.elements;
    const key = batchKey(parts, detailed ? [e[12]!, e[13]!, e[14]!] : null, cellSize);
    const current = m.group;
    if (current !== null && current.key === key) {
      // Painted again (or no more): the batch's stream is made again.
      if (paintChanged) changedGroups.add(current);
      if (m.scale !== parts.scale) {
        m.scale = parts.scale;
        if (current.inst !== null && m.batched && writeMatrix(current, m)) writtenGroups.add(current);
      }
      return;
    }
    leave(m);
    let g = groups.get(key);
    if (g === undefined) {
      g = { key, parts, detailed, members: [], inst: null, unlisten: () => undefined, staticCaster: false, painted: false, stream: null, sphere: parts.skinned ? new THREE.Sphere() : null, shifted: [], places: null };
      groups.set(key, g);
    }
    join(g, m, parts.scale);
  };

  /** A group whose members changed: its batch made, grown, refilled or released. */
  const settle = (g: Group): void => {
    regroups += 1;
    const n = g.members.length;
    const dynamicBefore = g.inst !== null && !g.staticCaster;
    g.staticCaster = (n > 0 || g.staticCaster) && g.members.every((m) => isStaticCaster(m.mesh));
    // (It turned static, or went and they are drawn alone. The other way round the static map still holds their
    // shadow where they are; members joining or leaving are reported where they stand.)
    const least = leastOf(g, minGroup, merger !== null);
    if (dynamicBefore && (g.staticCaster || n < least) && g.members.some((m) => isStaticCaster(m.mesh))) options.staticApart?.();
    if (n < least) {
      if (restsEmpty(g)) writtenGroups.add(g);
      else release(g);
      if (g.inst === null && n === 0) groups.delete(g.key);
      return;
    }
    // A batch draws paint once a member is painted: made again (its own program) when that changes.
    const painted = g.members.some((m) => m.paint !== null);
    const kind = kindDrawOptions(scene, g);
    if (g.inst === null || g.inst.capacity < n || painted !== g.painted) {
      release(g);
      g.painted = painted;
      const inst = createAttributeInstancedMesh(g.parts.geometry, g.parts.material, batchCapacity(n), { painted, surfaceSlots: g.parts.surfaceRead === SURFACE_READ.model, ...kind });
      const mesh = inst.mesh;
      mesh.name = `tl-batch:${g.key}`;
      mesh.castShadow = g.parts.castShadow;
      mesh.receiveShadow = g.parts.receiveShadow;
      markGroupDraw(mesh, g.parts);
      markBatch(g, mesh);
      markKindDraw(scene, g, inst, options);
      // A decal group draws in its decal order (its material's and its members' own; mesh-decals.ts).
      mesh.renderOrder = g.parts.decalOrder ?? 0;
      // Picking goes to the members (they keep their entity ids); the batch is drawn only.
      mesh.raycast = () => undefined;
      g.inst = inst;
      // A material disposed before the next frame (its last box went) takes the batch's
      // render objects with it; the batch's own geometry and instance buffer go right after.
      const material = g.parts.material;
      const onMaterialDispose = (): void => {
        if (g.inst !== inst) return;
        // The batch goes with its material. Its render objects go by the material's own event, which
        // is still being dispatched (three calls every listener, also one removed meanwhile): the
        // object and its geometry are disposed after it, so no render object is released twice.
        g.unlisten();
        g.unlisten = () => undefined;
        g.inst = null;
        const stream = g.stream;
        g.stream = null;
        options.viewCull?.remove(inst);
        takeOut(inst.mesh);
        queueMicrotask(() => {
          inst.dispose();
          stream?.dispose();
        });
        for (const m of g.members) {
          unbatch(m);
          dirty.add(m);
        }
        changedGroups.add(g);
      };
      material.addEventListener('dispose', onMaterialDispose);
      g.unlisten = () => material.removeEventListener('dispose', onMaterialDispose);
      scene.add(mesh);
      options.viewCull?.add(inst);
      for (const m of g.members) {
        writeMatrix(g, m);
        batch(m);
      }
    }
    markMembersDraw(g.inst!, g.staticCaster, g.members);
    if (g.painted) writeGroupPaint(g);
    writtenGroups.add(g);
  };

  const forget = (m: Member): void => {
    leave(m);
    if (m.wanting) merger?.unwant(m.mesh);
    m.wanting = false;
    setMerged(m, false);
    if (m.marked) marked -= 1;
    members.delete(m.mesh);
    dirty.delete(m);
    mergeCheck.delete(m);
    waiting.delete(m);
  };

  const api: AutoBatcher = {
    listed(o) {
      if (disposed || byRoot.has(o)) return;
      const listing = new Listing(moves);
      o.traverse((x) => {
        const mesh = x as THREE.Mesh;
        if (mesh.isMesh !== true || mesh.userData['tlBatch'] === true) return;
        let m = members.get(mesh);
        if (m === undefined) {
          m = { mesh, root: o, group: null, slot: -1, scale: null, cx: 0, cy: 0, cz: 0, marked: false, batched: false, scope: null, parts: null, wanting: false, merged: false, layered: false, movedAt: -Infinity, fresh: true, paint: null, lastPlace: 0, placed: false, noted: false };
          members.set(mesh, m);
        } else {
          // Listed again on its own (a node moved out from below a mesh): it belongs to the nearer listing.
          const before = byRoot.get(m.root)?.members;
          if (before !== undefined) before.splice(before.indexOf(m), 1);
          m.root = o;
        }
        listing.members.push(m);
        dirty.add(m);
      });
      byRoot.set(o, listing);
    },
    unlisted(o) {
      const listing = byRoot.get(o);
      if (listing === undefined) return;
      byRoot.delete(o);
      for (const m of listing.members) forget(m);
    },
    moved: (o) => byRoot.get(o)?.moved(),
    hears(o, into) {
      const listing = byRoot.get(o);
      if (listing !== undefined && listing.members.length > 0) into.push(listing);
    },
    dropped(o) {
      o.traverse((x) => {
        if ((x as THREE.Mesh).isMesh !== true) return;
        merger?.drop(x as THREE.Mesh);
        options.follower?.dropped(x as THREE.Mesh);
      });
    },
    touch(o) {
      if (disposed) return;
      o.traverse((x) => {
        const m = members.get(x as THREE.Mesh);
        if (m !== undefined) dirty.add(m);
        tellShadows(x, options);
      });
    },
    touchAll() {
      if (disposed) return;
      for (const m of members.values()) dirty.add(m);
      options.staticChanged?.(null);
    },
    update(camera) {
      if (disposed) return;
      // The world matrices of this frame (also when off: a host may leave the renderer's own pass out,
      // `scene.matrixWorldAutoUpdate = false`, so the scene is not walked twice per frame).
      updateSceneMatrices(scene);
      // A camera outside the scene (the view's) is updated the way the renderer does it.
      if (camera.parent === null && camera.matrixWorldAutoUpdate) camera.updateMatrixWorld();
      const finish = (): void => {
        lastRegroups = regroups;
        lastCopies = copies;
        regroupsTotal += regroups;
        copiesTotal += copies;
        regroups = 0;
        copies = 0;
      };
      if (!enabled) {
        moves.take(() => undefined);
        dirty = emptied(dirty);
        mergeCheck = emptied(mergeCheck);
        finish();
        return;
      }
      const t = now();
      moves.begin();
      // Those whose material was changed in place are grouped again.
      groups.eachChanged((m) => dirty.add(m));
      // Moved members: their matrix, or (detailed geometry leaving its cell) a new group.
      moves.take((m) => {
        const g = m.group;
        if (g === null) return;
        // A static member that moves leaves its merged cell until it stays put (its first placing is no move).
        if (m.scope !== null && !m.fresh) {
          m.movedAt = t;
          if (m.wanting || m.merged) mergeCheck.add(m);
        }
        // Its slot is written first: until then it says where the member was drawn last, also of one that leaves for another cell's batch.
        const inst = m.batched ? g.inst : null;
        const moved = inst !== null && moves.move(inst, m);
        if (g.detailed) {
          const { cx, cy, cz } = m;
          cellOf(m);
          if (m.cx !== cx || m.cy !== cy || m.cz !== cz) {
            dirty.add(m);
            return;
          }
        }
        if (inst !== null) copies += 1;
        if (moved) moves.note(g, m);
      });
      for (const m of dirty) regroup(m);
      dirty = emptied(dirty);
      for (const g of changedGroups) settle(g);
      if (changedGroups.size > 0) {
        endOwnBatches(groups, (mesh) => members.has(mesh), release);
        counts = countGroups(groups.values());
      }
      changedGroups = emptied(changedGroups);
      if (merger !== null) {
        for (const m of waiting) {
          if (t - m.movedAt < MERGE_QUIET_MS) continue;
          waiting.delete(m);
          mergeCheck.add(m);
        }
        for (const m of mergeCheck) {
          checkMerge(m, t);
          m.fresh = false;
        }
        merger.update();
      }
      mergeCheck = emptied(mergeCheck);
      moves.settle(writtenGroups);
      for (const g of writtenGroups) moves.sendWhole(g);
      writtenGroups = emptied(writtenGroups);
      finish();
    },
    upload: (renderer) => moves.upload(renderer),
    drawn: () => moves.places.drawn(),
    diagnostics: () => ({
      ...counts,
      single: Math.max(0, marked - counts.batched - mergedCount),
      regroups: lastRegroups,
      matrixCopies: lastCopies,
      regroupsTotal,
      matrixCopiesTotal: copiesTotal,
      ...(merger !== null ? { merging: merger.diagnostics() } : {}),
    }),
    drawOf(mesh) {
      const m = members.get(mesh);
      if (m === undefined) return null;
      if (m.batched) return m.group?.inst?.mesh ?? null;
      return m.merged ? (merger?.drawOf(mesh) ?? null) : null;
    },
    pending: () => enabled && !disposed && (waiting.size > 0 || merger?.pending() === true),
    setEnabled(on) {
      if (on === enabled || disposed) return;
      enabled = on;
      if (!on) {
        for (const g of groups.values()) {
          release(g);
          for (const m of g.members) {
            m.group = null;
            m.slot = -1;
          }
        }
        groups.clear();
        changedGroups.clear();
        writtenGroups.clear();
        for (const m of members.values()) {
          m.wanting = false;
          setMerged(m, false);
        }
        merger?.dispose();
        merger = null;
        waiting.clear();
        // The static batches are gone: their members cast on their own again.
        options.staticChanged?.(null);
        mergeCheck.clear();
        counts = { groups: 0, batched: 0, single: 0 };
      } else {
        merger = makeMerger();
        api.touchAll();
      }
    },
    dispose() {
      if (disposed) return;
      api.setEnabled(false);
      options.follower?.dispose();
      members.clear();
      byRoot.clear();
      dirty.clear();
      moves.places.dispose();
      disposed = true;
    },
  };
  return answersFor(scene, api);
}

/** The page flag that turns automatic instancing off (`?batching=off`: a diagnostic comparison; drawn the same, one draw per object). */
export const BATCHING_URL_PARAM = 'batching';


/** The page flag that draws characters' skinned meshes alone (`?skinBatching=off`: a diagnostic comparison; other batches stay). */
export const SKIN_BATCHING_URL_PARAM = 'skinBatching';

/** The page flag that turns static batching off (`?merging=off`: a diagnostic comparison; instancing stays on). */
export const MERGING_URL_PARAM = 'merging';

