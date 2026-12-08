/**
 * The far field's fog (WebGPU): each drawn far node's gas channel
 * (`@thirdlight/voxel` far-gas-build.ts, its runs as boxes of one bottom,
 * top, density and gas) drawn as boxes, batched as the far water is (a group
 * of node columns of one level, one draw), right beside the far shade, its
 * own program: nothing is added to the far shade's.
 *
 * - **Opacity** from the ray's length through a box × the run's mean density
 *   × the gas's full density a metre (its material's extinction, as the
 *   march takes it), worked out at each pixel against the box's sides: a box
 *   is drawn by its faces toward the eye (the faces away from it where the
 *   eye stands inside it), so each ray takes each box once, and a merged box
 *   lets through what its columns would.
 * - **Light**: fog-light.ts's one term (the sun's colour by the sun field's
 *   shade plus the ambient) at the middle of the ray's span through the box,
 *   the gas's `lit` share and `glow`, as the march draws the fog near.
 * - **Where**: from the density window's edge outward. The span the ray
 *   crosses inside the window's box is taken off (the march draws that), so
 *   the hand-over at the window's edge has neither a gap nor a double, at
 *   whatever size the tier gives the window; with no window (no gas near)
 *   every box is drawn whole. Not the detail ring's edge: fog between the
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
import type { N } from './effects-tsl';
import { fogLitNode, gasLitColour } from './fog-light';
import { CPU_FOG_OPS, fogSlab, TSL_FOG_OPS, type FogOps, type FogSlotLook } from './fog-march';
import { gpuPassHides } from './gpu-pass-hides';
import { farClipPosition } from './voxel-far-common';
import { VOLUME_READ_KEY } from './voxel-light-volume-layout';

const TSL: N = TSLTyped;
const { Discard, Fn, If, attribute, cameraPosition, float, frontFacing, modelWorldMatrix, normalize, positionWorld, uniform, varying, vec3, vec4 } = TSL;

/** Node columns a side one far fog draw holds (one level, every height): as the far water's groups. */
export const FAR_GAS_GROUP_NODES = 8;

/** A ray's span through a box (entry, exit: metres along the ray from the eye, the entry not behind it) and what of it is outside the window's box. */
export interface FarGasSpan<F> {
  readonly t0: F;
  readonly t1: F;
  /** Metres of the span outside the window's box (all of it where no window is drawn). */
  readonly length: F;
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
  return { t0, t1, length: o.max(o.sub(whole, o.mul(inside, on)), o.n(0)) };
}

/** Whether a face's fragment takes its box's span: a face toward the eye while the eye is outside the box, a face away from it while inside. */
export function farGasFaceCounts(front: boolean, entry: number): boolean {
  return front === entry > 0;
}

/** The opacity of `length` metres of gas at `density` (0 … 1 of full) and `perMetre` extinction at full density. */
export function farGasOpacity<F, B>(o: FogOps<F, B>, length: F, density: F, perMetre: F): F {
  return o.sub(o.n(1), o.exp(o.sub(o.n(0), o.mul(o.mul(length, density), perMetre))));
}

/** The CPU twin of a pixel's far fog: its span's length outside the window and its opacity (`win` null: no window). */
export function farGasPixel(eye: readonly number[], dir: readonly number[], box: { lo: readonly number[]; hi: readonly number[] }, density: number, perMetre: number, win: { lo: readonly number[]; hi: readonly number[] } | null): { length: number; opacity: number } {
  const o = CPU_FOG_OPS;
  const s = farGasSpan(o, eye, dir, box.lo, box.hi, win?.lo ?? [0, 0, 0], win?.hi ?? [0, 0, 0], win === null ? 0 : 1);
  return { length: s.length, opacity: farGasOpacity(o, s.length, density, perMetre) };
}

interface Group {
  readonly key: string;
  readonly level: number;
  readonly cell: readonly [number, number, number];
  readonly nodes: Map<string, { readonly node: MipNode; readonly boxes: Uint16Array }>;
  mesh: THREE.Mesh | null;
  dirty: boolean;
}

/** A box vertex's attributes beside its position: its box's corners (metres from the group's corner; w: its extinction a metre), its look. */
const LO_ATTRIBUTE = 'farGasLo';
const HI_ATTRIBUTE = 'farGasHi';
const LOOK_ATTRIBUTE = 'farGasLook';

/** The window's box for a frame (world metres), or none. */
export interface FarGasWindowBox {
  readonly lo: readonly [number, number, number];
  readonly hi: readonly [number, number, number];
}

export class FarGasView {
  readonly root = new THREE.Group();
  private readonly groups = new Map<string, Group>();
  private readonly groupOf = new Map<string, string>();
  private material: THREE.MeshBasicNodeMaterial | null = null;
  private readonly winLo = uniform(new THREE.Vector3());
  private readonly winHi = uniform(new THREE.Vector3());
  private readonly winOn = uniform(0);
  private tableUploads = -1;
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
    this.offGpu = gpuPassHides.register({
      category: 'fog',
      name: 'voxel far fog',
      present: () => this.boxes > 0,
      hide: (h) => {
        this.root.visible = !h;
      },
    });
  }

  /** A far change: the nodes it takes away, and the nodes it puts in (each with its fog, or none). */
  apply(added: readonly FarNodeDraw[], removed: readonly MipNode[]): void {
    for (const n of removed) this.drop(mipNodeKey(n));
    for (const a of added) {
      const key = mipNodeKey(a);
      this.drop(key);
      if (a.gas === undefined || a.gas.length === 0) continue;
      const g = this.group(a.level, a.nx, a.nz);
      g.nodes.set(key, { node: { level: a.level, nx: a.nx, ny: a.ny, nz: a.nz }, boxes: a.gas });
      g.dirty = true;
      this.groupOf.set(key, g.key);
    }
    for (const g of [...this.groups.values()]) if (g.dirty) this.rebuild(g);
  }

  /**
   * Before a frame: the density window's box (world metres; null: no window, every box drawn whole), and the material
   * table's upload count (a new one: the gases' looks changed, every group made again with them).
   */
  frame(win: FarGasWindowBox | null, tableUploads: number): void {
    this.winOn.value = win === null ? 0 : 1;
    if (win !== null) {
      this.winLo.value.set(...win.lo);
      this.winHi.value.set(...win.hi);
    }
    if (tableUploads !== this.tableUploads) {
      this.tableUploads = tableUploads;
      for (const g of [...this.groups.values()]) this.rebuild(g);
    }
  }

  private drop(key: string): void {
    const gk = this.groupOf.get(key);
    if (gk === undefined) return;
    this.groupOf.delete(key);
    const g = this.groups.get(gk)!;
    g.nodes.delete(key);
    g.dirty = true;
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
    const mesh = new THREE.Mesh(farGasGeometry(this.grid, g, [...g.nodes.values()], this.lookOf), this.farMaterial());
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
    m.side = THREE.DoubleSide;
    m.fog = false;
    // Unlit as a basic material would light it (its light map, environment and the scene's shadows): fog's own term
    // reads the lights it takes.
    m.lights = false;
    m.userData[VOLUME_READ_KEY] = false;
    const loA = attribute(LO_ATTRIBUTE, 'vec4');
    const hiA = attribute(HI_ATTRIBUTE, 'vec4');
    const look = attribute(LOOK_ATTRIBUTE, 'vec4');
    // The box's corners in world metres (a group's draw is moved, never turned or scaled).
    const lo = varying(modelWorldMatrix.mul(vec4(loA.xyz, 1)).xyz);
    const hi = varying(modelWorldMatrix.mul(vec4(hiA.xyz, 1)).xyz);
    const sigma = varying(loA.w);
    const lit = varying(hiA.w);
    const colourGlow = varying(look);
    const { winLo, winHi, winOn } = this;
    const o = TSL_FOG_OPS;
    const xyz = (v: N): N[] => [v.x, v.y, v.z];
    m.colorNode = fogLitNode(cameraPosition, null, 'vec4', (t) =>
      Fn(() => {
        const eye = vec3(cameraPosition).toVar();
        const dir = normalize(positionWorld.sub(eye)).toVar();
        const s = farGasSpan(o, xyz(eye), xyz(dir), xyz(lo), xyz(hi), xyz(winLo), xyz(winHi), winOn);
        const entry = s.t0.toVar();
        // A face toward the eye takes the span while the eye is outside the box, a face away from it while inside.
        If(frontFacing.equal(entry.greaterThan(0)).not(), () => {
          Discard();
        });
        const alpha = farGasOpacity(o, s.length, float(1), sigma).toVar();
        If(alpha.lessThan(1 / 512), () => {
          Discard();
        });
        const p = eye.add(dir.mul(s.t0.add(s.t1).mul(0.5)));
        const light = t.light(t.shadeAt(p), t.ambientAt(p));
        return vec4(gasLitColour(o, colourGlow.xyz, light, lit, colourGlow.w), alpha);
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

/**
 * A group's far fog as one geometry: a box a run box of each node's channel, positions in metres from the group's
 * corner, each vertex its box's corners and extinction a metre (the run's density × its gas's full extinction), and
 * its gas's colour, lit share and glow.
 */
export function farGasGeometry(grid: ChunkGrid, g: { readonly level: number; readonly cell: readonly [number, number, number] }, nodes: ReadonlyArray<{ readonly node: MipNode; readonly boxes: Uint16Array }>, lookOf: (material: number) => FogSlotLook): THREE.BufferGeometry {
  let count = 0;
  for (const n of nodes) count += n.boxes.length / FAR_GAS_BOX_FIELDS;
  const pos = new Float32Array(count * 8 * 3);
  const lo = new Float32Array(count * 8 * 4);
  const hi = new Float32Array(count * 8 * 4);
  const look = new Float32Array(count * 8 * 4);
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
      for (let v = 0; v < 8; v++) {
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
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  return geo;
}
