/**
 * The uniforms of all draws in a few buffers, sent together.
 *
 * three gives each uniform block a buffer of its own and sends each that changed by a call of its own. A frame of a
 * full level sends some four hundred: the page makes each call, and the browser's graphics process takes each apart,
 * copies it and puts the buffer from one use into the other and back. Here a block has a place in a page that many
 * share. What changed is written into the page's copy, and just before the graphics card is handed work, what changed
 * in each page goes up in a few pieces.
 *
 * That is the same to the card: what is written between two submissions is there before the second runs, whichever
 * order it was written in, and of two writes to one place the last one counts. A place let go is given again after the
 * next submission: what is being recorded still reads it.
 */
import { RangeAllocator } from './range-allocator';
import { pageSearch } from './renderer-factory';
import { SharedBindGroups, type BindGroupDescriptor, type GroupParts, type SharedGroupCounts } from './shared-bind-groups';

/** The page flag that leaves each uniform block a buffer of its own (`?uniformPages=off`: a diagnostic comparison). */
export const UNIFORM_PAGES_URL_PARAM = 'uniformPages';

/** Where a block may begin (WebGPU's default `minUniformBufferOffsetAlignment`, which three asks no other of). */
const UNIT = 256;
const UNITS = 1024;
/** A larger block keeps a buffer of its own. */
const MOST_BYTES = 16384;
/** Pieces with no more than this between them go up as one: a call costs more than the bytes. */
const JOINED_UNITS = 32;
/** WebGPU's `GPUBufferUsage.UNIFORM | COPY_DST`. */
const USAGE = 0x40 | 0x08;

interface GpuBuffer {
  destroy(): void;
}

interface GpuQueue {
  writeBuffer(to: GpuBuffer, at: number, data: ArrayBufferView, from?: number, count?: number): void;
  submit(work: unknown): void;
}

type LayoutEntry = Parameters<SharedBindGroups['layoutOf']>[1][number];

interface GpuDevice {
  readonly queue: GpuQueue;
  readonly limits: { readonly minUniformBufferOffsetAlignment?: number };
  createBuffer(d: { label: string; size: number; usage: number }): GpuBuffer;
  createBindGroup(d: BindGroupDescriptor): object;
  createBindGroupLayout?(d: { readonly entries: readonly LayoutEntry[] }): object;
}

/** One of three's uniform bindings. */
interface UniformBinding {
  readonly byteLength: number;
  readonly buffer: ArrayBufferView;
  addUniformUpdateRange?: (uniform: never) => void;
}

/** What is used of three's WebGPU backend: it has no public way in. */
interface BackendParts {
  readonly isWebGPUBackend?: boolean;
  readonly device: GpuDevice | null;
  get(of: object): { buffer?: unknown };
  createUniformBuffer(binding: UniformBinding): void;
  updateBinding(binding: UniformBinding): void;
  readonly bindingUtils?: { _createLayoutEntries(group: GroupParts): LayoutEntry[] };
}

/** How often the pages were written (diagnostics, tests). */
export interface UniformPageCounts {
  readonly pages: number;
  readonly blocks: number;
  /** Blocks that changed, and the calls that sent them. */
  readonly written: number;
  readonly sent: number;
  /** The bind groups three asked for, and those that were made (null: each is its own). */
  readonly groups: SharedGroupCounts | null;
}

class Page {
  readonly places = new RangeAllocator(UNITS);
  readonly copy = new Float32Array((UNITS * UNIT) / 4);
  readonly bytes = new Uint8Array(this.copy.buffer);
  readonly buffer: GpuBuffer;
  blocks = 0;
  dirty = false;
  /** The units written since they were sent, and the first and the last of them. */
  private readonly written = new Uint8Array(UNITS);
  private from = UNITS;
  private to = 0;

  constructor(device: GpuDevice, n: number) {
    this.places.limit = UNITS;
    this.buffer = device.createBuffer({ label: `uniform page ${n}`, size: UNITS * UNIT, usage: USAGE });
  }

  mark(at: number, units: number): void {
    this.written.fill(1, at, at + units);
    if (at < this.from) this.from = at;
    if (at + units > this.to) this.to = at + units;
  }

  /** Send what was written: the number of calls. */
  send(queue: GpuQueue): number {
    const { written, to } = this;
    let calls = 0;
    let at = this.from;
    while (at < to) {
      // (The first of a piece is written; it ends where too many after it are not.)
      let end = at + 1;
      let next = end;
      while (next < to && next - end <= JOINED_UNITS) {
        next += 1;
        if (written[next - 1] === 1) end = next;
      }
      queue.writeBuffer(this.buffer, at * UNIT, this.copy, (at * UNIT) / 4, ((end - at) * UNIT) / 4);
      calls += 1;
      at = end;
      while (at < to && written[at] === 0) at += 1;
    }
    if (this.from < to) written.fill(0, this.from, to);
    this.from = UNITS;
    this.to = 0;
    return calls;
  }
}

/** A block's place in a page: it stands where three keeps the block's buffer. */
class Place {
  private gone = false;

  constructor(
    private readonly owner: UniformPages,
    readonly page: Page,
    readonly at: number,
    readonly units: number,
    readonly size: number,
  ) {}

  /** What a bind group takes of it. */
  resource(): { buffer: GpuBuffer; offset: number; size: number } {
    return { buffer: this.page.buffer, offset: this.at * UNIT, size: this.size };
  }

  /** (three calls it as it would a buffer's.) */
  destroy(): void {
    if (this.gone) return;
    this.gone = true;
    this.owner.letGo(this);
  }
}

class UniformPages {
  private readonly pages: Page[] = [];
  private readonly dirtyPages: Page[] = [];
  private readonly gone: Place[] = [];
  private made = 0;
  private written = 0;
  private sent = 0;
  readonly groups = SharedBindGroups.wanted() ? new SharedBindGroups() : null;

  private readonly makeGroup: (d: BindGroupDescriptor) => object;

  constructor(private readonly device: GpuDevice) {
    const { queue } = device;
    const { submit } = queue;
    queue.submit = (work) => {
      this.send();
      submit.call(queue, work);
      if (this.gone.length > 0) this.free();
    };
    const { groups } = this;
    const { createBindGroup, createBindGroupLayout } = device;
    this.makeGroup = (d) => createBindGroup.call(device, d);
    device.createBindGroup = (d) => {
      for (const e of d.entries) {
        const buffer = (e.resource as { buffer?: unknown } | null)?.buffer;
        if (buffer instanceof Place) e.resource = buffer.resource();
      }
      const make = (): object => createBindGroup.call(device, d);
      return groups === null ? make() : groups.groupOf(d, make);
    };
    if (groups === null || createBindGroupLayout === undefined) return;
    device.createBindGroupLayout = (d) => {
      const layout = createBindGroupLayout.call(device, d);
      groups.madeLayout(layout, d.entries);
      return layout;
    };
  }

  /** Whatever binds one of `was` binds `now` from here on. */
  exchange(was: ReadonlySet<unknown>, now: object): void {
    this.groups!.exchange(was, now, this.makeGroup);
  }

  /** A place for `size` bytes, all zero as a new buffer is. */
  take(size: number): Place {
    const units = Math.ceil(size / UNIT);
    let page: Page | null = null;
    let at = -1;
    for (let i = 0; i < this.pages.length && at < 0; i += 1) {
      page = this.pages[i]!;
      at = page.places.alloc(units);
    }
    if (page === null || at < 0) {
      this.made += 1;
      page = new Page(this.device, this.made);
      this.pages.push(page);
      at = page.places.alloc(units);
    }
    page.blocks += 1;
    page.bytes.fill(0, at * UNIT, (at + units) * UNIT);
    page.mark(at, units);
    this.markDirty(page);
    return new Place(this, page, at, units, size);
  }

  write({ page, at, units }: Place, data: ArrayBufferView): void {
    if (data instanceof Float32Array) page.copy.set(data, (at * UNIT) / 4);
    else if (data instanceof Uint8Array) page.bytes.set(data, at * UNIT);
    else page.bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), at * UNIT);
    page.mark(at, units);
    this.markDirty(page);
    this.written += 1;
  }

  private markDirty(page: Page): void {
    if (!page.dirty) {
      page.dirty = true;
      this.dirtyPages.push(page);
    }
  }

  letGo(place: Place): void {
    this.gone.push(place);
  }

  counts(): UniformPageCounts {
    return { pages: this.pages.length, blocks: this.pages.reduce((n, p) => n + p.blocks, 0), written: this.written, sent: this.sent, groups: this.groups?.counts() ?? null };
  }

  private send(): void {
    const { dirtyPages } = this;
    if (dirtyPages.length === 0) return;
    const { queue } = this.device;
    for (let i = 0; i < dirtyPages.length; i += 1) {
      const page = dirtyPages[i]!;
      page.dirty = false;
      this.sent += page.send(queue);
    }
    dirtyPages.length = 0;
  }

  private free(): void {
    for (const { page, at, units } of this.gone) {
      page.places.release(at, units);
      page.blocks -= 1;
      // (One is kept: a level that comes in after another needs it at once.)
      if (page.blocks > 0 || this.pages.length === 1) continue;
      this.pages.splice(this.pages.indexOf(page), 1);
      page.buffer.destroy();
    }
    this.gone.length = 0;
  }
}

/** Which of a block's numbers changed: three notes them in a Set it fills and clears for every draw, and a block in a page is written whole. */
const noRange = (): void => undefined;

const pagesOf = new WeakMap<object, UniformPages>();

function pagesFor(device: GpuDevice): UniformPages {
  let pages = pagesOf.get(device);
  if (pages === undefined) pagesOf.set(device, (pages = new UniformPages(device)));
  return pages;
}

/** Whether a block of `size` bytes lies in a page. */
const lies = (device: GpuDevice, size: number): boolean => size <= MOST_BYTES && (device.limits.minUniformBufferOffsetAlignment ?? UNIT) <= UNIT;

/** `backend`'s pages (null: it has none, or none yet). */
export function uniformPageCounts(renderer: { readonly backend?: unknown }): UniformPageCounts | null {
  const { device } = renderer.backend as BackendParts;
  return (device === null || device === undefined ? undefined : pagesOf.get(device))?.counts() ?? null;
}

/** What has every bind group three made that binds one of `was` bind `now` in its place (null: `renderer`'s groups are each object's own). */
export function groupExchangeOf(renderer: { readonly backend?: unknown }): ((was: ReadonlySet<unknown>, now: object) => void) | null {
  const { device } = renderer.backend as BackendParts;
  const pages = device === null || device === undefined ? undefined : pagesOf.get(device);
  return pages === undefined || pages.groups === null ? null : (was, now) => pages.exchange(was, now);
}

/** Have `renderer` keep its uniforms in pages (see the module's header), where it draws by WebGPU. */
export function installUniformPages(renderer: { readonly backend?: unknown }): void {
  if (new URLSearchParams(pageSearch()).get(UNIFORM_PAGES_URL_PARAM) === 'off') return;
  const backend = renderer.backend as BackendParts;
  if (backend.isWebGPUBackend !== true) return;
  const { createUniformBuffer, updateBinding } = backend;
  backend.createUniformBuffer = function createUniformPlace(this: BackendParts, binding): void {
    const { device } = this;
    const data = this.get(binding);
    const size = binding.byteLength;
    if (device === null || data.buffer !== undefined || !lies(device, size)) {
      createUniformBuffer.call(this, binding);
      return;
    }
    data.buffer = pagesFor(device).take(size);
    if (binding.addUniformUpdateRange !== undefined) binding.addUniformUpdateRange = noRange;
  };
  backend.updateBinding = function updatePlace(this: BackendParts, binding): void {
    const { buffer } = this.get(binding);
    if (buffer instanceof Place) pagesOf.get(this.device!)!.write(buffer, binding.buffer);
    else updateBinding.call(this, binding);
  };
  const utils = backend.bindingUtils;
  if (utils === undefined) return;
  const { _createLayoutEntries } = utils;
  utils._createLayoutEntries = function createMovedEntries(group): LayoutEntry[] {
    const entries = _createLayoutEntries.call(this, group);
    const device = backend.device!;
    pagesFor(device).groups?.layoutOf(group, entries, (bytes) => lies(device, bytes));
    return entries;
  };
}
