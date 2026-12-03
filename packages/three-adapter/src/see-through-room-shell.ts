/**
 * What see-through asks of a page's voxel worlds (`SeeThroughRooms`, voxel-focus-rooms.ts answers it): where each
 * subject stands and how the eye sees it go out; the room each stands in and the cells the world chose for it
 * (`@thirdlight/voxel` see-through-cells.ts: thinned between the eye and the body, cut over its room) come back. The
 * draws that read those cells carry {@link SEE_THROUGH_ROOM_DRAW_KEY}.
 */
import type * as THREE from 'three/webgpu';
import type { SeeThroughFocus } from '@thirdlight/voxel';

import type { SeeThroughCellSet } from './see-through-cell-mask';

/**
 * `object.userData[SEE_THROUGH_ROOM_DRAW_KEY] === true`: a draw of a voxel world (its chunks, its kit pieces) that fades
 * only in the cells its world chose for a subject (see-through-cell-mask.ts), never as a whole.
 */
export const SEE_THROUGH_ROOM_DRAW_KEY = '__tlSeeThroughRoomDraw';

/** A room a subject stands in: its parts' boxes of open cells (world metres), the cell size, and a key naming it as it is. */
export interface SeeThroughRoom {
  readonly key: string;
  readonly boxes: readonly THREE.Box3[];
  readonly cell: number;
}

/** Where the rooms and cells come from (a page's voxel worlds), asked by slot. */
export interface SeeThroughRooms {
  /** Each slot's subject as the eye sees it (null: the slot holds none), each frame some slot holds one. */
  focus(foci: readonly (SeeThroughFocus | null)[]): void;
  /** The room slot `k`'s subject stands in, as last answered (null: none, outdoors, or not known yet). */
  room(k: number): SeeThroughRoom | null;
  /** The cells the world chose for slot `k`, as last answered (null: none yet); the same object until they change. */
  cells(k: number): SeeThroughCellSet | null;
}
