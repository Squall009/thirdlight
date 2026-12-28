/** What of the graphics settings a game has a use for, read off its build, its looks, its scenes and the machine. */
import { describe, expect, it } from 'vitest';

import type { GraphicsNeed } from '@thirdlight/project-model';

import { graphicsNeeds, type GraphicsNeedsSources } from './graphics-needs';

type Entity = { readonly components: object };

function game(o: Partial<Omit<GraphicsNeedsSources, 'runtime' | 'webgpu' | 'sharpNow'>> = {}) {
  const now = { webgpu: false, sharp: false, revision: 0, batches: [] as { entities: Entity[] }[], spawned: [] as Entity[], overrides: {} as Record<string, object> };
  const looks = new Map<string, { post?: unknown } | null>();
  const needs = graphicsNeeds({
    manifest: {},
    start: [],
    looks,
    sharp: false,
    ...o,
    runtime: () => ({ sceneSet: () => ({ revision: now.revision, batches: now.batches, spawned: now.spawned }), readEnvironmentBlend: () => ({ overrides: now.overrides }) }) as never,
    webgpu: () => now.webgpu,
    sharpNow: () => now.sharp,
  });
  return { needs, now, looks, list: () => [...needs()].sort() as GraphicsNeed[] };
}

const material = (materialId: string, more: object): never => ({ materialId, name: materialId, ...more }) as never;

describe('what a game’s graphics settings are for', () => {
  it('is nothing but the machine’s in a game of plain objects', () => {
    const g = game({ start: [{ components: { modelRenderer: {} } }] });
    expect(g.list()).toEqual(['smooth']);
    g.now.webgpu = true;
    expect(g.list()).toEqual(['smooth', 'webgpu']);
  });

  it('is read off the build: its materials, its look and what stands in its first scene', () => {
    expect(game({ manifest: { materials: [material('sea', { shader: 'water' })] } }).list()).toContain('water');
    expect(game({ manifest: { materials: [material('mist', { shader: 'standard', voxel: { use: 'gas' } })] } }).list()).toContain('fog');
    expect(game({ manifest: { environment: { post: { bloom: { enabled: true }, dof: { enabled: false } } } as never } }).list()).toEqual(['bloom', 'look', 'smooth']);
    expect(game({ manifest: { environment: { presets: [{ presetId: 'night', name: 'Night', post: { vignette: { enabled: true } } }] } as never } }).list()).toEqual(['look', 'smooth', 'vignette']);
    expect(game({ start: [{ components: { voxelWorld: {} } }, { components: { fogBody: {} } }] }).list()).toEqual(['fog', 'smooth', 'voxels']);
  });

  it('grows with the scenes and looks the game comes to, and keeps what was there', () => {
    const g = game();
    const before = g.needs();
    expect(g.needs()).toBe(before);
    g.now.batches = [{ entities: [{ components: { waterBody: {} } }] }];
    g.now.revision += 1;
    expect(g.list()).toEqual(['smooth', 'water']);
    g.now.batches = [];
    g.now.revision += 1;
    g.looks.set('cave', { post: { ssao: { enabled: true } } });
    expect(g.list()).toEqual(['look', 'smooth', 'ssao', 'water']);
    g.now.overrides = { boss: { post: { bloom: { enabled: true } } } };
    expect(g.list()).toEqual(['bloom', 'look', 'smooth', 'ssao', 'water']);
    g.now.spawned = [{ components: { fogVolume: {} } }];
    g.now.revision += 1;
    expect(g.list()).toContain('fog');
  });

  it('has no use for smoothing the pixels a player left sharp', () => {
    const g = game({ sharp: true });
    g.now.sharp = true;
    expect(g.list()).toEqual(['sharp']);
    g.now.sharp = false;
    expect(g.list()).toEqual(['sharp', 'smooth']);
  });
});
