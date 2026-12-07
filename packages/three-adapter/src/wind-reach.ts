/**
 * A plant's far levels and the wind's reach. A foliage material sways a vertex only within its `windDistance` of the
 * eye (fading out over the last fifth); past it the vertex stands still. A level of a plant's model that is only ever
 * drawn farther than that would still pay for the wind in every vertex (the distance, a branch), so its draw is
 * marked and its program is built without the wind's term at all: a far forest costs the vertex stage no wind work.
 * A level that may be drawn on both sides of the reach keeps the term and its fade; an impostor's quad wears its own
 * material, which has no wind term.
 *
 * The nearest a level is drawn is worked out from the shared screen-size rule (`lodLevelStep`): a copy draws level
 * `k` only once its distance over the view's zoom and the project's LOD bias passes switch `k` times its scale, less
 * the project's hysteresis share. Taken at a zoom of 1 (a perspective view's own: the field of view does not enter
 * the rule), for the set's smallest copy, less the model's reach from its origin at the largest copy (the vertex
 * nearest the eye) and, where blocks pick one level for their copies, the widest block's radius.
 */
import type * as THREE from 'three';

/**
 * A draw's geometry attribute (its name only is read; it holds the position) saying every vertex it draws lies past
 * its foliage material's wind reach: the foliage builds no wind term for it, and three keys its program apart.
 */
export const WIND_STILL_ATTRIBUTE = 'tlWindStill';

/** `material.userData[WIND_REACH_KEY]`: a foliage material's `windDistance` (m; 0: the wind reaches everywhere). */
export const WIND_REACH_KEY = '__tlWindReach';

/** A foliage material's wind reach (m; 0: everywhere), or null for a material the wind does not move. */
export function windReachOf(m: THREE.Material): number | null {
  const r = m.userData[WIND_REACH_KEY] as unknown;
  return typeof r === 'number' && Number.isFinite(r) ? r : null;
}

/** Where a set's copies draw one level of their model, as {@link levelNearestMetres} reads it. */
export interface LevelPlacement {
  /** The level's switch distance at scale 1 (level units; 0 or less: drawn from the eye out). */
  readonly switchAt: number;
  /** The smallest and largest copy scale, the set's world scale in. */
  readonly smallestScale: number;
  readonly largestScale: number;
  /** The farthest a vertex of the model lies from its origin at scale 1 (m). */
  readonly modelReach: number;
  /** Metres a copy may be nearer than the distance its level was picked at (a block's radius where blocks pick; else 0). */
  readonly slack: number;
}

/** The nearest metres from the eye a vertex of the level is drawn at, under the project's LOD `bias` and `hysteresis` share. */
export function levelNearestMetres(p: LevelPlacement, bias: number, hysteresis: number): number {
  if (!(p.switchAt > 0) || !(p.smallestScale > 0)) return 0;
  const origin = p.switchAt * p.smallestScale * Math.max(0, 1 - hysteresis) * bias;
  return Math.max(0, origin - p.modelReach * p.largestScale - p.slack);
}

const materialsOf = (mesh: THREE.Mesh): THREE.Material[] => (Array.isArray(mesh.material) ? mesh.material : [mesh.material]);

/**
 * Whether a draw wearing `materials`, none of whose vertices is nearer than `nearest` metres, stands still: some
 * material is foliage, and every foliage one reaches only nearer than that. A draw with no foliage material is never
 * marked (the marker would only key a program of its own).
 */
export function standsStill(materials: readonly THREE.Material[], nearest: number): boolean {
  let foliage = false;
  for (const m of materials) {
    const reach = windReachOf(m);
    if (reach === null) continue;
    if (reach <= 0 || nearest < reach) return false;
    foliage = true;
  }
  return foliage;
}

/**
 * Mark or unmark a level's draw (`nearest`: the nearest metres any vertex of it is drawn at) for the materials it
 * wears now; true when that changed. A change builds its program again (the materials' version moves, so three looks
 * at the draw's key, which holds its attribute names): asked before a draw's first program, and again only when its
 * materials or the project's LOD tuning change.
 */
export function syncWindStill(mesh: THREE.Mesh, nearest: number): boolean {
  const materials = materialsOf(mesh);
  const still = standsStill(materials, nearest);
  const g = mesh.geometry;
  if (g.hasAttribute(WIND_STILL_ATTRIBUTE) === still) return false;
  if (still) g.setAttribute(WIND_STILL_ATTRIBUTE, g.getAttribute('position'));
  else g.deleteAttribute(WIND_STILL_ATTRIBUTE);
  for (const m of materials) m.needsUpdate = true;
  return true;
}

/** What a draw's mark was last worked out from: its materials and the LOD tuning's revision (a cheap check a frame). */
export function windKeyOf(mesh: THREE.Mesh, tuningRevision: number, worldScale: number): string {
  return `${tuningRevision}|${worldScale}|${materialsOf(mesh)
    .map((m) => m.uuid)
    .join(',')}`;
}
