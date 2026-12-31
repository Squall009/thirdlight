/** Direct draws: what is recorded is what three's own backend records for the same draws, one after another. */
import * as THREE from 'three';
import * as WEBGPU from 'three/webgpu';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { directDrawOf, drawDirect, type DirectRecord, type PassData } from './direct-draw';
import { SharedBindGroups } from './shared-bind-groups';

type Call = readonly unknown[];

/** three's backend as far as drawing goes, with its data of each thing. */
class Card {
  private readonly data = new Map<object, object>();
  readonly draw = (WEBGPU as unknown as { WebGPUBackend: { prototype: { draw(record: object, info: object): void } } }).WebGPUBackend.prototype.draw;
  readonly _draw = (WEBGPU as unknown as { WebGPUBackend: { prototype: { _draw: unknown } } }).WebGPUBackend.prototype._draw;
  get(o: object): object {
    let d = this.data.get(o);
    if (d === undefined) this.data.set(o, (d = {}));
    return d;
  }
}

/** A pass that notes what is recorded into it. */
function newPass(): { calls: Call[]; data: PassData } {
  const calls: Call[] = [];
  const currentPass = new Proxy({}, { get: (_, name) => (name === 'setBlendConstant' ? undefined : (...a: unknown[]) => void calls.push([name, ...a])) });
  return { calls, data: { currentPass, currentSets: { attributes: [], bindingGroups: [], pipeline: null, index: null } } as unknown as PassData };
}

describe('direct draws', () => {
  const card = new Card();
  const had = (globalThis as { GPURenderBundleEncoder?: unknown }).GPURenderBundleEncoder;
  beforeAll(() => void ((globalThis as { GPURenderBundleEncoder?: unknown }).GPURenderBundleEncoder ??= class {}));
  afterAll(() => void ((globalThis as { GPURenderBundleEncoder?: unknown }).GPURenderBundleEncoder = had));

  const context = {};
  const camera = new THREE.PerspectiveCamera();
  const named = (o: object, what: object): object => Object.assign(card.get(o), what) && o;
  const pipelines = ['a', 'b'].map((name) => named({}, { pipeline: { name } }));
  const groups = ['camera', 'one', 'two'].map((name) => named({}, { group: { name } }));
  const record = (geometry: THREE.BufferGeometry, pipeline: object, bindings: object[], material: THREE.Material = new THREE.Material(), draw: { vertexCount: number; firstVertex: number; instanceCount: number } | null = { vertexCount: 6, firstVertex: 3, instanceCount: 2 }): DirectRecord => {
    const vertices = Object.values(geometry.attributes) as object[];
    for (const b of [...vertices, geometry.index, geometry.indirect].filter((x) => x !== null && x !== undefined)) named(b, { buffer: { of: b } });
    return {
      object: new THREE.Mesh(geometry, material), material, geometry, pipeline, context, camera,
      getIndex: () => geometry.index, getVertexBuffers: () => vertices, getBindings: () => bindings, getDrawParameters: () => draw,
      getIndirect: () => geometry.indirect, getIndirectOffset: () => geometry.indirectOffset,
    } as never;
  };
  /** The draws of a pass, recorded by three and here. */
  const both = (records: readonly DirectRecord[]): { three: Call[]; here: Call[]; counted: Call[][] } => {
    const three = newPass();
    const here = newPass();
    const counted: Call[][] = [[], []];
    const count = (to: Call[]): { update(...a: unknown[]): void } => ({ update: (...a) => void to.push(a) });
    Object.assign(card.get(context), three.data);
    for (const r of records) card.draw(r, count(counted[0]!));
    for (const r of records) expect(drawDirect(directDrawOf(r, card)!, here.data, card, count(counted[1]!))).toBe(true);
    return { three: three.calls, here: here.calls, counted };
  };
  const box = (): THREE.BufferGeometry => new THREE.BoxGeometry(1, 1, 1);

  it('record what three records, setting only what is not set yet', () => {
    const geometry = box();
    const other = box();
    const large = box();
    large.setIndex(new THREE.Uint32BufferAttribute([0, 1, 2], 1));
    const bare = box().toNonIndexed();
    const [a, b] = pipelines as [object, object];
    const [c, one, two] = groups as [object, object, object];
    const { three, here, counted } = both([
      record(geometry, a, [c, one]), record(geometry, a, [c, two]), record(other, b, [c, two]), record(large, b, [c]), record(bare, a, [c, one]), record(geometry, a, [c, one]),
      record(geometry, a, [c, one], undefined, null),
    ]);
    expect(here).toEqual(three);
    expect(here.filter(([n]) => n === 'setPipeline')).toHaveLength(3);
    expect(counted[1]).toEqual(counted[0]);
  });

  it('record what the card counts itself, one draw or a list of them', () => {
    const [a] = pipelines as [object];
    const [c] = groups as [object];
    const counted = (offset: number | number[], geometry = box()): THREE.BufferGeometry => Object.assign(geometry, { indirect: new THREE.BufferAttribute(new Uint32Array(5), 5), indirectOffset: offset });
    const { three, here } = both([record(counted(20), a, [c]), record(counted([0, 40]), a, [c]), record(counted(16, box().toNonIndexed()), a, [c])]);
    expect(here).toEqual(three);
    expect(here.filter(([n]) => String(n).includes('ndirect'))).toHaveLength(4);
  });

  it('take what the card holds now, and leave the draw to three where something is not as it was', () => {
    const geometry = box();
    const r = record(geometry, pipelines[0]!, [groups[0]!]);
    const d = directDrawOf(r, card)!;
    const info = { update: () => undefined };
    const anew = { name: 'anew' };
    Object.assign(card.get(groups[0]!), { group: anew });
    const pass = newPass();
    expect(drawDirect(d, pass.data, card, info)).toBe(true);
    expect(pass.calls).toContainEqual(['setBindGroup', 0, anew]);
    expect(drawDirect(d, {}, card, info)).toBe(false);
    Object.assign(r, { pipeline: pipelines[1] });
    expect(drawDirect(d, newPass().data, card, info)).toBe(false);
  });

  describe('of the same things again and again', () => {
    const bundled: { readonly of: Call[]; readonly context: object }[] = [];
    /** The card with what records a draw by itself. */
    const recorder = Object.assign(Object.create(card) as Card, {
      pipelineUtils: {
        createBundleEncoder: (into: object) => {
          const { calls, data } = newPass();
          return new Proxy({}, { get: (_, name) => (name === 'finish' ? () => (bundled.push({ of: calls, context: into }), bundled.at(-1)!) : (data.currentPass as unknown as Record<string | symbol, unknown>)[name]) }) as never;
        },
      },
    });
    const info = { update: () => undefined };
    const group = (name: string): object => named({}, { group: { name } });
    /** One pass of `d` alone: what it recorded. */
    const alone = (d: ReturnType<typeof directDrawOf>, at: object | null = context): Call[] => {
      const pass = newPass();
      expect(drawDirect(d!, pass.data, recorder, info, at)).toBe(true);
      return pass.calls;
    };
    /** Draws `d` until it is executed as recorded by itself: how many it took. */
    const untilRecorded = (d: ReturnType<typeof directDrawOf>): number => {
      for (let n = 1; n < 100; n += 1) if (alone(d)[0]![0] === 'executeBundles') return n;
      return Number.NaN;
    };

    it('are recorded by themselves, and leave the pass with nothing set', () => {
      const d = directDrawOf(record(box(), pipelines[0]!, [groups[0]!, group('own')]), card);
      const first = alone(d);
      // The first draw notes its things, eight more are made with the same.
      expect(untilRecorded(d)).toBe(8);
      const made = bundled.at(-1)!;
      expect(made).toEqual({ of: first, context });
      const next = directDrawOf(record(box(), pipelines[0]!, [groups[0]!, group('next')]), card);
      const pass = newPass();
      const { currentSets } = pass.data;
      for (const [who, times] of [[next, 1], [d, 2], [next, 1]] as const) for (let k = 0; k < times; k += 1) drawDirect(who!, pass.data, recorder, info, context);
      expect(pass.calls.filter(([n]) => n === 'executeBundles')).toEqual([['executeBundles', [made]], ['executeBundles', [made]]]);
      expect(pass.calls.filter(([n]) => n === 'setPipeline')).toHaveLength(2);
      expect(pass.data.currentSets).not.toBe(currentSets);
    });

    it('are made by their own calls again once one is another, and recorded after twice as many', () => {
      const own = group('first');
      const d = directDrawOf(record(box(), pipelines[0]!, [groups[0]!, own]), card);
      untilRecorded(d);
      Object.assign(card.get(own), { group: { name: 'second' } });
      expect(alone(d)).toContainEqual(['setBindGroup', 1, { name: 'second' }]);
      expect(untilRecorded(d)).toBe(16);
      expect(bundled.at(-1)!.of).toContainEqual(['setBindGroup', 1, { name: 'second' }]);
      // One that served long is worth recording as soon as the first was.
      for (let k = 0; k < 40; k += 1) alone(d);
      Object.assign(card.get(own), { group: { name: 'third' } });
      alone(d);
      expect(untilRecorded(d)).toBe(8);
    });

    it('are made by their own calls again once something a shared group binds is exchanged in it', () => {
      // A group shared among draws, as three keeps it (`shared-bind-groups.ts`).
      const shared = new SharedBindGroups();
      const layout = {};
      const entries = [{ binding: 0, buffer: { type: 'uniform' } }, { binding: 1 }];
      shared.layoutOf({ name: 'object', bindings: [{ isUniformBuffer: true, byteLength: 128 }, {}] }, entries, () => true);
      shared.madeLayout(layout, entries);
      const texture = {};
      const placed = shared.groupOf({ layout, entries: [{ binding: 0, resource: { buffer: {}, offset: 256, size: 128 } }, { binding: 1, resource: texture }] }, () => ({ name: 'with the small one' }));
      const d = directDrawOf(record(box(), pipelines[0]!, [groups[0]!, named({}, { group: placed })]), card);
      untilRecorded(d);
      shared.exchange(new Set([texture]), {}, () => ({ name: 'with the large one' }));
      expect(alone(d)).toContainEqual(['setBindGroup', 1, placed]);
      expect(untilRecorded(d)).toBe(16);
    });

    it('are another with other numbers, another buffer, or a place elsewhere among the counted', () => {
      const params = { vertexCount: 36, firstVertex: 0, instanceCount: 3 };
      const geometry = box();
      const d = directDrawOf(record(geometry, pipelines[0]!, [groups[0]!], undefined, params), card);
      untilRecorded(d);
      params.instanceCount = 4;
      expect(alone(d)).toContainEqual(['drawIndexed', 36, 4, 0, 0, 0]);
      untilRecorded(d);
      Object.assign(card.get(geometry.index!), { buffer: { of: 'anew' } });
      expect(alone(d)).toContainEqual(['setIndexBuffer', { of: 'anew' }, 'uint16']);
      const counted = Object.assign(box(), { indirect: new THREE.BufferAttribute(new Uint32Array(5), 5), indirectOffset: 20 as number | number[] });
      const c = directDrawOf(record(counted as never, pipelines[0]!, [groups[0]!]), card);
      untilRecorded(c);
      expect(bundled.at(-1)!.of.at(-1)).toEqual(['drawIndexedIndirect', { of: counted.indirect }, 20]);
      counted.indirectOffset = 40;
      expect(alone(c).at(-1)).toEqual(['drawIndexedIndirect', { of: counted.indirect }, 40]);
    });

    it('are always made by their own calls where the render they are in is not told', () => {
      const d = directDrawOf(record(box(), pipelines[0]!, [groups[0]!]), card);
      for (let k = 0; k < 20; k += 1) expect(alone(d, null)[0]![0]).toBe('setPipeline');
    });
  });

  it('hold nothing that needs more of the pass', () => {
    const hold = (m: THREE.Material): unknown => directDrawOf(record(box(), pipelines[0]!, [], m), card);
    expect(hold(Object.assign(new THREE.Material(), { stencilWrite: true }))).toBeNull();
    expect(hold(Object.assign(new THREE.Material(), { blending: THREE.CustomBlending }))).toBeNull();
    expect(hold(Object.assign(new THREE.Material(), { transparent: true }))).not.toBeNull();
  });
});
