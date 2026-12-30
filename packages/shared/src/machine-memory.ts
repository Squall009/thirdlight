/**
 * The machine's memory as a page may be told it: two whole numbers of GiB, the system's and a discrete GPU's
 * dedicated memory, each rounded down (the system's to a power of two, a GPU's to a size cards are sold with) so that no
 * finer figure (a fingerprint) crosses. The desktop shell's main process puts them on the game's URL as query fields; a web page honours the same fields; the page
 * clamps and buckets them again before the memory table reads them (project-model quality-levels.ts `memoryScale`).
 * Shared here because the shell (which imports nothing else of the engine) and the page both read the same names
 * and buckets.
 */

/** The query fields: `?sysmem=16&gpumem=8` (GiB). */
export const MACHINE_MEMORY_URL_PARAMS = Object.freeze({ system: 'sysmem', gpu: 'gpumem' } as const);

/** The largest figure taken (GiB): past it a machine reads as this. */
export const MACHINE_MEMORY_MAX_GIB = 1024;

/** A figure in GiB rounded down to a power of two within 1 to {@link MACHINE_MEMORY_MAX_GIB} (null: not a positive number, or under 1 GiB). */
export function bucketMemoryGiB(gib: number): number | null {
  if (!Number.isFinite(gib) || gib < 1) return null;
  return Math.min(MACHINE_MEMORY_MAX_GIB, 2 ** Math.floor(Math.log2(gib)));
}

/** The sizes graphics cards are sold with (GiB). */
const GPU_MEMORY_SIZES_GIB = [1, 2, 3, 4, 5, 6, 8, 10, 11, 12, 16, 20, 24, 32, 40, 48, 64, 80, 96, 128, 192, 256] as const;
/** The margin on a card's memory: a driver keeps some of it back, so a 32 GB card reads 31.4 to 31.8 GiB, a 24 GB one 23.7. Smaller than the step between any two sizes. */
const GPU_MEMORY_MARGIN = 1.06;

/** A GPU's dedicated memory as the size its card is sold with (GiB), an odd one the size below (null: not a number, or under 1 GiB). */
export function gpuMemorySizeGiB(gib: number): number | null {
  if (!Number.isFinite(gib)) return null;
  return GPU_MEMORY_SIZES_GIB.filter((size) => size <= gib * GPU_MEMORY_MARGIN).at(-1) ?? null;
}

/** What a page was told of its machine's memory (each absent: not told). */
export interface MachineMemoryFigures {
  readonly systemGiB?: number;
  readonly gpuGiB?: number;
}

/**
 * The margin a reporter puts on the system's memory before bucketing it: an operating system reports less than the
 * memory installed (firmware, integrated graphics and the kernel keep some), so a "16 GB" machine reads 15.8 GiB, an
 * "8 GB" one 7.6; strict rounding down would take each for the size below. 1.25 lifts every such reading to its
 * installed size and leaves an odd one between sizes (12, 24 GiB) at the size below.
 */
export const SYSTEM_MEMORY_MARGIN = 1.25;

/** The system's memory as a reporter buckets it: 2^floor(log2(GiB × {@link SYSTEM_MEMORY_MARGIN})) (null as {@link bucketMemoryGiB}). */
export function bucketSystemMemoryGiB(gib: number): number | null {
  return bucketMemoryGiB(gib * SYSTEM_MEMORY_MARGIN);
}

/**
 * The query string a reporter puts on the game's URL (`sysmem=16&gpumem=8`; '' when there is none): the system's
 * memory with its margin ({@link bucketSystemMemoryGiB}), a GPU's as its card's size ({@link gpuMemorySizeGiB}). The
 * page's own reading ({@link machineMemoryFromQuery}) rounds the system's down strictly.
 */
export function machineMemoryQuery(f: MachineMemoryFigures): string {
  const parts: string[] = [];
  const sys = f.systemGiB === undefined ? null : bucketSystemMemoryGiB(f.systemGiB);
  const gpu = f.gpuGiB === undefined ? null : gpuMemorySizeGiB(f.gpuGiB);
  if (sys !== null) parts.push(`${MACHINE_MEMORY_URL_PARAMS.system}=${sys}`);
  if (gpu !== null) parts.push(`${MACHINE_MEMORY_URL_PARAMS.gpu}=${gpu}`);
  return parts.join('&');
}

/** The figures a page's query string carries, clamped and bucketed again (a field that is not a plain whole number is left out). */
export function machineMemoryFromQuery(search: string): MachineMemoryFigures {
  const q = new URLSearchParams(search);
  const read = (name: string, round: (gib: number) => number | null): number | null => {
    const v = q.get(name);
    return v !== null && /^\d{1,6}$/.test(v) ? round(Number(v)) : null;
  };
  const sys = read(MACHINE_MEMORY_URL_PARAMS.system, bucketMemoryGiB);
  const gpu = read(MACHINE_MEMORY_URL_PARAMS.gpu, gpuMemorySizeGiB);
  return { ...(sys !== null ? { systemGiB: sys } : {}), ...(gpu !== null ? { gpuGiB: gpu } : {}) };
}
