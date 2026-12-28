/**
 * The liquid near the eye: a chunk's liquid part (the voxel derive's faces
 * of liquid with per-vertex depth, shore distance and flow,
 * derived-liquid.ts) drawn as one more mesh of the chunk's draw with the
 * fluid shader (fluid-shader.ts), a program a liquid material.
 *
 * - **Geometry.** Each quad's four vertices carry their depth to the bed and
 *   distance to the shore (metres), whether they face up, whether the waves
 *   move them, and the flow (metres a second). Tops are cut into cells, the
 *   vertex data blended across each from its corners, so the vertex stage's
 *   waves have vertices to move (a lake's merged middle would be four);
 *   sides and bottoms stay a quad. A chunk's quads are grouped by material,
 *   a group a material's program.
 * - **Programs.** A liquid material draws its fluid block (the record's
 *   `voxel.fluid` over its params read as a `water` material's, the engine's
 *   defaults under both): one material each, its block uniforms set again
 *   when its record changes (no program change). A record naming a graph
 *   draws the graph with the fluid's terms as its `fluid` node; one naming a
 *   normal map reads it once loaded. An id with no record draws the defaults
 *   in its stand-in colour. The programs are made with the first liquid face
 *   (a world without liquid compiles nothing) and made again when the tier's
 *   terms change.
 * - **Far water** is these liquids too: a view's far water asks for each
 *   liquid's programs here ({@link VoxelFluidLooks.far}), so a record, a
 *   normal map or the tier changes both alike. Where near water gives way to
 *   it, its tops' vertices say whether the far field holds the water under
 *   them ({@link LiquidTops}; voxel-fluid-handover.ts writes it).
 * - **What it draws with**: the material library's clock and the waves'
 *   wind, held running while any program is made where the page animates its
 *   fluids (`FluidLibrary.hold`; Play, exports and the Scene view, whose wind
 *   is held); a view
 *   without a library (a bench page) draws with a still clock and a breeze.
 * - **Shadows.** It receives them and casts none (a liquid-only edit stays
 *   out of the cached static shadow maps).
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { isVoxelMaterial, LIGHTING_TIER_SETTINGS, mergeVoxelFluid, resolveMaterialInstances, resolveVoxelFluid, waterParamsAsFluid, type FluidTierSettings, type MaterialDef, type ResolvedVoxelFluid, type VoxelFluid } from '@thirdlight/project-model';
import { LIQUID_FACE_NORMALS, LIQUID_FLOW_STEPS_PER_MS, LIQUID_JOIN, LIQUID_SHORE_STEPS_PER_CELL, LIQUID_STEPS_PER_CELL, LIQUID_VERTEX_BYTES, liquidEyeIn, mediumQuad, VOXEL_SIZE_M, type LiquidEyeAnswer, type LiquidPart } from '@thirdlight/voxel';
import { cameraRelative } from './camera-relative';
import { disposeObjectTree } from './dispose';
import { markOccludee } from './occludees';
import type { N } from './effects-tsl';
import { FLUID_BAND_KEY, FLUID_HELD_ATTRIBUTE, FluidBandEnds, objectBandEnd } from './fluid-band';
import { applyFarFluidShader, farFluidGraphInputs, type FarFluidDraw } from './fluid-far-shader';
import { applyFluidShader, FLUID_RENDER_ORDER, fluidGraphInputs, FluidUniforms, type FluidEnv, type FluidSurface } from './fluid-shader';
import { recordGlow } from './material-glow';
import type { FluidLibrary } from './material-library';
import type { FluidNear } from './material-library-fluid';
import { VOLUME_READ_KIND_KEY } from './voxel-light-volume-layout';
import { geometryBytes } from './voxel-medium-geometry';
import type { VoxelLookRecord } from './voxel-material-looks';
import type { FarFluidLooks, FarFluidWear } from './voxel-far-liquid';
import { NO_SCREEN_HISTORY_KEY } from './screen-history';
import { MOST_VIEWS } from './view-cull';
import { EVERY_VIEW, hideInViews, viewNumberOf } from './view-hidden';

const TSL: N = TSLTyped;
const { attribute, float, modelWorldMatrix, renderGroup, uniform, vec4 } = TSL;

/** The liquid geometry's per-vertex data: depth to the bed (m), distance to the shore (m), facing up (0/1), moved by the waves (0/1). */
export const VOXEL_FLUID_DATA_ATTRIBUTE = 'voxelFluidData';
/** The liquid geometry's per-vertex flow (metres a second, the grid's frame). */
export const VOXEL_FLUID_FLOW_ATTRIBUTE = 'voxelFluidFlow';

/** `mesh.userData[VOXEL_LIQUID_KEY]`: a chunk's liquid mesh (counted apart from its surface). */
export const VOXEL_LIQUID_KEY = '__tlVoxelLiquid';
/** `mesh.userData[VOXEL_LIQUID_IDS_KEY]`: the voxel id of each of its geometry's groups. */
const VOXEL_LIQUID_IDS_KEY = '__tlVoxelLiquidIds';
/** `mesh.userData[LIQUID_TOPS_KEY]`: where its water faces up ({@link LiquidTops}). */
export const LIQUID_TOPS_KEY = '__tlVoxelLiquidTops';

const STEP_M = VOXEL_SIZE_M / LIQUID_STEPS_PER_CELL;
const DEPTH_M = STEP_M;
const SHORE_M = VOXEL_SIZE_M / LIQUID_SHORE_STEPS_PER_CELL;
const FLOW_MS = 1 / LIQUID_FLOW_STEPS_PER_MS;
const NEAR_SPHERE = new THREE.Sphere();

/** One vertex's data from the part (`v` of quad `k`): depth (m), shore (m), flow x, y, z (m/s), rise (steps). */
function vertexOf(l: LiquidPart, k: number, v: number): [number, number, number, number, number, number] {
  const at = (k * 4 + v) * LIQUID_VERTEX_BYTES;
  const b = l.vertices;
  const i8 = (x: number): number => (x << 24) >> 24;
  return [(b[at]! | (b[at + 1]! << 8)) * DEPTH_M, b[at + 2]! * SHORE_M, i8(b[at + 3]!) * FLOW_MS, i8(b[at + 4]!) * FLOW_MS, i8(b[at + 5]!) * FLOW_MS, i8(b[at + 6]!)];
}

/** A top face of a chunk's liquid: its ground (cells of the chunk), its mean height (metres from the chunk's corner), its liquid, and its vertices (rows along z of columns along x, from `first`). */
export interface LiquidTop {
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
  readonly y: number;
  readonly id: number;
  readonly first: number;
}

/** Where a chunk's liquid faces up, and whether it shows any other face (a fall's side, a bottom). */
export interface LiquidTops {
  readonly tops: readonly LiquidTop[];
  readonly sides: boolean;
}

/** A chunk's liquid as a geometry, its groups by material ({@link VoxelLiquidGeometry.ids}); null: no face. */
export interface VoxelLiquidGeometry {
  readonly geometry: THREE.BufferGeometry;
  /** Each group's voxel id, in group order. */
  readonly ids: readonly number[];
  /** Faces of the part drawn (its quads; a top is cut into cells beside). */
  readonly quads: number;
  readonly tops: LiquidTops;
}

/**
 * A chunk's liquid part as a float geometry (null: no face): positions in metres from the chunk's corner, the face's
 * outward normal, the per-vertex data and flow; tops cut into cells; grouped by material (ascending ids).
 */
export function liquidGeometry(part: LiquidPart | null | undefined): VoxelLiquidGeometry | null {
  if (part == null || part.count === 0) return null;
  const order = Array.from({ length: part.count }, (_, k) => k);
  const quads = order.map((k) => mediumQuad(part, k));
  order.sort((a, b) => quads[a]!.material - quads[b]!.material || a - b);
  const pos: number[] = [];
  const nor: number[] = [];
  const data: number[] = [];
  const flow: number[] = [];
  const index: number[] = [];
  const ids: number[] = [];
  const tops: LiquidTop[] = [];
  let sides = false;
  const groups: Array<[number, number]> = [];
  let groupStart = 0;
  let last = -1;
  const S = LIQUID_STEPS_PER_CELL;
  const vertex = (p: readonly number[], n: readonly number[], d: readonly number[], top: number, wave: number): number => {
    pos.push(p[0]! * STEP_M, p[1]! * STEP_M, p[2]! * STEP_M);
    nor.push(n[0]!, n[1]!, n[2]!);
    data.push(d[0]!, d[1]!, top, wave);
    flow.push(d[2]!, d[3]!, d[4]!);
    return pos.length / 3 - 1;
  };
  // Two triangles over corners a, b, c, d (in order round the quad), wound to face along `n`.
  const quad = (a: number, b: number, c: number, d: number, n: readonly number[]): void => {
    const p = (i: number, k: number): number => pos[i * 3 + k]!;
    const e1 = [p(b, 0) - p(a, 0), p(b, 1) - p(a, 1), p(b, 2) - p(a, 2)];
    const e2 = [p(d, 0) - p(a, 0), p(d, 1) - p(a, 1), p(d, 2) - p(a, 2)];
    const cx = e1[1]! * e2[2]! - e1[2]! * e2[1]!;
    const cy = e1[2]! * e2[0]! - e1[0]! * e2[2]!;
    const cz = e1[0]! * e2[1]! - e1[1]! * e2[0]!;
    if (cx * n[0]! + cy * n[1]! + cz * n[2]! >= 0) index.push(a, b, c, a, c, d);
    else index.push(a, c, b, a, d, c);
  };
  for (const k of order) {
    const q = quads[k]!;
    if (q.material !== last) {
      if (last >= 0) groups.push([groupStart, index.length - groupStart]);
      groupStart = index.length;
      ids.push(q.material);
      last = q.material;
    }
    const n = LIQUID_FACE_NORMALS[q.face]!;
    const axis = q.face >> 1;
    const v = [0, 1, 2, 3].map((i) => vertexOf(part, k, i));
    if (axis === 1) {
      // A top or a bottom: its corners (x0, z0), (x1, z0), (x1, z1), (x0, z1); a top is cut into cells, its data blended.
      const up = n[1]! > 0 ? 1 : 0;
      const cellsX = up === 1 ? Math.max(1, Math.round((q.max[0] - q.min[0]) / S)) : 1;
      const cellsZ = up === 1 ? Math.max(1, Math.round((q.max[2] - q.min[2]) / S)) : 1;
      if (up === 1) tops.push({ x0: q.min[0] / S, z0: q.min[2] / S, x1: q.max[0] / S, z1: q.max[2] / S, y: (q.min[1] + (v[0]![5]! + v[1]![5]! + v[2]![5]! + v[3]![5]!) / 4) * STEP_M, id: q.material, first: pos.length / 3 });
      else sides = true;
      const at: number[][] = [];
      for (let j = 0; j <= cellsZ; j++) {
        const row: number[] = [];
        const tz = j / cellsZ;
        for (let i = 0; i <= cellsX; i++) {
          const tx = i / cellsX;
          const d = [0, 1, 2, 3, 4, 5].map((c) => (v[0]![c]! * (1 - tx) + v[1]![c]! * tx) * (1 - tz) + (v[3]![c]! * (1 - tx) + v[2]![c]! * tx) * tz);
          row.push(vertex([q.min[0] + (q.max[0] - q.min[0]) * tx, q.min[1] + d[5]!, q.min[2] + (q.max[2] - q.min[2]) * tz], n, d, up, up));
        }
        at.push(row);
      }
      for (let j = 0; j < cellsZ; j++) for (let i = 0; i < cellsX; i++) quad(at[j]![i]!, at[j]![i + 1]!, at[j + 1]![i + 1]!, at[j + 1]![i]!, n);
    } else {
      // A side: along z (an x side) or x (a z side), then up; its top edge moves with the surface it meets, its foot
      // only where it stands on a lower liquid's surface (not on a cell's floor: a fall's lip over open space); a
      // strip closing a seam between two tops stands on a surface at both edges.
      sides = true;
      const along = axis === 0 ? 2 : 0;
      const foot = q.extra === LIQUID_JOIN || q.min[1] % S !== 0 ? 1 : 0;
      const corner = (c: number): number[] => {
        const p = [q.min[0], q.min[1], q.min[2]];
        p[along] = c === 1 || c === 2 ? q.max[along]! : q.min[along]!;
        p[1] = (c >= 2 ? q.max[1] : q.min[1]) + v[c]![5]!;
        return p;
      };
      const ix = [0, 1, 2, 3].map((c) => vertex(corner(c), n, v[c]!, 0, c >= 2 ? 1 : foot));
      quad(ix[0]!, ix[1]!, ix[2]!, ix[3]!, n);
    }
  }
  groups.push([groupStart, index.length - groupStart]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
  geo.setAttribute(VOXEL_FLUID_DATA_ATTRIBUTE, new THREE.BufferAttribute(new Float32Array(data), 4));
  geo.setAttribute(VOXEL_FLUID_FLOW_ATTRIBUTE, new THREE.BufferAttribute(new Float32Array(flow), 3));
  const vertices = pos.length / 3;
  geo.setAttribute(FLUID_HELD_ATTRIBUTE, new THREE.BufferAttribute(new Float32Array(vertices), 1));
  geo.setIndex(new THREE.BufferAttribute(vertices < 65536 ? new Uint16Array(index) : new Uint32Array(index), 1));
  groups.forEach(([start, count], g) => geo.addGroup(start, count, g));
  geo.computeBoundingSphere();
  return { geometry: geo, ids, quads: part.count, tops: { tops, sides } };
}

/** What the voxel liquid's surface hands the fluid shader: the per-vertex data, the flow turned into the world's frame, where it gives way to the far water round `eye` (world x and z). */
export function voxelFluidSurface(eye: N): FluidSurface {
  const d = attribute(VOXEL_FLUID_DATA_ATTRIBUTE, 'vec4');
  return {
    depth: d.x,
    shore: d.y,
    top: d.z,
    waveOn: d.w,
    flow: modelWorldMatrix.mul(vec4(attribute(VOXEL_FLUID_FLOW_ATTRIBUTE, 'vec3'), 0)).xyz,
    uv: null,
    band: { end: objectBandEnd, eye, held: attribute(FLUID_HELD_ATTRIBUTE, 'float') },
  };
}

/** A view without a material library: a still clock and the default breeze (a bench page; the terms the high tier's). */
function stillFluidLibrary(): Pick<FluidLibrary, 'env' | 'terms' | 'hold' | 'texture' | 'release' | 'graph' | 'onTier'> {
  const time = uniform(0);
  const env: FluidEnv = { time, wind: () => vec4(1, 0, float(0.5), 0) };
  return { env, terms: () => LIGHTING_TIER_SETTINGS.high.fluid, hold: () => () => undefined, texture: async () => null, release: () => undefined, graph: () => null, onTier: () => () => undefined };
}

type HeldGraph = { readonly material: THREE.Material; release(): void };

/** One liquid material's look: its block's uniforms, its program (built-in or a graph's), its far water's in each view that draws it, the normal map it waits for. */
interface FluidLook {
  readonly uniforms: FluidUniforms;
  readonly builtIn: MeshStandardNodeMaterial;
  graph: HeldGraph | null;
  readonly far: Set<FarWear>;
  normalMapId: string | null;
  normalMap: THREE.Texture | null;
  key: string;
}

/** A liquid material of the fluid shader's, lit as a voxel surface by the light volume (its read and its indoor share), not as a prop. */
function fluidMaterial(name: string): MeshStandardNodeMaterial {
  const m = cameraRelative(new MeshStandardNodeMaterial());
  m.name = name;
  m.userData[VOLUME_READ_KIND_KEY] = 'surface';
  return m;
}

/** One liquid's far water in one view: the deep part's program and the rest's, or its graph's in place of both. */
class FarWear implements FarFluidWear {
  readonly deep = fluidMaterial('voxel far liquid, deep');
  readonly clear = fluidMaterial('voxel far liquid');
  graph: HeldGraph | null = null;

  constructor(
    readonly draw: FarFluidDraw,
    private readonly left: (wear: FarWear) => void,
  ) {
    // The deep part is opaque only because nothing shows through it: it is lit as the blended water beside it is.
    this.deep.userData[NO_SCREEN_HISTORY_KEY] = true;
  }

  get parts(): FarFluidWear['parts'] {
    if (this.graph !== null) return [{ part: 'clear', material: this.graph.material }];
    return [{ part: 'deep', material: this.deep }, { part: 'clear', material: this.clear }];
  }

  release(): void {
    this.left(this);
    this.graph?.release();
    this.graph = null;
    this.deep.dispose();
    this.clear.dispose();
  }
}

/** What a liquid record gives its look: its resolved block, its glow, its graph's material id, its normal map. */
interface FluidRecordLook {
  readonly fluid: ResolvedVoxelFluid;
  readonly glow: [number, number, number] | null;
  readonly graph: string | null;
  readonly normalMap: string | null;
}

/** A liquid record's block: its `voxel.fluid` over its params read as a `water` material's, over the defaults. */
export function liquidRecordFluid(m: Pick<MaterialDef, 'params' | 'textures'> & { readonly voxel?: { readonly fluid?: VoxelFluid } }): ResolvedVoxelFluid {
  return resolveVoxelFluid(mergeVoxelFluid([waterParamsAsFluid(m.params, m.textures ?? {}), m.voxel?.fluid]));
}

/**
 * The liquid programs of a page (shared by its worlds' views): one a liquid voxel id, made when a chunk first shows
 * it, and its far water's for each view that draws any, kept in step with the records and the tier.
 */
export class VoxelFluidLooks implements FarFluidLooks {
  private readonly lib: Pick<FluidLibrary, 'env' | 'terms' | 'hold' | 'texture' | 'release' | 'graph' | 'onTier'>;
  private readonly looks = new Map<number, FluidLook>();
  private records = new Map<number, FluidRecordLook>();
  private recordMaterials = new Map<number, string>();
  private releaseClock: (() => void) | null = null;
  private readonly offTier: () => void;
  private readonly holder = `voxel-fluid:${Math.random().toString(36).slice(2)}`;
  private readonly changed = new Set<() => void>();
  /** The eyes near water gives way to far water round (world x and z), by picture number ({@link setEye}), and the drawn picture's as a program reads it. */
  private readonly eyes: readonly THREE.Vector2[] = Array.from({ length: MOST_VIEWS }, () => new THREE.Vector2());
  readonly eye: N = uniform(this.eyes[0]!).setGroup(renderGroup).onRenderUpdate(({ camera }: { camera: THREE.Camera }) => this.eyes[viewNumberOf(camera)]);
  /** Where each view draws these liquids. */
  private readonly views = new Set<FluidNear>();
  private terms: FluidTierSettings;
  /** Programs made (the built-in looks and the graphs drawn in their place). */
  programs = 0;

  /**
   * `library`: the page's material library's fluid side (null: none); `standIn`: the colour (hex) an id with no record
   * draws; `animate`: the programs keep the library's clock running (false: they move only when something else does).
   */
  constructor(
    library: FluidLibrary | null,
    private readonly standIn: (id: number) => number,
    private readonly animate = true,
  ) {
    this.lib = library ?? stillFluidLibrary();
    this.terms = this.lib.terms();
    this.offTier = this.lib.onTier(() => this.retier());
  }

  /** Whether a program was made (a world that showed no liquid makes none). */
  get built(): boolean {
    return this.looks.size > 0;
  }

  /** Called when a group's material changed (a graph's in place of the built-in look, or back): the meshes take it again. */
  onChanged(listener: () => void): () => void {
    this.changed.add(listener);
    return () => void this.changed.delete(listener);
  }

  /** Before a frame: where picture `slot`'s eye is (world x and z). */
  setEye(slot: number, x: number, z: number): void {
    this.eyes[slot]!.set(x, z);
  }

  /** A view drawing these liquids, by where it draws them (the ripples rest while no view draws any in their reach); returns its leave. */
  drawnBy(near: FluidNear): () => void {
    this.views.add(near);
    return () => void this.views.delete(near);
  }

  private near(x: number, z: number, reach: number): boolean {
    for (const v of this.views) if (v(x, z, reach)) return true;
    return false;
  }

  /** Liquid `id`'s far water programs for a view that draws it as `draw` says, until released ({@link onChanged} tells of a material's change, as near). */
  far(id: number, draw: FarFluidDraw): FarFluidWear {
    const look = this.look(id);
    const wear = new FarWear(draw, (w) => void look.far.delete(w));
    look.far.add(wear);
    this.buildFar(look, wear);
    this.graphFar(this.recordOf(id), look, wear);
    return wear;
  }

  /** The records the looks are made from (instances resolved here). True when a look changed. */
  setRecords(materials: readonly VoxelLookRecord[]): boolean {
    const next = new Map<number, FluidRecordLook>();
    const ids = new Map<number, string>();
    for (const m of resolveMaterialInstances(materials as unknown as MaterialDef[]) as unknown as VoxelLookRecord[]) {
      if (m.voxel === undefined || !isVoxelMaterial(m) || m.voxel.use !== 'liquid' || next.has(m.voxel.id)) continue;
      const fluid = liquidRecordFluid(m as never);
      next.set(m.voxel.id, { fluid, glow: recordGlow(m.params), graph: m.graph !== undefined ? m.materialId : null, normalMap: fluid.look.normalMap ?? null });
      ids.set(m.voxel.id, m.materialId);
    }
    const same = JSON.stringify([...next]) === JSON.stringify([...this.records]);
    this.records = next;
    this.recordMaterials = ids;
    if (same) return false;
    let reassign = false;
    for (const [id, look] of this.looks) reassign = this.refresh(id, look) || reassign;
    if (reassign) for (const l of this.changed) l();
    return true;
  }

  /** The material each of a mesh's groups draws with. */
  materials(ids: readonly number[]): THREE.Material[] {
    return ids.map((id) => {
      const look = this.look(id);
      return look.graph?.material ?? look.builtIn;
    });
  }

  /** Liquid `id`'s fluid block as it draws (its record's, else the defaults in its stand-in colour). */
  fluidOf(id: number): ResolvedVoxelFluid {
    return this.recordOf(id).fluid;
  }

  private recordOf(id: number): FluidRecordLook {
    const r = this.records.get(id);
    if (r !== undefined) return r;
    const hex = `#${this.standIn(id).toString(16).padStart(6, '0')}`;
    return { fluid: resolveVoxelFluid({ look: { deepColor: hex } }), glow: null, graph: null, normalMap: null };
  }

  private look(id: number): FluidLook {
    let look = this.looks.get(id);
    if (look !== undefined) return look;
    if (this.animate) this.releaseClock ??= this.lib.hold((x, z, reach) => this.near(x, z, reach));
    const r = this.recordOf(id);
    look = { uniforms: new FluidUniforms(r.fluid, r.glow), builtIn: fluidMaterial('voxel liquid'), graph: null, far: new Set(), normalMapId: null, normalMap: null, key: '' };
    this.looks.set(id, look);
    this.refresh(id, look);
    return look;
  }

  /** A look made again from its record: uniforms set, its program made where its kind changed. True: its material changed. */
  private refresh(id: number, look: FluidLook): boolean {
    const r = this.recordOf(id);
    look.uniforms.set(r.fluid, r.glow);
    const key = JSON.stringify([r.graph, r.normalMap, this.terms]);
    if (key === look.key) return false;
    const hadGraph = look.graph;
    look.key = key;
    look.graph?.release();
    look.graph = null;
    if (r.normalMap !== look.normalMapId) {
      look.normalMapId = r.normalMap;
      look.normalMap?.dispose();
      look.normalMap = null;
      if (r.normalMap !== null) this.loadNormalMap(id, look, r.normalMap);
    }
    this.build(look);
    if (r.graph !== null) {
      const inputs = fluidGraphInputs(look.uniforms, voxelFluidSurface(this.eye), this.lib.env, this.terms);
      look.graph = this.graph(r.graph, inputs);
    }
    for (const f of look.far) this.graphFar(r, look, f);
    return hadGraph !== null || look.graph !== null;
  }

  /** The built-in programs of a look, near and far, made for the tier's terms and its normal map as they are now. */
  private build(look: FluidLook): void {
    applyFluidShader(look.builtIn, look.uniforms, voxelFluidSurface(this.eye), this.lib.env, this.terms, look.normalMap);
    look.builtIn.needsUpdate = true;
    this.programs++;
    for (const f of look.far) this.buildFar(look, f);
  }

  private buildFar(look: FluidLook, f: FarWear): void {
    for (const part of ['deep', 'clear'] as const) {
      applyFarFluidShader(f[part], part, look.uniforms, f.draw, this.lib.env, this.terms, look.normalMap);
      f[part].needsUpdate = true;
      this.programs++;
    }
  }

  /** The graph a far water draws in place of the built-in look (none: the record names none). */
  private graphFar(r: FluidRecordLook, look: FluidLook, f: FarWear): void {
    f.graph?.release();
    f.graph = r.graph === null ? null : this.graph(r.graph, farFluidGraphInputs(look.uniforms, f.draw, this.lib.env, this.terms));
  }

  /** Material `materialId`'s graph drawn as a liquid (null: no such graph). */
  private graph(materialId: string, inputs: ReturnType<typeof fluidGraphInputs>): HeldGraph | null {
    const g = this.lib.graph(materialId, inputs.graph, inputs);
    if (g === null) return null;
    cameraRelative(g.material as MeshStandardNodeMaterial);
    g.material.userData[VOLUME_READ_KIND_KEY] = 'surface';
    this.programs++;
    return g;
  }

  private loadNormalMap(id: number, look: FluidLook, assetId: string): void {
    void this.lib.texture(assetId, this.holder).then((t) => {
      if (t === null || this.looks.get(id) !== look || look.normalMapId !== assetId) return;
      // Its own copy: the pattern repeats over the world, read as data.
      const c = t.clone();
      c.wrapS = THREE.RepeatWrapping;
      c.wrapT = THREE.RepeatWrapping;
      c.colorSpace = THREE.NoColorSpace;
      c.needsUpdate = true;
      look.normalMap = c;
      this.build(look);
    });
  }

  private retier(): void {
    const t = this.lib.terms();
    if (JSON.stringify(t) === JSON.stringify(this.terms)) return;
    this.terms = t;
    let reassign = false;
    for (const [id, look] of this.looks) reassign = this.refresh(id, look) || reassign;
    if (reassign) for (const l of this.changed) l();
  }

  dispose(): void {
    this.offTier();
    for (const look of this.looks.values()) {
      for (const f of [...look.far]) f.release();
      look.builtIn.dispose();
      look.graph?.release();
      look.normalMap?.dispose();
    }
    this.looks.clear();
    this.lib.release(this.holder);
    this.releaseClock?.();
    this.releaseClock = null;
  }
}

/** A chunk's liquid mesh (null: no liquid face): its groups' programs from `looks`, receiving shadows where the view draws them, casting none. */
export function liquidMesh(part: LiquidPart | null | undefined, looks: VoxelFluidLooks, shadows: boolean): THREE.Mesh | null {
  const g = liquidGeometry(part);
  if (g === null) return null;
  const mesh = new THREE.Mesh(g.geometry, looks.materials(g.ids));
  mesh.name = 'voxel liquid';
  mesh.matrixAutoUpdate = false;
  mesh.castShadow = false;
  mesh.receiveShadow = shadows;
  mesh.renderOrder = FLUID_RENDER_ORDER;
  mesh.userData[VOXEL_LIQUID_KEY] = true;
  mesh.userData[VOXEL_LIQUID_IDS_KEY] = g.ids;
  mesh.userData[LIQUID_TOPS_KEY] = g.tops;
  mesh.userData['quads'] = g.quads;
  return mesh;
}

/** What a view's chunk draw holds of its liquid: its group, its liquid mesh, its liquid part (the runs the eye is looked up in) and its bytes. */
export interface LiquidHolder {
  readonly group: THREE.Group;
  liquid: THREE.Mesh | null;
  liquidPart: LiquidPart | null;
  bytes: number;
  /** The pictures (bits by their numbers) that do not show the chunk. */
  readonly leftOut: number;
}

/**
 * A view's liquid meshes: made for its chunks' draws, replaced alone when only a chunk's liquid part changes, and
 * counted. `find` gives a drawn level-0 chunk's draw.
 */
export class VoxelLiquidDraws {
  /** Triangles of the liquid meshes drawn, the liquid part's faces they draw, and the liquid meshes replaced alone. */
  triangles = 0;
  quads = 0;
  sets = 0;
  /** The liquid programs (the page's, else the view's own). */
  readonly looks: VoxelFluidLooks;
  private readonly own: boolean;
  private readonly live = new Set<THREE.Mesh>();
  private readonly seen = new WeakSet<THREE.Material>();
  private readonly offChanged: () => void;
  private readonly offNear: () => void;
  /** The liquid mesh last found near ({@link near} asks it first). */
  private nearest: THREE.Mesh | null = null;
  /** Hidden for a GPU measurement (the `fluids` category): the meshes kept, none drawn, new ones made hidden. */
  private hidden = false;
  /** Where these meshes give way to the far water (voxel-fluid-handover.ts sets it; until then nowhere). */
  readonly band = new FluidBandEnds();
  /** The pictures (bits by their numbers) each mesh is left out of: those that do not show its chunk, and those it has nothing left to draw in. */
  private readonly out = new WeakMap<THREE.Mesh, { chunk: number; resting: number }>();

  constructor(
    looks: VoxelFluidLooks | null,
    private readonly shadows: boolean,
    private readonly drawn: boolean,
    private readonly find: (cx: number, cy: number, cz: number) => LiquidHolder | undefined,
    /** Told of a mesh drawing with a material no mesh of this view drew with before: its programs are built ahead of the turn that brings it into view. */
    private readonly fresh?: (mesh: THREE.Mesh) => void,
    /** The numbers no picture has (bits). */
    private readonly unused: () => number = () => EVERY_VIEW & ~1,
  ) {
    this.own = looks === null;
    this.looks = looks ?? new VoxelFluidLooks(null, () => 0x2a5fc0);
    this.offChanged = this.looks.onChanged(() => {
      for (const m of this.live) m.material = this.looks.materials(m.userData[VOXEL_LIQUID_IDS_KEY] as number[]);
    });
    this.offNear = this.looks.drawnBy((x, z, reach) => this.near(x, z, reach));
  }

  /** Whether a liquid mesh is drawn within `reach` metres, along x or z, of a ground point (world x, z). */
  private near(x: number, z: number, reach: number): boolean {
    const within = (m: THREE.Mesh): boolean => {
      if (m.geometry.boundingSphere === null) m.geometry.computeBoundingSphere();
      const s = NEAR_SPHERE.copy(m.geometry.boundingSphere!).applyMatrix4(m.matrixWorld);
      return Math.max(Math.abs(s.center.x - x), Math.abs(s.center.z - z)) <= reach + s.radius;
    };
    if (this.nearest !== null && within(this.nearest)) return true;
    this.nearest = null;
    for (const m of this.live) {
      if (!within(m)) continue;
      this.nearest = m;
      return true;
    }
    return false;
  }

  /** A chunk's liquid mesh (null: no liquid face, or liquid not drawn), culled whole like its surface; counted once {@link shown}. */
  mesh(part: LiquidPart | null | undefined): THREE.Mesh | null {
    const mesh = this.drawn ? liquidMesh(part, this.looks, this.shadows) : null;
    if (mesh === null) return null;
    markOccludee(mesh, 'single');
    mesh.userData[FLUID_BAND_KEY] = this.band;
    return mesh;
  }

  /** The liquid meshes drawn now. */
  get drawnMeshes(): Iterable<THREE.Mesh> {
    return this.live;
  }

  /** Leaves a liquid mesh out of the pictures (bits by their numbers) all of it has given way to the far water in, and of no others. */
  rest(mesh: THREE.Mesh, pictures: number): void {
    const out = this.outOf(mesh);
    if (out.resting === pictures) return;
    out.resting = pictures;
    this.lay(mesh);
  }

  /** The pictures that do not show a chunk are these from now on (bits by their numbers), or which pictures there are changed. */
  leave(mesh: THREE.Mesh, pictures: number): void {
    this.outOf(mesh).chunk = pictures;
    this.lay(mesh);
  }

  private outOf(mesh: THREE.Mesh): { chunk: number; resting: number } {
    let out = this.out.get(mesh);
    if (out === undefined) this.out.set(mesh, (out = { chunk: 0, resting: 0 }));
    return out;
  }

  /** Puts a mesh into the pictures it is drawn in. One in no picture is no draw at all. */
  private lay(mesh: THREE.Mesh): void {
    const { chunk, resting } = this.outOf(mesh);
    const nowhere = (chunk | resting | this.unused()) === EVERY_VIEW;
    mesh.visible = !this.hidden && !nowhere;
    if (!nowhere) hideInViews(mesh, chunk | resting);
  }

  /** What a chunk's draw keeps of a liquid part for the eye (null: liquid not drawn, or none). */
  kept(part: LiquidPart | null | undefined): LiquidPart | null {
    return this.drawn && part != null && part.runCount > 0 ? part : null;
  }

  /** The liquid at the eye (x, y, z: cells of the view's grid) from the drawn chunks' runs (`liquidEyeIn`), or null. */
  eyeAt(edge: number, x: number, y: number, z: number): LiquidEyeAnswer | null {
    if (!this.drawn) return null;
    return liquidEyeIn({ edge, part: (cx, cy, cz) => this.find(cx, cy, cz)?.liquidPart }, x, y, z);
  }

  /** Hides or shows every liquid mesh (a GPU measurement's hide; nothing is rebuilt, what they hold stays). */
  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    for (const m of this.live) this.lay(m);
  }

  /** A chunk's liquid mesh began to be drawn, but in the pictures (bits by their numbers) that do not show the chunk. */
  shown(mesh: THREE.Mesh | null, leftOut = 0): void {
    if (mesh === null) return;
    this.leave(mesh, leftOut);
    this.triangles += (mesh.geometry.index?.count ?? 0) / 3;
    this.quads += (mesh.userData['quads'] as number | undefined) ?? 0;
    this.live.add(mesh);
    if (this.fresh === undefined) return;
    const materials = mesh.material as THREE.Material[];
    if (materials.every((m) => this.seen.has(m))) return;
    for (const m of materials) this.seen.add(m);
    this.fresh(mesh);
  }

  /** A liquid mesh is no longer drawn: its geometry goes (its render objects with it when `whole`, else its draw's tree takes them). */
  gone(mesh: THREE.Mesh, whole: boolean): void {
    this.triangles -= (mesh.geometry.index?.count ?? 0) / 3;
    this.quads -= (mesh.userData['quads'] as number | undefined) ?? 0;
    this.live.delete(mesh);
    if (this.nearest === mesh) this.nearest = null;
    mesh.geometry.dispose();
    if (whole) disposeObjectTree(mesh);
  }

  /**
   * Gives a drawn chunk its new liquid faces (only its liquid part changed: a change only between air and liquid, or
   * of a liquid's fill or material); its surfaces, pieces and grid stay, and no static shadow is drawn again (liquid
   * casts none). Returns its bytes now (0: not drawn).
   */
  set(cx: number, cy: number, cz: number, part: LiquidPart | null | undefined): number {
    const m = this.find(cx, cy, cz);
    if (m === undefined) return 0;
    this.sets++;
    const old = m.liquid;
    if (old !== null) {
      m.group.remove(old);
      m.bytes -= geometryBytes(old.geometry);
      this.gone(old, true);
    }
    m.liquid = this.mesh(part);
    m.liquidPart = this.kept(part);
    if (m.liquid !== null) {
      m.group.add(m.liquid);
      // Its chunk's draw stands still, so nothing else puts the new mesh where the chunk is.
      m.liquid.updateMatrixWorld(true);
      m.bytes += geometryBytes(m.liquid.geometry);
      this.shown(m.liquid, m.leftOut);
    }
    return m.bytes;
  }

  dispose(): void {
    this.offChanged();
    this.offNear();
    this.live.clear();
    this.nearest = null;
    if (this.own) this.looks.dispose();
  }
}
