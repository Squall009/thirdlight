/**
 * Where a fog body's gas goes, as the editor shows it: the lattice its box
 * writes (the world's, or a structure's grid by the props' rule), whether it
 * is that structure's child, and the box of the cells it writes in the
 * world. It asks the backend's own rule (project-model `sceneFogBodies`,
 * which composes a structure's child through the structure's frame, and
 * `fogBodyPlacement`, the props' lattice rule and the box on the grid's
 * axes) over the objects as the editor holds them, so the box drawn is the
 * box written: in a turned house it turns with the house's grid.
 *
 * Pure.
 */
import { fogBodyGrids, fogBodyPlacement, sceneFogBodies } from '@thirdlight/project-model/fog-body';
import { fogCellBox, GridFrame, VOXEL_SIZE_M, WORLD_GRID_ID, type CellBox } from '@thirdlight/voxel';

import type { ProjectedEntity } from './projection';

type V3 = readonly [number, number, number];

/** The objects as the editor holds them: what the rule reads of each. */
export type FogBodyObject = Pick<ProjectedEntity, 'id' | 'name' | 'parentId' | 'position' | 'rotation' | 'scale' | 'components'> & { readonly sceneId?: string };

/** A fog body's lattice and its written cells' box. */
export interface FogBodyBox {
  readonly entityId: string;
  readonly world: string;
  /** 0: the world's lattice; else the structure grid it writes. */
  readonly lattice: number;
  /** The structure object whose grid it writes (null: the world's). */
  readonly structure: string | null;
  /** The structure object it is the child of (null: a root body, or in a folder). */
  readonly parent: string | null;
  /** The cells whose middles lie in its box, in its lattice's cells (inclusive; null: none). */
  readonly cells: CellBox | null;
  /** That box's eight corners in the world (metres; bit 0 x, bit 1 y, bit 2 z the far side; null: no cells). */
  readonly corners: readonly V3[] | null;
}

/** The objects as scenes in their stored form (by scene, each with its transform), as the rule reads them. */
function scenesOf(objects: readonly FogBodyObject[]): unknown[] {
  const by = new Map<string, unknown[]>();
  for (const e of objects) {
    const list = by.get(e.sceneId ?? '') ?? [];
    list.push({ id: e.id, parentId: e.parentId, components: { ...e.components, transform: { position: e.position, rotation: e.rotation, scale: e.scale } } });
    by.set(e.sceneId ?? '', list);
  }
  return [...by].map(([sceneId, entities]) => (sceneId === '' ? { entities } : { sceneId, entities }));
}

/** The structure object naming a world's grid (the first, as the grids' rule reads them). */
function structureOf(objects: readonly FogBodyObject[], world: string, grid: number): string | null {
  for (const e of objects) {
    const s = e.components['voxelStructure'] as { world?: unknown; grid?: unknown } | undefined;
    if (s?.world === world && s.grid === grid) return e.id;
  }
  return null;
}

/** The structure a body is the child of (null: none). */
function parentStructure(objects: readonly FogBodyObject[], id: string): string | null {
  const parent = objects.find((e) => e.id === id)?.parentId ?? null;
  if (parent === null) return null;
  return objects.find((e) => e.id === parent)?.components['voxelStructure'] !== undefined ? parent : null;
}

/** Every fog body's box (`only`: that object's alone), placed by the backend's rule. */
export function fogBodyBoxes(objects: readonly FogBodyObject[], only?: string): FogBodyBox[] {
  const wanted = only === undefined ? objects : objects.filter((e) => e.id === only);
  if (!wanted.some((e) => e.components['fogBody'] !== undefined)) return [];
  const scenes = scenesOf(objects);
  const bodies = sceneFogBodies(scenes).filter((b) => only === undefined || b.entityId === only);
  const grids = bodies.length === 0 ? new Map() : fogBodyGrids(scenes);
  const out: FogBodyBox[] = [];
  for (const b of bodies) {
    const lattices = grids.get(b.body.world) ?? new Map();
    const p = fogBodyPlacement(b, lattices);
    if (p === null) continue;
    const cells = fogCellBox(p.spec);
    const g = p.lattice === WORLD_GRID_ID ? null : lattices.get(p.lattice)!;
    const frame = g === null ? null : new GridFrame(g.place);
    const corners =
      cells === null
        ? null
        : Array.from({ length: 8 }, (_, k): V3 => {
            const x = ((k & 1) !== 0 ? cells.maxX + 1 : cells.minX) * VOXEL_SIZE_M;
            const y = ((k & 2) !== 0 ? cells.maxY + 1 : cells.minY) * VOXEL_SIZE_M;
            const z = ((k & 4) !== 0 ? cells.maxZ + 1 : cells.minZ) * VOXEL_SIZE_M;
            return frame === null ? [x, y, z] : frame.toWorld(x, y, z);
          });
    out.push({ entityId: b.entityId, world: b.body.world, lattice: p.lattice, structure: p.lattice === WORLD_GRID_ID ? null : structureOf(objects, b.body.world, p.lattice), parent: parentStructure(objects, b.entityId), cells, corners });
  }
  return out;
}

/** The twelve edges of a box's corners (as `fogBodyBoxes` orders them), as line pairs, three numbers a point. */
export function boxEdgeLines(corners: readonly V3[]): number[] {
  const out: number[] = [];
  for (let k = 0; k < 8; k++) {
    for (const bit of [1, 2, 4]) {
      if ((k & bit) !== 0) continue;
      const a = corners[k]!;
      const b = corners[k | bit]!;
      out.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    }
  }
  return out;
}

/**
 * What the Inspector says of a body's lattice: which cells it writes (the world's, or a structure's by name) and
 * whether it moves with that structure. A body in a structure's box that is not its child stays behind when the
 * structure moves; a child whose middle has left its structure's box writes the world's cells.
 */
export function fogBodyLatticeText(box: Pick<FogBodyBox, 'lattice' | 'structure' | 'parent'>, nameOf: (id: string) => string): { readonly writes: string; readonly moves: string } {
  if (box.lattice === WORLD_GRID_ID) {
    return {
      writes: "The world's cells",
      moves: box.parent === null ? 'Not in a structure.' : `A child of ${nameOf(box.parent)}, but its middle lies outside that structure's box: it writes the world's cells until it is moved back in.`,
    };
  }
  const name = box.structure === null ? `grid ${box.lattice}` : nameOf(box.structure);
  return {
    writes: `${name}'s own cells (grid ${box.lattice})`,
    moves: box.parent !== null && box.parent === box.structure ? `${name}'s child: it moves and turns with it.` : `Not ${name}'s child: it stays behind when the house moves (make it the house's child in the Hierarchy to carry it).`,
  };
}
