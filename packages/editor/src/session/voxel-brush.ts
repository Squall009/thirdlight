/**
 * The voxel brush's arithmetic: what a drag of the Scene view's voxel brush
 * tool (`viewport/voxel-brush-tool.ts`) becomes. One stroke is one
 * `editVoxels` brush command, on a voxel world's lattice or a structure's
 * own (`command.grid`), the same command MCP sends.
 *
 * It extends the brush kit and adds nothing to the command:
 * - the settings are the shared brush's (`session/brush.ts`): its **size**
 *   (metres across, taken as a whole odd count of cells so a dab sits on a
 *   cell), its **spacing** (the share of the size between dabs) and its
 *   **noise mask** (`paint-brush.ts`'s, anchored to the grid);
 * - a dab sits on a cell of the lattice: the cell under the pointer, or for
 *   Add the cell in front of the face the pointer met;
 * - the dabs a drag passes are **thinned** to the spacing, and a gap between
 *   two picks wider than it is filled along the straight line between them,
 *   so a fast drag leaves no holes;
 * - the edit command has no field for a mask, so a masked Paint is laid as
 *   one-cell columns of the brush's height where the mask lets paint through
 *   (half weight or more), still one command.
 *
 * Pure.
 */
import { brushMask, type BrushMask } from '@thirdlight/runtime';
import { fillLevel, GridFrame, SHAPE_FULL, valueRole, valueShape, VOXEL_EDIT_VERSION, VOXEL_ROLE, VOXEL_SIZE_M, type BrushShape, type GridPlacement } from '@thirdlight/voxel';
import type { VoxelMaterialUse } from '@thirdlight/project-model/voxel-materials';

import { BRUSH_BOUNDS, DEFAULT_BRUSH, type BrushBounds, type BrushSettings } from './brush';

/**
 * What the voxel brush does: the edit command's brush modes the editor
 * offers, and the fog brush's three (fog painted into open cells at a
 * density: the command's `gas`; fog taken out: `degas`; a fog's density
 * smoothed: `smooth` with the gas).
 */
export type VoxelBrushKind = 'add' | 'dig' | 'smooth' | 'flatten' | 'paint' | 'fog' | 'fog-erase' | 'fog-smooth';

/** The fog brush's kinds: they act on the open cells over the ground, never on the ground. */
export function isFogKind(kind: VoxelBrushKind): kind is 'fog' | 'fog-erase' | 'fog-smooth' {
  return kind === 'fog' || kind === 'fog-erase' || kind === 'fog-smooth';
}

export type VoxelCell = readonly [number, number, number];

/** A density setting as a cell holds it: a whole level from 1 (the thinnest fog a cell can hold) to full. */
export function fogDensity(density: number): number {
  return Math.max(1, Math.min(SHAPE_FULL, Math.round(density)));
}

/** The voxel a stroke writes: Add's material and role, Paint's material (no role: each cell keeps its own), both with a wetness. */
export interface VoxelBrushVoxel {
  readonly material: number;
  readonly role?: number;
  readonly wetness: number;
}

/**
 * A world brush as it starts: 4 m across, a dab every quarter of its size.
 * The spacing is the brush kit's setting, so the panel's Spacing row changes it.
 */
// Strength is only Smooth's and Flatten's: whole by default, the stroke they always made.
export const VOXEL_BRUSH: BrushSettings = Object.freeze({ ...DEFAULT_BRUSH, size: 4, spacing: 0.25, strength: 1 }) as BrushSettings;
/** From one cell to 32 m across (65 cells: a stroke's work stays within a few chunks a dab). */
export const VOXEL_BRUSH_BOUNDS: BrushBounds = Object.freeze({ ...BRUSH_BOUNDS, size: [VOXEL_SIZE_M, 32] as const, heightStep: [0.5, 0.5] as const });

/** A brush's size (metres, the shared brush's) as the nearest odd count of cells across, so a dab is centred on a cell. */
export function brushCells(sizeM: number): number {
  return Math.max(1, 2 * Math.round((sizeM / VOXEL_SIZE_M - 1) / 2) + 1);
}

/** The cells between two kept dabs: the spacing's share of the brush in whole cells (dabs sit on cells), never under one. */
export function dabSpacingCells(across: number, spacing: number): number {
  return Math.max(1, Math.round(across * spacing));
}

/** The cell a dab sits on for a hit: the cell met, or for Add and the fog brush (which act in the open) the cell in front of the face it was entered by. */
export function dabCell(kind: VoxelBrushKind, cell: VoxelCell, normal: VoxelCell): [number, number, number] {
  return kind === 'add' || isFogKind(kind) ? [cell[0] + normal[0], cell[1] + normal[1], cell[2] + normal[2]] : [cell[0], cell[1], cell[2]];
}

/** The height of the surface a hit cell holds, in cells: its row plus its fill (a block: the whole cell; not read: the whole cell). */
export function surfaceHeightCells(cell: VoxelCell, record: number | null): number {
  return cell[1] + (record === null ? 1 : fillLevel(valueRole(record), valueShape(record)) / SHAPE_FULL);
}

/** The role Add writes for a material on a world's ground: ground for a terrain material, a plain wall block for a construction one. */
export function addRoleOf(use: VoxelMaterialUse): number {
  return use === 'terrain' ? VOXEL_ROLE.terrain : VOXEL_ROLE.wall;
}

/**
 * The dabs of one drag, thinned as they come: the first cell is kept, and
 * each later one adds the cells a spacing apart along the line from the last
 * kept dab toward it (none while it is nearer than a spacing). A cell is
 * kept once.
 */
export class DabTrail {
  readonly cells: [number, number, number][] = [];
  private readonly seen = new Set<string>();

  constructor(readonly spacing: number) {}

  /** The pointer met `cell`: the dabs it adds (none: nearer than a spacing to the last one). */
  add(cell: VoxelCell): number {
    const last = this.cells.at(-1);
    if (last === undefined) return this.keep(cell[0], cell[1], cell[2]);
    const dx = cell[0] - last[0];
    const dy = cell[1] - last[1];
    const dz = cell[2] - last[2];
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const steps = Math.floor(d / this.spacing + 1e-9);
    let added = 0;
    for (let i = 1; i <= steps; i++) {
      const t = (i * this.spacing) / d;
      added += this.keep(Math.round(last[0] + dx * t), Math.round(last[1] + dy * t), Math.round(last[2] + dz * t));
    }
    return added;
  }

  private keep(x: number, y: number, z: number): number {
    const key = `${x},${y},${z}`;
    if (this.seen.has(key)) return 0;
    this.seen.add(key);
    this.cells.push([x, y, z]);
    return 1;
  }
}

/** One stroke of the voxel brush: the cells its dabs sit on, its brush, and what it does. */
export interface VoxelStroke {
  /** 0: the world's lattice; else a structure's own grid. */
  readonly grid: number;
  readonly kind: VoxelBrushKind;
  readonly shape: BrushShape;
  /** Cells across (odd). */
  readonly across: number;
  /** A soft rim (Add, Dig, Smooth, Flatten and the fog brush; a Paint has none). */
  readonly soft: boolean;
  readonly cells: readonly VoxelCell[];
  /** What Add writes or Paint gives, or the gas a fog smooth relaxes (absent: Dig, Smooth, Flatten). */
  readonly voxel?: VoxelBrushVoxel;
  /** Flatten's plane, in cells. */
  readonly height?: number;
  /** Smooth's and Flatten's strength (0 … 1; absent or 1: the whole way, as the command takes it absent). */
  readonly strength?: number;
  /** The fog brush's density (fog paint: what it writes; fog erase: what it takes out), 1 … the shape's full level. */
  readonly density?: number;
  /** Paint or fog through this noise (null or absent: none). */
  readonly mask?: BrushMask | null;
  /** Made with the world's water-table preview on: ground it opens under the table's level fills (a dig, smooth or flatten of the world's lattice). */
  readonly waterTable?: boolean;
}

/** The strokes that can open ground, which the water table's preview fills under its level. */
const OPENS_GROUND: ReadonlySet<VoxelBrushKind> = new Set(['dig', 'smooth', 'flatten']);

/** Whether a cell `dx`, `dz` cells from a dab's centre lies in the brush's footprint. */
function inFootprint(shape: BrushShape, half: number, dx: number, dz: number): boolean {
  return shape === 'box' ? Math.abs(dx) <= half && Math.abs(dz) <= half : dx * dx + dz * dz <= half * half;
}

/**
 * The columns a masked stroke paints: every cell column under a dab's
 * footprint where the mask (read at the column's middle, in the grid's
 * metres) is at half weight or more, at that dab's height, each once.
 */
export function maskedColumns(s: Pick<VoxelStroke, 'shape' | 'across' | 'cells'>, mask: BrushMask): number[] {
  const half = s.across / 2;
  const r = (s.across - 1) / 2;
  const seen = new Set<string>();
  const out: number[] = [];
  for (const c of s.cells) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (!inFootprint(s.shape, half, dx, dz)) continue;
        const x = c[0] + dx;
        const z = c[2] + dz;
        const key = `${x},${c[1]},${z}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (brushMask(mask, (x + 0.5) * VOXEL_SIZE_M, (z + 0.5) * VOXEL_SIZE_M) >= 0.5) out.push(x + 0.5, c[1] + 0.5, z + 0.5);
      }
    }
  }
  return out;
}

/** The command's brush mode for a kind: the fog brush's are the gas modes, and its smooth the brush's `smooth` with its gas. */
function brushModeOf(kind: VoxelBrushKind): string {
  return kind === 'fog' ? 'gas' : kind === 'fog-erase' ? 'degas' : kind === 'fog-smooth' ? 'smooth' : kind;
}

/**
 * The stroke as one `editVoxels` brush command (null: nothing to send, a
 * stroke with no dab, a mask that let nothing through, or a fog paint or
 * smooth with no gas). Sizes are the brush's half extents in cells; a Paint
 * is hard-rimmed and names no role unless its voxel does; a Paint or a fog
 * paint through the noise mask is the columns it lets through, one cell
 * across each, in one command (a fog's keeps its soft rim up and down); a fog paint is a
 * `gas` of its gas at the density and a fog erase a `degas` at it (open
 * cells and gas cells only, by the command), a fog smooth the brush's
 * `smooth` with its gas. A Smooth or Flatten under full strength sends its
 * `strength`. A dig, smooth or flatten of the world's lattice
 * made with the water table's preview on carries the command's
 * `waterTable`: the ground it opens under the table's level fills.
 */
export function voxelStrokeCommand(s: VoxelStroke): Record<string, unknown> | null {
  if (s.cells.length === 0) return null;
  if ((s.kind === 'fog' || s.kind === 'fog-smooth') && s.voxel?.role === undefined) return null;
  const h = s.across / 2;
  const voxel = s.voxel === undefined || s.kind === 'dig' || s.kind === 'smooth' || s.kind === 'flatten' || s.kind === 'fog-erase' ? undefined : { material: s.voxel.material, ...(s.voxel.role !== undefined ? { role: s.voxel.role } : {}), wetness: s.voxel.wetness };
  const masked = (s.kind === 'paint' || s.kind === 'fog') && s.mask != null ? maskedColumns(s, s.mask) : null;
  if (masked !== null && masked.length === 0) return null;
  return {
    v: VOXEL_EDIT_VERSION,
    grid: s.grid,
    kind: 'brush',
    shape: masked !== null ? 'box' : s.shape,
    size: masked !== null ? [0.5, h, 0.5] : [h, h, h],
    points: masked ?? s.cells.flatMap((c) => [c[0] + 0.5, c[1] + 0.5, c[2] + 0.5]),
    mode: brushModeOf(s.kind),
    ...(voxel !== undefined ? { voxel } : {}),
    smooth: s.kind === 'paint' ? false : s.soft,
    ...(s.kind === 'flatten' ? { height: s.height ?? 0 } : {}),
    ...((s.kind === 'smooth' || s.kind === 'flatten') && s.strength !== undefined && s.strength < 1 ? { strength: s.strength } : {}),
    ...(s.kind === 'fog' || s.kind === 'fog-erase' ? { density: fogDensity(s.density ?? SHAPE_FULL) } : {}),
    ...(s.waterTable === true && s.grid === 0 && OPENS_GROUND.has(s.kind) ? { waterTable: true } : {}),
  };
}

// ---- world fog over a structure ----------------------------------------------------------------

/** A structure's box as the page knows it (the route's, S1): its object, its name, where its grid stands, its cells (inclusive). */
export interface StructureBoxPlace {
  readonly entityId: string;
  readonly name: string;
  readonly place: GridPlacement;
  readonly box: { readonly min: readonly number[]; readonly max: readonly number[] };
}

/**
 * The structures whose boxes a stroke of the world's lattice meets: a dab (`cells`, world cells) reaches half the
 * brush (`across` cells) round its cell's middle, and meets a box when that ball comes within the box in its grid's
 * frame. World fog inside a structure's box does not draw (the structure's fog is its own), so a world fog stroke
 * there is said to the author: by name, each once, in the order met.
 */
export function strokeStructures(cells: readonly VoxelCell[], across: number, boxes: readonly StructureBoxPlace[]): string[] {
  const r = (across / 2) * VOXEL_SIZE_M;
  const out: string[] = [];
  for (const b of boxes) {
    const f = new GridFrame(b.place);
    const lo = [0, 1, 2].map((a) => b.box.min[a]! * VOXEL_SIZE_M);
    const hi = [0, 1, 2].map((a) => (b.box.max[a]! + 1) * VOXEL_SIZE_M);
    const meets = cells.some((c) => {
      const q = f.toGrid((c[0] + 0.5) * VOXEL_SIZE_M, (c[1] + 0.5) * VOXEL_SIZE_M, (c[2] + 0.5) * VOXEL_SIZE_M);
      let d2 = 0;
      for (let a = 0; a < 3; a++) {
        const d = Math.max(lo[a]! - q[a]!, 0, q[a]! - hi[a]!);
        d2 += d * d;
      }
      return d2 <= r * r;
    });
    if (meets && !out.includes(b.name)) out.push(b.name);
  }
  return out;
}

/** What the status says after a world fog stroke that met structures' boxes (null: none met). */
export function fogInStructuresNote(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  const who = names.length === 1 ? `${names[0]}'s box` : `the boxes of ${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  return `Some of this fog lies in ${who}: world fog does not show inside a structure (its fog is its own). To fog its rooms, open its Structure editor → Hand edits → Fog.`;
}

// ---- the palette ----------------------------------------------------------------------------

/** A voxel material as the world mode's palette offers it. */
export interface VoxelPaletteEntry {
  /** Its voxel material id (what a stroke writes). */
  readonly id: number;
  readonly materialId: string;
  readonly name: string;
  readonly use: VoxelMaterialUse;
  /** Its colour as drawn flat ("#rrggbb"; absent: none known). */
  readonly colour?: string;
  /** The base material it is a variant of (its instance chain's root), by name: the palette's group. */
  readonly base: string;
  /** It is an instance of its base, not the base itself. */
  readonly variant: boolean;
  /** Its base has variants in the palette (the base and they are shown together). */
  readonly family: boolean;
}

interface PaletteMaterial {
  readonly materialId: string;
  readonly name: string;
  readonly instanceOf?: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

/** The uses a brush on the ground or on construction offers. A gas is painted as fog and a liquid is a water body's: neither is a ground material. */
export const SOLID_PALETTE_USES: readonly VoxelMaterialUse[] = Object.freeze(['terrain', 'construction']);
/** What the world mode's Paint offers: the ground and construction materials, then the gases (a gas picked makes the brush a fog brush). */
export const PAINT_PALETTE_USES: readonly VoxelMaterialUse[] = Object.freeze(['terrain', 'construction', 'gas']);
/** The Fill rail's groups: the gases a fog fill writes, the liquids a water body holds. */
export const GAS_PALETTE_USES: readonly VoxelMaterialUse[] = Object.freeze(['gas']);
export const LIQUID_PALETTE_USES: readonly VoxelMaterialUse[] = Object.freeze(['liquid']);

/**
 * The project's voxel materials of `uses` as palette entries, in the order
 * of `uses`; within a use first the materials that stand alone (by voxel
 * id), then each family: a base material followed by its variants (the
 * material instances whose chain ends at it, each with a voxel id of its
 * own, by voxel id). `parts`: each material's resolved voxel part
 * (`resolvedVoxelParts`).
 */
export function voxelPalette(materials: readonly PaletteMaterial[], parts: ReadonlyMap<string, { readonly id: number; readonly use?: VoxelMaterialUse }>, uses: readonly VoxelMaterialUse[] = SOLID_PALETTE_USES): VoxelPaletteEntry[] {
  const byId = new Map(materials.map((m) => [m.materialId, m]));
  const rootOf = (m: PaletteMaterial): PaletteMaterial => {
    const seen = new Set<string>([m.materialId]);
    let cur = m;
    while (cur.instanceOf !== undefined) {
      const up = byId.get(cur.instanceOf);
      if (up === undefined || seen.has(up.materialId)) break;
      seen.add(up.materialId);
      cur = up;
    }
    return cur;
  };
  const colourOf = (m: PaletteMaterial): string | undefined => {
    const seen = new Set<string>();
    for (let cur: PaletteMaterial | undefined = m; cur !== undefined && !seen.has(cur.materialId); cur = cur.instanceOf !== undefined ? byId.get(cur.instanceOf) : undefined) {
      seen.add(cur.materialId);
      const c = cur.params?.['color'];
      if (typeof c === 'string') return c;
    }
    return undefined;
  };
  const taken = new Set<number>();
  const entries: (VoxelPaletteEntry & { root: string })[] = [];
  for (const m of materials) {
    const v = parts.get(m.materialId);
    if (v === undefined || v.use === undefined || !uses.includes(v.use) || taken.has(v.id)) continue;
    taken.add(v.id);
    const root = rootOf(m);
    const colour = colourOf(m);
    entries.push({ id: v.id, materialId: m.materialId, name: m.name, use: v.use, ...(colour !== undefined ? { colour } : {}), base: root.name, variant: root.materialId !== m.materialId, family: false, root: root.materialId });
  }
  // A family: a root with a variant in the list. It stands where its lowest voxel id puts it, under its base's use.
  const family = new Map<string, { id: number; use: number }>();
  for (const e of entries) if (e.variant) family.set(e.root, { id: Infinity, use: Infinity });
  for (const e of entries) {
    const f = family.get(e.root);
    if (f === undefined) continue;
    f.id = Math.min(f.id, e.id);
    f.use = Math.min(f.use, e.variant ? Infinity : uses.indexOf(e.use));
  }
  for (const [root, f] of family) if (f.use === Infinity) f.use = Math.min(...entries.filter((e) => e.root === root).map((e) => uses.indexOf(e.use)));
  const useOf = (e: (typeof entries)[number]): number => family.get(e.root)?.use ?? uses.indexOf(e.use);
  const inFamily = (e: (typeof entries)[number]): number => (family.has(e.root) ? 1 : 0);
  entries.sort((a, b) => useOf(a) - useOf(b) || inFamily(a) - inFamily(b) || (family.get(a.root)?.id ?? 0) - (family.get(b.root)?.id ?? 0) || a.root.localeCompare(b.root) || Number(a.variant) - Number(b.variant) || a.id - b.id);
  return entries.map(({ root, ...e }) => ({ ...e, family: family.has(root) }));
}
