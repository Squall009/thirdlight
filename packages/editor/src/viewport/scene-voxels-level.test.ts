/**
 * The Scene view streams a world at the quality level it draws at: the `open` it posts its worker carries the level's
 * rings (the level-0 chunks it loads at low are the ones Play loads there, fewer than the scene's own distances give),
 * and a level change opens the world again with the new level's. The real `SceneVoxels`, its worker a recorder of the
 * messages posted (no thread: what the page tells the worker is what is proven), counted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { engineQualityLevel, resolveVoxelWorld } from '@thirdlight/project-model/voxel-world';
import type { QualityLevelConfig } from '@thirdlight/project-model';
import { chunkGrid, worldLevelRings, worldRelief, type WorldLevelsMetres } from '@thirdlight/voxel';

import type { ProjectedEntity } from '../session/projection';
import type { SceneVoxelsIn } from '../voxel-world/scene-voxels-wire';
import { SceneVoxels } from './scene-voxels';

const grid = chunkGrid(32);

/** Level-0 chunk columns round the focus (one layer): those whose nearest point is inside the level-0 ring. */
function level0Columns(levels: WorldLevelsMetres, radius: number): number {
  const r0 = worldLevelRings(levels, radius).radii[0]!;
  const reach = Math.ceil(r0 / grid.edge) + 1;
  let n = 0;
  for (let cx = -reach; cx < reach; cx++) {
    for (let cz = -reach; cz < reach; cz++) {
      const dx = Math.max(0, cx * grid.edge, -(cx + 1) * grid.edge);
      const dz = Math.max(0, cz * grid.edge, -(cz + 1) * grid.edge);
      if (dx * dx + dz * dz <= r0 * r0) n++;
    }
  }
  return n;
}

/** Every message the page posts its view worker. */
const posted: SceneVoxelsIn[] = [];
class RecordingWorker {
  onmessage: ((e: MessageEvent) => void) | null = null;
  postMessage(m: SceneVoxelsIn): void {
    posted.push(m);
  }
  terminate(): void {}
}

beforeEach(() => {
  posted.length = 0;
  vi.stubGlobal('Worker', RecordingWorker);
  vi.stubGlobal('document', { baseURI: 'http://view.test/' });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const WORLD = { world: 'w' };
const entity = { id: 'world', name: 'World', parentId: null, kind: 'entity', active: true, visible: true, locked: false, static: true, position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], components: { voxelWorld: WORLD } } as unknown as ProjectedEntity;

/**
 * A view whose adapter draws at `level.now` (no renderer yet: nothing is uploaded, only the worker is told). The level
 * stays unless `level.settled` says that the device may still pick another; `level.frames` counts the frames asked for.
 */
function view(level: { now: QualityLevelConfig | null; settled?: boolean; frames?: number }): SceneVoxels {
  const adapter = { qualityLevelSettings: () => level.now, qualityLevelSettled: () => level.settled ?? true, rendererStarting: () => true };
  const requestRender = (): void => void (level.frames = (level.frames ?? 0) + 1);
  return new SceneVoxels({ adapter: () => adapter as never, requestRender, source: { url: (w) => `http://view.test/worlds/${w}`, headers: {} } });
}

const opens = () => posted.filter((m): m is Extract<SceneVoxelsIn, { t: 'open' }> => m.t === 'open');
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("the Scene view's streaming level", () => {
  it("opens a world at the adapter's level, and again at the new level's rings when the level changes", async () => {
    const low = engineQualityLevel('low');
    const high = engineQualityLevel('high');
    const level = { now: low as QualityLevelConfig | null };
    const v = view(level);
    v.sync([entity]);
    await settle();
    expect(opens()).toHaveLength(1);
    const atLow = resolveVoxelWorld(WORLD, low);
    expect(opens()[0]!.ring).toEqual(atLow.ring);
    expect({ ...opens()[0]!.levels, relief: 0 }).toEqual({ ...atLow.levels, relief: 0 });
    // At low it loads the level-0 chunks Play loads there, fewer than the scene's own distances give.
    const own = resolveVoxelWorld(WORLD, null);
    expect(level0Columns(opens()[0]!.levels, opens()[0]!.collision.radius)).toBe(level0Columns(atLow.levels, atLow.collision.radius));
    expect(level0Columns(opens()[0]!.levels, opens()[0]!.collision.radius)).toBeLessThan(level0Columns(own.levels, own.collision.radius));

    // A frame at the same level opens nothing again.
    v.focus(new THREE.Vector3(1, 0, 1));
    await settle();
    expect(opens()).toHaveLength(1);

    // The level changes: the world closes and opens again once, with the new level's rings.
    level.now = high;
    v.focus(new THREE.Vector3(1, 0, 1));
    await settle();
    expect(posted.filter((m) => m.t === 'close')).toHaveLength(1);
    expect(opens()).toHaveLength(2);
    const atHigh = resolveVoxelWorld(WORLD, high);
    expect(atHigh.levels.level0).not.toBe(atLow.levels.level0);
    expect(opens()[1]!.ring).toEqual(atHigh.ring);
    expect({ ...opens()[1]!.levels, relief: 0 }).toEqual({ ...atHigh.levels, relief: 0 });
    v.dispose();
  });

  it('carves an open world as its level and its object say from the moment one is edited, and opens it again for its rings', async () => {
    const high = engineQualityLevel('high');
    const level = { now: high as QualityLevelConfig | null };
    const v = view(level);
    const at = new THREE.Vector3(1, 0, 1);
    v.sync([entity]);
    await settle();
    v.focus(at);
    const told = () => posted.filter((m): m is Extract<SceneVoxelsIn, { t: 'relief' }> => m.t === 'relief').map((m) => m.relief);
    // As it was opened: flat, as the engine's level says.
    expect(told()).toEqual([]);

    // Project Settings give the level it draws at a relief of its own: the same level, edited.
    level.now = { ...high, voxelRelief: 4 };
    v.focus(at);
    v.focus(at);
    const reach = worldRelief(resolveVoxelWorld(WORLD, level.now)).radius;
    expect(reach).toBeGreaterThan(0);
    expect(told()).toEqual([{ n: 4, radius: reach }]);

    // The world's object asks for less of it; an edit of anything else says nothing new.
    const nearer = { ...entity, components: { voxelWorld: { ...WORLD, levels: { relief: 8 } } } } as unknown as ProjectedEntity;
    v.sync([nearer]);
    v.sync([{ ...nearer, name: 'Hills' }]);
    expect(told()).toHaveLength(2);
    expect(told()[1]).toEqual(worldRelief(resolveVoxelWorld({ ...WORLD, levels: { relief: 8 } }, level.now)));
    await settle();
    expect(opens()).toHaveLength(1);
    expect(posted.filter((m) => m.t === 'close')).toEqual([]);

    // Its distances are what it is streamed by.
    level.now = { ...high, voxelRelief: 4, voxelRings: 0.5 };
    v.focus(at);
    await settle();
    expect(opens()).toHaveLength(2);
    expect(opens()[1]!.ring).toEqual(resolveVoxelWorld({ ...WORLD, levels: { relief: 8 } }, level.now).ring);
    v.dispose();
  });

  it('streams a world once at an opening: not before the device has picked the level', async () => {
    // Until the renderer is up the view counts as drawing at the highest level.
    const level = { now: engineQualityLevel('high') as QualityLevelConfig | null, settled: false, frames: 0 };
    const v = view(level);
    const at = new THREE.Vector3(1, 0, 1);
    v.sync([entity]);
    await settle();
    // Nothing is streamed yet, and every frame asks for the next until the level is settled.
    for (let frame = 0; frame < 3; frame++) {
      const asked = level.frames;
      v.focus(at);
      expect(level.frames).toBeGreaterThan(asked);
    }
    await settle();
    expect(posted).toEqual([]);

    level.now = engineQualityLevel('low');
    level.settled = true;
    v.focus(at);
    await settle();
    v.focus(at);
    await settle();
    expect(posted.filter((m) => m.t === 'close')).toEqual([]);
    expect(opens()).toHaveLength(1);
    expect(opens()[0]!.ring).toEqual(resolveVoxelWorld(WORLD, level.now).ring);
    v.dispose();
  });
});
