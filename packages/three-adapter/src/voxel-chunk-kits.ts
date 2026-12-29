/**
 * A voxel chunk view's kit pieces: the kit set it draws from, the runs each
 * drawn chunk's (or node's) instances make in the view's piece draws, and the
 * surface's crack layers that follow the kits.
 *
 * Kept apart from the view (voxel-chunk-view.ts) because a piece's mesh,
 * place, trim U and wetness are read from the kits and the instance words
 * alone: the view hands it a draw's instances and where the draw stands, and
 * this never touches the draw's surfaces, grid region or seams. A piece's kit
 * is its dressing cell's material's (its own cell or one beside it), read
 * from the chunk's shader data as the surface shader reads it; a piece beside
 * an opening draws a copy of its mesh cut flush at the faces its instance
 * names. A draw whose kit meshes are still loading draws its other pieces and
 * builds the waiting ones when they arrive.
 */
import * as THREE from 'three';
import {
  caseFlushFaces,
  INSTANCE_BYTES,
  INSTANCE_DRESSING_OFFSET,
  instanceDressingCell,
  instanceFlushFaces,
  instancePlaceOf,
  instanceScatter,
  MATERIAL_ID_MAX,
  mirrorAxisOf,
  PIECE_VARIANT_MIRROR,
  SHADER_BORDER_CELLS,
  shaderEntryWetness,
  VOXEL_SIZE_M,
  WETNESS_MAX,
  type ChunkGrid,
  type InstanceList,
} from '@thirdlight/voxel';
import type { VoxelKitSet } from './voxel-kit-pieces';
import { INSTANCE_MATRIX_FLOATS } from './attribute-instancing';
import { PIECE_DATA_FLOATS, PIECE_WET_FLOAT, pieceCellRider, pieceU, runAxisOf } from './voxel-trim-u';
import type { PiecePlace, PieceRun, VoxelPieceBatches } from './voxel-piece-batches';
import { cubeRotationMatrix, pieceMatrix, pieceTurn, type PiecePlacement } from './voxel-piece-placement';
import type { VoxelSurface } from './voxel-surface';

/** Scratch for a tipped piece's turn (used and read within one call). */
const PIECE_TIP = new THREE.Quaternion();

/** GPU bytes an instance takes in a piece draw: its matrix and its `pieceU` (voxel-trim-u.ts). */
const PIECE_INSTANCE_BYTES = (INSTANCE_MATRIX_FLOATS + PIECE_DATA_FLOATS) * Float32Array.BYTES_PER_ELEMENT;

/** What of a chunk's (or node's) draw its kit pieces are built from and counted in. */
export interface KitDraw {
  /** The object's corner, level-0 cells. */
  readonly cell: readonly [number, number, number];
  readonly level: number;
  bytes: number;
  /** Its detail instances (a copy), each one's material (0 for a default piece) and wetness (0 … 1), kept to build its kit pieces again. */
  readonly instances: InstanceList;
  materials: Uint16Array;
  wet: Float32Array;
  /** GPU bytes of its pieces in the view's piece draws. */
  pieceBytes: number;
  readonly cellMetres: number;
  /** Kit pieces whose meshes were still loading when its pieces were built. */
  waiting: boolean;
}

/** A draw's kit pieces as runs in the view's piece draws, the instances they hold, and whether some waited for kit meshes. */
export interface PieceRuns {
  readonly runs: readonly PieceRun[];
  readonly instances: number;
  readonly waiting: boolean;
}

/** What the kit pieces read of their view. */
export interface ChunkKitsHost {
  /** The piece draws (the view's own, or a structure grid's world's). */
  readonly pieces: VoxelPieceBatches;
  /** The view's root: pieces drawn in another view's batches stand where it does. */
  readonly root: THREE.Object3D;
  readonly grid: ChunkGrid;
  readonly shading: VoxelSurface;
  /** The shader grid entries a join wrote (what a draw's kit entries are read from). */
  readonly cells: Uint16Array;
  /** Every drawn chunk and node. */
  draws(): Iterable<KitDraw>;
  /** A draw's pieces were built again after waiting for kit meshes (its static shadows change). */
  rebuiltDraw(m: KitDraw): void;
  /** Kit meshes arrived (or the kits changed) and the waiting pieces were built. */
  rebuilt(): void;
  /** Kit meshes arrived (after the waiting pieces were built). */
  kitsLoaded?(): void;
}

/** The dressing word of the instance at byte `o` of `data` (derived-mesh.ts). */
function dressingAt(data: Uint8Array, o: number): number {
  const at = o + INSTANCE_DRESSING_OFFSET;
  return (data[at]! | (data[at + 1]! << 8) | (data[at + 2]! << 16) | (data[at + 3]! << 24)) >>> 0;
}

/** The piece ids there are (two bytes), and the ways a piece is cut flush (a bit a face). */
const PIECE_IDS = 2 ** 16;
const FLUSH_CASES = 2 ** 6;

/** The instances of a draw that are placed alike: with a kit piece's resolved mesh, cut flush or not, and its material. */
interface KindInstances extends PiecePlacement {
  readonly geometry: THREE.BufferGeometry;
  readonly material: THREE.Material;
  /** Where each is in the draw's list (bytes). */
  readonly offsets: number[];
  readonly uPerMetre?: number;
  readonly runAxis: 0 | 1 | 2;
}

/**
 * A draw's instances copied (a batch's buffers may be reused once applied)
 * with each kit piece's cell material and wetness (0 … 1) read now, while
 * the draw's shader data is in the view's grid buffer.
 */
export function keptInstances(list: InstanceList, entryAt: (x: number, y: number, z: number) => number): { instances: InstanceList; materials: Uint16Array; wet: Float32Array } {
  const data = list.data.slice(0, list.count * INSTANCE_BYTES);
  const materials = new Uint16Array(list.count);
  const wet = new Float32Array(list.count);
  for (let k = 0; k < list.count; k++) {
    const o = k * INSTANCE_BYTES;
    // The kit and the wetness are the dressing cell's: the instance's own cell or one beside it (in the shader data's border).
    const [dx, dy, dz] = instanceDressingCell(dressingAt(data, o));
    const entry = entryAt(data[o]! + dx, data[o + 1]! + dy, data[o + 2]! + dz);
    materials[k] = entry & MATERIAL_ID_MAX;
    wet[k] = shaderEntryWetness(entry) / WETNESS_MAX;
  }
  return { instances: { count: list.count, data }, materials, wet };
}

export class ChunkKits {
  private kitSet: VoxelKitSet | null = null;
  /** Kits' own crack layers the surface has now. */
  private crackLayers = 0;
  private kitLoaded: (() => void) | null = null;
  /** Inside a batch: the piece draws are written at its end. */
  private batching = false;
  private readonly matrix = new THREE.Matrix4();
  private readonly quat = new THREE.Quaternion();
  private readonly at = new THREE.Vector3();

  constructor(private readonly host: ChunkKitsHost) {}

  /** The kit pieces drawn now (null: none). */
  get set(): VoxelKitSet | null {
    return this.kitSet;
  }

  /** Draws kit pieces from `set` from now on; the pieces that waited are built again now and when its meshes finish loading. */
  setKits(set: VoxelKitSet | null): void {
    this.kitLoaded?.();
    this.kitLoaded = null;
    this.kitSet = set;
    if (set !== null) {
      const off = set.meshes.onLoaded(() => {
        this.setCracks();
        this.buildWaiting();
        this.host.kitsLoaded?.();
      });
      this.kitLoaded = off;
    }
    this.setCracks();
    this.buildWaiting();
  }

  /** The surface's crack layers from the kit set now (none: every material the engine's). */
  private setCracks(): void {
    const c = this.kitSet?.crackLayers() ?? null;
    const shading = this.host.shading;
    if (c === null) {
      if (this.crackLayers !== 0) shading.setCracks([], () => 0);
      this.crackLayers = 0;
      return;
    }
    // A kit's own crack textures are rare: the array is rebuilt only when some kit has one (or had one).
    if (c.layers.length === 0 && this.crackLayers === 0) return;
    shading.setCracks(c.layers, c.materialLayer);
    this.crackLayers = c.layers.length;
  }

  /** Builds again the pieces of every drawn chunk and node that waited for kit meshes, then tells the host. */
  private buildWaiting(): void {
    for (const m of this.host.draws()) {
      if (!m.waiting) continue;
      this.give(m, this.runs(m));
      this.host.rebuiltDraw(m);
    }
    this.flush();
    this.host.rebuilt();
  }

  /** Writes the piece draws a change touched, unless a batch is being applied (it writes them at its end). */
  flush(): void {
    if (!this.batching) this.host.pieces.flush();
  }

  /** Applies `f` (a batch's changes) with the piece draws written once, after it. */
  inBatch<T>(f: () => T): T {
    const was = this.batching;
    this.batching = true;
    try {
      return f();
    } finally {
      this.batching = was;
      this.flush();
    }
  }

  /** Reads each kit instance's cell entry (material, wetness) from the shader data the draw arrived with (the host's cells, or its one solid entry). */
  entriesOf(solid: number): (x: number, y: number, z: number) => number {
    if (solid >= 0) return () => solid;
    const side = this.host.shading.grids.layout.side;
    const b = SHADER_BORDER_CELLS;
    const cells = this.host.cells;
    return (x, y, z) => cells[((x + b) * side + (z + b)) * side + (y + b)]!;
  }

  /** A draw's pieces are of the kits `materials` name from now on, as wet as `wet` says. */
  wear(m: KitDraw, materials: Uint16Array, wet: Float32Array): void {
    m.materials = materials;
    m.wet = wet;
    this.give(m, this.runs(m));
    this.flush();
  }

  /** A draw's runs in the view's piece draws (none: its pieces leave them) and its bytes from them; `runs(m)` builds them again from its instances and the kits now. */
  give(m: KitDraw, r: PieceRuns): void {
    m.bytes -= m.pieceBytes;
    m.pieceBytes = 0;
    m.waiting = r.waiting;
    const { pieces, root } = this.host;
    if (r.runs.length === 0) {
      pieces.remove(m);
      return;
    }
    const e = this.host.grid.edge * 2 ** m.level;
    // Pieces drawn in another view's batches stand where this view's root does (a grid's place and yaw).
    const q = root.quaternion;
    const place: PiecePlace | undefined = pieces.root.parent === root ? undefined : { position: [root.position.x, root.position.y, root.position.z], yawRad: 2 * Math.atan2(q.y, q.w) };
    pieces.set(m, [m.cell[0]!, m.cell[1]!, m.cell[2]!], e * VOXEL_SIZE_M, r.runs, place);
    m.pieceBytes = r.instances * PIECE_INSTANCE_BYTES;
    m.bytes += m.pieceBytes;
  }

  /** What draws the pieces `piece` with `variant` on cells of `material`, cut flush at `caseFaces`, among `byMesh`, the kinds of one draw (null: nothing does; 'pending': its mesh loads). */
  private kindOf(byMesh: Map<string, KindInstances>, material: number, piece: number, variant: number, caseFaces: number): KindInstances | 'pending' | null {
    const kitSet = this.kitSet;
    const r = kitSet?.resolve(material, piece, variant) ?? null;
    if (r === 'pending' || r === null || kitSet === null) return r === 'pending' ? r : null;
    const geometry = caseFaces === 0 ? r.geometry : kitSet.meshes.flushGeometry(r.geometry, r.rotation, caseFaces);
    // Pieces wear their cell material's colour from this view's surface table (voxel-piece-tint.ts).
    const worn = this.host.shading.pieceTint.of(r.material);
    // What it draws with is named too: kinds of two kit sets (a changed table) are never one.
    const key = `${geometry.uuid}|${worn.uuid}|${r.key}`;
    let kind = byMesh.get(key);
    // A case's quarter turn takes its +x to +z (kit-cases.ts applyFold): a negative turn about +y in three.
    if (kind === undefined) byMesh.set(key, (kind = { geometry, material: worn, turnSign: -1, rotation: r.rotation, stagger: r.stagger, halfRun: r.halfRun, caseId: r.caseId, mirror: r.mirror, runAxis: r.runAxis, offsets: [], ...(r.uPerMetre === undefined ? {} : { uPerMetre: r.uPerMetre }), ...(r.scatterCount === undefined ? {} : { scatterCount: r.scatterCount, seed: r.seed }) }));
    return kind;
  }

  /** A draw's kit pieces as runs (one a mesh and material) from its instances and the kits now; nothing of the view changes. */
  runs(m: KitDraw): PieceRuns {
    const list = m.instances;
    let waiting = false;
    if (list.count === 0) return { runs: [], instances: 0, waiting };
    const byMesh = new Map<string, KindInstances>();
    // A draw's hundreds of instances are a few kinds: each is resolved once.
    const known = new Map<number, Map<number, KindInstances | 'pending' | null>>();
    for (let k = 0; k < list.count; k++) {
      const o = k * INSTANCE_BYTES;
      const { data } = list;
      const piece = data[o + 4]! | (data[o + 5]! << 8);
      const variant = data[o + 6]! | (data[o + 7]! << 8);
      // A piece beside an opening draws its mesh cut at the faces its instance names, turned into its case's axes.
      const flush = instanceFlushFaces(dressingAt(data, o));
      const caseFaces = flush === 0 ? 0 : caseFlushFaces(flush, data[o + 3]! & 3);
      const cell = m.materials[k]! * PIECE_IDS + piece;
      let kinds = known.get(cell);
      if (kinds === undefined) known.set(cell, (kinds = new Map()));
      const looks = variant * FLUSH_CASES + caseFaces;
      let kind = kinds.get(looks);
      if (kind === undefined) kinds.set(looks, (kind = this.kindOf(byMesh, m.materials[k]!, piece, variant, caseFaces)));
      if (kind === 'pending') waiting = true;
      else kind?.offsets.push(o);
    }
    // Kinds with one mesh and one material are one run, whatever slots of a kit (or kits) name it: what sets
    // their copies apart (the place and turn, the trim U, the cell's wetness and tint) is the copies' own.
    const alike = new Map<string, KindInstances[]>();
    for (const g of byMesh.values()) {
      if (g.offsets.length === 0) continue;
      const key = `${g.geometry.uuid}|${g.material.uuid}`;
      const same = alike.get(key);
      if (same === undefined) alike.set(key, [g]);
      else same.push(g);
    }
    const runs: PieceRun[] = [];
    let instances = 0;
    for (const [key, kinds] of alike) {
      const n = kinds.reduce((sum, g) => sum + g.offsets.length, 0);
      const matrices = new Float32Array(n * INSTANCE_MATRIX_FLOATS);
      const data = new Float32Array(n * PIECE_DATA_FLOATS);
      let at = 0;
      for (const g of kinds) for (const o of g.offsets) this.copyOf(m, g, o, matrices, data, at++);
      runs.push({ kind: { key, geometry: kinds[0]!.geometry, material: kinds[0]!.material }, n, matrices, data });
      instances += n;
    }
    return { runs, instances, waiting };
  }

  /** Writes the instance at byte `o` of a draw's list, of kind `g`, as copy `i`: its matrix (metres from the draw's corner) and its data. */
  private copyOf(m: KitDraw, g: KindInstances, o: number, matrices: Float32Array, data: Float32Array, i: number): void {
    const b = m.instances.data;
    // A piece is drawn at its draw's cell size (a chunk's: 0.5 m).
    const cellM = m.cellMetres;
    const k0 = cellM / VOXEL_SIZE_M;
    const rot = b[o + 3]!;
    this.at.set((b[o]! + 0.5) * cellM, (b[o + 1]! + 0.5) * cellM, (b[o + 2]! + 0.5) * cellM);
    const cell0 = [m.cell[0]! + b[o]! * k0, m.cell[1]! + b[o + 1]! * k0, m.cell[2]! + b[o + 2]! * k0];
    pieceMatrix(this.matrix, rot, instancePlaceOf(rot), this.at, cellM, cell0, m.level, g, instanceScatter(dressingAt(b, o))).toArray(matrices, i * INSTANCE_MATRIX_FLOATS);
    // A trim piece's world-anchored U (voxel-trim-u.ts); every piece's cell wetness and material (its tint).
    let offset = 0;
    let factor = 1;
    if (g.uPerMetre !== undefined) {
      const local = [b[o]!, b[o + 1]!, b[o + 2]!];
      const mirror = ((b[o + 6]! | (b[o + 7]! << 8)) & PIECE_VARIANT_MIRROR) !== 0;
      // The mesh's run through its slot rotation, the tip and the turns: a vertical edge's U runs up y.
      const q = pieceTurn(this.quat, rot, instancePlaceOf(rot), g.turnSign);
      if (g.rotation !== 0) q.multiply(PIECE_TIP.setFromRotationMatrix(cubeRotationMatrix(g.rotation)));
      const [axis, sign] = runAxisOf(q, g.runAxis, mirror, mirrorAxisOf(g.rotation));
      [offset, factor] = pieceU(g.uPerMetre, m.cell, local, cellM, axis, sign);
    }
    data[i * PIECE_DATA_FLOATS] = offset;
    data[i * PIECE_DATA_FLOATS + 1] = factor;
    data[i * PIECE_DATA_FLOATS + PIECE_WET_FLOAT] = pieceCellRider(m.wet[o / INSTANCE_BYTES]!, m.materials[o / INSTANCE_BYTES]!);
  }

  /** The view goes: it stops hearing of the kit meshes loading. */
  dispose(): void {
    this.kitLoaded?.();
    this.kitLoaded = null;
  }
}
