/**
 * The GPU's own errors, seen: a WebGPU device reports a command it refused (a binding past a limit, an invalid
 * pipeline) as an `uncapturederror` event and goes on, drawing nothing for that work. Without a listener such a
 * frame is black or stale with no error anywhere. The log counts them, keeps the newest message, names each new
 * message once as a Problem, and knows which frames came after an error, so a capture can refuse a picture the GPU
 * did not draw. Only the first capture of a run of errors is refused: a refused binding repeats every frame, and a
 * picture marked stale (with the frames) still shows more than no picture while it lasts.
 */

/** Frames after the newest GPU error during which a capture is refused or marked stale (the error event arrives a frame or two late). */
export const GPU_ERROR_CAPTURE_FRAMES = 2;
/** The longest message kept (a WGSL validation error quotes its source). */
const MESSAGE_MAX = 300;

/** The device surface the listener needs (GPUDevice is an EventTarget). */
export interface GpuErrorSource {
  addEventListener?(type: 'uncapturederror', listener: (event: unknown) => void): void;
  removeEventListener?(type: 'uncapturederror', listener: (event: unknown) => void): void;
}

/** What the diagnostics report of the GPU's errors. */
export interface GpuErrorsDiagnostics {
  readonly count: number;
  /** The newest error's kind (`GPUValidationError`, `GPUOutOfMemoryError`, …) and message (null: none yet). */
  readonly newest: { readonly type: string; readonly message: string } | null;
  /** The drawn frame current when the newest error arrived, and when the run of errors it belongs to began (-1: none). */
  readonly lastFrame: number;
  readonly runFrame: number;
}

/** The kind and message of an `uncapturederror` event (structural: no WebGPU typings). */
export function gpuErrorOf(event: unknown): { type: string; message: string } {
  const error = (event as { error?: unknown } | null)?.error as { constructor?: { name?: unknown }; message?: unknown } | undefined;
  const type = typeof error?.constructor?.name === 'string' && error.constructor.name !== 'Object' ? error.constructor.name : 'GPUError';
  const message = typeof error?.message === 'string' && error.message.length > 0 ? error.message : 'an uncaptured GPU error with no message';
  return { type, message: message.length > MESSAGE_MAX ? `${message.slice(0, MESSAGE_MAX - 1)}…` : message };
}

/** Listen to `device`'s uncaptured errors (beside three's own handler); returns the release. */
export function listenGpuErrors(device: GpuErrorSource, onError: (type: string, message: string) => void): () => void {
  if (typeof device.addEventListener !== 'function') return () => undefined;
  const listener = (event: unknown): void => {
    const e = gpuErrorOf(event);
    onError(e.type, e.message);
  };
  device.addEventListener('uncapturederror', listener);
  return () => device.removeEventListener?.('uncapturederror', listener);
}

export class GpuErrorLog {
  private n = 0;
  private last: { type: string; message: string } | null = null;
  private frame = 0;
  private lastFrame = -1;
  private runFrame = -1;
  /** The run of errors whose first capture was refused (-1: none yet). */
  private refusedRun = -1;
  private readonly told = new Set<string>();

  constructor(private readonly problem?: (code: string, message: string) => void) {}

  /** A GPU error arrived (blamed on the frame drawn last). */
  record(type: string, message: string): void {
    this.n += 1;
    this.last = { type, message };
    if (this.lastFrame < 0 || this.frame - this.lastFrame > GPU_ERROR_CAPTURE_FRAMES) this.runFrame = this.frame;
    this.lastFrame = this.frame;
    // Each new message once: a refused binding repeats every frame.
    const key = `${type}\u0000${message}`;
    if (this.problem === undefined || this.told.has(key)) return;
    this.told.add(key);
    this.problem('gpu_error', `the GPU refused work at frame ${this.frame} (${this.n} error${this.n === 1 ? '' : 's'} so far; what it refused is not drawn): ${type}: ${message}`);
  }

  /** Frame `n` was drawn (errors arriving from now are blamed on it). */
  frameDrawn(n: number): void {
    this.frame = n;
  }

  get count(): number {
    return this.n;
  }

  /**
   * What a capture of the frame drawn now may claim (null: no GPU error came near it): errors in the last
   * {@link GPU_ERROR_CAPTURE_FRAMES} frames, with the frame their run began (the canvas may still hold the frame
   * before it). The first capture in a run of errors is refused (`refuse`); every later one in the same run is
   * answered with the picture marked `stale` by the same words, so errors that persist do not refuse every capture.
   */
  captureCheck(): { readonly refuse: string } | { readonly stale: string } | null {
    if (this.lastFrame < 0 || this.frame - this.lastFrame > GPU_ERROR_CAPTURE_FRAMES) return null;
    const held = Math.max(0, this.runFrame - 1);
    const why = `the GPU reported errors from frame ${this.runFrame} to frame ${this.lastFrame} (the page is at frame ${this.frame}; ${this.n} in all), so the canvas may still hold frame ${held}; newest: ${this.last!.type}: ${this.last!.message}`;
    if (this.refusedRun === this.runFrame) return { stale: why };
    this.refusedRun = this.runFrame;
    return { refuse: why };
  }

  diagnostics(): GpuErrorsDiagnostics {
    return { count: this.n, newest: this.last, lastFrame: this.lastFrame, runFrame: this.runFrame };
  }
}
