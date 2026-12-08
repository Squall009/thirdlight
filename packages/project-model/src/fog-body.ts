/**
 * The `fogBody` component: a bank of fog as a box on a scene object, whose
 * gas voxels the editor's backend writes.
 *
 * - **The box** stands on the object's position (its bottom centre, in the
 *   scene's frame; for a structure's child, in the structure object's frame:
 *   the structure's position plus that position turned by its yaw, so the
 *   body follows its house as a child prop does), `size` metres wide, high
 *   and deep, axis-aligned on its lattice's grid: the object's rotation and
 *   scale are not read. Its
 *   lattice is a structure grid's when the box's middle lies in that
 *   structure's box (the props' rule: the backend's `voxel-fog.ts`), else the
 *   world grid's.
 * - **`material`**: the gas's voxel material.
 * - **`density`**: 1–15, the density a cell well inside the box takes.
 * - **`fade`**: metres over which the density falls to none toward the
 *   box's four sides and its top (the bottom is not faded: fog lies on the
 *   ground); 0 is a hard box.
 * - **`patchiness`** (0–1, absent 0): the share of the body's ground left
 *   clear, by a noise anchored to the world's grid: cleared columns hold no
 *   gas at any height, the thinner ones stand lower and fainter.
 * - **`patchMetres`** (1–256, absent 8): the size of a patch; read only
 *   while `patchiness` is above 0, kept when it is 0.
 *
 * Its voxels are the open cells inside the box (air, or the body's own gas),
 * written by the backend from the record a chunk at a time, and written
 * again when the record or the object moves, when the object is deleted
 * (its gas goes) and when the ground in its box is edited. Nothing bounds a
 * fog body but its box: it is never contained, so it never leaks. Exports
 * ship the gas voxels; the record is authoring data and is left out.
 *
 * Pure data.
 */
import { isPlainObject } from '@thirdlight/shared';
import { BUILDING_GENERATOR, fogBodySpec, GAS_DENSITY_FULL, GridFrame, latticeAt, MATERIAL_ID_MAX, VOXEL_SIZE_M, VOXEL_WORLD_NAME_RE, WORLD_GRID_ID, type FogBodySpec, type LatticeGrid, type StructureDefinition, type StructureGenerator } from '@thirdlight/voxel';
import type { ModelErrorV2 } from './errors';
import { sceneObjectsWith } from './scene-objects';
import { placedStructureGrids, sceneStructures, structurePlacementOf } from './voxel-structure';

export interface FogBodyComponent {
  /** The voxel world it fills (a `voxelWorld` object of its scene names it). */
  readonly world: string;
  /** The box's width, height and depth in metres (x, y, z), each above 0. */
  readonly size: readonly [number, number, number];
  /** The gas's voxel material id. */
  readonly material: number;
  /** The density inside the box, 1–15 (15: the material's full density). */
  readonly density: number;
  /** Metres over which the density falls to none toward the sides and the top (0: a hard box). */
  readonly fade: number;
  /** 0–1: how far the density falls in the patches' thin places (absent: 0, an even fill). */
  readonly patchiness?: number;
  /** Metres, {@link FOG_BODY_PATCH_METRES_MIN}–{@link FOG_BODY_PATCH_METRES_MAX}: a patch's size (absent: {@link FOG_BODY_PATCH_METRES_DEFAULT}). */
  readonly patchMetres?: number;
}

/** A body's fade when none is set (metres). */
export const FOG_BODY_FADE_DEFAULT_M = 1;

/** A patch's size when none is set (metres): a few strides across, patches a walker passes through. */
export const FOG_BODY_PATCH_METRES_DEFAULT = 8;
/** The smallest patch is two cells across; the largest a hill's. */
export const FOG_BODY_PATCH_METRES_MIN = 1;
export const FOG_BODY_PATCH_METRES_MAX = 256;

/** The component's fields in canonical order. */
export const FOG_BODY_FIELDS: readonly string[] = Object.freeze(['world', 'size', 'material', 'density', 'fade', 'patchiness', 'patchMetres']);

function err(errors: ModelErrorV2[], code: string, path: string, message: string, found?: unknown): void {
  errors.push({ code, path, message, ...(found !== undefined ? { found } : {}) } as ModelErrorV2);
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function validateFogBodyComponent(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(value)) return err(errors, 'field_type', path, `fogBody is an object { ${FOG_BODY_FIELDS.join(', ')} }`, value);
  for (const k of Object.keys(value)) if (!FOG_BODY_FIELDS.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown fogBody field "${k}" (${FOG_BODY_FIELDS.join(', ')})`, k);
  const world = value['world'];
  if (world === undefined) err(errors, 'field_missing', `${path}/world`, "fogBody needs its voxel world's name");
  else if (typeof world !== 'string' || !VOXEL_WORLD_NAME_RE.test(world)) err(errors, 'field_value', `${path}/world`, `a world name matches ${VOXEL_WORLD_NAME_RE.source}`, world);
  const size = value['size'];
  if (size === undefined) err(errors, 'field_missing', `${path}/size`, 'fogBody needs its size [width, height, depth] in metres');
  else if (!Array.isArray(size) || size.length !== 3 || !size.every((v) => finite(v) && v > 0)) err(errors, 'field_value', `${path}/size`, 'size is [width, height, depth] in metres, each above 0', size);
  const material = value['material'];
  if (material === undefined) err(errors, 'field_missing', `${path}/material`, "fogBody needs its gas's voxel material");
  else if (typeof material !== 'number' || !Number.isInteger(material) || material < 1 || material > MATERIAL_ID_MAX) err(errors, 'field_value', `${path}/material`, `material is a voxel material id (1-${MATERIAL_ID_MAX})`, material);
  const density = value['density'];
  if (density === undefined) err(errors, 'field_missing', `${path}/density`, `fogBody needs its density (1-${GAS_DENSITY_FULL})`);
  else if (typeof density !== 'number' || !Number.isInteger(density) || density < 1 || density > GAS_DENSITY_FULL) err(errors, 'field_value', `${path}/density`, `density is a whole number 1-${GAS_DENSITY_FULL}`, density);
  const fade = value['fade'];
  if (fade !== undefined && (!finite(fade) || fade < 0)) err(errors, 'field_value', `${path}/fade`, 'fade is a distance in metres, 0 or more', fade);
  const patchiness = value['patchiness'];
  if (patchiness !== undefined && (!finite(patchiness) || patchiness < 0 || patchiness > 1)) err(errors, 'field_value', `${path}/patchiness`, 'patchiness is 0-1', patchiness);
  const patchMetres = value['patchMetres'];
  if (patchMetres !== undefined && (!finite(patchMetres) || patchMetres < FOG_BODY_PATCH_METRES_MIN || patchMetres > FOG_BODY_PATCH_METRES_MAX)) err(errors, 'field_value', `${path}/patchMetres`, `patchMetres is ${FOG_BODY_PATCH_METRES_MIN}-${FOG_BODY_PATCH_METRES_MAX} m`, patchMetres);
}

/** `fogBody` in canonical form, rebuilt field by field (the fade given its default when absent; absent patch fields left out). */
export function canonicalFogBody(c: FogBodyComponent): FogBodyComponent {
  return {
    world: c.world,
    size: [c.size[0], c.size[1], c.size[2]],
    material: c.material,
    density: c.density,
    fade: c.fade ?? FOG_BODY_FADE_DEFAULT_M,
    ...(c.patchiness !== undefined ? { patchiness: c.patchiness } : {}),
    ...(c.patchMetres !== undefined ? { patchMetres: c.patchMetres } : {}),
  };
}

/**
 * A fog body object as a scene holds it: its id, its record, where its box stands (its box's bottom centre in world
 * metres, composed through its structure when it is one's child; null: no transform) and the structure it is the
 * child of (null: none).
 */
export interface SceneFogBody {
  readonly sceneId: string | null;
  readonly entityId: string;
  readonly body: FogBodyComponent;
  readonly at: readonly [number, number, number] | null;
  readonly structure: string | null;
  /** That structure's grid id (null: not a structure's child): where its box overlaps another's, the body takes it first. */
  readonly grid: number | null;
}

/** Each structure object's frame and grid id, by scene and object id (a structure the frame refuses left out). */
function structureFrames(scenes: readonly unknown[]): Map<string, { readonly frame: GridFrame; readonly grid: number }> {
  const out = new Map<string, { readonly frame: GridFrame; readonly grid: number }>();
  for (const s of sceneStructures(scenes)) {
    if (s.transform === null) continue;
    try {
      out.set(`${s.sceneId}\u0000${s.entityId}`, { frame: new GridFrame(structurePlacementOf(s.component.grid, s.transform)), grid: s.component.grid });
    } catch {
      // A place the grid frame refuses (not finite) places nothing.
    }
  }
  return out;
}

/** Every fog body object of the scenes (as stored), in scene and entity order; a record that is not one is passed over. */
export function sceneFogBodies(scenes: readonly unknown[]): SceneFogBody[] {
  const objects = sceneObjectsWith(scenes, 'fogBody');
  const frames = objects.some((o) => o.parentId !== null) ? structureFrames(scenes) : new Map<string, { readonly frame: GridFrame; readonly grid: number }>();
  return objects.flatMap(({ sceneId, entityId, value, position, parentId }) => {
    const b = (value ?? {}) as Partial<FogBodyComponent>;
    if (typeof b.world !== 'string' || !Array.isArray(b.size) || b.size.length !== 3 || !b.size.every((v) => finite(v) && v > 0) || typeof b.material !== 'number' || typeof b.density !== 'number') return [];
    const patch = { ...(finite(b.patchiness) ? { patchiness: b.patchiness } : {}), ...(finite(b.patchMetres) ? { patchMetres: b.patchMetres } : {}) };
    // A structure's child stands in the structure's frame (its parent is its nearest ancestor that is not a folder, as
    // the scene's validation reads it: a folder carries no frame).
    const parent = parentId === null ? undefined : frames.get(`${sceneId}\u0000${parentId}`);
    const at = position === null || parent === undefined ? position : parent.frame.toWorld(position[0], position[1], position[2]);
    return [{ sceneId, entityId, body: canonicalFogBody({ world: b.world, size: b.size, material: b.material, density: b.density, fade: finite(b.fade) ? b.fade : FOG_BODY_FADE_DEFAULT_M, ...patch }), at, structure: parent === undefined ? null : parentId, grid: parent === undefined ? null : parent.grid }];
  });
}

/** Each world's structure grids as the lattice rule reads them (their place and box by `gen`), from the scenes. */
export function fogBodyGrids(scenes: readonly unknown[], gen: StructureGenerator<StructureDefinition> = BUILDING_GENERATOR): Map<string, Map<number, LatticeGrid>> {
  return new Map([...placedStructureGrids(scenes, gen)].map(([world, list]) => [world, new Map(list.map((g) => [g.gridId, { place: g, box: g.box }]))]));
}

/** A fog body placed in its lattice: 0 the world grid, else the structure grid its box's middle stands in, and its box there in cells. */
export interface FogBodyPlacement {
  readonly lattice: number;
  /** Its box in its lattice's cells (in a grid: on the grid's axes, clipped to the grid's box). */
  readonly spec: FogBodySpec;
}

/** A grid-local metre rounded to a micrometre: a turn's rounding noise makes no new place, and no cell face moves by it. */
const MICRO = 1e6;
const micro = (v: number): number => Math.round(v * MICRO) / MICRO;

/** A body's spec standing on `at` (its lattice's metres). */
function fogSpecAt(b: SceneFogBody, at: readonly [number, number, number]): FogBodySpec {
  const patchiness = b.body.patchiness ?? 0;
  const patches = patchiness > 0 ? { patchiness, metres: b.body.patchMetres ?? FOG_BODY_PATCH_METRES_DEFAULT } : undefined;
  return fogBodySpec(at, b.body.size, b.body.material, b.body.density, b.body.fade, VOXEL_SIZE_M, patches);
}

/**
 * Where a body's gas is written, by the props' lattice rule among `grids` (its world's structure grids; null: it has no
 * place): the lattice its box's middle stands in (its own structure's first where boxes overlap), and its box there. A body has no turn of its own: in a grid its box
 * is its bottom centre moved into the grid's frame, on the grid's axes, clipped to the grid's box. The backend writes
 * by this and the editor draws the box by it.
 */
export function fogBodyPlacement(b: SceneFogBody, grids: ReadonlyMap<number, LatticeGrid>): FogBodyPlacement | null {
  if (b.at === null) return null;
  const lattice = latticeAt(grids, [b.at[0], b.at[1] + b.body.size[1] / 2, b.at[2]], b.grid);
  const g = lattice === WORLD_GRID_ID ? undefined : grids.get(lattice)!;
  const spec = g === undefined ? fogSpecAt(b, b.at) : { ...fogSpecAt(b, new GridFrame(g.place).toGrid(b.at[0], b.at[1], b.at[2]).map(micro) as [number, number, number]), clip: g.box };
  return { lattice, spec };
}
