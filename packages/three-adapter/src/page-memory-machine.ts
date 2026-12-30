/**
 * What the page knows of its machine's memory, held once beside the quality control: the figure the memory table
 * scales the cache-like GPU budgets by (project-model quality-levels.ts `memoryScale`). Fixed when the renderer is up
 * (its GPU class), before the first GPU pool is made; nothing grows by trying allocations.
 *
 * - The system's memory: the page's `?sysmem=` (the desktop shell's report, or a web export's link), else the
 *   browser's coarse `navigator.deviceMemory`, else the 8 GB floor machine. Both query fields rounded again here
 *   (shared `machineMemoryFromQuery`).
 * - A discrete GPU's dedicated memory: `?gpumem=` (the desktop shell asks the operating system), else the least the card
 *   the browser names is sold with (project-model graphics-cards.ts), else unknown. A figure told is never taken past
 *   the most the named card has: a machine may hold a second, larger card that the page does not draw on. The name also
 *   tells a discrete card where WebGPU says too little (every Radeon). It is read once and not kept.
 * - A player's "texture memory" setting lowers the scale, and raises it only where the figure its GPU is judged by
 *   was not told (a discrete GPU's `?gpumem=`, whatever its name, any other's `?sysmem=`: project-model `playerMayRaise`).
 * - An out-of-memory error from a pool's array creation, or a lost device, stops the scale at 1 for the rest of the
 *   page (the pools shrink in the background, never dropped); after a lost device the tab's next start is at 1 too
 *   (a `sessionStorage` flag, never `localStorage` or a save).
 *
 * The figure never leaves the page: not to the simulation, a save, a net message or `ctx`.
 */
import type { DeviceGpuClass, LightingTier, MachineMemory } from '@thirdlight/project-model';
import { deviceGpuClassOf, gpuTarget, graphicsCardMemory, graphicsCardVendor, memoryScale } from '@thirdlight/project-model';
import { pageCardName } from './page-gpu';
import { bucketMemoryGiB, machineMemoryFromQuery } from '@thirdlight/shared';

/** The tab's flag that its device was lost: the next start holds the floor. */
export const MEMORY_FLOOR_SESSION_KEY = 'thirdlight:memory-floor';

/** Why the scale stopped at 1. */
export type MemoryStop = 'out-of-memory' | 'device-lost' | 'lost-before';

/** The part of `sessionStorage` read (absent: none: a worker, Node). */
export interface SessionLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface PageMemoryOptions {
  /** The page's query string. */
  readonly search: string;
  /** `navigator.deviceMemory` (GiB; absent: the browser does not say). */
  readonly deviceMemory?: number;
  readonly session?: SessionLike | null;
  /** The graphics card as the browser names it (null: it does not); asked at most once, and only where a GPU may have memory of its own. */
  readonly cardName?: () => string | null;
  /** The figure changed (fixed, a player's setting, a stop): the budgets are to be read again. */
  readonly changed?: () => void;
}

/** What the diagnostics show of the figure. */
export interface PageMemoryDiagnostics {
  /** The machine as the table reads it (null: not fixed yet, or stopped). */
  readonly machine: MachineMemory | null;
  readonly stopped: MemoryStop | null;
}

export class PageMemory {
  private readonly systemGiB: number;
  private gpuGiB: number | undefined;
  private gpuByName = false;
  private readonly systemReported: boolean;
  private gpuClass: DeviceGpuClass | null = null;
  private player: number | undefined;
  private stoppedBy: MemoryStop | null;

  constructor(private readonly o: PageMemoryOptions) {
    const told = machineMemoryFromQuery(o.search);
    const hint = o.deviceMemory === undefined ? null : (bucketMemoryGiB(o.deviceMemory) ?? 1);
    this.systemGiB = told.systemGiB ?? hint ?? 8;
    this.gpuGiB = told.gpuGiB;
    this.systemReported = told.systemGiB !== undefined;
    this.stoppedBy = o.session?.getItem(MEMORY_FLOOR_SESSION_KEY) === '1' ? 'lost-before' : null;
  }

  /** The renderer is up: its GPU's class and WebGPU's word for its maker fix the figure (the first call only: pools are sized from it). */
  fix(gpuClass: DeviceGpuClass, vendor?: string): void {
    if (this.gpuClass !== null) return;
    this.gpuClass = gpuClass;
    if (gpuClass === 'discrete' || gpuClass === 'unknown') this.readCard(vendor);
    this.o.changed?.();
  }

  private readCard(vendor: string | undefined): void {
    const name = this.o.cardName?.() ?? null;
    if (name === null) return;
    // On a machine with two GPUs the browser may name the one the page does not draw on.
    const maker = graphicsCardVendor(name);
    if (maker === null || (vendor !== undefined && vendor.toLowerCase() !== maker)) return;
    if (this.gpuClass === 'unknown') this.gpuClass = deviceGpuClassOf({ api: 'webgpu', vendor: maker, description: name }) === 'discrete' ? 'discrete' : 'unknown';
    const card = graphicsCardMemory(name);
    if (this.gpuClass !== 'discrete' || card === null) return;
    this.gpuByName = this.gpuGiB === undefined;
    this.gpuGiB = Math.min(this.gpuGiB ?? card.least, card.most);
  }

  /** A player's "texture memory" (a scale, 1 to `PLAYER_MEMORY_SCALE_MAX`; null: none). */
  setPlayer(scale: number | null): void {
    const next = scale === null || !Number.isFinite(scale) ? undefined : scale;
    if (next === this.player) return;
    this.player = next;
    this.o.changed?.();
  }

  /** The figure the memory table reads (null: the floor table: not fixed yet, or stopped). */
  machine(): MachineMemory | null {
    if (this.gpuClass === null || this.stoppedBy !== null) return null;
    return { systemGiB: this.systemGiB, ...(this.gpuGiB !== undefined ? { gpuGiB: this.gpuGiB } : {}), ...(this.gpuByName ? { gpuByName: true } : {}), gpuClass: this.gpuClass, ...(this.systemReported ? { systemReported: true } : {}), ...(this.player !== undefined ? { player: this.player } : {}) };
  }

  /** The graphics memory a game may take on it (bytes; null as {@link machine}). */
  gameBytes(): number | null {
    const machine = this.machine();
    return machine === null ? null : gpuTarget(machine);
  }

  /** The scale at a tier now (1: the floor). */
  scale(tier: LightingTier): number {
    return memoryScale(tier, this.machine());
  }

  /** Stop at the floor for the rest of the page (a lost device: for the tab's next start too). False: already stopped. */
  stop(why: 'out-of-memory' | 'device-lost'): boolean {
    if (why === 'device-lost') {
      try {
        this.o.session?.setItem(MEMORY_FLOOR_SESSION_KEY, '1');
      } catch {
        // Storage refused (private mode, quota): this page still stops.
      }
    }
    if (this.stoppedBy !== null) return false;
    this.stoppedBy = why;
    this.o.changed?.();
    return true;
  }

  diagnostics(): PageMemoryDiagnostics {
    return { machine: this.machine(), stopped: this.stoppedBy };
  }
}

/** The page's own figure source: its query string, `navigator.deviceMemory`, `sessionStorage` and the card's name (each absent outside a browser). */
export function pageMemoryOptions(search: string, changed: () => void): PageMemoryOptions {
  const g = globalThis as { navigator?: { deviceMemory?: unknown }; sessionStorage?: SessionLike };
  const dm = g.navigator?.deviceMemory;
  let session: SessionLike | null = null;
  try {
    session = g.sessionStorage ?? null;
  } catch {
    session = null;
  }
  return { search, ...(typeof dm === 'number' ? { deviceMemory: dm } : {}), session, cardName: pageCardName, changed };
}
