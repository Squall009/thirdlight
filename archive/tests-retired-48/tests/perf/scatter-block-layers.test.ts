/**
 * Archived in 48.2 (block layers removed): cases moved out of scatter.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { TerrainField, bakeTerrainScatter, flatTerrainTile, scatterCellCopies, scatterReach, terrainFlatStep, terrainScatterSurface, terrainTileKey, type ScatterCell, type ScatterRule, type TerrainComponent, type TerrainTile } from '@thirdlight/project-model';
import { buildGpuCopySet } from '../../packages/three-adapter/src/copies-gpu';
import { prepareCopies } from '../../packages/three-adapter/src/copies-prepare';
import { CoverGenerator } from '../../packages/three-adapter/src/cover-worker';
import type { ModelInstance } from '../../packages/three-adapter/src/visual';

describe('scatter.test.ts: block layers (retired)', () => {
  it('bakes a block layer chunk\'s cover points', () => {
    // Ground cover on a block layer: a 16 m chunk of 1 m floor blocks, every other one under a roof, moss at 8 per m²
    // baked as a point set (the worker's share; the GPU thins and places it).
    const gen = new CoverGenerator();
    const moss: ScatterRule = { id: 'moss', asset: { assetId: 'kit' }, density: 8, align: 1, cover: true };
    const columns: number[][] = [];
    for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) columns.push((x + z) % 2 === 0 ? [x, z, 0, 1, 0, 3, 1, 0] : [x, z, 0, 1, 0]);
    const chunks = [0, 1].map((cx) => ({ cx, cz: 0, palette: [{ block: 'floor' }], columns }));
    gen.apply({ t: 'coverTypes', types: [{ blockId: 'floor', name: 'Floor', variants: [{ color: '#886644' }], shape: 'full' } as never] });
    gen.apply({ t: 'coverSource', id: 'b', source: { kind: 'blocks', component: { cellSize: [1, 1, 1], bounds: { min: [0, 0, 0], max: [32, 8, 16] }, scatter: [moss] } as never, origin: [0, 0, 0], rules: [moss], data: { entityId: 'b', chunks } } });
    gen.points('b', 'moss', 0, 0);
    const t0 = performance.now();
    const set = gen.points('b', 'moss', 1, 0)!;
    const bakeMs = ms(t0);
    expect(set.count).toBeGreaterThan(1500);
    record(`ground cover points, a 16 m block chunk at 8/m² on two floors: ${set.count} points (${set.data.byteLength} B), baked in ${bakeMs} ms (worker)`);
  });
});
