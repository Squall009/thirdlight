/**
 * The probes the followed scenes' bakes hold, as the probe lighting takes them (`probe-brick-keeper.ts`): a saved
 * brick's texels are in the file as they are drawn. A bake read, let go or made again leaves the bricks it does not
 * change as they are.
 */
import { DEFAULT_PROBE_SPACING } from '@thirdlight/project-model';

import type { ProbeTileForGpu } from './probe-atlas';
import { onBrickLattice, PROBE_BRICK_SIDE } from './probe-bricks';
import { coarsestSide } from './probe-brick-cells';
import type { BrickSource, SourceBrick } from './probe-brick-keeper';
import { PROBE_BRICK_HALVES } from './probe-pack';
import type { SavedProbeTile, SavedSurfaceLight } from './surface-bake-file';
import { gridKeyOfTile } from './surface-probes';

/** Numbers of a slice of a brick's texels, and slices it has. */
const SLICE = PROBE_BRICK_SIDE * PROBE_BRICK_SIDE * 4;
const SLICES = PROBE_BRICK_HALVES / SLICE;

/** Whether `t` is a brick as the live probes have them; anything else is found as a tile of its own (older bakes' rooms). */
const isBrick = (t: SavedProbeTile): boolean => t.brick && t.resolution.every((n) => n === PROBE_BRICK_SIDE) && onBrickLattice(t.min, t.max, DEFAULT_PROBE_SPACING);

export class SavedBricks implements BrickSource {
  readonly coarsest = coarsestSide(DEFAULT_PROBE_SPACING);
  bricks: readonly SourceBrick[] = [];
  others: readonly ProbeTileForGpu[] = [];
  /** Bricks may hold other light than was told of last. */
  waiting = false;
  private tiles: SavedProbeTile[] = [];
  /** By place, the tile told of last. */
  private told: ReadonlyMap<string, SavedProbeTile> = new Map();

  get count(): number {
    return this.bricks.length + this.others.length;
  }

  /** The scenes' saved light now, in order: of two bricks at one place the later scene's is drawn. */
  set(ready: readonly (readonly [string, SavedSurfaceLight])[]): void {
    const at = new Map<string, SavedProbeTile>();
    const others: ProbeTileForGpu[] = [];
    for (const [sceneId, s] of ready) {
      for (const p of s.probes) {
        if (isBrick(p)) {
          at.set(gridKeyOfTile(p.key), p);
          continue;
        }
        const [nx, ny] = p.resolution;
        others.push({ key: `saved:${sceneId}:${p.key}`, sceneId, grid: { min: [...p.min], max: [...p.max], resolution: [...p.resolution], asset: '' }, packed: { data: p.data, nx, ny, depth: p.data.length / (nx * ny * 4) }, validity: p.validity });
      }
    }
    this.bricks = [...at].map(([key, { min, max }]) => ({ key, min, max }));
    this.tiles = [...at.values()];
    this.others = others;
    this.waiting = true;
  }

  changed(tell: (brick: number) => void): void {
    if (!this.waiting) return;
    this.waiting = false;
    const told = new Map<string, SavedProbeTile>();
    this.bricks.forEach(({ key }, i) => {
      const tile = this.tiles[i]!;
      told.set(key, tile);
      if (this.told.get(key) !== tile) tell(i);
    });
    this.told = told;
  }

  lit(): boolean {
    return true;
  }

  pack(i: number, out: Uint16Array, at: number, slice: number, validity: Float32Array): boolean {
    const { data, validity: is } = this.tiles[i]!;
    for (let z = 0; z < SLICES; z += 1) out.set(data.subarray(z * SLICE, (z + 1) * SLICE), at + z * slice);
    if (is.every((v, l) => v === validity[l])) return false;
    validity.set(is);
    return true;
  }
}
