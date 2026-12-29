import { resolveObjectURL } from 'node:buffer';
import { Worker as NodeWorker } from 'node:worker_threads';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drawThreadFromUrl, installDrawThread } from '@thirdlight/three-adapter';

/* The worker is a real one. Its device writes down each call it gets, and a buffer that is read gives that list. */
const DEVICE = `
const { parentPort } = require('node:worker_threads');
globalThis.postMessage = (m, t) => parentPort.postMessage(m, t);
parentPort.on('message', (data) => globalThis.onmessage({ data }));
const log = []; let n = 0;
const show = (v) => v === null || v === undefined ? v : v.name0 !== undefined ? v.name0 : ArrayBuffer.isView(v) ? [...v] : Array.isArray(v) ? v.map(show) : v instanceof ArrayBuffer ? 'bytes' : typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, show(x)])) : v;
const thing = (kind) => { const name0 = kind + (n += 1); return new Proxy({ name0 }, { get(o, k) {
  if (k === 'name0') return name0;
  if (typeof k === 'symbol' || k === 'then' || k === '$') return undefined;
  if (k === 'queue') return (o.queue ??= thing('queue'));
  if (k === 'features') return new Set(['some-feature']);
  if (k === 'limits') return { maxBindGroups: 4 };
  if (k === 'info' || k === 'adapterInfo') return { vendor: 'test' };
  if (k === 'lost') return new Promise(() => {});
  if (k === 'addEventListener') return (_t, l) => { o.fail = l; };
  if (k === 'requestDevice') return async () => thing('device');
  if (k === 'mapAsync') return async () => {};
  if (k === 'getMappedRange') return () => o.fill ? new ArrayBuffer(8) : new TextEncoder().encode(JSON.stringify(log)).buffer;
  if (k === 'popErrorScope') return async () => ({ message: 'refused' });
  return (...a) => { 
    if (k === 'writeBuffer') log.push([name0, k, show(a[0]), a[1], [...new Uint8Array(a[2].buffer ?? a[2], a[3] ?? 0, a[4] ?? a[2].byteLength)]]);
    else if (k === 'setBindGroup' && a.length > 2) log.push([name0, k, a[0], show(a[1]), [...a[2].subarray(a[3], a[3] + a[4])]]);
    else log.push([name0, k, ...a.map(show)]);
    return /^(create|begin|finish|get)/.test(k) ? thing(k.replace(/^(create|begin|get)/, '')) : undefined; };
} }); };
Object.defineProperty(globalThis.navigator, 'gpu', { value: { requestAdapter: async () => thing('adapter') } });
`;

const workers: NodeWorker[] = [];
const globals = globalThis as unknown as Record<string, unknown>;
const added: string[] = [];

class PageWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  private readonly started: Promise<NodeWorker>;
  constructor(url: string) {
    this.started = resolveObjectURL(url)!.text().then((text) => {
      const w = new NodeWorker(`${DEVICE}\n${text}`, { eval: true });
      workers.push(w);
      w.on('message', (data: unknown) => this.onmessage?.({ data }));
      return w;
    });
  }
  postMessage(m: unknown, give: ArrayBuffer[] = []): void {
    // As the browser does it: what is handed over is taken at once.
    const copy = structuredClone(m, { transfer: give });
    void this.started.then((w) => w.postMessage(copy));
  }
}

type Call = [string, string, ...unknown[]];

describe('drawing through a thread of its own', () => {
  let device: any;
  beforeAll(async () => {
    const none = class {};
    for (const [k, v] of Object.entries({ Worker: PageWorker, ImageBitmap: none, ImageData: none, OffscreenCanvas: none, HTMLCanvasElement: none })) {
      if (globals[k] !== undefined && k !== 'Worker') continue;
      globals[k] = v;
      added.push(k);
    }
    Object.defineProperty(Navigator.prototype, 'gpu', { configurable: true, get: () => ({}) });
    expect(installDrawThread('?drawThread=on')).toBe(true);
    const gpu = (navigator as unknown as { gpu: { requestAdapter(): Promise<{ features: Set<string>; requestDevice(): Promise<unknown> }> } }).gpu;
    const adapter = await gpu.requestAdapter();
    expect([...adapter.features]).toEqual(['some-feature']);
    device = await adapter.requestDevice();
  });
  afterAll(async () => {
    for (const k of [...added, 'GPURenderBundleEncoder', '__tlDrawThread']) delete globals[k];
    delete (Navigator.prototype as unknown as Record<string, unknown>)['gpu'];
    await Promise.all(workers.map((w) => w.terminate()));
  });
  /** What the device was asked since the last look. */
  let seen = 0;
  const calls = async (): Promise<Call[]> => {
    const b = device.createBuffer({ size: 4, usage: 1 });
    await b.mapAsync(1);
    const all = JSON.parse(new TextDecoder().decode(b.getMappedRange(0, 1 << 30))) as Call[];
    const fresh = all.slice(seen).filter((c) => !(c[1] === 'createBuffer' && (c[2] as { usage: number }).usage === 1) && c[1] !== 'unmap');
    seen = all.length + 1;
    return fresh;
  };

  it('is off unless the page asks for it', () => {
    expect(drawThreadFromUrl('')).toBe(false);
    expect(drawThreadFromUrl('?drawThread=off')).toBe(false);
    expect(drawThreadFromUrl('?a=1&drawThread=on')).toBe(true);
  });

  it('makes the calls of a pass on the device, in order and with what they were given', async () => {
    const vertices = device.createBuffer({ size: 64, usage: 32 });
    const pipeline = device.createRenderPipeline({ layout: 'auto' });
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: vertices } }] });
    device.queue.writeBuffer(vertices, 8, new Float32Array([9, 1, 2]), 1, 2);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [] });
    pass.setPipeline(pipeline);
    pass.setBindGroup(1, group, [256, 512]);
    pass.setVertexBuffer(2, vertices);
    pass.setIndexBuffer(vertices, 'uint32', 4, 12);
    pass.setViewport(0.5, 0, 10, 20, 0, 1);
    pass.drawIndexed(3, 1, 0, -5, 7);
    pass.end();
    device.queue.submit([encoder.finish()]);
    const got = await calls();
    expect(got.map((c) => c[1])).toEqual(['createBuffer', 'createRenderPipeline', 'getBindGroupLayout', 'createBindGroup', 'writeBuffer', 'createCommandEncoder', 'beginRenderPass', 'setPipeline', 'setBindGroup', 'setVertexBuffer', 'setIndexBuffer', 'setViewport', 'drawIndexed', 'end', 'finish', 'submit']);
    const of = (name: string): unknown[] => got.find((c) => c[1] === name)!.slice(2);
    expect(of('writeBuffer')).toEqual([expect.stringMatching(/^Buffer/), 8, [...new Uint8Array(new Float32Array([1, 2]).buffer)]]);
    expect(of('setBindGroup')).toEqual([1, expect.stringMatching(/^BindGroup/), [256, 512]]);
    expect(of('setIndexBuffer').slice(1)).toEqual(['uint32', 4, 12]);
    expect(of('setViewport')).toEqual([0.5, 0, 10, 20, 0, 1]);
    expect(of('drawIndexed')).toEqual([3, 1, 0, -5, 7]);
    expect(of('submit')).toEqual([[expect.stringMatching(/^finish/)]]);
  });

  it('keeps the order through more calls than one list holds, and writes too long for one', async () => {
    const b = device.createBuffer({ size: 1 << 20, usage: 8 });
    const long = new Uint8Array(1 << 19).fill(3);
    const pass = device.createCommandEncoder().beginComputePass();
    for (let i = 1; i <= 100_000; i += 1) pass.dispatchWorkgroups(i, 1, 1);
    device.queue.writeBuffer(b, 0, long);
    pass.dispatchWorkgroups(7, 7, 7);
    pass.end();
    const got = await calls();
    const xs = got.filter((c) => c[1] === 'dispatchWorkgroups').map((c) => c[2] as number);
    expect(xs.length).toBe(100_001);
    expect(xs.slice(0, 100_000).every((x, i) => x === i + 1)).toBe(true);
    const names = got.map((c) => c[1]);
    expect(names.indexOf('writeBuffer')).toBe(names.lastIndexOf('dispatchWorkgroups') - 1);
    expect((got.find((c) => c[1] === 'writeBuffer')![4] as number[]).length).toBe(1 << 19);
  });

  it('brings back what the device found wrong', async () => {
    device.pushErrorScope('validation');
    expect(((await device.popErrorScope()) as { message: string }).message).toBe('refused');
  });
});
