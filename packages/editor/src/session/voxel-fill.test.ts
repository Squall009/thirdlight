/**
 * The fill tools' and the fog brush's arithmetic: what is sent is read back as the backend reads it
 * (`canonicalEditCommand`, the project model's checks): a fog stroke is one brush command of the gas modes, and the
 * reach the panel states is the command's own bound.
 */
import type { FogBodyComponent, ModelErrorV2 } from '@thirdlight/project-model';
import { validateMaterialVoxel } from '@thirdlight/project-model/voxel-materials';
import { canonicalEditCommand, chunkGrid, editChunks, EditRefused, SHAPE_FULL, VOXEL_EDIT_VERSION, VOXEL_ROLE, type BrushEdit, type FloodEdit } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';

import { resetBrushStores } from './brush';
import { brushCells, fogDensity, GAS_PALETTE_USES, LIQUID_PALETTE_USES, PAINT_PALETTE_USES, VOXEL_BRUSH_BOUNDS, voxelPalette, voxelStrokeCommand } from './voxel-brush';
import { cellMiddleM, draggedLevelM, floodCommand, floodReachBoundM, leakMessage, metresPerPixel, seedCell, snapLevelM, splineCreate, splineStartVoxels, waterBodyCreate, fogBodyCreate, fogBodyFootprint } from './voxel-fill';
import { densityPercent, gasOverlayShown, worldBrushStore, paletteTiles, paintsFog, starterMedium, WORLD_BRUSH_START, worldBrushArming, type WorldPalettes } from './world-mode';

describe('a fill is one flood command', () => {
  it('fog: the seed, the level in cells, the gas, the reach in cells and the fade in metres, as the backend reads them', () => {
    const c = canonicalEditCommand(floodCommand({ grid: 0, seed: [4, -3, 9], levelM: 1.25, gas: 40, reachM: 32, fadeM: 1.5 })) as FloodEdit;
    expect(c).toEqual({ v: VOXEL_EDIT_VERSION, grid: 0, kind: 'flood', seed: [4, -3, 9], level: 2.5, value: { material: 40, role: VOXEL_ROLE.gas }, reach: 64, fade: 1.5 });
    // No fade: the field is left out (the command refuses a fade of 0).
    expect(canonicalEditCommand(floodCommand({ grid: 0, seed: [0, 0, 0], levelM: 2, gas: 40, reachM: 8, fadeM: 0 }))).not.toHaveProperty('fade');
  });

  it('a drain is the same flood with air, and never a fade', () => {
    const c = canonicalEditCommand(floodCommand({ grid: 0, seed: [1, 2, 3], levelM: 3, gas: null, reachM: 10, fadeM: 2 })) as FloodEdit;
    expect(c.value).toEqual({ material: 0, role: 0 });
    expect(c.fade).toBeUndefined();
    expect(c.reach).toBe(20);
  });

  it('the reach the panel states is the bound of one stroke: a flood at it is taken, one well past it is over budget', () => {
    const bound = floodReachBoundM();
    expect(bound).toBeGreaterThanOrEqual(WORLD_BRUSH_START.reach);
    const grid = chunkGrid(32);
    const at = (reachM: number): (() => unknown) => () => editChunks(grid, canonicalEditCommand(floodCommand({ grid: 0, seed: [0, 0, 0], levelM: 16, gas: 1, reachM, fadeM: 0 })));
    expect(at(bound)).not.toThrow();
    expect(at(bound * 2)).toThrow(EditRefused);
  });

  it('the seed is the open cell in front of the face met; a level lands on quarter metres and follows the drag by the view\'s scale', () => {
    expect(seedCell([3, -1, 7], [0, 1, 0])).toEqual([3, 0, 7]);
    expect(seedCell([3, 2, 7], [-1, 0, 0])).toEqual([2, 2, 7]);
    expect(cellMiddleM([3, 0, 7])).toEqual([1.75, 0.25, 3.75]);
    expect(snapLevelM(1.13)).toBe(1.25);
    expect(snapLevelM(-0.1)).toBe(0);
    // 60° of view over 600 px, 20 m away: a pixel is 20 · 2 tan 30° ÷ 600 metres.
    const px = metresPerPixel(60, 600, 20);
    expect(px).toBeCloseTo((40 * Math.tan(Math.PI / 6)) / 600, 12);
    expect(draggedLevelM(2, 100, px)).toBe(snapLevelM(2 + 100 * px));
    expect(draggedLevelM(2, -30, px)).toBeLessThan(2);
  });

  it('a refused flood\'s places are said in words', () => {
    expect(leakMessage('The fog', [{ at: [5.25, 0.75, -3], kind: 'reach', cells: 4 }, { at: [1, 1, 1], kind: 'reach', cells: 1 }])).toMatch(/^The fog leaks past its reach at 2 places, first at \(5\.3, 0\.8, -3\.0\) m: nothing was written/);
    expect(leakMessage('The drain', [{ at: [0, 0, 0], kind: 'world', cells: 1 }])).toMatch(/leaks out of the world at 1 place,/);
  });
});

describe('water and splines are objects made by createEntity', () => {
  it('a water body at the seed cell\'s middle with the level and the liquid, its reach left to the component', () => {
    const args = waterBodyCreate({ sceneId: 'scene-main', world: 'yard', seed: [-10, -4, 6], levelM: -0.75, material: 30 });
    expect(args).toEqual({ sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Water', transform: { position: [-4.75, -1.75, 3.25] }, components: { waterBody: { world: 'yard', level: -0.75, material: 30 } } });
    expect(waterBodyCreate({ sceneId: null, world: 'yard', seed: [0, 0, 0], levelM: 1, material: 3 })).not.toHaveProperty('sceneId');
  });

  it('a fog body: the footprint from the cell pressed to the cell released, both whole, on the lower end; a click lays nothing (how the backend reads it is in the HTTP test)', () => {
    expect(fogBodyFootprint([2.25, 0, -3.75], [-6.25, 0, 10.25])).toEqual({ min: [-6.5, -4], max: [2.5, 10.5] });
    // Ends in one cell's column: that one cell.
    expect(fogBodyFootprint([0.25, 0, 0.25], [0.25, 1, 0.25])).toEqual({ min: [0, 0], max: [0.5, 0.5] });
    const made = fogBodyCreate({ sceneId: 's', world: 'yard', from: [2.25, 0, -3.75], to: [-6.25, -1.5, 10.25], heightM: 4, material: 41, density: 7, fadeM: 2 })!;
    expect(made).toEqual({ sceneId: 's', parentId: null, kind: 'group', name: 'Fog', transform: { position: [-2, -1.5, 3.25] }, components: { fogBody: { world: 'yard', size: [9, 4, 14.5], material: 41, density: 7, fade: 2 } } });
    // A 240 m drag is one body: nothing bounds it but the world.
    expect((fogBodyCreate({ sceneId: null, world: 'yard', from: [-120.25, 0, 0.25], to: [119.75, 0, 50.25], heightM: 3, material: 41, density: 7, fadeM: 0 })!['components'] as { fogBody: FogBodyComponent }).fogBody.size).toEqual([240.5, 3, 50.5]);
    expect(fogBodyCreate({ sceneId: 's', world: 'yard', from: [0, 0, 0], to: [0.75, 2, 0.5], heightM: 4, material: 41, density: 7, fadeM: 2 })).toBeNull();
  });

  it('a spline from the drag\'s start to its end with its voxels preset; a click is no stretch; no material, no start', () => {
    expect(splineStartVoxels('road', 7, 30)).toEqual({ kind: 'road', material: 7, bed: { material: 7, depth: 1 } });
    expect(splineStartVoxels('path', 7, null)).toEqual({ kind: 'path', material: 7, bed: { material: 7, depth: 1 } });
    expect(splineStartVoxels('river', 7, 30)).toEqual({ kind: 'river', material: 30 });
    expect(splineStartVoxels('river', 7, null)).toBeNull();
    expect(splineStartVoxels('road', null, 30)).toBeNull();
    const made = splineCreate({ sceneId: 's', from: [2.25, 0, -3.75], to: [10.25, 0.5, -3.75], voxels: splineStartVoxels('path', 7, null)! });
    expect(made).toEqual({ sceneId: 's', parentId: null, kind: 'group', name: 'Path', transform: { position: [2.25, 0, -3.75] }, components: { spline: { points: [{ at: [0, 0, 0] }, { at: [8, 0.5, 0] }], width: 1.5, voxels: { kind: 'path', material: 7, bed: { material: 7, depth: 1 } } } } });
    expect(splineCreate({ sceneId: 's', from: [0, 0, 0], to: [0.5, 3, 0.5], voxels: splineStartVoxels('road', 7, null)! })).toBeNull();
  });
});

describe('the fog brush is one brush command', () => {
  const GAS = { material: 40, role: VOXEL_ROLE.gas, wetness: 0 };
  const base = { grid: 0, shape: 'sphere', across: 5, soft: true, cells: [[0, 0, 0], [3, 0, 0]] } as const;

  it('paint is a gas of the picked gas at the density, the dabs as its points, the rim as set', () => {
    const c = canonicalEditCommand(voxelStrokeCommand({ ...base, kind: 'fog', voxel: GAS, density: 6 })) as BrushEdit;
    expect(c).toEqual({ v: VOXEL_EDIT_VERSION, grid: 0, kind: 'brush', shape: 'sphere', size: [2.5, 2.5, 2.5], points: [0.5, 0.5, 0.5, 3.5, 0.5, 0.5], mode: 'gas', voxel: GAS, smooth: true, density: 6 });
    expect(canonicalEditCommand(voxelStrokeCommand({ ...base, soft: false, kind: 'fog', voxel: GAS, density: 6 }))).toMatchObject({ smooth: false });
    // Without a gas there is nothing to paint: never sent.
    expect(voxelStrokeCommand({ ...base, kind: 'fog', density: 6 })).toBeNull();
  });

  it('erase is a degas at the density (its strength), naming no voxel', () => {
    const c = canonicalEditCommand(voxelStrokeCommand({ ...base, kind: 'fog-erase', voxel: GAS, density: 15 })) as BrushEdit;
    expect(c).toMatchObject({ kind: 'brush', mode: 'degas', density: 15, smooth: true });
    expect(c.voxel).toBeUndefined();
    // A density is a whole level a cell holds, never none.
    expect(canonicalEditCommand(voxelStrokeCommand({ ...base, kind: 'fog-erase', density: 0.2 }))).toMatchObject({ density: 1 });
    expect([0, 0.4, 7.6, 99].map(fogDensity)).toEqual([1, 1, 8, SHAPE_FULL]);
    expect([1, 8, 15].map(densityPercent)).toEqual([7, 53, 100]);
  });

  it('a 20 m brush is one command the backend reads, its work bound as any brush\'s', () => {
    const across = brushCells(20);
    expect(across).toBe(41);
    const c = canonicalEditCommand(voxelStrokeCommand({ ...base, across, kind: 'fog', voxel: GAS, density: 8 })) as BrushEdit;
    expect(c.size).toEqual([20.5, 20.5, 20.5]);
    expect(editChunks(chunkGrid(32), c).length).toBeGreaterThan(0);
    expect(VOXEL_BRUSH_BOUNDS.size[1]).toBe(32);
    // The fog brush's own settings take the size every voxel brush takes.
    resetBrushStores();
    const fog = worldBrushStore('paint', true, null);
    fog.set({ size: 20 });
    expect(fog.get().size).toBe(20);
    expect(fog.bounds.size).toEqual(VOXEL_BRUSH_BOUNDS.size);
    expect(worldBrushStore('paint', false, null)).not.toBe(fog);
  });

  it('smooth is the brush\'s smooth with the gas as its voxel', () => {
    const smooth = canonicalEditCommand(voxelStrokeCommand({ ...base, kind: 'fog-smooth', voxel: GAS }));
    expect(smooth).toMatchObject({ kind: 'brush', mode: 'smooth', smooth: true, voxel: GAS });
    expect(smooth).not.toHaveProperty('density');
    // Without the gas it would smooth the ground: never sent.
    expect(voxelStrokeCommand({ ...base, kind: 'fog-smooth' })).toBeNull();
  });
});

describe('the palettes and what each rail arms', () => {
  const materials = [
    { materialId: 'mat-water', name: 'Water', params: { color: '#2a5fc0' } },
    { materialId: 'mat-lava', name: 'Lava', params: {} },
    { materialId: 'mat-grass', name: 'Grass', params: {} },
    { materialId: 'mat-brick', name: 'Brick', params: {} },
    { materialId: 'mat-mist', name: 'Mist', params: { color: '#dfe6ea' } },
    { materialId: 'mat-mist-thin', name: 'Thin mist', instanceOf: 'mat-mist', params: {} },
    { materialId: 'mat-smoke', name: 'Smoke', params: {} },
  ];
  const parts = new Map<string, { id: number; use?: 'terrain' | 'construction' | 'liquid' | 'gas' }>([
    ['mat-water', { id: 30, use: 'liquid' }],
    ['mat-lava', { id: 31, use: 'liquid' }],
    ['mat-grass', { id: 2, use: 'terrain' }],
    ['mat-brick', { id: 4, use: 'construction' }],
    ['mat-mist', { id: 40, use: 'gas' }],
    ['mat-mist-thin', { id: 42, use: 'gas' }],
    ['mat-smoke', { id: 41, use: 'gas' }],
  ]);
  const palettes: WorldPalettes = { solid: voxelPalette(materials, parts), paint: voxelPalette(materials, parts, PAINT_PALETTE_USES), gas: voxelPalette(materials, parts, GAS_PALETTE_USES), liquid: voxelPalette(materials, parts, LIQUID_PALETTE_USES) };

  it('the gas group and the liquid group hold only their use; Paint\'s palette is ground, construction, then the gases', () => {
    expect(palettes.gas.map((e) => [e.name, e.id, e.use, e.variant])).toEqual([['Smoke', 41, 'gas', false], ['Mist', 40, 'gas', false], ['Thin mist', 42, 'gas', true]]);
    expect(palettes.liquid.map((e) => [e.name, e.id, e.use])).toEqual([['Lava', 31, 'liquid'], ['Water', 30, 'liquid']]);
    expect(palettes.paint.map((e) => e.name)).toEqual(['Grass', 'Brick', 'Smoke', 'Mist', 'Thin mist']);
    expect(palettes.solid.map((e) => e.name)).toEqual(['Grass', 'Brick']);
    expect(paletteTiles(palettes.gas).map((t) => [t.group, t.name, t.badge])).toEqual([['Gases', 'Smoke', undefined], ['Mist', 'Mist', undefined], ['Mist', 'Thin mist', 'V']]);
    expect(paletteTiles(palettes.liquid).map((t) => t.group)).toEqual(['Liquids', 'Liquids']);
  });

  it('the density overlay shows only while its switch is on and the rail has fog tools: Fill, or Paint with a gas picked', () => {
    expect(WORLD_BRUSH_START.overlay).toBe(false);
    const on = { ...WORLD_BRUSH_START, overlay: true, material: 40 };
    expect((['sculpt', 'paint', 'fill', 'spline'] as const).map((rail) => gasOverlayShown(rail, on, palettes))).toEqual([false, true, true, false]);
    // Paint with ground picked is the material brush: fog is seen as a game draws it.
    expect(gasOverlayShown('paint', { ...on, material: 2 }, palettes)).toBe(false);
    expect((['sculpt', 'paint', 'fill', 'spline'] as const).some((rail) => gasOverlayShown(rail, { ...on, overlay: false }, palettes))).toBe(false);
  });

  it('Paint with a gas picked arms the fog brush: the gas, dry, at the density, with the rim as set', () => {
    const s = { ...WORLD_BRUSH_START, material: 40, density: 5 };
    expect(paintsFog(s, palettes)).toBe(true);
    expect(paintsFog({ ...s, material: 2 }, palettes)).toBe(false);
    expect(worldBrushArming('paint', s, palettes)).toEqual({ kind: 'fog', shape: 'sphere', soft: true, voxel: { material: 40, role: VOXEL_ROLE.gas, wetness: 0 }, uses: ['size', 'spacing', 'invert'], density: 5 });
    expect(worldBrushArming('paint', { ...s, fog: 'fog-erase' }, palettes)).toMatchObject({ kind: 'fog-erase', soft: true, density: 5 });
    expect(worldBrushArming('paint', { ...s, fog: 'fog', soft: false }, palettes)).toMatchObject({ kind: 'fog', soft: false });
    expect(worldBrushArming('paint', { ...s, fog: 'fog-smooth' }, palettes)).toMatchObject({ kind: 'fog-smooth', soft: true });
    // Add never writes a gas: with one picked it falls back to the first ground material.
    expect(worldBrushArming('sculpt', s, palettes).voxel).toEqual({ material: 2, role: VOXEL_ROLE.terrain, wetness: 0 });
  });

  it('Fill arms a fill with the picked gas or liquid, the depth, reach and fade; the spline entry a preset section', () => {
    const s = { ...WORLD_BRUSH_START, gas: 41, liquid: 31, depth: 3, reach: 20, fade: 0.5 };
    expect(worldBrushArming('fill', s, palettes, 'scene-main').fill).toEqual({ kind: 'fog', material: 41, depthM: 3, reachM: 20, fadeM: 0.5, sceneId: 'scene-main' });
    expect(worldBrushArming('fill', { ...s, fill: 'drain' }, palettes).fill).toMatchObject({ kind: 'drain', material: null, sceneId: null });
    expect(worldBrushArming('fill', { ...s, fill: 'water' }, palettes).fill).toMatchObject({ kind: 'water', material: 31 });
    // A fog body: the picked gas, the fog brush's density, the fade and the box's height.
    expect(worldBrushArming('fill', { ...s, fill: 'fogBody', density: 11, boxHeight: 6 }, palettes, 'scene-main').fill).toEqual({ kind: 'fogBody', material: 41, depthM: 3, reachM: 20, fadeM: 0.5, sceneId: 'scene-main', heightM: 6, density: 11 });
    // None picked: the group's first; an empty group: none.
    expect(worldBrushArming('fill', WORLD_BRUSH_START, palettes).fill?.material).toBe(41);
    expect(worldBrushArming('fill', WORLD_BRUSH_START, { ...palettes, gas: [] }).fill?.material).toBeNull();
    expect(worldBrushArming('spline', { ...s, material: 4, spline: 'road' }, palettes).fill).toMatchObject({ kind: 'spline', spline: { kind: 'road', material: 4, bed: { material: 4, depth: 1 } } });
    expect(worldBrushArming('spline', { ...s, spline: 'river' }, palettes).fill?.spline).toEqual({ kind: 'river', material: 31 });
    expect(worldBrushArming('spline', { ...s, liquid: null, spline: 'river' }, palettes).fill?.spline).toEqual({ kind: 'river', material: 31 });
    expect(worldBrushArming('spline', { ...s, spline: 'river' }, { ...palettes, liquid: [] }).fill?.spline).toBeNull();
  });

  it('the material a fill offers to make is one the project model takes: a plain mist, plain water', () => {
    for (const use of ['gas', 'liquid'] as const) {
      const m = starterMedium(use, `mat-${use}`, 9) as { name: string; voxel: Record<string, unknown> };
      const errors: ModelErrorV2[] = [];
      validateMaterialVoxel(m.voxel, '/voxel', errors, false);
      expect(errors, use).toEqual([]);
      expect(m.voxel).toMatchObject({ id: 9, use });
    }
  });
});
