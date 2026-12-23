/**
 * The values a voxel surface's shader reads per object (its grid region, phases, cell size and place), as rows of
 * one storage buffer: what lets many surfaces draw as one ({@link ./voxel-ground-pool.ts}). A draw's row is its
 * indirect arguments' first instance. The vertex stage reads the row and hands it on flat, so a fragment stage near
 * WebGPU's limit of eight storage buffers takes none more.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import { cameraRelative } from './camera-relative';
import { liveRenderers, releaseStorage } from './dispose';
import type { N } from './effects-tsl';
import type { VoxelSurfaceObject } from './voxel-surface';

const TSL = TSLTyped as any;

/** Surfaces a world's rows hold: one past them draws on its own. */
export const GROUND_ROWS = 4096;
/** Vec4s a row: the slot; the phase and the cell's metres; the two slope phases; the place. */
const ROW_VEC4S = 5;
const ROW_FLOATS = ROW_VEC4S * 4;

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
  readonly table = new THREE.StorageBufferAttribute(new Float32Array(GROUND_ROWS * ROW_FLOATS), 4);
  readonly nodes: GroundRowNodes;
  private readonly scratch = new Float32Array(ROW_FLOATS);

  constructor() {
    const table: N = TSL.storage(this.table, 'vec4', GROUND_ROWS * ROW_VEC4S).toReadOnly();
    const at = (k: number): N => table.element(TSL.instanceIndex.mul(ROW_VEC4S).add(k));
    const flat = (k: number, name: string): N => TSL.varying(at(k), name).setInterpolation('flat');
    const phase = flat(1, 'vGroundPhase');
    this.nodes = { slot: flat(0, 'vGroundSlot'), phase: phase.xyz, cell: phase.w, slopePhase: flat(2, 'vGroundSlope').xyz, slope5Phase: flat(3, 'vGroundSlope5').xyz, place: at(4).xyz };
  }

  /** Row `i`: a surface's values and its place; true when that changed it (only then is it sent). */
  write(i: number, v: VoxelSurfaceObject, place: THREE.Vector3): boolean {
    const s = this.scratch;
    v.slot.toArray(s, 0);
    v.phase.toArray(s, 4);
    s[7] = v.cellMetres;
    v.slopePhase.toArray(s, 8);
    v.slope5Phase.toArray(s, 12);
    place.toArray(s, 16);
    const t = this.table.array as Float32Array;
    const o = i * ROW_FLOATS;
    let same = true;
    for (let k = 0; k < ROW_FLOATS && same; k += 1) same = t[o + k] === s[k];
    if (same) return false;
    t.set(s, o);
    this.table.addUpdateRange(o, ROW_FLOATS);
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
