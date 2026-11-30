/**
 * What the probes' placement (`probe-bricks.ts`) reads of the static scene:
 * where its surfaces are (marks) and what is inside it (solid), from what
 * the tracer and the surface cache already hold — generated architecture's
 * pieces and static models' distance-field bricks.
 *
 * Pure (no three.js, no device).
 */
import { DISTANCE_BRICK_CELLS, DISTANCE_BRICK_INSIDE, DISTANCE_BRICK_OUTSIDE, DISTANCE_BRICK_SIDE, distanceOfSample, type DistanceBrickSet } from '@thirdlight/project-model';

import { brickSide, latticeKey, runSteps, type ProbeMarks, type ProbeSolid, type Steps } from './probe-bricks';
import type { TraceArchitecture, TraceBox } from './tracer-objects';
import type { Affine } from './tracer-words';

type V3 = readonly number[];

/** A box's world bounds. */
function boxBounds(b: TraceBox): { min: number[]; max: number[] } {
  const [x, y, z, w] = [b.rotation[0] ?? 0, b.rotation[1] ?? 0, b.rotation[2] ?? 0, b.rotation[3] ?? 1];
  // |R| times the half extents: the rotated box's half size along each world axis.
  const r = [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
  const h = [0, 1, 2].map((a) => Math.abs(r[a]![0]!) * b.half[0]! + Math.abs(r[a]![1]!) * b.half[1]! + Math.abs(r[a]![2]!) * b.half[2]!);
  return { min: [0, 1, 2].map((a) => b.center[a]! - h[a]!), max: [0, 1, 2].map((a) => b.center[a]! + h[a]!) };
}

/** Generated architecture's pieces: every box and flat piece wants the finest probes (walls meet floors, openings, trims). */
export function architectureMarks(pieces: TraceArchitecture, marks: ProbeMarks): void {
  for (const b of pieces.boxes) {
    const { min, max } = boxBounds(b);
    marks.mark(min, max, 0);
  }
  const t = pieces.triangles;
  for (let i = 0; i + 8 < t.length; i += 9) {
    const min = [0, 1, 2].map((a) => Math.min(t[i + a]!, t[i + 3 + a]!, t[i + 6 + a]!));
    const max = [0, 1, 2].map((a) => Math.max(t[i + a]!, t[i + 3 + a]!, t[i + 6 + a]!));
    marks.mark(min, max, 0);
  }
}

/** A placed model piece: its world → local map, its field and its world box. */
export interface ProbeSolidModel {
  readonly worldToLocal: Affine;
  readonly set: DistanceBrickSet;
  readonly min: V3;
  readonly max: V3;
}

export interface ProbeSolidInput {
  readonly arch?: readonly TraceArchitecture[];
  readonly models?: readonly ProbeSolidModel[];
}

/** Items by the cells (of `cell` metres) their boxes touch: a point tests only its cell's. */
class BoxHash<T> {
  private readonly cells = new Map<number, T[]>();
  constructor(private readonly cell: number) {}
  add(min: V3, max: V3, item: T): void {
    const c = this.cell;
    for (let z = Math.floor(min[2]! / c); z <= Math.floor(max[2]! / c); z += 1) {
      for (let y = Math.floor(min[1]! / c); y <= Math.floor(max[1]! / c); y += 1) {
        for (let x = Math.floor(min[0]! / c); x <= Math.floor(max[0]! / c); x += 1) {
          const k = latticeKey(x, y, z);
          const list = this.cells.get(k);
          if (list === undefined) this.cells.set(k, [item]);
          else list.push(item);
        }
      }
    }
  }
  at(p: V3): readonly T[] {
    if (this.cells.size === 0) return NONE;
    const c = this.cell;
    return this.cells.get(latticeKey(Math.floor(p[0]! / c), Math.floor(p[1]! / c), Math.floor(p[2]! / c))) ?? NONE;
  }
}
const NONE: readonly never[] = [];

function insideBox(b: TraceBox, p: V3): boolean {
  const [x, y, z, w] = [b.rotation[0] ?? 0, b.rotation[1] ?? 0, b.rotation[2] ?? 0, b.rotation[3] ?? 1];
  const v = [p[0]! - b.center[0]!, p[1]! - b.center[1]!, p[2]! - b.center[2]!];
  // The inverse rotation (the conjugate) of v: v + 2 q' × (q' × v + w v), q' = −q.
  const q = [-x, -y, -z];
  const c1 = [q[1]! * v[2]! - q[2]! * v[1]! + w * v[0]!, q[2]! * v[0]! - q[0]! * v[2]! + w * v[1]!, q[0]! * v[1]! - q[1]! * v[0]! + w * v[2]!];
  const l = [v[0]! + 2 * (q[1]! * c1[2]! - q[2]! * c1[1]!), v[1]! + 2 * (q[2]! * c1[0]! - q[0]! * c1[2]!), v[2]! + 2 * (q[0]! * c1[1]! - q[1]! * c1[0]!)];
  return Math.abs(l[0]!) < b.half[0]! && Math.abs(l[1]!) < b.half[1]! && Math.abs(l[2]!) < b.half[2]!;
}

/** Whether a model-local point is inside its field: the brick's own answer, else its nearest sample's sign. */
export function insideDistanceBricks(set: DistanceBrickSet, local: V3): boolean {
  const size = set.voxel * DISTANCE_BRICK_CELLS;
  const f = [0, 1, 2].map((a) => (local[a]! - set.min[a]!) / size);
  const b = f.map(Math.floor);
  if (b.some((v, a) => v < 0 || v >= set.dims[a]!)) return false;
  const blk = set.bricks[b[0]! + set.dims[0] * (b[1]! + set.dims[1] * b[2]!)]!;
  if (blk === DISTANCE_BRICK_INSIDE) return true;
  if (blk === DISTANCE_BRICK_OUTSIDE) return false;
  const s = f.map((v, a) => Math.min(DISTANCE_BRICK_CELLS, Math.max(0, Math.round((v - b[a]!) * DISTANCE_BRICK_CELLS))));
  const q = set.samples[blk * DISTANCE_BRICK_SIDE ** 3 + s[0]! + DISTANCE_BRICK_SIDE * (s[1]! + DISTANCE_BRICK_SIDE * s[2]!)]!;
  return distanceOfSample(q, set.band) < 0;
}

/**
 * Whether a point is inside the static geometry (under a terrain, inside an architecture box or a model), and the ground's height
 * over it when only a terrain's ground holds it.
 */
export function probeSolid(input: ProbeSolidInput, hashCell: number): ProbeSolid {
  const boxes = new BoxHash<TraceBox>(hashCell);
  for (const a of input.arch ?? []) for (const b of a.boxes) {
    const { min, max } = boxBounds(b);
    boxes.add(min, max, b);
  }
  const models = new BoxHash<ProbeSolidModel>(hashCell);
  for (const m of input.models ?? []) models.add(m.min, m.max, m);
  /** Inside a box or a model. */
  const built = (p: V3): boolean => {
    for (const b of boxes.at(p)) if (insideBox(b, p)) return true;
    for (const m of models.at(p)) {
      if (p[0]! < m.min[0]! || p[1]! < m.min[1]! || p[2]! < m.min[2]! || p[0]! > m.max[0]! || p[1]! > m.max[1]! || p[2]! > m.max[2]!) continue;
      const w = m.worldToLocal;
      const l = [0, 1, 2].map((r) => w[r * 4]! * p[0]! + w[r * 4 + 1]! * p[1]! + w[r * 4 + 2]! * p[2]! + w[r * 4 + 3]!);
      if (insideDistanceBricks(m.set, l)) return true;
    }
    return false;
  };
  return {
    solid: (p) => built(p),
    // No ground under a point (heightfield terrain retired): the voxel world's probes are its own.
    ground: () => null,
  };
}
