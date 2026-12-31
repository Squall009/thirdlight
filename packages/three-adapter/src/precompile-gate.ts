/**
 * Pipelines precompiled ahead of a present: no frame builds programs while it
 * is drawn. Before the first present, after a scene took another's place and
 * with a new renderer, the scene is compiled as the frame would draw it
 * (`compileAsync`); frames are skipped meanwhile, so the last picture stays.
 * A change of the shading alone (a light switched on or off) holds nothing
 * once frames present: they go on with the programs they have while the others
 * are built (`turned`, lighting-turns.ts).
 *
 * A compile that runs too long (PRECOMPILE_WAIT_MS) or stops moving
 * (PRECOMPILE_STALL_MS: a device that never answers, a pipeline that failed)
 * is given up on: the frame draws and builds what is left itself. What a
 * compile given up on was asked for goes on being made: whoever waits for a
 * group of it still hears when it is there, at the latest one wait after it
 * was begun.
 *
 * Draws held for their programs (program-warmer.ts) come as groups of
 * objects: each group is its own compile of those objects alone, one a
 * frame, the present held until the last; the groups wanted together share
 * the one wait (PRECOMPILE_WAIT_MS from the first group's start), past which
 * the rest are given up on and build at their first draw. Before the first
 * picture those that wait are one compile: a level's models arrive over many
 * frames, each handing a few draws, and a frame between every two of their
 * groups was half of what the picture then waited for.
 *
 * What a held compile leaves to the device's own threads (`pipelines`: before
 * the first picture, all of its pipelines) is made while the next one is
 * built; the present waits for the last of it, and nothing nobody waits for
 * is begun meanwhile.
 *
 * Held draws' shadow programs come as shadow groups: each is built by a real
 * pass of the key light's shadow maps over the group alone, before the
 * frame's own passes (a precompile cannot draw a shadow pass), one group a
 * frame. The held draws are hidden, so in no pass of that frame, and it
 * presents; what the first picture waits for (a voxel world's stand-ins)
 * holds it, and no frame presents between two such groups. The pass's pipelines are left to
 * the device's own threads once frames present: the group's draws wait for
 * them, the frames and the groups after it do not.
 * What left the scene before its turn is not built (`still-shown.ts`).
 * Shadow and background groups are built in the order they were handed, those
 * the picture waits for ahead of the rest ({@link BackgroundNeed}), and a group
 * handed with a `done` reports itself built, so the draws handed first can show
 * while later ones still build.
 *
 * While what will be in the picture comes in unseen (`unseen-scene.ts`: a
 * loading screen over it) nobody misses a frame, and the programs are what
 * is waited for: a change of the scene holds the present as before the first
 * picture, until the picture is seen again, and what is built in the
 * background is built in runs as large as the first picture's, one behind
 * the other without a frame between them.
 *
 * A quality change that changes programs (quality-control.ts) compiles the
 * voxel worlds' draws first, in groups, holding the present (the last picture
 * stays: QUALITY_HOLD_MS is the aim, PRECOMPILE_STALL_MS the cap since the
 * hold began, past which the rest of them build in the background); then the
 * rest of the scene in background groups, one a frame, while frames present
 * (their draws hidden meanwhile by the program warmer). A background compile
 * holds no present: a frame drawn while it runs draws through its `aside`.
 *
 * Kept out of `adapter.ts`: the adapter asks for one when something changed
 * the programs, asks every frame whether it holds the present, and reports
 * the settled ones with the next drawn frame.
 */
import type * as THREE from 'three';

import { FIRST_PICTURE_LATE_MS, PRECOMPILE_STALL_MS, PRECOMPILE_WAIT_MS, QUALITY_HOLD_MS } from './adapter-types';
import type { Precompile } from './environment-nodes';
import { StillShown } from './still-shown';

/** Draws of waiting background groups built in one run. */
const BACKGROUND_RUN_DRAWS = 6;
/** Draws of the groups built in one run where nobody sees a picture that a longer one could hold up: before the first one, and for what comes in unseen. */
const START_RUN_DRAWS = 64;

/**
 * What a group built while frames present is for, the most urgent first: a draw the picture lacks (it shows as soon as
 * its own program is there, whatever is built with it), one kept from the picture until its group is built, or one that
 * may be drawn later.
 */
export type BackgroundNeed = 'missing' | 'kept' | 'ahead';

const NEEDS: readonly BackgroundNeed[] = Object.freeze(['missing', 'kept', 'ahead']);

/**
 * Why a precompile runs: the first present, a scene (or the shading) that changed since, a group of held draws, a
 * group of the voxel worlds' draws after a quality change (held), or a group built in the background (not held).
 */
export type PrecompileReason = 'start' | 'scene' | 'group' | 'quality' | 'background' | 'shadows';

/** A group whose programs are on their way, since when, and who is told once they are there. */
interface OnItsWay {
  readonly since: number;
  readonly told: ((ok: boolean) => void) | undefined;
}

/** What a run left to the device. */
interface InTheMaking extends OnItsWay {
  readonly run: Run;
}

/** A precompile that runs, and the group it is of (undefined: the whole scene). */
interface Run {
  readonly startedAt: number;
  readonly reason: PrecompileReason;
  readonly job: Precompile;
  readonly group: readonly THREE.Object3D[] | undefined;
  /** The present waits for it, and for what it leaves to the device. */
  readonly holds: boolean;
  /** Begun for what comes in unseen: it holds the frames nobody sees, and none once they are seen again. */
  readonly unseen: boolean;
}

export interface PrecompileStats {
  runs: number;
  failed: number;
  gaveUp: number;
  lastMs: number;
  /** Group compiles started (each a `compileAsync` of a group of held draws alone). */
  groups: number;
  /** Quality changes' holds, the last one's ms, and those past QUALITY_HOLD_MS; background group compiles started. */
  qualityHolds: number;
  qualityHoldMs: number;
  qualityHoldsOver: number;
  background: number;
  /** Shadow groups built (each a real shadow pass over a group of held draws) and the ms those passes took in all. */
  shadowGroups: number;
  shadowMs: number;
}

/** A compile of the scene as the frame would draw it, or (`objects`) of those objects alone. */
export type PrecompileStart = (objects?: readonly THREE.Object3D[], reason?: PrecompileReason) => Precompile;

/** The shadow passes' programs of `objects` built now (a held frame; done when it returns). */
export type ShadowWarmStart = (objects: readonly THREE.Object3D[]) => Precompile;

export class PrecompileGate {
  /** Wanted before the next present: the first one, and after a scene attached (or a new renderer). */
  private wanted: PrecompileReason | null = 'start';
  /** The precompile running (frames are skipped until it settles, stops moving, or the wait passed). */
  private run: Run | null = null;
  /** The last precompile that settled, reported with the next drawn frame. */
  private settled: { readonly startedAt: number; readonly ms: number } | null = null;
  /** Since when the first present waits for the start scenes' content. */
  private startHeldSince: number | null = null;
  /** The start's compile settled before the first present: that present still waits for content arriving meanwhile. */
  private startCompiled = false;
  /** When draws were first handed over after the start's compile, no picture out yet (null: not yet). */
  private lateSince: number | null = null;
  /** Groups of held draws still to compile, one a run, and when the first of the current ones started (null: none yet). */
  private groups: (readonly THREE.Object3D[])[] = [];
  private groupsSince: number | null = null;
  /** A live frame was presented since the start (or since a lost device). */
  private presenting = false;
  /** A quality change's world groups still to compile (held), and when its hold began (null: not begun). */
  private world: (readonly THREE.Object3D[])[] = [];
  private qualitySince: number | null = null;
  /** Groups built while frames present, one run at a time: by what they are for, then as they were handed. */
  private background: (readonly THREE.Object3D[])[] = [];
  /** What each is for, as its place in {@link NEEDS} (absent: a quality change's, which the picture lacks). */
  private readonly needOf = new WeakMap<readonly THREE.Object3D[], number>();
  /** Told when a group handed with one has been built (`true`) or failed (`false`). */
  private readonly doneOf = new WeakMap<readonly THREE.Object3D[], (ok: boolean) => void>();
  /** The order shadow and background groups were handed in: built in that order, so draws handed first show first. */
  private readonly seqOf = new WeakMap<readonly THREE.Object3D[], number>();
  private seq = 0;
  /** What left its scene while its program waited is not built (still-shown.ts). */
  private readonly still = new StillShown();
  /** Background groups built alone: asked to be, or a run of several they were in failed. */
  private readonly alone = new WeakSet<readonly THREE.Object3D[]>();
  /** Runs through but for the pipelines the device still makes, and since when. */
  private readonly making = new Set<InTheMaking>();
  /** Groups given up on that somebody was to be told of: nothing here waits for them. */
  private readonly late = new Set<OnItsWay>();
  /** Shadow groups still to build, one a held frame. */
  private shadows: { readonly group: readonly THREE.Object3D[]; readonly presents: boolean }[] = [];
  /** Queued next group run without sleeping for a frame-rate cap tick: before the first present, and for what comes in unseen. */
  private chainTimer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped when precompile state resets or a compile gives up so cached built keys are invalidated. */
  private epoch = 0;
  private readonly counts: PrecompileStats = { runs: 0, failed: 0, gaveUp: 0, lastMs: 0, groups: 0, qualityHolds: 0, qualityHoldMs: 0, qualityHoldsOver: 0, background: 0, shadowGroups: 0, shadowMs: 0 };

  /**
   * @param disposed whether the adapter is gone (a compile settling after that counts nothing).
   * @param turns whether what is on the screen can go on with the programs it has while others are built for it.
   * @param drawAgain something was built while frames present (or could not be): what waited for it shows in the next
   *   frame, and the next group starts in one. A host that draws only when asked has to be asked for it.
   * @param unseen whether what will be in the picture comes in unseen now (`unseen-scene.ts`).
   */
  constructor(
    private readonly disposed: () => boolean,
    private readonly turns: () => boolean = () => false,
    private readonly drawAgain: () => void = () => undefined,
    private readonly unseen: () => boolean = () => false,
  ) {}

  /** Something changed the programs and the picture with them: compile before the next present (the first present's wait stays the first's). */
  want(): void {
    this.epoch += 1;
    this.wanted ??= 'scene';
  }

  /**
   * The scene's lit programs are other ones now. Frames that present go on with those they have while the others are
   * built in the background; before the first present, or where they cannot, the next present waits for them.
   */
  turned(): void {
    if (this.goesOn()) this.epoch += 1;
    else this.want();
  }

  /**
   * Something came into the scene. Frames that present leave its draws out until their programs are there
   * (first-draws.ts); before the first present, or where they cannot, the next present waits for them.
   */
  arrived(): void {
    if (!this.goesOn()) this.want();
  }

  /** Whether frames present, and could with the programs there are. */
  presents(): boolean {
    return this.presenting && this.turns();
  }

  /**
   * Whether frames present and need not stop for a program. For what comes in unseen they stop: nobody misses them,
   * and what a scene brings is made once, for the light and the look it has when all of it is there.
   */
  goesOn(): boolean {
    return this.presents() && !this.unseen();
  }

  /** Frames are presented from now on. */
  presented(): void {
    this.presenting = true;
  }

  /**
   * Whether the first picture is still to come and waits for what is handed over now, though it is kept from the
   * frames until it is built: what was there before the start's own programs were, or came right after them.
   */
  awaitsHidden(now = performance.now()): boolean {
    if (this.presenting) return false;
    return this.wanted === 'start' || this.run?.reason === 'start' || now - (this.lateSince ??= now) < FIRST_PICTURE_LATE_MS;
  }

  /**
   * Compile these groups of objects, each alone, before the next present (after any compile wanted of the scene);
   * `done` as for `wantBackground`. Once frames present they are built meanwhile: a picture that stops for what arrives
   * is worse than an arrival shown when its program is there (first-draws.ts).
   */
  wantGroups(groups: readonly (readonly THREE.Object3D[])[], done?: (ok: boolean) => void): void {
    if (this.presenting) {
      this.wantBackground(groups, done);
      return;
    }
    // A new batch of groups waits its own wait (none of the last batch is left or running).
    if (this.groups.length === 0 && this.run?.reason !== 'group') this.groupsSince = null;
    for (const g of groups) if (g.length > 0) this.queue(this.groups, g, done);
  }

  /**
   * A quality change changed the programs: the voxel worlds' draws (`world`, in groups) compiled before the next
   * present, holding it; a whole-scene compile wanted for the shading is taken over (the rest of the scene is built in
   * the background, `wantBackground`). Nothing while the first present's compile is wanted (it builds everything).
   */
  wantQuality(world: readonly (readonly THREE.Object3D[])[]): void {
    this.epoch += 1;
    if (this.wanted === 'start') return;
    if (this.wanted === 'scene') this.wanted = null;
    for (const g of world) if (g.length > 0) this.world.push(g);
  }

  /**
   * Compile these groups while frames present (their draws are kept hidden by the caller meanwhile, or left out by the
   * frames); `done` is called as each has been built (or failed). `need`: what for, those of a more urgent one first.
   * `alone`: each compiled as it is handed, never with others.
   */
  wantBackground(groups: readonly (readonly THREE.Object3D[])[], done?: (ok: boolean) => void, need: BackgroundNeed = 'ahead', alone = false): void {
    const rank = NEEDS.indexOf(need);
    for (const g of groups) {
      if (g.length === 0) continue;
      this.queue(this.background, g, done);
      this.needOf.set(g, rank);
      if (alone) this.alone.add(g);
      // What the picture lacks waits for no shadow's turn either.
      if (need === 'missing') this.seqOf.set(g, 0);
      let at = this.background.length - 1;
      while (at > 0 && this.rankOf(this.background[at - 1]!) > rank) at -= 1;
      this.background.splice(at, 0, this.background.pop()!);
    }
  }

  private rankOf(g: readonly THREE.Object3D[]): number {
    return this.needOf.get(g) ?? 0;
  }

  private queue<T>(to: T[], g: readonly THREE.Object3D[], done: ((ok: boolean) => void) | undefined, entry: T = g as T): void {
    to.push(entry);
    this.seqOf.set(g, (this.seq += 1));
    this.still.handed(g);
    if (done !== undefined) this.doneOf.set(g, done);
  }

  /**
   * Build these groups' shadow programs, each by a real shadow pass over it alone; `presents`: its frame presents
   * (otherwise it is held: the picture waits for the group); `done` as for `wantBackground`.
   */
  wantShadows(groups: readonly (readonly THREE.Object3D[])[], presents = false, done?: (ok: boolean) => void): void {
    for (const g of groups) if (g.length > 0) this.queue(this.shadows, g, done, { group: g, presents });
  }

  /**
   * The next background groups as one compile ({@link together}). Where the picture is seen those of one need alone: what
   * is less urgent would hold up what it is built with, and what is asked for next. None of a later turn than a waiting
   * shadow group's is taken.
   */
  private takeBackground(): readonly THREE.Object3D[] {
    const first = this.background.shift()!;
    if (this.alone.has(first)) return first;
    const unseen = this.unseen();
    return this.together(first, 'background', unseen ? START_RUN_DRAWS : BACKGROUND_RUN_DRAWS, this.shadows.length > 0 ? (this.seqOf.get(this.shadows[0]!.group) ?? 0) : Infinity, unseen ? NEEDS.length : this.rankOf(first));
  }

  /** The next groups the present waits for: before the first picture as many as wait, as one compile. */
  private takeGroup(): readonly THREE.Object3D[] {
    const first = this.groups.shift()!;
    return this.presenting || this.alone.has(first) ? first : this.together(first, 'groups', START_RUN_DRAWS);
  }

  /**
   * `first` and the groups that wait behind it, to `most` draws, as one compile: a run costs a frame and a walk of the
   * scene of its own, and most of a burst's groups need no more than a look at programs already there. `before`: none
   * of a later turn; `need`: none less urgent.
   */
  private together(first: readonly THREE.Object3D[], from: 'groups' | 'background', most: number, before = Infinity, need = NEEDS.length): readonly THREE.Object3D[] {
    const waiting = this[from];
    const taken = [first];
    let draws = first.length;
    while (waiting.length > 0 && !this.alone.has(waiting[0]!) && draws + waiting[0]!.length <= most && (this.seqOf.get(waiting[0]!) ?? 0) < before && this.rankOf(waiting[0]!) <= need) {
      const next = waiting.shift()!;
      draws += next.length;
      taken.push(next);
    }
    if (taken.length === 1) return first;
    const run = taken.flatMap((g) => this.still.of(g));
    this.doneOf.set(run, (ok) => {
      if (ok) for (const g of taken) this.doneOf.get(g)?.(true);
      // One that cannot be built takes the run with it: each again, alone.
      else this[from].unshift(...taken.map((g) => (this.alone.add(g), g)));
    });
    return run;
  }

  /** Groups of which nothing is in the scene any more are let go: whoever waits for one hears that it was not built. */
  private dropGone(): void {
    const gone: (readonly THREE.Object3D[])[] = [];
    const there = (g: readonly THREE.Object3D[]): boolean => this.still.of(g).length > 0 || (gone.push(g), false);
    this.groups = this.groups.filter(there);
    this.background = this.background.filter(there);
    this.shadows = this.shadows.filter((s) => there(s.group));
    for (const g of gone) this.doneOf.get(g)?.(false);
  }

  private clearChain(): void {
    if (this.chainTimer === null) return;
    clearTimeout(this.chainTimer);
    this.chainTimer = null;
  }

  private hasHeldWork(canShadows: boolean): boolean {
    return this.wanted !== null || this.groups.length > 0 || this.world.length > 0 || (canShadows && this.shadows.length > 0 && !this.shadows[0]!.presents);
  }

  /** Something waits that the next run may begin with though no frame came: what the present waits for, and all of it for what comes in unseen. */
  private hasNext(canShadows: boolean): boolean {
    return this.hasHeldWork(canShadows) || (this.unseen() && (this.background.length > 0 || (canShadows && this.shadows.length > 0)));
  }

  /** Whether the present waits for `run` now. */
  private awaited(run: Run): boolean {
    return run.holds && (!run.unseen || this.unseen());
  }

  /** The device still makes something the present waits for. */
  private awaitsDevice(): boolean {
    for (const m of this.making) if (this.awaited(m.run)) return true;
    return false;
  }

  /** A new renderer (a lost device): what ran is let go and its first present waits as the first one did. */
  restart(): void {
    this.epoch += 1;
    this.clearChain();
    this.settled = null;
    this.startCompiled = false;
    this.lateSince = null;
    this.run?.job.release();
    this.run = null;
    this.wanted = 'start';
    this.presenting = false;
    this.world = [];
    this.qualitySince = null;
    this.background = [];
    this.shadows = [];
    this.making.clear();
    this.late.clear();
  }

  /** Monotonic generation counter bumped whenever precompile state resets or gives up. */
  generation(): number {
    return this.epoch;
  }

  /** The first present waits for the start's content (`startHeld`, asked as `holds` asks it) and may still wait at `now`. */
  startWaits(startHeld: () => boolean, now = performance.now()): boolean {
    return this.wanted === 'start' && (this.startHeldSince === null || now - this.startHeldSince < PRECOMPILE_WAIT_MS) && startHeld();
  }

  /** Nothing wanted, no group waiting and nothing running or being made. */
  idle(): boolean {
    return this.wanted === null && this.run === null && this.groups.length === 0 && this.world.length === 0 && this.background.length === 0 && this.shadows.length === 0 && this.making.size === 0;
  }

  /** A precompile that holds the present runs now (frames that are not captures are skipped). */
  active(): boolean {
    return this.run !== null && this.run.reason !== 'background' && (!this.run.unseen || this.unseen());
  }

  /** The running compile, whose `aside` a capture draws through (null: none). */
  job(): Precompile | null {
    return this.run?.job ?? null;
  }

  /**
   * A precompile that holds the present runs and is still waited for at `now` (one past its wait or stalled is given up
   * here; a quality change's hold is given up PRECOMPILE_STALL_MS after it began, its world groups left to the
   * background). A background compile holds nothing: false while it runs.
   */
  running(now: number): boolean {
    for (const m of this.making) {
      const stalled = m.run.holds && now - m.run.job.lastProgressAt() >= PRECOMPILE_STALL_MS;
      if (!stalled && now - m.since < PRECOMPILE_WAIT_MS) continue;
      if (m.run.holds) this.counts.gaveUp += 1;
      this.made(m);
    }
    for (const m of this.late) if (now - m.since >= PRECOMPILE_WAIT_MS) this.came(m, false);
    const r = this.run;
    if (r === null) return false;
    const deadline = r.reason === 'quality' ? this.qualitySince! + PRECOMPILE_STALL_MS : r.startedAt + PRECOMPILE_WAIT_MS;
    if (now < deadline && now - r.job.lastProgressAt() < PRECOMPILE_STALL_MS) return r.reason !== 'background' && (!r.unseen || this.unseen());
    r.job.release();
    this.run = null;
    this.epoch += 1;
    this.counts.gaveUp += 1;
    if (r.reason === 'quality') this.endHold(now, true);
    this.letGo(r);
    return false;
  }

  /** `run` is given up on. Its compile goes on by itself: a driver may need longer for one program than the frames and the groups after it wait. */
  private letGo(run: Run): void {
    const told = run.group === undefined ? undefined : this.doneOf.get(run.group);
    if (told === undefined) return;
    const m: OnItsWay = { since: run.startedAt, told };
    this.late.add(m);
    run.job.done.then(
      () => this.came(m, true),
      () => this.came(m, false),
    );
  }

  /** A group given up on is there after all (`ok`), or is not and is waited for no longer. */
  private came(m: OnItsWay, ok: boolean): void {
    if (!this.late.delete(m)) return;
    m.told?.(ok);
    if (!this.disposed()) this.drawAgain();
  }

  /** A run's own work is over: its group is reported built, or once the pipelines it left to the device are there. */
  private report(run: Run, ok: boolean): void {
    const told = run.group === undefined ? undefined : this.doneOf.get(run.group);
    const { pipelines } = run.job;
    if (!ok || pipelines === undefined) return void told?.(ok);
    const m: InTheMaking = { since: performance.now(), told, run };
    this.making.add(m);
    const made = (): void => this.made(m);
    pipelines.then(made, made);
  }

  /** The device made (or refused) what `m` waited for, or is waited for no longer. */
  private made(m: InTheMaking): void {
    if (!this.making.delete(m)) return;
    m.told?.(true);
    if (this.disposed()) return;
    if (m.run.holds && this.settled !== null) this.settled = { startedAt: this.settled.startedAt, ms: performance.now() - this.settled.startedAt };
    this.drawAgain();
  }

  /** A quality change's hold ended (`gaveUp`: its world groups left are built in the background instead). */
  private endHold(now: number, gaveUp: boolean): void {
    if (this.qualitySince === null) return;
    const ms = now - this.qualitySince;
    this.counts.qualityHolds += 1;
    this.counts.qualityHoldMs = Math.round(ms);
    if (ms > QUALITY_HOLD_MS) this.counts.qualityHoldsOver += 1;
    this.qualitySince = null;
    if (gaveUp) this.background.unshift(...this.world);
    this.world = [];
  }

  /**
   * Whether this frame waits for a precompile, starting one when it is wanted.
   * `startHeld`: the first present still waits for the start scenes' content (at most PRECOMPILE_WAIT_MS);
   * `compile`: the scene as the frame would draw it, or a group's objects alone, compiled (null: no camera yet,
   * nothing to compile); `shadows`: a shadow group's programs built (null: none built; the groups wait).
   */
  holds(startHeld: () => boolean, compile: PrecompileStart | null, shadows: ShadowWarmStart | null = null, chain: (() => boolean) | null = null): boolean {
    this.clearChain();
    const now = performance.now();
    if (this.running(now)) return true;
    // A background group still building: the frame presents, and the next group waits for it. The first picture waits
    // with a group that came meanwhile, to have it.
    if (this.run !== null) return !this.presenting && this.hasHeldWork(shadows !== null);
    // Content can come after the start's compile began (a decal clipped on a worker): the first present waits for it
    // all the same, within the start's wait.
    if (this.startCompiled) {
      if (startHeld() && now - (this.startHeldSince ??= now) < PRECOMPILE_WAIT_MS) return true;
      this.startCompiled = false;
    }
    // The picture's own programs come first: what it does not wait for is begun once it is out.
    if (this.awaitsDevice() && !this.hasHeldWork(shadows !== null)) return true;
    this.dropGone();
    const shadowsNow = this.shadows.length > 0 && shadows !== null;
    if ((this.wanted === null && this.groups.length === 0 && this.world.length === 0 && this.background.length === 0 && !shadowsNow) || compile === null) return false;
    if (this.wanted === 'start' && startHeld()) {
      this.startHeldSince ??= now;
      if (now - this.startHeldSince < PRECOMPILE_WAIT_MS) return true;
    }
    let reason: PrecompileReason;
    let group: readonly THREE.Object3D[] | undefined;
    let presents = false;
    if (this.wanted !== null) {
      reason = this.wanted;
      this.wanted = null;
    } else if (this.world.length > 0) {
      this.qualitySince ??= now;
      reason = 'quality';
      group = this.world.shift()!;
      this.counts.groups += 1;
    } else if (this.groups.length === 0 && shadowsNow && (!this.shadows[0]!.presents || this.background.length === 0 || (this.seqOf.get(this.shadows[0]!.group) ?? 0) <= (this.seqOf.get(this.background[0]!) ?? 0))) {
      reason = 'shadows';
      const next = this.shadows.shift()!;
      group = next.group;
      presents = next.presents;
      this.counts.shadowGroups += 1;
    } else if (this.groups.length === 0) {
      if (this.background.length === 0) return false;
      reason = 'background';
      group = this.takeBackground();
      this.counts.background += 1;
    } else {
      // The groups wanted together share one wait: past it, what is left builds at its first draw.
      if (this.groupsSince !== null && now - this.groupsSince >= PRECOMPILE_WAIT_MS) {
        const left = this.groups;
        this.groups = [];
        this.groupsSince = null;
        this.epoch += 1;
        this.counts.gaveUp += 1;
        for (const g of left) this.doneOf.get(g)?.(false);
        return false;
      }
      this.groupsSince ??= now;
      reason = 'group';
      group = this.takeGroup();
      this.counts.groups += 1;
    }
    let job: Precompile;
    try {
      const objects = group === undefined ? undefined : this.still.of(group);
      job = objects !== undefined ? (reason === 'shadows' ? shadows!(objects) : compile(objects, reason)) : compile(undefined, reason);
      if (reason === 'shadows') this.counts.shadowMs += performance.now() - now;
    } catch {
      this.epoch += 1;
      this.counts.failed += 1;
      if (group !== undefined) this.doneOf.get(group)?.(false);
      this.drawAgain();
      return this.awaitsDevice();
    }
    const holds = reason !== 'background' && !presents;
    const run: Run = { startedAt: now, reason, job, group, holds, unseen: this.unseen() };
    this.run = run;
    const settle = (failed: boolean): void => {
      if (this.run !== run) return;
      this.run = null;
      this.report(run, !failed);
      if (this.disposed()) return;
      const endedAt = performance.now();
      const ms = endedAt - run.startedAt;
      this.counts.runs += 1;
      if (failed) {
        this.epoch += 1;
        this.counts.failed += 1;
      }
      this.counts.lastMs = Math.round(ms);
      const firstStart = this.settled?.startedAt ?? run.startedAt;
      this.settled = { startedAt: firstStart, ms: endedAt - firstStart };
      if (run.reason === 'start') this.startCompiled = true;
      if (this.groups.length === 0) this.groupsSince = null;
      // The last world group built: the hold ends and frames present (the rest builds in the background).
      if (run.reason === 'quality' && this.world.length === 0) this.endHold(endedAt, false);
      if (!this.awaited(run)) this.drawAgain();
      if (chain !== null && chain() && this.hasNext(shadows !== null)) {
        this.clearChain();
        this.chainTimer = setTimeout(() => {
          this.chainTimer = null;
          if (this.disposed() || this.run !== null || !chain()) return;
          this.holds(startHeld, compile, shadows, chain);
        }, 0);
      }
    };
    job.done.then(
      () => settle(false),
      () => settle(true),
    );
    return holds;
  }

  /** The precompile that settled since the last drawn frame (once; null: none). */
  takeSettled(): { readonly startedAt: number; readonly ms: number } | null {
    const s = this.settled;
    this.settled = null;
    return s;
  }

  /** The counts for diagnostics (null before any precompile ran). */
  diagnostics(): (PrecompileStats & { running: boolean }) | null {
    const c = this.counts;
    if (this.run === null && c.runs + c.failed + c.gaveUp === 0) return null;
    return { ...c, shadowMs: Math.round(c.shadowMs), running: this.run !== null };
  }
}
