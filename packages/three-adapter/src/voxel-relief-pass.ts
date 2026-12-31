/**
 * The pass that splits the faces near the eye: for every patch of the surfaces it is given it leaves out those the
 * view cannot show, picks how finely each edge and the inside is split by how much of the picture they take and how
 * deep their material is (voxel-relief-shape.ts), and lists the lattices to draw, by level, for one indirect draw
 * (voxel-relief-draw.ts). A second, one-workgroup pass turns the counts into the draw's arguments.
 *
 * Each picture of a split screen has a run, a stretch of the lists and arguments of its own. The structure grids'
 * surfaces are split in the same run: a patch is looked at in its own grid's metres, by the eye as it is there.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { RELIEF_EDGE, VOXEL_SIZE_M } from '@thirdlight/voxel';
import { IndirectStorageBufferAttribute, StorageBufferAttribute, type WebGPURenderer } from 'three/webgpu';

import { dropPass, passesReady, type ComputePass } from './compute-passes';
import { liveRenderers, releaseStorage } from './dispose';
import type { N } from './effects-tsl';
import { MOST_VIEWS, PLANES, type CullView } from './view-cull';
import { GROUND_ROWS, type GroundRows } from './voxel-ground-rows';
import type { ReliefLattices } from './voxel-relief-lattice';
import { cellDepth, EYE_STEP_M, faceOf, LATTICE_PATCH_BITS, packLattice, TSL_RELIEF_OPS as o, type FaceNodes, type ReliefViewNodes } from './voxel-relief-nodes';
import { RELIEF_MAX_LEVEL, RELIEF_MESH_LEVEL, reliefLevel } from './voxel-relief-shape';
import { RELIEF_PAGE_PATCHES, RELIEF_PAGES, type ReliefLease, type ReliefPatchStore } from './voxel-relief-store';
import type { VoxelSurfaceShader } from './voxel-surface';

const TSL: N = TSLTyped;
const { Fn, If, Loop, float, select, uint, vec3 } = TSL;

const WORKGROUP = 64;
const LEVELS = RELIEF_MESH_LEVEL + 1;
/**
 * Lattices the lists have room for, by level: the pictures' together, which show no more between them than one as large
 * as they are. A face past them is not drawn, so they hold far more than a view does: the coarse ones the faces in view
 * of every surface in reach, the fine ones many times the triangles a frame can afford.
 */
const LIST_ROOM = [131072, 65536, 65536, 32768, 16384, 16384] as const;
const LIST_START = LIST_ROOM.map((_, k) => LIST_ROOM.slice(0, k).reduce((a, b) => a + b, 0));
const LISTED = LIST_ROOM.reduce((a, b) => a + b, 0);
/** An indexed indirect draw's arguments. */
const ARGS = 5;

/** A page to look at: its number, its surface's row, how many patches past the first it holds. */
const PAGE_BITS = Math.log2(RELIEF_PAGES);
const ROW_BITS = Math.log2(GROUND_ROWS);

/** Half the diagonal of a face: the sphere round it before it is carved. */
const FACE_RADIUS_M = (VOXEL_SIZE_M * Math.SQRT2) / 2;

const _eye = new THREE.Vector3();

/** The value of `of` at a level (a node). */
const byLevel = (level: N, of: readonly number[]): N => of.slice(1).reduce((rest: N, v, k) => select(level.greaterThanEqual(uint(k + 1)), uint(v), rest), uint(of[0]!));

/** A face's levels: its edges' and its own, the finest of them. */
function levelsOf(s: VoxelSurfaceShader, face: FaceNodes, slot: N, view: ReliefViewNodes, corner: N): { level: N; edges: N[] } {
  const [u, v] = face.across;
  const own = cellDepth(s, slot, face.cell, face.look).toVar();
  const half = VOXEL_SIZE_M / 2;
  const levelAt = (kind: N, at: N, depth: N): N => reliefLevel(o, view.split, kind, TSL.length(corner.add(at)), depth);
  const top = levelAt(float(RELIEF_EDGE.flat), u.add(v).mul(half), own).toVar();
  const edges = face.edges.map((kind, k) => {
    const [b, along, axis] = k < 2 ? [u, v, face.axes[0]] : [v, u, face.axes[1]];
    const side = (k & 1) * 2 - 1;
    const level = float(0).toVar();
    // An edge that stays is one line: nothing is read for it.
    If(kind.lessThan(RELIEF_EDGE.stays - 0.5), () => {
      const flat = kind.lessThan(RELIEF_EDGE.flat + 0.5);
      const up = kind.lessThan(RELIEF_EDGE.creaseUp + 0.5);
      // The other face at it: the next cell's where the plane goes on; round a corner this cell's own, in one the cell's that stands before it.
      const round = side > 0 ? up : up.not();
      const beside = b.mul(side);
      const cell = face.cell.add(select(flat, beside, select(round, vec3(0), beside.add(face.normal))));
      const look = select(flat, face.look, axis.mul(uint(2)).add(select(up, uint(1), uint(0))));
      const depth = cellDepth(s, slot, cell, look);
      level.assign(levelAt(kind, b.mul((k & 1) * VOXEL_SIZE_M).add(along.mul(half)), TSL.max(own, depth)));
    });
    top.assign(TSL.max(top, level));
    return level;
  });
  return { level: top, edges };
}

export class ReliefPass {
  /** The lattices to draw (two words each), and the arguments that draw them: a picture's after another's, a level after another. */
  readonly lattices = new StorageBufferAttribute(new Uint32Array(LISTED * 2), 2);
  readonly args: IndirectStorageBufferAttribute;
  /** Where each level's arguments start (bytes), by picture. */
  readonly offsets: readonly number[][] = Array.from({ length: MOST_VIEWS }, (_, k) => LIST_ROOM.map((_room, level) => (k * LEVELS + level) * ARGS * Uint32Array.BYTES_PER_ELEMENT));
  private readonly pages = new StorageBufferAttribute(new Uint32Array(MOST_VIEWS * RELIEF_PAGES), 1);
  private readonly tally = new StorageBufferAttribute(new Uint32Array(LEVELS), 1);
  /** The picture the run is for, and how many there are. */
  private readonly picture = TSL.uniform(0, 'uint');
  private readonly pictures = TSL.uniform(1, 'uint');
  private readonly planes = TSL.uniformArray(Array.from({ length: 6 }, () => new THREE.Vector4()));
  /** How far behind its plane the eye may be and still see into a face's joints (no end without perspective: every face is tried). */
  private readonly behind = TSL.uniform(0);
  private readonly split: ComputePass & { dispatchSize: number[] };
  private readonly write: ComputePass;
  /** The pages each picture has to look at. */
  private readonly counts: number[] = [];

  constructor(
    surface: VoxelSurfaceShader,
    rows: GroundRows,
    private readonly store: ReliefPatchStore,
    private readonly view: ReliefViewNodes,
    meshes: ReliefLattices,
  ) {
    this.args = new IndirectStorageBufferAttribute(new Uint32Array(this.offsets.flatMap(() => meshes.levels.flatMap((m) => [m.indexCount, 0, m.firstIndex, m.baseVertex, 0]))), 1);
    this.split = this.splitPass(surface, rows);
    this.write = this.writePass();
  }

  /** Which surfaces' faces to split for each picture from now on: their patches, and the rows they are drawn by. */
  list(pictures: ReadonlyArray<ReadonlyArray<{ readonly lease: ReliefLease | null; readonly row: number }>>): void {
    const t = this.pages.array as Uint32Array;
    this.counts.length = 0;
    pictures.forEach((surfaces, picture) => {
      const from = picture * RELIEF_PAGES;
      let n = 0;
      for (const { lease, row } of surfaces) lease?.pages.forEach((page, k) => {
        const held = Math.min(RELIEF_PAGE_PATCHES, lease.patches - k * RELIEF_PAGE_PATCHES);
        t[from + n++] = (page | (row << PAGE_BITS) | ((held - 1) << (PAGE_BITS + ROW_BITS))) >>> 0;
      });
      this.counts.push(n);
      if (n === 0) return;
      this.pages.addUpdateRange(from, n);
      this.pages.needsUpdate = true;
    });
  }

  /** Whether picture `k` has anything to draw. */
  draws(k: number): boolean {
    return (this.counts[k] ?? 0) > 0;
  }

  /** Whether both programs are built; if not they are being, beside the frames. */
  ready(renderer: object): boolean {
    return passesReady(renderer, [this.split, this.write]);
  }

  /** Split for picture `k` of `view`, as the program is told of it; `root`: what the surfaces hang below. Nothing is listed: nothing is drawn, nor done here. */
  run(renderer: WebGPURenderer, view: CullView, k: number, root: THREE.Object3D): void {
    if (!this.draws(k)) return;
    this.view.show(k);
    this.picture.value = k;
    this.pictures.value = this.counts.length;
    const eye = this.view.eyeOf(k, _eye);
    const m = root.matrixWorld.elements;
    const planes = view.planes.subarray(k * PLANES, (k + 1) * PLANES);
    const out = this.planes.array as THREE.Vector4[];
    const x = m[0]! * eye.x + m[4]! * eye.y + m[8]! * eye.z + m[12]!;
    const y = m[1]! * eye.x + m[5]! * eye.y + m[9]! * eye.z + m[13]!;
    const z = m[2]! * eye.x + m[6]! * eye.y + m[10]! * eye.z + m[14]!;
    for (let i = 0; i < 6; i++) {
      const [a, b, c, d] = [planes[i * 4]!, planes[i * 4 + 1]!, planes[i * 4 + 2]!, planes[i * 4 + 3]!];
      // Turned as the root is and measured from the eye.
      out[i]!.set(m[0]! * a + m[1]! * b + m[2]! * c, m[4]! * a + m[5]! * b + m[6]! * c, m[8]! * a + m[9]! * b + m[10]! * c, a * x + b * y + c * z + d);
    }
    const perspective = view.cameraOf(k)?.projectionMatrix.elements[11] !== 0;
    this.behind.value = perspective ? (this.view.deepest.value as number) : 1e9;
    this.split.dispatchSize = [(this.counts[k]! * RELIEF_PAGE_PATCHES) / WORKGROUP, 1, 1];
    void renderer.compute([this.split, this.write] as Parameters<WebGPURenderer['compute']>[0]);
  }

  get bytes(): number {
    return [this.lattices, this.args, this.pages, this.tally].reduce((sum, a) => sum + a.array.byteLength, 0);
  }

  dispose(): void {
    dropPass(this.split);
    dropPass(this.write);
    for (const r of liveRenderers()) releaseStorage(r, [this.lattices, this.args, this.pages, this.tally]);
  }

  /** The room a picture has in a level's list, and where it starts. */
  private stretch(level: N): { readonly room: N; readonly start: N } {
    const room = byLevel(level, LIST_ROOM).div(this.pictures).toVar();
    return { room, start: byLevel(level, LIST_START).add(this.picture.mul(room)).toVar() };
  }

  private splitPass(surface: VoxelSurfaceShader, rows: GroundRows): ComputePass & { dispatchSize: number[] } {
    const patches: N = TSL.storage(this.store.buffer, 'uvec2', this.store.buffer.count).toReadOnly();
    const pages: N = TSL.storage(this.pages, 'uint', this.pages.count).toReadOnly();
    const lattices: N = TSL.storage(this.lattices, 'uvec2', LISTED);
    const tally: N = TSL.storage(this.tally, 'uint', LEVELS).toAtomic();
    const { view } = this;

    /** Whether what lies round `centre` (metres from the eye, the way the root is turned) may be in the picture. */
    const inView = (centre: N, radius: N): N => {
      const seen = TSL.bool(true).toVar();
      // (Each frame's eye is rounded on its own.)
      const least = radius.add(EYE_STEP_M).negate().toVar();
      for (let p = 0; p < 6; p += 1) {
        const plane = this.planes.element(p);
        seen.assign(seen.and(plane.xyz.dot(centre).add(plane.w).greaterThanEqual(least)));
      }
      return seen;
    };

    return Fn(() => {
      const at = TSL.workgroupId.x.mul(WORKGROUP).add(TSL.localId.x).toVar();
      const page = pages.element(this.picture.mul(uint(RELIEF_PAGES)).add(at.div(uint(RELIEF_PAGE_PATCHES)))).toVar();
      const k = at.mod(uint(RELIEF_PAGE_PATCHES)).toVar();
      If(k.lessThanEqual(page.shiftRight(uint(PAGE_BITS + ROW_BITS))), () => {
        const patch = page.bitAnd(uint(RELIEF_PAGES - 1)).mul(uint(RELIEF_PAGE_PATCHES)).add(k).toVar();
        const row = page.shiftRight(uint(PAGE_BITS)).bitAnd(uint(GROUND_ROWS - 1)).toVar();
        const face = faceOf(patches.element(patch).toVar());
        const { slot, place, frame: number } = rows.carvedAt(row);
        const frame = view.frame(number);
        const corner = place.add(face.corner).sub(frame.eye).toVar();
        const shown = (from: N, radius: N): N => inView(frame.turned(from.toVar()).toVar(), radius);
        const [u, v] = face.across;
        // A point goes at most this far: as deep along all three axes.
        const reach = view.deepest.mul(Math.sqrt(3)).toVar();
        // Seen from behind only as deep as a joint is.
        If(corner.dot(face.normal).lessThan(this.behind).and(shown(corner.add(u.add(v).mul(VOXEL_SIZE_M / 2)), reach.add(FACE_RADIUS_M))), () => {
          const own = float(0).toVar();
          const edges = [0, 1, 2, 3].map(() => float(0).toVar());
          If(face.still.not(), () => {
            const found = levelsOf(surface, face, slot, view, corner);
            own.assign(found.level);
            found.edges.forEach((e, i) => edges[i].assign(e));
          });
          const level = uint(own).toVar();
          const mesh = TSL.min(level, uint(RELIEF_MESH_LEVEL)).toVar();
          const { room, start } = this.stretch(mesh);
          /** The face's lattices along each axis: one, or as many as a level past the finest mesh needs. */
          const n = uint(1).shiftLeft(level.sub(mesh)).toVar();
          const size = float(VOXEL_SIZE_M).div(float(n)).toVar();
          const radius = reach.add(float(FACE_RADIUS_M).div(float(n))).toVar();
          Loop({ start: uint(0), end: n.mul(n), type: 'uint', condition: '<', name: 'part' }, ({ part }: { part: N }) => {
            const i = part.mod(n).toVar();
            const j = part.div(n).toVar();
            const centre = corner.add(u.mul(float(i).add(0.5).mul(size))).add(v.mul(float(j).add(0.5).mul(size)));
            If(n.equal(uint(1)).or(shown(centre, radius)), () => {
              const to = TSL.atomicAdd(tally.element(mesh), uint(1)).toVar();
              If(to.lessThan(room), () => {
                lattices.element(start.add(to)).assign(packLattice(patch, row, level, edges, i, j));
              });
            });
          });
        });
      });
    })().compute([1, 1, 1], [WORKGROUP]).setName('tl-relief-split');
  }

  private writePass(): ComputePass {
    const args: N = TSL.storage(this.args, 'uint', this.args.count);
    const tally: N = TSL.storage(this.tally, 'uint', LEVELS).toAtomic();
    return Fn(() => {
      const level = TSL.instanceIndex;
      If(level.lessThan(uint(LEVELS)), () => {
        const { room, start } = this.stretch(level);
        const at = this.picture.mul(uint(LEVELS)).add(level).mul(uint(ARGS)).toVar();
        args.element(at.add(uint(1))).assign(TSL.min(TSL.atomicLoad(tally.element(level)), room));
        args.element(at.add(uint(4))).assign(start);
        TSL.atomicStore(tally.element(level), uint(0));
      });
    })().compute([1, 1, 1], [LEVELS]).setName('tl-relief-write');
  }
}

if (RELIEF_PAGES * RELIEF_PAGE_PATCHES > 2 ** LATTICE_PATCH_BITS || PAGE_BITS + ROW_BITS + Math.log2(RELIEF_PAGE_PATCHES) > 32 || RELIEF_MAX_LEVEL - RELIEF_MESH_LEVEL > 2) throw new RangeError('relief pass: a patch, a page or a part does not fit its bits');
