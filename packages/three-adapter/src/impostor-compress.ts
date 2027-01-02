/**
 * The impostors' atlases kept in compressed blocks (impostor-compress-wgsl.ts): a quarter of the memory of what is
 * drawn. Once an atlas, on the graphics card alone: nothing is read back.
 *
 * WebGPU only, on a card that reads BC textures (every desktop one); elsewhere an atlas stays as it is drawn.
 */
import * as THREE from 'three';

import { IMPOSTOR_COMPRESS_WGSL, COMPRESS_GROUP } from './impostor-compress-wgsl';
import { PipelineBuild, type ComputePipeline, type ComputePipelineDevice } from './compute-pipelines';

/** The page flag for comparisons and measurements: `?impostorCompress=off` keeps the impostors' atlases as they were drawn. */
export const IMPOSTOR_COMPRESS_URL_PARAM = 'impostorCompress';

export function impostorCompressFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(IMPOSTOR_COMPRESS_URL_PARAM) !== 'off';
}

const BLOCK_BYTES = 16;
/** WebGPU: a buffer's row in a copy, and a binding's offset, are whole numbers of this many bytes. */
const ALIGN = 256;
/** `GPUBufferUsage`: UNIFORM, STORAGE, COPY_SRC, COPY_DST. */
const [UNIFORM, STORAGE, COPY_SRC, COPY_DST] = [0x40, 0x80, 0x4, 0x8];

const aligned = (bytes: number): number => Math.ceil(bytes / ALIGN) * ALIGN;

/** One mip level of a square texture: its texels and blocks a side, and where its blocks lie in the buffer. */
export interface CompressedLevel {
  readonly size: number;
  readonly blocks: number;
  readonly bytesPerRow: number;
  readonly offset: number;
}

/** A square texture's mip levels down to one texel, as their blocks are laid out for the copy, and the buffer's bytes. */
export function compressedLevels(size: number): { levels: readonly CompressedLevel[]; bytes: number } {
  const levels: CompressedLevel[] = [];
  let offset = 0;
  for (let s = size; ; s = Math.max(1, s >> 1)) {
    const blocks = Math.ceil(s / 4);
    const bytesPerRow = aligned(blocks * BLOCK_BYTES);
    levels.push({ size: s, blocks, bytesPerRow, offset });
    offset += bytesPerRow * blocks;
    if (s === 1) return { levels, bytes: offset };
  }
}

/** The bytes a compressed atlas of `size`² texels takes on the card: two textures with their mips. */
export function compressedAtlasBytes(size: number): number {
  return 2 * compressedLevels(size).levels.reduce((sum, l) => sum + l.blocks * l.blocks * BLOCK_BYTES, 0);
}

interface Pass {
  setPipeline(p: ComputePipeline): void;
  setBindGroup(i: number, group: object): void;
  dispatchWorkgroups(x: number, y: number): void;
  end(): void;
}
interface Buffer {
  destroy(): void;
}
interface GpuTexture {
  createView(d: Record<string, unknown>): object;
}
interface CompressDevice extends ComputePipelineDevice {
  readonly features: { has(name: string): boolean };
  readonly queue: { submit(list: object[]): void; writeBuffer(b: Buffer, offset: number, data: Uint32Array): void };
  createShaderModule(d: { label: string; code: string }): object;
  createBuffer(d: { label: string; size: number; usage: number }): Buffer;
  createBindGroup(d: Record<string, unknown>): object;
  createCommandEncoder(): { beginComputePass(d: { label: string }): Pass; copyBufferToTexture(from: object, to: object, size: object): void; finish(): object };
}

/** What is used of the page's renderer. */
interface CompressRenderer {
  backend?: { isWebGPUBackend?: boolean; device?: CompressDevice; get(t: THREE.Texture): { texture?: GpuTexture } };
  initTexture?(t: THREE.Texture): void;
}

/** What every texture made here first holds (three makes one from what it holds): grown to the largest level, shared by all. */
let blank = new Uint8Array(0);

/** An empty texture of `size`² texels with its mips, read as `like` is. */
function emptyLike(like: THREE.Texture, size: number, format: THREE.CompressedPixelFormat): THREE.CompressedTexture {
  const { levels } = compressedLevels(size);
  const most = levels[0]!.blocks ** 2 * BLOCK_BYTES;
  if (blank.length < most) blank = new Uint8Array(most);
  const mipmaps = levels.map((l) => ({ data: blank.subarray(0, l.blocks ** 2 * BLOCK_BYTES), width: l.size, height: l.size }));
  const t = new THREE.CompressedTexture(mipmaps as never, size, size, format, THREE.UnsignedByteType);
  t.name = like.name;
  t.colorSpace = like.colorSpace;
  t.minFilter = like.minFilter;
  t.magFilter = like.magFilter;
  t.wrapS = like.wrapS;
  t.wrapT = like.wrapT;
  t.needsUpdate = true;
  return t;
}

export class ImpostorCompressor {
  private readonly pipeline: PipelineBuild;

  private constructor(private readonly renderer: CompressRenderer, private readonly device: CompressDevice) {
    const module = device.createShaderModule({ label: 'compress impostors', code: IMPOSTOR_COMPRESS_WGSL });
    this.pipeline = new PipelineBuild(device, { label: 'compress impostors', layout: 'auto', compute: { module, entryPoint: 'main' } });
  }

  /** The compressor of a renderer (null: it draws with WebGL 2, or its card reads no BC textures). Its program is compiled beside the frames. */
  static of(renderer: unknown): ImpostorCompressor | null {
    const r = renderer as CompressRenderer;
    const device = r.backend?.isWebGPUBackend === true ? r.backend.device : undefined;
    return device === undefined || !device.features.has('texture-compression-bc') ? null : new ImpostorCompressor(r, device);
  }

  /** Whether its program is there. */
  get ready(): boolean {
    return this.pipeline.ready !== null;
  }

  /**
   * A drawn atlas's colour and normals (RGBA8, `size`² texels, with every mip level made) as compressed textures of
   * their own: straight colour with its coverage, and the normals' two numbers. Once {@link ready}, outside any draw.
   */
  compress(albedo: THREE.Texture, normals: THREE.Texture, size: number): { albedo: THREE.Texture; normals: THREE.Texture } {
    const pipeline = this.pipeline.ready;
    if (pipeline === null) throw new Error('compress impostors: its program is still being built');
    const { device, renderer } = this;
    const to = { albedo: emptyLike(albedo, size, THREE.RGBA_BPTC_Format), normals: emptyLike(normals, size, THREE.RED_GREEN_RGTC2_Format) };
    renderer.initTexture!(to.albedo);
    renderer.initTexture!(to.normals);
    const [fromColour, fromNormals, toColour, toNormals] = [albedo, normals, to.albedo, to.normals].map((t) => {
      const { texture } = renderer.backend!.get(t);
      if (texture === undefined) throw new Error('compress impostors: a texture is not on the card');
      return texture;
    }) as [GpuTexture, GpuTexture, GpuTexture, GpuTexture];
    const { levels, bytes } = compressedLevels(size);
    const buffer = (): Buffer => device.createBuffer({ label: 'compressed impostor', size: bytes, usage: STORAGE | COPY_SRC });
    const [colourBlocks, normalBlocks] = [buffer(), buffer()];
    const uniforms = device.createBuffer({ label: 'compressed impostor levels', size: levels.length * ALIGN, usage: UNIFORM | COPY_DST });
    const words = new Uint32Array((levels.length * ALIGN) / 4);
    levels.forEach((l, i) => words.set([l.blocks, l.blocks, l.bytesPerRow / BLOCK_BYTES, l.size - 1], (i * ALIGN) / 4));
    device.queue.writeBuffer(uniforms, 0, words);
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass({ label: 'compress impostors' });
    pass.setPipeline(pipeline);
    levels.forEach((l, i) => {
      const view = { dimension: '2d', baseMipLevel: i, mipLevelCount: 1 };
      const part = { offset: l.offset, size: l.bytesPerRow * l.blocks };
      pass.setBindGroup(0, device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: fromColour.createView(view) },
          { binding: 1, resource: fromNormals.createView(view) },
          { binding: 2, resource: { buffer: colourBlocks, ...part } },
          { binding: 3, resource: { buffer: normalBlocks, ...part } },
          { binding: 4, resource: { buffer: uniforms, offset: i * ALIGN, size: 16 } },
        ],
      }));
      const groups = Math.ceil(l.blocks / COMPRESS_GROUP);
      pass.dispatchWorkgroups(groups, groups);
    });
    pass.end();
    // (A level smaller than a block is copied as the whole block it is stored in.)
    for (const [from, texture] of [[colourBlocks, toColour], [normalBlocks, toNormals]] as const) {
      levels.forEach((l, i) => enc.copyBufferToTexture({ buffer: from, offset: l.offset, bytesPerRow: l.bytesPerRow, rowsPerImage: l.blocks }, { texture, mipLevel: i }, { width: l.blocks * 4, height: l.blocks * 4 }));
    }
    device.queue.submit([enc.finish()]);
    for (const b of [colourBlocks, normalBlocks, uniforms]) b.destroy();
    return to;
  }
}
