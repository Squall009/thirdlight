/**
 * Streamed textures changing levels over frames: driven through the page's streamer with a renderer whose GPU textures
 * hold real bytes, so what each row of blocks of each layer and level reads after a change is compared with the file's.
 */
import { frameArbiter } from '@thirdlight/shared';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { planKtx2Parts, readKtx2Layout } from '@thirdlight/project-model';

import { frameTextureBudget, noteFrameTextureUpload } from './region-texture';
import { STAGE_EXCHANGES_A_FRAME, STAGE_WRITE_BYTES_A_FRAME } from './texture-stages';
import { createTextureStreamer, type AnyStreamed, type StreamSource } from './texture-streaming';
import type { ReachedLevels } from './texture-reached';

const BC7 = THREE.RGBA_BPTC_Format as number;
const RGBA = THREE.RGBAFormat as number;

/** A file of one shape: the bytes its levels transcode to, each row of blocks filled with a number of its own. */
class Shape {
  readonly levels: number;
  private readonly made = new Map<number, Uint8Array>();
  constructor(readonly edge: number, readonly layers: number, readonly format: number) {
    this.levels = Math.log2(edge) + 1;
  }
  side(level: number): number {
    return Math.max(1, this.edge >> level);
  }
  rows(level: number): number {
    return this.format === RGBA ? this.side(level) : Math.ceil(this.side(level) / 4);
  }
  rowBytes(level: number): number {
    return this.format === RGBA ? this.side(level) * 4 : this.rows(level) * 16;
  }
  mark(level: number, layer: number, row: number): number {
    return 1 + ((level * 37 + layer * 11 + row) % 251);
  }
  data(level: number): Uint8Array {
    const known = this.made.get(level);
    if (known !== undefined) return known;
    const [rows, n] = [this.rows(level), this.rowBytes(level)];
    const out = new Uint8Array(rows * n * this.layers);
    for (let z = 0; z < this.layers; z++) for (let r = 0; r < rows; r++) out.fill(this.mark(level, z, r), (z * rows + r) * n, (z * rows + r + 1) * n);
    this.made.set(level, out);
    return out;
  }
  bytes(from: number, to = this.levels): number {
    let n = 0;
    for (let l = from; l < to; l++) n += this.data(l).byteLength;
    return n;
  }
  /** A KTX2 with one byte a level: the level's number (`decode` makes the texels from it). */
  source(): StreamSource {
    const at = 80 + this.levels * 24;
    const bytes = new Uint8Array(at + this.levels);
    bytes.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
    const v = new DataView(bytes.buffer);
    for (const [o, n] of [[16, 1], [20, this.edge], [24, this.edge], [32, this.layers > 1 ? this.layers : 0], [36, 1], [40, this.levels], [44, 2]] as const) v.setUint32(o, n, true);
    for (let l = 0; l < this.levels; l++) {
      const p = at + (this.levels - 1 - l);
      bytes[p] = l;
      v.setUint32(80 + l * 24, p, true);
      v.setUint32(88 + l * 24, 1, true);
      v.setUint32(96 + l * 24, 1, true);
    }
    const r = readKtx2Layout(bytes);
    if (!r.ok) throw new Error(r.message);
    const parts = planKtx2Parts(r.layout, bytes.length, 128)!;
    return { parts: parts.map((p) => ({ offset: p.offset, byteLength: p.length, levels: p.levels })), read: (i) => Promise.resolve(bytes.subarray(parts[i]!.offset, parts[i]!.offset + parts[i]!.length)) };
  }
  readonly decode = (bytes: Uint8Array): Promise<THREE.CompressedTexture | THREE.DataTexture> => {
    const r = readKtx2Layout(bytes);
    if (!r.ok) throw new Error(r.message);
    // (Each decoding hands over data of its own.)
    const mips = r.layout.levels.map((l) => ({ data: this.data(bytes[l.offset]!).slice(), width: this.side(bytes[l.offset]!), height: this.side(bytes[l.offset]!) }));
    const top = mips[0]!;
    if (this.layers > 1) return Promise.resolve(new THREE.CompressedArrayTexture(mips as never, top.width, top.height, this.layers, this.format as never));
    if (this.format !== RGBA) return Promise.resolve(new THREE.CompressedTexture(mips as never, top.width, top.height, this.format as never));
    const t = new THREE.DataTexture(top.data as never, top.width, top.height, THREE.RGBAFormat);
    t.mipmaps = mips as never;
    return Promise.resolve(t);
  };
}

/** Twelve layers of 1,024; one picture of 4,096; one the GPU takes in plain pixels only; one that is no more than a frame's share. */
const STACK = new Shape(1024, 12, BC7);
const PICTURE = new Shape(4096, 1, BC7);
const PLAIN = new Shape(2048, 1, RGBA);
const SMALL = new Shape(1024, 1, BC7);

interface Gpu { width: number; layers: number; levels: number; destroyed: boolean; rows: Map<string, Uint8Array> }

/** A renderer that keeps textures as three does (storage once, let go on `dispose`), each row of blocks by the byte it holds. */
function fakeRenderer(shape: Shape, refuse: (width: number) => boolean = () => false) {
  const records = new Map<object, { texture?: Gpu; version?: number }>();
  const frame = { sent: 0, whole: 0, copied: 0, submits: 0 };
  const every: Gpu[] = [];
  const alive = (): Gpu[] => every.filter((t) => !t.destroyed);
  let refused = false;
  const rowsOf = (gpu: Gpu, level: number, layer: number): Uint8Array => {
    const key = `${level}:${layer}`;
    let rows = gpu.rows.get(key);
    if (rows === undefined) gpu.rows.set(key, (rows = new Uint8Array(shape.format === RGBA ? Math.max(1, gpu.width >> level) : Math.ceil(Math.max(1, gpu.width >> level) / 4))));
    return rows;
  };
  /** Rows of blocks as they are written: from `first` of each layer on. */
  const put = (gpu: Gpu, level: number, layer: number, layers: number, first: number, rows: number, data: Uint8Array): void => {
    const n = data.byteLength / layers / rows;
    for (let z = 0; z < layers; z++) {
      const into = rowsOf(gpu, level, layer + z);
      expect(first + rows).toBeLessThanOrEqual(into.length);
      for (let r = 0; r < rows; r++) into[first + r] = data[(z * rows + r) * n]!;
    }
  };
  const initTexture = (t: THREE.Texture): void => {
    const known = records.get(t);
    if (known?.version === t.version) return;
    const mips = t.mipmaps as unknown as { data: Uint8Array; width: number }[];
    const image = t.image as { width: number; depth?: number };
    const gpu: Gpu = known?.texture ?? { width: image.width, layers: image.depth ?? 1, levels: mips.length, destroyed: false, rows: new Map() };
    if (known === undefined) {
      every.push(gpu);
      if (refuse(gpu.width)) refused = true;
      const gone = (): void => {
        t.removeEventListener('dispose', gone);
        const r = records.get(t);
        if (r?.texture !== undefined) r.texture.destroyed = true;
        records.delete(t);
      };
      t.addEventListener('dispose', gone);
    }
    records.set(t, { texture: Object.assign(gpu, { destroy: () => void (gpu.destroyed = true) }), version: t.version });
    if (t.source.dataReady) {
      mips.forEach((m, l) => {
        put(gpu, l, 0, gpu.layers, 0, rowsOf(gpu, l, 0).length, m.data);
        frame.whole += m.data.byteLength;
      });
    }
    t.onUpdate?.(t);
  };
  type Place = { texture: Gpu; mipLevel: number; origin: { z: number } };
  type Copy = { from: Place; to: Place; size: { width: number; height: number; depthOrArrayLayers: number } };
  const copy = ({ from, to, size }: Copy): void => {
    const [src, dst] = [from.texture, to.texture];
    expect(src.destroyed || dst.destroyed).toBe(false);
    // Whole levels of one size, in whole blocks.
    const side = src.width >> from.mipLevel;
    expect(side).toBe(dst.width >> to.mipLevel);
    expect(size).toMatchObject(shape.format === RGBA ? { width: side, height: side } : { width: Math.ceil(side / 4) * 4, height: Math.ceil(side / 4) * 4 });
    for (let z = from.origin.z; z < from.origin.z + size.depthOrArrayLayers; z++) rowsOf(dst, to.mipLevel, z).set(rowsOf(src, from.mipLevel, z));
    frame.copied += 1;
  };
  const renderer = {
    initTexture,
    // (three makes both sure of their GPU texture first: not to be asked while it is making one.)
    copyTextureToTexture: () => expect.unreachable(),
    backend: {
      has: (t: object) => records.has(t),
      get: (t: object) => {
        if (!records.has(t)) records.set(t, {});
        return records.get(t)!;
      },
      copyTextureToTexture: () => undefined,
      device: {
        pushErrorScope: () => void (refused = false),
        popErrorScope: () => Promise.resolve(refused ? { message: 'out of memory' } : null),
        createCommandEncoder: () => {
          const copies: Copy[] = [];
          return { copyTextureToTexture: (from: Place, to: Place, size: Copy['size']) => void copies.push({ from, to, size }), finish: () => copies };
        },
        queue: {
          submit: (lists: Copy[][]) => {
            frame.submits += 1;
            for (const c of lists.flat()) copy(c);
          },
          writeTexture: (dst: { texture: Gpu; mipLevel: number; origin: { y: number; z: number } }, data: Uint8Array, layout: { bytesPerRow: number; rowsPerImage: number }, size: { depthOrArrayLayers: number }) => {
            expect(data.byteLength).toBe(layout.bytesPerRow * layout.rowsPerImage * size.depthOrArrayLayers);
            put(dst.texture, dst.mipLevel, dst.origin.z, size.depthOrArrayLayers, dst.origin.y / (shape.format === RGBA ? 1 : 4), layout.rowsPerImage, data);
            frame.sent += data.byteLength;
          },
        },
      },
    },
  };
  return { renderer, frame, alive, drawn: (t: THREE.Texture) => records.get(t)?.texture };
}

/** Every row of every layer and level of what a texture draws from is the file's, from `top` down. */
function expectWhole(shape: Shape, gpu: Gpu | undefined, top: number): void {
  expect(gpu).toMatchObject({ width: shape.edge >> top, layers: shape.layers, levels: shape.levels - top, destroyed: false });
  for (let l = top; l < shape.levels; l++) {
    for (let z = 0; z < shape.layers; z++) expect(gpu!.rows.get(`${l - top}:${z}`), `level ${l} layer ${z}`).toEqual(Uint8Array.from({ length: shape.rows(l) }, (_, r) => shape.mark(l, z, r)));
  }
}

async function page(shape: Shape, o: { readonly refuse?: (width: number) => boolean; readonly own?: boolean; readonly fill?: boolean; readonly budgetBytes?: number; readonly reached?: ReachedLevels } = {}) {
  const fake = fakeRenderer(shape, o.refuse);
  /** The data of every level decoded so far, and (`own`) every part read. */
  const decoded: Uint8Array[] = [];
  const read: Uint8Array[] = [];
  const decode: typeof shape.decode = async (bytes) => {
    const t = await shape.decode(bytes);
    decoded.push(...(t.mipmaps as unknown as { data: Uint8Array }[]).map((m) => m.data));
    return t;
  };
  const file = shape.source();
  const own = async (i: number): Promise<Uint8Array> => {
    const bytes = (await file.read(i)).slice();
    read.push(bytes);
    return bytes;
  };
  let clock = 0;
  const sizes: number[] = [];
  const streamer = createTextureStreamer({ budgetBytes: o.budgetBytes ?? 1 << 30, fill: o.fill === true, ...(o.reached !== undefined ? { reached: o.reached } : {}), now: () => clock, decode, onResize: (_i, _t, bytes) => sizes.push(bytes) });
  const root = await streamer.open('texture', o.own === true ? { parts: file.parts, own: true, read: own } : file);
  const map = root.clone() as AnyStreamed;
  const scene = new THREE.Scene();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ map }));
  mesh.position.z = -0.2;
  scene.add(mesh);
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 5000);
  const drawnMaps: THREE.Texture[] = [map];
  const frame = async (ms = 200, drawn: () => void = () => undefined): Promise<{ sent: number; whole: number }> => {
    Object.assign(fake.frame, { sent: 0, whole: 0 });
    clock += ms;
    streamer.update(scene, [{ camera, lines: 720 }], false, undefined, fake.renderer);
    for (const t of drawnMaps) fake.renderer.initTexture(t);
    drawn();
    for (let i = 0; i < 12; i++) await Promise.resolve();
    return { sent: fake.frame.sent, whole: fake.frame.whole };
  };
  const settle = async (): Promise<{ sent: number; whole: number }[]> => {
    const out = [];
    for (let i = 0; i < 60; i++) out.push(await frame());
    return out;
  };
  const until = async (there: () => boolean): Promise<void> => {
    for (let i = 0; !there(); i++) {
      if (i === 100) throw new Error(`not there after ${i} frames: ${JSON.stringify(streamer.observe())}`);
      await frame();
    }
  };
  const whole = (t: THREE.Texture, top: number): void => expectWhole(shape, fake.drawn(t), top);
  /** Of all that was decoded only what the texture holds is still in memory. */
  const nothingElse = (): void => {
    const held = new Set(map.stream!.levels.map((l) => l?.data));
    expect(decoded.length).toBeGreaterThan(0);
    for (const d of decoded) expect(d.byteLength > 0).toBe(held.has(d));
  };
  return { fake, streamer, root, map, mesh, drawnMaps, frame, settle, until, sizes, whole, decoded, read, nothingElse, state: () => streamer.observe().textures[0]! };
}

const heldOnCpu = (t: AnyStreamed): boolean[] => t.stream!.levels.map((l) => l !== null);

describe.each([['array', STACK], ['picture', PICTURE], ['picture in plain pixels', PLAIN]] as const)('a large %s changing levels over frames', (_name, shape) => {
  it('sharpens to full size with a bounded upload a frame, every row the file\'s, and one GPU texture left', async () => {
    const p = await page(shape);
    const frames = await p.settle();
    expect(p.state().resident).toBe(0);
    p.whole(p.map, 0);
    expect(Math.max(...frames.map((f) => f.sent + f.whole))).toBeLessThanOrEqual(STAGE_WRITE_BYTES_A_FRAME);
    expect(p.fake.alive()).toHaveLength(1);
    expect(p.sizes.at(-1)).toBe(p.state().bytes);
    p.streamer.dispose();
  });

  it('has the shares of several frames in one behind a screen that covers the picture', async () => {
    const changing = async (covered: boolean): Promise<number> => {
      frameArbiter.cover(covered);
      try {
        const p = await page(shape);
        const frames = await p.settle();
        p.whole(p.map, 0);
        p.streamer.dispose();
        return Math.max(...frames.map((f) => f.sent));
      } finally {
        frameArbiter.cover(false);
      }
    };
    // A level is sent whole at once there: more than a frame has where it is seen.
    expect(await changing(false)).toBeLessThanOrEqual(STAGE_WRITE_BYTES_A_FRAME);
    expect(await changing(true)).toBeGreaterThan(STAGE_WRITE_BYTES_A_FRAME);
  });

  it('draws what it had, whole, until the larger one is filled', async () => {
    const p = await page(shape);
    let last = p.state().resident;
    let partway = 0;
    for (let i = 0; i < 60; i++) {
      await p.frame(200, () => p.whole(p.map, p.state().resident));
      if (p.state().resident === last && p.streamer.observe().loading > 0) partway += 1;
      last = p.state().resident;
    }
    expect(last).toBe(0);
    expect(partway).toBeGreaterThan(2);
    p.streamer.dispose();
  });

  it('drops to a smaller budget at once, with nothing sent, and sharpens again', async () => {
    const p = await page(shape);
    await p.settle();
    p.streamer.setBudget(8 * 1024 * 1024);
    expect(await p.frame()).toEqual({ sent: 0, whole: 0 });
    const at = p.state().resident;
    expect(at).toBeGreaterThan(0);
    expect(p.state().bytes).toBeLessThanOrEqual(8 * 1024 * 1024);
    p.whole(p.map, at);
    p.streamer.setBudget(1 << 30);
    await p.settle();
    p.whole(p.map, 0);
    expect(p.fake.alive()).toHaveLength(1);
    p.streamer.dispose();
  });

  it('a budget cut while a larger one fills gives the fill up and leaves nothing behind', async () => {
    const p = await page(shape);
    await p.until(() => p.state().resident === 1 && p.streamer.observe().loading > 0);
    await p.frame();
    p.streamer.setBudget(1);
    await p.frame();
    expect(p.state().resident).toBe(p.state().tail);
    expect(p.streamer.pending()).toBe(0);
    expect(p.fake.alive()).toHaveLength(1);
    p.whole(p.map, p.state().tail);
    p.streamer.dispose();
  });

  it('a size the device refuses is not asked for again', async () => {
    const p = await page(shape, { refuse: (w) => w === shape.edge });
    await p.settle();
    expect(p.state()).toMatchObject({ resident: 1, top: 1 });
    p.whole(p.map, 1);
    expect(p.streamer.pending()).toBe(0);
    expect(p.fake.alive()).toHaveLength(1);
    p.streamer.dispose();
  });

  it('a stream closed while it fills lets its textures go', async () => {
    const p = await page(shape);
    await p.until(() => p.fake.alive().some((g) => g.width > shape.edge >> p.state().resident));
    p.drawnMaps.length = 0;
    p.map.dispose();
    p.root.dispose();
    await p.frame();
    await p.frame();
    expect(p.fake.alive()).toHaveLength(0);
    expect(p.streamer.observe()).toMatchObject({ loading: 0, textures: [] });
    p.streamer.dispose();
  });
});

describe.each([['array', STACK], ['picture', PICTURE], ['small picture', SMALL]] as const)('what a streamed %s keeps', (_name, shape) => {
  const above = shape.levels - 8;
  const join = (p: Awaited<ReturnType<typeof page>>): AnyStreamed => {
    const late = p.root.clone() as AnyStreamed;
    late.needsUpdate = true;
    p.drawnMaps.push(late);
    return late;
  };

  it('no level above the tail on the CPU, each sent once; three itself sent the tail alone', async () => {
    const p = await page(shape);
    const frames = await p.settle();
    p.whole(p.map, 0);
    expect(heldOnCpu(p.map)).toEqual(Array.from({ length: shape.levels }, (_, l) => l >= above));
    for (const m of p.map.mipmaps as unknown as { data: Uint8Array }[]) expect(m.data.byteLength).toBe(0);
    expect(frames.reduce((n, f) => n + f.whole, 0)).toBe(shape.bytes(above));
    expect(frames.reduce((n, f) => n + f.sent, 0)).toBe(shape.bytes(0, above));
    p.streamer.dispose();
  });

  it('one that joins later is filled from one already drawn, and so is one whose GPU texture went', async () => {
    const p = await page(shape);
    await p.settle();
    const late = join(p);
    expect(await p.frame()).toEqual({ sent: 0, whole: 0 });
    p.whole(late, 0);
    p.whole(p.map, 0);
    p.map.dispatchEvent({ type: 'dispose' } as never);
    // (Asked for by three twice, as when somebody marks it changed: filled once.)
    p.fake.frame.submits = 0;
    expect(await p.frame(200, () => ((p.map.needsUpdate = true), p.fake.renderer.initTexture(p.map)))).toEqual({ sent: 0, whole: 0 });
    expect(p.fake.frame.submits).toBe(1);
    p.whole(p.map, 0);
    expect(p.fake.alive()).toHaveLength(2);
    p.streamer.dispose();
  });

  it('the last to leave leaves its levels to who comes next, with nothing sent and one GPU texture left', async () => {
    const p = await page(shape);
    await p.settle();
    const second = join(p);
    await p.frame();
    p.drawnMaps.length = 0;
    p.map.dispose();
    expect(p.fake.alive()).toHaveLength(1);
    second.dispose();
    await p.frame();
    expect(p.fake.alive()).toHaveLength(1);
    expect(p.state()).toMatchObject({ resident: 0 });
    const late = join(p);
    expect(await p.frame()).toEqual({ sent: 0, whole: 0 });
    p.whole(late, 0);
    expect(p.fake.alive()).toHaveLength(1);
    p.streamer.dispose();
  });

  it('what is kept for who comes next goes with a smaller budget, and with its stream', async () => {
    const p = await page(shape);
    await p.settle();
    p.drawnMaps.length = 0;
    p.map.dispose();
    p.streamer.setBudget(1);
    await p.frame();
    await p.frame();
    expect(p.fake.alive()).toHaveLength(0);
    expect(p.state()).toMatchObject({ resident: above });
    expect(p.streamer.pending()).toBe(0);
    const late = join(p);
    expect(await p.frame()).toEqual({ sent: 0, whole: shape.bytes(above) });
    p.whole(late, above);
    p.streamer.dispose();

    const q = await page(shape);
    await q.settle();
    q.drawnMaps.length = 0;
    q.map.dispose();
    q.root.dispose();
    await q.frame();
    expect(q.fake.alive()).toHaveLength(0);
    q.streamer.dispose();
  });

  it('starts again from the tail when every GPU texture of it went', async () => {
    const p = await page(shape);
    await p.settle();
    p.map.dispatchEvent({ type: 'dispose' } as never);
    await p.frame(200, () => p.whole(p.map, above));
    await p.settle();
    p.whole(p.map, 0);
    p.streamer.dispose();
  });
});

describe('a streamed picture', () => {
  it('kept for who comes next goes back to its tail where a budget has no room for all of it, and nothing of it is read again for nobody', async () => {
    const p = await page(SMALL);
    await p.settle();
    p.drawnMaps.length = 0;
    p.map.dispose();
    p.mesh.removeFromParent();
    await p.settle();
    expect(p.state()).toMatchObject({ resident: 0 });
    const read = p.decoded.length;
    p.streamer.setBudget(SMALL.bytes(2));
    await p.settle();
    expect(p.state()).toMatchObject({ resident: p.state().tail });
    expect(p.fake.alive()).toHaveLength(0);
    expect(p.decoded).toHaveLength(read);
    p.streamer.dispose();
  });

  it('kept for who comes next takes no larger level until somebody draws it', async () => {
    const p = await page(SMALL);
    p.streamer.setBudget(SMALL.bytes(1));
    await p.settle();
    expect(p.state().resident).toBe(1);
    // (The scene goes on asking for all of it.)
    p.mesh.material.map = p.root;
    p.drawnMaps.length = 0;
    p.map.dispose();
    p.streamer.setBudget(1 << 30);
    await p.settle();
    expect(p.state().resident).toBe(1);
    const late = p.root.clone() as AnyStreamed;
    late.needsUpdate = true;
    p.drawnMaps.push(late);
    expect(await p.frame(200, () => p.whole(late, 1))).toMatchObject({ whole: 0 });
    await p.settle();
    p.whole(late, 0);
    p.streamer.dispose();
  });

  it('fills one for each user that is on the GPU, and one that joined meanwhile from those', async () => {
    const p = await page(PICTURE);
    const second = p.root.clone() as AnyStreamed;
    second.needsUpdate = true;
    p.drawnMaps.push(second);
    await p.until(() => p.fake.alive().some((g) => g.width === PICTURE.edge));
    const late = p.root.clone() as AnyStreamed;
    late.needsUpdate = true;
    p.drawnMaps.push(late);
    const frames = await p.settle();
    expect(Math.max(...frames.map((f) => f.sent))).toBeLessThanOrEqual(STAGE_WRITE_BYTES_A_FRAME);
    expect(Math.max(...frames.map((f) => f.whole))).toBe(0);
    for (const t of [p.map, second, late]) p.whole(t, 0);
    expect(p.fake.alive()).toHaveLength(3);
    p.streamer.dispose();
  });

  it('whose only user leaves while a larger one fills stays as it was, for who comes next', async () => {
    const p = await page(PICTURE);
    await p.until(() => p.state().resident === 1 && p.fake.alive().some((g) => g.width === PICTURE.edge));
    p.drawnMaps.length = 0;
    p.map.dispose();
    for (let i = 0; i < 12; i++) await p.frame();
    expect(p.state().resident).toBe(1);
    expect(p.fake.alive()).toHaveLength(1);
    const late = p.root.clone() as AnyStreamed;
    late.needsUpdate = true;
    p.drawnMaps.push(late);
    expect(await p.frame()).toEqual({ sent: 0, whole: 0 });
    p.whole(late, 1);
    p.streamer.dispose();
  });

  it('of a frame\'s share is sharp in the frame a level comes, in one piece of work for the GPU', async () => {
    const p = await page(SMALL);
    let last = p.state().resident;
    for (let i = 0; i < 20; i++) {
      p.fake.frame.submits = 0;
      await p.frame();
      const { resident } = p.state();
      p.whole(p.map, resident);
      expect(p.fake.frame.submits).toBe(last - resident);
      last = resident;
    }
    expect(last).toBe(0);
    p.streamer.dispose();
  });

  it('made by another renderer of the page keeps its levels for the one it is drawn by', async () => {
    const p = await page(SMALL);
    p.drawnMaps.length = 0;
    await p.settle();
    expect(p.state().resident).toBe(0);
    p.map.onUpdate!(p.map);
    expect(heldOnCpu(p.map).every((held) => held)).toBe(true);
    p.drawnMaps.push(p.map);
    expect(await p.frame()).toEqual({ sent: 0, whole: SMALL.bytes(0) });
    p.whole(p.map, 0);
    p.streamer.dispose();
  });

  it('that nobody has drawn yet has its levels all the same, sent whole at its first draw and let go then', async () => {
    const p = await page(SMALL);
    p.drawnMaps.length = 0;
    await p.settle();
    expect(p.state().resident).toBe(0);
    expect(heldOnCpu(p.map).every((held) => held)).toBe(true);
    const second = p.root.clone() as AnyStreamed;
    second.needsUpdate = true;
    p.drawnMaps.push(p.map, second);
    expect(await p.frame()).toEqual({ sent: 0, whole: SMALL.bytes(0) });
    p.whole(p.map, 0);
    p.whole(second, 0);
    expect(heldOnCpu(p.map).indexOf(true)).toBe(p.state().tail);
    p.nothingElse();
    p.streamer.dispose();
  });

  it.each([['pinned', PICTURE, true], ['small and pinned', SMALL, true], ['in plain pixels', PLAIN, false]] as const)('that is %s keeps the data of its levels: who joins or comes back is sent them whole', async (_kind, shape, pinned) => {
    const p = await page(shape);
    if (pinned) p.streamer.pin(p.map);
    await p.settle();
    p.whole(p.map, 0);
    expect(heldOnCpu(p.map).every((held) => held)).toBe(true);
    p.map.dispatchEvent({ type: 'dispose' } as never);
    const late = p.root.clone() as AnyStreamed;
    late.needsUpdate = true;
    p.drawnMaps.push(late);
    expect(await p.frame()).toEqual({ sent: 0, whole: 2 * shape.bytes(0) });
    p.whole(p.map, 0);
    p.whole(late, 0);
    p.streamer.dispose();
  });

  it('pinned after its data went is filled on the GPU as before', async () => {
    const p = await page(SMALL);
    await p.settle();
    p.streamer.pin(p.map);
    p.streamer.setBudget(SMALL.bytes(2));
    await p.frame();
    expect(p.state().resident).toBe(2);
    p.whole(p.map, 2);
    p.streamer.setBudget(1 << 30);
    await p.settle();
    p.whole(p.map, 0);
    p.streamer.dispose();
  });
});

describe.each([['array', STACK], ['picture', PICTURE], ['picture in plain pixels', PLAIN]] as const)('the memory of a large %s', (_name, shape) => {
  it('holds of what was decoded only the levels it keeps: at its full size, after a cut, and after one that comes while a larger one fills', async () => {
    const p = await page(shape);
    await p.settle();
    expect(p.decoded).toHaveLength(shape.levels);
    p.nothingElse();
    p.streamer.setBudget(shape.bytes(2));
    await p.frame();
    expect(p.state().resident).toBe(2);
    p.nothingElse();
    p.streamer.setBudget(1 << 30);
    await p.until(() => p.fake.alive().length > 1);
    p.streamer.setBudget(shape.bytes(2));
    await p.settle();
    expect(p.state().resident).toBe(2);
    expect(p.decoded.length).toBeGreaterThan(shape.levels);
    p.nothingElse();
    p.whole(p.map, 2);
    p.streamer.dispose();
  });

  it('holds none of a size the device refuses', async () => {
    const p = await page(shape, { refuse: (width) => width === shape.edge });
    await p.settle();
    expect(p.state().resident).toBe(1);
    expect(p.decoded.length).toBeGreaterThanOrEqual(shape.levels);
    p.nothingElse();
    p.streamer.dispose();
  });

  it('gives a part of its file back once it is decoded, where the part was read for it alone; its head stays', async () => {
    const p = await page(shape, { own: true });
    await p.settle();
    p.whole(p.map, 0);
    expect(p.read.map((b) => b.byteLength > 0)).toEqual([true, ...p.read.slice(1).map(() => false)]);
    expect(p.read.length).toBeGreaterThan(1);
    p.streamer.dispose();
  });
});

describe('textures held at full size while there is room (`fill`)', () => {
  it('sharpens one nothing sees to its full size over frames, also one never drawn; without it both stay small', async () => {
    for (const fill of [true, false]) {
      const p = await page(PICTURE, { fill });
      p.mesh.position.z = 400;
      p.drawnMaps.length = 0;
      const frames = await p.settle();
      expect(p.state().wanted).toBe(p.state().tail);
      expect(p.state().resident).toBe(fill ? 0 : p.state().tail);
      if (fill) p.whole(p.map, 0);
      expect(Math.max(...frames.map((f) => f.sent + f.whole))).toBeLessThanOrEqual(STAGE_WRITE_BYTES_A_FRAME);
      p.streamer.dispose();
    }
  });

  it('stops at the budget, and never asks past what the device refused', async () => {
    const small = await page(PICTURE, { fill: true, budgetBytes: PICTURE.bytes(1) });
    small.mesh.position.z = 400;
    await small.settle();
    expect(small.state().resident).toBe(1);
    small.streamer.dispose();

    const refused = await page(PICTURE, { fill: true, refuse: (width) => width >= 4096 });
    refused.mesh.position.z = 400;
    await refused.settle();
    expect(refused.state().resident).toBe(1);
    refused.streamer.dispose();
  });
});

describe('levels reached when the game was played before', () => {
  const store = (had: Record<string, number> = {}): ReachedLevels & { readonly kept: Map<string, number> } => {
    const kept = new Map(Object.entries(had));
    return { kept, read: async () => new Map(kept), keep: (levels) => levels.forEach((l, id) => kept.set(id, l)) };
  };

  it('are kept as the scene asks for them, and there at the next start before anything sees them, no further', async () => {
    const reached = store();
    const first = await page(PICTURE, { reached });
    first.mesh.position.z = -1;
    await first.settle();
    const level = first.state().wanted;
    expect(level).toBeLessThan(first.state().tail);
    expect(reached.kept).toEqual(new Map([['texture', level]]));
    first.streamer.dispose();

    const second = await page(PICTURE, { reached });
    second.mesh.position.z = 400;
    second.drawnMaps.length = 0;
    const frames = await second.settle();
    expect([second.state().wanted, second.state().resident]).toEqual([second.state().tail, level]);
    second.whole(second.map, level);
    expect(Math.max(...frames.map((f) => f.sent + f.whole))).toBeLessThanOrEqual(STAGE_WRITE_BYTES_A_FRAME);
    second.streamer.dispose();
  });

  it('are on the GPU once when the first user comes: it has them from the one made ahead, which goes', async () => {
    const p = await page(PICTURE, { reached: store({ texture: 0 }) });
    p.mesh.removeFromParent();
    p.map.dispose();
    p.drawnMaps.length = 0;
    await p.settle();
    expect([p.state().resident, p.fake.alive().length]).toEqual([0, 1]);
    const late = p.root.clone() as AnyStreamed;
    p.drawnMaps.push(late);
    await p.frame();
    await p.frame();
    p.whole(late, 0);
    expect(p.fake.alive()).toHaveLength(1);
    // One that comes after it has them from it.
    const later = p.root.clone() as AnyStreamed;
    p.drawnMaps.push(later);
    await p.frame();
    p.whole(later, 0);
    expect(p.fake.alive()).toHaveLength(2);
    p.streamer.dispose();
  });

  it('are read behind a loading screen too, and never past the budget', async () => {
    frameArbiter.cover(true);
    try {
      for (const budgetBytes of [1 << 30, PICTURE.bytes(1)]) {
        const p = await page(PICTURE, { reached: store({ texture: 0 }), budgetBytes });
        p.mesh.position.z = 400;
        await p.settle();
        expect(p.state().resident).toBe(budgetBytes === 1 << 30 ? 0 : 1);
        p.streamer.dispose();
      }
    } finally {
      frameArbiter.cover(false);
    }
  });

  it('caps live exchanges per frame for multiple small arrays and does not cap behind a loading screen', async () => {
    const SMALL_ARRAY = new Shape(256, 4, BC7);
    const run = async (covered: boolean): Promise<{ maxSent: number; maxDelta: number; residents: number[] }> => {
      frameArbiter.cover(covered);
      try {
        const fake = fakeRenderer(SMALL_ARRAY);
        const file = SMALL_ARRAY.source();
        let clock = 0;
        const streamer = createTextureStreamer({ budgetBytes: 1 << 30, inFlight: 6, now: () => clock, decode: SMALL_ARRAY.decode });
        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 5000);
        const drawnMaps: AnyStreamed[] = [];
        for (let i = 0; i < 4; i++) {
          const root = await streamer.open(`small-array-${i}`, file);
          const map = root.clone() as AnyStreamed;
          const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ map }));
          mesh.position.z = -0.2;
          scene.add(mesh);
          drawnMaps.push(map);
        }
        let maxSent = 0;
        let maxDelta = 0;
        let prev = streamer.observe().textures.map((t) => t.resident);
        for (let f = 0; f < 80; f++) {
          Object.assign(fake.frame, { sent: 0, whole: 0 });
          clock += 200;
          streamer.update(scene, [{ camera, lines: 720 }], false, undefined, fake.renderer);
          for (const t of drawnMaps) fake.renderer.initTexture(t);
          for (let i = 0; i < 12; i++) await Promise.resolve();
          const cur = streamer.observe().textures.map((t) => t.resident);
          const delta = cur.reduce((n, r, i) => n + (r < prev[i]! ? 1 : 0), 0);
          maxSent = Math.max(maxSent, fake.frame.sent);
          maxDelta = Math.max(maxDelta, delta);
          prev = cur;
        }
        for (const t of drawnMaps) expectWhole(SMALL_ARRAY, fake.drawn(t), 0);
        streamer.dispose();
        return { maxSent, maxDelta, residents: prev };
      } finally {
        frameArbiter.cover(false);
      }
    };
    const live = await run(false);
    expect(live.residents).toEqual([0, 0, 0, 0]);
    expect(live.maxSent).toBeLessThanOrEqual(STAGE_WRITE_BYTES_A_FRAME);
    expect(live.maxDelta).toBe(STAGE_EXCHANGES_A_FRAME);
    const unseen = await run(true);
    expect(unseen.residents).toEqual([0, 0, 0, 0]);
    expect(unseen.maxDelta).toBeGreaterThan(STAGE_EXCHANGES_A_FRAME);
  });

  it('coordinates per-frame GPU texture upload budgets between voxel pool and staged textures', () => {
    const renderer = {};
    const MB = 1024 * 1024;
    frameArbiter.cover(false);
    try {
      frameArbiter.beginFrame(100, 16);
      expect(frameTextureBudget(renderer, 'voxel', 4 * MB, 4 * MB)).toBe(4 * MB);
      noteFrameTextureUpload(renderer, 'voxel', 3 * MB);
      expect(frameTextureBudget(renderer, 'stages', 4 * MB, 4 * MB)).toBe(1 * MB);
      noteFrameTextureUpload(renderer, 'stages', 1 * MB);
      frameArbiter.beginFrame(116, 16);
      expect(frameTextureBudget(renderer, 'voxel', 4 * MB, 4 * MB)).toBe(2 * MB);
      noteFrameTextureUpload(renderer, 'voxel', 2 * MB);
      expect(frameTextureBudget(renderer, 'stages', 4 * MB, 4 * MB)).toBe(2 * MB);
      noteFrameTextureUpload(renderer, 'stages', 2 * MB);
      frameArbiter.cover(true);
      expect(frameTextureBudget(renderer, 'voxel', 4 * MB, 4 * MB)).toBe(4 * MB);
      expect(frameTextureBudget(renderer, 'stages', 4 * MB, 4 * MB)).toBe(4 * MB);
      frameArbiter.cover(false);
      frameArbiter.beginFrame(132, 16);
      expect(frameTextureBudget(renderer, 'stages', 4 * MB, 4 * MB)).toBe(2 * MB);
      frameArbiter.beginFrame(148, 16);
      expect(frameTextureBudget(renderer, 'stages', 4 * MB, 4 * MB)).toBe(4 * MB);
    } finally {
      frameArbiter.cover(false);
    }
  });
});
