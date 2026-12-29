/**
 * The frame's work for the graphics card, handed over in a few lists instead of one per pass.
 *
 * three finishes a command buffer for every pass, every group of compute steps and every copy, and submits each by
 * itself. Each submit costs the browser's graphics process a hand-over to the driver, however little is in it. A
 * submit here waits for those after it, and they go in one call, in the order they were asked for.
 *
 * What is sent at once must not overtake what waits. A buffer written through the queue would change under the waiting
 * commands that use it, so those go first; every buffer therefore carries the time commands last used it, and a write
 * to one that no waiting command uses passes by. A texture written, a buffer read, anything destroyed, an error scope
 * and the page's own question whether the card is done send all that waits first.
 *
 * What waits goes at the latest when the running task ends (a microtask), and commands that draw to the canvas go at
 * once: the page may copy or resize the canvas right after drawing.
 *
 * One bad command buffer spoils all those submitted with it, so after the first error the device reports everything is
 * submitted by itself again.
 */

/** The page flag that joins the submits (`?joinSubmits=on`). Without it every command buffer is submitted by itself: joining is not measured faster yet. */
export const JOIN_SUBMITS_URL_PARAM = 'joinSubmits';

type Fn = (this: object, ...a: never[]) => unknown;
type Methods = Record<string, Fn | undefined>;

interface GpuBuffer {
  /** The time commands were last recorded that use it. */
  tlUsed?: number;
}
/** What names buffers: a bind group, a render bundle, and the encoder that records one. */
interface Names {
  tlBuffers?: GpuBuffer[];
}
/** The canvas's texture, a view of it, and commands that draw on it. */
interface OnCanvas {
  tlCanvas?: boolean;
}
/** A command encoder and what it finishes: the time its recording began. */
interface Recorded extends OnCanvas {
  tlFrom?: number;
}
interface Attachment {
  readonly view?: OnCanvas;
  readonly resolveTarget?: OnCanvas;
}
interface Queue {
  submit(list: Iterable<Recorded>): void;
  writeBuffer(buffer: GpuBuffer, ...rest: unknown[]): void;
  writeTexture(...a: unknown[]): void;
  copyExternalImageToTexture?(...a: unknown[]): void;
  onSubmittedWorkDone(): Promise<unknown>;
}
export interface JoinableDevice {
  readonly queue: Queue;
  createCommandEncoder(d?: object): Recorded;
  createBindGroup(d: { entries: Iterable<{ resource: unknown }> }): Names;
  pushErrorScope?(filter: string): void;
  popErrorScope?(): Promise<unknown>;
  addEventListener?(type: string, listener: () => void): void;
}

/** The page's WebGPU classes, whose methods tell what commands use. */
const CLASSES = ['GPUBuffer', 'GPUTexture', 'GPUQuerySet', 'GPUCommandEncoder', 'GPURenderPassEncoder', 'GPUComputePassEncoder', 'GPURenderBundleEncoder', 'GPUCanvasContext'] as const;
type Classes = Record<(typeof CLASSES)[number], { readonly prototype: object }>;

/** Goes up whenever waiting commands are sent: what was recorded before is told from what comes after. */
let time = 1;
/** The devices of this page with commands waiting. */
const waiting = new Set<JoinedSubmits>();
let taskEnd = false;

const sendAll = (): void => {
  for (const j of waiting) j.send();
};

function atTaskEnd(): void {
  if (taskEnd) return;
  taskEnd = true;
  queueMicrotask(() => {
    taskEnd = false;
    sendAll();
  });
}

/** Stands for the buffers of a bind group or bundle made before the page was prepared: any buffer may be one of them. */
const ANY: GpuBuffer = { tlUsed: 0 };

function use(names: Names | null | undefined): void {
  if (names === null || names === undefined) return;
  if (names.tlBuffers === undefined) ANY.tlUsed = time;
  else for (const b of names.tlBuffers) b.tlUsed = time;
}

/** Replace a method; `before` sees its arguments first. */
function first(of: object, name: string, before: (this: object, ...a: unknown[]) => void): void {
  const methods = of as Methods;
  const was = methods[name];
  if (was === undefined) return;
  methods[name] = function (this: object, ...a: unknown[]) {
    before.apply(this, a);
    return was.apply(this, a as never[]);
  } as Fn;
}

/** `first` for what a pass calls thousands of times a frame: no list of arguments is made for the usual calls. */
function firstOften(of: object, name: string, before: (this: object, a: never, b: never) => void): void {
  const methods = of as Record<string, (this: object, ...a: unknown[]) => void>;
  const was = methods[name]!;
  methods[name] = function (this: object, a: unknown, b: unknown, c: unknown) {
    before.call(this, a as never, b as never);
    // A browser reads an argument that is there and undefined otherwise than one left out in some calls.
    if (arguments.length === 2) was.call(this, a, b);
    else if (arguments.length === 3) was.call(this, a, b, c);
    else was.apply(this, arguments as unknown as unknown[]);
  };
}

const buffersOf = (c: Classes) => (x: unknown): x is GpuBuffer => x instanceof (c.GPUBuffer as unknown as new () => object);

const prepared = new WeakSet<object>();

/** Have the page's WebGPU classes tell which buffers commands use, and send what waits before what must not pass it. */
function prepare(c: Classes): void {
  if (prepared.has(c.GPUCommandEncoder.prototype)) return;
  prepared.add(c.GPUCommandEncoder.prototype);
  const isBuffer = buffersOf(c);
  const usesBuffer = (x: unknown): void => {
    if (isBuffer(x)) x.tlUsed = time;
  };
  const used = (b: GpuBuffer | null | undefined): void => {
    if (b !== null && b !== undefined) b.tlUsed = time;
  };
  for (const pass of [c.GPURenderPassEncoder.prototype, c.GPUComputePassEncoder.prototype]) firstOften(pass, 'setBindGroup', (_, group: Names | null) => use(group));
  for (const name of ['setIndexBuffer', 'drawIndirect', 'drawIndexedIndirect']) firstOften(c.GPURenderPassEncoder.prototype, name, used);
  firstOften(c.GPURenderPassEncoder.prototype, 'setVertexBuffer', (_, b: GpuBuffer | null) => used(b));
  first(c.GPURenderPassEncoder.prototype, 'executeBundles', (bundles) => {
    for (const b of bundles as Iterable<Names>) use(b);
  });
  first(c.GPUComputePassEncoder.prototype, 'dispatchWorkgroupsIndirect', usesBuffer);

  const bundle = c.GPURenderBundleEncoder.prototype;
  const recorded = (e: object): GpuBuffer[] => ((e as Names).tlBuffers ??= []);
  firstOften(bundle, 'setBindGroup', function (_, group: Names | null) {
    // A group from before the page was prepared leaves the bundle as unknown as it is.
    if (group !== null) recorded(this).push(...(group.tlBuffers ?? [ANY]));
  });
  for (const name of ['setIndexBuffer', 'setVertexBuffer', 'drawIndirect', 'drawIndexedIndirect'])
    first(bundle, name, function (...a) {
      for (const x of a) if (isBuffer(x)) recorded(this).push(x);
    });
  keepOn(bundle, 'finish', (from: Names, to: Names) => void (to.tlBuffers = [...new Set(recorded(from))]));

  const encoder = c.GPUCommandEncoder.prototype;
  for (const name of ['copyBufferToBuffer', 'copyBufferToTexture', 'copyTextureToBuffer', 'clearBuffer', 'resolveQuerySet'])
    first(encoder, name, (...a) => {
      for (const x of a) {
        usesBuffer(x);
        usesBuffer((x as { buffer?: unknown } | null | undefined)?.buffer);
      }
    });
  first(encoder, 'beginRenderPass', function (d) {
    for (const a of (d as { colorAttachments: Iterable<Attachment | null> }).colorAttachments) if (a?.view?.tlCanvas === true || a?.resolveTarget?.tlCanvas === true) (this as OnCanvas).tlCanvas = true;
  });
  keepOn(encoder, 'finish', (from: Recorded, to: Recorded) => {
    to.tlFrom = from.tlFrom;
    if (from.tlCanvas === true) to.tlCanvas = true;
  });

  first(c.GPUBuffer.prototype, 'mapAsync', sendAll);
  for (const k of ['GPUBuffer', 'GPUTexture', 'GPUQuerySet'] as const) first(c[k].prototype, 'destroy', sendAll);
  keepOn(c.GPUCanvasContext.prototype, 'getCurrentTexture', (_, texture: OnCanvas) => void (texture.tlCanvas = true));
  keepOn(c.GPUTexture.prototype, 'createView', (texture: OnCanvas, view: OnCanvas) => {
    if (texture.tlCanvas === true) view.tlCanvas = true;
  });
}

/** What a method makes takes something over from what made it. */
function keepOn<T extends object>(of: object, name: string, hand: (from: T, to: T) => void): void {
  const methods = of as Methods;
  const was = methods[name]!;
  methods[name] = function (this: object, ...a: never[]) {
    const made = was.apply(this, a) as T;
    hand(this as T, made);
    return made;
  } as Fn;
}

class JoinedSubmits {
  private readonly held: Recorded[] = [];
  /** The earliest time a waiting command was recorded. */
  private from = Infinity;
  private failed = false;
  private readonly submit: Queue['submit'];

  constructor(device: JoinableDevice, isBuffer: (x: unknown) => x is GpuBuffer) {
    const { queue } = device;
    this.submit = queue.submit.bind(queue);
    queue.submit = (list) => this.take(list);
    const write = queue.writeBuffer.bind(queue);
    queue.writeBuffer = (buffer, ...rest) => {
      if (this.held.length > 0 && ((buffer.tlUsed ?? 0) >= this.from || ANY.tlUsed! >= this.from)) this.send();
      write(buffer, ...rest);
    };
    const send = (): void => this.send();
    for (const name of ['writeTexture', 'copyExternalImageToTexture', 'onSubmittedWorkDone']) first(queue, name, send);
    for (const name of ['pushErrorScope', 'popErrorScope', 'destroy']) first(device, name, send);
    const begin = device.createCommandEncoder.bind(device);
    device.createCommandEncoder = (d) => {
      const e = begin(d);
      e.tlFrom = time;
      return e;
    };
    const bind = device.createBindGroup.bind(device);
    device.createBindGroup = (d) => {
      const g = bind(d);
      g.tlBuffers = [];
      for (const { resource } of d.entries) {
        const b = (resource as { buffer?: unknown } | null)?.buffer ?? resource;
        if (isBuffer(b)) g.tlBuffers.push(b);
      }
      return g;
    };
    device.addEventListener?.('uncapturederror', () => {
      this.failed = true;
      this.send();
    });
  }

  /** Submitted: wait, or go with all that waits when the canvas is drawn on. */
  private take(list: Iterable<Recorded>): void {
    let now = this.failed;
    for (const c of list) {
      this.held.push(c);
      if (c.tlCanvas === true) now = true;
      this.from = Math.min(this.from, c.tlFrom ?? 0);
    }
    waiting.add(this);
    if (now) this.send();
    else atTaskEnd();
  }

  /** Hand over what waits. */
  send(): void {
    if (this.held.length === 0) return;
    const list = this.held.splice(0);
    this.from = Infinity;
    time += 1;
    waiting.delete(this);
    this.submit(list);
  }
}

/** Join the submits of a renderer's device (WebGPU, in a browser that has its classes; false: nothing was changed). */
export function joinSubmits(renderer: { backend?: { isWebGPUBackend?: boolean; device?: unknown } | null }, search: string, on: object = globalThis): boolean {
  if (renderer.backend?.isWebGPUBackend !== true || new URLSearchParams(search).get(JOIN_SUBMITS_URL_PARAM) !== 'on') return false;
  const classes = on as Partial<Classes>;
  if (!CLASSES.every((k) => typeof classes[k] === 'function')) return false;
  const device = renderer.backend.device as JoinableDevice;
  if (prepared.has(device)) return true;
  prepared.add(device);
  prepare(classes as Classes);
  new JoinedSubmits(device, buffersOf(classes as Classes));
  return true;
}
