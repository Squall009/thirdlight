/**
 * The selected fog body's box in the Scene view: the twelve edges of the
 * cells its gas is written into, placed by the backend's rule
 * (`session/fog-body-box.ts`): level with the world's axes in the world's
 * lattice, on a structure's grid's axes (turned with the house) when its
 * box's middle lies in that structure's box. The move gizmo stands on the
 * object; this shows where its fog goes.
 *
 * Browser-only (three.js).
 */
import * as THREE from 'three';

import { boxEdgeLines, fogBodyBoxes, type FogBodyObject } from '../session/fog-body-box';

/** The outline's colour: a pale fog blue, apart from the collider green and the brush's token colour. */
const FOG_BOX_COLOR = 0xa8c8e8;

export class FogBodyOutline {
  private readonly lines: THREE.LineSegments;
  /** What the lines were made from (the same again builds nothing). */
  private key = '';

  constructor(parent: THREE.Object3D) {
    this.lines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: FOG_BOX_COLOR, depthTest: false, transparent: true, opacity: 0.9 }));
    this.lines.name = 'fog-body-box';
    this.lines.renderOrder = 9;
    this.lines.frustumCulled = false;
    this.lines.raycast = () => undefined;
    this.lines.visible = false;
    parent.add(this.lines);
  }

  /** Draw the selected object's box when it is a fog body (else nothing). */
  update(objects: readonly FogBodyObject[], selectedId: string | null): void {
    const selected = selectedId === null ? undefined : objects.find((e) => e.id === selectedId);
    if (selected?.components['fogBody'] === undefined) {
      this.lines.visible = false;
      this.key = '';
      return;
    }
    // What the box follows from: the body, its parent and every structure (a structure moved under a root body places it again).
    const key = JSON.stringify(objects.filter((e) => e.id === selectedId || e.id === selected.parentId || e.components['voxelStructure'] !== undefined).map((e) => [e.id, e.parentId, e.position, e.rotation, e.components['fogBody'] ?? null, e.components['voxelStructure'] ?? null]));
    if (key === this.key) return;
    this.key = key;
    const box = fogBodyBoxes(objects, selectedId!)[0];
    const pts = box?.corners == null ? [] : boxEdgeLines(box.corners);
    this.lines.visible = pts.length > 0;
    this.lines.geometry.dispose();
    this.lines.geometry = new THREE.BufferGeometry();
    if (pts.length > 0) this.lines.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.lines.userData = { lattice: box?.lattice ?? null, cells: box?.cells ?? null };
  }

  dispose(): void {
    this.lines.removeFromParent();
    this.lines.geometry.dispose();
    (this.lines.material as THREE.Material).dispose();
  }
}
