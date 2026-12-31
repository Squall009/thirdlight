/**
 * Meshes hidden from the view while the shadow cameras still draw them: a
 * cut-away's roof (its shadow stays on the room, as the probes baked with it
 * say) and a room no portal shows (its walls and props still shade a room
 * that is seen). Hidden = off the view camera's layer 0, on
 * {@link OFF_VIEW_LAYER}, which the shadow cameras see.
 *
 * An edit mode's isolation hides the other objects from the shadow cameras
 * too (on no layer at all): what is edited is seen alone, without the
 * shadows of objects that are not drawn.
 *
 * Several reasons may hide one mesh (a cut roof in a room out of sight): it
 * comes back into view only when none is left, and into the shadows when no
 * reason that hides it from them is left.
 *
 * A split screen shows one scene in several views, and what one player's view
 * is inside of the others see. Every view's camera has a layer of its own
 * ({@link seesAsView}) besides layer 0: a mesh hidden in some views is on the
 * layers of the others.
 */
import type * as THREE from 'three';

import { dropMark } from './user-marks';
import { MOST_VIEWS } from './view-cull';

/** The three.js layer a mesh hidden from the view is drawn on: the shadow cameras see it, the view's camera does not. */
export const OFF_VIEW_LAYER = 31;

/** The first of the views' own layers ({@link MOST_VIEWS} of them). */
const VIEW_LAYER = 20;
/** Every view (bits, one for each by its number). */
export const EVERY_VIEW = (1 << MOST_VIEWS) - 1;

/** `camera` is that of view number `view`: it sees what is hidden in other views. */
export function seesAsView(camera: THREE.Camera, view: number): void {
  camera.layers.enable(VIEW_LAYER + view);
}

/** The view `camera` is that of (its bit; 0: no view's). */
const viewOfCamera = (camera: THREE.Camera): number => (camera.layers.mask >>> VIEW_LAYER) & EVERY_VIEW;

/** The number of the view `camera` is that of (one that is no view's: 0, as the first view's). */
export function viewNumberOf(camera: THREE.Camera): number {
  const own = viewOfCamera(camera);
  return own === 0 ? 0 : 31 - Math.clz32(own & -own);
}

/** Why a mesh is hidden (bits). */
export const HIDDEN_BY_CUTAWAY = 1;
export const HIDDEN_BY_ROOM = 2;
/** Another object than the one an editor's edit mode isolates (isolation-view.ts): hidden from the shadows too. */
export const HIDDEN_BY_ISOLATION = 4;
/** Hidden behind what is drawn in front of it (the occlusion oracle's ideal culling). */
export const HIDDEN_BY_OCCLUSION = 8;
/** A voxel surface drawn with others as one (voxel-ground-pool.ts). */
export const HIDDEN_BY_POOL = 16;
/** Some views leave it out: the one that is inside of it, those that something held in another is not to be seen in (left-out-view.ts, {@link hideInViews}). */
export const HIDDEN_BY_OWN_VIEW = 32;

/**
 * The reasons decided before occlusion culling runs, each frame: a cut-away,
 * the rooms' portals, an edit mode's isolation, a view's own character. They
 * are exact and cheap, so what they hide is never tested against the depth.
 */
export const HIDDEN_BEFORE_OCCLUSION = HIDDEN_BY_CUTAWAY | HIDDEN_BY_ROOM | HIDDEN_BY_ISOLATION | HIDDEN_BY_OWN_VIEW;

/** The reasons that hide a mesh from the shadow cameras as well. */
const HIDDEN_FROM_SHADOWS = HIDDEN_BY_ISOLATION;

/** `object.userData[HIDDEN_BY_KEY]`: the reasons a mesh is hidden from the view (bits; absent: none). */
const HIDDEN_BY_KEY = '__tlHiddenBy';
/** `object.userData[HIDDEN_IN_KEY]`: the views that leave it out ({@link HIDDEN_BY_OWN_VIEW}; bits). */
const HIDDEN_IN_KEY = '__tlHiddenIn';

const reasonsOf = (o: THREE.Object3D): number => (o.userData[HIDDEN_BY_KEY] as number | undefined) ?? 0;

/** The layers the reasons of a mesh are told by. */
const TOLD_BY = 1 | (1 << OFF_VIEW_LAYER) | (EVERY_VIEW << VIEW_LAYER);

/** Put `o` on the layers of whoever sees it, by why it is hidden and in which views. */
function layOut(o: THREE.Object3D): void {
  const why = reasonsOf(o);
  let on = why === 0 ? 1 : 0;
  if (why !== 0 && (why & HIDDEN_FROM_SHADOWS) === 0) on |= 1 << OFF_VIEW_LAYER;
  if (why === HIDDEN_BY_OWN_VIEW) on |= (EVERY_VIEW & ~((o.userData[HIDDEN_IN_KEY] as number | undefined) ?? 0)) << VIEW_LAYER;
  o.layers.mask = (o.layers.mask & ~TOLD_BY) | on;
}

/** The views `o` is left out of (bits by their numbers; {@link hideInViews}). */
export function viewsLeftOut(o: THREE.Object3D): number {
  return hiddenFromView(o, HIDDEN_BY_OWN_VIEW) ? ((o.userData[HIDDEN_IN_KEY] as number | undefined) ?? 0) : 0;
}

/** Leave `o` out of these views and of no others (bits by their numbers; 0: of none). */
export function hideInViews(o: THREE.Object3D, views: number): void {
  if (((o.userData[HIDDEN_IN_KEY] as number | undefined) ?? 0) === views && hiddenFromView(o, HIDDEN_BY_OWN_VIEW) === (views !== 0)) return;
  if (views === 0) dropMark(o.userData, HIDDEN_IN_KEY);
  else o.userData[HIDDEN_IN_KEY] = views;
  // (Its other views may be others now, though the reasons it is hidden for are the same.)
  if (!hideFromView(o, HIDDEN_BY_OWN_VIEW, views !== 0)) layOut(o);
}

/** Meshes hidden, or no longer, for a reason decided before occlusion culling, on the page so far. */
let hidings = 0;

/** Changes whenever {@link mayBeShown} may answer otherwise for something whose own and whose group's `visible` stayed as they were. */
export function hidingStamp(): number {
  return hidings;
}

/** Hide `o` from the view for `reason` (or stop hiding it for that reason); true when that changed whether it is drawn (in the view or the shadows). */
export function hideFromView(o: THREE.Object3D, reason: number, hidden: boolean): boolean {
  const was = reasonsOf(o);
  const now = hidden ? was | reason : was & ~reason;
  if (now === was) return false;
  if ((reason & HIDDEN_BEFORE_OCCLUSION) !== 0) hidings += 1;
  if (now === 0) dropMark(o.userData, HIDDEN_BY_KEY);
  else o.userData[HIDDEN_BY_KEY] = now;
  const same = (was === 0) === (now === 0) && (was & HIDDEN_FROM_SHADOWS) === (now & HIDDEN_FROM_SHADOWS) && (was === HIDDEN_BY_OWN_VIEW) === (now === HIDDEN_BY_OWN_VIEW);
  if (same) return false;
  layOut(o);
  return true;
}

/** Whether `o` is hidden from the view for `reason`. */
export function hiddenFromView(o: THREE.Object3D, reason: number): boolean {
  return (reasonsOf(o) & reason) !== 0;
}

/** Whether some view may show `o`, a mesh in a group: both are visible, and nothing decided before occlusion culling hides it from all of them. */
export function mayBeShown(o: THREE.Object3D): boolean {
  return o.visible && (o.parent?.visible ?? false) && !hiddenFromView(o, HIDDEN_BEFORE_OCCLUSION & ~HIDDEN_BY_OWN_VIEW);
}

/** Why a draw is never culled by occlusion now (bits): its host says so (an editor's selection, the object an edit mode edits). */
const KEPT_BY_HOST = 1;
/** Each view draws another part of it than its geometry holds (voxel-relief-draw.ts), and the tests would draw all of it. */
export const KEPT_AS_CUT = 2;

/** `object.userData[OCCLUSION_KEPT_KEY]`: why it is kept (bits; absent: it is not). */
const OCCLUSION_KEPT_KEY = '__tlOcclusionKept';

/** Draws kept now, on the page: none (Play, an export) costs the tests no read. */
let keptDraws = 0;

/** Keep `o` from occlusion culling for `why` (or no longer for that); true when that changed whether it is. */
export function keepFromOcclusion(o: THREE.Object3D, kept: boolean, why = KEPT_BY_HOST): boolean {
  const was = (o.userData[OCCLUSION_KEPT_KEY] as number | undefined) ?? 0;
  const now = kept ? was | why : was & ~why;
  if (now === 0) dropMark(o.userData, OCCLUSION_KEPT_KEY);
  else o.userData[OCCLUSION_KEPT_KEY] = now;
  if ((was === 0) === (now === 0)) return false;
  keptDraws += kept ? 1 : -1;
  return true;
}

/** Whether `o` is kept from occlusion culling. */
export function keptFromOcclusion(o: THREE.Object3D): boolean {
  return keptDraws > 0 && o.userData[OCCLUSION_KEPT_KEY] !== undefined;
}

/**
 * Whether occlusion culling may test `o` for `camera`: drawn, kept by no
 * host, hidden by no reason decided before it (what some views leave out is
 * tested for those that see it), and on the camera's layers, or off them only
 * because occlusion itself hid it (a hidden draw is asked again, so it shows
 * at the first answer that sees it). A draw it may not test is drawn whole by
 * every path.
 */
export function occlusionMayTest(o: THREE.Object3D, camera: THREE.Camera): boolean {
  if (!o.visible || keptFromOcclusion(o)) return false;
  // (Read once: hundreds of draws are asked every frame, and nearly none is hidden.)
  const why = reasonsOf(o);
  if (why === 0) return camera.layers.test(o.layers);
  if ((why & HIDDEN_BEFORE_OCCLUSION & ~HIDDEN_BY_OWN_VIEW) !== 0) return false;
  if ((why & HIDDEN_BY_OWN_VIEW) !== 0) return (viewOfCamera(camera) & ~viewsLeftOut(o)) !== 0;
  return (why & HIDDEN_BY_OCCLUSION) !== 0 || camera.layers.test(o.layers);
}

/** Whether it may be tested for one of `cameras` ({@link occlusionMayTest}). */
export function occlusionMayTestFor(o: THREE.Object3D, cameras: readonly THREE.Camera[]): boolean {
  for (let i = 0; i < cameras.length; i += 1) if (occlusionMayTest(o, cameras[i]!)) return true;
  return false;
}
