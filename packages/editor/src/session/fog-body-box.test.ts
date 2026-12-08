/**
 * A fog body's box and lattice as the editor shows them, from objects as the editor holds them: by the backend's
 * own rule (the props' lattice rule over the structures' boxes, the child's place composed through its house), so a
 * body in a turned house is drawn on the house's grid's axes and named as writing the house's cells; whether it is the
 * house's child is said, and when it is not, that it stays behind when the house moves.
 */
import { structureGridBox } from '@thirdlight/project-model/voxel-structure';
import { BUILDING_GENERATOR, GridFrame, VOXEL_SIZE_M } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';

import { boxEdgeLines, fogBodyBoxes, fogBodyLatticeText, type FogBodyObject } from './fog-body-box';

const MAT = { wall: 10, floor: 14, roof: 13, foundation: 6, stair: 14 };
const HOUSE = { world: 'street', grid: 4, generator: BUILDING_GENERATOR.version, footprint: [{ id: 'main', points: [[0, 0], [16, 0], [16, 12], [0, 12]] }], storeys: 1, storeyHeight: 6, foundationDepth: 2, roof: { shape: 'gable', overhang: 1, axis: 'x' }, materials: MAT, openings: [], stairs: [] };
const yaw = (deg: number): number[] => [0, Math.sin((deg * Math.PI) / 360), 0, Math.cos((deg * Math.PI) / 360)];
const obj = (id: string, components: Record<string, unknown>, o: Partial<FogBodyObject> = {}): FogBodyObject => ({ id, name: id === 'house' ? 'House' : id, parentId: null, position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], components, ...o, sceneId: 'scene-main' });
const FOG = { world: 'street', size: [4, 2, 3], material: 22, density: 9, fade: 0.5 };
const P = [-30, 0, 30];
const name = (id: string): string => (id === 'house' ? 'House' : id);

describe("a fog body's box as the editor draws it", () => {
  const house = obj('house', { voxelStructure: HOUSE }, { position: P, rotation: yaw(30) });
  const frame = new GridFrame({ gridId: 4, position: [P[0]!, P[1]!, P[2]!], yawRad: (30 * Math.PI) / 180 });

  it('a root body in a turned house writes its grid: its cells on the grid\'s axes, corners turned with the house, said to stay behind', () => {
    // The room's middle in the house's frame (4, 1.5, 3) m, the body standing there in the world.
    const at = frame.toWorld(4, 1.5, 3);
    const [b] = fogBodyBoxes([house, obj('fog', { fogBody: FOG }, { position: at })], 'fog');
    expect(b).toMatchObject({ entityId: 'fog', world: 'street', lattice: 4, structure: 'house', parent: null });
    // 4 × 2 × 3 m standing on (4, 1.5, 3): x 2 … 6, y 1.5 … 3.5, z 1.5 … 4.5 m in the grid, whole cells.
    expect(b!.cells).toEqual({ minX: 4, maxX: 11, minY: 3, maxY: 6, minZ: 3, maxZ: 8 });
    const near = frame.toWorld(4 * VOXEL_SIZE_M, 3 * VOXEL_SIZE_M, 3 * VOXEL_SIZE_M);
    const far = frame.toWorld(12 * VOXEL_SIZE_M, 7 * VOXEL_SIZE_M, 9 * VOXEL_SIZE_M);
    for (let a = 0; a < 3; a++) {
      expect(b!.corners![0]![a]).toBeCloseTo(near[a]!, 9);
      expect(b!.corners![7]![a]).toBeCloseTo(far[a]!, 9);
    }
    // The edges along the box's x run along the grid's x axis (turned 30°), not the world's.
    const e = boxEdgeLines(b!.corners!);
    expect(e.length).toBe(12 * 6);
    expect(Math.atan2(-(e[5]! - e[2]!), e[3]! - e[0]!)).toBeCloseTo((30 * Math.PI) / 180, 9);
    const t = fogBodyLatticeText(b!, name);
    expect(t.writes).toBe("House's own cells (grid 4)");
    expect(t.moves).toBe("Not House's child: it stays behind when the house moves (make it the house's child in the Hierarchy to carry it).");
  });

  it("a house's child composes its place through the house: the same cells, said to move with it", () => {
    const [b] = fogBodyBoxes([house, obj('fog', { fogBody: FOG }, { parentId: 'house', position: [4, 1.5, 3] })], 'fog');
    expect(b).toMatchObject({ lattice: 4, structure: 'house', parent: 'house', cells: { minX: 4, maxX: 11, minY: 3, maxY: 6, minZ: 3, maxZ: 8 } });
    expect(fogBodyLatticeText(b!, name)).toEqual({ writes: "House's own cells (grid 4)", moves: "House's child: it moves and turns with it." });
  });

  it("a child whose middle has left the house's box writes the world's cells, level with the world's axes; a body in the open is the world's", () => {
    const box = structureGridBox(HOUSE);
    const outside = (box.maxX + 20) * VOXEL_SIZE_M;
    const [child] = fogBodyBoxes([house, obj('fog', { fogBody: FOG }, { parentId: 'house', position: [outside, 0, 3] })], 'fog');
    expect(child).toMatchObject({ lattice: 0, structure: null, parent: 'house' });
    expect(fogBodyLatticeText(child!, name).moves).toContain("A child of House, but its middle lies outside that structure's box");
    const [open] = fogBodyBoxes([house, obj('fog', { fogBody: FOG }, { position: [10, 0, -5] })], 'fog');
    expect(open).toMatchObject({ lattice: 0, structure: null, parent: null, cells: { minX: 16, maxX: 23, minY: 0, maxY: 3, minZ: -13, maxZ: -8 } });
    expect(open!.corners![0]).toEqual([8, 0, -6.5]);
    expect(open!.corners![7]).toEqual([12, 2, -3.5]);
    expect(fogBodyLatticeText(open!, name)).toEqual({ writes: "The world's cells", moves: 'Not in a structure.' });
  });

  it('only fog bodies are boxed; `only` names one', () => {
    const objects = [house, obj('a', { fogBody: FOG }, { position: [10, 0, -5] }), obj('b', { fogBody: FOG }, { position: [40, 0, -5] })];
    expect(fogBodyBoxes(objects).map((b) => b.entityId)).toEqual(['a', 'b']);
    expect(fogBodyBoxes(objects, 'house')).toEqual([]);
    expect(fogBodyBoxes(objects, 'b').map((b) => b.entityId)).toEqual(['b']);
  });
});
