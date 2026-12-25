/**
 * Compute pipelines of the engine's own passes, compiled while frames are drawn.
 *
 * `createComputePipeline` hands its pipeline back at once and compiles it in the process that draws the page, where
 * every frame waits for it (the light volume's update alone takes longer than several frames).
 * `createComputePipelineAsync` compiles on a thread of its own: a pass whose pipeline is not there yet keeps its work
 * for the frames until it is.
 */

/** A compute pipeline, as the passes use one. */
export interface ComputePipeline {
  getBindGroupLayout(i: number): unknown;
}

/** The part of a `GPUDevice` that makes them (one that knows only the first way makes them at once). */
export interface ComputePipelineDevice {
  createComputePipeline(desc: Record<string, unknown>): ComputePipeline;
  createComputePipelineAsync?(desc: Record<string, unknown>): Promise<ComputePipeline>;
}

/**
 * The pipeline `desc` asks for, compiled beside the frames. One the device refuses is made the plain way, which never
 * throws: the device then reports what is wrong with it, and what dispatches it fails, as with any other pipeline.
 */
export function buildComputePipeline(device: ComputePipelineDevice, desc: Record<string, unknown>): Promise<ComputePipeline> {
  if (device.createComputePipelineAsync === undefined) return Promise.resolve(device.createComputePipeline(desc));
  return device.createComputePipelineAsync(desc).catch(() => device.createComputePipeline(desc));
}

/** A pass's pipeline from when it is asked for: null while it is compiled. */
export class PipelineBuild {
  ready: ComputePipeline | null = null;

  constructor(device: ComputePipelineDevice, desc: Record<string, unknown>) {
    if (device.createComputePipelineAsync === undefined) this.ready = device.createComputePipeline(desc);
    else void buildComputePipeline(device, desc).then((p) => void (this.ready = p));
  }
}

/**
 * One pass's program in variants, each with the code the bits of its number stand for: a run leaves out what it has no
 * use for. While the variant a run needs is compiled, one with more code stands in, never one that lacks some of it.
 */
export class PipelineVariants {
  private readonly builds = new Map<number, PipelineBuild>();

  constructor(private readonly build: (variant: number) => PipelineBuild) {}

  /** The pipeline of a run that needs the code of `need`'s bits, asked for once (null: none that has it is there yet). */
  get(need: number): ComputePipeline | null {
    let own = this.builds.get(need);
    if (own === undefined) this.builds.set(need, (own = this.build(need)));
    if (own.ready !== null) return own.ready;
    for (const [variant, other] of this.builds) if ((variant & need) === need && other.ready !== null) return other.ready;
    return null;
  }
}

/** A shader module, as the messages of its compile are read from it. */
interface WgslModule {
  getCompilationInfo?(): Promise<{ readonly messages: readonly { readonly type: string; readonly lineNum: number; readonly message: string }[] }>;
}

/** What is wrong with a module's WGSL, a line of the program each (none: it compiles). */
async function wgslErrors(module: WgslModule): Promise<string[]> {
  const info = await module.getCompilationInfo?.();
  return (info?.messages ?? []).filter((m) => m.type === 'error').map((m) => `${m.lineNum}: ${m.message}`);
}

/** Says on the console what is wrong with a module's WGSL: a pass whose program does not compile only fails its dispatches later. */
export function reportWgslErrors(module: unknown, label: string): void {
  void wgslErrors(module as WgslModule).then((errors) => {
    for (const e of errors) console.error(`${label} WGSL, line ${e}`);
  });
}

/** The pipeline of a whole program (its entry point `main`), compiled beside the frames; a WGSL error rejects with the compiler's messages. */
export async function compileCompute(device: ComputePipelineDevice & { createShaderModule(desc: { code: string; label?: string }): unknown }, code: string, label: string): Promise<ComputePipeline> {
  const module = device.createShaderModule({ code, label });
  const errors = await wgslErrors(module as WgslModule);
  if (errors.length > 0) throw new Error(`${label} WGSL: ${errors.join('; ')}`);
  return buildComputePipeline(device, { layout: 'auto', compute: { module, entryPoint: 'main' }, label });
}
