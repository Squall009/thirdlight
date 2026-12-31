/**
 * The values a voxel surface's shader reads per object (its grid region, phases, cell size and place), as rows of
 * one storage buffer: what lets many surfaces draw as one ({@link ./voxel-ground-pool.ts}). A draw's row is its
 * indirect arguments' first instance. The vertex stage reads the row and hands it on flat, so a fragment stage near
 * WebGPU's limit of eight storage buffers takes none more. What a vertex hands on is limited too (sixteen values, a
 * float or a vec4 alike), and a surface under every light source hands on thirteen of its own: a row is packed into
 * the three left.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import { cameraRelative } from './camera-relative';
import { liveRenderers, releaseStorage } from './dispose';
import type { N } from './effects-tsl';
import type { VoxelSurfaceObject } from './voxel-surface';
import { PHASE_CELLS } from './voxel-surface-projection';

const TSL = TSLTyped as any;

/** Surfaces a world's rows hold: one past them draws on its own. */
export const GROUND_ROWS = 4096;
/**
 * Uvec4s a row: a slope's phase and the cell's metres; the other slope's phase and the grid phase (whole cells); the
 * slot; the place (vertex stage only) and, for its carved faces, which surfaces round it are drawn flat and the frame
 * its place is in. Floats by their bits.
 */
const ROW_VEC4S = 4;
/** Bits of one axis of the grid phase. */
const PHASE_BITS = Math.log2(PHASE_CELLS);
const ROW_WORDS = ROW_VEC4S * 4;
/** The places round a surface, its own among them: a bit each in its row's last word, the number of its frame above them. */
const PLACES_ROUND = 27;
/** Frames the rows of carved faces can name: a world's own, and those of structure grids. */
export const GROUND_FRAMES = 2 ** (32 - PLACES_ROUND);

/** How many of the depth's smallest steps the depth alone of a surface lies behind it. */
const DEPTH_BEHIND_STEPS = 4;

/** What the surface's program reads in place of its per-object uniforms. */
export interface GroundRowNodes {
  readonly slot: N;
  readonly phase: N;
  readonly cell: N;
  readonly slopePhase: N;
  readonly slope5Phase: N;
  /** Vertex stage only: where the surface stands below the view's root. */
  readonly place: N;
}

const slotOf = (v: N): N => TSL.vec4(TSL.vec3(v.xyz), TSL.float(v.w).sub(1));

/** What a compute pass or a vertex stage reads of a row for its carved faces. */
export interface CarvedRowNodes {
  /** The surface's grid corner and its one entry (−1: it has a grid), as {@link GroundRowNodes.slot}. */
  readonly slot: N;
  readonly place: N;
  /** The surfaces round it that are drawn flat, and the number of the frame it stands in ({@link GroundRows.setCarved}). */
  readonly flat: N;
  readonly frame: N;
}

export class GroundRows {
  readonly table = new THREE.StorageBufferAttribute(new Uint32Array(GROUND_ROWS * ROW_WORDS), 4);
  readonly nodes: GroundRowNodes;
  private readonly storage: N = TSL.storage(this.table, 'uvec4', GROUND_ROWS * ROW_VEC4S).toReadOnly();
  private readonly scratch = new Uint32Array(ROW_WORDS);
  private readonly floats = new Float32Array(this.scratch.buffer);
  private readonly free: number[] = [];
  private used = 0;

  constructor() {
    this.nodes = this.nodesAt(TSL.instanceIndex);
  }

  /** What a draw's program reads of the row `row` (a node of its vertex stage). */
  nodesAt(row: N): GroundRowNodes {
    const at = (k: number): N => this.storage.element(row.mul(ROW_VEC4S).add(k));
    const flat = (k: number, name: string): N => TSL.varying(at(k), name).setInterpolation('flat');
    const f = (v: N): N => TSL.uintBitsToFloat(v);
    const [slope, slope5, slot] = [flat(0, 'vGroundSlope'), flat(1, 'vGroundSlope5'), flat(2, 'vGroundSlot')];
    const axis = (k: number): N => TSL.float(slope5.w.shiftRight(TSL.uint(k * PHASE_BITS)).bitAnd(TSL.uint(PHASE_CELLS - 1)));
    return {
      slot: slotOf(slot),
      phase: TSL.vec3(axis(0), axis(1), axis(2)),
      cell: f(slope.w),
      slopePhase: f(slope.xyz),
      slope5Phase: f(slope5.xyz),
      place: f(at(3).xyz),
    };
  }

  /** What the carved faces of row `row` read of it (any stage). */
  carvedAt(row: N): CarvedRowNodes {
    const at = (k: number): N => this.storage.element(row.mul(ROW_VEC4S).add(k)).toVar();
    const place = at(3);
    return { slot: slotOf(at(2)), place: TSL.uintBitsToFloat(place.xyz), flat: place.w.bitAnd(TSL.uint(2 ** PLACES_ROUND - 1)), frame: place.w.shiftRight(TSL.uint(PLACES_ROUND)) };
  }

  /** A row for a surface, its own until it is given back (−1: all are taken). */
  take(): number {
    return this.free.pop() ?? (this.used < GROUND_ROWS ? this.used++ : -1);
  }

  give(i: number): void {
    this.free.push(i);
  }

  /**
   * What row `i`'s carved faces are told besides: `flat`, the surfaces round it that are drawn flat, one bit each of the
   * 3 × 3 × 3 places about it (x fastest, then y, then z; its own unused; the faces come to rest toward them), and the
   * number of the frame its place is in. True when that changed it.
   */
  setCarved(i: number, flat: number, frame: number): boolean {
    const t = this.table.array as Uint32Array;
    const at = i * ROW_WORDS + ROW_WORDS - 1;
    const word = (flat | (frame << PLACES_ROUND)) >>> 0;
    if (t[at] === word) return false;
    t[at] = word;
    this.table.addUpdateRange(at, 1);
    this.table.needsUpdate = true;
    return true;
  }

  /** Row `i`: a surface's values and its place; true when that changed it (only then is it sent). */
  write(i: number, v: VoxelSurfaceObject, place: THREE.Vector3): boolean {
    const { scratch: s, floats: f } = this;
    v.slopePhase.toArray(f, 0);
    f[3] = v.cellMetres;
    v.slope5Phase.toArray(f, 4);
    s[7] = v.phase.x | (v.phase.y << PHASE_BITS) | (v.phase.z << (2 * PHASE_BITS));
    // A place in the grids, or the entry of a surface of one solid (none: −1).
    s[8] = v.slot.x;
    s[9] = v.slot.y;
    s[10] = v.slot.z;
    s[11] = v.slot.w + 1;
    place.toArray(f, 12);
    const t = this.table.array as Uint32Array;
    const o = i * ROW_WORDS;
    s[ROW_WORDS - 1] = t[o + ROW_WORDS - 1]!;
    let same = true;
    for (let k = 0; k < ROW_WORDS && same; k += 1) same = t[o + k] === s[k];
    if (same) return false;
    t.set(s, o);
    this.table.addUpdateRange(o, ROW_WORDS);
    this.table.needsUpdate = true;
    return true;
  }

  dispose(): void {
    for (const r of liveRenderers()) releaseStorage(r, [this.table]);
  }
}

/**
 * The programs of surfaces drawn together, one for each program (`P`: the path it is built for) they draw alone with:
 * the same, but every per-object value from the draw's row, and standing where its row says.
 */
export class GroundPrograms<P> {
  readonly rows = new GroundRows();
  private readonly paths: Map<THREE.Material, P>;
  private readonly made = new Map<THREE.Material, THREE.MeshStandardNodeMaterial>();
  private casts: THREE.MeshBasicNodeMaterial | null = null;
  private depths: THREE.NodeMaterial | null = null;

  constructor(
    private readonly first: THREE.Material,
    path: P,
    private readonly build: (into: THREE.MeshStandardNodeMaterial, path: P, rows: GroundRowNodes) => void,
  ) {
    this.paths = new Map([[first, path]]);
  }

  /** `own` draws single surfaces by `path`. */
  add(own: THREE.Material, path: P): void {
    this.paths.set(own, path);
  }

  /** The shared program for surfaces that draw alone with `own` (null: not one of these). */
  of(own: THREE.Material): THREE.MeshStandardNodeMaterial | null {
    const known = this.made.get(own);
    if (known !== undefined) return known;
    const path = this.paths.get(own);
    if (path === undefined) return null;
    const m = cameraRelative(new THREE.MeshStandardNodeMaterial());
    m.metalness = 0;
    m.name = `${own.name || 'voxel surface'} pooled`;
    m.userData = this.first.userData;
    this.build(m, path, this.rows.nodes);
    m.positionNode = TSL.positionGeometry.add(this.rows.nodes.place);
    this.made.set(own, m);
    return m;
  }

  /** What any of them casts with, together: standing where its row says, and nothing else of it. */
  get caster(): THREE.Material {
    if (this.casts !== null) return this.casts;
    const m = new THREE.MeshBasicNodeMaterial();
    m.name = 'voxel surface pooled caster';
    m.side = this.first.side;
    m.shadowSide = this.first.shadowSide;
    m.userData = this.first.userData;
    m.positionNode = TSL.positionGeometry.add(this.rows.nodes.place);
    return (this.casts = m);
  }

  /**
   * How far away any of them is, and nothing else (`voxel-ground-depth.ts`): standing where its row says, by the steps its
   * own program takes, and behind that by a few of the depth's smallest steps and what the surface's slope makes of a pixel.
   */
  get depth(): THREE.Material {
    if (this.depths !== null) return this.depths;
    const m = cameraRelative(new THREE.NodeMaterial());
    m.name = 'voxel surface pooled depth';
    m.side = this.first.side;
    m.lights = m.fog = false;
    m.colorWrite = false;
    m.fragmentNode = TSL.vec4(0);
    m.polygonOffset = true;
    m.polygonOffsetFactor = 1;
    m.polygonOffsetUnits = DEPTH_BEHIND_STEPS;
    m.positionNode = TSL.positionGeometry.add(this.rows.nodes.place);
    return (this.depths = m);
  }

  dispose(): void {
    this.casts?.dispose();
    this.depths?.dispose();
    for (const m of this.made.values()) m.dispose();
    this.rows.dispose();
  }
}
