/**
 * A voxel world's near walls, floors and ceilings drawn carved to their materials' heights, in place of the flat ones.
 *
 * A chunk's surface stays one mesh for everything that reads it (picking, decals, shadows, other cameras). For the
 * view, the ground pool (voxel-ground-pool.ts) leaves the bodies out of the draws of the surfaces picked here, and
 * their faces are drawn from their patches instead: a compute pass splits them by the picture (voxel-relief-pass.ts),
 * and one indirect draw carves them in its vertex stage (voxel-relief-program.ts). Which surfaces those are changes
 * with the pool's lists; how finely they are split, with every frame. Nothing is derived or sent again as the eye moves.
 *
 * A surface is carved whole or drawn flat whole. Beside one drawn flat (a decal lies on it, its patches have not come,
 * the store is full) the carving comes to rest, so the two still meet.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { NO_RELIEF, RELIEF_STEP_PIXELS, reliefFade, VOXEL_SIZE_M, type ReliefPart, type ReliefSettings } from '@thirdlight/voxel';
import type { WebGPURenderer } from 'three/webgpu';

import { disposeSharingGeometry } from './dispose';
import type { N } from './effects-tsl';
import { STAND_INS_KEY } from './first-draws';
import { programRefused } from './node-builds';
import { DECAL_LAYERS_KEY } from './projected-decals';
import type { CullView } from './view-cull';
import { reliefLattices } from './voxel-relief-lattice';
import { ReliefViewNodes } from './voxel-relief-nodes';
import { ReliefPass } from './voxel-relief-pass';
import { LATTICE_ATTRIBUTE, reliefProgram } from './voxel-relief-program';
import { ReliefPatchStore, type ReliefLease } from './voxel-relief-store';
import type { VoxelSurface } from './voxel-surface';

const TSL: N = TSLTyped;

/** Metres past its reach a surface keeps its patches on the GPU, so one at the edge does not send them again and again. */
const KEEP_M = 8;
/** The eye is told to the GPU in steps this fine (metres): a face's corner then has the very same offset to it whichever chunk says where it is. */
const EYE_STEP_M = 1 / 64;

/** A chunk's surface as the carving sees it. */
export interface ReliefSurface {
  readonly mesh: THREE.Mesh;
  /** The chunk. */
  readonly at: readonly [number, number, number];
  /** Its bodies as patches (null: it has bodies whose patches have not come). */
  readonly part: ReliefPart | null;
  /** Its row in the pool's table (−1: the pool does not draw it), and where it stands below the root (metres). */
  row: number;
  readonly place: THREE.Vector3;
  /** Drawn with the pool's others, not by its own mesh. */
  together: boolean;
  lease: ReliefLease | null;
  /** Metres from the eye to its box, as last chosen. */
  away: number;
  /** Its bodies are drawn from their patches. */
  carved: boolean;
}

/** What is carved now (diagnostics). */
export interface VoxelReliefStats {
  readonly ready: boolean;
  /** Surfaces carved, those of them in view, and the patches of these. */
  readonly surfaces: number;
  readonly inView: number;
  readonly patches: number;
  /** Pages of the patch store in use, and GPU bytes held. */
  readonly pages: number;
  readonly gpuBytes: number;
}

/** Chunk (x, y, z) as one number (a world is far less than 2¹⁶ chunks a side). */
export const reliefPlaceKey = (x: number, y: number, z: number): number => ((x + 32768) * 65536 + (y + 32768)) * 65536 + (z + 32768);

const _eye = new THREE.Vector3();

type IndirectGeometry = THREE.BufferGeometry & { indirect: unknown; indirectOffset: number | number[] };

/** The lattices' geometry. Its vertices hold their place in a lattice alone; the attributes the surface's program asks a mesh for are named here and answered by the program. */
function latticeGeometry(lattices: ReturnType<typeof reliefLattices>): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute(LATTICE_ATTRIBUTE, new THREE.BufferAttribute(lattices.places, 2));
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(3), 3));
  g.setIndex(new THREE.BufferAttribute(lattices.indices, 1));
  g.boundingSphere = new THREE.Sphere();
  return g;
}

export class VoxelReliefDraw {
  readonly mesh: THREE.Mesh;
  /** The program, and a geometry it can be built for ahead of its first draw. */
  readonly material: THREE.Material;
  readonly warmGeometry: THREE.BufferGeometry;
  /** Its program was built ahead (the pass's are asked of the renderer). */
  built = false;
  private readonly store = new ReliefPatchStore();
  private readonly view = new ReliefViewNodes();
  private readonly pass: ReliefPass;
  private settings: ReliefSettings = NO_RELIEF;
  /** Everything it draws with is there: surfaces are handed over from the next list on. */
  private ready = false;
  private viewCamera: THREE.Camera | null = null;
  private inView: readonly ReliefSurface[] = [];
  private carved = 0;

  constructor(
    /** What the surfaces hang below. */
    private readonly root: THREE.Object3D,
    private readonly surface: VoxelSurface,
    receiveShadow: boolean,
    renderOrder: number,
  ) {
    const lattices = reliefLattices();
    this.pass = new ReliefPass(surface.shader, surface.groundRows, this.store, this.view, lattices);
    this.material = reliefProgram(surface.shader, surface.groundRows, this.view, {
      nodes: TSL.storage(this.pass.lattices, 'uvec2', this.pass.lattices.count).toReadOnly(),
      patches: TSL.storage(this.store.buffer, 'uvec2', this.store.buffer.count).toReadOnly(),
    });
    this.warmGeometry = latticeGeometry(lattices);
    const geometry = new THREE.BufferGeometry() as IndirectGeometry;
    for (const [name, a] of Object.entries(this.warmGeometry.attributes)) geometry.setAttribute(name, a);
    geometry.setIndex(this.warmGeometry.index);
    geometry.boundingSphere = new THREE.Sphere();
    geometry.indirect = this.pass.args;
    geometry.indirectOffset = this.pass.offsets;
    const mesh = new THREE.Mesh(geometry, this.material);
    mesh.name = 'voxel carved';
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.receiveShadow = receiveShadow;
    mesh.renderOrder = renderOrder;
    // A surface a decal reaches is drawn flat, on its own.
    mesh.userData[DECAL_LAYERS_KEY] = 0;
    mesh.userData[STAND_INS_KEY] = () => this.inView.map((s) => s.mesh);
    // Picking runs against the surfaces themselves.
    mesh.raycast = () => undefined;
    // What is split for the view is no other camera's: those draw the surfaces whole.
    mesh.onBeforeRender = (_renderer, _scene, camera) => {
      geometry.indirectOffset = camera === this.viewCamera ? this.pass.offsets : [];
    };
    root.add(mesh);
    mesh.updateMatrixWorld(true);
    this.mesh = mesh;
  }

  /** Carve as `s` says from now on ({@link NO_RELIEF}: everything is drawn flat); true when that is something else. */
  set(s: ReliefSettings): boolean {
    if (s.n === this.settings.n && s.radius === this.settings.radius) return false;
    this.settings = s;
    return true;
  }

  get on(): boolean {
    return this.ready && this.settings.n > 0 && this.settings.radius > 0;
  }

  /**
   * Which of `surfaces` (by {@link reliefPlaceKey}) are carved from now on: those within reach of `eye` (world metres)
   * wherever it goes within `slackM` of there, the nearest first where the store has no room for all.
   */
  choose(surfaces: ReadonlyMap<number, ReliefSurface>, eye: ArrayLike<number>, slackM: number): void {
    const at = this.root.worldToLocal(_eye.set(eye[0]!, eye[1]!, eye[2]!));
    const reach = this.on ? reliefFade(this.settings.radius).end * VOXEL_SIZE_M + slackM : 0;
    const edge = (this.surface.shader.layout.side - 2 * this.surface.shader.layout.border) * this.surface.shader.layout.cellMetres;
    const near: ReliefSurface[] = [];
    for (const s of surfaces.values()) {
      const out = (a: 'x' | 'y' | 'z'): number => Math.max(s.place[a] - at[a], 0, at[a] - s.place[a] - edge);
      s.away = Math.hypot(out('x'), out('y'), out('z'));
      s.carved = false;
      if (s.away < reach) {
        if (s.part !== null && s.part.patches.length > 0 && s.together && s.row >= 0) near.push(s);
      } else if (reach === 0 || s.away > reach + KEEP_M) this.drop(s);
    }
    near.sort((a, b) => a.away - b.away);
    for (const s of near) {
      s.lease ??= this.store.take(s.part!.patches) ?? this.makeRoom(surfaces, s);
      s.carved = s.lease !== null;
    }
    this.carved = 0;
    const rows = this.surface.groundRows;
    for (const s of near) {
      if (!s.carved) continue;
      this.carved++;
      const [x, y, z] = s.at;
      let flat = 0;
      for (let k = 0; k < 27; k++) {
        const n = surfaces.get(reliefPlaceKey(x + (k % 3) - 1, y + (Math.floor(k / 3) % 3) - 1, z + Math.floor(k / 9) - 1));
        // One past the reach is met by carving that has faded out.
        if (n !== undefined && !n.carved && n.away < reach && (n.part === null || n.part.patches.length > 0)) flat |= 1 << k;
      }
      rows.setFlat(s.row, flat);
    }
  }

  /** The carved surfaces to draw for the view from now on: its camera is `camera`. */
  list(inView: readonly ReliefSurface[], camera: THREE.Camera): void {
    this.inView = inView;
    this.viewCamera = camera;
    this.mesh.visible = inView.length > 0;
    this.pass.list(inView.map((s) => ({ lease: s.lease!, row: s.row })));
  }

  /**
   * Split the listed surfaces for this frame's view, `heightPx` pixels high; true when what it draws with came or was
   * lost, so the lists have to be made again.
   */
  frame(renderer: WebGPURenderer, view: CullView, heightPx: number): boolean {
    const asked = this.settings.n > 0 && this.settings.radius > 0;
    const ready = asked && this.built && !programRefused(this.material as THREE.Material) && this.pass.ready(renderer);
    if (ready !== this.ready) {
      this.ready = ready;
      return true;
    }
    if (!ready || view.camera === null) return false;
    const eye = this.root.worldToLocal(_eye.set(view.eye[0]!, view.eye[1]!, view.eye[2]!));
    eye.set(Math.round(eye.x / EYE_STEP_M) * EYE_STEP_M, Math.round(eye.y / EYE_STEP_M) * EYE_STEP_M, Math.round(eye.z / EYE_STEP_M) * EYE_STEP_M);
    this.view.set(eye, view.camera, heightPx, this.settings, RELIEF_STEP_PIXELS / this.settings.n, this.surface.reliefDepthM);
    this.pass.run(renderer, view, this.root, eye);
    return false;
  }

  /** `s` went, or is drawn flat for good: its patches' room is free. */
  drop(s: ReliefSurface): void {
    if (s.lease === null) return;
    this.store.give(s.lease);
    s.lease = null;
    s.carved = false;
  }

  stats(): VoxelReliefStats {
    return { ready: this.on, surfaces: this.carved, inView: this.inView.length, patches: this.inView.reduce((n, s) => n + (s.lease?.patches ?? 0), 0), pages: this.store.used, gpuBytes: this.store.buffer.array.byteLength + this.pass.bytes };
  }

  /** The triangles the carved faces took in the last frame (read back from the GPU: for a measuring run). */
  async triangles(renderer: WebGPURenderer): Promise<number> {
    if (!this.mesh.visible) return 0;
    const args = new Uint32Array(await renderer.getArrayBufferAsync(this.pass.args));
    return this.pass.offsets.reduce((sum, o) => {
      const [indices, lattices] = args.subarray(o / Uint32Array.BYTES_PER_ELEMENT);
      return sum + (indices! / 3) * lattices!;
    }, 0);
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.material.dispose();
    disposeSharingGeometry(this.warmGeometry, []);
    disposeSharingGeometry(this.mesh.geometry, [this.warmGeometry.getAttribute(LATTICE_ATTRIBUTE), this.warmGeometry.index!]);
    this.pass.dispose();
    this.store.dispose();
  }

  /** Room for `s` from surfaces farther off (null: there is not enough). */
  private makeRoom(surfaces: ReadonlyMap<number, ReliefSurface>, s: ReliefSurface): ReliefLease | null {
    const far = [...surfaces.values()].filter((o) => o.lease !== null && !o.carved && o.away > s.away).sort((a, b) => b.away - a.away);
    for (const o of far) {
      this.drop(o);
      const lease = this.store.take(s.part!.patches);
      if (lease !== null) return lease;
    }
    return null;
  }
}
