/**
 * Archived in 48.2 (block layers removed): cases moved out of world-stream.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createResourceManager } from '@thirdlight/runtime';
import { bakeScatterCell, scatterBlobOf, type ScatterGround, type ScatterRule, type ScatterSurface, type TerrainComponent } from '@thirdlight/project-model';
import { StoredScatter, SCATTER_GROUP_METRES } from './stored-scatter';
import { CullView } from './view-cull';
import type { ModelInstance } from './visual';
import { PageWorldStream, STREAM_ARRIVAL_MS, WORLD_STREAM_HOLDER } from './world-stream';

describe('world-stream.test.ts: block layers (retired)', () => {
  it('meshes only the chunks in the render ring round the eye, drops those it left at the settle, and meshes them again on return', async () => {
    // 8 × 1 chunks of 1 m cells along x (128 m), render ring 20 m (hysteresis 2 m).
    const comp = { cellSize: [1, 1, 1] as [number, number, number], bounds: { min: [0, 0, 0] as [number, number, number], max: [128, 2, 16] as [number, number, number] }, streaming: { render: 20, hysteresis: 2 } };
    const g = new BlockGrid(comp);
    applyBlockEdits(g, [{ kind: 'fill', box: [0, 0, 0, 128, 1, 16], cell: { block: 'soil' } }], { types: new Map(TYPES.map((t) => [t.blockId, t])), stamps: new Map() });
    const resources = createResourceManager();
    const stream = new PageWorldStream({ budgetBytes: 64 * MB, resources });
    const view = new BlockLayerView({ stream });
    view.setTypes(TYPES);
    view.setLayer('g', comp, [0, 0, 0], { entityId: 'g', chunks: g.chunkKeys().map((k) => g.encodeChunk(k)!) } as never);
    // A frame, then the page's task ends (the holds' loads settle) and the host settles the manager.
    const frame = async (x: number): Promise<void> => {
      stream.beginFrame([x, 5, 8]);
      view.update([x, 5, 8]);
      await Promise.resolve();
      resources.settle();
    };
    await frame(8);
    // Within 20 m of x = 8: chunks 0 (0–16 m) and 1 (16–32 m, 8 m away); chunk 2 starts 24 m away.
    expect(view.diagnostics().chunks).toBe(2);
    const near = view.layerMeshes('g').map((m) => (m.geometry.getAttribute('position') as THREE.BufferAttribute).count).sort();
    await frame(100);
    // Round x = 100: chunks 4 (64–80, 20 m), 5, 6, 7; 0 and 1 dropped.
    expect(view.diagnostics().chunks).toBe(4);
    expect(stream.diagnostics().kinds['block-chunk']).toMatchObject({ resident: 4, inRing: 4 });
    await frame(8);
    expect(view.diagnostics().chunks).toBe(2);
    // The same meshes back.
    expect(view.layerMeshes('g').map((m) => (m.geometry.getAttribute('position') as THREE.BufferAttribute).count).sort()).toEqual(near);
    expect(resources.observe().frees['block-chunk']).toBe(6);
  });
});
