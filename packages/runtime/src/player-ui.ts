/**
 * The project UI of a game with several players: what is everybody's, and
 * what is one player's alone.
 *
 * What a script publishes and shows is everybody's, unless the script is on a
 * player's character (or on anything under it): then it is that player's
 * alone, so a character's scripts fill the HUD of whoever plays it and need no
 * word about who that is. Where a player has no value of their own they see
 * everybody's. A value set for everybody takes the place of what any of them
 * had there: whoever set a value last is whom it is read from, as in a game
 * for one player.
 *
 * Only a document that each player has in their own part of the screen
 * (`perPlayer`) can be shown to one of them. Every other one is there once: a
 * character's script that opens a conversation opens it for all.
 *
 * A game without player settings has everybody's state and nothing else.
 */
import { isPlainObject } from '@thirdlight/shared';
import type { RuntimeUiDocumentRow } from '@thirdlight/project-model';

import type { BehaviorPlayerUi } from './types-players';
import { createUiControl } from './ui-control';
import { applyShownEvent, readUiPath, stackOf, uiPathSegments, UiState, uiViewOf, withOwnUi, type PlayerUiOutput, type HeardUiEvent, type UiEventRecord, type UiOutput, type UiShownDocument, type UiStateView, type UiSurface, type UiView } from './ui';

/** What the UI knows of the players. */
export interface UiPlayers {
  /** Everybody in the game, by slot (a new list whenever somebody came or went). */
  readonly list: readonly { readonly slot: number; readonly id: string }[];
  /** The slots of those at this machine, the first player's first. */
  here(): readonly number[];
  /** The player whose character's script runs now (null: a character nobody plays; undefined: any other script, or none). */
  calling(): number | null | undefined;
}

type Model = Readonly<Record<string, unknown>>;
const hasOwn = Object.prototype.hasOwnProperty;
const NOTHING: readonly never[] = Object.freeze([]);
const NO_CHANGE: UiOutput = Object.freeze({ set: NOTHING, commands: NOTHING });

/** `over` with what only `under` has beside it, at every depth (a list is one value). */
function withMissing(over: unknown, under: unknown): unknown {
  if (!isPlainObject(over) || !isPlainObject(under)) return over;
  let out: Record<string, unknown> | null = null;
  for (const k of Object.keys(under)) {
    const v = hasOwn.call(over, k) ? withMissing(over[k], under[k]) : under[k];
    if (v !== over[k]) (out ??= { ...over })[k] = v;
  }
  return out === null ? over : Object.freeze(out);
}

/** The value at a path of the first of these view models that has one (undefined: none has). */
export function readUiOver(models: Iterable<Model>, segs: readonly string[]): unknown {
  let found: unknown;
  for (const m of models) {
    const v = readUiPath(m, segs);
    if (v === undefined) continue;
    found = found === undefined ? v : withMissing(found, v);
    if (!isPlainObject(found)) break;
  }
  return found;
}

/** A path goes through a list of this view model. */
function throughList(model: Model, segs: readonly string[]): boolean {
  let at: unknown = model;
  for (const s of segs) {
    if (Array.isArray(at)) return true;
    at = isPlainObject(at) && hasOwn.call(at, s) ? at[s] : undefined;
    if (at === undefined) return false;
  }
  return false;
}

/** The UI of somebody who is not in the game (any more): nothing is there, nothing changes. */
const NOBODYS: UiSurface = Object.freeze({
  set: () => false,
  clear: () => false,
  get: () => null,
  show: () => false,
  hide: () => false,
  isShown: () => false,
  command: () => false,
  setText: () => false,
  preloadImages: () => false,
  screenView: () => uiViewOf(1, 1, 1)!,
  events: () => NOTHING,
});

/** One player's: their own values and documents over everybody's. */
class PlayerUi implements UiSurface {
  readonly state: UiState;
  /** Shown to everybody, but this player's script hid it. */
  private readonly hidden = new Set<string>();
  private readonly seen: { all: unknown; own: unknown; hidden: number; list: readonly UiShownDocument[]; told: readonly UiShownDocument[] | null } = { all: null, own: null, hidden: -1, list: NOTHING, told: null };
  private hides = 0;
  private drawnOver: UiView | null = null;
  private heard: { of: readonly HeardUiEvent[]; mine: readonly HeardUiEvent[] } = { of: NOTHING, mine: NOTHING };

  constructor(
    private readonly game: GameUi,
    readonly slot: number,
    readonly id: string,
    rows: readonly RuntimeUiDocumentRow[] | undefined,
    count: { shown: number },
  ) {
    this.state = new UiState(rows, count);
    this.state.resetRun();
  }

  set(path: unknown, value: unknown): boolean {
    return this.state.set(path, value);
  }

  clear(path: unknown): boolean {
    return this.state.clear(path);
  }

  get(path: unknown): unknown {
    const segs = uiPathSegments(path);
    return segs === null ? null : (readUiOver([this.model, this.game.all.view().model], segs) ?? null);
  }

  get model(): Model {
    return this.state.view().model;
  }

  /** Everybody got a value at this path: what this player had there goes (in a list of theirs, whose other items stay where they are, it is taken over). */
  takeOver(path: string, segs: readonly string[], value: unknown): void {
    if (throughList(this.model, segs)) this.state.set(path, value);
    else this.state.clear(path);
  }

  show(doc: unknown, options?: { layer?: unknown; modal?: unknown }): boolean {
    if (!this.game.perPlayer(doc)) return this.game.show(doc, options);
    return this.state.show(doc, options);
  }

  hide(doc: unknown): boolean {
    if (!this.game.perPlayer(doc)) return this.game.hide(doc);
    const was = this.isShown(doc);
    this.state.hide(doc);
    if (this.game.all.isShown(doc) && !this.hidden.has(doc as string)) {
      this.hidden.add(doc as string);
      this.hides += 1;
    }
    return was;
  }

  /** Everybody was shown a document, or it was hidden for everybody: nothing this player's script said of it holds. */
  forgetShown(doc: string): void {
    this.state.hide(doc);
    if (this.hidden.delete(doc)) this.hides += 1;
  }

  isShown(doc: unknown): boolean {
    if (!this.game.perPlayer(doc)) return this.game.all.isShown(doc);
    return this.state.isShown(doc) || (this.game.all.isShown(doc) && !this.hidden.has(doc as string));
  }

  /** Everything this player's part of the screen shows, bottom first (the same list until it changes). */
  shown(): readonly UiShownDocument[] {
    const { seen, state, hides } = this;
    const { all } = this.game;
    if (seen.all === all.entries() && seen.own === state.entries() && seen.hidden === hides) return seen.list;
    const list = stackOf([...all.entries().filter((e) => this.game.perPlayer(e.doc) && !this.hidden.has(e.doc) && !state.isShown(e.doc)), ...state.entries()]);
    Object.assign(seen, { all: all.entries(), own: state.entries(), hidden: hides });
    if (JSON.stringify(list) !== JSON.stringify(seen.list)) seen.list = list;
    return seen.list;
  }

  command(op: 'play' | 'focus', doc: unknown, name: unknown, widget: unknown, index?: unknown): boolean {
    return (this.game.perPlayer(doc) ? this.state : this.game.all).command(op, doc, name, widget, index);
  }

  setText(doc: unknown, widget: unknown, text: unknown, index?: unknown): boolean {
    return (this.game.perPlayer(doc) ? this.state : this.game.all).setText(doc, widget, text, index);
  }

  preloadImages(assetIds: unknown): boolean {
    return this.game.all.preloadImages(assetIds);
  }

  setScreenView(v: UiView): void {
    this.drawnOver = v;
  }

  screenView(): UiView {
    return this.drawnOver ?? this.game.screenView();
  }

  /** The step's events but those of other players' own documents. */
  events(): readonly HeardUiEvent[] {
    const of = this.game.events();
    if (this.heard.of !== of) {
      const others = (e: HeardUiEvent): boolean => e.own === true && e.player !== this.slot;
      this.heard = { of, mine: of.some(others) ? Object.freeze(of.filter((e) => !others(e))) : of };
    }
    return this.heard.mine;
  }

  resetRun(): void {
    this.state.resetRun();
    this.hidden.clear();
    this.hides += 1;
    this.seen.told = null;
  }

  takeOutput(): PlayerUiOutput | null {
    const own = this.state.takeOutput();
    const shown = this.shown();
    if (own === null && shown === this.seen.told) return null;
    const tell = shown !== this.seen.told || own?.reset === true;
    this.seen.told = shown;
    return { slot: this.slot, ...(own?.reset === true ? { reset: true as const } : {}), set: own?.set ?? NOTHING, ...(tell ? { shown } : {}), commands: own?.commands ?? NOTHING };
  }
}

/** The project UI of a running game (one per runtime): everybody's, and each player's own. */
export class GameUi implements UiSurface {
  /** Everybody's. */
  readonly all: UiState;
  private readonly own = new Map<number, PlayerUi>();
  private readonly handles = new Map<number, BehaviorPlayerUi>();
  private list: unknown = null;
  /** The numbers of those who left since the host last asked. */
  private readonly gone = new Set<number>();
  private readonly count = { shown: 0 };
  private readonly perPlayerDocs: ReadonlySet<unknown>;
  private stepEvents: readonly HeardUiEvent[] = NOTHING;

  constructor(
    private readonly rows: readonly RuntimeUiDocumentRow[] | undefined,
    /** Who plays (null: a game without player settings). */
    private readonly players: UiPlayers | null,
  ) {
    this.all = new UiState(rows, this.count);
    this.perPlayerDocs = new Set(players === null ? [] : (rows ?? []).filter((r) => r.perPlayer === true).map((r) => r.uiDocumentId));
  }

  /** Each player has this document in their own part of the screen. */
  perPlayer(doc: unknown): boolean {
    return this.perPlayerDocs.has(doc);
  }

  hasDocument(id: string): boolean {
    return this.all.hasDocument(id);
  }

  /** The players' own, by slot, for those in the game now. */
  private each(): Iterable<PlayerUi> {
    const list = this.players?.list ?? NOTHING;
    if (list !== this.list) {
      this.list = list;
      for (const [slot, p] of [...this.own]) {
        if (list.some((s) => s.slot === slot && s.id === p.id)) continue;
        this.own.delete(slot);
        this.gone.add(slot);
      }
      const known = [...this.own];
      this.own.clear();
      for (const { slot, id } of list) this.own.set(slot, known.find(([s]) => s === slot)?.[1] ?? new PlayerUi(this, slot, id, this.rows, this.count));
    }
    return this.own.values();
  }

  /** These players left the game: whoever gets their numbers begins from nothing. */
  forget(slots: ReadonlySet<number>): void {
    for (const slot of slots) if (this.own.delete(slot)) this.gone.add(slot);
    this.list = null;
  }

  /** One player's (null: they are not in the game). */
  private playerOf(slot: number): PlayerUi | null {
    this.each();
    return this.own.get(slot) ?? null;
  }

  /** What the script that runs now means by `ctx.ui`. (A character that nobody plays, whose player left say, has nobody to tell.) */
  mine(): UiSurface {
    const slot = this.players?.calling();
    return slot === undefined ? this : ((slot === null ? null : this.playerOf(slot)) ?? NOBODYS);
  }

  /** A player's as scripts read it (`player.ui`): everybody's in a game without player settings, whose one player is everybody. */
  controlOf(slot: number): BehaviorPlayerUi {
    let c = this.handles.get(slot);
    if (c === undefined) {
      const { events: _events, event: _event, ...rest } = createUiControl(() => (this.players === null ? this : (this.playerOf(slot) ?? NOBODYS)), 'intent');
      this.handles.set(slot, (c = Object.freeze(rest)));
    }
    return c;
  }

  // ---- for everybody ------------------------------------------------------------------

  set(path: unknown, value: unknown): boolean {
    if (!this.all.set(path, value)) return false;
    const segs = uiPathSegments(path)!;
    for (const p of this.each()) p.takeOver(path as string, segs, value);
    return true;
  }

  clear(path: unknown): boolean {
    let was = this.all.clear(path);
    for (const p of this.each()) was = p.clear(path) || was;
    return was;
  }

  get(path: unknown): unknown {
    const segs = uiPathSegments(path);
    if (segs === null) return null;
    // The first player's, else the next one's who has a value there.
    const first = this.players?.here()[0];
    const own = [...this.each()].sort((a, b) => Number(b.slot === first) - Number(a.slot === first));
    return readUiOver([...own.map((p) => p.model), this.all.view().model], segs) ?? null;
  }

  show(doc: unknown, options?: { layer?: unknown; modal?: unknown }): boolean {
    if (!this.all.show(doc, options)) return false;
    if (this.perPlayer(doc)) for (const p of this.each()) p.forgetShown(doc as string);
    return true;
  }

  hide(doc: unknown): boolean {
    const was = this.isShown(doc);
    this.all.hide(doc);
    if (this.perPlayer(doc)) for (const p of this.each()) p.forgetShown(doc as string);
    return was;
  }

  /** Shown to everybody, or to any of them. */
  isShown(doc: unknown): boolean {
    return this.all.isShown(doc) || (this.perPlayer(doc) && [...this.each()].some((p) => p.isShown(doc)));
  }

  command(op: 'play' | 'focus', doc: unknown, name: unknown, widget: unknown, index?: unknown): boolean {
    return this.all.command(op, doc, name, widget, index);
  }

  setText(doc: unknown, widget: unknown, text: unknown, index?: unknown): boolean {
    return this.all.setText(doc, widget, text, index);
  }

  preloadImages(assetIds: unknown): boolean {
    return this.all.preloadImages(assetIds);
  }

  screenView(): UiView {
    return this.all.screenView();
  }

  /** The view everybody's documents are drawn over, or one player's part of it (false: not a view, or nobody has that number). */
  setScreenView(width: unknown, height: unknown, pixelRatio: unknown, slot?: number): boolean {
    if (slot === undefined) return this.all.setScreenView(width, height, pixelRatio);
    const v = uiViewOf(width, height, pixelRatio);
    const p = this.playerOf(slot);
    if (v === null || p === null) return false;
    p.setScreenView(v);
    return true;
  }

  // ---- the step and the host --------------------------------------------------------------

  /**
   * A sampled frame's UI entries: show, hide and toggle take effect now, before the scripts run (for one player what
   * they did in their own part of the screen); every entry is this step's event for scripts. Whose none says is
   * `player`'s, the first one here.
   */
  deliver(events: readonly UiEventRecord[] | undefined, player = 1): void {
    this.stepEvents = events === undefined || events.length === 0 ? NOTHING : Object.freeze(events.map((e) => Object.freeze({ player, ...e })));
    for (const e of this.stepEvents) applyShownEvent(e.own === true ? (this.playerOf(e.player) ?? NOBODYS) : this, e);
  }

  /** A player at another machine of an online game did something in this step: this server's scripts read it too. */
  hear(event: UiEventRecord, player: number): void {
    this.stepEvents = Object.freeze([...this.stepEvents, Object.freeze({ ...event, player })]);
  }

  events(): readonly HeardUiEvent[] {
    return this.stepEvents;
  }

  /** A new run: nothing published, nothing shown. */
  resetRun(): void {
    this.all.resetRun();
    for (const p of this.each()) p.resetRun();
    this.gone.clear();
    this.stepEvents = NOTHING;
  }

  /** The changes since the host last took them (null: none). */
  takeOutput(): UiOutput | null {
    const all = this.all.takeOutput();
    const players = [...this.each()].map((p) => p.takeOutput()).filter((p) => p !== null);
    // (Somebody new with the number of one who left begins from nothing.)
    const left = [...this.gone].filter((slot) => !this.own.has(slot)).map((slot): PlayerUiOutput => ({ slot, gone: true, set: NOTHING, commands: NOTHING }));
    this.gone.clear();
    return left.length + players.length === 0 ? all : { ...(all ?? NO_CHANGE), players: [...left, ...players] };
  }

  /** The committed values and shown documents. */
  view(): UiStateView {
    const { players } = withOwnUi([...this.each()].map((p) => ({ slot: p.slot, model: p.model, shown: p.shown() })));
    return players === undefined ? this.all.view() : { ...this.all.view(), players };
  }
}
