/**
 * A plain grid of opaque cells for the tracer's, lighting's and probes'
 * tests: the packed format's cell grids (`TraceBlockLayer`) stay, but no
 * scene kind feeds them, so the tests that read light through cells (or
 * place probes round them) build their cells here instead of from a level
 * system. Test-only (not exported).
 */
import type { TraceBlockLayer } from './tracer-scene';

export class CellGrid {
  readonly cellSize: readonly number[];
  readonly min: readonly number[];
  readonly max: readonly number[];
  private readonly cells = new Set<string>();

  constructor(o: { cellSize: readonly number[]; bounds: { min: readonly number[]; max: readonly number[] } }) {
    this.cellSize = o.cellSize;
    this.min = o.bounds.min;
    this.max = o.bounds.max;
  }

  /** Make a cell opaque (any value) or open again (null). */
  set(x: number, y: number, z: number, value: unknown): void {
    const k = `${x},${y},${z}`;
    if (value === null) this.cells.delete(k);
    else this.cells.add(k);
  }

  has(x: number, y: number, z: number): boolean {
    return this.cells.has(`${x},${y},${z}`);
  }

  forEach(cell: (x: number, y: number, z: number) => void): void {
    for (const k of this.cells) {
      const [x, y, z] = k.split(',').map(Number) as [number, number, number];
      cell(x, y, z);
    }
  }
}

/** The grid placed at `origin` (the min corner of cell 0, 0, 0) as the tracer takes it. */
export function traceCells(grid: CellGrid, origin: readonly number[]): TraceBlockLayer {
  return {
    worldToLocal: [1, 0, 0, -(origin[0] ?? 0), 0, 1, 0, -(origin[1] ?? 0), 0, 0, 1, -(origin[2] ?? 0)],
    cellSize: grid.cellSize,
    min: grid.min,
    max: grid.max,
    forEachOpaque: (cell) => grid.forEach(cell),
  };
}
