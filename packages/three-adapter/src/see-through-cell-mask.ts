/**
 * See-through's cell mask: per subject slot, a box of voxel cells round the subject (`@thirdlight/voxel`
 * see-through-cells.ts chooses them where the world's open regions are stitched) holding which cells the dither thins,
 * as one small 3D texture the near voxel draws and their kit pieces read (one slot a run of its slices), and the
 * columns cut-away leaves out over the subject's room from its head up (one slot a band of columns) any draw reads (a
 * voxel world's, and placed models: a lamp or a bed on a storey above is cut with its floor). Both live in the one
 * texture, a slot's columns in the slices past its cells' (its band laid texel after texel through whole slices, read
 * at texel centres so the filter returns the texel), so a program reading both binds one texture of the sixteen a
 * fragment stage has, not two. Every picture of a split screen has slots of its own in it, one picture's after
 * another's: the texture begins with one picture's and grows when another comes (a program reads the slot its picture
 * says, and how deep the texture is). A pixel reads the cell its point lies in (moved a quarter cell into its face), filtered across its face's
 * plane and never across the face (so a cell's edge on a wall fades over a cell, with no hard squares, and a face never
 * takes the air's nothing in front of it); a cut ends at a cell's edge. The rest of the fade (the circle, the depth along
 * the ray, half the subject's height) is see-through.ts's, unchanged. A change goes to the GPU as the box of cells (and
 * the rows of columns) it touched, never as the whole texture again (region-texture.ts).
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { SEE_THROUGH_SUBJECTS } from '@thirdlight/project-model';
import { SEE_THROUGH_MASK_EDGE, VOXEL_SIZE_M, type SeeThroughCut } from '@thirdlight/voxel';

import type { N } from './effects-tsl';
import { uploadTextureRegion, type RegionUploadRenderer } from './region-texture';

/** TSL untyped: three's typings lag the node API used here. */
type N2 = (...a: unknown[]) => N;
const TSL = TSLTyped as unknown as { abs: N2; all: N2; floor: N2; float: N2; mod: N2; renderGroup: N; select: N2; texture3D: N2; uniform: N2; vec2: N2; vec3: N2 };
const { abs, all, floor, float, mod, renderGroup, select, texture3D, uniform, vec2, vec3 } = TSL;

const E = SEE_THROUGH_MASK_EDGE;

/**
 * Texels a side of one slot's band of cut columns. A room whose box (with its walls' reach) is wider is held a texel to
 * several columns (a texel cut where any of its columns is), so a hall of any size is cut whole, a little past its own
 * columns at its edge; 128 holds a room 64 m across a column to a texel, and keeps the texture at 64 KB.
 */
export const SEE_THROUGH_CUT_EDGE = 128;
const C = SEE_THROUGH_CUT_EDGE;
/** Texels a slice of the texture holds. */
const SLICE = E * E;
/** Slices one slot's band of cut columns takes (its C² texels laid in order through whole slices). */
const CUT_SLICES = Math.ceil((C * C) / SLICE);
/** Slices one slot takes: its cells, then its cut columns. */
const SLOT_SLICES = E + CUT_SLICES;
/** The first texel of slot `k`'s cells, and of its band of cut columns. */
const cellBase = (k: number): number => k * SLOT_SLICES * SLICE;
const cutBase = (k: number): number => (k * SLOT_SLICES + E) * SLICE;

/** The texture of `slots` slots (`data`: theirs). */
function cellTexture(data: Uint8Array, slots: number): THREE.Data3DTexture {
  const t = new THREE.Data3DTexture(data as Uint8Array<ArrayBuffer>, E, E, SLOT_SLICES * slots);
  t.format = THREE.RedFormat;
  t.type = THREE.UnsignedByteType;
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping;
  t.generateMipmaps = false;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

/** One slot's cells as a page holds them (the world's answer): the box's corner (world cells), the cells thinned, the columns cut. */
export interface SeeThroughCellSet {
  readonly origin: readonly [number, number, number];
  readonly see: Uint32Array;
  /** Open cells on the thinned cells' faces, thinned with them (absent: none). */
  readonly faces?: Uint32Array;
  /** Cut-away's columns (null: none). */
  readonly cut: SeeThroughCut | null;
  /** The world's selection stopped at its read bound (some thinned cells left out; the cut never is). */
  readonly truncated?: boolean;
}

export class SeeThroughCellMask {
  /** One channel, E × E: each slot's E slices of cells (thinned), then its C² columns through {@link CUT_SLICES} more (cut). */
  texture: THREE.Data3DTexture;
  /** Moved when {@link texture} was replaced by a larger one: a draw binds it when it is refreshed in full. */
  revision = 0;
  /** Each slot's box corner (metres) and whether it holds any thinned cell (1) or none (0). */
  readonly origins: THREE.Vector4[] = [];
  /** Each slot's cut: its first column's corner (x, z metres), the head's height (metres) and a texel's span (metres; 0: no cut). */
  readonly cutOrigins: THREE.Vector4[] = [];
  private readonly held: (SeeThroughCellSet | null)[] = [];
  /** Changes each slot took (what the draws' bits are worked out from). */
  private readonly changes: number[] = [];
  /** Answers taken that the world's read bound stopped (diagnostics). */
  truncated = 0;
  /** Bytes sent to the GPU so far (what a change costs, as a count). */
  bytesUploaded = 0;
  /** Per slot, the box of cells changed since the last upload (min x y z, max x y z in the slot; null: none). */
  private readonly thinDirty: (number[] | null)[] = [];
  /** Per slot, the rows of columns changed since the last upload (first, last; null: none). */
  private readonly cutDirty: (number[] | null)[] = [];
  /** What the programs read: the texture, and how many slices it has. */
  private readonly cells: N;
  private readonly depth: N;

  /** `slots`: how many it has at first (one picture's subjects). */
  constructor(slots: number = SEE_THROUGH_SUBJECTS) {
    this.texture = cellTexture(new Uint8Array(SLICE * SLOT_SLICES * slots), slots);
    this.cells = texture3D(this.texture);
    this.depth = uniform(SLOT_SLICES * slots).setGroup(renderGroup);
    this.take(slots);
  }

  private take(slots: number): void {
    while (this.held.length < slots) {
      this.held.push(null);
      this.changes.push(0);
      this.thinDirty.push(null);
      this.cutDirty.push(null);
      this.origins.push(new THREE.Vector4(0, 0, 0, 0));
      this.cutOrigins.push(new THREE.Vector4(0, 0, 0, 0));
    }
  }

  /** Room for `slots` slots from now on, unless it has it: those it had stay as they are. */
  grow(slots: number): void {
    if (slots <= this.held.length) return;
    const had = this.texture;
    const data = new Uint8Array(SLICE * SLOT_SLICES * slots);
    data.set(had.image.data as Uint8Array);
    this.texture = cellTexture(data, slots);
    this.cells.value = this.texture;
    this.depth.value = SLOT_SLICES * slots;
    this.revision += 1;
    this.take(slots);
    had.dispose();
  }

  /** A number that moves with each change of the `count` slots from `first` on. */
  version(first: number, count: number): number {
    let v = 0;
    for (let k = first; k < first + count; k++) v += this.changes[k] ?? 0;
    return v;
  }

  /** Slot `k` holds `cells` from now on (null: none); true when that changed what the textures hold. */
  write(k: number, cells: SeeThroughCellSet | null): boolean {
    const had = this.held[k] ?? null;
    if (had === cells) return false;
    if (cells?.truncated === true) this.truncated++;
    this.held[k] = cells;
    const thin = this.writeThin(k, had, cells);
    const cut = this.writeCut(k, had?.cut ?? null, cells?.cut ?? null);
    if (thin || cut) this.changes[k]! += 1;
    return thin || cut;
  }

  private writeThin(k: number, had: SeeThroughCellSet | null, cells: SeeThroughCellSet | null): boolean {
    const empty = (c: SeeThroughCellSet | null): boolean => c === null || c.see.length === 0;
    if (empty(had) && empty(cells)) return false;
    const data = this.texture.image.data as Uint8Array;
    const base = cellBase(k);
    const box = (this.thinDirty[k] ??= [E, E, E, -1, -1, -1]);
    const set = (list: Uint32Array | undefined, v: number): void => {
      for (const i of list ?? []) {
        data[base + i] = v;
        const x = i % E;
        const y = Math.floor(i / E) % E;
        const z = Math.floor(i / (E * E));
        box[0] = Math.min(box[0]!, x);
        box[1] = Math.min(box[1]!, y);
        box[2] = Math.min(box[2]!, z);
        box[3] = Math.max(box[3]!, x);
        box[4] = Math.max(box[4]!, y);
        box[5] = Math.max(box[5]!, z);
      }
    };
    if (had !== null) {
      set(had.see, 0);
      set(had.faces, 0);
    }
    const o = this.origins[k]!;
    if (cells === null || empty(cells)) o.set(0, 0, 0, 0);
    else {
      set(cells.see, 255);
      set(cells.faces, 255);
      o.set(cells.origin[0] * VOXEL_SIZE_M, cells.origin[1] * VOXEL_SIZE_M, cells.origin[2] * VOXEL_SIZE_M, 1);
    }
    return true;
  }

  private writeCut(k: number, had: SeeThroughCut | null, cut: SeeThroughCut | null): boolean {
    if (had === cut) return false;
    if (had === null && cut === null) return false;
    const data = this.texture.image.data as Uint8Array;
    const band = data.subarray(cutBase(k), cutBase(k) + C * C);
    // The rows the old cut held are cleared, the new one's written: those rows go to the GPU.
    const rows = (this.cutDirty[k] ??= [C, -1]);
    const o = this.cutOrigins[k]!;
    if (had !== null) {
      const span = Math.max(1, Math.ceil(Math.max(had.width, had.depth) / C));
      const last = Math.min(C, Math.ceil(had.depth / span));
      band.fill(0, 0, last * C);
      rows[0] = 0;
      rows[1] = Math.max(rows[1]!, last - 1);
    }
    if (cut === null) o.set(0, 0, 0, 0);
    else {
      // A texel to `span` columns where the room's box is wider than the band.
      const span = Math.max(1, Math.ceil(Math.max(cut.width, cut.depth) / C));
      for (let z = 0; z < cut.depth; z++) for (let x = 0; x < cut.width; x++) if (cut.columns[x + cut.width * z] === 1) band[Math.floor(x / span) + C * Math.floor(z / span)] = 255;
      rows[0] = 0;
      rows[1] = Math.max(rows[1]!, Math.min(C, Math.ceil(cut.depth / span)) - 1);
      o.set(cut.x * VOXEL_SIZE_M, cut.z * VOXEL_SIZE_M, cut.head * VOXEL_SIZE_M, span * VOXEL_SIZE_M);
    }
    return true;
  }

  /**
   * Sends what changed since the last call to the GPU: each slot's box of changed cells and rows of changed columns,
   * through `renderer` (three's renderer on the page); without one (a test's view, a page that never drew) the whole
   * textures are marked for three's next upload.
   */
  upload(renderer: unknown): void {
    const r = renderer as Partial<RegionUploadRenderer> | null;
    // A renderer whose GPU device is up (WebGPU); else three's own whole upload at its next draw.
    const regions = r !== null && typeof r.initTexture === 'function' && r.backend?.device !== undefined && r.backend.device !== null;
    for (let k = 0; k < this.held.length; k++) {
      const b = this.thinDirty[k];
      this.thinDirty[k] = null;
      if (b !== null && b !== undefined && b[3]! >= 0) {
        if (!regions) {
          this.texture.needsUpdate = true;
          this.bytesUploaded += (this.texture.image.data as Uint8Array).length;
        } else {
          const w = b[3]! - b[0]! + 1;
          const h = b[4]! - b[1]! + 1;
          const d = b[5]! - b[2]! + 1;
          const data = this.texture.image.data as Uint8Array;
          const out = new Uint8Array(w * h * d);
          for (let z = 0; z < d; z++) for (let y = 0; y < h; y++) {
            const from = cellBase(k) + b[0]! + E * (b[1]! + y + E * (b[2]! + z));
            out.set(data.subarray(from, from + w), w * (y + h * z));
          }
          this.bytesUploaded += uploadTextureRegion(r as RegionUploadRenderer, this.texture, out, { x: b[0]!, y: b[1]!, z: k * SLOT_SLICES + b[2]!, width: w, height: h, depth: d }, 1);
        }
      }
      const rows = this.cutDirty[k];
      this.cutDirty[k] = null;
      if (rows !== null && rows !== undefined && rows[1]! >= rows[0]!) {
        if (!regions) {
          this.texture.needsUpdate = true;
          this.bytesUploaded += (this.texture.image.data as Uint8Array).length;
        } else {
          // The rows' texels are a run of the band: sent as the whole slices it lies in.
          const s0 = Math.floor((rows[0]! * C) / SLICE);
          const s1 = Math.floor(((rows[1]! + 1) * C - 1) / SLICE);
          const z = k * SLOT_SLICES + E + s0;
          const data = this.texture.image.data as Uint8Array;
          this.bytesUploaded += uploadTextureRegion(r as RegionUploadRenderer, this.texture, data.subarray(z * SLICE, (z + s1 - s0 + 1) * SLICE), { x: 0, y: 0, z, width: E, height: E, depth: s1 - s0 + 1 }, 1);
        }
      }
    }
  }

  /** The cells slot `k` holds: thinned, and columns cut. */
  counts(k: number): { see: number; cut: number; truncated: boolean } {
    const c = this.held[k] ?? null;
    return { see: c?.see.length ?? 0, cut: c?.cut?.count ?? 0, truncated: c?.truncated === true };
  }

  /** Whether slot `k` cuts some columns. */
  cuts(k: number): boolean {
    return (this.held[k]?.cut?.count ?? 0) > 0;
  }

  /** Whether a world sphere reaches slot `k`'s box of thinned cells (false: the slot holds none). */
  meetsSphere(k: number, c: THREE.Vector3, r: number): boolean {
    const o = this.origins[k]!;
    if (o.w === 0) return false;
    const s = E * VOXEL_SIZE_M;
    const dx = Math.max(o.x - c.x, 0, c.x - (o.x + s));
    const dy = Math.max(o.y - c.y, 0, c.y - (o.y + s));
    const dz = Math.max(o.z - c.z, 0, c.z - (o.z + s));
    return dx * dx + dy * dy + dz * dz <= r * r;
  }

  /** Whether a world sphere reaches slot `k`'s cut: its columns' box from the head up (false: the slot cuts nothing). */
  meetsCut(k: number, c: THREE.Vector3, r: number): boolean {
    const cut = this.held[k]?.cut ?? null;
    if (cut === null) return false;
    const x0 = cut.x * VOXEL_SIZE_M;
    const z0 = cut.z * VOXEL_SIZE_M;
    const dx = Math.max(x0 - c.x, 0, c.x - (x0 + cut.width * VOXEL_SIZE_M));
    const dz = Math.max(z0 - c.z, 0, c.z - (z0 + cut.depth * VOXEL_SIZE_M));
    const dy = Math.max(cut.head * VOXEL_SIZE_M - c.y, 0);
    return dx * dx + dy * dy + dz * dz <= r * r;
  }

  /** What slot `k` holds at a world point (`p`, on a face whose normal toward the camera is `n`): thinned, cut (0 … 1), the shader's steps on numbers. */
  sampleAt(k: number, p: readonly [number, number, number], n: readonly [number, number, number]): [number, number] {
    return [this.thinAt(k, p, n), this.cutAt(k, p, n)];
  }

  private thinAt(k: number, p: readonly [number, number, number], n: readonly [number, number, number]): number {
    const o = this.origins[k]!;
    if (o.w === 0) return 0;
    const c = cellPoint([o.x, o.y, o.z], p, n);
    if (c.some((v) => v < 0 || v >= E)) return 0;
    const data = this.texture.image.data as Uint8Array;
    let out = 0;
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
      out += (w * data[cellBase(k) + q[0]! + E * (q[1]! + E * q[2]!)]!) / 255;
    }
    return out;
  }

  private cutAt(k: number, p: readonly [number, number, number], n: readonly [number, number, number]): number {
    const o = this.cutOrigins[k]!;
    if (o.w === 0) return 0;
    const q = p.map((v, a) => v - n[a]! * VOXEL_SIZE_M * 0.25);
    if (q[1]! < o.z) return 0;
    const tx = Math.floor((q[0]! - o.x) / o.w);
    const tz = Math.floor((q[2]! - o.y) / o.w);
    if (tx < 0 || tz < 0 || tx >= C || tz >= C) return 0;
    return (this.texture.image.data as Uint8Array)[cutBase(k) + tx + C * tz]! >= 128 ? 1 : 0;
  }

  /**
   * The node reading a slot's thinned cells at world point `wp` on a face whose world normal toward the camera is `wn`
   * (0 … 1). `slot`: which one, a node (the picture's own); `k` names it in the shader.
   */
  thinNode(k: number, slot: N, origin: N, wp: N, wn: N): N {
    const cell = float(VOXEL_SIZE_M);
    const p = wp.sub(wn.mul(cell.mul(0.25))).div(cell).sub(origin.xyz.div(cell));
    const a = abs(wn);
    const ax = a.x.greaterThanEqual(a.y).and(a.x.greaterThanEqual(a.z));
    const ay = ax.not().and(a.y.greaterThanEqual(a.z));
    const az = ax.not().and(ay.not());
    const snapped = floor(p).add(0.5);
    const c = vec3(select(ax, snapped.x, p.x), select(ay, snapped.y, p.y), select(az, snapped.z, p.z)).toVar(`seeThroughCell${k}`);
    const inside = all(c.greaterThanEqual(vec3(0, 0, 0))).and(all(c.lessThan(vec3(E, E, E))));
    // The slot's slices of the depth, its edge cells kept off what lies beside them by the clamp; the thinning fades over a cell.
    const z = c.z.clamp(0.5, E - 0.5).add(slot.mul(SLOT_SLICES)).div(this.depth);
    const v = this.cells.sample(vec3(c.x.div(E), c.y.div(E), z)).level(float(0));
    return select(inside.and(origin.w.greaterThan(0)), v.x, float(0));
  }

  /** The node reading a slot's cut at world point `wp` (moved a quarter cell into its face, `wn`): 1 in a cut column from the head up, else 0. `slot`, `k`: as {@link thinNode}'s. */
  cutNode(k: number, slot: N, origin: N, wp: N, wn: N): N {
    const p = wp.sub(wn.mul(float(VOXEL_SIZE_M * 0.25)));
    // The column's texel (a cut ends at the head cell's edge, so a cut wall's top runs straight).
    const t = floor(vec2(p.x, p.z).sub(vec2(origin.x, origin.y)).div(origin.w.max(float(1e-6)))).toVar(`seeThroughCutTexel${k}`);
    const inside = all(t.greaterThanEqual(vec2(0, 0))).and(all(t.lessThan(vec2(C, C)))).and(p.y.greaterThanEqual(origin.z)).and(origin.w.greaterThan(0));
    // The column's place in the slot's band, at its texel's centre (the filter then returns that texel alone).
    const i = t.y.clamp(0, C - 1).mul(C).add(t.x.clamp(0, C - 1));
    const sx = mod(i, float(E));
    const sy = mod(floor(i.div(E)), float(E));
    const sz = floor(i.div(SLICE)).add(slot.mul(SLOT_SLICES)).add(E);
    const v = this.cells.sample(vec3(sx.add(0.5).div(E), sy.add(0.5).div(E), sz.add(0.5).div(this.depth))).level(float(0));
    return select(inside.and(v.x.greaterThanEqual(0.5)), float(1), float(0));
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
