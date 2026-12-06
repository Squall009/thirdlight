/**
 * The mean colours of the voxel materials' albedo textures, known for every texture a material names from the first
 * frames, without a slot: a material whose texture is not resident draws its colour times its texture's real mean
 * (never white), and the light volume bounces the same means.
 *
 * Each texture's file is read for its smallest levels alone (the head part of a file cut into mip parts holds them
 * with its header: a few bytes), transcoded to plain RGBA by the page's decoder in its worker, and averaged on the CPU
 * once a session: the colour from the level of at most 16 texels a side, as the light volume read it from its arrays;
 * beside it, at the tail's largest level, the mean of colour × the ORM's A (the glow mask), so a glowing material glows
 * by what it draws. One mean a (albedo, ORM) pair a material's side names; the colour alone a texture.
 */
import { TEXTURE_STREAM_TAIL_PX, type VoxelTextureMap } from '@thirdlight/project-model';

import { layerMeansOfSums } from './voxel-light-volume-colours';
import type { StreamSource } from './texture-streaming';
import { openFile, subsetOf, type DecodedLevels } from './voxel-slot-files';

/** Texels a side of the level the colour mean is read from (a coarse level holds a texture's mean colour). */
export const MEANS_LEVEL_TEXELS = 16;
/** Pairs read at once. */
const MEANS_IN_FLIGHT = 4;
/** Ms before a texture whose file was not there is asked again. */
const MEANS_RETRY_MS = 5000;

/** What the means read of the page: a texture's map file (null: not there yet), and the RGBA transcoder. */
export interface VoxelMeansSource {
  file(map: VoxelTextureMap, texture: string): Promise<StreamSource | null>;
  decodeRgba(ktx2: Uint8Array): Promise<DecodedLevels>;
}

/** An albedo texture and the ORM texture its side reads the glow mask from (absent: none, a mask of 1). */
export interface MeansPair {
  readonly albedo: string;
  readonly orm?: string;
}

const LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

/** The first level of at most `texels` a side (the last where none is). */
function levelAtMost(levels: DecodedLevels['mipmaps'], texels: number): number {
  let i = 0;
  while (i < levels.length - 1 && Math.max(levels[i]!.width, levels[i]!.height) > texels) i++;
  return i;
}

const bytesOf = (v: ArrayBufferView): Uint8Array => new Uint8Array(v.buffer, v.byteOffset, v.byteLength);

/**
 * A pair's means from its files' RGBA levels (sRGB colour bytes, the mask's A linear): the mean linear colour of the
 * albedo's level of at most {@link MEANS_LEVEL_TEXELS}, then the mean of colour × mask at its tail's largest level (the
 * mask read at the same place of its own level): six values, `layerMeansOfSums`' form.
 */
export function rgbaPairMeans(albedo: DecodedLevels['mipmaps'], mask: DecodedLevels['mipmaps'] | null): number[] {
  const coarse = albedo[levelAtMost(albedo, MEANS_LEVEL_TEXELS)]!;
  const c = bytesOf(coarse.data);
  const n = coarse.width * coarse.height;
  const colour = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) colour[k]! += LINEAR[c[i * 4 + k]!]!;
  const fine = albedo[levelAtMost(albedo, TEXTURE_STREAM_TAIL_PX)]!;
  const f = bytesOf(fine.data);
  const m = mask === null ? null : mask[levelAtMost(mask, Math.max(fine.width, fine.height))]!;
  const mb = m === null ? null : bytesOf(m.data);
  const prod = [0, 0, 0, 0];
  const col = [0, 0, 0];
  for (let y = 0; y < fine.height; y++) {
    for (let x = 0; x < fine.width; x++) {
      const i = (y * fine.width + x) * 4;
      const a = m === null ? 1 : mb![(Math.floor((y * m.height) / fine.height) * m.width + Math.floor((x * m.width) / fine.width)) * 4 + 3]! / 255;
      for (let k = 0; k < 3; k++) {
        const v = LINEAR[f[i + k]!]!;
        prod[k]! += v * a;
        col[k]! += v;
      }
      prod[3]! += a;
    }
  }
  const nf = fine.width * fine.height;
  return layerMeansOfSums(
    colour.map((v) => v / n),
    prod.map((v) => v / nf),
    col.map((v) => v / nf),
    (v) => v,
  );
}

const pairKey = (p: MeansPair): string => `${p.albedo}\n${p.orm ?? ''}`;

export class VoxelMaterialMeans {
  /** By pair: its six means. */
  private readonly pairs = new Map<string, readonly number[]>();
  /** By albedo texture: its mean linear colour. */
  private readonly colours = new Map<string, readonly number[]>();
  private readonly queue: MeansPair[] = [];
  private readonly queued = new Set<string>();
  /** Pairs whose read failed: when (a missing file is asked again after {@link MEANS_RETRY_MS}; −1: never again). */
  private readonly failed = new Map<string, number>();
  private inFlight = 0;
  private now = 0;
  /** Set when a mean arrived (the table and the volume's bounce read them again). */
  changed = false;
  /** Pairs read, and ms (the page's clock) from the first ask to the queue's last read. */
  read = 0;
  private firstAsk: number | null = null;
  doneMs = 0;

  constructor(private readonly source: VoxelMeansSource) {}

  /** An albedo texture's mean linear colour (null: not known yet, or its file does not read). */
  colour(albedo: string): readonly number[] | null {
    return this.colours.get(albedo) ?? null;
  }

  /** A pair's six means (null: not known yet). */
  pair(p: MeansPair): readonly number[] | null {
    return this.pairs.get(pairKey(p)) ?? null;
  }

  /** Whether a texture's colour is settled: known, or its file will not read. */
  settled(albedo: string): boolean {
    if (this.colours.has(albedo)) return true;
    for (const [k, at] of this.failed) if (at < 0 && k.startsWith(`${albedo}\n`)) return true;
    return false;
  }

  /** Pairs to know (each once a session); `first` ones are read before every other waiting. */
  ask(pairs: Iterable<MeansPair>, now: number, first = false): void {
    this.now = now;
    for (const p of pairs) {
      const k = pairKey(p);
      if (this.pairs.has(k) || this.queued.has(k)) {
        if (first && this.queued.has(k)) this.toFront(k);
        continue;
      }
      const f = this.failed.get(k);
      if (f !== undefined && (f < 0 || now - f < MEANS_RETRY_MS)) continue;
      this.firstAsk ??= performance.now();
      this.queued.add(k);
      if (first) this.queue.unshift(p);
      else this.queue.push(p);
    }
    this.pump();
  }

  /** How many pairs wait to be read. */
  get waiting(): number {
    return this.queue.length + this.inFlight;
  }

  private toFront(k: string): void {
    const i = this.queue.findIndex((p) => pairKey(p) === k);
    if (i > 0) this.queue.unshift(...this.queue.splice(i, 1));
  }

  private pump(): void {
    while (this.inFlight < MEANS_IN_FLIGHT && this.queue.length > 0) {
      const p = this.queue.shift()!;
      this.inFlight++;
      void this.readPair(p).catch(() => null).then((r) => {
        this.inFlight--;
        const k = pairKey(p);
        this.queued.delete(k);
        if (r === 'missing') this.failed.set(k, this.now);
        else if (r === null) this.failed.set(k, -1);
        else {
          this.read++;
          this.pairs.set(k, r);
          if (!this.colours.has(p.albedo)) this.colours.set(p.albedo, r.slice(0, 3));
          this.changed = true;
        }
        if (this.waiting === 0 && this.firstAsk !== null) this.doneMs = performance.now() - this.firstAsk;
        this.pump();
      });
    }
  }

  /** A texture's tail levels as RGBA ('missing': no file yet; null: it does not read). */
  private async tail(map: VoxelTextureMap, texture: string): Promise<DecodedLevels | 'missing' | null> {
    const src = await this.source.file(map, texture).catch(() => null);
    if (src === null) return 'missing';
    const f = await openFile(src).catch(() => null);
    if (f === null) return null;
    const n = f.layout.levels.length;
    let first = 0;
    while (first < n - 1 && Math.max(f.layout.width >> first, (f.layout.height || 1) >> first) > TEXTURE_STREAM_TAIL_PX) first++;
    return subsetOf(f, first, n - 1)
      .then((b) => this.source.decodeRgba(b))
      .catch(() => null);
  }

  private async readPair(p: MeansPair): Promise<number[] | 'missing' | null> {
    const a = await this.tail('albedo', p.albedo);
    if (a === null || a === 'missing') return a;
    try {
      if (a.mipmaps.length === 0) return null;
      const o = p.orm === undefined ? null : await this.tail('orm', p.orm);
      // An ORM that does not read leaves the mask 1 (the colour's mean glows whole), as a set without one.
      const mask = o === null || o === 'missing' || o.mipmaps.length === 0 ? null : o;
      try {
        return rgbaPairMeans(a.mipmaps, mask?.mipmaps ?? null);
      } finally {
        mask?.dispose();
      }
    } finally {
      a.dispose();
    }
  }
}
