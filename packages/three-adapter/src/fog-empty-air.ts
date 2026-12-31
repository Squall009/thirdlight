/**
 * Where fog's density window holds no gas, and how far from it the nearest gas is, in blocks of
 * {@link AIR_BLOCK_TEXELS} texels a side. A few fires on a street lie far apart in one window, so nearly every ray of
 * the march (fog-march.ts) goes through air alone: with this it steps over the air in one go, to the very steps it
 * would have taken in it one by one, and so marches the same picture.
 *
 * - Gas is noted by cells of {@link CELL} texels, the window's step: what a fill writes is whole cells. A block near
 *   gas is one whose texels, or the cells round them, hold any: the filtered read at a block's edge reaches a texel
 *   past it.
 * - A block's number is how many blocks away the nearest such block is along the axis it is furthest on (0: it is one
 *   itself), at most {@link AIR_FAR}. Everything less far than that is air.
 * - Blocks lie in their texture as the window's texels do (toroidal): the far end of the window counts as next to its
 *   near end, which only ever makes a number smaller.
 */
import * as THREE from 'three/webgpu';
import type { GasWindowBox } from '@thirdlight/voxel';

import type { FogOps } from './fog-march';
import { freshTexture } from './region-texture';

/** Texels of the window a block spans on each axis. */
export const AIR_BLOCK_TEXELS = 8;
/** The largest distance a block holds. */
export const AIR_FAR = 16;
/** Texels a cell gas is noted by spans: the window's step ({@link FogEmptyAir.filled}'s boxes are whole cells). */
export const AIR_CELL_TEXELS = 4;

const mod = (a: number, n: number): number => ((a % n) + n) % n;

export class FogEmptyAir {
  /** Blocks on each axis (x, y, z). */
  readonly blocks: readonly [number, number, number];
  /** Each block's distance to the nearest gas (x fastest, then y, z). */
  readonly far: Uint8Array;
  /** 1 for each cell holding gas, and how many of them each block is near. */
  private readonly cells: Uint8Array;
  private readonly near: Uint8Array;
  private readonly across: readonly [number, number, number];
  /** The blocks near gas, a bit a block along x: a word a row of y, z (and the rows a growth makes). */
  private readonly rows: Uint32Array;
  private readonly grown: Uint32Array;
  private readonly wide: Uint32Array;
  private stale = true;

  constructor(size: readonly [number, number, number]) {
    if (size.some((n) => n % AIR_BLOCK_TEXELS !== 0) || size[0] / AIR_BLOCK_TEXELS > 32) throw new RangeError(`fog window: ${size.join(' × ')} texels are not whole blocks of ${AIR_BLOCK_TEXELS}, at most 32 along x`);
    this.blocks = [size[0] / AIR_BLOCK_TEXELS, size[1] / AIR_BLOCK_TEXELS, size[2] / AIR_BLOCK_TEXELS];
    this.across = [size[0] / AIR_CELL_TEXELS, size[1] / AIR_CELL_TEXELS, size[2] / AIR_CELL_TEXELS];
    const [x, y, z] = this.blocks;
    this.far = new Uint8Array(x * y * z).fill(AIR_FAR);
    this.near = new Uint8Array(x * y * z);
    this.cells = new Uint8Array(this.across[0] * this.across[1] * this.across[2]);
    this.rows = new Uint32Array(y * z);
    this.grown = new Uint32Array(y * z);
    this.wide = new Uint32Array(y * z);
  }

  /** The window's texels in box `b` (absolute texels, whole cells) are `bytes` now: two a texel, x fastest, zeros where there is no gas. */
  filled(bytes: Uint8Array, b: GasWindowBox): void {
    const w = b.hi[0] - b.lo[0];
    const h = b.hi[1] - b.lo[1];
    const d = b.hi[2] - b.lo[2];
    // A cell's row of texels is two words: any bit in them is gas.
    const words = new Uint32Array(bytes.buffer, bytes.byteOffset, (w * h * d) >> 1);
    const cw = w / AIR_CELL_TEXELS;
    const row = w >> 1;
    for (let z = 0; z < d; z += AIR_CELL_TEXELS) {
      for (let y = 0; y < h; y += AIR_CELL_TEXELS) {
        for (let c = 0; c < cw; c++) {
          let any = 0;
          for (let k = 0; k < AIR_CELL_TEXELS && any === 0; k++) {
            let at = 2 * c + row * (y + h * (z + k));
            for (let j = 0; j < AIR_CELL_TEXELS; j++, at += row) any |= words[at]! | words[at + 1]!;
          }
          this.note(b.lo[0] / AIR_CELL_TEXELS + c, (b.lo[1] + y) / AIR_CELL_TEXELS, (b.lo[2] + z) / AIR_CELL_TEXELS, any === 0 ? 0 : 1);
        }
      }
    }
  }

  /** Cell (x, y, z) (absolute cells) holds gas or not. */
  private note(x: number, y: number, z: number, gas: 0 | 1): void {
    const [nx, ny, nz] = this.across;
    const cx = mod(x, nx);
    const cy = mod(y, ny);
    const cz = mod(z, nz);
    const at = cx + nx * (cy + ny * cz);
    if (this.cells[at] === gas) return;
    this.cells[at] = gas;
    const by = gas === 1 ? 1 : -1;
    const [bx, bY, bz] = this.blocks;
    // The block a cell lies in, and on each axis the one it is next to.
    for (let c = 0; c < 8; c++) {
      const px = c & 1 ? mod((cx >> 1) + (cx & 1 ? 1 : -1), bx) : cx >> 1;
      const py = c & 2 ? mod((cy >> 1) + (cy & 1 ? 1 : -1), bY) : cy >> 1;
      const pz = c & 4 ? mod((cz >> 1) + (cz & 1 ? 1 : -1), bz) : cz >> 1;
      const block = px + bx * (py + bY * pz);
      const was = this.near[block]!;
      this.near[block] = was + by;
      if (was !== 0 && was + by !== 0) continue;
      this.stale = true;
      this.rows[py + bY * pz] = (this.rows[py + bY * pz]! ^ (1 << px)) >>> 0;
    }
  }

  /** No texel of the window holds gas. */
  clear(): void {
    this.cells.fill(0);
    this.near.fill(0);
    this.rows.fill(0);
    this.stale = true;
  }

  /** Hold what `from` (of the same size) holds. */
  startFrom(from: FogEmptyAir): void {
    this.cells.set(from.cells);
    this.near.set(from.near);
    this.rows.set(from.rows);
    this.stale = true;
  }

  /** The distances as the gas is now. Whether any may be another than before. */
  settle(): boolean {
    if (!this.stale) return false;
    this.stale = false;
    const [nx, ny, nz] = this.blocks;
    const all = nx === 32 ? 0xffffffff : (1 << nx) - 1;
    const { rows, grown, wide, far } = this;
    far.fill(AIR_FAR);
    const set = (row: number, bits: number, to: number): void => {
      for (let left = bits; left !== 0; left &= left - 1) far[31 - Math.clz32(left & -left) + nx * row] = to;
    };
    for (let r = 0; r < rows.length; r++) set(r, rows[r]!, 0);
    grown.set(rows);
    for (let n = 1; n < AIR_FAR; n++) {
      // A block more on every side: along x within a row's word, then over y, then over z.
      for (let z = 0; z < nz; z++) {
        for (let y = 0; y < ny; y++) {
          const at = ny * z;
          const v = grown[y + at]! | grown[(y + 1) % ny + at]! | grown[(y + ny - 1) % ny + at]!;
          wide[y + at] = (v | (v << 1) | (v >>> (nx - 1)) | (v >>> 1) | (v << (nx - 1))) & all;
        }
      }
      let more = false;
      for (let z = 0; z < nz; z++) {
        const up = ny * ((z + 1) % nz);
        const down = ny * ((z + nz - 1) % nz);
        for (let y = 0; y < ny; y++) {
          const r = y + ny * z;
          const v = (wide[r]! | wide[y + up]! | wide[y + down]!) >>> 0;
          const fresh = (v & ~grown[r]!) >>> 0;
          if (fresh === 0) continue;
          set(r, fresh, n);
          more = true;
          grown[r] = v;
        }
      }
      if (!more) break;
    }
    return true;
  }
}

/**
 * Steps a march may go on by from one in a block `far` blocks from the nearest gas (1 or more): past those that lie in
 * air all the same. `reach`: the blocks a step goes along the axis it goes furthest on.
 */
export function fogAirSteps<F, B>(o: FogOps<F, B>, far: F, reach: F): F {
  return o.add(o.floor(o.div(o.sub(far, o.n(1)), o.max(reach, o.n(1e-6)))), o.n(1));
}

/** The texture of {@link FogEmptyAir.far} for `blocks` blocks: zeros (every step is read) until it is written. */
export function emptyAirTexture(blocks: readonly [number, number, number]): THREE.Data3DTexture {
  const t = new THREE.Data3DTexture(null, blocks[0], blocks[1], blocks[2]);
  t.format = THREE.RedFormat;
  t.type = THREE.UnsignedByteType;
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.unpackAlignment = 1;
  t.name = 'fog empty air';
  t.source.dataReady = false;
  return freshTexture(t);
}
