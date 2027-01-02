/** The order the graphics card does a frame's work in when its passes share encoders. */
import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { shareEncoder, sharedEncoderCounts, type SharedClasses } from './shared-encoder';

type Words = number[];

/**
 * A WebGPU that does what it is told, on buffers and textures of a few numbers: `log` says what every draw, dispatch
 * and read-back found in what it reads, in the order they were done.
 */
function card(search: string) {
  const log: string[] = [];
  const clock = { t: 0 };
  let task = 0;
  let encoders = 0;
  let submits = 0;
  class GPUBuffer {
    readonly data: Uint32Array<ArrayBuffer>;
    gone = false;
    mapped = false;
    constructor(readonly name: string, bytes = 64) {
      this.data = new Uint32Array(bytes / 4);
    }
    destroy() {
      this.gone = true;
    }
    mapAsync() {
      this.mapped = true;
      const found = [...this.data].join();
      return Promise.resolve().then(() => found);
    }
    unmap() {
      this.mapped = false;
    }
  }
  class GPUTexture {
    value = 0;
    gone = false;
    /** The task a canvas's texture is there for. */
    task: number | null = null;
    /** Every byte written, by its place (bytes across, row, layer). */
    readonly texels = new Map<string, number>();
    constructor(readonly name: string, readonly format = 'r8unorm') {}
    createView() {
      return { texture: this };
    }
    destroy() {
      this.gone = true;
    }
  }
  class GPUQuerySet {
    destroy() {}
  }
  class GPUCanvasContext {
    getCurrentTexture() {
      const t = new GPUTexture('canvas');
      t.task = task;
      return t;
    }
  }
  type To = { texture: GPUTexture; origin?: readonly number[] };
  type Layout = { offset?: number; bytesPerRow: number; rowsPerImage?: number };
  /** Rows of `width` bytes (a texel is one here) from `data` into a texture; its value is the first of them. */
  const fill = ({ texture, origin = [0, 0, 0] }: To, data: Uint8Array, { offset = 0, bytesPerRow, rowsPerImage = 0 }: Layout, [width = 1, height = 1, depth = 1]: readonly number[]): void => {
    use(texture);
    for (let z = 0; z < depth; z += 1)
      for (let y = 0; y < height; y += 1)
        for (let x = 0; x < width; x += 1) {
          const at = offset + (z * (rowsPerImage || height) + y) * bytesPerRow + x;
          if (at >= data.length) throw new Error('beyond the data');
          texture.texels.set([x + origin[0]!, y + origin[1]!, z + origin[2]!].join(), data[at]!);
        }
    texture.value = data[offset]!;
  };
  type Read = { buffer: GPUBuffer; at: number } | GPUTexture;
  type View = { texture: GPUTexture };
  interface Group {
    reads: Read[];
  }
  const use = (r: GPUBuffer | GPUTexture): void => {
    if (r.gone) throw new Error(`${r.name} was destroyed`);
    if (r instanceof GPUBuffer && r.mapped) throw new Error(`${r.name} is mapped`);
    if (r instanceof GPUTexture && r.task !== null && r.task !== task) throw new Error('the canvas was shown');
  };
  const valueOf = (r: Read, more = 0): number => {
    use(r instanceof GPUTexture ? r : r.buffer);
    return r instanceof GPUTexture ? r.value : r.buffer.data[r.at + more]!;
  };
  type Job = () => void;
  class Pass {
    private readonly groups: (string | null)[] = [];
    private found: (() => string)[] = [];
    constructor(private readonly jobs: Job[], private readonly name: string, private readonly targets: readonly View[] = []) {}
    setPipeline(p: { name: string }) {
      this.groups[9] = p.name;
    }
    setBindGroup(i: number, g: Group, offsets?: ArrayLike<number>, from = 0, count = offsets === undefined ? 0 : offsets.length) {
      const more = count > 0 ? offsets![from]! : 0;
      this.found[i] = () => g.reads.map((r) => valueOf(r, more)).join();
    }
    setVertexBuffer(slot: number, b: GPUBuffer, offset = 0) {
      this.found[4 + slot] = () => `v${valueOf({ buffer: b, at: offset })}`;
    }
    setIndexBuffer(b: GPUBuffer, format: string, offset = 0) {
      this.found[7] = () => `${format}${valueOf({ buffer: b, at: offset })}`;
    }
    private did(what: string, by: () => string = () => '') {
      // (Of the places nothing is bound at there are none.)
      const found = this.found.filter(() => true);
      const pipeline = this.groups[9];
      this.jobs.push(() => {
        const s = `${this.name}: ${pipeline} ${what}${by()} [${found.map((f) => f()).join('|')}]`;
        log.push(s);
        for (const { texture } of this.targets) {
          use(texture);
          texture.value = [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 100_003, texture.value);
        }
      });
    }
    draw(n: number, copies = 1, first = 0, firstCopy = 0) {
      this.did(`draw ${[n, copies, first, firstCopy]}`);
    }
    drawIndexed(n: number, copies = 1, first = 0, base = 0, firstCopy = 0) {
      this.did(`indexed ${[n, copies, first, base, firstCopy]}`);
    }
    drawIndirect(b: GPUBuffer, at: number) {
      this.did('indirect ', () => `${valueOf({ buffer: b, at })}`);
    }
    drawIndexedIndirect(b: GPUBuffer, at: number) {
      this.did('indexed indirect ', () => `${valueOf({ buffer: b, at })}`);
    }
    multiDrawIndexedIndirect(b: GPUBuffer, at: number, n: number) {
      this.did(`many ${n} `, () => `${valueOf({ buffer: b, at })}`);
    }
    dispatchWorkgroups(x: number, y = 1, z = 1) {
      this.did(`dispatch ${[x, y, z]}`);
    }
    dispatchWorkgroupsIndirect(b: GPUBuffer, at: number) {
      this.did('dispatch indirect ', () => `${valueOf({ buffer: b, at })}`);
    }
    executeBundles(bundles: { name: string; group: Group }[]) {
      const found = bundles.map((b) => `${b.name}(`);
      const groups = bundles.map((b) => b.group);
      this.jobs.push(() => void log.push(`${this.name}: bundles ${found.map((f, i) => `${f}${groups[i]!.reads.map((r) => valueOf(r)).join()})`).join(' ')}`));
    }
    setViewport(...n: number[]) {
      this.said(`viewport ${n}`);
    }
    setScissorRect(...n: number[]) {
      this.said(`scissor ${n}`);
    }
    setBlendConstant(c: { r: number }) {
      this.said(`blend ${c.r}`);
    }
    setStencilReference(n: number) {
      this.said(`stencil ${n}`);
    }
    beginOcclusionQuery(i: number) {
      this.said(`query ${i}`);
    }
    endOcclusionQuery() {
      this.said('query ends');
    }
    end() {
      this.said('ends');
    }
    private said(what: string) {
      this.jobs.push(() => void log.push(`${this.name}: ${what}`));
    }
  }
  class Encoder {
    readonly jobs: Job[] = [];
    beginRenderPass(d: { label?: string; colorAttachments: { view: View; loadOp: string; clearValue?: { r: number } }[]; timestampWrites?: { beginningOfPassWriteIndex: number } }) {
      const targets = d.colorAttachments.map((a) => a.view);
      const s = `${d.label} begins ${d.colorAttachments.map((a) => `${a.view.texture.name} ${a.loadOp} ${a.clearValue?.r}`).join()} ${d.timestampWrites?.beginningOfPassWriteIndex}`;
      const cleared = d.colorAttachments.map((a) => a.loadOp === 'clear');
      this.jobs.push(() => {
        log.push(s);
        targets.forEach((t, i) => {
          use(t.texture);
          if (cleared[i]) t.texture.value = 0;
        });
      });
      return new Pass(this.jobs, d.label ?? '', targets);
    }
    beginComputePass(d: { label?: string } = {}) {
      return new Pass(this.jobs, d.label ?? 'compute');
    }
    copyBufferToBuffer(from: GPUBuffer, a: number, to: GPUBuffer, b: number, n: number) {
      this.jobs.push(() => {
        use(from);
        use(to);
        to.data.set(from.data.slice(a / 4, (a + n) / 4), b / 4);
      });
    }
    copyBufferToTexture({ buffer, ...layout }: { buffer: GPUBuffer } & Layout, to: To, size: readonly number[]) {
      if (layout.bytesPerRow % 256 !== 0) throw new Error('rows of a copy begin at multiples of 256');
      const into = { ...to };
      this.jobs.push(() => {
        use(buffer);
        fill(into, new Uint8Array(buffer.data.buffer), layout, size);
      });
    }
    copyTextureToTexture(from: { texture: GPUTexture; origin?: { x: number } }, to: { texture: GPUTexture }, size: { width: number }) {
      const [a, b, s] = [from.texture, to.texture, `copy ${from.origin?.x} ${size.width}`];
      this.jobs.push(() => {
        use(a);
        use(b);
        b.value = a.value;
        log.push(s);
      });
    }
    finish() {
      encoders += 1;
      return { jobs: this.jobs };
    }
  }
  const errors: ((e: unknown) => void)[] = [];
  const device = {
    queue: {
      submit: (list: Iterable<{ jobs: Job[] }>) => {
        submits += 1;
        for (const { jobs } of list) for (const j of jobs.splice(0)) j();
      },
      writeBuffer: (b: GPUBuffer, at: number, data: ArrayBuffer | ArrayBufferView, from = 0, count?: number) => {
        use(b);
        const each = (data as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1;
        const bytes = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
        new Uint8Array(b.data.buffer).set(bytes.subarray(from * each, count === undefined ? undefined : (from + count) * each), at);
      },
      writeTexture: (to: To, data: Uint8Array, layout: Layout, size: readonly number[]) => fill(to, data, layout, size),
      onSubmittedWorkDone: () => Promise.resolve(log.length),
    },
    createCommandEncoder: (_?: { label?: string }): Encoder => new Encoder(),
    createBuffer: (d: { label: string; size: number }): GPUBuffer => new GPUBuffer(d.label, d.size),
    addEventListener: (_: string, l: (e: unknown) => void) => void errors.push(l),
  };
  const classes = { GPUBuffer, GPUTexture, GPUQuerySet, GPUCanvasContext } as unknown as SharedClasses;
  const renderer = { backend: { isWebGPUBackend: true, device } };
  const shared = shareEncoder(renderer, search, classes, () => clock.t);
  return {
    log, clock, device, shared, renderer, canvas: new GPUCanvasContext(),
    buffer: (name: string) => new GPUBuffer(name),
    texture: (name: string, format?: string) => new GPUTexture(name, format),
    counts: () => sharedEncoderCounts(renderer),
    made: () => ({ encoders, submits }),
    fail: () => errors.forEach((l) => l({ error: { message: 'bad' } })),
    /** What the page does after this is another task: the canvas is shown before it. */
    async nextTask() {
      await Promise.resolve();
      task += 1;
    },
  };
}
type Card = ReturnType<typeof card>;
type Buffer = ReturnType<Card['buffer']>;
type Texture = ReturnType<Card['texture']>;

const words = (...n: Words): Uint32Array<ArrayBuffer> => new Uint32Array(n);

/** Record one pass that draws once with `reads`, `within` running while it is open, and submit it. */
function pass(c: Card, label: string, reads: (Buffer | Texture)[], to: Texture, within: () => void = () => undefined, loadOp = 'load'): void {
  const e = c.device.createCommandEncoder({ label });
  const p = e.beginRenderPass({ label, colorAttachments: [{ view: to.createView(), loadOp }] });
  p.setPipeline({ name: 'p' });
  p.setBindGroup(0, { reads: reads.map((r) => ('data' in r ? { buffer: r, at: 0 } : r)) });
  within();
  p.draw(3);
  p.end();
  c.device.queue.submit([e.finish()]);
}

/** A program of everything a page asks of its queue, the same for each `seed`; ends with what all of it left behind. */
async function program(c: Card, seed: number): Promise<string[]> {
  const random = mulberry32(seed);
  const roll = (n: number): number => Math.floor(random() * n);
  const buffers = Array.from({ length: 5 }, (_, i) => c.buffer(`b${i}`));
  const textures = Array.from({ length: 4 }, (_, i) => c.texture(`t${i}`));
  const any = <T>(l: readonly T[]): T => l[roll(l.length)]!;
  const reads: Promise<unknown>[] = [];
  // (three hands the same objects to call after call.)
  const place = { texture: textures[0]!, origin: { x: 0 } };
  const size = { width: 0 };
  const attachment = { view: textures[0]!.createView(), loadOp: 'load', clearValue: { r: 0 } };
  const descriptor = { label: '', colorAttachments: [attachment], timestampWrites: { beginningOfPassWriteIndex: 0 } };
  const at = new Uint32Array(3);
  const group = () => ({ reads: Array.from({ length: 1 + roll(3) }, () => (roll(3) === 0 ? any(textures) : { buffer: any(buffers), at: roll(8) })) });
  const write = (): void => {
    const b = any(buffers);
    const from = roll(4);
    const n = 1 + roll(3);
    const first = 4 * roll(8);
    const kind = roll(4);
    if (kind === 0) c.device.queue.writeBuffer(b, first, new Float32Array(Array.from({ length: 8 }, () => roll(1000))), from, n);
    else if (kind === 1) c.device.queue.writeBuffer(b, first, words(...Array.from({ length: 8 }, () => roll(1000))).buffer, from * 4, n * 4);
    else if (kind === 2) c.device.queue.writeBuffer(b, first, words(...Array.from({ length: 8 }, () => roll(1000))), from, n);
    else c.device.queue.writeBuffer(b, first, new Float32Array(Array.from({ length: 5 }, () => roll(1000))), from);
  };
  const steps = (depth: number, n: number): void => {
    for (let i = 0; i < n; i += 1) step(depth);
  };
  const record = (depth: number, compute: boolean): void => {
    const name = `${compute ? 'c' : 'r'}${roll(6)}`;
    const e = c.device.createCommandEncoder({ label: name });
    const begin = (loadOp: string) => {
      attachment.view = any(textures).createView();
      attachment.loadOp = loadOp;
      attachment.clearValue.r = roll(9);
      descriptor.label = name;
      descriptor.timestampWrites.beginningOfPassWriteIndex = roll(50);
      return compute ? e.beginComputePass({ label: name }) : e.beginRenderPass(descriptor);
    };
    let p = begin(any(['load', 'clear']));
    for (let i = roll(5); i >= 0; i -= 1) {
      if (roll(3) === 0) p.setPipeline({ name: `p${roll(4)}` });
      if (roll(2) === 0) p.setBindGroup(roll(4), group());
      else {
        at[1] = roll(8);
        p.setBindGroup(roll(4), { reads: [{ buffer: any(buffers), at: 0 }] }, at, 1, 1);
      }
      if (depth < 3 && roll(3) === 0) steps(depth + 1, 1 + roll(3));
      if (compute) roll(2) === 0 ? p.dispatchWorkgroups(1 + roll(4)) : p.dispatchWorkgroupsIndirect(any(buffers), roll(8));
      else {
        const what = roll(8);
        if (what === 0) p.drawIndexed(3, 1, roll(5), 0, 0);
        else if (what === 1) p.drawIndirect(any(buffers), roll(8));
        else if (what === 2) p.drawIndexedIndirect(any(buffers), roll(8));
        else if (what === 3) p.executeBundles([{ name: 'x', group: group() }, { name: 'y', group: group() }].slice(roll(2)));
        else if (what === 4) p.setBlendConstant({ r: roll(9) });
        else {
          p.setVertexBuffer(roll(2), any(buffers), roll(8));
          p.setIndexBuffer(any(buffers), 'uint32', roll(8));
          p.draw(3, 1, roll(5), 0);
        }
      }
      if (compute || roll(4) !== 0) continue;
      // A copy out of what was drawn so far, and the pass goes on.
      p.end();
      place.texture = any(textures);
      place.origin.x = roll(90);
      size.width = roll(90);
      e.copyTextureToTexture(place, { texture: any(textures.filter((t) => t !== place.texture)) }, size);
      place.origin.x = -1;
      size.width = -1;
      p = begin('load');
    }
    p.end();
    if (roll(4) === 0) {
      const [a, b] = [any(buffers), roll(4)];
      e.copyBufferToBuffer(a, 0, any(buffers.filter((x) => x !== a)), 4 * b, 8);
    }
    c.device.queue.submit([e.finish()]);
  };
  const step = (depth: number): void => {
    c.clock.t += roll(4) / 4;
    const what = roll(24);
    if (what < 9) write();
    else if (what < 18) record(depth, roll(3) === 0);
    else if (what === 18) c.device.queue.writeTexture({ texture: any(textures) }, new Uint8Array([roll(200)]), { bytesPerRow: 1 }, [1, 1, 1]);
    else if (what === 19) {
      const read = c.buffer('read');
      const e = c.device.createCommandEncoder({ label: 'read' });
      e.copyBufferToBuffer(any(buffers), 0, read, 0, 16);
      c.device.queue.submit([e.finish()]);
      reads.push(read.mapAsync());
    } else if (what === 20 && depth === 0) {
      // (Nothing that is open now may use what goes.)
      const i = roll(5);
      const was = buffers[i]!;
      buffers[i] = c.buffer(`b${i}`);
      c.device.queue.writeBuffer(buffers[i]!, 0, words(roll(100), roll(100)));
      was.destroy();
    } else if (what === 21 && depth === 0) pass(c, 'screen', [any(buffers), any(textures)], c.canvas.getCurrentTexture());
    else write();
  };
  for (let frame = 0; frame < 4; frame += 1) {
    steps(0, 12);
    await c.nextTask();
  }
  const found = await Promise.all(reads);
  return [...c.log, ...found.map((f) => `read ${String(f)}`), ...buffers.map((b) => `${b.name} ${[...b.data].join()}`), ...textures.map((t) => `${t.name} ${t.value}`)];
}

describe('passes that share encoders', () => {
  it('leave every draw what it would find if each pass had an encoder of its own', async () => {
    let fewer = 0;
    for (let seed = 1; seed <= 250; seed += 1) {
      const [apart, together] = [card('?sharedEncoder=off'), card('')];
      expect([apart.shared, together.shared]).toEqual([false, true]);
      expect(await program(together, seed * 7919), `program ${seed}`).toEqual(await program(apart, seed * 7919));
      fewer += together.made().encoders / apart.made().encoders;
      expect(together.made().submits).toBeLessThanOrEqual(apart.made().submits);
    }
    expect(fewer / 250).toBeLessThan(0.6);
  });

  it('are one encoder for a frame of passes in one another and the writes between them', async () => {
    const c = card('');
    const [camera, copies] = [c.buffer('camera'), c.buffer('copies')];
    const [shadow, colour, half] = [c.texture('shadow'), c.texture('colour'), c.texture('half')];
    c.device.queue.writeBuffer(camera, 0, words(1));
    pass(c, 'lamp', [camera], shadow);
    c.device.queue.writeBuffer(camera, 0, words(2));
    pass(c, 'scene', [camera, copies, shadow], colour, () => {
      c.device.queue.writeBuffer(copies, 0, words(7));
      pass(c, 'sun', [copies], shadow);
      c.device.queue.writeBuffer(copies, 0, words(8));
    });
    pass(c, 'half', [colour], half);
    expect(c.log).toEqual([]);
    await c.nextTask();
    expect(c.log.filter((l) => l.includes('draw')).map((l) => l.replace(/[\d]{3,}/g, '#'))).toEqual(['lamp: p draw 3,1,0,0 [1]', 'sun: p draw 3,1,0,0 [7]', 'scene: p draw 3,1,0,0 [2,8,#]', 'half: p draw 3,1,0,0 [#]']);
    expect(c.made()).toEqual({ encoders: 1, submits: 1 });
    expect(c.counts()).toMatchObject({ asked: 4, encoders: 1, sent: 1, copies: 4, bytes: 16, why: { done: 1 } });
  });

  it('go to the card at once with what draws on a canvas, and with the first that comes after they waited', () => {
    const c = card('');
    const t = c.texture('t');
    pass(c, 'a', [], t);
    pass(c, 'screen', [t], c.canvas.getCurrentTexture());
    expect(c.made().submits).toBe(1);
    pass(c, 'b', [], t);
    c.clock.t = 1.9;
    pass(c, 'c', [], t);
    expect(c.made().submits).toBe(1);
    c.clock.t = 2.1;
    pass(c, 'd', [], t);
    expect(c.made()).toEqual({ encoders: 2, submits: 2 });
    expect(c.counts()!.why).toEqual({ canvas: 1, waited: 1 });
  });

  it('go before a buffer is read or a compressed texture written, and what is destroyed goes after them', async () => {
    const c = card('');
    const [t, b] = [c.texture('t', 'bc7-rgba-unorm'), c.buffer('b')];
    pass(c, 'a', [b], t);
    b.destroy();
    expect(b.gone).toBe(false);
    c.device.queue.writeTexture({ texture: t }, new Uint8Array([9]), { bytesPerRow: 1 }, [1, 1, 1]);
    expect([b.gone, c.log.length, t.value]).toEqual([true, 3, 9]);
    pass(c, 'b', [], t);
    void c.buffer('read').mapAsync();
    expect(c.log).toHaveLength(6);
    pass(c, 'c', [], t);
    expect(await c.device.queue.onSubmittedWorkDone()).toBe(9);
    expect(c.counts()!.why).toEqual({ writeTexture: 1, mapAsync: 1, onSubmittedWorkDone: 1 });
  });

  it('leave a pass of very many draws an encoder of its own, which the rest goes before', async () => {
    const c = card('');
    const [t, b] = [c.texture('t'), c.buffer('b')];
    const frame = async (draws: number): Promise<string[]> => {
      const from = c.log.length;
      const before = c.made().encoders;
      c.device.queue.writeBuffer(b, 0, words(1));
      pass(c, 'first', [b], t);
      const e = c.device.createCommandEncoder({ label: 'scene' });
      const p = e.beginRenderPass({ label: 'scene', colorAttachments: [{ view: t.createView(), loadOp: 'load' }] });
      p.setBindGroup(0, { reads: [{ buffer: b, at: 0 }] });
      c.device.queue.writeBuffer(b, 0, words(2));
      pass(c, 'within', [b], t);
      for (let i = 0; i < draws; i += 1) p.draw(i);
      c.device.queue.writeBuffer(b, 0, words(3));
      p.end();
      c.device.queue.submit([e.finish()]);
      pass(c, 'last', [b], t);
      await c.nextTask();
      return [...new Set(c.log.slice(from).filter((l) => l.includes('draw')).map((l) => `${l.split(':')[0]} ${l.split('[')[1]}`)), `${c.made().encoders - before} encoders`];
    };
    const order = ['first 1]', 'within 2]', 'scene 3]', 'last 3]'];
    expect(await frame(1000)).toEqual([...order, '1 encoders']);
    // What there was before it, what is drawn within it, itself, what follows.
    expect(await frame(1000)).toEqual([...order, '4 encoders']);
    // It is looked at again after a while.
    for (let i = 0; i < 127; i += 1) await frame(1);
    expect(await frame(1)).toEqual([...order, '1 encoders']);
    expect(await frame(1)).toEqual([...order, '1 encoders']);
  });

  it('take small writes to textures along, each where it belongs and in its turn', async () => {
    const roll = ((r) => (n: number) => Math.floor(r() * n))(mulberry32(11));
    const [apart, together] = [card('?sharedEncoder=off'), card('')];
    const written = [apart, together].map((c) => ({ c, t: c.texture('bricks'), to: { texture: null as unknown, origin: [0, 0, 0] } }));
    for (let i = 0; i < 400; i += 1) {
      const [width, height, depth] = [1 + roll(i % 7 === 0 ? 700 : 40), 1 + roll(9), 1 + roll(9)];
      const [offset, more, below] = [roll(3) * 4, roll(3), roll(2)];
      const layout = { offset, bytesPerRow: width + more, rowsPerImage: height + below };
      const data = new Uint8Array(offset + layout.bytesPerRow * layout.rowsPerImage * depth).map(() => roll(256));
      const origin = [roll(100), roll(20), roll(20)];
      for (const { c, t, to } of written) {
        // (The caller's own object, used again for the next.)
        Object.assign(to, { texture: t, origin });
        c.device.queue.writeTexture(to as never, data, layout, [width, height, depth]);
        to.texture = null;
      }
    }
    expect(together.made().submits).toBeLessThan(20);
    await together.nextTask();
    expect(new Map([...written[1]!.t.texels].sort())).toEqual(new Map([...written[0]!.t.texels].sort()));
    expect(together.counts()!.texels).toBeGreaterThan(390);
  });

  it('leave a write to a texture that is large, or whose rows are not all there, to the queue', () => {
    const c = card('');
    const t = c.texture('t');
    c.device.queue.writeTexture({ texture: t }, new Uint8Array(300 * 300).fill(3), { bytesPerRow: 300 }, [300, 300, 1]);
    c.device.queue.writeTexture({ texture: t }, new Uint8Array(15).fill(4), { bytesPerRow: 10 }, [5, 2, 1]);
    expect([t.value, t.texels.get('299,299,0'), c.counts()!.texels]).toEqual([4, 3, 0]);
  });

  it('batches 256-byte-aligned texture writes between 64 KB and 128 KB into the shared encoder', async () => {
    const c = card('');
    const t = c.texture('light-index');
    const row = 9216;
    const rows = 10;
    const data = new Uint8Array(row * rows);
    for (let i = 0; i < data.length; i += 1) data[i] = (i * 31 + 7) & 0xff;
    c.device.queue.writeTexture({ texture: t }, data, { bytesPerRow: row }, [row, rows, 1]);
    expect(c.counts()!.why.writeTexture).toBeUndefined();
    expect(c.counts()!.texels).toBe(1);
    expect(c.counts()!.bytes).toBe(row * rows);
    await c.nextTask();
    expect(t.texels.get('0,0,0')).toBe(data[0]);
    expect(t.texels.get(`${row - 1},${rows - 1},0`)).toBe(data[data.length - 1]);
  });

  it('take on more writes than there is room for, and have room for them from then on', async () => {
    const c = card('');
    const t = c.texture('t');
    const big = c.device.createBuffer({ label: 'big', size: 1 << 20 });
    const data = new Uint32Array(1 << 17).map((_, i) => i);
    for (const why of [{ room: 1, done: 1 }, { room: 2, done: 2 }, { room: 2, done: 3 }]) {
      pass(c, 'a', [big], t);
      c.device.queue.writeBuffer(big, 0, data);
      c.device.queue.writeBuffer(big, data.byteLength, data);
      pass(c, 'b', [big], t);
      await c.nextTask();
      expect(c.counts()!.why).toEqual(why);
      expect([big.data[5], big.data[(1 << 17) + 7], big.data[(1 << 18) - 1]]).toEqual([5, 7, (1 << 17) - 1]);
      big.data.fill(0);
    }
  });

  it('have an encoder each again after an error', () => {
    const c = card('');
    const t = c.texture('t');
    pass(c, 'a', [], t);
    c.fail();
    pass(c, 'b', [], t);
    pass(c, 'c', [], t);
    expect(c.made()).toEqual({ encoders: 3, submits: 3 });
    expect(c.counts()).toMatchObject({ failed: 'bad', why: { failed: 3 } });
  });

  it('coalesces pre-pass small buffer writes into the first encoder upload', async () => {
    const c = card('');
    const [a, b] = [c.buffer('a'), c.buffer('b')];
    const t = c.texture('t');
    c.device.queue.writeBuffer(a, 0, words(11, 22));
    c.device.queue.writeBuffer(b, 4, words(33, 44, 55), 1, 2);
    c.device.queue.writeBuffer(a, 8, new Uint8Array(new Uint32Array([0, 66, 77, 0]).buffer), 4, 8);
    expect([...a.data.slice(0, 4), ...b.data.slice(0, 4)]).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    pass(c, 'p0', [a, b], t);
    await c.nextTask();
    expect([...a.data.slice(0, 4), ...b.data.slice(0, 3)]).toEqual([11, 22, 66, 77, 0, 44, 55]);
    expect(c.made()).toEqual({ encoders: 1, submits: 1 });
    expect(c.counts()).toMatchObject({ copies: 3, bytes: 24, why: { done: 1 } });
  });

  it('flushes write-only microtasks directly without creating an encoder or submit', async () => {
    const c = card('');
    const a = c.buffer('a');
    c.device.queue.writeBuffer(a, 0, words(5, 6));
    c.device.queue.writeBuffer(a, 8, words(7, 8));
    expect([...a.data.slice(0, 4)]).toEqual([0, 0, 0, 0]);
    await c.nextTask();
    expect([...a.data.slice(0, 4)]).toEqual([5, 6, 7, 8]);
    expect(c.made()).toEqual({ encoders: 0, submits: 0 });
    expect(c.counts()).toMatchObject({ copies: 0, bytes: 0, sent: 0 });
  });

  it('preserves FIFO order across staged writes and large direct writes, destroy, or mapAsync', async () => {
    const c = card('');
    const big = c.device.createBuffer({ label: 'big', size: 1 << 19 });
    c.device.queue.writeBuffer(big, 0, words(1, 2));
    const large = new Uint32Array((1 << 16) + 1).fill(9);
    large[0] = 3;
    c.device.queue.writeBuffer(big, 0, large);
    expect([big.data[0], big.data[1]]).toEqual([3, 9]);

    const dying = c.buffer('dying');
    c.device.queue.writeBuffer(dying, 0, words(42));
    dying.destroy();
    expect(dying.gone).toBe(false);
    await c.nextTask();
    expect([dying.gone, dying.data[0]]).toEqual([true, 42]);

    const read = c.buffer('read');
    c.device.queue.writeBuffer(read, 0, words(99));
    const seen = await read.mapAsync();
    expect(seen.startsWith('99,')).toBe(true);
    expect(c.made()).toEqual({ encoders: 0, submits: 0 });
  });

  it('counts pending buffer bytes accurately when a texture write opens the encoder', async () => {
    const c = card('');
    const a = c.buffer('a');
    const t = c.texture('t');
    c.device.queue.writeBuffer(a, 0, words(1, 2));
    c.device.queue.writeTexture({ texture: t }, new Uint8Array([7, 8, 9]), { bytesPerRow: 3 }, [3, 1, 1]);
    await c.nextTask();
    expect([a.data[0], a.data[1], t.value]).toEqual([1, 2, 7]);
    expect(c.counts()).toMatchObject({ copies: 1, texels: 1, bytes: 11, why: { done: 1 } });
  });

  it('are left alone where the page says so, and where the browser has no such classes', () => {
    const c = card('?sharedEncoder=off');
    pass(c, 'a', [], c.texture('t'));
    expect([c.shared, c.log.length, c.counts()]).toEqual([false, 3, null]);
    expect(shareEncoder(c.renderer, '', {})).toBe(false);
    expect(shareEncoder({ backend: { isWebGPUBackend: false } }, '')).toBe(false);
  });
});
