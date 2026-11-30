/**
 * Archived in 48.3 (heightfield terrain removed): cases moved out of stored-scatter.test.ts, where they
 * tested heightfield terrain only. Kept as record; not run.
 */
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bakeScatterCell, type ScatterCell, type ScatterGround, type ScatterRule, type ScatterSurface } from '@thirdlight/project-model';
import { CUTAWAY_LAYER } from './cutaway-layer';
import type { MeshWorkerPort } from './worker-port';
import { GPU_COPIES_KEY, type GpuCopySet } from './copies-gpu';
import { runScatterWorker } from './scatter-worker';
import { StoredScatter } from './stored-scatter';
import { CullView, VIEW_CULL_KEY, type ViewCullable } from './view-cull';
import type { ModelInstance } from './visual';

describe('stored-scatter.test.ts: heightfield terrain (retired)', () => {
  it('reads a terrain\'s tile blobs and draws them once read', async () => {
    const blobs = new Map<string, Uint8Array>();
    const tiles = [0, 1].map((x) => {
      const cell = bakeScatterCell([RULE], FLAT, null, [x * 64, 0, x * 64 + 64, 64], null, [0, 0, 0]).cell;
      const digest = String(x).repeat(64);
      blobs.set(digest, scatterBlobOf(cell)!);
      return { x, z: 0, scatter: digest };
    });
    const { view } = host(async (d) => blobs.get(d)!.slice().buffer);
    const comp = { tileSamples: 33, spacing: 2, heightRange: [0, 10], tiles, scatter: [RULE] } as TerrainComponent;
    view.setTerrain('ground', comp, [0, 0, 0]);
    // Not read yet: nothing to build.
    expect(view.update()).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(view.update()).toBe(true);
    // Both tiles (64 m each) fall in one group: one set.
    expect(view.diagnostics()).toMatchObject({ sources: 1, cells: 2, groups: 1, sets: 1 });
    // A terrain without rules draws nothing.
    view.setTerrain('ground', { ...comp, scatter: [] }, [0, 0, 0]);
    expect(view.update()).toBe(true);
    expect(view.diagnostics().sets).toBe(0);
  });
});
