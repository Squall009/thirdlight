/**
 * Ground cover, placed and thinned on the GPU (the arithmetic is
 * `cover-placement.ts`'s and `cover-points.ts`'s; this is its draws and
 * their vertex stages), from point sets baked per chunk.
 *
 * The placement is applied where three applies an instanced mesh's
 * matrices: before the material's own `positionNode`, so a foliage
 * material's wind moves a placed copy as it moves any other. A draw holds
 * more than one instance, so three keys its program by the mesh: each draw
 * compiles its own (a few per rule).
 *
 * A point source's rule (a voxel world's ground, a model's upward faces,
 * architecture's floors) draws its chunks' point sets (`cover-points-gpu.ts`):
 * each point is placed where it was baked (every floor of the layer, so cover
 * grows indoors too), turned and sized from its own bytes, and kept while
 * its threshold is under the share at its distance. Sets are baked off the
 * main thread when the view reaches a chunk and when its ground changes. On
 * WebGPU the points are rows of the scene's culled-instance table
 * (`cover-rows.ts`): its compute pass picks each point's level, thinning and
 * frustum, with the depth pyramid on that path, and the rings below are not
 * drawn (nor made, when the path knows the scene: `CoverGpuDeps.scene`).
 * Elsewhere (WebGL 2) each ring draws the blocks of the sets that the ring
 * meets and the view sees, in the vertex stage.
 *
 * Cover draws receive shadows and cast none unless the rule says
 * `castShadow` (contact darkening comes from SSAO).
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { NodeMaterial, type NodeBuilder } from 'three/webgpu';
import { COVER_POINT_STEPS, coverReachOf, HANG_AXIS_ANGLE, HANG_MIN_ACROSS, INTERACTOR_DEFAULTS, scatterRuleSeed, type CoverPointSet, type RuleRange, type ScatterRule, type ModelLodSettings } from '@thirdlight/project-model';

import { COVER_FADE_START, COVER_LANES, COVER_MIN_NORMAL_Y, coverMaskSide, listCoverPatches, planCover, type CoverPatch, type CoverPlan, type CoverRing, type CoverTileRef } from './cover-placement';
import { COVER_POINT_BLOCK, COVER_POINT_ROW, CoverPointAtlas, listCoverPointBlocks } from './cover-points-gpu';
import { CoverFrameSlice } from './cover-row-writer';
import { CoverRows } from './cover-rows';
import { choosesWhatIsDrawn } from './draw-hooks';
import type { N } from './effects-tsl';
import { instanceSetPlan, type InstanceSetPlan } from './instancing';
import { needsPreviousPlace } from './motion-vectors';
import { ROOT_COLOUR_KEY, setCopyBend, setCopyRoot, setCopySurface } from './node-materials';
import { TAN_HALF_REFERENCE } from './instance-lod';
import { LodTuning } from './lod-switch';
import type { WarmDraw } from './program-warmer';
import { EYE, SphereSide, type CullView } from './view-cull';
import { EyeNodes } from './view-eyes';
import type { ModelInstance } from './visual';

/** TSL untyped: three's typings lag the node API used here. */
const TSL: N = TSLTyped;
const { Fn, If, abs, acos, atan, clamp, cos, cross, dot, float, floor, instanceIndex, int, ivec2, length, max, min, normalLocal, normalize, positionLocal, positionPrevious, select, sin, smoothstep, sqrt, tangentLocal, texture, textureLoad, uint, uniform, vec2, vec3, vec4 } = TSL;

/**
 * A texture as a node the draws read through: a node made once and handed in
 * reads whatever texture it holds now, so a grown texture is swapped in
 * (`node.value = grown`) without building the draws' programs again.
 */
export type TextureInput = THREE.Texture | N;
export const textureNodeOf = (t: TextureInput): N => ((t as THREE.Texture).isTexture === true ? texture(t) : (t as N));

/** `mesh.userData[COVER_DRAW_KEY]`: the draw's placement (its vertex stage reads it). */
export const COVER_DRAW_KEY = '__tlCoverDraw';

/** Patches a row of a ring's patch texture holds. */
export const PATCH_ROW = 1024;
/** Where a candidate not kept goes: far below any ground and past any far plane. */
export const DROPPED_Y = -1e6;

export interface CoverPlacement {
  /** Apply the placement to `positionLocal` and `normalLocal` (inside a node build). */
  place(): void;
}

let installed = false;

/** Teach every node material to place cover draws' copies (idempotent; before three's own position setup). */
export function installCoverPlacement(): void {
  if (installed) return;
  installed = true;
  const proto = NodeMaterial.prototype as unknown as { setupPosition(builder: NodeBuilder): unknown };
  const base = proto.setupPosition;
  proto.setupPosition = function setupPositionWithCover(this: unknown, builder: NodeBuilder): unknown {
    const draw = (builder as unknown as { object?: THREE.Object3D | null }).object?.userData[COVER_DRAW_KEY] as CoverPlacement | undefined;
    if (draw !== undefined) draw.place();
    return base.call(this, builder);
  };
}

/** `coverShare` in the vertex stage. */
export function shareNode(t: CoverPlan['thinning'], d: N): N {
  const screen = select(d.lessThanEqual(t.full), float(1), float(t.full * t.full).div(max(d.mul(d), 1e-6)));
  const from = t.reach * COVER_FADE_START;
  const fade = float(1).sub(smoothstep(from, t.reach, d));
  return select(d.greaterThanEqual(t.reach), float(0), max(float(t.min), screen.mul(fade)));
}

/** Hamilton product of two quaternions (x, y, z, w). */
const qmulNode = (a: N, b: N): N => vec4(b.xyz.mul(a.w).add(a.xyz.mul(b.w)).add(cross(a.xyz, b.xyz)), a.w.mul(b.w).sub(dot(a.xyz, b.xyz)));
/** `v` turned by unit quaternion `q`. */
export const rotateNode = (q: N, v: N): N => {
  const t = cross(q.xyz, v).mul(2);
  return v.add(t.mul(q.w)).add(cross(q.xyz, t));
};

/** What one draw of a block layer's point sets reads. */
export interface CoverPointDrawInputs {
  readonly ring: CoverRing;
  readonly plan: CoverPlan;
  readonly rule: ScatterRule;
  /** The ring's listed blocks (block, points in it, chunk x and z) and the rule's point texture. */
  readonly blocks: TextureInput;
  readonly points: TextureInput;
  /** A chunk's width and depth (m). */
  readonly chunk: readonly [number, number];
  readonly eyes: EyeNodes;
  readonly local: THREE.Matrix4;
}

/** The placement of one draw's copies from baked points (`cover-points.ts`): thinning, turn and size. */
export function coverPointsPlacement(d: CoverPointDrawInputs): CoverPlacement {
  const local = uniform(d.local);
  return {
    place: Fn((builder: NodeBuilder) => {
      const { ring, rule } = d;
      const B = uint(COVER_POINT_BLOCK);
      const idx = uint(instanceIndex);
      const b = idx.div(B);
      const k = idx.sub(b.mul(B));
      const entry = textureNodeOf(d.blocks).load(ivec2(int(b.mod(uint(PATCH_ROW))), int(b.div(uint(PATCH_ROW))))).toVar();
      const at = uint(entry.x).mul(B).add(k);
      const p = textureNodeOf(d.points).load(ivec2(int(at.mod(uint(COVER_POINT_ROW))), int(at.div(uint(COVER_POINT_ROW))))).toVar();
      const q = COVER_POINT_STEPS - 1;
      const xz = uint(p.x);
      const x = entry.z.add(float(xz.bitAnd(uint(COVER_POINT_STEPS - 1))).div(q)).mul(d.chunk[0]).toVar();
      const z = entry.w.add(float(xz.shiftRight(uint(12))).div(q)).mul(d.chunk[1]).toVar();
      const bytes = uint(p.z);
      const share = (v: N): N => float(v).add(0.5).div(256);
      const threshold = share(bytes.bitAnd(uint(255)));
      const turn01 = share(bytes.shiftRight(uint(8)).bitAnd(uint(255)));
      const size01 = share(bytes.shiftRight(uint(16)));
      // The normal (octahedral bytes).
      const nb = uint(p.w);
      const ou = float(nb.bitAnd(uint(255))).div(255).mul(2).sub(1).toVar();
      const ov = float(nb.shiftRight(uint(8))).div(255).mul(2).sub(1).toVar();
      const oy = float(1).sub(abs(ou)).sub(abs(ov)).toVar();
      const sgn = (v: N): N => select(v.lessThan(0), float(-1), float(1));
      const fu = select(oy.lessThan(0), float(1).sub(abs(ov)).mul(sgn(ou)), ou);
      const fv = select(oy.lessThan(0), float(1).sub(abs(ou)).mul(sgn(ov)), ov);
      const normal = normalize(vec3(fu, oy, fv)).toVar();
      const flat = vec2(x, z).toVar();
      const dist = length(flat.sub(d.eyes.nearest(flat))).toVar();
      const inRing = dist.greaterThanEqual(ring.inner).and(dist.lessThan(ring.outer));
      const kept = float(k).lessThan(entry.y).and(inRing).and(threshold.lessThan(shareNode(d.plan.thinning, dist)));
      const sc = rule.scale ?? [1, 1];
      const size = float(sc[0]).add(size01.mul(sc[1] - sc[0]));
      const quat = copyTurnNode(normal, hangHalfNode(normal, turn01, rule), rule.align ?? 0).toVar();
      const ground = vec3(x, p.y.sub(rule.sink ?? 0), z).toVar();
      const point = (v: N): N => rotateNode(quat, local.mul(vec4(v, 1)).xyz.mul(size)).add(ground);
      setCopyRoot(builder, ground, point);
      setCopyBend(builder, float(rule.bendAway ?? INTERACTOR_DEFAULTS.ruleBend));
      positionLocal.assign(select(kept, point(positionLocal), vec3(x, DROPPED_Y, z)));
      if (needsPreviousPlace(builder)) positionPrevious.assign(positionLocal);
      normalLocal.assign(rotateNode(quat, normalize(local.mul(vec4(normalLocal, 0)).xyz)));
      // A normal map's own frame turns with the copy.
      if ((builder as unknown as { hasGeometryAttribute?: (name: string) => boolean }).hasGeometryAttribute?.('tangent') === true) tangentLocal.assign(rotateNode(quat, local.mul(vec4(tangentLocal, 0)).xyz));
    }, 'void') as unknown as () => void,
  };
}

/** `coverTurnDeg` in the vertex stage, halved (radians): a point's turn about up from its share and its ground's normal. */
export function hangHalfNode(normal: N, share: N, rule: Pick<ScatterRule, 'yaw' | 'hang'>): N {
  if (rule.hang === undefined) return share.mul(((rule.yaw ?? 360) * Math.PI) / 360);
  const down = atan(normal.x, normal.z).sub(HANG_AXIS_ANGLE[rule.hang]).add(share.sub(0.5).mul(((rule.yaw ?? 0) * Math.PI) / 180));
  return select(length(normal.xz).lessThan(HANG_MIN_ACROSS), share.mul(Math.PI), down.mul(0.5));
}

/** `copyRotation` in the vertex stage: a turn of `half` (half the angle) about up, then a lean toward `normal` by `align`. */
export function copyTurnNode(normal: N, half: N, align: number): N {
  const turn = vec4(0, sin(half), 0, cos(half));
  if (align <= 0) return turn;
  const across = length(normal.xz);
  const a = acos(clamp(normal.y, -1, 1)).mul(align / 2);
  const sa = sin(a).div(max(across, 1e-9));
  return select(across.lessThan(1e-9), turn, qmulNode(vec4(normal.z.mul(sa), 0, normal.x.negate().mul(sa), cos(a)), turn));
}

/** A ring's list: an entry (4 floats) a texel, {@link PATCH_ROW} a row. */
function listTexture(data: Float32Array, rows: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, PATCH_ROW, rows, THREE.RGBAFormat, THREE.FloatType);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** A list a ring's draws on one page (a terrain's) or of one rule's points (a block layer's) share. */
interface PagePatches {
  /** The list (an entry a texel) and the node the draws read it through (a longer list is swapped in). */
  texture: THREE.DataTexture;
  data: Float32Array;
  readonly list: N;
  /** A terrain's: the page texture the draws were built against (a grown page holds new ones: the draws are made again). */
  bound: THREE.Texture | null;
  meshes: THREE.Mesh[];
  undress: (() => void) | null;
  readonly root: THREE.Group;
  /** Candidates an entry holds; entries listed now. */
  readonly perPatch: number;
  count: number;
  /** Shown for a precompile (its programs built ahead of its first draw), and dropped. */
  held: boolean;
  dropped: boolean;
}

interface RuleDraws {
  readonly rule: ScatterRule;
  readonly plan: CoverPlan;
  readonly model: InstanceSetPlan;
  /** Per ring: per page its patches and draws (a block layer's: page 0). */
  readonly rings: Map<number, PagePatches>[];
  /** The model parts each ring draws. */
  readonly parts: InstanceSetPlan['parts'][];
  /** A point source's rule as rows of the scene's culled-instance table (WebGPU; its rings are not drawn then). */
  rows: CoverRows | null;
  /** From where, in which frame, and after how many changes the chunks a rule drawn from rows reaches were last gone through (null: not yet). */
  asked: { readonly eyes: [number, number][]; frame: number; changes: number } | null;
  atlas: CoverPointAtlas | null;
  points: N | null;
}

interface SourceBase {
  readonly id: string;
  rules: readonly ScatterRule[];
  rulesKey: string;
  hidden: boolean;
  /** The plans, once the rules' models loaded (null: not yet). */
  draws: RuleDraws[] | null;
  /** The eyes (x, z in the source's frame). */
  readonly eyes: EyeNodes;
  /** The tile size, LOD bias and place the plans and draws were made for. */
  plannedW: number;
  plannedBias: number;
  plannedCap: number | null;
}

/** A block layer: its cover drawn from point sets baked per chunk. */
interface PointSource extends SourceBase {
  readonly kind: 'points';
  origin: [number, number, number];
  /** Its turn about up (radians): a structure grid's points are in its frame, turned where it stands. */
  yaw: number;
  /** A chunk's width and depth (m), and the chunks there are ("cx,cz"). */
  chunk: [number, number];
  chunks: ReadonlySet<string>;
  chunkKeys: Map<number, string> | null;
  /** Bumped when a chunk may want its sets asked for: chunks came or went, or a set is made again. */
  changes: number;
  /** Each rule's point sets, by rule id, and the node its draws read their texture through (a grown one is swapped in). */
  readonly atlases: Map<string, CoverPointAtlas>;
  readonly pointNodes: Map<string, N>;
}

function buildChunkKeys(chunks: ReadonlySet<string>): Map<number, string> | null {
  if (Object.getPrototypeOf(chunks) !== Set.prototype) return null;
  const out = new Map<number, string>();
  for (const key of chunks) {
    const comma = key.indexOf(',');
    if (comma <= 0) return null;
    const cx = Number(key.slice(0, comma));
    const cz = Number(key.slice(comma + 1));
    if (!Number.isInteger(cx) || !Number.isInteger(cz) || cx < -32768 || cx > 32767 || cz < -32768 || cz > 32767 || `${cx},${cz}` !== key) return null;
    out.set((cz + 0x8000) * 0x10000 + (cx + 0x8000), key);
  }
  return out;
}

type Source = PointSource;

export interface CoverGpuDeps {
  /** A model's template to copy (`lod`: a rule's own switch points, a template of their own). */
  template(assetId: string, piece: string | undefined, onReady: () => void, lod?: ModelLodSettings): ModelInstance | null;
  dress?(root: THREE.Object3D, assetId: string): (() => void) | null;
  place(root: THREE.Object3D, shown: boolean): void;
  tuning?: LodTuning;
  changed?(): void;
  /** Ask for rule `rule`'s points over chunk (cx, cz) of block layer `id`; `reply` gets them (null: none). */
  points?(id: string, rule: ScatterRule, cx: number, cz: number, reply: (set: CoverPointSet | null) => void): void;
  /** Build a ring's or a rule's rows' draws' programs ahead of their first draw (absent: built when first drawn). */
  warm?(d: WarmDraw): void;
  /**
   * The scene the draws are drawn in (absent: found by a ring's first draw). Its culled-instance table (WebGPU)
   * takes a rule before anything is drawn, so no ring is made, drawn or built for it there.
   */
  scene?(): THREE.Object3D | null;
}

export interface CoverGpuDiagnostics {
  /** Sources and rules drawn on the GPU, its draws drawing this frame, patches (a block layer's: blocks of points) listed and candidates drawn. */
  sources: number;
  rules: number;
  draws: number;
  patches: number;
  candidates: number;
  /** Main-thread ms of the last frame's lists. */
  listMs: number;
  /** Block layers' chunk point sets held, their points, and sets asked for and not arrived. */
  pointSets: number;
  points: number;
  pointsPending: number;
  /** Point sources' rules drawn as rows of the culled-instance table, and the points their places hold. */
  rowRules: number;
  rowPlaces: number;
  /** Times the table took a rule's rows (each rule's first set, then each growth of its atlas). */
  rowTakes: number;
  /** Blocks of points that wait for a frame with time to write them out as rows. */
  rowsWaiting: number;
}

/** A source's draws' root placed where the source stands: at `origin`, turned by `yaw` about up (radians). */
export function placeSourceRoot(root: THREE.Object3D, origin: readonly number[], yaw: number): void {
  root.matrix.makeRotationY(yaw).setPosition(origin[0] ?? 0, origin[1] ?? 0, origin[2] ?? 0);
  root.updateMatrixWorld(true);
}

/** The world box [x0, z0, x1, z1] of a source's chunk square (its corner at (x, z) of its frame, `w` by `d`) where the source stands. */
export function sourceChunkBox(origin: readonly number[], yaw: number, x: number, z: number, w: number, d: number): [number, number, number, number] {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let k = 0; k < 4; k++) {
    const lx = x + (k & 1 ? w : 0);
    const lz = z + (k & 2 ? d : 0);
    const wx = (origin[0] ?? 0) + c * lx + s * lz;
    const wz = (origin[2] ?? 0) - s * lx + c * lz;
    box[0] = Math.min(box[0], wx);
    box[1] = Math.min(box[1], wz);
    box[2] = Math.max(box[2], wx);
    box[3] = Math.max(box[3], wz);
  }
  return box;
}

/**
 * How far ahead of its reach (m) a rule drawn from rows has its chunks' sets asked for: until an eye went that far they
 * need not be gone through again. And the frames after which they are all the same: a set nobody asks for is forgotten
 * after some hundreds.
 */
const ASKS_AHEAD_M = 1;
const ASKS_EVERY_FRAMES = 30;

/** The chunks (`w` by `d` metres) that the squares of `reach` round the eyes meet, each once. */
export function chunksNear(eyes: readonly (readonly [number, number])[], reach: number, w: number, d: number): [number, number][] {
  const out: [number, number][] = [];
  /** Whether the square round eye `i` meets the chunk. */
  const meets = (i: number, cx: number, cz: number): boolean => {
    const [x, z] = eyes[i]!;
    return cx >= Math.floor((x - reach) / w) && cx <= Math.floor((x + reach) / w) && cz >= Math.floor((z - reach) / d) && cz <= Math.floor((z + reach) / d);
  };
  for (let i = 0; i < eyes.length; i += 1) {
    const [x, z] = eyes[i]!;
    for (let cz = Math.floor((z - reach) / d); cz <= Math.floor((z + reach) / d); cz += 1) {
      for (let cx = Math.floor((x - reach) / w); cx <= Math.floor((x + reach) / w); cx += 1) {
        // One an earlier eye's square holds too has been listed with it.
        let listed = false;
        for (let k = 0; k < i && !listed; k += 1) listed = meets(k, cx, cz);
        if (!listed) out.push([cx, cz]);
      }
    }
  }
  return out;
}

/** Ground cover drawn on the GPU from baked point sets. */
export class CoverGpu {
  private readonly sources = new Map<string, Source>();
  /** Every source hidden (a GPU measurement's `cover` ring). */
  private allHidden = false;
  private listMs = 0;
  private disposed = false;
  private readonly lists = new Map<number, CoverPatch[]>();
  private frame = 0;
  /** A ring's entries this frame, before they are compared with what its list holds. */
  private next = new Float32Array(0);
  /** The LOD tuning point-set rows pick their levels with. */
  private readonly tuning: LodTuning;
  /** The row draws' programs built so far, by what three keys them by (rules of one material and layout share one). */
  private readonly rowPrograms = new Set<string>();
  /** What a frame gives to writing the rules' points out as rows. */
  private readonly rowSlice = new CoverFrameSlice();
  /** The farthest a source's cover may reach (its world's cover reach; null: its rules' own distance). */
  private reachOf: (id: string) => number | null = () => null;
  private readonly eyeScratch: [number, number][] = [];

  constructor(private readonly deps: CoverGpuDeps) {
    installCoverPlacement();
    this.tuning = deps.tuning ?? new LodTuning();
  }

  /**
   * Block layer `id`'s cover rules drawn here (an empty list: none), at
   * `origin` turned by `yaw` about up (radians), its chunks `chunk` metres a
   * side, those that exist named "cx,cz". A move makes every set again (the
   * rules read world places).
   */
  setPoints(id: string, rules: readonly ScatterRule[], origin: readonly number[], chunk: readonly [number, number], chunks: ReadonlySet<string>, yaw = 0): void {
    const src = this.setSource(id, 'points', rules);
    if (src === null || src.kind !== 'points') return;
    const o: [number, number, number] = [origin[0] ?? 0, origin[1] ?? 0, origin[2] ?? 0];
    const moved = !src.origin.every((v, i) => v === o[i]) || src.yaw !== yaw || src.chunk[0] !== chunk[0] || src.chunk[1] !== chunk[1];
    src.origin = o;
    src.yaw = yaw;
    src.chunk = [chunk[0], chunk[1]];
    src.chunks = chunks;
    src.chunkKeys = buildChunkKeys(chunks);
    src.changes += 1;
    if (!moved) return;
    // The draws place their points from the source's origin: they stand where it stands now (the sets are made again for it).
    for (const rd of src.draws ?? []) {
      rd.rows?.setOrigin(o, yaw);
      for (const ring of rd.rings) {
        for (const pp of ring.values()) {
          placeSourceRoot(pp.root, o, yaw);
        }
      }
    }
    this.invalidatePoints(id, null);
  }

  private setSource(id: string, kind: Source['kind'], rules: readonly ScatterRule[]): Source | null {
    const key = JSON.stringify(rules);
    let src = this.sources.get(id);
    if (src !== undefined && src.kind === kind && src.rulesKey === key) return src;
    if (src !== undefined) this.remove(id);
    if (rules.length === 0) return null;
    const base = { id, rules, rulesKey: key, hidden: false, draws: null, eyes: new EyeNodes(true), plannedW: Number.NaN, plannedBias: Number.NaN, plannedCap: Number.NaN };
    src = { ...base, kind, origin: [0, 0, 0], yaw: 0, chunk: [1, 1], chunks: new Set(), chunkKeys: new Map(), changes: 0, atlases: new Map(), pointNodes: new Map() };
    this.sources.set(id, src);
    this.deps.changed?.();
    return src;
  }

  /** The farthest each source's cover reaches from now on (`of(id)`; null: its rules' own); a change plans it again. */
  setReach(of: (id: string) => number | null): void {
    this.reachOf = of;
  }

  setHidden(id: string, hidden: boolean): void {
    const src = this.sources.get(id);
    if (src === undefined || src.hidden === hidden) return;
    src.hidden = hidden;
    this.placeAll(src);
  }

  /** Every source drawn as its own flag says (false) or none at all (true: a GPU measurement's `cover` ring hidden). */
  hideAll(hidden: boolean): void {
    if (this.allHidden === hidden) return;
    this.allHidden = hidden;
    for (const src of this.sources.values()) this.placeAll(src);
    this.deps.changed?.();
  }

  /** Whether a source draws nothing now: hidden itself, or every source is. */
  private off(src: Source): boolean {
    return src.hidden || this.allHidden;
  }

  private placeAll(src: Source): void {
    for (const r of src.draws ?? []) for (const ring of r.rings) for (const pp of ring.values()) this.deps.place(pp.root, !this.off(src) && pp.count > 0 && pp.meshes.length > 0);
  }

  remove(id: string): void {
    const src = this.sources.get(id);
    if (src === undefined) return;
    this.clear(src);
    for (const a of src.atlases.values()) a.dispose();
    this.sources.delete(id);
  }

  /** Block layer `id`'s point sets over a box (world XZ; null: all) are made again; each keeps drawing until its new one arrives. */
  invalidatePoints(id: string, rect: readonly [number, number, number, number] | null): void {
    const src = this.sources.get(id);
    if (src?.kind !== 'points') return;
    src.changes += 1;
    const [w, d] = src.chunk;
    for (const atlas of src.atlases.values()) {
      for (const e of atlas.entries.values()) {
        // The chunk's box where it stands (a turned source's chunk: the box round its turned square).
        const b = sourceChunkBox(src.origin, src.yaw, e.cx * w, e.cz * d, w, d);
        if (rect !== null && (rect[0] >= b[2] || rect[2] <= b[0] || rect[1] >= b[3] || rect[3] <= b[1])) continue;
        atlas.invalidate(e);
      }
    }
    this.deps.changed?.();
  }

  /**
   * Point source `id`'s sets over chunk (cx, cz) are let go now, in every rule (the chunk is gone: nothing asks for
   * them again and its points are not drawn until they are forgotten).
   */
  dropPoints(id: string, cx: number, cz: number): void {
    const src = this.sources.get(id);
    if (src?.kind !== 'points') return;
    src.changes += 1;
    let any = false;
    for (const atlas of src.atlases.values()) any = atlas.drop(cx, cz) || any;
    if (any) this.deps.changed?.();
  }

  ids(): string[] {
    return [...this.sources.keys()];
  }

  /** List each ring's patches round the view's eye (once a frame). */
  update(view: CullView): void {
    if (this.disposed || this.sources.size === 0) return;
    const t0 = performance.now();
    this.frame += 1;
    this.rowSlice.frame();
    for (const src of this.sources.values()) this.updatePoints(src, view);
    this.listMs = performance.now() - t0;
  }

  private updatePoints(src: PointSource, view: CullView): void {
    const [W, D] = src.chunk;
    const cap = this.reachOf(src.id);
    const bias = this.deps.tuning?.bias ?? 1;
    if (src.draws !== null && (src.plannedW !== W || src.plannedBias !== bias || src.plannedCap !== cap)) this.clear(src);
    if (src.draws === null && !this.plan(src, W, cap)) return;
    src.plannedW = W;
    src.plannedBias = bias;
    src.plannedCap = cap;
    const o = src.origin;
    // The eye in the source's frame (turned back by its yaw): its chunks and reach are measured there.
    const c = Math.cos(src.yaw);
    const sn = Math.sin(src.yaw);
    const eyeCount = view.eyeCount;
    const eyes = this.eyeScratch;
    eyes.length = eyeCount;
    for (let i = 0; i < eyeCount; i += 1) {
      const dx0 = view.eyes[i * EYE]! - o[0];
      const dz0 = view.eyes[i * EYE + 2]! - o[2];
      const ex = c * dx0 - sn * dz0;
      const ez = sn * dx0 + c * dz0;
      let slot = eyes[i];
      if (slot === undefined) eyes[i] = slot = [ex, ez];
      else {
        slot[0] = ex;
        slot[1] = ez;
      }
      src.eyes.put(i, ex, 0, ez);
    }
    src.eyes.count(eyeCount);
    const chunkKeys = src.chunkKeys;
    const draws = src.draws!;
    for (let di = 0, dLen = draws.length; di < dLen; di += 1) {
      const rd = draws[di]!;
      let atlas = rd.atlas;
      let points = rd.points;
      if (atlas === null || points === null) {
        atlas = src.atlases.get(rd.rule.id) ?? null;
        if (atlas === null) {
          atlas = new CoverPointAtlas();
          points = texture(atlas.texture);
          src.atlases.set(rd.rule.id, atlas);
          src.pointNodes.set(rd.rule.id, points);
        } else {
          points = src.pointNodes.get(rd.rule.id)!;
        }
        rd.atlas = atlas;
        rd.points = points;
      }
      // The atlas grows and is packed down as its sets come and go: the draws read its texture of now.
      if (points.value !== atlas.texture) points.value = atlas.texture;
      const reach = rd.plan.thinning.reach;
      const sc = rd.rule.scale;
      const rise = rd.model.radius * 2 * (sc !== undefined ? (sc[0] > sc[1] ? sc[0] : sc[1]) : 1);
      // On WebGPU the scene's culled-instance table draws the rule: its compute pass picks the points (level,
      // thinning, frustum); only the sets in reach are asked for here, and the rings are not drawn.
      rd.rows ??= this.rowsFor(src, rd, atlas);
      const scene = this.deps.scene?.() ?? null;
      if (scene !== null) rd.rows.offer(scene);
      const rows = rd.rows.update(view, this.off(src));
      if (rows) for (const byPage of rd.rings) for (const [page, pp] of byPage) {
        this.dropPage(pp);
        byPage.delete(page);
      }
      if (this.frame % 60 === 0) {
        atlas.forget(this.frame);
        points.value = atlas.texture;
      }
      if (rows && !this.goesThrough(rd, src, eyes, eyeCount)) continue;
      // The chunks the rule's reach meets: their sets asked for (again where their ground changed).
      const asks = rows ? reach + ASKS_AHEAD_M : reach;
      const asksSq = asks * asks;
      const near: { e: ReturnType<CoverPointAtlas['entry']>; dmin: number; dmax: number }[] | null = rows ? null : [];
      if (eyeCount === 1) {
        const ex0 = eyes[0]![0];
        const ez0 = eyes[0]![1];
        const czMin = Math.floor((ez0 - asks) / D);
        const czMax = Math.floor((ez0 + asks) / D);
        const cxMin = Math.floor((ex0 - asks) / W);
        const cxMax = Math.floor((ex0 + asks) / W);
        for (let cz = czMin; cz <= czMax; cz += 1) {
          const z0 = cz * D;
          const z1 = z0 + D;
          const dz = ez0 < z0 ? z0 - ez0 : ez0 > z1 ? ez0 - z1 : 0;
          const dzSq = dz * dz;
          const czOff = (cz + 0x8000) * 0x10000;
          const czOk = chunkKeys !== null && cz >= -32768 && cz <= 32767;
          for (let cx = cxMin; cx <= cxMax; cx += 1) {
            const x0 = cx * W;
            const x1 = x0 + W;
            const dx = ex0 < x0 ? x0 - ex0 : ex0 > x1 ? ex0 - x1 : 0;
            const dminSq = dx * dx + dzSq;
            if (dminSq >= asksSq) continue;
            let key: string;
            if (czOk && cx >= -32768 && cx <= 32767) {
              const found = chunkKeys.get(czOff + (cx + 0x8000));
              if (found === undefined) continue;
              key = found;
            } else {
              key = `${cx},${cz}`;
              if (!src.chunks.has(key)) continue;
            }
            const e = atlas.entry(cx, cz, this.frame, key);
            if (e.stale && !e.asked) this.askPoints(src, rd.rule, atlas, e);
            if (near === null || e.set === null || e.set.count === 0) continue;
            const fx = Math.max(Math.abs(x0 - ex0), Math.abs(x1 - ex0));
            const fz = Math.max(Math.abs(z0 - ez0), Math.abs(z1 - ez0));
            const dmax = Math.sqrt(fx * fx + fz * fz);
            const half = (e.set.high - e.set.low + rise) / 2;
            const lx = (cx + 0.5) * W;
            const lz = (cz + 0.5) * D;
            if (view.side(o[0] + c * lx + sn * lz, o[1] + (e.set.low + e.set.high + rise) / 2, o[2] - sn * lx + c * lz, Math.sqrt((W * W + D * D) / 4 + half * half)) === SphereSide.Outside) continue;
            near.push({ e, dmin: Math.sqrt(dminSq), dmax });
          }
        }
      } else {
        for (let i = 0; i < eyeCount; i += 1) {
          const ex0 = eyes[i]![0];
          const ez0 = eyes[i]![1];
          const czMin = Math.floor((ez0 - asks) / D);
          const czMax = Math.floor((ez0 + asks) / D);
          const cxMin = Math.floor((ex0 - asks) / W);
          const cxMax = Math.floor((ex0 + asks) / W);
          for (let cz = czMin; cz <= czMax; cz += 1) {
            const z0 = cz * D;
            const z1 = z0 + D;
            const czOff = (cz + 0x8000) * 0x10000;
            const czOk = chunkKeys !== null && cz >= -32768 && cz <= 32767;
            for (let cx = cxMin; cx <= cxMax; cx += 1) {
              let listed = false;
              for (let k = 0; k < i; k += 1) {
                const exk = eyes[k]![0];
                const ezk = eyes[k]![1];
                if (
                  cx >= Math.floor((exk - asks) / W) &&
                  cx <= Math.floor((exk + asks) / W) &&
                  cz >= Math.floor((ezk - asks) / D) &&
                  cz <= Math.floor((ezk + asks) / D)
                ) {
                  listed = true;
                  break;
                }
              }
              if (listed) continue;
              const x0 = cx * W;
              const x1 = x0 + W;
              let dminSq = Infinity;
              for (let k = 0; k < eyeCount; k += 1) {
                const ex = eyes[k]![0];
                const ez = eyes[k]![1];
                const dx = ex < x0 ? x0 - ex : ex > x1 ? ex - x1 : 0;
                const dz = ez < z0 ? z0 - ez : ez > z1 ? ez - z1 : 0;
                const dSq = dx * dx + dz * dz;
                if (dSq < dminSq) dminSq = dSq;
              }
              if (dminSq >= asksSq) continue;
              let key: string;
              if (czOk && cx >= -32768 && cx <= 32767) {
                const found = chunkKeys.get(czOff + (cx + 0x8000));
                if (found === undefined) continue;
                key = found;
              } else {
                key = `${cx},${cz}`;
                if (!src.chunks.has(key)) continue;
              }
              const e = atlas.entry(cx, cz, this.frame, key);
              if (e.stale && !e.asked) this.askPoints(src, rd.rule, atlas, e);
              if (near === null || e.set === null || e.set.count === 0) continue;
              let dmax = Infinity;
              for (let k = 0; k < eyeCount; k += 1) {
                const ex = eyes[k]![0];
                const ez = eyes[k]![1];
                const fx = Math.max(Math.abs(x0 - ex), Math.abs(x1 - ex));
                const fz = Math.max(Math.abs(z0 - ez), Math.abs(z1 - ez));
                const f = Math.sqrt(fx * fx + fz * fz);
                if (f < dmax) dmax = f;
              }
              // Culled by its box (the points' heights and the copies' rise over them), its centre where the source stands.
              const half = (e.set.high - e.set.low + rise) / 2;
              const lx = (cx + 0.5) * W;
              const lz = (cz + 0.5) * D;
              if (view.side(o[0] + c * lx + sn * lz, o[1] + (e.set.low + e.set.high + rise) / 2, o[2] - sn * lx + c * lz, Math.sqrt((W * W + D * D) / 4 + half * half)) === SphereSide.Outside) continue;
              near.push({ e, dmin: Math.sqrt(dminSq), dmax });
            }
          }
        }
      }
      if (near === null) continue;
      rd.plan.rings.forEach((ring, k) => {
        const byPage = rd.rings[k]!;
        let pp = byPage.get(0);
        if (pp === undefined) {
          pp = this.makePage(src, rd, k, Math.max(1, Math.ceil(atlas.capacity / PATCH_ROW)), null, (part, blocks) => coverPointsPlacement({ ring, plan: rd.plan, rule: rd.rule, blocks, points, chunk: [W, D], eyes: src.eyes, local: part.local.clone() }));
          byPage.set(0, pp);
        } else if (pp.data.length / 4 < atlas.capacity) this.lengthen(pp, Math.ceil(atlas.capacity / PATCH_ROW));
        const out = this.scratch(pp.data.length / 4);
        let n = 0;
        for (const c of near) if (c.dmin < ring.outer && c.dmax >= ring.inner) n = listCoverPointBlocks(ring, c.e, out, n);
        this.write(src, pp, n);
      });
    }
  }

  /**
   * Whether the chunks a rule drawn from rows reaches are gone through in this frame: the eyes (in the source's frame)
   * went on since the last time, something changed, or it was a while ago (what nobody asks for is forgotten).
   */
  private goesThrough(rd: RuleDraws, src: PointSource, eyes: readonly (readonly [number, number])[], eyeCount: number): boolean {
    const last = rd.asked;
    if (last !== null && last.changes === src.changes && this.frame - last.frame < ASKS_EVERY_FRAMES && last.eyes.length === eyeCount) {
      const maxSq = ASKS_AHEAD_M * ASKS_AHEAD_M;
      let same = true;
      for (let i = 0; i < eyeCount; i += 1) {
        const dx = last.eyes[i]![0] - eyes[i]![0];
        const dz = last.eyes[i]![1] - eyes[i]![1];
        if (dx * dx + dz * dz >= maxSq) {
          same = false;
          break;
        }
      }
      if (same) return false;
    }
    if (last === null) {
      const copy: [number, number][] = new Array(eyeCount);
      for (let i = 0; i < eyeCount; i += 1) copy[i] = [eyes[i]![0], eyes[i]![1]];
      rd.asked = { eyes: copy, frame: this.frame, changes: src.changes };
    } else {
      last.eyes.length = eyeCount;
      for (let i = 0; i < eyeCount; i += 1) {
        const slot = last.eyes[i];
        if (slot === undefined) last.eyes[i] = [eyes[i]![0], eyes[i]![1]];
        else {
          slot[0] = eyes[i]![0];
          slot[1] = eyes[i]![1];
        }
      }
      last.frame = this.frame;
      last.changes = src.changes;
    }
    return true;
  }

  /** A point source's rule as rows of the scene's culled-instance table (taken once the scene has one). */
  private rowsFor(src: PointSource, rd: RuleDraws, atlas: CoverPointAtlas): CoverRows {
    return new CoverRows({
      name: `${src.id}:${rd.rule.id}`,
      rule: rd.rule,
      plan: rd.plan,
      model: rd.model,
      atlas,
      tuning: this.tuning,
      origin: src.origin,
      yaw: src.yaw,
      ...(this.deps.dress !== undefined ? { dress: this.deps.dress } : {}),
      place: this.deps.place,
      released: () => this.deps.changed?.(),
      changed: () => this.deps.changed?.(),
      slice: this.rowSlice,
      ...(this.deps.warm !== undefined ? { warm: this.deps.warm } : {}),
      built: this.rowPrograms,
    });
  }

  private askPoints(src: PointSource, rule: ScatterRule, atlas: CoverPointAtlas, e: ReturnType<CoverPointAtlas['entry']>): void {
    if (this.deps.points === undefined) {
      atlas.store(e, null);
      return;
    }
    e.asked = true;
    const token = e.token;
    this.deps.points(src.id, rule, e.cx, e.cz, (set) => {
      if (this.sources.get(src.id) !== src || src.atlases.get(rule.id) !== atlas || atlas.entries.get(`${e.cx},${e.cz}`) !== e || e.token !== token) return;
      // A grown texture: the draws read the new one (their lists lengthen with it next frame).
      if (atlas.store(e, set)) {
        const node = src.pointNodes.get(rule.id);
        if (node !== undefined) node.value = atlas.texture;
      }
      this.deps.changed?.();
    });
  }

  diagnostics(): CoverGpuDiagnostics {
    let rules = 0;
    let draws = 0;
    let patches = 0;
    let candidates = 0;
    let pointSets = 0;
    let points = 0;
    let pointsPending = 0;
    let rowRules = 0;
    let rowPlaces = 0;
    let rowTakes = 0;
    let rowsWaiting = 0;
    for (const src of this.sources.values()) {
      rules += src.rules.length;
      for (const rd of src.draws ?? []) {
        const r = rd.rows?.diagnostics();
        rowTakes += r?.takes ?? 0;
        rowsWaiting += r?.waiting ?? 0;
        if (r?.active === true && !this.off(src)) {
          rowRules += 1;
          rowPlaces += r.places;
          draws += r.draws;
        }
        rd.rings.forEach((byPage) => {
          for (const pp of byPage.values()) {
            if (pp.count === 0 || this.off(src)) continue;
            draws += pp.meshes.length;
            patches += pp.count;
            candidates += pp.count * pp.perPatch;
          }
        });
      }
      for (const a of src.atlases.values()) {
        for (const e of a.entries.values()) {
          if (e.set !== null) {
            pointSets += 1;
            points += e.set.count;
          }
          if (e.asked) pointsPending += 1;
        }
      }
    }
    return { sources: this.sources.size, rules, draws, patches, candidates, listMs: Math.round(this.listMs * 100) / 100, pointSets, points, pointsPending, rowRules, rowPlaces, rowTakes, rowsWaiting };
  }

  meshes(): THREE.Mesh[] {
    const out: THREE.Mesh[] = [];
    for (const src of this.sources.values()) {
      for (const rd of src.draws ?? []) {
        if (rd.rows !== null) out.push(...rd.rows.meshes());
        for (const ring of rd.rings) for (const pp of ring.values()) if (pp.count > 0) out.push(...pp.meshes);
      }
    }
    return out;
  }

  dispose(): void {
    if (this.disposed) return;
    for (const id of [...this.sources.keys()]) this.remove(id);
    this.disposed = true;
  }

  // ---- internals ------------------------------------------------------------------------

  /**
   * Plan a source's rules once their models loaded (false: one is loading); `tile` the side (m) patches are cut to fit,
   * `cap` the farthest its cover reaches (null: each rule's own distance).
   */
  private plan(src: Source, tile: number, cap: number | null): boolean {
    const out: RuleDraws[] = [];
    for (const rule of src.rules) {
      const template = this.deps.template(rule.asset.assetId, rule.asset.piece, () => this.deps.changed?.(), rule.lod);
      if (template === null) return false;
      const model = instanceSetPlan(template);
      const g = model.groups[0];
      const levels = { distances: g?.distances ?? [0], culls: g?.culls ?? false, radius: model.radius };
      const screenFull = rule.densityStart !== undefined && model.radius > 0 ? model.radius / (TAN_HALF_REFERENCE * rule.densityStart) : undefined;
      const plan = planCover(rule, coverReachOf(rule.coverDistance, cap), levels, tile, this.deps.tuning?.bias ?? 1, screenFull);
      // Each ring's meshes: those of its level in the first LOD, another LOD's at its level there, and those in none.
      const parts = plan.rings.map((ring) =>
        model.parts.filter((p) => {
          if (p.lod < 0) return true;
          const d = model.groups[p.lod]?.distances ?? [0];
          let level = 0;
          for (let l = 1; l < d.length; l++) if (ring.inner >= d[l]! * (this.deps.tuning?.bias ?? 1)) level = l;
          return p.lod === 0 ? p.level === ring.level : p.level === level;
        }),
      );
      out.push({ rule, plan, model, rings: plan.rings.map(() => new Map()), parts, rows: null, asked: null, atlas: null, points: null });
    }
    src.draws = out;
    return true;
  }

  /** A ring's draws (one per mesh part) over a list texture of `rows` rows, placed by `placement`, built against `bound` (a terrain's page). */
  private makePage(src: Source, rd: RuleDraws, k: number, rows: number, bound: THREE.Texture | null, placement: (part: InstanceSetPlan['parts'][number], list: N) => CoverPlacement): PagePatches {
    const ring = rd.plan.rings[k]!;
    const data = new Float32Array(PATCH_ROW * rows * 4);
    const tex = listTexture(data, rows);
    const list = texture(tex);
    const root = new THREE.Group();
    root.name = `cover-gpu:${src.id}:${rd.rule.id}:${k}`;
    root.matrixAutoUpdate = false;
    const meshes = rd.parts[k]!.map((part) => {
      const mesh = new THREE.Mesh(part.mesh.geometry, part.mesh.material);
      mesh.name = `${root.name}:${part.mesh.name}`;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.castShadow = rd.rule.castShadow === true;
      mesh.receiveShadow = true;
      mesh.visible = false;
      mesh.userData[COVER_DRAW_KEY] = placement(part, list);
      // A point source's ring offers the scene it draws in: where it has a culled-instance table (WebGPU), the table
      // draws the rule from the next frame on.
      mesh.onBeforeRender = choosesWhatIsDrawn((_r, scene) => void (rd.rows?.offer(scene) === true && this.deps.changed?.()));
      root.add(mesh);
      return mesh;
    });
    const undress = this.deps.dress?.(root, rd.rule.asset.assetId) ?? null;
    placeSourceRoot(root, src.origin, src.yaw);
    const pp: PagePatches = { texture: tex, data, list, bound, meshes, undress, root, perPatch: COVER_POINT_BLOCK, count: 0, held: false, dropped: false };
    // A ring the view does not reach yet draws nothing: its programs are built now, with the scene's, not when the view first reaches it.
    if (this.deps.warm !== undefined && meshes.length > 0) this.deps.warm(this.warmDraw(src, pp));
    return pp;
  }

  /** A page's draws held for a precompile: drawn with an entry no copy is kept from, as many copies as a listed draw. */
  private warmDraw(src: Source, pp: PagePatches): WarmDraw {
    return {
      kind: 'cover',
      objects: () => pp.meshes,
      // A ring listing copies drew (and built its programs) in the frame it was made.
      wanted: () => pp.count === 0,
      hold: () => {
        pp.held = true;
        if (pp.count === 0) {
          // A block of no points.
          pp.data.set([0, 0, 0, 0]);
          pp.texture.needsUpdate = true;
        }
        for (const m of pp.meshes) {
          (m as unknown as { count: number }).count = Math.max(2, pp.count * pp.perPatch);
          m.visible = true;
        }
        this.deps.place(pp.root, true);
      },
      release: () => {
        pp.held = false;
        this.show(src, pp);
      },
      alive: () => !pp.dropped,
    };
  }

  /** A page's draws as its list says: sized to its copies, a draw of one or none hidden, in the scene while it lists any. */
  private show(src: Source, pp: PagePatches): void {
    this.size(pp);
    this.deps.place(pp.root, !this.off(src) && pp.count > 0 && pp.meshes.length > 0);
  }

  /** A list texture of `rows` rows swapped in for a page's shorter one (its entries kept). */
  private lengthen(pp: PagePatches, rows: number): void {
    const data = new Float32Array(PATCH_ROW * rows * 4);
    data.set(pp.data);
    const tex = listTexture(data, rows);
    pp.list.value = tex;
    pp.texture.dispose();
    pp.texture = tex;
    pp.data = data;
  }

  /** The scratch list a frame's entries are written into before {@link write} (at least `n` entries). */
  private scratch(n: number): Float32Array {
    if (this.next.length < n * 4) this.next = new Float32Array(Math.max(n * 4, this.next.length * 2));
    return this.next;
  }

  /** Put the scratch list's first `n` entries in a ring's list texture (only when they changed) and size its draws. */
  private write(src: Source, pp: PagePatches, n: number): void {
    n = Math.min(n, pp.data.length / 4);
    const was = pp.count;
    let same = n === pp.count;
    for (let i = 0; same && i < n * 4; i++) same = pp.data[i] === this.next[i];
    if (!same) {
      pp.data.set(this.next.subarray(0, n * 4));
      pp.texture.needsUpdate = true;
      pp.count = n;
    }
    this.size(pp);
    if ((was > 0) !== (pp.count > 0)) this.deps.place(pp.root, !this.off(src) && pp.count > 0 && pp.meshes.length > 0);
  }

  /** A page's draws sized to its copies. */
  private size(pp: PagePatches): void {
    // A draw of one copy or none would be keyed apart from the others (three keys a draw of several by its mesh): hidden instead.
    const copies = pp.count * pp.perPatch;
    for (const m of pp.meshes) {
      (m as unknown as { count: number }).count = copies;
      m.visible = copies > 1;
    }
  }

  private dropPage(pp: PagePatches): void {
    pp.dropped = true;
    if (pp.count > 0 || pp.held) this.deps.place(pp.root, false);
    pp.undress?.();
    pp.texture.dispose();
    for (const m of pp.meshes) {
      m.removeFromParent();
      // The render objects go with the draw: its material may outlive it, and would keep them.
      m.dispose();
    }
    pp.meshes = [];
  }

  private clear(src: Source): void {
    for (const rd of src.draws ?? []) {
      rd.rows?.dispose();
      rd.rows = null;
      for (const ring of rd.rings) for (const pp of ring.values()) this.dropPage(pp);
    }
    src.draws = null;
  }
}
