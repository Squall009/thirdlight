/**
 * The voxel worlds of the loaded scenes and `ctx.voxels`.
 *
 * A world streams while a loaded scene has an object with a `voxelWorld`
 * component naming it: one host a world (made when the first such object
 * arrives, disposed when the last one leaves), whose settings are those of
 * the object that brought it. The world's focus is where the active camera
 * looks (its target, else the camera), else the object's own position;
 * bodies are kept around the focus and every character.
 *
 * The page reports the quality level it draws at (with its frame stats);
 * every world's distances and memory budget follow it, without a reload.
 * Until it does, a world streams at its scene's own distances.
 *
 * Path and reach queries are served at a step's start, after streaming, in
 * the order asked across the worlds, within the frame's path-finding budget
 * (the frame budget table's `pathfinding` share of the simulation's frame at
 * the quality level's tier), shared by the steps a frame runs (a host's tick:
 * at a 30 Hz frame two 60 Hz steps, more while catching up): a query not done
 * carries over to the next step, or the next frame once the frame's is spent.
 *
 * Props whose model is marked `affectsLighting` are stamped into every
 * loaded world's lighting occupancy: their shape (collider, else model
 * bounds) where they are, again once they have moved by the stamp's sample
 * spacing, and out again when they leave.
 *
 * Where the build grows ground cover (its dressings), the props that stay
 * where they are placed give every world their boxes, which rule plants keep
 * clear of ({@link coverKeepsClearOf}).
 *
 * An object stamped into the worlds' prop overlay (Static, its model's row
 * names stamp materials: `isStampedObject`) is neither: its cells stop the
 * light and keep the cover off where they are whole, so it is never counted
 * twice.
 */
import { deepFreeze, threadProfiler } from '@thirdlight/shared';
import { type DrawnQualityLevel, type FluidWaves, type GraphicsChoices, type VoxelWorldBudgets, type WaveAnswer, controllerCapsuleOf, drawnQualityLevel, fluidSoundsById, fluidWavesById, PHYSICAL_DEFAULTS, PRIMITIVE_DEFAULTS, flowFieldOf, fluidSettleRates, riverCourse, sourceWaterBodies, canonicalSpline, frameBudgetMs, isStampedObject, levelFrameBudget, NO_GRAPHICS_CHOICES, stampCellsPass, qualityLevelsOf, resolveVoxelWorld, voxelMaterialInfos, voxelPortalOf, type VoxelPortalComponent, type EntityV3, type VoxelMaterialInfo, type VoxelWorldComponent } from '@thirdlight/project-model';
import { courseIndex, fallPointsIn, PROP_SAMPLES_PER_AXIS, propClearances, surfaceSoundsIn, VOXEL_SIZE_M, type CellBox, type FallPoint, type SurfaceSoundPoint, type FlowField, type PropShape, type SettleRiver } from '@thirdlight/voxel';
import type { PhysicsPort3D } from './ports';
import type { BehaviorVoxels, BehaviorVoxelWorld, VoxelChange, VoxelMismatch, VoxelPathAnswer, VoxelRayOptions, VoxelReachAnswer, VoxelRefused, VoxelRestoreResult, VoxelRings, VoxelSaveAnswer, VoxelSurfaceOptions, VoxelWaitAnswer, VoxelWalkOptions } from './voxel-api';
import { noPathAnswer, noReachAnswer } from './voxel-paths';
import { PROGRAMS_WAIT, programsWait, type NearLightReport } from './engine-stats';
import { VoxelGround } from './voxel-ground';
import { worldWaitAround } from './voxel-ready';
import { StreamRounds } from './voxel-stream-rounds';
import { VoxelWorldHost, type VoxelFoci, type VoxelWorldPorts } from './voxel-world-host';
import type { ViewLook } from './views';
import type { PortalProp } from './voxel-portals';
import type { WorldTransform } from './world-transform';
import type { TurnedBox } from './prop-light-shape';
import { WaveWind } from './wave-wind';
import { FluidMovers } from './fluid-movers';
import { FluidEffects } from './fluid-effects';
import { FluidAmbience, type FluidAmbienceSink } from './fluid-ambience';
import { Floating } from './floating';
import { RuntimeWater } from './runtime-water';
import type { WindBlendView } from './wind-blend';
import { observeWorlds, RecentPaths, type VoxelWorldObservation } from './voxel-observe';

/** What the worlds read of the running game each step (world metres). */
export interface VoxelWorldsView {
  /** Where each view's camera looks (its target, else itself), the first player's first; none without a live camera. */
  cameras(): readonly ViewLook[];
  /** An object's position (undefined: not loaded). */
  positionOf(entityId: string): readonly number[] | undefined;
  /** The characters' objects (the player controllers). */
  characters(): readonly string[];
  /** Whether a character's surroundings stay loaded wherever the camera looks (absent: none's do). */
  keepsRound?(entityId: string): boolean;
  /** An object's velocity over the last step (m/s; undefined: not known): bodies get their collision ahead of them. */
  velocityOf?(entityId: string): readonly number[] | undefined;
  /** Whether physics alone moves an object now, a loose body (absent: none is). */
  loose?(entityId: string): boolean;
  /** An object's world transform this step (undefined: not loaded). */
  worldTransform(entityId: string): WorldTransform | undefined;
  /** The same for who asks at every step ({@link WorldPlace}): the very object given the last time while it stands where it stood (absent: `worldTransform` is asked). */
  worldPlace?(entityId: string): () => WorldTransform | undefined;
  /** The active scene (its look's wind is what the waves read; absent or null: none known). */
  activeScene?(): string | null;
  /** An object's lighting shape where it is (null: it has neither a collider nor recorded model bounds). */
  propShape(entityId: string, components: Readonly<Record<string, unknown>>, world: WorldTransform): PropShape | null;
  /** The box a stamped object's cells lie in where it is (its model's recorded bounds; null: none recorded). */
  stampBox?(components: Readonly<Record<string, unknown>>, world: WorldTransform): TurnedBox | null;
  /** A portal's `open` as a script last wrote it (undefined: as authored). */
  portalOpen?(entityId: string): boolean | undefined;
  /** The winds scripts set, their shares this step (absent or null: none). */
  windBlend?(): WindBlendView | null;
  warn(message: string): void;
  /** A Problems line for the author (absent: warnings only). */
  problem?(code: string, message: string): void;
}

/** A prop marked `affectsLighting`: its components, and the world transform its stamp was made at. */
interface LitProp {
  readonly components: Readonly<Record<string, unknown>>;
  /** Where it is now. */
  readonly now: () => WorldTransform | undefined;
  /** Where it was when last looked at. */
  seen: WorldTransform | undefined;
  /** Position, rotation and scale as stamped (null: not yet). */
  pose: number[] | null;
  shape: PropShape | null;
}

interface HeldWorld {
  readonly host: VoxelWorldHost;
  /** The objects naming it, in arrival order (the first one is its focus without a camera). */
  readonly objects: string[];
  /**
   * The page's stats reports counted when its near field was last found drawn round the focus (null: not drawn): the
   * light is read only from a report made after that, so one sent before the page drew the chunks is never taken.
   */
  drawnAt?: number | null;
  /** Its changes are still on their way from the server of an online game. */
  awaited?: boolean;
}

/**
 * Whether rule-grown ground cover keeps clear of an object: it is marked static (the object does not move: the
 * hierarchy flag the editor's Static switch sets) and has a model. A portal's leaf stands in a structure's opening,
 * where nothing grows.
 */
export function coverKeepsClearOf(e: { readonly static?: boolean; readonly components: Readonly<Record<string, unknown>> }): boolean {
  return e.static === true && e.components['model'] !== undefined && e.components['voxelPortal'] === undefined;
}

/**
 * How far a stamped prop may have moved before it is stamped again (metres at its farthest point): one sample's
 * spacing of the stamp, so a prop that moves a little every step (a cart, a door) is stamped a few times a second,
 * not every step, and its coverage is never further than one sample from where it is.
 */
const RESTAMP_M = VOXEL_SIZE_M / PROP_SAMPLES_PER_AXIS;

/** How far a pose (position, quaternion, scale) moved any point of a prop within `reach` m of its origin, at most (metres). */
function poseMoved(a: readonly number[], b: readonly number[], reach: number): number {
  const along = Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
  const dot = Math.min(1, Math.abs(a[3]! * b[3]! + a[4]! * b[4]! + a[5]! * b[5]! + a[6]! * b[6]!));
  const turn = 2 * Math.acos(dot) * reach;
  const scale = Math.max(Math.abs(a[7]! - b[7]!), Math.abs(a[8]! - b[8]!), Math.abs(a[9]! - b[9]!)) * reach;
  return along + turn + scale;
}

/** The farthest a shape's box reaches from its origin (metres). */
function shapeReach(s: PropShape | null): number {
  if (s === null) return 0;
  let r = 0;
  for (let k = 0; k < 8; k++) r = Math.max(r, Math.hypot(k & 1 ? s.max[0] : s.min[0], k & 2 ? s.max[1] : s.min[1], k & 4 ? s.max[2] : s.min[2]) * s.scale);
  return r;
}

/** Serving the worlds' path and reach queries (walk-graph-queries.ts) within the step's path-finding budget. */
const PATH_SPAN = threadProfiler.span('path finding', 'pathfinding');

/** Whether an object is stamped into the worlds' prop overlay: its model's row names stamp materials (`models`). */
function stampedInto(models: ReadonlySet<string>, e: EntityV3): boolean {
  if (models.size === 0 || !isStampedObject(e as unknown as Parameters<typeof isStampedObject>[0])) return false;
  const assetId = (e.components as { model?: { asset?: { assetId?: string } } }).model?.asset?.assetId;
  return assetId !== undefined && models.has(assetId);
}

const NO_WORLD: VoxelRefused = Object.freeze({ ok: false, reason: 'no_world', message: 'no loaded scene has a voxel world' });
/** What `rings()` reads without a world: nothing streams. */
const NO_RINGS: VoxelRings = Object.freeze({ ring: Object.freeze({ loadRadius: 0, unloadRadius: 0, loadHeight: 0, unloadHeight: 0 }), collision: Object.freeze({ radius: 0, height: 0 }), levels: Object.freeze({ level0: 0, level1: 0, relief: 0 }), quality: null, budgetBytes: null, reliefSteps: 0 });

export class RuntimeVoxels {
  /** Worlds by name, in load order. */
  private readonly worlds = new Map<string, HeldWorld>();
  /** Their ground, as what stands on it asks for it. */
  readonly ground = new VoxelGround(this.worlds);
  /** Object → the world it names. */
  private readonly worldOf = new Map<string, string>();
  private pending: VoxelChange[] = [];
  private stepChanges: readonly VoxelChange[] = Object.freeze([]);
  private answers: VoxelWaitAnswer[] = [];
  private stepAnswers: readonly VoxelWaitAnswer[] = Object.freeze([]);
  private saved: VoxelSaveAnswer[] = [];
  private stepSaved: readonly VoxelSaveAnswer[] = Object.freeze([]);
  private mismatched: VoxelMismatch[] = [];
  private stepMismatched: readonly VoxelMismatch[] = Object.freeze([]);
  private pathAnswers: VoxelPathAnswer[] = [];
  private stepPaths: readonly VoxelPathAnswer[] = Object.freeze([]);
  private reachAnswers: VoxelReachAnswer[] = [];
  private stepReaches: readonly VoxelReachAnswer[] = Object.freeze([]);
  /** The newest path answers a world, for a game observation. */
  private readonly recentPaths = new RecentPaths();
  private querySeq = 0;
  /** The streaming work the host runs between steps (`VoxelWorldPorts.streamWork`); null: each step runs its own. */
  private readonly rounds: StreamRounds | null;
  /** Ms the worlds' queries have taken in this frame (a host's tick): its steps share the frame's budget. */
  private pathFrameMs = 0;
  /** Props marked `affectsLighting`, by object, in arrival order. */
  private readonly props = new Map<string, LitProp>();
  /** Props with a portal (`voxelPortal`), by object: their authored portal and what was last given the worlds. */
  private readonly portals = new Map<string, { readonly authored: VoxelPortalComponent; readonly components: Readonly<Record<string, unknown>>; sent: PortalProp | null; shape: PropShape | null; pose: number[] | null }>();
  /**
   * The props ground cover keeps clear of ({@link coverKeepsClearOf}), by object: each one's box where it stood when
   * it arrived (null: not read yet). Gathered only when the build grows cover.
   */
  private readonly clears = new Map<string, { readonly components: Readonly<Record<string, unknown>>; box: readonly number[] | null }>();
  private clearsDirty = false;
  /** Stamped objects whose cells do not collide (`stampCellsPass`), with their box once read (null: not yet; undefined: none recorded). */
  private readonly passes = new Map<string, { readonly components: Readonly<Record<string, unknown>>; box: TurnedBox | null | undefined }>();
  private passesDirty = false;
  /** The loaded splines that guide flow (a `flow` section, or a river), by object, and the worlds' field made of them. */
  private readonly guides = new Map<string, unknown>();
  private flowField: FlowField | null = null;
  private flowDirty = false;
  /** The loaded water bodies marked `source` and the river splines, by object: what the worlds' settles refill from. */
  private readonly waters = new Map<string, unknown>();
  /**
   * The world each loaded river writes into: the one world its scene names (the objects that came in with it; null:
   * none or more than one came with it, and it refills every world, as nothing tells which).
   */
  private readonly riverWorld = new Map<string, string | null>();
  private watersDirty = false;
  /** Each liquid's settle flow rate by voxel id (the build's materials). */
  private readonly settleRates: ReadonlyMap<number, number>;
  private readonly growsCover: boolean;
  /** The model assets whose static objects are stamped into the worlds' prop overlay (VoxelWorldPorts.stampedModels). */
  private readonly stampedModels: ReadonlySet<string>;
  private editSeq = 0;
  private waitSeq = 0;
  private saveSeq = 0;
  /** The quality level the page draws at (null: none known), with what the player chose over it, and the budgets it told beside it (null: the tier's floor). */
  private quality: { readonly level: DrawnQualityLevel | null; readonly budgets: VoxelWorldBudgets | null; readonly choices: GraphicsChoices } = { level: null, budgets: null, choices: NO_GRAPHICS_CHOICES };
  /** The build's voxel materials by id (frozen: scripts read them, never change them). */
  readonly materials: ReadonlyMap<number, VoxelMaterialInfo>;
  readonly api: BehaviorVoxels;
  /** The loose bodies in the fluids (what the physics port asks about them). */
  readonly floating: Floating;
  /** The wind the fluids' waves see (the loaded zones, the scene's and scripts' wind) and the simulation's clock. */
  readonly waves: WaveWind;
  /** The simulation's clock at the step begun (seconds). */
  private seconds = 0;
  /** The fluids (`ctx.water`), read through the worlds' liquid and the waves. */
  readonly water: RuntimeWater;
  /** The fluids' splashes, wakes and fall mist (effect requests the runtime pushes after each step's fluid events). */
  readonly fluidEffects: FluidEffects;
  /** The fluids' ambient sound near the listener (fluid-ambience.ts). */
  readonly ambience: FluidAmbience;
  /** The transforms at the start of the step whose physics just ran (null outside {@link VoxelWorlds.afterPhysics}). */
  private stepStart: ReadonlyMap<string, { readonly position: readonly number[] }> | null = null;
  private stepHz = 60;
  /** The followed objects scripts move (an `interactor` without a body): their velocity is read between checks. */
  private readonly scripted = new FluidMovers();
  /** Each liquid's waves by voxel id (the build's materials). */
  private readonly fluidWaves: ReadonlyMap<number, FluidWaves>;
  /** The scene whose wind the waves read (undefined: not looked at yet). */
  private windScene: string | null | undefined = undefined;

  constructor(
    private readonly ports: VoxelWorldPorts | null,
    private readonly physics: PhysicsPort3D | undefined,
    private readonly view: VoxelWorldsView,
  ) {
    const first = (): BehaviorVoxelWorld | null => this.worlds.values().next().value?.host.api ?? null;
    this.materials = new Map([...voxelMaterialInfos(ports?.materials ?? [])].map(([id, m]) => [id, deepFreeze(m)]));
    const rounds = ports?.streamWork !== undefined ? new StreamRounds() : null;
    this.rounds = rounds;
    if (rounds !== null) ports!.streamWork!((ms) => rounds.run(ms));
    this.growsCover = (ports?.cover?.dressings.length ?? 0) > 0;
    this.stampedModels = new Set(ports?.stampedModels ?? []);
    this.settleRates = fluidSettleRates((ports?.materials ?? []) as Parameters<typeof fluidSettleRates>[0]);
    this.waves = new WaveWind({ windBlend: () => view.windBlend?.() ?? null, worldTransform: (id) => view.worldTransform(id) });
    this.fluidWaves = fluidWavesById((ports?.materials ?? []) as Parameters<typeof fluidWavesById>[0]);
    const loose = (id: string): boolean => view.loose?.(id) === true;
    // A followed object's velocity: a body's over the step just run, a scripted one's since the last check.
    const fluidVelocity = (id: string): readonly number[] | undefined => (this.scripted.has(id) && !loose(id) ? this.scripted.velocity(id, view.positionOf(id), this.stepHz) : this.stepVelocity(id));
    this.water = new RuntimeWater({
      liquidAt: (x, y, z) => {
        for (const held of this.worlds.values()) {
          const a = held.host.liquidAt(x, y, z);
          if (a !== null) return a;
        }
        return null;
      },
      wavesOf: (id) => this.fluidWaves.get(id),
      densityOf: (id) => this.materials.get(id)?.physical.density ?? PHYSICAL_DEFAULTS.density,
      wavesAt: (w, x, z, out) => this.wavesAt(w, x, z, out),
      positionOf: (id) => view.positionOf(id),
      velocityOf: fluidVelocity,
      loose,
    });
    this.floating = new Floating({
      any: () => this.worlds.size > 0 && this.settleRates.size > 0,
      at: (x, y, z) => this.water.at(x, y, z),
      flowRateOf: (id) => this.settleRates.get(id) ?? 1,
      // In deep water a wave's stir fades by the factor e over its length by 2π.
      stirsOf: (id) => (this.fluidWaves.get(id)?.wavelength ?? 0) / (2 * Math.PI),
      seen: (...body) => this.water.seen(...body),
      ashore: (id) => this.water.ashore(id),
    });
    // Where the game is seen and heard from: the views, else the first character.
    const looks = (): readonly (readonly number[])[] => {
      const all = view.cameras().map((c) => c.at);
      const [first] = view.characters();
      const at = all.length > 0 || first === undefined ? undefined : view.positionOf(first);
      return at === undefined ? all : [at];
    };
    this.fluidEffects = new FluidEffects({
      events: () => this.water.events(),
      inside: () => this.water.insideNow(),
      adrift: () => this.floating.adrift,
      positionOf: (id) => view.positionOf(id),
      velocityOf: fluidVelocity,
      at: (x, y, z) => this.water.at(x, y, z),
      cameras: looks,
      fallsIn: (box) => this.fallsIn(box),
    });
    const sounds = fluidSoundsById((ports?.materials ?? []) as Parameters<typeof fluidSoundsById>[0]);
    this.ambience = new FluidAmbience({
      listeners: looks,
      fallsIn: (box) => this.fallsIn(box),
      surfacesIn: (box, stride) => this.surfacesIn(box, stride),
      sounds: (id) => sounds.get(id),
      anySound: sounds.size > 0,
    });
    const voxels = this;
    this.api = Object.freeze({
      worlds: () => Object.freeze([...this.worlds.keys()]),
      world: (name: string) => this.worlds.get(name)?.host.api ?? null,
      get changes() {
        return voxels.stepChanges;
      },
      get waits() {
        return voxels.stepAnswers;
      },
      get saves() {
        return voxels.stepSaved;
      },
      get mismatches() {
        return voxels.stepMismatched;
      },
      get paths() {
        return voxels.stepPaths;
      },
      get reaches() {
        return voxels.stepReaches;
      },
      get: (x: number, y: number, z: number) => first()?.get(x, y, z) ?? null,
      coverageAt: (x: number, y: number, z: number) => first()?.coverageAt(x, y, z) ?? null,
      raycast: (origin: readonly [number, number, number], direction: readonly [number, number, number], maxDistance: number, options?: VoxelRayOptions) => first()?.raycast(origin, direction, maxDistance, options) ?? null,
      regionAt: (x: number, y: number, z: number) => first()?.regionAt(x, y, z) ?? null,
      portalsOf: (id: number) => first()?.portalsOf(id) ?? [],
      surfaceAt: (x: number, y: number, z: number, options?: VoxelSurfaceOptions) => first()?.surfaceAt(x, y, z, options) ?? null,
      findPath: (from: readonly [number, number, number], to: readonly [number, number, number], options?: VoxelWalkOptions) => {
        const w = first();
        if (w !== null) return w.findPath(from, to, options);
        const id = ++this.querySeq;
        this.pathAnswers.push(noPathAnswer(id, '', 'unknown', 'no_world'));
        return id;
      },
      reach: (from: readonly [number, number, number], maxDistance: number, options?: VoxelWalkOptions & { readonly points?: boolean }) => {
        const w = first();
        if (w !== null) return w.reach(from, maxDistance, options);
        const id = ++this.querySeq;
        this.reachAnswers.push(noReachAnswer(id, '', 'unknown', 'no_world'));
        return id;
      },
      materialAt: (x: number, y: number, z: number) => first()?.materialAt(x, y, z) ?? null,
      // Materials are the game's, not a world's: answered with no world loaded too.
      materialOf: (id: number) => this.materials.get(id) ?? null,
      set: (...a: Parameters<BehaviorVoxelWorld['set']>) => first()?.set(...a) ?? NO_WORLD,
      dig: (...a: Parameters<BehaviorVoxelWorld['dig']>) => first()?.dig(...a) ?? NO_WORLD,
      damage: (...a: Parameters<BehaviorVoxelWorld['damage']>) => first()?.damage(...a) ?? NO_WORLD,
      paint: (...a: Parameters<BehaviorVoxelWorld['paint']>) => first()?.paint(...a) ?? NO_WORLD,
      isResident: (...a: Parameters<BehaviorVoxelWorld['isResident']>) => first()?.isResident(...a) ?? false,
      whenResident: (...a: Parameters<BehaviorVoxelWorld['whenResident']>) => {
        const w = first();
        if (w !== null) return w.whenResident(...a);
        const id = ++this.waitSeq;
        this.answers.push(Object.freeze({ wait: id, resident: false }));
        return id;
      },
      setSavedFields: (...a: Parameters<BehaviorVoxelWorld['setSavedFields']>) => first()?.setSavedFields(...a) ?? false,
      save: () => {
        const w = first();
        if (w !== null) return w.save();
        const id = ++this.saveSeq;
        this.saved.push(Object.freeze({ save: id, world: '', ok: false, bytes: null, text: null, chunks: 0, message: NO_WORLD.message }));
        return id;
      },
      restore: (...a: Parameters<BehaviorVoxelWorld['restore']>): VoxelRestoreResult => first()?.restore(...a) ?? NO_WORLD,
      rings: () => first()?.rings() ?? NO_RINGS,
      setRings: (...a: Parameters<BehaviorVoxelWorld['setRings']>) => first()?.setRings(...a) ?? NO_WORLD,
    });
  }

  /** Objects arrived (a scene loaded): those with a `voxelWorld` bring their world, or join it. */
  add(entities: readonly EntityV3[]): void {
    this.waves.add(entities);
    this.trackFluids(entities);
    // A river writes into its scene's one world (the backend refuses a river whose scene names none, or more).
    const named = new Set<string>();
    for (const e of entities) {
      const w = (e.components as { voxelWorld?: VoxelWorldComponent }).voxelWorld?.world;
      if (w !== undefined) named.add(w);
    }
    const sceneWorld = named.size === 1 ? [...named][0]! : null;
    for (const e of entities) {
      const model = (e.components as { model?: { affectsLighting?: boolean; asset?: { assetId?: string } } }).model;
      const portal = voxelPortalOf(e.components as unknown as Readonly<Record<string, unknown>>);
      // Its cells in the overlay stop light and keep the cover off: neither its light shape nor its box is added.
      const stamped = stampedInto(this.stampedModels, e);
      if (stamped && !this.passes.has(e.id) && stampCellsPass(e as unknown as Parameters<typeof stampCellsPass>[0])) {
        this.passes.set(e.id, { components: e.components as unknown as Readonly<Record<string, unknown>>, box: null });
        this.passesDirty = true;
      }
      // A prop with a portal is not stamped by its shape: its opening does the stopping, whatever its thickness.
      if (portal !== null && !this.portals.has(e.id)) this.portals.set(e.id, { authored: portal, components: e.components as unknown as Readonly<Record<string, unknown>>, sent: null, shape: null, pose: null });
      else if (model?.affectsLighting === true && !stamped && !this.props.has(e.id)) this.props.set(e.id, { components: e.components as unknown as Readonly<Record<string, unknown>>, now: this.view.worldPlace?.(e.id) ?? (() => this.view.worldTransform(e.id)), seen: undefined, pose: null, shape: null });
      if (this.growsCover && !stamped && !this.clears.has(e.id) && coverKeepsClearOf(e as unknown as { static?: boolean; components: Readonly<Record<string, unknown>> })) {
        this.clears.set(e.id, { components: e.components as unknown as Readonly<Record<string, unknown>>, box: null });
        this.clearsDirty = true;
      }
      const sp = (e.components as { spline?: { flow?: unknown; voxels?: { kind?: string } } }).spline;
      if (sp !== undefined && (sp.flow !== undefined || sp.voxels?.kind === 'river') && !this.guides.has(e.id)) {
        this.guides.set(e.id, e);
        this.flowDirty = true;
      }
      const wb = (e.components as { waterBody?: { source?: boolean } }).waterBody;
      if ((wb?.source === true || sp?.voxels?.kind === 'river') && !this.waters.has(e.id)) {
        this.waters.set(e.id, e);
        if (sp?.voxels?.kind === 'river') this.riverWorld.set(e.id, sceneWorld);
        this.watersDirty = true;
      }
      const c = (e.components as { voxelWorld?: VoxelWorldComponent }).voxelWorld;
      if (c === undefined || this.worldOf.has(e.id)) continue;
      this.worldOf.set(e.id, c.world);
      const held = this.worlds.get(c.world);
      if (held !== undefined) {
        held.objects.push(e.id);
        if (JSON.stringify(resolveVoxelWorld(c, this.quality.level)) !== JSON.stringify(resolveVoxelWorld(held.host.component, this.quality.level))) this.view.warn(`voxel world "${c.world}" is already loaded with other settings; "${e.id}" joins it as it is`);
        continue;
      }
      const host = new VoxelWorldHost(c, this.quality.level, this.ports, this.physics, {
        changed: (ch) => this.pending.push(ch),
        answered: (wait, resident) => this.answers.push(Object.freeze({ wait, resident })),
        nextWait: () => ++this.waitSeq,
        saved: (a) => this.saved.push(a),
        nextSave: () => ++this.saveSeq,
        mismatch: (m) => this.mismatched.push(m),
        pathAnswered: (a) => {
          this.pathAnswers.push(a);
          this.recentPaths.add(a);
        },
        reachAnswered: (a) => this.reachAnswers.push(a),
        nextQuery: () => ++this.querySeq,
        warn: (m) => this.view.warn(m),
        problem: (code, m) => this.view.problem?.(code, m),
      }, () => ++this.editSeq, this.materials);
      if (this.quality.budgets !== null) host.setQuality(this.quality.level, this.quality.budgets);
      this.worlds.set(c.world, { host, objects: [e.id] });
      this.watersDirty = true;
      this.clearsDirty ||= this.clears.size > 0;
      this.passesDirty ||= this.passes.size > 0;
      // Every world reads the loaded scenes' guides (made again at the step's start when one came or went).
      if (this.flowField !== null) host.setFlow(this.flowField);
      else this.flowDirty = true;
      host.stampProps([...this.props].filter(([, p]) => p.shape !== null).map(([id, p]) => [id, p.shape] as const), [...this.portals].filter(([, p]) => p.sent !== null).map(([id, p]) => [id, p.sent] as const));
    }
  }

  /**
   * The objects whose going into and out of a fluid is an event: player characters by their capsule's feet, gravity
   * bodies by their underside, and the other objects with an `interactor` (what scripts move: wading animals, boats)
   * by their origin.
   */
  private trackFluids(entities: readonly EntityV3[]): void {
    for (const e of entities) {
      const c = e.components as { controller?: unknown; gravity?: { size?: readonly number[] }; interactor?: unknown };
      if (c.controller !== undefined) {
        const cap = controllerCapsuleOf(c.controller);
        this.water.track(e.id, cap.height / 2 - cap.offset[1]);
      } else if (c.gravity !== undefined) {
        const s = c.gravity.size ?? PRIMITIVE_DEFAULTS.patrolSize;
        this.water.track(e.id, (s[1] ?? s[0] ?? 1) / 2);
      } else if (c.interactor !== undefined) {
        this.water.track(e.id, 0);
        this.scripted.track(e.id);
      }
    }
  }

  /** Objects left (a scene unloaded): a world no object names any more is disposed. */
  remove(ids: ReadonlySet<string>): void {
    this.waves.remove(ids);
    this.water.untrack(ids);
    this.scripted.remove(ids);
    const gone: (readonly [string, null])[] = [];
    for (const id of ids) if (this.props.delete(id)) gone.push([id, null]);
    for (const id of ids) if (this.clears.delete(id)) this.clearsDirty = true;
    const passGone = [...ids].filter((id) => this.passes.delete(id));
    if (passGone.length > 0) for (const held of this.worlds.values()) held.host.stampProps([], [], undefined, passGone.map((id) => [id, null] as const));
    for (const id of ids) if (this.guides.delete(id)) this.flowDirty = true;
    for (const id of ids) {
      this.riverWorld.delete(id);
      if (this.waters.delete(id)) this.watersDirty = true;
    }
    for (const held of this.worlds.values()) held.host.stampProps(gone);
    const portalsGone: (readonly [string, null])[] = [];
    for (const id of ids) if (this.portals.delete(id)) portalsGone.push([id, null]);
    for (const held of this.worlds.values()) held.host.stampProps([], portalsGone);
    for (const id of ids) {
      const name = this.worldOf.get(id);
      if (name === undefined) continue;
      this.worldOf.delete(id);
      const held = this.worlds.get(name)!;
      held.objects.splice(held.objects.indexOf(id), 1);
      if (held.objects.length > 0) continue;
      held.host.dispose();
      this.worlds.delete(name);
      this.pending = this.pending.filter((c) => c.world !== name);
      this.mismatched = this.mismatched.filter((m) => m.world !== name);
    }
  }

  /**
   * A step's start: every world streams around its focus and answers the
   * waits whose regions are loaded; the changes swapped and the waits
   * answered since the last step become `changes` and `waits`. `ahead`: s
   * the clock the waves go by is ahead of the steps.
   */
  beginStep(step?: number, hz?: number, ahead = 0): void {
    if (step !== undefined && hz !== undefined) this.seconds = step / hz + ahead;
    this.followSceneWind();
    this.stream();
    // The settle after streaming (the chunks that arrived wake what was parked on them), before the step's scripts.
    if (step !== undefined && hz !== undefined) for (const held of this.worlds.values()) held.host.settleStep(step, hz);
    this.servePaths();
    this.stepChanges = Object.freeze(this.pending);
    this.pending = [];
    this.stepAnswers = Object.freeze(this.answers);
    this.answers = [];
    this.stepSaved = Object.freeze(this.saved);
    this.saved = [];
    this.stepMismatched = Object.freeze(this.mismatched);
    this.mismatched = [];
    this.stepPaths = Object.freeze(this.pathAnswers);
    this.pathAnswers = [];
    this.stepReaches = Object.freeze(this.reachAnswers);
    this.reachAnswers = [];
  }

  /**
   * The waves read the active scene's own wind (its look's, else the project's, as the page draws it): handed to them
   * when the active scene changes or the host first knows its wind (a host without `sceneWind` hands none).
   */
  private followSceneWind(): void {
    // A host that hands no scene winds leaves the waves' scene wind as it was set.
    if (this.ports?.sceneWind === undefined) return;
    const scene = this.view.activeScene?.() ?? null;
    const known = scene === null ? null : (this.ports?.sceneWind?.(scene) ?? null);
    const key = known === null ? null : `${scene}|${JSON.stringify(known)}`;
    if (key === this.windScene) return;
    this.windScene = key;
    this.waves.setSceneWind(known);
  }

  /** A host's tick begins: its steps share one frame's path-finding budget. */
  beginFrame(): void {
    this.pathFrameMs = 0;
  }

  /** The worlds' queued path and reach queries, in turn, within what is left of the frame's path-finding budget (a span of its own). */
  private servePaths(): void {
    let any = false;
    for (const held of this.worlds.values()) any ||= held.host.pathsQueued > 0;
    if (!any) return;
    const left = frameBudgetMs(levelFrameBudget(this.quality.level ?? {}), 'sim', 'pathfinding') - this.pathFrameMs;
    if (left <= 0) return;
    threadProfiler.begin(PATH_SPAN);
    const t0 = performance.now();
    try {
      for (const held of this.worlds.values()) held.host.servePaths(left - (performance.now() - t0));
    } finally {
      this.pathFrameMs += performance.now() - t0;
      threadProfiler.end(PATH_SPAN);
    }
  }

  /**
   * Every world streams round where the game is seen from and played: at a step's start, and in each frame of a paused
   * game, whose world goes on arriving behind its menu and follows the distances chosen there. What arrives and
   * what is answered meanwhile is the next step's.
   */
  stream(): void {
    if (this.worlds.size === 0) return;
    const v = this.view;
    const characters: (readonly [number, number, number])[] = [];
    const velocities: (readonly [number, number, number])[] = [];
    const keep: boolean[] = [];
    for (const id of v.characters()) {
      const p = v.positionOf(id);
      if (p === undefined) continue;
      characters.push([p[0]!, p[1]!, p[2]!]);
      keep.push(v.keepsRound?.(id) === true);
      const u = v.velocityOf?.(id);
      velocities.push(u === undefined ? [0, 0, 0] : [u[0]!, u[1]!, u[2]!]);
    }
    this.stampProps();
    this.feedPortals();
    this.feedClears();
    this.feedPasses();
    this.feedFlow();
    this.feedWater();
    const looks = v.cameras();
    const seen: Pick<VoxelFoci, 'stream' | 'views'> | null = looks.length === 0 ? null : { stream: looks.map(({ at }) => [at[0]!, at[1]!, at[2]!]), views: looks.map((l) => l.view) };
    const rounds = this.rounds;
    rounds?.step();
    const later = rounds === null ? undefined : (round: () => void): void => rounds.add(round);
    for (const held of this.worlds.values()) {
      const own = v.positionOf(held.objects[0]!) ?? [0, 0, 0];
      held.host.step({ ...(seen ?? { stream: [[own[0]!, own[1]!, own[2]!]] }), collide: characters, collideVelocity: velocities, collideKeep: keep }, later);
    }
  }

  /**
   * Each lit prop that moved by a stamp's sample spacing or more since its
   * stamp (or that has none yet) is stamped again into every world, all of
   * a step's together.
   */
  private stampProps(): void {
    if (this.props.size === 0) return;
    const changes: (readonly [string, PropShape | null])[] = [];
    this.props.forEach((p, id) => {
      const w = p.now();
      // Where it was looked at before, it was stamped or had moved too little: so it is now.
      if (w === undefined || (w === p.seen && p.pose !== null)) return;
      p.seen = w;
      const pose = [...w.position, ...w.rotation, ...w.scale];
      if (p.pose !== null && poseMoved(pose, p.pose, shapeReach(p.shape)) < RESTAMP_M) return;
      const first = p.pose === null;
      p.pose = pose;
      p.shape = this.view.propShape(id, p.components, w);
      if (p.shape === null && first) this.view.warn(`"${id}" affects lighting but has neither a collider nor recorded model bounds; it blocks no light`);
      changes.push([id, p.shape]);
    });
    for (const held of this.worlds.values()) held.host.stampProps(changes);
  }

  /**
   * The boxes ground cover keeps clear of, given every world when a prop arrived or left: each prop's light shape's
   * box (its collider, else its model's bounds) where it stood when first read. A prop a script moves later keeps
   * that box: a static object is not moved while the game runs.
   */
  private feedClears(): void {
    if (!this.clearsDirty) return;
    this.clearsDirty = false;
    const boxes: number[] = [];
    const ids: string[] = [];
    for (const [id, p] of this.clears) {
      if (p.box === null) {
        const w = this.view.worldTransform(id);
        // Not placed yet: read at a later step.
        if (w === undefined) {
          this.clearsDirty = true;
          continue;
        }
        const shape = this.view.propShape(id, p.components, w);
        p.box = shape === null ? [] : Array.from(propClearances([shape]));
      }
      if (p.box.length === 0) continue;
      boxes.push(...p.box);
      ids.push(id);
    }
    const list = { ids, boxes: new Float32Array(boxes) };
    for (const held of this.worlds.values()) {
      // A world still opening hears nothing yet: told again at a later step.
      if (held.host.lightChannel === null) this.clearsDirty = true;
      else held.host.stampProps([], [], list);
    }
  }

  /**
   * The stamped objects whose cells do not collide, given every world when one arrived or a world opened: each its
   * model's bounds where it stood when first read (a static object is not moved while the game runs).
   */
  private feedPasses(): void {
    if (!this.passesDirty) return;
    this.passesDirty = false;
    const list: (readonly [string, TurnedBox | null])[] = [];
    for (const [id, p] of this.passes) {
      if (p.box === null) {
        const w = this.view.worldTransform(id);
        // Not placed yet: read at a later step.
        if (w === undefined) {
          this.passesDirty = true;
          continue;
        }
        p.box = this.view.stampBox?.(p.components, w) ?? undefined;
        if (p.box === undefined) this.view.warn(`"${id}" says its stamped cells do not collide but its model has no recorded bounds; its cells collide`);
      }
      if (p.box !== undefined) list.push([id, p.box]);
    }
    for (const held of this.worlds.values()) held.host.stampProps([], [], undefined, list);
  }

  /**
   * The flow records every world reads: the loaded scenes' flow guides (their splines where they stand, as shipped)
   * and the build's liquids' speed scales, given every world when a guide came or went or a world opened.
   */
  private feedFlow(): void {
    if (!this.flowDirty) return;
    this.flowDirty = false;
    this.flowField = flowFieldOf([...this.guides.values()], this.ports?.materials ?? []);
    for (const held of this.worlds.values()) held.host.setFlow(this.flowField);
  }

  /**
   * What every world's settle refills from: the loaded source bodies naming it and the loaded rivers of its scenes (in
   * cells, their courses indexed), with the build's liquids' flow rates; given when one came or went or a world opened.
   */
  private feedWater(): void {
    if (!this.watersDirty) return;
    this.watersDirty = false;
    const m = VOXEL_SIZE_M;
    const all = [...this.waters.values()];
    const rivers: (SettleRiver & { readonly world: string | null })[] = [];
    for (const e of all) {
      const comps = (e as { components: Record<string, unknown> }).components;
      const sp = comps['spline'] as Parameters<typeof canonicalSpline>[0] | undefined;
      const p = (comps['transform'] as { position?: number[] } | undefined)?.position;
      if (sp === undefined || p === undefined) continue;
      const r = riverCourse(canonicalSpline(sp), p);
      if (r !== null) rivers.push({ course: courseIndex(r.course, m), material: r.material, world: this.riverWorld.get((e as { id: string }).id) ?? null });
    }
    const bodies = sourceWaterBodies(all);
    const rates = this.settleRates;
    const rateOf = (id: number): number => rates.get(id) ?? 1;
    for (const [name, held] of this.worlds) {
      const mine = bodies.filter((b) => b.world === name).map((b) => ({ seed: [Math.floor(b.seed[0] / m), Math.floor(b.seed[1] / m), Math.floor(b.seed[2] / m)] as const, level: b.level / m, material: b.material, reach: b.reach / m }));
      held.host.setWater(mine, rivers.filter((r) => r.world === null || r.world === name), rateOf);
    }
  }

  /**
   * Each portal prop's state (as authored, `open` as a script last wrote it) and its middle, given every world when
   * either changed (a world joins it to the opening it stands in and applies it the same step). The middle is read
   * again only once the prop moved by a stamp's sample spacing.
   */
  private feedPortals(): void {
    if (this.portals.size === 0) return;
    const changes: (readonly [string, PortalProp | null])[] = [];
    for (const [id, p] of this.portals) {
      const w = this.view.worldTransform(id);
      if (w === undefined) continue;
      const pose = [...w.position, ...w.rotation, ...w.scale];
      if (p.pose === null || poseMoved(pose, p.pose, shapeReach(p.shape)) >= RESTAMP_M) {
        p.pose = pose;
        p.shape = this.view.propShape(id, p.components, w);
      }
      // Its middle: its light shape's box (collider, else model bounds), else its position half a cell up (a prop's
      // origin at its bottom middle stands on the opening's sill).
      const sh = p.shape;
      const at: [number, number, number] = sh !== null ? [0, 1, 2].map((a) => p.pose![a]! + (sh.min[a]! + sh.max[a]!) / 2) as [number, number, number] : [p.pose[0]!, p.pose[1]! + VOXEL_SIZE_M / 2, p.pose[2]!];
      const open = this.view.portalOpen?.(id) ?? p.authored.open;
      const next: PortalProp = { open, stops: p.authored.stops, at };
      const was = p.sent;
      if (was !== null && was.open === next.open && was.at.every((v, i) => v === at[i])) continue;
      p.sent = next;
      changes.push([id, next]);
    }
    for (const held of this.worlds.values()) held.host.stampProps([], changes);
  }

  /**
   * The quality level the page draws at, by id (its frame stats name it), what the page holds the worlds to
   * on its machine beside it (null: none told, the tier's floor) and what the player chose over the level: a change of
   * any re-resolves every world's distances and budgets, applied without a reload. An id the project's levels lack
   * changes nothing.
   */
  setQuality(id: string, budgets: VoxelWorldBudgets | null = null, choices = NO_GRAPHICS_CHOICES): void {
    const was = this.quality;
    if (was.level?.id === id && was.budgets === budgets && was.choices === choices) return;
    const picked = qualityLevelsOf(this.ports).find((l) => l.id === id);
    if (picked === undefined) return;
    const level = drawnQualityLevel(picked, choices);
    this.quality = { level, budgets, choices };
    for (const held of this.worlds.values()) held.host.setQuality(level, budgets);
  }

  /**
   * Whether the worlds the objects `ids` name (a scene's) are ready round where the game is played: each drawn round
   * its focus (the one it streams round) and shown by the page, colliding under every character, its far field in view
   * (`voxel-ready.ts`); and, where a page draws them, the light round the camera settled in a stats report the page
   * made after it drew them (`light`), and no program wanted or building in it (the far field's only while it is not being
   * built). `once`: the scene was ready since its load, so the near and far fields and the light are
   * not waited for again. True when they name none.
   */
  readyFor(ids: Pick<ReadonlySet<string>, 'has'>, light: NearLightReport, once = false): boolean {
    return this.waitsFor(ids, light, once, false).length === 0;
  }

  /** Whether a world's changes are still on their way from the server of an online game: nothing stands on it until they are in. */
  awaitChanges(name: string, awaited: boolean): void {
    const held = this.worlds.get(name);
    if (held !== undefined) held.awaited = awaited;
  }

  /** What {@link readyFor} still waits for (empty: ready); `all` names every world's wait, else it stops at the first. */
  waitsFor(ids: Pick<ReadonlySet<string>, 'has'>, light: NearLightReport, once = false, all = true): string[] {
    const v = this.view;
    const characters: number[][] = [];
    for (const id of v.characters()) {
      const p = v.positionOf(id);
      if (p !== undefined) characters.push([p[0]!, p[1]!, p[2]!]);
    }
    const cameras = v.cameras().map((c) => c.at);
    const waits = new Set<string>();
    // The latest report count at which a paged world was found drawn (-1: no page draws these worlds).
    let since = -1;
    // Whether a named world's far field is being built: its far draws' programs, still building, are not waited for.
    let farBuilding = false;
    for (const held of this.worlds.values()) {
      if (!held.objects.some((o) => ids.has(o))) continue;
      if (held.host.stream?.far?.building === true) farBuilding = true;
      const views = cameras.length > 0 ? cameras : [v.positionOf(held.objects[0]!) ?? [0, 0, 0]];
      const wait = held.awaited === true ? 'its changes from the server' : worldWaitAround(held.host, views, characters, !once);
      if (wait !== null) {
        held.drawnAt = null;
        waits.add(wait);
        if (!all) break;
        continue;
      }
      if (once || held.host.drawnByPage === null) continue;
      held.drawnAt ??= light.reports;
      since = Math.max(since, held.drawnAt);
    }
    if (waits.size === 0 && since >= 0 && !(light.reports > since && light.nearSettled)) waits.add('the light round the camera and its near textures');
    if (waits.size === 0 && since >= 0 && programsWait(light, farBuilding)) waits.add(PROGRAMS_WAIT);
    return [...waits];
  }

  /**
   * After a step's physics: the objects that went into or came out of a fluid (`ctx.water.events()` next step) and
   * the fluid effects they and the falls make. `start` holds the transforms as the step began, so a velocity is this
   * step's displacement (the runtime's previous transforms are a step older until the step ends).
   */
  afterPhysics(stepIndex: number, start: ReadonlyMap<string, { readonly position: readonly number[] }>, hz: number, push: Parameters<FluidEffects['step']>[1], sounds?: FluidAmbienceSink): void {
    this.stepStart = start;
    this.stepHz = hz;
    this.scripted.begin(stepIndex);
    try {
      this.water.step(stepIndex);
      this.fluidEffects.step(hz, push);
      if (sounds !== undefined) this.ambience.step(sounds);
    } finally {
      this.stepStart = null;
      this.scripted.end((id) => this.view.positionOf(id));
    }
  }

  /** An object's velocity over the step being run (m/s), read after its physics; before: the view's last step. */
  private stepVelocity(id: string): readonly number[] | undefined {
    const a = this.stepStart?.get(id)?.position;
    if (a === undefined) return this.view.velocityOf?.(id);
    const b = this.view.positionOf(id);
    if (b === undefined) return undefined;
    const hz = this.stepHz;
    return [(b[0]! - a[0]!) * hz, (b[1]! - a[1]!) * hz, (b[2]! - a[2]!) * hz];
  }

  /** The loaded worlds' fall points in a box of cells, world by world in their order. */
  fallsIn(box: CellBox): FallPoint[] {
    const out: FallPoint[] = [];
    for (const held of this.worlds.values()) {
      const l = held.host.liquidCells();
      if (l !== null) out.push(...fallPointsIn(l.cells, l.field, box));
    }
    return out;
  }

  /** The loaded worlds' sounding surfaces (flowing, shores) in a box of cells, a column every `stride`, world by world. */
  surfacesIn(box: CellBox, stride: number): SurfaceSoundPoint[] {
    const out: SurfaceSoundPoint[] = [];
    for (const held of this.worlds.values()) {
      const l = held.host.liquidCells();
      if (l !== null) out.push(...surfaceSoundsIn(l.cells, l.field, box, stride));
    }
    return out;
  }

  /** A new run: every world's changes are dropped. */
  reset(): void {
    for (const held of this.worlds.values()) held.host.reset();
    this.waves.reset();
    this.water.reset();
    this.floating.reset();
    this.fluidEffects.reset();
    this.ambience.reset();
    this.scripted.reset();
    this.seconds = 0;
    this.pending = [];
    this.stepChanges = Object.freeze([]);
    this.saved = [];
    this.stepSaved = Object.freeze([]);
    this.mismatched = [];
    this.stepMismatched = Object.freeze([]);
    this.pathAnswers = [];
    this.stepPaths = Object.freeze([]);
    this.reachAnswers = [];
    this.stepReaches = Object.freeze([]);
    this.recentPaths.clear();
  }

  /** A fluid's waves over world point (x, z) at the step's clock, in the wind there (what `ctx.water` and buoyancy read). */
  wavesAt(waves: FluidWaves, x: number, z: number, out?: WaveAnswer): WaveAnswer {
    return this.waves.at(waves, x, z, this.seconds, out);
  }

  /** Each loaded world's rooms, their portals and the newest path answers, rooms nearest `near` first (voxel-observe.ts). */
  observe(near: readonly number[] | null): VoxelWorldObservation[] {
    return observeWorlds(this.hosts().map((h) => h.observed()), near, this.recentPaths);
  }

  /** What the loaded worlds hold (diagnostics). */
  stats(): ReturnType<VoxelWorldHost['stats']>[] {
    return this.hosts().map((h) => h.stats());
  }

  /** The runtime is disposed: every world goes. */
  dispose(): void {
    this.remove(new Set(this.worldOf.keys()));
  }

  /** The loaded worlds' hosts (diagnostics, the presentation that draws them, and online play, which tells them what another machine changed). */
  hosts(): readonly VoxelWorldHost[] {
    return [...this.worlds.values()].map((h) => h.host);
  }
}
