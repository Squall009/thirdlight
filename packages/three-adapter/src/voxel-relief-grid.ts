/**
 * A structure grid's near surfaces as its world's carving sees them (voxel-relief-draw.ts). They stand in a frame of
 * their own, moved and turned with the grid's root, and each draws itself: a grid is too small for a shared draw to win
 * back what its buffers take. Those near enough are carved in the same pass and the same draw as the world's.
 */
import * as THREE from 'three';
import type { ReliefPart } from '@thirdlight/voxel';

import type { GeometryPart } from './copy-geometry-pool';
import { SphereSide, type CullView } from './view-cull';
import { mayBeShown, viewNumberOf, viewsLeftOut } from './view-hidden';
import { reliefPlaceKey, reliefSurface, type OwnReason, type ReliefFrame, type ReliefSurface } from './voxel-relief-draw';

/** A level-0 chunk's bodies in its surface: the chunk, and its bodies as patches where they have come. */
export interface SurfaceBodies {
  readonly at: readonly [number, number, number];
  readonly part: ReliefPart | null;
}

/** Who is told of a view's near surfaces as they come, change and go. */
export interface NearSurfaces {
  /** A surface is drawn from now on; `bodies`: a level-0 chunk's that holds any (the last `bodyIndices` of its triangles' indices draw them). */
  add(mesh: THREE.Mesh, bodies?: SurfaceBodies | null): void;
  /** A surface went (before its geometry is let go). */
  remove(mesh: THREE.Mesh): void;
  /** The place, program, values or bounds of a surface changed (a seam's follow its node's), or it has another geometry; or any of that of every one (none named). */
  touch(mesh?: THREE.Mesh): void;
  /** Parts of a surface's geometry were written, within its bounds. */
  wrote(mesh: THREE.Mesh, parts: readonly GeometryPart[]): void;
  /** Surfaces are in other pictures than they were, or were shown or hidden (`visible`). */
  listAgain(): void;
  dispose(): void;
}

/** A surface that is asked why it must be an object of its own, and what was answered last. */
export interface AskedSurface {
  readonly mesh: THREE.Mesh;
  /** In the world. */
  readonly sphere: THREE.Sphere;
  why: OwnReason;
  /** The turn it was asked in. */
  asked: number;
}

/** What a grid needs of the draws of its world. */
export interface GridHost {
  reasonFor(s: AskedSurface): OwnReason;
  listAgain(): void;
  drop(s: ReliefSurface): void;
  gone(g: ReliefGrid): void;
}

type GridSurface = ReliefSurface & AskedSurface;

export class ReliefGrid implements NearSurfaces, ReliefFrame {
  readonly surfaces = new Map<number, GridSurface>();
  private readonly byMesh = new Map<THREE.Mesh, GridSurface>();
  /** Its surfaces' places have to be read again. */
  private moved = false;

  constructor(
    readonly root: THREE.Object3D,
    private readonly host: GridHost,
  ) {}

  add(mesh: THREE.Mesh, bodies: SurfaceBodies | null = null): void {
    if (bodies === null) return;
    const s: GridSurface = Object.assign(
      reliefSurface(mesh, bodies, true, () => (mayBeShown(mesh) ? this.host.reasonFor(s) : 'hidden')),
      { why: null, asked: -1 },
    );
    this.byMesh.set(mesh, s);
    this.surfaces.set(reliefPlaceKey(...bodies.at), s);
    this.touch();
  }

  remove(mesh: THREE.Mesh): void {
    const s = this.byMesh.get(mesh);
    if (s === undefined) return;
    this.byMesh.delete(mesh);
    const key = reliefPlaceKey(...s.at);
    if (this.surfaces.get(key) === s) this.surfaces.delete(key);
    this.host.drop(s);
    this.host.listAgain();
  }

  /** A surface's values changed, or the root was moved: all are read again, a grid has few. */
  touch(): void {
    this.moved = true;
    this.host.listAgain();
  }

  /** (Each draws itself, from its own geometry.) */
  wrote(): void {}

  listAgain(): void {
    this.host.listAgain();
  }

  /** Where its surfaces stand now, before the lists are made. */
  settle(): void {
    if (!this.moved) return;
    this.moved = false;
    for (const { mesh, place, sphere } of this.byMesh.values()) {
      place.copy(mesh.position).add(mesh.parent!.position);
      if (mesh.geometry.boundingSphere === null) mesh.geometry.computeBoundingSphere();
      sphere.copy(mesh.geometry.boundingSphere!).applyMatrix4(mesh.matrixWorld);
    }
  }

  /** Its carved surfaces that are in view, into `carved` by picture. */
  list(view: CullView, carved: readonly ReliefSurface[][]): void {
    for (const s of this.byMesh.values()) {
      if (!s.carved) continue;
      const { center: c, radius } = s.sphere;
      const left = viewsLeftOut(s.mesh);
      for (let i = 0; i < view.count; i += 1)
        if (((left >> viewNumberOf(view.cameraOf(i)!)) & 1) === 0 && view.sideOf(i, c.x, c.y, c.z, radius) !== SphereSide.Outside) carved[i]!.push(s);
    }
  }

  dispose(): void {
    for (const mesh of [...this.byMesh.keys()]) this.remove(mesh);
    this.host.gone(this);
  }
}
