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

/** A brick of a bake: its place, and its probes as the file has them. */
interface SavedBrick extends SourceBrick {
  readonly tile: SavedProbeTile;
}

/** A bake's probe tiles: its bricks as the live probes have them, and anything else (older bakes' rooms), which stands as a tile of its own. */
interface BakesProbes {
  readonly bricks: readonly SavedBrick[];
  readonly others: readonly SavedProbeTile[];
}

/** By bake: told apart once, the same for as long as it is kept. */
const apart = new WeakMap<SavedSurfaceLight, BakesProbes>();

function probesOf(saved: SavedSurfaceLight): BakesProbes {
  const had = apart.get(saved);
  if (had !== undefined) return had;
  const bricks: SavedBrick[] = [];
  const others: SavedProbeTile[] = [];
  for (const tile of saved.probes) {
    const { min, max, resolution: r } = tile;
    const cube = r[0] === PROBE_BRICK_SIDE && r[1] === PROBE_BRICK_SIDE && r[2] === PROBE_BRICK_SIDE;
    if (tile.brick && cube && onBrickLattice(min, max, DEFAULT_PROBE_SPACING)) bricks.push({ key: gridKeyOfTile(tile.key), min, max, tile });
    else others.push(tile);
  }
  const made = { bricks, others };
  apart.set(saved, made);
  return made;
}

/** The bricks of several bakes, no two at one place: of two there the later bake's. */
function oneAtEach(bakes: readonly (readonly SavedBrick[])[]): SavedBrick[] {
  // A bake has no two at one place.
  if (bakes.length === 1) return [...bakes[0]!];
  const at = new Map<string, SavedBrick>();
  for (const bricks of bakes) for (const b of bricks) at.set(b.key, b);
  return [...at.values()];
}

export class SavedBricks implements BrickSource {
  readonly coarsest = coarsestSide(DEFAULT_PROBE_SPACING);
  bricks: readonly SavedBrick[] = [];
  others: readonly ProbeTileForGpu[] = [];
  /** Bricks may hold other light than was told of last. */
  waiting = false;
  /** Those that were there when it was told of last. */
  private told: ReadonlySet<SavedBrick> = new Set();

  get count(): number {
    return this.bricks.length + this.others.length;
  }

  /** The scenes' saved light now, in order: of two bricks at one place the later scene's is drawn. */
  set(ready: readonly (readonly [string, SavedSurfaceLight])[]): void {
    const bakes = ready.map(([sceneId, s]) => ({ sceneId, ...probesOf(s) }));
    this.bricks = oneAtEach(bakes.map((b) => b.bricks).filter((b) => b.length > 0));
    this.others = bakes.flatMap(({ sceneId, others }) =>
      others.map(({ key, min, max, resolution, data, validity }) => {
        const [nx, ny] = resolution;
        return { key: `saved:${sceneId}:${key}`, sceneId, grid: { min: [...min], max: [...max], resolution: [...resolution], asset: '' }, packed: { data, nx, ny, depth: data.length / (nx * ny * 4) }, validity };
      }),
    );
    this.waiting = true;
  }

  changed(tell: (brick: number) => void): void {
    if (!this.waiting) return;
    this.waiting = false;
    const before = this.told;
    this.bricks.forEach((b, i) => {
      if (!before.has(b)) tell(i);
    });
    this.told = new Set(this.bricks);
  }

  lit(): boolean {
    return true;
  }

  pack(i: number, out: Uint16Array, at: number, slice: number, validity: Float32Array): boolean {
    const { data, validity: is } = this.bricks[i]!.tile;
    for (let z = 0; z < SLICES; z += 1) out.set(data.subarray(z * SLICE, (z + 1) * SLICE), at + z * slice);
    if (is.every((v, l) => v === validity[l])) return false;
    validity.set(is);
    return true;
  }
}
