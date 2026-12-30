/**
 * What a kit-piece draw casts into a shadow map: the copies of the chunks the map sees.
 *
 * A piece draw holds a kind's copies of every chunk drawn, and a lamp reaches a few chunks round it: drawn whole, each
 * face of each lamp would have the graphics card place every piece of the town. So a shadow pass draws the runs of the
 * chunks its camera sees (and that meet the part of the map being drawn), gathered into a small buffer of this draw's
 * own right before it; three submits each pass on its own, so what is gathered for one pass is not what the pass before
 * it draws. A map that takes many copies, and most of the draw's (the key light's, whole), draws the draw itself: its
 * columns are on the graphics card already.
 *
 * The small draw is built as the draw is (marked for a culler's list where that one is), so it needs no program of its
 * own.
 */
import * as THREE from 'three';
import { INSTANCE_MATRIX_FLOATS, type ColumnsGeometry } from './attribute-instancing';
import { disposeSharingGeometry } from './dispose';
import { NOT_CHOSEN, setPassCasters, type CastersOfPass, type PickedCopies } from './pass-casters';
import type { CasterRegionTest } from './shadow-casters';
import { pieceColumns, type PieceDraw } from './voxel-piece-draw';

/** The most copies gathered for one pass (64 bytes each go to the graphics card); of more, the draw is drawn whole. */
const MOST_GATHERED = 8192;
/** So few are gathered although they are most of the draw's: a pass draws gathered copies with all others at once ({@link PickedCopies}). */
const FEW = 256;
/** The gathering buffer's sizes: the least that holds a pass's copies is made, and kept until more are asked for. */
const GATHER_SIZES = [512, 2048, MOST_GATHERED] as const;

/** Copies of one chunk in the draw: `n` slots from `slot` on. */
export interface CasterRun {
  readonly slot: number;
  readonly n: number;
}

export class PieceCasters implements CastersOfPass, PickedCopies {
  mesh: THREE.Mesh;
  private own: ColumnsGeometry | null = null;
  private small: THREE.Mesh | null = null;
  private room = 0;
  /** Whether the small draw is marked for a culler's list. */
  private culled = false;
  /** The runs the small buffer holds, and the draw's version they were read at. */
  private readonly held: CasterRun[] = [];
  private heldAt = -1;
  /** The runs chosen last. */
  private chosen: readonly CasterRun[] = [];

  /** `runsNear`: the runs of `draw` in the chunks a pass takes (valid until it is asked for another pass). */
  constructor(
    private readonly draw: PieceDraw,
    private readonly source: THREE.BufferGeometry,
    private readonly runsNear: (camera: THREE.Camera, meets: CasterRegionTest | null) => readonly CasterRun[],
  ) {
    this.mesh = draw.mesh;
    setPassCasters(draw.mesh, this);
  }

  get copies(): PickedCopies {
    return this;
  }

  pick(camera: THREE.Camera, meets: CasterRegionTest | null): number {
    const n = this.count(camera, meets);
    const { draw } = this;
    this.mesh = draw.mesh;
    if (n === 0) return 0;
    if (!this.gathers(n)) return draw.held;
    this.mesh = this.asDrawn(this.gather(this.chosen, n));
    return n;
  }

  /** How many copies the pass takes: the runs of them are {@link chosen}. */
  private count(camera: THREE.Camera, meets: CasterRegionTest | null): number {
    const runs = this.runsNear(camera, meets);
    this.chosen = runs;
    let n = 0;
    for (let i = 0; i < runs.length; i++) n += runs[i]!.n;
    return n;
  }

  private gathers(n: number): boolean {
    return n <= FEW || (n <= MOST_GATHERED && n * 2 <= this.draw.held);
  }

  choose(camera: THREE.Camera, _planes: Float64Array, meets: CasterRegionTest | null): number {
    const n = this.count(camera, meets);
    if (n === 0) return 0;
    // (What was drawn for it before is there no more, or is not what would be drawn now: the draw picks itself.)
    if (!this.gathers(n) || !this.isBuiltAsNow()) return NOT_CHOSEN;
    this.draw.indirect?.draw(this.own!.geometry, false);
    this.asDrawn(this.small!);
    return n;
  }

  copyTo(target: Float32Array, at: number): void {
    const { copies } = this.draw;
    let to = at * INSTANCE_MATRIX_FLOATS;
    for (const { slot, n } of this.chosen) {
      target.set(copies.subarray(slot * INSTANCE_MATRIX_FLOATS, (slot + n) * INSTANCE_MATRIX_FLOATS), to);
      to += n * INSTANCE_MATRIX_FLOATS;
    }
  }

  /** `small` wears what the draw does, and stands where it does. */
  private asDrawn(small: THREE.Mesh): THREE.Mesh {
    const { mesh } = this.draw;
    small.material = mesh.material;
    small.receiveShadow = mesh.receiveShadow;
    small.matrixWorld.copy(mesh.matrixWorld);
    return small;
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
    if (n <= this.room && this.isBuiltAsNow()) return this.small!;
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

  /** The small draw is there, and marked as the draw is. */
  private isBuiltAsNow(): boolean {
    const { small, draw } = this;
    return small !== null && small.userData === draw.mesh.userData && this.culled === draw.bySlot;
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
