/**
 * Vertices packed for the graphics card: what lies where, what is sent after a write, who shares a pack, and that it
 * goes with the last geometry drawn from it.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { installVertexPacks, PACK_COUNTS_KEY, VertexPack, type PackView, type VertexPacks } from './vertex-packs';

type Any = THREE.BufferAttribute | PackView;
interface Data {
  version?: number;
  buffer?: object;
}

class RenderObject {
  attributes: Any[] | null = null;
  vertexBuffers: object[] | null = null;
  constructor(readonly renderer: object, readonly geometry: THREE.BufferGeometry, readonly reads: readonly string[]) {}
  getAttributes(): Any[] {
    if (this.attributes !== null) return this.attributes;
    this.attributes = this.reads.map((n) => this.geometry.getAttribute(n) as THREE.BufferAttribute);
    this.vertexBuffers = [...this.attributes];
    return this.attributes;
  }
}

interface Drawing {
  readonly packs: VertexPacks | null;
  /** What three does before a draw of `g` whose program reads `reads`. */
  draw(g: THREE.BufferGeometry, ...reads: string[]): RenderObject;
  readonly wrote: { at: number; bytes: number[] }[];
  readonly made: object[];
  readonly freed: object[];
  letGo(a: object): void;
}

/** Three's renderer, as far as a draw's vertices go. */
function renderer(search = '?vertexPacks=on'): Drawing {
  const [wrote, made, freed]: [Drawing['wrote'], object[], object[]] = [[], [], []];
  const data = new Map<object, Data>();
  const get = (a: object): Data => {
    if (!data.has(a)) data.set(a, {});
    return data.get(a)!;
  };
  const attributes = {
    has: (a: object) => data.has(a),
    get,
    update(a: { readonly version: number; readonly array: unknown }) {
      const d = get(a);
      if (d.version === undefined) {
        made.push(a);
        void a.array;
        d.buffer = {};
      }
      // (Three forgets what was written once it has sent it.)
      if (d.version !== a.version) (a as Partial<THREE.BufferAttribute>).clearUpdateRanges?.();
      d.version = a.version;
    },
    delete: (a: object): unknown => (freed.push(a), data.delete(a)),
  };
  const r = {
    backend: { isWebGPUBackend: true, device: { queue: { writeBuffer: (_: object, at: number, bytes: Uint8Array) => void wrote.push({ at, bytes: [...bytes] }) } }, get },
    _attributes: attributes,
    _objects: { createRenderObject: (g: THREE.BufferGeometry, reads: readonly string[]): RenderObject => new RenderObject(r, g, reads) },
  };
  const packs = installVertexPacks(r, search);
  const draw: Drawing['draw'] = (g, ...reads) => {
    const o = r._objects.createRenderObject(g, reads);
    for (const a of o.getAttributes()) attributes.update(((a as PackView).data ?? a) as never);
    return o;
  };
  return { packs, draw, wrote, made, freed, letGo: (a) => void attributes.delete(a) };
}

function shape(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 1, 2, 3, 4, 5]), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array([10, 11, 12, 13, 14, 15]), 3, true));
  g.setAttribute('uv', new THREE.BufferAttribute(new Uint16Array([1, 2, 3, 4]), 2));
  return g;
}

/** Another geometry with the attributes of `g`. */
function levelOf(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const level = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(g.attributes)) level.setAttribute(name, a);
  return level;
}

const task = (): Promise<void> => new Promise((done) => void setTimeout(done));

describe('packed vertices', () => {
  it('lie vertex after vertex, each attribute at a multiple of four bytes, for whatever a program reads', () => {
    const { draw, packs } = renderer();
    const g = shape();
    const o = draw(g, 'uv', 'position');
    const [uv, position] = o.getAttributes() as PackView[];
    const { data } = uv!;
    expect(o.vertexBuffers).toHaveLength(1);
    expect(o.vertexBuffers![0]).toBe(data);
    expect(draw(g, 'color').vertexBuffers![0]).toBe(data);
    expect([uv!.offset, position!.offset, data.stride]).toEqual([16, 0, 20]);
    expect([uv!.array.constructor, uv!.itemSize]).toEqual([Uint16Array, 2]);
    const view = new DataView(data.array.buffer);
    expect([0, 4, 8].map((i) => view.getFloat32(20 + i, true))).toEqual([3, 4, 5]);
    expect([12, 13, 14, 15].map((i) => view.getUint8(20 + i))).toEqual([13, 14, 15, 0]);
    expect([16, 18].map((i) => view.getUint16(20 + i, true))).toEqual([3, 4]);
    expect(packs!.counts).toMatchObject({ packs: 1, bytes: 40, written: 0 });
    expect((globalThis as Record<string, unknown>)[PACK_COUNTS_KEY]).toBe(packs!.counts);
    expect(packs!.counts.ms).toBeGreaterThanOrEqual(packs!.counts.longestMs);
  });

  it('are sent again where something was written', () => {
    const { draw, wrote } = renderer();
    const g = shape();
    draw(g, 'position');
    draw(g, 'position');
    expect(wrote).toEqual([]);
    const color = g.getAttribute('color') as THREE.BufferAttribute;
    color.setX(1, 1);
    color.addUpdateRange(3, 1);
    color.needsUpdate = true;
    draw(g, 'position');
    expect(wrote.map((w) => [w.at, w.bytes.length, w.bytes.slice(12, 16)])).toEqual([[20, 20, [255, 14, 15, 0]]]);
    expect(color.updateRanges).toEqual([]);
    g.getAttribute('position').needsUpdate = true;
    draw(g, 'position');
    expect(wrote.map((w) => w.bytes.length)).toEqual([20, 40]);
  });

  /** 3,000 vertices, each attribute's numbers counted up. */
  const large = (): THREE.BufferGeometry => {
    const g = new THREE.BufferGeometry();
    const kinds = { position: [Float32Array, 3], uv: [Float32Array, 2], color: [Uint8Array, 4], skin: [Float32Array, 4], part: [Uint32Array, 1] } as const;
    for (const [name, [Kind, size]] of Object.entries(kinds)) g.setAttribute(name, new THREE.BufferAttribute(new Kind(3000 * size).map((_, i) => i), size));
    return g;
  };
  const write = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, vertex: number, count: number): void => {
    (a as THREE.BufferAttribute).addUpdateRange(vertex * a.itemSize, count * a.itemSize);
    a.needsUpdate = true;
  };

  it('are sent in the parts written, those that lie near each other together', () => {
    const { draw, wrote } = renderer();
    const g = large();
    const stride = (draw(g, 'position').vertexBuffers![0] as VertexPack).stride;
    for (const [at, n] of [[2900, 50], [10, 5], [40, 10]] as const) for (const name of ['position', 'uv']) write(g.getAttribute(name), at, n);
    draw(g, 'position');
    expect(wrote.map((w) => [w.at / stride, w.bytes.length / stride])).toEqual([[10, 40], [2900, 50]]);
  });

  it('hold every kind of numbers as they are', () => {
    const g = large();
    const pack = new VertexPack(Object.values(g.attributes) as never);
    const bytes = pack.bytes(100, 200);
    for (const [name, a] of Object.entries(g.attributes) as [string, THREE.BufferAttribute][]) {
      const { offset } = pack.viewOf(a)!;
      const size = a.itemSize * a.array.BYTES_PER_ELEMENT;
      const source = new Uint8Array(a.array.buffer);
      for (const v of [100, 199]) expect([...bytes.subarray((v - 100) * pack.stride + offset, (v - 100) * pack.stride + offset + size)], name).toEqual([...source.subarray(v * size, (v + 1) * size)]);
    }
  });

  it('know what was written though three sent it to a buffer of the attribute itself and forgot, and leave three to know it', () => {
    const { draw, wrote, packs } = renderer();
    const g = large();
    draw(g, 'position');
    const alone = new THREE.BufferGeometry();
    const position = g.getAttribute('position') as THREE.BufferAttribute;
    alone.setAttribute('position', position);
    draw(alone, 'position');
    for (const first of [alone, g]) {
      write(position, 500, 20);
      write(g.getAttribute('uv'), 500, 20);
      draw(first, 'position');
      // Drawn by itself last, it still finds what to send.
      if (first === g) expect(position.updateRanges.length).toBe(1);
      draw(first === g ? alone : g, 'position');
      expect(position.updateRanges).toEqual([]);
    }
    expect(wrote.length).toBe(2);
    expect(packs!.counts.written).toBe(40);
    draw(alone, 'position');
    position.needsUpdate = true;
    draw(alone, 'position');
    draw(g, 'position');
    expect(packs!.counts.written).toBe(3040);
  });

  it('leave out what is there once a copy, written every frame or not a vertex each', () => {
    const { draw } = renderer();
    const g = shape();
    g.setAttribute('place', new THREE.InstancedBufferAttribute(new Float32Array(8), 4));
    g.setAttribute('wave', new THREE.BufferAttribute(new Float32Array(4), 2).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('few', new THREE.BufferAttribute(new Float32Array(1), 1));
    g.setAttribute('kind', new THREE.BufferAttribute(new Uint8Array(2), 1));
    const own = ['place', 'wave', 'few', 'kind'];
    const { vertexBuffers } = draw(g, 'position', ...own);
    own.forEach((n, i) => expect(vertexBuffers![i + 1]).toBe(g.getAttribute(n)));
    expect(vertexBuffers![0]).toBeInstanceOf(VertexPack);
  });

  it('are shared by geometries with the same attributes, and by those only', () => {
    const { draw, made } = renderer();
    const g = shape();
    const other = shape();
    other.setAttribute('position', g.getAttribute('position'));
    expect(draw(levelOf(g), 'position').vertexBuffers![0]).toBe(draw(g, 'position').vertexBuffers![0]);
    const alone = draw(other, 'position', 'uv').vertexBuffers!;
    expect(alone[0]).toBe(other.getAttribute('position'));
    expect(alone[1]).toBe(other.getAttribute('uv'));
    expect(made.length).toBe(3);
    // One of its two is there by itself now.
    const third = new THREE.BufferGeometry();
    third.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    third.setAttribute('uv', other.getAttribute('uv'));
    expect(draw(third, 'position').vertexBuffers![0]).toBe(third.getAttribute('position'));
  });

  it('go with the last geometry drawn from them, whatever three lets go of before', async () => {
    const { draw, letGo, freed, packs } = renderer();
    const g = shape();
    const level = levelOf(g);
    const pack = draw(g, 'position').vertexBuffers![0]!;
    draw(level, 'position');
    letGo(pack);
    g.dispose();
    await task();
    expect(freed.length).toBe(0);
    level.dispose();
    expect(freed.length).toBe(0);
    await task();
    expect(freed.length).toBe(1);
    expect(freed[0]).toBe(pack);
    expect(packs!.counts.packs).toBe(0);
    expect(draw(level, 'position').vertexBuffers![0]).toBe(pack);
    expect(packs!.counts.packs).toBe(1);
  });

  it('keep the position apart where the page asks for that, and are not there where it does not ask', () => {
    const { draw } = renderer('?vertexPacks=split');
    const g = shape();
    const { vertexBuffers } = draw(g, 'position', 'color', 'uv');
    expect(vertexBuffers![0]).toBe(g.getAttribute('position'));
    expect(vertexBuffers!.length).toBe(2);
    expect(renderer('').packs).toBeNull();
  });
});
