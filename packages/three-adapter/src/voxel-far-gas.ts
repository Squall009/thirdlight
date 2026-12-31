/**
 * The far field's fog (WebGPU): each drawn far node's gas channel
 * (`@thirdlight/voxel` far-gas-build.ts, its runs as boxes of one bottom,
 * top, density and gas) drawn as boxes, batched as the far water is (a group
 * of node columns of one level, one draw), right beside the far shade, its
 * own program: nothing is added to the far shade's.
 *
 * - **Opacity** from the density the ray gathers through a box (a few steps
 *   along its span) × the gas's full density a metre (its material's
 *   extinction, as the march takes it): a box is drawn by its faces toward
 *   the eye, and turned inside out where the eye stands inside it (by the
 *   faces away from it then), so each ray takes each box once and no face is
 *   shaded for nothing.
 * - **Shape** ({@link farGasShape}): a box is not a slab of one density. Each
 *   side blends its density toward its neighbour's (the columns just past it,
 *   at whatever level is drawn there): to their mean at the face where gas
 *   goes on, to none where the columns past it are empty, so a bank thins
 *   toward its rim and a box's seam with the next one does not show. Its top
 *   thins over the upper part of the run (the run's amount kept: denser low
 *   down), so a bank has no lid. The bottom stands on its ground, unfaded.
 * - **Light**: fog-light.ts's one term (the sun's colour by the sun field's
 *   shade, the ambient) at the middle of the ray's span through the box
 *   (an optical metre in, where most of what the eye sees of it is), the
 *   local lights through the clustered lists lit surfaces read gathered at
 *   the depth's steps by each one's share of what the eye sees, the
 *   gas's `lit` share and `glow`, as the march draws the fog near; the sun's
 *   part dimmed by the box's own fog above that point toward the sun, so a
 *   bank's top and thin rim read brighter than its deep parts. A lamp is
 *   read where the clusters list it: a point past their last depth slice
 *   (past every packed lamp's reach) takes none.
 * - **Where**: from the density window's edge outward. The span the ray
 *   crosses inside the window's box is taken off (the march draws that), so
 *   the hand-over at the window's edge has neither a gap nor a double, at
 *   whatever size the tier gives the window; with no window (no gas near)
 *   every box is drawn whole. A box wholly inside the window has no corner to
 *   draw: standing in a haze, all of it lies there, and each of its boxes
 *   would cover the picture. Not the detail ring's edge: fog between the
 *   window and the ring would be lost.
 * - **Looks** are a vertex's (the gas's colour, extinction, lit share and
 *   glow from the surface's material table), made again when the table is
 *   uploaded again (a record changed).
 * - **Depth**: the far draws' own (it sorts with the far shade and the near
 *   field); fog writes none. A box's span is not cut where ground stands
 *   inside it (no depth is read): a run's box sits on its ground, so that is
 *   a hill's flank inside a coarse column.
 *
 * The span's arithmetic is written once over `FogOps` ({@link farGasSpan}):
 * the shader runs it on nodes, a test on numbers.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { FAR_GAS_BOX_FIELDS, FAR_GAS_HEIGHT_STEPS, mipNodeKey, VOXEL_SIZE_M, type ChunkGrid, type FarNodeDraw, type FloatingOrigin, type MipNode } from '@thirdlight/voxel';

import { cameraRelative } from './camera-relative';
import { markOwnMatrices } from './scene-matrices';
import type { N } from './effects-tsl';
import { fogLitNode, gasLitColour } from './fog-light';
import { CPU_FOG_OPS, fogSlab, fogSmoothstep, fogStepShare, TSL_FOG_OPS, type FogOps, type FogSlotLook } from './fog-march';
import { gpuPassHides } from './gpu-pass-hides';
import { farClipPosition } from './voxel-far-common';
import { VOLUME_READ_KEY } from './voxel-light-volume-layout';

const TSL: N = TSLTyped;
const { Discard, Fn, If, Loop, attribute, cameraPosition, float, int, max, mix, modelWorldMatrix, normalize, positionGeometry, positionWorld, uniform, varying, vec3, vec4 } = TSL;

/** Node columns a side one far fog draw holds (one level, every height): as the far water's groups. */
export const FAR_GAS_GROUP_NODES = 8;

/** Steps a pixel takes along its span through a box to gather the box's shaped density. */
export const FAR_GAS_STEPS = 8;

/** The upper share of a run's height its top thins over. */
export const FAR_GAS_TOP_SHARE = 0.6;

/** Columns (of the box's level) a side blends toward its neighbour over, at most half the box's width. */
export const FAR_GAS_SIDE_COLUMNS = 3;

/**
 * How a box's density is shaped: `side` its four faces' density (x−, x+, z−, z+) as a share of its own (the
 * neighbours' mean where gas goes on past it, 0 where none does, 1 for a box with no shaping), `fade` the metres the
 * sides blend over on x and z and the top thins over.
 */
export interface FarGasShape<F> {
  readonly side: readonly [F, F, F, F];
  readonly fade: readonly [F, F, F];
}

/** A box unshaped: one density through it (what a test of the span alone takes). */
export const FAR_GAS_FLAT: FarGasShape<number> = { side: [1, 1, 1, 1], fade: [0, 0, 0] };

/** One axis's factor at `p` of `lo` … `hi`: from `rLo` at the low face and `rHi` at the high one to 1 over `w` metres in. */
function sideFactor<F, B>(o: FogOps<F, B>, p: F, lo: F, hi: F, rLo: F, rHi: F, w: F): F {
  const ww = o.max(w, o.n(1e-3));
  const a = o.add(rLo, o.mul(o.sub(o.n(1), rLo), fogSmoothstep(o, o.div(o.sub(p, lo), ww))));
  const b = o.add(rHi, o.mul(o.sub(o.n(1), rHi), fogSmoothstep(o, o.div(o.sub(hi, p), ww))));
  return o.mul(a, b);
}

/** The box `lo` … `hi`'s density at point `p` as a share of its run's mean density, by its `shape`. */
export function farGasShape<F, B>(o: FogOps<F, B>, p: readonly F[], lo: readonly F[], hi: readonly F[], shape: FarGasShape<F>): F {
  const x = sideFactor(o, p[0]!, lo[0]!, hi[0]!, shape.side[0], shape.side[1], shape.fade[0]);
  const z = sideFactor(o, p[2]!, lo[2]!, hi[2]!, shape.side[2], shape.side[3], shape.fade[1]);
  const wt = o.max(shape.fade[2], o.n(1e-3));
  const h = o.max(o.sub(hi[1]!, lo[1]!), o.n(1e-3));
  // The top's thinning takes 1/2 of what it spans off the column's mean: given back below, so the run's amount holds.
  const keep = o.div(o.n(1), o.sub(o.n(1), o.mul(o.n(0.5), o.min(o.div(o.max(shape.fade[2], o.n(0)), h), o.n(1)))));
  return o.mul(o.mul(x, z), o.mul(fogSmoothstep(o, o.div(o.sub(hi[1]!, p[1]!), wt)), keep));
}

/**
 * The density-weighted metres of a ray's span through a box outside the window's box: {@link FAR_GAS_STEPS} steps
 * over `t0` … `t1`, each its shape at its middle × its part outside the window (`w0` … `w1`, where `on` is 1). With
 * the shape 1 everywhere it is the span's length outside the window exactly.
 */
export function farGasDepth<F, B>(o: FogOps<F, B>, eye: readonly F[], dir: readonly F[], lo: readonly F[], hi: readonly F[], t0: F, t1: F, w0: F, w1: F, on: F, shape: FarGasShape<F>): F {
  let sum = o.n(0);
  for (let i = 0; i < FAR_GAS_STEPS; i++) sum = o.add(sum, farGasStep(o, eye, dir, lo, hi, t0, t1, w0, w1, on, shape, o.n(i)).depth);
  return sum;
}

/** Step `i` (0 … {@link FAR_GAS_STEPS} − 1) of {@link farGasDepth}: its middle point and its density-weighted metres outside the window. */
export function farGasStep<F, B>(o: FogOps<F, B>, eye: readonly F[], dir: readonly F[], lo: readonly F[], hi: readonly F[], t0: F, t1: F, w0: F, w1: F, on: F, shape: FarGasShape<F>, i: F): { readonly p: [F, F, F]; readonly depth: F } {
  const dt = o.div(o.max(o.sub(t1, t0), o.n(0)), o.n(FAR_GAS_STEPS));
  const a = o.add(t0, o.mul(dt, i));
  const b = o.add(a, dt);
  const inside = o.mul(o.max(o.sub(o.min(b, w1), o.max(a, w0)), o.n(0)), on);
  const m = o.add(a, o.mul(dt, o.n(0.5)));
  const p = [0, 1, 2].map((k) => o.add(eye[k]!, o.mul(dir[k]!, m))) as [F, F, F];
  return { p, depth: o.mul(farGasShape(o, p, lo, hi, shape), o.max(o.sub(dt, inside), o.n(0))) };
}

/**
 * Metres from `p` along unit `toSun` up to its box's top: the fog the sun's light crosses to reach it. Through the top
 * alone, not the sides: a box's side is mostly a seam with the next box, and light through it would draw the seams as
 * lighter lines (a sun under a fifth up is taken as a fifth up).
 */
export function farGasSunDepth<F, B>(o: FogOps<F, B>, p: readonly F[], toSun: readonly F[], hi: readonly F[]): F {
  return o.div(o.max(o.sub(hi[1]!, p[1]!), o.n(0)), o.max(toSun[1]!, o.n(0.2)));
}

/** A ray's span through a box (entry, exit: metres along the ray from the eye, the entry not behind it) and what of it is outside the window's box. */
export interface FarGasSpan<F> {
  readonly t0: F;
  readonly t1: F;
  /** Metres of the span outside the window's box (all of it where no window is drawn). */
  readonly length: F;
  /** Where the ray is inside the window's box (entry, exit). */
  readonly w0: F;
  readonly w1: F;
}

/**
 * A ray from `eye` along unit `dir` through the box `lo` … `hi`, less what lies inside the window's box `wlo` … `whi`
 * where `on` is 1 (0: no window, nothing taken off). Each argument a component a number, or a vec3 node's.
 */
export function farGasSpan<F, B>(o: FogOps<F, B>, eye: readonly F[], dir: readonly F[], lo: readonly F[], hi: readonly F[], wlo: readonly F[], whi: readonly F[], on: F): FarGasSpan<F> {
  const slab = (a: readonly F[], b: readonly F[]): [F, F] => {
    const s = [0, 1, 2].map((i) => fogSlab(o, eye[i]!, dir[i]!, a[i]!, b[i]!));
    return [o.max(o.max(s[0]![0], s[1]![0]), s[2]![0]), o.min(o.min(s[0]![1], s[1]![1]), s[2]![1])];
  };
  const [b0, t1] = slab(lo, hi);
  const t0 = o.max(b0, o.n(0));
  const whole = o.max(o.sub(t1, t0), o.n(0));
  const [w0, w1] = slab(wlo, whi);
  const inside = o.max(o.sub(o.min(t1, w1), o.max(t0, w0)), o.n(0));
  return { t0, t1, length: o.max(o.sub(whole, o.mul(inside, on)), o.n(0)), w0, w1 };
}

/**
 * Where a pixel's far fog is lit: where most of what the eye sees of it is, an optical metre into its span from `t0`
 * (the middle of a span thinner than that), at extinction `sigma` a metre.
 */
export function farGasLightPoint<F, B>(o: FogOps<F, B>, eye: readonly F[], dir: readonly F[], t0: F, t1: F, sigma: F): [F, F, F] {
  const along = o.add(t0, o.min(o.mul(o.sub(t1, t0), o.n(0.5)), o.div(o.n(1), o.max(sigma, o.n(1e-4)))));
  return [0, 1, 2].map((k) => o.add(eye[k]!, o.mul(dir[k]!, along))) as [F, F, F];
}

/**
 * Where a box's corner at `x` is drawn: mirrored in the box where the eye stands inside it (which turns every face the
 * other way round: the ones away from the eye are drawn then, the only ones there are), as it is where the eye is outside.
 */
export function farGasCornerX<F, B>(o: FogOps<F, B>, x: F, lo: F, hi: F, inside: F): F {
  return o.add(o.mul(x, o.sub(o.n(1), inside)), o.mul(o.sub(o.add(lo, hi), x), inside));
}

/** 1 where the eye stands inside the box `lo` … `hi`, 0 elsewhere. */
export function farGasInside<F, B>(o: FogOps<F, B>, eye: readonly F[], lo: readonly F[], hi: readonly F[]): F {
  return [0, 1, 2].reduce((inside, k) => o.mul(inside, o.select(o.lt(lo[k]!, eye[k]!), o.select(o.lt(eye[k]!, hi[k]!), o.n(1), o.n(0)), o.n(0))), o.n(1));
}

/** 1 where the box `lo` … `hi` lies wholly inside the window's box `wlo` … `whi` and `on` is 1 (nothing of it is far fog), 0 elsewhere. */
export function farGasNearOnly<F, B>(o: FogOps<F, B>, lo: readonly F[], hi: readonly F[], wlo: readonly F[], whi: readonly F[], on: F): F {
  return [0, 1, 2].reduce((near, k) => o.mul(near, o.select(o.lt(lo[k]!, wlo[k]!), o.n(0), o.select(o.lt(whi[k]!, hi[k]!), o.n(0), o.n(1)))), on);
}

/** The opacity of `length` metres of gas at `density` (0 … 1 of full) and `perMetre` extinction at full density. */
export function farGasOpacity<F, B>(o: FogOps<F, B>, length: F, density: F, perMetre: F): F {
  return o.sub(o.n(1), o.exp(o.sub(o.n(0), o.mul(o.mul(length, density), perMetre))));
}

/**
 * The CPU twin of a pixel's far fog: its span's length outside the window, the density-weighted metres of it by the
 * box's `shape`, its opacity (`win` null: no window), the point its sun and ambient are read at
 * ({@link farGasLightPoint}), and with `lampsAt` the lamps gathered at its steps, each by its share of what the eye
 * sees (fog-march.ts `fogStepShare`; zero without fog): a lamp changes too fast across a bank for one read a pixel,
 * whose point slides from deep in to the rim as the ray nears a box's edge.
 */
export function farGasPixel(eye: readonly number[], dir: readonly number[], box: { lo: readonly number[]; hi: readonly number[] }, density: number, perMetre: number, win: { lo: readonly number[]; hi: readonly number[] } | null, shape: FarGasShape<number> = FAR_GAS_FLAT, lampsAt?: (p: readonly number[]) => readonly number[]): { length: number; depth: number; opacity: number; at: [number, number, number]; lamps: [number, number, number] } {
  const o = CPU_FOG_OPS;
  const on = win === null ? 0 : 1;
  const s = farGasSpan(o, eye, dir, box.lo, box.hi, win?.lo ?? [0, 0, 0], win?.hi ?? [0, 0, 0], on);
  const depth = farGasDepth(o, eye, dir, box.lo, box.hi, s.t0, s.t1, s.w0, s.w1, on, shape);
  const lamps: [number, number, number] = [0, 0, 0];
  let seen = 1;
  for (let i = 0; lampsAt !== undefined && i < FAR_GAS_STEPS; i++) {
    const step = farGasStep(o, eye, dir, box.lo, box.hi, s.t0, s.t1, s.w0, s.w1, on, shape, i);
    const share = fogStepShare(o, seen, o.mul(step.depth, density * perMetre));
    seen = share.seen;
    const l = lampsAt(step.p);
    for (let c = 0; c < 3; c++) lamps[c] = lamps[c]! + l[c]! * share.w;
  }
  const mean = lamps.map((v) => (seen < 1 ? v / (1 - seen) : 0)) as [number, number, number];
  return { length: s.length, depth, opacity: farGasOpacity(o, depth, density, perMetre), at: farGasLightPoint(o, eye, dir, s.t0, s.t1, density * perMetre), lamps: mean };
}

/** A drawn node's fog: its boxes, and each column's density (0 … 1, the densest of its boxes there) for its neighbours' shapes. */
interface GasNode {
  readonly node: MipNode;
  readonly boxes: Uint16Array;
  readonly columns: Float32Array;
}

/** A node's columns' densities from its boxes. */
function gasColumns(edge: number, boxes: Uint16Array): Float32Array {
  const c = new Float32Array(edge * edge);
  for (let r = 0; r < boxes.length; r += FAR_GAS_BOX_FIELDS) {
    const d = boxes[r + 6]! / 255;
    for (let z = boxes[r + 1]!; z < boxes[r + 3]!; z++) for (let x = boxes[r]!; x < boxes[r + 2]!; x++) c[z * edge + x] = Math.max(c[z * edge + x]!, d);
  }
  return c;
}

/** Levels either side of a box's own a neighbour's column is looked for at (the far field's levels meet one apart). */
const FAR_GAS_LEVEL_REACH = 2;

/** What a box's vertices take of a gas's look, comparable. */
const lookWords = (l: FogSlotLook): string => [...l.colour, l.perMetre, l.lit, l.glow].join(' ');

const columnKey = (level: number, nx: number, nz: number): string => `${level}:${nx},${nz}`;

/** A node's ground footprint in level-0 columns (x0, z0, x1, z1, the ends past the last). */
function footprint(n: MipNode, edge: number): [number, number, number, number] {
  const s = edge * 2 ** n.level;
  return [n.nx * s, n.nz * s, (n.nx + 1) * s, (n.nz + 1) * s];
}

interface Group {
  readonly key: string;
  readonly level: number;
  readonly cell: readonly [number, number, number];
  readonly nodes: Map<string, GasNode>;
  mesh: THREE.Mesh | null;
  dirty: boolean;
}

/** A box vertex's attributes beside its position: its box's corners (metres from the group's corner; w: its extinction a metre), its look. */
const LO_ATTRIBUTE = 'farGasLo';
const HI_ATTRIBUTE = 'farGasHi';
const LOOK_ATTRIBUTE = 'farGasLook';
/** Its shape ({@link FarGasShape}): its faces' density shares, and the metres its sides and top fade over (w: 0). */
const SIDE_ATTRIBUTE = 'farGasSide';
const FADE_ATTRIBUTE = 'farGasFade';

/** The window's box for a frame (world metres), or none. */
export interface FarGasWindowBox {
  readonly lo: readonly [number, number, number];
  readonly hi: readonly [number, number, number];
}

export class FarGasView {
  readonly root = new THREE.Group();
  private readonly groups = new Map<string, Group>();
  private readonly groupOf = new Map<string, string>();
  /** The drawn nodes (keys) of each node column (level, nx, nz): what a box's shape reads past its sides. */
  private readonly columnNodes = new Map<string, Set<string>>();
  private material: THREE.MeshBasicNodeMaterial | null = null;
  private readonly winLo = uniform(new THREE.Vector3());
  private readonly winHi = uniform(new THREE.Vector3());
  private readonly winOn = uniform(0);
  private tableUploads = -1;
  /** What the drawn boxes hold of each gas's look, by material ({@link lookWords}). */
  private readonly drawnLooks = new Map<number, string>();
  private readonly offGpu: () => void;
  /** Far nodes with fog drawn, boxes drawn, and the GPU bytes of their buffers. */
  nodes = 0;
  boxes = 0;
  bytes = 0;

  constructor(
    private readonly grid: ChunkGrid,
    private readonly origin: FloatingOrigin,
    private readonly lookOf: (material: number) => FogSlotLook,
  ) {
    this.root.name = 'voxel-far-gas';
    this.root.matrixAutoUpdate = false;
    markOwnMatrices(this.root);
    this.offGpu = gpuPassHides.register({
      category: 'fog',
      name: 'voxel far fog',
      present: () => this.boxes > 0,
      hide: (h) => {
        this.root.visible = !h;
      },
    });
  }

  /**
   * A far change: the nodes it takes away, and the nodes it puts in (each with its fog, or none). Every group with a
   * node beside a changed one is made again too: its boxes' shapes read the columns past them.
   */
  apply(added: readonly FarNodeDraw[], removed: readonly MipNode[]): void {
    const changed: Array<[number, number, number, number]> = [];
    for (const n of removed) if (this.drop(mipNodeKey(n))) changed.push(footprint(n, this.grid.edge));
    for (const a of added) {
      const key = mipNodeKey(a);
      if (this.drop(key)) changed.push(footprint(a, this.grid.edge));
      if (a.gas === undefined || a.gas.length === 0) continue;
      const g = this.group(a.level, a.nx, a.nz);
      const node = { level: a.level, nx: a.nx, ny: a.ny, nz: a.nz };
      g.nodes.set(key, { node, boxes: a.gas, columns: gasColumns(this.grid.edge, a.gas) });
      g.dirty = true;
      this.groupOf.set(key, g.key);
      const ck = columnKey(a.level, a.nx, a.nz);
      let at = this.columnNodes.get(ck);
      if (at === undefined) this.columnNodes.set(ck, (at = new Set()));
      at.add(key);
      changed.push(footprint(node, this.grid.edge));
    }
    if (changed.length > 0)
      for (const g of this.groups.values()) {
        if (g.dirty) continue;
        for (const { node } of g.nodes.values()) {
          const f = footprint(node, this.grid.edge);
          const pad = 2 ** node.level;
          if (changed.some((c) => c[0] <= f[2] + pad - 1 && c[2] >= f[0] - pad + 1 && c[1] <= f[3] + pad - 1 && c[3] >= f[1] - pad + 1)) {
            g.dirty = true;
            break;
          }
        }
      }
    for (const g of [...this.groups.values()]) if (g.dirty) this.rebuild(g);
  }

  /**
   * Column (`x`, `z`) of level `level`'s gas density among the drawn nodes: at that level, else at the nearest level
   * drawn there (a coarser node's column holding it, a finer node's column in its middle); 0 where no node is.
   */
  readonly columnAt: FarGasColumnAt = (level, x, z) => {
    const e = this.grid.edge;
    for (let k = 0; k <= 2 * FAR_GAS_LEVEL_REACH; k++) {
      const l = level + (k % 2 === 0 ? k / 2 : -(k + 1) / 2);
      if (l < 0) continue;
      const cx = l >= level ? Math.floor(x / 2 ** (l - level)) : x * 2 ** (level - l) + 2 ** (level - l - 1);
      const cz = l >= level ? Math.floor(z / 2 ** (l - level)) : z * 2 ** (level - l) + 2 ** (level - l - 1);
      const nx = Math.floor(cx / e);
      const nz = Math.floor(cz / e);
      const keys = this.columnNodes.get(columnKey(l, nx, nz));
      if (keys === undefined) continue;
      let d = 0;
      for (const key of keys) {
        const n = this.groups.get(this.groupOf.get(key)!)!.nodes.get(key)!;
        d = Math.max(d, n.columns[(cz - nz * e) * e + (cx - nx * e)]!);
      }
      return d;
    }
    return 0;
  };

  /** The picture drawn next has its density window at `win` (world metres; null: no window, every box drawn whole). */
  outside(win: FarGasWindowBox | null): void {
    this.winOn.value = win === null ? 0 : 1;
    if (win === null) return;
    this.winLo.value.set(...win.lo);
    this.winHi.value.set(...win.hi);
  }

  /**
   * Before a frame: the density window's box (world metres; null: no window, every box drawn whole), and the material
   * table's upload count. A new one makes every group again only where a drawn gas's own look changed: a table is sent
   * for every texture that arrives, which says nothing of the fog.
   */
  frame(win: FarGasWindowBox | null, tableUploads: number): void {
    this.outside(win);
    if (tableUploads !== this.tableUploads) {
      this.tableUploads = tableUploads;
      if (![...this.drawnLooks].some(([id, words]) => lookWords(this.lookOf(id)) !== words)) return;
      this.drawnLooks.clear();
      for (const g of [...this.groups.values()]) this.rebuild(g);
    }
  }

  /** Takes a node's fog out; whether it had any. */
  private drop(key: string): boolean {
    const gk = this.groupOf.get(key);
    if (gk === undefined) return false;
    this.groupOf.delete(key);
    const g = this.groups.get(gk)!;
    const n = g.nodes.get(key)!.node;
    g.nodes.delete(key);
    g.dirty = true;
    const ck = columnKey(n.level, n.nx, n.nz);
    const at = this.columnNodes.get(ck)!;
    at.delete(key);
    if (at.size === 0) this.columnNodes.delete(ck);
    return true;
  }

  private group(level: number, nx: number, nz: number): Group {
    const gx = Math.floor(nx / FAR_GAS_GROUP_NODES);
    const gz = Math.floor(nz / FAR_GAS_GROUP_NODES);
    const key = `${level}:${gx},${gz}`;
    let g = this.groups.get(key);
    if (g === undefined) {
      const span = FAR_GAS_GROUP_NODES * this.grid.edge * 2 ** level;
      g = { key, level, cell: [gx * span, 0, gz * span], nodes: new Map(), mesh: null, dirty: false };
      this.groups.set(key, g);
    }
    return g;
  }

  /** A gas's look as its boxes are given it now (the first given since every group was made stays noted: a group made with a newer look leaves the others behind). */
  private readonly lookNow = (material: number): FogSlotLook => {
    const look = this.lookOf(material);
    if (!this.drawnLooks.has(material)) this.drawnLooks.set(material, lookWords(look));
    return look;
  };

  private rebuild(g: Group): void {
    g.dirty = false;
    if (g.mesh !== null) {
      g.mesh.removeFromParent();
      g.mesh.geometry.dispose();
      g.mesh = null;
    }
    if (g.nodes.size === 0) {
      this.groups.delete(g.key);
      this.count();
      return;
    }
    const mesh = new THREE.Mesh(farGasGeometry(this.grid, g, [...g.nodes.values()], this.lookNow, this.columnAt), this.farMaterial());
    mesh.name = `voxel-far-gas ${g.key}`;
    mesh.matrixAutoUpdate = false;
    // Three's frustum ends at the camera's far plane; far draws reach past it (their depth is their own).
    mesh.frustumCulled = false;
    mesh.castShadow = mesh.receiveShadow = false;
    mesh.renderOrder = 1;
    mesh.userData['cell'] = g.cell;
    this.root.add(mesh);
    this.place(mesh, g.cell);
    g.mesh = mesh;
    this.count();
  }

  private count(): void {
    let nodes = 0;
    let boxes = 0;
    let bytes = 0;
    for (const g of this.groups.values()) {
      nodes += g.nodes.size;
      if (g.mesh === null) continue;
      boxes += (g.mesh.geometry.index?.count ?? 0) / 36;
      for (const a of Object.values(g.mesh.geometry.attributes)) bytes += (a as THREE.BufferAttribute).array.byteLength;
      bytes += g.mesh.geometry.index?.array.byteLength ?? 0;
    }
    this.nodes = nodes;
    this.boxes = boxes;
    this.bytes = bytes;
  }

  private place(o3: THREE.Object3D, cell: readonly number[]): void {
    const o = this.origin.origin;
    o3.position.set((cell[0]! - o.x) * VOXEL_SIZE_M, (cell[1]! - o.y) * VOXEL_SIZE_M, (cell[2]! - o.z) * VOXEL_SIZE_M);
    o3.updateMatrix();
    o3.updateMatrixWorld(true);
  }

  /** After a floating-origin re-base: every draw's position again. */
  rebase(): void {
    for (const g of this.groups.values()) if (g.mesh !== null) this.place(g.mesh, g.cell);
  }

  /** The far fog's material (one for the view): blended over what is behind, its span at each pixel, lit by fog's term. */
  private farMaterial(): THREE.MeshBasicNodeMaterial {
    if (this.material !== null) return this.material;
    const m = cameraRelative(new THREE.MeshBasicNodeMaterial());
    m.name = 'voxel far fog';
    m.transparent = true;
    m.depthWrite = false;
    m.side = THREE.FrontSide;
    m.fog = false;
    // Unlit as a basic material would light it (its light map, environment and the scene's shadows): fog's own term
    // reads the lights it takes.
    m.lights = false;
    m.userData[VOLUME_READ_KEY] = false;
    const loA = attribute(LO_ATTRIBUTE, 'vec4');
    const hiA = attribute(HI_ATTRIBUTE, 'vec4');
    const look = attribute(LOOK_ATTRIBUTE, 'vec4');
    // The box's corners in world metres (a group's draw is moved, never turned or scaled).
    const loW = modelWorldMatrix.mul(vec4(loA.xyz, 1)).xyz;
    const hiW = modelWorldMatrix.mul(vec4(hiA.xyz, 1)).xyz;
    const lo = varying(loW);
    const hi = varying(hiW);
    const sigma = varying(loA.w);
    const lit = varying(hiA.w);
    const colourGlow = varying(look);
    const side = varying(attribute(SIDE_ATTRIBUTE, 'vec4'));
    const fade = varying(attribute(FADE_ATTRIBUTE, 'vec4'));
    const { winLo, winHi, winOn } = this;
    const o = TSL_FOG_OPS;
    const xyz = (v: N): N[] => [v.x, v.y, v.z];
    m.positionNode = Fn(() => {
      const at = positionGeometry;
      const x = farGasCornerX(o, at.x, loA.x, hiA.x, farGasInside(o, xyz(cameraPosition), xyz(loW), xyz(hiW)));
      // (All corners of a box with nothing to draw at one place: no face is left of it.)
      return mix(vec3(x, at.y, at.z), loA.xyz, farGasNearOnly(o, xyz(loW), xyz(hiW), xyz(winLo), xyz(winHi), winOn));
    })();
    m.colorNode = fogLitNode(cameraPosition, null, 'vec4', (t) =>
      Fn(() => {
        const eye = vec3(cameraPosition).toVar();
        const dir = normalize(positionWorld.sub(eye)).toVar();
        const box = { lo: xyz(lo), hi: xyz(hi) };
        const s = farGasSpan(o, xyz(eye), xyz(dir), box.lo, box.hi, xyz(winLo), xyz(winHi), winOn);
        const [t0, t1, w0, w1, length] = [s.t0, s.t1, s.w0, s.w1, s.length].map((v: N) => v.toVar()) as [N, N, N, N, N];
        const shape: FarGasShape<N> = { side: [side.x, side.y, side.z, side.w], fade: [fade.x, fade.y, fade.z] };
        const alpha = float(0).toVar();
        const colour = vec3(0).toVar();
        // (Each part worked out only where the one before leaves something to see: a program runs on past a discard.)
        If(length.greaterThan(0), () => {
          const depth = farGasDepth(o, xyz(eye), xyz(dir), box.lo, box.hi, t0, t1, w0, w1, winOn, shape);
          alpha.assign(farGasOpacity(o, depth, float(1), sigma));
        });
        If(alpha.lessThan(1 / 512), () => {
          Discard();
        }).Else(() => {
          const p = vec3(...farGasLightPoint(o, xyz(eye), xyz(dir), t0, t1, sigma)).toVar();
          // The sun's part through the box's own fog above it: half its mean density on the way (the top thins).
          const selfShade = TSL.exp(farGasSunDepth(o, xyz(p), xyz(t.toSun), box.hi).mul(sigma).mul(-0.5));
          let lamps: N | undefined;
          if (t.lamps) {
            // The lamps gathered at the depth's steps, each by its share of what the eye sees.
            const sum = vec3(0).toVar();
            const seen = float(1).toVar();
            Loop({ start: int(0), end: int(FAR_GAS_STEPS), type: 'int', condition: '<', name: 'farGasLamp' }, ({ farGasLamp }: { farGasLamp: N }) => {
              const step = farGasStep(o, xyz(eye), xyz(dir), box.lo, box.hi, t0, t1, w0, w1, winOn, shape, float(farGasLamp));
              const share = fogStepShare(o, seen, step.depth.mul(sigma));
              const w = share.w.toVar();
              seen.assign(share.seen);
              sum.addAssign(t.lampsAt(vec3(...step.p)).mul(w));
            });
            lamps = sum.div(max(float(1).sub(seen), 1e-6));
          }
          const light = t.light(t.shadeAt(p).mul(selfShade), t.ambientAt(p), lamps);
          colour.assign(gasLitColour(o, colourGlow.xyz, light, lit, colourGlow.w));
        });
        return vec4(colour, alpha);
      })(),
    );
    m.vertexNode = farClipPosition();
    this.material = m;
    return m;
  }

  dispose(): void {
    this.offGpu();
    for (const g of this.groups.values()) {
      if (g.mesh === null) continue;
      g.mesh.removeFromParent();
      g.mesh.geometry.dispose();
    }
    this.groups.clear();
    this.groupOf.clear();
    this.columnNodes.clear();
    this.root.clear();
    this.material?.dispose();
    this.material = null;
    this.nodes = this.boxes = this.bytes = 0;
  }
}

/** A box's 8 corners as 0/1 on each axis, and its 12 triangles (counter-clockwise seen from outside). */
const CORNERS = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
] as const;
const BOX_TRIANGLES = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5];

/** The gas density (0 … 1 of full) of column (`x`, `z`) of level `level` (columns counted from the world's corner), 0 where none is drawn. */
export type FarGasColumnAt = (level: number, x: number, z: number) => number;

/**
 * Box `r` of a node's boxes shaped by the columns round it ({@link FarGasShape}): each face's density as a share of
 * the box's, the mean along the face of (own + neighbour) / 2 where the column past it holds gas, 0 where it holds
 * none; the sides blending over {@link FAR_GAS_SIDE_COLUMNS} columns (at most half the box), the top over
 * {@link FAR_GAS_TOP_SHARE} of its height.
 */
export function farGasBoxShape(node: MipNode, edge: number, boxes: Uint16Array, r: number, columnAt: FarGasColumnAt): FarGasShape<number> {
  const x0 = node.nx * edge + boxes[r]!;
  const z0 = node.nz * edge + boxes[r + 1]!;
  const x1 = node.nx * edge + boxes[r + 2]!;
  const z1 = node.nz * edge + boxes[r + 3]!;
  const own = Math.max(boxes[r + 6]! / 255, 1e-6);
  const face = (at: (i: number) => [number, number], n: number): number => {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const [x, z] = at(i);
      const d = columnAt(node.level, x, z);
      if (d > 0) sum += (own + d) / (2 * own);
    }
    return sum / n;
  };
  const cellM = 2 ** node.level * VOXEL_SIZE_M;
  const h = ((boxes[r + 5]! - boxes[r + 4]!) / FAR_GAS_HEIGHT_STEPS) * cellM;
  return {
    side: [face((i) => [x0 - 1, z0 + i], z1 - z0), face((i) => [x1, z0 + i], z1 - z0), face((i) => [x0 + i, z0 - 1], x1 - x0), face((i) => [x0 + i, z1], x1 - x0)],
    fade: [Math.min(FAR_GAS_SIDE_COLUMNS, (x1 - x0) / 2) * cellM, Math.min(FAR_GAS_SIDE_COLUMNS, (z1 - z0) / 2) * cellM, FAR_GAS_TOP_SHARE * h],
  };
}

/**
 * A group's far fog as one geometry: a box a run box of each node's channel, positions in metres from the group's
 * corner, each vertex its box's corners and extinction a metre (the run's density × its gas's full extinction), and
 * its gas's colour, lit share and glow, and its shape by the columns round it (`columnAt`; none given: open all round).
 */
export function farGasGeometry(
  grid: ChunkGrid,
  g: { readonly level: number; readonly cell: readonly [number, number, number] },
  nodes: ReadonlyArray<{ readonly node: MipNode; readonly boxes: Uint16Array }>,
  lookOf: (material: number) => FogSlotLook,
  columnAt: FarGasColumnAt = () => 0,
): THREE.BufferGeometry {
  let count = 0;
  for (const n of nodes) count += n.boxes.length / FAR_GAS_BOX_FIELDS;
  const pos = new Float32Array(count * 8 * 3);
  const lo = new Float32Array(count * 8 * 4);
  const hi = new Float32Array(count * 8 * 4);
  const look = new Float32Array(count * 8 * 4);
  const side = new Float32Array(count * 8 * 4);
  const fade = new Float32Array(count * 8 * 4);
  const index = new Uint32Array(count * 36);
  const looks = new Map<number, FogSlotLook>();
  const cell = 2 ** g.level;
  const m = VOXEL_SIZE_M;
  let b = 0;
  for (const { node, boxes } of nodes) {
    const x0 = node.nx * grid.edge * cell - g.cell[0];
    const z0 = node.nz * grid.edge * cell - g.cell[2];
    const y0 = node.ny * grid.edge * cell;
    for (let r = 0; r < boxes.length; r += FAR_GAS_BOX_FIELDS) {
      const a = [(x0 + boxes[r]! * cell) * m, (y0 + (boxes[r + 4]! / FAR_GAS_HEIGHT_STEPS) * cell) * m, (z0 + boxes[r + 1]! * cell) * m];
      const c = [(x0 + boxes[r + 2]! * cell) * m, (y0 + (boxes[r + 5]! / FAR_GAS_HEIGHT_STEPS) * cell) * m, (z0 + boxes[r + 3]! * cell) * m];
      const id = boxes[r + 7]!;
      let l = looks.get(id);
      if (l === undefined) looks.set(id, (l = lookOf(id)));
      const sigma = (boxes[r + 6]! / 255) * l.perMetre;
      const sh = farGasBoxShape(node, grid.edge, boxes, r, columnAt);
      for (let v = 0; v < 8; v++) {
        side.set(sh.side, (b * 8 + v) * 4);
        fade.set([...sh.fade, 0], (b * 8 + v) * 4);
        const k = CORNERS[v]!;
        pos.set([k[0] ? c[0]! : a[0]!, k[1] ? c[1]! : a[1]!, k[2] ? c[2]! : a[2]!], (b * 8 + v) * 3);
        lo.set([a[0]!, a[1]!, a[2]!, sigma], (b * 8 + v) * 4);
        hi.set([c[0]!, c[1]!, c[2]!, l.lit], (b * 8 + v) * 4);
        look.set([l.colour[0], l.colour[1], l.colour[2], l.glow], (b * 8 + v) * 4);
      }
      for (let i = 0; i < 36; i++) index[b * 36 + i] = b * 8 + BOX_TRIANGLES[i]!;
      b++;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute(LO_ATTRIBUTE, new THREE.BufferAttribute(lo, 4));
  geo.setAttribute(HI_ATTRIBUTE, new THREE.BufferAttribute(hi, 4));
  geo.setAttribute(LOOK_ATTRIBUTE, new THREE.BufferAttribute(look, 4));
  geo.setAttribute(SIDE_ATTRIBUTE, new THREE.BufferAttribute(side, 4));
  geo.setAttribute(FADE_ATTRIBUTE, new THREE.BufferAttribute(fade, 4));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  return geo;
}
