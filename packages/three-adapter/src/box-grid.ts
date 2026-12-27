/** What stands near a place: items by the cells of a grid their boxes cover. */
import type * as THREE from 'three';

/** A cell's side (m). */
const GRID_CELL = 8;
/** A box over more cells than this is kept apart and tested always (a long wall, a big model). */
const GRID_CELLS_MAX = 512;

export class BoxGrid<T> {
  private readonly cells = new Map<string, Set<T>>();
  private readonly big = new Set<T>();
  private readonly at = new Map<T, string[] | null>();

  set(item: T, box: THREE.Box3 | null): void {
    this.remove(item);
    if (box === null || box.isEmpty()) return;
    const [x0, y0, z0, x1, y1, z1] = this.range(box);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > GRID_CELLS_MAX) {
      this.big.add(item);
      this.at.set(item, null);
      return;
    }
    const keys: string[] = [];
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++)
        for (let z = z0; z <= z1; z++) {
          const k = `${x},${y},${z}`;
          let c = this.cells.get(k);
          if (c === undefined) this.cells.set(k, (c = new Set()));
          c.add(item);
          keys.push(k);
        }
    this.at.set(item, keys);
  }

  remove(item: T): void {
    const keys = this.at.get(item);
    if (keys === undefined) return;
    this.at.delete(item);
    if (keys === null) {
      this.big.delete(item);
      return;
    }
    for (const k of keys) {
      const c = this.cells.get(k);
      c?.delete(item);
      if (c?.size === 0) this.cells.delete(k);
    }
  }

  /** Each item whose cells meet `box`'s (once each; the caller tests the boxes themselves). */
  near(box: THREE.Box3, fn: (item: T) => void): void {
    const seen = new Set<T>();
    for (const t of this.big) {
      seen.add(t);
      fn(t);
    }
    const [x0, y0, z0, x1, y1, z1] = this.range(box);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > GRID_CELLS_MAX) {
      for (const t of this.at.keys()) if (!seen.has(t)) fn(t);
      return;
    }
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++)
        for (let z = z0; z <= z1; z++) {
          const c = this.cells.get(`${x},${y},${z}`);
          if (c === undefined) continue;
          for (const t of c) {
            if (seen.has(t)) continue;
            seen.add(t);
            fn(t);
          }
        }
  }

  private range(b: THREE.Box3): [number, number, number, number, number, number] {
    const f = (v: number): number => Math.floor(v / GRID_CELL);
    return [f(b.min.x), f(b.min.y), f(b.min.z), f(b.max.x), f(b.max.y), f(b.max.z)];
  }
}
