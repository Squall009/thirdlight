/**
 * Somebody on the floors of a level: where their feet are, and where a step
 * takes them. What stops a walker turns them along it, and there is always as
 * much room round them as they need; the height is that of the floors, from
 * one to the next in one go.
 *
 * No physics is asked: the floors know every wall and every edge.
 */
import { CELL } from './columns';
import { NONE, type Floors, type Place } from './floors';
import { flat } from './plan';
import type { Point } from './solids';
import type { Tile } from './tile';

/** A step is made in pieces no longer than this (m), so it passes over no floor unseen. */
const PIECE = CELL / 2;
/** Room is told apart no finer than this (m): a wall may lie so much nearer than the floors say. */
const FINE = 0.005;
/** How often one is turned away from what stops them: by one wall, by another in a corner, and once more by the first. */
const TURNS = 3;

export class Feet implements Place {
  x = 0;
  y = 0;
  z = 0;
  floor = NONE;
  /** m: how far what stops them is away, no more than they need. */
  room = 0;
  private on: Tile | null = null;

  constructor(readonly floors: Floors, readonly radius: number) {}

  /** The tile they stand on (only while they stand: `stands`). */
  get tile(): Tile {
    return this.on!;
  }

  /** Whether they stand on a floor, as the floors are known now. */
  get stands(): boolean {
    return this.on !== null && this.floors.tile(this.on.tx, this.on.tz) === this.on;
  }

  /** They are at a point: whether a floor is there, so far over or under it at most (m; absent: a step; false as long as it has not been read). */
  put(x: number, y: number, z: number, reach = this.floors.gait.step): boolean {
    const { floors } = this;
    this.x = x;
    this.y = y;
    this.z = z;
    this.on = null;
    const f = floors.floorNear(x, y, z);
    if (f < 0) return false;
    const t = floors.there!;
    if (Math.abs(floors.heightAt(t, f, x, z) - y) > reach + FINE) return false;
    this.at(t, f, x, z, Math.min(this.radius, floors.roomAt(t, f, x, z, this.radius)));
    return true;
  }

  /** m: how high the floor nearest to a point is, from a little over it to a storey under it (null: there is none, or it has not been read yet). */
  floorAt(x: number, y: number, z: number): number | null {
    const { floors } = this;
    const f = floors.floorNear(x, y, z);
    return f < 0 ? null : floors.heightAt(floors.there!, f, x, z);
  }

  /** They go (dx, dz) metres on, as far as there is room. Who stands too near to something may go along it and away from it. */
  go(dx: number, dz: number): void {
    const pieces = Math.max(1, Math.ceil(flat(dx, dz) / PIECE));
    for (let i = 0; i < pieces; i += 1) if (!this.piece(dx / pieces, dz / pieces)) return;
  }

  /** Whether there is room for them all the way (dx, dz) metres on from where they stand. */
  clear(dx: number, dz: number): boolean {
    return this.on !== null && this.floors.straight(this, this.x + dx, this.z + dz, this.room - FINE) === Infinity;
  }

  /** Whether they get straight to a point, on the floor it is on. */
  sees(p: Point): boolean {
    const { floors } = this;
    return this.clear(p.x - this.x, p.z - this.z) && Math.abs(floors.there!.y[floors.floor]! - p.y) <= 2 * floors.gait.step;
  }

  /** Whether they get straight to the floor a point is over (it may be the middle of somebody who stands there). */
  reaches(p: Point): boolean {
    const { floors } = this;
    if (!this.clear(p.x - this.x, p.z - this.z)) return false;
    const { floor, there } = floors;
    return floors.floorNear(p.x, p.y, p.z) === floor && floors.there === there;
  }

  private piece(dx: number, dz: number): boolean {
    const { floors } = this;
    const needs = this.room;
    let x = this.x + dx;
    let z = this.z + dz;
    for (let turn = 0; turn <= TURNS; turn += 1) {
      const f = floors.walked(this, x, z);
      if (f < 0) return false;
      const t = floors.there!;
      const room = floors.roomAt(t, f, x, z, this.radius);
      if (room >= needs - FINE) {
        this.at(t, f, x, z, Math.min(this.radius, Math.max(needs, room)));
        return true;
      }
      const { nearX, nearZ } = floors;
      if (room < 1e-6) return false;
      x -= (nearX / room) * (needs - room);
      z -= (nearZ / room) * (needs - room);
    }
    return false;
  }

  private at(t: Tile, f: number, x: number, z: number, room: number): void {
    this.on = t;
    this.floor = f;
    this.x = x;
    this.z = z;
    this.y = this.floors.heightAt(t, f, x, z);
    this.room = room;
  }
}
