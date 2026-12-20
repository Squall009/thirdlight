/**
 * The far field's water (WebGPU): each drawn far node's liquid channel
 * (`@thirdlight/voxel` far-liquid-build.ts, its surface as rectangles of one
 * height and liquid) drawn as flat quads over the far ground, batched as the
 * far nodes are (a group of node columns of one level, one draw), drawn
 * right beside the far shade in the frame and sorted against it by depth.
 *
 * - **Look.** The liquid's colour by its depth, as near water's: from its
 *   shallow colour to its deep one by the share absorbed,
 *   1 − e^(−absorption × depth), the depth the channel's (surface to bed,
 *   each rectangle's corners interpolated over it); lit by the scene's
 *   lights and its environment at the fluid's roughness (so the sky is
 *   reflected), its glow for a glowing fluid, and the scene's fog; the
 *   normal is the surface's own (up): no waves, ripples or refraction at
 *   this distance. Read from the same fluid block the near fluid shader
 *   draws (its record, else the defaults in its stand-in colour), a vertex
 *   at a time, so a record's change makes the groups again.
 * - **Bank.** The rectangles come with their bank strips (`@thirdlight/voxel`
 *   `farLiquidBankRects`: a column further where the far ground beside lies
 *   under the surface at the column's middle and stands at or above it at its
 *   outer edge), so a far shore shows no square edge or gap, no shelf stands
 *   over a drop and no plate under flat ground; drawn as they come.
 * - **Where.** Hidden in the chunks the near field draws at level 0 (where
 *   the fluid shader draws the liquid itself), drawn everywhere else the far
 *   field has the node: over the coarser near rings' ground too, which draw
 *   no liquid. Its depth is the far draws' own, never pushed behind the near
 *   field, so the rings' banks stand out of it and their lake beds lie under
 *   it.
 * - **The sea** is drawn where the far nodes are, from their channel (the
 *   far build composes it), and past them from the world's sea alone
 *   (voxel-far-sea.ts `FarSeaView`: its rectangles drawn here, through the
 *   same geometry and program). A far rectangle of the sea's liquid within
 *   one height step of the sea's level is drawn at the level exactly, so a
 *   coarse node's quantized sea meets the plane past it flush.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { FAR_LIQUID_DEPTH_STEP_M, FAR_LIQUID_HEIGHT_STEPS, FAR_LIQUID_RECT_FIELDS, mipNodeKey, VOXEL_SIZE_M, type ChunkGrid, type FarNodeDraw, type FloatingOrigin, type MipNode } from '@thirdlight/voxel';
import { cameraRelative } from './camera-relative';
import { markOwnMatrices } from './scene-matrices';
import { markFixedNodes, markStaticDraw } from './static-draws';
import type { N } from './effects-tsl';
import { farClipPosition, type FarCover } from './voxel-far-common';
import { VOLUME_READ_KEY } from './voxel-light-volume-layout';

const TSL: N = TSLTyped;
const { Discard, Fn, If, attribute, exp, float, mix, positionWorld, vec4 } = TSL;

/** Node columns a side one far water draw holds (one level, every height): as the far nodes' groups. */
export const FAR_LIQUID_GROUP_NODES = 8;

/** How a liquid looks from far: its deep and shallow colours (linear), how fast depth takes it from one to the other (per metre), roughness and glow (linear, black: none). */
export interface FarLiquidLook {
  readonly colour: THREE.Color;
  readonly shallow: THREE.Color;
  readonly absorption: number;
  readonly roughness: number;
  readonly glow: THREE.Color;
}

/** The sea's liquid and level (metres): the far rectangles of that liquid within a height step of it are drawn at it. */
export interface FarSeaLevel {
  readonly material: number;
  readonly levelM: number;
}

/** A group's nodes: a far node's rectangles, or a stand-in node the sea's rectangles are laid out from. */
export interface FarLiquidPart {
  readonly node: MipNode;
  readonly rects: Uint16Array;
}

interface Group {
  readonly key: string;
  readonly level: number;
  /** The group's corner (world cells). */
  readonly cell: readonly [number, number, number];
  readonly nodes: Map<string, FarLiquidPart>;
  mesh: THREE.Mesh | null;
  dirty: boolean;
  /** The sea's past the far nodes (not counted as far nodes). */
  readonly sea?: true;
}

/** Key prefix of the sea's groups (never a far node group's: those start with their level). */
const SEA_GROUP = 'sea:';

/** Attributes of a far water vertex beside its position: deep colour (3), roughness (1); shallow colour (3), absorption (1); depth in metres (1); glow (3). */
const LOOK_ATTRIBUTE = 'farLiquidLook';
const SHALLOW_ATTRIBUTE = 'farLiquidShallow';
const DEPTH_ATTRIBUTE = 'farLiquidDepth';
const GLOW_ATTRIBUTE = 'farLiquidGlow';

export class FarLiquidView {
  readonly root = new THREE.Group();
  private readonly groups = new Map<string, Group>();
  private readonly groupOf = new Map<string, string>();
  private material: MeshStandardNodeMaterial | null = null;
  /** The sea's level the far rectangles meet (null: no sea). */
  private seaLevel: FarSeaLevel | null = null;
  /** Far nodes with water drawn, quads drawn (the sea's included), the sea's quads past the far nodes, and the GPU bytes of their buffers. */
  nodes = 0;
  quads = 0;
  seaQuads = 0;
  bytes = 0;

  constructor(
    private readonly grid: ChunkGrid,
    private readonly origin: FloatingOrigin,
    private readonly cover: FarCover,
    private readonly lookOf: (material: number) => FarLiquidLook,
  ) {
    this.root.name = 'voxel-far-liquid';
    this.root.matrixAutoUpdate = false;
    markOwnMatrices(this.root);
  }

  /** Hides or shows the far water (a GPU measurement's hide; its groups kept). */
  setHidden(hidden: boolean): void {
    this.root.visible = !hidden;
  }

  /** A far change: the nodes it takes away, and the nodes it puts in (each with its water, or none). */
  apply(added: readonly FarNodeDraw[], removed: readonly MipNode[]): void {
    for (const n of removed) this.drop(mipNodeKey(n));
    for (const a of added) {
      const key = mipNodeKey(a);
      this.drop(key);
      if (a.liquid === undefined || a.liquid.length === 0) continue;
      const g = this.group(a.level, a.nx, a.nz);
      g.nodes.set(key, { node: { level: a.level, nx: a.nx, ny: a.ny, nz: a.nz }, rects: a.liquid });
      g.dirty = true;
      this.groupOf.set(key, g.key);
    }
    for (const g of [...this.groups.values()]) if (g.dirty) this.rebuild(g);
  }

  /** The liquids' looks changed (a record set): every group made again with them. */
  relook(): void {
    for (const g of [...this.groups.values()]) this.rebuild(g);
  }

  /**
   * The sea past the far nodes (voxel-far-sea.ts): its level, which the far rectangles of its liquid meet, and its
   * parts, each a group of its own (null: no sea; its groups go, and the far rectangles are drawn as stored).
   */
  setSea(level: FarSeaLevel | null, parts: ReadonlyArray<FarLiquidPart & { readonly level: number }>): void {
    for (const g of [...this.groups.values()]) {
      if (g.sea !== true) continue;
      if (g.mesh !== null) this.unmesh(g.mesh);
      this.groups.delete(g.key);
    }
    const moved = level?.material !== this.seaLevel?.material || level?.levelM !== this.seaLevel?.levelM;
    this.seaLevel = level;
    parts.forEach((p, i) => {
      const span = this.grid.edge * 2 ** p.level;
      const key = `${SEA_GROUP}${i}`;
      this.groups.set(key, { key, level: p.level, cell: [p.node.nx * span, 0, p.node.nz * span], nodes: new Map([[key, p]]), mesh: null, dirty: true, sea: true });
    });
    for (const g of [...this.groups.values()]) if (g.dirty || moved) this.rebuild(g);
    this.count();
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
    const gx = Math.floor(nx / FAR_LIQUID_GROUP_NODES);
    const gz = Math.floor(nz / FAR_LIQUID_GROUP_NODES);
    const key = `${level}:${gx},${gz}`;
    let g = this.groups.get(key);
    if (g === undefined) {
      const span = FAR_LIQUID_GROUP_NODES * this.grid.edge * 2 ** level;
      g = { key, level, cell: [gx * span, 0, gz * span], nodes: new Map(), mesh: null, dirty: false };
      this.groups.set(key, g);
    }
    return g;
  }

  private rebuild(g: Group): void {
    g.dirty = false;
    if (g.mesh !== null) {
      this.unmesh(g.mesh);
      g.mesh = null;
    }
    if (g.nodes.size === 0) {
      this.groups.delete(g.key);
      this.count();
      return;
    }
    const geo = farLiquidGeometry(this.grid, g, [...g.nodes.values()], this.lookOf, this.seaLevel);
    g.mesh = this.mesh(geo, `voxel-far-liquid ${g.key}`, g.cell);
    this.count();
  }

  private count(): void {
    let nodes = 0;
    let quads = 0;
    let seaQuads = 0;
    let bytes = 0;
    for (const g of this.groups.values()) {
      if (g.sea !== true) nodes += g.nodes.size;
      if (g.mesh === null) continue;
      const n = (g.mesh.geometry.index?.count ?? 0) / 6;
      quads += n;
      if (g.sea === true) seaQuads += n;
      bytes += geometryBytes(g.mesh.geometry);
    }
    this.nodes = nodes;
    this.quads = quads;
    this.seaQuads = seaQuads;
    this.bytes = bytes;
  }

  private mesh(geo: THREE.BufferGeometry, name: string, cell: readonly number[]): THREE.Mesh {
    const mesh = new THREE.Mesh(geo, this.farMaterial());
    mesh.name = name;
    mesh.matrixAutoUpdate = false;
    markStaticDraw(mesh, true);
    // Three's frustum ends at the camera's far plane; far draws reach past it (their depth is their own).
    mesh.frustumCulled = false;
    mesh.castShadow = mesh.receiveShadow = false;
    mesh.userData['cell'] = cell;
    this.root.add(mesh);
    this.place(mesh, cell);
    return mesh;
  }

  private unmesh(m: THREE.Mesh): void {
    m.removeFromParent();
    m.geometry.dispose();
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

  /** The far water's material (one for the view): lit, its look a vertex at a time, its own depth, hidden where level 0 draws. */
  private farMaterial(): MeshStandardNodeMaterial {
    if (this.material !== null) return this.material;
    const m = cameraRelative(new MeshStandardNodeMaterial());
    m.name = 'voxel far liquid';
    m.metalness = 0;
    // Lit by the scene's lights and environment, not the light volume (it lights the near field's cells only).
    m.userData[VOLUME_READ_KEY] = false;
    const look = attribute(LOOK_ATTRIBUTE, 'vec4');
    const shallow = attribute(SHALLOW_ATTRIBUTE, 'vec4');
    const depth = attribute(DEPTH_ATTRIBUTE, 'float');
    const cover = this.cover;
    m.colorNode = Fn(() => {
      If(cover.levelZero(positionWorld), () => {
        Discard();
      });
      // The near fluid shader's falloff over the vertical depth: what the water absorbed takes the deep colour.
      const absorbed = float(1).sub(exp(shallow.w.negate().mul(depth)));
      return vec4(mix(shallow.xyz, look.xyz, absorbed), 1);
    })();
    m.roughnessNode = look.w;
    m.emissiveNode = attribute(GLOW_ATTRIBUTE, 'vec3');
    m.vertexNode = farClipPosition();
    markFixedNodes(m, {
      changed(_obj, state) {
        const v = cover.version;
        if (state.length === 1 && state[0] === v) return false;
        state[0] = v;
        state.length = 1;
        return true;
      },
    });
    this.material = m;
    return m;
  }

  dispose(): void {
    for (const g of this.groups.values()) if (g.mesh !== null) this.unmesh(g.mesh);
    this.groups.clear();
    this.groupOf.clear();
    this.root.clear();
    this.material?.dispose();
    this.material = null;
    this.seaLevel = null;
    this.nodes = this.quads = this.seaQuads = this.bytes = 0;
  }
}

/**
 * A group's far water as one geometry: a quad a rectangle of each node's channel (its bank strips among them) at its
 * surface's height, positions in metres from the group's corner, normals up, each vertex its liquid's look and its
 * corner's depth in metres. A rectangle of the sea's liquid within one height step (an eighth of the group's cell) of
 * the sea's level is drawn at the level (`sea`; null: none).
 */
export function farLiquidGeometry(grid: ChunkGrid, g: { readonly level: number; readonly cell: readonly [number, number, number] }, nodes: ReadonlyArray<FarLiquidPart>, lookOf: (material: number) => FarLiquidLook, sea: FarSeaLevel | null = null): THREE.BufferGeometry {
  let quads = 0;
  for (const n of nodes) quads += n.rects.length / FAR_LIQUID_RECT_FIELDS;
  const pos = new Float32Array(quads * 12);
  const nrm = new Float32Array(quads * 12);
  const look = new Float32Array(quads * 16);
  const shallow = new Float32Array(quads * 16);
  const depth = new Float32Array(quads * 4);
  const glow = new Float32Array(quads * 12);
  const index = new Uint32Array(quads * 6);
  const looks = new Map<number, FarLiquidLook>();
  const cell = 2 ** g.level;
  const m = VOXEL_SIZE_M;
  let q = 0;
  for (const { node, rects } of nodes) {
    const x0 = node.nx * grid.edge * cell - g.cell[0];
    const z0 = node.nz * grid.edge * cell - g.cell[2];
    const y0 = node.ny * grid.edge * cell;
    for (let r = 0; r < rects.length; r += FAR_LIQUID_RECT_FIELDS) {
      const ax = (x0 + rects[r]! * cell) * m;
      const az = (z0 + rects[r + 1]! * cell) * m;
      const bx = (x0 + rects[r + 2]! * cell) * m;
      const bz = (z0 + rects[r + 3]! * cell) * m;
      const id = rects[r + 5]!;
      const stored = (y0 + (rects[r + 4]! / FAR_LIQUID_HEIGHT_STEPS) * cell) * m;
      const y = sea !== null && id === sea.material && Math.abs(stored - sea.levelM) <= (cell / FAR_LIQUID_HEIGHT_STEPS) * m ? sea.levelM : stored;
      let l = looks.get(id);
      if (l === undefined) looks.set(id, (l = lookOf(id)));
      const da = rects[r + 6]!;
      const db = rects[r + 7]!;
      const p = q * 12;
      pos[p] = ax; pos[p + 1] = y; pos[p + 2] = az;
      pos[p + 3] = ax; pos[p + 4] = y; pos[p + 5] = bz;
      pos[p + 6] = bx; pos[p + 7] = y; pos[p + 8] = bz;
      pos[p + 9] = bx; pos[p + 10] = y; pos[p + 11] = az;
      // The rectangle's corner depths in the vertices' order: (x0, z0), (x0, z1), (x1, z1), (x1, z0).
      const d = q * 4;
      depth[d] = (da & 0xff) * FAR_LIQUID_DEPTH_STEP_M;
      depth[d + 1] = (db & 0xff) * FAR_LIQUID_DEPTH_STEP_M;
      depth[d + 2] = (db >> 8) * FAR_LIQUID_DEPTH_STEP_M;
      depth[d + 3] = (da >> 8) * FAR_LIQUID_DEPTH_STEP_M;
      const lr = l.colour.r;
      const lg = l.colour.g;
      const lb = l.colour.b;
      const rough = l.roughness;
      const sr = l.shallow.r;
      const sg = l.shallow.g;
      const sb = l.shallow.b;
      const abs = l.absorption;
      const gr = l.glow.r;
      const gg = l.glow.g;
      const gb = l.glow.b;
      const c = q * 16;
      for (let v = 0; v < 4; v++) {
        const v3 = p + v * 3;
        nrm[v3] = 0; nrm[v3 + 1] = 1; nrm[v3 + 2] = 0;
        glow[v3] = gr; glow[v3 + 1] = gg; glow[v3 + 2] = gb;
        const v4 = c + v * 4;
        look[v4] = lr; look[v4 + 1] = lg; look[v4 + 2] = lb; look[v4 + 3] = rough;
        shallow[v4] = sr; shallow[v4 + 1] = sg; shallow[v4 + 2] = sb; shallow[v4 + 3] = abs;
      }
      // Counter-clockwise seen from above.
      const i = q * 6;
      index[i] = d; index[i + 1] = d + 1; index[i + 2] = d + 2;
      index[i + 3] = d; index[i + 4] = d + 2; index[i + 5] = d + 3;
      q++;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setAttribute(LOOK_ATTRIBUTE, new THREE.BufferAttribute(look, 4));
  geo.setAttribute(SHALLOW_ATTRIBUTE, new THREE.BufferAttribute(shallow, 4));
  geo.setAttribute(DEPTH_ATTRIBUTE, new THREE.BufferAttribute(depth, 1));
  geo.setAttribute(GLOW_ATTRIBUTE, new THREE.BufferAttribute(glow, 3));
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  return geo;
}

function geometryBytes(g: THREE.BufferGeometry): number {
  let n = g.index?.array.byteLength ?? 0;
  for (const a of Object.values(g.attributes)) n += (a as THREE.BufferAttribute).array.byteLength;
  return n;
}
