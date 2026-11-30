/**
 * Archived in 48.2 (block layers removed): cases moved out of architecture.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import type { ArchitectureComponent, EntityV3 } from '@thirdlight/project-model';
import { RuntimeArchitecture } from './architecture';
import type { PhysicsPort3D, StaticColliderSpec3D } from './ports';

describe('architecture.test.ts: block layers (retired)', () => {
  it('makes styled outlines by their presets; a script swaps a preset through ctx.grid, saved with the grid and followed by the renderer', () => {
    const grid = new RuntimeGrid([], [], true);
    const p = port();
    const styled: ArchitectureComponent = { elements: [], outlines: [{ id: 'room', preset: 'starter-room', path: { points: [[0, 0, 0], [8, 0, 0], [8, 0, 6], [0, 0, 6]], closed: true } }] };
    grid.addLayers([entity(styled)]);
    grid.flushCollision(p.port);
    const room = p.added.length;
    expect(room).toBeGreaterThan(4);
    expect(grid.api.setArchitecturePreset('starter-room', 'nope')).toBe(false);
    expect(grid.api.setArchitecturePreset('starter-room', 'starter-hall')).toBe(true);
    expect(grid.api.architecturePreset('starter-room')).toBe('starter-hall');
    grid.flushCollision(p.port);
    // The hall's pilasters collide: more colliders, the room's all gone.
    expect(p.removed.length).toBe(room);
    expect(p.added.length - room).toBeGreaterThan(room);
    expect(grid.takeRenderChanges()).toEqual([{ architecturePresets: { 'starter-room': 'starter-hall' } }]);
    const saved = grid.api.diff();
    expect(saved.architecturePresets).toEqual([['starter-room', 'starter-hall']]);
    expect(grid.api.setArchitecturePreset('starter-room', null)).toBe(true);
    expect(grid.api.architecturePreset('starter-room')).toBeNull();
    expect(grid.api.applyDiff(saved)).toBe(true);
    expect(grid.api.architecturePreset('starter-room')).toBe('starter-hall');
    grid.reset();
    expect(grid.api.architecturePreset('starter-room')).toBeNull();
  });
});
