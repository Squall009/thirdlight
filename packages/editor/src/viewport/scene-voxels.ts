/**
 * The voxel worlds the Scene view draws: every world a `voxelWorld` object
 * in the open scenes names, streamed around the point the view orbits and
 * drawn in the adapter's scene by the chunk views Play draws with
 * (`VoxelWorldDraws`). The worlds stream in a worker
 * (scene-voxels-worker.ts), which reads the region files by range from the
 * backend and derives in workers of its own, so this page only replaces
 * chunk draws, a batch at a time, and draws a frame after each.
 *
 * As in a game, a world's first object gives its settings (ring, sections)
 * and its cell 0 lies at the world origin; nothing collides in the editor.
 * An edit applied by the command route (the editor's, MCP's) arrives as the
 * feed's `voxelsChanged` and is handed to the worker, which reads the
 * chunks it names again; the view shows it without a reload.
 *
 * Detail pieces are the project's voxel kits, read when the first world
 * opens (through the command route; their GLBs from the backend); a
 * material no kit binds draws plain voxel faces. The worker derives with the
 * piece table of those kits, the draws use the same. A kit set or deleted,
 * or a settings change (the piece seed), by any client, reads them again:
 * the worker sets the new table, which derives again only the chunks whose
 * pieces it changes, and the draws take the new kits when that swap
 * arrives, so a chunk is never drawn with the other table's pieces. Meshes
 * stay loaded across kit changes (a mesh already read is not read again).
 *
 * The worlds' material tables are built from the project's material
 * records as the Scene view holds them (`setMaterials`, on every material
 * change by any client): a record's colour, tile or depth changed rewrites
 * the tables only, with no chunk derived or meshed again.
 *
 * Their texture sets stream into the material pool from the backend's
 * per-material map files, as Play's stream from the build's, sized by the
 * view's quality level.
 *
 * Relief is the view's quality level's, as in Play: how finely near
 * surfaces are carved and the world's relief distance scaled by it (the
 * other distances stay the scene's own); a change of either, or an edit of
 * the level, reaches an open world without reopening it.
 *
 * A world's structure grids are drawn where their `voxelStructure` objects
 * stand (their position and yaw), with the world's surface and piece batches
 * as in Play: the worker streams each grid in its own frame. An object moved
 * or turned (a gizmo drag included, read each frame) moves its grid's draws
 * at once, with nothing read or derived again. A click on a grid's voxels
 * selects its object (`pick`: the worker walks every world and its grids,
 * each in its own frame); the selection's box is the structure's.
 *
 * Ground cover grows as in a game: what the project's dressings grow is
 * read with the kits (and again when a dressing or a material's dressing
 * changes), the boxes of the static model objects it keeps clear of are
 * read from the objects as drawn; both go to the worker, which makes each
 * chunk column's cover and sends it with the draws.
 *
 * A world's large plants are read from the backend by tile within the
 * world's detail reach of the point the view orbits, let go past it, and a
 * held tile read again when the feed names it (scene-plants.ts); drawn as in
 * Play.
 */
import { flowFieldOf } from '@thirdlight/project-model/fluid-flow';
import type { QualityLevelConfig } from '@thirdlight/project-model';
import { resolveVoxelWorld, type ResolvedVoxelWorld, type VoxelWorldComponent } from '@thirdlight/project-model/voxel-world';
import { structureGridBox } from '@thirdlight/project-model/voxel-structure';
import type { VoxelTextureMap } from '@thirdlight/project-model/voxel-materials';
import { CHUNK_EDGES, flowFieldKey, GridFrame, type CoverClearBoxes, gridDrawName, gridPlacementProblem, VOXEL_SIZE_M, WORLD_GRID_ID, worldRelief, type FarLightLook, type GridPlacement, type PlacedGrid, type ReliefSettings } from '@thirdlight/voxel';
import type { VoxelsChangedPayload } from '@thirdlight/protocol';
import { CoverTintsHeld, VoxelKitMeshes, VoxelWorldDraws, drawnLevelsOf, type VoxelDrawnLevels, MAP_FILE_UNLISTED, wholeFileSource, type SceneAdapter, type StreamSource, type VoxelMapFile, type VoxelGridRenderer, type VoxelKitSet, type VoxelLookRecord } from '@thirdlight/three-adapter';
import { routeFarLight } from '../voxel-world/far-light-read';
import { backendCoverTintHost, pageKitPieces, readVoxelKits, type KitRoute, type ProjectVoxelKits } from '../voxel-world/kit-pieces';
import * as THREE from 'three';
import type { ProjectedEntity } from '../session/projection';
import { type ScenePickHit, type SceneSurfaceRead, type SceneVoxelsIn, type SceneVoxelsOut, type WorldExtent } from '../voxel-world/scene-voxels-wire';
import type { MapPlantTile, MapStructure } from './world-map-markers';
import { WaterLeakMarkers, type WaterLeakMark } from './water-leaks';
import { ScenePlants, type PickedPlant } from './scene-plants';
import { SceneVoxelViews } from './scene-voxel-views';
import { SceneFarViews } from './scene-voxels-far';
import { workerStartedAgain, type WorkerStartedAgain } from './worker-started-again';

/** Where the editor reads a project's voxel worlds: the backend's route of a world and the headers it needs. */
export interface SceneVoxelsSource {
  url(world: string): string;
  readonly headers: Readonly<Record<string, string>>;
  /** Where the project's voxel kits and their models are read (absent: no kits, no pieces). */
  readonly kits?: KitRoute;
}

export interface SceneVoxelsHost {
  readonly adapter: () => SceneAdapter;
  readonly requestRender: () => void;
  readonly source: SceneVoxelsSource | null;
  /** An object's local transform as drawn now (a gizmo drag's included; null: not drawn). */
  readonly localOf?: (id: string) => { readonly position: readonly number[]; readonly rotation: readonly number[] } | null;
  /** A voxel material texture's map file (the backend makes it once); absent: the surfaces draw flat colours. */
  readonly mapBytes?: (map: VoxelTextureMap, texture: string) => Promise<Uint8Array>;
  /** The view's overlay group (what is drawn over the scene: where water bodies leak); absent: not drawn. */
  readonly overlay?: THREE.Object3D;
  /**
   * The boxes of the props ground cover keeps clear of, as drawn now (world metres, six floats a prop: least corner,
   * greatest), and whether a prop's model is still loading (asked again then); absent: none.
   */
  readonly coverClear?: (entities: readonly ProjectedEntity[]) => { readonly ids: readonly string[]; readonly boxes: Float32Array; readonly pending: boolean };
}

type WorldState = Extract<SceneVoxelsOut, { t: 'state' }>;

/** A structure object as the view draws its grid: its world, grid id, its cells' box (the definition's), its place. */
interface StructureDraw {
  readonly world: string;
  readonly grid: number;
  /** The component as synced (its box is made again only when it changes). */
  readonly def: Readonly<Record<string, unknown>>;
  readonly box: { readonly min: readonly number[]; readonly max: readonly number[] } | null;
  /** Where its object is stored, and where its draws were last put (undefined: not yet). */
  readonly place: GridPlacement;
  drawn?: GridPlacement;
}

/** The place an object's transform gives its structure grid: its position and its turn about the vertical (null: not a place). */
function placeOf(grid: number, t: { readonly position: readonly number[]; readonly rotation: readonly number[] }): GridPlacement | null {
  const q = t.rotation;
  const place: GridPlacement = { gridId: grid, position: [t.position[0]!, t.position[1]!, t.position[2]!], yawRad: 2 * Math.atan2(q[1]!, q[3]!) };
  return gridPlacementProblem(place) === null ? place : null;
}

/** A structure's cells' box (inclusive, its own grid's cells) from its definition (null: one its generator refuses). */
function structureCells(c: Record<string, unknown>): { min: number[]; max: number[] } | null {
  try {
    const b = structureGridBox(c);
    return { min: [b.minX, b.minY, b.minZ], max: [b.maxX, b.maxY, b.maxZ] };
  } catch {
    return null;
  }
}

/** Whether the level the view draws at stays (false: the renderer is still coming up, and its graphics card picks one). */
const levelSettled = (adapter: SceneAdapter): boolean => adapter.qualityLevelSettled?.() !== false;

/** What of a world's settings it is opened again for: all but its relief, which reaches it while it is open. */
const openedWith = (s: ResolvedVoxelWorld): string => JSON.stringify({ ...s, levels: { ...s.levels, relief: 0 }, reliefSteps: 0 });

/** A world's relief: its quality level's points, the scene's relief distance scaled by the level (never past level 0). */
const reliefOf = (s: ResolvedVoxelWorld): ReliefSettings => worldRelief({ levels: { ...s.levels, relief: Math.min(s.levels.relief, s.levels.level0) }, reliefSteps: s.reliefSteps });

/** What of a kit read the pieces depend on (the material records read with it reach the draws through `setMaterials`). */
const kitsKeyOf = (k: ProjectVoxelKits): string => JSON.stringify([k.kits, k.seed, k.damaged ?? []]);

/** Frames between reads of the keep-clear boxes while a prop's model is still loading. */
const CLEAR_RETRY_FRAMES = 30;

/** The worker streaming the worlds and the voxel worker it starts, next to the editor page. */
const WORKER_SCRIPT = 'voxel-view-worker.js';
const DERIVE_SCRIPT = 'voxel-worker.js';

/** Where the backend's layer compile was last told the camera stands (world metres, x and z; null: never). */
interface LayerFocusSent { at: [number, number] | null }

/** Tell the backend where the camera stands, so a layered world compiles the columns around it first; sent again only after a chunk column's move. */
function postLayerFocus(source: SceneVoxelsSource, worlds: Iterable<string>, sent: LayerFocusSent, x: number, z: number): void {
  const l = sent.at;
  const column = Math.min(...CHUNK_EDGES) * VOXEL_SIZE_M;
  if (l !== null && Math.abs(l[0] - x) < column && Math.abs(l[1] - z) < column) return;
  sent.at = [x, z];
  const body = JSON.stringify({ at: [Math.floor(x / VOXEL_SIZE_M), Math.floor(z / VOXEL_SIZE_M)] });
  for (const name of worlds) {
    // A hint only: a world that is not layered answers without work, and a lost hint costs order, never content.
    void fetch(`${source.url(name)}/layers/focus`, { method: 'POST', headers: { ...source.headers, 'content-type': 'application/json' }, body }).catch(() => undefined);
  }
}

/** The structure whose grid a pick met (undefined: the world's own cells). */
export function structureMet(voxels: Pick<SceneVoxels, 'mapInput'>, hit: ScenePickHit): MapStructure | undefined {
  return hit.grid === WORLD_GRID_ID ? undefined : voxels.mapInput().structures.find((s) => s.world === hit.world && s.place.gridId === hit.grid);
}

/**
 * The structure object whose grid a ray (world metres) meets first, nearer than `within` metres, as the worker's walk
 * through every world and its grids answers (null: none, or the world's own cells first); null at once when no
 * structure is drawn (no pick to wait for).
 */
export function structureOnRay(voxels: Pick<SceneVoxels, 'mapInput' | 'pickHit'>, origin: THREE.Vector3, dir: THREE.Vector3, within: number): Promise<string | null> | null {
  if (voxels.mapInput().structures.length === 0) return null;
  return voxels.pickHit(origin, dir, within)?.then((hit) => (hit === null ? undefined : structureMet(voxels, hit))?.id ?? null) ?? null;
}

export class SceneVoxels {
  private worker: WorkerStartedAgain | null = null;
  private draws: VoxelWorldDraws;
  /** The worlds opened, by name: the settings they were opened with. */
  private readonly open = new Map<string, string>();
  private readonly states = new Map<string, WorldState>();
  private readonly problems = new Map<string, string>();
  /** The focus last sent to the worker (cells' worth of metres apart before another is sent), and where the backend's layer compile was last told the camera stands. */
  private readonly sent: { focus: [number, number, number] | null; layer: LayerFocusSent } = { focus: null, layer: { at: null } };
  private stampMark = '';
  /** The project's kits once read (null until the first world opens), and their meshes. */
  private kits: Promise<ProjectVoxelKits> | null = null;
  private kitMeshes: VoxelKitMeshes | null = null;
  /** The kits drawn now (as read; null: none yet): a re-read finding the same changes nothing. */
  private kitsKey: string | null = null;
  /** The worlds the worker was told to open (kit changes go to these). */
  private readonly posted = new Set<string>();
  /**
   * New kits waiting for the worlds to swap in what they change (by world:
   * the swap group, −1 until the worker names it); drawn once none waits.
   */
  private pending: { set: VoxelKitSet | null; groups: Map<string, number> } | null = null;
  /** Each open world's relief (its object's, at the view's quality level). */
  private readonly relief = new Map<string, ReliefSettings>();
  /** The quality level the worlds were last synced at, as the project has it (an edited one is another object; null: none yet), and whether worlds wait to be opened until the level is settled. */
  private readonly level: { seen: QualityLevelConfig | null; awaited: boolean } = { seen: null, awaited: false };
  /** The open scenes' objects as last synced (null: none yet): a level change syncs them again. */
  private synced: readonly ProjectedEntity[] | null = null;
  /** The material records the tables are built from (kept for draws made again with a new renderer). */
  private materials: readonly VoxelLookRecord[] = [];
  /** The open scenes' structure objects (by object id), and each world's grid places as last told to the worker. */
  private readonly structures = new Map<string, StructureDraw>();
  private readonly gridsSent = new Map<string, string>();
  /** What grows on the project's voxel ground as last read with the kits (its key), told to the worker. */
  private coverKey: string | null = null;
  private coverTable: unknown = null;
  /** The keep-clear boxes last told to the worker (their key), the objects they were read from, and whether a model was still loading. */
  private clearKey = '';
  /** The spline objects last synced (the flow guides are read from them) and the flow records last told to the worker (their key). */
  private flowFrom: readonly ProjectedEntity[] = [];
  private flowKey = '';
  private clearList: CoverClearBoxes | null = null;
  private clearFrom: readonly ProjectedEntity[] = [];
  private clearPending = false;
  private clearWait = 0;
  /** Who hears of the feed's voxel changes. */
  private readonly listeners = new Set<(c: VoxelsChangedPayload) => void>();
  /** Picks waiting for the worker's answer, by id. */
  private readonly picks = new Map<number, (hit: ScenePickHit | null) => void>();
  private pickSeq = 0;
  /** The worker's answers awaited by id: surface reads and flow reads. */
  private readonly reads = new Map<number, (answer: SceneSurfaceRead | readonly number[] | null) => void>();
  /** Structure draws moved to their objects (a move, a turn, a drag's frame) and the ms it took in all (diagnostics). */
  private readonly moved = { count: 0, ms: 0, lastMs: 0 };

  /** Where the water bodies leak, marked over the scene (the backend's reports). */
  private readonly leaks: WaterLeakMarkers | null;
  /** The cells splines' last writes left alone or could not keep. */
  private readonly splineCells: WaterLeakMarkers | null;
  /** The open worlds' large plants, read from the backend and drawn by the adapter (null: no source). */
  private readonly plants: ScenePlants | null;
  /** The View menu's voxel debug views, and the rooms the see-through subjects stand in (both answered by the worker). */
  readonly views: SceneVoxelViews;
  /** What the worlds' distant views miss of the changes applied, and the ask to bring one up to date now. */
  readonly farViews = new SceneFarViews((m) => this.post(m));
  /** The levels the worlds are drawn at (their batches' one mask): where stamped models and large plants draw instead of their cells. */
  readonly levels: VoxelDrawnLevels = drawnLevelsOf(() => this.draws, () => this.coverTints.now());
  /** The ground's colour where its cover ends, read from the cover species' models as Play reads them (`coverTintsOf`). */
  private readonly coverTints = new CoverTintsHeld();
  /** The cover table and materials the tints were last read from. */
  private coverTintsKey: string | null = null;

  constructor(private readonly host: SceneVoxelsHost) {
    this.views = new SceneVoxelViews(() => host.overlay ?? null, (m) => this.post(m), () => host.requestRender());
    this.draws = this.makeDraws();
    this.leaks = host.overlay === undefined ? null : new WaterLeakMarkers(host.overlay);
    this.splineCells = host.overlay === undefined ? null : new WaterLeakMarkers(host.overlay, 'spline-cells');
    this.plants = host.source === null ? null : new ScenePlants(host.source, () => host.adapter().plants?.() ?? null, () => host.requestRender());
  }

  /** The places water bodies leak, marked in the view (an empty list clears them). */
  waterLeaks(marks: readonly WaterLeakMark[]): void {
    this.leaks?.set(marks);
  }

  /** The cells splines' last writes left alone or could not keep, marked in the view (an empty list clears them). */
  splineMarks(marks: readonly WaterLeakMark[]): void {
    this.splineCells?.set(marks);
  }

  /** Reads the project's kits once and gives the draws their pieces; resolves to the kits the worker derives with. */
  private projectKits(): Promise<ProjectVoxelKits> {
    if (this.kits !== null) return this.kits;
    const route = this.host.source?.kits;
    const none: ProjectVoxelKits = { kits: [], seed: 0 };
    const read = (route === undefined ? Promise.resolve(none) : readVoxelKits(route)).catch((e: unknown) => {
      for (const name of this.open.keys()) this.problems.set(name, `voxel kits: ${e instanceof Error ? e.message : String(e)}`);
      return none;
    });
    this.kits = read;
    void read.then((kits) => {
      // The renderer was replaced, the view disposed or the kits read again meanwhile: those draws are gone, make nothing.
      if (this.kits !== read) return;
      this.kitsKey = kitsKeyOf(kits);
      this.draws.setKits(this.kitSet(kits));
      this.setCover(kits.cover ?? null);
      this.readCoverTints(kits);
      // The large plants' models are their dressings' species, read with the kits as the cover's are.
      this.plants?.setTable(kits.cover ?? null);
    });
    return this.kits;
  }

  /** The kits the worker derives a world with now (read again until no newer read started meanwhile). */
  private async currentKits(): Promise<ProjectVoxelKits> {
    for (;;) {
      const p = this.projectKits();
      const kits = await p;
      if (p === this.kits) return kits;
    }
  }

  /** What the draws draw `kits` with: their meshes loading into the view's own (kept across kit changes). */
  private kitSet(kits: ProjectVoxelKits): VoxelKitSet | null {
    const route = this.host.source?.kits;
    this.kitMeshes ??= new VoxelKitMeshes();
    if (route === undefined) return this.kitMeshes.world(kits.kits, kits.seed);
    const p = pageKitPieces(route, kits, this.kitMeshes);
    void p.loaded.then((why) => {
      if (why === '') return;
      for (const name of this.open.keys()) this.problems.set(name, why);
      this.host.requestRender();
    });
    return p.set;
  }

  /**
   * The project's voxel kits or settings changed (setVoxelKit,
   * deleteVoxelKit, setSettings): read them again and, if they differ from
   * those drawn, hand every open world the new table; the draws take the
   * new kits once each world's swap of what they change has arrived.
   */
  kitsChanged(): void {
    const route = this.host.source?.kits;
    // Not read yet: the first world to open reads the kits as they are then.
    if (this.kits === null || route === undefined) return;
    const before = this.kits;
    const read = readVoxelKits(route).catch((e: unknown) => {
      for (const name of this.open.keys()) this.problems.set(name, `voxel kits: ${e instanceof Error ? e.message : String(e)}`);
      this.host.requestRender();
      return before;
    });
    this.kits = read;
    void read.then((kits) => {
      if (this.kits !== read) return;
      // What grows changes with a dressing or a material's dressing: the worlds' cover is made again, no chunk derived.
      this.setCover(kits.cover ?? null);
      this.readCoverTints(kits);
      this.plants?.setTable(kits.cover ?? null);
      const key = kitsKeyOf(kits);
      if (key === this.kitsKey) return;
      this.kitsKey = key;
      const groups = new Map<string, number>();
      this.pending = { set: this.kitSet(kits), groups };
      for (const name of this.posted) {
        groups.set(name, -1);
        this.post({ t: 'kits', world: name, kits: kits.kits, pieceSeed: kits.seed, damaged: kits.damaged ?? [] });
      }
      this.drawPending();
    });
  }

  /** The ground cover tints of `kits`' cover table and materials, read again when either changed. */
  private readCoverTints(kits: ProjectVoxelKits): void {
    const route = this.host.source?.kits;
    const key = JSON.stringify([kits.cover ?? null, kits.materials ?? []]);
    if (route === undefined || key === this.coverTintsKey) return;
    this.coverTintsKey = key;
    void this.coverTints.load(kits.cover ?? null, backendCoverTintHost(route, kits.materials ?? [])).then(() => this.host.requestRender());
  }

  /** What grows on the project's voxel ground (null: nothing): told to the worker when it differs from what it holds. */
  private setCover(table: unknown): void {
    const key = JSON.stringify(table);
    if (key === this.coverKey) return;
    this.coverKey = key;
    this.coverTable = table;
    this.post({ t: 'cover', table });
  }

  /**
   * The flow records the worlds' liquid reads (the scenes' flow guides where their splines stand, the liquids' speed
   * scales), made as Play and exports make them: told to the worker when they changed.
   */
  private syncFlow(entities?: readonly ProjectedEntity[]): void {
    if (entities !== undefined) this.flowFrom = entities.filter((e) => e.components['spline'] !== undefined);
    const field = flowFieldOf(this.flowFrom, this.materials);
    const key = flowFieldKey(field);
    if (key === this.flowKey) return;
    this.flowKey = key;
    this.post({ t: 'flow', field });
  }

  /** The props cover keeps clear of, read from the objects as drawn: told to the worker when a box came, went or moved. */
  private syncClear(entities: readonly ProjectedEntity[]): void {
    const read = this.host.coverClear;
    if (read === undefined) return;
    this.clearFrom = entities;
    const props = read(entities);
    this.clearPending = props.pending;
    // The view runs no structure stamps (a game's world reads a house through its stamp: nothing grows under its
    // floor): each structure's box is kept clear instead, a little more than the house where it is turned.
    const houses: number[] = [];
    const ids = [...props.ids];
    for (const id of this.structures.keys()) {
      const b = this.structureBox(id);
      if (b === null) continue;
      houses.push(b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z);
      // A structure object's box apart from any model box of the same object.
      ids.push(`structure:${id}`);
    }
    const boxes = houses.length === 0 ? props.boxes : new Float32Array([...props.boxes, ...houses]);
    const key = `${ids.join('|')}:${boxes.join(',')}`;
    if (key === this.clearKey) return;
    this.clearKey = key;
    this.clearList = { ids, boxes };
    this.post({ t: 'cover', clear: this.clearList });
  }

  /** A world no longer waits for the pending kits (its swap arrived, it derives nothing again, or it closed): draws them once none waits. */
  private drawPending(world?: string): void {
    const p = this.pending;
    if (p === null) return;
    if (world !== undefined) p.groups.delete(world);
    if (p.groups.size > 0) return;
    this.pending = null;
    this.draws.setKits(p.set);
  }

  /** Fog drawn by its density (an editing aid) or as a game draws it. */
  gasOverlay(on: boolean): void {
    this.draws.setGasOverlay(on);
  }

  /** The project's material records changed (or arrived): the worlds' tables follow them. */
  setMaterials(materials: readonly VoxelLookRecord[]): void {
    this.materials = materials;
    this.draws.setMaterials(materials);
    // A liquid's speed scale is its fluid block's: the flow follows its materials.
    if (this.worker !== null) this.syncFlow();
  }

  private makeDraws(): VoxelWorldDraws {
    const { adapter, requestRender } = this.host;
    return new VoxelWorldDraws({
      materials: this.materials,
      scene: () => adapter().threeScene?.() ?? null,
      // Ground cover arrives with the draws and is drawn by the scene's point-set cover path, as in Play.
      cover: () => adapter().cover?.()?.voxels ?? null,
      // The grids upload through the renderer once it can draw.
      renderer: () => (adapter().rendererStarting() ? null : ((adapter().currentRenderer?.() ?? null) as VoxelGridRenderer | null)),
      report: (world, bytes, coarse, kits) => this.post({ t: 'drawn', world, bytes, coarse, kits }),
      applied: () => requestRender(),
      // Near walls are carved once a world asks for relief and what that needs is built; the rest is built at its first draw.
      warmCarving: (d) => adapter().warm?.(d),
      // The view's loader hands each array over to the caller: the draws dispose those they stop drawing.
      ...(this.host.mapBytes !== undefined ? { mapFile: this.mapFiles(this.host.mapBytes) } : {}),
      // The material pool's lines (a texture refused a slot, a full pool) beside the worlds' own, once each.
      onProblem: (code, message) => this.problems.set(`${code}: ${message}`, message),
      residency: { level: () => adapter().qualityLevelSettings?.() ?? null, memory: () => adapter().pageMemory?.() ?? null },
      // The material pool streams textures by distance from the view's camera.
      eye: () => adapter().cameraEye?.() ?? null,
      // The far light baked for the looks (the scene's own, one an environment preset), as Play reads it.
      ...(this.host.source !== null ? { farLight: (world: string) => routeFarLight(world, this.host.source!.url(world), this.host.source!.headers) } : {}),
      lamps: () => adapter().localLights?.() ?? null,
      // The worlds' answers of the rooms the see-through subjects stand in (the view's previews cut and fade them).
      // The liquid draws with the view's material library (its clock, the waves' wind, the tier's terms, graphs).
      fluid: () => adapter().materialLibrary?.()?.fluid ?? null,
      // The liquid moves in the Scene view as in a game (its clock runs, the wind held as the view holds it); the
      // view's settle signal does not count its frames (viewport.ts requestRender).
      fluidAnimated: true,
      rooms: this.views.rooms,
    });
  }

  /**
   * The voxel material pool's map files from the backend's map route, as Play reads the build's (whole files). A
   * texture the backend refuses (not a voxel map: named by its set check) is unlisted: drawn flat, never asked again.
   */
  private mapFiles(bytes: (map: VoxelTextureMap, texture: string) => Promise<Uint8Array>): (map: VoxelTextureMap, texture: string) => Promise<VoxelMapFile> {
    return (map, texture) =>
      bytes(map, texture).then(
        (b) => wholeFileSource(b),
        (e: unknown) => {
          const status = (e as { status?: unknown } | null)?.status;
          if (typeof status === 'number' && status >= 400 && status < 500) return MAP_FILE_UNLISTED;
          throw e;
        },
      );
  }

  private post(m: SceneVoxelsIn): void {
    this.worker?.postMessage(m);
  }

  private start(): void {
    if (this.worker !== null) return;
    const create = (): Worker => new Worker(new URL(WORKER_SCRIPT, document.baseURI).href, { type: 'module', name: 'thirdlight-voxel-view' });
    const w = workerStartedAgain<SceneVoxelsOut>(create, (m) => {
      if (m.t === 'batch') {
        // The swap of what new kits change: those chunks come derived with the new table, drawn with the new kits.
        const g = this.pending?.groups.get(m.batch.world);
        if (g !== undefined && g > 0 && m.batch.swaps.some((s) => s.groups.includes(g))) this.drawPending(m.batch.world);
        this.draws.receive(m.batch);
      } else if (m.t === 'kits') {
        const p = this.pending;
        if (p === null || !p.groups.has(m.world)) return;
        if (m.group === 0) this.drawPending(m.world);
        else p.groups.set(m.world, m.group);
      } else if (m.t === 'picked') {
        this.picks.get(m.id)?.(m.hit);
        this.picks.delete(m.id);
      } else if (m.t === 'surface') {
        this.reads.get(m.id)?.(m.read);
        this.reads.delete(m.id);
      } else if (m.t === 'flowArrows') {
        this.reads.get(m.id)?.(m.arrows);
        this.reads.delete(m.id);
      } else if (m.t === 'overlay') {
        this.views.received(m);
      } else if (m.t === 'farView') {
        this.farViews.received(m.world, m.view);
      } else if (m.t === 'state') {
        this.states.set(m.world, m);
        this.problems.delete(m.world);
        this.host.requestRender();
      } else {
        this.problems.set(m.world, m.message);
        this.host.requestRender();
      }
    });
    this.worker = w;
    this.views.started((m) => w.postMessage(m));
    // A worker started later (the first world opened after the kits were read) is told what grows and what to keep clear of.
    if (this.coverKey !== null) w.postMessage({ t: 'cover', table: this.coverTable, clear: this.clearList } satisfies SceneVoxelsIn);
    else if (this.clearList !== null) w.postMessage({ t: 'cover', clear: this.clearList } satisfies SceneVoxelsIn);
  }

  /** The open scenes' objects: the worlds they name are opened, those no object names any more closed; their structures' grids drawn where they stand. */
  sync(entities: readonly ProjectedEntity[]): void {
    const source = this.host.source;
    if (source === null) return;
    this.synced = entities;
    this.syncStructures(entities);
    this.syncClear(entities);
    this.syncFlow(entities);
    const wanted = new Map<string, ResolvedVoxelWorld>();
    const level = this.host.adapter().qualityLevelSettings?.() ?? null;
    this.level.seen = level;
    for (const e of entities) {
      const c = e.components['voxelWorld'] as VoxelWorldComponent | undefined;
      if (c === undefined || typeof c.world !== 'string' || wanted.has(c.world)) continue;
      // Resolved at the level the view draws at (its cut, pieces' end and cover reach too): the view loads the level-0
      // chunks Play loads at that level (no level known yet: the scene's own distances).
      wanted.set(c.world, resolveVoxelWorld(c, level));
    }
    for (const name of [...this.open.keys()]) {
      const s = wanted.get(name);
      if (s !== undefined && openedWith(s) === this.open.get(name)) continue;
      this.open.delete(name);
      this.states.delete(name);
      this.problems.delete(name);
      this.post({ t: 'close', world: name });
      this.plants?.closed(name);
      this.views.drop(name);
      this.posted.delete(name);
      this.gridsSent.delete(name);
      this.relief.delete(name);
      this.drawPending(name);
    }
    // A world opened while the level can still change would be closed and streamed from the start again a moment
    // later: the first frame that finds the level settled opens it (`focus`).
    this.level.awaited = !levelSettled(this.host.adapter()) && [...wanted.keys()].some((name) => !this.open.has(name));
    if (this.level.awaited) {
      this.host.requestRender();
      return;
    }
    for (const [name, s] of wanted) {
      const relief = reliefOf(s);
      const was = this.relief.get(name);
      this.relief.set(name, relief);
      if (this.open.has(name)) {
        // One whose kits are still being read opens with it.
        if (this.posted.has(name) && (was?.n !== relief.n || was.radius !== relief.radius)) this.post({ t: 'relief', world: name, relief });
        continue;
      }
      const key = openedWith(s);
      this.start();
      this.open.set(name, key);
      void this.currentKits().then((kits) => {
        // Closed (or opened again with other settings) while the kits were read.
        if (this.open.get(name) !== key) return;
        this.posted.add(name);
        const relief = this.relief.get(name)!;
        this.post({ t: 'open', world: name, url: source.url(name), headers: source.headers, workerUrl: new URL(DERIVE_SCRIPT, document.baseURI).href, ring: s.ring, levels: { ...s.levels, relief: relief.radius * VOXEL_SIZE_M }, collision: s.collision, sectionEdge: s.sectionEdge, reliefSteps: relief.n, kits: kits.kits, pieceSeed: kits.seed, damaged: kits.damaged ?? [] });
        if (this.sent.focus !== null) this.post({ t: 'focus', x: this.sent.focus[0], y: this.sent.focus[1], z: this.sent.focus[2] });
        this.plants?.opened(name);
        this.gridsSent.delete(name);
        this.postGrids();
      });
    }
  }

  /** The structure objects of the open scenes as synced: their worlds' grids go to the worker where the objects stand. */
  private syncStructures(entities: readonly ProjectedEntity[]): void {
    const seen = new Set<string>();
    for (const e of entities) {
      const c = e.components['voxelStructure'] as Record<string, unknown> | undefined;
      if (c === undefined || typeof c['world'] !== 'string' || typeof c['grid'] !== 'number' || e.kind === 'folder') continue;
      const place = placeOf(c['grid'], e);
      if (place === null) continue;
      seen.add(e.id);
      const had = this.structures.get(e.id);
      const box = had !== undefined && had.world === c['world'] && had.grid === c['grid'] && JSON.stringify(had.def) === JSON.stringify(c) ? had.box : structureCells(c);
      this.structures.set(e.id, { world: c['world'], grid: c['grid'], def: c, box, place, ...(had?.drawn !== undefined ? { drawn: had.drawn } : {}) });
    }
    for (const id of [...this.structures.keys()]) if (!seen.has(id)) this.structures.delete(id);
    this.postGrids();
  }

  /** Each open world's grids where their objects are stored, to the worker when they changed (what it streams, in which frame). */
  private postGrids(): void {
    const by = new Map<string, PlacedGrid[]>();
    for (const name of this.posted) by.set(name, []);
    // A grid goes with its structure's box (a definition the generator refuses writes no grid: none is drawn).
    for (const s of this.structures.values()) if (s.box !== null) by.get(s.world)?.push({ ...s.place, box: { minX: s.box.min[0]!, minY: s.box.min[1]!, minZ: s.box.min[2]!, maxX: s.box.max[0]!, maxY: s.box.max[1]!, maxZ: s.box.max[2]! } });
    for (const [world, places] of by) {
      const key = JSON.stringify(places);
      if (this.gridsSent.get(world) === key) continue;
      this.gridsSent.set(world, key);
      this.post({ t: 'grids', world, places });
    }
  }

  /** Each structure's draws where its object is drawn now (a drag's override, else its stored place): moved at once when that changed. */
  private followStructures(): void {
    const local = this.host.localOf;
    for (const [id, s] of this.structures) {
      const t = local?.(id) ?? null;
      const now = t === null ? s.place : placeOf(s.grid, t);
      if (now === null) continue;
      const drawn = s.drawn;
      if (drawn !== undefined && drawn.yawRad === now.yawRad && drawn.position.every((v, a) => v === now.position[a])) continue;
      s.drawn = now;
      const t0 = performance.now();
      this.draws.placeGrid(gridDrawName(s.world, s.grid), now);
      this.moved.lastMs = performance.now() - t0;
      this.moved.count++;
      this.moved.ms += this.moved.lastMs;
    }
  }

  /** A structure object's cells' box in the world (metres; its turned box's bounds), as drawn now; null: not a structure. */
  structureBox(id: string): THREE.Box3 | null {
    const s = this.structures.get(id);
    if (s === undefined || s.box === null) return null;
    const p = s.drawn ?? s.place;
    const f = new GridFrame(p);
    const out = new THREE.Box3();
    for (let k = 0; k < 8; k++) {
      const c = [0, 1, 2].map((a) => ((k >> a) & 1 ? s.box!.max[a]! + 1 : s.box!.min[a]!) * VOXEL_SIZE_M);
      const w = f.toWorld(c[0]!, c[1]!, c[2]!);
      out.expandByPoint(new THREE.Vector3(w[0], w[1], w[2]));
    }
    return out;
  }

  /**
   * The box (world metres) round a world's land: what the view draws of it near where it looks, which is all of a
   * small world, or, before any of it is drawn, the box of its listed region files; null: not open, or none known yet.
   */
  landBox(world: string): THREE.Box3 | null {
    if (!this.open.has(world)) return null;
    const files = this.states.get(world)?.extent ?? null;
    return this.draws.landBox(world) ?? (files === null ? null : new THREE.Box3(new THREE.Vector3(...files.min), new THREE.Vector3(...files.max)));
  }

  /**
   * What a ray (world metres) meets first within `within` metres in every open world and its grids, each grid in its
   * own frame: the world, the grid, the cell and the face it entered by (null: nothing; null at once with no world open).
   */
  pickHit(origin: THREE.Vector3, dir: THREE.Vector3, within: number, props = false, far = false): Promise<ScenePickHit | null> | null {
    if (this.worker === null) return null;
    const id = ++this.pickSeq;
    const answer = new Promise<ScenePickHit | null>((ok) => this.picks.set(id, ok));
    this.post({ t: 'pick', id, origin: [origin.x, origin.y, origin.z], dir: [dir.x, dir.y, dir.z], maxM: within, ...(props ? { props } : {}), ...(far ? { far } : {}) });
    return answer;
  }

  /**
   * The world map's camera (world metres; null: the map closed), told to the worker: while it is set no world reads
   * a chunk and each draws its whole extent from far nodes selected from the camera.
   */
  mapEye(eye: readonly [number, number, number] | null): void {
    this.post({ t: 'map', eye });
  }

  /**
   * What the world map shows of the worlds: the box round every open world's listed regions (null: none known yet),
   * the structure objects' grids as drawn now, and the large-plant tiles read.
   */
  mapInput(): { extent: WorldExtent | null; structures: MapStructure[]; plantTiles: MapPlantTile[] } {
    let extent: WorldExtent | null = null;
    for (const [name, st] of this.states) {
      const e = this.open.has(name) ? (st.extent ?? null) : null;
      if (e === null) continue;
      extent = extent === null ? e : { min: [0, 1, 2].map((i) => Math.min(extent!.min[i]!, e.min[i]!)) as [number, number, number], max: [0, 1, 2].map((i) => Math.max(extent!.max[i]!, e.max[i]!)) as [number, number, number] };
    }
    const structures = [...this.structures].map(([id, d]) => ({ id, world: d.world, box: d.box, place: d.drawn ?? d.place }));
    return { extent, structures, plantTiles: this.plants?.tiles() ?? [] };
  }

  /** A world's large plant nearest (x, z) across the ground within `radiusM`, as the view last read them (erased ones only when asked; null: none). */
  plantNear(world: string, x: number, z: number, radiusM: number, erased = false): PickedPlant | null {
    return this.plants?.near(world, x, z, radiusM, erased) ?? null;
  }

  /**
   * The surface under a cell of a world's own lattice and its fields (the ones a dressing rule reads, distances
   * included), as the view's worker holds the cells now (null: the world is not open; null at once with no worker).
   */
  surface(world: string, cell: readonly [number, number, number]): Promise<SceneSurfaceRead | null> | null {
    if (this.worker === null) return null;
    const id = ++this.pickSeq;
    const answer = new Promise<SceneSurfaceRead | null>((ok) => this.reads.set(id, ok as (a: SceneSurfaceRead | readonly number[] | null) => void));
    this.post({ t: 'surface', id, world, cell });
    return answer;
  }

  /**
   * The flow over a world's liquid surfaces within `radiusM` across of `at` (metres): six numbers an arrow, the
   * surface point and its flow (m/s), as the view's worker holds the cells and the flow records now (null: the world
   * is not open; null at once with no worker).
   */
  flowArrows(world: string, at: readonly [number, number, number], radiusM: number): Promise<readonly number[] | null> | null {
    if (this.worker === null) return null;
    const id = ++this.pickSeq;
    const answer = new Promise<readonly number[] | null>((ok) => this.reads.set(id, ok as (a: SceneSurfaceRead | readonly number[] | null) => void));
    this.post({ t: 'flowArrows', id, world, at, radiusM });
    return answer;
  }

  /** The boxes of the props ground cover keeps clear of, as last told to the worker (world metres, six floats a prop; null: none). */
  coverClear(): Float32Array | null {
    return this.clearList?.boxes ?? null;
  }

  /** A world's route as the backend answers it now (its manifest, its grids' files, places, last regenerate reports and hand-edit counts); null: no source or not read. */
  /** What lights a world's far view as it is shown now (a bake of its far light is made of it). */
  farLightLook(world: string, frame: () => Promise<void>): Promise<FarLightLook | string> {
    return this.draws.farLightLook(world, frame);
  }

  /** A world's far light was baked or taken away. */
  lightBaked(world: string): void {
    this.draws.lightBaked(world);
  }

  async worldInfo(world: string): Promise<Record<string, unknown> | null> {
    const source = this.host.source;
    if (source === null) return null;
    try {
      const r = await fetch(source.url(world), { headers: source.headers });
      return r.ok ? ((await r.json()) as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  /** Where a structure object's grid is drawn now (a drag's or a preview's place, else its stored one; `stored`: where its object is stored; null: not a structure drawn). */
  structurePlace(id: string, stored = false): GridPlacement | null {
    const s = this.structures.get(id);
    return s === undefined ? null : stored ? s.place : (s.drawn ?? s.place);
  }

  /** Where the view looks (the orbit's target, metres): the worlds stream around it. */
  focus(at: THREE.Vector3): void {
    if (this.level.awaited) {
      if (!levelSettled(this.host.adapter())) this.host.requestRender();
      else if (this.synced !== null) this.sync(this.synced);
    }
    if (this.open.size === 0) return;
    this.followStructures();
    // A prop whose model was still loading has no box yet: read again now and then until it has.
    if (this.clearPending && ++this.clearWait >= CLEAR_RETRY_FRAMES) {
      this.clearWait = 0;
      this.syncClear(this.clearFrom);
    }
    // The view's quality level changed, or was edited: a world whose rings that changes opens again with them; every other's relief follows it.
    if ((this.host.adapter().qualityLevelSettings?.() ?? null) !== this.level.seen && this.synced !== null) this.sync(this.synced);
    const f = this.sent.focus;
    // A move within a cell changes nothing the streamer plans with.
    if (f !== null && Math.abs(f[0] - at.x) < 0.5 && Math.abs(f[1] - at.y) < 0.5 && Math.abs(f[2] - at.z) < 0.5) return;
    this.sent.focus = [at.x, at.y, at.z];
    this.post({ t: 'focus', x: at.x, y: at.y, z: at.z });
    this.plants?.focus(at.x, at.z);
    if (this.host.source !== null) postLayerFocus(this.host.source, this.open.keys(), this.sent.layer, at.x, at.z);
  }

  /** A voxel world change from the editor feed (its listeners hear of it too). */
  changed(c: VoxelsChangedPayload): void {
    for (const l of this.listeners) l(c);
    if (!this.open.has(c.world)) return;
    this.plants?.feed(c);
    this.post({ t: 'changed', world: c.world, change: c });
  }

  /** Hear of every voxel world change the feed brings (the structure mode's counts and misfits); returns the unsubscribe. */
  listen(listener: (c: VoxelsChangedPayload) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The adapter (and its renderer) was replaced: the draws start again in its scene, every world streamed again. */
  adapterReplaced(): void {
    this.draws.dispose();
    this.draws = this.makeDraws();
    // The kits are read again for the new draws, their meshes loaded again for the new renderer.
    this.kitMeshes?.dispose();
    this.kitMeshes = null;
    this.kits = null;
    this.kitsKey = null;
    this.pending = null;
    const names = [...this.open.keys()];
    for (const name of names) {
      this.post({ t: 'close', world: name });
      this.plants?.closed(name);
    }
    this.views.drop();
    // The new draws are placed again; the worlds opened again are told their grids again.
    for (const st of this.structures.values()) delete st.drawn;
    this.gridsSent.clear();
    this.open.clear();
    this.posted.clear();
    this.relief.clear();
    this.states.clear();
    this.sent.focus = null;
    this.sent.layer.at = null;
  }

  /** What is drawn (`data-voxels` on the view: tests read it); absent with no world. */
  stamp(root: HTMLElement): void {
    this.views.stamp(root);
    if (this.open.size === 0 && this.stampMark === '') return;
    const drawn = this.draws.stats();
    // The ground cover as the view's cover path holds it (only once something grows).
    const cover = this.host.adapter().cover?.()?.voxels.stats();
    // The kit meshes and kit materials as loaded (what a kit's pieces draw with), once a kit is read.
    const kits = this.kitMeshes?.states() ?? {};
    // The large plants as drawn, with their impostors (once any plant is held).
    const plants = this.host.adapter().plants?.().stats();
    const mark = this.open.size === 0 ? '' : JSON.stringify({ worlds: drawn.worlds, replaced: drawn.replaced, batches: drawn.batches, states: Object.fromEntries(this.states), problems: Object.fromEntries(this.problems), moved: this.moved, ...(cover !== undefined && cover.received > 0 ? { cover } : {}), ...(Object.keys(kits).length > 0 ? { kits } : {}), ...(plants !== undefined && plants.plants > 0 ? { plants } : {}) });
    if (mark === this.stampMark) return;
    this.stampMark = mark;
    if (mark === '') root.removeAttribute('data-voxels');
    else root.setAttribute('data-voxels', mark);
  }

  dispose(): void {
    this.leaks?.dispose();
    this.views.dispose();
    this.splineCells?.dispose();
    for (const answer of this.picks.values()) answer(null);
    this.picks.clear();
    for (const answer of this.reads.values()) answer(null);
    this.reads.clear();
    this.worker?.terminate();
    this.worker = null;
    this.draws.dispose();
    this.kitMeshes?.dispose();
    this.kitMeshes = null;
    this.kits = null;
    this.pending = null;
    this.open.clear();
    this.posted.clear();
  }
}
