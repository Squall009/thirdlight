import { describe, expect, it } from 'vitest';

import { SharedBindGroups, teachEncoder, type BindEntry } from './shared-bind-groups';

const PAGE = { page: 1 };
const uniform = { isUniformBuffer: true, byteLength: 256 };
const small = (bytes: number): boolean => bytes <= 1024;

/** Bind groups of three's layout for `bindings`, and how they were made. */
function groups(name: string, bindings: { isUniformBuffer?: boolean; byteLength?: number }[]) {
  const shared = new SharedBindGroups();
  const entries = bindings.map((b, binding): { binding: number; buffer?: { hasDynamicOffset?: boolean } } => (b.isUniformBuffer === true ? { binding, buffer: {} } : { binding }));
  shared.layoutOf({ name, bindings }, entries, small);
  const layout = {};
  shared.madeLayout(layout, entries);
  const made: BindEntry[][] = [];
  const group = (...resources: unknown[]): object => {
    const e = resources.map((resource, binding) => ({ binding, resource }));
    return shared.groupOf({ layout, entries: e }, () => (made.push(e), { made: made.length }));
  };
  return { shared, entries, layout, made, group };
}

/** What a pass was told by `setBindGroup`, given `group`. */
function told(group: unknown, ...rest: [Uint32Array?]): unknown[] {
  const calls: unknown[][] = [];
  class Pass {
    setBindGroup(...a: unknown[]): void {
      calls.push(a);
    }
  }
  teachEncoder(Pass.prototype);
  // (A second renderer's: the pass is taught once.)
  teachEncoder(Pass.prototype);
  (new Pass().setBindGroup as (...a: unknown[]) => void)(1, group, ...rest);
  expect(calls).toHaveLength(1);
  return calls[0]!;
}

const at = (offset: number, size = 256, buffer: object = PAGE) => ({ buffer, offset, size });

describe('bind groups that hold the same', () => {
  it('are one for objects of the same textures, each with its own place in the page', () => {
    const [texture, other] = [{}, {}];
    const g = groups('object', [uniform, {}]);
    expect(g.entries[0]!.buffer).toEqual({ hasDynamicOffset: true });
    const [a, b, c] = [g.group(at(0), texture), g.group(at(512), texture), g.group(at(768), other)];
    expect(a).not.toBe(b);
    expect(told(a)).toEqual([1, { made: 1 }, Uint32Array.of(0), 0, 1]);
    expect(told(b)).toEqual([1, { made: 1 }, Uint32Array.of(512), 0, 1]);
    expect(told(b)[1]).toBe(told(a)[1]);
    expect(told(c)).toEqual([1, { made: 2 }, Uint32Array.of(768), 0, 1]);
    expect(g.shared.counts()).toEqual({ asked: 3, made: 2 });
    // The group begins where the page does: the offset is the whole way.
    expect(g.made[0]![0]!.resource).toEqual(at(0));
    expect(g.made[1]![0]!.resource).toEqual(at(0));
  });

  it('are not one where a block has another size, lies in another page or a storage buffer is bound elsewhere', () => {
    const g = groups('object', [uniform, {}]);
    const store = {};
    const all = [g.group(at(0), at(0, 64, store)), g.group(at(0, 128), at(0, 64, store)), g.group(at(0, 256, {}), at(0, 64, store)), g.group(at(0), at(256, 64, store)), g.group(at(0), { buffer: store })];
    expect(new Set(all.map((x) => told(x)[1])).size).toBe(5);
  });

  it('leave more than two blocks, and those too large for a page, where they lie', () => {
    const g = groups('object', [{ isUniformBuffer: true, byteLength: 4096 }, uniform, uniform, uniform]);
    expect(g.entries.map((e) => e.buffer!.hasDynamicOffset === true)).toEqual([false, true, true, false]);
    const large = {};
    const a = g.group({ buffer: large }, at(256), at(512), at(1024));
    expect(told(a).slice(2)).toEqual([Uint32Array.of(256, 512), 0, 2]);
    expect(g.made[0]!.map((e) => e.resource)).toEqual([{ buffer: large }, at(0), at(0), at(1024)]);
    expect(told(g.group({ buffer: large }, at(256), at(512), at(2048)))[1]).not.toBe(told(a)[1]);
  });

  it('are the group itself where nothing has a place, or three sets others with the layout', () => {
    const textures = groups('object', [{}, {}]);
    const [x, y] = [{}, {}];
    expect(textures.group(x, y)).toBe(textures.group(x, y));
    expect(textures.group(y, x)).not.toBe(textures.group(x, y));
    expect(told(textures.group(x, y))).toEqual([1, { made: 1 }]);
    const camera = groups('cameraIndex', [uniform]);
    expect(camera.entries[0]!.buffer).toEqual({});
    expect(told(camera.group(at(256)))).toEqual([1, { made: 1 }]);
    // A group of a layout three did not make is made as it is asked for, each time.
    const own = { mine: true };
    const d = { layout: {}, entries: [{ binding: 0, resource: x }] };
    expect(camera.shared.groupOf(d, () => own)).toBe(own);
    expect(camera.shared.counts()).toEqual({ asked: 1, made: 1 });
    expect(told(own, Uint32Array.of(4))).toEqual([1, own, Uint32Array.of(4)]);
  });

  it('bind another texture in the place of one for all who hold them, and are found by it from then on', () => {
    const [texture, other, sharper] = [{}, {}, {}];
    const g = groups('object', [uniform, {}]);
    const [a, b, c] = [g.group(at(0), texture), g.group(at(512), texture), g.group(at(768), other)];
    const plain = groups('object', [{}, {}]);
    const p = plain.group(texture, other);
    const made: unknown[] = [];
    const make = (d: { layout?: object; entries: Iterable<BindEntry> }): object => (made.push([d.layout, [...d.entries].map((e) => e.resource)]), { again: made.length });
    g.shared.exchange(new Set([texture]), sharper, make);
    plain.shared.exchange(new Set([texture]), sharper, make);
    expect(made).toEqual([[g.layout, [at(0), sharper]], [plain.layout, [sharper, other]]]);
    expect([a, b, c].map((x) => told(x))).toEqual([
      [1, { again: 1 }, Uint32Array.of(0), 0, 1],
      [1, { again: 1 }, Uint32Array.of(512), 0, 1],
      [1, { made: 2 }, Uint32Array.of(768), 0, 1],
    ]);
    expect(told(p)).toEqual([1, { again: 2 }]);
    expect(told(g.group(at(256), sharper))[1]).toEqual({ again: 1 });
    expect(told(g.group(at(256), texture))[1]).toEqual({ made: 3 });
    expect(plain.group(sharper, other)).toBe(p);
  });

  it('bind the next texture too where an exchange made two of them alike', () => {
    const [texture, sharper, sharpest] = [{}, {}, {}];
    const g = groups('object', [uniform, {}]);
    const [a, b] = [g.group(at(0), texture), g.group(at(512), sharper)];
    let again = 0;
    const make = (): object => ({ again: (again += 1) });
    g.shared.exchange(new Set([texture]), sharper, make);
    g.shared.exchange(new Set([sharper]), sharpest, make);
    expect([a, b].map((x) => told(x)[1])).toEqual(expect.arrayContaining([{ again: 2 }, { again: 3 }]));
    // What is bound no more is exchanged for nobody.
    g.shared.exchange(new Set([sharper]), {}, make);
    expect(again).toBe(3);
  });
});
