/**
 * A glowing liquid's cells handed to the light volume's emitters by the voxel surfaces' own rule.
 *
 * Every derived output but the liquid's own reads a liquid cell as the air it stands in, so a chunk's shader grid
 * (what the volume's colours, glows and emitters read) has no entry where lava lies. Here each level-0 chunk's liquid
 * (the liquid part's runs) is kept, and the grids the volume's glows and emitters read are the shader grids with the
 * cells of every glowing liquid written in as that liquid's entry (its own chunk's and, in the grid's one-cell border,
 * its neighbours'): the open cells beside lava then take its glow and aim at its faces as at any glowing material's
 * (voxel-light-volume-colours.ts `volumeCellGlow`, voxel-light-volume-emitters.ts). Nothing else of the volume changes:
 * its colours read the shader grids as they are, its walk and its light stops never see a liquid.
 */
import { MATERIAL_BITS, MEDIUM_RUN_BYTES, mediumRun, type LiquidPart } from '@thirdlight/voxel';

import type { VolumeChunkGrid } from './voxel-light-volume-colours';
import { VOLUME_CHUNK_EDGE as EDGE, VOLUME_GRID_SIDE as SIDE } from './voxel-light-volume-layout';

const MATERIAL_MASK = (1 << MATERIAL_BITS) - 1;

/** A chunk's liquid as runs (cells from its corner): x, z, rows y0 … y1 − 1, material. */
type Runs = { readonly count: number; readonly runs: Uint8Array };

const key = (cx: number, cy: number, cz: number): string => `${cx},${cy},${cz}`;

/** The volume's glow grids: the shader grids with glowing liquid cells written in, made on the first ask after a change. */
export class VolumeLiquidGlow {
  private readonly liquid = new Map<string, Runs>();
  private readonly made = new Map<string, VolumeChunkGrid | undefined>();

  /**
   * `cells`: the level-0 chunks' shader grids (by `cx,cy,cz`). `glows`: whether a material id glows now.
   */
  constructor(
    private readonly cells: ReadonlyMap<string, VolumeChunkGrid>,
    private readonly glows: (material: number) => boolean,
  ) {}

  /** Bytes kept on the page: the runs, and each glow grid made as a copy of its shader grid (a chunk beside glowing liquid). */
  get bytes(): number {
    let n = 0;
    for (const r of this.liquid.values()) n += r.runs.byteLength;
    for (const [k, g] of this.made) if (g instanceof Uint16Array && g !== this.cells.get(k)) n += g.byteLength;
    return n;
  }

  /**
   * A level-0 chunk's liquid part arrived (null: it has none, or went). Returns whether a glowing liquid's cells were
   * there before or are now (the bricks round it are then written again).
   */
  set(cx: number, cy: number, cz: number, part: LiquidPart | null): boolean {
    const k = key(cx, cy, cz);
    const was = this.liquid.get(k);
    if (part === null || part.runCount === 0) this.liquid.delete(k);
    else this.liquid.set(k, { count: part.runCount, runs: part.runs.slice(0, part.runCount * MEDIUM_RUN_BYTES) });
    const glowed = (was !== undefined && this.anyGlows(was)) || (part !== null && this.anyGlows({ count: part.runCount, runs: part.runs }));
    if (glowed) this.forget(cx, cy, cz);
    return glowed;
  }

  /** The chunk's grid changed (or a material's glow did): the glow grids it and its neighbours read are made again. */
  forget(cx: number, cy: number, cz: number): void {
    for (const [dx, dy, dz] of AROUND) this.made.delete(key(cx + dx, cy + dy, cz + dz));
  }

  /** Every glow grid is made again (the materials' glows changed). */
  forgetAll(): void {
    this.made.clear();
  }

  /** The grid the glows and emitters read for chunk `k` (`cx,cy,cz`): its shader grid, with glowing liquid written in. */
  get(k: string): VolumeChunkGrid | undefined {
    if (this.made.has(k)) return this.made.get(k);
    const g = this.make(k);
    this.made.set(k, g);
    return g;
  }

  private anyGlows(r: Runs): boolean {
    for (let i = 0; i < r.count; i++) if (this.glows(mediumRun(r.runs, i).material & MATERIAL_MASK)) return true;
    return false;
  }

  private make(k: string): VolumeChunkGrid | undefined {
    const base = this.cells.get(k);
    const [cx, cy, cz] = k.split(',').map(Number) as [number, number, number];
    let out: Uint16Array | null = null;
    for (const [dx, dy, dz] of AROUND) {
      const r = this.liquid.get(key(cx + dx, cy + dy, cz + dz));
      if (r === undefined) continue;
      for (let i = 0; i < r.count; i++) {
        const run = mediumRun(r.runs, i);
        const m = run.material & MATERIAL_MASK;
        if (!this.glows(m)) continue;
        // The run's cells in this chunk's frame, within its grid and border (−1 … 32).
        const x = run.x + dx * EDGE;
        const z = run.z + dz * EDGE;
        if (x < -1 || x > EDGE || z < -1 || z > EDGE) continue;
        for (let y = run.y0 + dy * EDGE; y < run.y1 + dy * EDGE; y++) {
          if (y < -1 || y > EDGE) continue;
          out ??= expand(base);
          const at = ((x + 1) * SIDE + (z + 1)) * SIDE + (y + 1);
          // A liquid lies only where the shader grid is open (liquid reads as air there).
          if (out[at] === 0) out[at] = m;
        }
      }
    }
    return out ?? base;
  }
}

/** The chunk and its six face neighbours (whose border cells it reads). */
const AROUND: readonly (readonly [number, number, number])[] = [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

/** A grid as its own full copy (a chunk of one entry spelt out; none: all open). */
function expand(g: VolumeChunkGrid | undefined): Uint16Array {
  if (g instanceof Uint16Array) return g.slice();
  return new Uint16Array(SIDE * SIDE * SIDE).fill(typeof g === 'number' ? g : 0);
}
