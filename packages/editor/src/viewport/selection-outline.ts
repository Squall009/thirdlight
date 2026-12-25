/**
 * The outlines around what the chosen objects draw (a box, a model, an
 * instance set): the one the Inspector shows wears the full colour, the
 * others the same colour fainter, in one drawing however many there are.
 * Made again when one of them moved, loaded or changed.
 *
 * Browser-only (three.js).
 */
import * as THREE from 'three';

/** The outlines' colour, and how much of it the objects beside the shown one wear. */
const SELECTION_OUTLINE = 0x6ea8ff;
const OTHERS_OPACITY = 0.5;

/** A box's twelve edges as pairs of its corners (bit 0: greatest X, bit 1: greatest Y, bit 2: greatest Z). */
const EDGES = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7] as const;

/** Every box's edges, two points each (x, y, z). */
export function boxEdges(boxes: readonly THREE.Box3[]): Float32Array {
  const out = new Float32Array(boxes.length * EDGES.length * 3);
  let at = 0;
  for (const { min, max } of boxes) {
    for (const corner of EDGES) {
      out[at] = corner & 1 ? max.x : min.x;
      out[at + 1] = corner & 2 ? max.y : min.y;
      out[at + 2] = corner & 4 ? max.z : min.z;
      at += 3;
    }
  }
  return out;
}

export class SelectionOutline {
  /** The outlines follow the selection's drawn bounds (moved, loaded, changed). */
  dirty = true;
  private outline: THREE.Box3Helper | null = null;
  private others: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial> | null = null;

  constructor(private readonly overlay: THREE.Object3D) {}

  /**
   * Outline `box` for `id` (null or empty: none) and the boxes of the other chosen objects;
   * `data-selection-outline` names the first, `data-selection-others` counts the others.
   */
  update(root: HTMLElement, id: string | null, box: THREE.Box3 | null, others: readonly THREE.Box3[] = []): void {
    this.dispose();
    this.dirty = false;
    const drawn = box !== null && !box.isEmpty();
    root.setAttribute('data-selection-outline', drawn ? id! : '');
    root.setAttribute('data-selection-others', String(others.length));
    if (drawn) {
      this.outline = new THREE.Box3Helper(box, SELECTION_OUTLINE);
      this.outline.name = `selection:${id}`;
      this.add(this.outline);
    }
    if (others.length > 0) {
      const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(boxEdges(others), 3));
      this.others = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: SELECTION_OUTLINE, transparent: true, opacity: OTHERS_OPACITY }));
      this.others.name = 'selection-others';
      this.add(this.others);
    }
  }

  private add(o: THREE.Object3D): void {
    o.raycast = () => undefined;
    this.overlay.add(o);
  }

  dispose(): void {
    this.outline?.removeFromParent();
    this.outline?.dispose();
    this.outline = null;
    this.others?.removeFromParent();
    this.others?.geometry.dispose();
    this.others?.material.dispose();
    this.others = null;
  }
}
