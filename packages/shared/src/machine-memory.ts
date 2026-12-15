/**
 * The machine's memory as a page may be told it: two whole numbers of GiB, the system's and a discrete GPU's
 * dedicated memory, each rounded down to a power of two so that no finer figure (a fingerprint) crosses. The desktop
 * shell's main process puts them on the game's URL as query fields; a web page honours the same fields; the page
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

/** What a page was told of its machine's memory (each absent: not told). */
export interface MachineMemoryFigures {
  readonly systemGiB?: number;
  readonly gpuGiB?: number;
}

/** The query string carrying the figures (`sysmem=16&gpumem=8`, bucketed; '' when there is none). */
export function machineMemoryQuery(f: MachineMemoryFigures): string {
  const parts: string[] = [];
  const sys = f.systemGiB === undefined ? null : bucketMemoryGiB(f.systemGiB);
  const gpu = f.gpuGiB === undefined ? null : bucketMemoryGiB(f.gpuGiB);
  if (sys !== null) parts.push(`${MACHINE_MEMORY_URL_PARAMS.system}=${sys}`);
  if (gpu !== null) parts.push(`${MACHINE_MEMORY_URL_PARAMS.gpu}=${gpu}`);
  return parts.join('&');
}

/** The figures a page's query string carries, clamped and bucketed again (a field that is not a plain whole number is left out). */
export function machineMemoryFromQuery(search: string): MachineMemoryFigures {
  const q = new URLSearchParams(search);
  const read = (name: string): number | null => {
    const v = q.get(name);
    return v !== null && /^\d{1,6}$/.test(v) ? bucketMemoryGiB(Number(v)) : null;
  };
  const sys = read(MACHINE_MEMORY_URL_PARAMS.system);
  const gpu = read(MACHINE_MEMORY_URL_PARAMS.gpu);
  return { ...(sys !== null ? { systemGiB: sys } : {}), ...(gpu !== null ? { gpuGiB: gpu } : {}) };
}
