/** The counts of a frame's work at the graphics API, over a stand-in for the browser's WebGPU classes and its frames. */
import { readFileSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { compareWork, installFrameWork, leastWork, levelOf, recordWork, RUNS_A_LEVEL, takeFrameWork, WORK, type RecordedWork, type Work, type WorkRow } from './frame-work';

class GPUTexture {
  constructor(readonly width: number, readonly height: number) {}
  createView(_d?: object): object {
    return {};
  }
}
class GPURenderPassEncoder {
  setViewport(..._a: number[]): void {}
  setScissorRect(..._a: number[]): void {}
  setPipeline(_p: object): void {}
  setBindGroup(..._a: unknown[]): void {}
  draw(..._a: number[]): void {}
  drawIndexedIndirect(..._a: unknown[]): void {}
}
class GPUComputePassEncoder {
  setPipeline(_p: object): void {}
  setBindGroup(..._a: unknown[]): void {}
  dispatchWorkgroups(..._a: number[]): void {}
  dispatchWorkgroupsIndirect(..._a: unknown[]): void {}
}
class GPUCommandEncoder {
  beginRenderPass(_d: object): GPURenderPassEncoder {
    return new GPURenderPassEncoder();
  }
  copyBufferToBuffer(..._a: unknown[]): void {}
  copyTextureToTexture(..._a: unknown[]): void {}
}
class GPUQueue {
  writeBuffer(..._a: unknown[]): void {}
  writeTexture(..._a: unknown[]): void {}
  copyExternalImageToTexture(..._a: unknown[]): void {}
}
class GPUDevice {
  createBindGroup(_d: object): object {
    return {};
  }
  createBuffer(_d: object): object {
    return {};
  }
  createTexture(_d: object): object {
    return {};
  }
  createRenderPipeline(_d: object): object {
    return {};
  }
  createRenderPipelineAsync(_d: object): Promise<object> {
    return Promise.resolve({});
  }
  createComputePipeline(_d: object): object {
    return {};
  }
  createComputePipelineAsync(_d: object): Promise<object> {
    return Promise.resolve({});
  }
}

const CLASSES = { GPUTexture, GPURenderPassEncoder, GPUComputePassEncoder, GPUCommandEncoder, GPUQueue, GPUDevice };
// The classes are the browser's own there: what the counters put over their methods goes with each test here.
const methods = Object.values(CLASSES).map((c) => [c.prototype, Object.getOwnPropertyDescriptors(c.prototype)] as const);
let frame: () => void = () => {};

beforeEach(() => {
  for (const [name, cls] of Object.entries(CLASSES)) vi.stubGlobal(name, cls);
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => {
    frame = f;
    return 1;
  });
  installFrameWork(WORK);
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const [proto, own] of methods) Object.defineProperties(proto, own);
  delete (globalThis as Record<string, unknown>)['__tlFrameWork'];
});

const of = (row: WorkRow, ...names: Work[]): number[] => names.map((n) => row[WORK.indexOf(n)]!);

describe("a frame's work", () => {
  it('counts what a frame asks for, starts anew with the next one that draws, and gives each frame out once', () => {
    const device = new GPUDevice();
    const encoder = new GPUCommandEncoder();
    const scene = new GPUTexture(1280, 720).createView();
    const drawn = (): GPURenderPassEncoder => {
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: scene }] });
      pass.setPipeline({});
      pass.setBindGroup(0, {});
      pass.setBindGroup(1, {});
      pass.draw(3);
      return pass;
    };
    expect(takeFrameWork(0)).toEqual([]);
    drawn().drawIndexedIndirect({}, 0);
    const compute = new GPUComputePassEncoder();
    compute.setPipeline({});
    compute.dispatchWorkgroups(8, 4);
    compute.dispatchWorkgroups(2);
    compute.dispatchWorkgroupsIndirect({}, 0);
    frame();
    // Between two frames, and in one that draws nothing: with the next.
    device.createRenderPipeline({});
    frame();
    void device.createComputePipelineAsync({});
    device.createBindGroup({});
    device.createBuffer({ size: 4 });
    device.createTexture({ size: [1, 1] });
    drawn();
    frame();
    expect(takeFrameWork(3)).toBeNull();
    const [first, second, ...more] = takeFrameWork(2)!;
    expect(more).toEqual([]);
    expect(of(first!, 'passes', 'pass pixels', 'draws', 'pipelines set', 'bind groups set', 'dispatches', 'workgroups')).toEqual([1, 1280 * 720, 2, 2, 2, 3, 34]);
    expect(of(first!, 'programs built', 'programs waited for', 'bind groups made', 'buffers made', 'textures made')).toEqual([0, 0, 0, 0, 0]);
    expect(of(second!, 'draws', 'programs built', 'programs waited for', 'bind groups made', 'buffers made', 'textures made')).toEqual([1, 2, 1, 1, 1, 1]);

    drawn();
    frame();
    expect(takeFrameWork(0)).toHaveLength(1);
    expect(takeFrameWork(1)).toBeNull();
  });

  it('counts the pixels a pass draws to: of its mip level, of its depth where it has no colour, of the parts it was told', () => {
    const encoder = new GPUCommandEncoder();
    type Rect = readonly [number, number, number, number];
    /** Of a pass that draws once in the whole of its target, or twice in each part (what it is told to see, and the piece of it that is drawn). */
    const pixelsOf = (d: object, ...parts: { view?: Rect; clip?: Rect }[]): number => {
      const pass = encoder.beginRenderPass(d);
      if (parts.length === 0) pass.draw(3);
      for (const { view, clip } of parts) {
        if (view !== undefined) pass.setViewport(...view, 0, 1);
        if (clip !== undefined) pass.setScissorRect(...clip);
        pass.draw(3);
        pass.draw(3);
      }
      frame();
      return of(takeFrameWork(1)![0]!, 'pass pixels')[0]!;
    };
    expect(pixelsOf({ colorAttachments: [{ view: new GPUTexture(1024, 512).createView({ baseMipLevel: 2 }) }] })).toBe(256 * 128);
    const depthStencilAttachment = { view: new GPUTexture(4096, 4096).createView() };
    expect(pixelsOf({ colorAttachments: [null], depthStencilAttachment })).toBe(4096 * 4096);
    expect(pixelsOf({ colorAttachments: [], depthStencilAttachment }, { view: [0, 0, 512, 512] }, { view: [512, 0, 256, 256] })).toBe(512 * 512 + 256 * 256);
    expect(pixelsOf({ colorAttachments: [], depthStencilAttachment }, { clip: [100, 200, 300, 40] })).toBe(300 * 40);
    expect(pixelsOf({ colorAttachments: [], depthStencilAttachment }, { view: [0, 0, 512, 512], clip: [500, 0, 100, 100] }, { clip: [600, 0, 100, 100] })).toBe(12 * 100);
    // One that only clears draws to none.
    encoder.beginRenderPass({ colorAttachments: [], depthStencilAttachment });
    expect(pixelsOf({ colorAttachments: [{ view: new GPUTexture(8, 8).createView() }] })).toBe(64);
  });

  it('counts the bytes written and copied, by element of a typed array and by byte', () => {
    const queue = new GPUQueue();
    const encoder = new GPUCommandEncoder();
    queue.writeBuffer({}, 0, new Float32Array(100));
    queue.writeBuffer({}, 0, new Float32Array(100), 90);
    queue.writeBuffer({}, 0, new Float32Array(100), 10, 5);
    queue.writeBuffer({}, 0, new ArrayBuffer(64), 16);
    queue.writeTexture({}, new Uint8Array(1000), { offset: 200 }, [10, 20]);
    queue.copyExternalImageToTexture({}, {}, { width: 8, height: 4 });
    encoder.copyBufferToBuffer({ size: 500 }, 0, {}, 0, 300);
    encoder.copyBufferToBuffer({ size: 500 }, 100, {}, 0);
    encoder.copyBufferToBuffer({ size: 500 }, {}, 20);
    encoder.copyBufferToBuffer({ size: 500 }, {});
    encoder.copyTextureToTexture({}, {}, [16, 16, 2]);
    encoder.beginRenderPass({ colorAttachments: [] }).draw(3);
    frame();
    expect(of(takeFrameWork(1)![0]!, 'buffer writes', 'buffer bytes written', 'texture uploads', 'texture bytes uploaded', 'bytes copied', 'pixels copied')).toEqual([4, 400 + 40 + 20 + 48, 2, 800 + 128, 300 + 400 + 20 + 500, 512]);
  });
});

describe('the level of a play', () => {
  const row = (n: Partial<Record<Work, number>>): WorkRow => WORK.map((w) => n[w] ?? 0);
  const rows = (n: number, of: (i: number) => Partial<Record<Work, number>>): WorkRow[] => Array.from({ length: n }, (_, i) => row(of(i)));
  /** A lap whose every frame has two passes, with `dear` frames of 2,000 workgroups among 200 of 100. */
  const played = (o: { passes?: number; dear?: number; waited?: number } = {}): ReturnType<typeof levelOf> =>
    levelOf({
      start: rows(10, () => ({ 'programs built': 12, 'programs waited for': 3 })),
      firstLap: rows(200, (i) => ({ 'programs built': i < 5 ? 1 : 0 })),
      lap: rows(200, (i) => ({ passes: o.passes ?? 2, workgroups: i < (o.dear ?? 0) ? 2000 : 100, 'programs waited for': i < (o.waited ?? 0) ? 1 : 0 })),
      standing: rows(9, (i) => ({ passes: i === 0 ? 40 : 1 })),
    });

  it("is a standing frame's usual work, a lap's mean and its dear frames, the programs built, and those a lap waited for", () => {
    const level = played({ dear: 4, waited: 1 });
    expect(level).toMatchObject({ 'standing: passes': 1, 'a lap: passes': 2, 'a dear frame: passes': 2, 'a lap: workgroups': 138, 'a dear frame: workgroups': 2000 });
    expect(level).toMatchObject({ 'the start and a lap: programs built': 125, 'two laps: programs waited for': 1 });
    expect(played({ dear: 1 })['a dear frame: workgroups']).toBe(100);
  });

  it('is dearer where a count is over the recorded ones by more than they may be apart, and told where it is as far below', () => {
    const recorded = recordWork([played(), played(), played()]);
    expect(compareWork(recorded, played())).toEqual({ dearer: [], cheaper: [] });
    // A pass more in each frame is within the little that counts for nothing; three more are not.
    expect(compareWork(recorded, played({ passes: 3 })).dearer).toEqual([]);
    expect(compareWork(recorded, played({ passes: 5 })).dearer).toEqual([expect.stringContaining('a lap: passes: 5, recorded at most 2'), expect.stringContaining('a dear frame: passes: 5')]);
    expect(compareWork(recorded, played({ dear: 4 })).dearer).toEqual([expect.stringContaining('a dear frame: workgroups: 2,000')]);
    expect(compareWork(recordWork([played({ passes: 8 })]), played()).cheaper).toHaveLength(2);
    // Runs that were themselves apart let the next one be as far from them.
    expect(compareWork(recordWork([played({ passes: 8 }), played({ passes: 10 })]), played({ passes: 14 })).dearer).toEqual([]);
    expect(compareWork(recordWork([played({ passes: 10 }), played({ passes: 10 })]), played({ passes: 14 })).dearer).toHaveLength(2);
  });

  it('is dearer only by what both of two plays of one build ask for', () => {
    const recorded = recordWork([played()]);
    const dearer = (...plays: ReturnType<typeof played>[]): readonly string[] => compareWork(recorded, leastWork(plays)).dearer;
    expect(dearer(played({ passes: 5, dear: 4 }), played({ dear: 4 }))).toEqual([expect.stringContaining('a dear frame: workgroups: 2,000')]);
    expect(dearer(played({ passes: 5 }), played({ dear: 4 }))).toEqual([]);
  });

  it('lets no frame wait for a program, and compares with nothing it was not recorded for', () => {
    expect(compareWork(recordWork([played()]), played({ waited: 1 })).dearer).toEqual([expect.stringContaining('programs waited for: 1, recorded at most 0')]);
    const { 'a lap: passes': _gone, ...without } = recordWork([played()]);
    expect(() => compareWork(without, played())).toThrow('nothing is recorded for "a lap: passes"');
  });
});

describe('the stored levels', () => {
  it.each(['low', 'medium', 'high'])('%s: every count a night compares, of each of the runs it is recorded from', (level) => {
    const still: readonly WorkRow[] = [WORK.map(() => 0)];
    const stored = JSON.parse(readFileSync(new URL(`../../tests/perf/frame-work/${level}.json`, import.meta.url), 'utf8')) as { runs: readonly unknown[]; work: RecordedWork };
    expect(stored.runs.length).toBeGreaterThanOrEqual(RUNS_A_LEVEL);
    expect(Object.keys(stored.work)).toEqual(Object.keys(levelOf({ start: still, firstLap: still, lap: still, standing: still })));
    for (const [key, values] of Object.entries(stored.work)) expect(values, key).toHaveLength(stored.runs.length);
  });
});
