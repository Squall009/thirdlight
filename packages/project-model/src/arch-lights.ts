/**
 * The lights furnishing sets place (in buildings and in rooms drawn on
 * their own), as light objects: made into
 * the scene documents by the build (Play and the export) and by the editor's
 * Scene view, never stored, so a new seed or plan moves them with the rooms.
 *
 * - Each light is a point light, a child of the architecture object at its
 *   room's middle (the expansion's `lights`), lighting through the same
 *   path as any light: room light layers, portals, the shadow budget. It
 *   casts no shadow (the engine's default for local lights).
 * - Every furnished room keeps its lights: local lights are drawn through
 *   per-cluster light lists, so a scene has no count of them to stay within.
 *
 * Pure.
 */
import { hashText64 } from '@thirdlight/shared';
import { architectureLayerFurnishing, expandArchitecture } from './arch-rooms';
import type { ArchitectureStyles } from './arch-style';
import type { ArchitectureComponent } from './architecture';
import type { FurnishedLight } from './arch-furnish';

/** An object of a scene document as the lights read it. */
export interface LightSourceEntity {
  id: string;
  name?: string;
  active?: boolean;
  components: object;
}

/** The id of a generated light's object (stable: the architecture object's and the light's ids). */
export function furnishingLightId(entityId: string, lightId: string): string {
  return `light-${hashText64(`${entityId}/${lightId}`)}`;
}

/** A furnishing light as a light object, the architecture object's child. */
export function furnishingLightEntity(entity: LightSourceEntity, l: FurnishedLight): { id: string; name: string; parentId: string; components: Record<string, unknown> } {
  return {
    id: furnishingLightId(entity.id, l.id),
    name: `${entity.name ?? entity.id} ${l.room} light`.slice(0, 128),
    parentId: entity.id,
    components: {
      transform: { position: [...l.position], rotation: [0, 0, 0, 1], scale: [1, 1, 1] },
      light: { type: 'point', color: l.color, intensity: l.intensity, range: l.range, decay: 2 },
    },
  };
}

/** Whether an object may furnish anything: a building naming a set, or a room drawn on its own with a type. */
function furnishes(c: ArchitectureComponent): boolean {
  return (c.buildings ?? []).some((b) => b.furnishing !== undefined) || (c.outlines ?? []).some((o) => o.roomType !== undefined && o.building === undefined);
}

/**
 * The furnishing lights of one architecture object (none without
 * furnished rooms); `layerFurnishing`: the set of the block layer its rooms
 * are drawn on.
 */
export function furnishingLightsOf(entity: LightSourceEntity, table: ArchitectureStyles, layerFurnishing: string | null = null): FurnishedLight[] {
  const comps = entity.components as { architecture?: ArchitectureComponent; transform?: { position?: number[] } };
  const c = comps.architecture;
  if (c === undefined || !furnishes(c) || entity.active === false) return [];
  return [...(expandArchitecture(c, comps.transform?.position ?? [0, 0, 0], table, { layerFurnishing }).lights ?? [])];
}

/**
 * Scene documents with each one's furnishing lights added. The same
 * documents when none are made.
 */
export function withFurnishingLights<D extends { entities: readonly LightSourceEntity[] }>(docs: readonly D[], table: ArchitectureStyles): D[] {
  let changed = false;
  const out = docs.map((d) => {
    const ids = new Set(d.entities.map((e) => e.id));
    const byId = new Map(d.entities.map((e) => [e.id, e.components as Readonly<Record<string, unknown>>]));
    const added: LightSourceEntity[] = [];
    for (const e of d.entities) {
      for (const l of furnishingLightsOf(e, table, architectureLayerFurnishing((e.components as { architecture?: ArchitectureComponent }).architecture, (id) => byId.get(id)))) {
        const made = furnishingLightEntity(e, l);
        if (ids.has(made.id)) continue;
        ids.add(made.id);
        added.push(made);
      }
    }
    if (added.length === 0) return d;
    changed = true;
    return { ...d, entities: [...d.entities, ...added] } as D;
  });
  return changed ? out : [...docs];
}
