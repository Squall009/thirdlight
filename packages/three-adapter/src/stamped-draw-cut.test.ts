import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DEFAULT_QUALITY_LEVELS, resolveVoxelWorld } from '@thirdlight/project-model';

import type { SceneAdapterModelAsset, SceneAdapterModels } from './models';
import { RenderGraph } from './render-graph';
import { applyStampedCut, coverReach, meshRingsReach, StampedDrawCut, stampedDrawReach } from './stamped-draw-cut';
import { eyeAt, type EyeList } from './view-eyes';

/** A world whose level-0 ring is 40 m (its collision ring, 16 m and its hysteresis, inside it). */
const WORLD = { world: 'a', levels: { level0: 40 }, collision: { radius: 16 } };
const DIGEST = 'a'.repeat(64);
const row = (assetId: string, stamped: boolean): SceneAdapterModelAsset => ({ assetId, version: 1, sourceDigest: DIGEST, ...(stamped ? { stamped: true } : {}) });

/** Play's models block (every row given at creation) and the Scene view's (live rows asked of `rowOf`). */
const PLAY: SceneAdapterModels = { assets: [row('rock', true), row('lamp', false)], animation: [] } as unknown as SceneAdapterModels;
const SCENE_VIEW: SceneAdapterModels = { assets: [], animation: [], liveRows: true, rowOf: (id: string) => (id === 'rock' ? row('rock', true) : id === 'lamp' ? row('lamp', false) : undefined) } as unknown as SceneAdapterModels;

/** A scene with the world, a row of stamped rocks every 5 m along x from 5 m to 100 m, lamps beside them, and a rock child on the farthest. */
function scene(): { graph: RenderGraph; scene: THREE.Scene; cut: StampedDrawCut; drawn: (prefix: string) => number } {
  const s = new THREE.Scene();
  const graph = new RenderGraph(s, () => false);
  const cut = new StampedDrawCut();
  const meshOf = new Map<THREE.Object3D, string>();
  const add = (id: string, parent: string | null, at: [number, number, number], doc: { static?: boolean; components: Record<string, unknown> }, sceneId: string | null = 'main'): void => {
    graph.addEntity(id, parent);
    graph.world.setLocal(id, at, [0, 0, 0, 1], [1, 1, 1]);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    meshOf.set(mesh, id);
    graph.nodeFor(id)!.add(mesh);
    cut.realized({ id, ...doc }, sceneId);
  };
  graph.addEntity('world', null);
  cut.realized({ id: 'world', components: { voxelWorld: WORLD } }, 'main');
  for (let d = 5; d <= 100; d += 5) {
    add(`rock-${d}`, null, [d, 0, 3], { static: true, components: { model: { asset: { assetId: 'rock' } } } });
    // Not stamped: a model whose row names no stamp materials, one marked `stamp: false`, one that is not Static.
    add(`lamp-${d}`, null, [d, 0, -3], { static: true, components: { model: { asset: { assetId: 'lamp' } } } });
    add(`off-${d}`, null, [d, 0, 6], { static: true, components: { model: { asset: { assetId: 'rock' }, stamp: false } } });
    add(`loose-${d}`, null, [d, 0, 9], { components: { model: { asset: { assetId: 'rock' } } } });
  }
  // A spawned rock (no scene: the overlay never stamped it) and a child of the farthest rock (its own drawing stays).
  add('spawned', null, [90, 0, 0], { static: true, components: { model: { asset: { assetId: 'rock' } } } }, null);
  add('child', 'rock-100', [0, 2, 0], { components: { box: {} } });
  graph.update();
  const drawn = (prefix: string): number => s.children.filter((o) => meshOf.get(o)?.startsWith(prefix) === true).length;
  return { graph, scene: s, cut, drawn };
}

const eye = (x: number, z = 0): EyeList => eyeAt(x, 30, z);

describe('a stamped object\'s model drawn to its world\'s detail reach', () => {
  it('takes the reach from the world\'s level-0 ring at the quality level, never inside its collision ring', () => {
    expect(stampedDrawReach(WORLD as never, null)).toBe(40);
    // A collision ring wider than level 0 holds level 0 out to it and its hysteresis (16 cells).
    expect(stampedDrawReach({ world: 'a', levels: { level0: 20 }, collision: { radius: 24 } } as never, null)).toBe(32);
  });

  it('reads the cut, the plants\' reach and cover\'s reach from the world\'s one draw block: a scene\'s own level 0 moves them together', () => {
    const cut = new StampedDrawCut();
    for (const level of [...DEFAULT_QUALITY_LEVELS, null]) {
      for (const level0 of [undefined, 30, 80, 120]) {
        const c = { world: 'a', ...(level0 !== undefined ? { levels: { level0 } } : {}) };
        cut.realized({ id: 'w', components: { voxelWorld: c } }, 'main');
        const draw = resolveVoxelWorld(c, level).draw;
        // The cut and the large plants (which read the cut's reach of the world), cover's cap, and the mesh rings' end.
        expect([stampedDrawReach(c, level), cut.reachOf('a', level), cut.reachOf('a', level, coverReach), coverReach(c, level)]).toEqual([draw.detailM, draw.detailM, draw.detailM, draw.detailM]);
        expect([meshRingsReach(c, level), cut.reachOf('a', level, meshRingsReach)]).toEqual([draw.meshRingsEndM, draw.meshRingsEndM]);
      }
    }
  });

  for (const [name, models] of [['Play', PLAY], ['the Scene view', SCENE_VIEW]] as const) {
    it(`cuts the stamped models past the reach across the ground, and only them (${name}: drawn instances counted against distance)`, () => {
      const { graph, cut, drawn } = scene();
      expect(drawn('rock-')).toBe(20);
      for (const [x, z, inReach] of [[0, 0, 7], [20, 0, 11], [-30, 0, 1], [50, 30, 11]] as const) {
        applyStampedCut(cut, graph, models, null, eye(x, z));
        // The rocks within 40 m of the camera's place on the ground (30 m above it: height does not count).
        const want = Array.from({ length: 20 }, (_, k) => 5 * (k + 1)).filter((d) => Math.hypot(d - x, 3 - z) <= 40).length;
        expect(want, `camera at ${x}, ${z}`).toBe(inReach);
        expect(drawn('rock-'), `camera at ${x}, ${z}`).toBe(want);
        expect(cut.counts).toMatchObject({ drawn: want, cut: 20 - want });
        // The rest are drawn wherever the camera is.
        for (const p of ['lamp-', 'off-', 'loose-', 'spawned', 'child']) expect(drawn(p), `${p} at ${x}`).toBe(p === 'spawned' || p === 'child' ? 1 : 20);
      }
      // Back near: every rock is drawn again.
      applyStampedCut(cut, graph, models, null, eye(50));
      expect(drawn('rock-')).toBe(15);
      // Hidden (a GPU measurement's stamped ring): every stamped rock cut, the rest drawn, the counts still the reach's.
      cut.hide(true);
      applyStampedCut(cut, graph, models, null, eye(50));
      expect(drawn('rock-')).toBe(0);
      expect(drawn('lamp-')).toBe(20);
      expect(cut.counts).toMatchObject({ drawn: 15, cut: 5 });
      cut.hide(false);
      applyStampedCut(cut, graph, models, null, eye(50));
      expect(drawn('rock-')).toBe(15);
    });
  }

  it('goes by the nearest of several eyes', () => {
    const { graph, cut, drawn } = scene();
    // The rocks stand every 5 m along x, to 100 m, 3 m beside it; the reach is 40 m.
    const two: EyeList = { eyes: [0, 30, 0, 100, 30, 0], count: 2 };
    applyStampedCut(cut, graph, PLAY, null, two);
    const want = Array.from({ length: 20 }, (_, k) => 5 * (k + 1)).filter((d) => Math.min(Math.hypot(d, 3), Math.hypot(d - 100, 3)) <= 40).length;
    expect([drawn('rock-'), want]).toEqual([15, 15]);
    // The answer stands as long as neither walks on, and falls with the one that leaves.
    const holds = (at: EyeList): boolean => cut.holds(at, null, null, performance.now() / 1000);
    expect([holds(two), holds({ eyes: [0, 30, 0, 101, 30, 0], count: 2 })]).toEqual([true, false]);
    applyStampedCut(cut, graph, PLAY, null, eye(0));
    expect(drawn('rock-')).toBe(7);
  });

  it('cuts nothing in a scene that names no voxel world, or several', () => {
    for (const worlds of [[], [{ world: 'a' }, { world: 'b' }]]) {
      const s = new THREE.Scene();
      const graph = new RenderGraph(s, () => false);
      const cut = new StampedDrawCut();
      worlds.forEach((w, i) => cut.realized({ id: `w${i}`, components: { voxelWorld: w } }, 'main'));
      graph.addEntity('rock', null);
      graph.world.setLocal('rock', [500, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
      graph.nodeFor('rock')!.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
      cut.realized({ id: 'rock', static: true, components: { model: { asset: { assetId: 'rock' } } } }, 'main');
      graph.update();
      applyStampedCut(cut, graph, PLAY, null, eye(0));
      expect(s.children.length, `${worlds.length} worlds`).toBe(1);
    }
  });

  it('changes a set\'s draw revision only when what its end reads changed: its scene\'s worlds, its scene, or the level', () => {
    const cut = new StampedDrawCut();
    cut.realized({ id: 'w', components: { voxelWorld: WORLD } }, 'main');
    cut.realized({ id: 'w2', components: { voxelWorld: WORLD } }, 'other');
    expect(cut.setDrawRevision('set')).toBe(-1);
    cut.realized({ id: 'set', components: { instances: {} } }, 'main');
    const r0 = cut.setDrawRevision('set');
    // Asked again, and other objects coming and going (another scene's world, a model): the same.
    expect(cut.setDrawRevision('set')).toBe(r0);
    cut.realized({ id: 'w3', components: { voxelWorld: WORLD } }, 'other');
    cut.realized({ id: 'rock', static: true, components: { model: { asset: { assetId: 'rock' } } } }, 'main');
    cut.released('rock');
    expect(cut.setDrawRevision('set')).toBe(r0);
    // Its scene's world changed: another answer may follow.
    cut.realized({ id: 'w', components: { voxelWorld: { ...WORLD, world: 'b' } } }, 'main');
    const r1 = cut.setDrawRevision('set');
    expect(r1).not.toBe(r0);
    // The level: every scene's sets.
    cut.touchSetDraws();
    expect(cut.setDrawRevision('set')).not.toBe(r1);
    // Moved to the other scene: its revision.
    const r2 = cut.setDrawRevision('set');
    cut.realized({ id: 'set', components: { instances: {} } }, 'other');
    expect(cut.setDrawRevision('set')).not.toBe(r2);
  });
});

describe('an answer of the cut', () => {
  it('stands for a camera that hardly moves, for a short while, until something it reads changes', () => {
    const cut = new StampedDrawCut();
    cut.realized({ id: 'w', components: { voxelWorld: WORLD } }, 'main');
    const holds = (x: number, at: number, level: (typeof DEFAULT_QUALITY_LEVELS)[number] | null = null): boolean => cut.holds(eye(x), level, null, at);
    expect(holds(0, 10)).toBe(false);
    expect(holds(0.1, 10.05)).toBe(true);
    // Measured from where it was asked, not from the last frame.
    expect(holds(0.2, 10.1)).toBe(true);
    expect(holds(0.3, 10.12)).toBe(false);
    expect(holds(0.3, 10.13)).toBe(true);
    expect(holds(0.3, 10.5)).toBe(false);
    expect(holds(0.3, 10.51, DEFAULT_QUALITY_LEVELS[0]!)).toBe(false);
    expect(holds(0.3, 10.52, DEFAULT_QUALITY_LEVELS[0]!)).toBe(true);
    cut.realized({ id: 'rock', static: true, components: { model: { asset: { assetId: 'rock' } } } }, 'main');
    expect(holds(0.3, 10.53, DEFAULT_QUALITY_LEVELS[0]!)).toBe(false);
    cut.released('rock');
    expect(holds(0.3, 10.54, DEFAULT_QUALITY_LEVELS[0]!)).toBe(false);
  });
});
