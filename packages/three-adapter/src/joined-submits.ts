/**
 * The frame's work for the graphics card, handed over in a few lists instead of one per pass.
 *
 * three finishes a command buffer for every pass, every group of compute steps and every copy, and submits each by
 * itself. Each submit costs the browser's graphics process a hand-over to the driver, however little is in it. A
 * submit here waits for those after it, and they go in one call, in the order they were asked for.
 *
 * What is sent at once must not overtake what waits. A buffer written through the queue would change under the waiting
 * commands that use it, so those go first; every buffer therefore knows whether waiting commands use it, and which part
 * of it, and a write to what none of them uses passes by. A texture written, a buffer read, anything destroyed, an error scope
 * and the page's own question whether the card is done send all that waits first.
 *
 * A card that gets a picture's work only at the picture's end stands idle while the page records it, and showing the
 * picture then waits for the card. So what waits can be given a longest time (`?joinSubmits=2`: ms): the next submit
 * after that takes it along.
 *
 * What waits goes at the latest when the running task ends (a microtask), and commands that draw to the canvas go at
 * once: the page may copy or resize the canvas right after drawing.
 *
 * One bad command buffer spoils all those submitted with it, so after the first error the device reports everything is
 * submitted by itself again.
 */

/** The page flag that joins the submits (`?joinSubmits=on`; a number: and none waits longer than so many ms while others come). Without it every command buffer is submitted by itself: joining is not measured faster yet. */
export const JOIN_SUBMITS_URL_PARAM = 'joinSubmits';

/**
 * `globalThis[JOIN_COUNTS_KEY]`, there with {@link JOIN_SUBMITS_URL_PARAM}: how often the page asked for a submit and
 * how many were made since the start, and what sent them. What joins well on one computer may not on another.
 */
export const JOIN_COUNTS_KEY = '__tlJoin';

export interface JoinCounts {
  /** Submits asked for, and submits made. */
  asked: number;
  sent: number;
  /** The first error the device reported (null: none): since then nothing is joined. */
  failed: string | null;
  /** Submits by what sent them: the name of the call, `task` (it ended), `canvas`, `waited` (its longest time), `failed`. */
  readonly why: Record<string, number>;
  /** The writes among them by the buffer's label; `any `: some waiting command uses buffers nobody knows. */
  readonly writes: Record<string, number>;
}

type Fn = (this: object, ...a: never[]) => unknown;
type Methods = Record<string, Fn | undefined>;

/** The run of waiting commands something is used by (runs are counted; one that was sent is never named again). */
interface Used {
  tlRun?: number;
}
interface GpuBuffer extends Used {
  readonly label?: string;
  readonly size: number;
  /** The same for each {@link UNIT} of it, where bind groups name parts of it. */
  tlUnits?: Uint32Array;
}
/** What a bind group names of a buffer: all of it, or the units from `first` to before `end`. */
interface Part {
  readonly buffer: GpuBuffer;
  readonly first: number;
  readonly end: number;
}
/** What a bind group names of a buffer from a place on that comes with each `setBindGroup` (bytes). */
interface Moving {
  readonly buffer: GpuBuffer;
  readonly offset: number;
  readonly size: number;
}
/** A bind group or a render bundle, and the encoder that records one. */
interface Names extends Used {
  tlParts?: Part[];
  /** In the order their offsets are given in. */
  tlMoving?: Moving[];
}
/** A bind group layout: the bindings whose offsets come with the call, in order. */
interface Layout {
  tlMoving?: number[];
}
/** The canvas's texture, a view of it, and commands that draw on it. */
interface OnCanvas {
  tlCanvas?: boolean;
}
/** A command encoder, the passes it begins and what it finishes: all that is used by what they record. */
interface Recorded extends OnCanvas {
  tlUses?: (GpuBuffer | Names | Part)[];
}
interface Attachment {
  readonly view?: OnCanvas;
  readonly resolveTarget?: OnCanvas;
}
interface Queue {
  submit(list: Iterable<Recorded>): void;
  writeBuffer(buffer: GpuBuffer, at: number, data: ArrayBuffer | ArrayBufferView, from?: number, count?: number): void;
  writeTexture(...a: unknown[]): void;
  copyExternalImageToTexture?(...a: unknown[]): void;
  onSubmittedWorkDone(): Promise<unknown>;
}
export interface JoinableDevice {
  readonly queue: Queue;
  createCommandEncoder(d?: object): Recorded;
  createBindGroupLayout?(d: { entries: Iterable<{ binding: number; buffer?: { hasDynamicOffset?: boolean } }> }): Layout;
  createBindGroup(d: { layout?: Layout; entries: Iterable<{ binding?: number; resource: unknown }> }): Names;
  pushErrorScope?(filter: string): void;
  popErrorScope?(): Promise<unknown>;
  addEventListener?(type: string, listener: (e?: unknown) => void): void;
}

/** The page's WebGPU classes, whose methods tell what commands use. */
const CLASSES = ['GPUBuffer', 'GPUTexture', 'GPUQuerySet', 'GPUCommandEncoder', 'GPURenderPassEncoder', 'GPUComputePassEncoder', 'GPURenderBundleEncoder', 'GPUCanvasContext'] as const;
type Classes = Record<(typeof CLASSES)[number], { readonly prototype: object }>;

/** Bytes: where a bind group's part of a buffer may begin. */
const UNIT = 256;

/** The run commands join now. */
let run = 1;
/** The devices of this page with commands waiting. */
const waiting = new Set<JoinedSubmits>();
let taskEnd = false;

const sendAll = (why: string): void => {
  for (const j of waiting) j.send(why);
};
const count = (of: Record<string, number>, name: string): void => void (of[name] = (of[name] ?? 0) + 1);

function atTaskEnd(): void {
  if (taskEnd) return;
  taskEnd = true;
  queueMicrotask(() => {
    taskEnd = false;
    sendAll('task');
  });
}

/** Stands for the buffers of a bind group or bundle made before the page was prepared: any buffer may be one of them. */
const ANY: GpuBuffer = { size: 0 };
const ANY_PART: Part = { buffer: ANY, first: 0, end: Infinity };

function usePart({ buffer, first, end }: Part): void {
  if (end === Infinity) buffer.tlRun = run;
  else (buffer.tlUnits ??= new Uint32Array(Math.ceil(buffer.size / UNIT))).fill(run, first, end);
}

/** Commands of this run use `it`. */
function use(it: GpuBuffer | Names | Part): void {
  if ('end' in it) {
    usePart(it);
    return;
  }
  if (it.tlRun === run) return;
  it.tlRun = run;
  const parts = (it as Names).tlParts;
  if (parts !== undefined) for (const p of parts) usePart(p);
}

/** The part of `size` bytes (undefined: to its end) from `offset` on. */
function partOf(buffer: GpuBuffer, offset: number, size: number | undefined): Part {
  if (offset === 0 && (size === undefined || size >= buffer.size)) return { buffer, first: 0, end: Infinity };
  return { buffer, first: Math.floor(offset / UNIT), end: Math.ceil((offset + (size ?? buffer.size - offset)) / UNIT) };
}

/** Tell `to` the parts of `group` whose places come with the call: `offsets` from `start` on. */
function moved(to: Part[] | Recorded['tlUses'], group: Names, offsets: ArrayLike<number> | undefined, start = 0): void {
  if (to === undefined || offsets === undefined || offsets.length === 0) return;
  // (Of a layout from before the page was prepared it is not known which they are.)
  if (group.tlMoving === undefined) to.push(ANY_PART);
  else for (let i = 0; i < group.tlMoving.length; i += 1) to.push(partOf(group.tlMoving[i]!.buffer, group.tlMoving[i]!.offset + offsets[start + i]!, group.tlMoving[i]!.size));
}

/** Whether commands of this run use one of `bytes` bytes of `buffer` from `at` on. */
function inUse(buffer: GpuBuffer, at: number, bytes: number): boolean {
  if (buffer.tlRun === run || ANY.tlRun === run) return true;
  const units = buffer.tlUnits;
  if (units === undefined) return false;
  const end = Math.ceil((at + bytes) / UNIT);
  for (let i = Math.floor(at / UNIT); i < end; i += 1) if (units[i] === run) return true;
  return false;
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
function firstOften(of: object, name: string, before: (this: object, a: never, b: never, c: never, d: never) => void): void {
  const methods = of as Record<string, (this: object, ...a: unknown[]) => void>;
  const was = methods[name]!;
  methods[name] = function (this: object, a: unknown, b: unknown, c: unknown, d: unknown) {
    before.call(this, a as never, b as never, c as never, d as never);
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
  /** What `by` (a pass, a command encoder) records uses `it`. */
  const note = (by: object, it: GpuBuffer | Names | null | undefined): void => {
    if (it !== null && it !== undefined) (by as Recorded).tlUses?.push(it);
  };
  const noteGroup = function (this: object, _: unknown, group: Names | null, offsets?: ArrayLike<number>, start?: number): void {
    if (group === null || group === undefined) return;
    group.tlParts ??= [ANY_PART];
    note(this, group);
    moved((this as Recorded).tlUses, group, offsets, start);
  };
  const noteFirst = function (this: object, b: GpuBuffer): void {
    note(this, b);
  };
  const pass = c.GPURenderPassEncoder.prototype;
  firstOften(pass, 'setBindGroup', noteGroup);
  firstOften(pass, 'setVertexBuffer', function (_, b: GpuBuffer | null) {
    note(this, b);
  });
  for (const name of ['setIndexBuffer', 'drawIndirect', 'drawIndexedIndirect']) firstOften(pass, name, noteFirst);
  // (Many draws in one call: where the browser has it, with a second buffer that may say how many.)
  for (const name of ['multiDrawIndirect', 'multiDrawIndexedIndirect'])
    first(pass, name, function (...a) {
      for (const x of a) if (isBuffer(x)) note(this, x);
    });
  first(pass, 'executeBundles', function (bundles) {
    for (const b of bundles as Iterable<Names>) noteGroup.call(this, 0, b);
  });
  const compute = c.GPUComputePassEncoder.prototype;
  firstOften(compute, 'setBindGroup', noteGroup);
  firstOften(compute, 'dispatchWorkgroupsIndirect', noteFirst);

  const bundle = c.GPURenderBundleEncoder.prototype;
  const recorded = (e: object): Part[] => ((e as Names).tlParts ??= []);
  firstOften(bundle, 'setBindGroup', function (_, group: Names | null, offsets?: ArrayLike<number>, start?: number) {
    if (group === null) return;
    recorded(this).push(...(group.tlParts ?? [ANY_PART]));
    moved(recorded(this), group, offsets, start);
  });
  for (const name of ['setIndexBuffer', 'setVertexBuffer', 'drawIndirect', 'drawIndexedIndirect', 'multiDrawIndirect', 'multiDrawIndexedIndirect'])
    first(bundle, name, function (...a) {
      for (const x of a) if (isBuffer(x)) recorded(this).push({ buffer: x, first: 0, end: Infinity });
    });
  keepOn(bundle, 'finish', (from: Names, to: Names) => void (to.tlParts = [...new Set(recorded(from))]));

  const encoder = c.GPUCommandEncoder.prototype;
  for (const name of ['copyBufferToBuffer', 'copyBufferToTexture', 'copyTextureToBuffer', 'clearBuffer', 'resolveQuerySet'])
    first(encoder, name, function (...a) {
      for (const x of a) {
        const b = isBuffer(x) ? x : (x as { buffer?: unknown } | null | undefined)?.buffer;
        if (isBuffer(b)) note(this, b);
      }
    });
  first(encoder, 'beginRenderPass', function (d) {
    for (const a of (d as { colorAttachments: Iterable<Attachment | null> }).colorAttachments) if (a?.view?.tlCanvas === true || a?.resolveTarget?.tlCanvas === true) (this as OnCanvas).tlCanvas = true;
  });
  for (const name of ['beginRenderPass', 'beginComputePass']) keepOn(encoder, name, (from: Recorded, to: Recorded) => void (to.tlUses = from.tlUses));
  keepOn(encoder, 'finish', (from: Recorded, to: Recorded) => {
    to.tlUses = from.tlUses;
    if (from.tlCanvas === true) to.tlCanvas = true;
  });

  first(c.GPUBuffer.prototype, 'mapAsync', () => sendAll('mapAsync'));
  for (const k of ['GPUBuffer', 'GPUTexture', 'GPUQuerySet'] as const) first(c[k].prototype, 'destroy', () => sendAll(`destroy ${k}`));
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
  readonly counts: JoinCounts = { asked: 0, sent: 0, failed: null, why: {}, writes: {} };
  private readonly submit: Queue['submit'];

  /** When the first of what waits was asked for. */
  private since = 0;

  constructor(device: JoinableDevice, isBuffer: (x: unknown) => x is GpuBuffer, private readonly longest: number) {
    const { queue } = device;
    this.submit = queue.submit.bind(queue);
    queue.submit = (list) => this.take(list);
    const write = queue.writeBuffer.bind(queue);
    queue.writeBuffer = (buffer, at, data, from = 0, length) => {
      if (this.held.length > 0) {
        const each = (data as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1;
        if (inUse(buffer, at, length === undefined ? data.byteLength - from * each : length * each)) {
          count(this.counts.writes, (ANY.tlRun === run ? 'any ' : '') + (buffer.label ?? ''));
          this.send('writeBuffer');
        }
      }
      if (length === undefined) write(buffer, at, data, from);
      else write(buffer, at, data, from, length);
    };
    for (const name of ['writeTexture', 'copyExternalImageToTexture', 'onSubmittedWorkDone']) first(queue, name, () => this.send(name));
    for (const name of ['pushErrorScope', 'popErrorScope', 'destroy']) first(device, name, () => this.send(name));
    const begin = device.createCommandEncoder.bind(device);
    device.createCommandEncoder = (d) => {
      const e = begin(d);
      e.tlUses = [];
      return e;
    };
    const lay = device.createBindGroupLayout?.bind(device);
    if (lay !== undefined)
      device.createBindGroupLayout = (d) => {
        const l = lay(d);
        l.tlMoving = [...d.entries].filter((e) => e.buffer?.hasDynamicOffset === true).map((e) => e.binding).sort((a, b) => a - b);
        return l;
      };
    const bind = device.createBindGroup.bind(device);
    device.createBindGroup = (d) => {
      const g = bind(d);
      g.tlParts = [];
      const order = d.layout?.tlMoving;
      if (order !== undefined) g.tlMoving = [];
      for (const { binding = -1, resource } of d.entries) {
        const { buffer = resource, offset = 0, size } = (resource ?? {}) as { buffer?: unknown; offset?: number; size?: number };
        if (!isBuffer(buffer)) continue;
        const at = order?.indexOf(binding) ?? -1;
        if (at < 0) g.tlParts.push(partOf(buffer, offset, size));
        else g.tlMoving![at] = { buffer, offset, size: size ?? buffer.size - offset };
      }
      return g;
    };
    device.addEventListener?.('uncapturederror', (e) => {
      this.counts.failed ??= (e as { error?: { message?: string } } | undefined)?.error?.message ?? 'unknown';
      this.send('failed');
    });
  }

  /** Submitted: wait, or go with all that waits when the canvas is drawn on. */
  private take(list: Iterable<Recorded>): void {
    this.counts.asked += 1;
    let now = this.counts.failed === null ? null : 'failed';
    if (this.longest < Infinity) {
      const t = performance.now();
      if (this.held.length === 0) this.since = t;
      else if (t - this.since >= this.longest) now ??= 'waited';
    }
    for (const c of list) {
      this.held.push(c);
      if (c.tlCanvas === true) now ??= 'canvas';
      if (c.tlUses === undefined) use({ tlParts: [ANY_PART] });
      else for (const it of c.tlUses) use(it);
    }
    waiting.add(this);
    if (now !== null) this.send(now);
    else atTaskEnd();
  }

  /** Hand over what waits; `why`: what asks for it. */
  send(why: string): void {
    if (this.held.length === 0) return;
    this.counts.sent += 1;
    count(this.counts.why, why);
    const list = this.held.splice(0);
    run += 1;
    waiting.delete(this);
    this.submit(list);
  }
}

/** Join the submits of a renderer's device (WebGPU, in a browser that has its classes; false: nothing was changed). */
export function joinSubmits(renderer: { backend?: { isWebGPUBackend?: boolean; device?: unknown } | null }, search: string, on: object = globalThis): boolean {
  const flag = new URLSearchParams(search).get(JOIN_SUBMITS_URL_PARAM);
  const longest = flag === 'on' ? Infinity : Number.parseFloat(flag ?? '');
  if (renderer.backend?.isWebGPUBackend !== true || !(longest > 0)) return false;
  const classes = on as Partial<Classes>;
  if (!CLASSES.every((k) => typeof classes[k] === 'function')) return false;
  const device = renderer.backend.device as JoinableDevice;
  if (prepared.has(device)) return true;
  prepared.add(device);
  prepare(classes as Classes);
  Object.assign(on, { [JOIN_COUNTS_KEY]: new JoinedSubmits(device, buffersOf(classes as Classes), longest).counts });
  return true;
}
