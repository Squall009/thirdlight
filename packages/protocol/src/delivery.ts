/**
 * Delivery wire shapes: the immutable play-content locator and the bounded
 * input-exercise relay. The runtime-content manifest's identity (its
 * discriminator, build options and digests) is project-model's (`manifest.ts`).
 *
 * Pure: strict validators and constants only — no I/O, no crypto, no Node
 * built-ins.
 *
 * The backend↔editor WS input-relay events are `input.request` /
 * `input.result`. Both `/play-content/<id>/` and `GET /play/:playSessionId`
 * are served as the play shell.
 */
import { completeRosterEntry, ID_RE, INPUT_ACTIONS_BOUND, isPlayerSlot, MAX_PLAYERS, MAX_ROSTER_ENTRIES, UI_INPUT_MAX_CHARS, type RosterEntry } from '@thirdlight/project-model/limits';
import { isPlainObject } from '@thirdlight/shared';
import { MANIFEST_CONTENT_FILE_MAX_BYTES, RUNTIME_CONTENT_MANIFEST_MAX_BYTES } from '@thirdlight/project-model/limits';
import { checkField, checkShape } from './strict';
import { isContentId, isPlaySessionId, isRequestId } from './ids';
import type { SessionError } from './errors';
import { DIGEST_RE } from '@thirdlight/project-model/content-helpers';

// ---- constants ---------------------------

/**
 * The least locator lifetime from play start. While its play runs the
 * locator follows the play's own expiry (the play's activity pushes both
 * forward), so a long play-test can still fetch a scene; reads never extend it.
 */
export const PLAY_CONTENT_TTL_SECONDS = 900;
/** In-flight-read grace after a terminal play state. */
export const PLAY_CONTENT_GRACE_SECONDS = 60;
/** 32 CSPRNG bytes ⇒ 43 base64url characters. */
export const PLAY_CONTENT_ID_BYTES = 32;
/** The manifest document cap: the runtime content manifest's. */
export const PLAY_CONTENT_MANIFEST_MAX_BYTES = RUNTIME_CONTENT_MANIFEST_MAX_BYTES;
/**
 * The cap on one artifact a Play build holds in memory (what it generates:
 * the manifest's content files, scene files, compiled scripts): one content
 * file's. There is no cap on the set: the project's own files (assets,
 * instance buffers) are served from disk, never held.
 */
export const PLAY_CONTENT_ARTIFACT_MAX_BYTES = MANIFEST_CONTENT_FILE_MAX_BYTES;
/** The bounded relay frame count. */
export const INPUT_RELAY_MAX_FRAMES = 600;
/** The bounded relay body size. */
export const INPUT_RELAY_MAX_BODY_BYTES = 16_384;
/**
 * The most steps one relay covers (the last frame's
 * `stepOffset + steps`): 60 s at the default 120 Hz step, 2 minutes at 60 Hz.
 * The backend waits for the relay by this span.
 */
export const INPUT_RELAY_MAX_STEPS = 7_200;
/** The UI edges a relay frame may carry (the keys and pad buttons that drive menus). */
export const RELAY_UI_EDGES = ['up', 'down', 'left', 'right', 'submit', 'cancel', 'pause', 'west', 'north'] as const;
export type RelayUiEdge = (typeof RELAY_UI_EDGES)[number];
/** UI edges in one frame. */
export const RELAY_MAX_UI_EDGES = 8;
/** The standard gamepad layout's buttons with the one some gamepads have past it (17: a PlayStation's touchpad pressed), and its axes. */
export const RELAY_GAMEPAD_BUTTONS = 18;
export const RELAY_GAMEPAD_AXES = 4;
/** The fingers its touchpad tells apart. */
export const RELAY_GAMEPAD_TOUCHES = 2;
/** The `tl.input.result` ack timeout. */
export const INPUT_RELAY_ACK_TIMEOUT_MS = 10_000;
/** The v2 bridge message cap. */
export const BRIDGE_MESSAGE_MAX_BYTES = 65_536;
/** The `tl.load.progress` cap. */
export const BRIDGE_LOAD_PROGRESS_MAX_BYTES = 1_024;
/** The input relay body bound restated for the WS ack. */
export const INPUT_RELAY_RESULT_MAX_BYTES = 4_096;

/** The one accepted relay mode. */
export const INPUT_RELAY_MODE = 'exclusive-test' as const;

// ---- the locator path set -------------------------------------------

/** One classified locator path (relative to the preview origin). */
export type LocatorPath =
  | { kind: 'shell'; contentId: string }
  | { kind: 'manifest'; contentId: string }
  | { kind: 'game'; contentId: string }
  | { kind: 'asset'; contentId: string; assetId: string; version: number }
  | { kind: 'asset-digest'; contentId: string; digest: string }
  | { kind: 'behavior'; contentId: string; outputDigest: string }
  /** One shared script library module (`libraries/<outputDigest>.js`), imported by behaviors. */
  | { kind: 'library'; contentId: string; outputDigest: string }
  /** One scene of a v4 build (`scenes/<sceneId>.json`). */
  | { kind: 'scene'; contentId: string; sceneId: string }
  | { kind: 'invalid' };

const ASSET_ID_RE = ID_RE;

/**
 * Classify one URL path against the exact locator route set. Anything else
 * (listings, traversal, undeclared paths, other `contentId`s) is `invalid` ⇒
 * `path_rejected` — never a filesystem fallback.
 */
export function classifyLocatorPath(pathname: string): LocatorPath {
  const parts = pathname.split('/').filter((p) => p.length > 0);
  if (parts.length < 2 || parts[0] !== 'play-content') return { kind: 'invalid' };
  const contentId = parts[1] as string;
  if (!isContentId(contentId)) return { kind: 'invalid' };
  if (parts.length === 2) return { kind: 'shell', contentId };
  if (parts.length === 3 && parts[2] === 'manifest.json') return { kind: 'manifest', contentId };
  if (parts.length === 3 && parts[2] === 'game.js') return { kind: 'game', contentId };
  if (parts.length === 5 && parts[2] === 'content' && parts[3] === 'sha256') {
    const digest = parts[4] as string;
    if (!DIGEST_RE.test(digest)) return { kind: 'invalid' };
    return { kind: 'asset-digest', contentId, digest };
  }
  if (parts.length === 5 && parts[2] === 'content') {
    const assetId = parts[3] as string;
    const versionRaw = parts[4] as string;
    if (!ASSET_ID_RE.test(assetId) || !/^[0-9]+$/.test(versionRaw)) return { kind: 'invalid' };
    const version = Number(versionRaw);
    if (!Number.isInteger(version) || version < 1) return { kind: 'invalid' };
    return { kind: 'asset', contentId, assetId, version };
  }
  if (parts.length === 4 && parts[2] === 'content' && parts[3] === 'sha256') {
    return { kind: 'invalid' };
  }
  if (parts.length === 4 && parts[2] === 'scenes') {
    const file = parts[3] as string;
    if (!file.endsWith('.json')) return { kind: 'invalid' };
    const sceneId = file.slice(0, -5);
    if (!ASSET_ID_RE.test(sceneId)) return { kind: 'invalid' };
    return { kind: 'scene', contentId, sceneId };
  }
  if (parts.length === 4 && parts[2] === 'behaviors') {
    const outputDigest = parts[3] as string;
    if (!outputDigest.endsWith('.js')) return { kind: 'invalid' };
    const digest = outputDigest.slice(0, -3);
    if (!DIGEST_RE.test(digest)) return { kind: 'invalid' };
    return { kind: 'behavior', contentId, outputDigest: digest };
  }
  if (parts.length === 4 && parts[2] === 'libraries') {
    const file = parts[3] as string;
    if (!file.endsWith('.js')) return { kind: 'invalid' };
    const digest = file.slice(0, -3);
    if (!DIGEST_RE.test(digest)) return { kind: 'invalid' };
    return { kind: 'library', contentId, outputDigest: digest };
  }
  return { kind: 'invalid' };
}

/** Replace one locator value with the normative redaction token. */
export function redactContentId(text: string, contentId: string | undefined): string {
  if (contentId === undefined || contentId.length === 0) return text;
  return text.split(contentId).join('<redacted:contentId>');
}

// ---- bounded input-exercise relay -------------------------------------

export type RelayJumpPhase = 'none' | 'pressed' | 'held' | 'released';
/** What one player does in a relay frame (frame version 2: named actions and the pointer, no fixed moveX/moveY/jump channels). */
export interface RelayPart {
  /** Named input actions this step (`{ v, x?, y?, p }` each; the character reads `move` and `jump` by default). */
  actions?: Record<string, { v: number; x?: number; y?: number; p: RelayJumpPhase }>;
  /** The pointer this step (a frame without one keeps the last position and buttons). */
  pointer?: RelayPointer;
  /** A virtual standard-mapped gamepad (absent: the pad at rest). */
  gamepad?: RelayGamepad;
}

/** What a relay frame says of the other players. */
export interface RelayOthers {
  /** What each does while the frame holds, by slot (a player it does not list is at rest). */
  players?: Record<string, RelayPart>;
  /**
   * Who comes, goes or drives something, from the step after the frame's
   * first on (a `join` needs its slot alone and is then a player's at the
   * play's own machine).
   */
  roster?: RosterEntry[];
}

/** One frame of an input exercise: the first local player's own input, and the other players'. */
export interface RelayFrame extends RelayPart, RelayOthers {
  stepOffset: number;
  /**
   * Run length — the frame holds for this many steps (absent: 1).
   * Its first step has it as written; the rest see its continuation (a
   * `pressed` action is `held`, `released` is `none`; the pointer keeps its
   * place and held buttons without the movement, wheel and edges; the UI
   * edges only on the first step). Steps no frame covers are neutral.
   */
  steps?: number;
  /** UI edges on the frame's first step (drive the focused document, the pause, the shell's screens). */
  ui?: RelayUiEdge[];
  /**
   * Text typed into the focused UI text input on the frame's first step (after its pointer's click), as typing writes
   * it (1–256 characters). No frame carries it: a recording holds only the UI events the typing makes.
   */
  text?: string;
}

/**
 * A relay frame's pointer sample — x, y in [0, 1] of the view
 * (0,0 top left), dx/dy/wheel in [-10, 10], button masks 0–7 (1 left,
 * 2 right, 4 middle), over/locked booleans.
 */
export interface RelayPointer {
  x: number;
  y: number;
  dx?: number;
  dy?: number;
  wheel?: number;
  buttons?: number;
  pressed?: number;
  released?: number;
  over?: boolean;
  locked?: boolean;
}

/**
 * A virtual gamepad in the standard layout — `buttons` values
 * 0–1 by standard index (0 A/cross, 1 B/circle, 6 and 7 the triggers, 9
 * start, 12–15 the D-pad, 17 the touchpad pressed; a button is down at 0.5 or
 * more, an axis bound to one reads how far it is pressed), `axes` −1..1 (0/1 the left stick, 2/3 the
 * right; y down), `touches` where each finger on its touchpad is (0–1 from the
 * top left; the same place in the list is the same finger, so a swipe is one
 * finger in two places in frames close to each other). Missing entries are at rest.
 */
export interface RelayGamepad {
  buttons?: number[];
  axes?: number[];
  touches?: { x: number; y: number }[];
}

/** Parse a relay gamepad (null when malformed); values quantized to 1e-4. */
export function parseRelayGamepad(value: unknown): RelayGamepad | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some((k) => k !== 'buttons' && k !== 'axes' && k !== 'touches')) return null;
  const list = (raw: unknown, max: number, lo: number): number[] | null | undefined => {
    if (raw === undefined) return undefined;
    if (!Array.isArray(raw) || raw.length > max) return null;
    const out: number[] = [];
    for (const n of raw) {
      if (typeof n !== 'number' || !Number.isFinite(n) || n < lo || n > 1) return null;
      const r = Math.round(n * 1e4) / 1e4;
      out.push(r === 0 ? 0 : r);
    }
    return out;
  };
  const buttons = list(v['buttons'], RELAY_GAMEPAD_BUTTONS, 0);
  const axes = list(v['axes'], RELAY_GAMEPAD_AXES, -1);
  const touches = parseRelayTouches(v['touches']);
  if (buttons === null || axes === null || touches === null) return null;
  return { ...(buttons !== undefined ? { buttons } : {}), ...(axes !== undefined ? { axes } : {}), ...(touches !== undefined ? { touches } : {}) };
}

/** Parse the fingers on a relay gamepad's touchpad (null when malformed). */
function parseRelayTouches(raw: unknown): RelayGamepad['touches'] | null {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > RELAY_GAMEPAD_TOUCHES) return null;
  const unit = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 1;
  const out: { x: number; y: number }[] = [];
  for (const t of raw as unknown[]) {
    if (!isPlainObject(t) || Object.keys(t).length !== 2 || !unit(t['x']) || !unit(t['y'])) return null;
    out.push({ x: Math.round(t['x'] * 1e4) / 1e4, y: Math.round(t['y'] * 1e4) / 1e4 });
  }
  return out;
}

/** A relay frame's typed text (null when it is not 1–256 characters). */
export function parseRelayText(value: unknown): string | null {
  return typeof value === 'string' && value.length >= 1 && value.length <= UI_INPUT_MAX_CHARS ? value : null;
}

/** What a relay's result says of its typed text: how many characters the frames type (absent: none), never the text. */
export function relayTypedField(frames: readonly { readonly text?: string }[]): { typed?: number } {
  const typed = frames.reduce((n, f) => n + (f.text?.length ?? 0), 0);
  return typed > 0 ? { typed } : {};
}

/** Parse a relay frame's UI edges (null when malformed). */
export function parseRelayUiEdges(value: unknown): RelayUiEdge[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > RELAY_MAX_UI_EDGES) return null;
  for (const e of value) if (typeof e !== 'string' || !(RELAY_UI_EDGES as readonly string[]).includes(e)) return null;
  return [...(value as RelayUiEdge[])];
}

/**
 * Check a relay frame's `steps` against the frame before it:
 * an integer 1..INPUT_RELAY_MAX_STEPS, the frame starting at or after the
 * previous frame's end, and the whole relay ending by INPUT_RELAY_MAX_STEPS.
 * Returns the frame's end (exclusive) or a reason.
 */
export function relayFrameEnd(stepOffset: number, steps: unknown, previousEnd: number): { ok: true; end: number } | { ok: false; reason: string } {
  if (steps !== undefined && (typeof steps !== 'number' || !Number.isInteger(steps) || steps < 1 || steps > INPUT_RELAY_MAX_STEPS)) {
    return { ok: false, reason: `steps must be an integer 1–${INPUT_RELAY_MAX_STEPS}` };
  }
  if (stepOffset < previousEnd) return { ok: false, reason: `frames must not overlap: this frame starts at step ${stepOffset}, inside the run before it (which ends at ${previousEnd})` };
  const end = stepOffset + ((steps as number | undefined) ?? 1);
  if (end > INPUT_RELAY_MAX_STEPS) return { ok: false, reason: `a relay covers at most ${INPUT_RELAY_MAX_STEPS} steps (stepOffset + steps of the last frame)` };
  return { ok: true, end };
}

const RELAY_POINTER_KEYS = ['x', 'y', 'dx', 'dy', 'wheel', 'buttons', 'pressed', 'released', 'over', 'locked'];

/** Parse one relay pointer sample (null when it is malformed); x, y, dx, dy and wheel are quantized to 1e-4. */
export function parseRelayPointer(value: unknown): RelayPointer | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some((k) => !RELAY_POINTER_KEYS.includes(k))) return null;
  const unit = (n: unknown): boolean => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
  const amount = (n: unknown): boolean => n === undefined || (typeof n === 'number' && Number.isFinite(n) && n >= -10 && n <= 10);
  const mask = (n: unknown): boolean => n === undefined || (typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 7);
  const flag = (n: unknown): boolean => n === undefined || typeof n === 'boolean';
  if (!unit(v['x']) || !unit(v['y']) || !amount(v['dx']) || !amount(v['dy']) || !amount(v['wheel']) || !mask(v['buttons']) || !mask(v['pressed']) || !mask(v['released']) || !flag(v['over']) || !flag(v['locked'])) return null;
  const q = (n: number): number => {
    const r = Math.round(n * 1e4) / 1e4;
    return r === 0 ? 0 : r;
  };
  const out: RelayPointer = { x: q(v['x'] as number), y: q(v['y'] as number) };
  for (const k of ['dx', 'dy', 'wheel'] as const) if (v[k] !== undefined && q(v[k] as number) !== 0) out[k] = q(v[k] as number);
  for (const k of ['buttons', 'pressed', 'released'] as const) if (v[k] !== undefined && v[k] !== 0) out[k] = v[k] as number;
  for (const k of ['over', 'locked'] as const) if (v[k] !== undefined) out[k] = v[k] as boolean;
  return out;
}

type RelayParse<K extends string, T> = ({ ok: true } & Record<K, T>) | { ok: false; reason: string; path: string };

const RELAY_PART_FIELDS = ['actions', 'pointer', 'gamepad'];
const JUMP_SET: readonly string[] = ['none', 'pressed', 'held', 'released'];

/** Parse one player's input in a relay frame (the fields of `v` that are theirs). */
export function parseRelayPart(v: Readonly<Record<string, unknown>>): RelayParse<'part', RelayPart> {
  const part: RelayPart = {};
  if (v['actions'] !== undefined) {
    const actions = parseRelayActions(v['actions']);
    if (actions === null) return { ok: false, reason: `actions maps up to ${INPUT_ACTIONS_BOUND} action names to { v, x?, y? (numbers in [-10, 10]), p: none | pressed | held | released }`, path: '/actions' };
    part.actions = actions;
  }
  if (v['pointer'] !== undefined) {
    const pointer = parseRelayPointer(v['pointer']);
    if (pointer === null) return { ok: false, reason: 'pointer is { x, y (numbers in [0, 1]), dx?, dy?, wheel? (in [-10, 10]), buttons?, pressed?, released? (masks 0-7: 1 left, 2 right, 4 middle), over?, locked? (booleans) }', path: '/pointer' };
    part.pointer = pointer;
  }
  if (v['gamepad'] !== undefined) {
    const gamepad = parseRelayGamepad(v['gamepad']);
    if (gamepad === null) return { ok: false, reason: `gamepad is { buttons?: up to ${RELAY_GAMEPAD_BUTTONS} numbers 0-1 (standard layout), axes?: up to ${RELAY_GAMEPAD_AXES} numbers -1..1, touches?: up to ${RELAY_GAMEPAD_TOUCHES} fingers { x, y (0-1) } on its touchpad }`, path: '/gamepad' };
    part.gamepad = gamepad;
  }
  return { ok: true, part };
}

/** Parse what a relay frame says of the other players (its `players` and `roster`; the joins complete). */
export function parseRelayOthers(v: Readonly<Record<string, unknown>>): RelayParse<'others', RelayOthers> {
  const others: RelayOthers = {};
  const { players, roster } = v;
  if (players !== undefined) {
    if (!isPlainObject(players)) return { ok: false, reason: "players maps the other players' numbers to { actions?, gamepad?, pointer? }", path: '/players' };
    others.players = {};
    for (const [slot, raw] of Object.entries(players)) {
      const path = `/players/${slot.slice(0, 8)}`;
      if (!isPlayerSlot(Number(slot)) || String(Number(slot)) !== slot) return { ok: false, reason: `players is keyed by the players' numbers (1-${MAX_PLAYERS})`, path };
      if (!isPlainObject(raw) || Object.keys(raw).some((k) => !RELAY_PART_FIELDS.includes(k))) return { ok: false, reason: "a player's input is { actions?, gamepad?, pointer? }", path };
      const part = parseRelayPart(raw);
      if (!part.ok) return { ...part, path: `${path}${part.path}` };
      others.players[slot] = part.part;
    }
  }
  if (roster !== undefined) {
    if (!Array.isArray(roster) || roster.length < 1 || roster.length > MAX_ROSTER_ENTRIES) return { ok: false, reason: `roster is 1-${MAX_ROSTER_ENTRIES} of { op: "join", slot, name? }, { op: "leave", slot } and { op: "drive", slot, entityId }`, path: '/roster' };
    others.roster = [];
    for (let i = 0; i < roster.length; i += 1) {
      const e = completeRosterEntry(roster[i]);
      if (!e.ok) return { ok: false, reason: e.message, path: `/roster/${i}${e.field === '' ? '' : `/${e.field}`}` };
      others.roster.push(e.entry);
    }
  }
  return { ok: true, others };
}

/** Parse a relay part's named actions (null when malformed). */
function parseRelayActions(value: unknown): NonNullable<RelayPart['actions']> | null {
  if (!isPlainObject(value) || Object.keys(value).length > INPUT_ACTIONS_BOUND) return null;
  const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= -10 && x <= 10;
  const optional = (x: unknown): x is number | undefined => x === undefined || num(x);
  const actions: NonNullable<RelayPart['actions']> = {};
  for (const [name, a] of Object.entries(value)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(name) || !isPlainObject(a) || Object.keys(a).some((k) => !['v', 'x', 'y', 'p'].includes(k))) return null;
    const { v, x, y, p } = a;
    if (!num(v) || !optional(x) || !optional(y) || typeof p !== 'string' || !JUMP_SET.includes(p)) return null;
    actions[name] = { v, ...(x !== undefined ? { x } : {}), ...(y !== undefined ? { y } : {}), p: p as RelayJumpPhase };
  }
  return actions;
}

export interface InputRelayRequest {
  mode: 'exclusive-test';
  frames: readonly RelayFrame[];
  /** Restart the game first (the replay); the frames begin at the new run's first step. */
  restart?: boolean;
  /** Hold the game right after the last step, until the next exercise (which begins at exactly the next step). */
  hold?: boolean;
}

const RELAY_FRAME_FIELDS = new Map<string, string>([
  ['stepOffset', 'integer 0..2^53-1'],
  ['actions', 'optional: { <action name>: { v, x?, y?, p } } (named actions)'],
  ['pointer', 'optional: { x, y (0-1 of the view), dx?, dy?, wheel?, buttons?, pressed?, released? (masks: 1 left, 2 right, 4 middle), over?, locked? }'],
  ['steps', `optional: integer 1–${INPUT_RELAY_MAX_STEPS}, the frame holds for this many steps`],
  ['gamepad', 'optional: { buttons?: [0-1 ×≤18], axes?: [-1..1 ×≤4], touches?: [{ x, y (0-1) } ×≤2] } a virtual standard gamepad'],
  ['ui', 'optional: 1-8 of up | down | left | right | submit | cancel | pause'],
  ['text', `optional: 1-${UI_INPUT_MAX_CHARS} characters typed into the focused UI text input`],
  ['players', "optional: { <player's number>: { actions?, gamepad?, pointer? } } what the other players do"],
  ['roster', 'optional: [{ op: "join", slot, name? } | { op: "leave", slot } | { op: "drive", slot, entityId }] who comes, goes or drives something'],
]);
const RELAY_BODY_FIELDS = new Map<string, string>([
  ['mode', '"exclusive-test"'],
  ['frames', '1–600 ascending step-indexed frames'],
  ['restart', 'optional boolean: restart the game first; the frames begin at the new run\'s first step'],
  ['hold', 'optional boolean: hold the game right after the last step until the next exercise, which begins at exactly the next step'],
]);
const MAX_STEP_OFFSET = 2 ** 53 - 1;

/**
 * Strict parse of one relay body. Applies the relay bounds: exactly the
 * accepted mode, 1–600 frames, strictly ascending `stepOffset` with no
 * duplicates, named actions and the pointer only (frame version 2 has no
 * moveX/moveY/jump), and a body ≤ 16 384 bytes.
 */
export function parseInputRelayRequest(
  value: unknown,
): { ok: true; request: InputRelayRequest } | { ok: false; error: SessionError } {
  const shape = checkShape(value, '', RELAY_BODY_FIELDS, ['mode', 'frames']);
  if (!shape.ok) return { ok: false, error: shape.error };
  const modeField = checkField(shape.value, 'mode', '', '"exclusive-test"', (v) =>
    v === INPUT_RELAY_MODE ? null : { problem: `mode must be exactly "${INPUT_RELAY_MODE}"`, kind: 'value' },
  );
  if (!modeField.ok) return { ok: false, error: modeField.error };
  const framesRaw = shape.value.frames;
  if (!Array.isArray(framesRaw)) {
    return {
      ok: false,
      error: { code: 'field_type', cls: 'validation', message: 'frames must be an array', path: '/frames', found: typeof framesRaw, expected: 'array of 1–600 frames' },
    };
  }
  if (framesRaw.length < 1 || framesRaw.length > INPUT_RELAY_MAX_FRAMES) {
    return {
      ok: false,
      error: {
        code: 'input_relay_limits_exceeded',
        cls: 'validation',
        message: `frames must contain 1–${INPUT_RELAY_MAX_FRAMES} entries (found ${framesRaw.length})`,
        path: '/frames',
        limit: 'frames',
        current: framesRaw.length,
        max: INPUT_RELAY_MAX_FRAMES,
      },
    };
  }
  const frames: RelayFrame[] = [];
  let previous = -1;
  let previousEnd = 0;
  for (let i = 0; i < framesRaw.length; i += 1) {
    const entry = framesRaw[i];
    const frameShape = checkShape(entry, `/frames/${i}`, RELAY_FRAME_FIELDS, ['stepOffset']);
    if (!frameShape.ok) return { ok: false, error: frameShape.error };
    const offset = checkField(frameShape.value, 'stepOffset', `/frames/${i}`, 'integer 0..2^53-1', (v) =>
      typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_STEP_OFFSET
        ? null
        : { problem: 'stepOffset must be an integer ≥ 0', kind: 'value' },
    );
    if (!offset.ok) return { ok: false, error: offset.error };
    const stepOffset = offset.value as number;
    if (stepOffset <= previous) {
      return {
        ok: false,
        error: {
          code: 'field_value',
          cls: 'validation',
          message: 'frames must be strictly ascending by stepOffset with no duplicates',
          path: `/frames/${i}/stepOffset`,
          found: String(stepOffset),
          expected: `> ${previous}`,
        },
      };
    }
    previous = stepOffset;
    // Run length, no overlap, the relay's span bounded.
    const rawSteps = (frameShape.value as Record<string, unknown>)['steps'];
    const span = relayFrameEnd(stepOffset, rawSteps, previousEnd);
    if (!span.ok) {
      return {
        ok: false,
        error: span.reason.startsWith('a relay covers')
          ? { code: 'input_relay_limits_exceeded', cls: 'validation', message: span.reason, path: `/frames/${i}`, limit: 'steps', current: stepOffset + (typeof rawSteps === 'number' ? rawSteps : 1), max: INPUT_RELAY_MAX_STEPS }
          : { code: 'field_value', cls: 'validation', message: span.reason, path: `/frames/${i}/${span.reason.startsWith('steps') ? 'steps' : 'stepOffset'}` },
      };
    }
    previousEnd = span.end;
    const rawUi = (frameShape.value as Record<string, unknown>)['ui'];
    let ui: RelayUiEdge[] | undefined;
    if (rawUi !== undefined) {
      const u = parseRelayUiEdges(rawUi);
      if (u === null) return { ok: false, error: { code: 'field_value', cls: 'validation', message: `ui is 1-${RELAY_MAX_UI_EDGES} of ${RELAY_UI_EDGES.join(' | ')}`, path: `/frames/${i}/ui` } };
      ui = u;
    }
    const rawText = (frameShape.value as Record<string, unknown>)['text'];
    if (rawText !== undefined && parseRelayText(rawText) === null) return { ok: false, error: { code: 'field_value', cls: 'validation', message: `text is 1-${UI_INPUT_MAX_CHARS} characters typed into the focused UI text input`, path: `/frames/${i}/text` } };
    const own = parseRelayPart(frameShape.value as Record<string, unknown>);
    if (!own.ok) return { ok: false, error: { code: 'field_value', cls: 'validation', message: own.reason, path: `/frames/${i}${own.path}` } };
    const others = parseRelayOthers(frameShape.value as Record<string, unknown>);
    if (!others.ok) return { ok: false, error: { code: 'field_value', cls: 'validation', message: others.reason, path: `/frames/${i}${others.path}` } };
    frames.push({
      stepOffset,
      ...(typeof rawSteps === 'number' && rawSteps !== 1 ? { steps: rawSteps } : {}),
      ...own.part,
      ...(ui !== undefined ? { ui } : {}),
      ...(rawText !== undefined ? { text: rawText as string } : {}),
      ...others.others,
    });
  }
  const bodyBytes = new TextEncoder().encode(JSON.stringify({ mode: INPUT_RELAY_MODE, frames })).length;
  if (bodyBytes > INPUT_RELAY_MAX_BODY_BYTES) {
    return {
      ok: false,
      error: {
        code: 'input_relay_limits_exceeded',
        cls: 'validation',
        message: `the relay body exceeds the ${INPUT_RELAY_MAX_BODY_BYTES}-byte bound`,
        limit: 'body_bytes',
        current: bodyBytes,
        max: INPUT_RELAY_MAX_BODY_BYTES,
      },
    };
  }
  const restart = (shape.value as Record<string, unknown>)['restart'];
  if (restart !== undefined && typeof restart !== 'boolean') {
    return { ok: false, error: { code: 'field_type', cls: 'validation', message: 'restart must be true or false', path: '/restart', found: typeof restart, expected: 'boolean' } };
  }
  const hold = (shape.value as Record<string, unknown>)['hold'];
  if (hold !== undefined && typeof hold !== 'boolean') {
    return { ok: false, error: { code: 'field_type', cls: 'validation', message: 'hold must be true or false', path: '/hold', found: typeof hold, expected: 'boolean' } };
  }
  return { ok: true, request: { mode: INPUT_RELAY_MODE, frames, ...(restart === true ? { restart: true } : {}), ...(hold === true ? { hold: true } : {}) } };
}

/** The relay result shape (built by the backend). */
export interface InputRelayResultDoc {
  ok: true;
  mode: 'exclusive-test';
  playSessionId: string;
  snapshotId: string;
  buildId: string;
  appliedFromStep: number;
  appliedToStep: number;
  /** Characters the frames typed into UI text inputs (absent: none; never the text). */
  typed?: number;
  inputMode: 'test';
  clearedAt: string;
}

// ---- the `tl.input.result` bridge/payload ack ------------------

/**
 * Validate one preview → editor `tl.input.result` payload (the backend relays
 * it as the WS `input.result` event). Bounded: `appliedFromStep`/`appliedToStep`
 * are integers and the pair is ordered.
 */
export function validateInputRelayResult(value: unknown): { ok: true } | { ok: false; reason: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ok: false, reason: 'must be an object' };
  const m = value as Record<string, unknown>;
  if (!isPlaySessionId(m['playSessionId'])) return { ok: false, reason: 'playSessionId must be play- + 32 hex' };
  if (!isRequestId(m['requestId'])) return { ok: false, reason: 'requestId must be req- + 32 hex' };
  if (typeof m['ok'] !== 'boolean') return { ok: false, reason: 'ok must be a boolean' };
  if (m['ok'] === true) {
    const from = m['appliedFromStep'];
    const to = m['appliedToStep'];
    if (typeof from !== 'number' || !Number.isInteger(from) || from < 0) return { ok: false, reason: 'appliedFromStep must be an integer ≥ 0' };
    if (typeof to !== 'number' || !Number.isInteger(to) || to < from) return { ok: false, reason: 'appliedToStep must be an integer ≥ appliedFromStep' };
  } else {
    const error = m['error'];
    if (typeof error !== 'object' || error === null || Array.isArray(error)) return { ok: false, reason: 'error is required when ok is false' };
    const code = (error as Record<string, unknown>)['code'];
    if (typeof code !== 'string' || code.length < 1 || code.length > 128) return { ok: false, reason: 'error.code must be a 1–128 char string' };
  }
  return { ok: true };
}
