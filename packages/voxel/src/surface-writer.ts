/**
 * A surface buffer (derived-mesh.ts) as it is made: vertices and triangles
 * one after another, in arrays that grow and are kept for the next one.
 */
import { grownArray, grownCapacity } from '@thirdlight/shared';
import { POSITION_STEPS_PER_CELL, snorm8, SURFACE_OWNER_STEPS_PER_CELL, SURFACE_VERTEX_BYTES, writeSurfaceExtras, type SurfaceBuffer } from './derived-mesh';

const HALF_CELL = POSITION_STEPS_PER_CELL / 2;
const OWNER_STEP = POSITION_STEPS_PER_CELL / SURFACE_OWNER_STEPS_PER_CELL;

export class SurfaceWriter {
  private bytes = new Uint8Array(1 << 14);
  private view = new DataView(this.bytes.buffer);
  private index = new Uint32Array(1 << 12);
  private vertices = 0;
  private indices = 0;
  private readonly owner: [number, number, number] = [0, 0, 0];

  /** Empties it. */
  start(): void {
    this.vertices = 0;
    this.indices = 0;
  }

  /**
   * Adds a vertex and returns its number: position in steps from the unit's corner, normal, crack byte, and the corner
   * (in steps) of the cell whose material its face shows alone (its owner offset; null: blended).
   */
  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, crack: number, cell: readonly number[] | null): number {
    const o = this.vertices * SURFACE_VERTEX_BYTES;
    if (o + SURFACE_VERTEX_BYTES > this.bytes.length) {
      this.bytes = grownArray(this.bytes, grownCapacity(this.bytes.length, o + SURFACE_VERTEX_BYTES));
      this.view = new DataView(this.bytes.buffer);
    }
    const v = this.view;
    // Positions start one cell below the unit's corner.
    v.setUint16(o, x + POSITION_STEPS_PER_CELL, true);
    v.setUint16(o + 2, y + POSITION_STEPS_PER_CELL, true);
    v.setUint16(o + 4, z + POSITION_STEPS_PER_CELL, true);
    v.setInt8(o + 8, snorm8(nx));
    v.setInt8(o + 9, snorm8(ny));
    v.setInt8(o + 10, snorm8(nz));
    if (cell !== null) {
      this.owner[0] = Math.round((cell[0]! + HALF_CELL - x) / OWNER_STEP);
      this.owner[1] = Math.round((cell[1]! + HALF_CELL - y) / OWNER_STEP);
      this.owner[2] = Math.round((cell[2]! + HALF_CELL - z) / OWNER_STEP);
    }
    writeSurfaceExtras(v, this.vertices, crack, cell === null ? null : this.owner);
    return this.vertices++;
  }

  /** Adds a triangle, counter-clockwise from outside. */
  triangle(a: number, b: number, c: number): void {
    if (this.indices + 3 > this.index.length) this.index = grownArray(this.index, grownCapacity(this.index.length, this.indices + 3));
    this.index[this.indices++] = a;
    this.index[this.indices++] = b;
    this.index[this.indices++] = c;
  }

  /** What was written since {@link start}, in arrays of its own. */
  surface(): SurfaceBuffer {
    const t = this.index.subarray(0, this.indices);
    return {
      vertexCount: this.vertices,
      vertices: this.bytes.slice(0, this.vertices * SURFACE_VERTEX_BYTES),
      indices: this.vertices < 65536 ? new Uint16Array(t) : new Uint32Array(t),
    };
  }
}
