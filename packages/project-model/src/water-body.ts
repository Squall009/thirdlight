/**
 * The `waterBody` component: a lake or pond as a definition on a scene
 * object, whose liquid voxels the editor's backend writes.
 *
 * - **The seed** is the object's own position (a point inside the basin).
 * - **`level`**: the surface's height in the scene, metres.
 * - **`material`**: the liquid's voxel material.
 * - **`reach`**: how far from the seed the body may spread, metres. It is the
 *   bound: water that would pass it is a breach.
 * - **`source`**: whether the body refills to its level (a spring, a lake fed
 *   from outside) when the settle drains it at run time; absent or false, it
 *   is finite: breached, it drains into what it reaches and stays lower.
 *
 * The body's liquid voxels are written by the level fill (`@thirdlight/voxel`
 * water/level-fill.ts): from the seed through every non-solid cell below the
 * level, bounded by solid voxels and by the reach; the top cells take the
 * partial fill. A body owns the liquid of its material connected to its seed:
 * regenerating clears that liquid and fills again, so no cell list is stored,
 * and liquid painted by hand against a body becomes part of it.
 *
 * In the editor, a ground edit or a structure regenerated inside a body's
 * reach writes the body again in the same undo step (ground, then buildings,
 * then water). A breach (the fill reaches the reach's edge or leaves the
 * loaded world below the level) writes nothing past the bound and is
 * flagged: a warning on the object and a marker where it leaks; the flag is
 * reported, never stored.
 *
 * Exports ship the liquid voxels and the record (its level, seed, reach,
 * material and source), so a game's settle and sounds know the body; at run
 * time the editor's regeneration never runs.
 *
 * Pure data.
 */
import { isPlainObject } from '@thirdlight/shared';
import { MATERIAL_ID_MAX, VOXEL_WORLD_NAME_RE } from '@thirdlight/voxel';
import type { ModelErrorV2 } from './errors';
import { sceneObjectsWith } from './scene-objects';

export interface WaterBodyComponent {
  /** The voxel world it fills (a `voxelWorld` object of its scene names it). */
  readonly world: string;
  /** The surface's height in the scene (metres). */
  readonly level: number;
  /** The liquid's voxel material id. */
  readonly material: number;
  /** How far from the seed the body may spread (metres, horizontal). */
  readonly reach: number;
  /** Whether it refills to its level when drained at run time (absent: false, a finite body). */
  readonly source?: boolean;
}

/** A body's reach when none is set (metres): a lake of half a kilometre across. */
export const WATER_BODY_REACH_DEFAULT_M = 256;

/** The component's fields in canonical order. */
export const WATER_BODY_FIELDS: readonly string[] = Object.freeze(['world', 'level', 'material', 'reach', 'source']);

function err(errors: ModelErrorV2[], code: string, path: string, message: string, found?: unknown): void {
  errors.push({ code, path, message, ...(found !== undefined ? { found } : {}) } as ModelErrorV2);
}

export function validateWaterBodyComponent(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(value)) return err(errors, 'field_type', path, `waterBody is an object { ${WATER_BODY_FIELDS.join(', ')} }`, value);
  for (const k of Object.keys(value)) if (!WATER_BODY_FIELDS.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown waterBody field "${k}" (${WATER_BODY_FIELDS.join(', ')})`, k);
  const world = value['world'];
  if (world === undefined) err(errors, 'field_missing', `${path}/world`, "waterBody needs its voxel world's name");
  else if (typeof world !== 'string' || !VOXEL_WORLD_NAME_RE.test(world)) err(errors, 'field_value', `${path}/world`, `a world name matches ${VOXEL_WORLD_NAME_RE.source}`, world);
  const level = value['level'];
  if (level === undefined) err(errors, 'field_missing', `${path}/level`, 'waterBody needs its level (the surface height in metres)');
  else if (typeof level !== 'number' || !Number.isFinite(level)) err(errors, 'field_value', `${path}/level`, 'level is a height in metres (a finite number)', level);
  const material = value['material'];
  if (material === undefined) err(errors, 'field_missing', `${path}/material`, "waterBody needs its liquid's voxel material");
  else if (typeof material !== 'number' || !Number.isInteger(material) || material < 1 || material > MATERIAL_ID_MAX) err(errors, 'field_value', `${path}/material`, `material is a voxel material id (1-${MATERIAL_ID_MAX})`, material);
  const reach = value['reach'];
  if (reach !== undefined && (typeof reach !== 'number' || !Number.isFinite(reach) || reach <= 0)) err(errors, 'field_value', `${path}/reach`, 'reach is a distance in metres above 0', reach);
  const source = value['source'];
  if (source !== undefined && typeof source !== 'boolean') err(errors, 'field_type', `${path}/source`, 'source is true or false', source);
}

/** `waterBody` in canonical form, rebuilt field by field (the reach given its default when absent; `source` only when set). */
export function canonicalWaterBody(c: WaterBodyComponent): WaterBodyComponent {
  return { world: c.world, level: c.level, material: c.material, reach: c.reach ?? WATER_BODY_REACH_DEFAULT_M, ...(c.source !== undefined ? { source: c.source } : {}) };
}

/** A water body object as a scene holds it: its id, its body and where its seed stands (its position; null: no transform). */
export interface SceneWaterBody {
  readonly sceneId: string | null;
  readonly entityId: string;
  readonly body: WaterBodyComponent;
  readonly seed: readonly [number, number, number] | null;
}

/** Every water body object of the scenes (as stored), in scene and entity order. */
export function sceneWaterBodies(scenes: readonly unknown[]): SceneWaterBody[] {
  return sceneObjectsWith(scenes, 'waterBody').flatMap(({ sceneId, entityId, value, position }) => {
    const b = (value ?? {}) as Partial<WaterBodyComponent>;
    if (typeof b.world !== 'string' || typeof b.level !== 'number' || typeof b.material !== 'number') return [];
    return [{ sceneId, entityId, body: { world: b.world, level: b.level, material: b.material, reach: typeof b.reach === 'number' ? b.reach : WATER_BODY_REACH_DEFAULT_M, ...(typeof b.source === 'boolean' ? { source: b.source } : {}) }, seed: position }];
  });
}
