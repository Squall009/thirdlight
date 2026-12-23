/**
 * Parts worn by characters: the realization side of model-parts.ts.
 *
 * An object with a `parts` component wears, in each slot, a part asset made
 * for its model (the rig). Its rig instance draws from one skeleton; each worn
 * part is skinned meshes on that skeleton, in the character's one LOD with the
 * rig's own (character-lod.ts), under the rig instance's root (so it comes and
 * goes with the rig, and the animator, which plays the rig instance, is never
 * touched by a swap).
 *
 * - A part is held (loaded on first use, freed with its last wearer) under a
 *   holder of the object's own, and prepared once per (part file, rig file):
 *   every character wearing it shares its geometry and material.
 * - While a new part loads the old one stays drawn; it is replaced in one go
 *   when the new one is ready. A slot cleared is emptied at once.
 * - Materials: the realization's shared copies of the part file's, then the
 *   part asset's default mapping under the object's own, applied after the
 *   rig's (whose apply walks the whole instance).
 * - One bounding sphere per character (the rig's bind bounds joined with its
 *   parts', with {@link CHARACTER_SPHERE_MARGIN}) on every skinned mesh of it,
 *   so the character is culled whole, never a part alone.
 * - A part that cannot be worn (bones the rig lacks, binds that do not fit,
 *   made for another rig) draws nothing and is listed in `failures()`.
 * - Given a palette pool, every character is on it from its rig's arrival to
 *   its going, and its skinned meshes may be drawn instanced with other
 *   characters' (batching.ts): the pool's one skeleton update a frame, for
 *   the characters drawn through a batch, is theirs (three updates only the
 *   skeletons of the skinned meshes it draws itself).
 */
import type { ModelLodSettings, PartSlot } from '@thirdlight/project-model';
import * as THREE from 'three';

import { batchRefusal } from './batching';
import { buildCharacterLod, characterDrawn, copySkinned, drawsOf, takeRigMeshes, type CharacterLodMember, type RigLodMesh } from './character-lod';
import { preparePart, rigSkeletonOf, shareRigSkeleton, wearPartMesh, type PartPrepareResult, type PreparedPart, type RigSkeleton } from './model-parts';
import { noteGroupBind, SKIN_POOL_KEY, type SkinPalettes } from './skin-palettes';
import type { ModelInstance, PreparedVisualResource } from './visual';

/**
 * How much the character's bind-pose sphere grows (a fraction of its
 * radius): ordinary clips (a swing of the arms, a step) stay inside it.
 */
export const CHARACTER_SPHERE_MARGIN = 0.25;

/** `mesh.userData[CHARACTER_PART_KEY]`: the slot whose part this skinned mesh draws. */
export const CHARACTER_PART_KEY = '__tlPart';

/** What the realization gives the parts. */
export interface CharacterPartsContext {
  /** Hold an asset for `holder` (loading it); `assetReady` is called once it is ready. */
  hold(assetId: string, holder: string, wanted: () => boolean): void;
  /** Let go of a holder. */
  release(holder: string): void;
  /** The object's own holder name (a part's holder starts with it). */
  holderOf(entityId: string): string;
  readyResource(assetId: string): PreparedVisualResource | undefined;
  /** The rig a part asset is made for (its row's `partFor`; undefined: not a part, or no row). */
  partForOf(assetId: string): string | undefined;
  cloneMaterial(m: THREE.Material): THREE.Material;
  releaseMaterial(m: THREE.Material): void;
  /** The part asset's mapping under the object's own; returns the undo (null: nothing mapped). */
  applyMaterials(entityId: string, assetId: string, root: THREE.Object3D): (() => void) | null;
  /** New drawables of the object (render flags, run-time values, lightmaps go on here). */
  attached(entityId: string, root: THREE.Object3D): void;
  /** The object's LOD settings (its own over its model's; absent: the defaults). */
  lodOf(entityId: string): ModelLodSettings | undefined;
  /** The object's attached rig instance (null: none yet). */
  instanceOf(entityId: string): { readonly assetId: string; readonly instance: ModelInstance } | null;
  /** The palette pool characters may be drawn instanced from (absent: every skinned mesh draws alone). */
  readonly palettes?: SkinPalettes | null;
  /** Have `run` done between frames, once there is room; false when no frames are drawn (absent: likewise): done now. */
  between?(run: () => void): boolean;
  /** The batch a mesh is drawn through now (null: alone; absent: no batching). */
  drawOf?(mesh: THREE.Mesh): THREE.Object3D | null;
}

/** The parts' counters (diagnostics and the ownership checks). */
export interface CharacterPartsCounters {
  /** Objects with a rig attached that wear parts (or may). */
  readonly characters: number;
  /** Parts worn now, and their skinned meshes. */
  readonly worn: number;
  readonly meshes: number;
  /** Material copies the worn parts hold. */
  readonly materials: number;
  /** Slots whose part is still loading. */
  readonly loading: number;
  /** Part holders held now. */
  readonly holders: number;
  readonly failed: number;
  /**
   * What the characters draw at the level each is at now (before the view's
   * frustum culling): worn part meshes by level, characters past their cull
   * size, skeletons updated a frame (one a character on the shared
   * palette), and skinned draws a pass (body and parts).
   */
  readonly drawnByLevel: readonly number[];
  readonly culled: number;
  readonly skeletonUpdates: number;
  readonly draws: number;
  /**
   * Of `draws`: the batches the drawn meshes go through (skinned from the palette pool, one draw a batch), and the
   * draws of meshes drawn alone, by why (`batchRefusal`'s reason; `no partner`: too few to batch).
   */
  readonly instanced: number;
  readonly alone: number;
  readonly aloneBy: Readonly<Record<string, number>>;
  /** Characters on the palette pool. */
  readonly palettes: number;
}

export interface CharacterParts {
  /** An object's slots (null: it wears none, and is forgotten). */
  setSlots(entityId: string, slots: Readonly<Record<string, PartSlot>> | null): void;
  /** The object's rig instance is attached: its parts are worn on it. */
  rigAttached(entityId: string, rigAssetId: string, instance: ModelInstance): void;
  /** The rig instance is about to go: its worn parts go first. */
  rigDetached(entityId: string): void;
  /** An asset is ready: the objects waiting for it as a part wear it. */
  assetReady(assetId: string): void;
  /** The object's materials were applied again (a swap): its parts' go on again over them. */
  reapplyMaterials(entityId: string): void;
  /** The object left: its parts and holders go. */
  remove(entityId: string): void;
  /** The parts that could not be worn, by part asset id. */
  failures(): ReadonlyMap<string, { readonly code: string; readonly message: string }>;
  counters(): CharacterPartsCounters;
  /** The meshes the part worn in a slot draws now, over every level (empty: nothing worn there). */
  wornIn(entityId: string, slot: string): readonly THREE.SkinnedMesh[];
  /**
   * The palette pool's frame, after the animators and the world matrices and after the batches were grouped: the
   * characters drawn through a batch now have their palettes written (one skeleton update each).
   */
  paletteFrame(): void;
  dispose(): void;
}

interface Worn {
  readonly assetId: string;
  readonly part: PreparedPart;
  /** The material copies it draws with, by the part file's material. */
  readonly clones: Map<THREE.Material, THREE.Material>;
  /** Its meshes in the character's LOD now (every level), and their material applies' undos. */
  meshes: THREE.SkinnedMesh[];
  undos: (() => void)[];
  readonly castShadow: boolean;
}

interface Character {
  readonly entityId: string;
  readonly rigAssetId: string;
  readonly instance: ModelInstance;
  readonly rig: RigSkeleton;
  /** The rig's own bind bounds (empty for a skeleton file). */
  readonly rigBounds: THREE.Box3;
  readonly worn: Map<string, Worn>;
  /** The rig's skinned meshes (out of its file's LOD groups) and the character's one LOD. */
  readonly rigMeshes: readonly RigLodMesh[];
  lod: THREE.LOD | null;
}

/** The prepared parts by part file, then rig file (`assetId@version`). */
const preparedCache = new WeakMap<PreparedVisualResource, Map<string, PartPrepareResult>>();

/** `o`'s matrix relative to `ancestor` (its local matrices up to it). */
export function relativeTo(o: THREE.Object3D, ancestor: THREE.Object3D): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  for (let n: THREE.Object3D | null = o; n !== null && n !== ancestor; n = n.parent) {
    if (n.matrixAutoUpdate) n.updateMatrix();
    m.premultiply(n.matrix);
  }
  return m;
}

function skinnedUnder(root: THREE.Object3D): THREE.SkinnedMesh[] {
  const out: THREE.SkinnedMesh[] = [];
  root.traverse((o) => void ((o as THREE.SkinnedMesh).isSkinnedMesh === true && out.push(o as THREE.SkinnedMesh)));
  return out;
}

/** The bind-pose bounds of a rig instance's skinned meshes in its root's frame. */
function rigBindBounds(instance: ModelInstance): THREE.Box3 {
  const box = new THREE.Box3();
  for (const mesh of skinnedUnder(instance.glbRoot)) {
    if (mesh.geometry.boundingBox === null) mesh.geometry.computeBoundingBox();
    const b = mesh.geometry.boundingBox;
    // The bind matrix is the mesh's place in the file's root frame when it was bound.
    if (b !== null) box.union(b.clone().applyMatrix4(mesh.bindMatrix));
  }
  return box;
}

export function createCharacterParts(ctx: CharacterPartsContext): CharacterParts {
  const slotsOf = new Map<string, Map<string, PartSlot>>();
  const characters = new Map<string, Character>();
  /** Part holders held per object, by part asset id. */
  const held = new Map<string, Map<string, string>>();
  const failed = new Map<string, { code: string; message: string }>();
  let disposed = false;

  const holderFor = (entityId: string, assetId: string): string => `${ctx.holderOf(entityId)}/part:${assetId}`;

  /** Hold what the object wants or still wears; let go of the rest. */
  function updateHolds(entityId: string): void {
    const want = new Set<string>();
    for (const s of slotsOf.get(entityId)?.values() ?? []) if (s.asset !== null) want.add(s.asset);
    for (const w of characters.get(entityId)?.worn.values() ?? []) want.add(w.assetId);
    let mine = held.get(entityId);
    for (const [assetId, holder] of [...(mine ?? [])]) {
      if (want.has(assetId)) continue;
      mine!.delete(assetId);
      ctx.release(holder);
    }
    for (const assetId of want) {
      if (mine?.has(assetId) === true) continue;
      if (mine === undefined) held.set(entityId, (mine = new Map()));
      const holder = holderFor(entityId, assetId);
      mine.set(assetId, holder);
      ctx.hold(assetId, holder, () => held.get(entityId)?.get(assetId) === holder);
    }
    if (mine?.size === 0) held.delete(entityId);
  }

  function prepared(c: Character, resource: PreparedVisualResource): PartPrepareResult {
    let byRig = preparedCache.get(resource);
    if (byRig === undefined) preparedCache.set(resource, (byRig = new Map()));
    const key = `${c.instance.descriptor.assetId}@${c.instance.descriptor.version}`;
    let r = byRig.get(key);
    if (r === undefined) byRig.set(key, (r = preparePart(resource.fileRoot(), c.rig.palette)));
    return r;
  }

  function takeOff(c: Character, slot: string): void {
    const w = c.worn.get(slot);
    if (w === undefined) return;
    c.worn.delete(slot);
    for (const undo of w.undos) undo();
    for (const m of w.clones.values()) ctx.releaseMaterial(m);
    w.clones.clear();
  }

  function materialOf(w: Worn, m: THREE.Material): THREE.Material {
    let c = w.clones.get(m);
    if (c === undefined) w.clones.set(m, (c = ctx.cloneMaterial(m)));
    return c;
  }

  /** The character's one LOD over its rig and worn parts, made again (a part came, went or changed). */
  function layout(c: Character): void {
    for (const w of c.worn.values()) {
      for (const undo of w.undos) undo();
      w.undos = [];
      w.meshes = [];
    }
    c.lod?.removeFromParent();
    const members: CharacterLodMember[] = c.rigMeshes.map((r) => {
      let first = true;
      return { level: r.level, levels: r.levels, make: () => (first ? ((first = false), r.mesh) : copySkinned(r.mesh)) };
    });
    for (const [slot, w] of c.worn) {
      for (const p of w.part.meshes) {
        members.push({ level: p.level, levels: p.levels, make: () => {
          const mesh = wearPartMesh(p, c.rig, Array.isArray(p.material) ? p.material.map((m) => materialOf(w, m)) : materialOf(w, p.material));
          mesh.userData[CHARACTER_PART_KEY] = slot;
          w.meshes.push(mesh);
          return mesh;
        } });
      }
    }
    const box = c.rigBounds.clone();
    for (const w of c.worn.values()) box.union(w.part.bounds);
    const sphere = box.isEmpty() ? new THREE.Sphere() : box.getBoundingSphere(new THREE.Sphere());
    c.lod = buildCharacterLod(members, sphere.radius, ctx.lodOf(c.entityId));
    c.instance.root.add(c.lod);
    for (const w of c.worn.values()) for (const m of w.meshes) {
      const undo = ctx.applyMaterials(c.entityId, w.assetId, m);
      if (undo !== null) w.undos.push(undo);
    }
    // On the pool: its skinned meshes may be batched with other characters' (each noting its geometry's bind).
    const pool = ctx.palettes ?? null;
    if (pool !== null) {
      for (const mesh of skinnedUnder(c.lod)) {
        mesh.userData[SKIN_POOL_KEY] = pool;
        noteGroupBind(mesh);
      }
    }
    ctx.attached(c.entityId, c.lod);
    for (const w of c.worn.values()) if (!w.castShadow) for (const m of w.meshes) m.castShadow = false;
    // One sphere, a margin over the bind bounds, on every skinned mesh of it (in each mesh's frame).
    sphere.radius *= 1 + CHARACTER_SPHERE_MARGIN;
    if (!box.isEmpty()) for (const mesh of skinnedUnder(c.instance.root)) mesh.boundingSphere = sphere.clone().applyMatrix4(relativeTo(mesh, c.instance.root).invert());
  }

  /** Wear what the object's slots name and is ready; take off what they no longer name. */
  function sync(entityId: string): void {
    const c = characters.get(entityId);
    const slots = slotsOf.get(entityId);
    if (c !== undefined) {
      let changed = false;
      for (const slot of [...c.worn.keys()]) {
        if ((slots?.get(slot)?.asset ?? null) !== null) continue;
        takeOff(c, slot);
        changed = true;
      }
      for (const [slot, s] of slots ?? []) {
        if (s.asset === null) continue;
        const worn = c.worn.get(slot);
        const castShadow = s.castShadow !== false;
        if (worn?.assetId === s.asset && worn.castShadow === castShadow) continue;
        const resource = ctx.readyResource(s.asset);
        if (resource === undefined) continue;
        const part = wearable(c, s.asset, resource);
        takeOff(c, slot);
        if (part !== null) c.worn.set(slot, { assetId: s.asset, part, clones: new Map(), meshes: [], undos: [], castShadow });
        changed = true;
      }
      if (changed) layout(c);
    }
    updateHolds(entityId);
  }

  /** The part prepared for the character's rig, or null (listed in the failures). */
  function wearable(c: Character, assetId: string, resource: PreparedVisualResource): PreparedPart | null {
    const rig = ctx.partForOf(assetId);
    if (rig !== c.rigAssetId) {
      failed.set(assetId, { code: 'part_not_for_rig', message: rig === undefined ? `${assetId} is not a part ("Part for" names no model)` : `${assetId} is a part of ${rig}, not of ${c.rigAssetId}` });
      return null;
    }
    const r = prepared(c, resource);
    if (r.ok) return r.part;
    failed.set(assetId, { code: r.code, message: `part ${assetId} on ${c.rigAssetId}: ${r.message}` });
    return null;
  }

  function rigAttached(entityId: string, rigAssetId: string, instance: ModelInstance): void {
    if (disposed || !slotsOf.has(entityId) || characters.has(entityId)) return;
    const rig = rigSkeletonOf(instance.glbRoot) ?? shareRigSkeleton(instance.glbRoot);
    if (rig === null) return;
    const rigBounds = rigBindBounds(instance);
    const c: Character = { entityId, rigAssetId, instance, rig, rigBounds, worn: new Map(), rigMeshes: takeRigMeshes(instance.glbRoot), lod: null };
    characters.set(entityId, c);
    ctx.palettes?.attach(rig.skeleton);
    // Laid out once with the parts already here; by itself when none is.
    sync(entityId);
    if (c.lod === null) layout(c);
  }

  /** Objects whose parts are put on when their turn comes. */
  const dressing = new Set<string>();

  /**
   * Put on what arrived between frames: a part changes the whole character (its levels, materials and bounds), so the
   * parts that arrive together go on together, a character a step.
   */
  function dress(entityId: string): void {
    if (dressing.has(entityId)) return;
    const later = ctx.between?.(() => {
      if (dressing.delete(entityId) && !disposed) sync(entityId);
    });
    if (later === true) dressing.add(entityId);
    else sync(entityId);
  }

  function rigDetached(entityId: string): void {
    const c = characters.get(entityId);
    if (c === undefined) return;
    for (const slot of [...c.worn.keys()]) takeOff(c, slot);
    c.lod?.removeFromParent();
    characters.delete(entityId);
    ctx.palettes?.detach(c.rig.skeleton);
    updateHolds(entityId);
  }

  /** Skeletons of characters a batch draws now (scratch of `paletteFrame`). */
  const batchedSkeletons = new Set<THREE.Skeleton>();

  return {
    setSlots(entityId, slots) {
      if (disposed) return;
      if (slots === null) slotsOf.delete(entityId);
      else slotsOf.set(entityId, new Map(Object.entries(slots).map(([k, v]) => [k, { asset: v.asset, ...(v.castShadow === false ? { castShadow: false as const } : {}) }])));
      // Worn from now on by a rig attached before it had slots.
      const now = characters.has(entityId) || slots === null ? null : ctx.instanceOf(entityId);
      if (now !== null) rigAttached(entityId, now.assetId, now.instance);
      sync(entityId);
    },
    rigAttached,
    rigDetached,
    assetReady(assetId) {
      if (disposed) return;
      for (const [entityId, slots] of slotsOf) {
        for (const s of slots.values()) {
          if (s.asset !== assetId) continue;
          dress(entityId);
          break;
        }
      }
    },
    reapplyMaterials(entityId) {
      const c = characters.get(entityId);
      if (c === undefined) return;
      for (const w of c.worn.values()) w.undos = w.meshes.flatMap((m) => ctx.applyMaterials(entityId, w.assetId, m) ?? []);
    },
    remove(entityId) {
      dressing.delete(entityId);
      rigDetached(entityId);
      slotsOf.delete(entityId);
      updateHolds(entityId);
    },
    failures: () => failed,
    counters() {
      let worn = 0;
      let meshes = 0;
      let materials = 0;
      let loading = 0;
      for (const c of characters.values()) {
        for (const w of c.worn.values()) {
          worn += 1;
          meshes += w.meshes.length;
          materials += w.clones.size;
        }
        for (const [slot, s] of slotsOf.get(c.entityId) ?? []) if (s.asset !== null && c.worn.get(slot)?.assetId !== s.asset && !failed.has(s.asset)) loading += 1;
      }
      let holders = 0;
      for (const m of held.values()) holders += m.size;
      const drawnByLevel: number[] = [];
      let culled = 0;
      const skeletons = new Set<THREE.Skeleton>();
      const batches = new Set<THREE.Object3D>();
      let alone = 0;
      const aloneBy: Record<string, number> = {};
      const each = (m: THREE.SkinnedMesh): void => {
        const batch = ctx.drawOf?.(m) ?? null;
        if (batch !== null) {
          batches.add(batch);
          return;
        }
        const n = drawsOf(m);
        const why = batchRefusal(m) ?? 'no partner';
        alone += n;
        aloneBy[why] = (aloneBy[why] ?? 0) + n;
      };
      for (const c of characters.values()) {
        if (c.lod === null) continue;
        const d = characterDrawn(c.lod, CHARACTER_PART_KEY, each);
        if (d.level < 0) {
          culled += 1;
          continue;
        }
        while (drawnByLevel.length <= d.level) drawnByLevel.push(0);
        drawnByLevel[d.level]! += d.parts;
        for (const k of d.skeletons) skeletons.add(k);
      }
      const draws = batches.size + alone;
      return { characters: characters.size, worn, meshes, materials, loading, holders, failed: failed.size, drawnByLevel, culled, skeletonUpdates: skeletons.size, draws, instanced: batches.size, alone, aloneBy, palettes: ctx.palettes?.counts().characters ?? 0 };
    },
    paletteFrame() {
      const pool = ctx.palettes ?? null;
      if (pool === null || disposed) return;
      batchedSkeletons.clear();
      for (const c of characters.values()) {
        if (c.lod === null) continue;
        characterDrawn(c.lod, CHARACTER_PART_KEY, (m) => {
          if ((ctx.drawOf?.(m) ?? null) !== null) batchedSkeletons.add(m.skeleton);
        });
      }
      pool.write((s) => batchedSkeletons.has(s));
    },
    wornIn: (entityId, slot) => characters.get(entityId)?.worn.get(slot)?.meshes ?? [],
    dispose() {
      if (disposed) return;
      for (const id of [...characters.keys()]) rigDetached(id);
      for (const id of [...held.keys()]) {
        for (const holder of held.get(id)!.values()) ctx.release(holder);
      }
      held.clear();
      slotsOf.clear();
      disposed = true;
    },
  };
}
