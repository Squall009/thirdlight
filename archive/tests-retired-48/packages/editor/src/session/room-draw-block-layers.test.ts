/**
 * Archived in 48.2 (block layers removed): cases moved out of room-draw.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import type { ArchitectureComponent } from '@thirdlight/project-model';
import { architectureOpeningEdges, architectureWallEdges, cellKeyOf } from '@thirdlight/runtime';
import { architectureStylesOf, ARCHITECTURE_STARTER_GRAPHS, expandArchitecture } from '@thirdlight/runtime';
import { groundArea2, moveWall, outlineFrame, outlineUnderRay, nearestCorner, nearestSegment, nearestSide, nextOutlineId, openingOn, openingPiece, openingResized, outlineOfElement, overridesOf, presetUses, rectPath, roomPath, sideDragOffset, snapCorner, straightSides, withOutline, withOutlineSet, withOverride, withPresetSwapped } from './room-draw';
import { kitPieceChoices, modelKey } from './kit-edits';

describe('room-draw.test.ts: block layers (retired)', () => {
  it('finds the cell edges a door piece goes on: the opening cells along its wall, the rows up to its head', () => {
    const o = { id: 'a', preset: 'starter-room', path: rectPath([0, 1, 0], [6, 1, 4])!, openings: [] };
    const door = { id: 'd', at: 7.5, width: 1, bottom: 0, top: 2.1 };
    // 7.5 m round: the east side (x = 6), cell z 1; the floor 1 m up, the layer 2 cells along x.
    expect(architectureOpeningEdges(o.path, door, 1, [2, 0, 0], CELL)).toEqual([
      [8, 1, 1, 0],
      [8, 2, 1, 0],
    ]);
    // On the south side, two cells wide, walked +x.
    expect(architectureOpeningEdges(o.path, { id: 'd', at: 3, width: 2, bottom: 0, top: 1 }, 1, [0, 0, 0], CELL)).toEqual([
      [2, 1, 0, 1],
      [3, 1, 0, 1],
    ]);
    // The cells the piece goes on are the ones the generated wall opens for the same door (one walk of the wall's cells).
    const wall = { elements: [{ id: 'w', kind: 'sweep' as const, path: o.path, profile: 'w', wall: true, openings: [door] }], profiles: { w: { points: [[-0.1, 0], [0.1, 0], [0.1, 3], [-0.1, 3]] as [number, number][], slots: ['lower_wall'] } } };
    const walls = architectureWallEdges(wall as unknown as ArchitectureComponent, [2, 0, 0], CELL);
    const opened = [...walls].filter(([, blocks]) => !blocks).map(([key]) => key);
    expect(architectureOpeningEdges(o.path, door, 1, [2, 0, 0], CELL).map(([x, y, z, axis]) => cellKeyOf(x, y, z) * 2 + axis)).toEqual(opened);
    // Past the path's end (20 m round) an opening is cut there, as the generator cuts it, never wrapped onto the first side.
    expect(architectureOpeningEdges(o.path, { ...door, at: 20.5 }, 1, [0, 0, 0], CELL)).toEqual([]);
  });
});
