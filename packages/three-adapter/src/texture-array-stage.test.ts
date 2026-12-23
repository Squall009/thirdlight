/**
 * A streamed texture array changing levels over frames: driven through the page's streamer with a renderer whose GPU
 * textures hold real bytes, so what each layer of each level reads after a change is compared with the file's own.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { planKtx2Parts, readKtx2Layout } from '@thirdlight/project-model';

import { ARRAY_WRITE_BYTES_A_FRAME } from './texture-array-stage';
import { createTextureStreamer, type AnyStreamed, type StreamSource } from './texture-streaming';

const LAYERS = 12;
const EDGE = 1024;
const LEVELS = 11;
const blocks = (level: number): number => Math.ceil(Math.max(1, EDGE >> level) / 4) ** 2;
/** What every byte of a layer of a level holds. */
const mark = (level: number, layer: number): number => level * 16 + layer + 1;

function levelData(level: number): Uint8Array {
  const n = blocks(level) * 16;
  const out = new Uint8Array(n * LAYERS);
  for (let z = 0; z < LAYERS; z++) out.fill(mark(level, z), z * n, (z + 1) * n);
  return out;
}

/** A KTX2 with layers, one byte a level: the level's number (the decoder below makes the blocks from it). */
function file(): Uint8Array {
  const at = 80 + LEVELS * 24;
  const out = new Uint8Array(at + LEVELS);
  out.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
  const v = new DataView(out.buffer);
  for (const [o, n] of [[16, 1], [20, EDGE], [24, EDGE], [32, LAYERS], [36, 1], [40, LEVELS], [44, 2]] as const) v.setUint32(o, n, true);
  for (let l = 0; l < LEVELS; l++) {
    const p = at + (LEVELS - 1 - l);
    out[p] = l;
    v.setUint32(80 + l * 24, p, true);
    v.setUint32(88 + l * 24, 1, true);
    v.setUint32(96 + l * 24, 1, true);
  }
  return out;
}

function source(): StreamSource {
  const bytes = file();
  const r = readKtx2Layout(bytes);
  if (!r.ok) throw new Error(r.message);
  const parts = planKtx2Parts(r.layout, bytes.length, 128)!;
  return { parts: parts.map((p) => ({ offset: p.offset, byteLength: p.length, levels: p.levels })), read: (i) => Promise.resolve(bytes.subarray(parts[i]!.offset, parts[i]!.offset + parts[i]!.length)) };
}

const decode = (bytes: Uint8Array): Promise<THREE.CompressedTexture> => {
  const r = readKtx2Layout(bytes);
  if (!r.ok) throw new Error(r.message);
  const mips = r.layout.levels.map((l) => {
    const level = bytes[l.offset]!;
    return { data: levelData(level), width: Math.max(1, EDGE >> level), height: Math.max(1, EDGE >> level) };
  });
  return Promise.resolve(new THREE.CompressedArrayTexture(mips as never, mips[0]!.width, mips[0]!.height, LAYERS, THREE.RGBA_BPTC_Format));
};

interface Gpu { width: number; layers: number; levels: number; destroyed: boolean; cells: Map<string, number> }

/** A renderer that keeps textures as three does (storage once, let go on `dispose`), each layer of a level by the byte it holds. */
function fakeRenderer(refuse: (width: number) => boolean = () => false) {
  const records = new Map<object, { texture?: Gpu; version?: number }>();
  const frame = { sent: 0, whole: 0, copied: 0 };
  const alive = (): Gpu[] => [...new Set([...records.values()].map((r) => r.texture).filter((t): t is Gpu => t !== undefined && !t.destroyed))];
  let refused = false;
  const initTexture = (t: THREE.Texture): void => {
    const known = records.get(t);
    if (known?.version === t.version) return;
    const mips = t.mipmaps as unknown as { data: Uint8Array; width: number }[];
    const image = t.image as { width: number; depth: number };
    const gpu: Gpu = known?.texture ?? { width: image.width, layers: image.depth, levels: mips.length, destroyed: false, cells: new Map() };
    if (known === undefined) {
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
    if (!t.source.dataReady) return;
    mips.forEach((m, l) => {
      const n = m.data.byteLength / gpu.layers;
      for (let z = 0; z < gpu.layers; z++) gpu.cells.set(`${l}:${z}`, m.data[z * n]!);
      frame.whole += m.data.byteLength;
    });
  };
  const renderer = {
    initTexture,
    copyTextureToTexture: (from: THREE.Texture, to: THREE.Texture, box: THREE.Box3, _at: THREE.Vector3, a: number, b: number) => {
      const [src, dst] = [records.get(from)!.texture!, records.get(to)!.texture!];
      expect(src.destroyed || dst.destroyed).toBe(false);
      expect(src.width >> a).toBe(dst.width >> b);
      for (let z = box.min.z; z < box.max.z; z++) dst.cells.set(`${b}:${z}`, src.cells.get(`${a}:${z}`)!);
      frame.copied += 1;
    },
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
        queue: {
          writeTexture: (dst: { texture: Gpu; mipLevel: number; origin: { z: number } }, data: Uint8Array, _l: unknown, size: { depthOrArrayLayers: number }) => {
            const n = data.byteLength / size.depthOrArrayLayers;
            for (let z = 0; z < size.depthOrArrayLayers; z++) dst.texture.cells.set(`${dst.mipLevel}:${dst.origin.z + z}`, data[z * n]!);
            frame.sent += data.byteLength;
          },
        },
      },
    },
  };
  return { renderer, frame, alive, drawn: (t: THREE.Texture) => records.get(t)?.texture };
}

/** Every layer of every level of what `t` draws from is the file's, from `top` down. */
function expectWhole(gpu: Gpu | undefined, top: number): void {
  expect(gpu).toMatchObject({ width: EDGE >> top, layers: LAYERS, levels: LEVELS - top, destroyed: false });
  for (let l = top; l < LEVELS; l++) for (let z = 0; z < LAYERS; z++) expect(gpu!.cells.get(`${l - top}:${z}`), `level ${l} layer ${z}`).toBe(mark(l, z));
}

async function page(refuse?: (width: number) => boolean) {
  const fake = fakeRenderer(refuse);
  let clock = 0;
  const sizes: number[] = [];
  const streamer = createTextureStreamer({ budgetBytes: 1 << 30, now: () => clock, decode, onResize: (_i, _t, bytes) => sizes.push(bytes) });
  const root = await streamer.open('stack', source());
  const map = root.clone() as AnyStreamed;
  const scene = new THREE.Scene();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ map }));
  mesh.position.z = -1;
  scene.add(mesh);
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 5000);
  const drawnMaps: THREE.Texture[] = [map];
  const frame = async (): Promise<{ sent: number; whole: number }> => {
    Object.assign(fake.frame, { sent: 0, whole: 0 });
    clock += 200;
    streamer.update(scene, camera, 720, false, undefined, fake.renderer);
    for (const t of drawnMaps) fake.renderer.initTexture(t);
    for (let i = 0; i < 12; i++) await Promise.resolve();
    return { sent: fake.frame.sent, whole: fake.frame.whole };
  };
  const settle = async (): Promise<{ sent: number; whole: number }[]> => {
    const out = [];
    for (let i = 0; i < 60; i++) out.push(await frame());
    return out;
  };
  return { fake, streamer, root, map, mesh, scene, drawnMaps, frame, settle, sizes, state: () => streamer.observe().textures[0]! };
}

describe('a texture array changing levels over frames', () => {
  it('sharpens to full size with a bounded upload a frame, every layer the file\'s, and one GPU texture left', async () => {
    const p = await page();
    const frames = await p.settle();
    expect(p.state().resident).toBe(0);
    expectWhole(p.fake.drawn(p.map), 0);
    expect(Math.max(...frames.map((f) => f.sent))).toBeLessThanOrEqual(ARRAY_WRITE_BYTES_A_FRAME);
    // three itself sent the tail alone.
    expect(frames.reduce((n, f) => n + f.whole, 0)).toBe([3, 4, 5, 6, 7, 8, 9, 10].reduce((n, l) => n + levelData(l).byteLength, 0));
    expect(p.fake.alive()).toHaveLength(1);
    expect(p.sizes.at(-1)).toBe(p.state().bytes);
    p.streamer.dispose();
  });

  it('draws the old array whole until the larger one is filled', async () => {
    const p = await page();
    let last = p.state().resident;
    let partway = 0;
    for (let i = 0; i < 60; i++) {
      await p.frame();
      expectWhole(p.fake.drawn(p.map), p.state().resident);
      if (p.state().resident === last && p.streamer.observe().loading > 0) partway += 1;
      last = p.state().resident;
    }
    expect(last).toBe(0);
    expect(partway).toBeGreaterThan(2);
    p.streamer.dispose();
  });

  it('keeps no level above the tail on the CPU', async () => {
    const p = await page();
    await p.settle();
    const held = p.map.stream!.levels.map((l) => l !== null);
    expect(held).toEqual([false, false, false, true, true, true, true, true, true, true, true]);
    for (const m of p.map.mipmaps as unknown as { data: Uint8Array }[]) expect(m.data.byteLength).toBe(0);
    p.streamer.dispose();
  });

  it('drops to a smaller budget at once, with nothing sent, and sharpens again', async () => {
    const p = await page();
    await p.settle();
    p.streamer.setBudget(8 * 1024 * 1024);
    const f = await p.frame();
    expect(f).toEqual({ sent: 0, whole: 0 });
    const at = p.state().resident;
    expect(at).toBeGreaterThan(0);
    expect(p.state().bytes).toBeLessThanOrEqual(8 * 1024 * 1024);
    expectWhole(p.fake.drawn(p.map), at);
    p.streamer.setBudget(1 << 30);
    await p.settle();
    expectWhole(p.fake.drawn(p.map), 0);
    expect(p.fake.alive()).toHaveLength(1);
    p.streamer.dispose();
  });

  it('a budget cut while a larger array fills gives the fill up and leaves nothing behind', async () => {
    const p = await page();
    while (!(p.state().resident === 1 && p.streamer.observe().loading > 0)) await p.frame();
    await p.frame();
    p.streamer.setBudget(1);
    await p.frame();
    expect(p.state().resident).toBe(p.state().tail);
    expect(p.streamer.pending()).toBe(0);
    expect(p.fake.alive()).toHaveLength(1);
    expectWhole(p.fake.drawn(p.map), p.state().tail);
    p.streamer.dispose();
  });

  it('a texture that joins later is filled from one already drawn', async () => {
    const p = await page();
    await p.settle();
    const late = p.root.clone() as AnyStreamed;
    late.needsUpdate = true;
    p.drawnMaps.push(late);
    const f = await p.frame();
    expect(f).toEqual({ sent: 0, whole: 0 });
    expectWhole(p.fake.drawn(late), 0);
    expectWhole(p.fake.drawn(p.map), 0);
    p.streamer.dispose();
  });

  it('starts again from the tail when every GPU texture of it went', async () => {
    const p = await page();
    await p.settle();
    p.map.dispatchEvent({ type: 'dispose' } as never);
    await p.frame();
    expectWhole(p.fake.drawn(p.map), p.state().tail);
    await p.settle();
    expectWhole(p.fake.drawn(p.map), 0);
    p.streamer.dispose();
  });

  it('a size the device refuses is not asked for again', async () => {
    const p = await page((w) => w === EDGE);
    await p.settle();
    expect(p.state()).toMatchObject({ resident: 1, top: 1 });
    expectWhole(p.fake.drawn(p.map), 1);
    expect(p.streamer.pending()).toBe(0);
    expect(p.fake.alive()).toHaveLength(1);
    p.streamer.dispose();
  });

  it('a stream closed while it fills lets its arrays go', async () => {
    const p = await page();
    while (p.streamer.observe().loading === 0) await p.frame();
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
