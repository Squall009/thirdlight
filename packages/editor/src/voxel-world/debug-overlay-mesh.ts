/**
 * A voxel debug overlay as drawn (debug-overlay-geometry.ts makes its arrays where the world streams): unlit,
 * see-through faces with a colour a vertex and, for the walk graph, ticks as lines, over everything else in the
 * scene it is added to. Shared by the voxel world page and the Scene view, so both draw the same overlay the same
 * way. Browser-only (three.js).
 */
import * as THREE from 'three';
import type { OverlayGeometry } from './debug-overlay-geometry';

/** How each overlay's faces draw: their opacity and order over the scene, and whether they hide behind surfaces. */
export interface OverlayLook {
  readonly opacity: number;
  readonly order: number;
  /** The ticks' colour (absent: no ticks). */
  readonly lines?: number;
}

export const REGION_LOOK: OverlayLook = Object.freeze({ opacity: 0.55, order: 10 });
export const WALK_LOOK: OverlayLook = Object.freeze({ opacity: 0.6, order: 10, lines: 0xffe14d });
export const ROLE_LOOK: OverlayLook = Object.freeze({ opacity: 0.7, order: 10 });

export class DebugOverlayMesh {
  readonly faces: THREE.Mesh;
  readonly ticks: THREE.LineSegments | null;

  constructor(parent: THREE.Object3D, look: OverlayLook) {
    this.faces = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: look.opacity, depthWrite: false, side: THREE.DoubleSide }));
    this.ticks = look.lines === undefined ? null : new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: look.lines, depthTest: false }));
    for (const [m, order] of [[this.faces, look.order], [this.ticks, look.order + 1]] as const) {
      if (m === null) continue;
      m.frustumCulled = false;
      m.renderOrder = order;
      m.visible = false;
      parent.add(m);
    }
  }

  /** Draws `g` (null: nothing), shown or not. */
  set(g: OverlayGeometry | null, shown: boolean): void {
    const faces = new THREE.BufferGeometry();
    faces.setAttribute('position', new THREE.Float32BufferAttribute(g?.positions ?? new Float32Array(0), 3));
    faces.setAttribute('color', new THREE.Float32BufferAttribute(g?.colours ?? new Float32Array(0), 3));
    this.faces.geometry.dispose();
    this.faces.geometry = faces;
    if (this.ticks !== null) {
      const l = new THREE.BufferGeometry();
      l.setAttribute('position', new THREE.Float32BufferAttribute(g?.lines ?? new Float32Array(0), 3));
      this.ticks.geometry.dispose();
      this.ticks.geometry = l;
    }
    this.show(shown);
  }

  show(on: boolean): void {
    this.faces.visible = on;
    if (this.ticks !== null) this.ticks.visible = on;
  }

  /** The squares or faces drawn now. */
  get count(): number {
    return (this.faces.geometry.getAttribute('position')?.count ?? 0) / 6;
  }

  dispose(): void {
    for (const m of [this.faces, this.ticks]) {
      if (m === null) continue;
      m.removeFromParent();
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
  }
}
