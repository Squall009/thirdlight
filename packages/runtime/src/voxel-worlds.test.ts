import { describe, expect, it, vi } from 'vitest';
import type { EntityV3, GraphicsChoices } from '@thirdlight/project-model';
import { PROP_SAMPLES_PER_AXIS, VOXEL_SIZE_M, type PropShape } from '@thirdlight/voxel';
import { createSimulationRegistry, instantiateRuntime, neutralFrame } from './index';
import { modelBoundsBox, type TurnedBox } from './prop-light-shape';
import { voxelPortalInfo, voxelRegionInfo, type VoxelChange } from './voxel-api';
import { VoxelChanges } from './voxel-grid-access';
import { VoxelWorldHost } from './voxel-world-host';
import { RuntimeVoxels } from './voxel-worlds';
import type { ViewLook } from './views';
import type { WorldTransform } from './world-transform';

describe('lit props stamped as they move', () => {
  it('a prop is stamped again once it has moved by a sample of the stamp, not every step it moves a little', () => {
    const pose: { position: [number, number, number]; rotation: [number, number, number, number] } = { position: [0, 1, 0], rotation: [0, 0, 0, 1] };
    let shapes = 0;
    const box: PropShape = { inside: () => true, min: [-1, -0.5, -0.5], max: [1, 0.5, 0.5], position: [0, 0, 0], yaw: [1, 0], scale: 1 };
    const rv = new RuntimeVoxels(null, undefined, {
      cameras: () => [],
      positionOf: () => [0, 0, 0],
      characters: () => [],
      worldTransform: (): WorldTransform => ({ position: [...pose.position], rotation: [...pose.rotation], scale: [1, 1, 1] }),
      propShape: () => (shapes++, box),
      warn: () => undefined,
    });
    rv.add([
      { id: 'world', components: { voxelWorld: { world: 'w' } } },
      { id: 'cart', components: { model: { asset: { assetId: 'm' }, affectsLighting: true } } },
    ] as unknown as EntityV3[]);
    const sample = VOXEL_SIZE_M / PROP_SAMPLES_PER_AXIS;
    rv.beginStep();
    expect(shapes).toBe(1);
    // A cart at 1 m/s and 120 steps a second: 8 mm a step.
    for (let i = 0; i < 120; i++) {
      pose.position[0] += 1 / 120;
      rv.beginStep();
    }
    expect(shapes - 1).toBeGreaterThanOrEqual(Math.floor(1 / sample) - 1);
    expect(shapes - 1).toBeLessThanOrEqual(Math.ceil(1 / sample) + 1);
    // A turn moves its ends (1.1 m out): 0.05 rad moves them 5.6 cm (below a sample), 0.15 rad 17 cm (past it).
    // A move of a whole sample stamps it where it is now; the turns below are measured from there.
    pose.position[0] += 2 * sample;
    rv.beginStep();
    const turned = shapes;
    const yaw = (a: number): [number, number, number, number] => [0, Math.sin(a / 2), 0, Math.cos(a / 2)];
    pose.rotation = yaw(0.05);
    rv.beginStep();
    expect(shapes).toBe(turned);
    pose.rotation = yaw(0.15);
    rv.beginStep();
    expect(shapes).toBe(turned + 1);
    // Standing still: never again.
    for (let i = 0; i < 30; i++) rv.beginStep();
    expect(shapes).toBe(turned + 1);
    rv.dispose();
  });
});

describe('the distances a world is drawn at', () => {
  it('follow the quality level the page draws at with what the player chose over it; the collision distances stay the level\'s', () => {
    const rv = new RuntimeVoxels(null, undefined, { cameras: () => [], positionOf: () => [0, 0, 0], characters: () => [], warn: () => undefined } as never);
    rv.add([{ id: 'world', components: { voxelWorld: { world: 'w' } } }] as unknown as EntityV3[]);
    const at = (id: string, choices?: GraphicsChoices): { load: number; stands: number } => {
      rv.setQuality(id, null, choices);
      const r = rv.api.world('w')!.rings();
      return { load: r.ring.loadRadius, stands: r.collision.radius };
    };
    const high = at('high');
    const half = at('high', { drawDistance: 0.5 });
    expect(half.load).toBeLessThan(high.load);
    expect(half.stands).toBe(high.stands);
    // Cleared again: the level's own.
    expect(at('high', {})).toEqual(high);
    rv.dispose();
  });
});

describe('a region as scripts read it', () => {
  const base = { id: 7, portal: false, cells: 480, sky: false, complete: true, enclosed: true, portals: 2, min: [28, 5, 26] as const, max: [35, 10, 35] as const, faces: 376 };

  it('a 4 × 3 × 5 m room: kind room, its box in metres, 60 m³, 94 m², a mean free path of 4V/S = 2.55 m', () => {
    const r = voxelRegionInfo(base, false);
    expect(r.kind).toBe('room');
    expect(r.bounds).toEqual({ min: [14, 2.5, 13], max: [18, 5.5, 18] });
    expect(r.volume).toBeCloseTo(60, 9);
    expect(r.surface).toBeCloseTo(94, 9);
    expect(r.meanFreePath).toBeCloseTo(240 / 94, 9);
    expect([r.enclosed, r.sky, r.seesSky, r.portals]).toEqual([true, false, false, 2]);
  });

  it('the outdoors, a portal and a region still loading are told apart', () => {
    expect(voxelRegionInfo({ ...base, enclosed: false, sky: true }, true).kind).toBe('outdoors');
    expect(voxelRegionInfo({ ...base, enclosed: false, complete: false }, false).kind).toBe('unknown');
    expect(voxelRegionInfo({ ...base, portal: true, enclosed: false }, false).kind).toBe('portal');
    expect(voxelRegionInfo({ ...base, faces: 0 }, false).meanFreePath).toBe(0);
    expect(voxelPortalInfo({ id: 3, min: [24, 5, 20], max: [25, 8, 20], cells: 8, regions: [1, 7] })).toEqual({ id: 3, bounds: { min: [12, 2.5, 10], max: [13, 4.5, 10.5] }, volume: 1, regions: [1, 7] });
  });
});

describe('where the worlds are seen from', () => {
  it('streams every world round each player\'s view, and round its own object while nobody looks', () => {
    const spy = vi.spyOn(VoxelWorldHost.prototype, 'step');
    try {
      let cameras: readonly ViewLook[] = [];
      const rv = new RuntimeVoxels(null, undefined, {
        cameras: () => cameras,
        positionOf: (id) => (id === 'wb' ? [40, 2, 0] : [0, 0, 0]),
        characters: () => [],
        worldTransform: (): WorldTransform => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }),
        propShape: () => null,
        warn: () => undefined,
      });
      rv.add([{ id: 'wa', components: { voxelWorld: { world: 'a' } } }, { id: 'wb', components: { voxelWorld: { world: 'b' } } }] as unknown as EntityV3[]);
      /** Where each world was seen from in one step, and by which views. */
      const seen = (...views: readonly ViewLook[]): Record<string, unknown> => {
        cameras = views;
        spy.mockClear();
        rv.beginStep();
        return Object.fromEntries(spy.mock.calls.map((c, i) => [(spy.mock.contexts[i] as VoxelWorldHost).name, [c[0].stream, c[0].views]]));
      };
      expect(seen()).toEqual({ a: [[[0, 0, 0]], undefined], b: [[[40, 2, 0]], undefined] });
      const [first, second] = [{ view: 'main', at: [1, 2, 3] }, { view: 'player-2', at: [900, 5, 700] }];
      const both = [[first.at, second.at], ['main', 'player-2']];
      expect(seen(first, second)).toEqual({ a: both, b: both });
      expect(seen(first)).toEqual({ a: [[first.at], ['main']], b: [[first.at], ['main']] });
      rv.dispose();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('the worlds of a paused game', () => {
  it('go on streaming while no step runs', () => {
    const spy = vi.spyOn(VoxelWorldHost.prototype, 'step');
    const transform = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
    const entities = [
      { id: 'cam-main', components: { transform, camera: { type: 'perspective', fovY: 45, near: 0.1, far: 100 } } },
      { id: 'world-o', components: { transform, voxelWorld: { world: 'w' } } },
    ];
    let now = 0;
    const made = instantiateRuntime({
      snapshot: { snapshotId: 'pr-0001@r1', projectId: 'pr-0001', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities } },
      registry: createSimulationRegistry(),
      modules: [],
      actions: { sample: (i: number) => neutralFrame(i) },
      settings: {},
      clock: () => now,
      driver: { kind: 'manual' },
      voxels: { open: () => new Promise(() => undefined) },
    } as never);
    if (!made.ok) throw new Error(JSON.stringify(made.error));
    const rt = made.runtime;
    /** Frames of a sixtieth, then how often the world streamed and how many steps ran since the start. */
    const after = (frames: number): { streamed: number; steps: number } => {
      for (let i = 0; i < frames; i += 1) expect(rt.tick((now += 1 / 60)).ok).toBe(true);
      return { streamed: spy.mock.calls.length, steps: (rt.getDiagnostics() as { diagnostics: { stepIndex: number } }).diagnostics.stepIndex };
    };
    try {
      expect(rt.start().ok).toBe(true);
      const ran = after(4);
      expect(ran.steps).toBeGreaterThan(0);
      rt.setPaused!(true);
      expect(after(3)).toEqual({ streamed: ran.streamed + 3, steps: ran.steps });
    } finally {
      rt.dispose();
      spy.mockRestore();
    }
  });
});

describe('the water the worlds\' settles refill from', () => {
  it('gives a river only to the world its scene names, a scene without one to every world', () => {
    // The hosts' own setWater runs; the spy only hears what each world was given last.
    const spy = vi.spyOn(VoxelWorldHost.prototype, 'setWater');
    const given = new Map<string, number>();
    const heard = (): Record<string, number> => {
      spy.mock.calls.forEach((c, i) => given.set((spy.mock.contexts[i] as VoxelWorldHost).name, c[1].length));
      return Object.fromEntries(given);
    };
    try {
      const rv = new RuntimeVoxels(null, undefined, { cameras: () => [], positionOf: () => [0, 0, 0], characters: () => [], worldTransform: (): WorldTransform => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }), propShape: () => null, warn: () => undefined });
      const river = (id: string): EntityV3 => ({ id, components: { transform: { position: [0, 0, 0] }, spline: { points: [{ at: [0, 2, 0] }, { at: [20, 2, 0] }], width: 4, voxels: { kind: 'river', material: 5 } } } }) as unknown as EntityV3;
      // Two scenes, each with its world and a river; a third scene's river comes with no world.
      rv.add([{ id: 'wa', components: { voxelWorld: { world: 'a' } } } as unknown as EntityV3, river('ra')]);
      rv.add([{ id: 'wb', components: { voxelWorld: { world: 'b' } } } as unknown as EntityV3, river('rb1'), river('rb2')]);
      rv.beginStep();
      expect(heard()).toEqual({ a: 1, b: 2 });
      rv.add([river('loose')]);
      rv.beginStep();
      expect(heard()).toEqual({ a: 2, b: 3 });
      rv.remove(new Set(['rb1', 'loose']));
      rv.beginStep();
      expect(heard()).toEqual({ a: 1, b: 1 });
      rv.dispose();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('stamped objects whose cells do not collide', () => {
  it('give every world their model\'s box where they stand once, and take it back when they leave; others give none', () => {
    const spy = vi.spyOn(VoxelWorldHost.prototype, 'stampProps');
    try {
      const at: WorldTransform = { position: [4, 1, -2], rotation: [0, Math.sin(0.25), 0, Math.cos(0.25)], scale: [2, 1, 1] };
      const rv = new RuntimeVoxels({ stampedModels: ['deck'], open: () => new Promise(() => undefined) } as unknown as ConstructorParameters<typeof RuntimeVoxels>[0], undefined, {
        cameras: () => [],
        positionOf: () => [0, 0, 0],
        characters: () => [],
        worldTransform: () => at,
        propShape: () => null,
        stampBox: (components, world) => modelBoundsBox(components, world, { deck: { min: [0, 0, -1], max: [2, 0.2, 1] } }),
        warn: () => undefined,
      });
      const deck = (id: string, model: Record<string, unknown>, isStatic = true): EntityV3 => ({ id, static: isStatic, components: { transform: {}, model: { asset: { assetId: 'deck' }, ...model } } }) as unknown as EntityV3;
      rv.add([{ id: 'world', components: { voxelWorld: { world: 'w' } } } as unknown as EntityV3, deck('passing', { stampNoCollide: true }), deck('plain', {}), deck('moving', { stampNoCollide: true }, false)]);
      const passes = (): (readonly (readonly [string, TurnedBox | null])[])[] => spy.mock.calls.map((c) => c[3] ?? []).filter((l) => l.length > 0);
      rv.beginStep();
      expect(passes().length).toBe(1);
      const [[id, box]] = passes()[0]! as unknown as [[string, TurnedBox]];
      expect(id).toBe('passing');
      // The bounds' middle (1, 0.1, 0) scaled by 2 along x and turned 0.5 rad about y, from the object's place.
      expect(box.centre[0]).toBeCloseTo(4 + 2 * Math.cos(0.5), 5);
      expect(box.centre[1]).toBeCloseTo(1.1, 5);
      expect(box.centre[2]).toBeCloseTo(-2 - 2 * Math.sin(0.5), 5);
      expect(box.half).toEqual([2, expect.closeTo(0.1, 5), 1]);
      // Nothing new: nothing given again.
      rv.beginStep();
      expect(passes().length).toBe(1);
      rv.remove(new Set(['passing']));
      expect(passes().at(-1)).toEqual([['passing', null]]);
      rv.dispose();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('pieces arriving and leaving, as scripts hear them', () => {
  it('a piece is told once each way, one entry a kind per report; content swapping in again while it stays is not news', () => {
    const out: VoxelChange[] = [];
    const c = new VoxelChanges('w', (x) => out.push(x));
    const box = (cx: number, cy: number, cz: number) => ({ min: [cx * 16, cy * 16, cz * 16] as const, max: [cx * 16 + 16, cy * 16 + 16, cz * 16 + 16] as const });
    c.residency(0, true, 0, 0, 0, box);
    c.residency(0, true, 1, 0, 0, box);
    c.residency(0, true, 0, 0, 0, box); // a restore's swap: still resident
    c.residency(3, true, 0, 0, 0, box); // a structure grid's piece of the same coordinates
    c.residency(0, false, 5, 0, 0, box); // never told loaded: not news
    c.reportResidency();
    expect(out.map((x) => [x.kind, x.edit, x.chunks.length, x.shaderOnly])).toEqual([['loaded', 0, 3, false]]);
    c.residency(0, false, 1, 0, 0, box);
    c.residency(0, false, 1, 0, 0, box);
    c.residency(0, true, 2, 0, 0, box);
    c.reportResidency();
    c.reportResidency();
    expect(out.slice(1).map((x) => [x.kind, x.chunks.map((b) => b.min[0])])).toEqual([['loaded', [32]], ['unloaded', [16]]]);
    // A new run keeps what is resident known; the world gone forgets it.
    c.clear();
    c.residency(0, true, 0, 0, 0, box);
    c.reportResidency();
    expect(out).toHaveLength(3);
    c.clear(true);
    c.residency(0, true, 0, 0, 0, box);
    c.reportResidency();
    expect(out).toHaveLength(4);
  });
});

describe('a change of the game, as scripts hear it', () => {
  it('leaves the shapes standing only where every swap it waited for did, in each grid it reached', () => {
    const out: VoxelChange[] = [];
    const c = new VoxelChanges('w', (x) => out.push(x));
    const made = (edit: number, groups: readonly (readonly [number, number])[]): void => {
      const p = c.begin(edit, true);
      for (const [grid, group] of groups) c.joined(p, grid, group);
      c.end(p);
    };
    const swap = (grid: number, group: number, shaderOnly: boolean): void =>
      c.swap(grid, { groups: [group], sections: 1, jobs: 1, workerUs: { sum: 0, max: 0 }, mainMs: 0, meshUs: [], deriveUs: [], ms: 0, nodes: [], chunks: [[0, 0, 0]], shaderOnly }, () => ({ min: [0, 0, 0], max: [16, 16, 16] }));
    made(1, [[0, 5]]);
    swap(0, 5, true);
    made(2, [[0, 6], [3, 1]]);
    swap(0, 6, true);
    expect(out.map((x) => x.edit)).toEqual([1]);
    swap(3, 1, false);
    expect(out.map((x) => [x.edit, x.shaderOnly, x.chunks.length])).toEqual([[1, true, 1], [2, false, 2]]);
  });
});
