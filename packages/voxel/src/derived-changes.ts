/**
 * What a section's new result changed of the one before it.
 *
 * An edit makes every section within the rules' reach of its cells stale,
 * and a stale section is derived whole. Most of what comes out is what was
 * there: rubble that settles moves a few vertices of the ground beside
 * walls of tens of thousands, and a neighbour within reach often comes out
 * the same. What follows a chunk (its draw and its shadows, its bodies, the
 * walk graph, the open regions) costs by the chunk, so a result is compared
 * with the one it replaces, array by array, and only what differs is told.
 */
import type { DerivedData } from './derived-data';
import type { SurfaceBuffer } from './derived-mesh';
import { openRegionsArrays, type OpenRegionsOut } from './open-regions';
import { DERIVED_PART } from './record';
import type { CellBox } from './stroke';

/**
 * Which outputs of the mesh part changed, in {@link changedParts}' answer above the DERIVED_PART bits: the ground, the
 * modular base, and what a draw holds besides its surfaces (the kit pieces, the patches the base is carved from).
 */
export const MESH_CHANGED = Object.freeze({ ground: 256, base: 512, pieces: 1024 });

/** Whether two arrays hold the same bytes (null and undefined: neither is there). */
export function sameBytes(a: ArrayBufferView | null | undefined, b: ArrayBufferView | null | undefined): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  const n = a.byteLength;
  if (b.byteLength !== n) return false;
  let i = 0;
  if (((a.byteOffset | b.byteOffset) & 3) === 0) {
    const words = n >>> 2;
    const x = new Int32Array(a.buffer, a.byteOffset, words);
    const y = new Int32Array(b.buffer, b.byteOffset, words);
    for (let k = 0; k < words; k++) if (x[k] !== y[k]) return false;
    i = words << 2;
  }
  if (i === n) return true;
  const x = new Uint8Array(a.buffer, a.byteOffset, n);
  const y = new Uint8Array(b.buffer, b.byteOffset, n);
  for (; i < n; i++) if (x[i] !== y[i]) return false;
  return true;
}

/** Whether two surfaces draw the same triangles from the same vertices. */
export function sameSurface(a: SurfaceBuffer, b: SurfaceBuffer): boolean {
  return a === b || (a.vertexCount === b.vertexCount && a.indices.BYTES_PER_ELEMENT === b.indices.BYTES_PER_ELEMENT && sameBytes(a.indices, b.indices) && sameBytes(a.vertices, b.vertices));
}

function sameRegions(a: OpenRegionsOut | null | undefined, b: OpenRegionsOut | null | undefined): boolean {
  if (a == null || b == null) return a == null && b == null;
  if (a.count !== b.count || a.connect !== b.connect || a.skyUniform !== b.skyUniform || (a.labels === null) !== (b.labels === null) || (a.sky === null) !== (b.sky === null)) return false;
  const x = openRegionsArrays(a);
  const y = openRegionsArrays(b);
  return x.every((v, i) => sameBytes(v, y[i]));
}

/**
 * The parts of `now` that differ from `was` (two results of one section, null: air): DERIVED_PART bits, with
 * {@link MESH_CHANGED}'s for the mesh. The ground is also what it collides as, so a changed one is a changed collision
 * too; the cells that are solid count as the walk's and the light's.
 */
export function changedParts(was: DerivedData, now: DerivedData): number {
  let parts = 0;
  if (!sameSurface(was.ground, now.ground)) parts |= DERIVED_PART.mesh | MESH_CHANGED.ground | DERIVED_PART.collision;
  if (!sameSurface(was.base, now.base)) parts |= DERIVED_PART.mesh | MESH_CHANGED.base;
  const r = was.relief;
  const s = now.relief;
  if (was.instances.count !== now.instances.count || !sameBytes(was.instances.data, now.instances.data) || r?.bodyIndices !== s?.bodyIndices || !sameBytes(r?.patches, s?.patches)) parts |= DERIVED_PART.mesh | MESH_CHANGED.pieces;
  const c = was.collision;
  const d = now.collision;
  if (c.fullBoxes !== d.fullBoxes || (c.undrawnBoxes ?? 0) !== (d.undrawnBoxes ?? 0) || !sameBytes(c.boxes, d.boxes) || !sameSurface(c.ramps, d.ramps)) parts |= DERIVED_PART.collision;
  const o = was.occupancy;
  const p = now.occupancy;
  if (o.flag !== p.flag || !sameBytes(o.bricks, p.bricks) || !sameBytes(o.mask, p.mask) || !sameBytes(o.cut?.cells, p.cut?.cells) || !sameBytes(o.cut?.points, p.cut?.points)) parts |= DERIVED_PART.nav | DERIVED_PART.light;
  if ((parts & DERIVED_PART.nav) === 0 && (was.nav.blocking !== now.nav.blocking || !sameBytes(was.nav.blocks, now.nav.blocks) || !sameBytes(was.nav.standable, now.nav.standable) || !sameBytes(was.nav.clearance, now.nav.clearance) || !sameRegions(was.regions, now.regions))) parts |= DERIVED_PART.nav;
  if ((parts & DERIVED_PART.light) === 0 && (was.light.uniform !== now.light.uniform || !sameBytes(was.light.full, now.light.full) || !sameBytes(was.light.partialCells, now.light.partialCells) || !sameBytes(was.light.partialCover, now.light.partialCover) || !sameBytes(was.light.undrawn, now.light.undrawn))) parts |= DERIVED_PART.light;
  if (was.shader.width !== now.shader.width || !sameBytes(was.shader.palette, now.shader.palette) || !sameBytes(was.shader.ids, now.shader.ids)) parts |= DERIVED_PART.shader;
  if (!sameMedium(was.liquid, now.liquid)) parts |= DERIVED_PART.liquid;
  if (!sameMedium(was.gas, now.gas)) parts |= DERIVED_PART.gas;
  return parts;
}

/** Whether two media's parts are the same, field by field (numbers and arrays, a level deep at most). */
function sameMedium(a: object | null | undefined, b: object | null | undefined): boolean {
  if (a == null || b == null) return a == null && b == null;
  const keys = Object.keys(b);
  if (Object.keys(a).length !== keys.length) return false;
  return keys.every((k) => {
    const x = (a as Record<string, unknown>)[k];
    const y = (b as Record<string, unknown>)[k];
    if (x === y) return true;
    if (ArrayBuffer.isView(x) && ArrayBuffer.isView(y)) return sameBytes(x, y);
    return typeof x === 'object' && typeof y === 'object' && !ArrayBuffer.isView(x) && !ArrayBuffer.isView(y) && sameMedium(x, y);
  });
}

/**
 * The cells in which a section can draw otherwise once the cells `moved` changed: of its own (`cells`) and those one
 * beside them, where a surface between two cells may lie, the ones that read a changed cell (`reach`: from how far).
 * Faces merged across more than that cover what they did elsewhere, by other triangles.
 */
export function drawnOtherwise(cells: CellBox, moved: CellBox, reach: number): CellBox {
  return {
    minX: Math.max(cells.minX - 1, moved.minX - reach),
    minY: Math.max(cells.minY - 1, moved.minY - reach),
    minZ: Math.max(cells.minZ - 1, moved.minZ - reach),
    maxX: Math.min(cells.maxX + 1, moved.maxX + reach),
    maxY: Math.min(cells.maxY + 1, moved.maxY + reach),
    maxZ: Math.min(cells.maxZ + 1, moved.maxZ + reach),
  };
}
