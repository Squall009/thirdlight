/**
 * What a kit-piece draw casts into a shadow map: the copies of the chunks the map sees.
 *
 * A piece draw holds a kind's copies of every chunk drawn, and a lamp reaches a few chunks round it: drawn whole, each
 * face of each lamp would have the graphics card place every piece of the town. So a shadow pass draws the runs of the
 * chunks its camera sees (and that meet the part of the map being drawn), gathered into a small buffer of this draw's
 * own right before it; three submits each pass on its own, so what is gathered for one pass is not what the pass before
 * it draws. A map that takes most of the copies, or very many (the key light's, whole), draws the draw itself: its
 * columns are on the graphics card already.
 *
 * The small draw is built as the draw is (marked for a culler's list where that one is), so it needs no program of its
 * own.
 */
import * as THREE from 'three';
import { INSTANCE_MATRIX_FLOATS, type ColumnsGeometry } from './attribute-instancing';
import { disposeSharingGeometry } from './dispose';
import { setPassCasters, type CastersOfPass } from './pass-casters';
import type { CasterRegionTest } from './shadow-casters';
import { pieceColumns, type PieceDraw } from './voxel-piece-draw';

/** The most copies gathered for one pass (64 bytes each go to the graphics card); of more, the draw is drawn whole. */
const MOST_GATHERED = 8192;
/** The gathering buffer's sizes: the least that holds a pass's copies is made, and kept until more are asked for. */
const GATHER_SIZES = [512, 2048, MOST_GATHERED] as const;

/** Copies of one chunk in the draw: `n` slots from `slot` on. */
export interface CasterRun {
  readonly slot: number;
  readonly n: number;
}

export class PieceCasters implements CastersOfPass {
  mesh: THREE.Mesh;
  private own: ColumnsGeometry | null = null;
  private small: THREE.Mesh | null = null;
  private room = 0;
  /** Whether the small draw is marked for a culler's list. */
  private culled = false;
  /** The runs the small buffer holds, and the draw's version they were read at. */
  private readonly held: CasterRun[] = [];
  private heldAt = -1;

  /** `runsNear`: the runs of `draw` in the chunks a pass takes (valid until it is asked for another pass). */
  constructor(
    private readonly draw: PieceDraw,
    private readonly source: THREE.BufferGeometry,
    private readonly runsNear: (camera: THREE.Camera, meets: CasterRegionTest | null) => readonly CasterRun[],
  ) {
    this.mesh = draw.mesh;
    setPassCasters(draw.mesh, this);
  }

  pick(camera: THREE.Camera, meets: CasterRegionTest | null): number {
    const runs = this.runsNear(camera, meets);
    let n = 0;
    for (let i = 0; i < runs.length; i++) n += runs[i]!.n;
    const { draw } = this;
    this.mesh = draw.mesh;
    if (n === 0) return 0;
    if (n > MOST_GATHERED || n * 2 > draw.held) return draw.held;
    const small = this.gather(runs, n);
    small.material = draw.mesh.material;
    small.receiveShadow = draw.mesh.receiveShadow;
    small.matrixWorld.copy(draw.mesh.matrixWorld);
    this.mesh = small;
    return n;
  }

  /** The runs' copies in the small draw. */
  private gather(runs: readonly CasterRun[], n: number): THREE.Mesh {
    const { draw, held } = this;
    const small = this.smallFor(n);
    const { drawn, buffer, geometry } = this.own!;
    // Reads its own columns, whatever list the view's draw read last.
    draw.indirect?.draw(geometry, false);
    geometry.instanceCount = n;
    let same = this.heldAt === draw.version && held.length === runs.length;
    for (let i = 0; i < runs.length && same; i++) same = held[i] === runs[i];
    if (same) return small;
    let at = 0;
    held.length = runs.length;
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i]!;
      drawn.set(draw.copies.subarray(r.slot * INSTANCE_MATRIX_FLOATS, (r.slot + r.n) * INSTANCE_MATRIX_FLOATS), at * INSTANCE_MATRIX_FLOATS);
      at += r.n;
      held[i] = r;
    }
    this.heldAt = draw.version;
    // What was gathered for a pass that did not draw it is written over.
    buffer.clearUpdateRanges();
    buffer.addUpdateRange(0, n * INSTANCE_MATRIX_FLOATS);
    buffer.needsUpdate = true;
    return small;
  }

  /** The small draw, with room for `n` copies, built as the draw is now. */
  private smallFor(n: number): THREE.Mesh {
    const { draw } = this;
    if (this.small !== null && n <= this.room && this.small.userData === draw.mesh.userData && this.culled === draw.bySlot) return this.small;
    this.drop();
    this.room = GATHER_SIZES.find((s) => s >= n)!;
    this.culled = draw.bySlot;
    this.own = pieceColumns(this.source, this.room, this.culled);
    const small = new THREE.Mesh(this.own.geometry, draw.mesh.material);
    small.name = `${draw.mesh.name}:casters`;
    small.matrixAutoUpdate = false;
    small.castShadow = true;
    small.frustumCulled = false;
    small.userData = draw.mesh.userData;
    return (this.small = small);
  }

  private drop(): void {
    if (this.small === null) return;
    (this.small as unknown as { dispose?: () => void }).dispose?.();
    disposeSharingGeometry(this.own!.geometry, this.own!.columns);
    this.small = this.own = null;
    this.held.length = 0;
    this.heldAt = -1;
    this.mesh = this.draw.mesh;
  }

  dispose(): void {
    setPassCasters(this.draw.mesh, null);
    this.drop();
  }
}
