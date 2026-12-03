/**
 * See-through's cell mask: per subject slot, a box of voxel cells round the subject (`@thirdlight/voxel`
 * see-through-cells.ts chooses them where the world's open regions are stitched) holding which cells the dither thins
 * (red) and which cut-away leaves out (green), as one small 3D texture the near voxel draws and their kit pieces read
 * (one slot a slice of its depth). A pixel reads the cell its point lies in (moved a quarter cell into its face),
 * filtered across its face's plane and never across the face (so a cell's edge on a wall fades over a cell, with no
 * hard squares, and a face never takes the air's nothing in front of it); a cut ends at a cell's edge. The rest of the fade (the circle, the depth
 * along the ray, half the subject's height) is see-through.ts's, unchanged.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { SEE_THROUGH_SUBJECTS } from '@thirdlight/project-model';
import { SEE_THROUGH_MASK_EDGE, VOXEL_SIZE_M } from '@thirdlight/voxel';

import type { N } from './effects-tsl';

/** TSL untyped: three's typings lag the node API used here. */
type N2 = (...a: unknown[]) => N;
const TSL = TSLTyped as unknown as { abs: N2; all: N2; floor: N2; float: N2; select: N2; texture3D: N2; vec2: N2; vec3: N2 };
const { abs, all, floor, float, select, texture3D, vec2, vec3 } = TSL;

const E = SEE_THROUGH_MASK_EDGE;

/** One slot's cells as a page holds them (the world's answer): the box's corner (world cells), the cells thinned and cut. */
export interface SeeThroughCellSet {
  readonly origin: readonly [number, number, number];
  readonly see: Uint32Array;
  /** Open cells on the thinned cells' faces, thinned with them (absent: none). */
  readonly faces?: Uint32Array;
  readonly cut: Uint32Array;
}

export class SeeThroughCellMask {
  /** E × E × (E × slots) cells, two channels: thinned, cut. */
  readonly texture: THREE.Data3DTexture;
  /** Each slot's box corner (metres) and whether it holds any cell (1) or none (0). */
  readonly origins: THREE.Vector4[] = Array.from({ length: SEE_THROUGH_SUBJECTS }, () => new THREE.Vector4(0, 0, 0, 0));
  private readonly held: (SeeThroughCellSet | null)[] = new Array<SeeThroughCellSet | null>(SEE_THROUGH_SUBJECTS).fill(null);
  /** Bumped at each change (what the draws' bits are worked out from). */
  version = 0;

  constructor() {
    const data = new Uint8Array(E * E * E * SEE_THROUGH_SUBJECTS * 2);
    this.texture = new THREE.Data3DTexture(data, E, E, E * SEE_THROUGH_SUBJECTS);
    this.texture.format = THREE.RGFormat;
    this.texture.type = THREE.UnsignedByteType;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.wrapS = this.texture.wrapT = this.texture.wrapR = THREE.ClampToEdgeWrapping;
    this.texture.generateMipmaps = false;
    this.texture.unpackAlignment = 1;
    this.texture.needsUpdate = true;
  }

  /** Slot `k` holds `cells` from now on (null: none); true when that changed what the texture holds. */
  write(k: number, cells: SeeThroughCellSet | null): boolean {
    const had = this.held[k] ?? null;
    if (had === cells) return false;
    const empty = (c: SeeThroughCellSet | null): boolean => c === null || c.see.length + c.cut.length === 0;
    if (empty(had) && empty(cells)) {
      this.held[k] = cells;
      return false;
    }
    const data = this.texture.image.data as Uint8Array;
    const base = k * E * E * E;
    if (had !== null) {
      for (const i of had.see) data[(base + i) * 2] = 0;
      for (const i of had.faces ?? []) data[(base + i) * 2] = 0;
      for (const i of had.cut) data[(base + i) * 2 + 1] = 0;
    }
    this.held[k] = cells;
    const o = this.origins[k]!;
    if (cells === null || empty(cells)) o.set(0, 0, 0, 0);
    else {
      for (const i of cells.see) data[(base + i) * 2] = 255;
      for (const i of cells.faces ?? []) data[(base + i) * 2] = 255;
      for (const i of cells.cut) data[(base + i) * 2 + 1] = 255;
      o.set(cells.origin[0] * VOXEL_SIZE_M, cells.origin[1] * VOXEL_SIZE_M, cells.origin[2] * VOXEL_SIZE_M, 1);
    }
    this.texture.needsUpdate = true;
    this.version++;
    return true;
  }

  /** The cells slot `k` holds, thinned and cut. */
  counts(k: number): { see: number; cut: number } {
    const c = this.held[k] ?? null;
    return { see: c?.see.length ?? 0, cut: c?.cut.length ?? 0 };
  }

  /** Whether slot `k` holds cut cells. */
  cuts(k: number): boolean {
    return (this.held[k]?.cut.length ?? 0) > 0;
  }

  /** Whether a world sphere reaches slot `k`'s box (false: the slot holds no cells). */
  meetsSphere(k: number, c: THREE.Vector3, r: number): boolean {
    const o = this.origins[k]!;
    if (o.w === 0) return false;
    const s = E * VOXEL_SIZE_M;
    const dx = Math.max(o.x - c.x, 0, c.x - (o.x + s));
    const dy = Math.max(o.y - c.y, 0, c.y - (o.y + s));
    const dz = Math.max(o.z - c.z, 0, c.z - (o.z + s));
    return dx * dx + dy * dy + dz * dz <= r * r;
  }

  /** What slot `k` holds at a world point (`p`, on a face whose normal toward the camera is `n`): thinned, cut (0 … 1), the shader's steps on numbers. */
  sampleAt(k: number, p: readonly [number, number, number], n: readonly [number, number, number]): [number, number] {
    const o = this.origins[k]!;
    if (o.w === 0) return [0, 0];
    const c = cellPoint([o.x, o.y, o.z], p, n);
    if (c.some((v) => v < 0 || v >= E)) return [0, 0];
    const data = this.texture.image.data as Uint8Array;
    const out: [number, number] = [0, 0];
    // Trilinear between cell centres, as the texture's filter (clamped to the slot's own box).
    const f = c.map((v) => Math.min(Math.max(v - 0.5, 0), E - 1));
    const i0 = f.map((v) => Math.floor(v));
    const t = f.map((v, a) => v - i0[a]!);
    for (let corner = 0; corner < 8; corner++) {
      let w = 1;
      const q = [0, 0, 0];
      for (let a = 0; a < 3; a++) {
        const hi = (corner >> a) & 1;
        q[a] = Math.min(i0[a]! + hi, E - 1);
        w *= hi === 1 ? t[a]! : 1 - t[a]!;
      }
      const i = (k * E * E * E + q[0]! + E * (q[1]! + E * q[2]!)) * 2;
      out[0] += (w * data[i]!) / 255;
      out[1] += (w * data[i + 1]!) / 255;
    }
    out[1] = out[1] >= 0.5 ? 1 : 0;
    return out;
  }

  /** The node reading slot `k` at world point `wp` on a face whose world normal toward the camera is `wn`: vec2 (thinned, cut). */
  sampleNode(k: number, origin: N, wp: N, wn: N): N {
    const cell = float(VOXEL_SIZE_M);
    const p = wp.sub(wn.mul(cell.mul(0.25))).div(cell).sub(origin.xyz.div(cell));
    const a = abs(wn);
    const ax = a.x.greaterThanEqual(a.y).and(a.x.greaterThanEqual(a.z));
    const ay = ax.not().and(a.y.greaterThanEqual(a.z));
    const az = ax.not().and(ay.not());
    const snapped = floor(p).add(0.5);
    const c = vec3(select(ax, snapped.x, p.x), select(ay, snapped.y, p.y), select(az, snapped.z, p.z)).toVar(`seeThroughCell${k}`);
    const inside = all(c.greaterThanEqual(vec3(0, 0, 0))).and(all(c.lessThan(vec3(E, E, E))));
    // The slot's slice of the depth, its edge cells kept off the next slot's by the clamp.
    const z = c.z.clamp(0.5, E - 0.5).add(k * E).div(E * SEE_THROUGH_SUBJECTS);
    const v = texture3D(this.texture).sample(vec3(c.x.div(E), c.y.div(E), z)).level(float(0));
    // A cut ends at a cell's edge, read at half (a cut wall's top runs straight); the thinning fades over a cell.
    const read = vec2(v.x, select(v.y.greaterThanEqual(0.5), float(1), float(0)));
    return select(inside.and(origin.w.greaterThan(0)), read, vec2(0, 0));
  }

  dispose(): void {
    this.texture.dispose();
  }
}

/** A world point moved a quarter cell into its face, in the box's cells, its coordinate across the face snapped to the cell's middle. */
function cellPoint(origin: readonly number[], p: readonly number[], n: readonly number[]): number[] {
  const s = VOXEL_SIZE_M;
  const c = p.map((v, a) => (v - n[a]! * s * 0.25) / s - origin[a]! / s);
  const an = n.map(Math.abs);
  const axis = an[0]! >= an[1]! && an[0]! >= an[2]! ? 0 : an[1]! >= an[2]! ? 1 : 2;
  c[axis] = Math.floor(c[axis]!) + 0.5;
  return c;
}
