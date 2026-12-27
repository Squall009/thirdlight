/**
 * The views a game draws through, each owned by a camera brain.
 *
 * The engine owns the view: there is no scene camera. Each view's brain picks
 * the live virtual camera (camera-brain.ts) and resolves the pose and lens the
 * renderer draws with; while no camera is live the view holds the engine's
 * default pose (`DEFAULT_VIEW_POSE`) with the project's lens (its camera
 * settings), and the brain warns. Everything that reads or sets a view takes
 * its key.
 *
 * There is one view (`DEFAULT_VIEW_ID`), or, in a game whose players each see
 * their own picture (`content.players.screen`), one for each player at this
 * machine: the first of them has the main one, the others one under a key of
 * their number. The shots are the scene's: every loaded virtual camera is
 * there in every view, and follows that view's player's character where it
 * follows a player's (player-views.ts); one on a player's character is live in
 * that player's view alone. A screen that is one picture while its players are
 * together has the camera of that one beside them (joined-views.ts), which
 * their views show until they part.
 *
 * The resolved views are simulation state (stepped at the end of every fixed
 * step), so replays, a second run and the simulation worker see the same views
 * and the same screen rays.
 */
import { DEFAULT_VIEW_ID, DEFAULT_VIEW_POSE, GROUND_FORWARD_MIN, SEE_THROUGH_DEFAULTS, type ResolvedPlayerScreen, type SeeThroughSettings } from '@thirdlight/project-model';

import type { ActionFrame } from './actions';
import { CameraBrain, type BaseLens, type CameraViewInfo, type CameraWorld, type DrawnLens, type ViewOwner } from './camera-brain';
import { HeldInView, type HeldHost } from './held-view';
import { JoinedViews, type JoinedView } from './joined-views';
import { SeeThroughScript } from './see-through-control';
import type { ViewImpulses } from './camera-impulses';
import { screenToRay as poseScreenToRay, worldToScreen as poseWorldToScreen, type CameraPose } from './camera-rig';
import type { BehaviorCamera, CameraInfo } from './types';

export interface ViewHost extends CameraWorld, HeldHost {
  /** A camera warning for the play log. */
  warn(message: string): void;
}

/** What the views read of the players, in a game with player settings. */
export interface ViewPlayers {
  /** Each player at this machine looks through a view of their own (false: one picture for all of them, the first player's). */
  readonly own: boolean;
  /** The screen, where those views are one picture while the players are together (null: they never are). */
  readonly joins: ResolvedPlayerScreen | null;
  /** The numbers of the players at this machine, who has been there longest first (the same list until somebody comes or goes). */
  here(): readonly number[];
  /** The step's frame with the input that turns a player's view (null: nobody's). */
  frameOf(slot: number | null): ActionFrame;
  /** The step's frame with the input that turns a picture of everybody at this machine. */
  together(): ActionFrame;
  /** Whose the object is whose script runs now: a player's, null for a character nobody plays, undefined for nobody's. */
  calling(): number | null | undefined;
  /** Whose an object is, the same way. */
  ownerOf(id: string): number | null | undefined;
  /** Whether a player has something they drive. */
  drives(slot: number): boolean;
  /** What stands in a player's view for the object a camera follows. */
  standsFor(id: string, slot: number | null): string;
}

/** One view of the game. */
export interface GameView {
  /** Its key. */
  readonly id: string;
  /** The player who looks through it (null: nobody plays at this machine, or the game has no player settings). */
  readonly slot: number | null;
}

/** Where a view looks (world metres). */
export interface ViewLook {
  /** Its key ({@link GameView.id}). */
  readonly view: string;
  readonly at: readonly number[];
}

interface SeatedView {
  id: string;
  slot: number | null;
  readonly brain: CameraBrain;
  /** See-through as scripts set it for this view. */
  readonly seeThrough: SeeThroughScript;
  /** What is held in it (an object has one place, so one view holds it). */
  readonly held: HeldInView;
  /** Its yaw since it was last resolved (null: not asked for yet): every script that steers by the view asks for it, some many times a step. */
  yaw: { readonly at: number | undefined } | null;
  /** Its player drove something in the last step. */
  driven: boolean;
  /** How far its picture is its player's own, where the players' pictures join ({@link JoinedView.own}). */
  own: number;
  /** Whose it is and which held objects are in its hands (null: a game without player settings). */
  readonly owner: (ViewOwner & { holds(id: string): boolean }) | null;
  /** This one, as a list. */
  alone: readonly SeatedView[];
}

const NO_VIEWS: readonly SeatedView[] = Object.freeze([]);
/** The part of a camera's settings that says which way it looks. */
const wayOf = (params: unknown): unknown => {
  const { yaw, pitch } = (typeof params === 'object' && params !== null ? params : {}) as { yaw?: unknown; pitch?: unknown };
  return { yaw, pitch };
};

export class RuntimeViews {
  /** The main view first. */
  private seated: readonly SeatedView[];
  /** The one picture of everybody and the way from it to each one's own (null: the screen never joins). */
  private readonly joined: JoinedViews | null;
  /** Who sat at this machine when they were given out. */
  private here: readonly number[] | null = null;
  private listed: readonly GameView[] | null = null;
  private readonly basePosition = [...DEFAULT_VIEW_POSE.position];
  private readonly baseRotation = [...DEFAULT_VIEW_POSE.rotation];
  /** See-through as scripts set it for every view: so it is in one that comes later. */
  private readonly everybodys: SeeThroughScript;
  /** `ctx.camera`: a script on a player's character moves that player's view, any other every view. */
  readonly control: BehaviorCamera;
  private readonly controls = new Map<number, BehaviorCamera>();

  constructor(
    private readonly hz: number,
    private readonly lens: BaseLens,
    private readonly host: ViewHost,
    private readonly seeThrough: Readonly<SeeThroughSettings> = SEE_THROUGH_DEFAULTS,
    /** The players (null: a game without player settings). */
    private readonly players: ViewPlayers | null = null,
  ) {
    this.everybodys = new SeeThroughScript(seeThrough);
    this.seated = [this.newView()];
    this.joined = players?.joins ? new JoinedViews(players.joins, hz, lens, seeThrough.enabled, host) : null;
    this.control = this.buildControl(() => players?.calling());
    this.seat();
  }

  private newView(): SeatedView {
    const { players } = this;
    const view: SeatedView = {
      id: DEFAULT_VIEW_ID,
      slot: null,
      brain: new CameraBrain(this.hz, this.lens, (message) => this.host.warn(message), this.seeThrough.enabled),
      seeThrough: new SeeThroughScript(this.seeThrough),
      held: new HeldInView(),
      yaw: null,
      driven: false,
      own: 1,
      owner:
        players === null
          ? null
          : {
              follows: (target) => players.standsFor(target, view.slot),
              shows: (cameraId) => this.concerns(cameraId, view, true),
              holds: (id) => this.concerns(id, view, view.id === DEFAULT_VIEW_ID),
            },
      alone: NO_VIEWS,
    };
    view.alone = [view];
    return view;
  }

  /** Whether something on an object is a view's: that of its player's character, and `nobodys` where it is nobody's. */
  private concerns(id: string, view: SeatedView, nobodys: boolean): boolean {
    const owner = this.players!.ownerOf(id);
    return owner === undefined ? nobodys : owner !== null && owner === view.slot;
  }

  /** These players left: their views are nobody's now. */
  forget(slots: ReadonlySet<number>): void {
    for (const v of this.seated) if (v.slot !== null && slots.has(v.slot)) v.slot = null;
    this.here = this.here?.filter((slot) => !slots.has(slot)) ?? null;
  }

  /**
   * Who plays at this machine changed (or not): the first of them has the main view, the others one of their own where
   * the game gives each a picture. A player who stays keeps their view; a new one starts as the main view stands.
   */
  seat(): void {
    const { players } = this;
    const here = players?.here() ?? null;
    if (players === null || here === null || here === this.here) return;
    const stayed = this.here ?? [];
    this.here = here;
    const before = this.seated;
    const main = before[0]!;
    const slots: readonly (number | null)[] = here.length === 0 ? [null] : players.own ? here : here.slice(0, 1);
    this.seated = slots.map((slot, i) => {
      // The main view goes on for whoever is first now, unless its player still plays and has it anyway.
      let view = before.find((v) => v.slot === slot) ?? (i === 0 && (main.slot === null || !slots.includes(main.slot)) ? main : undefined);
      if (view === undefined) {
        view = this.newView();
        view.brain.startAs(main.brain);
        view.held.startAs(main.held);
        view.seeThrough.startAs(this.everybodys);
      }
      // The view of one who left may be somebody new's: they do not come from where that one was.
      if (slot !== null && !stayed.includes(slot)) view.driven = false;
      view.slot = slot;
      view.id = i === 0 ? DEFAULT_VIEW_ID : `player-${slot}`;
      view.yaw = null;
      return view;
    });
    this.listed = null;
  }

  /** The views, the main one first (the same list until somebody comes or goes). */
  get list(): readonly GameView[] {
    this.listed ??= Object.freeze(this.seated.map((v) => Object.freeze({ id: v.id, slot: v.slot })));
    return this.listed;
  }

  private at(view: string): SeatedView | undefined {
    for (const v of this.seated) if (v.id === view) return v;
    return undefined;
  }

  /** The view a player looks through (undefined: they do not play here). */
  private of(slot: number | null): SeatedView | undefined {
    if (this.players === null) return this.seated[0];
    const own = slot === null ? undefined : this.seated.find((v) => v.slot === slot);
    return own ?? (slot !== null && !this.players.own && this.here?.includes(slot) === true ? this.seated[0] : undefined);
  }

  /** The main view's brain. */
  get main(): CameraBrain {
    return this.seated[0]!.brain;
  }

  /** Do something to every view's camera (what game modes and timelines show, they show everybody). */
  every(act: (brain: CameraBrain) => unknown): void {
    for (const v of this.seated) act(v.brain);
    if (this.joined !== null) act(this.joined.brain);
  }

  /** Entities came in (the start set, a scene load, spawns): their shots, paths and regions, and what of them is held in a view. */
  add(entities: readonly { id: string; components: unknown }[]): void {
    this.every((b) => b.add(entities));
    for (const v of this.seated) v.held.add(entities);
  }

  /** Entities left. */
  remove(ids: ReadonlySet<string>): void {
    this.every((b) => b.remove(ids));
    for (const v of this.seated) {
      v.held.remove(ids);
      v.yaw = null;
    }
  }

  /** A new run: every view back to the start. */
  reset(): void {
    this.everybodys.reset();
    for (const v of this.seated) {
      v.brain.reset();
      v.seeThrough.reset();
      v.held.reset();
      v.yaw = null;
    }
    this.joined?.reset();
  }

  /** One step of every view on the step's committed transforms, and of what is held in them. */
  step(action: ActionFrame | null): void {
    const base = { position: this.basePosition, rotation: this.baseRotation };
    const { players } = this;
    for (const v of this.seated) {
      // Who comes into the game starts at their own character, without a flight from where the view was.
      const driven = v.slot !== null && players?.drives(v.slot) === true;
      if (driven && !v.driven) v.brain.cuts();
      v.driven = driven;
      v.brain.step(base, action === null || players === null ? action : players.frameOf(v.slot), this.host, v.owner);
      v.yaw = null;
    }
    // (A screen that joins has players, so every view is somebody's.)
    this.joined?.step(base, this.seated as readonly (SeatedView & JoinedView)[], action === null ? null : players!.together());
    for (const { brain, held, owner } of this.seated) {
      if (!held.active) continue;
      const v = brain.view();
      held.step({ position: v.position, rotation: v.rotation, at: v.at ?? null }, this.host, owner);
    }
  }

  /** Whether an object is held in a camera's view, which says where it is. */
  isHeld(id: string): boolean {
    return this.seated[0]!.held.has(id);
  }

  /** The step's sockets are in their places: so is what rides on what is held in a view. */
  carry(): void {
    for (const v of this.seated) v.held.carry(this.host);
  }

  /** `off` with what is held but not in a view's picture (the same set while neither changes). */
  hiddenWith(off: ReadonlySet<string>, view: string = DEFAULT_VIEW_ID): ReadonlySet<string> {
    return (this.at(view) ?? this.seated[0]!).held.hiddenWith(off);
  }

  /** A view's resolved pose interpolated by `alpha` (its lens returned; the base pose before its first step), or null for an unknown view. */
  readInterpolated(alpha: number, position: number[], rotation: number[], view: string = DEFAULT_VIEW_ID): DrawnLens | null {
    const b = this.at(view)?.brain;
    if (b === undefined) return null;
    if (b.hasView()) {
      const lens = b.readInterpolated(alpha, position, rotation);
      return this.joined === null ? lens : Object.assign(lens, this.joined.readInterpolated(alpha));
    }
    for (let k = 0; k < 3; k += 1) position[k] = this.basePosition[k]!;
    for (let k = 0; k < 4; k += 1) rotation[k] = this.baseRotation[k]!;
    return { fovY: this.lens.fovY, near: this.lens.near, far: this.lens.far, letterbox: 0 };
  }

  /** A view's committed state (the live camera, a blend, the pose and lens), or null before its first step. */
  view(view: string = DEFAULT_VIEW_ID): CameraViewInfo | null {
    const v = this.at(view);
    if (v === undefined || !v.brain.hasView()) return null;
    const seeThrough = v.seeThrough.current();
    const held = v.held.list();
    const beside = v === this.seated[0] && this.joined?.together === true ? this.seated.slice(1).flatMap(({ brain }) => brain.follows ?? []) : [];
    if (seeThrough === null && held === null && beside.length === 0) return v.brain.view();
    return { ...v.brain.view(), ...(seeThrough !== null ? { seeThrough } : {}), ...(held !== null ? { held } : {}), ...(beside.length > 0 ? { beside } : {}) };
  }

  /** Where each view looks from, and the object its camera follows (null: none). */
  eyes(each: (position: readonly number[], target: string | null) => void): void {
    for (const { brain } of this.seated) {
      if (brain.hasView()) each(brain.pose.position, brain.follows);
      else each(this.basePosition, null);
    }
  }

  /** Where each view looks: at what its camera follows (`at`: where an object is), else from where it stands (none without a live camera). */
  looks(at: (id: string) => readonly number[] | undefined): ViewLook[] {
    return this.seated.flatMap(({ id, brain }) => (brain.hasView() && brain.live() !== null ? [{ view: id, at: (brain.follows !== null ? at(brain.follows) : undefined) ?? brain.pose.position }] : []));
  }

  /** The viewport a view is drawn in (its projection's aspect). */
  setViewport(width: number, height: number, view: string = DEFAULT_VIEW_ID): boolean {
    if (view === DEFAULT_VIEW_ID) this.joined?.brain.setViewport(width, height);
    return this.at(view)?.brain.setViewport(width, height) ?? false;
  }

  /** The project's lens and the main view's key (`getCamera`). */
  info(): CameraInfo {
    return { id: DEFAULT_VIEW_ID, fovY: this.lens.fovY, near: this.lens.near, far: this.lens.far };
  }

  /** The base pose (before a view's first step): the default pose with the project's lens. */
  private basePose(): CameraPose {
    const p = this.basePosition;
    const r = this.baseRotation;
    return { position: [p[0]!, p[1]!, p[2]!], rotation: [r[0]!, r[1]!, r[2]!, r[3]!], fovY: this.lens.fovY, near: this.lens.near, far: this.lens.far, letterbox: 0, across: 0 };
  }

  /** The ray from the view of the player whose script runs now (else the main one) through a point of its picture (0–1, 0,0 top left). */
  screenRay(x: number, y: number): { origin: readonly [number, number, number]; direction: readonly [number, number, number] } {
    return this.rayFrom(this.of(this.players?.calling() ?? null)?.brain ?? this.main, x, y);
  }

  private rayFrom(b: CameraBrain, x: number, y: number): { origin: readonly [number, number, number]; direction: readonly [number, number, number] } {
    if (b.hasView()) return b.screenToRay(x, y);
    return poseScreenToRay(this.basePose(), b.viewportSize().aspect, Number.isFinite(x) ? x : 0.5, Number.isFinite(y) ? y : 0.5);
  }

  /** Where a world point shows in a view. */
  private pointIn(b: CameraBrain, position: readonly number[]): { x: number; y: number; depth: number; onScreen: boolean } {
    if (b.hasView()) return b.worldToScreen(position);
    const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    return poseWorldToScreen(this.basePose(), b.viewportSize().aspect, n(position[0]), n(position[1]), n(position[2]));
  }

  /**
   * The yaw for the move input of a player's 3D character (absent: of the
   * first at this machine) — radians about +Y (0 looking along −Z) — from the
   * view they look through as it was committed, or undefined (world axes)
   * before its first step, while no camera is live, and for who does not play
   * here.
   */
  yaw(slot?: number): number | undefined {
    const view = slot === undefined ? this.seated[0] : this.of(slot);
    return view === undefined ? undefined : this.yawOf(view);
  }

  private yawOf(view: SeatedView): number | undefined {
    view.yaw ??= { at: this.yawNow(view.brain) };
    return view.yaw.at;
  }

  private yawNow(b: CameraBrain): number | undefined {
    if (!b.hasView() || b.live() === null) return undefined;
    // A first person view's own heading: a recoil or a tremor on it does not steer the walk.
    const own = b.heading;
    if (own !== null) return (own * Math.PI) / 180;
    const q = b.pose.rotation;
    // The view's forward (−Z turned by the rotation), flattened onto the ground.
    const [x, y, z, w] = [q[0]!, q[1]!, q[2]!, q[3]!];
    let fx = -2 * (x * z + w * y);
    let fz = -(1 - 2 * (x * x + y * y));
    if (!(Math.hypot(fx, fz) > GROUND_FORWARD_MIN)) {
      // Looking straight down (or up): the screen's up is the way forward on the ground.
      fx = 2 * (x * y - w * z);
      fz = 2 * (y * z + w * x);
      if (!(Math.hypot(fx, fz) > 1e-9)) return undefined;
    }
    return Math.atan2(-fx, -fz);
  }

  /**
   * The way an object faces when it looks where the view does — radians about
   * +Y, 0 facing +Z — while a view's live camera follows that object (else
   * undefined: no view on screen is about it).
   */
  facing(id: string): number | undefined {
    for (const v of this.seated) {
      if (!v.brain.hasView() || v.brain.follows !== id) continue;
      const yaw = this.yawOf(v);
      // A camera looks along its −Z, an object faces its +Z.
      if (yaw !== undefined) return yaw + Math.PI;
    }
    return undefined;
  }

  /** `ctx.camera` for one player's view, whoever's script calls. */
  controlOf(slot: number): BehaviorCamera {
    let made = this.controls.get(slot);
    if (made === undefined) this.controls.set(slot, (made = this.buildControl(() => slot)));
    return made;
  }

  /**
   * `ctx.camera` over the views of whoever it is for: one player's (null: nobody's, nothing happens), or every view
   * (undefined). It reads that player's view, else the main one. Arguments are checked here; the brain applies them in
   * order.
   */
  private buildControl(whose: () => number | null | undefined): BehaviorCamera {
    const reached = (slot: number | null | undefined): readonly SeatedView[] => (slot === undefined ? this.seated : (this.of(slot)?.alone ?? NO_VIEWS));
    const read = (): CameraBrain => reached(whose())[0]?.brain ?? this.main;
    /** Change a camera in the views it is for; what its own player's script changed there is no other view's (`turns`: how one picture of everybody is turned is anybody's). */
    const change = (cameraId: unknown, act: (brain: CameraBrain, id: string) => boolean, target = false, turns?: (brain: CameraBrain, id: string) => boolean): boolean => {
      const slot = whose();
      const id = String(cameraId);
      let done = false;
      if (this.joined !== null) {
        if (slot === undefined) act(this.joined.brain, id);
        else if (this.joined.together) turns?.(this.joined.brain, id);
      }
      for (const v of reached(slot)) {
        if (!act(v.brain, id)) continue;
        done = true;
        if (slot !== undefined && slot === v.slot) v.brain.changedByOwner(id, target);
      }
      return done;
    };
    const every = (act: (v: SeatedView) => boolean): boolean => {
      let done = false;
      for (const v of reached(whose())) done = act(v) || done;
      return done;
    };
    /** What shakes one of the players shakes the picture they share. */
    const shaken = (act: (impulses: ViewImpulses) => boolean): boolean => {
      if (this.joined !== null) act(this.joined.brain.impulses);
      return every((v) => act(v.brain.impulses));
    };
    const blendOf = (o: unknown): unknown => (typeof o === 'object' && o !== null ? o : undefined);
    return Object.freeze({
      activate: (cameraId: string, options?: unknown): boolean => change(cameraId, (b, id) => b.activate(id, blendOf(options))),
      deactivate: (cameraId: string, options?: unknown): boolean => change(cameraId, (b, id) => b.deactivate(id, blendOf(options))),
      setPriority: (cameraId: string, priority: number): boolean => change(cameraId, (b, id) => b.setPriority(id, Number(priority))),
      setTarget: (cameraId: string, entityId: string): boolean => change(cameraId, (b, id) => b.setTarget(id, typeof entityId === 'string' ? entityId : null), true),
      set: (cameraId: string, params: unknown): boolean => change(cameraId, (b, id) => b.set(id, params), false, (b, id) => b.set(id, wayOf(params))),
      turn: (cameraId: string, steps: number): boolean => change(cameraId, (b, id) => b.turn(id, Number(steps)), false, (b, id) => b.turn(id, Number(steps))),
      shake: (amplitude: number, seconds: number, frequency?: number, rotation?: number, seed?: number): void =>
        void shaken((i) => {
          i.shake(Number(amplitude), Number(seconds), frequency, rotation, seed);
          return true;
        }),
      kick: (up: number, side?: number, seconds?: number, roll?: number): boolean => shaken((i) => i.kick(Number(up), side, seconds, roll)),
      setSeeThrough: (patch: unknown): boolean => {
        if (whose() === undefined) this.everybodys.set(patch);
        return every((v) => v.seeThrough.set(patch));
      },
      live: (): string | null => read().live(),
      blending: (): boolean => read().blending(),
      get: (cameraId: string) => read().get(String(cameraId)),
      worldToScreen: (position: readonly number[]) => this.pointIn(read(), Array.isArray(position) ? position : [0, 0, 0]),
      screenToRay: (x: number, y: number) => this.rayFrom(read(), Number(x), Number(y)),
    }) as BehaviorCamera;
  }
}
