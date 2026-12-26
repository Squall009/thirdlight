/**
 * Animator controllers (state machines for the animation of a model or a
 * sprite) and the `animator` component that puts one on such an entity.
 *
 * A controller (`content.animators[]`) has parameters (float, int, bool,
 * trigger), states — each plays one clip or a 1D blend tree of clips —,
 * transitions (from a state or from any state; conditions on parameters, a
 * crossfade duration, an optional exit time), an entry state and clip events.
 * Clips are named clips of model assets (`{assetId, clip, duration}`; the
 * editor fills the duration from the file).
 *
 * The controller's own states are the base layer; `layers` adds
 * override layers on top (e.g. an upper-body attack while running). Each
 * layer has its own states, transitions and entry state, shares the
 * controller's parameters and events, and drives only the bones of its
 * `mask` (empty = every bone), with a weight (0–1, optionally times a float
 * parameter). A layer state may be `empty` (the layers under it show
 * through).
 *
 * A base layer state may also match motion: it has a set of recorded clips
 * that carry the body over the ground, and plays from them whatever moment
 * goes on best from the pose the body is in along the way the object is going.
 * Starts, stops and turns are found in the clips; nobody draws transitions
 * between them. A clip may be for something else a character does (it is in
 * the air, hangs from an edge, vaults): it plays while its controller does
 * that.
 *
 * A controller plays either a model's clips or a sprite's animations, never
 * both ({@link animatorFamily}). A sprite's state names an animation of the
 * sheet that the object's sprite shows, and nothing of its length: that is the
 * sheet's, so a step made longer there is longer here. Pictures cannot be
 * mixed, so what blends a model's clips has no place in such a controller: no
 * crossfades, blend trees, layers or morph targets. What a picture sends as it
 * comes is written in the sheet.
 */
import { ID_RE } from './validate';
import type { ModelErrorV2 } from './errors';
import { PARKOUR_MOVES } from './controller-parkour';
import type { GraphComment, GraphGroup } from './graph';
import { MODEL_RIG_LIMITS } from './model-rig';
import { isPlainObject } from '@thirdlight/shared';

/**
 * Editor-only layout of one graph of a controller (a layer's
 * state machine or a blend tree's clips) in the graph editor: where its
 * fixed nodes sit, its groups and comments, and its collapsed nodes. Optional
 * (absent = auto-layout); the game never reads it and exports drop it.
 */
export interface AnimatorLayout {
  /** The Entry node's top-left (graph units). */
  entry?: [number, number];
  /** The Any State node's top-left. */
  any?: [number, number];
  /** A blend tree's Blend node's top-left. */
  output?: [number, number];
  groups?: GraphGroup[];
  comments?: GraphComment[];
  /** Ids of collapsed nodes (states, blend clips "C<i>", or "ENTRY"/"ANY"/"OUT"). */
  collapsed?: string[];
}

export const ANIMATOR_PARAMETER_TYPES = ['float', 'int', 'bool', 'trigger'] as const;
export type AnimatorParameterType = (typeof ANIMATOR_PARAMETER_TYPES)[number];
export const ANIMATOR_CONDITION_OPS = ['greater', 'less', 'equals', 'notEquals', 'true', 'false', 'trigger'] as const;
export type AnimatorConditionOp = (typeof ANIMATOR_CONDITION_OPS)[number];

export interface AnimatorParameter {
  name: string;
  type: AnimatorParameterType;
  /** Number for float/int, boolean for bool; triggers start unset. */
  default?: number | boolean;
}

export interface AnimatorClipRef {
  assetId: string;
  clip: string;
  /** Seconds (the clip's length in the file). */
  duration: number;
}

export type AnimatorMotion =
  | { kind: 'clip'; clip: AnimatorClipRef }
  | {
      kind: 'blend1d';
      parameter: string;
      /**
       * `speed`: the ground speed (m/s) the clip was authored for. When every
       * child has one, the tree reads its parameter as a ground speed and
       * scales time so the blended speed matches it (Unity's homogeneous
       * speed), below 0 as a speed the other way: feet stay planted across
       * the whole range, not only at the thresholds. `position`: where the graph editor draws the clip
       * (editor-only).
       */
      children: AnimatorBlendChild[];
      /** The blend tree graph's layout (editor-only). */
      layout?: AnimatorLayout;
    }
  /** Override layers only: nothing plays (the layers under it show through). */
  | { kind: 'empty' }
  /** The base layer of a model only: motion matching over a set of clips. */
  | AnimatorMatchMotion
  /** A sprite's controller: an animation of the sheet its object shows, by its name. */
  | { kind: 'sprite'; animation: string };

/**
 * What a clip of a matching set may be for besides going about upright: how
 * low the character is, whether it is in the air, and what it does with its
 * hands.
 */
export const MATCH_USES = ['crouch', 'prone', 'pushed', 'air', ...PARKOUR_MOVES] as const;
export type MatchUse = (typeof MATCH_USES)[number];

/** What a clip of a matching set is for, in the editor's words. */
export const MATCH_USE_LABELS: Readonly<Record<MatchUse, string>> = Object.freeze({
  crouch: 'Crouched',
  prone: 'Lying down',
  pushed: 'Pushed off balance',
  air: 'In the air',
  grab: 'Grab an edge',
  hang: 'Hang, move along',
  corner: 'Round a corner',
  climbUp: 'Climb up',
  jumpUp: 'Jump up to a hold',
  leap: 'Leap to the next hold',
  wall: 'Climb a wall',
  vault: 'Vault',
});

/** A clip of a matching set. */
export interface AnimatorMatchClip extends AnimatorClipRef {
  /** What the character does while it may play (absent: it goes about on its feet; a jump in such a clip is found and kept for the air). */
  use?: MatchUse;
}

/**
 * A set of clips the body finds its way through by itself. The clips are
 * recorded movement that goes somewhere (on foot a clip made "in place" has no
 * way to match), and one bone carries them over the ground: a root bone made
 * for it, or the hips. The state goes on for as long as it plays; its time
 * (exit times) counts seconds.
 */
export interface AnimatorMatchMotion {
  kind: 'match';
  clips: AnimatorMatchClip[];
  /** The bone that carries the clips over the ground (absent: the topmost one that goes anywhere in them). */
  root?: string;
  /** The left and the right foot (absent: found by the bones' names). */
  feet?: [left: string, right: string];
  /** Seconds a change of clip takes (absent: {@link MATCH_BLEND}.default). */
  blend?: number;
  /** false: feet that stand are not held on their spots. */
  plantFeet?: boolean;
}

/** One clip of a 1D blend tree. */
export interface AnimatorBlendChild {
  threshold: number;
  clip: AnimatorClipRef;
  /**
   * The ground speed (m/s) the clip was authored for. The tree matches its
   * parameter only when every child has one (a tree being filled in clip by
   * clip plays as authored until then).
   */
  speed?: number;
  position?: [number, number];
}

export interface AnimatorState {
  id: string;
  name: string;
  motion: AnimatorMotion;
  /** Playback speed (× the speed parameter when there is one). */
  speed: number;
  speedParameter?: string;
  /**
   * A float parameter that says where in its clips the state is (0: their
   * start, 1: their end), instead of time going on: a move the game times (a
   * climb up a ledge), a charge, a door's opening. The speed counts for
   * nothing then. Of a clip or a blend tree.
   */
  timeParameter?: string;
  loop: boolean;
  /** Where the editor draws the state. */
  position?: [number, number];
}

export interface AnimatorCondition {
  parameter: string;
  op: AnimatorConditionOp;
  value?: number;
}

export interface AnimatorTransition {
  /** A state id, or "*" (any state). */
  from: string;
  to: string;
  conditions: AnimatorCondition[];
  /** Crossfade in seconds. */
  duration: number;
  /** Normalized time of the source state after which the transition may fire (absent = any time). */
  exitTime?: number;
  /** "source": a newer transition from the current state may cut in during the crossfade. */
  interruption?: 'none' | 'source';
}

export interface AnimatorEvent {
  /** The clip (by asset and name) and the time in it (seconds). */
  assetId: string;
  clip: string;
  time: number;
  name: string;
}

/** An override layer (drawn over the base layer and the layers before it). */
export interface AnimatorLayer {
  name: string;
  /** The bone (node) names this layer drives, as the model's skeleton names them; empty = every bone. */
  mask: string[];
  /** 0–1: how much the layer replaces the layers under it on its bones. */
  weight: number;
  /** A float parameter (clamped to 0–1) the weight is multiplied by. */
  weightParameter?: string;
  states: AnimatorState[];
  transitions: AnimatorTransition[];
  entry: string;
  /** This layer's graph layout (editor-only). */
  layout?: AnimatorLayout;
}

export interface AnimatorController {
  controllerId: string;
  name: string;
  parameters: AnimatorParameter[];
  /** The base layer's states, transitions and entry state. */
  states: AnimatorState[];
  transitions: AnimatorTransition[];
  entry: string;
  events: AnimatorEvent[];
  /** Override layers over the base layer (absent = the base layer only). */
  layers?: AnimatorLayer[];
  /**
   * Morph targets (blend shapes) whose weight follows a float
   * parameter, clamped to 0–1 (absent = none; scripts may set others).
   */
  morphs?: AnimatorMorphBinding[];
  /** The base layer's graph layout (editor-only). */
  layout?: AnimatorLayout;
}

/** What a controller plays: the clips of a model, or the animations of a sprite. */
export type AnimatorFamily = 'model' | 'sprite';

/** A controller's family, as its first state has it (every other state is held to it). */
export function animatorFamily(c: { readonly states: readonly { readonly motion: { readonly kind: string } }[] }): AnimatorFamily {
  return c.states[0]?.motion.kind === 'sprite' ? 'sprite' : 'model';
}

/** One morph target driven by a parameter. */
export interface AnimatorMorphBinding {
  /** The morph target's name in the model's meshes. */
  target: string;
  /** A float parameter of the controller (its value, clamped to 0–1, is the weight). */
  parameter: string;
}

export interface AnimatorComponent {
  controller: string;
  /** Initial parameter values for this entity. */
  parameters?: Record<string, number | boolean>;
  /**
   * Where every layer's entry state starts, in normalized time (0–1 = one
   * length of its motion; absent: 0).
   */
  startTime?: number;
  /**
   * Start at a random normalized time drawn from the game's seeded random
   * numbers (the project's `random_seed` and the object's id), so copies of
   * one character do not move in step and a replay starts them alike.
   */
  randomStart?: boolean;
  /** A look-at constraint turning the head (and neck, chest) toward a target after the clip pose. */
  lookAt?: AnimatorLookAt;
}

/** One bone of a look-at chain and how far it may turn each way (degrees). */
export interface AnimatorLookAtBone {
  /** The bone (node) name in the model. */
  bone: string;
  yaw: number;
  pitch: number;
}

/**
 * A look-at (aim) constraint on an animator: the head, optionally the neck
 * and the chest, turned toward a target entity or a world point after the
 * clips pose them (Unity's Animation Rigging multi-aim). The angles split
 * over the chain by each bone's limit; they move at `turnSpeed`, so the head
 * turns to a new target and back (weight 0, no target) smoothly. Scripts set
 * the target and the weight (`ctx.animator(id)?.setLookTarget/setLookWeight`).
 */
export interface AnimatorLookAt {
  head: AnimatorLookAtBone;
  neck?: AnimatorLookAtBone;
  chest?: AnimatorLookAtBone;
  /** The entity looked at (its origin). */
  target?: string;
  /** A world point looked at when there is no target entity. */
  point?: [number, number, number];
  /** 0–1 (default 1). */
  weight?: number;
  /** A float parameter (clamped to 0–1) the weight is multiplied by. */
  weightParameter?: string;
  /** Degrees a second (default {@link LOOK_AT_LIMITS}.turnSpeedDefault). */
  turnSpeed?: number;
}

/** Look-at bounds: per-bone turn limits (degrees each way) and the turn speed (degrees a second). */
export const LOOK_AT_LIMITS = Object.freeze({ yawMax: 180, pitchMax: 90, turnSpeedMin: 1, turnSpeedMax: 7200, turnSpeedDefault: 360, pointMax: 1e6 });

export const MAX_ANIMATOR_PARAMETERS = 32;
export const MAX_ANIMATOR_STATES = 64;
export const MAX_ANIMATOR_TRANSITIONS = 256;
export const MAX_ANIMATOR_CONDITIONS = 8;
export const MAX_ANIMATOR_EVENTS = 64;
export const MAX_BLEND_CHILDREN = 16;
/** Clips a matching state chooses from (as many as a model's file is read with). */
export const MAX_MATCH_CLIPS = MODEL_RIG_LIMITS.clips;
/** Seconds a change of clip takes in a matching state: long enough to hide it, short enough to answer the player. */
export const MATCH_BLEND = Object.freeze({ min: 0, max: 2, default: 0.2 });
/** A blend clip's ground speed bound (m/s): well past any running or driving clip. */
export const MAX_BLEND_GROUND_SPEED = 1000;
/** Override layers besides the base layer. */
export const MAX_ANIMATOR_LAYERS = 3;
/** Bone names in one layer mask (the import cap on joints per skin). */
export const MAX_LAYER_MASK = 128;
/** Morph bindings per controller (a face rig's expression set). */
export const MAX_ANIMATOR_MORPHS = 32;
/** An animator parameter's (and a clip event's) name: a letter or _, then letters, digits or _ (at most 64). */
export const ANIMATOR_PARAM_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

function isName(v: unknown): v is string {
  return typeof v === 'string' && v.length >= 1 && v.length <= 128 && !/[\u0000-\u001f\u007f]/.test(v);
}
const num = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
function err(errors: ModelErrorV2[], code: string, path: string, message: string, found?: unknown, expected?: string): void {
  errors.push({ code, path, message, ...(found !== undefined ? { found } : {}), ...(expected !== undefined ? { expected } : {}) } as ModelErrorV2);
}
function onlyKeys(v: Record<string, unknown>, keys: readonly string[], path: string, errors: ModelErrorV2[]): void {
  for (const k of Object.keys(v)) if (!keys.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown field "${k}"`, k, keys.join(', '));
}

/** Positions: the graph editor's coordinate bound (GRAPH_LIMITS.coordinate). */
const POS_BOUND = 1e6;
const pos2 = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every((x) => num(x, -POS_BOUND, POS_BOUND));
const LAYOUT_ITEM_RE = /^[A-Za-z0-9_-]{1,64}$/;
const COLOR_RE = /^#[0-9a-f]{6}$/;
/**
 * Ids the controller's graphs give their own items (animator-graph.ts):
 * the fixed nodes, the entry wire, transition wires (T + hash), blend clips and
 * their wires (C<i>, W<i>). A group or comment id may not take one.
 */
export const ANIMATOR_RESERVED_GRAPH_ID_RE = /^(ENTRY|ANY|OUT|ENTRY-WIRE|T[0-9a-f]{8}(-[0-9]+)?|[CW][0-9]+)$/;
const FIXED_IDS = ['ENTRY', 'ANY', 'OUT'];

/**
 * A graph layout (editor-only data). `taken` holds the graph's
 * node ids (state ids or blend clip ids), which a group or comment id may
 * not reuse.
 */
function checkLayout(v: unknown, path: string, taken: ReadonlySet<string>, errors: ModelErrorV2[]): void {
  if (v === undefined) return;
  if (!isPlainObject(v)) return err(errors, 'field_type', path, 'layout is { entry?, any?, output?, groups?, comments?, collapsed? }', v);
  onlyKeys(v, ['entry', 'any', 'output', 'groups', 'comments', 'collapsed'], path, errors);
  for (const k of ['entry', 'any', 'output'] as const) if (v[k] !== undefined && !pos2(v[k])) err(errors, 'field_value', `${path}/${k}`, `${k} is [x, y]`, v[k]);
  const ids = new Set<string>();
  const claim = (id: unknown, p: string): void => {
    if (typeof id !== 'string' || !LAYOUT_ITEM_RE.test(id)) return err(errors, 'field_value', p, 'an id is 1-64 letters, digits, _ or -', id);
    if (ids.has(id) || taken.has(id) || ANIMATOR_RESERVED_GRAPH_ID_RE.test(id)) return err(errors, 'id_duplicate', p, 'a group or comment id is unique in its graph (not a state id or an id the graph uses itself)', id);
    ids.add(id);
  };
  const groups = v['groups'];
  if (groups !== undefined) {
    if (!Array.isArray(groups) || groups.length > 256) err(errors, 'field_value', `${path}/groups`, 'groups is a list of at most 256', groups);
    else
      groups.forEach((g, i) => {
        const p = `${path}/groups/${i}`;
        if (!isPlainObject(g)) return err(errors, 'field_type', p, 'a group is { id, title, color, rect }', g);
        onlyKeys(g, ['id', 'title', 'color', 'rect'], p, errors);
        claim(g['id'], `${p}/id`);
        if (typeof g['title'] !== 'string' || g['title'].length > 64) err(errors, 'field_value', `${p}/title`, 'a title is at most 64 characters', g['title']);
        if (typeof g['color'] !== 'string' || !COLOR_RE.test(g['color'])) err(errors, 'field_value', `${p}/color`, 'a colour is #rrggbb (lower case)', g['color']);
        const r = g['rect'];
        if (!Array.isArray(r) || r.length !== 4 || !num(r[0], -POS_BOUND, POS_BOUND) || !num(r[1], -POS_BOUND, POS_BOUND) || !num(r[2], 1, 1e5) || !num(r[3], 1, 1e5)) err(errors, 'field_value', `${p}/rect`, 'rect is [x, y, width, height]', r);
      });
  }
  const comments = v['comments'];
  if (comments !== undefined) {
    if (!Array.isArray(comments) || comments.length > 256) err(errors, 'field_value', `${path}/comments`, 'comments is a list of at most 256', comments);
    else
      comments.forEach((c, i) => {
        const p = `${path}/comments/${i}`;
        if (!isPlainObject(c)) return err(errors, 'field_type', p, 'a comment is { id, text, position, size? }', c);
        onlyKeys(c, ['id', 'text', 'position', 'size'], p, errors);
        claim(c['id'], `${p}/id`);
        if (typeof c['text'] !== 'string' || c['text'].length > 2000) err(errors, 'field_value', `${p}/text`, 'a comment is at most 2000 characters', c['text']);
        if (!pos2(c['position'])) err(errors, 'field_value', `${p}/position`, 'position is [x, y]', c['position']);
        const sz = c['size'];
        if (sz !== undefined && (!Array.isArray(sz) || sz.length !== 2 || !num(sz[0], 1, 1e5) || !num(sz[1], 1, 1e5))) err(errors, 'field_value', `${p}/size`, 'size is [width, height]', sz);
      });
  }
  const collapsed = v['collapsed'];
  if (collapsed !== undefined && (!Array.isArray(collapsed) || collapsed.length > MAX_ANIMATOR_STATES + 2 || !collapsed.every((x) => typeof x === 'string' && (taken.has(x) || FIXED_IDS.includes(x))))) {
    err(errors, 'field_value', `${path}/collapsed`, 'collapsed lists node ids of this graph', collapsed);
  }
}

/** A clip (`more`: what else this one may have, checked by whoever allows it). */
function checkClip(v: unknown, path: string, errors: ModelErrorV2[], more: readonly string[] = []): void {
  if (!isPlainObject(v)) return err(errors, 'field_type', path, 'a clip is { assetId, clip, duration }', v);
  onlyKeys(v, ['assetId', 'clip', 'duration', ...more], path, errors);
  if (typeof v['assetId'] !== 'string' || !ID_RE.test(v['assetId'])) err(errors, 'field_value', `${path}/assetId`, 'assetId is a model asset id', v['assetId']);
  if (!isName(v['clip'])) err(errors, 'field_value', `${path}/clip`, 'clip is the clip name (1–128 characters)', v['clip']);
  if (!num(v['duration'], 0.001, 600)) err(errors, 'field_value', `${path}/duration`, 'duration is the clip length in seconds (0–600)', v['duration']);
}

/** A matching state's clips, bones and fade. */
function checkMatch(m: Record<string, unknown>, path: string, errors: ModelErrorV2[]): void {
  onlyKeys(m, ['kind', 'clips', 'root', 'feet', 'blend', 'plantFeet'], path, errors);
  const clips = m['clips'];
  if (!Array.isArray(clips) || clips.length < 1 || clips.length > MAX_MATCH_CLIPS) err(errors, 'field_value', `${path}/clips`, `a matching state has 1–${MAX_MATCH_CLIPS} clips`, Array.isArray(clips) ? clips.length : clips);
  else {
    const seen = new Set<string>();
    clips.forEach((c, i) => {
      checkClip(c, `${path}/clips/${i}`, errors, ['use']);
      if (!isPlainObject(c)) return;
      if (c['use'] !== undefined && !(MATCH_USES as readonly unknown[]).includes(c['use'])) err(errors, 'field_value', `${path}/clips/${i}/use`, `use is what the clip is for, when that is not going about on foot: ${MATCH_USES.join(', ')}`, c['use']);
      const key = `${String(c['assetId'])}/${String(c['clip'])}`;
      if (seen.has(key)) err(errors, 'field_value', `${path}/clips/${i}`, 'each clip is in the set once', c['clip']);
      seen.add(key);
    });
  }
  if (m['root'] !== undefined && !isName(m['root'])) err(errors, 'field_value', `${path}/root`, 'root is the name of the bone that carries the clips over the ground (1–128 characters)', m['root']);
  const feet = m['feet'];
  if (feet !== undefined && (!Array.isArray(feet) || feet.length !== 2 || !feet.every(isName) || feet[0] === feet[1])) err(errors, 'field_value', `${path}/feet`, 'feet is [left, right]: the names of two bones', feet);
  if (m['blend'] !== undefined && !num(m['blend'], MATCH_BLEND.min, MATCH_BLEND.max)) err(errors, 'field_value', `${path}/blend`, `blend is the seconds a change of clip takes [${MATCH_BLEND.min}, ${MATCH_BLEND.max}]`, m['blend']);
  if (m['plantFeet'] !== undefined && typeof m['plantFeet'] !== 'boolean') err(errors, 'field_type', `${path}/plantFeet`, 'plantFeet is true or false', m['plantFeet']);
}

/** Why a layer's states may not have this kind of motion ('': it is none). */
function kindRefused(kind: unknown, kinds: readonly AnimatorMotion['kind'][]): string {
  if (kinds.includes('sprite')) return ' (its first state plays a sprite\'s animation: so do all of them)';
  if (kind === 'sprite') return ' (its first state plays a model\'s clip: so do all of them)';
  if (kind === 'match') return ' (a matching state moves the whole body: it is for the base layer)';
  return kind === 'empty' ? ' (empty is for override layers)' : '';
}

/** What a state plays (`kinds`: the kinds its layer may have). */
function checkMotion(m: unknown, path: string, params: ReadonlyMap<string, AnimatorParameterType>, kinds: readonly AnimatorMotion['kind'][], errors: ModelErrorV2[]): void {
  if (!isPlainObject(m)) return err(errors, 'field_type', path, kinds.includes('sprite') ? 'motion is an animation of the sprite' : 'motion is a clip, a 1D blend tree or a matching set of clips', m);
  const kind = m['kind'] as AnimatorMotion['kind'];
  if (!kinds.includes(kind)) return err(errors, 'field_value', `${path}/kind`, `motion kind is ${kinds.join(' or ')}${kindRefused(kind, kinds)}`, m['kind']);
  switch (kind) {
    case 'clip':
      onlyKeys(m, ['kind', 'clip'], path, errors);
      return checkClip(m['clip'], `${path}/clip`, errors);
    case 'empty':
      return onlyKeys(m, ['kind'], path, errors);
    case 'match':
      return checkMatch(m, path, errors);
    case 'sprite':
      onlyKeys(m, ['kind', 'animation'], path, errors);
      if (!isName(m['animation'])) err(errors, 'field_value', `${path}/animation`, 'animation is the name of one of the sheet\'s animations (1–128 characters)', m['animation']);
      return;
    case 'blend1d': {
      onlyKeys(m, ['kind', 'parameter', 'children', 'layout'], path, errors);
      const bp = params.get(m['parameter'] as string);
      if (bp !== 'float' && bp !== 'int') err(errors, 'reference_missing', `${path}/parameter`, 'a blend tree reads a float or int parameter', m['parameter']);
      const kids = m['children'];
      if (!Array.isArray(kids) || kids.length < 2 || kids.length > MAX_BLEND_CHILDREN) return err(errors, 'field_value', `${path}/children`, `a blend tree has 2–${MAX_BLEND_CHILDREN} clips`, kids);
      let last = -Infinity;
      kids.forEach((k, j) => {
        const kp = `${path}/children/${j}`;
        if (!isPlainObject(k)) return err(errors, 'field_type', kp, 'a blend child is { threshold, clip }', k);
        onlyKeys(k, ['threshold', 'clip', 'speed', 'position'], kp, errors);
        if (k['position'] !== undefined && !pos2(k['position'])) err(errors, 'field_value', `${kp}/position`, 'position is [x, y]', k['position']);
        if (k['speed'] !== undefined && !num(k['speed'], 0, MAX_BLEND_GROUND_SPEED)) err(errors, 'field_value', `${kp}/speed`, `speed is the clip's ground speed in m/s [0, ${MAX_BLEND_GROUND_SPEED}]`, k['speed']);
        if (!num(k['threshold'], -1e6, 1e6) || k['threshold'] <= last) err(errors, 'field_value', `${kp}/threshold`, 'thresholds are numbers in increasing order', k['threshold']);
        else last = k['threshold'];
        checkClip(k['clip'], `${kp}/clip`, errors);
      });
      checkLayout(m['layout'], `${path}/layout`, new Set(kids.map((_, j) => `C${j}`)), errors);
    }
  }
}

/** The motions a layer's states may have. */
const LAYER_KINDS = {
  base: ['clip', 'blend1d', 'match'],
  override: ['clip', 'blend1d', 'empty'],
  sprite: ['sprite'],
} as const satisfies Record<string, readonly AnimatorMotion['kind'][]>;

/** The parameter a state's time follows: a float, of a state whose time is its clips'. */
function checkTimeParameter(v: unknown, motion: unknown, path: string, params: ReadonlyMap<string, AnimatorParameterType>, errors: ModelErrorV2[]): void {
  if (params.get(v as string) !== 'float') err(errors, 'reference_missing', path, 'timeParameter names a float parameter', v);
  const kind = isPlainObject(motion) ? motion['kind'] : undefined;
  if (kind === 'match' || kind === 'sprite' || kind === 'empty') err(errors, 'field_value', path, 'timeParameter is for a state that plays a clip or a blend tree (motion matching and a sprite\'s animation keep their own time)', v);
}

/** One layer's states, entry and transitions (the base layer or an override layer). */
function checkGraph(v: Record<string, unknown>, path: string, params: ReadonlyMap<string, AnimatorParameterType>, stateIds: Set<string>, kinds: readonly AnimatorMotion['kind'][], errors: ModelErrorV2[]): void {
  const own = new Set<string>();
  const slist = v['states'];
  if (!Array.isArray(slist) || slist.length < 1 || slist.length > MAX_ANIMATOR_STATES) err(errors, 'field_value', `${path}/states`, `states is a list of 1–${MAX_ANIMATOR_STATES}`, Array.isArray(slist) ? slist.length : slist);
  else
    slist.forEach((s, i) => {
      const sp = `${path}/states/${i}`;
      if (!isPlainObject(s)) return err(errors, 'field_type', sp, 'a state is an object', s);
      onlyKeys(s, ['id', 'name', 'motion', 'speed', 'speedParameter', 'timeParameter', 'loop', 'position'], sp, errors);
      const id = s['id'];
      if (typeof id !== 'string' || !ID_RE.test(id)) err(errors, 'field_value', `${sp}/id`, 'a state id is an id', id);
      else if (stateIds.has(id)) err(errors, 'field_value', `${sp}/id`, 'state ids are unique (across all layers)', id);
      else {
        stateIds.add(id);
        own.add(id);
      }
      if (!isName(s['name'])) err(errors, 'field_value', `${sp}/name`, 'name is 1–128 characters', s['name']);
      if (!num(s['speed'], 0, 10)) err(errors, 'field_value', `${sp}/speed`, 'speed is a number in [0, 10]', s['speed']);
      if (typeof s['loop'] !== 'boolean') err(errors, 'field_type', `${sp}/loop`, 'loop is true or false', s['loop']);
      if (s['speedParameter'] !== undefined && params.get(s['speedParameter'] as string) !== 'float') err(errors, 'reference_missing', `${sp}/speedParameter`, 'speedParameter names a float parameter', s['speedParameter']);
      if (s['timeParameter'] !== undefined) checkTimeParameter(s['timeParameter'], s['motion'], `${sp}/timeParameter`, params, errors);
      const pos = s['position'];
      if (pos !== undefined && !pos2(pos)) err(errors, 'field_value', `${sp}/position`, 'position is [x, y]', pos);
      checkMotion(s['motion'], `${sp}/motion`, params, kinds, errors);
    });

  if (typeof v['entry'] !== 'string' || !own.has(v['entry'])) err(errors, 'reference_missing', `${path}/entry`, 'entry names a state of this layer', v['entry']);
  checkLayout(v['layout'], `${path}/layout`, own, errors);

  const tlist = v['transitions'];
  if (!Array.isArray(tlist) || tlist.length > MAX_ANIMATOR_TRANSITIONS) err(errors, 'field_value', `${path}/transitions`, `transitions is a list of at most ${MAX_ANIMATOR_TRANSITIONS}`, tlist);
  else
    tlist.forEach((t, i) => {
      const tp = `${path}/transitions/${i}`;
      if (!isPlainObject(t)) return err(errors, 'field_type', tp, 'a transition is an object', t);
      onlyKeys(t, ['from', 'to', 'conditions', 'duration', 'exitTime', 'interruption'], tp, errors);
      if (t['from'] !== '*' && !own.has(t['from'] as string)) err(errors, 'reference_missing', `${tp}/from`, 'from names a state of this layer or "*" (any state)', t['from']);
      if (!own.has(t['to'] as string)) err(errors, 'reference_missing', `${tp}/to`, 'to names a state of this layer', t['to']);
      if (!num(t['duration'], 0, 10)) err(errors, 'field_value', `${tp}/duration`, 'duration is the crossfade in seconds [0, 10]', t['duration']);
      if (t['exitTime'] !== undefined && !num(t['exitTime'], 0, 100)) err(errors, 'field_value', `${tp}/exitTime`, 'exitTime is a normalized time [0, 100]', t['exitTime']);
      if (t['interruption'] !== undefined && t['interruption'] !== 'none' && t['interruption'] !== 'source') err(errors, 'field_value', `${tp}/interruption`, 'interruption is none or source', t['interruption']);
      if (kinds.includes('sprite') && t['duration'] !== 0) err(errors, 'field_value', `${tp}/duration`, 'pictures are not mixed: a transition between a sprite\'s states has the duration 0', t['duration']);
      if (kinds.includes('sprite') && t['interruption'] !== undefined) err(errors, 'field_unexpected', `${tp}/interruption`, 'a sprite\'s controller has no crossfade to interrupt', t['interruption']);
      const conds = t['conditions'];
      if (!Array.isArray(conds) || conds.length > MAX_ANIMATOR_CONDITIONS) return err(errors, 'field_value', `${tp}/conditions`, `conditions is a list of at most ${MAX_ANIMATOR_CONDITIONS}`, conds);
      if (conds.length === 0 && t['exitTime'] === undefined) err(errors, 'field_value', `${tp}/conditions`, 'a transition needs a condition or an exit time', conds);
      conds.forEach((c, j) => {
        const cp = `${tp}/conditions/${j}`;
        if (!isPlainObject(c)) return err(errors, 'field_type', cp, 'a condition is { parameter, op, value? }', c);
        onlyKeys(c, ['parameter', 'op', 'value'], cp, errors);
        const type = params.get(c['parameter'] as string);
        if (type === undefined) return err(errors, 'reference_missing', `${cp}/parameter`, 'the condition names a parameter of this controller', c['parameter']);
        const op = c['op'];
        const numeric = op === 'greater' || op === 'less' || op === 'equals' || op === 'notEquals';
        const fits = type === 'trigger' ? op === 'trigger' : type === 'bool' ? op === 'true' || op === 'false' : numeric;
        if (!fits) return err(errors, 'field_value', `${cp}/op`, type === 'trigger' ? 'a trigger condition is "trigger"' : type === 'bool' ? 'a bool condition is "true" or "false"' : 'a number condition is greater, less, equals or notEquals', op);
        if (numeric && !num(c['value'], -1e6, 1e6)) err(errors, 'field_value', `${cp}/value`, 'a number condition compares with a value', c['value']);
        if (!numeric && c['value'] !== undefined) err(errors, 'field_unexpected', `${cp}/value`, 'only number conditions have a value', c['value']);
      });
    });
}

/** One controller (structure, ranges and its internal references). */
export function validateAnimatorController(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(value)) return err(errors, 'field_type', path, 'an animator controller is an object', value);
  const v = value;
  onlyKeys(v, ['controllerId', 'name', 'parameters', 'states', 'transitions', 'entry', 'events', 'layers', 'morphs', 'layout'], path, errors);
  if (typeof v['controllerId'] !== 'string' || !ID_RE.test(v['controllerId'])) err(errors, 'field_value', `${path}/controllerId`, 'controllerId is an id (a-z, 0-9, _ and -)', v['controllerId']);
  if (!isName(v['name'])) err(errors, 'field_value', `${path}/name`, 'name is 1–128 characters', v['name']);

  const params = new Map<string, AnimatorParameterType>();
  const plist = v['parameters'];
  if (!Array.isArray(plist) || plist.length > MAX_ANIMATOR_PARAMETERS) err(errors, 'field_value', `${path}/parameters`, `parameters is a list of at most ${MAX_ANIMATOR_PARAMETERS}`, plist);
  else
    plist.forEach((p, i) => {
      const pp = `${path}/parameters/${i}`;
      if (!isPlainObject(p)) return err(errors, 'field_type', pp, 'a parameter is { name, type, default? }', p);
      onlyKeys(p, ['name', 'type', 'default'], pp, errors);
      const name = p['name'];
      const type = p['type'];
      if (typeof name !== 'string' || !ANIMATOR_PARAM_RE.test(name)) return err(errors, 'field_value', `${pp}/name`, 'a parameter name is a letter or _ then letters, digits or _', name);
      if (params.has(name)) err(errors, 'field_value', `${pp}/name`, 'parameter names are unique', name);
      if (!(ANIMATOR_PARAMETER_TYPES as readonly unknown[]).includes(type)) return err(errors, 'field_value', `${pp}/type`, 'type is float, int, bool or trigger', type);
      params.set(name, type as AnimatorParameterType);
      const d = p['default'];
      if (d === undefined) return;
      const ok = type === 'bool' ? typeof d === 'boolean' : type === 'int' ? Number.isInteger(d) && num(d, -1e6, 1e6) : type === 'float' ? num(d, -1e6, 1e6) : false;
      if (!ok) err(errors, 'field_value', `${pp}/default`, type === 'trigger' ? 'a trigger has no default' : `the default must be a ${type}`, d);
    });

  const stateIds = new Set<string>();
  const first = (Array.isArray(v['states']) ? v['states'][0] : undefined) as { motion?: { kind?: unknown } } | null | undefined;
  const sprite = first?.motion?.kind === 'sprite';
  checkGraph(v, path, params, stateIds, sprite ? LAYER_KINDS.sprite : LAYER_KINDS.base, errors);
  if (sprite) {
    if (v['layers'] !== undefined) err(errors, 'field_unexpected', `${path}/layers`, 'a sprite\'s controller has no override layers: a sprite shows one picture at a time', v['layers']);
    if (Array.isArray(v['morphs']) && v['morphs'].length > 0) err(errors, 'field_unexpected', `${path}/morphs`, 'a sprite has no morph targets', v['morphs']);
    if (Array.isArray(v['events']) && v['events'].length > 0) err(errors, 'field_unexpected', `${path}/events`, 'what a sprite\'s picture sends as it comes is written in its sheet\'s steps', v['events']);
  }

  const layers = sprite ? undefined : v['layers'];
  if (layers !== undefined) {
    if (!Array.isArray(layers) || layers.length < 1 || layers.length > MAX_ANIMATOR_LAYERS) err(errors, 'field_value', `${path}/layers`, `layers is a list of 1–${MAX_ANIMATOR_LAYERS} override layers (absent = the base layer only)`, Array.isArray(layers) ? layers.length : layers);
    else
      layers.forEach((l, i) => {
        const lp = `${path}/layers/${i}`;
        if (!isPlainObject(l)) return err(errors, 'field_type', lp, 'a layer is { name, mask, weight, weightParameter?, states, transitions, entry }', l);
        onlyKeys(l, ['name', 'mask', 'weight', 'weightParameter', 'states', 'transitions', 'entry', 'layout'], lp, errors);
        if (!isName(l['name'])) err(errors, 'field_value', `${lp}/name`, 'name is 1–128 characters', l['name']);
        const mask = l['mask'];
        if (!Array.isArray(mask) || mask.length > MAX_LAYER_MASK) err(errors, 'field_value', `${lp}/mask`, `mask is a list of at most ${MAX_LAYER_MASK} bone names (empty = every bone)`, mask);
        else {
          const seen = new Set<string>();
          mask.forEach((b, j) => {
            if (!isName(b)) err(errors, 'field_value', `${lp}/mask/${j}`, 'a bone name is 1–128 characters', b);
            else if (seen.has(b)) err(errors, 'field_value', `${lp}/mask/${j}`, 'bone names in a mask are unique', b);
            else seen.add(b);
          });
        }
        if (!num(l['weight'], 0, 1)) err(errors, 'field_value', `${lp}/weight`, 'weight is a number in [0, 1]', l['weight']);
        if (l['weightParameter'] !== undefined && params.get(l['weightParameter'] as string) !== 'float') err(errors, 'reference_missing', `${lp}/weightParameter`, 'weightParameter names a float parameter', l['weightParameter']);
        checkGraph(l, lp, params, stateIds, LAYER_KINDS.override, errors);
      });
  }

  // Morph targets driven by float parameters.
  const morphs = v['morphs'];
  if (morphs !== undefined) {
    if (!Array.isArray(morphs) || morphs.length > MAX_ANIMATOR_MORPHS) err(errors, 'field_value', `${path}/morphs`, `morphs is a list of at most ${MAX_ANIMATOR_MORPHS} { target, parameter }`, morphs);
    else {
      const seen = new Set<string>();
      morphs.forEach((m, i) => {
        const mp = `${path}/morphs/${i}`;
        if (!isPlainObject(m)) return err(errors, 'field_type', mp, 'a morph binding is { target, parameter }', m);
        onlyKeys(m, ['target', 'parameter'], mp, errors);
        if (!isName(m['target'])) err(errors, 'field_value', `${mp}/target`, 'target is a morph target name (1–128 characters)', m['target']);
        else if (seen.has(m['target'] as string)) err(errors, 'field_value', `${mp}/target`, 'each morph target is bound once', m['target']);
        else seen.add(m['target'] as string);
        if (params.get(m['parameter'] as string) !== 'float') err(errors, 'reference_missing', `${mp}/parameter`, 'parameter names a float parameter of this controller', m['parameter']);
      });
    }
  }

  const elist = v['events'];
  if (!Array.isArray(elist) || elist.length > MAX_ANIMATOR_EVENTS) err(errors, 'field_value', `${path}/events`, `events is a list of at most ${MAX_ANIMATOR_EVENTS}`, elist);
  else
    elist.forEach((e, i) => {
      const ep = `${path}/events/${i}`;
      if (!isPlainObject(e)) return err(errors, 'field_type', ep, 'an event is { assetId, clip, time, name }', e);
      onlyKeys(e, ['assetId', 'clip', 'time', 'name'], ep, errors);
      if (typeof e['assetId'] !== 'string' || !ID_RE.test(e['assetId'])) err(errors, 'field_value', `${ep}/assetId`, 'assetId is a model asset id', e['assetId']);
      if (!isName(e['clip'])) err(errors, 'field_value', `${ep}/clip`, 'clip is a clip name', e['clip']);
      if (!num(e['time'], 0, 600)) err(errors, 'field_value', `${ep}/time`, 'time is seconds into the clip', e['time']);
      if (typeof e['name'] !== 'string' || !ANIMATOR_PARAM_RE.test(e['name'])) err(errors, 'field_value', `${ep}/name`, 'an event name is a letter or _ then letters, digits or _', e['name']);
    });
}

/** `content.animators`. */
export function validateAnimators(value: unknown, path: string, errors: ModelErrorV2[], trusted?: ReadonlySet<unknown>): void {
  if (!Array.isArray(value)) return err(errors, 'field_value', path, 'animators is a list', value);
  const ids = new Set<string>();
  value.forEach((c, i) => {
    if (!trusted?.has(c)) validateAnimatorController(c, `${path}/${i}`, errors);
    const id = isPlainObject(c) ? c['controllerId'] : undefined;
    if (typeof id === 'string') {
      if (ids.has(id)) err(errors, 'id_duplicate', `${path}/${i}/controllerId`, 'controller ids are unique', id);
      ids.add(id);
    }
  });
}

function checkLookAt(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(v)) return err(errors, 'field_type', path, 'lookAt is { head, neck?, chest?, target?, point?, weight?, weightParameter?, turnSpeed? }', v);
  onlyKeys(v, ['head', 'neck', 'chest', 'target', 'point', 'weight', 'weightParameter', 'turnSpeed'], path, errors);
  if (v['head'] === undefined) err(errors, 'field_missing', `${path}/head`, 'a look-at turns at least the head bone');
  const bones = new Set<string>();
  for (const k of ['head', 'neck', 'chest'] as const) {
    const b = v[k];
    if (b === undefined) continue;
    const bp = `${path}/${k}`;
    if (!isPlainObject(b)) {
      err(errors, 'field_type', bp, 'a look-at bone is { bone, yaw, pitch }', b);
      continue;
    }
    onlyKeys(b, ['bone', 'yaw', 'pitch'], bp, errors);
    if (!isName(b['bone'])) err(errors, 'field_value', `${bp}/bone`, 'bone is a bone (node) name of the model (1–128 characters)', b['bone']);
    else if (bones.has(b['bone'] as string)) err(errors, 'field_value', `${bp}/bone`, 'each bone of the chain is a different bone', b['bone']);
    else bones.add(b['bone'] as string);
    if (!num(b['yaw'], 0, LOOK_AT_LIMITS.yawMax)) err(errors, 'field_value', `${bp}/yaw`, `yaw is the turn limit each way in degrees [0, ${LOOK_AT_LIMITS.yawMax}]`, b['yaw']);
    if (!num(b['pitch'], 0, LOOK_AT_LIMITS.pitchMax)) err(errors, 'field_value', `${bp}/pitch`, `pitch is the tilt limit each way in degrees [0, ${LOOK_AT_LIMITS.pitchMax}]`, b['pitch']);
  }
  if (v['target'] !== undefined && (typeof v['target'] !== 'string' || !ID_RE.test(v['target']))) err(errors, 'field_value', `${path}/target`, 'target is an entity id', v['target']);
  const pt = v['point'];
  if (pt !== undefined && (!Array.isArray(pt) || pt.length !== 3 || !pt.every((x) => num(x, -LOOK_AT_LIMITS.pointMax, LOOK_AT_LIMITS.pointMax)))) err(errors, 'field_value', `${path}/point`, 'point is a world position [x, y, z]', pt);
  if (v['weight'] !== undefined && !num(v['weight'], 0, 1)) err(errors, 'field_value', `${path}/weight`, 'weight is a number in [0, 1]', v['weight']);
  if (v['weightParameter'] !== undefined && (typeof v['weightParameter'] !== 'string' || !ANIMATOR_PARAM_RE.test(v['weightParameter']))) err(errors, 'field_value', `${path}/weightParameter`, 'weightParameter names a float parameter of the controller', v['weightParameter']);
  if (v['turnSpeed'] !== undefined && !num(v['turnSpeed'], LOOK_AT_LIMITS.turnSpeedMin, LOOK_AT_LIMITS.turnSpeedMax)) err(errors, 'field_value', `${path}/turnSpeed`, `turnSpeed is degrees a second [${LOOK_AT_LIMITS.turnSpeedMin}, ${LOOK_AT_LIMITS.turnSpeedMax}]`, v['turnSpeed']);
}

const lookBone = (b: AnimatorLookAtBone): AnimatorLookAtBone => ({ bone: b.bone, yaw: b.yaw, pitch: b.pitch });
function canonicalLookAt(l: AnimatorLookAt): AnimatorLookAt {
  return {
    head: lookBone(l.head),
    ...(l.neck !== undefined ? { neck: lookBone(l.neck) } : {}),
    ...(l.chest !== undefined ? { chest: lookBone(l.chest) } : {}),
    ...(l.target !== undefined ? { target: l.target } : {}),
    ...(l.point !== undefined ? { point: [l.point[0], l.point[1], l.point[2]] as [number, number, number] } : {}),
    ...(l.weight !== undefined ? { weight: l.weight } : {}),
    ...(l.weightParameter !== undefined ? { weightParameter: l.weightParameter } : {}),
    ...(l.turnSpeed !== undefined ? { turnSpeed: l.turnSpeed } : {}),
  };
}

/** The `animator` component (its controller is checked against the content). */
export function validateAnimatorComponent(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(value)) return err(errors, 'field_type', path, 'animator is { controller, parameters?, startTime?, randomStart?, lookAt? }', value);
  onlyKeys(value, ['controller', 'parameters', 'startTime', 'randomStart', 'lookAt'], path, errors);
  if (value['lookAt'] !== undefined) checkLookAt(value['lookAt'], `${path}/lookAt`, errors);
  if (typeof value['controller'] !== 'string' || !ID_RE.test(value['controller'])) err(errors, 'field_value', `${path}/controller`, 'controller is a controller id', value['controller']);
  if (value['startTime'] !== undefined && !num(value['startTime'], 0, 1)) err(errors, 'field_value', `${path}/startTime`, 'startTime is a normalized time [0, 1]', value['startTime']);
  if (value['randomStart'] !== undefined && typeof value['randomStart'] !== 'boolean') err(errors, 'field_type', `${path}/randomStart`, 'randomStart is true or false', value['randomStart']);
  if (value['randomStart'] === true && value['startTime'] !== undefined) err(errors, 'field_value', `${path}/startTime`, 'a random start draws its own time: set startTime or randomStart, not both', value['startTime']);
  const p = value['parameters'];
  if (p === undefined) return;
  if (!isPlainObject(p) || Object.keys(p).length > MAX_ANIMATOR_PARAMETERS) return err(errors, 'field_value', `${path}/parameters`, 'parameters maps parameter names to numbers or booleans', p);
  for (const [k, x] of Object.entries(p)) {
    if (!ANIMATOR_PARAM_RE.test(k)) err(errors, 'field_value', `${path}/parameters/${k}`, 'a parameter name', k);
    if (typeof x !== 'boolean' && !num(x, -1e6, 1e6)) err(errors, 'field_value', `${path}/parameters/${k}`, 'a parameter value is a number or a boolean', x);
  }
}

const clipOf = (c: AnimatorClipRef): AnimatorClipRef => ({ assetId: c.assetId, clip: c.clip, duration: c.duration });

const p2 = (p: readonly number[]): [number, number] => [p[0]!, p[1]!];
const byItemId = <T extends { id: string }>(a: T, b: T): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/** A layout in canonical form (empty parts dropped; undefined when nothing is left). */
function canonicalLayout(l: AnimatorLayout | undefined): AnimatorLayout | undefined {
  if (l === undefined) return undefined;
  const out: AnimatorLayout = {
    ...(l.entry !== undefined ? { entry: p2(l.entry) } : {}),
    ...(l.any !== undefined ? { any: p2(l.any) } : {}),
    ...(l.output !== undefined ? { output: p2(l.output) } : {}),
    ...(l.groups !== undefined && l.groups.length > 0 ? { groups: [...l.groups].sort(byItemId).map((g) => ({ id: g.id, title: g.title, color: g.color, rect: [g.rect[0], g.rect[1], g.rect[2], g.rect[3]] as [number, number, number, number] })) } : {}),
    ...(l.comments !== undefined && l.comments.length > 0 ? { comments: [...l.comments].sort(byItemId).map((c) => ({ id: c.id, text: c.text, position: p2(c.position), ...(c.size !== undefined ? { size: p2(c.size) } : {}) })) } : {}),
    ...(l.collapsed !== undefined && l.collapsed.length > 0 ? { collapsed: [...new Set(l.collapsed)].sort() } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}
const withLayout = (l: AnimatorLayout | undefined): { layout?: AnimatorLayout } => {
  const c = canonicalLayout(l);
  return c !== undefined ? { layout: c } : {};
};

function canonicalMotion(m: AnimatorMotion): AnimatorMotion {
  switch (m.kind) {
    case 'clip':
      return { kind: 'clip', clip: clipOf(m.clip) };
    case 'blend1d':
      return {
        kind: 'blend1d',
        parameter: m.parameter,
        children: m.children.map((k) => ({ threshold: k.threshold, clip: clipOf(k.clip), ...(k.speed !== undefined ? { speed: k.speed } : {}), ...(k.position !== undefined ? { position: p2(k.position) } : {}) })),
        ...withLayout(m.layout),
      };
    case 'match':
      return {
        kind: 'match',
        clips: m.clips.map((c) => ({ ...clipOf(c), ...(c.use !== undefined ? { use: c.use } : {}) })),
        ...(m.root !== undefined ? { root: m.root } : {}),
        ...(m.feet !== undefined ? { feet: [m.feet[0], m.feet[1]] as [string, string] } : {}),
        ...(m.blend !== undefined ? { blend: m.blend } : {}),
        ...(m.plantFeet !== undefined ? { plantFeet: m.plantFeet } : {}),
      };
    case 'sprite':
      return { kind: 'sprite', animation: m.animation };
    case 'empty':
      return { kind: 'empty' };
  }
}
const canonicalStates = (list: readonly AnimatorState[]): AnimatorState[] =>
  list.map((s) => ({
    id: s.id,
    name: s.name,
    motion: canonicalMotion(s.motion),
    speed: s.speed,
    ...(s.speedParameter !== undefined ? { speedParameter: s.speedParameter } : {}),
    ...(s.timeParameter !== undefined ? { timeParameter: s.timeParameter } : {}),
    loop: s.loop,
    ...(s.position !== undefined ? { position: [s.position[0], s.position[1]] as [number, number] } : {}),
  }));
const canonicalTransitions = (list: readonly AnimatorTransition[]): AnimatorTransition[] =>
  list.map((t) => ({
    from: t.from,
    to: t.to,
    conditions: t.conditions.map((x) => ({ parameter: x.parameter, op: x.op, ...(x.value !== undefined ? { value: x.value } : {}) })),
    duration: t.duration,
    ...(t.exitTime !== undefined ? { exitTime: t.exitTime } : {}),
    ...(t.interruption !== undefined ? { interruption: t.interruption } : {}),
  }));

export function canonicalAnimatorController(c: AnimatorController): AnimatorController {
  return {
    controllerId: c.controllerId,
    name: c.name,
    parameters: c.parameters.map((p) => ({ name: p.name, type: p.type, ...(p.default !== undefined ? { default: p.default } : {}) })),
    states: canonicalStates(c.states),
    transitions: canonicalTransitions(c.transitions),
    entry: c.entry,
    events: c.events.map((e) => ({ assetId: e.assetId, clip: e.clip, time: e.time, name: e.name })),
    // Override layers (a controller without them keeps its exact old form).
    ...(c.layers !== undefined && c.layers.length > 0
      ? {
          layers: c.layers.map((l) => ({
            name: l.name,
            mask: [...l.mask],
            weight: l.weight,
            ...(l.weightParameter !== undefined ? { weightParameter: l.weightParameter } : {}),
            states: canonicalStates(l.states),
            transitions: canonicalTransitions(l.transitions),
            entry: l.entry,
            ...withLayout(l.layout),
          })),
        }
      : {}),
    // Morph bindings (a controller without them keeps its exact old form).
    ...(c.morphs !== undefined && c.morphs.length > 0 ? { morphs: c.morphs.map((m) => ({ target: m.target, parameter: m.parameter })) } : {}),
    ...withLayout(c.layout),
  };
}

/**
 * The controllers as the game gets them — without the graph
 * editor's layout (groups, comments, fixed-node and blend-clip positions),
 * which the game never reads (and whose free text must not reach an export).
 */
export function animatorsForRuntime(list: readonly AnimatorController[]): AnimatorController[] {
  const motion = (m: AnimatorMotion): AnimatorMotion => (m.kind === 'blend1d' ? { kind: 'blend1d', parameter: m.parameter, children: m.children.map((k) => ({ threshold: k.threshold, clip: k.clip, ...(k.speed !== undefined ? { speed: k.speed } : {}) })) } : m);
  const states = (ss: readonly AnimatorState[]): AnimatorState[] => ss.map((s) => (s.motion.kind === 'blend1d' ? { ...s, motion: motion(s.motion) } : s));
  return list.map((c) => {
    const { layout: _l, ...rest } = c;
    return {
      ...rest,
      states: states(c.states),
      ...(c.layers !== undefined
        ? {
            layers: c.layers.map((l) => {
              const { layout: _ll, ...lr } = l;
              return { ...lr, states: states(l.states) };
            }),
          }
        : {}),
    };
  });
}

export function canonicalAnimators(list: readonly AnimatorController[]): AnimatorController[] {
  return [...list].sort((a, b) => (a.controllerId < b.controllerId ? -1 : a.controllerId > b.controllerId ? 1 : 0)).map(canonicalAnimatorController);
}

export function canonicalAnimatorComponent(c: AnimatorComponent): AnimatorComponent {
  return {
    controller: c.controller,
    ...(c.parameters !== undefined ? { parameters: Object.fromEntries(Object.keys(c.parameters).sort().map((k) => [k, c.parameters![k]!])) } : {}),
    ...(c.startTime !== undefined ? { startTime: c.startTime } : {}),
    ...(c.randomStart !== undefined ? { randomStart: c.randomStart } : {}),
    ...(c.lookAt !== undefined ? { lookAt: canonicalLookAt(c.lookAt) } : {}),
  };
}

/** The clips a motion plays from, in its order (none: an empty state's, a sprite's). */
export function motionClips(m: AnimatorMotion): AnimatorClipRef[] {
  switch (m.kind) {
    case 'clip':
      return [m.clip];
    case 'blend1d':
      return m.children.map((k) => k.clip);
    case 'match':
      return m.clips;
    case 'sprite':
    case 'empty':
      return [];
  }
}

/** Every model asset a controller's clips come from. */
export function animatorAssetIds(c: AnimatorController): string[] {
  return [...new Set(animatorStates(c).flatMap((s) => motionClips(s.motion).map((k) => k.assetId)))].sort();
}

/** Whether a controller has a matching state (its game reads the models' rigs). */
export function animatorMatches(c: { readonly states: readonly { readonly motion: { readonly kind: string } }[] }): boolean {
  return c.states.some((s) => s.motion.kind === 'match');
}

/** Every state of a controller, the base layer's first, then each override layer's. */
export function animatorStates(c: AnimatorController): AnimatorState[] {
  return [...c.states, ...(c.layers ?? []).flatMap((l) => l.states)];
}
