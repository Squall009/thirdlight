/**
 * Draws made before they are first drawn have their programs built ahead,
 * by the page's precompile, instead of in the frame that first draws them.
 *
 * A view that makes draws it keeps hidden until the camera reaches them (a
 * ground cover ring, a far level of stored copies) hands them here as they
 * are made. Here they are shown for the precompile (`hold`: drawn with
 * nothing in them, as they would draw; the precompile compiles what the
 * frame would draw, and a hidden draw is not drawn), a precompile is asked
 * for, and once it has run they go back to what their view says (`release`).
 * The precompile holds the present while it runs, so a held draw is never
 * presented. Each frame the views write their draws' state anew, so a held
 * draw is held again after them, until its precompile has run.
 *
 * What a scene will draw is handed here at its load, not when the camera
 * first reaches it: a voxel world's kit pieces (one held draw a program key),
 * its surfaces in each pass, the models the scene shows (cut, hidden and
 * other LOD levels too), ground cover and the far draws. One made later (a
 * grown texture page, a streamed set with a level no copy draws at yet)
 * costs a held present instead of a frame building its program. Only draws
 * that need it ask for one: a precompile holds the present, so one asked for
 * every set a streamed world makes would keep the page from presenting.
 *
 * A held draw that names its objects is compiled with them alone, in groups
 * of at most {@link WARM_GROUP_DRAWS}, one `compileAsync` a group and a frame
 * between groups (three collects and builds a compile's objects in one task
 * on the main thread: a scene's worth at once is a long freeze). One that
 * names none asks for the whole scene's precompile.
 *
 * Shadow programs: a precompile draws no shadow pass, so the shadow programs
 * of what is held are built by a real pass of the key light's shadow maps over
 * those draws alone, one group a frame (`wantShadows`): a voxel world's shadow
 * stand-ins (`voxel-shadow`, `voxel-depth`; shown while held, so their frames
 * are held), and the casting draws of an arriving instance set or shared
 * model draw (`copies-shadow`, one a program key not built yet; hidden while
 * held, so their frames present). Such a draw is shown once its colour and
 * its shadow programs are built: the draws held in one frame show together
 * once their own groups are built and every earlier frame's have shown,
 * without waiting for the gate to be idle.
 *
 * After a quality change that changed programs, the scene's other draws
 * (props, cover, effects: the voxel worlds' are compiled first, holding the
 * present) are handed as background draws ({@link hiddenWarmDraw}): hidden
 * while held, compiled a group a frame while frames present, shown again
 * once every held draw's precompile has run.
 */
import type * as THREE from 'three';
import type { ProgramsState } from '@thirdlight/runtime';

/**
 * What three keys a copies draw's program by besides the scene (copies read from a table or a texture: three does
 * not key such a draw by its mesh): draws with the same key share one program, so a draw whose key was built needs
 * no precompile.
 */
export function programKeyOf(m: THREE.Mesh): string {
  return `${(m.material as THREE.Material).uuid}|${Object.keys(m.geometry.attributes).sort().join(',')}|${m.geometry.index !== null}|${m.castShadow}|${m.receiveShadow}`;
}

/**
 * The most draws one group precompile compiles: three builds a compile's
 * objects' node programs on the main thread before it yields, so a group's
 * size bounds the task the page waits on.
 */
export const WARM_GROUP_DRAWS = 16;

/**
 * What a held draw is, counted by kind (diagnostics; `voxel-*`: a voxel surface in one pass; `skinned-batch`:
 * characters' parts drawn instanced from the palette pool; `copies-shadow`: a held copies draw's shadow programs).
 */
export type WarmKind = 'kit-piece' | 'model' | 'stamped-model' | 'voxel-colour' | 'voxel-shadow' | 'voxel-depth' | 'cover' | 'far' | 'copies' | 'copies-shadow' | 'skinned-batch' | 'rebuild';

/** The kinds a held draw may be, in the order diagnostics list them. */
export const WARM_KINDS: readonly WarmKind[] = Object.freeze(['kit-piece', 'model', 'stamped-model', 'voxel-colour', 'voxel-shadow', 'voxel-depth', 'cover', 'far', 'copies', 'copies-shadow', 'skinned-batch', 'rebuild']);

/**
 * The page flag for the same-hour comparison: `?warmSetShadows=off` builds held draws' shadow programs at their first
 * drawn frame and lets an instance set's builds go 10 s after it is let go, as before.
 */
export const WARM_SET_SHADOWS_URL_PARAM = 'warmSetShadows';

/** Whether a page's query keeps shadow programs warmed and set builds pinned (anything but `off`). */
export function warmSetShadowsFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(WARM_SET_SHADOWS_URL_PARAM) !== 'off';
}

/** Held draws whose objects are drawn only by shadow passes: built by the shadow warm, never by a colour precompile. */
const SHADOW_KINDS: ReadonlySet<WarmKind> = new Set<WarmKind>(['voxel-shadow', 'voxel-depth']);

/**
 * The most draws one shadow group builds: each draw's shadow programs are built on the main thread in its frame
 * (about 4 ms a draw measured in an export at low on this host), so four keep a group within half a frame interval
 * at 30 Hz while a burst of arriving sets clears four times as fast as one a frame.
 */
export const WARM_SHADOW_GROUP_DRAWS = 4;

/** A draw (or a view's set of them) whose programs are built ahead. */
export interface WarmDraw {
  /** What it is (counted by kind; absent: not counted). */
  readonly kind?: WarmKind;
  /** Compiled in the background while frames present (its `hold` keeps it from being drawn meanwhile). */
  readonly background?: boolean;
  /**
   * The objects to compile, asked after `wanted` answered true: compiled with these alone (shown for the compile
   * whatever their own `visible` says), in groups. Absent: the whole scene is precompiled with it held.
   */
  objects?(): readonly THREE.Object3D[];
  /**
   * Whether it still has programs to build ahead, asked once, in the frame after it was handed over (its view has
   * written it once): one that draws already built its programs in that frame; one whose programs another draw
   * already built (three shares a program between draws of one material and layout) needs none.
   */
  wanted(): boolean;
  /** Shown for the precompile, drawing nothing (called again every frame until it has run). */
  hold(): void;
  /** Its programs are built: back to what its view says. */
  release(): void;
  /** False: let go (its view dropped it); it is neither held nor released again. */
  alive(): boolean;
}

/**
 * A held draw of `meshes` made for their programs, one a program key not in `built` (a key is added once its
 * precompile has run). `inScene`: shown in the scene while held (a shadow pass inside the precompile draws the
 * scene's casters), hidden again after; otherwise compiled alone, never shown.
 */
export function meshWarmDraw(kind: WarmKind, meshes: () => Iterable<THREE.Mesh>, built: Set<string>, o: { readonly inScene?: boolean; alive?(): boolean } = {}): WarmDraw {
  let held: THREE.Mesh[] = [];
  return {
    kind,
    wanted: () => {
      held = oneByProgramKey(meshes(), programKeyOf, built);
      return held.length > 0;
    },
    objects: () => held,
    hold: () => {
      if (o.inScene === true) for (const m of held) m.visible = true;
    },
    release: () => {
      for (const m of held) {
        built.add(programKeyOf(m));
        if (o.inScene === true) m.visible = false;
      }
      held = [];
    },
    alive: () => o.alive?.() ?? true,
  };
}

/**
 * Draws kept from the frames while their programs are built in the background (a quality change's rest of the scene):
 * `hide` (each object hidden while held: a mesh, or the LOD it is a level of, whose own update would show it again),
 * `reps` compiled (one a program; a function: asked when first wanted). Each hidden object's own `visible` is put back
 * once built. Also an instance set arriving as the camera nears it: hidden until its programs are built (`built`: the
 * keys built so far, so a set sharing them shows at once).
 */
export function hiddenWarmDraw(hide: readonly THREE.Object3D[], reps: readonly THREE.Object3D[] | (() => readonly THREE.Object3D[]), o: { readonly kind?: WarmKind; readonly built?: Set<string>; alive?(): boolean } = {}): WarmDraw {
  const was = new Map<THREE.Object3D, boolean>();
  // Asked once, when the draw is first wanted (what it draws then, its materials on).
  let held: readonly THREE.Object3D[] = typeof reps === 'function' ? [] : reps;
  return {
    kind: o.kind ?? 'rebuild',
    background: true,
    wanted: () => {
      if (typeof reps === 'function') held = reps();
      return held.length > 0;
    },
    objects: () => held,
    hold: () => {
      for (const o of hide) {
        if (!was.has(o)) was.set(o, o.visible);
        o.visible = false;
      }
    },
    release: () => {
      for (const [obj, v] of was) obj.visible = v;
      was.clear();
      // The programs built now need no warm for the next draw that shares them (copies: their key, `programKeyOf`).
      if (o.built !== undefined) for (const m of held) o.built.add(programKeyOf(m as THREE.Mesh));
    },
    alive: () => o.alive?.() ?? true,
  };
}

/**
 * Set true on a mesh whose copies another draw draws for it (an instance set drawn through its model's shared draws):
 * it draws nothing itself, so no program is built ahead for it.
 */
export const DRAWN_ELSEWHERE_KEY = '__tlDrawnElsewhere';

/** The meshes below `sub` drawn with one material (every LOD level's and hidden part's too): what it may draw. */
export function meshesBelow(sub: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  sub.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh === true && !Array.isArray(m.material) && m.userData[DRAWN_ELSEWHERE_KEY] !== true) out.push(m);
  });
  return out;
}

/**
 * Each subtree an entity shows from now on (a model arriving: every LOD level and cut part with it) to `warmer`, one
 * held draw a program key not built yet; `stamped`: the entity is a stamped object (counted apart).
 */
export function warmShownModels(graph: { onShown(fn: (entityId: string, sub: THREE.Object3D) => void): void; node(id: string): unknown }, warmer: { add(d: WarmDraw): void }, stamped: (entityId: string) => boolean, background: (entityId: string) => boolean = () => false): void {
  const built = new Set<string>();
  graph.onShown((id, sub) => {
    const alive = (): boolean => graph.node(id) !== undefined && sub.parent !== null;
    // One arriving as the camera nears it (an instance set loaded by tile) is hidden until built, frames presenting.
    if (background(id)) warmer.add(hiddenWarmDraw([sub], () => oneByProgramKey(meshesBelow(sub), programKeyOf, built), { kind: 'copies', built, alive }));
    else warmer.add(meshWarmDraw(stamped(id) ? 'stamped-model' : 'model', () => meshesBelow(sub), built, { alive: () => graph.node(id) !== undefined }));
  });
}

export interface ProgramWarmerDeps {
  /** No precompile wanted or running. */
  idle(): boolean;
  /** Ask for a precompile of the scene before the next present. */
  want(): void;
  /** Ask for precompiles of these objects alone, one a group, before the next present (absent: `want`). */
  wantGroups?(groups: readonly (readonly THREE.Object3D[])[]): void;
  /** Ask for precompiles of these objects alone, one a group, while frames present (absent: as `wantGroups`). */
  wantBackground?(groups: readonly (readonly THREE.Object3D[])[], done?: () => void): void;
  /**
   * Ask for these objects' shadow programs, one group a frame; `presents`: the objects stay hidden while held, so
   * those frames present (absent: shadow programs are built at their first draw).
   */
  wantShadows?(groups: readonly (readonly THREE.Object3D[])[], presents: boolean, done?: () => void): void;
}

export interface ProgramWarmerStats {
  /** Draws whose programs were built ahead, and those waiting for a precompile. */
  warmed: number;
  waiting: number;
  /** Of `waiting`, the far draws'. */
  waitingFar: number;
  /** Objects handed to group precompiles, by kind (a draw without objects counts 1), and the groups asked for. */
  handed: Partial<Record<WarmKind, number>>;
  groups: number;
  /** Node builds the build keep holds past its keep time for held instance sets' draws (`node-builds.ts` pins; absent: none read). */
  pinned?: number;
  /** Instance sets released (shown) after being held, and the ms from hand-over to release: mean and worst (bench reading). */
  setsShown: { count: number; meanMs: number; maxMs: number };
}

/** Split `objects` into groups of at most `size`. */
export function groupsOf<T>(objects: readonly T[], size: number = WARM_GROUP_DRAWS): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < objects.length; i += size) out.push(objects.slice(i, i + size));
  return out;
}

/**
 * The items of `items` whose program key (`keyOf`) is not in `built` yet, one an unbuilt key (the first met); their
 * keys are not added (a held draw adds them once built).
 */
export function oneByProgramKey<T>(items: Iterable<T>, keyOf: (t: T) => string, built: ReadonlySet<string>): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const t of items) {
    const k = keyOf(t);
    if (built.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

/**
 * Where the programs the page will draw stand, from the precompile gate's idleness and the warmer's waiting draws:
 * `far` when only far draws wait (a scene's ready does not wait for them while their cache is being built).
 */
export function programsStateOf(gateIdle: boolean, s: Pick<ProgramWarmerStats, 'waiting' | 'waitingFar'>): ProgramsState {
  if (s.waiting === 0 && gateIdle) return 'settled';
  return s.waiting === s.waitingFar && s.waiting > 0 && gateIdle ? 'far' : 'waiting';
}

export class ProgramWarmer {
  /** Handed over since the last frame. */
  private fresh: WarmDraw[] = [];
  /** Held for a precompile that has not run yet. */
  private held: WarmDraw[] = [];
  private warmed = 0;
  private readonly handed: Partial<Record<WarmKind, number>> = {};
  private groups = 0;
  /** The shadow program keys handed to the shadow warm so far (a copies draw's casting draws hand only new ones). */
  private readonly shadowBuilt = new Set<string>();
  /** When each held instance set was handed over (performance clock), for the time it waited to show. */
  private readonly since = new WeakMap<WarmDraw, number>();
  private readonly shown = { count: 0, sumMs: 0, maxMs: 0 };
  /**
   * The draws held each frame, with the groups of theirs not built yet (null: they wait for the gate to be idle),
   * released in the order they came once built: a later batch may skip a program key an earlier one is building.
   */
  private batches: { readonly draws: WarmDraw[]; pending: number | null }[] = [];

  constructor(private readonly deps: ProgramWarmerDeps) {}

  /** A draw made hidden: its programs are built ahead of its first draw. */
  add(d: WarmDraw): void {
    if (d.kind === 'copies') this.since.set(d, performance.now());
    this.fresh.push(d);
  }

  /**
   * After the views wrote their draws for this frame, before the precompile
   * gate is asked whether the frame is presented.
   */
  frame(): void {
    if (this.held.length === 0 && this.fresh.length === 0) return;
    if (this.held.length > 0 && this.deps.idle()) {
      // The precompile asked for has run (with them held): this frame draws them as their views say.
      for (const d of this.held) this.release(d);
      this.held = [];
      this.batches = [];
    }
    // Batches whose groups are all built, from the first: drawn this frame though the gate still builds later ones.
    while (this.batches.length > 0 && this.batches[0]!.pending === 0) {
      const b = this.batches.shift()!;
      for (const d of b.draws) this.release(d);
      const out = new Set(b.draws);
      this.held = this.held.filter((d) => !out.has(d));
    }
    if (this.fresh.length > 0) {
      let whole = false;
      const objects: THREE.Object3D[] = [];
      const behind: THREE.Object3D[] = [];
      // Shown while held (voxel stand-ins: their frames are held), and the hidden sets' casting draws (frames present).
      const shadows: THREE.Object3D[] = [];
      const setShadows: THREE.Object3D[] = [];
      const batch = { draws: [] as WarmDraw[], pending: 0 as number | null };
      for (const d of this.fresh) {
        if (!d.alive() || !d.wanted()) continue;
        this.held.push(d);
        batch.draws.push(d);
        const own = this.deps.wantGroups !== undefined ? d.objects?.() : undefined;
        if (own === undefined) whole = true;
        else if (this.deps.wantShadows !== undefined && d.kind !== undefined && SHADOW_KINDS.has(d.kind)) shadows.push(...own);
        else {
          (d.background === true && this.deps.wantBackground !== undefined ? behind : objects).push(...own);
          if (d.kind === 'copies' && this.deps.wantShadows !== undefined) this.handShadows(own, setShadows);
        }
        if (d.kind !== undefined) this.handed[d.kind] = (this.handed[d.kind] ?? 0) + (own?.length ?? 1);
      }
      this.fresh = [];
      // A whole precompile or held groups: the batch waits for the gate to be idle, as every batch did before.
      if (whole || objects.length > 0) batch.pending = null;
      const done = (): void => {
        if (batch.pending !== null) batch.pending -= 1;
      };
      const handed = (n: number): void => {
        this.groups += n;
        if (batch.pending !== null) batch.pending += n;
      };
      for (const [list, presents] of [[shadows, false], [setShadows, true]] as const) {
        if (list.length === 0) continue;
        const groups = groupsOf(list, WARM_SHADOW_GROUP_DRAWS);
        handed(groups.length);
        this.deps.wantShadows!(groups, presents, done);
      }
      // A precompile holds the present while it runs: asked for only when something needs it.
      if (whole) this.deps.want();
      if (objects.length > 0) {
        const groups = groupsOf(objects);
        this.groups += groups.length;
        this.deps.wantGroups!(groups);
      }
      if (behind.length > 0) {
        const groups = groupsOf(behind);
        handed(groups.length);
        this.deps.wantBackground!(groups, done);
      }
      if (batch.draws.length > 0) this.batches.push(batch);
    }
    this.held = this.held.filter((d) => d.alive());
    for (const d of this.held) d.hold();
  }

  /** A held draw's programs are built: drawn as its view says from this frame (counted; an instance set's wait read). */
  private release(d: WarmDraw): void {
    if (!d.alive()) return;
    d.release();
    this.warmed += 1;
    const t0 = this.since.get(d);
    if (t0 === undefined) return;
    const ms = performance.now() - t0;
    this.shown.count += 1;
    this.shown.sumMs += ms;
    this.shown.maxMs = Math.max(this.shown.maxMs, ms);
  }

  /** A copies draw's casting draws whose shadow programs are not built yet, one a program key, to `out` (counted). */
  private handShadows(own: readonly THREE.Object3D[], out: THREE.Object3D[]): void {
    const casting = own.filter((o): o is THREE.Mesh => (o as THREE.Mesh).isMesh === true && o.castShadow);
    const fresh = oneByProgramKey(casting, programKeyOf, this.shadowBuilt);
    // Handed once: a group given up on builds at its first draw, as a colour group's does.
    for (const m of fresh) this.shadowBuilt.add(programKeyOf(m));
    out.push(...fresh);
    if (fresh.length > 0) this.handed['copies-shadow'] = (this.handed['copies-shadow'] ?? 0) + fresh.length;
  }

  stats(): ProgramWarmerStats {
    let far = 0;
    for (const d of this.held) if (d.kind === 'far') far += 1;
    for (const d of this.fresh) if (d.kind === 'far') far += 1;
    return { warmed: this.warmed, waiting: this.held.length + this.fresh.length, waitingFar: far, handed: { ...this.handed }, groups: this.groups, setsShown: { count: this.shown.count, meanMs: this.shown.count === 0 ? 0 : Math.round(this.shown.sumMs / this.shown.count), maxMs: Math.round(this.shown.maxMs) } };
  }
}
