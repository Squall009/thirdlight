/**
 * A world's run-time settle (`@thirdlight/voxel` water/settle.ts) on the
 * simulation thread: what wakes it, when it ticks and how its writes reach
 * the world.
 *
 * It ticks on the fixed simulation step, {@link SETTLE_TICK_HZ} ticks a
 * second of game time (never by the frame's time), and writes each tick's
 * cells the way a `ctx.voxels` edit writes them: into the runtime overlay
 * (so they read at once, swap in with their derives and save as cells), one
 * write a chunk so each chunk derives only round its own cells, all of a
 * tick one change. Water moves near the places the world streams and collides
 * round (the players and the views, {@link WorldSettle.setPlaces}): at the full
 * rate within {@link SETTLE_NEAR_M}, slower out to {@link SETTLE_REACH_M}, and
 * not at all beyond, where it costs nothing until somebody comes. A ground edit wakes the liquid in and beside its boxes; a
 * restore wakes every cell its save changed; a chunk arriving wakes the
 * cells parked on it. The world's edge (its region files' box) holds the
 * liquid as a wall: nothing flows out of the world.
 */
import { editBoxes, FILL_OUTSIDE, FluidSettle, NO_SETTLE_SOURCES, SETTLE_NEAR_M, SETTLE_REACH_M, SETTLE_TICK_HZ, SettleNear, valueOf, VOXEL_SIZE_M, type CellWrites, type SettleSources, type VoxelEditCommand, type VoxelRecord, type VoxelStreamer, type WorldColumns } from '@thirdlight/voxel';

/** Ticks one step may run at most (a step longer than several ticks of game time catches up over the next steps). */
const TICKS_PER_STEP_MAX = 4;

const SCRATCH: VoxelRecord = { material: 0, role: 0, shape: 0, wetness: 0 };

export class WorldSettle {
  readonly settle: FluidSettle;
  /** The tick the last step reached (game time × {@link SETTLE_TICK_HZ}). */
  private reached = -1;
  /** Where somebody plays or looks from (cells: x, z each; null: not told, everything is near). */
  private places: readonly number[] | null = null;
  private reach = SETTLE_REACH_M;

  constructor(
    private readonly streamer: VoxelStreamer,
    rateOf: (material: number) => number,
    /** Whether a structure's cell closes a world cell (null: no structure grid). */
    stops: ((x: number, y: number, z: number) => boolean) | null,
    sources: SettleSources = NO_SETTLE_SOURCES,
    /** The world's cell columns: past their sides is outside the world (null: no edge known). */
    columns: WorldColumns | null = null,
  ) {
    const s = streamer;
    const sh = s.grid.shift;
    const resident = (x: number, y: number, z: number): boolean => s.isResident(x >> sh, y >> sh, z >> sh);
    this.settle = new FluidSettle(
      {
        value: (x, y, z) => (resident(x, y, z) ? valueOf(s.voxelAt(x, y, z, SCRATCH)) : FILL_OUTSIDE),
        base: (x, y, z) => (resident(x, y, z) ? valueOf(s.store.voxelAt(x, y, z, SCRATCH)) : FILL_OUTSIDE),
        ...(stops !== null ? { stops } : {}),
        ...(columns !== null ? { outside: (x: number, y: number, z: number) => x < columns.minX || x > columns.maxX || z < columns.minZ || z > columns.maxZ || (columns.minY !== null && y < columns.minY) } : {}),
      },
      sh,
      rateOf,
      sources,
      (x, z) => this.nearTo(x, z),
    );
  }

  /**
   * Where the players and the views are now (metres), and how far round them the world is loaded: water stops short
   * of where chunks come and go, a chunk's width inside it.
   */
  setPlaces(loaded: number, ...of: readonly (readonly (readonly [number, number, number])[])[]): void {
    this.reach = Math.max(0, Math.min(SETTLE_REACH_M, loaded - this.streamer.grid.edge * VOXEL_SIZE_M));
    this.places = of.flatMap((l) => l.flatMap((p) => [p[0] / VOXEL_SIZE_M, p[2] / VOXEL_SIZE_M]));
  }

  private nearTo(x: number, z: number): SettleNear {
    if (this.places === null) return SettleNear.Near;
    let least = Infinity;
    for (let i = 0; i < this.places.length; i += 2) least = Math.min(least, (this.places[i]! - x) ** 2 + (this.places[i + 1]! - z) ** 2);
    const m = Math.sqrt(least) * VOXEL_SIZE_M;
    return m > this.reach ? SettleNear.Frozen : m <= SETTLE_NEAR_M ? SettleNear.Near : SettleNear.Far;
  }

  /** The world grid's commands of an edit applied: the liquid in and beside their boxes wakes. */
  edited(commands: readonly VoxelEditCommand[]): void {
    for (const c of commands) {
      if (c.grid !== 0) continue;
      let boxes;
      try {
        boxes = editBoxes(this.streamer.grid, c);
      } catch {
        continue;
      }
      for (const b of boxes) this.settle.wakeBox(b);
    }
  }

  /** Cells of the world grid written one by one (x, y, z each): the liquid beside each wakes. */
  wrote(cells: ArrayLike<number>): void {
    for (let i = 0; i < cells.length; i += 3) this.settle.wakeAround(cells[i]!, cells[i + 1]!, cells[i + 2]!);
  }

  /** A save restored: every cell its entries changed in the world grid wakes with its neighbours. */
  restored(chunks: readonly { readonly grid: number; readonly cx: number; readonly cy: number; readonly cz: number }[]): void {
    const g = this.streamer.grid;
    const s = g.shift;
    for (const e of chunks) {
      if (e.grid !== 0) continue;
      const o = this.streamer.overlay.chunkOverrides(e.cx, e.cy, e.cz);
      if (o === null) continue;
      for (let i = 0; i < o.count; i++) {
        // An overlay cell is its chunk-local index: y fastest, then z, then x.
        const l = o.cells[i]!;
        const lx = l >> (2 * s);
        const lz = (l >> s) & g.mask;
        const ly = l & g.mask;
        this.settle.wakeAround((e.cx << s) + lx, (e.cy << s) + ly, (e.cz << s) + lz);
      }
    }
  }

  /** Ticks due at simulation step `step` of `hz` a second (game time, so the same on every machine). */
  due(step: number, hz: number): number {
    const t = Math.floor((step * SETTLE_TICK_HZ) / hz);
    if (this.reached < 0) this.reached = t - 1;
    const n = Math.min(TICKS_PER_STEP_MAX, Math.max(0, t - this.reached));
    this.reached = t;
    return n;
  }

  /** One tick's writes split by chunk (each in cell order). */
  tick(): CellWrites[] {
    const w = this.settle.tick();
    if (w.values.length === 0) return [];
    const s = this.streamer.grid.shift;
    const by = new Map<string, { cells: number[]; values: number[] }>();
    for (let i = 0; i < w.values.length; i++) {
      const x = w.cells[3 * i]!;
      const y = w.cells[3 * i + 1]!;
      const z = w.cells[3 * i + 2]!;
      const k = `${x >> s},${y >> s},${z >> s}`;
      let c = by.get(k);
      if (c === undefined) by.set(k, (c = { cells: [], values: [] }));
      c.cells.push(x, y, z);
      c.values.push(w.values[i]!);
    }
    return [...by.values()].map((c) => ({ cells: Int32Array.from(c.cells), values: Uint32Array.from(c.values) }));
  }

  /** A new run: the active set and the tick count forgotten (the overlay is cleared with them). */
  clear(): void {
    this.settle.clear();
    this.reached = -1;
  }
}
