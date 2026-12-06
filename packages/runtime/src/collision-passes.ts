/**
 * The stamped objects whose cells do not collide, as one world hands them
 * to its streamers: each object's box (its model's bounds where it stands)
 * goes to the world grid's streamer and to every structure grid's, turned
 * into that grid's frame, so its cells pass in whichever lattice its stamp
 * was written. Held until the streamers exist (a world still opening), and
 * given again to a grid opened later.
 */
import { quatMultiply } from '@thirdlight/shared';
import { collisionPassBox, VOXEL_SIZE_M, type GridFrame, type VoxelStreamer } from '@thirdlight/voxel';
import type { TurnedBox } from './prop-light-shape';

/** A lattice the boxes go to: its streamer and its frame (null: the world grid's). */
export interface PassLattice {
  readonly streamer: VoxelStreamer;
  readonly frame: GridFrame | null;
}

/** An object's box in a lattice's cells (collision-pass.ts form). */
export function latticePassBox(box: TurnedBox, frame: GridFrame | null): Float32Array {
  if (frame === null) return collisionPassBox(box.centre, box.rotation, box.half, VOXEL_SIZE_M);
  const q = frame.quaternion();
  const turn = quatMultiply([-q.x, -q.y, -q.z, q.w], box.rotation);
  return collisionPassBox(frame.toGrid(box.centre[0], box.centre[1], box.centre[2]), turn, box.half, VOXEL_SIZE_M);
}

export class WorldPasses {
  private readonly boxes = new Map<string, TurnedBox>();

  /** Objects' boxes set (null: gone), given to every lattice now open. */
  set(list: readonly (readonly [string, TurnedBox | null])[], lattices: readonly PassLattice[]): void {
    for (const [id, box] of list) {
      if (box === null) this.boxes.delete(id);
      else this.boxes.set(id, box);
      for (const l of lattices) l.streamer.setCollisionPass(id, box === null ? null : latticePassBox(box, l.frame));
    }
  }

  /** Every box held, given to a lattice that opened after them. */
  open(lattice: PassLattice): void {
    for (const [id, box] of this.boxes) lattice.streamer.setCollisionPass(id, latticePassBox(box, lattice.frame));
  }
}
