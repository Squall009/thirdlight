/** The order the graphics card gets work in when submits wait for each other. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { JOIN_COUNTS_KEY, joinSubmits } from './joined-submits';

/** A WebGPU whose classes write down what reaches the queue: `[a b]` one submit with two buffers, `w:x` a write to `x`. */
function page() {
  const log: string[] = [];
  class GPUBuffer {
    readonly size = 1024;
    constructor(readonly name: string) {}
    mapAsync() {
      log.push(`map:${this.name}`);
      return Promise.resolve();
    }
    destroy() {
      log.push(`destroy:${this.name}`);
    }
  }
  class GPUTexture {
    createView(): object {
      return {};
    }
    destroy() {
      log.push('destroy:texture');
    }
  }
  class GPUQuerySet {
    destroy() {}
  }
  class GPURenderPassEncoder {
    setBindGroup(..._: unknown[]) {}
    setVertexBuffer(..._: unknown[]) {}
    setIndexBuffer(..._: unknown[]) {}
    drawIndirect(..._: unknown[]) {}
    drawIndexedIndirect(..._: unknown[]) {}
    multiDrawIndexedIndirect(..._: unknown[]) {}
    executeBundles(..._: unknown[]) {}
  }
  class GPUComputePassEncoder {
    setBindGroup(..._: unknown[]) {}
    dispatchWorkgroupsIndirect(..._: unknown[]) {}
  }
  class GPURenderBundleEncoder extends GPURenderPassEncoder {
    finish() {
      return {};
    }
  }
  // Its own methods, as a browser's class has.
  for (const k of ['setBindGroup', 'setVertexBuffer', 'setIndexBuffer', 'drawIndirect', 'drawIndexedIndirect']) Object.defineProperty(GPURenderBundleEncoder.prototype, k, { value: () => undefined, writable: true });
  class GPUCommandEncoder {
    constructor(readonly label: string) {}
    beginRenderPass(_: { colorAttachments: unknown[] } = { colorAttachments: [] }) {
      return new GPURenderPassEncoder();
    }
    beginComputePass() {
      return new GPUComputePassEncoder();
    }
    copyBufferToBuffer(..._: unknown[]) {}
    copyBufferToTexture(..._: unknown[]) {}
    finish() {
      return { label: this.label };
    }
  }
  class GPUCanvasContext {
    getCurrentTexture() {
      return new GPUTexture();
    }
  }
  const errors: Array<() => void> = [];
  const device = {
    queue: {
      submit: (l: Iterable<{ label: string }>) => void log.push(`[${[...l].map((c) => c.label).join(' ')}]`),
      writeBuffer: (b: GPUBuffer, _at = 0, _data: ArrayBufferView = new Uint8Array(1024), _from = 0, _count?: number) => void log.push(`w:${b.name}`),
      writeTexture: () => void log.push('w:texture'),
      onSubmittedWorkDone: () => Promise.resolve(),
    },
    createCommandEncoder: (d?: { label: string }) => new GPUCommandEncoder(d?.label ?? ''),
    createRenderBundleEncoder: () => new GPURenderBundleEncoder(),
    createBindGroupLayout: (_: { entries: Array<{ binding: number; buffer?: { hasDynamicOffset?: boolean } }> }): object => ({}),
    createBindGroup: (_: { layout?: object; entries: Array<{ binding?: number; resource: unknown }> }): object => ({}),
    addEventListener: (_: string, l: () => void) => void errors.push(l),
  };
  const classes = { GPUBuffer, GPUTexture, GPUQuerySet, GPURenderPassEncoder, GPUComputePassEncoder, GPURenderBundleEncoder, GPUCommandEncoder, GPUCanvasContext };
  const buffer = (name: string) => new GPUBuffer(name);
  const group = (...b: GPUBuffer[]) => device.createBindGroup({ entries: b.map((x) => ({ resource: { buffer: x } })) });
  /** Record one pass that uses `groups` and submit it. */
  const pass = (label: string, ...groups: object[]) => {
    const e = device.createCommandEncoder({ label });
    const p = e.beginRenderPass({ colorAttachments: [null] });
    groups.forEach((g, i) => p.setBindGroup(i, g));
    device.queue.submit([e.finish()]);
  };
  const install = (search = '?joinSubmits=on') => joinSubmits({ backend: { isWebGPUBackend: true, device } }, search, classes);
  return { log, device, buffer, group, pass, install, classes, fail: () => errors.forEach((l) => l()), canvas: new GPUCanvasContext() };
}

describe('joined submits', () => {
  let p: ReturnType<typeof page>;
  beforeEach(() => {
    p = page();
    p.install();
  });

  it('go in one call, in their order, when the task ends', async () => {
    p.pass('a');
    p.pass('b');
    p.pass('c');
    expect(p.log).toEqual([]);
    await Promise.resolve();
    expect(p.log).toEqual(['[a b c]']);
  });

  it('let a write pass that no waiting command uses, and go before one that they use', async () => {
    const [x, y] = [p.buffer('x'), p.buffer('y')];
    const [gx, gy] = [p.group(x), p.group(y)];
    p.device.queue.writeBuffer(x, 0, new Uint8Array(4));
    p.pass('a', gx);
    p.device.queue.writeBuffer(y, 0, new Uint8Array(4));
    p.pass('b', gy);
    p.device.queue.writeBuffer(x, 0, new Uint8Array(4));
    p.pass('c', gx);
    await Promise.resolve();
    expect(p.log).toEqual(['w:x', 'w:y', '[a b]', 'w:x', '[c]']);
  });

  it('know what a list uses though its recording began before others were sent, and pass by what is only being recorded', () => {
    const [x, y] = [p.buffer('x'), p.buffer('y')];
    const outer = p.device.createCommandEncoder({ label: 'outer' });
    outer.beginRenderPass({ colorAttachments: [] }).setBindGroup(0, p.group(x));
    p.pass('inner', p.group(y));
    p.device.queue.writeBuffer(x, 0, new Uint8Array(4));
    expect(p.log).toEqual(['w:x']);
    p.device.queue.writeBuffer(y, 0, new Uint8Array(4));
    p.device.queue.submit([outer.finish()]);
    p.device.queue.writeBuffer(x, 0, new Uint8Array(4));
    expect(p.log).toEqual(['w:x', '[inner]', 'w:y', '[outer]', 'w:x']);
  });

  it('tell the parts of a buffer that bind groups share', () => {
    const b = p.buffer('b');
    const part = (offset: number, size: number) => p.device.createBindGroup({ entries: [{ resource: { buffer: b, offset, size } }] });
    p.pass('second and third', part(256, 300));
    p.device.queue.writeBuffer(b, 0, new Float32Array(64));
    p.device.queue.writeBuffer(b, 768, new Float32Array(256), 192, 64);
    expect(p.log.splice(0)).toEqual(['w:b', 'w:b']);
    p.device.queue.writeBuffer(b, 512, new Float32Array(1));
    expect(p.log.splice(0)).toEqual(['[second and third]', 'w:b']);
    // Up to the end of the data when no count is given, and the whole buffer when the group names no part.
    p.pass('third', part(512, 256));
    p.device.queue.writeBuffer(b, 256, new Float32Array(80), 16);
    expect(p.log.splice(0)).toEqual(['w:b']);
    p.device.queue.writeBuffer(b, 256, new Float32Array(81), 16);
    expect(p.log.splice(0)).toEqual(['[third]', 'w:b']);
    p.pass('all', p.group(b));
    p.device.queue.writeBuffer(b, 768, new Float32Array(1));
    expect(p.log.splice(0)).toEqual(['[all]', 'w:b']);
  });

  it('tell the parts whose places come with each setBindGroup, in a pass and in a recorded bundle', () => {
    const [b, c] = [p.buffer('b'), p.buffer('c')];
    const layout = p.device.createBindGroupLayout({ entries: [{ binding: 3, buffer: { hasDynamicOffset: true } }, { binding: 1, buffer: { hasDynamicOffset: true } }, { binding: 2, buffer: {} }] });
    const group = p.device.createBindGroup({ layout, entries: [{ binding: 3, resource: { buffer: c, size: 64 } }, { binding: 2, resource: { buffer: c, offset: 768, size: 64 } }, { binding: 1, resource: { buffer: b, size: 64 } }] });
    const bundle = p.device.createRenderBundleEncoder();
    bundle.setBindGroup(0, group, new Uint32Array([0, 0, 256, 512]), 2, 2);
    const recorded = bundle.finish();
    const ways: Array<(e: ReturnType<typeof p.device.createCommandEncoder>) => void> = [
      (e) => e.beginRenderPass({ colorAttachments: [] }).setBindGroup(0, group, [256, 512]),
      (e) => e.beginComputePass().setBindGroup(0, group, new Uint32Array([0, 0, 256, 512]), 2, 2),
      (e) => e.beginRenderPass({ colorAttachments: [] }).executeBundles([recorded]),
    ];
    for (const record of ways) {
      for (const [to, at, sends] of [[b, 0, false], [b, 256, true], [b, 512, false], [c, 0, false], [c, 256, false], [c, 512, true], [c, 768, true]] as const) {
        const e = p.device.createCommandEncoder({ label: 'draws' });
        record(e);
        p.device.queue.submit([e.finish()]);
        p.device.queue.writeBuffer(to, at, new Float32Array(16));
        expect(p.log.splice(0), `${to.name} at ${at}`).toEqual(sends ? ['[draws]', `w:${to.name}`] : [`w:${to.name}`]);
        void b.mapAsync();
        p.log.splice(0);
      }
    }
  });

  it('see the buffers of vertices, indices, indirect draws, copies, compute steps and recorded bundles', () => {
    const uses: Array<[string, (e: ReturnType<typeof p.device.createCommandEncoder>, b: InstanceType<typeof p.classes.GPUBuffer>) => void]> = [
      ['vertices', (e, b) => e.beginRenderPass({ colorAttachments: [] }).setVertexBuffer(0, b)],
      ['indices', (e, b) => e.beginRenderPass({ colorAttachments: [] }).setIndexBuffer(b, 'uint32')],
      ['indirect', (e, b) => e.beginRenderPass({ colorAttachments: [] }).drawIndexedIndirect(b, 0)],
      ['many indirect', (e, b) => e.beginRenderPass({ colorAttachments: [] }).multiDrawIndexedIndirect(b, 0, 8)],
      ['how many indirect', (e, b) => e.beginRenderPass({ colorAttachments: [] }).multiDrawIndexedIndirect(p.buffer('draws'), 0, 8, b, 0)],
      ['copied from', (e, b) => e.copyBufferToBuffer(b, 0, p.buffer('other'), 0, 4)],
      ['copied to', (e, b) => e.copyBufferToBuffer(p.buffer('other'), 0, b, 0, 4)],
      ['copied to a texture', (e, b) => e.copyBufferToTexture({ buffer: b }, {}, [1, 1])],
      ['compute', (e, b) => e.beginComputePass().setBindGroup(0, p.group(b))],
      ['compute indirect', (e, b) => e.beginComputePass().dispatchWorkgroupsIndirect(b, 0)],
      ['bundle', (e, b) => {
        const r = p.device.createRenderBundleEncoder();
        r.setBindGroup(0, p.group(b));
        e.beginRenderPass({ colorAttachments: [] }).executeBundles([r.finish()]);
      }],
      ['bundle vertices', (e, b) => {
        const r = p.device.createRenderBundleEncoder();
        r.setVertexBuffer(0, b);
        e.beginRenderPass({ colorAttachments: [] }).executeBundles([r.finish()]);
      }],
    ];
    for (const [name, record] of uses) {
      const b = p.buffer('b');
      const e = p.device.createCommandEncoder({ label: name });
      record(e, b);
      p.device.queue.submit([e.finish()]);
      p.device.queue.writeBuffer(b, 0, new Uint8Array(4));
      expect(p.log.splice(0), name).toEqual([`[${name}]`, 'w:b']);
    }
  });

  it('go before a texture is written, a buffer is read and anything is destroyed', () => {
    const b = p.buffer('b');
    p.pass('1');
    p.device.queue.writeTexture();
    p.pass('2');
    void b.mapAsync();
    p.pass('3');
    b.destroy();
    p.pass('4');
    new p.classes.GPUTexture().destroy();
    expect(p.log).toEqual(['[1]', 'w:texture', '[2]', 'map:b', '[3]', 'destroy:b', '[4]', 'destroy:texture']);
  });

  it('go at once with the commands that draw on the canvas, whenever its texture was asked for', async () => {
    const view = p.canvas.getCurrentTexture().createView();
    p.pass('a');
    const e = p.device.createCommandEncoder({ label: 'canvas' });
    e.beginRenderPass({ colorAttachments: [{ view }] });
    p.pass('b');
    expect(p.log).toEqual([]);
    p.device.queue.submit([e.finish()]);
    expect(p.log).toEqual(['[a b canvas]']);
    p.pass('c');
    expect(p.log).toHaveLength(1);
    await Promise.resolve();
    expect(p.log[1]).toBe('[c]');
  });

  it('are one each again after an error', () => {
    p.pass('a');
    p.fail();
    p.pass('b');
    p.pass('c');
    expect(p.log).toEqual(['[a]', '[b]', '[c]']);
  });
});

describe('the counts of a page that joins', () => {
  it('say what sent the waiting work, which writes did, and why nothing is joined any more', async () => {
    const p = page();
    p.install();
    const counts = (p.classes as Record<string, unknown>)[JOIN_COUNTS_KEY];
    const used = p.buffer('x');
    p.pass('a', p.group(used));
    p.device.queue.writeBuffer(used, 0, new Uint8Array(4));
    p.pass('b');
    p.pass('c');
    await Promise.resolve();
    expect(counts).toEqual({ asked: 3, sent: 2, failed: null, why: { writeBuffer: 1, task: 1 }, writes: { '': 1 } });
    p.fail();
    p.pass('d');
    expect(counts).toMatchObject({ asked: 4, sent: 3, failed: 'unknown', why: { failed: 1 } });
  });
});

describe('without joining', () => {
  it('wait no longer than the page says while others come', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(100);
    try {
      const q = page();
      expect(q.install('?joinSubmits=2')).toBe(true);
      for (const [t, name] of [[100, 'a'], [101, 'b'], [102.5, 'c'], [103, 'd'], [104, 'e']] as const) {
        now.mockReturnValue(t);
        q.pass(name);
      }
      expect(q.log).toEqual(['[a b c]']);
      await Promise.resolve();
      expect(q.log).toEqual(['[a b c]', '[d e]']);
      expect(page().install('?joinSubmits=off')).toBe(false);
    } finally {
      now.mockRestore();
    }
  });

  it('nothing is changed when the page does not ask for it, or where the browser has no such classes', () => {
    const p = page();
    const { submit } = p.device.queue;
    expect(p.install('')).toBe(false);
    expect(joinSubmits({ backend: { isWebGPUBackend: true, device: p.device } }, '?joinSubmits=on', {})).toBe(false);
    expect(joinSubmits({ backend: { isWebGPUBackend: false } }, '?joinSubmits=on', p.classes)).toBe(false);
    expect(p.device.queue.submit).toBe(submit);
  });

  it('a bind group from before counts as using every buffer', () => {
    const p = page();
    const old = p.group(p.buffer('x'));
    p.install();
    p.pass('a', old);
    p.device.queue.writeBuffer(p.buffer('y'), 0, new Uint8Array(4));
    expect(p.log).toEqual(['[a]', 'w:y']);
  });
});
