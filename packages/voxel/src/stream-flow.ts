/**
 * The flow records a streamer's derives read (water/flow.ts: the world's
 * flow guides and its liquids' speed scales), what each derive job is
 * handed of them, and what a change of them derives again.
 *
 * A job is handed the guides' segments that reach its chunk (cut once a
 * chunk while the field holds), so a long river costs a job only its few
 * segments there. A change derives again only the liquid part, of the
 * resident chunks holding liquid that it reaches: a guide added, moved or
 * taken away, the chunks within its band (its half width and falloff) on
 * the ground, at any height; a liquid's speed scale changed, the chunks
 * holding that liquid (every liquid where the default scale changed).
 */
import { payloadHolds, type ChunkPayload } from './chunk-wire';
import { localIndex, VOXEL_SIZE_M, type ChunkCoord, type ChunkGrid } from './coords';
import { LIQUID_OPEN, liquidKindOfValue } from './liquid-kind';
import { DERIVED_PART, MATERIAL_ID_MAX, ROLE_MASK, ROLE_SHIFT, type VoxelRecord } from './record';
import { isLiquidRole } from './role-traits';
import type { SectionDerives } from './stream-sections';
import type { VoxelOverlay } from './voxel-overlay';
import { flowFieldKey, flowFieldNear, flowGuideBox, type FlowCells, type FlowField } from './water/flow';

/** What the flow needs from the streamer that owns the chunks. */
export interface FlowHost {
  readonly grid: ChunkGrid;
  readonly derives: SectionDerives | null;
  /** Every resident chunk with its content as the game sees it. */
  resident(): Iterable<ChunkCoord & { payload(): ChunkPayload }>;
  /** Main-thread ms an update may spend building derive jobs (asked each time). */
  deriveMs(): number;
}

/** A guide's key: what makes two guides answer alike. */
const guideKey = (f: FlowField, i: number): string => flowFieldKey({ guides: [f.guides[i]!], scales: [], defaultScale: 1 });

export class StreamFlow {
  private current: FlowField | null;
  private key: string;
  /** Each chunk's cut of the field (by chunk key), made when a job first asks. */
  private readonly cuts = new Map<string, FlowField | null>();

  constructor(
    private readonly host: FlowHost,
    field: FlowField | null,
  ) {
    this.current = field;
    this.key = flowFieldKey(field);
  }

  /** The field the derives read (null: none: surfaces flow by their slope alone). */
  get field(): FlowField | null {
    return this.current;
  }

  /** What a derive job of chunk (cx, cy, cz) is handed (null: nothing reaches it). */
  near(cx: number, cy: number, cz: number): FlowField | null {
    if (this.current === null) return null;
    const k = `${cx},${cy},${cz}`;
    let cut = this.cuts.get(k);
    if (cut === undefined) {
      const e = this.host.grid.edge;
      cut = flowFieldNear(this.current, { minX: cx * e, minY: cy * e, minZ: cz * e, maxX: cx * e + e - 1, maxY: cy * e + e - 1, maxZ: cz * e + e - 1 });
      this.cuts.set(k, cut);
    }
    return cut;
  }

  /**
   * Sets the field (a guide or a liquid's flow changed). What it derives again swaps in together (the returned group;
   * 0 when nothing changed or the streamer derives nothing), with the storage chunks it derives again.
   */
  set(field: FlowField | null): { group: number; chunks: ChunkCoord[] } {
    const key = flowFieldKey(field);
    if (key === this.key) return { group: 0, chunks: [] };
    const before = this.current;
    this.current = field;
    this.key = key;
    this.cuts.clear();
    const d = this.host.derives;
    if (d === null) return { group: 0, chunks: [] };
    // The guides that came or went (a moved one is both), as ground boxes in metres.
    const was = new Map<string, number>();
    before?.guides.forEach((_, i) => was.set(guideKey(before, i), i));
    const now = new Set<string>();
    const boxes: Array<[number, number, number, number]> = [];
    field?.guides.forEach((g, i) => {
      const k = guideKey(field, i);
      now.add(k);
      if (!was.has(k)) {
        const b = flowGuideBox(g);
        if (b !== null) boxes.push(b);
      }
    });
    for (const [k, i] of was) {
      if (now.has(k)) continue;
      const b = flowGuideBox(before!.guides[i]!);
      if (b !== null) boxes.push(b);
    }
    const scaled = scaleChanges(before, field);
    const side = this.host.grid.edge * VOXEL_SIZE_M;
    const reaches = (cx: number, cz: number): boolean => boxes.some(([x0, x1, z0, z1]) => (cx + 1) * side >= x0 && cx * side <= x1 && (cz + 1) * side >= z0 && cz * side <= z1);
    const group = d.newGroup();
    const chunks: ChunkCoord[] = [];
    for (const c of this.host.resident()) {
      const p = c.payload();
      if (!payloadHolds(p, (v) => isLiquidRole((v >>> ROLE_SHIFT) & ROLE_MASK))) continue;
      const touched = reaches(c.cx, c.cz) || (scaled !== null && payloadHolds(p, (v) => isLiquidRole((v >>> ROLE_SHIFT) & ROLE_MASK) && (scaled === 'all' || scaled.has(v & MATERIAL_ID_MAX))));
      if (!touched) continue;
      chunks.push({ cx: c.cx, cy: c.cy, cz: c.cz });
      d.rederiveChunk(c.cx, c.cy, c.cz, group, DERIVED_PART.liquid);
    }
    d.request(this.host.deriveMs(), true);
    d.settleGroup(group);
    return { group, chunks };
  }
}

/** The liquids whose speed scale differs between two fields ('all': the default changed; null: none). */
function scaleChanges(a: FlowField | null, b: FlowField | null): Set<number> | 'all' | null {
  const da = a?.defaultScale ?? 1;
  const db = b?.defaultScale ?? 1;
  if (da !== db) return 'all';
  const of = (f: FlowField | null): Map<number, number> => {
    const m = new Map<number, number>();
    for (let i = 0; f !== null && i + 1 < f.scales.length; i += 2) m.set(f.scales[i]!, f.scales[i + 1]!);
    return m;
  };
  const ma = of(a);
  const mb = of(b);
  const out = new Set<number>();
  for (const id of new Set([...ma.keys(), ...mb.keys()])) if ((ma.get(id) ?? da) !== (mb.get(id) ?? db)) out.add(id);
  return out.size === 0 ? null : out;
}

/** What the flow reads of a streamer: its grid, its resident chunks and their cells as the game sees them. */
export interface ResidentCells {
  readonly grid: ChunkGrid;
  isResident(cx: number, cy: number, cz: number): boolean;
  voxelAt(x: number, y: number, z: number, out: VoxelRecord): VoxelRecord;
  readonly overlay: Pick<VoxelOverlay, 'chunkReader' | 'chunkMayHold'>;
}

const isLiquid = (value: number): boolean => liquidKindOfValue(value) > 0;

/**
 * A streamer's cells as the flow reads them: a cell of a chunk that is not resident reads as air. For one question,
 * asked at once: the chunk of the cell read last is kept, so what is written or streamed after that may be missed.
 */
export function residentFlowCells(s: ResidentCells): FlowCells {
  const { shift, mask } = s.grid;
  // The chunk of the last cell: a question reads many of one chunk in a row.
  let [ax, ay, az] = [NaN, NaN, NaN];
  let read: ((i: number) => number) | null = null;
  const v: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };
  return {
    kind: (x, y, z) => {
      const cx = x >> shift;
      const cy = y >> shift;
      const cz = z >> shift;
      if (cx !== ax || cy !== ay || cz !== az) {
        ax = cx;
        ay = cy;
        az = cz;
        read = s.isResident(cx, cy, cz) ? s.overlay.chunkReader(cx, cy, cz, liquidKindOfValue) : null;
      }
      return read === null ? LIQUID_OPEN : read(localIndex(s.grid, x & mask, y & mask, z & mask));
    },
    material: (x, y, z) => (s.isResident(x >> shift, y >> shift, z >> shift) ? s.voxelAt(x, y, z, v).material : 0),
    chunks: { shift, mayHold: (cx, cy, cz) => s.isResident(cx, cy, cz) && s.overlay.chunkMayHold(cx, cy, cz, isLiquid) },
  };
}
