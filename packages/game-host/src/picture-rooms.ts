/**
 * The see-through subjects of every picture of a split screen, asked of the voxel worlds as one page's: a world answers
 * the rooms and cells of one list of points, and each picture has a list of its own (its camera's subjects, seen from
 * its eye). The lists go one after the other, and each picture hears the part of the answer that is its own.
 */
import { VoxelFocusRooms } from '@thirdlight/three-adapter';
import { SEE_THROUGH_FOCUS_STRIDE, type FocusRoomsWire } from '@thirdlight/voxel';

/** A picture's points in a list sent: the number it knows them by, and where they lie in the list. */
interface Part {
  readonly n: number;
  readonly from: number;
  readonly to: number;
}

/** Lists kept for their answers to be parted (answers come back in a few frames). */
const LISTS_KEPT = 32;

export class PictureRooms {
  private n = 0;
  private readonly asked = new Map<VoxelFocusRooms, { readonly n: number; readonly cells: readonly number[] }>();
  private readonly sent = new Map<number, ReadonlyMap<VoxelFocusRooms, Part>>();

  constructor(private readonly send: (n: number, cells: readonly number[]) => void) {}

  /** The rooms of one more picture's subjects. */
  make(): VoxelFocusRooms {
    const rooms: VoxelFocusRooms = new VoxelFocusRooms((n, cells) => {
      this.asked.set(rooms, { n, cells });
      this.ask();
    });
    return rooms;
  }

  /** A picture is gone, and its subjects with it. */
  drop(rooms: VoxelFocusRooms): void {
    if (this.asked.delete(rooms)) this.ask();
  }

  /** What an answer says of a picture's subjects (null: it asked nothing then). */
  of(rooms: VoxelFocusRooms, answer: FocusRoomsWire): FocusRoomsWire | null {
    const part = this.sent.get(answer.focus)?.get(rooms);
    return part === undefined ? null : { focus: part.n, rooms: answer.rooms.slice(part.from, part.to), cells: answer.cells.slice(part.from, part.to) };
  }

  private ask(): void {
    const parts = new Map<VoxelFocusRooms, Part>();
    const all: number[] = [];
    for (const [rooms, { n, cells }] of this.asked) {
      const from = all.length / SEE_THROUGH_FOCUS_STRIDE;
      all.push(...cells);
      parts.set(rooms, { n, from, to: all.length / SEE_THROUGH_FOCUS_STRIDE });
    }
    this.sent.set(++this.n, parts);
    this.sent.delete(this.n - LISTS_KEPT);
    this.send(this.n, all);
  }
}
