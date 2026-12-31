/**
 * What each projected decal marks, for diagnostics: the receivers its box
 * reaches (voxel chunks, instance sets, other meshes) and, for a decal that
 * marks nothing, why. A decal counted as drawn is in the table and the index;
 * whether it leaves a mark depends on what stands in its box, what decal
 * layers that is in, and whether its images are on the bound pages, none of
 * which the drawn count says.
 *
 * The receivers are the scene's visible meshes whose material takes decals,
 * tested by the same world bounds and layer rule a draw is
 * (`ProjectedDecals.hits`). Read on demand (a diagnostics call), never per
 * frame: one walk of the scene and a box test per decal and receiver.
 */
import * as THREE from 'three/webgpu';

import { INSTANCE_SET_KEY } from './instancing';
import type { DecalRow } from './decal-index';
import { boundsOf, DRAWS_SURFACES_KEY, meets, objectDecalLayers, receivesDecals, worldBoundsOf, type DecalHitBox } from './projected-decals';
import { VOXEL_CHUNK_KEY } from './voxel-chunk-view';
import { VOXEL_KIT_PIECE_KEY } from './voxel-piece-draw';

/** The kinds of receivers a decal is counted against. */
export type DecalReceiverKind = 'voxel' | 'instances' | 'meshes';

/**
 * Why a decal marks nothing:
 * - `no_receiver_in_box`: no surface that takes decals stands in its box;
 * - `receiver_not_in_layers`: some do, none in a decal layer it marks;
 * - `page_layer_empty`: its row reads no image and sets no value (every channel off), or an image layer the bound
 *   page array does not have;
 * - `image_not_arrived`: its albedo image is still on its way (not counted as drawn yet);
 * - `too_far`: every eye is further away than it fades out at (not counted as drawn);
 * - `unplaced`: its images are on another page array than the one bound (not counted as drawn);
 * - `counted_not_drawn`: it reaches receivers, but no draw of the last frame that drew the scene wore the decal variant over any of them
 *   (they were out of view, or their draws took another path: another scene, an override material).
 */
export type DecalNoMarkReason = 'no_receiver_in_box' | 'receiver_not_in_layers' | 'page_layer_empty' | 'image_not_arrived' | 'too_far' | 'unplaced' | 'counted_not_drawn';

/** One decal's reach (diagnostics `renderer.projectedDecals.reach`). */
export interface DecalReach {
  /** The decal entity's id, or `#<handle>` for a spawned one. */
  readonly id: string;
  /** A spawned decal's handle and the object it sticks to (null: an entity decal / world space). */
  readonly handle: number | null;
  readonly on: string | null;
  /** Receivers its box reaches in its layers, by kind. */
  readonly receivers: Readonly<Record<DecalReceiverKind, number>>;
  /** Draws of the last frame (every pass) that wore the decal variant over an object its box reaches in its layers: what proves a mark. */
  readonly receiverDraws: number;
  /** Why it marks nothing (null: it reaches a receiver and has something to mark with). */
  readonly reason: DecalNoMarkReason | null;
}

/** The decals listed one by one in diagnostics (those marking nothing first); the counts take them all. */
export const DECAL_REACH_LIST_MAX = 64;

/** A receiver as the reach test reads it: its kind, decal layers and world bounds (null: no bounds, it meets every box). */
export interface DecalReceiver {
  readonly kind: DecalReceiverKind;
  readonly layers: number;
  readonly lo: number[];
  readonly hi: number[];
}

const EVERYWHERE = { lo: [-Infinity, -Infinity, -Infinity], hi: [Infinity, Infinity, Infinity] };

/** The kind of a receiving draw. */
export function decalReceiverKind(o: THREE.Object3D): DecalReceiverKind {
  const u = o.userData;
  if (u[VOXEL_CHUNK_KEY] !== undefined || u[VOXEL_KIT_PIECE_KEY] === true) return 'voxel';
  if (u[INSTANCE_SET_KEY] === true || (o as THREE.InstancedMesh).isInstancedMesh === true) return 'instances';
  return 'meshes';
}

/** An object as a receiver: its kind, decal layers and world bounds (its world matrix as it is now). */
function receiverOf(o: THREE.Object3D): DecalReceiver {
  const sphere = boundsOf(o);
  const lo = [...EVERYWHERE.lo];
  const hi = [...EVERYWHERE.hi];
  if (sphere !== null && sphere.radius >= 0 && Number.isFinite(sphere.radius)) worldBoundsOf(o, sphere, lo, hi);
  return { kind: decalReceiverKind(o), layers: objectDecalLayers(o), lo, hi };
}

/** The visible meshes under `root` whose material takes projected decals, with their world bounds. */
export function decalReceivers(root: THREE.Object3D): DecalReceiver[] {
  const out: DecalReceiver[] = [];
  root.updateMatrixWorld();
  root.traverseVisible((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh !== true || mesh.userData[DRAWS_SURFACES_KEY] === true) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (!mats.some((m) => m !== undefined && receivesDecals(m))) return;
    out.push(receiverOf(o));
  });
  return out;
}

/** The draws among `drawn` (an object's decal-variant draws of a frame) whose object a decal box reaches. */
export function receiverDrawsOf(box: DecalHitBox, drawn: readonly { readonly receiver: DecalReceiver; readonly draws: number }[]): number {
  let n = 0;
  for (const d of drawn) if (meets(box, d.receiver)) n += d.draws;
  return n;
}

/** What a decal box reaches among `receivers`: counts by kind, and whether any it misses only by layers. */
export function reachOf(box: DecalHitBox, receivers: readonly DecalReceiver[]): { receivers: Record<DecalReceiverKind, number>; outOfLayers: number } {
  const counts: Record<DecalReceiverKind, number> = { voxel: 0, instances: 0, meshes: 0 };
  let outOfLayers = 0;
  for (const r of receivers) {
    if (meets(box, r)) counts[r.kind] += 1;
    else if (meets({ ...box, layerMask: -1 }, { ...r, layers: -1 })) outOfLayers += 1;
  }
  return { receivers: counts, outOfLayers };
}

/** Whether a drawn decal's row has nothing to mark with: every channel off, or an image layer past the bound pages. */
export function pageLayerEmpty(opacity: readonly number[], layers: readonly number[], pageLayers: number): boolean {
  if (opacity.every((v) => !(v > 0))) return true;
  return layers.some((l) => l >= pageLayers);
}

/** A decal as the host holds it, for its reach: where it came from, and its box and row while drawn. */
export interface DecalReachInput {
  readonly id: string;
  readonly handle: number | null;
  readonly on: string | null;
  /** Its albedo image is here and its material was placed by the last build (false: on its way). */
  readonly arrived: boolean;
  /** An eye is near enough to see anything of it. */
  readonly near: boolean;
  /** Its box and table row (undefined / null: not drawn). */
  readonly box: DecalHitBox | undefined;
  readonly row: DecalRow | null;
}

/** The decals' reach as diagnostics carry it. */
export interface DecalReachSummary {
  readonly marking: number;
  readonly markingNothing: number;
  readonly reach: readonly DecalReach[];
}

/**
 * Each decal's reach over the receivers under `scene`, the bound page array `pages` (null: none) deciding an empty
 * layer, and the last frame's decal-variant draws by object `drawn` (null: none) proving which reached ones it marked.
 */
export function decalReach(scene: THREE.Object3D, pages: THREE.Texture | null, drawn: ReadonlyMap<THREE.Object3D, number> | null, decals: readonly DecalReachInput[]): DecalReachSummary {
  if (decals.length === 0) return { marking: 0, markingNothing: 0, reach: [] };
  const receivers = decalReceivers(scene);
  const draws = [...(drawn ?? [])].map(([o, n]) => ({ receiver: receiverOf(o), draws: n }));
  const depth = (pages?.image as { depth?: unknown } | null | undefined)?.depth;
  const pageLayers = typeof depth === 'number' && depth > 0 ? depth : 1;
  const reach: DecalReach[] = decals.map((d) => {
    const base = { id: d.id, handle: d.handle, on: d.on };
    if (d.box === undefined || d.row === null) return { ...base, receivers: { voxel: 0, instances: 0, meshes: 0 }, receiverDraws: 0, reason: !d.arrived ? 'image_not_arrived' : d.near ? 'unplaced' : 'too_far' };
    const r = reachOf(d.box, receivers);
    const reached = r.receivers.voxel + r.receivers.instances + r.receivers.meshes;
    const receiverDraws = receiverDrawsOf(d.box, draws);
    const reason: DecalNoMarkReason | null = pageLayerEmpty(d.row.opacity, d.row.layers, pageLayers)
      ? 'page_layer_empty'
      : reached > 0
        ? receiverDraws > 0
          ? null
          : 'counted_not_drawn'
        : r.outOfLayers > 0
          ? 'receiver_not_in_layers'
          : 'no_receiver_in_box';
    return { ...base, receivers: r.receivers, receiverDraws, reason };
  });
  const markingNothing = reach.filter((r) => r.reason !== null).length;
  // Those marking nothing first: what a reader is looking for.
  reach.sort((a, b) => (a.reason === null ? 1 : 0) - (b.reason === null ? 1 : 0));
  return { marking: reach.length - markingNothing, markingNothing, reach: reach.slice(0, DECAL_REACH_LIST_MAX) };
}
