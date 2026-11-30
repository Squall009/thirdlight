/**
 * Archived in 48.2 (block layers removed): cases moved out of terrain-spline-ops.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { TerrainField, flatTerrainTile, terrainFlatStep, type BlockLayerData, type ScatterCell, type ScatterRule, type SceneV4, type SplineComponent, type TerrainComponent, type TerrainTile } from '@thirdlight/project-model';
import { planTerrainEdit, planTerrainSplineRebake, splineRebakeRects, type TerrainSplinePlan } from './index';
import { m2EnvelopeV4 } from './test-fixtures';

describe('terrain-spline-ops.test.ts: block layers (retired)', () => {
  it('a block layer\'s cells stop the carve at their border', () => {
    const blobs: Blobs = { tiles: new Map(), cells: new Map() };
    const scene = world(blobs);
    const hand = fieldOf(scene, blobs);
    // A 6 × 8 block area at x 30-35, z 12-19 (one cell high).
    const layer = { id: 'group-0904', name: 'Blocks', components: { transform: { position: [30, 0, 12], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, blockLayer: { cellSize: [1, 1, 1], bounds: { min: [0, 0, 0], max: [6, 4, 8] } } } };
    const cells: { x: number; y: number; z: number }[] = [];
    for (let x = 0; x < 6; x++) for (let z = 0; z < 8; z++) cells.push({ x, y: 0, z });
    const data = blockData('group-0904', cells);
    const withBlocks = { ...scene, entities: [...scene.entities, layer], blocks: [data] } as unknown as SceneV4;
    const s = follow(withBlocks, withSpline(withBlocks, ROAD_SPLINE), blobs).scene;
    const f = fieldOf(s, blobs);
    expect(f.heightAt(20, 16)!).toBeCloseTo(5, 2);
    expect(f.heightAt(33, 16)).toBeCloseTo(hand.heightAt(33, 16)!, 6);
  });
});
