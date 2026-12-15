/**
 * The resident-bytes report: per entry of the tier's memory budget table on
 * the page's machine (project-model `memoryBudgetOn`: the floor table
 * `MEMORY_BUDGET_BY_TIER` with the cache-like GPU rows scaled by the machine
 * figure the adapter's diagnostics carry), the bytes its system holds now
 * against its budget, its floor and scale, and the page and GPU sums against
 * the target (the machine's GPU target where it has one). The far field's GPU
 * row stays at its floor: the far field selects in the simulation's realm,
 * which is told nothing of the machine. Each number is the system's own count, read where it already is:
 * the voxel streamers' and the physics memory through the threads'
 * resident-bytes registries (the simulation worker posts its reading with
 * each tick), the texture streamer's, the scene streaming's, the probes' and
 * the surface cache's from the adapter's diagnostics (the far field's GPU
 * bytes are its views' registry reading). A budget whose system keeps no count on the
 * page reads null, never a guess.
 */
import { MEMORY_BUDGET_BY_TIER, memoryBudgetOn, type FrameBudget, type MachineMemory, type MemoryBudgetEntry } from '@thirdlight/runtime';

type LightingTier = FrameBudget['tier'];
import type { MemoryBudgetId, ResidentReading } from '@thirdlight/shared';

/** One budget's row. */
export interface ProfileMemoryRow {
  readonly id: MemoryBudgetId;
  readonly label: string;
  readonly side: MemoryBudgetEntry['side'];
  /** Bytes held now (null: no count here). */
  readonly resident: number | null;
  /** The budget the system holds to now (the table's on the machine, or the system's own where it reports one). */
  readonly budget: number;
  /** The floor table's bytes, and the scale the machine gives the row (1: it does not scale, or the floor). */
  readonly floor: number;
  readonly scale: number;
  /** resident ÷ budget (null: no count). */
  readonly use: number | null;
}

/** One side's sums: what is held (of the rows that know), the rows' budgets, the tier's target (null: none of its own yet). */
export interface ProfileMemorySide {
  readonly resident: number;
  readonly budget: number;
  readonly target: number | null;
}

export interface ProfileMemory {
  readonly tier: LightingTier;
  readonly rows: readonly ProfileMemoryRow[];
  readonly page: ProfileMemorySide;
  readonly gpu: ProfileMemorySide;
}

/** The adapter's diagnostics fields the report reads (each absent part reads as no count). */
interface MemoryDiagnostics {
  readonly textures?: { readonly residentBytes?: number; readonly budgetBytes?: number };
  readonly streaming?: { readonly residentBytes?: number; readonly budgetBytes?: number };
  readonly probes?: { readonly textureBytes?: number; readonly budgetBytes?: number };
  readonly surfaceCache?: { readonly usedBytes?: number; readonly budgetBytes?: number };
  readonly quality?: { readonly memory?: { readonly machine?: MachineMemory | null } };
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/**
 * The report at `tier` from the threads' readings (the page's own and the
 * simulation worker's last) and the adapter's diagnostics.
 */
export function memoryReport(tier: LightingTier, readings: readonly ResidentReading[], diagnostics: unknown): ProfileMemory {
  const d = (diagnostics ?? {}) as MemoryDiagnostics;
  const fromThreads = (id: MemoryBudgetId): number | null => {
    let sum: number | null = null;
    for (const r of readings) {
      const v = num(r[id]);
      if (v !== null) sum = (sum ?? 0) + v;
    }
    return sum;
  };
  const seen: Partial<Record<MemoryBudgetId, { resident: number | null; budget: number | null }>> = {
    voxelStream: { resident: fromThreads('voxelStream'), budget: null },
    physics: { resident: fromThreads('physics'), budget: null },
    textures: { resident: num(d.textures?.residentBytes), budget: num(d.textures?.budgetBytes) },
    probes: { resident: num(d.probes?.textureBytes), budget: num(d.probes?.budgetBytes) },
    surfaceCache: { resident: num(d.surfaceCache?.usedBytes), budget: num(d.surfaceCache?.budgetBytes) },
  };
  const floor = MEMORY_BUDGET_BY_TIER[tier];
  const table = memoryBudgetOn(tier, d.quality?.memory?.machine ?? null);
  const rows = table.entries.map((e, i): ProfileMemoryRow => {
    const s = seen[e.id];
    const resident = s?.resident ?? fromThreads(e.id);
    const least = floor.entries[i]!.bytes;
    const bytes = e.id === 'farGpu' ? least : e.bytes;
    const budget = s?.budget ?? bytes;
    return { id: e.id, label: e.label, side: e.side, resident, budget, floor: least, scale: least > 0 ? bytes / least : 1, use: resident !== null && budget > 0 ? resident / budget : null };
  });
  const side = (which: 'page' | 'gpu'): ProfileMemorySide => {
    const of = rows.filter((r) => r.side === which);
    return { resident: of.reduce((n, r) => n + (r.resident ?? 0), 0), budget: of.reduce((n, r) => n + r.budget, 0), target: table.target?.[which] ?? null };
  };
  return { tier, rows, page: side('page'), gpu: side('gpu') };
}
