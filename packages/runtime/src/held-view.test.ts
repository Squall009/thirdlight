/**
 * Objects held in the view: placed by the view's pose in every step (so
 * scripts and what hangs on them find them there), in the picture only while
 * the view is at their camera, moved by scripts; what rides on their sockets
 * is held by the same rule.
 */
import { composeMat4 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { createSimulationRegistry, instantiateRuntime, registerSimulationModule, type CameraViewInfo, type Runtime, type StepContext } from './index';
import { HeldInView } from './held-view';
import { probeSpec } from './m2-helpers';
import { SocketSystem } from './sockets';

const DT = 1 / 120;
const T = (position: number[], rotation: number[] = [0, 0, 0, 1], scale: number[] = [1, 1, 1]) => ({ position, rotation, scale });
const box = { size: [0.1, 0.1, 0.4], material: { color: '#808080' } };
/** A quarter turn to the left: what looked along −Z looks along −X. */
const LEFT: [number, number, number, number] = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
const near = (a: ArrayLike<number>, b: ArrayLike<number>): void => {
  expect(a.length).toBe(b.length);
  for (let i = 0; i < a.length; i += 1) expect(a[i], `[${i}]`).toBeCloseTo(b[i]!, 9);
};

type Step = (ctx: StepContext & { entity?: unknown }) => void;

function runtimeOf(entities: unknown[], script?: Step, rigs?: unknown): Runtime {
  const registry = createSimulationRegistry();
  const probe = script === undefined ? null : probeSpec({ id: 'thirdlight.test:held', phases: ['intent'], step: (_p, ctx) => script(ctx) });
  if (probe !== null) registerSimulationModule(registry, probe.id, probe);
  const res = instantiateRuntime({
    snapshot: { snapshotId: 'held@r1', projectId: 'held', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities }, ...(rigs !== undefined ? { rigs } : {}) },
    registry,
    modules: probe === null ? [] : [probe.id],
    driver: { kind: 'manual' },
    clock: () => 0,
    settings: {},
  } as never);
  if (!res.ok) throw new Error(JSON.stringify(res.error));
  res.runtime.start();
  wall.set(res.runtime, 0);
  return res.runtime;
}

/** Each runtime's clock: a frame a step. */
const wall = new WeakMap<Runtime, number>();
function steps(rt: Runtime, n: number): void {
  for (let i = 0; i < n; i += 1) {
    const t = wall.get(rt)! + DT;
    wall.set(rt, t);
    const r = rt.tick(t);
    if (!r.ok) throw new Error(JSON.stringify(r.error));
  }
}

const worldOf = (rt: Runtime, id: string): { position: readonly number[]; rotation: readonly number[] } => {
  const p = [0, 0, 0];
  const r = [0, 0, 0, 1];
  expect((rt as unknown as { sim: { worldTransformOf(id: string, p: number[], r: number[]): boolean } }).sim.worldTransformOf(id, p, r)).toBe(true);
  return { position: p, rotation: r };
};

describe('objects held in the view', () => {
  const camera = { id: 'cam-0001', components: { transform: T([5, 2, 1], LEFT), virtualCamera: { rig: 'fixed' } } };
  const other = { id: 'cam-0002', components: { transform: T([0, 9, 0]), virtualCamera: { rig: 'fixed', enabled: false, priority: 5, blend: 'linear', blendTime: 0.1 } } };

  it('stand where the camera looks: right, up and ahead of it, facing ahead, whatever they hang under', () => {
    const rt = runtimeOf([
      camera,
      { id: 'cart-0001', components: { transform: T([3, 0, 0], LEFT, [2, 2, 2]) } },
      { id: 'tool-0001', parentId: 'cart-0001', components: { transform: T([9, 9, 9]), box, viewAttach: { position: [0.2, -0.1, 0.5] } } },
      { id: 'tip-0001', parentId: 'tool-0001', components: { transform: T([0, 0, 0.3]), box } },
    ]);
    // Not in the picture before the first step.
    expect([...rt.hiddenEntities!()]).toEqual(['tool-0001']);
    expect(rt.cameraView!()?.held).toBeUndefined();
    steps(rt, 2);
    expect(rt.hiddenEntities!().size).toBe(0);
    // Looking along −X, right is −Z: half a metre ahead, 0.2 to the right, 0.1 down.
    near(worldOf(rt, 'tool-0001').position, [4.5, 1.9, 0.8]);
    // Its +Z looks along −X too: what is 0.3 in front of it is 0.3 farther from the camera.
    near(worldOf(rt, 'tip-0001').position, [4.2, 1.9, 0.8]);
    const held = rt.cameraView!()!.held!;
    expect(held).toHaveLength(1);
    // In the camera's own axes, for the renderer.
    near(held[0]!.now, [0.2, -0.1, -0.5, 0, 1, 0, 0, 1, 1, 1]);
    expect(held[0]!.was).toBe(held[0]!.now);
    expect(held[0]!).not.toHaveProperty('fovY');
    // Nothing changes: the same list again, so the renderer has nothing to do.
    steps(rt, 1);
    expect(rt.cameraView!()!.held).toBe(held);
    rt.dispose();
  });

  it('show only while the view is at their camera: gone when another is live, there again when it comes back', () => {
    let live: 'cam-0001' | 'cam-0002' = 'cam-0001';
    const rt = runtimeOf(
      [camera, other, { id: 'tool-0001', components: { transform: T([0, 0, 0]), box, viewAttach: { camera: 'cam-0001', position: [0, 0, 1], fovY: 50 } } }, { id: 'sign-0001', components: { transform: T([0, 0, 0]), box, viewAttach: {} } }],
      (ctx) => {
        const c = (ctx as unknown as { camera: { activate(id: string): boolean; deactivate(id: string): boolean; live(): string | null } }).camera;
        if (live === 'cam-0002' && c.live() === 'cam-0001') c.activate('cam-0002');
        if (live === 'cam-0001' && c.live() === 'cam-0002') c.deactivate('cam-0002');
      },
    );
    const ids = (v: CameraViewInfo | null | undefined): string[] => (v?.held ?? []).map((h) => h.id);
    steps(rt, 2);
    expect(rt.cameraView!()!.at).toBe('cam-0001');
    expect(ids(rt.cameraView!())).toEqual(['tool-0001', 'sign-0001']);
    expect(rt.cameraView!()!.held![0]!.fovY).toBe(50);
    // On its way (0.1 s) the view leaves the camera at once; what is held in whichever is live stays.
    live = 'cam-0002';
    steps(rt, 6);
    expect(rt.cameraView!()!.blend).not.toBeNull();
    expect(rt.cameraView!()!.at).toBeUndefined();
    expect(ids(rt.cameraView!())).toEqual(['sign-0001']);
    expect([...rt.hiddenEntities!()]).toEqual(['tool-0001']);
    steps(rt, 20);
    expect(rt.cameraView!()!.at).toBe('cam-0002');
    expect(ids(rt.cameraView!())).toEqual(['sign-0001']);
    near(worldOf(rt, 'sign-0001').position, [0, 9, 0]);
    // And back (0.5 s): it is where it belongs from its first step on, not on its way there.
    live = 'cam-0001';
    steps(rt, 70);
    expect(ids(rt.cameraView!())).toEqual(['tool-0001', 'sign-0001']);
    near(worldOf(rt, 'tool-0001').position, [4, 2, 1]);
    rt.dispose();
  });

  it('hold what rides on their sockets by the same rule: a knife in held hands', () => {
    let live: 'cam-0001' | 'cam-0002' = 'cam-0001';
    const rt = runtimeOf(
      [
        camera,
        other,
        { id: 'knife-0001', components: { transform: T([0, 0, 0]), box, socketAttach: { target: 'hands-0001', node: 'grip' } } },
        { id: 'hands-0001', components: { transform: T([0, 0, 0]), model: { asset: { assetId: 'rig' } }, viewAttach: { camera: 'cam-0001', position: [0.1, -0.2, 0.3], fovY: 50 } } },
      ],
      (ctx) => {
        if (live === 'cam-0002') (ctx as unknown as { camera: { activate(id: string): boolean } }).camera.activate('cam-0002');
      },
      { rig: { nodes: [{ name: 'grip', parent: -1, t: [0.05, 0, 0.4], r: [0, 0, 0, 1], s: [1, 1, 1] }], clips: [] } },
    );
    steps(rt, 2);
    // 0.3 + 0.4 m ahead of a camera looking along −X; the model's +X is to its left as it faces ahead.
    near(worldOf(rt, 'knife-0001').position, [4.3, 1.8, 0.95]);
    const held = rt.cameraView!()!.held!;
    expect(held.map((h) => [h.id, h.fovY])).toEqual([
      ['hands-0001', 50],
      ['knife-0001', 50],
    ]);
    near(held[1]!.now, [0.05, -0.2, -0.7, 0, 1, 0, 0, 1, 1, 1]);
    // It rests in the hands: the same list, however the sum over the world rounds.
    steps(rt, 5);
    expect(rt.cameraView!()!.held).toBe(held);
    // Out of the picture with the hands.
    live = 'cam-0002';
    steps(rt, 2);
    expect(rt.cameraView!()!.held).toBeUndefined();
    expect([...rt.hiddenEntities!()].sort()).toEqual(['hands-0001', 'knife-0001']);
    rt.dispose();
  });
});

describe('a held object', () => {
  const view = { position: [0, 0, 0], rotation: [0, 0, 0, 1], at: 'cam' as string | null };
  const tool = { id: 'tool', components: { viewAttach: { camera: 'cam', position: [0.1, 0, 0.5] as [number, number, number] } } };

  it('goes where a script puts it, between two steps too, and back to its place in a new run', () => {
    const held = new HeldInView();
    held.add([tool]);
    const writes = new Map<string, { position?: [number, number, number]; fovY?: number }>();
    const host = { heldPlaces: () => writes };
    held.step(view, host);
    const first = held.list()![0]!;
    writes.set('tool', { position: [0, 0, 0.3], fovY: 40 });
    held.step(view, host);
    const moved = held.list()![0]!;
    // The renderer draws between where it was and where it is.
    expect(moved.was).toBe(first.now);
    near(moved.now.slice(0, 3), [0, 0, -0.3]);
    expect(moved.fovY).toBe(40);
    // It rests: the next step ends the movement, and then nothing changes any more.
    held.step(view, host);
    const rests = held.list()!;
    expect(rests[0]!.was).toBe(rests[0]!.now);
    held.step(view, host);
    expect(held.list()).toBe(rests);
    writes.clear();
    held.reset();
    expect(held.list()).toBeNull();
    held.step(view, host);
    near(held.list()![0]!.now.slice(0, 3), [0.1, 0, -0.5]);
  });

  it('hides with what else is hidden as one set, the same while nothing changes', () => {
    const held = new HeldInView();
    held.add([tool]);
    const off = new Set(['lamp']);
    const both = held.hiddenWith(off);
    expect([...both].sort()).toEqual(['lamp', 'tool']);
    expect(held.hiddenWith(off)).toBe(both);
    held.step(view, {});
    expect(held.hiddenWith(off)).toBe(off);
    held.step({ ...view, at: null }, {});
    expect([...held.hiddenWith(new Set())]).toEqual(['tool']);
    held.remove(new Set(['tool']));
    expect(held.active).toBe(false);
    expect(held.hiddenWith(off)).toBe(off);
  });

  it('has riders on its sockets, on those of what is below it, and on theirs', () => {
    const parents: Record<string, string | null> = { hands: null, arms: 'hands', knife: null, charm: null, hero: null, hat: null };
    const curr = new Map(Object.keys(parents).map((id) => [id, { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number], scale: [1, 1, 1] as [number, number, number] }]));
    const rig = { nodes: [{ name: 'grip', parent: -1, t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] }], clips: [] };
    const sockets = new SocketSystem({ rig } as never, { curr, parentOf: (id) => parents[id], componentsOf: (id) => (id in parents ? ['transform', 'model'] : undefined), poseOf: () => null, warn: () => undefined });
    const ride = (id: string, target?: string): never => ({ id, components: { model: { asset: { assetId: 'rig' } }, ...(target !== undefined ? { socketAttach: { target, node: 'grip' } } : {}) } }) as never;
    sockets.add([ride('charm', 'knife'), ride('hands'), ride('arms'), ride('knife', 'arms'), ride('hero'), ride('hat', 'hero')]);
    expect([...sockets.ridersOf('hands')].sort()).toEqual(['charm', 'knife']);
    expect(sockets.ridersOf('hero')).toEqual(['hat']);
    // Asked about one after the other, each keeps its own answer.
    expect(sockets.ridersOf('hands')).toBe(sockets.ridersOf('hands'));
  });

  it('carries a rider that moves on it, and lets go of one that was taken off', () => {
    const held = new HeldInView();
    held.add([tool]);
    let riding = ['knife'];
    const at: [number, number, number] = [0, 0, -0.8];
    const host = { ridersOf: () => riding, worldMatrix: (_id: string, out: Float64Array | number[]) => composeMat4(out as never, at, [0, 0, 0, 1], [1, 1, 1]) !== null };
    const step = (v = view): void => {
      held.step(v, host);
      held.carry(host);
    };
    step();
    const first = held.list()!;
    expect(first.map((h) => h.id)).toEqual(['tool', 'knife']);
    at[2] = -0.9;
    step();
    // The renderer draws between where it was and where it is, then it rests.
    expect(held.list()![1]!.was).toBe(first[1]!.now);
    near(held.list()![1]!.now.slice(0, 3), [0, 0, -0.9]);
    step();
    expect(held.list()![1]!.was).toBe(held.list()![1]!.now);
    // Out of the picture and back: it is where it belongs at once.
    step({ ...view, at: null });
    expect([...held.hiddenWith(new Set())].sort()).toEqual(['knife', 'tool']);
    step();
    expect(held.list()![1]!.was).toBe(held.list()![1]!.now);
    riding = [];
    step();
    expect(held.list()!.map((h) => h.id)).toEqual(['tool']);
  });
});
