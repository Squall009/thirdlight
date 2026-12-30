/**
 * Where a stamped object's model is drawn: where its chunk's cells are left
 * open. A stamped object (project-model `isStampedObject`: Static, a model
 * whose row names stamp materials, in its scene's one voxel world) is also
 * cells of the world's prop overlay. Level 0 draws no face for those cells,
 * and nor does any level below the world's resolved `propCellsLevel` (the
 * derive reads them as level 0 does); the levels from it up and the far
 * field draw them. So the model draws exactly where its cells do not: where
 * the chunk its origin stands in is drawn at a level below `propCellsLevel`,
 * read from the one mask of the levels drawn (the batches' near cover,
 * `NearCoverWire.levels`, through {@link VoxelDrawnLevels}). The mask is the
 * streamer's own choice, so it holds with a second focus and with level 0
 * held back at speed, and on a world with no mesh rings (baked to 0.5 m or
 * 1 m, near-only) the cut is the level-0 edge of the same mask.
 *
 * Inside the mesh rings a model also ends by its size (project-model
 * `objectDrawEndM`: where its box's largest extent falls under the tier's far error); never
 * on a level-0 chunk. Its cells are not drawn there either: something that
 * small is not seen. Its own cull size does not end it there (the render
 * graph keeps its last level, `setKeepLastLevel`): the end by size and the
 * band's end do, as for the large plants.
 *
 * It never pops where the mask says: when its chunk flips between the model
 * and the cells it fades in time over the world's fade time, from where a fade
 * it was in had come, and near its end it dithers out over the end's last
 * share: the plants' rule (`copyGoneSteps`, the same presence word), read here
 * on the CPU a model at a time. The share gone goes to the render graph
 * (`setFades`), whose fader draws the model thinned by the shared dither
 * (part-fades.ts); the cells are opaque under it.
 *
 * Where no mask is known for the world (no page draws it here) the model is
 * cut at the world's detail ring round the camera, across the ground, as
 * before the mask; `?propCells=level0` (a bench switch, never stored) keeps
 * that cut and draws prop cells from level 1 up, a "before" to picture.
 *
 * Kept apart from the models' realization: it knows nothing of files or
 * materials, only which realized objects are stamped, where they stand and
 * what the mask says; the render graph takes the set it cuts
 * (`RenderGraph.setCut`), as the simulation's hidden objects.
 */
import { isStampedObject, objectDrawEndM, resolveVoxelWorld, type QualityLevelConfig, type ResolvedVoxelDraw, type VoxelWorldComponent } from '@thirdlight/project-model';
import { CPU_SCALAR_OPS } from '@thirdlight/shared';
import * as THREE from 'three';
import { copyGoneSteps, copyPresenceAt, copyPresenceWord } from './copy-rows-rule';
import type { SceneAdapterModels } from './models';
import type { RenderGraph } from './render-graph';
import { KeptEyes, nearestAcross, type EyeList } from './view-eyes';
import type { CoverTint } from './voxel-cover-tint';
import type { WorldPicture } from './voxel-near-parts';

/** A realized object as the cut reads it: its id, its Static flag and its components. */
export interface StampCandidateDoc {
  readonly id: string;
  readonly static?: boolean;
  readonly components: Readonly<Record<string, unknown>>;
}

/**
 * The one mask of the levels a page draws its voxel worlds at, as the stamped models' cut reads it: `at` the level a
 * world's near field draws the chunk at a page position (metres) at (null: none, the far field's or nothing's;
 * undefined: the world is not drawn here), `version` what changes whenever `at`'s answers may have.
 */
export interface VoxelDrawnLevels {
  at(world: string, x: number, y: number, z: number): number | null | undefined;
  version(world: string): number | undefined;
  /**
   * Each drawn world's ends from `of` (its kit pieces' end and band share, its cover's reach; null: unknown, none), and
   * the voxel materials' ground cover tints (absent: as they were; voxel-cover-tint.ts).
   */
  setDrawEnds?(of: (world: string) => Pick<ResolvedVoxelDraw, 'piecesEndM' | 'fadeBandShare' | 'coverReachM'> | null, coverTints?: ReadonlyMap<number, CoverTint>): void;
  /** The farthest any world's near field draws from a page position (metres; its near cover's farthest corner) in picture `slot` (the first), null where none draws. */
  nearReach?(x: number, y: number, z: number, slot?: number): number | null;
  /** The pictures the frame draws, the first one first, their cameras as they are drawn (before {@link nearReach} is asked for them): each shows the near ground of its own view. */
  seen?(pictures: readonly WorldPicture[]): void;
  /** Whether a world is drawn whose surroundings of the pictures' eyes are still on their way: their light, or their materials' textures. */
  arriving?(): boolean;
}

/**
 * The page query that restores the cut as it was before the mask (`?propCells=level0`): prop cells drawn in the mesh
 * rings and the models cut at the detail ring round the camera, a "before" to picture. A bench switch, never stored.
 */
export const PROP_CELLS_URL_PARAM = 'propCells';

/** The level prop cells are drawn from that a page's query asks for (1 for `?propCells=level0`; null: the world's). */
export function propCellsFromUrl(search: string): number | null {
  return new URLSearchParams(search).get(PROP_CELLS_URL_PARAM) === 'level0' ? 1 : null;
}

/**
 * Whether a stamped object's model draws on a chunk drawn at `level` (null: none, its cells are the far field's) at
 * `distM` from the camera: on level 0 always; on a coarser level that leaves its cells open (below `propCellsLevel`)
 * while inside its end (`endM`); never where its cells draw.
 */
export function modelDrawnAt(level: number | null, distM: number, endM: number, propCellsLevel: number): boolean {
  if (level === null) return false;
  if (level === 0) return true;
  return level < propCellsLevel && distM <= endM;
}

/** Where an object of size `sizeM` (its box's largest extent) ends at a world's draw distances (0 or less: unknown, the band's end). */
export function stampedEndM(sizeM: number, draw: Pick<ResolvedVoxelDraw, 'detailM' | 'bandEndM' | 'pixelsPerRadian' | 'farErrorPixels'>): number {
  return sizeM > 0 ? objectDrawEndM(sizeM, draw) : draw.bandEndM;
}

/** The detail reach of a world (metres): its detail ring at `level` (null: the scene's own), as the streamer draws it. */
export function stampedDrawReach(c: VoxelWorldComponent, level: QualityLevelConfig | null): number {
  return resolveVoxelWorld(c, level).draw.detailM;
}

/** Where a world's mesh rings end (metres): its load ring at `level`, past which the far field draws it. */
export function meshRingsReach(c: VoxelWorldComponent, level: QualityLevelConfig | null): number {
  return resolveVoxelWorld(c, level).draw.meshRingsEndM;
}

/** The farthest a world's ground cover reaches at `level` (metres): its detail ring, cover's host. */
export function coverReach(c: VoxelWorldComponent, level: QualityLevelConfig | null): number {
  return resolveVoxelWorld(c, level).draw.coverReachM;
}

/** The objects of `objects` (id, x, z, reach) farther than their reach from the camera at (x, z), across the ground. */
export function cutBeyondReach(objects: Iterable<readonly [string, number, number, number]>, camX: number, camZ: number): Set<string> {
  const out = new Set<string>();
  for (const [id, x, z, reach] of objects) {
    const dx = x - camX;
    const dz = z - camZ;
    if (dx * dx + dz * dz > reach * reach) out.add(id);
  }
  return out;
}

const NONE: ReadonlySet<string> = new Set();
const NO_FADES: ReadonlyMap<string, number> = new Map();

/** Where a stamped model stands against the mask: at its place (its cells open there) or not, and its presence word. */
interface Presence {
  place: boolean;
  /** `copyPresenceWord` of the fade it is in (0: none). */
  word: number;
}

/**
 * How much of a stamped model is gone (0 whole … 1 gone) at `distM` from the camera at `nowS`: its presence (`p`) and,
 * off level 0, its end (`endM`, dithered over the last `share`), as the plants' copies are thinned.
 */
export function stampedGone(p: Presence, level: number | null, distM: number, endM: number, nowS: number, draw: Pick<ResolvedVoxelDraw, 'fadeS' | 'fadeBandShare'>): number {
  if (!p.place && p.word === 0) return 1;
  const end = level === 0 ? 0 : endM;
  return copyGoneSteps(CPU_SCALAR_OPS, p.word, nowS, draw.fadeS, distM, 1, end, end, end, draw.fadeBandShare);
}

/** How long (seconds) and over what way of the camera (metres, across the ground) an answer of the cut stands. */
const HOLD_S = 0.2;
const HOLD_STEP_M = 0.25;

export class StampedDrawCut {
  /**
   * `levelZeroCut`: the cut as before the mask (the page's `?propCells=level0` bench switch): every stamped model past
   * its world's detail ring round the camera is cut, whatever the levels drawn.
   */
  constructor(readonly levelZeroCut = false) {}

  /** The model rows given at creation that are stamped (read once; rows found later are asked of `rowOf`). */
  givenStamped: ReadonlySet<string> | null = null;
  /** Each loaded scene's voxel world objects (its one world names the reach; none or several: nothing is stamped). */
  private readonly worlds = new Map<string, Map<string, VoxelWorldComponent>>();
  /** Realized instance sets, by id: their scene (whose one voxel world's draw distances end their copies). */
  private readonly sets = new Map<string, string>();
  /** Each scene's revision of its voxel worlds as its sets' draw distances read them, from one counter for all scenes. */
  private readonly drawRevisions = new Map<string, number>();
  private drawCounter = 0;
  /** Realized objects the stamp rule takes, by id: their scene and model. */
  private readonly candidates = new Map<string, { readonly sceneId: string; readonly assetId: string }>();
  private cut: ReadonlySet<string> = NONE;
  /** The objects thinned now by their share gone (0 … 1, neither end), and the objects that keep their last level. */
  fades: ReadonlyMap<string, number> = NO_FADES;
  /** The last update gave {@link fades} anew (some fade now or some did before it): the render graph takes them. */
  fadesChanged = false;
  keepLast: ReadonlySet<string> = NONE;
  /** Each object's place against the mask and its fade (objects of a world with a mask only). */
  private readonly presence = new Map<string, Presence>();
  /**
   * Objects drawn and cut at the last update, those of them thinned (`fading`: coming, going or at their end), and how
   * many stood on each level the mask answered (`none`: the far field's; `unknown`: no mask for the world, cut by
   * distance): what a test and a bench count.
   */
  counts: { drawn: number; cut: number; fading: number; levels: Record<string, number> } = { drawn: 0, cut: 0, fading: 0, levels: {} };
  /** Every stamped object cut whatever its distance (a GPU measurement's `stamped` ring hidden; the counts stay the reach's). */
  private hidden = false;

  /**
   * Some model's fade in time is still running: its share gone moves with the clock alone, so a host drawing on demand
   * (the Scene view) must draw again even with the camera still, or the model would stay at its first fade step.
   */
  get animating(): boolean {
    for (const p of this.presence.values()) if (p.word !== 0) return true;
    return false;
  }

  /** Cuts every stamped object from the next update on (true), or only those past their reach again (false). */
  hide(hidden: boolean): void {
    this.objects += 1;
    this.hidden = hidden;
  }

  /** An object realized with its scene (null: spawned, never stamped). */
  realized(e: StampCandidateDoc, sceneId: string | null): void {
    this.released(e.id);
    if (sceneId === null) return;
    const world = e.components['voxelWorld'] as VoxelWorldComponent | undefined;
    if (world !== undefined) {
      let m = this.worlds.get(sceneId);
      if (m === undefined) this.worlds.set(sceneId, (m = new Map()));
      m.set(e.id, world);
      this.drawRevisions.set(sceneId, (this.drawCounter += 1));
    }
    if (e.components['instances'] !== undefined) {
      this.sets.set(e.id, sceneId);
      this.drawCounter += 1;
    }
    if (!isStampedObject(e)) return;
    const assetId = (e.components['model'] as { asset: { assetId: string } }).asset.assetId;
    this.candidates.set(e.id, { sceneId, assetId });
  }

  /**
   * The detail reach of world `world` at `level` (metres): as its stamped objects' (a scene whose voxel world objects
   * name it alone); null: no loaded scene draws it so. The large plants are cut at it too (voxel-plants-draw.ts).
   */
  reachOf<T = number>(world: string, level: QualityLevelConfig | null, of: (c: VoxelWorldComponent, level: QualityLevelConfig | null) => T = stampedDrawReach as (c: VoxelWorldComponent, level: QualityLevelConfig | null) => T): T | null {
    for (const m of this.worlds.values()) {
      const first = m.values().next().value!;
      if (first.world === world && [...m.values()].every((c) => c.world === world)) return of(first, level);
    }
    return null;
  }

  /**
   * An instance set's scene's draw distances at `level`, through `of` (its scene's voxel world objects name one world);
   * null: not a realized set, or its scene draws no one world.
   */
  setDrawOf<T>(id: string, level: QualityLevelConfig | null, of: (c: VoxelWorldComponent, level: QualityLevelConfig | null) => T): T | null {
    const scene = this.sets.get(id);
    const m = scene === undefined ? undefined : this.worlds.get(scene);
    const first = m?.values().next().value;
    if (m === undefined || first === undefined) return null;
    for (const c of m.values()) if (c.world !== first.world) return null;
    return of(first, level);
  }

  /**
   * A number that changes whenever {@link setDrawOf} may answer otherwise for `id` at the same level: the set's scene,
   * or that scene's voxel worlds, changed (-1: not a realized set). A set asks its end again only then.
   */
  setDrawRevision(id: string): number {
    const scene = this.sets.get(id);
    return scene === undefined ? -1 : (this.drawRevisions.get(scene) ?? 0);
  }

  /** Monotonic version covering all scenes' draw ends. */
  setDrawVersion(): number {
    return this.drawCounter;
  }

  /** Every set's draw distances may answer otherwise (the quality level they are read at changed). */
  touchSetDraws(): void {
    for (const scene of this.worlds.keys()) this.drawRevisions.set(scene, (this.drawCounter += 1));
  }

  /** Each stamped model's size once known (metres, its box's largest extent; what its end by size reads). */
  private readonly sizes = new Map<string, number>();

  /** A stamped model's size, read from `node` until it is known (its mesh arrived), then kept. */
  sizeOf(id: string, node: () => THREE.Object3D | null | undefined): number {
    let h = this.sizes.get(id);
    if (h === undefined) {
      h = nodeSize(node());
      if (h > 0) this.sizes.set(id, h);
    }
    return h;
  }

  /** Whether a realized object is stamped (its model drawn where its cells are not). */
  isCandidate(id: string): boolean {
    return this.candidates.has(id);
  }

  /** An object went. */
  released(id: string): void {
    this.objects += 1;
    this.candidates.delete(id);
    if (this.sets.delete(id)) this.drawCounter += 1;
    this.sizes.delete(id);
    this.presence.delete(id);
    for (const [scene, m] of this.worlds) {
      if (!m.delete(id)) continue;
      this.drawRevisions.set(scene, (this.drawCounter += 1));
      if (m.size === 0) this.worlds.delete(scene);
    }
  }

  /** What {@link holds} last let through: the eyes, when, the level, the levels' version and the objects'. */
  private readonly askedFrom = new KeptEyes();
  private readonly asked = { at: Number.NaN, level: null as QualityLevelConfig | null, levels: null as VoxelDrawnLevels | null, drawn: 0, objects: -1 };
  /** Counts what changes who is stamped, or hides them. */
  private objects = 0;

  /**
   * Whether the last update's answer still stands for these eyes: no fade runs, the levels drawn are the same
   * and each is within a step of where it was asked. Asked again a few times a second at least (a model's size
   * or its row may have arrived). False: update now.
   */
  holds(eyes: EyeList, level: QualityLevelConfig | null, levels: VoxelDrawnLevels | null, nowS: number): boolean {
    const a = this.asked;
    let drawn = 0;
    if (levels !== null) for (const m of this.worlds.values()) for (const c of m.values()) drawn = (Math.imul(drawn, 31) + (levels.version(c.world) ?? -1)) | 0;
    const same = a.objects === this.objects && a.level === level && a.levels === levels && a.drawn === drawn && this.fades.size === 0 && !this.fadesChanged && nowS >= a.at && nowS - a.at < HOLD_S && this.askedFrom.hold(eyes, HOLD_STEP_M) && !this.animating;
    if (same) return true;
    this.askedFrom.keep(eyes);
    a.at = nowS;
    a.level = level;
    a.levels = levels;
    a.drawn = drawn;
    a.objects = this.objects;
    return false;
  }

  /**
   * The objects cut for these eyes, by the one nearest to each: each stamped one (its model's row says so, `stamped`) whose chunk the mask
   * `levels` says draws its cells (or that is past its end inside the mesh rings), or, where no mask is known for its
   * world, that is farther than its world's detail ring at `level`. Returns the new set when it changed, else null.
   * `positionOf`: an object's world position (null: not placed yet, drawn); `sizeOf`: its model's size (metres, its box's largest extent;
   * 0 or null: not known yet, it ends at the band's end); `nowS`: the page's clock (seconds) the fades run on. The
   * objects thinned are {@link fades} after it (a new map when they changed), and those keeping their last level
   * {@link keepLast} (a new set when it changed).
   */
  update(eyes: EyeList, level: QualityLevelConfig | null, stamped: (assetId: string) => boolean, positionOf: (id: string) => readonly number[] | null, levels: VoxelDrawnLevels | null = null, sizeOf: ((id: string) => number | null) | null = null, nowS = 0): ReadonlySet<string> | null {
    const draws = new Map<string, { readonly world: string; readonly draw: ResolvedVoxelDraw } | null>();
    const drawOf = (sceneId: string): { readonly world: string; readonly draw: ResolvedVoxelDraw } | null => {
      let r = draws.get(sceneId);
      if (r === undefined) {
        const m = this.worlds.get(sceneId);
        const first = m?.values().next().value;
        r = m === undefined || first === undefined || new Set([...m.values()].map((c) => c.world)).size !== 1 ? null : { world: first.world, draw: resolveVoxelWorld(first, level).draw };
        draws.set(sceneId, r);
      }
      return r;
    };
    const next = new Set<string>();
    const placed: string[] = [];
    const byLevel: Record<string, number> = {};
    const fades = new Map<string, number>();
    const keep = new Set<string>();
    for (const [id, c] of this.candidates) {
      const w = drawOf(c.sceneId);
      if (w === null || !stamped(c.assetId)) continue;
      const p = positionOf(id);
      if (p === null) continue;
      placed.push(id);
      const dist = nearestAcross(eyes, p[0]!, p[2]!);
      const at = this.levelZeroCut || levels === null ? undefined : levels.at(w.world, p[0]!, p[1]!, p[2]!);
      const key = at === undefined ? 'unknown' : at === null ? 'none' : String(at);
      byLevel[key] = (byLevel[key] ?? 0) + 1;
      if (at === undefined) {
        // No mask: cut whole by distance, no fade, the model's own cull size stands.
        this.presence.delete(id);
        if (dist > w.draw.detailM) next.add(id);
        continue;
      }
      const gone = stampedGone(this.presenceOf(id, at, w.draw.propCellsLevel, nowS, w.draw.fadeS), at, dist, stampedEndM(sizeOf?.(id) ?? 0, w.draw), nowS, w.draw);
      if (gone >= 1) next.add(id);
      else {
        // Its last level is kept on level 0 too: level 0 draws no face for its cells, so its own cull there would leave
        // a hole that a coarser chunk nearer the camera (whose model is kept) does not have; it ends by its size and the
        // band's end, as the plants.
        keep.add(id);
        if (gone > 0) fades.set(id, gone);
      }
    }
    this.counts = { drawn: placed.length - next.size, cut: next.size, fading: fades.size, levels: byLevel };
    if (this.hidden) {
      for (const id of placed) next.add(id);
      fades.clear();
    }
    // Every update while any fades: their shares move with the clock and the camera.
    this.fadesChanged = fades.size > 0 || this.fades.size > 0;
    if (this.fadesChanged) this.fades = fades;
    if (keep.size !== this.keepLast.size || [...keep].some((id) => !this.keepLast.has(id))) this.keepLast = keep;
    const same = next.size === this.cut.size && [...next].every((id) => this.cut.has(id));
    if (same) return null;
    this.cut = next;
    return next;
  }

  /**
   * Where object `id` stands now against the mask (its chunk drawn at `at`): a flip of its place starts a fade in or
   * out from where the last had come (no jump); a finished fade is forgotten. An object seen first takes its place at
   * once (a world does not open with its models fading in).
   */
  private presenceOf(id: string, at: number | null, propCellsLevel: number, nowS: number, fadeS: number): Presence {
    const place = at !== null && (at === 0 || at < propCellsLevel);
    let p = this.presence.get(id);
    if (p === undefined) {
      this.presence.set(id, (p = { place, word: 0 }));
      return p;
    }
    if (p.place !== place) {
      const present = p.word === 0 ? (p.place ? 1 : 0) : copyPresenceAt(p.word, nowS, fadeS).present;
      p.word = copyPresenceWord(nowS - (place ? present : 1 - present) * fadeS, place);
      p.place = place;
    } else if (p.word !== 0 && copyPresenceAt(p.word, nowS, fadeS).done) p.word = 0;
    return p;
  }
}

/** A model's size (metres, its box's largest extent) from its realized node's bounds, once it has any (0 while its mesh has not arrived). */
export function nodeSize(node: THREE.Object3D | null | undefined): number {
  if (node == null) return 0;
  const box = new THREE.Box3().setFromObject(node);
  return box.isEmpty() ? 0 : Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z);
}

/**
 * A frame's cut: the stamped objects of `cut` whose cells the levels drawn (`levels`; null: none known, each world's
 * detail ring round the eye nearest to an object at `level`) say are drawn, given the render graph when the set changed. Whether a model
 * is stamped is its row's word (`stamped`): a row given at creation (Play and exports) or one `rowOf` answers (the
 * Scene view's live rows, rows a build's catalog found later). `again`: asked for one more frame while a fade runs (a
 * host drawing on demand).
 */
export function applyStampedCut(cut: StampedDrawCut, graph: Pick<RenderGraph, 'world' | 'node' | 'setCutAndFades' | 'setKeepLastLevel'>, models: SceneAdapterModels | undefined, level: QualityLevelConfig | null, eyes: EyeList, levels: VoxelDrawnLevels | null = null, nowS = performance.now() / 1000, again?: () => void): void {
  if (models === undefined) return;
  const given = (cut.givenStamped ??= new Set(models.assets.filter((r) => r.stamped === true).map((r) => r.assetId)));
  const stamped = (assetId: string): boolean => given.has(assetId) || models.rowOf?.(assetId)?.stamped === true;
  const world = graph.world;
  if (cut.holds(eyes, level, levels, nowS)) return;
  const next = cut.update(eyes, level, stamped, (id) => {
    const i = world.indexOf(id);
    return i === undefined ? null : [world.world[i * 16 + 12]!, world.world[i * 16 + 13]!, world.world[i * 16 + 14]!];
  }, levels, (id) => cut.sizeOf(id, () => graph.node(id)), nowS);
  graph.setKeepLastLevel(cut.keepLast);
  if (next !== null || cut.fadesChanged) graph.setCutAndFades(next, cut.fadesChanged ? cut.fades : null);
  if (cut.animating) again?.();
}
