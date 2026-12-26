/**
 * The project UI of several players at one machine: a layer over the whole
 * screen for the documents that are there once, and one in each player's part
 * of it for those each of them has (a document's `perPlayer`).
 *
 * To the host it is one layer. A player's part reads that player's own values
 * before everybody's; what they press in it is theirs, and while it has the
 * focus it takes their menu buttons alone, so one of them can look through
 * their bag while the others play on. The documents over the whole screen
 * (a menu, a conversation) are everybody's: whoever presses drives them, and
 * they go before any player's own.
 *
 * In a player's part their own character stands for the one of any other
 * player that a document names, as it does in their view's cameras: a health
 * bar made for one player's character is each player's own.
 */
import { applyUiOutput, readUiOver, type PlayerUiOutput, type PlayerView, type UiOutput, type UiShownDocument, type UiStateView, type UiView } from '@thirdlight/runtime';

import { styleNode, type HostDomNode, type UiEdges } from './dom';
import type { PagePart } from './picture-stage';
import type { UiHitTarget } from './ui-hit';
import { createUiLayer, hitUiTargets, type UiElementObservation, type UiLayer, type UiLayerDeps, type UiLayerObservation, type UiProjector } from './ui-layer';

/** A player's part of the screen. */
export interface UiSeat {
  /** Whose it is (null: nobody plays at this machine, and the whole screen is the next one's). */
  readonly slot: number | null;
  /** The view whose picture lies there. */
  readonly view: string;
  /** Where it is on the page (CSS px). */
  readonly part: PagePart;
}

/** What differs from one player to the next, by their number. */
type SeatDeps = Pick<UiLayerDeps, 'glyph' | 'padInUse' | 'holdPad' | 'padGlyph' | 'setActiveMaps'>;

export interface PlayerUiDeps {
  /** The documents each player has in their own part. */
  readonly perPlayer: ReadonlySet<string>;
  /** Everybody in the game, by number. */
  readonly players: () => readonly PlayerView[];
  /** The parts the screen has now, in the players' order (the same list until one changes). */
  readonly seats: () => readonly UiSeat[];
  /** The page's size (CSS px). */
  readonly page: () => { readonly width: number; readonly height: number };
  /** One player's device, input maps and button pictures. */
  readonly of: (slot: number) => SeatDeps;
}

/** Project a world target through a view's camera (`UiProjector`; the view's picture, in fractions of the page). */
export type ViewProjector = (target: Parameters<UiProjector>[0], out: number[], view?: string) => boolean;

/** `UiLayer` for the host of a game with several players. */
export type PlayerUiLayer = Omit<UiLayer, 'updateAnchors'> & { updateAnchors(project: ViewProjector): void };

type Model = Readonly<Record<string, unknown>>;
type Flow = Readonly<Record<string, unknown>>;

interface Seat {
  at: UiSeat;
  readonly box: HostDomNode;
  readonly layer: UiLayer;
  /** What it reads its values from, the first that has one. */
  models: readonly Model[];
  shown: readonly UiShownDocument[];
}

const NOTHING: readonly never[] = Object.freeze([]);
const boxCss = (p: PagePart): string => `position:absolute;left:${p.left}px;top:${p.top}px;width:${p.width}px;height:${p.height}px;overflow:hidden;pointer-events:none;`;

class Layers implements PlayerUiLayer {
  /** What is there once. */
  private readonly whole: UiLayer;
  /** Under it: the players' parts. */
  private readonly parts: HostDomNode;
  private seats: Seat[] = [];
  private seatsSeen: readonly UiSeat[] | null = null;
  private ui: UiStateView = { model: {}, shown: [] };
  /** The models the documents over the whole screen read: the players' own at this machine, the others', everybody's. */
  private models: readonly Model[] = [];
  private hud: readonly string[] = [];
  /** Where a relayed pointer went down. */
  private pressed: UiLayer | null = null;
  private flow: { key: string; whole: Flow; readonly own: Map<number | null, Flow> } = { key: '', whole: {}, own: new Map() };
  /** Each character's player, as last read. */
  private characters: readonly PlayerView[] = [];

  constructor(
    private readonly deps: UiLayerDeps,
    private readonly o: PlayerUiDeps,
  ) {
    this.parts = deps.dom.createElement('div');
    this.parts.setAttribute?.('data-tl-ui-players', '');
    styleNode(this.parts, 'position:fixed;inset:0;pointer-events:none;z-index:6;');
    deps.container.appendChild(this.parts);
    this.readModels();
    this.whole = createUiLayer({ ...deps, values: (path) => readUiOver(this.models, path), flowValues: () => this.flow.whole });
  }

  // ---- the players' parts ---------------------------------------------------------------

  private follow(): void {
    const seats = this.o.seats();
    if (seats === this.seatsSeen) return;
    this.seatsSeen = seats;
    const next = seats.map((at) => {
      const have = this.seats.find((s) => s.at.slot === at.slot);
      if (have === undefined) return this.begin(at);
      if (JSON.stringify(have.at.part) !== JSON.stringify(at.part)) styleNode(have.box, boxCss(at.part));
      have.at = at;
      return have;
    });
    for (const s of this.seats) if (!next.includes(s)) this.end(s);
    this.seats = next;
  }

  private begin(at: UiSeat): Seat {
    const { deps } = this;
    const { slot } = at;
    const box = deps.dom.createElement('div');
    box.setAttribute?.('data-tl-ui-player', String(slot ?? ''));
    styleNode(box, boxCss(at.part));
    this.parts.appendChild(box);
    const { setActiveMaps: _whole, ...shared } = deps;
    const layer = createUiLayer({
      ...shared,
      ...(slot !== null ? { ...this.o.of(slot), queueEvent: (e) => deps.queueEvent({ ...e, player: slot }) } : {}),
      container: box,
      part: () => ({ ...seat.at.part, page: this.o.page() }),
      values: (path) => readUiOver(seat.models, path),
      flowValues: () => this.flow.own.get(slot) ?? this.flow.whole,
      standsFor: (id) => this.standsFor(slot, id),
    });
    const seat: Seat = { at, box, layer, models: this.modelsOf(slot), shown: NOTHING };
    this.show(seat, []);
    layer.setHud(this.hud.filter((d) => this.o.perPlayer.has(d)));
    return seat;
  }

  private end(s: Seat): void {
    if (this.pressed === s.layer) this.pressed = null;
    s.layer.dispose();
    s.box.remove();
  }

  /** The object a document in a player's part means by an id. */
  private standsFor(slot: number | null, id: string): string {
    const whose = this.characters.find((p) => p.entityId === id);
    const own = this.characters.find((p) => p.slot === slot)?.entityId ?? null;
    return whose === undefined || own === null ? id : own;
  }

  // ---- values ------------------------------------------------------------------------------

  private modelsOf(slot: number | null): readonly Model[] {
    const own = this.ui.players?.find((p) => p.slot === slot);
    return own === undefined ? [this.ui.model] : [own.model, this.ui.model];
  }

  private readModels(): void {
    const here = new Set(this.o.players().filter((p) => p.local).map((p) => p.slot));
    const own = this.ui.players ?? [];
    this.models = [...own.filter((p) => here.has(p.slot)), ...own.filter((p) => !here.has(p.slot)), this.ui].map((p) => p.model);
    for (const s of this.seats) s.models = this.modelsOf(s.at.slot);
  }

  applyOutput(out: UiOutput): void {
    this.ui = applyUiOutput(this.ui, out);
    this.readModels();
    const { perPlayer } = this.o;
    const players = out.players ?? [];
    const forgotten = out.reset === true || players.some((p) => p.reset === true || p.gone === true);
    this.whole.applyOutput({
      ...(forgotten ? { reset: true as const } : {}),
      set: [...out.set, ...players.flatMap((p) => p.set)],
      ...(out.shown !== undefined ? { shown: out.shown.filter((s) => !perPlayer.has(s.doc)) } : {}),
      commands: out.commands.filter((c) => c.op === 'preloadImages' || !perPlayer.has(c.doc)),
    });
    for (const s of this.seats) {
      const own: PlayerUiOutput | undefined = players.find((p) => p.slot === s.at.slot);
      this.show(s, [...out.set, ...(own?.set ?? [])], out.reset === true || own?.reset === true || own?.gone === true, [...out.commands.filter((c) => c.op === 'preloadImages' || perPlayer.has(c.doc)), ...(own?.commands ?? [])]);
    }
  }

  /** Bring a player's part up to date: which values changed (`all`: any may have), what is shown there now, what is to be done. */
  private show(s: Seat, set: UiOutput['set'], all = true, commands: UiOutput['commands'] = NOTHING): void {
    const shown = s.at.slot === null ? this.ui.shown.filter((d) => this.o.perPlayer.has(d.doc)) : (this.ui.players?.find((p) => p.slot === s.at.slot)?.shown ?? NOTHING);
    const same = JSON.stringify(shown) === JSON.stringify(s.shown);
    s.shown = shown;
    s.layer.applyOutput({ ...(all ? { reset: true as const } : {}), set, ...(same ? {} : { shown }), commands });
  }

  /** `$flow` for everybody and for each player: who plays (`players`), and who this is (`player`). */
  private readFlow(): void {
    const values = this.deps.flowValues?.() ?? {};
    const list = this.o.players();
    const key = `${JSON.stringify(values)}${JSON.stringify(list)}${this.seats.map((s) => s.at.slot).join()}`;
    if (key === this.flow.key) return;
    this.characters = list;
    const health = (values['health'] ?? {}) as Readonly<Record<string, unknown>>;
    const players = list.map((p) => ({ player: p.slot, name: p.name, local: p.local, entity: p.entityId, health: (p.entityId !== null ? health[p.entityId] : undefined) ?? null }));
    const whole = { ...values, players, player: players.find((p) => p.local) ?? null };
    const own = this.seats.map(({ at }): [number | null, Flow] => {
      const player = players.find((p) => p.player === at.slot) ?? null;
      const theirs = player === null || player.health === null ? health : { ...health, ...Object.fromEntries(players.flatMap((p) => (p.entity === null ? [] : [[p.entity, player.health]]))) };
      return [at.slot, { ...whole, player, health: theirs }];
    });
    this.flow = { key, whole, own: new Map(own) };
  }

  // ---- what the host asks of its layer --------------------------------------------------------

  /** Every layer, the one that lies on top first. */
  private get all(): readonly UiLayer[] {
    return [this.whole, ...this.seats.map((s) => s.layer)];
  }

  frame(): void {
    this.follow();
    this.readFlow();
    for (const l of this.all) l.frame();
  }

  view(): UiView {
    return this.whole.view();
  }

  /** The size of each player's part, as their scripts read it (`ctx.ui.view()`). */
  views(): readonly { readonly slot: number; readonly view: UiView }[] {
    return this.seats.flatMap((s) => (s.at.slot === null ? [] : [{ slot: s.at.slot, view: s.layer.view() }]));
  }

  showScreen(docId: string | null): void {
    this.whole.showScreen(docId);
  }

  setHud(docIds: readonly string[]): void {
    this.hud = docIds;
    const { perPlayer } = this.o;
    this.whole.setHud(docIds.filter((d) => !perPlayer.has(d)));
    for (const s of this.seats) s.layer.setHud(docIds.filter((d) => perPlayer.has(d)));
  }

  hasFocus(): boolean {
    return this.all.some((l) => l.hasFocus());
  }

  handleEdges(edges: UiEdges): UiEdges {
    if (this.whole.hasFocus()) return this.whole.handleEdges(edges);
    const slot = edges.player ?? this.o.players().find((p) => p.local)?.slot ?? null;
    const own = this.seats.find((s) => s.at.slot === slot)?.layer;
    return own?.hasFocus() === true ? own.handleEdges(edges) : edges;
  }

  /**
   * In a player's part an anchor is seen in that player's picture. What is there once hangs over the picture of the first
   * of them who sees its place (the first player's while nobody does).
   */
  updateAnchors(project: ViewProjector): void {
    const { width, height } = this.o.page();
    const views = this.seats.map((s) => s.at.view);
    this.whole.updateAnchors((target, out) => {
      for (const view of views.length > 1 ? views : NOTHING) if (project(target, out, view) && out[2]! > 0 && out[0]! >= 0 && out[0]! <= 1 && out[1]! >= 0 && out[1]! <= 1) return true;
      return project(target, out);
    });
    for (const { at, layer } of this.seats) {
      const { left, top, width: w, height: h } = at.part;
      layer.updateAnchors((target, out) => {
        if (!project(target, out, at.view)) return false;
        out[0] = (out[0]! * width - left) / w;
        out[1] = (out[1]! * height - top) / h;
        return true;
      });
    }
  }

  observe(): UiLayerObservation {
    return {
      ...this.whole.observe(),
      players: this.seats.map((s) => {
        const { screen: _none, ...own } = s.layer.observe();
        return { player: s.at.slot, ...own };
      }),
    };
  }

  elements(max = 64): UiElementObservation[] {
    const out: UiElementObservation[] = [];
    for (const { at, layer } of this.seats) out.push(...layer.elements(max - out.length).map((e) => (at.slot === null ? e : { player: at.slot, ...e })));
    return [...out, ...this.whole.elements(max - out.length)];
  }

  hitTargets(): readonly UiHitTarget[] {
    return [...this.whole.hitTargets(), ...this.seats.flatMap((s) => s.layer.hitTargets().map((t) => ({ ...t, key: `${s.at.slot ?? ''}/${t.key}` })))];
  }

  /** The layer a target's key names, and the key it has there. */
  private targetOf(key: string): { readonly layer: UiLayer; readonly key: string } {
    const [, slot, rest] = /^(\d*)\/(.*)$/.exec(key) ?? [];
    const s = slot === undefined ? undefined : this.seats.find((x) => String(x.at.slot ?? '') === slot);
    return s === undefined ? { layer: this.whole, key } : { layer: s.layer, key: rest! };
  }

  click(key: string): boolean {
    const at = this.targetOf(key);
    return at.layer.click(at.key);
  }

  pointer(phase: 'down' | 'move' | 'up', x: number, y: number): void {
    if (phase === 'down') {
      const hit = hitUiTargets(this.hitTargets(), x, y);
      this.pressed = hit === null ? null : this.targetOf(hit.key).layer;
    }
    (this.pressed ?? this.whole).pointer(phase, x, y);
  }

  typeText(text: string): boolean {
    return this.all.some((l) => l.typeText(text));
  }

  async fontRules(): Promise<string> {
    return (await Promise.all(this.all.map((l) => l.fontRules()))).join('\n');
  }

  preloadImages(assetIds: readonly string[]): void {
    for (const l of this.all) l.preloadImages(assetIds);
  }

  dispose(): void {
    for (const s of this.seats) this.end(s);
    this.seats = [];
    this.whole.dispose();
    this.parts.remove();
  }
}

/** Create the project UI of a game with several players (see the module comment). */
export function createPlayerUiLayers(deps: UiLayerDeps, players: PlayerUiDeps): Layers {
  return new Layers(deps, players);
}
