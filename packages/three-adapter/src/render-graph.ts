/**
 * The three.js scene as a flat list of what is drawn.
 *
 * three.js walks its whole scene graph twice a frame (world matrices, then
 * the render list), so every Object3D in it costs time whether it draws or
 * not. Here the entities live in the engine's own data instead: their world
 * matrices in a `WorldMatrices` table, composed from the frame's interpolated
 * transforms; and the scene's children are only drawables — meshes,
 * instanced meshes and lights.
 *
 * An entity that shows something gets one `EntityNode`, which is never in
 * the scene: its matrix is the entity's world matrix, and what it shows (a
 * box mesh, a light, a model's file hierarchy, an instance set) hangs below
 * it as before, so material, look, lightmap and animation code keeps walking
 * the same subtrees. When a subtree is added to a node its top-most
 * drawables are listed in the scene directly, with their `.parent` left as
 * the logical one:
 *
 * - static subtrees (the usual case): the drawable's offset from the entity
 *   (the file hierarchy's matrices multiplied together) is baked once, its
 *   own matrix updates are switched off, and each frame its world matrix is
 *   the entity's world times that offset;
 * - animated subtrees (an animator, a `modelAnimation`, a skinned mesh): the
 *   clips move nodes inside the hierarchy, so after the animation step the
 *   node's hierarchy is posed in place (`poseAnimated`) and the listed
 *   drawables follow their logical parents. Bones stay in the hierarchy:
 *   skinning needs where they stand in the world, not their place in the
 *   scene. An animator's player works that out itself (`setPoser`), for the
 *   character's skeleton and for what hangs on a bone, which three composes.
 *
 * Only what moved is placed again: the table composes only the rows whose
 * transform changed (and their descendants), and only those entities'
 * drawables get a new world matrix — an idle static scene writes none. The
 * batcher hears of those writes, and of what enters and leaves the scene,
 * from here (`setMembership`), so it never walks the scene itself.
 *
 * Levels of detail: a `THREE.LOD` is data here, never in the scene. Each one
 * gets a switch that picks its level from the camera every frame (three's
 * rule, `lod-switch.ts`) and lists only that level's drawables; the other
 * levels stay attached to nothing three walks.
 *
 * Groups inside a static model file below a mesh (a node with child nodes)
 * would come into the scene with the mesh, so their offset is baked into
 * them and they hang beside the mesh instead, while the subtree is shown.
 *
 * Entities with nothing to draw (logic-only objects, empty markers) have a
 * table row and no Object3D at all.
 *
 * The cached static shadow map (`cached-shadow.ts`) hears from here when a
 * static caster enters or leaves the scene, is drawn in another level of
 * detail or is moved (`onStaticChange`), and the parts of animated
 * hierarchies are marked as moving casters.
 *
 * A listed drawable the batcher draws through an instanced batch or a merged
 * static cell is parked: it stays listed (the batcher keeps it as a member,
 * picking still finds it through `pickables`) but leaves the scene's
 * children, so three's per-pass walks (matrices, the render list of the view
 * and of every shadow map) skip it. So is one another draw draws for it
 * (an instance set drawn through its model's shared draws): parked by its
 * owner while it is, and listed parked when it comes back into the scene.
 */
import { emptied } from '@thirdlight/shared';
import * as THREE from 'three';
import { WorldMatrices } from '@thirdlight/runtime';

import type { BatchMembership } from './batching';
import { LEVEL_FADE_CUT_M, type LevelFades } from './level-fades';
import { LOD_CULL_LEVEL_KEY, LOD_LEVEL_KEY, LOD_MODEL_SCALE_KEY, LOD_OWNER_KEY, LodTuning, lodSwitchGap, pickLodLevel } from './lod-switch';
import { maxScaleOf, MOST_VIEWS } from './view-cull';
import { castsAnyShadow, isStaticCaster, MOVING_CASTER_KEY, STATIC_CASTER_KEY } from './shadow-casters';
import { STATIC_KEY } from './static-merge';
import { ParkedDraws } from './parked-draws';
import { EntityTree } from './entity-tree';
import { DRAWN_ELSEWHERE_KEY } from './program-warmer';
import { hearersOf, stirred, tellsMoves, type MoveHearer } from './object-news';
import { dropMark } from './user-marks';

/** Whether three draws an object itself (a mesh, line, points, sprite or a light). */
export function isDrawable(o: THREE.Object3D): boolean {
  const d = o as { isMesh?: boolean; isLine?: boolean; isPoints?: boolean; isSprite?: boolean; isLight?: boolean };
  return d.isMesh === true || d.isLine === true || d.isPoints === true || d.isSprite === true || d.isLight === true;
}

/** A LOD level a part is drawn in. */
interface Gate {
  readonly sw: LodSwitch;
  readonly level: number;
}

/** One drawable of an entity (or of a loose object). */
function setAuto(o: THREE.Object3D, matrix: boolean, world: boolean): void {
  o.matrixAutoUpdate = matrix;
  o.matrixWorldAutoUpdate = world;
}

function isIdentityOffset(m: THREE.Matrix4): boolean {
  const e = m.elements;
  return (
    e[0] === 1 && e[1] === 0 && e[2] === 0 && e[3] === 0 &&
    e[4] === 0 && e[5] === 1 && e[6] === 0 && e[7] === 0 &&
    e[8] === 0 && e[9] === 0 && e[10] === 1 && e[11] === 0 &&
    e[12] === 0 && e[13] === 0 && e[14] === 0 && e[15] === 1
  );
}

function copyMatrix16(src: readonly number[], dst: number[]): void {
  dst[0] = src[0]!; dst[1] = src[1]!; dst[2] = src[2]!; dst[3] = src[3]!;
  dst[4] = src[4]!; dst[5] = src[5]!; dst[6] = src[6]!; dst[7] = src[7]!;
  dst[8] = src[8]!; dst[9] = src[9]!; dst[10] = src[10]!; dst[11] = src[11]!;
  dst[12] = src[12]!; dst[13] = src[13]!; dst[14] = src[14]!; dst[15] = src[15]!;
}

function mulWorldOffset(a: readonly number[], b: readonly number[], out: number[]): void {
  const a00 = a[0]!, a01 = a[4]!, a02 = a[8]!, a03 = a[12]!;
  const a10 = a[1]!, a11 = a[5]!, a12 = a[9]!, a13 = a[13]!;
  const a20 = a[2]!, a21 = a[6]!, a22 = a[10]!, a23 = a[14]!;
  if (a[3] === 0 && a[7] === 0 && a[11] === 0 && a[15] === 1 && b[3] === 0 && b[7] === 0 && b[11] === 0 && b[15] === 1) {
    let b0 = b[0]!, b1 = b[1]!, b2 = b[2]!;
    out[0] = a00 * b0 + a01 * b1 + a02 * b2;
    out[1] = a10 * b0 + a11 * b1 + a12 * b2;
    out[2] = a20 * b0 + a21 * b1 + a22 * b2;
    out[3] = 0;
    b0 = b[4]!; b1 = b[5]!; b2 = b[6]!;
    out[4] = a00 * b0 + a01 * b1 + a02 * b2;
    out[5] = a10 * b0 + a11 * b1 + a12 * b2;
    out[6] = a20 * b0 + a21 * b1 + a22 * b2;
    out[7] = 0;
    b0 = b[8]!; b1 = b[9]!; b2 = b[10]!;
    out[8] = a00 * b0 + a01 * b1 + a02 * b2;
    out[9] = a10 * b0 + a11 * b1 + a12 * b2;
    out[10] = a20 * b0 + a21 * b1 + a22 * b2;
    out[11] = 0;
    b0 = b[12]!; b1 = b[13]!; b2 = b[14]!;
    out[12] = a00 * b0 + a01 * b1 + a02 * b2 + a03;
    out[13] = a10 * b0 + a11 * b1 + a12 * b2 + a13;
    out[14] = a20 * b0 + a21 * b1 + a22 * b2 + a23;
    out[15] = 1;
    return;
  }
  const a30 = a[3]!, a31 = a[7]!, a32 = a[11]!, a33 = a[15]!;
  for (let c = 0; c < 16; c += 4) {
    const b0 = b[c]!, b1 = b[c + 1]!, b2 = b[c + 2]!, b3 = b[c + 3]!;
    out[c] = a00 * b0 + a01 * b1 + a02 * b2 + a03 * b3;
    out[c + 1] = a10 * b0 + a11 * b1 + a12 * b2 + a13 * b3;
    out[c + 2] = a20 * b0 + a21 * b1 + a22 * b2 + a23 * b3;
    out[c + 3] = a30 * b0 + a31 * b1 + a32 * b2 + a33 * b3;
  }
}

interface Part {
  readonly object: THREE.Object3D;
  /** The subtree it came from (the object added to the node, or listed loose; or added later below one). */
  readonly owner: THREE.Object3D;
  /** The subtree added to the node (or listed loose) it belongs to: released with it. */
  readonly root: THREE.Object3D;
  /** Its offset from the entity (null: animated, it follows its logical parent; or loose, placed by its owner). */
  readonly offset: THREE.Matrix4 | null;
  readonly offsetIdentity: boolean;
  /** The LOD levels it belongs to: it is in the scene only while each of them is the one drawn. */
  readonly gates: readonly Gate[];
  /** In the scene now. */
  listed: boolean;
  /** Its entity (or an ancestor) is hidden by the simulation: out of the scene. */
  hidden: boolean;
  /** Its entity's own drawing is cut by distance (a stamped object past its world's detail reach: stamped-draw-cut.ts). */
  cut: boolean;
  /** How far its entity's own drawing has faded (0 whole … 1 gone: {@link RenderGraph.setFades}). */
  fade: number;
  /** How much of it is still to come where its level is taken after none was drawn (0: whole; level-fades.ts writes it). */
  arriving: number;
  /** Drawn by the fader's copy now (out of the scene itself). */
  fading: boolean;
  /**
   * A node between it and its entity is invisible (`visible = false`, a model
   * file's hidden node): three would not draw it below that node, and the
   * flat list does not either.
   */
  readonly hiddenAbove: boolean;
  /** What it had before it was listed (restored when it leaves). */
  readonly matrixAutoUpdate: boolean;
  readonly matrixWorldAutoUpdate: boolean;
  /** Posed with its animated hierarchy: its matrices update only inside `poseAnimated`. */
  readonly posed: boolean;
  /** Clipped decals are cut from it: they hear of its moves ({@link SurfaceListener}). */
  readonly surface: boolean;
  /** Who keeps something of it, to be told whenever it is placed (null: not asked for since it was last listed). */
  hears: readonly MoveHearer[] | null;
}

/** A LOD kept as data: the level it draws, and the parts below it. */
interface LodSwitch {
  readonly lod: THREE.LOD;
  readonly owner: THREE.Object3D;
  readonly root: THREE.Object3D;
  /** The LOD's offset from the entity (null: its matrixWorld is kept right by the hierarchy or its owner). */
  readonly offset: THREE.Matrix4 | null;
  readonly offsetIdentity: boolean;
  /** The model's node scales its switch distances already hold ({@link LOD_MODEL_SCALE_KEY}; 1: none recorded). */
  readonly modelScale: number;
  /** The entity it is drawn for (null: a loose object's). */
  readonly entityId: string | null;
  /** Its levels without the empty cull level, for an entity that keeps its last level (made when first asked). */
  kept: THREE.LOD['levels'] | null;
  /** The level drawn (-1: none picked yet). */
  active: number;
  /**
   * While it stands still its level cannot change before the camera's travel ({@link RenderGraph} `lodPick`) reaches
   * `due`, nor before the camera is `dueOut` m from where it was when all were looked at last (one that sways where it
   * stands travels on and on).
   */
  due: number;
  dueOut: number;
  readonly parts: Part[];
}

/** From the camera to where a LOD was last placed (m). */
/** The eyes LODs are picked for, {@link LENS} numbers each: where it is, and its lens's zoom. */
const LENS = 4;
type Lenses = Float64Array;

/** Hears of a static shadow caster's change: where it stands (null: it may have been anywhere), and whether all that changes is the level of detail it is a part of. */
export type StaticChanged = (where: THREE.Object3D | null, level: boolean) => void;

/** How far a LOD is from the eye that is nearest to it as its lens shows it (metres; a zoom of two halves them). */
function metresTo(sw: LodSwitch, lenses: Lenses, count: number): number {
  const e = sw.lod.matrixWorld.elements;
  const ex = e[12]!;
  const ey = e[13]!;
  const ez = e[14]!;
  if (count === 1) {
    const dx = lenses[0]! - ex;
    const dy = lenses[1]! - ey;
    const dz = lenses[2]! - ez;
    return Math.sqrt(dx * dx + dy * dy + dz * dz) / lenses[3]!;
  }
  let least = Number.POSITIVE_INFINITY;
  for (let i = 0, end = count * LENS; i < end; i += LENS) {
    const dx = lenses[i]! - ex;
    const dy = lenses[i + 1]! - ey;
    const dz = lenses[i + 2]! - ez;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz) / lenses[i + 3]!;
    if (d < least) least = d;
  }
  return least;
}

/** What such a metre to a LOD counts for in its switch distances: the bias divides them (2: every level kept twice as far). */
function perMetre(sw: LodSwitch, bias: number): number {
  // A scaled object covers more of the screen: its switch points move out with its scale (screen sizes, as
  // instance-set copies pick them). The model's own node scales are in its switch distances already.
  return 1 / bias / (maxScaleOf(sw.lod.matrixWorld.elements) / sw.modelScale || 1);
}

/** Fill `lenses` from the cameras of a frame; how many there are. */
function lensesOf(cameras: THREE.Camera | readonly THREE.Camera[], lenses: Lenses): number {
  const of = (cameras as THREE.Camera).isCamera === true ? null : (cameras as readonly THREE.Camera[]);
  const count = of === null ? 1 : Math.min(MOST_VIEWS, of.length);
  for (let i = 0; i < count; i += 1) {
    const camera = of === null ? (cameras as THREE.Camera) : of[i]!;
    camera.updateMatrixWorld();
    const e = camera.matrixWorld.elements;
    lenses[i * LENS] = e[12]!;
    lenses[i * LENS + 1] = e[13]!;
    lenses[i * LENS + 2] = e[14]!;
    lenses[i * LENS + 3] = (camera as THREE.PerspectiveCamera).zoom ?? 1;
  }
  return count;
}

/** How far the eye at `i` of two sets of lenses is from the one to the other (m). */
function between(a: Lenses, b: Lenses, i: number): number {
  const dx = a[i]! - b[i]!;
  const dy = a[i + 1]! - b[i + 1]!;
  const dz = a[i + 2]! - b[i + 2]!;
  return dx === 0 && dy === 0 && dz === 0 ? 0 : Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Scratch: where the cameras are. */
const _lenses: Lenses = new Float64Array(MOST_VIEWS * LENS);

/** How far (m) the camera goes until every LOD is looked at again; between, only those it can reach before then. */
const LOD_SWEEP_M = 2;

/** A node moved out from below a mesh (its offset baked), put back when the subtree leaves. */
interface Hoist {
  readonly object: THREE.Object3D;
  readonly from: THREE.Object3D;
  readonly owner: THREE.Object3D;
  readonly root: THREE.Object3D;
  readonly matrix: THREE.Matrix4;
  readonly matrixAutoUpdate: boolean;
}

/**
 * A node of a shown subtree that draws nothing itself (a group, a model's
 * node): a child added below it later is taken in, one removed is let go.
 */
interface Watch {
  readonly object: THREE.Object3D;
  readonly owner: THREE.Object3D;
  readonly root: THREE.Object3D;
  readonly added: (e: { child: THREE.Object3D }) => void;
  readonly removed: (e: { child: THREE.Object3D }) => void;
}

/**
 * Draws a part thinned by the shared dither in its place while its entity fades (part-fades.ts): `show` with the
 * share gone (false: it cannot, the part is drawn whole), `hide` when it is whole or gone again, `drop` when the
 * graph lets go of it.
 */
export interface PartFader {
  /** `eye`: draw it a little nearer to there, over what stands where it does (level-fades.ts). */
  show(o: THREE.Object3D, fade: number, eye?: THREE.Vector3 | null): boolean;
  hide(o: THREE.Object3D): void;
  drop(o: THREE.Object3D): void;
}

/** The parts, switches, moved and watched nodes of one entity node (or one loose object). */
interface Holding {
  parts: Part[];
  switches: LodSwitch[];
  hoists: Hoist[];
  watches: Watch[];
  /** What hangs on the nodes its poser placed when they were this many (null: to be looked up). */
  hung: { readonly placed: number; readonly from: readonly THREE.Object3D[] } | null;
}

/** Matrices written in the last frame. */
export interface MatrixWrites {
  /** Entity world matrices composed (rows whose transform changed, with their descendants). */
  readonly entities: number;
  /** Drawables given a new world matrix from their entity's. */
  readonly drawables: number;
  /** Drawables of animated hierarchies posed after the animation step. */
  readonly posed: number;
}

/** Whether a frame that wrote these placed or posed anything drawn: something in the scene moves by itself. */
export const movedAnything = (w: MatrixWrites): boolean => w.drawables > 0 || w.posed > 0;

/** The Object3Ds of the scene by kind (the scene itself not counted). */
export interface SceneGraphCounts {
  /** Every Object3D under the scene. */
  readonly objects: number;
  /** Meshes, lines, points and sprites (instanced, batched and skinned included). */
  readonly drawables: number;
  /** Lights and their targets. */
  readonly lights: number;
  readonly bones: number;
  /** LOD switches and the level nodes below them that draw nothing themselves (the target is none). */
  readonly lods: number;
  /** Anything else: groups and empty nodes (the target is none). */
  readonly containers: number;
  /** Entity nodes (outside the scene) and the drawables they listed in it. */
  readonly entities: number;
  readonly listed: number;
  /** LODs switched outside the scene, and their drawables not attached now (other levels). */
  readonly lodSwitches: number;
  readonly unattached: number;
  /** Matrices written in the last frame, and since the scene was made. */
  readonly matrixWrites: MatrixWrites;
  readonly matrixWritesTotal: number;
}

/**
 * Told of the meshes this graph holds at full detail (no LOD level but the
 * first) as they come, go and move: the surfaces clipped decals are cut from
 * (clipped-decals.ts). Their world matrices are right only by the next frame
 * (an entity's parts are placed after they are taken in).
 */
export interface SurfaceListener {
  added(o: THREE.Object3D): void;
  removed(o: THREE.Object3D): void;
  moved(o: THREE.Object3D): void;
  /** An entity's node got a new world matrix (it, or an ancestor, moved; or it was just made). */
  placed(entityId: string): void;
}

/**
 * Who works out where a posed model's nodes stand itself (an animator's player, model-pose.ts): it is asked to before
 * the hierarchy is composed, which leaves the nodes it `places` as they are and composes what hangs on them. It writes
 * the world matrices of those it was told are `read`. `placed`: how many it places (it may take more as other clips
 * play, or give them all up).
 */
export interface HierarchyPoser {
  place(): void;
  places(o: THREE.Object3D): boolean;
  read(nodes: Iterable<THREE.Object3D>): void;
  readonly placed: number;
}

/** The entity a drawn object belongs to (its logical parents up to the entity's node; null: none). */
export function entityOfObject(object: THREE.Object3D): string | null {
  for (let o: THREE.Object3D | null = object; o !== null; o = o.parent) if (o instanceof EntityNode) return o.entityId;
  return null;
}

/** An entity's node: its world matrix, the logical parent of what it shows (never in the scene). */
export class EntityNode extends THREE.Object3D {
  readonly entityId: string;
  /** A frame placed it: from then on another place is a move. */
  placed = false;
  /** What the graph took in below it (undefined: nothing yet). */
  holds: Holding | undefined = undefined;
  /** Another number whenever something came or went below it. */
  changes = 0;
  private readonly graph: RenderGraph;

  constructor(entityId: string, graph: RenderGraph) {
    super();
    this.entityId = entityId;
    this.graph = graph;
    this.name = `entity:${entityId}`;
    this.matrixAutoUpdate = false;
  }

  override add(...objects: THREE.Object3D[]): this {
    super.add(...objects);
    // (Of several, three adds each by itself: that is this again.)
    const [o] = objects;
    if (objects.length === 1 && o!.parent === this) this.graph.show(this, o!);
    return this;
  }

  override remove(...objects: THREE.Object3D[]): this {
    for (const o of objects) if (o.parent === this) this.graph.hide(this, o);
    return super.remove(...objects);
  }
}

/**
 * Where to compose from once `poser` placed its nodes: the first of each branch it does not place (it is told what
 * those hang on). A character is some sixty bones with a few meshes on them; walking to every bone only to pass by took
 * longer than placing them. (A drawable or a LOD among those placed is not told of what is hung on it: then all of it
 * is walked.)
 */
function hungOn(h: Holding, node: EntityNode, poser: HierarchyPoser): readonly THREE.Object3D[] {
  if (h.hung?.placed === poser.placed) return h.hung.from;
  const from: THREE.Object3D[] = [];
  const on = new Set<THREE.Object3D>();
  let told = true;
  const visit = (o: THREE.Object3D): void => {
    if (!poser.places(o)) {
      from.push(o);
      on.add(o.parent!);
      return;
    }
    if (isDrawable(o) || (o as THREE.LOD).isLOD === true) told = false;
    for (const c of o.children) visit(c);
  };
  for (const c of node.children) visit(c);
  poser.read(on);
  h.hung = { placed: poser.placed, from: told ? from : [node] };
  return h.hung.from;
}

const NO_PARTS: readonly Part[] = [];
const _eye = new THREE.Vector3();

const emptyHolding = (): Holding => ({ parts: [], switches: [], hoists: [], watches: [], hung: null });

const EMPTY_HUNG: readonly THREE.Object3D[] = [];

const EMPTY_HEARS: readonly MoveHearer[] = [];

/**
 * The part `p`, which is listed, was placed: those who keep something of it are told. A level has hundreds of things
 * that move in every frame, and some that keep something of each: what they keep is told, not looked for time and again.
 */
function tellPlaced(p: Part, of: BatchMembership | null): void {
  let hears = p.hears;
  if (hears === null) {
    if (of === null) {
      hears = EMPTY_HEARS;
      p.hears = EMPTY_HEARS;
    } else {
      const list: MoveHearer[] = [];
      hearersOf(of, p.object, list);
      hears = list.length > 0 ? list : EMPTY_HEARS;
      p.hears = hears;
    }
  }
  for (let i = 0, len = hears.length; i < len; i += 1) hears[i]!.moved();
  stirred(p.object);
}

/** Who keeps something of the parts of `h` is asked for anew. */
function askAnew(h: Holding | undefined): void {
  if (h !== undefined) for (const p of h.parts) p.hears = null;
}

export class RenderGraph {
  /** Every realized entity's world matrix. */
  readonly world = new WorldMatrices();
  private readonly scene: THREE.Scene;
  private readonly animated: (entityId: string) => boolean;
  private readonly nodes = new Map<string, EntityNode>();
  /** Which entities hang below which (the world table keeps only parents). */
  private readonly tree = new EntityTree<EntityNode>({ has: (id) => this.world.has(id), node: (id) => this.nodes.get(id) });
  /** Objects listed on their own (block chunks): placed by their owner, never moved here. */
  private readonly loose = new Map<THREE.Object3D, Holding>();
  /** Every LOD switch (entity and loose ones). */
  private readonly switches = new Set<LodSwitch>();
  /** Nodes whose hierarchy is posed after the animation step, and who works out where its nodes stand (null: three). */
  private readonly posed = new Map<EntityNode, HierarchyPoser | null>();
  /** What is in the scene's children through this graph (with a hint of where). */
  private readonly inScene = new Map<THREE.Object3D, number>();
  /** Listed drawables drawn through a batch: out of the scene's children. */
  private readonly parked = new ParkedDraws();
  /** Entities hidden by themselves or an ancestor. */
  private hidden: ReadonlySet<string> = new Set();
  /** Entities whose own drawables are cut by distance ({@link setCut}; their children are not). */
  private cutIds: ReadonlySet<string> = new Set();
  /** Entities whose own drawables fade now, by share gone ({@link setFades}). */
  private fadeIds: ReadonlyMap<string, number> = new Map();
  /** Who draws the parts that fade, and how parts dissolve where their LOD changes level ({@link setFader}). */
  private fading: { parts: PartFader | null; levels: LevelFades<Part> | null } = { parts: null, levels: null };
  /** Parts {@link setCutAndFades} gates once both are set (null: gated at once). */
  private gateLater: Set<Part> | null = null;
  /** Entities whose LODs keep their last level past their model's cull size ({@link setKeepLastLevel}). */
  private keepLast: ReadonlySet<string> = new Set();
  /** Bumped when entities or their parts change (the hidden set is derived again). */
  revision = 0;
  /** What this frame wrote so far (mutated in place to avoid per-frame allocations). */
  readonly writes: MatrixWrites = { entities: 0, drawables: 0, posed: 0 };
  /** Matrix writes of all updates, and of the one going on. */
  private readonly written = { total: 0, placed: 0 };
  /** The camera position, zoom, dirty flag, and tuning revision the LOD levels were last picked at; `switching`: another level than before is being taken now. */
  private readonly lodPick = { switching: false, lenses: new Float64Array(MOST_VIEWS * LENS), swept: new Float64Array(MOST_VIEWS * LENS), count: 0, dirty: true, revision: -1, travel: 0, sweepAt: 0, near: new Set<LodSwitch>() };
  /** The project's LOD bias and hysteresis (the adapter's; the instance sets read the same). */
  lodTuning = new LodTuning();
  /** LODs new here, placed or posed since the last pick: with the camera still, only they can change level. */
  private movedSwitches = new Set<LodSwitch>();
  /** Told when a static shadow caster enters or leaves the scene (with it: where it stands) or moves (null: anywhere). */
  private staticChanged: StaticChanged | null = null;
  /** Told of an entity's node: `before` one that a frame has placed is placed elsewhere, and `after` any is placed. */
  private readonly entityMoved: Record<'before' | 'after', ((entityId: string) => void)[]> = { before: [], after: [] };
  /** Told what enters and leaves the scene and whose matrix was written (the batcher regroups only on those). */
  private membership: BatchMembership | null = null;
  /** Nodes this graph moves itself (hoisting a static mesh's children and back): no watch reacts to them. */
  private moving = 0;
  /** Told of the full-detail meshes as they come, go and move. */
  private surfaces: SurfaceListener | null = null;
  private shown: ((entityId: string, sub: THREE.Object3D) => void) | null = null;

  constructor(scene: THREE.Scene, animated: (entityId: string) => boolean) {
    this.scene = scene;
    this.animated = animated;
  }

  /**
   * Call `fn` whenever a static shadow caster enters or leaves the scene (with the object: its world matrix is
   * where it stands; and whether that is another level of detail taken) or its matrix is written (null: it may have
   * been anywhere before).
   */
  onStaticChange(fn: StaticChanged | null): void {
    this.staticChanged = fn;
  }

  /**
   * Call `fn` whenever an entity node's world matrix is placed (`after`), or before one that a frame has placed is
   * placed elsewhere, its drawables still where they were (`before`: of a node made after its entity was first placed,
   * from its second move on). Returns what ends it.
   */
  onEntityMoved(when: 'before' | 'after', fn: (entityId: string) => void): () => void {
    const told = this.entityMoved[when];
    told.push(fn);
    return () => void (told.includes(fn) && told.splice(told.indexOf(fn), 1));
  }

  /** Tell `fn` of each subtree taken in for an entity from now on (null: no one): what it may draw, for its programs ahead. */
  onShown(fn: ((entityId: string, sub: THREE.Object3D) => void) | null): void {
    this.shown = fn;
  }

  /** Tell `l` of the full-detail meshes taken in, let go and moved from now on (null: no one). */
  onSurfaces(l: SurfaceListener | null): void {
    this.surfaces = l;
  }

  /** Tell `m` about every listed drawable from now on (and the ones listed already). */
  setMembership(m: BatchMembership | null): void {
    this.membership = m;
    for (const node of this.nodes.values()) askAnew(node.holds);
    if (m !== null) for (const o of this.inScene.keys()) m.listed(o);
  }

  /**
   * A listed drawable is drawn through a batch (`on`) or on its own again:
   * it leaves the scene's children or comes back. Nothing for an object not
   * listed (or already there). `sideBySide`: the batch and its members are in the scene's list of them (`batch-members.ts`).
   */
  park(o: THREE.Object3D, on: boolean, sideBySide = false): void {
    if (on) {
      if (this.inScene.has(o)) this.detach(o);
      else if (!this.parked.has(o)) return;
      this.parked.add(o, sideBySide);
      return;
    }
    if (!this.parked.delete(o)) return;
    this.inScene.set(o, this.scene.children.length);
    this.scene.children.push(o);
  }

  /** What a ray picks among: the scene's children and the parked drawables (drawn through batches, picked themselves). */
  pickables(): THREE.Object3D[] {
    return this.parked.all.size === 0 ? [...this.scene.children] : [...this.scene.children, ...this.parked.all];
  }

  /** The parked drawables: all (a scene dump reads them with the scene), and those that are in no list of batches. */
  parkedObjects(): { readonly all: ReadonlySet<THREE.Object3D>; readonly apart: ReadonlySet<THREE.Object3D> } {
    return this.parked;
  }

  /** Add an entity's row (its local transform starts at identity), or give it a new parent. */
  addEntity(id: string, parentId: string | null): void {
    this.tree.move(id, this.world.parentOf(id) ?? null, parentId);
    this.world.add(id, parentId);
    this.revision += 1;
  }

  /**
   * The nodes of an entity and of every entity below it (the entity
   * hierarchy, not three's tree: a node's three children are only what that
   * one entity shows), its own first; those that show nothing have none.
   */
  subtreeNodes(id: string): readonly EntityNode[] {
    return this.tree.nodesFrom(id, this.revision);
  }

  /** An entity's world matrix into `out` (false: it is not realized). */
  worldMatrixOf(id: string, out: THREE.Matrix4): boolean {
    const i = this.world.indexOf(id);
    if (i === undefined) return false;
    out.fromArray(this.world.world, i * 16);
    return true;
  }

  /** Remove an entity: its drawables leave the scene; its node (if any) is returned for disposal. */
  removeEntity(id: string): EntityNode | undefined {
    const node = this.nodes.get(id);
    if (node !== undefined) {
      if (node.holds !== undefined) this.release(node.holds, null);
      node.holds = undefined;
      this.posed.delete(node);
      this.nodes.delete(id);
    }
    this.tree.move(id, this.world.parentOf(id) ?? null, null);
    this.world.remove(id);
    this.revision += 1;
    return node;
  }

  /** The entity's node, or undefined when it shows nothing. */
  node(id: string): EntityNode | undefined {
    return this.nodes.get(id);
  }

  /** The entity's node, made when it has none yet (undefined when the entity is not realized). */
  nodeFor(id: string): EntityNode | undefined {
    let node = this.nodes.get(id);
    if (node === undefined && this.world.has(id)) {
      node = new EntityNode(id, this);
      this.nodes.set(id, node);
      this.revision += 1;
      this.place(node);
    }
    return node;
  }

  /** Take in `sub` (it was just added to `node`): its drawables, its LODs, the nodes below its meshes. */
  show(node: EntityNode, sub: THREE.Object3D): void {
    let animated = this.posed.has(node) || this.animated(node.entityId);
    if (!animated) sub.traverse((o) => void ((o as THREE.SkinnedMesh).isSkinnedMesh === true && (animated = true)));
    this.collect((node.holds ??= emptyHolding()), sub, node, animated, sub, []);
    if (animated && !this.posed.has(node)) this.posed.set(node, null);
    this.place(node);
    this.changed(node);
    this.shown?.(node.entityId, sub);
  }

  /**
   * The entity is animated now (its animator's poses arrive) though its
   * drawables were taken in as static, their offsets baked: they are taken in
   * again as an animated hierarchy, posed after each animation step.
   */
  ensureAnimated(entityId: string): void {
    const node = this.nodes.get(entityId);
    if (node === undefined || this.posed.has(node)) return;
    const h = node.holds;
    if (h === undefined) return;
    this.release(h, null);
    for (const sub of [...node.children]) this.collect(h, sub, node, true, sub, []);
    this.posed.set(node, null);
    this.place(node);
    this.changed(node);
  }

  /** Something came or went below `node` (null: below what places itself). */
  private changed(node: EntityNode | null): void {
    this.revision += 1;
    if (node !== null) node.changes += 1;
  }

  /** `poser` works out where the nodes of the (animated) entity's model stand from now on (null: three does again). */
  setPoser(entityId: string, poser: HierarchyPoser | null): void {
    const node = this.nodes.get(entityId);
    const now = node === undefined ? undefined : this.posed.get(node);
    if (node === undefined || now === undefined || now === poser) return;
    this.posed.set(node, poser);
    const h = node.holds;
    if (h !== undefined) h.hung = null;
  }

  /** `sub` leaves `node`: its drawables leave the scene and get back what they had. */
  hide(node: EntityNode, sub: THREE.Object3D): void {
    const h = node.holds;
    if (h === undefined) return;
    this.release(h, sub);
    if (h.parts.every((p) => p.offset !== null)) this.posed.delete(node);
    this.changed(node);
  }

  /** List an object that places itself (its world matrices are already right and stay as they are). */
  listStatic(o: THREE.Object3D): void {
    if (this.loose.has(o)) return;
    const h = emptyHolding();
    this.loose.set(o, h);
    this.collect(h, o, null, false, o, []);
  }

  unlistStatic(o: THREE.Object3D): void {
    const h = this.loose.get(o);
    if (h === undefined) return;
    this.loose.delete(o);
    this.release(h, null);
  }

  /** Compose the world matrices that changed and place the static drawables of those entities (after the transform sync). */
  update(): void {
    const { world, nodes } = this;
    world.update();
    this.written.placed = 0;
    const n = world.changedCount;
    const before = this.entityMoved.before;
    const hasBefore = before.length > 0;
    for (let k = 0; k < n; k += 1) {
      const node = nodes.get(world.changedId(k));
      if (node === undefined) continue;
      if (node.placed && hasBefore) for (let bi = 0; bi < before.length; bi += 1) before[bi]!(node.entityId);
      node.placed = true;
      this.place(node, world.changedRow(k));
    }
    const w = this.writes as { entities: number; drawables: number; posed: number };
    w.entities = n;
    w.drawables = this.written.placed;
    w.posed = 0;
    this.written.total += n + this.written.placed;
  }

  /**
   * Pose the animated hierarchies (after the animation step: their bones and drawables follow the clips), but those
   * of the entities in `skip` (not posed this frame: their drawables stay where their last pose left them).
   */
  poseAnimated(skip?: Pick<ReadonlySet<string>, 'has'>): void {
    let posed = 0;
    for (const [node, poser] of this.posed) if (skip === undefined || !skip.has(node.entityId)) posed += this.poseNode(node, poser);
    if (posed > 0) {
      (this.writes as { posed: number }).posed = posed;
      this.written.total += posed;
    }
  }

  /** Pose one entity's animated hierarchy now (a reader of its bones asks between frames); false: none. */
  poseEntity(id: string): boolean {
    const node = this.nodes.get(id);
    if (node === undefined) return false;
    const poser = this.posed.get(node);
    if (poser === undefined) return false;
    this.written.total += this.poseNode(node, poser);
    return true;
  }

  /** Compose `node`'s hierarchy; the parts posed. */
  private poseNode(node: EntityNode, poser: HierarchyPoser | null): number {
    const h = node.holds;
    if (h === undefined) {
      node.updateMatrixWorld(true);
      return 0;
    }
    const parts = h.parts;
    const partsLen = parts.length;
    const hung = poser !== null ? hungOn(h, node, poser) : EMPTY_HUNG;
    poser?.place();
    const by = poser !== null && poser.placed > 0 ? poser : null;
    // Its parts compose here only (see `collect`): on for this walk, off again after it. What the poser placed stays off.
    for (let i = 0; i < partsLen; i += 1) {
      const p = parts[i]!;
      if (p.posed && (by === null || !by.places(p.object))) setAuto(p.object, p.matrixAutoUpdate, p.matrixWorldAutoUpdate);
    }
    if (by === null) node.updateMatrixWorld(true);
    else for (let i = 0, len = hung.length; i < len; i += 1) hung[i]!.updateMatrixWorld(true);
    const membership = this.membership;
    for (let i = 0; i < partsLen; i += 1) {
      const p = parts[i]!;
      if (p.posed) setAuto(p.object, false, false);
      if (p.listed) tellPlaced(p, membership);
    }
    const switches = h.switches;
    const movedSwitches = this.movedSwitches;
    for (let i = 0, len = switches.length; i < len; i += 1) movedSwitches.add(switches[i]!);
    return partsLen;
  }

  /**
   * Pick every LOD's level from the cameras (of several: for the one it is
   * nearest to) and attach only that level's drawables (before anything
   * walks the scene: the batcher, the draw).
   */
  updateLods(cameras: THREE.Camera | readonly THREE.Camera[]): void {
    if (this.switches.size === 0) return;
    const count = lensesOf(cameras, _lenses);
    const pick = this.lodPick;
    const tuning = this.lodTuning;
    const kept = pick.lenses;
    let all = pick.dirty || count !== pick.count || tuning.revision !== pick.revision;
    /** How far the eye that came farthest did since the last frame, and since all were looked at; the most a metre counts for in a lens. */
    let came = 0;
    let out = 0;
    let most = 0;
    for (let i = 0; i < count * LENS; i += LENS) {
      const zoom = _lenses[i + 3]!;
      all ||= zoom !== kept[i + 3];
      most = Math.max(most, 1 / zoom);
      came = Math.max(came, between(_lenses, kept, i));
      out = Math.max(out, between(_lenses, pick.swept, i));
    }
    const still = !all && came === 0;
    // How far the cameras have come in all: a LOD that stands still is looked at again once that could have brought one
    // to its nearest switch. Still cameras: only the LODs that moved (posed this frame) can change level.
    if (!still) pick.travel = all ? 0 : pick.travel + came;
    const { travel } = pick;
    const moved = this.movedSwitches;
    // All of them are gone through once every few metres; between, those that come due before the next time.
    const sweep = all || (!still && travel >= pick.sweepAt && out >= LOD_SWEEP_M);
    if (sweep) {
      pick.near = emptied(pick.near);
      pick.sweepAt = travel + LOD_SWEEP_M;
      pick.swept.set(_lenses);
      out = 0;
    } else if (!still) for (const sw of pick.near) if (travel >= sw.due && out >= sw.dueOut) moved.add(sw);
    const { near } = pick;
    const which: Iterable<LodSwitch> = sweep ? this.switches : moved;
    pick.dirty = false;
    pick.count = count;
    kept.set(_lenses);
    pick.revision = tuning.revision;
    if (!sweep && moved.size === 0) return;
    const bias = tuning.bias;
    const hysteresis = tuning.hysteresis;
    for (const sw of which) {
      if (!all && travel < sw.due && !moved.has(sw)) {
        sw.dueOut = sw.due - travel;
        if (sw.dueOut < LOD_SWEEP_M) near.add(sw);
        continue;
      }
      const counts = perMetre(sw, bias);
      const distance = metresTo(sw, _lenses, count) * counts;
      const levels = this.levelsOf(sw);
      const level = pickLodLevel(levels, distance, sw.active, hysteresis);
      const gap = lodSwitchGap(levels, distance, hysteresis) / (counts * most);
      sw.due = travel + gap;
      sw.dueOut = gap - out;
      if (sw.due < pick.sweepAt || sw.dueOut < LOD_SWEEP_M) near.add(sw);
      if (level === sw.active) continue;
      pick.switching = sw.active >= 0;
      if (pick.switching) tuning.switches += 1;
      sw.active = level;
      sw.lod.userData[LOD_LEVEL_KEY] = level;
      // (A part its hierarchy poses may stand anywhere once it is not drawn.)
      const fades = pick.switching && came <= LEVEL_FADE_CUT_M ? this.fading.levels : null;
      const left = fades === null ? NO_PARTS : sw.parts.filter((p) => p.listed && !p.posed);
      if (fades !== null && !sw.parts.some((p) => p.listed || p.fading)) for (const p of sw.parts) if (!p.posed && p.gates.every((g) => g.sw.active === g.level)) fades.arrive(p);
      for (const p of sw.parts) this.gate(p);
      for (const p of left) if (!p.listed && !p.fading) fades!.leave(p.object);
    }
    pick.switching = false;
    this.movedSwitches = emptied(moved);
  }

  /** Once a frame, after {@link updateLods}: the fades between levels go on. Whether any does (a host drawing on demand draws again). */
  fadeLevels(cameras: THREE.Camera | readonly THREE.Camera[]): boolean {
    if (this.fading.levels === null) return false;
    const count = lensesOf(cameras, _lenses);
    return this.fading.levels.frame(count === 1 ? _eye.fromArray(_lenses) : null, (p) => this.gate(p));
  }

  /**
   * Whether nothing of an entity's model will be drawn for any of `cameras`: all of it is in LODs past their model's
   * cull size. Asked before it is posed for the frame, so they are taken to be up to `nearer` metres nearer than they
   * were last.
   */
  endsBefore(id: string, cameras: THREE.Camera | readonly THREE.Camera[], nearer: number): boolean {
    const node = this.nodes.get(id);
    const h = node?.holds;
    if (h === undefined || h.switches.length === 0) return false;
    const count = lensesOf(cameras, _lenses);
    // (A metre of its own way counts for most where a lens has the least zoom.)
    let most = 0;
    for (let i = 0; i < count; i += 1) most = Math.max(most, 1 / _lenses[i * LENS + 3]!);
    for (const sw of h.switches) {
      const levels = this.levelsOf(sw);
      if (levels[levels.length - 1]!.object.userData[LOD_CULL_LEVEL_KEY] !== true) return false;
      const level = pickLodLevel(levels, (metresTo(sw, _lenses, count) - nearer * most) * perMetre(sw, this.lodTuning.bias), sw.active, this.lodTuning.hysteresis);
      if (level < levels.length - 1) return false;
    }
    return h.parts.every((p) => p.gates.length > 0);
  }

  /**
   * The entities hidden now (by the simulation): they and their children
   * are not drawn (their drawables leave the scene). Returns the set with
   * the children included.
   */
  setHidden(own: ReadonlySet<string>): ReadonlySet<string> {
    // Down from each: what is not hidden is not looked at, this runs whenever something comes or goes, in a world of any size.
    const out = this.tree.below(own);
    const before = this.hidden;
    this.hidden = out;
    for (const id of before) if (!out.has(id)) this.hideParts(id, false);
    for (const id of out) if (!before.has(id)) this.hideParts(id, true);
    return out;
  }

  /** Hidden drawables leave the scene; lights are switched by the light selection (which leaves hidden ones off). */
  private hideParts(id: string, hidden: boolean): void {
    const node = this.nodes.get(id);
    for (const p of node?.holds?.parts ?? []) {
      if ((p.object as THREE.Light).isLight === true) continue;
      p.hidden = hidden;
      this.gate(p);
    }
  }

  /**
   * A frame's cut and fades together (either null: as it is): each part either changes is put in or taken out of the
   * scene once, from both. Set one after the other, a model whose cut ends as its fade in starts would enter the scene
   * and its batch and leave them again in one frame, and the static shadow map would be drawn again for nothing.
   */
  setCutAndFades(cut: ReadonlySet<string> | null, fades: ReadonlyMap<string, number> | null): void {
    const later = new Set<Part>();
    this.gateLater = later;
    try {
      if (cut !== null) this.setCut(cut);
      if (fades !== null) this.setFades(fades);
    } finally {
      this.gateLater = null;
    }
    for (const p of later) this.gate(p);
  }

  /** Gate `p` now, or once at the end of {@link setCutAndFades}. */
  private gateSoon(p: Part): void {
    if (this.gateLater !== null) this.gateLater.add(p);
    else this.gate(p);
  }

  /**
   * The entities whose own drawables are cut now (stamped objects past their world's detail reach, where their cells
   * are drawn instead): they leave the scene as hidden ones do, but an entity's children and its lights stay.
   */
  setCut(ids: ReadonlySet<string>): void {
    const before = this.cutIds;
    this.cutIds = ids;
    const changed = (id: string): void => {
      const node = this.nodes.get(id);
      if (node === undefined) return;
      const c = ids.has(id);
      for (const p of node.holds?.parts ?? []) {
        if ((p.object as THREE.Light).isLight === true || p.cut === c) continue;
        p.cut = c;
        this.gateSoon(p);
      }
    };
    for (const id of before) if (!ids.has(id)) changed(id);
    for (const id of ids) if (!before.has(id)) changed(id);
  }

  /**
   * Who draws the parts of fading entities (null: none, they are drawn whole until cut), and the fades between a LOD's
   * levels (null: levels swap between two frames).
   */
  setFader(parts: PartFader | null, levels: LevelFades<Part> | null = null): void {
    this.fading = { parts, levels };
  }

  /**
   * The entities whose own drawables fade now and how far (0 whole … 1 gone; an entity left out is whole): their
   * parts leave the scene and the fader draws them thinned in their place (a stamped model coming or going, or near
   * its end: stamped-draw-cut.ts). An entity's children and its lights stay as they are.
   */
  setFades(fades: ReadonlyMap<string, number>): void {
    const before = this.fadeIds;
    this.fadeIds = fades;
    const apply = (id: string, f: number): void => {
      const node = this.nodes.get(id);
      if (node === undefined) return;
      for (const p of node.holds?.parts ?? []) {
        if ((p.object as THREE.Light).isLight === true || p.fade === f) continue;
        p.fade = f;
        this.gateSoon(p);
      }
    };
    for (const id of before.keys()) if (!fades.has(id)) apply(id, 0);
    for (const [id, f] of fades) apply(id, f);
  }

  /**
   * The entities whose LODs keep their last level where their model's cull size would draw nothing (a stamped model
   * inside its world's band: it ends by its size and the band's end, stamped-draw-cut.ts, not by its cull size).
   */
  setKeepLastLevel(ids: ReadonlySet<string>): void {
    if (ids === this.keepLast) return;
    this.keepLast = ids;
    this.lodPick.dirty = true;
  }

  /** The levels a switch picks among: without its empty cull level for an entity that keeps its last one. */
  private levelsOf(sw: LodSwitch): THREE.LOD['levels'] {
    const levels = sw.lod.levels;
    if (sw.entityId === null || !this.keepLast.has(sw.entityId) || levels.length < 2 || levels[levels.length - 1]!.object.userData[LOD_CULL_LEVEL_KEY] !== true) return levels;
    if (sw.kept === null || sw.kept.length !== levels.length - 1) sw.kept = levels.slice(0, -1);
    return sw.kept;
  }

  /** Whether `o` is in the scene now, itself or below a drawable that is (its level of detail is drawn and nothing hides it). */
  draws(o: THREE.Object3D): boolean {
    for (let n: THREE.Object3D | null = o; n !== null; n = n.parent) if (this.inScene.has(n) || this.parked.has(n)) return true;
    return false;
  }

  /** Whether an entity (or an ancestor) is hidden now. */
  isHidden(id: string): boolean {
    return this.hidden.has(id);
  }

  /** The scene's Object3Ds by kind, and the matrices written. */
  counts(): SceneGraphCounts {
    let objects = 0;
    let drawables = 0;
    let lights = 0;
    let bones = 0;
    let lods = 0;
    let containers = 0;
    const walk = (o: THREE.Object3D, underLod: boolean, light: THREE.Object3D | null): void => {
      objects += 1;
      const d = o as THREE.Object3D & { isMesh?: boolean; isLine?: boolean; isPoints?: boolean; isSprite?: boolean; isLOD?: boolean; isLight?: boolean; isBone?: boolean };
      if (d.isMesh === true || d.isLine === true || d.isPoints === true || d.isSprite === true) drawables += 1;
      else if (d.isLight === true || (light !== null && (light as THREE.SpotLight).target === o)) lights += 1;
      else if (d.isBone === true) bones += 1;
      else if (d.isLOD === true || underLod) lods += 1;
      else containers += 1;
      for (const c of o.children) walk(c, underLod || d.isLOD === true, d.isLight === true ? o : null);
    };
    for (const c of this.scene.children) walk(c, false, null);
    let listed = 0;
    let unattached = 0;
    const tally = (h: Holding): void => {
      for (const p of h.parts) {
        if (p.listed) listed += 1;
        else unattached += 1;
      }
    };
    for (const { holds } of this.nodes.values()) if (holds !== undefined) tally(holds);
    for (const h of this.loose.values()) tally(h);
    return { objects, drawables, lights, bones, lods, containers, entities: this.nodes.size, listed, lodSwitches: this.switches.size, unattached, matrixWrites: { ...this.writes }, matrixWritesTotal: this.written.total };
  }

  /** Release everything (the scene is being disposed). */
  dispose(): void {
    for (const node of [...this.nodes.keys()]) this.removeEntity(node);
    for (const o of [...this.loose.keys()]) this.unlistStatic(o);
  }

  /**
   * Walk `sub`: every drawable becomes a part (top-most ones; a static
   * mesh's child nodes are moved beside it first), every LOD a switch whose
   * levels gate the parts below them. `node` null: a loose object, whose
   * matrices are already right.
   */
  private collect(h: Holding, sub: THREE.Object3D, node: EntityNode | null, animated: boolean, root: THREE.Object3D, outerGates: readonly Gate[]): void {
    const baked = node !== null && !animated;
    h.hung = null;
    // Whether a node above `sub` (below the entity) is invisible: what it holds stays out of the scene.
    let hiddenAbove = false;
    for (let n: THREE.Object3D | null = sub.parent; n !== null && n !== node && node !== null; n = n.parent) if (!n.visible) hiddenAbove = true;
    const offsetOf = (o: THREE.Object3D): THREE.Matrix4 => {
      const offset = new THREE.Matrix4();
      for (let n: THREE.Object3D | null = o; n !== null && n !== node; n = n.parent) {
        if (n.matrixAutoUpdate) n.updateMatrix();
        offset.premultiply(n.matrix);
      }
      return offset;
    };
    const visit = (o: THREE.Object3D, gates: readonly Gate[]): void => {
      const lod = o as THREE.LOD;
      if (lod.isLOD === true) {
        const ms = lod.userData[LOD_MODEL_SCALE_KEY] as unknown;
        const swOffset = baked ? offsetOf(lod) : null;
        const sw: LodSwitch = { lod, owner: sub, root, offset: swOffset, offsetIdentity: swOffset !== null && isIdentityOffset(swOffset), modelScale: typeof ms === 'number' && ms > 0 ? ms : 1, entityId: node?.entityId ?? null, kept: null, active: -1, due: 0, dueOut: 0, parts: [] };
        h.switches.push(sw);
        this.switches.add(sw);
        this.movedSwitches.add(sw);
        // Children that are not levels are drawn always (three draws every child of a LOD it shows).
        const levelObjects = new Set(lod.levels.map((l) => l.object));
        const others = lod.children.filter((c) => !levelObjects.has(c));
        lod.levels.forEach((l, i) => visit(l.object, [...gates, { sw, level: i }]));
        for (const c of others) visit(c, gates);
        return;
      }
      if (!isDrawable(o)) {
        this.watch(h, o, node, animated, sub, root, gates);
        for (const c of [...o.children]) visit(c, gates);
        return;
      }
      const offset = baked ? offsetOf(o) : null;
      const posed = node !== null && offset === null;
      // (A loose object's own parents are its owner's to show and hide.)
      let above = hiddenAbove;
      if (node !== null) for (let n: THREE.Object3D | null = o.parent; n !== null && n !== sub.parent && n !== node; n = n.parent) if (!n.visible) above = true;
      const surface = !above && (o as THREE.Mesh).isMesh === true && gates.every((g) => g.level === 0);
      const part: Part = { object: o, owner: sub, root, offset, offsetIdentity: offset !== null && isIdentityOffset(offset), gates, listed: false, hidden: node !== null && (o as THREE.Light).isLight !== true && this.hidden.has(node.entityId), cut: node !== null && this.cutIds.has(node.entityId), fade: node !== null ? (this.fadeIds.get(node.entityId) ?? 0) : 0, arriving: 0, fading: false, hiddenAbove: above, matrixAutoUpdate: o.matrixAutoUpdate, matrixWorldAutoUpdate: o.matrixWorldAutoUpdate, posed, surface, hears: null };
      // Placed (static, loose) or posed by its hierarchy (animated): either way the scene's own matrix walks
      // (the renderer's, the batcher's, the texture streamer's) have nothing to compose for it. A posed part
      // left to them was composed again on every walk (a village-sized level with ~170 character parts: 1–2 walks a frame).
      o.matrixAutoUpdate = false;
      o.matrixWorldAutoUpdate = false;
      if (node !== null) tellsMoves(o, true);
      // Posed by its hierarchy every frame: its shadow is drawn every frame, never cached.
      if (node !== null && animated) o.userData[MOVING_CASTER_KEY] = true;
      h.parts.push(part);
      for (const g of gates) g.sw.parts.push(part);
      if (surface) this.surfaces?.added(o);
      const nearest = gates[gates.length - 1];
      if (nearest !== undefined) o.traverse((x) => void (x.userData[LOD_OWNER_KEY] = nearest.sw.lod));
      this.gate(part);
      // A static mesh's child nodes would come into the scene with it: they hang beside it, their offset baked.
      if (baked && o.children.length > 0 && (o as THREE.Light).isLight !== true && o.parent !== null && o.parent !== node) {
        const parent = o.parent;
        for (const c of [...o.children]) {
          if (c.matrixAutoUpdate) c.updateMatrix();
          h.hoists.push({ object: c, from: o, owner: sub, root, matrix: c.matrix.clone(), matrixAutoUpdate: c.matrixAutoUpdate });
          this.moving += 1;
          o.remove(c);
          c.matrix.premultiply(o.matrix);
          c.matrixAutoUpdate = false;
          parent.add(c);
          this.moving -= 1;
          visit(c, gates);
        }
      }
    };
    visit(sub, outerGates);
  }

  /**
   * Watch a node of a shown subtree that draws nothing itself: a child added
   * below it later is taken in like the rest (drawn, gated by the same LOD
   * levels), one removed is let go. Without it, a mesh added deeper into a
   * shown model would never be drawn (only what is added to the entity's
   * node itself announces itself).
   */
  private watch(h: Holding, o: THREE.Object3D, node: EntityNode | null, animated: boolean, owner: THREE.Object3D, root: THREE.Object3D, gates: readonly Gate[]): void {
    if (o === node) return;
    const added = (e: { child: THREE.Object3D }): void => {
      if (this.moving > 0 || e.child.parent !== o) return;
      this.collect(h, e.child, node, animated, root, gates);
      if (node !== null) this.place(node);
      this.changed(node);
    };
    const removed = (e: { child: THREE.Object3D }): void => {
      if (this.moving > 0) return;
      const gone = e.child;
      const within = (x: THREE.Object3D): boolean => {
        for (let n: THREE.Object3D | null = x; n !== null; n = n.parent) if (n === gone) return true;
        return false;
      };
      this.releaseWhere(h, (x) => x.owner === gone || within('lod' in x ? x.lod : x.object));
      this.changed(node);
    };
    o.addEventListener('childadded', added as never);
    o.addEventListener('childremoved', removed as never);
    h.watches.push({ object: o, owner, root, added, removed });
  }

  /** Let go of what came from `owner` (null: everything): parts leave the scene, moved nodes go back. */
  private release(h: Holding, owner: THREE.Object3D | null): void {
    this.releaseWhere(h, (x) => owner === null || x.owner === owner || x.root === owner);
  }

  /** Let go of the parts, switches, moved and watched nodes `mine` picks. */
  private releaseWhere(h: Holding, mine: (x: Part | LodSwitch | Hoist | Watch) => boolean): void {
    h.hung = null;
    const keepParts: Part[] = [];
    for (const p of h.parts) {
      if (!mine(p)) {
        keepParts.push(p);
        continue;
      }
      if (p.listed) this.unlistObject(p.object);
      p.listed = false;
      p.fading = false;
      this.fading.levels?.drop(p);
      this.fading.parts?.drop(p.object);
      this.surfaces?.removed(p.object);
      // Gone for good from what this graph holds (a merged copy of it goes too).
      this.membership?.dropped(p.object);
      if (p.gates.length > 0) p.object.traverse((x) => dropMark(x.userData, LOD_OWNER_KEY));
      dropMark(p.object.userData, MOVING_CASTER_KEY);
      tellsMoves(p.object, false);
      p.object.matrixAutoUpdate = p.matrixAutoUpdate;
      p.object.matrixWorldAutoUpdate = p.matrixWorldAutoUpdate;
    }
    h.parts = keepParts;
    const keepSwitches: LodSwitch[] = [];
    for (const sw of h.switches) {
      if (!mine(sw)) {
        keepSwitches.push(sw);
        continue;
      }
      this.switches.delete(sw);
      this.movedSwitches.delete(sw);
      this.lodPick.near.delete(sw);
      dropMark(sw.lod.userData, LOD_LEVEL_KEY);
    }
    h.switches = keepSwitches;
    const keepHoists: Hoist[] = [];
    for (const m of h.hoists) {
      if (!mine(m)) {
        keepHoists.push(m);
        continue;
      }
      this.moving += 1;
      m.object.removeFromParent();
      m.object.matrix.copy(m.matrix);
      m.object.matrixAutoUpdate = m.matrixAutoUpdate;
      m.from.add(m.object);
      this.moving -= 1;
    }
    h.hoists = keepHoists;
    const keepWatches: Watch[] = [];
    for (const w of h.watches) {
      if (!mine(w)) {
        keepWatches.push(w);
        continue;
      }
      w.object.removeEventListener('childadded', w.added as never);
      w.object.removeEventListener('childremoved', w.removed as never);
    }
    h.watches = keepWatches;
  }

  /** In the scene or not, as its LOD levels and the hidden entities say. */
  private gate(p: Part): void {
    let shown = !p.hidden && !p.cut && !p.hiddenAbove;
    for (const g of p.gates) {
      if (g.sw.active !== g.level) {
        shown = false;
        break;
      }
    }
    // A fading entity's part is drawn by the fader in its place (where it can: else whole until it is cut).
    const gone = Math.max(p.fade, p.arriving);
    // (Drawn again, or its entity is not to be seen: it is no more on its way out of the level it was drawn at.)
    if (shown || p.hidden || p.cut || p.fade > 0) this.fading.levels?.back(p.object);
    const fading = shown && gone > 0 && this.fading.parts !== null && this.fading.parts.show(p.object, gone);
    if (p.fading && !fading) this.fading.parts?.hide(p.object);
    p.fading = fading;
    const on = shown && !fading;
    if (on === p.listed) return;
    p.listed = on;
    p.hears = null;
    if (p.gates.length > 0) this.fading.levels?.shown(p.object, on);
    if (on) this.listObject(p.object);
    else this.unlistObject(p.object);
  }

  private place(node: EntityNode, i = this.world.indexOf(node.entityId)): void {
    if (i === undefined) return;
    const src = this.world.world;
    const base = i * 16;
    const m = node.matrix.elements;
    const mw = node.matrixWorld.elements;
    m[0] = mw[0] = src[base]!; m[1] = mw[1] = src[base + 1]!; m[2] = mw[2] = src[base + 2]!; m[3] = mw[3] = src[base + 3]!;
    m[4] = mw[4] = src[base + 4]!; m[5] = mw[5] = src[base + 5]!; m[6] = mw[6] = src[base + 6]!; m[7] = mw[7] = src[base + 7]!;
    m[8] = mw[8] = src[base + 8]!; m[9] = mw[9] = src[base + 9]!; m[10] = mw[10] = src[base + 10]!; m[11] = mw[11] = src[base + 11]!;
    m[12] = mw[12] = src[base + 12]!; m[13] = mw[13] = src[base + 13]!; m[14] = mw[14] = src[base + 14]!; m[15] = mw[15] = src[base + 15]!;
    const after = this.entityMoved.after;
    if (after.length > 0) for (let ai = 0; ai < after.length; ai += 1) after[ai]!(node.entityId);
    const surfaces = this.surfaces;
    surfaces?.placed(node.entityId);
    const h = node.holds;
    if (h === undefined) return;
    const fader = this.fading.parts;
    const membership = this.membership;
    const staticChanged = this.staticChanged;
    const parts = h.parts;
    for (let pi = 0; pi < parts.length; pi += 1) {
      const p = parts[pi]!;
      const off = p.offset;
      if (off === null) continue;
      if (p.offsetIdentity) copyMatrix16(mw, p.object.matrixWorld.elements);
      else mulWorldOffset(mw, off.elements, p.object.matrixWorld.elements);
      this.written.placed += 1;
      if (p.fading) fader?.show(p.object, Math.max(p.fade, p.arriving));
      if (p.surface) surfaces?.moved(p.object);
      if (!p.listed) continue;
      tellPlaced(p, membership);
      if (staticChanged !== null) {
        const u = p.object.userData;
        if (u[STATIC_CASTER_KEY] === true || typeof u[STATIC_KEY] === 'string') this.noteStatic(p.object, true);
      }
    }
    const switches = h.switches;
    const movedSwitches = this.movedSwitches;
    for (let si = 0; si < switches.length; si += 1) {
      const sw = switches[si]!;
      const off = sw.offset;
      if (off === null) continue;
      if (sw.offsetIdentity) copyMatrix16(mw, sw.lod.matrixWorld.elements);
      else mulWorldOffset(mw, off.elements, sw.lod.matrixWorld.elements);
      movedSwitches.add(sw);
    }
  }

  /**
   * In the scene's children without leaving its logical parent: three walks
   * `children` to draw and to update world matrices, and a listed object's
   * world matrix is either written here or composed from that parent.
   */
  private listObject(o: THREE.Object3D): void {
    if (this.inScene.has(o) || this.parked.has(o)) return;
    if (o.userData[DRAWN_ELSEWHERE_KEY] === true) this.parked.add(o, false);
    else {
      this.inScene.set(o, this.scene.children.length);
      this.scene.children.push(o);
    }
    // (What moved while it was out of the scene told nobody.)
    stirred(o);
    this.membership?.listed(o);
    this.noteStatic(o);
  }

  private unlistObject(o: THREE.Object3D): void {
    if (this.parked.delete(o)) {
      this.membership?.unlisted(o, this.lodPick.switching);
      this.noteStatic(o);
      return;
    }
    if (!this.inScene.has(o)) return;
    this.detach(o);
    this.membership?.unlisted(o, this.lodPick.switching);
    this.noteStatic(o);
  }

  /**
   * A static shadow caster changed what the static shadow map shows: where it stands, or (`moved`) anywhere. A part
   * that casts no shadow (no mesh of it does) changes nothing there: a fade, hide or level switch of it draws no map.
   */
  private noteStatic(o: THREE.Object3D, moved = false): void {
    if (this.staticChanged !== null && isStaticCaster(o) && castsAnyShadow(o)) this.staticChanged(moved ? null : o, !moved && this.lodPick.switching);
  }

  /** Out of the scene's children (no longer in `inScene`). */
  private detach(o: THREE.Object3D): void {
    const hint = this.inScene.get(o);
    if (hint === undefined) return;
    this.inScene.delete(o);
    const children = this.scene.children;
    const i = children[hint] === o ? hint : children.indexOf(o);
    if (i < 0) return;
    // The last child takes its place (no shift of every later child); its hint follows it.
    const last = children.pop()!;
    if (last !== o) {
      children[i] = last;
      if (this.inScene.has(last)) this.inScene.set(last, i);
    }
  }
}
