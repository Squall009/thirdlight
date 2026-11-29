/**
 * A voxel room's shell as see-through reads it: where a subject stands in a
 * room, the boxes that thin round it (the room's parts grown by a cell and
 * the padding) or, in cut-away, the boxes left out above it (the parts'
 * columns from the subject's head up, every storey over it). Pure box rules,
 * so every view that cuts or thins a room (Play's, the Scene view's
 * preview) makes the same boxes from the same room.
 */
import * as THREE from 'three/webgpu';
import { SEE_THROUGH_OCCLUDERS } from '@thirdlight/project-model';
import { mergeToFit, type OccluderBox, type PackedBox } from './see-through-occluders';

/**
 * `object.userData[SEE_THROUGH_ROOM_DRAW_KEY] === true`: a draw of a world whose rooms the view is told of
 * (`SeeThroughRooms`): while a subject stands in a room it fades for that subject only inside the room's boxes, never as
 * a whole; one with no bounds of its own (an instanced draw across chunks) takes every box of the subject's.
 */
export const SEE_THROUGH_ROOM_DRAW_KEY = '__tlSeeThroughRoomDraw';

/** A room a subject stands in: its parts' boxes of open cells (world metres), the cell size its shell is a cell of, and a key naming it as it is. */
export interface SeeThroughRoom {
  readonly key: string;
  readonly boxes: readonly THREE.Box3[];
  readonly cell: number;
}

/** Where the rooms come from (a page's voxel worlds): asked where the subjects stand, answering the room each slot's subject is in. */
export interface SeeThroughRooms {
  /** The subjects' centres (world metres) by slot (null: the slot holds none), each frame some slot holds one. */
  focus(points: readonly (THREE.Vector3 | null)[]): void;
  /** The room slot `k`'s subject stands in, as last answered (null: none, outdoors, or not known yet). */
  room(k: number): SeeThroughRoom | null;
}

/** The height a cut box reaches (metres): every storey over a subject. */
const CUT_TOP = 1e6;

/** How far a room's boxes grow past its open cells (metres): a cell (its walls) and the padding. */
function shellGrowth(room: SeeThroughRoom, padding: number): number {
  return room.cell + padding;
}

/** The room's shell as occluder boxes (its parts' boxes grown by a cell and the padding), pushed onto `out`. */
export function roomShellBoxes(room: SeeThroughRoom, padding: number, out: OccluderBox[]): void {
  const g = shellGrowth(room, padding);
  room.boxes.forEach((b, j) => out.push({ key: `room:${room.key}:${j}`, min: b.min.clone().subScalar(g), max: b.max.clone().addScalar(g), nudge: room.cell / 4 }));
}

/** What a subject's cut boxes are made for: the room as it is, the subject's head height and the growth. */
export function roomCutKey(room: SeeThroughRoom, head: number, padding: number): string {
  return `${room.key}|${head.toFixed(3)}|${shellGrowth(room, padding)}`;
}

/**
 * Cut-away's boxes for a subject whose head is at `head` (metres) in the room: the room's parts' columns from the
 * head up, grown by a cell and the padding across, merged to the slots the shader holds (fade 0: not eased in yet).
 */
export function roomCutBoxes(room: SeeThroughRoom, head: number, padding: number): PackedBox[] {
  const g = shellGrowth(room, padding);
  const cuts = room.boxes.map((b) => ({ min: new THREE.Vector3(b.min.x - g, head, b.min.z - g), max: new THREE.Vector3(b.max.x + g, CUT_TOP, b.max.z + g), nudge: room.cell / 4, fade: 0 }));
  mergeToFit(cuts, SEE_THROUGH_OCCLUDERS);
  return cuts;
}
