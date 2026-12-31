/**
 * The voxel world's draws: one object a 32³ storage chunk, built from the
 * chunk's joined derive sections (the streamer's `joinedChunk`), so the
 * object count, and with it the render CPU and the work a swap does on the
 * main thread, follows the chunk count however small the derive sections
 * are. Play, an exported game and the editor draw through this one view.
 *
 * A chunk is one mesh holding its ground and its modular base surfaces (the
 * same material, so one draw), plus its kit pieces, which draw across the
 * chunks: one instanced draw a (kit piece, slot mesh, mirror, cut) for the
 * whole view ({@link VoxelPieceBatches}), culled by chunk. Only a chunk
 * (level 0, the near ring) lists pieces; coarser nodes draw their edges as
 * plain voxel faces. A kit piece's kit is its dressing cell's material's
 * (its own cell or one beside it), read from the chunk's shader data as the surface shader reads it; a piece beside an
 * opening draws a copy of its mesh cut flush at the faces its instance names. Its mesh comes from the
 * view's {@link VoxelKitSet} (the world's piece table and kits). A chunk
 * whose kit meshes are still loading draws its other pieces and builds the
 * waiting ones when they arrive. The surface buffers' packed vertices are unpacked to float
 * attributes here (positions in metres from the chunk's corner, normals).
 * They carry no material: the voxel surface shader blends the materials it
 * finds in the chunk's shader grid, uploaded as the join wrote its entries
 * (no palette packed only to be expanded again), on its own when only the
 * shader data changed, so such an edit rebuilds no mesh.
 *
 * Coarser levels of the chunk tree draw the same way: a mip node is one
 * object (its derive, in its level's cells, scaled to metres here) with its
 * own grid of its own cells, and each seam between two levels is one more
 * object, shaded from the coarse node's grid (the seam lies at that node's
 * face). Level 0 is always storage chunks; a node of level L covers 2^L
 * chunks a side.
 *
 * Objects are placed relative to the floating origin from their integer
 * cell; after a re-base every object is placed again. Objects keep their
 * matrices until placed (no per-frame matrix work for a still world). The
 * surface and the pieces draw with a camera-relative model-view made in 64
 * bits (camera-relative.ts), so a view whose origin is never moved (a game
 * view kilometres out) draws as exactly as one kept near its origin.
 *
 * Decals: every draw takes projected decals in the world's decal layers
 * ({@link VoxelChunkView.setDecalLayers}); a chunk's surface mesh (level 0
 * only, the surface its edits change) is also a surface clipped decals are
 * cut from, told to the scene's clipped decals as it comes and goes
 * ({@link VoxelChunkView.setDecalSurfaces}). Kit pieces are instanced and
 * coarser levels change the surface with distance, so they take projected
 * decals only. Each piece wears its dressing cell's wetness, read from the
 * shader data as its kit is, and read again when only the shader data
 * changes.
 *
 * A swap's draws are replaced in the task that announces them (a batch,
 * {@link applyChunkDrawBatch}: everything one streamer task changed, a
 * change of the levels drawn with its seams included), so all of them
 * change between the same two frames; the piece draws are written once, at
 * the batch's end.
 *
 * Colours and patterns are stand-ins picked by material id: materials,
 * kits and detail art come later.
 */
import * as THREE from 'three';
import { MeshBasicNodeMaterial, MeshLambertNodeMaterial, type WebGPURenderer } from 'three/webgpu';
import {
  chunkKey,
  chunkKeyOrNone,
  chunkOrigin,
  mipCellMetres,
  POSITION_STEPS_PER_CELL,
  SampleRing,
  VOXEL_SIZE_M,
  type CellBox,
  type ChunkGrid,
  type FarSeenWire,
  type FloatingOrigin,
  type JoinedDraw,
  type SeamPieceWire,
  type SectionSurface,
  type GasPart,
  type LiquidPart,
  type FarGlowPalette,
  type ReliefSettings,
} from '@thirdlight/voxel';
import { cameraRelative } from './camera-relative';
import { awaitedWarmDraw } from './decal-programs';
import { applyObjectDecalLayers, DECAL_LAYERS_KEY, DECAL_SURFACE_KEY } from './projected-decals';
import { hideInViews } from './view-hidden';
import { NearShown } from './voxel-near-parts';
import type { SurfaceListener } from './render-graph';
import type { VoxelKitSet } from './voxel-kit-pieces';
import { VoxelPieceBatches } from './voxel-piece-batches';
import type { WarmDraw } from './program-warmer';
import { disposeWarmDraws, kitPieceWarm, pieceProgramKey, voxelGroundCasterWarm, voxelGroundWarm, voxelSurfaceWarm } from './voxel-warm';
import { ChunkKits, keptInstances, type KitDraw, type PieceRuns } from './voxel-chunk-kits';
import type { FarFineTexture } from './voxel-far-fine-shade';
import { VoxelFarView } from './voxel-far-mesh';
import { gridPhases, PHASE_CELLS } from './voxel-surface-projection';
import { AXIS_PROJECTION_LEVEL, voxelDrawPath } from './voxel-surface-path';
import { STATIC_CASTER_KEY, type StaticChangeSource, type StaticShadowRevision } from './shadow-casters';
import { disposeObjectTree } from './dispose';
import { VoxelGasDraws } from './voxel-gas-draw';
import { FluidHandover } from './voxel-fluid-handover';
import { VOXEL_LIQUID_KEY, VoxelLiquidDraws, type VoxelFluidLooks } from './voxel-liquid-draw';
import { geometryBytes } from './voxel-medium-geometry';
import { drawsFirstInstance } from './occlusion-instances-rule';
import { GROUND_RENDER_ORDER, VoxelGroundPool } from './voxel-ground-pool';
import { VoxelReliefDraw, type VoxelReliefStats } from './voxel-relief-draw';
import type { NearSurfaces, SurfaceBodies } from './voxel-relief-grid';
import { followOccludees, markOccludee, markOccludeeGroup } from './occludees';
import { markOwnMatrices } from './scene-matrices';
import { SEE_THROUGH_ROOM_DRAW_KEY } from './see-through';
import { markStaticDraw } from './static-draws';
import type { VoxelGridRenderer } from './voxel-grid-store';
import { placedGeometry, SectionedSurface, voxelSurfaceGeometry } from './voxel-surface-geometry';
import { FULL_PATH, VOXEL_PATTERNS, VOXEL_SURFACE_KEY, type VoxelMaterialLook, type VoxelSurface, type VoxelSurfaceObject } from './voxel-surface';
import type { FarLooks } from './voxel-far-palette';
import { heldDraw } from './quality-programs';

/** Stand-in colours, by material id (wrapping): earth, rock and building tones, so neighbouring ids read apart. */
const SWATCHES = [0x8a8f96, 0x7d7f84, 0x7a5a3c, 0x5f8f3e, 0xc8b47c, 0x4a78b8, 0x9a958c, 0xb0a48c, 0xa9a39a, 0x8b5a33, 0xd8d0c0, 0x9c4a3a, 0xb08850, 0xa0523c, 0x6d6a5f, 0x8c7a6b];

/** A material id's stand-in look: a swatch and a test pattern, both by id. */
export function voxelStandInLook(material: number): VoxelMaterialLook {
  return { colour: SWATCHES[material % SWATCHES.length]!, pattern: material % VOXEL_PATTERNS };
}

function tellDecalSurfaceAdded(surfaces: VoxelDecalSurfaces | null, m: THREE.Mesh): void {
  if (surfaces === null) return;
  m.updateWorldMatrix(true, false, true);
  surfaces.added(m);
}

/** What a chunk's (or node's) draw is made of: its joined sections' surfaces (with what each brought: one's can be put anew), pieces and shader grid (a join, or a batch's copy of one). */
export type VoxelChunkDraw = Pick<JoinedDraw, 'ground' | 'base' | 'relief' | 'instances' | 'solid' | 'materials' | 'boxes' | 'sections'> & { readonly liquid?: LiquidPart | null; readonly gas?: GasPart | null };

/** `mesh.userData[VOXEL_CHUNK_KEY]`: a voxel chunk's surface draw (its chunk's key). */
export const VOXEL_CHUNK_KEY = 'voxelChunk';

/**
 * The box (metres, the page's) round the land a view's near draws ({@link VoxelChunkView.nearObjects}) show, by its
 * tops: of the chunks (or nodes) over one another only the highest with a surface counts, so how deep the ground goes,
 * which a world's sides show, does not; empty: no surface is drawn.
 */
export function landTopsBox(near: readonly THREE.Object3D[]): THREE.Box3 {
  const tops = new Map<string, THREE.Box3>();
  for (const o of near)
    for (const c of o.children) {
      if (!(c instanceof THREE.Mesh) || c.userData[VOXEL_CHUNK_KEY] === undefined) continue;
      const g = c.geometry as THREE.BufferGeometry;
      if (g.boundingBox === null) g.computeBoundingBox();
      const box = g.boundingBox!.clone().applyMatrix4(c.matrixWorld);
      const column = `${o.position.x} ${o.position.z} ${c.userData['voxelLevel']}`;
      if (box.max.y > (tops.get(column)?.max.y ?? -Infinity)) tops.set(column, box);
    }
  const out = new THREE.Box3();
  for (const b of tops.values()) out.union(b);
  return out;
}

/** Where a view reports its static casters' changes: within a sphere (world metres), or anywhere. */
export type VoxelShadowChanges = Pick<StaticShadowRevision, 'changedWithin' | 'bump'>;

/** A draw whose materials are not known (none listed). */
const NO_MATERIALS = new Uint16Array(0);

/** Metres a draw's box sphere is grown by for its kit pieces reaching past its cells (a flush cut, a stagger, an eave). */
const DRAW_REACH_M = 1;

const meshBox = new THREE.Box3();

/**
 * The bounds of the meshes of `o` (itself, or its children: a chunk's surface and liquid) in its own frame,
 * written to `out`; false when it has none. Geometry boxes are made once and kept with the geometry.
 */
function meshBounds(o: THREE.Object3D, out: THREE.Box3): boolean {
  out.makeEmpty();
  const add = (m: THREE.Object3D, local: boolean): void => {
    const g = (m as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if ((m as THREE.Mesh).isMesh !== true || g === undefined || g.getAttribute('position') === undefined) return;
    if (g.boundingBox === null) g.computeBoundingBox();
    meshBox.copy(g.boundingBox!);
    if (local) meshBox.applyMatrix4(m.matrix);
    out.union(meshBox);
  };
  add(o, false);
  for (const c of o.children) add(c, true);
  return !out.isEmpty();
}

/** A view's reports of its static casters' changes. */
class DrawShadowReports {
  private readonly at = new THREE.Vector3();
  private readonly at2 = new THREE.Vector3();
  private readonly sphere = new THREE.Sphere();
  private readonly box = new THREE.Box3();
  private readonly meshes = new THREE.Box3();
  constructor(
    readonly to: VoxelShadowChanges,
    private readonly grid: ChunkGrid,
    private readonly origin: FloatingOrigin,
    private readonly root: THREE.Object3D,
  ) {}

  /**
   * A draw in the box of a node of `level` at `cell` (its corner, level-0 cells) was shown, replaced or taken away:
   * the static shadows within its sphere, and its box, are drawn again (both grown for the pieces reaching past it, in
   * the world). The box is what the key light's map tests: the bounds of `drawn` (the draw's own meshes, placed at the
   * corner) when given, else the node's whole box. A node's box is tens of metres tall, and the light's slant carries
   * its top far across the map: the ground's own bounds are what can cast there.
   */
  changed(cell: readonly number[], level: number, source: StaticChangeSource = level === 0 ? 'voxel chunk' : 'voxel node', drawn?: THREE.Object3D | null): void {
    const o = this.origin.origin;
    const half = (this.grid.edge * 2 ** level * VOXEL_SIZE_M) / 2;
    const b = this.box;
    b.min.set((cell[0]! - o.x) * VOXEL_SIZE_M, (cell[1]! - o.y) * VOXEL_SIZE_M, (cell[2]! - o.z) * VOXEL_SIZE_M);
    b.max.copy(b.min).addScalar(2 * half);
    const c = b.getCenter(this.at).applyMatrix4(this.root.matrixWorld);
    const corner = this.at2.copy(b.min);
    if (drawn != null && meshBounds(drawn, this.meshes)) b.copy(this.meshes).translate(corner);
    b.expandByScalar(DRAW_REACH_M).applyMatrix4(this.root.matrixWorld);
    this.to.changedWithin(c.x, c.y, c.z, half * Math.sqrt(3) + DRAW_REACH_M, source, b);
  }

  /** A chunk's draw took the place of one that shows the same outside the world's cells `c`: the static shadows round those alone are drawn again. */
  changedCells(c: CellBox): void {
    const o = this.origin.origin;
    const b = this.box;
    b.min.set(c.minX - o.x, c.minY - o.y, c.minZ - o.z).multiplyScalar(VOXEL_SIZE_M);
    b.max.set(c.maxX + 1 - o.x, c.maxY + 1 - o.y, c.maxZ + 1 - o.z).multiplyScalar(VOXEL_SIZE_M);
    b.expandByScalar(DRAW_REACH_M).applyMatrix4(this.root.matrixWorld);
    const { center, radius } = b.getBoundingSphere(this.sphere);
    this.to.changedWithin(center.x, center.y, center.z, radius, 'voxel chunk', b);
  }
}

/** The level-0 chunks' surface meshes clipped decals may be cut from. */
function* levelZeroSurfaces(levels: ReadonlyArray<Map<number, ChunkDraw> | undefined>): Iterable<THREE.Mesh> {
  for (const d of levels[0]?.values() ?? []) if (d.decalSurface !== null) yield d.decalSurface;
}

/** A seam piece: positions in the finer level's steps from its origin (finer-level cells). */
export type VoxelSeamPiece = SeamPieceWire;

/** Scratch for the eye's place in a view's frame. */
const EYE_AT = new THREE.Vector3();

/** A drawn surface's place (world metres: the middle and the reach of its box), its materials and where in it their surfaces lie, one record for as long as it is drawn. */
interface DrawnMaterials {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
  materials: Uint16Array;
  boxes?: Uint8Array | undefined;
  readonly from?: number;
}

function drawnMaterials(edge: number, cell: readonly [number, number, number], level: number, materials: Uint16Array, boxes: Uint8Array | undefined): DrawnMaterials {
  const half = (edge << level) * VOXEL_SIZE_M * 0.5;
  // Nearer than half its size a coarser node is split (the level rings begin farther out), once its children are there.
  return { x: cell[0] * VOXEL_SIZE_M + half, y: cell[1] * VOXEL_SIZE_M + half, z: cell[2] * VOXEL_SIZE_M + half, radius: half * Math.sqrt(3), materials, boxes, ...(level > 0 ? { from: half } : {}) };
}

/** Whether `view` draws the surface of a chunk in full detail within `metres` of world point `at`, along both axes of the ground. */
export function drawsRound(view: Pick<VoxelChunkView, 'grid' | 'materialUses'>, at: readonly number[], metres: number): boolean {
  const half = view.grid.edge * VOXEL_SIZE_M * 0.5;
  // (A coarser level's surfaces are twice as large at least.)
  const whole = half * Math.sqrt(3) * 1.5;
  return view.materialUses().some((u) => u.radius < whole && Math.abs(u.x - at[0]!) <= half + metres && Math.abs(u.z - at[2]!) <= half + metres);
}

export interface ChunkDraw extends KitDraw {
  readonly group: THREE.Group;
  /** What the object's surface passes the shader. */
  readonly surface: VoxelSurfaceObject;
  /** The object's grid region (null: none, its one solid entry is passed instead). */
  region: THREE.Vector3 | null;
  /** Its surface mesh when clipped decals may be cut from it (a level-0 chunk's), else null. */
  readonly decalSurface: THREE.Mesh | null;
  /** Its surface mesh (null: none), whose program follows its grid ({@link voxelDrawPath}). */
  readonly mesh: THREE.Mesh | null;
  /** What each of its sections brought to {@link mesh} (null: they cannot be told apart), and the places those have in it once one of them was put anew. */
  readonly sections: Uint32Array | null;
  places: SectionedSurface | null;
  /** A level-0 chunk's bodies in {@link mesh} (null: it has none): the chunk, and their faces as patches where they have come. */
  readonly bodies: SurfaceBodies | null;
  /** The pictures (bits by their numbers) that do not show it: another view's part of the near field alone holds it (voxel-near-parts.ts). */
  leftOut: number;
  /** Where its surface is and the material ids its grid holds (what the material pool asks texture sets for; none: unknown or none). */
  readonly use: DrawnMaterials;
  /** Its liquid faces' mesh (a level-0 chunk's; null: none) and its liquid part (the runs the eye is looked up in), replaced alone when only the liquid part changes. */
  liquid: THREE.Mesh | null;
  liquidPart: LiquidPart | null;
  /** Its gas part (a level-0 chunk's; null: none): what fog's density window reads, replaced alone when only the gas part changes. */
  gasPart: GasPart | null;
  /** The kits its pieces are drawn from (undefined: a cell's material changed since, and a piece keeps its kit until its chunk is derived again). */
  kits: VoxelKitSet | null | undefined;
}

/** A chunk's (or node's) draw made and not shown yet ({@link VoxelChunkView.prepare}); `draw` null: nothing to draw, its commit removes the chunk. */
export interface VoxelPreparedDraw {
  readonly cx: number;
  readonly cy: number;
  readonly cz: number;
  readonly level: number;
  readonly key: number;
  readonly draw: ChunkDraw | null;
  readonly runs: PieceRuns;
  /** The kits its pieces were made from. */
  readonly kits: VoxelKitSet | null;
}

/** What the view tells of the surfaces clipped decals may be cut from (the scene's clipped decals). */
export type VoxelDecalSurfaces = Pick<SurfaceListener, 'added' | 'removed' | 'moved'>;

interface SeamDraw {
  readonly mesh: THREE.Mesh;
  /** The coarse node's corner, level-0 cells. */
  readonly cell: readonly [number, number, number];
  readonly level: number;
  /** The coarse node and the face. */
  readonly node: readonly [number, number, number, number];
  readonly triangles: number;
  readonly bytes: number;
}

/** The faces of a node: a seam lies on each at most. */
const NODE_FACES = 6;

/** A seam's key: the coarse node and its face. */
const seamId = (level: number, nx: number, ny: number, nz: number, face: number): string => `${level},${nx},${ny},${nz},${face}`;

/** The seams on a node's faces are shaded from what is drawn of it: that is another draw, or has other values, from now on. */
function touchSeams(near: NearSurfaces | null, seams: ReadonlyMap<string, SeamDraw>, level: number, nx: number, ny: number, nz: number): void {
  if (near === null || seams.size === 0) return;
  for (let face = 0; face < NODE_FACES; face++) {
    const s = seams.get(seamId(level, nx, ny, nz, face));
    if (s !== undefined) near.touch(s.mesh);
  }
}

/** Shader values for a seam whose coarse node is not drawn (it left first; its seam goes with the next batch): one entry, all air. */
const NO_SURFACE: VoxelSurfaceObject = { slot: new THREE.Vector4(0, 0, 0, 0), phase: new THREE.Vector3(), slopePhase: new THREE.Vector3(), slope5Phase: new THREE.Vector3(), cellMetres: VOXEL_SIZE_M };

export interface VoxelChunkViewOptions {
  /** The storage chunks' grid (32³). */
  readonly grid: ChunkGrid;
  readonly origin: FloatingOrigin;
  /** The surface material and its grid store (a grid side of the chunk's: edge + 2 · border). */
  readonly surface: VoxelSurface;
  readonly renderer: VoxelGridRenderer;
  /** Kit pieces' meshes (the world's piece table and kits); absent: kit pieces are not drawn ({@link VoxelChunkView.setKits}). */
  readonly kits?: VoxelKitSet | null;
  /** Surfaces and pieces cast and receive shadows (default false; with {@link staticShadows} they do whatever this says). */
  readonly shadows?: boolean;
  /** Each draw's program follows its grid and level ({@link voxelDrawPath}; default true; false: every draw the full program). */
  readonly fastPaths?: boolean;
  /**
   * Surfaces (chunks, mip nodes, seams) and kit pieces cast and receive as static casters (the key light's cached
   * map, the shadow atlas's tiles kept until a change reaches them), and every draw shown, replaced or taken away is
   * reported here where it stands (its box's sphere, world metres) or, for a change everywhere, with null.
   */
  readonly staticShadows?: VoxelShadowChanges | null;
  /** Whether the far bricks draw as a visibility pass and one shade on WebGPU (default on; `VoxelFarViewOptions.visibility`). */
  readonly farVisibility?: boolean;
  /** Whether a chunk that comes or goes at the near field's edge dissolves into the far field's look of it (voxel-near-fades.ts; default false: it changes between two frames). */
  readonly fade?: boolean;
  /** Where the far field's visibility feedback goes (`VoxelFarViewOptions.onSeen`; absent: none is made). */
  readonly onFarSeen?: (seen: FarSeenWire) => void;
  /** What fine far bricks read of the texture sets (default `full`; voxel-far-fine-shade.ts). */
  readonly fineTexture?: FarFineTexture;
  /** Fine far nodes cannot be built here (WebGL 2; voxel-far-mesh.ts `onFineUnavailable`). */
  readonly onFineUnavailable?: () => void;
  /** Every material's far glow as of now (`VoxelFarViewOptions.glows`; absent: nothing glows far off). */
  readonly farGlows?: () => FarGlowPalette;
  /** The looks the far bricks' provisional colours read before their first palette is drawn (voxel-far-palette.ts). */
  readonly farLooks?: FarLooks;
  /**
   * A structure grid's view: its kit pieces go into its world's view's batches, turned and moved to where the view's
   * root stands (the grid's place and yaw, set before its first draw), so the grids' pieces take no draws of their
   * own; the view never disposes them.
   */
  readonly sharedPieces?: VoxelPieceBatches;
  /** A structure grid's view: its world's surfaces drawn together, whose nearest the grid's are carved with (null or absent: they are not). */
  readonly sharedGround?: VoxelGroundPool | null;
  /** Whether the depth of the near surfaces drawn as one goes before all else of a picture (voxel-ground-depth.ts; default on). */
  readonly groundDepth?: boolean;
  /** A structure grid's view: told when a chunk's gas arrived, changed or left (its world's view draws the grid's gas in its window). */
  readonly gasChanged?: (cx: number, cy: number, cz: number) => void;
  /** Draw the chunks' liquid parts (default true; false: a comparison of what drawing them costs). */
  readonly liquid?: boolean;
  /** The page's liquid programs (shared by its views; absent: the view's own, with a still clock). */
  readonly fluids?: VoxelFluidLooks | null;
  /** Draw the chunks' gas parts (default true; false: a comparison of what drawing them costs). */
  readonly gas?: boolean;
}

/** Scratch for the window's corners in world metres. */

/** The level-0 cell at the lowest corner of node (nx, ny, nz) of a level. */
function levelZeroCell(grid: ChunkGrid, level: number, nx: number, ny: number, nz: number): [number, number, number] {
  const s = 2 ** level;
  return [chunkOrigin(grid, nx) * s, chunkOrigin(grid, ny) * s, chunkOrigin(grid, nz) * s];
}

/** Every program a near surface that draws alone takes: one a path (`fastPaths`), or the one that does all. */
function surfacePrograms(s: VoxelSurface, fastPaths: boolean): THREE.Material[] {
  return fastPaths ? [1, 2].flatMap((n) => (['axis', 'blend'] as const).map((projection) => s.materialFor({ materials: n as 1 | 2, projection }))) : [s.material];
}

/** A draw's shader data: the grid's one solid entry, or -1 with the entries in the view's {@link VoxelChunkView.cells}; and the materials it holds (absent: as before), with where in it. */
interface ShaderDataNow {
  readonly solid: number;
  readonly materials?: Uint16Array | undefined;
  readonly boxes?: Uint8Array | undefined;
}

/** What of the near field shows: all of it, unless it is hidden, or some of its draw rings are (a GPU measurement read by pass, or by ring). */
class ShownRings {
  near = true;
  readonly hidden = { level0: false, meshRings: false, pieces: false };

  /** Whether the chunks (`level` 0), a coarser level's nodes with their seams, or the kit pieces show. */
  shows(level: number | 'pieces'): boolean {
    return this.near && !this.hidden[level === 'pieces' ? level : level === 0 ? 'level0' : 'meshRings'];
  }
}

/** Stands a still object at the world's cell `cell`. */
function placeAt(o3: THREE.Object3D, cell: readonly number[], { origin: o }: FloatingOrigin): void {
  o3.position.set((cell[0]! - o.x) * VOXEL_SIZE_M, (cell[1]! - o.y) * VOXEL_SIZE_M, (cell[2]! - o.z) * VOXEL_SIZE_M);
  // Still objects keep their matrices (no per-frame matrix work): made here, when set and after a re-base.
  o3.updateMatrix();
}

/** Every drawn chunk, mip node and seam of a voxel world, in one scene group. */
export class VoxelChunkView {
  /** Held for a quality change's programs (quality-programs.ts): every draw below is built before the present. */
  readonly root = heldDraw(new THREE.Group());
  /** The surfaces raycasts hit (picking a cell to edit): level-0 chunks only, the cells an edit names. */
  readonly pickable: THREE.Object3D[] = [];
  /** A join writes a chunk's shader grid entries here; the upload reads them. */
  readonly cells: Uint16Array;
  /** Drawn objects by level, by key within the level. */
  private readonly levels: Array<Map<number, ChunkDraw>> = [];
  private readonly usesCache: { readonly list: DrawnMaterials[]; dirty: boolean } = { list: [], dirty: true };
  private readonly seams = new Map<string, SeamDraw>();
  /** The kit pieces of every chunk, drawn per kind across them (a structure grid's: its world's, not under its root). */
  readonly pieces: VoxelPieceBatches;
  /** The far field's draws (voxel-far-mesh.ts): past the near rings, under them. */
  readonly far: VoxelFarView;
  /** The near surfaces drawn together (null: a structure grid's view, or a device that cannot: each draws alone). */
  readonly ground: VoxelGroundPool | null;
  /** Who is told of the near surfaces: that, or for a structure grid's view what has them carved with its world's (null: no one). */
  private readonly near: NearSurfaces | null;
  /** What carves the nearest of them (null: nothing asked for it yet; a structure grid's: its world's does). */
  private relief: VoxelReliefDraw | null = null;
  /** The near water's hand-over to the far water (null: the view draws no far water). */
  readonly handover: FluidHandover | null;
  /** The near draws in the pictures that show the world. A seam goes with its coarser node. */
  readonly shown: NearShown;
  /** Which draws of the near field (everything under {@link root} but the far field) show; one added while its ring is hidden comes hidden. */
  private readonly rings = new ShownRings();
  /** The kit set and each draw's kit pieces in the piece draws (voxel-chunk-kits.ts). */
  private readonly kitPieces: ChunkKits;
  /** Told when kit meshes arrived (or the kits changed) and the pieces that waited were built: the draws' bytes changed, for the stream budget. */
  rebuilt: (() => void) | null = null;
  readonly grid: ChunkGrid;
  private readonly origin: FloatingOrigin;
  private readonly shading: VoxelSurface;
  private readonly renderer: VoxelGridRenderer;
  private readonly shadows: boolean;
  private readonly fastPaths: boolean;
  private readonly statics: DrawShadowReports | null;
  /** Triangles drawn (seams included), and of them the seams'. */
  triangles = 0;
  /** Vertices of the chunk and node surfaces drawn (seams not counted). */
  vertices = 0;
  seamTriangles = 0;
  /** The chunks' liquid meshes (their triangles not in {@link triangles}). */
  readonly liquids: VoxelLiquidDraws;
  /** The chunks' gas meshes and the eye's layer (their triangles not in {@link triangles}). */
  readonly gases: VoxelGasDraws;
  /** Objects whose meshes were built (chunks and nodes), and shader grids uploaded or set (one solid entry). */
  meshBuilds = 0;
  shaderSets = 0;
  /** ms to upload one grid. */
  readonly uploadMs = new SampleRing();
  /** The decal layers every draw is in (undefined: every layer), and who hears of the chunks' surfaces. */
  private readonly decals: { layers: number | undefined; surfaces: VoxelDecalSurfaces | null } = { layers: undefined, surfaces: null };
  /**
   * Where its draws' programs are built ahead ({@link warm}; null: not asked), and those of what near surfaces are drawn
   * with together (`near`; `shared`: handed), the surface programs handed, the piece keys drawn or handed, the far draws'
   * sink and keys, and whether it was disposed.
   */
  private readonly warming: { sink: ((d: WarmDraw) => void) | null; near: ((d: WarmDraw) => void) | null; shared: boolean; readonly built: Set<string>; readonly pieceKeys: Set<string>; far: { readonly sink: (d: WarmDraw) => void; readonly built: Set<string> } | null; disposed: boolean } = { sink: null, near: null, shared: false, built: new Set(), pieceKeys: new Set(), far: null, disposed: false };

  constructor(opts: VoxelChunkViewOptions) {
    this.grid = opts.grid;
    this.origin = opts.origin;
    this.shading = opts.surface;
    this.renderer = opts.renderer;
    this.statics = opts.staticShadows == null ? null : new DrawShadowReports(opts.staticShadows, opts.grid, opts.origin, this.root);
    this.shadows = opts.shadows === true || this.statics !== null;
    this.fastPaths = opts.fastPaths !== false;
    // The eyes look chunks up wherever the camera is: past the world's box (the world map's camera) there is none.
    const levelZeroAt = (cx: number, cy: number, cz: number): ChunkDraw | undefined => {
      const key = chunkKeyOrNone(this.grid, cx, cy, cz);
      return key < 0 ? undefined : this.levels[0]?.get(key);
    };
    this.shown = new NearShown(opts.grid.edge, () => this.far.cover, () => {
      const { shown } = this;
      for (const [level, map] of this.levels.entries()) {
        for (const m of map?.values() ?? []) {
          m.leftOut = shown.leftOut(m.cell, level);
          if (m.mesh !== null) hideInViews(m.mesh, m.leftOut);
          if (m.liquid !== null) this.liquids.leave(m.liquid, m.leftOut);
        }
      }
      for (const s of this.seams.values()) hideInViews(s.mesh, shown.leftOut(s.cell, s.level));
      this.near?.listAgain();
    }, {
      has: (at) => this.far.nodes > 0 && levelZeroAt(...at) !== undefined,
      // What lies under a liquid would show through it. (Gas is drawn by its window, not by the chunk.)
      whole: (at) => (levelZeroAt(...at)?.liquidPart ?? null) !== null,
      remove: (chunks) => this.inBatch(() => {
        for (const at of chunks) this.remove(...at);
      }),
    });
    this.liquids = new VoxelLiquidDraws(opts.fluids ?? null, this.shadows, opts.liquid !== false, levelZeroAt, (mesh) => this.warming.sink?.(awaitedWarmDraw('first-draw', mesh, () => undefined)), () => this.shown.parts.empty);
    this.gases = new VoxelGasDraws({ surface: opts.surface, grid: opts.grid, origin: opts.origin, root: this.root, drawn: opts.gas !== false, find: levelZeroAt, ...(opts.gasChanged !== undefined ? { onChanged: opts.gasChanged } : {}) });
    this.cells = new Uint16Array(opts.surface.grids.layout.side ** 3);
    if (opts.sharedPieces !== undefined) this.pieces = opts.sharedPieces;
    else {
      this.pieces = new VoxelPieceBatches({ origin: opts.origin, shadows: this.shadows, staticCasters: this.statics !== null });
      this.root.add(this.pieces.root);
    }
    // Its chunk, node and seam surfaces are occlusion culling's draws, though they sit below this root.
    markOccludeeGroup(this.root);
    followOccludees(this.pieces.root);
    markOwnMatrices(this.root);
    this.ground = opts.sharedPieces === undefined && drawsFirstInstance(opts.renderer) ? new VoxelGroundPool(this.root, opts.surface, opts.groundDepth) : null;
    this.near = this.ground ?? opts.sharedGround?.grid(this.root) ?? null;
    this.far = new VoxelFarView({ warm: () => this.warming.far, parts: this.shown.parts, grid: opts.grid, origin: opts.origin, surface: opts.surface, renderer: opts.renderer, visibility: opts.farVisibility !== false, fade: opts.fade === true, ...(opts.onFarSeen !== undefined ? { onSeen: opts.onFarSeen } : {}), ...(opts.onFineUnavailable !== undefined ? { onFineUnavailable: opts.onFineUnavailable } : {}), ...(opts.fineTexture !== undefined ? { fineTexture: opts.fineTexture } : {}), ...(opts.farGlows !== undefined ? { glows: opts.farGlows } : {}), ...(opts.farLooks !== undefined ? { looks: opts.farLooks } : {}), ...(opts.fluids != null && opts.liquid !== false ? { liquids: opts.fluids, shadows: this.shadows } : {}), ...(opts.gas !== false ? { gasLook: (id: number) => this.gases.gasLook(id) } : {}) });
    this.root.add(this.far.root);
    const { liquids, far } = this;
    const farLiquid = far.media.liquid;
    this.handover = farLiquid === null ? null : new FluidHandover({ grid: opts.grid, origin: opts.origin, cover: far.cover, far: farLiquid, near: { drawn: liquids.drawnMeshes, band: liquids.band, rest: (mesh, pictures) => liquids.rest(mesh, pictures) } });
    const levels = this.levels;
    this.kitPieces = new ChunkKits({
      pieces: this.pieces,
      root: this.root,
      grid: opts.grid,
      shading: opts.surface,
      cells: this.cells,
      *draws() {
        for (const map of levels) yield* map?.values() ?? [];
      },
      rebuiltDraw: (m) => this.statics?.changed(m.cell, m.level, 'voxel pieces'),
      rebuilt: () => this.rebuilt?.(),
      kitsLoaded: () => this.warmKits(),
    });
    this.kitPieces.setKits(opts.kits ?? null);
  }

  /** Piece instances drawn (every chunk's), and the draws they take (one a kind across the chunks; none of a grid's own, its world's carry them). */
  get instances(): number {
    if (this.pieces.root.parent === this.root) return this.pieces.instances;
    let n = 0;
    for (const map of this.levels) for (const m of map?.values() ?? []) n += this.pieces.countOf(m);
    return n;
  }

  get pieceDraws(): number {
    return this.pieces.root.parent === this.root ? this.pieces.draws : 0;
  }

  /** Piece instances a chunk (or a node of `level`) draws. */
  piecesOf(cx: number, cy: number, cz: number, level = 0): number {
    const m = this.levels[level]?.get(chunkKey(this.grid, cx, cy, cz));
    return m === undefined ? 0 : this.pieces.countOf(m);
  }

  /** The kit pieces drawn now (null: none). */
  get kits(): VoxelKitSet | null {
    return this.kitPieces.set;
  }

  /**
   * Draws kit pieces from `set` from now on (a world's piece table changed:
   * its streamer derives again what the change touches, and those draws come
   * with the new pieces). Drawn chunks keep the pieces they were built with,
   * but those that waited for meshes are built again now, and whenever the
   * set's meshes finish loading. The surface's crack textures follow the
   * set's kits (a kit's own once it has loaded, else the engine's).
   */
  setKits(set: VoxelKitSet | null): void {
    this.kitPieces.setKits(set);
    this.warmKits();
  }

  /**
   * Hand what this view will draw to `sink` (the program warmer) now, before its chunks arrive: its surfaces in each
   * pass once, and its kits' pieces (again whenever {@link setKits} or {@link warmKits} finds pieces not handed yet).
   * `carving`: only what carving needs, once there is something to carve; the rest is built at its first draw.
   */
  warm(sink: (d: WarmDraw) => void, carving = false): void {
    const w = this.warming;
    if (w.near !== null) return;
    w.near = sink;
    if (carving) return this.warmNear();
    w.sink = sink;
    for (const d of voxelSurfaceWarm({ root: this.root, materials: surfacePrograms(this.shading, this.fastPaths), shadows: this.shadows, surface: this.shading.objectValues() }, w.built, () => !w.disposed)) sink(d);
    this.warmNear();
    w.far = { sink, built: new Set() };
    this.warmKits();
  }

  /** Hand what near surfaces are drawn with together (with everything, or as there is something to carve), and what carves them. */
  private warmNear(): void {
    const { ground, relief, warming: w } = this;
    const { near } = w;
    if (ground === null || near === null || (w.sink === null && relief === null)) return;
    const hand = (materials: readonly THREE.Material[], ready: () => void, geometry?: THREE.BufferGeometry): void => near(voxelGroundWarm(this.root, materials, this.shadows, () => !w.disposed, ready, geometry));
    if (!w.shared) {
      hand(surfacePrograms(this.shading, this.fastPaths).map((m) => this.shading.pooledFor(m)!), () => (ground.ready = true));
      if (ground.depthWanted) near(voxelGroundWarm(this.root, [this.shading.groundDepth], false, () => !w.disposed, () => ground.depthFirst()));
      if (this.shadows) near(voxelGroundCasterWarm(this.root, this.shading.groundCaster, () => !w.disposed, () => ground.castTogether(this.statics !== null)));
    }
    w.shared = true;
    if (relief !== null) hand([relief.material], () => (relief.built = true), relief.warmGeometry);
  }

  /** The near bodies are carved to their materials' heights as `s` says from now on (`NO_RELIEF`: drawn flat). */
  setRelief(s: ReliefSettings): void {
    const { ground } = this;
    // The patterns and the flat colour of a debug surface have no heights, and a view that pools nothing hands nothing over.
    if (ground === null || !this.shading.textured) return;
    if (this.relief === null) {
      if (s.n === 0 || s.radius === 0) return;
      this.relief = new VoxelReliefDraw(this.root, this.shading, this.shadows, GROUND_RENDER_ORDER);
      ground.carveWith(this.relief);
      this.warmNear();
    }
    if (this.relief.set(s)) ground.recarve();
  }

  /** What is carved now (null: nothing ever was). */
  reliefStats(): VoxelReliefStats | null {
    return this.relief?.stats() ?? null;
  }

  /** The triangles it took in the last frame ({@link VoxelReliefDraw.triangles}). */
  async reliefTriangles(renderer: WebGPURenderer): Promise<number> {
    return this.relief?.triangles(renderer) ?? 0;
  }

  /** The kits' pieces not drawn nor handed yet, to the warmer {@link warm} was given (kit meshes arrived). */
  warmKits(): void {
    const set = this.kitPieces.set;
    const w = this.warming;
    if (w.sink === null || set === null || this.pieces.root.parent !== this.root) return;
    for (const k of this.pieces.drawnKinds()) w.pieceKeys.add(pieceProgramKey(k));
    // In their cells' tint, as every piece is drawn.
    const kinds = [...set.kinds()].map((k) => ({ geometry: k.geometry, material: this.shading.pieceTint.of(k.material) }));
    const d = kitPieceWarm(kinds, w.pieceKeys, this.pieces.root, this.shadows, () => !w.disposed);
    if (d !== null) w.sink(d);
  }

  /** Every draw (pieces and seams included) is in decal layers `mask` from now on (undefined: every layer). */
  setDecalLayers(mask: number | undefined): void {
    if (mask === this.decals.layers) return;
    this.decals.layers = mask;
    applyObjectDecalLayers(this.root, mask);
    this.ground?.decalLayersSet();
    this.pieces.setDecalLayers(mask);
    // A clipped decal reads its surfaces' layers when it cuts: each surface comes again, so the decals over it look again.
    for (const m of levelZeroSurfaces(this.levels)) {
      this.decals.surfaces?.removed(m);
      this.decals.surfaces?.added(m);
    }
  }

  /** Tell `l` of every level-0 chunk's surface as it comes, goes and moves from now on (null: no one); the drawn ones come now. */
  setDecalSurfaces(l: VoxelDecalSurfaces | null): void {
    if (l === this.decals.surfaces) return;
    for (const m of levelZeroSurfaces(this.levels)) this.decals.surfaces?.removed(m);
    this.decals.surfaces = l;
    for (const m of levelZeroSurfaces(this.levels)) tellDecalSurfaceAdded(this.decals.surfaces, m);
  }

  /**
   * The root was moved or turned (a structure grid's object moved): the surfaces follow under it as they are; kit
   * pieces drawn in another view's batches had their copies placed through the old place, so each drawn chunk's are
   * placed again from the instances it keeps (no voxel read, nothing derived); the static shadows are drawn again
   * and clipped decals cut again where the surfaces stand now.
   */
  placed(): void {
    this.root.updateMatrixWorld(true);
    if (this.pieces.root.parent !== this.root) {
      for (const map of this.levels) for (const m of map?.values() ?? []) if (m.instances.count > 0) this.kitPieces.give(m, this.kitPieces.runs(m));
      this.kitPieces.flush();
    }
    this.near?.touch();
    this.statics?.to.bump();
    for (const m of levelZeroSurfaces(this.levels)) {
      m.updateWorldMatrix(true, false, true);
      this.decals.surfaces?.moved(m);
    }
    this.rebuilt?.();
  }

  /** Applies `f` (a batch's changes) with the piece draws written once, after it. */
  inBatch<T>(f: () => T): T {
    return this.kitPieces.inBatch(f);
  }

  /** Level-0 chunks' GPU bytes now (`[cx, cy, cz, bytes]` repeated), as a batch reports them. */
  chunkBytes(): number[] {
    const out: number[] = [];
    const e = this.grid.edge;
    for (const m of this.levels[0]?.values() ?? []) out.push(m.cell[0] / e, m.cell[1] / e, m.cell[2] / e, m.bytes);
    return out;
  }

  /** Objects drawing with a grid region. */
  get regions(): number {
    return this.shading.grids.count;
  }

  /** Chunks and nodes drawn (every level). */
  get count(): number {
    let n = 0;
    for (const m of this.levels) n += m?.size ?? 0;
    return n;
  }

  /** Objects drawn per level (index: the level). */
  levelCounts(): number[] {
    return Array.from({ length: this.levels.length }, (_, l) => this.levels[l]?.size ?? 0);
  }

  /** Seams drawn. */
  get seamCount(): number {
    return this.seams.size;
  }

  /** GPU bytes of the mip nodes (level 1 and up: meshes and grid regions) and the seams drawn. */
  coarseBytes(): number {
    let n = 0;
    for (let l = 1; l < this.levels.length; l++) for (const m of this.levels[l]?.values() ?? []) n += m.bytes;
    for (const s of this.seams.values()) n += s.bytes;
    return n;
  }

  /** Whether a chunk (or a node of `level`) is drawn. */
  has(cx: number, cy: number, cz: number, level = 0): boolean {
    return this.levels[level]?.has(chunkKey(this.grid, cx, cy, cz)) ?? false;
  }

  /**
   * The liquid at a world point (the eye) from the drawn chunks' runs: whether it is in it (else within a few cells
   * over it), its voxel id and its surface's world height; null: no liquid holds it or lies just under it.
   */
  liquidEye(world: THREE.Vector3): { inside: boolean; material: number; surfaceY: number } | null {
    const p = this.root.worldToLocal(EYE_AT.copy(world));
    const o = this.origin.origin;
    const a = this.liquids.eyeAt(this.grid.edge, p.x / VOXEL_SIZE_M + o.x, p.y / VOXEL_SIZE_M + o.y, p.z / VOXEL_SIZE_M + o.z);
    if (a === null) return null;
    const s = this.root.localToWorld(EYE_AT.set(p.x, (a.surface - o.y) * VOXEL_SIZE_M, p.z));
    return { inside: a.inside, material: a.material, surfaceY: s.y };
  }

  /** After a floating-origin re-base: every object's 32-bit position again, from its integer cell. */
  rebase(): void {
    for (const m of this.levels) if (m !== undefined) for (const d of m.values()) placeAt(d.group, d.cell, this.origin);
    for (const s of this.seams.values()) placeAt(s.mesh, s.cell, this.origin);
    this.near?.touch();
    this.pieces.rebase();
    this.far.rebase();
    for (const m of levelZeroSurfaces(this.levels)) {
      m.updateWorldMatrix(true, false, true);
      this.decals.surfaces?.moved(m);
    }
  }

  /**
   * Replaces a chunk's draw (or, with `level` ≥ 1, a mip node's) with its
   * joined sections' (null: nothing to draw, it is removed); the shader
   * grid's entries are read from {@link cells} when the draw has no solid
   * entry. Returns the bytes it holds (meshes and grid).
   */
  set(cx: number, cy: number, cz: number, d: VoxelChunkDraw | null, level = 0): number {
    if (d === null) {
      this.remove(cx, cy, cz, level);
      return 0;
    }
    return this.commit(this.prepare(cx, cy, cz, d, level));
  }

  /**
   * Builds a chunk's (or node's) draw without showing it: its meshes, its
   * kit pieces' instance data and its shader grid (uploaded into a region of
   * its own, so the draw it replaces keeps reading its old one) are made,
   * nothing drawn changes until {@link commit}. The shader grid is read from
   * {@link cells} now. What a draw costs to make is here; showing it is
   * cheap, so a swap's draws can be made over several frames and shown in
   * one ({@link VoxelBatchStage}).
   */
  prepare(cx: number, cy: number, cz: number, d: VoxelChunkDraw, level = 0): VoxelPreparedDraw {
    const key = chunkKey(this.grid, cx, cy, cz);
    const group = new THREE.Group();
    group.name = level === 0 ? `voxel-chunk ${cx},${cy},${cz}` : `voxel-node ${level}:${cx},${cy},${cz}`;
    group.matrixAutoUpdate = false;
    let bytes = 0;
    const cellM = mipCellMetres(level);
    const surface = this.shading.objectValues(cellM);
    const cell = levelZeroCell(this.grid, level, cx, cy, cz);
    gridPhases(cell, VOXEL_SIZE_M, PHASE_CELLS, surface.phase, surface.slopePhase, surface.slope5Phase);
    const geo = voxelSurfaceGeometry([d.ground, d.base], cellM);
    let decalSurface: THREE.Mesh | null = null;
    let surfaceMesh: THREE.Mesh | null = null;
    if (geo !== null) {
      const mesh = new THREE.Mesh(geo, this.shading.material);
      surfaceMesh = mesh;
      // Culled whole on the GPU (a row of occlusion culling's table) like any other draw of the scene.
      markOccludee(mesh, 'single');
      mesh.matrixAutoUpdate = false;
      markStaticDraw(mesh, true);
      mesh.castShadow = mesh.receiveShadow = this.shadows;
      castStatic(this.statics, mesh);
      mesh.userData[VOXEL_CHUNK_KEY] = key;
      mesh.userData['voxelLevel'] = level;
      // A room's walls and roof: while a see-through subject stands in a room, it thins or is cut only round that room.
      mesh.userData[SEE_THROUGH_ROOM_DRAW_KEY] = true;
      mesh.userData[VOXEL_SURFACE_KEY] = surface;
      if (this.decals.layers !== undefined) mesh.userData[DECAL_LAYERS_KEY] = this.decals.layers;
      if (level === 0) {
        mesh.userData[DECAL_SURFACE_KEY] = true;
        decalSurface = mesh;
      }
      group.add(mesh);
      bytes += geometryBytes(geo);
    }
    const liquid = level === 0 ? this.liquids.mesh(d.liquid) : null;
    if (liquid !== null) {
      group.add(liquid);
      bytes += geometryBytes(liquid.geometry);
    }
    const gasPart = level === 0 ? this.gases.kept(d.gas) : null;
    const liquidPart = level === 0 ? this.liquids.kept(d.liquid) : null;
    const kept = keptInstances(d.instances, this.kitPieces.entriesOf(d.solid));
    const m: ChunkDraw = { group, cell, level, bytes, surface, region: null, instances: kept.instances, materials: kept.materials, wet: kept.wet, pieceBytes: 0, cellMetres: cellM, waiting: false, decalSurface, mesh: surfaceMesh, sections: surfaceMesh === null ? null : (d.sections ?? null), places: null, bodies: level === 0 && d.base.indices.length > 0 ? { at: [cx, cy, cz], part: d.relief ?? null } : null, leftOut: 0, use: drawnMaterials(this.grid.edge, cell, level, d.materials ?? NO_MATERIALS, d.boxes), liquid, liquidPart, gasPart, kits: undefined };
    const runs = this.kitPieces.runs(m);
    // Gas (drawn by the march, from the parts) or liquid with no face to draw still keeps its chunk's draw.
    const empty = group.children.length === 0 && runs.instances === 0 && !runs.waiting && gasPart === null && liquidPart === null;
    // The grid goes into a region of its own now; the draw it replaces is shown with its old one until the commit.
    if (!empty) this.applyShader(m, d.solid);
    return { cx, cy, cz, level, key, draw: empty ? null : m, runs, kits: this.kitPieces.set };
  }

  /**
   * Shows a prepared draw in place of what the chunk (or node) draws now
   * (an empty one removes it); returns the bytes it holds. A draw prepared
   * before the view's kits changed has its pieces built again from the kits
   * now, as do pieces that were waiting for meshes. `within`: the world's
   * cells outside which it shows what the one it replaces did, so the
   * static shadows elsewhere stand (pieces of other kits may stand anywhere
   * in the chunk: then they do not).
   */
  commit(p: VoxelPreparedDraw, within?: CellBox): number {
    const m = p.draw;
    const was = this.levels[p.level]?.get(p.key);
    const { set } = this.kitPieces;
    const runs = m === null || (p.kits === set && !p.runs.waiting) ? p.runs : this.kitPieces.runs(m);
    const there = m !== null && was !== undefined && was.kits === set && !was.waiting && !runs.waiting ? within : undefined;
    this.remove(p.cx, p.cy, p.cz, p.level, there === undefined);
    this.meshBuilds++;
    if (m === null) return 0;
    if (m.mesh !== null) {
      const geo = m.mesh.geometry;
      if (p.level === 0) this.pickable.push(m.mesh);
      this.triangles += (geo.index?.count ?? 0) / 3;
      this.vertices += geo.getAttribute('position').count;
    }
    m.leftOut = this.shown.leftOut(m.cell, m.level);
    if (m.mesh !== null) hideInViews(m.mesh, m.leftOut);
    this.liquids.shown(m.liquid, m.leftOut);
    if (m.gasPart !== null) this.gases.changed(p.cx, p.cy, p.cz);
    this.kitPieces.give(m, runs);
    m.kits = set;
    placeAt(m.group, m.cell, this.origin);
    m.group.visible = this.rings.shows(m.level);
    this.root.add(m.group);
    m.group.updateMatrixWorld(true);
    // A draw it replaced was reported as it went, unless the two differ in one place: then that is.
    if (there !== undefined) this.statics?.changedCells(there);
    else this.statics?.changed(m.cell, m.level, undefined, m.group);
    if (m.mesh !== null) this.near?.add(m.mesh, m.bodies);
    if (m.decalSurface !== null) tellDecalSurfaceAdded(this.decals.surfaces, m.decalSurface);
    let map = this.levels[p.level];
    if (map === undefined) {
      for (let l = this.levels.length; l <= p.level; l++) this.levels[l] = new Map();
      map = this.levels[p.level]!;
    }
    map.set(p.key, m);
    touchSeams(this.near, this.seams, p.level, p.cx, p.cy, p.cz);
    this.usesCache.dirty = true;
    this.kitPieces.flush();
    return m.bytes;
  }

  /** Lets go of a prepared draw that will not be shown (its world closed): its grid region and meshes. */
  discard(p: VoxelPreparedDraw): void {
    const m = p.draw;
    if (m === null) return;
    if (m.region !== null) this.shading.grids.release(m.region);
    for (const c of m.group.children) if (c instanceof THREE.Mesh) (c.geometry as THREE.BufferGeometry).dispose();
    disposeObjectTree(m.group);
  }

  /**
   * Gives a drawn chunk's (or node's) surface its new shader data (a
   * material or wetness change): its grid region uploaded again from
   * {@link cells}, or its one solid entry passed; no mesh is touched.
   * Returns its bytes now (0: not drawn).
   */
  setShader(cx: number, cy: number, cz: number, solid: number, level = 0, materials?: Uint16Array, boxes?: Uint8Array): number {
    const m = this.levels[level]?.get(chunkKey(this.grid, cx, cy, cz));
    if (m === undefined) return 0;
    this.repaint(m, cx, cy, cz, { solid, materials, boxes }, false);
    return m.bytes;
  }

  /**
   * A drawn chunk was derived again, and all that came out another of its draw is this: some of its sections' surfaces
   * (the draw came with its `sections`), which take the place of what it draws of those, and its shader data (`shader`:
   * the solid entry, or -1 with the entries in {@link cells}, and the materials it holds). Its pieces stand where they
   * did, of the kits the materials name now. `within`: the world's cells its surfaces are drawn otherwise in. Returns
   * the bytes it holds (0: it is not drawn).
   */
  setSurfaces(cx: number, cy: number, cz: number, surfaces: readonly SectionSurface[], shader?: ShaderDataNow, within?: CellBox): number {
    const m = this.levels[0]?.get(chunkKey(this.grid, cx, cy, cz));
    if (m === undefined) return 0;
    if (surfaces.length > 0) this.putSurfaces(m, surfaces);
    // (Pieces of other kits may stand anywhere in the chunk.)
    const elsewhere = shader !== undefined && this.repaint(m, cx, cy, cz, shader, true);
    if (within === undefined || elsewhere) this.statics?.changed(m.cell, m.level, undefined, m.group);
    else if (surfaces.length > 0) this.statics?.changedCells(within);
    return m.bytes;
  }

  /** Draws `surfaces` in place of what a chunk's mesh draws of their sections; nothing else of it, or of what draws it, is another. */
  private putSurfaces(m: ChunkDraw, surfaces: readonly SectionSurface[]): void {
    const { mesh } = m;
    if (mesh === null || m.sections === null) return;
    const was = mesh.geometry;
    const { boundingBox: box, boundingSphere: sphere } = was;
    const places = (m.places ??= new SectionedSurface(was, m.sections, m.cellMetres));
    const parts = places.put(surfaces);
    this.meshBuilds++;
    const now = places.geometry;
    if (now !== was) {
      this.triangles += (now.index!.count - was.index!.count) / 3;
      this.vertices += now.getAttribute('position').count - was.getAttribute('position').count;
      m.bytes += geometryBytes(now) - geometryBytes(was);
      mesh.geometry = now;
    }
    if (parts !== null) this.near?.wrote(mesh, parts);
    if (now !== was || now.boundingBox !== box || now.boundingSphere !== sphere) this.near?.touch(mesh);
    if (now !== was) was.dispose();
    if (m.decalSurface !== null && this.decals.surfaces !== null) {
      this.decals.surfaces.removed(mesh);
      tellDecalSurfaceAdded(this.decals.surfaces, mesh);
    }
  }

  /**
   * A draw, and the seams that lie on it, are shaded by `shader` from now on, and its pieces are as wet as that says.
   * Their kits stay, for a piece is of the kit its cell's material names when its chunk is derived: `derived`, they are
   * those the materials name now, and the answer is whether some are others.
   */
  private repaint(m: ChunkDraw, cx: number, cy: number, cz: number, { solid, materials: held, boxes }: ShaderDataNow, derived: boolean): boolean {
    if (held !== undefined) {
      m.use.materials = held;
      m.use.boxes = boxes;
      this.usesCache.dirty = true;
    }
    const { slot } = m.surface;
    const [x, y, z, w] = slot;
    const program = m.mesh?.material;
    this.applyShader(m, solid);
    // New entries in the place they had are read as they are: only another place, or another program, is told.
    if (slot.x !== x || slot.y !== y || slot.z !== z || slot.w !== w || m.mesh?.material !== program) {
      if (m.mesh !== null) this.near?.touch(m.mesh);
      touchSeams(this.near, this.seams, m.level, cx, cy, cz);
    }
    if (m.instances.count === 0) return false;
    const { kitPieces } = this;
    const { wet, materials } = keptInstances(m.instances, kitPieces.entriesOf(solid));
    const others = m.kits !== kitPieces.set || materials.some((v, k) => v !== m.materials[k]);
    if ((derived && others) || wet.some((v, k) => v !== m.wet[k])) kitPieces.wear(m, derived ? materials : m.materials, wet);
    m.kits = derived ? kitPieces.set : others ? undefined : m.kits;
    return derived && others;
  }

  /**
   * Cached list of each drawn surface's place and materials (chunks and nodes with a surface mesh), rebuilt only when
   * chunks commit, remove, or change material lists. What the material pool ranks by distance.
   */
  materialUses(): readonly Readonly<DrawnMaterials>[] {
    if (!this.usesCache.dirty) return this.usesCache.list;
    this.usesCache.dirty = false;
    const out = this.usesCache.list;
    out.length = 0;
    for (const level of this.levels) for (const m of level.values()) if (m.mesh !== null && m.use.materials.length > 0) out.push(m.use);
    return out;
  }

  /** Drawn surfaces (chunks, nodes and seams) by their program's name (diagnostics). */
  pathCounts(): Record<string, number> {
    const out: Record<string, number> = {};
    const add = (mesh: THREE.Mesh | null): void => {
      if (mesh === null) return;
      const name = (mesh.material as THREE.Material).name;
      out[name] = (out[name] ?? 0) + 1;
    };
    for (const level of this.levels) for (const m of level?.values() ?? []) add(m.mesh);
    for (const seam of this.seams.values()) add(seam.mesh);
    return out;
  }



  private applyShader(m: ChunkDraw, solid: number): void {
    this.shaderSets++;
    const grids = this.shading.grids;
    if (m.mesh !== null) {
      const path = this.fastPaths ? voxelDrawPath(solid >= 0 ? null : this.cells, solid, m.level) : FULL_PATH;
      m.mesh.material = this.shading.materialFor(path);
    }
    if (solid >= 0) {
      if (m.region !== null) {
        grids.release(m.region);
        m.region = null;
        m.bytes -= grids.regionBytes;
      }
      m.surface.slot.set(0, 0, 0, solid);
      return;
    }
    const t0 = performance.now();
    if (m.region === null) {
      m.region = grids.allocate(this.renderer);
      m.bytes += grids.regionBytes;
    }
    grids.upload(this.renderer, m.region, this.cells);
    m.surface.slot.set(m.region.x, m.region.y, m.region.z, -1);
    this.uploadMs.add(performance.now() - t0);
  }

  /** Stops drawing a chunk (unloaded, or nothing left to draw), or a node of `level`; `told`: its static shadows are reported to go with it. */
  remove(cx: number, cy: number, cz: number, level = 0, told = true): void {
    const map = this.levels[level];
    const key = chunkKey(this.grid, cx, cy, cz);
    const m = map?.get(key);
    if (level === 0) this.shown.gone(cx, cy, cz);
    if (m === undefined) return;
    map!.delete(key);
    touchSeams(this.near, this.seams, level, cx, cy, cz);
    this.usesCache.dirty = true;
    this.removeDraw(m, told);
  }

  private removeDraw(m: ChunkDraw, told = true): void {
    if (m.mesh !== null) this.near?.remove(m.mesh);
    this.root.remove(m.group);
    if (told) this.statics?.changed(m.cell, m.level, undefined, m.group);
    this.pieces.remove(m);
    this.kitPieces.flush();
    if (m.decalSurface !== null) this.decals.surfaces?.removed(m.decalSurface);
    if (m.region !== null) this.shading.grids.release(m.region);
    if (m.gasPart !== null) this.gases.changed(Math.floor(m.cell[0] / this.grid.edge), Math.floor(m.cell[1] / this.grid.edge), Math.floor(m.cell[2] / this.grid.edge));
    for (const child of m.group.children) {
      const i = this.pickable.indexOf(child);
      if (i >= 0) this.pickable.splice(i, 1);
      if (child instanceof THREE.Mesh && child.userData[VOXEL_LIQUID_KEY] === true) {
        this.liquids.gone(child, false);
      } else if (child instanceof THREE.Mesh) {
        const g = child.geometry as THREE.BufferGeometry;
        this.triangles -= (g.index?.count ?? 0) / 3;
        this.vertices -= g.getAttribute('position').count;
        (child.geometry as THREE.BufferGeometry).dispose();
      }
    }
    // The renderer's render objects of these meshes listen on the shared surface material and the lights, so
    // without the objects' own dispose they (and through them every mesh's geometry arrays) outlive the chunk.
    disposeObjectTree(m.group);
  }

  /**
   * Replaces the seam on face `face` of the coarse node (level ≥ 1, node
   * nx, ny, nz) with `pieces` (none: removed). The seam is shaded from that
   * node's grid, whichever draw the node has at the time. Returns its bytes.
   */
  setSeam(level: number, nx: number, ny: number, nz: number, face: number, pieces: readonly VoxelSeamPiece[] | null): number {
    this.removeSeam(level, nx, ny, nz, face);
    if (pieces === null || pieces.length === 0 || level < 1) return 0;
    const cell = levelZeroCell(this.grid, level, nx, ny, nz);
    const fineM = mipCellMetres(level - 1);
    const step = fineM / POSITION_STEPS_PER_CELL;
    // Placed at the coarse node's corner (its grid's frame): each piece's origin moved into it.
    const parts = pieces.flatMap((p) => {
      const offset: [number, number, number] = [0, 1, 2].map((a) => p.origin[a]! * fineM - cell[a]! * VOXEL_SIZE_M) as [number, number, number];
      return [{ buf: p.ground, stepMetres: step, offset }, { buf: p.base, stepMetres: step, offset }];
    });
    const geo = placedGeometry(parts);
    if (geo === null) return 0;
    // A seam lies on a coarse node's face and is shaded from that node's grid, which may change on its own: two materials.
    const mesh = new THREE.Mesh(geo, this.fastPaths ? this.shading.materialFor({ materials: 2, projection: level >= AXIS_PROJECTION_LEVEL ? 'axis' : 'blend' }) : this.shading.material);
    mesh.castShadow = mesh.receiveShadow = this.shadows;
    castStatic(this.statics, mesh);
    this.statics?.changed(cell, level, 'voxel seam', mesh);
    markOccludee(mesh, 'single');
    mesh.name = `voxel-seam ${seamId(level, nx, ny, nz, face)}`;
    mesh.matrixAutoUpdate = false;
    markStaticDraw(mesh, true);
    mesh.userData[SEE_THROUGH_ROOM_DRAW_KEY] = true;
    if (this.decals.layers !== undefined) mesh.userData[DECAL_LAYERS_KEY] = this.decals.layers;
    const key = chunkKey(this.grid, nx, ny, nz);
    const map = (): Map<number, ChunkDraw> | undefined => this.levels[level];
    // The node's draw is replaced on its own (a new result, a shader change): the seam reads whichever is drawn.
    Object.defineProperty(mesh.userData, VOXEL_SURFACE_KEY, { get: () => map()?.get(key)?.surface ?? NO_SURFACE, enumerable: false });
    placeAt(mesh, cell, this.origin);
    mesh.visible = this.rings.shows(level);
    hideInViews(mesh, this.shown.leftOut(cell, level));
    this.root.add(mesh);
    mesh.updateMatrixWorld(true);
    this.near?.add(mesh);
    const triangles = (geo.index?.count ?? 0) / 3;
    const bytes = geometryBytes(geo);
    this.seams.set(seamId(level, nx, ny, nz, face), { mesh, cell, level, node: [nx, ny, nz, face], triangles, bytes });
    this.triangles += triangles;
    this.seamTriangles += triangles;
    return bytes;
  }

  /** The near field's draws: chunks, mip nodes, seams, what draws them together and the kit pieces (every child of {@link root} but the far field's). */
  nearObjects(): THREE.Object3D[] {
    return this.root.children.filter((c) => c !== this.far.root);
  }

  /** Shows or hides the near field (a measuring run's pass hidden; nothing is rebuilt). */
  showNear(on: boolean): void {
    if (on !== this.rings.near) this.statics?.to.bump();
    this.rings.near = on;
    this.applyNearShown();
  }

  /** Hides or shows one near draw ring (level 0, levels 1 and up with their seams, or the kit pieces); nothing is rebuilt. */
  hideNearRing(ring: 'level0' | 'meshRings' | 'pieces', hidden: boolean): void {
    if (this.rings.hidden[ring] === hidden) return;
    this.statics?.to.bump();
    this.rings.hidden[ring] = hidden;
    this.applyNearShown();
  }

  /** Whether a draw ring has anything drawn now (a level-0 chunk, a coarser node, a piece instance). */
  nearRingDrawn(ring: 'level0' | 'meshRings' | 'pieces'): boolean {
    if (ring === 'pieces') return this.pieces.root.parent === this.root && this.pieces.instances > 0;
    if (ring === 'level0') return (this.levels[0]?.size ?? 0) > 0;
    return this.levels.some((m, l) => l > 0 && m.size > 0);
  }

  private applyNearShown(): void {
    const { rings } = this;
    for (const c of this.nearObjects()) c.visible = rings.near;
    for (const [l, map] of this.levels.entries()) for (const m of map.values()) m.group.visible = rings.shows(l);
    for (const sd of this.seams.values()) sd.mesh.visible = rings.shows(sd.level);
    this.near?.listAgain();
    if (this.pieces.root.parent === this.root) this.pieces.root.visible = rings.shows('pieces');
  }

  removeSeam(level: number, nx: number, ny: number, nz: number, face: number): void {
    const id = seamId(level, nx, ny, nz, face);
    const s = this.seams.get(id);
    if (s === undefined) return;
    this.seams.delete(id);
    this.near?.remove(s.mesh);
    this.root.remove(s.mesh);
    this.statics?.changed(s.cell, s.level, 'voxel seam', s.mesh);
    s.mesh.geometry.dispose();
    disposeObjectTree(s.mesh);
    this.triangles -= s.triangles;
    this.seamTriangles -= s.triangles;
  }

  /**
   * Before a frame: the far fog's hand-over (it is hidden inside the density window's box, which the march draws) and
   * the gases' looks (made again when the material table was uploaded again).
   */
  farGasFrame(): void {
    this.far.media.gas?.frame(this.gases.windowBox(), this.shading.tableUploads);
  }

  /** Removes every chunk, node and seam; the stand-in pieces and the piece materials are disposed (the surface and a kit's pieces are their owners'). */
  dispose(): void {
    this.warming.disposed = true;
    disposeWarmDraws(this.root);
    this.kitPieces.dispose();
    for (const m of this.levels) {
      if (m === undefined) continue;
      for (const d of m.values()) this.removeDraw(d);
      m.clear();
    }
    for (const s of [...this.seams.values()]) this.removeSeam(s.level, ...s.node);
    this.near?.dispose();
    this.relief?.dispose();
    if (this.pieces.root.parent === this.root) this.pieces.dispose();
    else this.pieces.flush();
    this.far.dispose();
    this.liquids.dispose();
    this.gases.dispose();
    this.usesCache.list.length = 0;
    this.usesCache.dirty = true;
  }
}

/**
 * With {@link VoxelChunkViewOptions.staticShadows} (`statics` not null): `mesh` casts into the cached maps (it
 * changes only by being replaced, which is reported).
 */
function castStatic(statics: DrawShadowReports | null, mesh: THREE.Mesh): void {
  if (statics !== null && mesh.castShadow) mesh.userData[STATIC_CASTER_KEY] = true;
}

/** What applying a batch replaced: per level-0 chunk, its bytes now (`[cx, cy, cz, bytes]` repeated), the coarse draws' bytes, and the entries applied. */
export interface VoxelBatchApplied {
  /** Level-0 chunks' GPU bytes, for the stream budget's mesh parts. */
  readonly chunkBytes: number[];
  /** GPU bytes of every node and seam drawn after the batch, for the stream budget's mip share. */
  readonly coarseBytes: number;
  /** Chunk and node entries applied (shader-only and removals included), and seams. */
  readonly replaced: number;
  readonly seams: number;
  /** GPU bytes of the far field's draws after the batch. */
  readonly farBytes: number;
}
