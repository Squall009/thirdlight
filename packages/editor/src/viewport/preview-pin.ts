/**
 * The preview's pin: where the cursor last stood over the Scene view, and the voxel point under it when the pin is
 * asked for (the P key, the View menu). The point is the nearest voxel surface the cursor's ray meets in the open
 * worlds and their structure grids (the view's worker walks them, as a click's pick does); the See-through and
 * Cut-away previews then measure their subject as a character standing there. Nothing is saved.
 *
 * Browser-only (three.js, the DOM).
 */
import * as THREE from 'three';
import { aimAtPointer } from './scene-queries';
import type { SceneVoxels } from './scene-voxels';

export interface PreviewPinHost {
  readonly root: () => HTMLElement;
  readonly camera: () => THREE.Camera;
  readonly voxels: () => SceneVoxels;
}

/** Where a ray meets: `origin` and `dir` (normalised) and `t` metres along it. */
export function pointAlong(origin: readonly number[], dir: readonly number[], t: number): [number, number, number] {
  return [origin[0]! + dir[0]! * t, origin[1]! + dir[1]! * t, origin[2]! + dir[2]! * t];
}

/** How far the pin's ray looks (metres): the view's working distances, past what a near ring draws. */
const PIN_REACH_M = 2000;

export class PreviewPin {
  private at: { readonly x: number; readonly y: number } | null = null;
  private bound: HTMLElement | null = null;
  private readonly raycaster = new THREE.Raycaster();

  constructor(private readonly host: PreviewPinHost) {}

  /** Follows the cursor over the view's root (once; again if the root is a new one). */
  track(): void {
    const root = this.host.root();
    if (this.bound === root) return;
    this.bound?.removeEventListener('pointermove', this.onMove);
    root.addEventListener('pointermove', this.onMove);
    this.bound = root;
  }

  private readonly onMove = (e: PointerEvent): void => {
    this.at = { x: e.clientX, y: e.clientY };
  };

  /** The voxel point under the cursor (world metres), or why there is none. */
  async point(): Promise<{ readonly at: readonly [number, number, number] } | { readonly refused: string }> {
    const p = this.at;
    const root = this.bound;
    if (p === null || root === null) return { refused: 'move the cursor over the Scene view first' };
    aimAtPointer(this.raycaster, this.host.camera(), p.x, p.y, root.getBoundingClientRect());
    const origin = this.raycaster.ray.origin.clone();
    const direction = this.raycaster.ray.direction.clone();
    const hit = await (this.host.voxels().pickHit(origin, direction, PIN_REACH_M) ?? Promise.resolve(null));
    if (hit === null) return { refused: 'no voxel surface under the cursor' };
    return { at: pointAlong(origin.toArray(), direction.toArray(), hit.t) };
  }

  dispose(): void {
    this.bound?.removeEventListener('pointermove', this.onMove);
    this.bound = null;
  }
}
