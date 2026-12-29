/**
 * Effect passes built off the frame, on three's own renderer with only the GPU device absent: the device here refuses
 * what a browser's does (a pass set to a pipeline that is not there), and gives a pipeline asked for in the background
 * when the test says so.
 */
import * as THREE from 'three/webgpu';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildPacerOf } from './build-pacer';
import { createEffectsPlayer, type EffectDefLike, type EffectsPlayer } from './effects-player';
import { EFFECT_PLAY_BUILDS_PER_FRAME } from './effects-start-budget';

class Pipeline {
  constructor(readonly label: string) {}
}

/** A device that makes nothing: `asked` are the pipelines being built in the background, `atOnce` those a frame waited for. */
function device(): { gpu: object; asked: { label: string; give(): void; refuse(): void }[]; atOnce: string[]; ran: string[] } {
  const asked: { label: string; give(): void; refuse(): void }[] = [];
  const atOnce: string[] = [];
  const ran: string[] = [];
  const thing = (): object => ({ destroy() {}, unmap() {}, getCompilationInfo: async () => ({ messages: [] }) });
  const pass = {
    setPipeline(p: unknown) {
      if (!(p instanceof Pipeline)) throw new TypeError("Failed to execute 'setPipeline': parameter 1 is not of type 'GPUComputePipeline'.");
      ran.push(p.label);
    },
    setBindGroup() {},
    dispatchWorkgroups() {},
    end() {},
  };
  const gpu = {
    features: new Set(['core-features-and-limits']),
    limits: { maxUniformBufferBindingSize: 65536, maxStorageBufferBindingSize: 1 << 27, maxComputeWorkgroupsPerDimension: 65535 },
    lost: new Promise(() => undefined),
    queue: { submit() {}, writeBuffer() {} },
    createBuffer: ({ size }: { size: number }) => ({ ...thing(), size, getMappedRange: () => new ArrayBuffer(size) }),
    createShaderModule: thing,
    createBindGroupLayout: thing,
    createBindGroup: thing,
    createPipelineLayout: thing,
    createCommandEncoder: () => ({ beginComputePass: () => pass, finish: thing }),
    pushErrorScope() {},
    popErrorScope: async () => null,
    createComputePipeline: (d: { label: string }) => (atOnce.push(d.label), new Pipeline(d.label)),
    createComputePipelineAsync: ({ label }: { label: string }) =>
      new Promise((give, refuse) => void asked.push({ label, give: () => give(new Pipeline(label)), refuse: () => refuse(new Error('out of memory')) })),
  };
  return { gpu, asked, atOnce, ran };
}

/** A burst drawn back to front: a step's two passes, the sort's and a gather of each play's own. */
const SMOKE = {
  effectId: 'smoke',
  name: 'smoke',
  duration: 1,
  loop: true,
  seed: 1,
  bounds: { center: [0, 0, 0], size: [2, 2, 2] },
  systems: [
    {
      systemId: 's',
      name: 'S',
      maxParticles: 8,
      space: 'world',
      graph: {
        nodes: [...['spawn', 'initialize', 'update', 'output'].map((c) => ({ id: c, type: c, position: [0, 0] })), { id: 'r', type: 'spawn.rate', position: [0, 0], data: { rate: 60 } }, { id: 'b', type: 'output.billboard', position: [0, 0] }],
        edges: [
          { id: 'e0', from: { node: 'spawn', port: 'then' }, to: { node: 'r', port: 'in' } },
          { id: 'e1', from: { node: 'output', port: 'then' }, to: { node: 'b', port: 'in' } },
        ],
      },
    },
  ],
} as unknown as EffectDefLike;

interface Stage {
  readonly d: ReturnType<typeof device>;
  readonly player: EffectsPlayer;
  /** How many passes three itself looked at. */
  readonly looked: { passes: number };
  /** Whether frames are drawn (builds go to the background). */
  live: boolean;
  start(handle: number): void;
  /** One frame, looking at the effects or away. */
  frame(away?: boolean): void;
  /** Let what is resolved go on. */
  settle(): Promise<void>;
  /** Give every pipeline asked for, a frame drawn after each, until none is; how many. */
  giveAll(): Promise<number>;
}

async function stage(): Promise<Stage> {
  const canvas = { width: 1, height: 1, style: {}, getContext: () => ({ configure() {} }), addEventListener() {}, removeEventListener() {} };
  const d = device();
  const r = new THREE.WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement, device: d.gpu as never });
  await r.init();
  const looked = { passes: 0 };
  const compute = r.compute.bind(r);
  r.compute = ((passes: never[]) => ((looked.passes += passes.length), compute(passes))) as never;
  const player = createEffectsPlayer({ scene: new THREE.Scene(), defs: [SMOKE], loadTexture: async () => null });
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 500);
  camera.position.z = 20;
  const s: Stage = {
    d,
    player,
    looked,
    live: true,
    start: (handle) => player.request({ op: 'play', effectId: 'smoke', handle, entityId: null, position: [0, 0, 0], params: null, source: 'script' }, () => undefined),
    frame: (away = false) => {
      camera.rotation.y = away ? Math.PI : 0;
      player.update(1 / 60, [camera]);
    },
    settle: async () => {
      for (let n = 0; n < 6; n += 1) await new Promise((go) => setTimeout(go, 0));
    },
    giveAll: async () => {
      await s.settle();
      let given = 0;
      for (let next = d.asked.shift(); next !== undefined; next = d.asked.shift()) {
        next.give();
        given += 1;
        await s.settle();
        s.frame();
      }
      return given;
    },
  };
  const pacer = buildPacerOf(r);
  Object.defineProperty(pacer, 'live', { get: () => s.live });
  pacer.turn = async () => undefined;
  player.setRenderer(r, 'webgpu');
  return s;
}

// Three's compile pauses for a frame, and its first compute starts its own frame loop; Node draws none.
beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (go: () => void) => setTimeout(go, 0));
  const bits = new Proxy({}, { get: () => 0 });
  for (const name of ['GPUBufferUsage', 'GPUShaderStage', 'GPUMapMode', 'GPUTextureUsage']) vi.stubGlobal(name, bits);
  vi.stubGlobal('self', { requestAnimationFrame: () => 1, cancelAnimationFrame() {} });
  // Three and the pacer pause a build once it took them long: the clock stands, so a slow machine builds in as many tasks as a fast one.
  vi.spyOn(performance, 'now').mockReturnValue(0);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The step's two passes and the sort's one. */
const SHARED = 3;

describe('effect passes built while frames are drawn', () => {
  it('two plays of one new effect wait for the passes they share, each built once', async () => {
    const s = await stage();
    s.start(1);
    s.start(2);
    await s.settle();
    // The first one is slow: whatever else is asked for meanwhile comes, and neither play runs without it.
    const slow = s.d.asked.shift()!;
    s.frame();
    const others = await s.giveAll();
    expect(s.d.ran).toEqual([]);
    slow.give();
    expect(1 + others + (await s.giveAll()), 'each built once').toBe(SHARED + 2);
    s.d.ran.length = 0;
    s.frame();
    // The shared ones once, and both plays' gathers.
    expect(s.d.ran.length).toBeGreaterThanOrEqual(5);
    expect(s.d.atOnce, 'no frame waited for one').toEqual([]);
    s.player.dispose();
  });

  it('three looks at none of them again: what a frame has new, the plays\' slots and where the eye is, goes up on its own', async () => {
    const s = await stage();
    s.start(1);
    s.start(2);
    await s.giveAll();
    s.frame();
    s.d.ran.length = 0;
    s.looked.passes = 0;
    s.frame();
    // The step's, the order's and both gathers run as they were.
    expect({ ran: s.d.ran.length, looked: s.looked.passes }).toEqual({ ran: SHARED + 2, looked: 0 });
    s.player.dispose();
  });

  it('a play started once frames have stopped waits for a pass another play still builds', async () => {
    const s = await stage();
    s.start(1);
    await s.settle();
    s.live = false;
    s.start(2);
    s.frame();
    expect(s.d.ran).toEqual([]);
    await s.giveAll();
    s.frame();
    expect(s.d.ran.length).toBeGreaterThan(0);
    expect(s.d.atOnce).toEqual([]);
    s.player.dispose();
  });

  it('a play that came into view waits for the sort another play of its effect still builds', async () => {
    const s = await stage();
    // Begun with no frames drawn: its step is built there and then, its sort not, being out of view.
    s.live = false;
    s.start(1);
    s.frame(true);
    expect(s.d.atOnce.length).toBe(2);
    s.live = true;
    s.start(2);
    await s.settle();
    expect(s.d.asked.length).toBe(1);
    s.frame();
    await s.giveAll();
    s.d.ran.length = 0;
    s.frame();
    expect(s.d.ran.length).toBeGreaterThan(2);
    expect(s.d.atOnce.length, 'the sort was not built in a frame').toBe(2);
    s.player.dispose();
  });

  it('a play goes on with the passes of one that ended while they were built', async () => {
    const s = await stage();
    const object = new THREE.Object3D();
    s.player.attach('a', object, { effectId: 'smoke' }, true);
    s.start(2);
    await s.settle();
    s.player.detach('a');
    const slow = s.d.asked.shift()!;
    await s.giveAll();
    expect(s.d.ran).toEqual([]);
    slow.give();
    await s.giveAll();
    s.frame();
    expect(s.d.ran.length).toBeGreaterThan(0);
    expect(s.d.atOnce).toEqual([]);
    s.player.dispose();
  });

  it('an effect made ahead has none of its passes built at once, though no frame is drawn', async () => {
    const s = await stage();
    s.live = false;
    expect(s.player.prepareNext()).toBe(true);
    expect(await s.giveAll(), 'each once').toBe(SHARED + 1);
    expect(s.d.ran, 'nor run').toEqual([]);
    s.start(1);
    s.frame();
    expect(s.d.ran.length).toBeGreaterThan(0);
    expect(s.d.atOnce).toEqual([]);
    s.player.dispose();
  });

  it('before the first picture everything starts in one frame, and all it lacks is asked for at once, each once, none by a first step; it goes on once all of it is there', async () => {
    const s = await stage();
    s.live = false;
    // More than a seen frame builds, asked for before anyone said that none is.
    const plays = EFFECT_PLAY_BUILDS_PER_FRAME + 2;
    for (let h = 1; h <= plays; h += 1) s.start(h);
    s.player.opening = true;
    s.frame();
    expect(s.player.diagnostics().playing).toBe(plays);
    await s.settle();
    expect(s.d.asked.length, 'the shared ones once, and every gather').toBe(SHARED + plays);
    const [last, ...others] = s.d.asked.splice(0);
    for (const o of others) o.give();
    await s.settle();
    s.frame();
    expect([s.player.building, s.d.ran.length, s.d.asked.length]).toEqual([true, 0, 0]);
    last!.give();
    await s.settle();
    expect(s.player.building).toBe(false);
    s.frame();
    expect(s.d.ran.length).toBeGreaterThanOrEqual(5);
    // The picture is out: what begins now is built by its first step again where no frames are drawn.
    s.player.opening = false;
    s.start(plays + 1);
    s.frame();
    expect(s.player.building).toBe(false);
    expect(s.d.atOnce.length, 'the gather of its own').toBe(1);
    s.player.dispose();
  });

  it('a pass the GPU refused in the background is built by the step that runs it: the effect plays', async () => {
    const s = await stage();
    s.start(1);
    await s.settle();
    s.d.asked.shift()!.refuse();
    await s.giveAll();
    s.frame();
    expect(s.d.ran.length).toBeGreaterThan(0);
    expect(s.d.atOnce.length, 'the refused one alone').toBe(1);
    s.player.dispose();
  });
});
