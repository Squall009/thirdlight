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
 * slot; the place (vertex stage only). Floats by their bits.
 */
const ROW_VEC4S = 4;
/** Bits of one axis of the grid phase. */
const PHASE_BITS = Math.log2(PHASE_CELLS);
const ROW_WORDS = ROW_VEC4S * 4;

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

export class GroundRows {
  readonly table = new THREE.StorageBufferAttribute(new Uint32Array(GROUND_ROWS * ROW_WORDS), 4);
  readonly nodes: GroundRowNodes;
  private readonly scratch = new Uint32Array(ROW_WORDS);
  private readonly floats = new Float32Array(this.scratch.buffer);

  constructor() {
    const table: N = TSL.storage(this.table, 'uvec4', GROUND_ROWS * ROW_VEC4S).toReadOnly();
    const at = (k: number): N => table.element(TSL.instanceIndex.mul(ROW_VEC4S).add(k));
    const flat = (k: number, name: string): N => TSL.varying(at(k), name).setInterpolation('flat');
    const f = (v: N): N => TSL.uintBitsToFloat(v);
    const [slope, slope5, slot] = [flat(0, 'vGroundSlope'), flat(1, 'vGroundSlope5'), flat(2, 'vGroundSlot')];
    const axis = (k: number): N => TSL.float(slope5.w.shiftRight(TSL.uint(k * PHASE_BITS)).bitAnd(TSL.uint(PHASE_CELLS - 1)));
    this.nodes = {
      slot: TSL.vec4(TSL.vec3(slot.xyz), TSL.float(slot.w).sub(1)),
      phase: TSL.vec3(axis(0), axis(1), axis(2)),
      cell: f(slope.w),
      slopePhase: f(slope.xyz),
      slope5Phase: f(slope5.xyz),
      place: f(at(3).xyz),
    };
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

  dispose(): void {
    for (const m of this.made.values()) m.dispose();
    this.rows.dispose();
  }
}
