/**
 * The coarse floor of a voxel world in the physics port: where a body's
 * fine collision is not in place yet, a heightfield of the far cache's 2 m
 * ground (`@thirdlight/voxel` far-ground.ts) a storage chunk column, so a
 * body comes to rest on the ground the far field draws instead of hanging
 * in the air or falling through.
 *
 * - **Where.** Chunk columns within the collision ring's add radius of a
 *   collision focus (the bodies, points ahead of them, the camera when it is
 *   not travelling fast) whose fine collision has not settled get a floor;
 *   a floor goes once its column settles (fine bodies in place) or every
 *   focus left its keep radius. A column settles on the rows a body there
 *   can touch: the floor's band ({@link VoxelFloors.band}, kept after the
 *   floor went so the column asks the same rows) and the bodies' own
 *   heights, each from {@link FLOOR_LIFT_M} under it to a body's reach over
 *   it, never the rows round a camera high over the ground. A chunk with a
 *   section that will get no result while the world stays as loaded
 *   (stranded) in the heights a body stands or walks in does not count: its
 *   ground there is not known, so the floor stays.
 * - **How high over it.** A column gets its floor once a body is within
 *   {@link FLOOR_BELOW_M} over its highest corner: one that flies over a
 *   city at speed meets hundreds of columns a second and touches none. Its
 *   heights are known all the same ({@link VoxelFloors.band}), and a body
 *   that high counts as held: the floor is there before it comes down.
 * - **When it is looked at.** Hundreds of columns lie round a body, and a
 *   world steps far more often than one of them changes: all of them are
 *   gone through every {@link FLOOR_LOOK_STEPS} steps, and at once when a
 *   focus came, went or moved by {@link FLOOR_LOOK_CELLS}. What a look puts
 *   in and takes out is one change of the physics engine's world. A floor whose
 *   column's fine ground changed is looked at in the next step all the same
 *   ({@link VoxelFloors.groundChanged}), so it is handed over at once.
 * - **Hand-over.** The fine ground replaces a floor where the floor lay,
 *   above or below it, and in the same step a body the floor held is put on
 *   the fine ground by its host ({@link VoxelFloors.riseAt}): one the fine
 *   ground holds inside it is lifted onto it; one standing on the floor
 *   (within {@link FLOOR_UNDER_M} of its surface, not in the air over it)
 *   where the fine ground lies lower is set down on the fine top a ray down
 *   meets, at most {@link FLOOR_LIFT_M} under it, so it never falls the
 *   difference. Inside is read from the fine cells at the body's feet, never
 *   from what lies over it: a body standing in open space under a roof, a
 *   lintel or a cave's ceiling stays where it is.
 * - **Under it.** A floor is the column's top surface: each corner the mean
 *   of the coarse tops round it where they lie within a coarse cell of each
 *   other, the highest at a cliff's edge, so there the floor can stand metres
 *   over the true ground. A body under the floor's surface at its own place
 *   (placed there, a slide off the floor's edge, a floor added over a falling
 *   body, a cave) is not standing on it: it counts as on collision only
 *   where fine collision lies right under it, and otherwise waits for its
 *   fine collision (suspended), since nothing would stop its fall.
 */
import { COLUMN_GROUND_DEPTH_CELLS, columnKey, heightfieldPart, VOXEL_SIZE_M, type ChunkGrid, type FarGround } from '@thirdlight/voxel';
import type { ColliderShape3D, PhysicsPort3D, StaticColliderSpec3D } from './ports';

/**
 * How far a body's origin may be under the floor's surface at its own place and still count as on it (metres): the
 * capsule's contact skin and the controller's ground snap, well under a coarse cell.
 */
export const FLOOR_UNDER_M = 0.5;

/**
 * How far over (a lift) or under (a set-down) a body the fine ground that replaced its floor is looked for (metres): the
 * coarse ground's error and more; the depth its column's collision is asked for under the floor, so the ground a body
 * is set down on is in place at the hand-over.
 */
export const FLOOR_LIFT_M = COLUMN_GROUND_DEPTH_CELLS * VOXEL_SIZE_M;

/**
 * How far over a body's feet its cells are first read (metres): a body standing on a cell's top has its origin at
 * that top, within the controller's skin, and is in the open cell over it, not in the one it stands on.
 */
const FEET_PROBE_M = 0.05;

/** The step (metres) a lift climbs the solid cells over the feet by: half a cell, so no cell is passed over whatever the grid's height. */
const CLIMB_STEP_M = VOXEL_SIZE_M / 2;

/** Steps between two looks at every column near the foci. */
export const FLOOR_LOOK_STEPS = 8;

/** How far (cells) a focus goes, along the ground or up or down, before every column is looked at again whatever the step. */
const FLOOR_LOOK_CELLS = 8;

/**
 * How far over a floor's highest corner a body may be for the floor to be in the physics engine (metres), and how much
 * farther one that is in stays. Far more than a body falls between two looks ({@link FLOOR_LOOK_CELLS}).
 */
export const FLOOR_BELOW_M = 32;
const FLOOR_KEEP_M = 8;

const IDENTITY = Object.freeze({ x: 0, y: 0, z: 0, w: 1 });

interface Floor {
  readonly cx: number;
  readonly cz: number;
  readonly id: string;
  /** The field's corner heights (metres; x-major, `cells + 1` a side) and its cell size, as the heightfield is made. */
  readonly heights: ArrayLike<number>;
  readonly cells: number;
  readonly cellM: number;
  /** Its lowest and highest corner (metres). */
  readonly min: number;
  readonly max: number;
}

/** A place floors are asked for round (cells): a body's, or one that asks for them from any height (`y` absent: a view's, whose rays go down to the ground). */
export interface FloorFocus {
  readonly x: number;
  readonly z: number;
  readonly y?: number;
}

/** The chunk columns in the add or keep radius of the collision foci, each with its lowest focus (`low`: metres; -Infinity: one that asks from any height). */
export interface FloorColumns {
  /** Columns a floor may be added to (within the add radius of a focus). */
  readonly add: ReadonlyMap<number, { readonly cx: number; readonly cz: number; readonly low: number }>;
  /** Columns a floor is kept in (within the keep radius). */
  readonly keep: ReadonlyMap<number, number>;
}

/** The chunk columns near the foci, by key: within `radius` (cells) to add, `keepRadius` to keep. */
export function floorColumns(grid: ChunkGrid, foci: readonly FloorFocus[], radius: number, keepRadius: number): FloorColumns {
  const e = grid.edge;
  const add = new Map<number, { cx: number; cz: number; low: number }>();
  const keep = new Map<number, number>();
  const gap = (p: number, lo: number): number => (p < lo ? lo - p : p > lo + e ? p - lo - e : 0);
  for (const f of foci) {
    const y = f.y === undefined ? -Infinity : f.y * VOXEL_SIZE_M;
    for (let cx = Math.floor((f.x - keepRadius) / e); cx <= Math.floor((f.x + keepRadius) / e); cx++) for (let cz = Math.floor((f.z - keepRadius) / e); cz <= Math.floor((f.z + keepRadius) / e); cz++) {
      const d = Math.hypot(gap(f.x, cx * e), gap(f.z, cz * e));
      if (d >= keepRadius) continue;
      const key = columnKey(cx, cz);
      keep.set(key, Math.min(keep.get(key) ?? Infinity, y));
      if (d >= radius) continue;
      const was = add.get(key);
      if (was === undefined) add.set(key, { cx, cz, low: y });
      else was.low = Math.min(was.low, y);
    }
  }
  return { add, keep };
}

/** Whether a collider id is a voxel world's coarse floor (`voxel:<world>:floor:cx,cz`). */
function isFloorId(id: string): boolean {
  return id.startsWith('voxel:') && id.includes(':floor:');
}

export class VoxelFloors {
  private readonly floors = new Map<number, Floor>();
  /** Floors that went this step because their column's fine collision settled, by column. */
  private handed = new Map<number, Floor>();
  /** Floors whose column's fine ground changed since the last step. */
  private readonly changed = new Set<number>();
  /** Steps since every column was looked at, and the foci then. */
  private rested = Infinity;
  private lookedFrom: readonly FloorFocus[] = [];
  /** The floor's band (lowest and highest corner, metres) of columns in the floors' radius, floor or not ({@link band}). */
  private readonly bands = new Map<number, readonly [number, number]>();
  /** Floors added and removed since the world opened, those handed to the fine ground, and bodies lifted or set down at a hand-over. */
  readonly counters = { added: 0, removed: 0, handedOver: 0, lifted: 0, lowered: 0 };

  constructor(
    private readonly port: PhysicsPort3D,
    private readonly grid: ChunkGrid,
    /** The world's collider id prefix (`voxel:<world>:`): floors are `<prefix>floor:cx,cz`, chunk bodies the rest. */
    private readonly prefix: string,
    private readonly ground: FarGround,
  ) {}

  get count(): number {
    return this.floors.size;
  }

  /**
   * A step of the world, after the ring moved (`foci`, the radii: cells): every column's look when one is due, else only
   * the floors whose fine ground changed.
   */
  step(foci: readonly FloorFocus[], radius: number, keepRadius: number, settled: (cx: number, cz: number) => boolean): void {
    const from = this.lookedFrom;
    const near = (a: number, b: number): boolean => Math.abs(a - b) < FLOOR_LOOK_CELLS;
    if (++this.rested < FLOOR_LOOK_STEPS && foci.length === from.length && foci.every((f, i) => near(f.x, from[i]!.x) && near(f.z, from[i]!.z) && near(f.y ?? 0, from[i]!.y ?? 0))) {
      if (this.handed.size > 0) this.handed = new Map();
      if (this.changed.size === 0) return;
      const floors = [...this.changed].flatMap((key) => this.floors.get(key) ?? []);
      this.changed.clear();
      this.change(floors.filter((f) => settled(f.cx, f.cz)), [], []);
      return;
    }
    this.rested = 0;
    this.lookedFrom = foci.map((f) => ({ x: f.x, z: f.z, ...(f.y !== undefined ? { y: f.y } : {}) }));
    this.update(floorColumns(this.grid, foci, radius, keepRadius), settled);
  }

  /** A chunk column's fine ground came, changed or went: a floor on it is looked at in the next {@link step}. */
  groundChanged(cx: number, cz: number): void {
    const key = columnKey(cx, cz);
    if (this.floors.has(key)) this.changed.add(key);
  }

  /**
   * Floors go (those the fine ground took over, `fine`, remembered for the bodies on them; those left alone) and come,
   * as one change of the port's world: each has its cost there, whatever it is of.
   */
  private change(fine: readonly Floor[], left: readonly Floor[], made: readonly { readonly floor: Floor; readonly spec: StaticColliderSpec3D }[]): void {
    const gone = [...fine, ...left].map((f) => f.id);
    const specs = made.map((m) => m.spec);
    if (gone.length > 0 && specs.length > 0 && this.port.replaceStaticColliders !== undefined) this.port.replaceStaticColliders(gone, specs);
    else {
      if (gone.length > 0) this.port.removeStaticColliders!(gone);
      if (specs.length > 0) this.port.addStaticColliders!(specs);
    }
    for (const f of [...fine, ...left]) this.floors.delete(columnKey(f.cx, f.cz));
    for (const f of fine) this.handed.set(columnKey(f.cx, f.cz), f);
    for (const { floor } of made) this.floors.set(columnKey(floor.cx, floor.cz), floor);
    this.counters.removed += gone.length;
    this.counters.handedOver += fine.length;
    this.counters.added += made.length;
  }

  /**
   * After the ring moved: floors whose column settled go (handed over), those every focus left (or rose far over) go,
   * and columns in the add radius without fine collision get one once their coarse ground is known and a body is near
   * enough over it.
   */
  update(columns: FloorColumns, settled: (cx: number, cz: number) => boolean): void {
    this.handed = new Map();
    this.changed.clear();
    const fine: Floor[] = [];
    const left: Floor[] = [];
    for (const [key, f] of this.floors) {
      if (settled(f.cx, f.cz)) fine.push(f);
      else if ((columns.keep.get(key) ?? Infinity) > f.max + FLOOR_BELOW_M + FLOOR_KEEP_M) left.push(f);
    }
    for (const key of this.bands.keys()) if (!columns.keep.has(key) && !columns.add.has(key)) this.bands.delete(key);
    const made: { floor: Floor; spec: StaticColliderSpec3D }[] = [];
    for (const [key, c] of columns.add) {
      if (this.floors.has(key)) continue;
      // A column's band is kept from the first time its coarse ground was read: the field is not built again while the
      // column is settled, or while every body is far over it.
      const known = this.bands.get(key);
      if (known !== undefined && (c.low > known[1] + FLOOR_BELOW_M || settled(c.cx, c.cz))) continue;
      const field = this.ground.field(c.cx, c.cz);
      if (field === null) continue;
      this.bands.set(key, [field.min, field.max]);
      if (c.low > field.max + FLOOR_BELOW_M || settled(c.cx, c.cz)) continue;
      made.push(this.floorOf(c.cx, c.cz, field));
    }
    this.change(fine, left, made);
  }

  /** The floor of a chunk column over its coarse ground, as the port takes it. */
  private floorOf(cx: number, cz: number, field: Pick<Floor, 'heights' | 'cells' | 'cellM' | 'min' | 'max'>): { floor: Floor; spec: StaticColliderSpec3D } {
    const m = this.grid.edge * VOXEL_SIZE_M;
    const { heights, cells, cellM, min, max } = field;
    const id = `${this.prefix}floor:${cx},${cz}`;
    // The port reads the typed arrays element by element; the runtime's shape lists them as plain lists.
    const shape = { type: 'compound', parts: [heightfieldPart({ x: 0, z: 0, cellsX: cells, cellsZ: cells, heights: field.heights as never }, cellM)] } as unknown as ColliderShape3D;
    return { floor: { cx, cz, id, heights, cells, cellM, min, max }, spec: { entityId: id, shape, position: { x: cx * m, y: 0, z: cz * m }, rotation: IDENTITY } };
  }

  /**
   * The lowest and highest corner (metres) of a chunk column's floor, or of the floor it would have where its fine
   * collision is in (null: its coarse ground is not known): the heights its collision is asked for, so a column keeps
   * asking the same rows after its floor went (else it would ask none and take a floor back).
   */
  band(cx: number, cz: number): readonly [number, number] | null {
    const key = columnKey(cx, cz);
    const f = this.floors.get(key);
    return f === undefined ? (this.bands.get(key) ?? null) : [f.min, f.max];
  }

  /**
   * Whether a body at (x, y, z) (metres; y absent: anywhere in the column) is held by a floor now: over the floor's
   * surface at its place (within {@link FLOOR_UNDER_M}), or under it with fine collision right under it; or so far over
   * the coarse ground that its floor is not in yet, and will be by the time it comes down.
   */
  holds(x: number, z: number, y?: number): boolean {
    const key = this.keyAt(x, z);
    const f = this.floors.get(key);
    if (f === undefined) return y !== undefined && y > (this.bands.get(key)?.[1] ?? Infinity) + FLOOR_BELOW_M;
    if (y === undefined || y >= this.surface(f, x, z) - FLOOR_UNDER_M) return true;
    return this.fineUnder(x, y, z);
  }

  /** The floor's surface height at (x, z) (metres), on the triangle its heightfield has there. */
  private surface(f: Floor, x: number, z: number): number {
    const m = this.grid.edge * VOXEL_SIZE_M;
    const n = f.cells;
    const u = Math.min(n - 1e-6, Math.max(0, (x - f.cx * m) / f.cellM));
    const v = Math.min(n - 1e-6, Math.max(0, (z - f.cz * m) / f.cellM));
    const i = Math.floor(u), k = Math.floor(v);
    const fx = u - i, fz = v - k;
    const h = (a: number, b: number): number => f.heights[(i + a) * (n + 1) + (k + b)]!;
    // The ground's split, from (min x, min z) to (+x, +z) (derived-collision.ts hands the field over that way).
    return fx >= fz ? h(0, 0) + fx * (h(1, 0) - h(0, 0)) + fz * (h(1, 1) - h(1, 0)) : h(0, 0) + fz * (h(0, 1) - h(0, 0)) + fx * (h(1, 1) - h(0, 1));
  }

  /** Whether the world's fine collision lies under a body at (x, y, z) within {@link FLOOR_LIFT_M}. */
  private fineUnder(x: number, y: number, z: number): boolean {
    const floorPrefix = `${this.prefix}floor:`;
    const from = y + FLOOR_UNDER_M;
    return (this.port.raycast?.({ x, y: from, z }, { x: 0, y: -1, z: 0 }, FLOOR_UNDER_M + FLOOR_LIFT_M, { accept: (id) => id.startsWith(this.prefix) && !id.startsWith(floorPrefix) }) ?? null) !== null;
  }

  /** Whether any floor was handed over to the fine ground in this step ({@link riseAt} answers null everywhere else). */
  get handsOver(): boolean {
    return this.handed.size > 0;
  }

  /**
   * Where a body at (x, y, z) (metres, its origin at its feet) is to be put where its column's floor was handed over
   * this step: lifted onto the fine ground where that holds the body inside it (`solid`: whether the fine cell holding
   * a point is a body, as its world reads it), or set down on it where the floor held the body over it; null
   * otherwise (the body stays where it is).
   *
   * Lift: the solid cells are climbed from the feet to the first open place over them and the fine collision is met by
   * a ray down from there, so the lift never crosses open space: a body standing on a floor under a ceiling (a house's
   * storey, a cave) is not moved onto the roof over it. Solid deeper than {@link FLOOR_LIFT_M} is not climbed out of.
   * Feet in an open cell can still be under the ground drawn: natural ground's soft surface rounds a concave place (a
   * dug wall's foot) over the cells' own, each of its vertices inside its dual cube, so within a cell over them. There
   * the ray starts a cell over the feet (an open place: never through a slab over the body) and lifts onto the surface.
   *
   * Set-down: a body whose feet are within {@link FLOOR_UNDER_M} of the floor's surface at its place (standing on it;
   * one in the air over it falls as it was falling) is put on the first collider a ray down from its feet meets
   * within {@link FLOOR_LIFT_M} (a structure's floor or a game's platform as well as the fine ground), so the floor's
   * height over the fine ground is never fallen; with nothing there it is left to fall.
   */
  riseAt(x: number, y: number, z: number, solid: (x: number, y: number, z: number) => boolean): number | null {
    if (this.handed.size === 0) return null;
    const f = this.handed.get(this.keyAt(x, z));
    if (f === undefined) return null;
    let open = y + FEET_PROBE_M;
    if (!solid(x, open, z)) {
      open = y + VOXEL_SIZE_M;
      if (solid(x, open, z)) return null;
      return this.liftOnto(x, y, z, open) ?? this.setDown(f, x, y, z);
    }
    do {
      open += CLIMB_STEP_M;
      if (open > y + FLOOR_LIFT_M) return null;
    } while (solid(x, open, z));
    return this.liftOnto(x, y, z, open);
  }

  /** The top a body the handed floor `f` held is set down on (null: it did not stand on it, or nothing is under it in reach). */
  private setDown(f: Floor, x: number, y: number, z: number): number | null {
    if (Math.abs(y - this.surface(f, x, z)) > FLOOR_UNDER_M) return null;
    const from = y + FEET_PROBE_M;
    // Any collider but a coarse floor (this world's or another's): what the body would come to rest on.
    const hit = this.port.raycast?.({ x, y: from, z }, { x: 0, y: -1, z: 0 }, FEET_PROBE_M + FLOOR_LIFT_M, { accept: (id) => !isFloorId(id) }) ?? null;
    if (hit === null) return null;
    const top = from - hit.distance;
    if (top >= y - 0.01) return null;
    this.counters.lowered++;
    return top;
  }

  /** The fine collision's top met by a ray down from `open` (an open place over the feet) to the feet; null: none over them. */
  private liftOnto(x: number, y: number, z: number, open: number): number | null {
    const floorPrefix = `${this.prefix}floor:`;
    const hit = this.port.raycast?.({ x, y: open, z }, { x: 0, y: -1, z: 0 }, open - y, { accept: (id) => id.startsWith(this.prefix) && !id.startsWith(floorPrefix) }) ?? null;
    if (hit === null) return null;
    const top = open - hit.distance;
    if (top <= y + 0.01) return null;
    this.counters.lifted++;
    return top;
  }

  /** Every floor out of the port (the world unloads). */
  clear(): void {
    if (this.floors.size > 0) this.port.removeStaticColliders!([...this.floors.values()].map((f) => f.id));
    this.floors.clear();
    this.bands.clear();
    this.handed = new Map();
  }

  private keyAt(x: number, z: number): number {
    const sh = this.grid.shift;
    return columnKey(Math.floor(x / VOXEL_SIZE_M) >> sh, Math.floor(z / VOXEL_SIZE_M) >> sh);
  }
}
