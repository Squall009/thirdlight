/**
 * A frame's work for the graphics card, recorded into a few command encoders.
 *
 * three gives every pass, every group of compute steps and every copy an encoder of its own and submits each by itself:
 * some forty encoders a frame, and as many command buffers. To the browser each is an object with a counterpart in its
 * graphics process, kept until it next clears out its memory. Then it lets go of them one by one, in the page's own
 * time: after a minute of play a second full of late frames, and the graphics process is held up as long.
 *
 * So what is to be recorded is written down here, a few words a call, and played into one encoder when it is submitted.
 * That encoder takes on what is submitted after it as well and goes to the card when the picture is done, when it has
 * waited for {@link LONGEST_MS} (the card is not to stand idle while the page works), or when something must not pass it.
 *
 * The order is the queue's: what it was given first is done first. A write to a buffer that comes while something waits
 * is a copy in the encoder, at its place between the passes; its data goes up with the encoder, all writes' in one
 * piece. Writing down is what makes that right: a frame's passes lie in one another (a shadow map is drawn while its
 * scene is), and an encoder that has a pass open takes neither another pass nor a copy. A read of a buffer sends what
 * waits first, and what is destroyed goes after it.
 *
 * A small write to a texture is a copy as well, whether something waits or not: what streams in brings them by the
 * hundred (a distant hill's bricks), each a call of its own to the graphics process with memory of its own. A copy's
 * rows begin {@link ROW_BYTES} apart, so narrow ones lie side by side. A larger write is the queue's, after what waits.
 *
 * A pass of very many draws is not written down: it has an encoder of its own, which records it while it is asked for.
 *
 * One bad command spoils all that is recorded with it, so after the first error the device reports everything has an
 * encoder of its own again.
 */

/** The page flag that leaves every pass an encoder of its own, as three gives it one (`?sharedEncoder=off`: a diagnostic comparison). */
export const SHARED_ENCODER_URL_PARAM = 'sharedEncoder';

/** How long submitted work waits for more to go with it, at most: the first submit after that takes it along (ms). */
const LONGEST_MS = 2;
/** Words of work from which on it is recorded at once, by an encoder of its own; what was is looked at again after so many times. */
const LARGE_WORDS = 4096;
const LARGE_FOR = 128;
/** Bytes there is room for among the writes that go with an encoder: at first, and at most. */
const FIRST_ROOM = 1 << 18;
const MOST_ROOM = 1 << 23;
/** Bytes a write to a buffer has at most to wait before an encoder opens. */
const SMALL_BUFFER = FIRST_ROOM;
/** How far apart WebGPU has the rows of a copy from a buffer into a texture begin: a multiple of this. */
const ROW_BYTES = 256;
/** Bytes a write to a texture has at most to go with an encoder, and what each in a shelf of narrow ones begins at a multiple of (a texel's or block's bytes divide it). */
const SMALL_TEXELS = 1 << 17;
const TEXEL_STEP = 16;
/** Formats whose rows are not rows of colour texels: their writes are the queue's. */
const BLOCKS_OR_DEPTH = /^(bc|etc|eac|astc|depth|stencil)/;
/** WebGPU's `GPUBufferUsage.COPY_SRC | COPY_DST`. */
const USAGE = 0x4 | 0x8;

interface GpuBuffer {
  destroy(): void;
}

type Offsets = ArrayLike<number>;

/** What a pass is asked for: WebGPU's `GPURenderPassEncoder` and `GPUComputePassEncoder` in one. */
interface Pass {
  setPipeline(p: object): void;
  setBindGroup(i: number, group: object | null, offsets?: Offsets, from?: number, count?: number): void;
  setVertexBuffer(slot: number, b: object | null, offset?: number, size?: number): void;
  setIndexBuffer(b: object, format: string, offset?: number, size?: number): void;
  draw(vertices: number, copies?: number, first?: number, firstCopy?: number): void;
  drawIndexed(indices: number, copies?: number, first?: number, base?: number, firstCopy?: number): void;
  drawIndirect(b: object, offset: number): void;
  drawIndexedIndirect(b: object, offset: number): void;
  executeBundles(bundles: Iterable<object>): void;
  setViewport(x: number, y: number, w: number, h: number, near: number, far: number): void;
  setScissorRect(x: number, y: number, w: number, h: number): void;
  setBlendConstant(c: object): void;
  setStencilReference(n: number): void;
  beginOcclusionQuery(i: number): void;
  endOcclusionQuery(): void;
  dispatchWorkgroups(x: number, y?: number, z?: number): void;
  dispatchWorkgroupsIndirect(b: object, offset: number): void;
  end(): void;
}

interface CommandEncoder {
  beginRenderPass(d: object): Pass;
  beginComputePass(d?: object): Pass;
  copyBufferToBuffer(from: object, fromAt: number, to: object, toAt: number, bytes: number): void;
  copyBufferToTexture(from: object, to: object, size: TexelSize): void;
  finish(): object;
}

type TexelSize = readonly number[] | { readonly width: number; readonly height?: number; readonly depthOrArrayLayers?: number };
interface TexelLayout {
  readonly offset?: number;
  readonly bytesPerRow?: number;
  readonly rowsPerImage?: number;
}

type Data = ArrayBuffer | ArrayBufferView;

interface Queue {
  submit(list: Iterable<object>): void;
  writeBuffer(b: object, at: number, data: Data, from?: number, count?: number): void;
  writeTexture?(to: object, data: Data, layout: TexelLayout, size: TexelSize): void;
  copyExternalImageToTexture?(...a: unknown[]): void;
  onSubmittedWorkDone?(...a: unknown[]): unknown;
}

export interface SharableDevice {
  readonly queue: Queue;
  createCommandEncoder(d?: { label?: string }): object;
  createBuffer(d: { label: string; size: number; usage: number }): GpuBuffer;
  addEventListener?(type: string, listener: (e?: unknown) => void): void;
}

/** What was submitted, and what became of it since the start (diagnostics, tests). */
export interface SharedEncoderCounts {
  /** Submits asked for, encoders made for them, and submits made. */
  asked: number;
  encoders: number;
  sent: number;
  /** Writes to buffers that went with an encoder, and their bytes. */
  copies: number;
  bytes: number;
  /** Writes to textures that did. */
  texels: number;
  /** What sent an encoder: `done` (the running task ended), `canvas`, `waited`, `large`, or the call that must not pass it. */
  readonly why: Record<string, number>;
  /** The first error the device reported (null: none): nothing is shared since. */
  failed: string | null;
}

/** The words that begin what was written down of a call: what follows is what it was given. */
const END = 0;
const PIPELINE = 1;
const GROUP = 2;
const PLACED_GROUP = 3;
const VERTICES = 4;
const INDICES = 5;
const DRAW = 6;
const DRAW_INDEXED = 7;
const DRAW_INDIRECT = 8;
const DRAW_INDEXED_INDIRECT = 9;
const BUNDLES = 10;
const VIEWPORT = 11;
const SCISSOR = 12;
const DISPATCH = 13;
const DISPATCH_INDIRECT = 14;
/** The next render or compute pass begins. */
const RENDER = 15;
const COMPUTE = 16;
/** Any other call of a pass or of an encoder: its name and a list of what it was given. */
const OF_PASS = 17;
const OF_ENCODER = 18;

/** Pooled command recorders (capped so idle memory stays small). */
const MAX_SPARE_ENCODERS = 64;
const spareEncoders: WrittenEncoder[] = [];

function takeEncoder(label: string): WrittenEncoder {
  const reused = spareEncoders.pop();
  if (reused === undefined) return new WrittenEncoder(label);
  reused.label = label;
  reused.n = 0;
  reused.onCanvas = false;
  return reused;
}

/** Dynamic offsets on their way into a pass, and one more call's worth of bundles. */
let offsets = new Uint32Array(16);
const bundles: object[] = [];

/** Views of canvases, and their textures: what draws on one goes to the card at once. */
const canvases = new Set<object>();

/** `o` as it is now: three hands the same object to call after call. */
function asItIs<T>(o: T): T {
  if (Array.isArray(o)) return [...o] as T;
  return typeof o === 'object' && o !== null ? { ...o } : o;
}

interface Attachment {
  readonly view?: object;
  readonly resolveTarget?: object;
  clearValue?: unknown;
}

interface PassDescriptor {
  colorAttachments?: Iterable<Attachment | null | undefined>;
  depthStencilAttachment?: object;
  timestampWrites?: object;
}

function descriptorAsItIs(d: PassDescriptor): PassDescriptor {
  const now: PassDescriptor = { ...d };
  const ca = d.colorAttachments;
  if (ca !== undefined) {
    const out: (Attachment | null | undefined)[] = Array.isArray(ca) ? new Array(ca.length) : [];
    if (Array.isArray(ca)) {
      for (let i = 0; i < ca.length; i += 1) {
        const a = ca[i] as Attachment | null | undefined;
        out[i] = a === null || a === undefined ? a : a.clearValue !== undefined ? { ...a, clearValue: asItIs(a.clearValue) } : { ...a };
      }
    } else {
      for (const a of ca) out.push(a === null || a === undefined ? a : a.clearValue !== undefined ? { ...a, clearValue: asItIs(a.clearValue) } : { ...a });
    }
    now.colorAttachments = out;
  }
  if (d.depthStencilAttachment !== undefined) now.depthStencilAttachment = asItIs(d.depthStencilAttachment);
  if (d.timestampWrites !== undefined) now.timestampWrites = asItIs(d.timestampWrites);
  return now;
}

/** What a copy between textures and buffers names: which, and where in it. */
function placeAsItIs(p: { origin?: unknown }): object {
  return { ...p, origin: asItIs(p.origin) };
}

/** An encoder that writes down what it is asked to record, and the command buffer it finishes. */
class WrittenEncoder {
  words: unknown[] = [];
  n = 0;
  onCanvas = false;
  private readonly pass: WrittenPass;

  constructor(public label: string) {
    this.pass = new WrittenPass(this);
  }

  beginRenderPass(d: PassDescriptor): WrittenPass {
    for (const a of d.colorAttachments ?? []) if (a !== null && a !== undefined && (canvases.has(a.view!) || (a.resolveTarget !== undefined && canvases.has(a.resolveTarget)))) this.onCanvas = true;
    this.words[this.n++] = RENDER;
    this.words[this.n++] = descriptorAsItIs(d);
    return this.pass;
  }

  beginComputePass(d: PassDescriptor = {}): WrittenPass {
    this.words[this.n++] = COMPUTE;
    this.words[this.n++] = descriptorAsItIs(d);
    return this.pass;
  }

  copyBufferToTexture(from: object, to: object, size: unknown): void {
    this.other('copyBufferToTexture', placeAsItIs(from), placeAsItIs(to), asItIs(size));
  }

  copyTextureToBuffer(from: object, to: object, size: unknown): void {
    this.other('copyTextureToBuffer', placeAsItIs(from), placeAsItIs(to), asItIs(size));
  }

  copyTextureToTexture(from: object, to: object, size: unknown): void {
    this.other('copyTextureToTexture', placeAsItIs(from), placeAsItIs(to), asItIs(size));
  }

  /** A call whose arguments are what they are: buffers, numbers, a text. */
  other(name: string, ...given: unknown[]): void {
    this.words[this.n++] = OF_ENCODER;
    this.words[this.n++] = name;
    this.words[this.n++] = given;
  }

  finish(): this {
    return this;
  }
}

/** A pass that is written down. */
class WrittenPass implements Pass {
  constructor(private readonly in_: WrittenEncoder) {}

  setPipeline(p: object): void {
    const e = this.in_;
    e.words[e.n++] = PIPELINE;
    e.words[e.n++] = p;
  }

  setBindGroup(i: number, group: object | null, at?: Offsets, from = 0, count = at === undefined ? 0 : at.length - from): void {
    const e = this.in_;
    e.words[e.n++] = at === undefined ? GROUP : PLACED_GROUP;
    e.words[e.n++] = i;
    e.words[e.n++] = group;
    if (at === undefined) return;
    e.words[e.n++] = count;
    for (let k = from; k < from + count; k += 1) e.words[e.n++] = at[k];
  }

  setVertexBuffer(slot: number, b: object | null, offset?: number, size?: number): void {
    const e = this.in_;
    e.words[e.n++] = VERTICES;
    e.words[e.n++] = slot;
    e.words[e.n++] = b;
    e.words[e.n++] = offset;
    e.words[e.n++] = size;
  }

  setIndexBuffer(b: object, format: string, offset?: number, size?: number): void {
    const e = this.in_;
    e.words[e.n++] = INDICES;
    e.words[e.n++] = b;
    e.words[e.n++] = format;
    e.words[e.n++] = offset;
    e.words[e.n++] = size;
  }

  draw(vertices: number, copies = 1, first = 0, firstCopy = 0): void {
    const e = this.in_;
    e.words[e.n++] = DRAW;
    e.words[e.n++] = vertices;
    e.words[e.n++] = copies;
    e.words[e.n++] = first;
    e.words[e.n++] = firstCopy;
  }

  drawIndexed(indices: number, copies = 1, first = 0, base = 0, firstCopy = 0): void {
    const e = this.in_;
    e.words[e.n++] = DRAW_INDEXED;
    e.words[e.n++] = indices;
    e.words[e.n++] = copies;
    e.words[e.n++] = first;
    e.words[e.n++] = base;
    e.words[e.n++] = firstCopy;
  }

  drawIndirect(b: object, offset: number): void {
    this.from(DRAW_INDIRECT, b, offset);
  }

  drawIndexedIndirect(b: object, offset: number): void {
    this.from(DRAW_INDEXED_INDIRECT, b, offset);
  }

  dispatchWorkgroupsIndirect(b: object, offset: number): void {
    this.from(DISPATCH_INDIRECT, b, offset);
  }

  executeBundles(list: Iterable<object>): void {
    const e = this.in_;
    e.words[e.n++] = BUNDLES;
    const count = e.n++;
    for (const b of list) e.words[e.n++] = b;
    e.words[count] = e.n - count - 1;
  }

  setViewport(x: number, y: number, w: number, h: number, near: number, far: number): void {
    const e = this.in_;
    e.words[e.n++] = VIEWPORT;
    e.words[e.n++] = x;
    e.words[e.n++] = y;
    e.words[e.n++] = w;
    e.words[e.n++] = h;
    e.words[e.n++] = near;
    e.words[e.n++] = far;
  }

  setScissorRect(x: number, y: number, w: number, h: number): void {
    const e = this.in_;
    e.words[e.n++] = SCISSOR;
    e.words[e.n++] = x;
    e.words[e.n++] = y;
    e.words[e.n++] = w;
    e.words[e.n++] = h;
  }

  dispatchWorkgroups(x: number, y = 1, z = 1): void {
    const e = this.in_;
    e.words[e.n++] = DISPATCH;
    e.words[e.n++] = x;
    e.words[e.n++] = y;
    e.words[e.n++] = z;
  }

  setBlendConstant(c: object): void {
    this.other('setBlendConstant', asItIs(c));
  }

  setStencilReference(n: number): void {
    this.other('setStencilReference', n);
  }

  beginOcclusionQuery(i: number): void {
    this.other('beginOcclusionQuery', i);
  }

  endOcclusionQuery(): void {
    this.other('endOcclusionQuery');
  }

  end(): void {
    const e = this.in_;
    e.words[e.n++] = END;
  }

  other(name: string, ...given: unknown[]): void {
    const e = this.in_;
    e.words[e.n++] = OF_PASS;
    e.words[e.n++] = name;
    e.words[e.n++] = given;
  }

  private from(what: number, b: object, offset: number): void {
    const e = this.in_;
    e.words[e.n++] = what;
    e.words[e.n++] = b;
    e.words[e.n++] = offset;
  }
}

/** The rest of what WebGPU's encoders and passes can be asked for: all of it takes only what never changes under it. */
for (const name of ['copyBufferToBuffer', 'clearBuffer', 'resolveQuerySet', 'writeTimestamp', 'pushDebugGroup', 'popDebugGroup', 'insertDebugMarker'])
  Object.defineProperty(WrittenEncoder.prototype, name, { value: function (this: WrittenEncoder, ...given: unknown[]) { this.other(name, ...given); } });
for (const name of ['multiDrawIndirect', 'multiDrawIndexedIndirect', 'writeTimestamp', 'pushDebugGroup', 'popDebugGroup', 'insertDebugMarker'])
  Object.defineProperty(WrittenPass.prototype, name, { value: function (this: WrittenPass, ...given: unknown[]) { this.other(name, ...given); } });

type Calls = Record<string, (...a: unknown[]) => void>;

/** Have `encoder` record what `written` says. */
function play(written: WrittenEncoder, encoder: CommandEncoder): void {
  const { n } = written;
  // (Each word is what the call it belongs to takes.)
  const w: readonly never[] = written.words as never[];
  let pass: Pass = undefined as never;
  let i = 0;
  while (i < n) {
    const what: number = w[i]!;
    switch (what) {
      case END:
        pass.end();
        i += 1;
        break;
      case PIPELINE:
        pass.setPipeline(w[i + 1]!);
        i += 2;
        break;
      case GROUP:
        pass.setBindGroup(w[i + 1]!, w[i + 2]!);
        i += 3;
        break;
      case PLACED_GROUP: {
        const count: number = w[i + 3]!;
        if (count > offsets.length) offsets = new Uint32Array(count);
        for (let k = 0; k < count; k += 1) offsets[k] = w[i + 4 + k]!;
        pass.setBindGroup(w[i + 1]!, w[i + 2]!, offsets, 0, count);
        i += 4 + count;
        break;
      }
      case VERTICES:
        pass.setVertexBuffer(w[i + 1]!, w[i + 2]!, w[i + 3], w[i + 4]);
        i += 5;
        break;
      case INDICES:
        pass.setIndexBuffer(w[i + 1]!, w[i + 2]!, w[i + 3], w[i + 4]);
        i += 5;
        break;
      case DRAW:
        pass.draw(w[i + 1]!, w[i + 2], w[i + 3], w[i + 4]);
        i += 5;
        break;
      case DRAW_INDEXED:
        pass.drawIndexed(w[i + 1]!, w[i + 2], w[i + 3], w[i + 4], w[i + 5]);
        i += 6;
        break;
      case DRAW_INDIRECT:
        pass.drawIndirect(w[i + 1]!, w[i + 2]!);
        i += 3;
        break;
      case DRAW_INDEXED_INDIRECT:
        pass.drawIndexedIndirect(w[i + 1]!, w[i + 2]!);
        i += 3;
        break;
      case BUNDLES: {
        // What is asked for one after another is one call.
        bundles.length = 0;
        do {
          const end: number = i + 2 + w[i + 1]!;
          for (i += 2; i < end; i += 1) bundles.push(w[i]!);
        } while (i < n && w[i] === (BUNDLES as never));
        pass.executeBundles(bundles);
        break;
      }
      case VIEWPORT:
        pass.setViewport(w[i + 1]!, w[i + 2]!, w[i + 3]!, w[i + 4]!, w[i + 5]!, w[i + 6]!);
        i += 7;
        break;
      case SCISSOR:
        pass.setScissorRect(w[i + 1]!, w[i + 2]!, w[i + 3]!, w[i + 4]!);
        i += 5;
        break;
      case DISPATCH:
        pass.dispatchWorkgroups(w[i + 1]!, w[i + 2], w[i + 3]);
        i += 4;
        break;
      case DISPATCH_INDIRECT:
        pass.dispatchWorkgroupsIndirect(w[i + 1]!, w[i + 2]!);
        i += 3;
        break;
      case RENDER:
        pass = encoder.beginRenderPass(w[i + 1]!);
        i += 2;
        break;
      case COMPUTE:
        pass = encoder.beginComputePass(w[i + 1]!);
        i += 2;
        break;
      case OF_PASS:
        (pass as unknown as Calls)[w[i + 1]!]!(...(w[i + 2]! as unknown[]));
        i += 3;
        break;
      default:
        (encoder as unknown as Calls)[w[i + 1]!]!(...(w[i + 2]! as unknown[]));
        i += 3;
    }
  }
  bundles.length = 0;
}

/** The devices of this page with an encoder that waits, and what is to be done once none does. */
const waiting = new Set<SharedEncoder>();
const after: (() => void)[] = [];
let ending = false;

function atTaskEnd(): void {
  if (ending) return;
  ending = true;
  queueMicrotask(() => {
    ending = false;
    sendAll('done');
    canvases.clear();
  });
}

function sendAll(why: string): void {
  for (const e of [...waiting]) e.send(why);
}

/** Now, or once nothing waits that may use what `then` lets go of. */
function afterAll(then: () => void): void {
  if (waiting.size === 0) then();
  else after.push(then);
}

class SharedEncoder {
  readonly counts: SharedEncoderCounts = { asked: 0, encoders: 0, sent: 0, copies: 0, bytes: 0, texels: 0, why: {}, failed: null };
  /** What was submitted waits in it (null: nothing does), and since when. */
  private encoder: CommandEncoder | null = null;
  private since = 0;
  /** Work that is recorded at once, by its encoder's label: how often it was since it was last written down. */
  private readonly large = new Map<string, number>();
  /** The data of the writes that go with the encoder, what is used of it, what there was no room for, and the buffer it goes up in. */
  private bytes = new Uint8Array(FIRST_ROOM);
  private floats = new Float32Array(this.bytes.buffer);
  private uints = new Uint32Array(this.bytes.buffer);
  private used = 0;
  private lacked = 0;
  /** Small buffer writes staged in `carrier` while no encoder is open yet. */
  private pendingDest: object[] = [];
  private pendingAt: number[] = [];
  private pendingSrc: number[] = [];
  private pendingLen: number[] = [];
  private pendingCount = 0;
  /** Where the narrow texture writes lie side by side: its first byte, how far it is taken, its rows (0: there is none). */
  private readonly shelf = { at: 0, taken: 0, rows: 0 };
  private carrier: GpuBuffer;
  private readonly make: (d: { label: string }) => CommandEncoder;
  private readonly submit: (list: Iterable<object>) => void;
  private readonly write: Queue['writeBuffer'];

  constructor(private readonly device: SharableDevice, private readonly now: () => number) {
    const { queue } = device;
    this.make = device.createCommandEncoder.bind(device) as (d: { label: string }) => CommandEncoder;
    this.submit = queue.submit.bind(queue);
    this.write = queue.writeBuffer.bind(queue);
    this.carrier = this.carrierFor(this.bytes.byteLength);
    device.createCommandEncoder = (d) => this.begin(d?.label ?? '');
    queue.submit = (list) => this.take(list);
    queue.writeBuffer = (b, at, data, from, count) => this.carry(b, at, data, from, count);
    const writeTexture = queue.writeTexture?.bind(queue);
    if (writeTexture !== undefined)
      queue.writeTexture = (to, data, layout, size) => {
        if (this.carryTexels(to, data, layout, size)) return;
        this.send('writeTexture');
        writeTexture(to, data, layout, size);
      };
    for (const name of ['copyExternalImageToTexture', 'onSubmittedWorkDone'] as const) sendsFirst(queue, name, () => this.send(name));
    device.addEventListener?.('uncapturederror', (e) => {
      this.counts.failed ??= (e as { error?: { message?: string } } | undefined)?.error?.message ?? 'unknown';
      this.send('failed');
    });
  }

  private carrierFor(size: number): GpuBuffer {
    return this.device.createBuffer({ label: 'writes that go with the work', size, usage: USAGE });
  }

  /** An encoder for the work named `label`. */
  private begin(label: string): object {
    const times = this.large.get(label);
    if (times === undefined || times >= LARGE_FOR) return takeEncoder(label);
    this.large.set(label, times + 1);
    // (What is recorded next takes the page a while: the card may begin with this.)
    this.send('large');
    this.counts.encoders += 1;
    return this.make({ label });
  }

  private take(list: Iterable<object>): void {
    this.counts.asked += 1;
    let onCanvas = false;
    for (const c of list) {
      if (!(c instanceof WrittenEncoder)) {
        this.send('large', c);
        continue;
      }
      if (c.onCanvas) onCanvas = true;
      play(c, this.open());
      this.measure(c);
      c.words.fill(0, 0, c.n);
      c.n = 0;
      if (spareEncoders.length < MAX_SPARE_ENCODERS) spareEncoders.push(c);
    }
    if (this.encoder === null) return;
    if (this.counts.failed !== null) this.send('failed');
    else if (onCanvas) this.send('canvas');
    else if (this.now() - this.since >= LONGEST_MS) this.send('waited');
  }

  private measure({ label, n }: WrittenEncoder): void {
    if (n >= LARGE_WORDS && label !== '') this.large.set(label, 0);
    else if (this.large.size > 0) this.large.delete(label);
  }

  private open(): CommandEncoder {
    if (this.encoder === null) {
      this.encoder = this.make({ label: 'shared' });
      this.counts.encoders += 1;
      this.since = this.now();
      waiting.add(this);
      atTaskEnd();
      if (this.pendingCount > 0) {
        let total = 0;
        for (let i = 0; i < this.pendingCount; i += 1) {
          const len = this.pendingLen[i]!;
          this.encoder.copyBufferToBuffer(this.carrier, this.pendingSrc[i]!, this.pendingDest[i]!, this.pendingAt[i]!, len);
          total += len;
        }
        this.counts.copies += this.pendingCount;
        this.counts.bytes += total;
        this.pendingCount = 0;
        this.pendingDest.length = 0;
      }
    }
    return this.encoder;
  }

  private copyIntoCarrier(data: Data, from: number, each: number, bytes: number, used: number): void {
    if (data instanceof Float32Array) {
      const nFloats = bytes >>> 2;
      const dst = used >>> 2;
      if (bytes === data.byteLength) this.floats.set(data, dst);
      else if (nFloats <= 256) {
        const f = this.floats;
        for (let i = 0; i < nFloats; i += 1) f[dst + i] = data[from + i]!;
      } else this.floats.set(data.subarray(from, from + nFloats), dst);
    } else if (data instanceof Uint32Array) this.uints.set(bytes === data.byteLength ? data : data.subarray(from, from + (bytes >>> 2)), used >>> 2);
    else if (data instanceof Uint8Array) this.bytes.set(bytes === data.byteLength ? data : data.subarray(from, from + bytes), used);
    else this.bytes.set(ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset + from * each, bytes) : new Uint8Array(data, from, bytes), used);
  }

  private flushPendingDirect(): void {
    const n = this.pendingCount;
    if (n === 0) return;
    for (let i = 0; i < n; i += 1) this.write(this.pendingDest[i]!, this.pendingAt[i]!, this.bytes, this.pendingSrc[i]!, this.pendingLen[i]!);
    this.pendingCount = 0;
    this.pendingDest.length = 0;
    this.used = 0;
    this.shelf.rows = 0;
    waiting.delete(this);
    if (this.lacked > 0) this.grow();
    if (waiting.size > 0) return;
    for (const f of after.splice(0)) f();
  }

  /** A write to a buffer: small ones wait to go with what follows, else they go straight to the queue in order. */
  private carry(b: object, at: number, data: Data, from = 0, count?: number): void {
    const each = (data as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1;
    const bytes = count === undefined ? data.byteLength - from * each : count * each;
    // (One that no copy can do is given to the queue: the browser says what is wrong with it.)
    const fits = bytes > 0 && bytes % 4 === 0 && at % 4 === 0;
    if (this.encoder === null) {
      if (!fits || bytes > SMALL_BUFFER || this.counts.failed !== null) {
        this.flushPendingDirect();
        if (count === undefined) this.write(b, at, data, from);
        else this.write(b, at, data, from, count);
        return;
      }
      if (this.used + bytes > this.bytes.byteLength) {
        this.lacked = this.used + bytes;
        this.flushPendingDirect();
      }
      const { used, pendingCount } = this;
      this.copyIntoCarrier(data, from, each, bytes, used);
      this.pendingDest[pendingCount] = b;
      this.pendingAt[pendingCount] = at;
      this.pendingSrc[pendingCount] = used;
      this.pendingLen[pendingCount] = bytes;
      this.pendingCount = pendingCount + 1;
      this.used = used + bytes;
      waiting.add(this);
      atTaskEnd();
      return;
    }
    if (fits && this.used + bytes > this.bytes.byteLength) {
      this.lacked = this.used + bytes;
      this.send('room');
    }
    if (this.encoder === null || !fits) {
      if (count === undefined) this.write(b, at, data, from);
      else this.write(b, at, data, from, count);
      return;
    }
    const { used } = this;
    this.copyIntoCarrier(data, from, each, bytes, used);

    this.encoder.copyBufferToBuffer(this.carrier, used, b, at, bytes);
    this.used = used + bytes;
    this.counts.copies += 1;
    this.counts.bytes += bytes;
  }

  /** A small write to a texture goes with what waits, after it (false: it is the queue's). */
  private carryTexels(to: object, data: Data, layout: TexelLayout, size: TexelSize): boolean {
    const { bytesPerRow: row, rowsPerImage, offset = 0 } = layout;
    const { format } = (to as { texture: { format?: string } }).texture;
    if (row === undefined || row > SMALL_TEXELS || format === undefined || BLOCKS_OR_DEPTH.test(format) || this.counts.failed !== null) return false;
    const namedSize = 'width' in size;
    const height = (namedSize ? size.height : size[1]) ?? 1;
    const depth = (namedSize ? size.depthOrArrayLayers : size[2]) ?? 1;
    const rows = (rowsPerImage ?? height) * (depth - 1) + height;
    const from = data instanceof Uint8Array && offset === 0
      ? data
      : ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset + offset, data.byteLength - offset)
        : new Uint8Array(data, offset);
    const apart = Math.ceil(row / ROW_BYTES) * ROW_BYTES;
    // (Rows that are not all there: the browser says what is wrong with them, or that the last one may be short.)
    const totalBytes = row * rows;
    if (rows <= 0 || apart * rows > SMALL_TEXELS || from.byteLength < totalBytes) return false;
    const { shelf } = this;
    if (shelf.rows !== rows || shelf.taken + row > ROW_BYTES || this.encoder === null) {
      const at = Math.ceil(this.used / ROW_BYTES) * ROW_BYTES;
      if (at + apart * rows > this.bytes.byteLength) {
        this.lacked = at + apart * rows;
        this.send('room');
        // (The first of the next encoder.)
        if (apart * rows > this.bytes.byteLength) return false;
        return this.carryTexels(to, data, layout, size);
      }
      this.used = at + apart * rows;
      shelf.at = at;
      shelf.taken = 0;
      shelf.rows = rows;
    }
    const at = shelf.at + shelf.taken;
    if (row === apart) this.bytes.set(from.byteLength === totalBytes ? from : from.subarray(0, totalBytes), at);
    else for (let i = 0; i < rows; i += 1) this.bytes.set(from.subarray(i * row, (i + 1) * row), at + i * apart);
    shelf.taken = Math.ceil((shelf.taken + row) / TEXEL_STEP) * TEXEL_STEP;
    this.open().copyBufferToTexture({ buffer: this.carrier, offset: at, bytesPerRow: apart, rowsPerImage: rowsPerImage ?? height }, to, size);
    this.counts.texels += 1;
    this.counts.bytes += totalBytes;
    return true;
  }

  /** Hand over what waits, and `then` with it; `why`: what asks for it. */
  send(why: string, then?: object): void {
    const { encoder, counts } = this;
    if (encoder === null) {
      if (this.pendingCount > 0) {
        if (then !== undefined && this.pendingCount > 1 && this.counts.failed === null) {
          this.open();
          return this.send(why, then);
        }
        this.flushPendingDirect();
      }
      if (then === undefined) return;
      counts.sent += 1;
      this.submit([then]);
      return;
    }
    this.encoder = null;
    if (this.used > 0) this.write(this.carrier, 0, this.bytes, 0, this.used);
    this.used = this.shelf.rows = 0;
    const done = encoder.finish();
    counts.sent += 1;
    counts.why[why] = (counts.why[why] ?? 0) + 1;
    this.submit(then === undefined ? [done] : [done, then]);
    waiting.delete(this);
    if (this.lacked > 0) this.grow();
    if (waiting.size > 0) return;
    for (const f of after.splice(0)) f();
  }

  /** There was no room for a write: from now on there is, for one that is not itself most of what there may be. */
  private grow(): void {
    let room = this.bytes.byteLength;
    while (room < this.lacked && room < MOST_ROOM) room *= 2;
    this.lacked = 0;
    if (room === this.bytes.byteLength) return;
    this.carrier.destroy();
    this.bytes = new Uint8Array(room);
    this.floats = new Float32Array(this.bytes.buffer);
    this.uints = new Uint32Array(this.bytes.buffer);
    this.carrier = this.carrierFor(room);
  }
}

type Methods = Record<string, ((this: object, ...a: unknown[]) => unknown) | undefined>;

/** Have `before` run ahead of a method. */
function sendsFirst(of: object, name: string, before: () => void): void {
  const methods = of as Methods;
  const was = methods[name];
  if (was === undefined) return;
  methods[name] = function (this: object, ...a: unknown[]) {
    before();
    return was.apply(this, a);
  };
}

/** The page's WebGPU classes that are told of what waits. */
const CLASSES = ['GPUBuffer', 'GPUTexture', 'GPUQuerySet', 'GPUCanvasContext'] as const;
export type SharedClasses = Record<(typeof CLASSES)[number], { readonly prototype: object }>;

const prepared = new WeakSet<object>();
const sharedOf = new WeakMap<object, SharedEncoder>();

/** Have what waits go before a buffer is read, and what is destroyed after it; and know the canvases' textures. */
function prepare(c: SharedClasses): void {
  if (prepared.has(c.GPUBuffer.prototype)) return;
  prepared.add(c.GPUBuffer.prototype);
  sendsFirst(c.GPUBuffer.prototype, 'mapAsync', () => sendAll('mapAsync'));
  for (const k of ['GPUBuffer', 'GPUTexture', 'GPUQuerySet'] as const) {
    const methods = c[k].prototype as Methods;
    const { destroy } = methods;
    methods['destroy'] = function (this: object) {
      afterAll(() => void destroy!.call(this));
    };
  }
  const context = c.GPUCanvasContext.prototype as Methods;
  const { getCurrentTexture } = context;
  context['getCurrentTexture'] = function (this: object) {
    const texture = getCurrentTexture!.call(this) as object;
    canvases.add(texture);
    atTaskEnd();
    return texture;
  };
  const texture = c.GPUTexture.prototype as Methods;
  const { createView } = texture;
  texture['createView'] = function (this: object, ...a: unknown[]) {
    const view = createView!.apply(this, a) as object;
    if (canvases.has(this)) canvases.add(view);
    return view;
  };
}

/** Give a renderer's work shared encoders (WebGPU, in a browser that has its classes; false: nothing was changed). To be asked before anything else changes the device's queue. */
export function shareEncoder(renderer: { backend?: { isWebGPUBackend?: boolean; device?: unknown } | null }, search: string, on: object = globalThis, now: () => number = () => performance.now()): boolean {
  if (renderer.backend?.isWebGPUBackend !== true || new URLSearchParams(search).get(SHARED_ENCODER_URL_PARAM) === 'off') return false;
  const classes = on as Partial<SharedClasses>;
  if (!CLASSES.every((k) => typeof classes[k] === 'function')) return false;
  const device = renderer.backend.device as SharableDevice;
  if (sharedOf.has(device)) return true;
  prepare(classes as SharedClasses);
  sharedOf.set(device, new SharedEncoder(device, now));
  return true;
}

/** What became of the renderer's submits (null: each has an encoder of its own). */
export function sharedEncoderCounts(renderer: { readonly backend?: unknown }): SharedEncoderCounts | null {
  const device = (renderer.backend as { device?: object | null } | undefined)?.device;
  return device === null || device === undefined ? null : (sharedOf.get(device)?.counts ?? null);
}
