/**
 * The far field's water (WebGPU): each drawn far node's liquid channel
 * (`@thirdlight/voxel` far-liquid-build.ts, its surface as rectangles of one
 * height and liquid) drawn as level faces over the far ground, in the near
 * water's own look (fluid-far-shader.ts), so that far water is near water
 * seen from farther off.
 *
 * - **Draws.** One liquid is one buffer of rectangles, an instance each: its
 *   place, its height, its corners' depths. It is drawn twice, its deep
 *   part (what no eye sees through) opaque and the rest blended as near
 *   water is; however many nodes there are, a world's far water is two draws
 *   a liquid. A far change writes the rectangles again, in place.
 * - **Two sides.** Where the near field draws the ground (its coarser rings,
 *   and the level-0 chunks past the hand-over), far water writes the
 *   camera's own depth and reads what lies under it from the scene, so a
 *   bank stands out of it exactly where the ground crosses it; over the far
 *   field's ground it writes the far draws' depth. Each rectangle has a quad
 *   for each side, a pixel is one's, and a rectangle clear of the near cover
 *   drops the near side's.
 * - **Where.** Everywhere the far field has the node but in the chunks the
 *   near field draws at level 0, whose water is the near one; there only
 *   past the near water's end, in the pixels it lets go (fluid-band.ts). The
 *   chunk is the one just under the surface: a surface on a chunk's top face
 *   belongs to that chunk, not to the air over it.
 * - **Bank.** The rectangles come with their bank strips (`@thirdlight/voxel`
 *   `farLiquidBankRects`), so a far shore shows no square edge or gap, no
 *   shelf stands over a drop and no plate under flat ground.
 * - **The sea** is drawn where the far nodes are, from their channel (the
 *   far build composes it), and past them from the world's sea alone
 *   (voxel-far-sea.ts `FarSeaView`: its rectangles drawn here).
 * - **Heights.** The channel keeps a surface to an eighth of its node's
 *   cell. A rectangle within one such step of a level its liquid is known to
 *   lie at is drawn at it exactly: the sea's own level, and those the near
 *   water shows ({@link FarLiquidView.know}), so a lake neither steps where
 *   its near and far water meet nor where two node levels do.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { FAR_LIQUID_DEPTH_STEP_M, FAR_LIQUID_HEIGHT_STEPS, FAR_LIQUID_RECT_FIELDS, mipNodeKey, VOXEL_SIZE_M, type ChunkGrid, type FarNodeDraw, type FloatingOrigin, type MipNode } from '@thirdlight/voxel';
import { disposeObjectTree } from './dispose';
import { markOwnMatrices } from './scene-matrices';
import { markStaticDraw } from './static-draws';
import type { N } from './effects-tsl';
import { farKeeps, NO_FLUID_BAND_M, type FluidBand } from './fluid-band';
import { FAR_FLUID_RENDER_ORDER, type FarFluidDraw, type FarFluidPart } from './fluid-far-shader';
import { farClipPositionBeside, type FarCover } from './voxel-far-common';

const TSL: N = TSLTyped;
const { Fn, abs, attribute, cameraPosition, length, max, mix, modelWorldMatrix, positionWorld, renderGroup, select, uniform, varying, vec2, vec3, vec4 } = TSL;

/** The sea's liquid and level (metres): the far rectangles of that liquid within a height step of it are drawn at it. */
export interface FarSeaLevel {
  readonly material: number;
  readonly levelM: number;
}

/** A node's water: a far node's rectangles, or a stand-in node the sea's rectangles are laid out from. */
export interface FarLiquidPart {
  readonly node: MipNode;
  readonly rects: Uint16Array;
}

/** One liquid's far water programs for a view (kept in step with its record and the tier by whoever gives them). */
export interface FarFluidWear {
  /** What it draws with now: a material for each part it is drawn in. */
  readonly parts: ReadonlyArray<{ readonly part: FarFluidPart; readonly material: THREE.Material }>;
  release(): void;
}

/** Gives a view its liquids' far water programs (voxel-liquid-draw.ts `VoxelFluidLooks`). */
export interface FarFluidLooks {
  /** Liquid `id`'s, drawn as `draw` says. */
  far(id: number, draw: FarFluidDraw): FarFluidWear;
  /** The eye the hand-over lies round (world x and z; a node, vec2). */
  readonly eye: N;
  /** Called when a wear's materials are others than they were; returns the unsubscribe. */
  onChanged(listener: () => void): () => void;
}

export interface FarLiquidOptions {
  readonly grid: ChunkGrid;
  readonly origin: FloatingOrigin;
  readonly cover: FarCover;
  readonly looks: FarFluidLooks;
  /** Whether the view draws shadows (far water receives them, as near water does). */
  readonly shadows: boolean;
  /** Told of each mesh made, before it is first drawn (its programs are built ahead). */
  readonly fresh?: (mesh: THREE.Mesh, alive: () => boolean) => void;
}

/** A rectangle's attributes: its ground (x0, z0, x1, z1: metres from the world's cell 0), its corners' depths (bytes: (x0, z0), (x1, z0), (x0, z1), (x1, z1)), and its height, its bed's fall and how far off its height may be (metres). */
const AREA_ATTRIBUTE = 'farLiquidArea';
const DEPTH_ATTRIBUTE = 'farLiquidDepth';
const LIE_ATTRIBUTE = 'farLiquidLie';

/** Metres under the surface the near cover is asked at: half a cell, inside the chunk the liquid lies in. */
const COVER_UNDER_M = VOXEL_SIZE_M / 2;
/** Where the opaque part sorts: after the ground and what stands on it, which hide much of it. */
const DEEP_RENDER_ORDER = 2;
/** A liquid's buffers start with room for this many rectangles, and grow by half. */
const LEAST_ROOM = 64;
/** The levels remembered of one liquid (the oldest forgotten first). */
const LEVELS_KEPT = 64;

/** One liquid's rectangles as the GPU draws them, an instance each (`count` of the arrays' room). */
export interface FarWaterRects {
  readonly area: Float32Array;
  readonly depth: Uint8Array;
  readonly lie: Float32Array;
  count: number;
}

const roomFor = (n: number): FarWaterRects => ({ area: new Float32Array(n * 4), depth: new Uint8Array(n * 4), lie: new Float32Array(n * 3), count: 0 });

/**
 * The rectangles of `parts` by liquid (`room(id, n)`: arrays with room for `n` of liquid `id`'s, emptied): corners in
 * metres from the world's cell 0, each at its liquid's known level where one of `levels(id)` lies within a height step
 * of its own, else at its own height, known to half a step.
 */
export function fillFarWater(grid: ChunkGrid, parts: Iterable<FarLiquidPart>, levels: (id: number) => readonly number[], room: (id: number, n: number) => FarWaterRects = (_id, n) => roomFor(n)): Map<number, FarWaterRects> {
  const counts = new Map<number, number>();
  for (const { rects } of parts) for (let r = 5; r < rects.length; r += FAR_LIQUID_RECT_FIELDS) counts.set(rects[r]!, (counts.get(rects[r]!) ?? 0) + 1);
  const out = new Map<number, FarWaterRects>();
  for (const [id, n] of counts) out.set(id, room(id, n));
  for (const part of parts) {
    eachRect(grid, part, levels, (id, x0, z0, x1, z1, y, off, da, db) => {
      const w = out.get(id)!;
      const i = w.count++;
      w.area[i * 4] = x0; w.area[i * 4 + 1] = z0; w.area[i * 4 + 2] = x1; w.area[i * 4 + 3] = z1;
      const d = i * 4;
      w.depth[d] = da & 0xff; w.depth[d + 1] = da >> 8; w.depth[d + 2] = db & 0xff; w.depth[d + 3] = db >> 8;
      const [a, b, c, e] = [w.depth[d]!, w.depth[d + 1]!, w.depth[d + 2]!, w.depth[d + 3]!];
      const fall = (FAR_LIQUID_DEPTH_STEP_M / 2) * Math.hypot((b - a + e - c) / (x1 - x0), (c - a + e - b) / (z1 - z0));
      w.lie[i * 3] = y; w.lie[i * 3 + 1] = fall; w.lie[i * 3 + 2] = off;
    });
  }
  return out;
}

/** A part's rectangles, each: its liquid, its corners and height (metres from the world's cell 0), how far off that height may be, and its two depth fields. */
function eachRect(grid: ChunkGrid, { node, rects }: FarLiquidPart, levels: (id: number) => readonly number[], visit: (id: number, x0: number, z0: number, x1: number, z1: number, y: number, off: number, da: number, db: number) => void): void {
  const cellM = 2 ** node.level * VOXEL_SIZE_M;
  const x = node.nx * grid.edge;
  const z = node.nz * grid.edge;
  const y0 = node.ny * grid.edge * cellM;
  const step = cellM / FAR_LIQUID_HEIGHT_STEPS;
  for (let r = 0; r < rects.length; r += FAR_LIQUID_RECT_FIELDS) {
    const id = rects[r + 5]!;
    let y = y0 + rects[r + 4]! * step;
    let off = step / 2;
    let nearest = step + 1e-6;
    const stored = y;
    for (const l of levels(id)) {
      const d = Math.abs(l - stored);
      if (d > nearest) continue;
      nearest = d;
      y = l;
      off = 0;
    }
    visit(id, (x + rects[r]!) * cellM, (z + rects[r + 1]!) * cellM, (x + rects[r + 2]!) * cellM, (z + rects[r + 3]!) * cellM, y, off, rects[r + 6]!, rects[r + 7]!);
  }
}

let views = 0;

/** How every far water program of a view reads its rectangles, and which pixels are its own. */
function farWaterDraw(cover: FarCover, band: FluidBand): FarFluidDraw {
  const corner = attribute('position', 'vec3');
  const area = attribute(AREA_ATTRIBUTE, 'vec4');
  const lie = attribute(LIE_ATTRIBUTE, 'vec3');
  const deeps = attribute(DEPTH_ATTRIBUTE, 'vec4').mul(255 * FAR_LIQUID_DEPTH_STEP_M);
  const beside = corner.y.greaterThan(0.5);
  const lo = modelWorldMatrix.mul(vec4(area.x, lie.x, area.y, 1)).xyz;
  const hi = modelWorldMatrix.mul(vec4(area.z, lie.x, area.w, 1)).xyz;
  const from = lo.sub(cameraPosition);
  const to = hi.sub(cameraPosition);
  // The pixel's side, and how far off the surface's height may be.
  const own = varying(vec2(corner.y, lie.z));
  const under = positionWorld.sub(vec3(0, COVER_UNDER_M, 0));
  // The near water seen through a pixel may lie as much farther off as the two heights' difference moves the ray's foot.
  const slack = own.y.mul(length(positionWorld.xz.sub(cameraPosition.xz))).div(max(abs(cameraPosition.y.sub(positionWorld.y)), 0.05));
  return {
    key: String((views += 1)),
    band,
    position: vec3(mix(area.x, area.z, corner.x), lie.x, mix(area.y, area.w, corner.z)),
    surface: { depth: mix(mix(deeps.x, deeps.y, corner.x), mix(deeps.z, deeps.w, corner.x), corner.z), fall: lie.y, onNear: corner.y },
    rect: {
      near: length(max(max(from.xz, to.xz.negate()), 0)),
      far: length(max(abs(from.xz), abs(to.xz))),
      height: from.y.negate(),
      least: TSL.min(TSL.min(deeps.x, deeps.y), TSL.min(deeps.z, deeps.w)),
      most: max(max(deeps.x, deeps.y), max(deeps.z, deeps.w)),
    },
    keep: Fn(() => {
      const near = cover.drawn(under);
      return select(own.x.greaterThan(0.5), near.ground, near.ground.not()).and(near.liquid.not().or(farKeeps(band, positionWorld, slack)));
    })(),
    // A rectangle with nothing to draw (none of the program's part, or none beside the near field) goes past every edge of the view.
    clip: (drawn) => Fn(() => select(drawn.and(beside.not().or(cover.meets(lo.xz, hi.xz))), farClipPositionBeside(beside), vec4(2, 2, 2, 1)))(),
  };
}

/** The quads every rectangle is drawn as: corners across x and z (0 … 1), one for the side over the far field's ground and one for the near field's (y), wound to face up. */
function rectQuads(): { readonly corners: THREE.BufferAttribute; readonly index: THREE.BufferAttribute } {
  const corners = new Float32Array(24);
  for (let side = 0; side < 2; side++) corners.set([0, side, 0, 0, side, 1, 1, side, 1, 1, side, 0], side * 12);
  return { corners: new THREE.BufferAttribute(corners, 3), index: new THREE.BufferAttribute(Uint16Array.of(0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7), 1) };
}

/** One liquid's far water: its rectangles' buffers, its programs and its draws. */
interface Water {
  readonly wear: FarFluidWear;
  rects: FarWaterRects;
  geometry: THREE.InstancedBufferGeometry;
  meshes: THREE.Mesh[];
}

export class FarLiquidView {
  readonly root = new THREE.Group();
  private readonly waters = new Map<number, Water>();
  /** The far nodes that hold water, and the sea's parts past them. */
  private readonly held = new Map<string, FarLiquidPart>();
  private sea: readonly FarLiquidPart[] = [];
  private seaLevel: FarSeaLevel | null = null;
  /** The levels the near water showed of each liquid (metres from the world's cell 0, newest last). */
  private readonly levels = new Map<number, number[]>();
  private readonly draw: FarFluidDraw;
  private readonly offChanged: () => void;
  /** Where the near water ends (metres from the eye), as {@link band} reads it. */
  readonly band: FluidBand;
  /** Changes with what is drawn (what {@link over} answers may have). */
  version = 0;
  private stale = false;
  /** Far nodes with water drawn, quads drawn (the sea's included), the sea's quads past the far nodes, and the GPU bytes of their buffers. */
  nodes = 0;
  quads = 0;
  seaQuads = 0;
  bytes = 0;

  constructor(private readonly o: FarLiquidOptions) {
    this.root.name = 'voxel-far-liquid';
    this.root.matrixAutoUpdate = false;
    markOwnMatrices(this.root);
    this.band = { end: uniform(NO_FLUID_BAND_M).setGroup(renderGroup), eye: o.looks.eye };
    this.draw = farWaterDraw(o.cover, this.band);
    this.offChanged = o.looks.onChanged(() => {
      for (const [id, w] of this.waters) this.dress(id, w);
    });
  }

  /** Where the near water ends from now on (metres from the eye over the ground; null: nowhere, it is drawn to its chunks' edges). */
  setBandEnd(endM: number | null): void {
    this.band.end.value = endM ?? NO_FLUID_BAND_M;
  }

  /** Hides or shows the far water (a GPU measurement's hide; what it holds stays). */
  setHidden(hidden: boolean): void {
    this.root.visible = !hidden;
  }

  /** A far change: the nodes it takes away, and the nodes it puts in (each with its water, or none). */
  apply(added: readonly FarNodeDraw[], removed: readonly MipNode[]): void {
    let changed = false;
    for (const n of removed) changed = this.held.delete(mipNodeKey(n)) || changed;
    for (const a of added) {
      const key = mipNodeKey(a);
      changed = this.held.delete(key) || changed;
      if (a.liquid === undefined || a.liquid.length === 0) continue;
      this.held.set(key, { node: { level: a.level, nx: a.nx, ny: a.ny, nz: a.nz }, rects: a.liquid });
      changed = true;
    }
    if (changed || this.stale) this.rebuild();
  }

  /**
   * The sea past the far nodes (voxel-far-sea.ts): its level, which the far rectangles of its liquid meet, and its
   * parts (null: no sea; the far rectangles are drawn as stored).
   */
  setSea(level: FarSeaLevel | null, parts: readonly FarLiquidPart[]): void {
    this.seaLevel = level;
    this.sea = parts;
    this.rebuild();
  }

  /**
   * Liquid `id` lies at `levelM` (metres from the world's cell 0) where the near field shows it: its far rectangles
   * within a height step of that are drawn at it, from {@link refresh} on.
   */
  know(id: number, levelM: number): void {
    let l = this.levels.get(id);
    if (l === undefined) this.levels.set(id, (l = []));
    if (l.some((v) => Math.abs(v - levelM) < 1e-4)) return;
    l.push(levelM);
    if (l.length > LEVELS_KEPT) l.shift();
    this.stale = true;
  }

  /** Draws what {@link know} was told since the last change. */
  refresh(): void {
    if (this.stale) this.rebuild();
  }

  /** Every far rectangle over a piece of ground (metres from the world's cell 0), each with its liquid, corners, height and how far off that may be. */
  over(x0: number, z0: number, x1: number, z1: number, visit: (id: number, x0: number, z0: number, x1: number, z1: number, y: number, off: number) => void): void {
    const levels = this.levelsOf;
    const look = (part: FarLiquidPart, whole: boolean): void => {
      const span = this.o.grid.edge * 2 ** part.node.level * VOXEL_SIZE_M;
      const ax = part.node.nx * span;
      const az = part.node.nz * span;
      if (whole && (ax >= x1 || az >= z1 || ax + span <= x0 || az + span <= z0)) return;
      eachRect(this.o.grid, part, levels, (id, a, b, c, d, y, off) => {
        if (a < x1 && b < z1 && c > x0 && d > z0) visit(id, a, b, c, d, y, off);
      });
    };
    for (const p of this.held.values()) look(p, true);
    // The sea's stand-in nodes hold rectangles far past their own span.
    for (const p of this.sea) look(p, false);
  }

  /** The levels liquid `id` is known to lie at. */
  private readonly levelsOf = (id: number): readonly number[] => {
    const seen = this.levels.get(id) ?? NO_LEVELS;
    return this.seaLevel?.material === id ? [this.seaLevel.levelM, ...seen] : seen;
  };

  private rebuild(): void {
    this.stale = false;
    this.version++;
    const parts = [...this.held.values(), ...this.sea];
    const known = new Map<number, readonly number[]>();
    const levels = (id: number): readonly number[] => {
      let l = known.get(id);
      if (l === undefined) known.set(id, (l = this.levelsOf(id)));
      return l;
    };
    const made = fillFarWater(this.o.grid, parts, levels, (id, n) => this.room(id, n));
    for (const [id, w] of [...this.waters]) {
      if (!made.has(id)) {
        this.drop(w);
        this.waters.delete(id);
        continue;
      }
      const n = w.rects.count;
      w.geometry.instanceCount = n;
      for (const name of [AREA_ATTRIBUTE, DEPTH_ATTRIBUTE, LIE_ATTRIBUTE]) {
        const a = w.geometry.getAttribute(name) as THREE.InstancedBufferAttribute;
        a.clearUpdateRanges();
        a.addUpdateRange(0, n * a.itemSize);
        a.needsUpdate = true;
      }
    }
    this.count();
  }

  /** Liquid `id`'s buffers, emptied, with room for `n` rectangles (its draws made with them, or again when it grows). */
  private room(id: number, n: number): FarWaterRects {
    let w = this.waters.get(id);
    if (w !== undefined && w.rects.area.length >= n * 4) {
      w.rects.count = 0;
      return w.rects;
    }
    const wear = w?.wear ?? this.o.looks.far(id, this.draw);
    if (w !== undefined) this.unmesh(w);
    const rects = roomFor(Math.max(LEAST_ROOM, Math.ceil(n * 1.5)));
    const geometry = new THREE.InstancedBufferGeometry();
    const quads = rectQuads();
    geometry.setAttribute('position', quads.corners);
    geometry.setIndex(quads.index);
    for (const [name, array, size] of [[AREA_ATTRIBUTE, rects.area, 4], [DEPTH_ATTRIBUTE, rects.depth, 4], [LIE_ATTRIBUTE, rects.lie, 3]] as const) {
      const a = new THREE.InstancedBufferAttribute(array, size, name === DEPTH_ATTRIBUTE);
      a.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute(name, a);
    }
    geometry.instanceCount = 0;
    // Its corners are not its places: nothing is to measure it by them.
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
    w = { wear, rects, geometry, meshes: [] };
    this.waters.set(id, w);
    this.dress(id, w);
    return rects;
  }

  /** Liquid `id`'s draws with what its programs are now: one a part. */
  private dress(id: number, w: Water): void {
    const { parts } = w.wear;
    if (w.meshes.length === parts.length && w.meshes.every((m, i) => m.material === parts[i]!.material)) return;
    for (const m of w.meshes) this.unhook(m);
    w.meshes = parts.map(({ part, material }) => {
      const mesh = new THREE.Mesh(w.geometry, material);
      mesh.name = `voxel-far-liquid ${id} ${part}`;
      mesh.matrixAutoUpdate = false;
      markStaticDraw(mesh, true);
      // Three's frustum ends at the camera's far plane; far draws reach past it (their depth is their own).
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = this.o.shadows;
      mesh.renderOrder = part === 'deep' ? DEEP_RENDER_ORDER : FAR_FLUID_RENDER_ORDER;
      this.root.add(mesh);
      this.place(mesh);
      this.o.fresh?.(mesh, () => mesh.parent === this.root);
      return mesh;
    });
  }

  private count(): void {
    const F = FAR_LIQUID_RECT_FIELDS;
    this.nodes = this.held.size;
    this.seaQuads = this.sea.reduce((n, p) => n + p.rects.length / F, 0);
    let quads = 0;
    let bytes = 0;
    for (const w of this.waters.values()) {
      quads += w.rects.count;
      bytes += w.geometry.index!.array.byteLength;
      for (const a of Object.values(w.geometry.attributes)) bytes += (a as THREE.BufferAttribute).array.byteLength;
    }
    this.quads = quads;
    this.bytes = bytes;
  }

  private unhook(m: THREE.Mesh): void {
    m.removeFromParent();
    disposeObjectTree(m);
  }

  private unmesh(w: Water): void {
    for (const m of w.meshes) this.unhook(m);
    w.meshes = [];
    w.geometry.dispose();
  }

  private drop(w: Water): void {
    this.unmesh(w);
    w.wear.release();
  }

  private place(o3: THREE.Object3D): void {
    const o = this.o.origin.origin;
    o3.position.set(-o.x * VOXEL_SIZE_M, -o.y * VOXEL_SIZE_M, -o.z * VOXEL_SIZE_M);
    o3.updateMatrix();
    o3.updateMatrixWorld(true);
  }

  /** After a floating-origin re-base: every draw's position again. */
  rebase(): void {
    for (const w of this.waters.values()) for (const m of w.meshes) this.place(m);
  }

  dispose(): void {
    this.offChanged();
    for (const w of this.waters.values()) this.drop(w);
    this.waters.clear();
    this.held.clear();
    this.levels.clear();
    this.sea = [];
    this.root.clear();
    this.seaLevel = null;
    this.version++;
    this.nodes = this.quads = this.seaQuads = this.bytes = 0;
  }
}

const NO_LEVELS: readonly number[] = [];
