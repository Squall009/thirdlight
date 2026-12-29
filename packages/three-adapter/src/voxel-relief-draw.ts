/**
 * A voxel world's near walls, floors and ceilings drawn carved to their materials' heights, in place of the flat ones.
 *
 * A chunk's surface stays one mesh for everything that reads it (picking, decals, shadows, other cameras). For the
 * view, the ground pool (voxel-ground-pool.ts) leaves the bodies out of the draws of the surfaces picked here, and
 * their faces are drawn from their patches instead: a compute pass splits them by the picture (voxel-relief-pass.ts),
 * and one indirect draw carves them in its vertex stage (voxel-relief-program.ts). Which surfaces those are changes
 * with the pool's lists; how finely they are split, with every frame. Nothing is derived or sent again as the eye moves.
 *
 * A surface is carved whole or drawn flat whole. Beside one drawn flat (something must find it as it is, its patches
 * have not come, the store is full) the carving comes to rest, so the two still meet.
 *
 * Decals lie on carved faces as on flat ones: while one reaches a surface in view, this draw takes them as any other
 * receiver does. What else such a surface has (terrain, sloped blocks) its own mesh draws, for the shared draw takes none.
 *
 * What is carved is decided once for all the pictures of a split screen, by the eye nearest to it. Each picture's faces
 * are split apart, for its own eye and size.
 *
 * The surfaces of the world's structure grids are carved with its own, in the same draw, each in the frame of its grid
 * (voxel-relief-grid.ts). Those draw themselves and are in no shared draw. Whatever draws itself and is carved leaves its
 * bodies out of its own draw.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { NO_RELIEF, RELIEF_STEP_PIXELS, reliefFade, VOXEL_SIZE_M, type ReliefPart, type ReliefSettings } from '@thirdlight/voxel';
import type { WebGPURenderer } from 'three/webgpu';

import { disposeSharingGeometry } from './dispose';
import { choosesWhatIsDrawn, NO_AFTER_RENDER, NO_BEFORE_RENDER } from './draw-hooks';
import type { N } from './effects-tsl';
import { mayBeLeftOut, STAND_INS_KEY } from './first-draws';
import { drawnLive, programRefused } from './node-builds';
import { DECAL_LAYERS_KEY, DRAWS_SURFACES_KEY, objectDecalLayers } from './projected-decals';
import { EYE, type CullView } from './view-cull';
import { keepFromOcclusion, KEPT_AS_CUT } from './view-hidden';
import { GROUND_FRAMES } from './voxel-ground-rows';
import type { SurfaceBodies } from './voxel-relief-grid';
import { reliefLattices } from './voxel-relief-lattice';
import { ReliefViewNodes, type FrameStand } from './voxel-relief-nodes';
import { ReliefPass } from './voxel-relief-pass';
import { LATTICE_ATTRIBUTE, reliefProgram } from './voxel-relief-program';
import { ReliefPatchStore, type ReliefLease } from './voxel-relief-store';
import { VOXEL_SURFACE_KEY, type VoxelSurface, type VoxelSurfaceObject } from './voxel-surface';

const TSL: N = TSLTyped;

/** Metres past its reach a surface keeps its patches on the GPU, so one at the edge does not send them again and again. */
const KEEP_M = 8;

/** Why a surface is not drawn with all the others: something has to find it `whole` and flat, as a draw of its own, or decals leave `marks` on it (null: it is). */
export type OwnReason = 'whole' | 'marks' | null;

/** A chunk's surface as the carving sees it. */
export interface ReliefSurface {
  readonly mesh: THREE.Mesh;
  /** The chunk. */
  readonly at: readonly [number, number, number];
  /** Its bodies as patches (null: it has bodies whose patches have not come). */
  readonly part: ReliefPart | null;
  /** It always draws itself, and has a row only while its patches are on the GPU (else the pool draws it where it need not, by the row it gave it). */
  readonly own: boolean;
  /** Whether decals lie on it now or something must find it whole, or that no picture shows it (`hidden`). It may be carved unless it is that or must be `whole`. */
  readonly now: () => OwnReason | 'hidden';
  /** Whether the view draws it by its own mesh, all of it that is not carved. */
  readonly alone: () => boolean;
  /** In the world. */
  readonly sphere: THREE.Sphere;
  /** Its row in the world's table (−1: none), and where it stands in its frame (metres). */
  row: number;
  readonly place: THREE.Vector3;
  lease: ReliefLease | null;
  /** Metres from the nearest eye to its box, as last chosen. */
  away: number;
  /** Its bodies are drawn from their patches. */
  carved: boolean;
  /** Its own mesh leaves them out of the pictures they are carved in. */
  cut: boolean;
}

export function reliefSurface(mesh: THREE.Mesh, bodies: SurfaceBodies, own: boolean, now: () => OwnReason | 'hidden', alone: () => boolean = () => own): ReliefSurface {
  return { mesh, at: bodies.at, part: bodies.part, own, now, alone, sphere: new THREE.Sphere(), row: -1, place: new THREE.Vector3(), lease: null, away: 0, carved: false, cut: false };
}

/** The surfaces that stand in one frame: a world's own, or those of a structure grid in it. */
export interface ReliefFrame {
  /** What they hang below. */
  readonly root: THREE.Object3D;
  /** By {@link reliefPlaceKey}. */
  readonly surfaces: ReadonlyMap<number, ReliefSurface>;
}

/** A picture as the carving sees it. */
export interface ReliefLines {
  /** Its height in pixels. */
  readonly lines: number;
}

/** What is carved now (diagnostics). */
export interface VoxelReliefStats {
  readonly ready: boolean;
  /** Surfaces carved, those of them in view (in each picture), and the patches of these. */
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
const _stand = new THREE.Matrix4();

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
  /** The surfaces whose patches are on the GPU. */
  private readonly held = new Set<ReliefSurface>();
  /** The surfaces within reach, and what each said ({@link ReliefSurface.now}) as last chosen. */
  private readonly reached = new Map<ReliefSurface, OwnReason | 'hidden'>();
  /** The frames the carved ones stand in, by number (the world's own, then grids'), and where each grid stood when last drawn. */
  private frames: readonly ReliefFrame[] = [];
  private stood: ReadonlyMap<ReliefFrame, FrameStand> = new Map();
  /** The pictures it is drawn in: their cameras, and the carved surfaces each has in view. */
  private cameras: readonly THREE.Camera[] = [];
  private inView: readonly (readonly ReliefSurface[])[] = [];

  constructor(
    /** What the world's own surfaces hang below (it is not turned). */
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
    geometry.indirectOffset = [];
    const mesh = new THREE.Mesh(geometry, this.material);
    mesh.name = 'voxel carved';
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.receiveShadow = receiveShadow;
    mesh.renderOrder = renderOrder;
    // (One that draws itself does so whole where this may be left out.)
    mesh.userData[STAND_INS_KEY] = () => new Set(this.inView.flatMap((list) => list.filter((s) => !s.cut).map((s) => s.mesh)));
    mesh.userData[DRAWS_SURFACES_KEY] = true;
    mesh.userData[DECAL_LAYERS_KEY] = 0;
    // Picking runs against the surfaces themselves.
    mesh.raycast = () => undefined;
    // What is split for the pictures is no other camera's: those draw the surfaces whole.
    mesh.onBeforeRender = (_renderer, _scene, camera) => {
      const k = this.cameras.indexOf(camera);
      const shown = k >= 0 && this.pass.draws(k);
      geometry.indirectOffset = shown ? this.pass.offsets[k]! : [];
      if (shown) this.view.show(k);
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

  /** Whether anything is to be carved. */
  get asked(): boolean {
    return this.settings.n > 0 && this.settings.radius > 0;
  }

  get on(): boolean {
    return this.ready && this.asked;
  }

  /** It is to carve and its program is there: what it waits for are the pass's, which are asked for in each frame. */
  get starting(): boolean {
    return this.asked && this.built && !this.ready && !programRefused(this.material);
  }

  /** Whether one of the surfaces within reach says something else now than when they were chosen: it may be carved, or may not, or decals came to it or left. */
  get outdated(): boolean {
    for (const [s, said] of this.reached) if (s.now() !== said) return true;
    return false;
  }

  /** Whether a live frame of `scene` may have to do without it, for want of its program: the flat bodies are drawn then. */
  mayBeMissing(scene: THREE.Object3D): boolean {
    return mayBeLeftOut(scene, this.mesh);
  }

  /**
   * Which of the surfaces of `frames` (the world's own first) are carved from now on: those within reach of an eye of
   * `view` wherever that goes within the view's guard, the nearest first where there is no room for all.
   */
  choose(frames: readonly ReliefFrame[], view: CullView): void {
    const reach = this.on ? reliefFade(this.settings.radius).end * VOXEL_SIZE_M + view.guardM : 0;
    const near = this.reachedOf(reach > 0 ? frames : [], view, reach);
    for (const s of this.held) if (reach === 0 || s.away > reach + KEEP_M) this.drop(s);
    const numbers = new Map<ReliefFrame, number>([[frames[0]!, 0]]);
    const carved = new Map<ReliefSurface, ReliefFrame>();
    for (const [s, frame] of near) {
      if (!numbers.has(frame) && numbers.size === GROUND_FRAMES) continue;
      if (!this.hold(s, carved)) continue;
      carved.set(s, frame);
      if (!numbers.has(frame)) numbers.set(frame, numbers.size);
    }
    for (const s of this.held) this.carve(s, carved.has(s));
    this.frames = [...numbers.keys()];
    const rows = this.surface.groundRows;
    for (const [s, frame] of carved) {
      const [x, y, z] = s.at;
      let flat = 0;
      for (let k = 0; k < 27; k++) {
        const n = frame.surfaces.get(reliefPlaceKey(x + (k % 3) - 1, y + (Math.floor(k / 3) % 3) - 1, z + Math.floor(k / 9) - 1));
        // One past the reach is met by carving that has faded out.
        if (n !== undefined && !n.carved && n.away < reach && (n.part === null || n.part.patches.length > 0)) flat |= 1 << k;
      }
      rows.setCarved(s.row, flat, numbers.get(frame)!);
    }
  }

  /** The surfaces of `frames` that may be carved and are nearer than `reach` to an eye of `view`, the nearest first, each with its frame. */
  private reachedOf(frames: readonly ReliefFrame[], view: CullView, reach: number): [ReliefSurface, ReliefFrame][] {
    const near: [ReliefSurface, ReliefFrame][] = [];
    const { side, border, cellMetres } = this.surface.shader.layout;
    const edge = (side - 2 * border) * cellMetres;
    this.reached.clear();
    for (const frame of frames) {
      const eyes = Array.from({ length: view.eyeCount }, (_, k) => eyeIn(frame.root, view, k, new THREE.Vector3()));
      for (const s of frame.surfaces.values()) {
        s.away = Infinity;
        for (const at of eyes) {
          const out = (a: 'x' | 'y' | 'z'): number => Math.max(s.place[a] - at[a], 0, at[a] - s.place[a] - edge);
          s.away = Math.min(s.away, Math.hypot(out('x'), out('y'), out('z')));
        }
        if (s.away >= reach) continue;
        const now = s.now();
        this.reached.set(s, now);
        if (now !== 'hidden' && now !== 'whole' && s.part !== null && s.part.patches.length > 0) near.push([s, frame]);
      }
    }
    return near.sort((a, b) => a[0].away - b[0].away);
  }

  /** The carved surfaces to draw from now on, for the picture of each of `cameras`. */
  list(inView: readonly (readonly ReliefSurface[])[], cameras: readonly THREE.Camera[]): void {
    this.inView = inView;
    this.cameras = cameras;
    this.pass.list(inView);
    this.mesh.visible = inView.some((_, k) => this.pass.draws(k));
    // It takes the decals that reach the surfaces in view (all of them are in the same layers); without any its pixels look for none.
    const marked = inView.flat().filter((s) => s.now() === 'marks');
    const reach = this.mesh.geometry.boundingSphere!.makeEmpty();
    for (const s of marked) reach.union(s.sphere);
    reach.applyMatrix4(_stand.copy(this.mesh.matrixWorld).invert());
    this.mesh.userData[DECAL_LAYERS_KEY] = marked.length > 0 ? objectDecalLayers(marked[0]!.mesh) : 0;
  }

  /**
   * Split the listed surfaces for this frame, for each picture of `view` in turn (`pictures`: the same ones); true when
   * what it draws with came or was lost, so the lists have to be made again.
   */
  frame(renderer: WebGPURenderer, view: CullView, pictures: readonly ReliefLines[]): boolean {
    const ready = this.asked && this.built && !programRefused(this.material as THREE.Material) && this.pass.ready(renderer);
    if (ready !== this.ready) {
      this.ready = ready;
      return true;
    }
    if (!ready || view.camera === null) return false;
    this.view.set(this.settings, RELIEF_STEP_PIXELS / this.settings.n, this.surface.reliefDepthM);
    this.stand();
    for (let k = 0; k < Math.min(this.cameras.length, view.count); k++) {
      this.frames.forEach((f, i) => this.view.seat(k, i, eyeIn(f.root, view, k, _eye)));
      this.view.look(k, view.cameraOf(k)!, pictures[k]?.lines ?? 1);
      this.pass.run(renderer, view, k, this.root);
    }
    return false;
  }

  /** The grids stand where their roots are now, and stood where they were last drawn. */
  private stand(): void {
    const grids = this.frames.slice(1).map((frame) => {
      const now = standOf(this.root, frame.root);
      return { frame, now, was: this.stood.get(frame) ?? now };
    });
    this.stood = new Map(grids.map(({ frame, now }) => [frame, now]));
    this.view.stand(grids);
  }

  /** `s` is drawn flat until the surfaces are chosen again. */
  flatten(s: ReliefSurface): void {
    this.carve(s, false);
  }

  /** `s` went, or is drawn flat for good: its patches' room is free. */
  drop(s: ReliefSurface): void {
    if (s.lease === null) return;
    this.carve(s, false);
    this.store.give(s.lease);
    s.lease = null;
    this.held.delete(s);
    if (!s.own) return;
    this.surface.groundRows.give(s.row);
    s.row = -1;
  }

  /** Whether `s` has what it is carved from: its patches on the GPU and a row. `kept`: those that keep their room. */
  private hold(s: ReliefSurface, kept: ReadonlyMap<ReliefSurface, unknown>): boolean {
    if (s.lease === null) {
      const row = s.own ? this.surface.groundRows.take() : s.row;
      const lease = row < 0 ? null : (this.store.take(s.part!.patches) ?? this.makeRoom(s, kept));
      if (lease === null) {
        if (s.own && row >= 0) this.surface.groundRows.give(row);
        return false;
      }
      s.row = row;
      s.lease = lease;
      this.held.add(s);
    }
    if (s.own) this.surface.groundRows.write(s.row, s.mesh.userData[VOXEL_SURFACE_KEY] as VoxelSurfaceObject, s.place);
    return true;
  }

  /** `s` is carved from now on, or drawn flat. Where it draws itself, it leaves its bodies out of the pictures they are carved in. */
  private carve(s: ReliefSurface, on: boolean): void {
    s.carved = on;
    const cut = on && s.alone();
    if (s.cut === cut) return;
    s.cut = cut;
    const { mesh } = s;
    const { geometry } = mesh;
    keepFromOcclusion(mesh, cut, KEPT_AS_CUT);
    mesh.onBeforeRender = !cut
      ? NO_BEFORE_RENDER
      : choosesWhatIsDrawn((renderer, scene, camera) => {
          if (!this.cameras.includes(camera) || (drawnLive(renderer, scene, camera) && this.mayBeMissing(scene))) return;
          const { count } = geometry.index!;
          const rest = count - s.part!.bodyIndices;
          // A range past the end is no draw at all; one of nothing would be, and WebGPU warns of it.
          geometry.setDrawRange(rest > 0 ? 0 : count + 1, rest);
        });
    // Everything else that reads or draws it takes all of it.
    mesh.onAfterRender = !cut ? NO_AFTER_RENDER : choosesWhatIsDrawn(() => geometry.setDrawRange(0, Infinity));
  }

  stats(): VoxelReliefStats {
    const inView = this.inView.flat();
    return { ready: this.on, surfaces: [...this.held].filter((s) => s.carved).length, inView: inView.length, patches: inView.reduce((n, s) => n + (s.lease?.patches ?? 0), 0), pages: this.store.used, gpuBytes: this.store.buffer.array.byteLength + this.pass.bytes };
  }

  /** The triangles the carved faces took in the last frame (read back from the GPU: for a measuring run). */
  async triangles(renderer: WebGPURenderer): Promise<number> {
    if (!this.mesh.visible) return 0;
    const args = new Uint32Array(await renderer.getArrayBufferAsync(this.pass.args));
    return this.pass.offsets.filter((_, k) => this.pass.draws(k)).flat().reduce((sum, o) => {
      const [indices, lattices] = args.subarray(o / Uint32Array.BYTES_PER_ELEMENT);
      return sum + (indices! / 3) * lattices!;
    }, 0);
  }

  dispose(): void {
    for (const s of this.held) this.drop(s);
    this.mesh.removeFromParent();
    this.material.dispose();
    disposeSharingGeometry(this.warmGeometry, []);
    disposeSharingGeometry(this.mesh.geometry, [this.warmGeometry.getAttribute(LATTICE_ATTRIBUTE), this.warmGeometry.index!]);
    this.pass.dispose();
    this.store.dispose();
  }

  /** Room for the patches of `s` from surfaces farther off, but none of `kept` (null: there is not enough). */
  private makeRoom(s: ReliefSurface, kept: ReadonlyMap<ReliefSurface, unknown>): ReliefLease | null {
    const far = [...this.held].filter((o) => !kept.has(o) && o.away > s.away).sort((a, b) => b.away - a.away);
    for (const o of far) {
      this.drop(o);
      const lease = this.store.take(s.part!.patches);
      if (lease !== null) return lease;
    }
    return null;
  }
}

/** Where the view's eye number `k` is below `root` (metres). */
function eyeIn(root: THREE.Object3D, view: CullView, k: number, out: THREE.Vector3): THREE.Vector3 {
  return root.worldToLocal(out.fromArray(view.eyes, k * EYE));
}

/** Where a grid's root stands below its world's. */
function standOf(world: THREE.Object3D, grid: THREE.Object3D): FrameStand {
  const e = _stand.copy(world.matrixWorld).invert().multiply(grid.matrixWorld).elements;
  return { x: e[12]!, y: e[13]!, z: e[14]!, cos: e[0]!, sin: e[8]! };
}
