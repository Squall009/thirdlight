/**
 * Parts worn by characters: the realization side of model-parts.ts.
 *
 * An object with a `parts` component wears, in each slot, a part asset made
 * for its model (the rig). Its rig instance draws from one skeleton; each worn
 * part is a group of skinned meshes on that skeleton, under the rig instance's
 * root (so it comes and goes with the rig, and the animator, which plays the
 * rig instance, is never touched by a swap).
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
 */
import type { PartSlot } from '@thirdlight/project-model';
import * as THREE from 'three';

import { preparePart, rigSkeletonOf, shareRigSkeleton, wearPart, type PartPrepareResult, type PreparedPart, type RigSkeleton } from './model-parts';
import type { ModelInstance, PreparedVisualResource } from './visual';

/**
 * How much the character's bind-pose sphere grows (a fraction of its
 * radius): ordinary clips (a swing of the arms, a step) stay inside it.
 */
export const CHARACTER_SPHERE_MARGIN = 0.25;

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
  /** The object's attached rig instance (null: none yet). */
  instanceOf(entityId: string): { readonly assetId: string; readonly instance: ModelInstance } | null;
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
  /** The worn part's group in a slot (null: nothing worn there now). */
  wornIn(entityId: string, slot: string): THREE.Object3D | null;
  dispose(): void;
}

interface Worn {
  readonly assetId: string;
  readonly group: THREE.Group;
  readonly clones: THREE.Material[];
  undo: (() => void) | null;
  readonly bounds: THREE.Box3;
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
  readonly group: THREE.Group;
}

/** The prepared parts by part file, then rig file (`assetId@version`). */
const preparedCache = new WeakMap<PreparedVisualResource, Map<string, PartPrepareResult>>();

/** `o`'s matrix relative to `ancestor` (its local matrices up to it). */
function relativeTo(o: THREE.Object3D, ancestor: THREE.Object3D): THREE.Matrix4 {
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
    if (b !== null) box.union(b.clone().applyMatrix4(relativeTo(mesh.parent ?? mesh, instance.root).multiply(mesh.bindMatrix)));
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
    w.undo?.();
    c.group.remove(w.group);
    for (const m of w.clones) ctx.releaseMaterial(m);
    w.clones.length = 0;
  }

  function putOn(c: Character, slot: string, assetId: string, part: PreparedPart, castShadow: boolean): void {
    const group = wearPart(part, c.rig, `part:${slot}`);
    const clones: THREE.Material[] = [];
    for (const mesh of group.children as THREE.SkinnedMesh[]) {
      const own = mesh.material;
      mesh.material = Array.isArray(own) ? own.map((m) => clone(m, clones)) : clone(own, clones);
    }
    takeOff(c, slot);
    c.group.add(group);
    const w: Worn = { assetId, group, clones, undo: ctx.applyMaterials(c.entityId, assetId, group), bounds: part.bounds, castShadow };
    c.worn.set(slot, w);
    ctx.attached(c.entityId, group);
    if (!castShadow) for (const mesh of group.children) mesh.castShadow = false;
  }

  function clone(m: THREE.Material, into: THREE.Material[]): THREE.Material {
    const c = ctx.cloneMaterial(m);
    into.push(c);
    return c;
  }

  /** Give every skinned mesh of the character its one sphere (in each mesh's frame). */
  function placeSphere(c: Character): void {
    const box = c.rigBounds.clone();
    for (const w of c.worn.values()) box.union(w.bounds);
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    sphere.radius *= 1 + CHARACTER_SPHERE_MARGIN;
    for (const mesh of skinnedUnder(c.instance.root)) {
      mesh.boundingSphere = sphere.clone().applyMatrix4(relativeTo(mesh, c.instance.root).invert());
    }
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
        if (part !== null) putOn(c, slot, s.asset, part, castShadow);
        else takeOff(c, slot);
        changed = true;
      }
      if (changed) placeSphere(c);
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
    const group = new THREE.Group();
    group.name = 'parts';
    instance.root.add(group);
    characters.set(entityId, { entityId, rigAssetId, instance, rig, rigBounds: rigBindBounds(instance), worn: new Map(), group });
    sync(entityId);
  }

  function rigDetached(entityId: string): void {
    const c = characters.get(entityId);
    if (c === undefined) return;
    for (const slot of [...c.worn.keys()]) takeOff(c, slot);
    c.group.removeFromParent();
    characters.delete(entityId);
    updateHolds(entityId);
  }

  return {
    setSlots(entityId, slots) {
      if (disposed) return;
      if (slots === null) {
        slotsOf.delete(entityId);
        rigDetached(entityId);
        return;
      }
      slotsOf.set(entityId, new Map(Object.entries(slots).map(([k, v]) => [k, { asset: v.asset, ...(v.castShadow === false ? { castShadow: false as const } : {}) }])));
      // Worn from now on by a rig attached before it had slots.
      const now = characters.has(entityId) ? null : ctx.instanceOf(entityId);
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
          sync(entityId);
          break;
        }
      }
    },
    reapplyMaterials(entityId) {
      const c = characters.get(entityId);
      if (c === undefined) return;
      for (const w of c.worn.values()) w.undo = ctx.applyMaterials(entityId, w.assetId, w.group);
    },
    remove(entityId) {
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
          meshes += w.group.children.length;
          materials += w.clones.length;
        }
        for (const [slot, s] of slotsOf.get(c.entityId) ?? []) if (s.asset !== null && c.worn.get(slot)?.assetId !== s.asset && !failed.has(s.asset)) loading += 1;
      }
      let holders = 0;
      for (const m of held.values()) holders += m.size;
      return { characters: characters.size, worn, meshes, materials, loading, holders, failed: failed.size };
    },
    wornIn: (entityId, slot) => characters.get(entityId)?.worn.get(slot)?.group ?? null,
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
