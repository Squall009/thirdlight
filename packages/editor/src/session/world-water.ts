/**
 * The water a world holds besides its bodies and rivers, and a body's
 * source, as the Inspector edits them: each returns the `setComponent`
 * value that changes it (the command merges a value's fields into the
 * component's and takes out those sent as null; the editor holds no copy).
 *
 * - **The sea and the water table** (`voxelWorld.sea`, `voxelWorld.waterTable`):
 *   each on or off, a level and a liquid; turned on it starts at the level
 *   given (the world object's height, on the half metre) in the project's
 *   first liquid. Their levels are also dragged by a ring over the world
 *   object in the Scene view (the component's height handles).
 * - **A body's source** (`waterBody.source`): on, it refills to its level
 *   while the game runs; off, the field is left out (a finite body).
 *
 * Pure.
 */

export type WorldWaterKey = 'sea' | 'waterTable';
export const WORLD_WATER_KEYS: readonly WorldWaterKey[] = Object.freeze(['sea', 'waterTable']);

/** A sea's or a water table's level (metres in the scene) and its liquid (a voxel material id). */
export interface WorldWaterLevel {
  readonly level: number;
  readonly material: number;
}

/** The sea or water table a `voxelWorld` value holds (null: none). */
export function worldWaterOf(component: Readonly<Record<string, unknown>>, key: WorldWaterKey): WorldWaterLevel | null {
  const w = component[key] as { level?: unknown; material?: unknown } | undefined;
  return w !== undefined && typeof w.level === 'number' && typeof w.material === 'number' ? { level: w.level, material: w.material } : null;
}

/** The `setComponent` value setting a world's sea or water table (null: taking it out); every other setting stays. */
export function worldWaterPatch(key: WorldWaterKey, w: WorldWaterLevel | null): Record<string, unknown> {
  return { [key]: w === null ? null : { level: w.level, material: w.material } };
}

/** What a sea or water table turned on starts as: the height given on the half metre, the first liquid (null: the project has none). */
export function worldWaterStart(heightM: number, liquids: readonly { readonly id: number }[]): WorldWaterLevel | null {
  const first = liquids[0];
  return first === undefined ? null : { level: Math.round(heightM * 2) / 2, material: first.id };
}

/** The `setComponent` value turning a water body's source on (`source: true`) or off (taken out: finite, the format's default). */
export function waterSourcePatch(on: boolean): Record<string, unknown> {
  return { source: on ? true : null };
}
