/**
 * Archived in 48.2 (block layers removed): cases moved out of architecture-rooms.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { architectureChunkKeys, architectureColliders, generateArchitecture, generateArchitectureChunk, architectureChunkInput } from '../packages/project-model/src/arch-generate';
import { bridgeHoles, triangulatePolygon } from '../packages/project-model/src/arch-mesh';
import { architecturePaintOf, architectureRoomRegions, architectureWallEdges } from '../packages/project-model/src/arch-room-grid';
import { expandArchitecture, reversedPath } from '../packages/project-model/src/arch-rooms';
import { ARCHITECTURE_STYLE_KIND, ARCHITECTURE_PRESET_KIND } from '../packages/project-model/src/arch-style-kinds';
import { architectureStylesOf } from '../packages/project-model/src/arch-style';
import { ARCHITECTURE_PANE_MATERIAL_SLOT, validateArchitectureComponent, type ArchitectureComponent, type ArchitectureOutline, type ArchitectureSweep } from '../packages/project-model/src/architecture';
import { cellKeyOf } from '../packages/project-model/src/block-grid';
import { encodeWallPaint, wallPointKey, wallPaintSteps } from '../packages/project-model/src/block-wall-paint';
import type { ModelErrorV2 } from '../packages/project-model/src/errors';
import { defaultTrimSheet } from '../packages/project-model/src/trim-sheet';

describe('architecture-rooms.test.ts: block layers (retired)', () => {
  it('cell-aligned walls block the edges they stand on; the door lets passage through; rooms are regions', () => {
    const x = expandArchitecture(twoRooms(), ORIGIN, STARTERS);
    // The object stands 1 m above the layer's origin and 2 cells in: layer = object + offset.
    const offset = [2, 1, 2];
    const edges = architectureWallEdges(x.component, offset, [1, 1, 1]);
    const at = (x0: number, y: number, z: number, axis: number): boolean | undefined => edges.get(cellKeyOf(x0, y, z) * 2 + axis);
    // The shared wall: the line x = 6 (layer), cells z 2..5, rows 1..3 (a 3 m wall standing on row 1).
    for (const z of [2, 4, 5]) for (const y of [1, 2, 3]) expect(at(6, y, z, 0)).toBe(true);
    // The door (1 m wide, 2.1 m tall, z 1-2 of the object): cell z 3 open in rows 1 and 2, the lintel row closed.
    expect([at(6, 1, 3, 0), at(6, 2, 3, 0), at(6, 3, 3, 0)]).toEqual([false, false, true]);
    expect(at(6, 0, 3, 0)).toBeUndefined();
    expect(at(6, 4, 3, 0)).toBeUndefined();
    // The rooms' outer sides on the z lines.
    expect(at(3, 1, 2, 1)).toBe(true);
    expect(at(9, 2, 6, 1)).toBe(true);
    const regions = architectureRoomRegions(x.rooms, offset, [1, 1, 1]);
    expect(regions.map((r) => r.regionId)).toEqual(['a', 'b']);
    expect(regions[0]!.boxes).toEqual([2, 3, 4, 5].map((z) => [2, 1, z, 6, 4, z + 1]));
  });
  it('the layer\'s wall paint shows on the generated faces (its wetness in the trim data A), in the chunks\' keys, and survives regeneration', () => {
    const c = twoRooms();
    // Paint the layer's wall points on the plane x = 0 (A's west wall), side 1 (the columns x = 0's −x sides), rows 0-2.
    const st = wallPaintSteps([1, 1, 1]);
    const points = new Map<number, Uint8Array>();
    for (let z = 0; z < 4; z++) for (let j = 0; j <= st.along; j++) for (let k = 0; k <= 3 * st.up; k++) points.set(wallPointKey(0, z, 1, j, k), Uint8Array.from([0, 0, 255, 0, 200]));
    const layer = { cellSize: [1, 1, 1], wallPaint: true };
    const paint = architecturePaintOf(layer, [{ cx: 0, cz: 0, wallPaint: encodeWallPaint(points)! }], [0, 0, 0], [0, 0, 0])!;
    expect(paint).not.toBeNull();
    const plain = expandArchitecture(c, ORIGIN, STARTERS).component;
    const painted = expandArchitecture(c, ORIGIN, STARTERS, { paint }).component;
    const kPlain = architectureChunkKeys(plain, SHEETS);
    const kPainted = architectureChunkKeys(painted, SHEETS);
    expect(kPainted.get('0,0')!.key).not.toBe(kPlain.get('0,0')!.key);
    const k = kPainted.get('0,0')!;
    const chunk = generateArchitectureChunk(architectureChunkInput(painted, k), SHEETS, 0, 0);
    const m = chunk.meshes[0]!.mesh;
    let reached = 0;
    let wet = 0;
    for (let i = 0; i < m.positions.length / 3; i++) {
      const [x, y, z] = [m.positions[i * 3]!, m.positions[i * 3 + 1]!, m.positions[i * 3 + 2]!];
      // The paint's layers are not trim data: G and B stay 0 (layer 3 painted full here).
      expect([m.colors[i * 4 + 1], m.colors[i * 4 + 2]]).toEqual([0, 0]);
      const a = m.colors[i * 4 + 3]!;
      // Only the outer face of A's west wall (x = -0.1, looking −x; its foot moulding too), under 3 m, is painted.
      if (a > 0) {
        expect(x < 0 && m.normals[i * 3]! < -0.5 && z >= -0.2 && z <= 4.2 && y <= 3 + 1e-6).toBe(true);
        reached++;
        if (a > 150) wet++;
      }
    }
    expect(reached).toBeGreaterThan(0);
    expect(wet).toBeGreaterThan(0);
    // The same bytes made again (a worker, the page, an export).
    const again = generateArchitectureChunk(architectureChunkInput(painted, k), SHEETS, 0, 0);
    expect(Array.from(again.meshes[0]!.mesh.colors)).toEqual(Array.from(m.colors));
  });
});
