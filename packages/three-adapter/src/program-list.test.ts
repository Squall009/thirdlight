import { describe, expect, it, vi } from 'vitest';

import { mergeProgramLists, ProgramList, programListOf, type ProgramListDoc } from './program-list';

interface Made {
  readonly code: string;
  readonly fields: Record<string, unknown>;
}

/** A device that notes what it is asked to make, gives a pipeline a turn later, and refuses texts that say so. */
function gpu(): { device: never; made: Made[]; open: () => number } {
  const made: Made[] = [];
  let open = 0;
  const make = (d: Record<string, unknown>): object => {
    const { fragment, compute, layout } = d as { fragment?: { module: { code: string } }; compute?: { module: { code: string } }; layout: unknown };
    const { code } = (fragment ?? compute)!.module;
    if (code === 'refused') throw new Error('refused');
    made.push({ code, fields: { ...d, layout } });
    return { pipeline: code };
  };
  const later = async (d: Record<string, unknown>): Promise<object> => {
    open += 1;
    await Promise.resolve();
    open -= 1;
    return make(d);
  };
  const device = {
    lost: new Promise(() => undefined),
    pushErrorScope() {},
    popErrorScope: async () => null,
    createShaderModule: ({ code }: { code: string }) => ({ code }),
    createBindGroupLayout: (d: object) => ({ ...d }),
    createPipelineLayout: (d: object) => ({ ...d }),
    createRenderPipeline: make,
    createComputePipeline: make,
    createRenderPipelineAsync: later,
    createComputePipelineAsync: later,
  };
  return { device: device as never, made, open: () => open };
}

interface Asks {
  createShaderModule(d: { code: string }): object;
  createBindGroupLayout(d: { entries: unknown[] }): object;
  createPipelineLayout(d: { bindGroupLayouts: object[] }): object;
  createRenderPipeline(d: object): object;
}

/** What the renderer asks for to draw a material: one descriptor, emptied once it was handed over. */
function draw(device: never, code: string, state: object = {}, label = `renderPipeline_${code}_7`): void {
  const d = device as Asks;
  const layout = d.createPipelineLayout({ bindGroupLayouts: [d.createBindGroupLayout({ entries: [{ binding: 0, visibility: 3, buffer: { type: 'uniform' } }] })] });
  const desc: Record<string, unknown> = {
    label, layout,
    vertex: { module: d.createShaderModule({ code: `vertex of ${code}` }), entryPoint: 'main', buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }] },
    fragment: { module: d.createShaderModule({ code }), entryPoint: 'main', targets: [{ format: 'rgba16float', blend: undefined, writeMask: 15 }] },
    primitive: { topology: 'triangle-list' }, multisample: { count: 1 }, ...state,
  };
  try {
    d.createRenderPipeline(desc);
  } finally {
    for (const k of Object.keys(desc)) desc[k] = undefined;
  }
}

/** A list as a page that drew these recorded it. */
function recorded(level: string, codes: readonly string[]): ProgramListDoc {
  const { device } = gpu();
  const list = new ProgramList(null);
  list.attach(device);
  list.follow(level);
  for (const c of codes) draw(device, c);
  return JSON.parse(JSON.stringify(list.doc())) as ProgramListDoc;
}

const settled = (list: ProgramList): Promise<void> => vi.waitFor(() => expect(list.progress().ready).toBe(true));

describe('the list of a game\'s GPU programs', () => {
  it('makes from the list alone what the renderer asked for in the page it was recorded in', async () => {
    const first = gpu();
    const list = new ProgramList(null);
    list.attach(first.device);
    list.follow('high');
    draw(first.device, 'bark', { depthStencil: { format: 'depth24plus', depthCompare: 'less' } });
    const second = gpu();
    const next = new ProgramList({ read: async () => [JSON.parse(JSON.stringify(list.doc())) as ProgramListDoc], keep() {} });
    next.attach(second.device);
    next.follow('high');
    next.compile();
    await settled(next);
    expect(second.made).toHaveLength(1);
    const plain = (m: Made): unknown => JSON.parse(JSON.stringify({ ...m.fields, label: '' }));
    expect(plain(second.made[0]!)).toEqual(plain(first.made[0]!));
    expect(next.doc().programs).toEqual([]);
    expect(list.doc().programs[0]!.name).toBe('bark');
  });

  it('compiles all of the quality level drawn, says exactly how far it is, and another level once it is chosen', async () => {
    const { device, made, open } = gpu();
    const codes = Array.from({ length: 40 }, (_, n) => `high ${n}`);
    const list = new ProgramList({ read: async () => [recorded('high', codes), recorded('low', ['low', 'high 0'])], keep() {} });
    list.attach(device);
    list.follow('high');
    expect(list.progress()).toEqual({ done: 0, total: 0, ready: false });
    list.compile();
    await vi.waitFor(() => expect(list.progress().total).toBe(40));
    expect(open()).toBeLessThanOrEqual(16);
    await settled(list);
    expect(list.progress()).toEqual({ done: 40, total: 40, ready: true });
    list.follow('low');
    expect(list.progress().ready).toBe(false);
    await settled(list);
    // What both levels draw is there already.
    expect(made.slice(40).map((m) => m.code)).toEqual(['low']);
  });

  it('keeps for the next start what no list had, and names it', async () => {
    vi.useFakeTimers();
    const kept: ProgramListDoc[] = [];
    const { device } = gpu();
    const list = new ProgramList({ read: async () => [recorded('high', ['bark'])], keep: (d) => void kept.push(d) });
    list.attach(device);
    draw(device, 'sky');
    list.follow('high');
    list.compile();
    await vi.advanceTimersByTimeAsync(1);
    draw(device, 'bark');
    draw(device, 'parachute');
    expect(list.missing().sort()).toEqual(['parachute', 'sky']);
    await vi.advanceTimersByTimeAsync(10_000);
    // What comes later is handed over alone, with its own texts.
    draw(device, 'river');
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
    expect(kept.map((d) => d.programs.map((p) => p.name).sort())).toEqual([['parachute', 'sky'], ['river']]);
    expect(Object.values(kept[1]!.texts).filter((t) => !t.includes('river'))).toEqual([]);
  });

  it('is done with a program this machine refuses, and compiles all again on a new device', async () => {
    const good = recorded('high', ['bark', 'sky']);
    const bad: ProgramListDoc = { ...good, texts: Object.fromEntries(Object.entries(good.texts).map(([k, t]) => [k, t === 'sky' ? 'refused' : t])) };
    const first = gpu();
    const list = new ProgramList({ read: async () => [bad], keep() {} });
    list.attach(first.device);
    list.follow('high');
    list.compile();
    await settled(list);
    expect(list.progress()).toEqual({ done: 2, total: 2, ready: true });
    expect(list.refused()).toBe(1);
    const second = gpu();
    list.attach(second.device);
    await settled(list);
    expect(second.made.map((m) => m.code)).toEqual(['bark']);
  });

  it('holds nobody up where there is no WebGPU device or no list', async () => {
    const without = new ProgramList({ read: async () => [recorded('high', ['bark'])], keep() {} });
    without.none();
    without.follow('low');
    expect(without.progress().ready).toBe(false);
    without.compile();
    expect(without.progress().ready).toBe(true);
    const unlisted = new ProgramList({ read: () => Promise.reject(new Error('no file')), keep() {} });
    unlisted.attach(gpu().device);
    unlisted.follow('high');
    unlisted.compile();
    await settled(unlisted);
    expect(unlisted.progress().total).toBe(0);
  });

  it('merges lists by program, and drops what is not whole', () => {
    const [high, low] = [recorded('high', ['bark', 'sky']), recorded('low', ['bark'])];
    const both = mergeProgramLists([high, low]);
    expect(both.programs.map((p) => [p.name, p.levels])).toEqual(expect.arrayContaining([['bark', ['high', 'low']], ['sky', ['high']]]));
    expect(Object.keys(both.texts)).toHaveLength(4);
    expect(programListOf({ ...both, texts: {} })?.programs).toEqual([]);
    expect(programListOf({ v: 2 })).toBeNull();
  });
});
