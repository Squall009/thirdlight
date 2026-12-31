/**
 * How much of the graphics card the streamed textures may take, while the page runs.
 *
 * A quality level gives them a share of the card (`textures` in the memory table), and the other budgets theirs. Most
 * games fill few of those: what the others leave free is lent to the textures here, on a card whose memory is known,
 * and taken back as the others grow (`textureRoomBytes`). The textures give it back at once: the plan drops levels
 * nothing needs first, then the least needed.
 *
 * Looked at now and then, and moved in large steps: each change of the budget has the whole scene measured again.
 */
import { residentBytes, type ResidentReading } from '@thirdlight/shared';

/** How often the others' memory is read (ms). */
const LOOK_MS = 500;
/** The budget moves in steps of this many bytes. */
export const TEXTURE_ROOM_STEP_BYTES = 256 * 1024 * 1024;

/** The textures' bytes with `held` in use by every budget (project-model `textureRoomBytes` at the level drawn). */
export type RoomOf = (held: ResidentReading) => number;

export class TextureRoom {
  private roomOf: RoomOf = () => 0;
  private given = -1;
  private looked = -Infinity;

  constructor(
    private readonly setBudget: (bytes: number) => void,
    private readonly read: () => ResidentReading = () => residentBytes.read(),
  ) {}

  /** The level or the machine changed. */
  follow(roomOf: RoomOf): void {
    this.roomOf = roomOf;
    this.given = -1;
    this.give(roomOf(this.read()));
  }

  /** Once a frame, before the textures are planned. */
  step(now: number): void {
    if (now - this.looked < LOOK_MS) return;
    this.looked = now;
    const room = this.roomOf(this.read());
    // Down as soon as it is less; up only by two steps, so that a reading that sways moves nothing.
    if (room < this.given || room >= this.given + 2 * TEXTURE_ROOM_STEP_BYTES) this.give(room);
  }

  private give(room: number): void {
    // A room of less than a step is a floor of the table's own: given as it is.
    const next = room < 4 * TEXTURE_ROOM_STEP_BYTES ? room : Math.floor(room / TEXTURE_ROOM_STEP_BYTES) * TEXTURE_ROOM_STEP_BYTES;
    if (next === this.given) return;
    this.given = next;
    this.setBudget(next);
  }
}
