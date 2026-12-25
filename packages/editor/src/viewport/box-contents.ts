/**
 * What a box on the screen holds: whether what an object draws lies wholly
 * inside it, in front of the camera. By shape, not by sight: what stands
 * behind something else counts too.
 *
 * Browser-only (three.js).
 */
import { SPRITE_ROW_KEY } from '@thirdlight/three-adapter';
import * as THREE from 'three';
import type { BoxContents } from '../session/scene-pick';
import type { PointerRect } from './scene-queries';
import type { ClientBox } from './screen-box';

export class ScreenRegion {
  /** World to clip space. */
  private readonly view = new THREE.Matrix4();
  private readonly near: number;
  private readonly far: number;
  /** The box's sides in the camera's picture (-1 to 1, up is up). */
  private readonly sides: { readonly left: number; readonly right: number; readonly bottom: number; readonly top: number };
  private readonly toClip = new THREE.Matrix4();

  /** `rect`: the view's rectangle on the page, which the box is measured in. */
  constructor(camera: THREE.PerspectiveCamera, rect: PointerRect, box: ClientBox) {
    camera.updateMatrixWorld();
    this.view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.near = camera.near;
    this.far = camera.far;
    const x = (px: number): number => ((px - rect.left) / rect.width) * 2 - 1;
    const y = (px: number): number => 1 - ((px - rect.top) / rect.height) * 2;
    this.sides = { left: x(box.left), right: x(box.right), bottom: y(box.bottom), top: y(box.top) };
  }

  /** Whether a point in the world is inside. */
  holdsPoint(p: THREE.Vector3): boolean {
    return this.inside(this.view, p.x, p.y, p.z);
  }

  /** Whether a box in the world is inside, all of it. */
  holdsBox(box: THREE.Box3): boolean {
    return this.cornersInside(this.view, box);
  }

  /** Whether all a mesh draws is inside. */
  holdsMesh(mesh: THREE.Mesh): boolean {
    mesh.updateWorldMatrix(true, false);
    this.toClip.multiplyMatrices(this.view, mesh.matrixWorld);
    if (this.cornersInside(this.toClip, localBoxOf(mesh))) return true;
    // A round or slanted shape's box sticks out past it: its own points decide (the first one outside does), where they are drawn as they stand.
    const m = mesh as THREE.Mesh & { isSkinnedMesh?: true; isInstancedMesh?: true; isBatchedMesh?: true };
    const at = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (at === undefined || at.count === 0 || m.isSkinnedMesh || m.isInstancedMesh || m.isBatchedMesh || mesh.userData[SPRITE_ROW_KEY] !== undefined) return false;
    const index = mesh.geometry.getIndex();
    const { start, count } = mesh.geometry.drawRange;
    const end = Math.min(index?.count ?? at.count, start + count);
    for (let i = start; i < end; i += 1) {
      const v = index === null ? i : index.getX(i);
      if (!this.inside(this.toClip, at.getX(v), at.getY(v), at.getZ(v))) return false;
    }
    return end > start;
  }

  private cornersInside(clip: THREE.Matrix4, { min, max }: THREE.Box3): boolean {
    if (max.x < min.x || max.y < min.y || max.z < min.z) return false;
    for (let i = 0; i < 8; i += 1) {
      if (!this.inside(clip, i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z)) return false;
    }
    return true;
  }

  private inside({ elements: m }: THREE.Matrix4, x: number, y: number, z: number): boolean {
    // How far in front of the camera the point is (a perspective camera's w): the picture is divided by it.
    const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
    if (w < this.near || w > this.far) return false;
    const px = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
    const py = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
    const s = this.sides;
    return px >= s.left * w && px <= s.right * w && py >= s.bottom * w && py <= s.top * w;
  }
}

/** What the view draws of the objects a box may choose, by entity. */
export interface BoxedView {
  readonly drawn: ReadonlyMap<string, readonly THREE.Mesh[]>;
  /** The boxes (world) round the structures' cells: a structure draws nothing itself. */
  readonly cells: readonly (readonly [id: string, box: THREE.Box3])[];
  /** Where the shown icons stand (their entities' world matrices). */
  readonly icons: readonly (readonly [id: string, at: THREE.Matrix4])[];
}

/** Which of them a region holds. */
export function boxContents(region: ScreenRegion, view: BoxedView): BoxContents {
  const drawn = new Map<string, boolean>();
  for (const [id, meshes] of view.drawn) drawn.set(id, meshes.every((m) => m.userData['tlBatch'] === true || region.holdsMesh(m)));
  for (const [id, cells] of view.cells) drawn.set(id, region.holdsBox(cells));
  return { drawn, icons: new Map(view.icons.map(([id, at]) => [id, region.holdsPoint(new THREE.Vector3().setFromMatrixPosition(at))])) };
}

/** The box round what a mesh draws, in its own frame (a set of copies: round all of them). */
function localBoxOf(mesh: THREE.Mesh): THREE.Box3 {
  const own = mesh as THREE.Mesh & { boundingBox?: THREE.Box3 | null; computeBoundingBox?: () => void };
  if (own.boundingBox !== undefined) {
    if (own.boundingBox === null) own.computeBoundingBox?.();
    if (own.boundingBox !== null) return own.boundingBox;
  }
  if (mesh.geometry.boundingBox === null) mesh.geometry.computeBoundingBox();
  return mesh.geometry.boundingBox!;
}
