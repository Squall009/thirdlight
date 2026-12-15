/**
 * What a streaming derive job is estimated to cost before it is sent, read on the page from the chunk payload it
 * already holds (nothing stored: no summary, no region file field), and the cut of a chunk's sections into the fewest
 * jobs whose estimates fit {@link JOB_COST_UNITS}.
 *
 * - **Units.** A section's derive costs about the same whatever its surface's size once it has any surface, and
 *   almost nothing when it is one value through (measured: about ten times less). So a section counts its cells when
 *   it is **not uniform** (a brick of mixed cells, or bricks of more than one value), and none when it is; its cells
 *   count {@link KIT_COST_FACTOR} times when a value it holds is of a material a kit binds (pieces are placed there,
 *   chosen and staggered per cell besides the surfaces).
 * - **Unknown.** A payload whose cells cannot be read without decoding (a packed layout) counts every section as not
 *   uniform, kitted when any of its chunk's values is: an unknown estimate of a stored chunk is cut, never sent whole
 *   on a guess.
 * - **The line.** {@link JOB_COST_UNITS} is about one frame of a worker on the floor machine. A single section over it
 *   goes alone (a section is the smallest unit a derive has).
 *
 * Pure: no I/O.
 */
import { BRICK_EDGE } from './brick-layout';
import type { ChunkPayload } from './chunk-wire';
import { NO_KIT, type PieceTable } from './piece-table';
import { valueMaterial } from './record';

/**
 * The most estimated units one streaming derive job carries: two not-uniform 16³ sections of plain materials, or one
 * of kitted materials (the demo's level-0 derives of whole kitted chunks ran up to 245 ms for eight such sections,
 * about 30 ms each, near a 33 ms frame).
 */
export const JOB_COST_UNITS = 8192;
/** How many times a not-uniform cell counts when its section holds a material a kit binds (pieces placed). */
export const KIT_COST_FACTOR = 2;

/** Whether `value`'s material draws kit pieces under `pieces`. */
function kitted(pieces: PieceTable | null, value: number): boolean {
  if (pieces === null) return false;
  const k = pieces.materialKit[valueMaterial(value)];
  return k !== undefined && k !== NO_KIT;
}

/**
 * Each section's estimated units (by section id, derive-assembly.ts `sectionIdOf` order: x, then z, then y fastest)
 * of a chunk of `chunkEdge` cells cut into sections of `sectionEdge`, from its payload and the world's piece table.
 * An air or uniform chunk is all zeros.
 */
export function sectionCostUnits(payload: ChunkPayload, chunkEdge: number, sectionEdge: number, pieces: PieceTable | null): number[] {
  const n = chunkEdge / sectionEdge;
  const out = new Array<number>(n * n * n).fill(0);
  if (payload.form !== 'stored') return out;
  const plane = payload.wire.plane;
  const cells = sectionEdge ** 3;
  const layout = plane.layout;
  if (layout.kind !== 'bricks' || sectionEdge % BRICK_EDGE !== 0) {
    let anyKit = false;
    for (let e = 0; e < plane.size && !anyKit; e++) anyKit = plane.meta[e]! > 0 && kitted(pieces, plane.values[e]!);
    return out.fill(cells * (anyKit ? KIT_COST_FACTOR : 1));
  }
  // Whether any live value of the chunk draws pieces: what a mixed brick (its cells not read here) is taken to hold.
  let chunkKit = false;
  for (let e = 0; e < plane.size && !chunkKit; e++) chunkKit = plane.meta[e]! > 0 && kitted(pieces, plane.values[e]!);
  const nb = chunkEdge / BRICK_EDGE;
  const per = sectionEdge / BRICK_EDGE;
  for (let x = 0; x < n; x++) for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) {
    let first = -1;
    let uniform = true;
    let kit = false;
    for (let bx = x * per; bx < (x + 1) * per; bx++) for (let bz = z * per; bz < (z + 1) * per; bz++) for (let by = y * per; by < (y + 1) * per; by++) {
      const b = (bx * nb + bz) * nb + by;
      if (((layout.mixed[b >>> 5]! >>> (b & 31)) & 1) !== 0) {
        uniform = false;
        kit ||= chunkKit;
        continue;
      }
      const entry = layout.brick[b]!;
      if (first < 0) first = entry;
      else if (entry !== first) uniform = false;
      kit ||= kitted(pieces, plane.values[entry]!);
    }
    if (!uniform) out[(x * n + z) * n + y] = cells * (kit ? KIT_COST_FACTOR : 1);
  }
  return out;
}

/**
 * The fewest groups of `costs`' indices whose sums each fit `line` (an index over the line alone is a group of its
 * own): one group when the whole fits. Groups are filled largest first into the least loaded, trying one more group
 * until all fit; each group's indices ascend, the groups in the order of their smallest index.
 */
export function cutByCost(costs: readonly number[], line: number = JOB_COST_UNITS): number[][] {
  const all = costs.map((_, i) => i);
  const sum = costs.reduce((s, c) => s + c, 0);
  if (sum <= line || costs.length <= 1) return [all];
  const over = all.filter((i) => costs[i]! > line);
  const rest = all.filter((i) => costs[i]! <= line).sort((a, b) => costs[b]! - costs[a]! || a - b);
  const restSum = rest.reduce((s, i) => s + costs[i]!, 0);
  let groups: number[][] = [];
  for (let k = Math.max(rest.length > 0 ? 1 : 0, Math.ceil(restSum / line)); k <= rest.length; k++) {
    const bins = Array.from({ length: k }, () => ({ load: 0, ids: [] as number[] }));
    for (const i of rest) {
      let at = bins[0]!;
      for (const b of bins) if (b.load < at.load) at = b;
      at.load += costs[i]!;
      at.ids.push(i);
    }
    if (bins.every((b) => b.load <= line)) {
      groups = bins.map((b) => b.ids);
      break;
    }
  }
  const out = [...over.map((i) => [i]), ...groups.filter((g) => g.length > 0)].map((g) => g.sort((a, b) => a - b));
  return out.sort((a, b) => a[0]! - b[0]!);
}
