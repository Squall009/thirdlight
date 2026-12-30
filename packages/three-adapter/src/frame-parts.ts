/**
 * What the frame's draw is made of, measured on a page that writes captures (`?capture=`): a player's frame
 * runs none of it.
 *
 * - **Scene passes.** The two-pass frame's render-object functions count, per pass, the draws three listed (opaque
 *   and transparent), the draws handed on to three's `renderObject`, and the time those calls took (summed: a
 *   counter, never a span a draw). Time inside a shadow map drawn from within a draw is left out (it has its own
 *   span).
 * - **Submit and acquire.** The device's queue `submit` and the canvas context's `getCurrentTexture` are wrapped on
 *   their instances (web API objects the page owns, not three's), each a span: where the canvas texture is
 *   acquired, and what submitting holds, show inside the pass spans around them.
 * - **Readbacks.** Every `mapAsync` of a buffer made after the install and every `onSubmittedWorkDone` is counted
 *   by its owner (the engine names it around the call: {@link readbackOwner}), with how many are in flight and how
 *   long each took to come back. A WebGPU readback never blocks the page's thread; its cost is the frame it lands in.
 *
 * Sums run from the install; a reader takes a window's share from two reads.
 */
import { threadProfiler as P } from '@thirdlight/shared';

/** Who started a readback (`other`: a call no owner named). */
export const READBACK_OWNERS = ['occlusion', 'timestamps', 'exposure', 'headroom', 'pacing', 'farFeedback', 'reflections', 'other'] as const;
export type ReadbackOwner = (typeof READBACK_OWNERS)[number];

const SUBMIT_SPAN = P.span('queue submit', 'render');
const ACQUIRE_SPAN = P.span('canvas texture acquire', 'render');

/** One scene pass's draws, summed since the install. */
export interface ScenePassCounts {
  /** Draws three listed for the pass's camera (its opaque and transparent lists). */
  readonly listedOpaque: number;
  readonly listedTransparent: number;
  /** Draws handed on to three's `renderObject` (the pass's camera and any other drawn inside it). */
  readonly drawn: number;
  /** Time in the render-object function's calls (ms), shadow maps drawn inside them left out. */
  readonly objectsMs: number;
  /** Renders of this pass. */
  readonly renders: number;
}

export interface ReadbackCounts {
  readonly started: number;
  readonly done: number;
  readonly failed: number;
  readonly inFlight: number;
  /** The most in flight at once. */
  readonly mostInFlight: number;
  /** Start to answer (ms), summed over those done. */
  readonly msSum: number;
}

export interface FramePartsDiagnostics {
  readonly passes: { readonly first: ScenePassCounts; readonly second: ScenePassCounts };
  readonly submits: number;
  readonly acquires: number;
  readonly readbacks: Readonly<Record<ReadbackOwner, ReadbackCounts>>;
}

type Pass = 1 | 2;
interface PassSums {
  listedOpaque: number;
  listedTransparent: number;
  drawn: number;
  objectsMs: number;
  renders: number;
}
interface ReadbackSums {
  started: number;
  done: number;
  failed: number;
  inFlight: number;
  mostInFlight: number;
  msSum: number;
}

/** The parts of a WebGPU device and canvas context the install wraps. */
export interface MeasuredDevice {
  createBuffer(descriptor: { usage: number }): unknown;
  readonly queue: { submit(buffers: unknown): unknown; onSubmittedWorkDone(): Promise<unknown> };
}
export interface MeasuredContext {
  getCurrentTexture(): unknown;
}

/** `GPUBufferUsage.MAP_READ`. */
const MAP_READ = 0x0001;

const now = (): number => performance.now();
const passSums = (): PassSums => ({ listedOpaque: 0, listedTransparent: 0, drawn: 0, objectsMs: 0, renders: 0 });
const readbackSums = (): ReadbackSums => ({ started: 0, done: 0, failed: 0, inFlight: 0, mostInFlight: 0, msSum: 0 });

export class FrameParts {
  /** Measuring (a capture page installed it). */
  on = false;
  private readonly passes: Record<Pass, PassSums> = { 1: passSums(), 2: passSums() };
  private readonly readbacks = Object.fromEntries(READBACK_OWNERS.map((o) => [o, readbackSums()])) as Record<ReadbackOwner, ReadbackSums>;
  private submits = 0;
  private acquires = 0;
  /** Time spent in shadow maps drawn inside a draw (ms, running). */
  private nestedMs = 0;
  /** The owner a readback started now belongs to. */
  private owner: ReadbackOwner = 'other';
  private readonly devices = new WeakSet<object>();
  private readonly contexts = new WeakSet<object>();

  /** Wrap a device's queue and buffer making (once per device). */
  installDevice(device: MeasuredDevice): void {
    this.on = true;
    if (this.devices.has(device)) return;
    this.devices.add(device);
    const queue = device.queue;
    const submit = queue.submit.bind(queue);
    queue.submit = (buffers: unknown) => {
      this.submits += 1;
      P.begin(SUBMIT_SPAN);
      try {
        return submit(buffers);
      } finally {
        P.end(SUBMIT_SPAN);
      }
    };
    const done = queue.onSubmittedWorkDone.bind(queue);
    queue.onSubmittedWorkDone = () => this.track(done());
    const create = device.createBuffer.bind(device);
    device.createBuffer = (descriptor: { usage: number }) => {
      const buffer = create(descriptor) as { mapAsync?: (...a: unknown[]) => Promise<unknown> } | null;
      if (buffer !== null && typeof buffer === 'object' && (descriptor.usage & MAP_READ) !== 0 && typeof buffer.mapAsync === 'function') {
        const map = buffer.mapAsync.bind(buffer);
        buffer.mapAsync = (...a: unknown[]) => this.track(map(...a));
      }
      return buffer;
    };
  }

  /** Wrap the canvas context's texture acquisition (once per context). */
  installContext(context: MeasuredContext): void {
    if (this.contexts.has(context)) return;
    this.contexts.add(context);
    const get = context.getCurrentTexture.bind(context);
    context.getCurrentTexture = () => {
      this.acquires += 1;
      P.begin(ACQUIRE_SPAN);
      try {
        return get();
      } finally {
        P.end(ACQUIRE_SPAN);
      }
    };
  }

  /** Run `fn` with the readbacks it starts counted as `owner`'s. */
  withOwner<T>(owner: ReadbackOwner, fn: () => T): T {
    const was = this.owner;
    this.owner = owner;
    try {
      return fn();
    } finally {
      this.owner = was;
    }
  }

  private track<T>(p: Promise<T>): Promise<T> {
    const c = this.readbacks[this.owner];
    const at = now();
    c.started += 1;
    c.inFlight += 1;
    c.mostInFlight = Math.max(c.mostInFlight, c.inFlight);
    p.then(
      () => {
        c.inFlight -= 1;
        c.done += 1;
        c.msSum += now() - at;
      },
      () => {
        c.inFlight -= 1;
        c.failed += 1;
      },
    );
    return p;
  }

  /** A scene pass's render begins. */
  passRendered(pass: Pass): void {
    this.passes[pass].renders += 1;
  }

  /** A draw three listed for the pass's camera. */
  listed(pass: Pass, transparent: boolean): void {
    if (transparent) this.passes[pass].listedTransparent += 1;
    else this.passes[pass].listedOpaque += 1;
  }

  /** Current accumulated nested shadow-map time (ms). */
  nestedMsNow(): number {
    return this.nestedMs;
  }

  /** Record elapsed time for a render-object call (shadow maps drawn inside it left out). */
  recordTimed(pass: Pass, elapsedMs: number, nestedStart: number): void {
    this.passes[pass].objectsMs += elapsedMs - (this.nestedMs - nestedStart);
  }

  /** Time a render-object function's call (shadow maps drawn inside it left out). */
  timed(pass: Pass, fn: () => void): void {
    const nested = this.nestedMs;
    const at = now();
    try {
      fn();
    } finally {
      this.passes[pass].objectsMs += now() - at - (this.nestedMs - nested);
    }
  }

  /** A draw handed on to three's `renderObject`. */
  drew(pass: Pass): void {
    this.passes[pass].drawn += 1;
  }

  /** Time a shadow map takes when drawn inside a draw (so the draw's time leaves it out). */
  nested(ms: number): void {
    this.nestedMs += ms;
  }

  diagnostics(): FramePartsDiagnostics {
    const pass = (s: PassSums): ScenePassCounts => ({ ...s, objectsMs: Math.round(s.objectsMs * 1000) / 1000 });
    return {
      passes: { first: pass(this.passes[1]), second: pass(this.passes[2]) },
      submits: this.submits,
      acquires: this.acquires,
      readbacks: Object.fromEntries(READBACK_OWNERS.map((o) => [o, { ...this.readbacks[o], msSum: Math.round(this.readbacks[o].msSum * 1000) / 1000 }])) as Record<ReadbackOwner, ReadbackCounts>,
    };
  }
}

/** The page's measure (one page, one renderer). */
export const frameParts = new FrameParts();

/** Run `fn` with the readbacks it starts counted as `owner`'s (just `fn` when nothing measures). */
export function readbackOwner<T>(owner: ReadbackOwner, fn: () => T): T {
  return frameParts.on ? frameParts.withOwner(owner, fn) : fn();
}

/** Install the measure on a renderer's device and canvas context (WebGPU only; false: nothing to wrap). */
export function installFrameParts(renderer: { backend?: { isWebGPUBackend?: boolean; device?: unknown } | null; domElement?: unknown }): boolean {
  const device = renderer.backend?.isWebGPUBackend === true ? (renderer.backend.device as MeasuredDevice | null | undefined) : null;
  if (device === null || device === undefined || typeof device.createBuffer !== 'function' || device.queue === undefined) return false;
  frameParts.installDevice(device);
  const canvas = renderer.domElement as { getContext?: (kind: string) => unknown } | undefined;
  const context = canvas?.getContext?.('webgpu') as MeasuredContext | null | undefined;
  if (context !== null && context !== undefined && typeof context.getCurrentTexture === 'function') frameParts.installContext(context);
  return true;
}
