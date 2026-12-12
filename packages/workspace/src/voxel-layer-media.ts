/**
 * The media tail of a layered world's compile: water bodies, their wet banks
 * and fog bodies over the stack's output, which holds none of them (bodies
 * are records, not layers).
 *
 * - **Carried in the fold.** A compiled column keeps the media its compiled
 *   file held wherever the stack's cell under them did not move: a body's
 *   liquid (its material, inside its reach square, under its level and its
 *   bank's height) where the stack's cell is air, a fog body's gas inside its
 *   box where the stack's cell is air, and a bank's wetness where the stack's
 *   cell is the same shape and role, dry (a bank painted stays wet). So a change that moves materials only leaves
 *   every body as it stands, and no body is written for it; a lake whose
 *   columns are compiled again does not blink off between the compile and its
 *   follow-up.
 * - **Followed after the fold.** Where the stack's cells moved (ground raised
 *   into a lake, dug under its level, a fog body's floor moved), the bodies
 *   whose boxes meet the moved columns are followed round those columns only,
 *   as a stroke's are (`WaterBodies.follow`, `followFog`), in the same staged
 *   write as the compiled chunks: no batch publishes a body's chunks without
 *   its media.
 *
 * Liquid a spline writes (a river) is the stack's own and is never carried,
 * unless a body owns it there (a river's mouth under the body's level).
 */
import { type SceneWaterBody } from '@thirdlight/project-model';
import { BANK_WET_HEIGHT_M, withWetness, isGasRole, isLiquidRole, localIndex, valueMaterial, valueRole, valueShape, valueWetness, VOXEL_SIZE_M, type CellBox, type ChunkGrid, type ChunkUndo } from '@thirdlight/voxel';
import { followFog, type FogPlaced } from './voxel-fog';
import type { PropGrid } from './voxel-props';
import { waterSpecOf, type WaterBodies, type WaterBodyReport, type WaterWorld } from './voxel-water';

/** A water body's cells a compile carries: its reach square (grown by its bank), up to its bank's top. */
export interface LiquidZone {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly maxY: number;
  readonly material: number;
}

/** Where the media a compiled file holds are carried through a compile (plain data: it goes to the fold's threads). */
export interface LayerMediaZones {
  readonly liquids: readonly LiquidZone[];
  /** World-lattice fog bodies' boxes. */
  readonly gases: readonly CellBox[];
}

/** The zones of a world's water bodies and its world-lattice fog bodies (null: none). */
export function mediaZonesOf(bodies: readonly SceneWaterBody[], fog: readonly FogPlaced[], world: string): LayerMediaZones | null {
  const bank = Math.ceil(BANK_WET_HEIGHT_M / VOXEL_SIZE_M);
  const liquids: LiquidZone[] = [];
  for (const b of bodies) {
    const spec = b.body.world === world ? waterSpecOf(b) : null;
    if (spec === null) continue;
    const r = Math.ceil(spec.reach) + 1;
    liquids.push({ minX: spec.seed[0] - r, maxX: spec.seed[0] + r, minZ: spec.seed[2] - r, maxZ: spec.seed[2] + r, maxY: Math.ceil(spec.level) + bank, material: spec.material });
  }
  const gases = fog.filter((p) => p.world === world && p.lattice === 0).map((p) => ({ minX: p.spec.minX, maxX: p.spec.maxX, minY: p.spec.minY, maxY: p.spec.maxY, minZ: p.spec.minZ, maxZ: p.spec.maxZ }));
  return liquids.length === 0 && gases.length === 0 ? null : { liquids, gases };
}

/**
 * Carries the media of a compiled chunk (`was`, its file's cells) into the stack's cells of the same chunk (`now`),
 * in place, as the module's comment says; answers the cells carried.
 */
export function carryMedia(grid: ChunkGrid, cx: number, cy: number, cz: number, was: Uint32Array, now: Uint32Array, zones: LayerMediaZones): number {
  const e = grid.edge;
  const x0 = cx * e;
  const y0 = cy * e;
  const z0 = cz * e;
  const liquids = zones.liquids.filter((l) => l.maxX >= x0 && l.minX < x0 + e && l.maxZ >= z0 && l.minZ < z0 + e && l.maxY >= y0);
  const gases = zones.gases.filter((g) => g.maxX >= x0 && g.minX < x0 + e && g.maxZ >= z0 && g.minZ < z0 + e && g.maxY >= y0 && g.minY < y0 + e);
  if (liquids.length === 0 && gases.length === 0) return 0;
  let carried = 0;
  for (let lx = 0; lx < e; lx++) {
    const x = x0 + lx;
    for (let lz = 0; lz < e; lz++) {
      const z = z0 + lz;
      for (let ly = 0; ly < e; ly++) {
        const i = localIndex(grid, lx, ly, lz);
        const a = was[i]!;
        const b = now[i]!;
        if (a === b || a === 0) continue;
        const y = y0 + ly;
        const role = valueRole(a);
        let to = -1;
        if (b === 0 && isLiquidRole(role)) {
          if (liquids.some((l) => l.material === valueMaterial(a) && x >= l.minX && x <= l.maxX && z >= l.minZ && z <= l.maxZ && y <= l.maxY)) to = a;
        } else if (b === 0 && isGasRole(role)) {
          if (gases.some((g) => x >= g.minX && x <= g.maxX && y >= g.minY && y <= g.maxY && z >= g.minZ && z <= g.maxZ)) to = a;
        } else if (b !== 0 && valueWetness(b) === 0 && valueWetness(a) !== 0 && valueRole(b) === role && valueShape(a) === valueShape(b)) {
          // A bank cell painted keeps its wetness: the stack's cell is dry, the bank is the body's.
          if (liquids.some((l) => x >= l.minX && x <= l.maxX && z >= l.minZ && z <= l.maxZ && y <= l.maxY)) to = withWetness(b, valueWetness(a));
        }
        if (to < 0) continue;
        now[i] = to;
        carried++;
      }
    }
  }
  return carried;
}

/** What a compile's tail wrote into the world grid. */
export interface MediaTailWrites {
  /** The writes' undo record, newest first (what a write that cannot be saved puts back). */
  readonly record: readonly ChunkUndo[];
  readonly cells: number;
  readonly parts: number;
  readonly materialSwaps: readonly number[];
  readonly box: CellBox | null;
  readonly chunks: ReadonlyArray<readonly [number, number, number]>;
  readonly bodies: readonly WaterBodyReport[];
  /** Water bodies the tail followed, and fog bodies whose box the moved columns met. */
  readonly water: number;
  readonly fog: number;
  /** The columns (x, z) the bodies' fill read, and the square round them: the tail's work, bound to the moved columns. */
  readonly columns: number;
  readonly read: ColumnSquare | null;
  /** Water bodies written whole from their seeds (a follow that could not stay round the moved columns). */
  readonly whole: number;
}

/** A square of columns (x, z; inclusive). */
export interface ColumnSquare {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/**
 * The tail over the columns a compile moved (`box`, world cells): every water body whose reach it meets followed round
 * it, then every world-lattice fog body whose box it meets written again there. Null: no body met.
 */
export function followMediaTail(water: WaterBodies, w: WaterWorld, world: string, bodies: readonly SceneWaterBody[], lattices: ReadonlyMap<number, PropGrid>, fog: readonly FogPlaced[], box: CellBox): MediaTailWrites | null {
  const columns = new Set<string>();
  let sq: { minX: number; maxX: number; minZ: number; maxZ: number } | null = null;
  const read = (x: number, z: number): void => {
    columns.add(`${x},${z}`);
    if (sq === null) sq = { minX: x, maxX: x, minZ: z, maxZ: z };
    else {
      sq.minX = Math.min(sq.minX, x);
      sq.maxX = Math.max(sq.maxX, x);
      sq.minZ = Math.min(sq.minZ, z);
      sq.maxZ = Math.max(sq.maxZ, z);
    }
  };
  const mine = bodies.filter((b) => b.body.world === world);
  const wet = mine.length === 0 ? null : water.follow(w, mine, [box], read);
  const worldFog = fog.filter((p) => p.world === world && p.lattice === 0);
  const fogMet = worldFog.filter((p) => p.spec.maxX >= box.minX && p.spec.minX <= box.maxX && p.spec.maxY >= box.minY && p.spec.minY <= box.maxY && p.spec.maxZ >= box.minZ && p.spec.minZ <= box.maxZ).length;
  const edges = wet?.box != null ? [box, wet.box] : [box];
  const fogged = worldFog.length === 0 ? null : followFog(w, world, lattices, worldFog, { world: edges, grids: new Map() });
  if (wet === null && fogged === null) return null;
  const chunks = new Map<string, readonly [number, number, number]>();
  for (const c of [...(wet?.chunks ?? []), ...(fogged?.chunks ?? [])]) chunks.set(c.join(','), c);
  const boxes = [wet?.box, fogged?.box].filter((b): b is CellBox => b != null);
  const round = boxes.length === 0 ? null : boxes.reduce((a, b) => ({ minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), minZ: Math.min(a.minZ, b.minZ), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY), maxZ: Math.max(a.maxZ, b.maxZ) }));
  return {
    record: [...(fogged?.record ?? []), ...(wet?.record ?? [])],
    cells: (wet?.cells ?? 0) + (fogged?.cells ?? 0),
    parts: (wet?.parts ?? 0) | (fogged?.parts ?? 0),
    materialSwaps: [...new Set([...(wet?.materialSwaps ?? []), ...(fogged?.materialSwaps ?? [])])].sort((a, b) => a - b),
    box: round,
    chunks: [...chunks.values()],
    bodies: wet?.bodies ?? [],
    water: wet?.bodies.length ?? 0,
    fog: fogged === null ? 0 : fogMet,
    columns: columns.size,
    read: sq,
    whole: (wet?.bodies ?? []).filter((b) => b.via === 'whole').length,
  };
}
