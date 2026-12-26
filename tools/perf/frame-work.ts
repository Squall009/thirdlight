/**
 * What a frame costs a game, counted at the graphics API: how often it is asked for something, for how many pixels and
 * how many bytes. A frame's time depends on the machine and on what else it does; these numbers do not, so a stored
 * level of them (frame-work-run.ts) shows on any machine, one without a graphics card too, that a change made a frame
 * dearer: a shadow map drawn every frame again, a pass at full size that was at half, lists written whole.
 *
 * `installFrameWork` is for `addInitScript`; it and `takeFrameWork` run in the page and close over nothing.
 */
import { summarize } from './stats';

/** What is counted, in the order of a frame's row. */
export const WORK = Object.freeze([
  'passes',
  // The part of its target each pass draws to, added up: a pass at half size has a quarter of them.
  'pass pixels',
  'draws',
  'pipelines set',
  'bind groups set',
  'dispatches',
  // Of the dispatches whose size the page knows.
  'workgroups',
  'bind groups made',
  'buffer writes',
  'buffer bytes written',
  'texture uploads',
  'texture bytes uploaded',
  'bytes copied',
  'pixels copied',
  'buffers made',
  'textures made',
  'programs built',
  // The ones the call itself waits for: a frame that needs one stands still meanwhile.
  'programs waited for',
] as const);
export type Work = (typeof WORK)[number];

/** What was asked for between two frames that drew something, in the order of {@link WORK}. */
export type WorkRow = readonly number[];

interface WorkState {
  /** Of the frame being made. */
  row: number[];
  rows: number[][];
}

export function installFrameWork(names: readonly string[]): void {
  type Fn = (...a: unknown[]) => unknown;
  const page = globalThis as unknown as { __tlFrameWork?: WorkState } & Record<string, { prototype: Record<string, Fn> } | undefined>;
  if (page.__tlFrameWork !== undefined) return;
  const state: WorkState = { row: names.map(() => 0), rows: [] };
  page.__tlFrameWork = state;
  const at = new Map(names.map((name, i) => [name, i]));
  const add = (name: string, n = 1): void => {
    state.row[at.get(name)!]! += n;
  };
  /** After each call of a class's method: its arguments, the object it was called on, what it gave back. */
  const after = (cls: string, method: string, note: (a: unknown[], self: object, made: unknown) => void): void => {
    const proto = page[cls]?.prototype;
    const orig = proto?.[method];
    if (proto === undefined || typeof orig !== 'function') return;
    proto[method] = function (this: object, ...a: unknown[]) {
      const made = orig.apply(this, a);
      note(a, this, made);
      return made;
    };
  };
  type Size = readonly number[] | { width?: number; height?: number; depthOrArrayLayers?: number } | undefined;
  const pixels = (s: Size): number => (Array.isArray(s) ? (s as number[]).reduce((n, v) => n * v, 1) : Number((s as { width?: number })?.width ?? 1) * Number((s as { height?: number })?.height ?? 1) * Number((s as { depthOrArrayLayers?: number })?.depthOrArrayLayers ?? 1));
  const byteLength = (d: unknown): number => Number((d as { byteLength?: number } | null)?.byteLength ?? 0);

  for (const make of ['createRenderPipeline', 'createComputePipeline']) {
    after('GPUDevice', make, () => (add('programs built'), add('programs waited for')));
    after('GPUDevice', `${make}Async`, () => add('programs built'));
  }
  after('GPUDevice', 'createBindGroup', () => add('bind groups made'));
  after('GPUDevice', 'createBuffer', () => add('buffers made'));
  after('GPUDevice', 'createTexture', () => add('textures made'));

  // A pass's pixels are those of its first target, or of the parts it was told to draw to, once for each it draws to.
  type Rect = readonly [x: number, y: number, width: number, height: number];
  const sizes = new WeakMap<object, readonly [number, number]>();
  const parts = new WeakMap<object, { view: Rect; clip: Rect; told: boolean }>();
  const rect = (a: unknown[]): Rect => [Number(a[0]), Number(a[1]), Number(a[2]), Number(a[3])];
  after('GPUTexture', 'createView', (a, self, view) => {
    const t = self as { width?: number; height?: number };
    const level = Number((a[0] as { baseMipLevel?: number } | undefined)?.baseMipLevel ?? 0);
    sizes.set(view as object, [Math.max(1, Number(t.width ?? 1) >> level), Math.max(1, Number(t.height ?? 1) >> level)]);
  });
  after('GPUCommandEncoder', 'beginRenderPass', (a, _self, pass) => {
    const d = a[0] as { colorAttachments?: Iterable<{ view: object } | null>; depthStencilAttachment?: { view: object } };
    const target = [...(d.colorAttachments ?? []), d.depthStencilAttachment].find((t) => t != null)?.view as { width?: number; height?: number } | undefined;
    // A target may be the texture itself.
    const [w, h] = target === undefined ? [0, 0] : (sizes.get(target) ?? [Number(target.width ?? 0), Number(target.height ?? 0)]);
    add('passes');
    parts.set(pass as object, { view: [0, 0, w, h], clip: [0, 0, w, h], told: true });
  });
  after('GPURenderPassEncoder', 'setViewport', (a, self) => {
    const p = parts.get(self);
    if (p !== undefined) Object.assign(p, { view: rect(a), told: true });
  });
  after('GPURenderPassEncoder', 'setScissorRect', (a, self) => {
    const p = parts.get(self);
    if (p !== undefined) Object.assign(p, { clip: rect(a), told: true });
  });
  const shared = (a: Rect, b: Rect, i: 0 | 1): number => Math.max(0, Math.min(a[i] + a[i + 2]!, b[i] + b[i + 2]!) - Math.max(a[i], b[i]));
  for (const method of ['draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect']) {
    after('GPURenderPassEncoder', method, (_a, self) => {
      add('draws');
      const p = parts.get(self);
      if (p?.told !== true) return;
      p.told = false;
      add('pass pixels', Math.round(shared(p.view, p.clip, 0) * shared(p.view, p.clip, 1)));
    });
  }
  for (const cls of ['GPURenderPassEncoder', 'GPUComputePassEncoder']) {
    after(cls, 'setPipeline', () => add('pipelines set'));
    after(cls, 'setBindGroup', () => add('bind groups set'));
  }
  after('GPUComputePassEncoder', 'dispatchWorkgroups', (a) => (add('dispatches'), add('workgroups', pixels(a as number[]))));
  after('GPUComputePassEncoder', 'dispatchWorkgroupsIndirect', () => add('dispatches'));

  // (source, target[, bytes]) or (source, offset, target, offset[, bytes]); without the bytes the source's rest.
  after('GPUCommandEncoder', 'copyBufferToBuffer', (a) => {
    const long = typeof a[1] === 'number';
    add('bytes copied', Number((long ? a[4] : a[2]) ?? Number((a[0] as { size?: number }).size ?? 0) - (long ? Number(a[1]) : 0)));
  });
  after('GPUCommandEncoder', 'copyTextureToTexture', (a) => add('pixels copied', pixels(a[2] as Size)));
  after('GPUQueue', 'writeBuffer', (a) => {
    // The offset and the size count elements of a typed array, bytes of anything else.
    const unit = Number((a[2] as { BYTES_PER_ELEMENT?: number } | null)?.BYTES_PER_ELEMENT ?? 1);
    add('buffer writes');
    add('buffer bytes written', a[4] !== undefined ? Number(a[4]) * unit : byteLength(a[2]) - Number(a[3] ?? 0) * unit);
  });
  after('GPUQueue', 'writeTexture', (a) => (add('texture uploads'), add('texture bytes uploaded', byteLength(a[1]) - Number((a[2] as { offset?: number } | undefined)?.offset ?? 0))));
  after('GPUQueue', 'copyExternalImageToTexture', (a) => (add('texture uploads'), add('texture bytes uploaded', pixels(a[2] as Size) * 4)));

  const draws = at.get('draws')!;
  const tick = (): void => {
    // What was asked for between the frames counts to the next one that draws.
    if (state.row[draws]! > 0) {
      state.rows.push(state.row);
      state.row = names.map(() => 0);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** The frames drawn since the last taking, once there are at least so many of them (null: not yet). */
export function takeFrameWork(atLeast: number): WorkRow[] | null {
  const state = (globalThis as unknown as { __tlFrameWork?: WorkState }).__tlFrameWork;
  if (state === undefined || state.rows.length < atLeast) return null;
  const { rows } = state;
  state.rows = [];
  return rows;
}

/** The frames of a play, by the part of it they are of. */
export interface PlayedFrames {
  /** From the page's first frame to the streaming's rest. */
  readonly start: readonly WorkRow[];
  readonly firstLap: readonly WorkRow[];
  /** A lap that finds everything built that it draws. */
  readonly lap: readonly WorkRow[];
  /** With the camera and the streaming at rest. */
  readonly standing: readonly WorkRow[];
}

/** What is compared, by name. */
export type WorkLevel = Readonly<Record<string, number>>;

const WAITED = 'programs waited for';
const BUILT = 'programs built';
const r3 = (n: number): number => Math.round(n * 1000) / 1000;
const of = (rows: readonly WorkRow[], work: Work): number[] => rows.map((r) => r[WORK.indexOf(work)]!);
const sum = (values: readonly number[]): number => values.reduce((n, v) => n + v, 0);

/** A frame's usual work where the camera stands, its mean over the lap, the most of all but one in a hundred of the lap's frames; and the programs. */
export function levelOf(play: PlayedFrames): WorkLevel {
  const level: Record<string, number> = {};
  for (const work of WORK) {
    if (work === WAITED || work === BUILT) continue;
    level[`standing: ${work}`] = summarize(of(play.standing, work)).p50;
    const lap = summarize(of(play.lap, work));
    level[`a lap: ${work}`] = lap.mean;
    level[`a dear frame: ${work}`] = lap.p99;
  }
  level[`the start and a lap: ${BUILT}`] = sum(of([...play.start, ...play.firstLap], BUILT));
  level[`two laps: ${WAITED}`] = sum(of([...play.firstLap, ...play.lap], WAITED));
  return level;
}

const say = (v: number): string => (v >= 100 ? Math.round(v).toLocaleString('en-US') : String(r3(v)));

/** A level in a few lines. */
export function tellWork(level: WorkLevel): string[] {
  const n = (v: number | undefined): string => (v === undefined ? '-' : say(v));
  return [
    ...WORK.filter((w) => w !== WAITED && w !== BUILT).map((w) => `${w}: standing ${n(level[`standing: ${w}`])}, over a lap ${n(level[`a lap: ${w}`])}, in a dear frame ${n(level[`a dear frame: ${w}`])}`),
    ...Object.entries(level).filter(([k]) => k.includes(BUILT) || k.includes(WAITED)).map(([k, v]) => `${k}: ${n(v)}`),
  ];
}

/** The counts of the runs a level is recorded from, side by side by name. */
export type RecordedWork = Readonly<Record<string, readonly number[]>>;

/**
 * The runs a level is recorded from, at least: how far they are apart says how far a later one may be. GitHub's machines
 * are of two or three speeds, and three runs were often of one: a night on another was then called dearer.
 */
export const RUNS_A_LEVEL = 6;

/** Several runs' work as the level later runs are compared with. */
export function recordWork(runs: readonly WorkLevel[]): RecordedWork {
  return Object.fromEntries(Object.keys(runs[0] ?? {}).map((key) => [key, runs.map((r) => r[key]!)]));
}

/**
 * What a count may be over the most of the recorded runs before a frame is called dearer: this share of it, or twice
 * what those runs were apart where that is more (the ground comes from its workers at the machine's own pace, so what
 * a frame gets of it differs from run to run), and a little for the counts that are next to nothing.
 */
const LET_BE = { share: 0.15, apart: 2, one: 1, bytesOrPixels: 1024 } as const;
const BYTES_OR_PIXELS: readonly Work[] = ['pass pixels', 'workgroups', 'buffer bytes written', 'texture bytes uploaded', 'bytes copied', 'pixels copied'];

/** The least each count was in several plays of one build: what the machine's pace raised in one of them, the build does not. */
export function leastWork(plays: readonly WorkLevel[]): WorkLevel {
  return Object.fromEntries(Object.keys(plays[0] ?? {}).map((key) => [key, Math.min(...plays.map((p) => p[key]!))]));
}

export interface WorkComparison {
  /** Counts over what they may be: a frame costs more than it did. */
  readonly dearer: readonly string[];
  /** Counts as far below: recorded again, they keep the next change from taking back unseen what this one won. */
  readonly cheaper: readonly string[];
}

/** A run's work beside the recorded runs'. */
export function compareWork(recorded: RecordedWork, run: WorkLevel): WorkComparison {
  const dearer: string[] = [];
  const cheaper: string[] = [];
  for (const [key, value] of Object.entries(run)) {
    const known = recorded[key];
    if (known === undefined || known.length === 0) throw new Error(`nothing is recorded for "${key}": record the level again`);
    const least = Math.min(...known);
    const most = Math.max(...known);
    const little = BYTES_OR_PIXELS.some((w) => key.endsWith(w)) ? LET_BE.bytesOrPixels : LET_BE.one;
    // A program a frame waits for is a stutter, however few there are.
    const over = (v: number): number => (key.endsWith(WAITED) ? 0 : Math.max(v * LET_BE.share, (most - least) * LET_BE.apart) + little);
    if (value > most + over(most)) dearer.push(`${key}: ${say(value)}, recorded at most ${say(most)} (up to ${say(most + over(most))} is let be)`);
    else if (value < least - over(least)) cheaper.push(`${key}: ${say(value)}, recorded at least ${say(least)}`);
  }
  return { dearer, cheaper };
}
