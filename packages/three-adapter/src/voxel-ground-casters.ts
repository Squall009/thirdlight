/**
 * What a voxel world's near surfaces cast into the shadow maps, drawn from the shared buffers the view draws them from
 * (`voxel-ground-pool.ts`).
 *
 * As meshes of their own a city's ground is over a thousand casters: each lamp's view and each place of the key light's
 * map asks every one of them where it stands, and one that comes, a piece of the city a player walks toward, takes a
 * render object of its own in every map it shades. Here the surfaces of one shared buffer are one caster. A pass picks
 * those its map takes ({@link CastersOfPass}) and draws them by a list of indirect draws: nothing is written for it, and
 * one program does for all, since a shadow asks of a surface only where it stands.
 *
 * A surface that comes, goes or changes is reported to the static maps where that happens, by the view, as it is for the
 * kit pieces (a draw of many chunks' copies too): this caster is the same object before and after.
 */
import * as THREE from 'three';
import type { IndirectStorageBufferAttribute } from 'three/webgpu';

import type { CopyGeometryChunk } from './copy-geometry-pool';
import { disposeObjectTree, disposeSharingGeometry } from './dispose';
import { choosesWhatIsDrawn } from './draw-hooks';
import { planesOf, setPassCasters, sphereAt, sphereOutside, type CastersOfPass } from './pass-casters';
import { DECAL_LAYERS_KEY, DRAWS_SURFACES_KEY } from './projected-decals';
import { setCasterBoundsTest, STATIC_CASTER_KEY, type CasterRegionTest } from './shadow-casters';
import { HIDDEN_BY_POOL, hideFromView } from './view-hidden';

type IndirectGeometry = THREE.BufferGeometry & { indirect: IndirectStorageBufferAttribute | null; indirectOffset: number | number[] };

/** A sphere's numbers in {@link BufferCaster}: its centre in the world, its radius. */
const PLACE = 4;

/** The surfaces of one shared buffer. */
class BufferCaster implements CastersOfPass {
  readonly mesh: THREE.Mesh<IndirectGeometry, THREE.Material>;
  /** Side by side: the surfaces, the spheres they lie in, and where the arguments that draw them are (bytes). */
  private readonly who: object[] = [];
  private readonly places: number[] = [];
  private readonly offsets: number[] = [];
  private readonly index = new Map<object, number>();
  /** Those last picked, and the camera they were picked for. */
  private readonly picked: number[] = [];
  private camera: THREE.Camera | null = null;

  constructor(buffer: THREE.BufferGeometry, material: THREE.Material, args: IndirectStorageBufferAttribute, isStatic: boolean) {
    const geometry = new THREE.BufferGeometry() as IndirectGeometry;
    geometry.setAttribute('position', buffer.getAttribute('position'));
    geometry.setIndex(buffer.index);
    // Three sorts what a map draws by it, and would go through every vertex of the shared buffer for it.
    geometry.boundingSphere = new THREE.Sphere();
    geometry.indirect = args;
    geometry.indirectOffset = this.offsets;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = 'voxel ground casters';
    mesh.castShadow = true;
    // What is in a map is picked surface by surface.
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.userData[DECAL_LAYERS_KEY] = 0;
    mesh.userData[DRAWS_SURFACES_KEY] = true;
    if (isStatic) mesh.userData[STATIC_CASTER_KEY] = true;
    // The view draws the surfaces another way, and rays hit them themselves.
    hideFromView(mesh, HIDDEN_BY_POOL, true);
    mesh.raycast = () => undefined;
    // A map drawn by three alone picks nothing: it takes them all.
    mesh.onBeforeRender = choosesWhatIsDrawn((_renderer, _scene, camera) => {
      geometry.indirectOffset = camera === this.camera ? this.picked : this.offsets;
    });
    this.mesh = mesh;
    setPassCasters(mesh, this);
    setCasterBoundsTest(mesh, (meets, _scratch, region) => (region === undefined || region === null ? this.anyMeets(meets) : this.anyNear(region)));
  }

  get size(): number {
    return this.who.length;
  }

  /** `of` casts from now on (or from another place): within `sphere`, drawn by the arguments at `offset`. */
  set(of: object, sphere: THREE.Sphere, offset: number): void {
    let i = this.index.get(of);
    if (i === undefined) {
      i = this.who.push(of) - 1;
      this.index.set(of, i);
    }
    this.offsets[i] = offset;
    const { center: c, radius } = sphere;
    const p = i * PLACE;
    this.places[p] = c.x;
    this.places[p + 1] = c.y;
    this.places[p + 2] = c.z;
    this.places[p + 3] = radius;
    this.camera = null;
  }

  delete(of: object): void {
    const i = this.index.get(of);
    if (i === undefined) return;
    this.index.delete(of);
    // The last one takes its place.
    const last = this.who.pop()!;
    const from = this.who.length;
    const offset = this.offsets.pop()!;
    if (i !== from) {
      this.who[i] = last;
      this.index.set(last, i);
      this.offsets[i] = offset;
      for (let k = 0; k < PLACE; k += 1) this.places[i * PLACE + k] = this.places[from * PLACE + k]!;
    }
    this.places.length = from * PLACE;
    this.camera = null;
  }

  pick(camera: THREE.Camera, meets: CasterRegionTest | null): number {
    const { places: p, offsets, picked } = this;
    const planes = planesOf(camera);
    picked.length = 0;
    for (let i = 0; i < offsets.length; i += 1) {
      const k = i * PLACE;
      const x = p[k]!, y = p[k + 1]!, z = p[k + 2]!, r = p[k + 3]!;
      if (sphereOutside(planes, x, y, z, r)) continue;
      if (meets === null || meets(sphereAt(x, y, z, r))) picked.push(offsets[i]!);
    }
    this.camera = camera;
    return picked.length;
  }

  private anyMeets(meets: CasterRegionTest): boolean {
    const { places: p } = this;
    for (let k = 0; k < p.length; k += PLACE) if (meets(sphereAt(p[k]!, p[k + 1]!, p[k + 2]!, p[k + 3]!))) return true;
    return false;
  }

  private anyNear({ center: c, radius }: THREE.Sphere): boolean {
    const { places: p } = this;
    for (let k = 0; k < p.length; k += PLACE) {
      const dx = p[k]! - c.x, dy = p[k + 1]! - c.y, dz = p[k + 2]! - c.z, r = p[k + 3]! + radius;
      if (dx * dx + dy * dy + dz * dz <= r * r) return true;
    }
    return false;
  }

  dispose(): void {
    const { mesh } = this;
    setPassCasters(mesh, null);
    setCasterBoundsTest(mesh, null);
    mesh.removeFromParent();
    disposeObjectTree(mesh);
    disposeSharingGeometry(mesh.geometry, []);
  }
}

/** A surface in a shared buffer. */
export interface CastingSurface {
  readonly mesh: THREE.Mesh;
  /** Where it lies in the world. */
  readonly sphere: THREE.Sphere;
}

/** The casters of one world's shared buffers. */
export class GroundCasters {
  private readonly buffers = new Map<CopyGeometryChunk, BufferCaster>();
  private readonly castBy = new Map<CastingSurface, BufferCaster>();

  /** `root`: what the surfaces hang below; `args`: the arguments they are drawn by; `isStatic`: the static maps hold them. */
  constructor(
    private readonly root: THREE.Object3D,
    private readonly args: IndirectStorageBufferAttribute,
    private readonly isStatic: boolean,
  ) {}

  /** The surfaces casting here, and the draws that takes in a map that takes them all (diagnostics). */
  get stats(): { readonly surfaces: number; readonly draws: number } {
    return { surfaces: this.castBy.size, draws: this.buffers.size };
  }

  has(s: CastingSurface): boolean {
    return this.castBy.has(s);
  }

  /**
   * `s`, in `buffer`, casts here from now on, and not by its own mesh: drawn with `material` (which places it by its
   * row) by the arguments at `offset` (bytes).
   */
  cast(s: CastingSurface, buffer: CopyGeometryChunk, material: THREE.Material, offset: number): void {
    let c = this.buffers.get(buffer);
    if (c === undefined) {
      this.buffers.set(buffer, (c = new BufferCaster(buffer.geometry, material, this.args, this.isStatic)));
      this.root.add(c.mesh);
      c.mesh.updateMatrixWorld(true);
    }
    c.set(s, s.sphere, offset);
    this.castBy.set(s, c);
    s.mesh.castShadow = false;
  }

  /** `s` casts by its own mesh again, if it is shown. */
  leave(s: CastingSurface): void {
    const c = this.castBy.get(s);
    if (c === undefined) return;
    this.castBy.delete(s);
    c.delete(s);
    s.mesh.castShadow = true;
    if (c.size > 0) return;
    for (const [buffer, at] of this.buffers) if (at === c) this.buffers.delete(buffer);
    c.dispose();
  }
}
