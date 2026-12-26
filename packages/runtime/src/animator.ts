/**
 * The animator state machine (one per entity with an `animator`).
 *
 * Pure and deterministic: the runtime steps it with the fixed simulation
 * step, so a replay gives the same poses and the same clip events. The
 * renderer only reads the resulting pose (which clips, at which time, with
 * which weight).
 *
 * - Parameters: float/int/bool values; triggers stay set until a transition
 *   that tests them fires (then they reset).
 * - Each step: Any-State transitions first, then the current state's, in
 *   list order; a transition fires when all its conditions hold and its exit
 *   time (normalized, if any) is reached. While crossfading, only a
 *   transition of the source state with `interruption: "source"` may cut in.
 * - Time is normalized per state (1 = one clip length; a blend tree uses the
 *   blend-weighted length), so blended clips stay in step.
 * - Homogeneous speed: when every clip of a blend tree carries the ground
 *   speed it was authored for, the tree reads its parameter as a ground speed
 *   and scales time so the blended clips cover the ground at the parameter's
 *   speed (each clip's speed × the rate it plays at, weighted) everywhere in the
 *   range, below the first and past the last threshold too (Unity's "adjust
 *   time scale: homogeneous speed"). Below 0 it goes as fast the other way (a
 *   step to the left has a threshold of its own). Where the blended speed is 0
 *   (a standing clip alone) the tree plays as authored.
 * - Time by a parameter: a state may take its normalized time from a float
 *   parameter instead (a move the game times), looping on past 1 when it
 *   loops. While it is being left it stays where it was: the parameter may
 *   speak of the next move by then.
 * - Start time: each layer's entry state starts at the machine's start
 *   (normalized), and `play` may name the time the new state starts at.
 * - Clip events fire when a playing clip (weight > 0) passes their time.
 * - A long step (an animator that is far from everybody who plays runs only
 *   now and then, for all the time since) goes in pieces, from one moment
 *   something can happen at to the next: a state has given way to another, or
 *   comes to the time it is left at. What follows begins when it would have.
 *
 * Override layers. Each layer is its own state machine over the
 * shared parameters (the base layer is the controller's own states). In a
 * step every layer picks its transition first and then they all fire, so a
 * trigger tested by two layers is seen by both before it resets. The pose
 * lists each layer's clips with its mask and weight (weight × its weight
 * parameter, clamped to 0–1); an `empty` state plays no clip, and a layer
 * at weight 0 fires no clip events. A controller without layers steps and
 * poses exactly as before.
 *
 * A sprite's controller has the same states and transitions, and its states
 * name animations of a sprite sheet. The sprite plays them itself and counts
 * its time in whole numbers ({@link AnimatorSpriteStage}): the machine tells it
 * what to play and how fast, and reads there how far it has come, so a
 * transition at the end of an animation leaves its last picture all of its
 * time. A picture is changed at once, never mixed with the next.
 *
 * A matching state's clips are chosen while it plays ({@link AnimatorMatchStage}):
 * the machine begins it, steps it and lists its clips in the pose. Its own time
 * counts seconds. It fades to and from other states like any state.
 */

import type { MatchUse } from '@thirdlight/project-model';

import type { LookPose } from './look-at';

export type AnimatorValue = number | boolean;

export interface AnimatorClipLike {
  readonly assetId: string;
  readonly clip: string;
  readonly duration: number;
}

/** A clip of a matching state, and what it is for (absent: going about on foot). */
export interface AnimatorMatchClipLike extends AnimatorClipLike {
  readonly use?: MatchUse;
}

/** A matching state's clips, and the bones they are read at (absent: found in the model). */
export interface AnimatorMatchLike {
  readonly kind: 'match';
  readonly clips: readonly AnimatorMatchClipLike[];
  readonly root?: string;
  readonly feet?: readonly [left: string, right: string];
  readonly blend?: number;
  readonly plantFeet?: boolean;
}

type MotionLike =
  | { readonly kind: 'clip'; readonly clip: AnimatorClipLike }
  | AnimatorMatchLike
  | { readonly kind: 'blend1d'; readonly parameter: string; readonly children: readonly { readonly threshold: number; readonly clip: AnimatorClipLike; readonly speed?: number }[] }
  | { readonly kind: 'empty' }
  | { readonly kind: 'sprite'; readonly animation: string };

/** The sprite a controller plays on. Without one (an object without a sprite, a preview) its states last a second, as an `empty` one does. */
export interface AnimatorSpriteStage {
  /** Play an animation from its start (`start`: as if it had gone through so many times already). */
  play(animation: string, loop: boolean, start: number): void;
  setRate(rate: number): void;
  /** How often the animation will have gone through with the step to come (1: once). */
  progress(): number;
  /** Steps that went by unseen. */
  pass(steps: number): void;
}

/** The body a controller's matching states move. Without one (a preview without the model's rig) such a state shows its first clip. */
export interface AnimatorMatchStage {
  /** A matching state begins; null: its clips cannot be matched on this body. */
  begin(motion: AnimatorMatchLike): AnimatorMatch | null;
}

/** A matching state at play. */
export interface AnimatorMatch {
  readonly motion: AnimatorMatchLike;
  /** `dt` seconds on, its clips at `rate` times their speed. */
  step(dt: number, rate: number): void;
  /** The clips that show, each with its time and weight (they sum to 1). */
  clips(): readonly AnimatorPoseClip[];
  /** For whoever plays it on: the clip that comes to show alone, how it goes on, and in how many seconds it does. */
  comes(): { readonly clip: AnimatorPoseClip; readonly in: number };
  /** What the heaviest clip played in the last step: after `from`, up to `to` (seconds). */
  played(): readonly { readonly assetId: string; readonly clip: string; readonly from: number; readonly to: number }[];
  /** The bone that carries the body: its own translation and rotation; `ahead`: so many seconds from now, by the clip that comes to show. */
  root(ahead?: number): { readonly node: string; readonly translation: readonly [number, number, number]; readonly rotation: readonly [number, number, number, number] };
  /** Which feet stand now. */
  standing(): readonly [boolean, boolean];
  /** It has come to rest: a foot that is out of place may step to where it belongs. */
  readonly rests: boolean;
  /** What the object stands on moved it by (x, z). */
  carry(x: number, z: number): void;
}

interface StateLike {
  readonly id: string;
  readonly name: string;
  readonly motion: MotionLike;
  readonly speed: number;
  readonly speedParameter?: string;
  /** The float parameter its time follows (0–1), in place of time going on. */
  readonly timeParameter?: string;
  readonly loop: boolean;
}

interface TransitionLike {
  readonly from: string;
  readonly to: string;
  readonly conditions: readonly { readonly parameter: string; readonly op: string; readonly value?: number }[];
  readonly duration: number;
  readonly exitTime?: number;
  readonly interruption?: 'none' | 'source';
}

interface GraphLike {
  readonly states: readonly StateLike[];
  readonly transitions: readonly TransitionLike[];
  readonly entry: string;
}

/** An override layer. */
export interface AnimatorLayerLike extends GraphLike {
  readonly name: string;
  readonly mask: readonly string[];
  readonly weight: number;
  readonly weightParameter?: string;
}

export interface AnimatorControllerLike extends GraphLike {
  readonly controllerId: string;
  readonly parameters: readonly { readonly name: string; readonly type: 'float' | 'int' | 'bool' | 'trigger'; readonly default?: AnimatorValue }[];
  readonly events: readonly { readonly assetId: string; readonly clip: string; readonly time: number; readonly name: string }[];
  /** Override layers over the base layer. */
  readonly layers?: readonly AnimatorLayerLike[];
  /** Morph targets whose weight follows a float parameter (clamped to 0–1). */
  readonly morphs?: readonly { readonly target: string; readonly parameter: string }[];
}

export interface AnimatorPoseClip {
  readonly assetId: string;
  readonly clip: string;
  /** Seconds into the clip. */
  readonly time: number;
  readonly weight: number;
  /** Set on the clips of a matching motion: two of them may be the same clip at two times, each with its own number. */
  readonly part?: number;
  /** In a pose that is played on (`AnimatorPose.since`): how many of its seconds go by in one (absent: it stands). */
  readonly rate?: number;
  /** s: its end, where it stops or begins again (`loops`). */
  readonly length?: number;
  readonly loops?: boolean;
  /** The weight it goes to from the one it has (`pose-ahead.ts`; absent: it stays). */
  readonly becomes?: number;
}

/** The clips of a layer. */
interface PoseClips {
  readonly clips: readonly AnimatorPoseClip[];
  /** s: how long they take to come to the weights they go to, where that is long (a slow crossfade). */
  readonly settles?: number;
}

/** A bone put where the clips do not have it: its own rotation (and translation) under its parent, in place of theirs. */
export interface AnimatorPlacedBone {
  readonly node: string;
  readonly rotation: readonly [number, number, number, number];
  readonly translation?: readonly [number, number, number];
  /** In a pose that is played on: where it is in so many seconds, on an even way there (and stays). */
  readonly then?: { readonly in: number; readonly rotation: readonly [number, number, number, number]; readonly translation: readonly [number, number, number] };
}

/** One override layer's part of the pose. */
export interface AnimatorPoseLayer extends PoseClips {
  readonly name: string;
  /** The bones it drives (empty = every bone). */
  readonly mask: readonly string[];
  /** Its weight now (0–1). */
  readonly weight: number;
  /** Its current state's name. */
  readonly state: string;
}

export interface AnimatorPose extends PoseClips {
  /** The current state's name (the target's once a crossfade is over). */
  readonly state: string;
  /** Set far from everybody who plays, where the next pose is some time away: the second of the simulation this one is of. Whoever reads it plays it on from there (`pose-ahead.ts`). */
  readonly since?: number;
  /** The look-at constraint's turn of the head chain, applied after the clips (only while it turns it). */
  readonly look?: LookPose;
  /** The bones a matching motion puts in their place after the clips: the one that carries the body, and the legs whose feet stand (only while there are some). */
  readonly placed?: readonly AnimatorPlacedBone[];
  /** The override layers (only when the controller has them). */
  readonly layers?: readonly AnimatorPoseLayer[];
  /**
   * Morph target weights (0–1) by target name — the controller's
   * parameter-bound targets and the ones scripts set (only when there are some).
   */
  readonly morphs?: Readonly<Record<string, number>>;
}

/**
 * The playback speed range of one animator (a multiplier on
 * every layer's clip time and crossfade). 0 holds the pose (a freeze frame);
 * 10× is far past any fast-forward a game shows. Negative speeds are not
 * offered: crossfades and exit times only run forwards.
 */
export const ANIMATOR_SPEED_LIMITS = Object.freeze({ min: 0, max: 10 });
/** How many morph targets scripts may set on one animator (a face rig's worth). */
export const MAX_SCRIPT_MORPHS = 64;
/** s: a step no longer than this goes in one. */
const ONE_STEP = 1 / 30;
/** s: the shortest piece of a longer one, and that where a state may be left as soon as it is there. */
const PIECE = 1 / 1000;
const AT_ONCE = 1 / 120;

export interface AnimatorEventFired {
  readonly name: string;
  readonly clip: string;
  /** Seconds before the end of the step it was passed at. */
  readonly ago: number;
}

interface Playing {
  state: StateLike;
  /** Normalized time (1 = one length of the state's motion; a sprite on a stage counts its own). */
  nt: number;
  /** What plays a matching state (absent: it has not begun; null: nothing can). */
  match?: AnimatorMatch | null;
}

/** A layer's place in its states, as a save keeps it. */
export interface AnimatorLayerSave {
  readonly state: string;
  /** Normalized time in the state (absent: 0). */
  readonly time?: number;
  /** The crossfade under way: into which state, at which time in it, how far it is (seconds) and the transition it follows (its place in the layer's list; absent: a script's or a timeline's). */
  readonly into?: { readonly state: string; readonly time: number; readonly elapsed: number; readonly duration: number; readonly transition?: number };
}

/** Where an animator stands, as a save keeps it: what is left out is as at the start. */
export interface AnimatorMachineSave {
  readonly parameters?: Readonly<Record<string, AnimatorValue>>;
  /** The layers in their order, the base layer first. */
  readonly layers: readonly AnimatorLayerSave[];
  readonly speed?: number;
  readonly morphs?: Readonly<Record<string, number>>;
}

/** Why a saved animator cannot be read (null: it can). Names its controller lacks are no reason: that may have changed since. */
export function animatorSaveProblem(v: unknown): string | null {
  const record = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
  const from0 = (x: unknown): boolean => typeof x === 'number' && Number.isFinite(x) && x >= 0;
  const numbers = (x: unknown): boolean => x === undefined || (record(x) && Object.values(x).every((n) => Number.isFinite(n)));
  if (!record(v)) return 'is not an object';
  const { parameters, layers, speed, morphs } = v;
  if (parameters !== undefined && !(record(parameters) && Object.values(parameters).every((p) => typeof p === 'boolean' || Number.isFinite(p)))) return 'maps parameters to numbers and booleans';
  if (!Array.isArray(layers)) return 'lists its layers';
  for (const l of layers as unknown[]) {
    if (!record(l) || typeof l['state'] !== 'string' || (l['time'] !== undefined && !from0(l['time']))) return 'has a state and a time from 0 in each layer';
    const into = l['into'];
    if (into === undefined) continue;
    if (!record(into) || typeof into['state'] !== 'string' || !from0(into['time']) || !from0(into['elapsed']) || !from0(into['duration']) || into['duration'] === 0) return 'has a crossfade with a state, its time, and how far of how long it is';
    if (into['transition'] !== undefined && !Number.isSafeInteger(into['transition'])) return 'names a transition by its place';
  }
  if (speed !== undefined && !from0(speed)) return 'has a speed from 0';
  return numbers(morphs) ? null : 'maps morph targets to weights';
}

/** The parameter store a layer reads (the machine's). */
interface Params {
  num(name: string): number;
  value(name: string): AnimatorValue | undefined;
  reset(name: string): void;
}

/** The ways out of a graph's states: those from each, and those from any, each in the order of the list. */
interface Ways {
  readonly any: readonly TransitionLike[];
  readonly from: ReadonlyMap<string, readonly TransitionLike[]>;
}

const NO_WAYS: readonly TransitionLike[] = Object.freeze([]);
/** A crowd shares its controller. */
const WAYS = new WeakMap<GraphLike, Ways>();

function waysOf(graph: GraphLike): Ways {
  let ways = WAYS.get(graph);
  if (ways === undefined) {
    const from = new Map<string, TransitionLike[]>();
    for (const t of graph.transitions) {
      const those = from.get(t.from);
      if (those === undefined) from.set(t.from, [t]);
      else those.push(t);
    }
    WAYS.set(graph, (ways = { any: from.get('*') ?? NO_WAYS, from }));
  }
  return ways;
}

/**
 * Where an animator stands, for the one of another machine that goes where it
 * goes (`AnimatorMachine.follow`). What the motion of its object gives it and
 * a trigger that waits are not in it: the first every machine works out by
 * itself, the second only matters where the transitions are picked.
 */
export interface AnimatorTold {
  /** The parameters that stand elsewhere than at the start. */
  readonly p?: Readonly<Record<string, AnimatorValue>>;
  /** Each layer: its state's place in the list, how often one was entered, over how long it faded in (s), where in it it started, and how many steps ago. */
  readonly l: readonly (readonly [state: number, entered: number, fade: number, start: number, steps: number])[];
  /** The playback speed and the morph weights scripts set. */
  readonly s?: number;
  readonly m?: Readonly<Record<string, number>>;
  /** What a script has it look at, and how much. */
  readonly t?: string | readonly [number, number, number] | null;
  readonly w?: number;
}

/** Why what another machine said of an animator cannot be read (null: it can). */
export function animatorToldProblem(v: unknown): string | null {
  const map = (x: unknown, fits: (y: unknown) => boolean): boolean => x === undefined || (typeof x === 'object' && x !== null && !Array.isArray(x) && Object.values(x).every(fits));
  if (typeof v !== 'object' || v === null) return 'is not an object';
  const { p, l, s, m, t, w } = v as Record<string, unknown>;
  if (!map(p, (x) => typeof x === 'boolean' || Number.isFinite(x)) || !map(m, Number.isFinite)) return 'has numbers for its parameters and morphs';
  if (!Array.isArray(l) || !l.every((row) => Array.isArray(row) && row.length === 5 && row.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0))) return 'has five numbers for a layer';
  if (s !== undefined && !Number.isFinite(s)) return 'has a number for its speed';
  if (t !== undefined && t !== null && typeof t !== 'string' && !(Array.isArray(t) && t.length === 3 && t.every(Number.isFinite))) return 'looks at an object, a point or nothing';
  return w === undefined || Number.isFinite(w) ? null : 'looks with a weight';
}

/** One that follows is where it should be when it is no further behind than this (s): its own steps have brought it there. */
const FOLLOWS_WITHIN = 0.5;

/** One layer's state machine (the base layer or an override layer). */
class LayerGraph {
  private readonly states = new Map<string, StateLike>();
  private readonly ways: Ways;
  private current: Playing;
  private next: { to: Playing; elapsed: number; duration: number; transition: TransitionLike } | null = null;
  /** A transition has fired, or a script or a timeline has played a state: it is no longer where it started. */
  private moved = false;
  /** How often a state was entered, how the last one was (`AnimatorTold`), and how long ago (s). */
  private entered = 0;
  private fade = 0;
  private from = 0;
  private age = 0;

  constructor(
    private readonly graph: GraphLike,
    private readonly params: Params,
    private readonly events: AnimatorControllerLike['events'],
    start: number,
    private readonly stage: AnimatorSpriteStage | null,
    private readonly body: AnimatorMatchStage | null,
  ) {
    this.ways = waysOf(graph);
    for (const s of graph.states) this.states.set(s.id, s);
    const entry = this.states.get(graph.entry) ?? graph.states[0]!;
    this.current = { state: entry, nt: start };
    this.stageCurrent();
  }

  /** The current state's animation starts on the sprite. */
  private stageCurrent(): void {
    const { state, nt } = this.current;
    if (state.motion.kind === 'sprite') this.stage?.play(state.motion.animation, state.loop, nt);
  }

  /** What plays a matching state, from the moment it is asked for (null: another kind of state, or nothing can). */
  private matchOf(p: Playing): AnimatorMatch | null {
    const { motion } = p.state;
    if (motion.kind !== 'match') return null;
    if (p.match === undefined) p.match = this.body?.begin(motion) ?? null;
    return p.match;
  }

  /** The matching states at play, each with its weight; with a `speed`: those that come to show. */
  matches(speed: number | null = null): { readonly match: AnimatorMatch; readonly weight: number }[] {
    return this.shows(speed).states.flatMap(([p, weight]) => {
      const match = weight > 0 ? this.matchOf(p) : null;
      return match === null ? [] : [{ match, weight }];
    });
  }

  /** The states at play with their weights: the current one, and the one it fades to. */
  private shown(): [Playing, number][] {
    if (this.next === null) return [[this.current, 1]];
    const f = Math.min(1, this.next.elapsed / this.next.duration);
    return [[this.current, 1 - f], [this.next.to, f]];
  }

  /** How often the state's motion has gone through. */
  private timeOf(p: Playing): number {
    return this.stage !== null && p.state.motion.kind === 'sprite' ? this.stage.progress() : p.nt;
  }

  stateName(): string {
    return this.current.state.name;
  }

  private holds(t: TransitionLike, from: Playing): boolean {
    return (t.exitTime === undefined || this.timeOf(from) >= t.exitTime) && this.allowed(t);
  }

  /** Whether the parameters let a transition through. */
  private allowed(t: TransitionLike): boolean {
    const p = this.params;
    for (const c of t.conditions) {
      const v = p.value(c.parameter);
      switch (c.op) {
        case 'greater':
          if (!(p.num(c.parameter) > (c.value ?? 0))) return false;
          break;
        case 'less':
          if (!(p.num(c.parameter) < (c.value ?? 0))) return false;
          break;
        case 'equals':
          if (p.num(c.parameter) !== (c.value ?? 0)) return false;
          break;
        case 'notEquals':
          if (p.num(c.parameter) === (c.value ?? 0)) return false;
          break;
        case 'true':
        case 'trigger':
          if (v !== true) return false;
          break;
        case 'false':
          if (v !== false) return false;
          break;
        default:
          return false;
      }
    }
    return true;
  }

  fire(t: TransitionLike, startAt = 0): void {
    for (const c of t.conditions) if (c.op === 'trigger') this.params.reset(c.parameter);
    const to = this.states.get(t.to);
    if (to === undefined) return;
    const target: Playing = { state: to, nt: startAt };
    this.moved = true;
    this.entered += 1;
    this.age = 0;
    this.from = startAt;
    this.fade = t.duration <= 0 || to.motion.kind === 'sprite' ? 0 : t.duration;
    if (this.fade === 0) {
      this.current = target;
      this.next = null;
      this.stageCurrent();
    } else {
      // Interrupting a crossfade: its target becomes the source.
      if (this.next !== null) this.current = this.next.to;
      this.next = { to: target, elapsed: 0, duration: t.duration, transition: t };
    }
  }

  /**
   * Go to the state named `name` (by name, then id) over `fade`
   * seconds (0: at once), starting it at normalized time `time` — a
   * transition made on the spot. False: no such state.
   */
  play(name: string, fade: number, time = 0): boolean {
    let to: StateLike | undefined;
    for (const st of this.states.values()) if (st.name === name) to = to ?? st;
    to = to ?? this.states.get(name);
    if (to === undefined) return false;
    this.fire({ from: this.current.state.id, to: to.id, conditions: [], duration: fade > 0 && Number.isFinite(fade) ? fade : 0 }, time);
    return true;
  }

  pickTransition(): TransitionLike | null {
    const from = this.current;
    const own = this.ways.from.get(from.state.id) ?? NO_WAYS;
    if (this.next !== null) {
      if (this.next.transition.interruption !== 'source') return null;
      for (const t of own) if (t !== this.next.transition && this.holds(t, from)) return t;
      return null;
    }
    for (const t of this.ways.any) if (t.to !== from.state.id && this.holds(t, from)) return t;
    for (const t of own) if (this.holds(t, from)) return t;
    return null;
  }

  /** s: how long until something else than time may go by at `speed`: the state on its way in is there, or this one is left (Infinity: never by itself; `led`: another machine's says when). */
  quiet(speed: number, led: boolean): number {
    const { current: from, next } = this;
    if (!(speed > 0)) return Infinity;
    let soonest = next === null ? Infinity : (next.duration - next.elapsed) / speed;
    if (led || (next !== null && next.transition.interruption !== 'source')) return Math.max(PIECE, soonest);
    const rate = speed * this.perSecond(from.state);
    const look = (t: TransitionLike): void => {
      if (t === next?.transition || !this.allowed(t)) return;
      const left = (t.exitTime ?? 0) - this.timeOf(from);
      soonest = Math.min(soonest, left <= 0 ? AT_ONCE : rate > 0 ? left / rate : Infinity);
    };
    if (next === null) for (const t of this.ways.any) if (t.to !== from.state.id) look(t);
    this.ways.from.get(from.state.id)?.forEach(look);
    return Math.max(PIECE, soonest);
  }

  /** Blend weights of a state's clips (one clip: weight 1; empty: none), with each blend clip's ground speed. */
  private weights(state: StateLike): { clip: AnimatorClipLike; weight: number; speed?: number | undefined }[] {
    const m = state.motion;
    if (m.kind === 'clip') return [{ clip: m.clip, weight: 1 }];
    // What nothing can match shows its first clip.
    if (m.kind === 'match') return [{ clip: m.clips[0]!, weight: 1 }];
    if (m.kind !== 'blend1d') return [];
    const x = this.params.num(m.parameter);
    const kids = m.children;
    if (x <= kids[0]!.threshold) return [{ clip: kids[0]!.clip, weight: 1, speed: kids[0]!.speed }];
    const last = kids[kids.length - 1]!;
    if (x >= last.threshold) return [{ clip: last.clip, weight: 1, speed: last.speed }];
    for (let i = 0; i + 1 < kids.length; i++) {
      const a = kids[i]!;
      const b = kids[i + 1]!;
      if (x >= a.threshold && x <= b.threshold) {
        const f = (x - a.threshold) / (b.threshold - a.threshold);
        return [
          { clip: a.clip, weight: 1 - f, speed: a.speed },
          { clip: b.clip, weight: f, speed: b.speed },
        ].filter((w) => w.weight > 0);
      }
    }
    return [{ clip: last.clip, weight: 1, speed: last.speed }];
  }

  private length(state: StateLike): number {
    // An empty state, a matching one, and a sprite's without a stage run on one-second lengths (their exit times are seconds).
    if (state.motion.kind === 'empty' || state.motion.kind === 'match' || state.motion.kind === 'sprite') return 1;
    const ws = this.weights(state);
    let len = 0;
    for (const w of ws) len += w.clip.duration * w.weight;
    return Math.max(1e-4, len);
  }

  /** How fast the current state plays. */
  rateNow(): number {
    return this.rate(this.current.state);
  }

  /** How often a state's motion goes through in a second, at speed 1 (0: a parameter says where it is). */
  private perSecond(state: StateLike): number {
    return state.timeParameter !== undefined ? 0 : this.rate(state) / this.length(state);
  }

  private rate(state: StateLike): number {
    return state.speed * (state.speedParameter !== undefined ? this.params.num(state.speedParameter) : 1) * this.groundScale(state);
  }

  /**
   * A blend tree's homogeneous-speed time scale (1 without speeds). Clip i
   * plays `rate × dᵢ / L` of its seconds a second (L = Σ wᵢ·dᵢ, the
   * blend-weighted length) and covers sᵢ metres a second of its own time, so
   * the blend covers rate × Σ wᵢ·sᵢ·dᵢ / L; the scale makes that the
   * parameter, whichever way it goes.
   */
  private groundScale(state: StateLike): number {
    const m = state.motion;
    if (m.kind !== 'blend1d' || m.children.some((k) => k.speed === undefined)) return 1;
    let ground = 0;
    let length = 0;
    for (const w of this.weights(state)) {
      ground += w.weight * (w.speed ?? 0) * w.clip.duration;
      length += w.weight * w.clip.duration;
    }
    if (!(ground > 1e-9)) return 1;
    return (Math.abs(this.params.num(m.parameter)) * length) / ground;
  }

  /** The normalized time a state's parameter says: any time from 0 on where it loops, else up to its end. */
  private timeFrom(state: StateLike, parameter: string): number {
    const at = this.params.num(parameter);
    return state.loop ? at - Math.min(0, Math.floor(at)) : Math.min(1, Math.max(0, at));
  }

  /** How a clip goes on from now at `speed`, for whoever plays it on (nothing: it stands). */
  private playsOn(p: Playing, clip: AnimatorClipLike, speed: number): Pick<AnimatorPoseClip, 'rate' | 'length' | 'loops'> {
    const { state } = p;
    const loops = state.loop || state.motion.kind === 'match';
    const rate = speed * this.perSecond(state) * (state.motion.kind === 'match' ? 1 : clip.duration);
    if (rate === 0 || (!loops && p.nt >= 1)) return {};
    return { rate, length: clip.duration, ...(loops ? { loops } : {}) };
  }

  private clipTime(p: Playing, clip: AnimatorClipLike): number {
    if (p.state.motion.kind === 'match') return p.nt % Math.max(1e-4, clip.duration);
    const nt = p.state.loop ? p.nt - Math.floor(p.nt) : Math.min(1, Math.max(0, p.nt));
    return nt * clip.duration;
  }

  /** Advance by `seconds` at `speed` (after this step's transition fired); collects clip events when `withEvents`. */
  advance(seconds: number, speed: number, events: AnimatorEventFired[], withEvents: boolean): void {
    this.age += seconds;
    // ×1 keeps the step exact.
    const dt = speed === 1 ? seconds : seconds * speed;
    const go = (p: Playing): void => {
      if (this.stage !== null && p.state.motion.kind === 'sprite') return;
      const before = p.nt;
      if (p.state.timeParameter !== undefined) {
        // An animator held still (speed 0) keeps its pose, and a state that is left the one it had.
        if (dt > 0 && (this.next === null || p === this.next.to)) p.nt = this.timeFrom(p.state, p.state.timeParameter);
        if (withEvents && this.events.length > 0) this.collectEvents(p, before, seconds, events);
        return;
      }
      const rate = this.rate(p.state);
      p.nt += (dt * rate) / this.length(p.state);
      const match = this.matchOf(p);
      if (match !== null) {
        match.step(seconds, speed * rate);
        if (withEvents) this.collectMatched(match, seconds, events);
        return;
      }
      if (!p.state.loop && p.state.motion.kind !== 'match') p.nt = Math.min(p.nt, Math.max(1, before));
      if (withEvents && this.events.length > 0) this.collectEvents(p, before, seconds, events);
    };
    go(this.current);
    if (this.next !== null) {
      go(this.next.to);
      this.next.elapsed += dt;
      if (this.next.elapsed >= this.next.duration) {
        this.current = this.next.to;
        this.next = null;
      }
    }
  }

  private collectMatched(match: AnimatorMatch, seconds: number, out: AnimatorEventFired[]): void {
    for (const s of this.events.length > 0 ? match.played() : []) {
      for (const e of this.events) if (e.assetId === s.assetId && e.clip === s.clip && e.time > s.from && e.time <= s.to) out.push({ name: e.name, clip: e.clip, ago: (seconds * (s.to - e.time)) / (s.to - s.from) });
    }
  }

  private collectEvents(p: Playing, before: number, seconds: number, out: AnimatorEventFired[]): void {
    if (p.nt <= before || p.state.motion.kind === 'match') return;
    for (const w of this.weights(p.state)) {
      for (const e of this.events) {
        if (e.assetId !== w.clip.assetId || e.clip !== w.clip.clip) continue;
        const at = e.time / Math.max(1e-4, w.clip.duration);
        // Passes of the event point between `before` (exclusive) and `nt` (inclusive).
        const first = Math.floor(before - at) + 1;
        const lastPass = Math.floor(p.nt - at);
        for (let k = first; k <= lastPass; k++) {
          if (!p.state.loop && k > 0) break;
          if (k < 0) continue;
          out.push({ name: e.name, clip: e.clip, ago: (seconds * (p.nt - at - k)) / (p.nt - before) });
        }
      }
    }
  }

  /** The states that show now with their weights; or, for whoever plays them on at `speed`, those that come to show, and in how many seconds. */
  private shows(speed: number | null): { readonly states: readonly (readonly [Playing, number])[]; readonly settles: number } {
    const { next } = this;
    const settles = next === null || !(speed !== null && speed > 0) ? 0 : (next.duration - next.elapsed) / speed;
    return settles > 0 ? { states: [[next!.to, 1]], settles } : { states: this.shown(), settles: 0 };
  }

  /** What shows now; or, for whoever plays it on at `speed`, what comes to show, and how each clip goes on. */
  pose(speed: number | null = null): { state: string } & PoseClips {
    const clips: AnimatorPoseClip[] = [];
    const { next } = this;
    const { states, settles: fades } = this.shows(speed);
    let settles = fades;
    for (const [p, stateWeight] of states) {
      if (stateWeight <= 0) continue;
      const match = this.matchOf(p);
      if (match === null) {
        for (const w of this.weights(p.state)) clips.push({ assetId: w.clip.assetId, clip: w.clip.clip, time: this.clipTime(p, w.clip), weight: w.weight * stateWeight, ...(speed !== null ? this.playsOn(p, w.clip, speed) : {}) });
        continue;
      }
      const come = speed === null ? null : match.comes();
      settles = Math.max(settles, come?.in ?? 0);
      // The same clip at two times is two parts: numbered as they come.
      for (const c of come === null ? match.clips() : [come.clip]) clips.push({ ...c, weight: c.weight * stateWeight, part: 1 + clips.filter((x) => x.part !== undefined && x.clip === c.clip && x.assetId === c.assetId).length });
    }
    // Past the end of a crossfade the target's name.
    return { state: (next !== null && next.elapsed >= next.duration ? next.to : this.current).state.name, clips, ...(settles > 0 ? { settles } : {}) };
  }

  // ---- another machine's -------------------------------------------------------

  /** `unseen`: how many steps (of `hz` a second) went by since it ran last. */
  told(hz: number, unseen: number): AnimatorTold['l'][number] {
    return [this.graph.states.indexOf((this.next?.to ?? this.current).state), this.entered, this.fade, this.from, Math.round(this.age * hz) + unseen];
  }

  /** Go where another machine's is; it said so `late` steps of `dt` seconds ago (below 0: this one has as many to go before it is now). */
  follow([state, entered, fade, start, steps]: AnimatorTold['l'][number], late: number, dt: number, speed: number): void {
    const to = this.graph.states[state];
    if (to === undefined) return;
    const ago = Math.max(0, steps + late) * dt;
    if (entered === this.entered && to === (this.next?.to ?? this.current).state) {
      if (ago - this.age > FOLLOWS_WITHIN) this.pass(ago - this.age, dt, speed);
    } else {
      this.fire({ from: this.current.state.id, to: to.id, conditions: [], duration: fade }, start);
      this.pass(ago, dt, speed);
    }
    this.entered = entered;
    this.age = ago;
  }

  /** Time that went by unseen. What moves a body finds its place by itself: only its fade is over. */
  private pass(seconds: number, dt: number, speed: number): void {
    if (seconds <= 0) return;
    if (this.stage !== null && this.current.state.motion.kind === 'sprite') this.stage.pass(Math.round(seconds / dt));
    else if (this.shown().every(([p]) => p.state.motion.kind !== 'match')) this.advance(seconds, speed, [], false);
    else if (this.next !== null && seconds * speed >= this.next.duration) {
      this.current = this.next.to;
      this.next = null;
    }
  }

  // ---- saves -------------------------------------------------------------------

  /** Whether it stands elsewhere than a fresh start comes to by itself: one that loops (or matches) in its first state does not. */
  kept(): boolean {
    const { state } = this.current;
    return this.moved || !(state.loop || state.motion.kind === 'match');
  }

  save(): AnimatorLayerSave {
    const { current, next } = this;
    const at = next === null ? -1 : this.graph.transitions.indexOf(next.transition);
    return {
      state: current.state.id,
      ...(current.nt !== 0 ? { time: current.nt } : {}),
      ...(next !== null ? { into: { state: next.to.state.id, time: next.to.nt, elapsed: next.elapsed, duration: next.duration, ...(at >= 0 ? { transition: at } : {}) } } : {}),
    };
  }

  /** Go on where a save stood. A state the controller no longer has leaves it at its start. */
  restore(s: AnimatorLayerSave): void {
    const state = this.states.get(s.state);
    if (state === undefined) return;
    this.current = { state, nt: s.time ?? 0 };
    this.moved = true;
    this.next = null;
    this.stageCurrent();
    const to = s.into === undefined ? undefined : this.states.get(s.into.state);
    if (s.into === undefined || to === undefined) return;
    const { time, elapsed, duration, transition: at } = s.into;
    const listed = at === undefined ? undefined : this.graph.transitions[at];
    const transition = listed !== undefined && listed.to === to.id ? listed : { from: state.id, to: to.id, conditions: [], duration };
    this.next = { to: { state: to, nt: time }, elapsed, duration, transition };
  }
}

export class AnimatorMachine {
  private readonly params = new Map<string, AnimatorValue>();
  private readonly types = new Map<string, 'float' | 'int' | 'bool' | 'trigger'>();
  /** The base layer, then the override layers. */
  private readonly graphs: LayerGraph[];
  private readonly layers: readonly AnimatorLayerLike[];
  /** The per-instance playback speed (1 = as authored). */
  private speedMul = 1;
  private readonly morphBindings: readonly { readonly target: string; readonly parameter: string }[];
  private readonly scriptMorphs = new Map<string, number>();
  /** The parameters it started with. */
  private readonly authored: ReadonlyMap<string, AnimatorValue>;
  /** The parameters its object's motion gives, and the triggers. */
  private readonly fed = new Set<string>();
  private readonly triggers: readonly string[];
  /** Another number whenever `told` may say something else. */
  version = 0;

  /** `start`: the normalized time every layer's entry state starts at (0: its beginning); `stage`: the sprite it plays on; `body`: what its matching states move. */
  constructor(controller: AnimatorControllerLike, overrides: Readonly<Record<string, AnimatorValue>> = {}, start = 0, private readonly stage: AnimatorSpriteStage | null = null, body: AnimatorMatchStage | null = null) {
    for (const p of controller.parameters) {
      this.types.set(p.name, p.type);
      this.params.set(p.name, p.type === 'trigger' ? false : (p.default ?? (p.type === 'bool' ? false : 0)));
    }
    for (const [k, v] of Object.entries(overrides)) if (this.types.has(k)) this.set(k, v);
    this.authored = new Map(this.params);
    this.triggers = [...this.types].filter(([, type]) => type === 'trigger').map(([name]) => name);
    const store: Params = {
      num: (name) => this.num(name),
      value: (name) => this.params.get(name),
      reset: (name) => void this.params.set(name, false),
    };
    this.layers = controller.layers ?? [];
    const at = Number.isFinite(start) && start > 0 ? start : 0;
    this.graphs = [controller, ...this.layers].map((g, i) => new LayerGraph(g, store, controller.events, at, i === 0 ? stage : null, i === 0 ? body : null));
    this.stage?.setRate(this.graphs[0]!.rateNow());
    this.morphBindings = controller.morphs ?? [];
  }

  /**
   * Set the playback speed multiplier (every layer's clip time and
   * crossfades; transitions still test every step). False for a value outside
   * {@link ANIMATOR_SPEED_LIMITS} or not a finite number.
   */
  setSpeed(value: number): boolean {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < ANIMATOR_SPEED_LIMITS.min || value > ANIMATOR_SPEED_LIMITS.max) return false;
    if (value !== this.speedMul) this.version += 1;
    this.speedMul = value;
    return true;
  }

  /** The playback speed multiplier. */
  speed(): number {
    return this.speedMul;
  }

  /**
   * Set a morph target's weight by its name (clamped to 0–1). It
   * overrides a parameter binding of the same target. False for a bad name or
   * value, or past {@link MAX_SCRIPT_MORPHS} names.
   */
  setMorph(name: string, weight: number): boolean {
    if (typeof name !== 'string' || name.length === 0 || name.length > 128 || typeof weight !== 'number' || !Number.isFinite(weight)) return false;
    if (!this.scriptMorphs.has(name) && this.scriptMorphs.size >= MAX_SCRIPT_MORPHS) return false;
    const now = Math.min(1, Math.max(0, weight));
    if (now !== this.scriptMorphs.get(name)) this.version += 1;
    this.scriptMorphs.set(name, now);
    return true;
  }

  /** A morph target's weight now (a script's value, else its parameter binding's; 0 when neither). */
  morph(name: string): number {
    const own = this.scriptMorphs.get(name);
    if (own !== undefined) return own;
    const b = this.morphBindings.find((m) => m.target === name);
    return b !== undefined ? this.clamp01(this.num(b.parameter)) : 0;
  }

  private clamp01(v: number): number {
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
  }

  has(name: string): boolean {
    return this.types.has(name);
  }

  /** Set a parameter (an unknown name or a wrong type is ignored; numbers are clamped to finite). */
  set(name: string, value: AnimatorValue): boolean {
    const before = this.params.get(name);
    if (!this.put(name, value)) return false;
    if (this.params.get(name) !== before && this.types.get(name) !== 'trigger') this.version += 1;
    return true;
  }

  /** Its object's motion sets a parameter. */
  feed(name: string, value: AnimatorValue): void {
    if (this.put(name, value)) this.fed.add(name);
  }

  private put(name: string, value: AnimatorValue): boolean {
    const type = this.types.get(name);
    if (type === undefined) return false;
    if (type === 'bool' || type === 'trigger') {
      if (typeof value !== 'boolean') return false;
      this.params.set(name, value);
      return true;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    this.params.set(name, type === 'int' ? Math.trunc(value) : value);
    return true;
  }

  trigger(name: string): boolean {
    if (this.types.get(name) !== 'trigger') return false;
    this.params.set(name, true);
    return true;
  }

  get(name: string): AnimatorValue | undefined {
    return this.params.get(name);
  }

  /**
   * Go to a state of layer `layer` (0: the base layer) by name, crossfading
   * over `fade` seconds, the new state starting at normalized time `time`
   * (0–1 of its length; timeline animator keys, scripts). False for an
   * unknown state or layer, or a time that is not a finite number ≥ 0.
   */
  play(state: string, fade = 0, layer = 0, time = 0): boolean {
    const g = this.graphs[layer];
    if (typeof time !== 'number' || !Number.isFinite(time) || time < 0) return false;
    if (g === undefined || typeof state !== 'string' || !g.play(state, fade, time)) return false;
    this.version += 1;
    return true;
  }

  /**
   * The current state's name (the crossfade target once it is over): of the
   * base layer, or of layer `layer` (1 = the first override layer; an
   * unknown layer reads the base layer).
   */
  stateName(layer = 0): string {
    return (this.graphs[layer] ?? this.graphs[0]!).stateName();
  }

  /** How many layers (the base layer counts). */
  layerCount(): number {
    return this.graphs.length;
  }

  private num(name: string): number {
    const v = this.params.get(name);
    return typeof v === 'number' ? v : v === true ? 1 : 0;
  }

  /** An override layer's weight now (its weight × its weight parameter, clamped to 0–1). */
  private layerWeight(l: AnimatorLayerLike): number {
    const w = l.weight * (l.weightParameter !== undefined ? this.num(l.weightParameter) : 1);
    return Math.min(1, Math.max(0, Number.isFinite(w) ? w : 0));
  }

  /** Advance one step of `dt` seconds; returns the clip events passed in it. `led`: another machine's says which states it goes to (`follow`). */
  step(dt: number, led = false): AnimatorEventFired[] {
    const events: AnimatorEventFired[] = [];
    if (led) for (const name of this.triggers) this.params.set(name, false);
    let left = dt;
    do {
      if (!led) this.leaves();
      // (A little past the moment: it has come then, whatever the rounding.)
      const now = dt <= ONE_STEP ? left : Math.min(left, 1e-9 + Math.min(...this.graphs.map((g) => g.quiet(this.speedMul, led))));
      left -= now;
      this.advance(now, left, events);
    } while (left > 0);
    this.stage?.setRate(this.speedMul * this.graphs[0]!.rateNow());
    return events;
  }

  /** Whatever may be left by now is. */
  private leaves(): void {
    // Every layer picks first, then they fire (a trigger reaches every layer that tests it).
    const picks = this.graphs.map((g) => g.pickTransition());
    picks.forEach((t, i) => {
      if (t === null) return;
      this.graphs[i]!.fire(t);
      this.version += 1;
    });
  }

  /** `dt` seconds go by, with `left` seconds of the step still to go after them. */
  private advance(dt: number, left: number, events: AnimatorEventFired[]): void {
    const from = events.length;
    // The playback speed scales the time every layer advances by.
    this.graphs.forEach((g, i) => g.advance(dt, this.speedMul, events, i === 0 || this.layerWeight(this.layers[i - 1]!) > 0));
    if (left > 0) for (let i = from; i < events.length; i += 1) events[i] = { ...events[i]!, ago: events[i]!.ago + left };
  }

  /** The matching states at play (the base layer's), each with its weight there; `goesOn`: those of the pose for whoever plays it on. */
  matches(goesOn = false): readonly { readonly match: AnimatorMatch; readonly weight: number }[] {
    return this.graphs[0]!.matches(goesOn ? this.speedMul : null);
  }

  /** The pose now; `goesOn`: for whoever plays it on for a while (`pose-ahead.ts`). */
  pose(goesOn = false): AnimatorPose {
    const speed = goesOn ? this.speedMul : null;
    const base = this.graphs[0]!.pose(speed);
    const morphs = this.morphWeights();
    if (this.layers.length === 0) return morphs === null ? base : { ...base, morphs };
    return {
      ...base,
      layers: this.layers.map((l, i) => {
        const p = this.graphs[i + 1]!.pose(speed);
        return { name: l.name, mask: l.mask, weight: this.layerWeight(l), ...p };
      }),
      ...(morphs !== null ? { morphs } : {}),
    };
  }

  /** The parameters that stand elsewhere than at the start. */
  private changed(): [string, AnimatorValue][] {
    return [...this.params].filter(([k, v]) => v !== this.authored.get(k));
  }

  // ---- another machine's -------------------------------------------------------

  /** The parameters `told` names. */
  private setParameters(): [string, AnimatorValue][] {
    return this.changed().filter(([k]) => !this.fed.has(k) && this.types.get(k) !== 'trigger');
  }

  /** Whether one that has just been started comes to where it is by itself. */
  asStarted(): boolean {
    return this.speedMul === 1 && this.scriptMorphs.size === 0 && !this.graphs.some((g) => g.kept()) && this.setParameters().length === 0;
  }

  /** Where it stands; `unseen`: how many steps (of `hz` a second) went by since it ran last. */
  told(hz: number, unseen: number): AnimatorTold {
    const p = this.setParameters();
    return {
      ...(p.length > 0 ? { p: Object.fromEntries(p) } : {}),
      l: this.graphs.map((g) => g.told(hz, unseen)),
      ...(this.speedMul !== 1 ? { s: this.speedMul } : {}),
      ...(this.scriptMorphs.size > 0 ? { m: Object.fromEntries(this.scriptMorphs) } : {}),
    };
  }

  /** Go where another machine's is; it said so `late` steps of `dt` seconds ago (below 0: this one has as many to go before it is now). */
  follow(v: AnimatorTold, late: number, dt: number): void {
    for (const [k] of this.setParameters()) if (v.p?.[k] === undefined) this.params.set(k, this.authored.get(k)!);
    for (const [k, value] of Object.entries(v.p ?? {})) this.set(k, value);
    this.setSpeed(v.s ?? 1);
    for (const k of [...this.scriptMorphs.keys()]) if (v.m?.[k] === undefined) this.scriptMorphs.delete(k);
    for (const [k, weight] of Object.entries(v.m ?? {})) this.setMorph(k, weight);
    this.graphs.forEach((g, i) => {
      const row = v.l[i];
      if (row !== undefined) g.follow(row, late, dt, this.speedMul);
    });
    this.version += 1;
    this.stage?.setRate(this.speedMul * this.graphs[0]!.rateNow());
  }

  /** Whether it stands elsewhere than a fresh start comes to by itself. */
  kept(): boolean {
    return this.speedMul !== 1 || this.scriptMorphs.size > 0 || this.graphs.some((g) => g.kept()) || this.changed().length > 0;
  }

  save(): AnimatorMachineSave {
    const parameters = this.changed();
    return {
      ...(parameters.length > 0 ? { parameters: Object.fromEntries(parameters) } : {}),
      layers: this.graphs.map((g) => g.save()),
      ...(this.speedMul !== 1 ? { speed: this.speedMul } : {}),
      ...(this.scriptMorphs.size > 0 ? { morphs: Object.fromEntries(this.scriptMorphs) } : {}),
    };
  }

  /** Go on where a save stood (on a machine that has just been started). What the controller no longer has is left out. */
  restore(s: AnimatorMachineSave): void {
    for (const [k, v] of Object.entries(s.parameters ?? {})) this.set(k, v);
    if (s.speed !== undefined) this.setSpeed(s.speed);
    for (const [k, v] of Object.entries(s.morphs ?? {})) this.setMorph(k, v);
    this.graphs.forEach((g, i) => {
      const row = s.layers[i];
      if (row !== undefined) g.restore(row);
    });
    this.stage?.setRate(this.speedMul * this.graphs[0]!.rateNow());
  }

  /** The morph weights (bindings, then script values over them), or null when there are none. */
  private morphWeights(): Record<string, number> | null {
    if (this.morphBindings.length === 0 && this.scriptMorphs.size === 0) return null;
    const out: Record<string, number> = {};
    for (const b of this.morphBindings) out[b.target] = this.clamp01(this.num(b.parameter));
    for (const [k, v] of this.scriptMorphs) out[k] = v;
    return out;
  }
}
