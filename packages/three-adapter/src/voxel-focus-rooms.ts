/**
 * The rooms a page's see-through subjects stand in and the cells their worlds chose for them, from its voxel worlds
 * (`SeeThroughRooms` for see-through.ts).
 *
 * Where the worlds run, their open regions are stitched (open-region-stitch.ts); the page sends where the subjects
 * stand and how the eye sees them (`packSeeThroughFocus`, again once the eye or a subject moved past a grain) and each
 * world's batches answer, whenever an answer changes, the enclosed region each stands in with its parts' boxes and its
 * cells (ChunkDrawBatcher.setFocus, see-through-cells.ts). A subject outdoors, in a doorway or where the regions are
 * not known yet has no room; where they are not known, no cells.
 */
import * as THREE from 'three/webgpu';
import { SEE_THROUGH_SUBJECTS } from '@thirdlight/project-model';
import { packSeeThroughFocus, VOXEL_SIZE_M, type FocusRoomsWire, type SeeThroughFocus } from '@thirdlight/voxel';

import type { SeeThroughRoom, SeeThroughRooms } from './see-through';
import type { SeeThroughCellSet } from './see-through-cell-mask';

/** Metres the eye or a subject moves (or the circle's size changes) before the worlds are asked again: a quarter cell. */
const FOCUS_GRAIN = VOXEL_SIZE_M / 4;

/** Focus messages kept for their answers to find their slots (answers come back in a few frames). */
const FOCUS_KEPT = 8;

export class VoxelFocusRooms implements SeeThroughRooms {
  private n = 0;
  private sent = '';
  /** The slots each focus sent named, in the order of its points. */
  private readonly slotsOf = new Map<number, readonly number[]>();
  /** Each world's last answer, by slot: rooms and cells. */
  private readonly answers = new Map<string, readonly (SeeThroughRoom | null)[]>();
  private readonly cellAnswers = new Map<string, readonly (SeeThroughCellSet | null)[]>();
  private made = 0;
  /** Answers received (diagnostics). */
  received = 0;

  constructor(private readonly send: (n: number, cells: readonly number[]) => void) {}

  focus(foci: readonly (SeeThroughFocus | null)[]): void {
    const cells: number[] = [];
    const slots: number[] = [];
    // To the grain, so a camera settling or a body bobbing asks nothing again; the direction to a hundredth.
    const q = (v: number): number => Math.round(v / FOCUS_GRAIN) * FOCUS_GRAIN;
    foci.forEach((f, k) => {
      if (f === null) return;
      slots.push(k);
      const d = (v: number): number => Math.round(v * 100) / 100;
      packSeeThroughFocus({ ...f, eye: [q(f.eye[0]), q(f.eye[1]), q(f.eye[2])], centre: [q(f.centre[0]), q(f.centre[1]), q(f.centre[2])], feet: q(f.feet), height: q(f.height), radius: q(f.radius), circle: q(f.circle), forward: [d(f.forward[0]), d(f.forward[1]), d(f.forward[2])] }, cells);
    });
    const key = `${slots.join(',')}|${cells.join(',')}`;
    if (key === this.sent) return;
    this.sent = key;
    this.n++;
    this.slotsOf.set(this.n, slots);
    this.slotsOf.delete(this.n - FOCUS_KEPT);
    this.send(this.n, cells);
  }

  room(k: number): SeeThroughRoom | null {
    for (const rooms of this.answers.values()) {
      const r = rooms[k] ?? null;
      if (r !== null) return r;
    }
    return null;
  }

  cells(k: number): SeeThroughCellSet | null {
    // The first world with cells for the slot (a scene's subjects stand in one world at a time).
    let none: SeeThroughCellSet | null = null;
    for (const cells of this.cellAnswers.values()) {
      const c = cells[k] ?? null;
      if (c !== null && (c.see.length > 0 || c.cut !== null)) return c;
      none ??= c;
    }
    return none;
  }

  /** A world's answer for one of the focuses sent. */
  answer(world: string, wire: FocusRoomsWire): void {
    const slots = this.slotsOf.get(wire.focus);
    if (slots === undefined) return;
    this.received++;
    const rooms: (SeeThroughRoom | null)[] = [];
    const cells: (SeeThroughCellSet | null)[] = [];
    wire.cells.forEach((c, i) => {
      const k = slots[i];
      if (k !== undefined) cells[k] = c;
    });
    this.cellAnswers.set(world, cells);
    wire.rooms.forEach((r, i) => {
      const k = slots[i];
      if (k === undefined) return;
      if (r === null) {
        rooms[k] = null;
        return;
      }
      const boxes: THREE.Box3[] = [];
      for (let j = 0; j + 5 < r.boxes.length; j += 6) {
        const b = r.boxes;
        boxes.push(new THREE.Box3(new THREE.Vector3(b[j]! * VOXEL_SIZE_M, b[j + 1]! * VOXEL_SIZE_M, b[j + 2]! * VOXEL_SIZE_M), new THREE.Vector3((b[j + 3]! + 1) * VOXEL_SIZE_M, (b[j + 4]! + 1) * VOXEL_SIZE_M, (b[j + 5]! + 1) * VOXEL_SIZE_M)));
      }
      rooms[k] = Object.freeze({ key: `${world}:${r.id}:${++this.made}`, boxes, cell: VOXEL_SIZE_M });
    });
    this.answers.set(world, rooms);
  }

  /** A world closed: its rooms go. */
  drop(world: string): void {
    this.answers.delete(world);
    this.cellAnswers.delete(world);
  }

  /** The rooms by slot as last answered (diagnostics, tests): the region's id and its boxes in metres. */
  state(): { readonly received: number; readonly slots: readonly ({ readonly key: string; readonly boxes: readonly number[][] } | null)[] } {
    const slots: ({ key: string; boxes: number[][] } | null)[] = [];
    for (let k = 0; k < SEE_THROUGH_SUBJECTS; k++) {
      const r = this.room(k);
      slots.push(r === null ? null : { key: r.key, boxes: r.boxes.map((b) => [...b.min.toArray(), ...b.max.toArray()]) });
    }
    return { received: this.received, slots };
  }
}
