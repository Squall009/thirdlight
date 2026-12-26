/**
 * Project UI in the simulation — the scripts' view model, the
 * stack of shown UI documents and the UI events of a step.
 *
 * The runtime never draws: the game host draws the documents (DOM/CSS) from
 * what this state publishes. Scripts publish view-model values with
 * `ctx.ui.set(path, value)` and show/hide documents; the changes of each step
 * leave as a diff (`takeOutput`, coalesced by path: a later write to a path
 * replaces an earlier one, which is safe because a write replaces the whole
 * subtree under its path). UI events (a click, a submit, a focus change, a
 * custom event, a show/hide from a document's button) come back as entries of
 * the next sampled input frame (`ActionFrame.ui`), so a recorded input
 * replays them exactly; the runtime applies a frame's show/hide entries to
 * the stack before any script runs and hands every entry to scripts
 * (`ctx.ui.events()`, intent phase).
 *
 * Everything here is simulation state: two runs with the same input produce
 * the same view model and stack at every step (the step digest covers them).
 *
 * `UiState` is one such state; a game with several players has one for
 * everybody and one for each of them (player-ui.ts).
 */
import { ID_RE, isPlayerSlot, UI_INPUT_KEY_CODES, UI_INPUT_MAX_CHARS, UI_LIMITS } from '@thirdlight/project-model';
import type { RuntimeUiDocumentRow } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';

/** What a UI event is. */
// `mode` (a button's mode action: switch to the game mode named by `value`) and
// `restart` (the engine's restart of the run) are applied by
// the runtime when the frame is sampled; their `doc` may be '' (the engine's pause panel).
// `scene` (the shell's move to an entry of its scene list: `value` is the entry's index),
// applied by the runtime at the next step boundary.
// `hold` (a game shell screen whose scripts run: `value` true while it shows, false after) holds physics and the grouped scripts from that step.
// `change`, `cancel` and `key` come from a text input (its onChange, its onCancel, a key of its `keys`).
// `dragstart`, `drop` and `dragcancel` come from the pointer dragging a `draggable` widget.
export type UiEventKind = 'click' | 'submit' | 'focus' | 'custom' | 'show' | 'hide' | 'toggle' | 'mode' | 'restart' | 'scene' | 'reload' | 'load' | 'unload' | 'hold' | 'change' | 'cancel' | 'key' | 'dragstart' | 'drop' | 'dragcancel';
export const UI_EVENT_KINDS: readonly UiEventKind[] = ['click', 'submit', 'focus', 'custom', 'show', 'hide', 'toggle', 'mode', 'restart', 'scene', 'reload', 'load', 'unload', 'hold', 'change', 'cancel', 'key', 'dragstart', 'drop', 'dragcancel'];

/** Where a dropped widget came from (a `drop` event's source in the same document). */
export interface UiDragSource {
  /** The dragged widget's id. */
  readonly widget: string;
  /** The list item it was dragged from (its index), when it is in a list template. */
  readonly index?: number;
}

/** One UI event carried by an input frame (and read by scripts). */
export interface UiEventRecord {
  /**
   * click (a button's event action), submit (an input), focus (the focus moved to `widget`), custom, show, hide,
   * toggle; mode (a mode action: `value` is the mode), restart (the engine's restart), scene (the game shell's move
   * along its scene list: `value` is the entry), reload / load / unload (a scene engine action: `value` is the scene),
   * hold (a shell screen holding play); change (an input's text changed), cancel (Escape in an input, or its pad
   * keyboard closed without done), key (a key the input passes on: `value` is its code); dragstart (the pointer
   * began dragging `widget`), drop (it was let go over the drop target `widget`, `from` the dragged one), dragcancel
   * (it was let go anywhere else: `widget` is the dragged one).
   */
  readonly kind: UiEventKind;
  /** The document it happened in (show/hide/toggle: the document shown or hidden). */
  readonly doc: string;
  /** The widget it happened on ('' for none). */
  readonly widget: string;
  /** The event name (a button's or an input's event action; '' for focus, show, hide, key). */
  readonly name: string;
  /** Its value (a button action's value, an input's text, a key's code). */
  readonly value?: number | string | boolean | null;
  /** The list item it happened in (the item's index), when it came from a list template. */
  readonly index?: number;
  /** A password input's change or cancel: the text's length, never the text (there is no `value`). */
  readonly length?: number;
  /**
   * A password input's submit. As the host queues it: `true`, with the text as `value`. In an input frame (and so
   * in a recording): the text's length, with no value. As a script reads it, in that step only: `true`, with the
   * text (a replay, which never had it, reads as many `*`).
   */
  readonly secret?: true | number;
  /** A drop: the widget dragged onto `widget` (of the same document), and its list item. */
  readonly from?: UiDragSource;
  /** Whose document it happened in: the player's number, where each player has one of their own (absent: everybody's). */
  readonly player?: number;
}

/** Engine limits of UI events and the view model. */
export const MAX_FRAME_UI_EVENTS = 16;
/** The longest text an event carries (a submitted input's: an input's `maxLength` is at most this). */
export const UI_SECRET_MAX_CHARS = UI_INPUT_MAX_CHARS;
export const UI_MODEL_MAX_BYTES = 65_536;
export const UI_VALUE_MAX_TEXT = 1024;
export const UI_VALUE_MAX_ITEMS = 256;
export const UI_VALUE_MAX_KEYS = 64;
export const UI_VALUE_MAX_DEPTH = 8;
/** Documents shown at once. */
export const UI_MAX_SHOWN = 32;
/** Pending presentation commands (tween plays, focus requests) between two host frames. */
export const UI_MAX_COMMANDS = 64;

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,31}$/;
const DOC_RE = ID_RE;
const SEGMENT_RE = /^[A-Za-z0-9_-]{1,32}$/;
const hasOwn = Object.prototype.hasOwnProperty;

/** The segments of a view-model path ("hud.hp" → ["hud", "hp"]), or null when it is not one. */
export function uiPathSegments(path: unknown): string[] | null {
  if (typeof path !== 'string' || path.length < 1 || path.length > 128) return null;
  const segs = path.split('.');
  if (segs.length > UI_VALUE_MAX_DEPTH) return null;
  for (const s of segs) if (!SEGMENT_RE.test(s)) return null;
  return segs;
}

/** The value at `segs` under `root` (undefined when absent). */
export function readUiPath(root: unknown, segs: readonly string[]): unknown {
  let cur: unknown = root;
  for (const s of segs) {
    if (Array.isArray(cur)) {
      const i = /^\d+$/.test(s) ? Number(s) : -1;
      cur = i >= 0 && i < cur.length ? cur[i] : undefined;
    } else if (isPlainObject(cur)) cur = hasOwn.call(cur, s) ? cur[s] : undefined;
    else return undefined;
    if (cur === undefined) return undefined;
  }
  return cur;
}

/** A JSON copy of a value when it fits a view-model value (bounded text, lists, keys and depth), else null. */
function copyValue(v: unknown, depth: number): { ok: true; value: unknown } | { ok: false } {
  if (v === null || typeof v === 'boolean') return { ok: true, value: v };
  if (typeof v === 'number') return Number.isFinite(v) ? { ok: true, value: Object.is(v, -0) ? 0 : v } : { ok: false };
  if (typeof v === 'string') return v.length <= UI_VALUE_MAX_TEXT ? { ok: true, value: v } : { ok: false };
  if (depth >= UI_VALUE_MAX_DEPTH) return { ok: false };
  if (Array.isArray(v)) {
    if (v.length > UI_VALUE_MAX_ITEMS) return { ok: false };
    const out: unknown[] = [];
    for (const x of v) {
      const c = copyValue(x, depth + 1);
      if (!c.ok) return c;
      out.push(c.value);
    }
    return { ok: true, value: Object.freeze(out) };
  }
  if (isPlainObject(v)) {
    const keys = Object.keys(v);
    if (keys.length > UI_VALUE_MAX_KEYS) return { ok: false };
    const out: Record<string, unknown> = {};
    for (const k of keys) {
      if (!SEGMENT_RE.test(k)) return { ok: false };
      if (v[k] === undefined) continue;
      const c = copyValue(v[k], depth + 1);
      if (!c.ok) return c;
      out[k] = c.value;
    }
    return { ok: true, value: Object.freeze(out) };
  }
  return { ok: false };
}

/** Validate a frame's `ui` entries (at most 16), returning frozen copies. */
export function validateUiEvents(raw: unknown): { ok: true; events: readonly UiEventRecord[] } | { ok: false; field: string; message: string } {
  if (!Array.isArray(raw) || raw.length > MAX_FRAME_UI_EVENTS) return { ok: false, field: 'ui', message: `ui must be an array of at most ${MAX_FRAME_UI_EVENTS} UI events` };
  const out: UiEventRecord[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const c = validateUiEvent(raw[i]);
    if (!c.ok) return { ok: false, field: `ui/${i}${c.field === '' ? '' : `/${c.field}`}`, message: c.message };
    out.push(c.event);
  }
  return { ok: true, events: Object.freeze(out) };
}

/**
 * Validate one UI event (see `UiEventRecord`): as an input frame carries it, or (`queued`) as the host queues it,
 * where a password's submit holds its text (`secret: true`) that no frame ever does.
 */
export function validateUiEvent(raw: unknown, queued = false): { ok: true; event: UiEventRecord } | { ok: false; field: string; message: string } {
  if (!isPlainObject(raw)) return { ok: false, field: '', message: 'a UI event is { kind, doc, widget, name, value?, index?, length?, secret?, from? }' };
  for (const k in raw) if (hasOwn.call(raw, k) && !['kind', 'doc', 'widget', 'name', 'value', 'index', 'length', 'secret', 'from', 'player'].includes(k)) return { ok: false, field: k, message: `unknown UI event field "${k}"` };
  const secret = raw['secret'];
  if (secret !== undefined) {
    const ok = queued ? secret === true && raw['kind'] === 'submit' && typeof raw['value'] === 'string' : Number.isInteger(secret) && (secret as number) >= 0 && (secret as number) <= UI_SECRET_MAX_CHARS && raw['kind'] === 'submit' && raw['value'] === undefined;
    if (!ok) return { ok: false, field: 'secret', message: queued ? 'secret is true on a submit whose value is the text' : `secret is a submitted text's length (0-${UI_SECRET_MAX_CHARS}) on a submit with no value` };
  }
  const kind = raw['kind'];
  if (typeof kind !== 'string' || !(UI_EVENT_KINDS as readonly string[]).includes(kind)) return { ok: false, field: 'kind', message: `kind is one of ${UI_EVENT_KINDS.join(', ')}` };
  const doc = raw['doc'];
  const engine = kind === 'mode' || kind === 'restart' || kind === 'scene' || kind === 'reload' || kind === 'load' || kind === 'unload' || kind === 'hold';
  if (typeof doc !== 'string' || !(DOC_RE.test(doc) || (engine && doc === ''))) return { ok: false, field: 'doc', message: 'doc is a UI document id' };
  const widget = raw['widget'] ?? '';
  if (typeof widget !== 'string' || (widget !== '' && !NAME_RE.test(widget))) return { ok: false, field: 'widget', message: "widget is a widget id or ''" };
  const name = raw['name'] ?? '';
  if (typeof name !== 'string' || (name !== '' && !NAME_RE.test(name))) return { ok: false, field: 'name', message: "name is an event name or ''" };
  const value = raw['value'];
  if (value !== undefined && !(value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.length <= 256))) {
    return { ok: false, field: 'value', message: 'value is a number, text (≤ 256), true/false or null' };
  }
  const index = raw['index'];
  if (index !== undefined && !(typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < 65_536)) return { ok: false, field: 'index', message: 'index is a list item index' };
  // A password's change or cancel carries the length of its text, never the text.
  const length = raw['length'];
  if (length !== undefined && !((kind === 'change' || kind === 'cancel') && value === undefined && Number.isInteger(length) && (length as number) >= 0 && (length as number) <= UI_SECRET_MAX_CHARS)) {
    return { ok: false, field: 'length', message: `length is a password's text length (0-${UI_SECRET_MAX_CHARS}) on a change or cancel with no value` };
  }
  if (kind === 'key' && !(name === '' && typeof value === 'string' && UI_INPUT_KEY_CODES.includes(value))) return { ok: false, field: 'value', message: `a key event's value is one of ${UI_INPUT_KEY_CODES.join(', ')} (its name is '')` };
  // A drop names where it came from (and only a drop does).
  const from = dragSourceOf(raw['from']);
  if ((kind === 'drop') !== (from !== undefined) || from === null) return { ok: false, field: 'from', message: "from is a drop's dragged widget { widget, index? } (a drop has one, no other event does)" };
  const player = raw['player'];
  if (player !== undefined && !isPlayerSlot(player)) return { ok: false, field: 'player', message: 'player is the number of the player whose document it is' };
  const ev: UiEventRecord = Object.freeze({
    kind: kind as UiEventKind,
    doc,
    widget,
    name,
    ...(value !== undefined ? { value: Object.is(value, -0) ? 0 : (value as number | string | boolean | null) } : {}),
    ...(index !== undefined ? { index: index as number } : {}),
    ...(length !== undefined ? { length: length as number } : {}),
    ...(secret !== undefined ? { secret: secret as true | number } : {}),
    ...(from !== undefined ? { from } : {}),
    ...(player !== undefined ? { player } : {}),
  });
  return { ok: true, event: ev };
}

/** A drop's source as a frozen copy (undefined: absent; null: not one). */
function dragSourceOf(raw: unknown): UiDragSource | null | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) return null;
  for (const k in raw) if (hasOwn.call(raw, k) && k !== 'widget' && k !== 'index') return null;
  const widget = raw['widget'];
  const index = raw['index'];
  if (typeof widget !== 'string' || !NAME_RE.test(widget)) return null;
  if (index !== undefined && !(typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < 65_536)) return null;
  return Object.freeze({ widget, ...(index !== undefined ? { index } : {}) });
}

/** One shown document (bottom first when sorted by layer, then show order). */
export interface UiShownDocument {
  readonly doc: string;
  readonly layer: number;
  readonly modal: boolean;
}

/** A presentation command for the host (tweens, focus): not simulation state, delivered once. */
export type UiCommand =
  | { readonly op: 'play'; readonly doc: string; readonly tween: string; readonly widget: string }
  | { readonly op: 'focus'; readonly doc: string; readonly widget: string; readonly index?: number }
  /** Set an input's text (`ctx.ui.setText`), while it is focused too; it raises no change event. */
  | { readonly op: 'text'; readonly doc: string; readonly widget: string; readonly text: string; readonly index?: number }
  /** Fetch and decode UI texture assets ahead of use (`ctx.ui.preloadImages`). */
  | { readonly op: 'preloadImages'; readonly assets: readonly string[] };

/**
 * The view the game UI is drawn over, as the host reports it: CSS px, its
 * aspect and the device pixels per CSS px. Presentation, not simulation
 * state: it is not in the digest or a save, and a replay in another window
 * reads that window's.
 */
export interface UiView {
  readonly width: number;
  readonly height: number;
  readonly aspect: number;
  readonly pixelRatio: number;
}

/** What `ctx.ui.view()` reads before the host reported one (the editor's default play size). */
export const UI_DEFAULT_VIEW: UiView = Object.freeze({ width: 1280, height: 720, aspect: 16 / 9, pixelRatio: 1 });

/** A reported view (null: not one — sides up to the UI's px bound, a pixel ratio 0.25–16). */
export function uiViewOf(width: unknown, height: unknown, pixelRatio: unknown): UiView | null {
  const ok = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
  if (!ok(width, 1, UI_LIMITS.px) || !ok(height, 1, UI_LIMITS.px) || !ok(pixelRatio, 0.25, 16)) return null;
  return Object.freeze({ width, height, aspect: width / height, pixelRatio });
}

/**
 * What the host applies after a frame: the view-model writes in order
 * (`[path]` removes a path, `[path, value]` sets it), the shown documents
 * when they changed, the presentation commands. `reset` first clears the
 * whole view model (a new run).
 */
export interface UiOutput {
  readonly reset?: true;
  readonly set: readonly (readonly [string] | readonly [string, unknown])[];
  readonly shown?: readonly UiShownDocument[];
  readonly commands: readonly UiCommand[];
  /** What changed for one player alone, where each has something of their own (a `reset` of the whole forgets what every player had before). */
  readonly players?: readonly PlayerUiOutput[];
}

/** One player's part of the changes: their own values, everything their part of the screen shows, their commands. */
export interface PlayerUiOutput extends Omit<UiOutput, 'players'> {
  readonly slot: number;
  /** They left: nothing of theirs is left. */
  readonly gone?: true;
}

/** The committed UI state (the step digest and a late mirror read it). */
export interface UiStateView {
  readonly model: Readonly<Record<string, unknown>>;
  readonly shown: readonly UiShownDocument[];
  /** Each player's own values and everything their part of the screen shows (absent: nobody has anything of their own). */
  readonly players?: readonly { readonly slot: number; readonly model: Readonly<Record<string, unknown>>; readonly shown: readonly UiShownDocument[] }[];
}

/** The players who have something of their own to read or see (the rest have everybody's alone). */
export function withOwnUi(players: NonNullable<UiStateView['players']>): Pick<UiStateView, 'players'> {
  const some = players.filter((p) => p.shown.length > 0 || Object.keys(p.model).length > 0);
  return some.length > 0 ? { players: some } : {};
}

/** The UI state after these changes, for whoever keeps a copy of it by what the runtime hands out. */
export function applyUiOutput(view: UiStateView, out: UiOutput): UiStateView {
  const players = new Map((out.reset === true ? [] : (view.players ?? [])).map((p) => [p.slot, p] as const));
  for (const p of out.players ?? []) {
    const before = p.gone === true || p.reset === true ? undefined : players.get(p.slot);
    if (p.gone === true) players.delete(p.slot);
    else players.set(p.slot, { slot: p.slot, model: applyUiOutputToModel(before?.model ?? {}, p), shown: p.shown ?? before?.shown ?? [] });
  }
  return { model: applyUiOutputToModel(view.model, out), shown: out.shown ?? view.shown, ...withOwnUi([...players.values()].sort((a, b) => a.slot - b.slot)) };
}

/** Merge a later output into an earlier one (the host takes several steps' outputs at once). */
export function mergeUiOutput(a: UiOutput | null, b: UiOutput | null): UiOutput | null {
  if (a === null) return b;
  if (b === null) return a;
  if (b.reset === true) return b;
  const players = new Map((a.players ?? []).map((p) => [p.slot, p] as const));
  for (const p of b.players ?? []) {
    const before = players.get(p.slot);
    // Somebody new has the number, or they left: what was told of the one before is void.
    players.set(p.slot, before === undefined || p.gone === true || p.reset === true ? p : { ...mergeUiChanges(before, p), slot: p.slot });
  }
  return { ...mergeUiChanges(a, b), ...(players.size > 0 ? { players: [...players.values()] } : {}) };
}

function mergeUiChanges(a: UiOutput, b: UiOutput): UiOutput {
  const set = new Map<string, readonly [string] | readonly [string, unknown]>();
  for (const e of a.set) set.set(e[0], e);
  for (const e of b.set) {
    set.delete(e[0]);
    set.set(e[0], e);
  }
  const commands = [...a.commands, ...b.commands];
  if (commands.length > UI_MAX_COMMANDS) commands.splice(0, commands.length - UI_MAX_COMMANDS);
  const shown = b.shown ?? a.shown;
  return { ...(a.reset === true ? { reset: true as const } : {}), set: [...set.values()], ...(shown !== undefined ? { shown } : {}), commands };
}

/** What a script reaches of the project UI (`ctx.ui`), and what a frame's show/hide entries change. */
export interface UiSurface {
  set(path: unknown, value: unknown): boolean;
  clear(path: unknown): boolean;
  get(path: unknown): unknown;
  show(doc: unknown, options?: { layer?: unknown; modal?: unknown }): boolean;
  hide(doc: unknown): boolean;
  isShown(doc: unknown): boolean;
  command(op: 'play' | 'focus', doc: unknown, name: unknown, widget: unknown, index?: unknown): boolean;
  setText(doc: unknown, widget: unknown, text: unknown, index?: unknown): boolean;
  preloadImages(assetIds: unknown): boolean;
  screenView(): UiView;
  events(): readonly UiEventRecord[];
}

/** A frame's show, hide or toggle entry applied (any other changes nothing). */
export function applyShownEvent(at: Pick<UiSurface, 'show' | 'hide' | 'isShown'>, e: UiEventRecord): void {
  if (e.kind === 'show' || (e.kind === 'toggle' && !at.isShown(e.doc))) at.show(e.doc);
  else if (e.kind === 'hide' || e.kind === 'toggle') at.hide(e.doc);
}

/** A shown document with its place in the order documents were shown in. */
export interface UiShownEntry extends UiShownDocument {
  readonly serial: number;
}

/** Shown documents as the host draws them, bottom first (layer, then the order they were shown in). */
export function stackOf(entries: readonly UiShownEntry[]): readonly UiShownDocument[] {
  const sorted = [...entries].sort((a, b) => a.layer - b.layer || a.serial - b.serial);
  return Object.freeze(sorted.map((s) => Object.freeze({ doc: s.doc, layer: s.layer, modal: s.modal })));
}

/** One UI state: the values published, the documents shown, and what of both the host has not taken yet. */
export class UiState implements UiSurface {
  private readonly docs: ReadonlyMap<string, RuntimeUiDocumentRow>;
  private model: Record<string, unknown> = {};
  /** JSON text length per top-level key (the model's size without re-serializing it). */
  private readonly sizes = new Map<string, number>();
  private total = 0;
  private shownList: readonly UiShownEntry[] = [];
  private pendingSet = new Map<string, readonly [string] | readonly [string, unknown]>();
  private pendingShown = false;
  private pendingReset = false;
  private pendingCommands: UiCommand[] = [];
  private stepEvents: readonly UiEventRecord[] = Object.freeze([]);
  private shownCache: readonly UiShownDocument[] | null = null;
  private viewCache: UiStateView | null = null;
  private drawnOver: UiView = UI_DEFAULT_VIEW;
  /** Bumped on every change (the host and the digest read the view by it). */
  revision = 0;

  constructor(
    rows: readonly RuntimeUiDocumentRow[] | undefined,
    /** Counts what is shown, for the order in a layer (states whose documents are drawn together share one). */
    private readonly count: { shown: number } = { shown: 0 },
  ) {
    this.docs = new Map((rows ?? []).map((r) => [r.uiDocumentId, r] as const));
  }

  /** The project has this document. */
  hasDocument(id: string): boolean {
    return this.docs.has(id);
  }

  private touched(): void {
    this.revision += 1;
    this.viewCache = null;
  }

  /** `ctx.ui.set`: publish a value at a path (false: a bad path or value, or the 64 KiB limit). */
  set(path: unknown, value: unknown): boolean {
    const segs = uiPathSegments(path);
    if (segs === null) return false;
    const copy = copyValue(value, segs.length);
    if (!copy.ok) return false;
    const top = segs[0]!;
    // Build the new top-level entry without touching the model until it fits.
    const nextTop = segs.length === 1 ? copy.value : writeUnder(this.model[top], segs.slice(1), copy.value);
    if (nextTop === undefined) return false;
    const size = JSON.stringify(nextTop).length + top.length + 4;
    const nextTotal = this.total - (this.sizes.get(top) ?? 0) + size;
    if (nextTotal > UI_MODEL_MAX_BYTES) return false;
    this.model = { ...this.model, [top]: nextTop };
    Object.freeze(this.model);
    this.sizes.set(top, size);
    this.total = nextTotal;
    this.pend(path as string, [path as string, copy.value]);
    return true;
  }

  /** `ctx.ui.clear`: remove a path (false when it was not there). */
  clear(path: unknown): boolean {
    const segs = uiPathSegments(path);
    if (segs === null) return false;
    const top = segs[0]!;
    if (!hasOwn.call(this.model, top)) return false;
    if (segs.length === 1) {
      const next = { ...this.model };
      delete next[top];
      this.model = Object.freeze(next);
      this.total -= this.sizes.get(top) ?? 0;
      this.sizes.delete(top);
    } else {
      if (readUiPath(this.model[top], segs.slice(1)) === undefined) return false;
      const nextTop = removeUnder(this.model[top], segs.slice(1));
      const size = JSON.stringify(nextTop).length + top.length + 4;
      this.total = this.total - (this.sizes.get(top) ?? 0) + size;
      this.sizes.set(top, size);
      this.model = Object.freeze({ ...this.model, [top]: nextTop });
    }
    this.pend(path as string, [path as string]);
    return true;
  }

  private pend(path: string, entry: readonly [string] | readonly [string, unknown]): void {
    this.pendingSet.delete(path);
    this.pendingSet.set(path, entry);
    this.touched();
  }

  /** `ctx.ui.get`: the published value at a path (null when absent). */
  get(path: unknown): unknown {
    const segs = uiPathSegments(path);
    if (segs === null) return null;
    const v = readUiPath(this.model, segs);
    return v === undefined ? null : v;
  }

  /** `ctx.ui.show`: show a document (on top of its layer; again: brought to the top). */
  show(doc: unknown, options?: { layer?: unknown; modal?: unknown }): boolean {
    if (typeof doc !== 'string') return false;
    const row = this.docs.get(doc);
    if (row === undefined) return false;
    const layerIn = options?.layer;
    const layer = typeof layerIn === 'number' && Number.isInteger(layerIn) && layerIn >= -100 && layerIn <= 100 ? layerIn : row.layer;
    const modal = typeof options?.modal === 'boolean' ? options.modal : row.modal;
    const rest = this.shownList.filter((s) => s.doc !== doc);
    if (rest.length >= UI_MAX_SHOWN) return false;
    this.count.shown += 1;
    this.shownList = [...rest, { doc, layer, modal, serial: this.count.shown }];
    this.shownChanged();
    return true;
  }

  /** `ctx.ui.hide`: hide a shown document (false when it was not shown). */
  hide(doc: unknown): boolean {
    if (typeof doc !== 'string' || !this.shownList.some((s) => s.doc === doc)) return false;
    this.shownList = this.shownList.filter((s) => s.doc !== doc);
    this.shownChanged();
    return true;
  }

  isShown(doc: unknown): boolean {
    return typeof doc === 'string' && this.shownList.some((s) => s.doc === doc);
  }

  private shownChanged(): void {
    this.shownCache = null;
    this.pendingShown = true;
    this.touched();
  }

  /** The shown documents, bottom first (the same list until one is shown or hidden). */
  shown(): readonly UiShownDocument[] {
    return (this.shownCache ??= stackOf(this.shownList));
  }

  /** The shown documents with their order (the same list until one is shown or hidden). */
  entries(): readonly UiShownEntry[] {
    return this.shownList;
  }

  /** The view the host draws the UI over (`ctx.ui.view()`; false: not a view). */
  setScreenView(width: unknown, height: unknown, pixelRatio: unknown): boolean {
    const v = uiViewOf(width, height, pixelRatio);
    if (v === null) return false;
    this.drawnOver = v;
    return true;
  }

  screenView(): UiView {
    return this.drawnOver;
  }

  /**
   * `ctx.ui.play` / `ctx.ui.focus`: a presentation command for the host
   * (false: an unknown document, a bad name or list index). A focus `index`
   * names the list item the widget is in.
   */
  command(op: 'play' | 'focus', doc: unknown, name: unknown, widget: unknown, index?: unknown): boolean {
    if (typeof doc !== 'string' || !this.docs.has(doc)) return false;
    if (op === 'play') {
      if (typeof name !== 'string' || !NAME_RE.test(name)) return false;
      const w = widget === undefined || widget === null ? '' : widget;
      if (typeof w !== 'string' || (w !== '' && !NAME_RE.test(w))) return false;
      this.pushCommand({ op: 'play', doc, tween: name, widget: w });
    } else {
      if (typeof name !== 'string' || !NAME_RE.test(name)) return false;
      if (index !== undefined && index !== null && !(typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < UI_VALUE_MAX_ITEMS)) return false;
      this.pushCommand({ op: 'focus', doc, widget: name, ...(typeof index === 'number' ? { index } : {}) });
    }
    return true;
  }

  /** `ctx.ui.setText`: an input's text for the host (false: an unknown document, a bad widget id or index, not a text of at most the input limit). */
  setText(doc: unknown, widget: unknown, text: unknown, index?: unknown): boolean {
    if (typeof doc !== 'string' || !this.docs.has(doc)) return false;
    if (typeof widget !== 'string' || !NAME_RE.test(widget)) return false;
    if (typeof text !== 'string' || text.length > UI_SECRET_MAX_CHARS) return false;
    if (index !== undefined && index !== null && !(typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < UI_VALUE_MAX_ITEMS)) return false;
    this.pushCommand({ op: 'text', doc, widget, text, ...(typeof index === 'number' ? { index } : {}) });
    return true;
  }

  /** `ctx.ui.preloadImages`: ask the host to fetch and decode UI textures ahead of use (presentation only). */
  preloadImages(assetIds: unknown): boolean {
    if (!Array.isArray(assetIds) || assetIds.length > UI_LIMITS.icons) return false;
    const seen = new Set<string>();
    const unique: string[] = [];
    for (const id of assetIds) {
      if (typeof id !== 'string' || !ID_RE.test(id)) return false;
      if (!seen.has(id)) {
        seen.add(id);
        unique.push(id);
      }
    }
    if (unique.length > 0) this.pushCommand({ op: 'preloadImages', assets: Object.freeze(unique) });
    return true;
  }

  private pushCommand(c: UiCommand): void {
    this.pendingCommands.push(Object.freeze(c));
    if (this.pendingCommands.length > UI_MAX_COMMANDS) this.pendingCommands.splice(0, this.pendingCommands.length - UI_MAX_COMMANDS);
  }

  /**
   * A sampled frame's UI entries: show/hide/toggle apply to the stack now
   * (before scripts run); every entry is this step's events for scripts.
   */
  deliver(events: readonly UiEventRecord[] | undefined): void {
    if (events === undefined || events.length === 0) {
      if (this.stepEvents.length > 0) this.stepEvents = Object.freeze([]);
      return;
    }
    for (const e of events) applyShownEvent(this, e);
    this.stepEvents = events;
  }

  /** This step's UI events (from its input frame). */
  events(): readonly UiEventRecord[] {
    return this.stepEvents;
  }

  /** A new run (start, replay): an empty view model, nothing shown. */
  resetRun(): void {
    this.model = Object.freeze({});
    this.sizes.clear();
    this.total = 0;
    this.shownList = [];
    this.pendingSet = new Map();
    this.pendingCommands = [];
    this.pendingReset = true;
    this.stepEvents = Object.freeze([]);
    this.shownChanged();
  }

  /** The changes since the host last took them (null: none). */
  takeOutput(): UiOutput | null {
    if (!this.pendingReset && this.pendingSet.size === 0 && !this.pendingShown && this.pendingCommands.length === 0) return null;
    const out: UiOutput = {
      ...(this.pendingReset ? { reset: true as const } : {}),
      set: [...this.pendingSet.values()],
      ...(this.pendingShown || this.pendingReset ? { shown: this.shown() } : {}),
      commands: this.pendingCommands,
    };
    this.pendingReset = false;
    this.pendingSet = new Map();
    this.pendingShown = false;
    this.pendingCommands = [];
    return out;
  }

  /** The committed view model and shown documents. */
  view(): UiStateView {
    if (this.viewCache === null) this.viewCache = Object.freeze({ model: this.model, shown: this.shown() });
    return this.viewCache;
  }
}

/** A copy of `node` with `value` written at `segs` (undefined: the path crosses a value that is not an object/list). */
function writeUnder(node: unknown, segs: readonly string[], value: unknown): unknown {
  const [head, ...rest] = segs as [string, ...string[]];
  if (Array.isArray(node)) {
    if (!/^\d+$/.test(head)) return undefined;
    const i = Number(head);
    if (i > node.length || i >= UI_VALUE_MAX_ITEMS) return undefined;
    const child = rest.length === 0 ? value : writeUnder(node[i], rest, value);
    if (child === undefined) return undefined;
    const out = node.slice();
    out[i] = child;
    return Object.freeze(out);
  }
  if (node === undefined || node === null || isPlainObject(node)) {
    const base = isPlainObject(node) ? node : {};
    if (!hasOwn.call(base, head) && Object.keys(base).length >= UI_VALUE_MAX_KEYS) return undefined;
    const child = rest.length === 0 ? value : writeUnder(base[head], rest, value);
    if (child === undefined) return undefined;
    return Object.freeze({ ...base, [head]: child });
  }
  return undefined;
}

/** A copy of `node` without the value at `segs` (a list item is removed; the ones after it move up). */
function removeUnder(node: unknown, segs: readonly string[]): unknown {
  const [head, ...rest] = segs as [string, ...string[]];
  if (Array.isArray(node)) {
    const i = Number(head);
    const out = node.slice();
    if (rest.length === 0) out.splice(i, 1);
    else out[i] = removeUnder(node[i], rest);
    return Object.freeze(out);
  }
  if (isPlainObject(node)) {
    const out = { ...node };
    if (rest.length === 0) delete out[head];
    else out[head] = removeUnder(node[head], rest);
    return Object.freeze(out);
  }
  return node;
}

/** Apply a host-side output to a plain view model copy (the host's mirror of the scripts' values). */
export function applyUiOutputToModel(model: Readonly<Record<string, unknown>>, out: Pick<UiOutput, 'reset' | 'set'>): Record<string, unknown> {
  let m: Record<string, unknown> = out.reset === true ? {} : model;
  for (const e of out.set) {
    const segs = uiPathSegments(e[0]);
    if (segs === null) continue;
    const top = segs[0]!;
    if (e.length === 1) {
      if (segs.length === 1) {
        const n = { ...m };
        delete n[top];
        m = n;
      } else if (hasOwn.call(m, top)) m = { ...m, [top]: removeUnder(m[top], segs.slice(1)) };
    } else {
      const v = segs.length === 1 ? e[1] : writeUnder(m[top], segs.slice(1), e[1]);
      if (v !== undefined) m = { ...m, [top]: v };
    }
  }
  return m;
}
