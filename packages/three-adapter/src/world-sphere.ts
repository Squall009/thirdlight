/**
 * Where a mesh is, as a sphere of the world, kept from frame to frame. Several walks a frame ask every mesh of the
 * scene (the view, the lamps' maps, the sun's), and most of them stand: the sphere is worked out again only once the
 * mesh, its geometry or that one's bounds are not what they were, which each question makes sure of (nobody tells of it).
 *
 * It is the sphere three tests a mesh by against a frustum: its geometry's. What has bounds of its own (a skinned
 * mesh, an instanced one, a batch) has none here.
 */
import type * as THREE from 'three';

import type { Thing } from './hidden-things';

const MATRIX = 16;

type Placed = THREE.Mesh & {
  isSkinnedMesh?: boolean;
  isInstancedMesh?: boolean;
  boundingSphere?: unknown;
  /** Kept on the mesh itself: it is asked for at every walk of the scene. */
  tlSphere?: WorldSphere;
};

/** A sphere in the world, with what it was worked out from. */
export class WorldSphere {
  x = 0;
  y = 0;
  z = 0;
  radius = 0;
  /** Whether the mesh reports its own casts (`castsForMany`), and the count of reports that was asked at (kept for the draw list). */
  many = false;
  reports = -1;
  /** Counts what it was worked out anew for. */
  version = 0;
  /** Since which frame, and as which version, it stood as it does, for who lays to rest what the view does not draw (pass-draw-list.ts). */
  stood = 0;
  stoodAs = -1;
  /** What is known of whether the mesh is hidden (hidden-things.ts). */
  thing: Thing | null = null;
  private lx = Number.NaN;
  private ly = 0;
  private lz = 0;
  private lr = 0;
  private readonly at = new Float64Array(MATRIX);

  /** Whether it was worked out from `local` as that is now. */
  standsBy({ center: c, radius }: THREE.Sphere): boolean {
    return this.lx === c.x && this.ly === c.y && this.lz === c.z && this.lr === radius;
  }

  /** Bring it up to `local`, placed by the matrix `e`. */
  follow(local: THREE.Sphere, e: ArrayLike<number>): void {
    const { center: c, radius } = local;
    const { at } = this;
    let same = this.standsBy(local);
    for (let i = 0; same && i < MATRIX; i += 1) same = at[i] === e[i];
    if (same) return;
    this.version += 1;
    this.lx = c.x;
    this.ly = c.y;
    this.lz = c.z;
    this.lr = radius;
    for (let i = 0; i < MATRIX; i += 1) at[i] = e[i]!;
    // (As `Sphere.applyMatrix4` has it, a perspective divide aside: a mesh's place has none.)
    this.x = e[0]! * c.x + e[4]! * c.y + e[8]! * c.z + e[12]!;
    this.y = e[1]! * c.x + e[5]! * c.y + e[9]! * c.z + e[13]!;
    this.z = e[2]! * c.x + e[6]! * c.y + e[10]! * c.z + e[14]!;
    this.radius = radius * Math.sqrt(Math.max(
      e[0]! * e[0]! + e[1]! * e[1]! + e[2]! * e[2]!,
      e[4]! * e[4]! + e[5]! * e[5]! + e[6]! * e[6]!,
      e[8]! * e[8]! + e[9]! * e[9]! + e[10]! * e[10]!,
    ));
  }
}

/** The sphere three tests `o` by, in the world as `o` is now (null: it is not culled, has bounds of its own, or is no mesh). */
export function worldSphereOf(o: THREE.Object3D): WorldSphere | null {
  const m = o as Placed;
  if (m.isMesh !== true || !m.frustumCulled || m.boundingSphere !== undefined || m.isSkinnedMesh === true || m.isInstancedMesh === true) return null;
  const { geometry } = m;
  if (geometry.boundingSphere === null) geometry.computeBoundingSphere();
  const s = (m.tlSphere ??= new WorldSphere());
  s.follow(geometry.boundingSphere!, m.matrixWorld.elements);
  return s;
}
