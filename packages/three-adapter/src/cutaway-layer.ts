/**
 * The cut-away layer: what is cut from the view (a cut-away's zones, a
 * see-through occluder) and what casts without being drawn (a voxel relief
 * chunk's plain surfaces) leaves the view's camera layer for this one, which
 * the shadow cameras see (they are given it where they are made). So a roof
 * cut over the player still shades the room, and the cached static shadow
 * map is never drawn again for a cut.
 */
import type * as THREE from 'three/webgpu';

import { OFF_VIEW_LAYER } from './view-hidden';

/** The three.js layer a cut mesh is moved to: the shadow cameras see it, the view's camera does not. */
export const CUTAWAY_LAYER = OFF_VIEW_LAYER;

/** `mesh.userData[CUTAWAY_MESH_KEY]`: a mesh a cut-away hides or fades, which therefore draws alone (a merged cell could not hide it). */
export const CUTAWAY_MESH_KEY = '__tlCutawayMesh';

/** Let a shadow camera see what is drawn off the view ({@link OFF_VIEW_LAYER}): what is cut from the view, and shadow-only casters (a voxel relief chunk's plain surfaces), still cast. */
export function shadowSeesCutaways(camera: THREE.Camera): void {
  camera.layers.enable(CUTAWAY_LAYER);
}
