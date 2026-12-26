/**
 * Test-only: a GPU device that makes nothing and remembers which compute pipelines a frame would have waited for
 * (`atOnce`) and which are being compiled beside the frames (`asked`, each given or refused when the test says so);
 * and a renderer of three's kind whose compute programs are built the same way.
 * NOT part of the public surface — imported only by .test.ts files.
 */
import { buildPacerOf } from './build-pacer';

/** A pipeline of the fixture: the pass and bind group layouts it was asked for by. */
export class TestPipeline {
  constructor(readonly label: string) {}

  getBindGroupLayout(): object {
    return { of: this.label };
  }
}

export interface AskedPipeline {
  readonly label: string;
  give(): void;
  refuse(): void;
}

export interface ComputeTestDevice {
  readonly device: never;
  readonly asked: AskedPipeline[];
  readonly atOnce: string[];
  /** The pipelines dispatched, in order. */
  readonly ran: string[];
  /** Give what is asked for now, and let what waits for it go on. */
  give(): Promise<void>;
}

/** Let what is resolved go on. */
export async function settled(): Promise<void> {
  for (let n = 0; n < 6; n += 1) await new Promise((go) => setTimeout(go, 0));
}

/** `later` false: a device that knows only the way that gives a pipeline at once. */
export function computeTestDevice(later = true): ComputeTestDevice {
  const asked: AskedPipeline[] = [];
  const atOnce: string[] = [];
  const ran: string[] = [];
  const buffer = ({ size }: { size: number }): object => ({ size, destroy() {}, unmap() {}, mapAsync: () => new Promise(() => undefined), getMappedRange: () => new ArrayBuffer(size) });
  const pass = (): object => {
    let set = '';
    return {
      setPipeline(p: unknown) {
        if (!(p instanceof TestPipeline)) throw new TypeError('setPipeline: not a pipeline');
        set = p.label;
      },
      setBindGroup() {},
      dispatchWorkgroups: () => void ran.push(set),
      end() {},
    };
  };
  const device = {
    queue: { writeBuffer() {}, writeTexture() {}, submit() {}, onSubmittedWorkDone: async () => undefined },
    limits: {},
    createBuffer: buffer,
    createTexture: () => ({ createView: () => ({}), destroy() {} }),
    createSampler: () => ({}),
    createShaderModule: (d: { label?: string }) => ({ label: d.label }),
    createBindGroupLayout: (d: object) => d,
    createPipelineLayout: (d: object) => d,
    createBindGroup: (d: object) => d,
    createCommandEncoder: () => ({ beginComputePass: pass, copyBufferToBuffer() {}, finish: () => ({}) }),
    createComputePipeline: ({ label }: { label: string }) => (atOnce.push(label), new TestPipeline(label)),
    ...(later
      ? {
          createComputePipelineAsync: ({ label }: { label: string }) =>
            new Promise((give, refuse) => void asked.push({ label, give: () => give(new TestPipeline(label)), refuse: () => refuse(new Error('refused')) })),
        }
      : {}),
  };
  return {
    device: device as never,
    asked,
    atOnce,
    ran,
    give: async () => {
      for (const a of asked.splice(0)) a.give();
      await settled();
    },
  };
}

export interface ComputeTestRenderer {
  readonly backend: { get(p: { readonly pass: object }): { pipeline?: object } };
  /** Passes whose programs are being built, each done or failed when the test says so. */
  readonly building: { readonly pass: object; done(): void; fail(): void }[];
  /** Passes the GPU refuses (three keeps an empty record of them). */
  readonly refuse: Set<object>;
  /** The passes run. */
  readonly ran: object[];
  compute(pass: object): void;
  copyTextureToTexture(): void;
  /** What is being built now is done, and what waits for it goes on. */
  built(): Promise<void>;
}

/** What `r` is asked to build, each done when the test says so, one asked for never waiting for another. */
function buildsByHand(r: object): Pick<ComputeTestRenderer, 'building' | 'built'> {
  const building: ComputeTestRenderer['building'] = [];
  Object.assign(r, { compileComputeAsync: (pass: object) => new Promise<void>((done, fail) => void building.push({ pass, done, fail: () => fail(new Error('no program')) })) });
  buildPacerOf(r).turn = async () => undefined;
  return {
    building,
    built: async () => {
      await settled();
      for (const b of building.splice(0)) b.done();
      await settled();
    },
  };
}

/** `renderer` (another stand-in, or three's own with no device) with its compute programs built by hand; what it runs is kept, a list a submit. */
export function buildsBeside(renderer: { compute(passes: never): unknown }): Pick<ComputeTestRenderer, 'building' | 'built'> & { readonly ran: object[][] } {
  const ran: object[][] = [];
  const compute = renderer.compute.bind(renderer);
  Object.assign(renderer, {
    compute: (passes: object | object[]) => {
      ran.push([passes].flat());
      return compute(passes as never);
    },
  });
  return { ...buildsByHand(renderer), ran };
}

/** A renderer whose frames are being drawn (`live`: programs are built between them) or not. */
export function computeTestRenderer(live = true): ComputeTestRenderer {
  const refuse = new Set<object>();
  const ran: object[] = [];
  const r = {
    backend: { get: (p: { readonly pass: object }) => ({ pipeline: refuse.has(p.pass) ? undefined : {} }) },
    _pipelines: { has: () => true, get: (pass: object) => ({ pipeline: { pass } }) },
    refuse,
    ran,
    compute: (pass: object) => void ran.push(pass),
    copyTextureToTexture() {},
  };
  Object.defineProperty(buildPacerOf(r), 'live', { get: () => live });
  return Object.assign(r, buildsByHand(r)) as unknown as ComputeTestRenderer;
}
