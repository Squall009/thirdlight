/**
 * The game's programs (its GPU pipelines) as a list that can be compiled ahead, all of it: at a start menu, when a
 * script asks (`ctx.app.compileShaders()`), instead of each when it is first drawn.
 *
 * Whatever the page asks the WebGPU device to make is written down as plain data: the WGSL, the bindings' layouts,
 * the vertex buffers, the targets and the fixed state. That is all a pipeline is made of, so a later page makes the
 * same ones from the list alone, with no scene, model or material there. The texts are the same from one start to the
 * next (program-text.ts), and a device that holds a pipeline gives the same one again at once: what the renderer asks
 * for afterwards costs nothing. So the made ones are held for as long as the device is there.
 *
 * Two lists are compiled: the one the export ships (made by playing the exported game, `tools/shader-list.mjs`), and
 * what this player's page met that was on neither, kept on their machine by the page (`ProgramListPort.keep`).
 * Which programs a scene needs follows the quality level, so each says the levels it was asked for at; the level
 * drawn is compiled, and another once it is chosen.
 *
 * Three's own work for a material (its node build, on the page's thread) is not in the list: program-warmer.ts and
 * precompile-gate.ts do that ahead.
 */
import { hashText64 } from '@thirdlight/shared';

import type { GpuDeviceLike } from './page-gpu';

/** A pipeline as plain data: texts and layouts by their hash in the list that holds it. */
export interface ListedProgram {
  /** The hash of all below. */
  readonly key: string;
  /** What it draws, for people (the material's or pass's name): not part of the key. */
  readonly name: string;
  /** The quality levels it was asked for at. */
  readonly levels: readonly string[];
  readonly of: ProgramParts;
}

interface ProgramParts {
  readonly layout: 'auto' | readonly string[];
  readonly vertex?: StageParts;
  readonly fragment?: StageParts;
  readonly compute?: StageParts;
  readonly [state: string]: unknown;
}

interface StageParts {
  /** The WGSL's hash. */
  readonly module: string;
  readonly [part: string]: unknown;
}

export interface ProgramListDoc {
  readonly v: 1;
  readonly texts: Readonly<Record<string, string>>;
  readonly layouts: Readonly<Record<string, readonly unknown[]>>;
  readonly programs: readonly ListedProgram[];
}

/** Where a page's lists come from and what it met goes. */
export interface ProgramListPort {
  /** The lists there are: the export's, and this machine's. */
  read(): Promise<readonly ProgramListDoc[]>;
  /** What no list had and was not handed over before, whenever there is more (the page keeps it for its next start). */
  keep(doc: ProgramListDoc): void;
}

/** How far the asked-for compile is (`ctx.stats.shaders`). */
export interface ProgramListProgress {
  readonly done: number;
  readonly total: number;
  /** All there is for the quality level drawn is compiled (false until it was asked for). */
  readonly ready: boolean;
}

/** Engine limit: the pipelines asked of the device at once. Compiled on the browser's own threads; more would only wait there. */
export const LIST_COMPILES_AT_ONCE = 16;
/** Engine limit: the programs kept on a player's machine beside the shipped list. */
export const KEPT_PROGRAMS_MAX = 1500;
/** How long what was met is gathered before it is kept (ms): programs come many together. */
const KEEP_AFTER_MS = 4000;

/** The device's calls this reads and makes. */
interface PipelineDevice extends GpuDeviceLike {
  createShaderModule(d: { code: string; label?: string }): object;
  createBindGroupLayout(d: { entries: readonly unknown[] }): object;
  createPipelineLayout(d: { bindGroupLayouts: readonly object[] }): object;
  createRenderPipeline(d: Record<string, unknown>): object;
  createComputePipeline(d: Record<string, unknown>): object;
  createRenderPipelineAsync?(d: Record<string, unknown>): Promise<object>;
  createComputePipelineAsync?(d: Record<string, unknown>): Promise<object>;
}

interface Known {
  readonly name: string;
  readonly of: ProgramParts;
  readonly levels: Set<string>;
}

const EMPTY: ProgramListDoc = { v: 1, texts: {}, layouts: {}, programs: [] };

/** `renderPipeline_Bark_12` and `Bark (3)` are what the renderer calls them today; the name is what stays. */
const plainName = (label: unknown): string => (typeof label === 'string' ? label : '').replace(/^(render|compute)Pipeline_/, '').replace(/_?\d*$/, '').slice(0, 80) || 'unnamed';

/** A descriptor's part as data: own fields in their order by name, nothing undefined, sequences as arrays. */
function plain(v: unknown): unknown {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v) || ArrayBuffer.isView(v)) return Array.from(v as unknown as ArrayLike<unknown>, (x) => plain(x) ?? null);
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(v).sort()) {
    const x = plain((v as Record<string, unknown>)[k]);
    if (x !== undefined && k !== 'label') out[k] = x;
  }
  return out;
}

/** A read list, checked as far as the device does not (null: not one). */
export function programListOf(doc: unknown): ProgramListDoc | null {
  const d = doc as Partial<ProgramListDoc> | null;
  if (typeof d !== 'object' || d === null || d.v !== 1 || typeof d.texts !== 'object' || typeof d.layouts !== 'object' || !Array.isArray(d.programs)) return null;
  const whole = d.programs.filter((p: ListedProgram) => {
    if (typeof p?.key !== 'string' || !Array.isArray(p.levels) || typeof p.of !== 'object' || p.of === null) return false;
    const stages = [p.of.vertex, p.of.fragment, p.of.compute].filter((s) => s !== undefined);
    return stages.length > 0 && stages.every((s) => typeof d.texts![s.module] === 'string') && (p.of.layout === 'auto' || (Array.isArray(p.of.layout) && p.of.layout.every((l) => Array.isArray(d.layouts![l]))));
  });
  return { v: 1, texts: d.texts as ProgramListDoc['texts'], layouts: d.layouts as ProgramListDoc['layouts'], programs: whole };
}

/** The lists as one: each program once, with the levels of all; only the texts and layouts they need. */
export function mergeProgramLists(docs: readonly ProgramListDoc[]): ProgramListDoc {
  const texts: Record<string, string> = {};
  const layouts: Record<string, readonly unknown[]> = {};
  const programs = new Map<string, ListedProgram>();
  for (const d of docs) {
    for (const p of d.programs) {
      const has = programs.get(p.key);
      programs.set(p.key, { ...p, levels: [...new Set([...(has?.levels ?? []), ...p.levels])].sort() });
      for (const s of [p.of.vertex, p.of.fragment, p.of.compute]) if (s !== undefined) texts[s.module] = d.texts[s.module]!;
      if (p.of.layout !== 'auto') for (const l of p.of.layout) layouts[l] = d.layouts[l]!;
    }
  }
  return { v: 1, texts, layouts, programs: [...programs.values()].sort((a, b) => (a.key < b.key ? -1 : 1)) };
}

/** What a page knows of its game's programs: writes down what is made, and makes what is listed. */
export class ProgramList {
  /** What this page asked the device for. */
  private readonly made = new Map<string, Known>();
  private readonly texts = new Map<string, string>();
  private readonly layouts = new Map<string, readonly unknown[]>();
  /** The lists' programs and what they are of (null: not read yet). */
  private listed: ProgramListDoc | null = null;
  private listedAt = new Map<string, ReadonlySet<string>>();
  /** What no list has: kept on this machine. */
  private readonly unlisted = new Set<string>();
  /** Of those, what is still to be handed over: each once, for all of them over and over is a long picture in a game that goes on. */
  private readonly unkept = new Set<string>();
  private keeping: ReturnType<typeof setTimeout> | undefined;

  private device: PipelineDevice | null = null;
  /** The pipelines of the device drawn with now, by key: held, so that asking again finds them. */
  private held = new Map<string, object>();
  /** The device's own calls, past the notes taken here. */
  private raw: Omit<PipelineDevice, 'lost'> | null = null;

  private asked = false;
  private level = '';
  /** The level compiled for or being compiled for (null: none on this device). */
  private compiled: string | null = null;
  private run = 0;
  private done = 0;
  private total = 0;
  private ready = false;
  private refusals = 0;
  /** There is no device to compile for. */
  private nothing = false;

  constructor(private readonly port: ProgramListPort | null) {}

  /** The device the page draws with from now on: what it is asked for is written down. */
  attach(device: GpuDeviceLike): void {
    const d = device as PipelineDevice;
    this.device = null;
    this.held = new Map();
    this.compiled = null;
    if (typeof d.createShaderModule !== 'function' || typeof d.createRenderPipeline !== 'function' || typeof d.createPipelineLayout !== 'function') return;
    this.device = d;
    this.nothing = false;
    const code = new WeakMap<object, string>();
    const entries = new WeakMap<object, string>();
    const groups = new WeakMap<object, readonly string[]>();
    const raw = (this.raw = {
      createShaderModule: d.createShaderModule.bind(d),
      createBindGroupLayout: d.createBindGroupLayout.bind(d),
      createPipelineLayout: d.createPipelineLayout.bind(d),
      createRenderPipeline: d.createRenderPipeline.bind(d),
      createComputePipeline: d.createComputePipeline.bind(d),
      ...(d.createRenderPipelineAsync !== undefined ? { createRenderPipelineAsync: d.createRenderPipelineAsync.bind(d) } : {}),
      ...(d.createComputePipelineAsync !== undefined ? { createComputePipelineAsync: d.createComputePipelineAsync.bind(d) } : {}),
    });
    const held = this.held;
    d.createShaderModule = (desc) => {
      const m = raw.createShaderModule(desc);
      const h = hashText64(desc.code);
      this.texts.set(h, desc.code);
      code.set(m, h);
      return m;
    };
    d.createBindGroupLayout = (desc) => {
      const l = raw.createBindGroupLayout(desc);
      const e = plain(desc.entries) as readonly unknown[];
      const h = hashText64(JSON.stringify(e));
      this.layouts.set(h, e);
      entries.set(l, h);
      return l;
    };
    d.createPipelineLayout = (desc) => {
      const l = raw.createPipelineLayout(desc);
      const all = Array.from(desc.bindGroupLayouts, (g) => entries.get(g));
      if (all.every((h) => h !== undefined)) groups.set(l, all as string[]);
      return l;
    };
    /** The key of what a descriptor asks for, written down (null: made of something not seen being made). */
    const note = (desc: Record<string, unknown>): string | null => {
      const parts: Record<string, unknown> = {};
      for (const k of Object.keys(desc).sort()) {
        const v = desc[k];
        if (k === 'label' || v === undefined || v === null) continue;
        if (k === 'layout') {
          const l = v === 'auto' ? v : groups.get(v as object);
          if (l === undefined) return null;
          parts[k] = l;
        } else if (k === 'vertex' || k === 'fragment' || k === 'compute') {
          const { module, ...rest } = v as { module: object };
          const h = code.get(module);
          if (h === undefined) return null;
          parts[k] = { ...(plain(rest) as object), module: h };
        } else parts[k] = plain(v);
      }
      const key = hashText64(JSON.stringify(parts));
      this.met(key, plainName(desc['label']), parts as ProgramParts);
      return key;
    };
    const hold = (key: string | null, p: object): object => {
      if (key !== null) held.set(key, p);
      return p;
    };
    const atOnce = (make: (desc: Record<string, unknown>) => object) => (desc: Record<string, unknown>): object => {
      const key = note(desc);
      return hold(key, make(desc));
    };
    const later = (make: (desc: Record<string, unknown>) => Promise<object>) => (desc: Record<string, unknown>): Promise<object> => {
      const key = note(desc);
      const p = make(desc);
      p.then((made) => hold(key, made), () => undefined);
      return p;
    };
    d.createRenderPipeline = atOnce(raw.createRenderPipeline);
    d.createComputePipeline = atOnce(raw.createComputePipeline);
    if (raw.createRenderPipelineAsync !== undefined) d.createRenderPipelineAsync = later(raw.createRenderPipelineAsync);
    if (raw.createComputePipelineAsync !== undefined) d.createComputePipelineAsync = later(raw.createComputePipelineAsync);
    this.start();
  }

  /** The page draws without WebGPU: there is nothing to compile ahead, and whoever waits for it goes on. */
  none(): void {
    this.device = null;
    this.nothing = true;
  }

  /** The quality level drawn: what is made from now on is made for it, and once compiling was asked for, its programs are. */
  follow(level: string): void {
    if (level === this.level) return;
    // What was made before the level was known is this one's.
    if (this.level === '') for (const m of this.made.values()) m.levels.add(level);
    this.level = level;
    this.start();
  }

  /** Compile all there is for the quality level drawn, and for each chosen after it. */
  compile(): void {
    this.asked = true;
    this.start();
  }

  progress(): ProgramListProgress {
    return { done: this.done, total: this.total, ready: this.ready || (this.asked && this.nothing) };
  }

  /** Listed programs the device would not make (another machine's: the renderer makes its own there). */
  refused(): number {
    return this.refusals;
  }

  /** The names of what was made at this level though no list has it for it. */
  missing(): string[] {
    return [...this.made].filter(([key, m]) => [...m.levels].some((l) => this.listedAt.get(key)?.has(l) !== true)).map(([, m]) => m.name);
  }

  /** Everything this page made, as a list. */
  doc(only?: ReadonlySet<string>): ProgramListDoc {
    const programs: ListedProgram[] = [];
    for (const [key, m] of this.made) if (only === undefined || only.has(key)) programs.push({ key, name: m.name, levels: [...m.levels].sort(), of: m.of });
    return mergeProgramLists([{ v: 1, texts: Object.fromEntries(this.texts), layouts: Object.fromEntries(this.layouts), programs }]);
  }

  dispose(): void {
    this.run += 1;
    this.device = null;
    this.raw = null;
    this.held = new Map();
    if (this.keeping !== undefined) {
      clearTimeout(this.keeping);
      this.keepNow();
    }
  }

  private met(key: string, name: string, of: ProgramParts): void {
    let m = this.made.get(key);
    if (m === undefined) this.made.set(key, (m = { name, of, levels: new Set() }));
    if (m.levels.has(this.level) || this.level === '') return;
    m.levels.add(this.level);
    if (this.listed !== null) this.noteUnlisted(key, this.level);
  }

  private noteUnlisted(key: string, level: string): void {
    if (this.port === null || this.listedAt.get(key)?.has(level) === true) return;
    if (this.unlisted.size >= KEPT_PROGRAMS_MAX) return;
    this.unlisted.add(key);
    this.unkept.add(key);
    this.keeping ??= setTimeout(() => this.keepNow(), KEEP_AFTER_MS);
  }

  private keepNow(): void {
    this.keeping = undefined;
    this.port?.keep(this.doc(this.unkept));
    this.unkept.clear();
  }

  /** Compiles for the level drawn, where that was asked for, is known, and is not done or under way. */
  private start(): void {
    if (!this.asked || this.device === null || this.level === '' || this.compiled === this.level) return;
    this.compiled = this.level;
    this.ready = false;
    this.done = 0;
    this.total = 0;
    void this.compileFor(this.level, (this.run += 1));
  }

  private async lists(): Promise<ProgramListDoc> {
    if (this.listed !== null) return this.listed;
    const docs = await (this.port?.read() ?? Promise.resolve([])).catch(() => []);
    if (this.listed === null) {
      this.listed = docs.length === 0 ? EMPTY : mergeProgramLists(docs);
      this.listedAt = new Map(this.listed.programs.map((p) => [p.key, new Set(p.levels)]));
      for (const [key, m] of this.made) for (const l of m.levels) this.noteUnlisted(key, l);
    }
    return this.listed;
  }

  private async compileFor(level: string, run: number): Promise<void> {
    const list = await this.lists();
    if (run !== this.run || this.raw === null) return;
    const wanted = list.programs.filter((p) => p.levels.includes(level) && !this.held.has(p.key));
    this.total = wanted.length;
    const modules = new Map<string, object>();
    const layouts = new Map<string, object>();
    let next = 0;
    const lane = async (): Promise<void> => {
      while (next < wanted.length && run === this.run) {
        const p = wanted[next++]!;
        if (!this.held.has(p.key)) await this.make(p, list, modules, layouts);
        if (run === this.run) this.done += 1;
      }
    };
    await Promise.all(Array.from({ length: LIST_COMPILES_AT_ONCE }, lane));
    if (run === this.run) this.ready = true;
  }

  /** Makes one listed program; one the device refuses is left to the renderer, which asks for what this machine takes. */
  private async make(p: ListedProgram, list: ProgramListDoc, modules: Map<string, object>, layouts: Map<string, object>): Promise<void> {
    const { raw, device, held } = this;
    if (raw === null || device === null) return;
    const once = (from: Map<string, object>, key: string, make: () => object): object => {
      let v = from.get(key);
      if (v === undefined) from.set(key, (v = make()));
      return v;
    };
    let scope: Promise<unknown> | undefined;
    let made: Promise<object> | null = null;
    device.pushErrorScope?.('validation');
    try {
      const desc: Record<string, unknown> = { ...p.of, label: p.name };
      for (const stage of ['vertex', 'fragment', 'compute'] as const) {
        const s = p.of[stage];
        if (s !== undefined) desc[stage] = { ...s, module: once(modules, s.module, () => raw.createShaderModule({ code: list.texts[s.module]!, label: p.name })) };
      }
      if (p.of.layout !== 'auto') desc['layout'] = once(layouts, `|${p.of.layout.join()}`, () => raw.createPipelineLayout({ bindGroupLayouts: (p.of.layout as readonly string[]).map((l) => once(layouts, l, () => raw.createBindGroupLayout({ entries: list.layouts[l]! }))) }));
      made = p.of.compute !== undefined ? (raw.createComputePipelineAsync?.(desc) ?? Promise.resolve(raw.createComputePipeline(desc))) : (raw.createRenderPipelineAsync?.(desc) ?? Promise.resolve(raw.createRenderPipeline(desc)));
    } catch {
      this.refusals += 1;
    } finally {
      scope = device.popErrorScope?.();
    }
    await Promise.all([
      scope?.catch(() => undefined),
      made?.then((pipeline) => void held.set(p.key, pipeline), () => void (this.refusals += 1)),
    ]);
  }
}
