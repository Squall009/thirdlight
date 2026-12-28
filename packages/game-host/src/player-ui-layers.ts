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
 *
 * What hangs over a place in the world is where that player's picture shows
 * the place, which is not always in their part: one picture may be
 * everybody's (a shared view, players who are together on a screen that
 * joins), or the half a turning line gives them.
 */
import { applyUiOutput, readUiOver, type PlayerUiOutput, type PlayerView, type UiOutput, type UiShownDocument, type UiStateView, type UiView } from '@thirdlight/runtime';

import { roomOfBox, type AnchorRoom } from './anchor-room';
import { styleNode, type HostDomNode, type UiEdges } from './dom';
import type { PlacedCharacters } from './host-players';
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
  /** What is seen of their picture on the page, where that is not their part (the same object where players look at one picture). */
  readonly seen?: AnchorRoom;
}

/** What differs from one player to the next, by their number. */
type SeatDeps = Pick<UiLayerDeps, 'glyph' | 'padInUse' | 'holdPad' | 'padGlyph' | 'setActiveMaps'>;

export interface PlayerUiDeps {
  /** The documents each player has in their own part. */
  readonly perPlayer: ReadonlySet<string>;
  /** Everybody in the game, by number. */
  readonly players: () => readonly PlayerView[];
  /** The characters placed for the players (the same record until one changes). */
  readonly placed: () => PlacedCharacters;
  /** The parts the screen has now, in the players' order (the same list until one changes). */
  readonly seats: () => readonly UiSeat[];
  /** The page's size (CSS px). */
  readonly page: () => { readonly width: number; readonly height: number };
  /** One player's device, input maps and button pictures. */
  readonly of: (slot: number) => SeatDeps;
  /** What `$flow` holds for one player in place of everybody's: the names of their device's buttons (the same object until one changes). */
  readonly flow: (slot: number) => Flow;
}

/**
 * Project a world target through a view's camera (`UiProjector`; the view's picture, in fractions of the page). `out[3]`:
 * 1 where the place is in what is seen of that picture, 0 where it is not.
 */
export type ViewProjector = (target: Parameters<UiProjector>[0], out: number[], view?: string) => boolean;

/** `UiLayer` for the host of a game with several players. */
export type PlayerUiLayer = Omit<UiLayer, 'updateAnchors'> & { updateAnchors(project: ViewProjector): void };

type Model = Readonly<Record<string, unknown>>;
type Flow = Readonly<Record<string, unknown>>;

const NOTHING: readonly never[] = Object.freeze([]);

interface Seat {
  at: UiSeat;
  readonly box: HostDomNode;
  readonly layer: UiLayer;
  /** What it reads its values from, the first that has one. */
  models: readonly Model[];
  shown: readonly UiShownDocument[];
}

const NO_FLOW: Flow = Object.freeze({});
const PARTS_CSS = 'position:fixed;inset:0;pointer-events:none;z-index:6;';
const r1 = (v: number): number => Math.round(v * 10) / 10;

/** A player's part of the page; what hangs in the world leaves it (`data-tl-ui-leaves`) where their picture is not there alone. */
function boxCss({ part: p, seen }: UiSeat): string {
  const { left, top, width, height } = p;
  const shape = (outline: AnchorRoom['outline']): string => `M${outline.map(([x, y]) => `${r1(x - left)} ${r1(y - top)}`).join('L')}Z`;
  const cut = seen === undefined ? 'overflow:hidden;' : `clip-path:path('${shape(roomOfBox(left, top, width, height).outline)}${shape(seen.outline)}');`;
  return `position:absolute;left:${left}px;top:${top}px;width:${width}px;height:${height}px;${cut}pointer-events:none;`;
}

class Layers implements PlayerUiLayer {
  /** What is there once. */
  private readonly whole: UiLayer;
  /** Under it: the players' parts. */
  private readonly parts: HostDomNode;
  private seats: Seat[] = [];
  private seatsSeen: readonly UiSeat[] = NOTHING;
  /** The views whose pictures the seats have. */
  private views: readonly string[] = NOTHING;
  private ui: UiStateView = { model: {}, shown: [] };
  /** The models the documents over the whole screen read: the first player's own, the others' at this machine, those elsewhere, everybody's. */
  private models: readonly Model[] = [];
  private hud: readonly string[] = [];
  /** Where a relayed pointer went down. */
  private pressed: UiLayer | null = null;
  private flow: { key: string; placed: PlacedCharacters | null; named: readonly Flow[]; whole: Flow; readonly own: Map<number | null, Flow> } = { key: '', placed: null, named: NOTHING, whole: {}, own: new Map() };
  /** Whose menu button the whole screen's documents handle now (null: the first player's, or the mouse is at work). */
  private presses: number | null = null;
  /** Each character's player, as last read. */
  private characters: readonly PlayerView[] = [];

  constructor(
    private readonly deps: UiLayerDeps,
    private readonly o: PlayerUiDeps,
  ) {
    this.parts = deps.dom.createElement('div');
    this.parts.setAttribute?.('data-tl-ui-players', '');
    styleNode(this.parts, PARTS_CSS);
    deps.container.appendChild(this.parts);
    this.readModels();
    this.whole = createUiLayer({
      ...deps,
      queueEvent: (e) => deps.queueEvent(this.presses === null ? e : { ...e, player: this.presses }),
      values: (path) => readUiOver(this.models, path),
      flowValues: () => this.flow.whole,
    });
  }

  // ---- the players' parts ---------------------------------------------------------------

  private follow(): void {
    const seats = this.o.seats();
    if (seats === this.seatsSeen) return;
    this.seatsSeen = seats;
    this.views = [...new Set(seats.map((s) => s.view))];
    const next = (this.o.perPlayer.size === 0 ? NOTHING : seats).map((at: UiSeat) => {
      const have = this.seats.find((s) => s.at.slot === at.slot);
      if (have === undefined) return this.begin(at);
      const was = have.at.part;
      if (boxCss(have.at) !== boxCss(at)) this.place(have.box, at);
      have.at = at;
      // What is in it moves in the same frame, also where the picture is laid out after the documents.
      if ((['left', 'top', 'width', 'height'] as const).some((side) => was[side] !== at.part[side])) have.layer.frame();
      return have;
    });
    for (const s of this.seats) if (!next.includes(s)) this.end(s);
    this.seats = next;
    const [was] = this.models;
    this.readModels();
    // Somebody else is the first here: what is there once shows theirs.
    if (this.models[0] !== was) this.whole.applyOutput({ reset: true, set: NOTHING, commands: NOTHING });
  }

  private begin(at: UiSeat): Seat {
    const { deps } = this;
    const { slot } = at;
    const box = deps.dom.createElement('div');
    box.setAttribute?.('data-tl-ui-player', String(slot ?? ''));
    this.place(box, at);
    this.parts.appendChild(box);
    const { setActiveMaps: _everybodys, viewport: _pages, ...shared } = deps;
    const layer = createUiLayer({
      ...shared,
      ...(slot !== null ? { ...this.o.of(slot), queueEvent: (e) => deps.queueEvent({ ...e, player: slot, own: true }) } : {}),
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

  private place(box: HostDomNode, at: UiSeat): void {
    styleNode(box, boxCss(at));
    box.setAttribute?.('data-tl-ui-leaves', at.seen === undefined ? '0' : '1');
  }

  private end(s: Seat): void {
    if (this.pressed === s.layer) this.pressed = null;
    s.layer.dispose();
    s.box.remove();
  }

  /** The object a document in a player's part means by an id: one made for a player's character means that of whoever has the part. */
  private standsFor(slot: number | null, id: string): string {
    return (this.o.placed().players.has(id) ? this.characters.find((p) => p.slot === slot)?.entityId : null) ?? id;
  }

  // ---- values ------------------------------------------------------------------------------

  private modelsOf(slot: number | null): readonly Model[] {
    const own = this.ui.players?.find((p) => p.slot === slot);
    return own === undefined ? [this.ui.model] : [own.model, this.ui.model];
  }

  private readModels(): void {
    const { first } = this;
    const here = new Set(this.o.players().filter((p) => p.local).map((p) => p.slot));
    const place = (slot: number): number => (slot === first ? 0 : here.has(slot) ? 1 : 2);
    const own = [...(this.ui.players ?? [])].sort((a, b) => place(a.slot) - place(b.slot));
    this.models = [...own, this.ui].map((p) => p.model);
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

  /** `$flow` for everybody and for each player: who plays (`players`), who this is (`player`), and what is named as on their device. */
  private readFlow(): void {
    const values = this.deps.flowValues?.() ?? {};
    const list = this.o.players();
    const slots = this.seats.map((s) => s.at.slot);
    const named = slots.map((slot) => (slot === null ? NO_FLOW : this.o.flow(slot)));
    const key = `${JSON.stringify(values)}${slots.join()}`;
    const placed = this.o.placed();
    if (key === this.flow.key && list === this.characters && placed === this.flow.placed && named.every((f, i) => f === this.flow.named[i])) return;
    this.characters = list;
    const health = (values['health'] ?? {}) as Readonly<Record<string, unknown>>;
    const players = list.map((p) => ({ player: p.slot, name: p.name, local: p.local, entity: p.entityId, health: (p.entityId !== null ? health[p.entityId] : undefined) ?? null }));
    const whole = { ...values, players, player: players.find((p) => p.player === this.first) ?? null };
    const own = slots.map((slot, i): [number | null, Flow] => {
      const player = players.find((p) => p.player === slot) ?? null;
      const theirs = player === null || player.health === null ? health : { ...health, ...Object.fromEntries([...placed.players].map((id) => [id, player.health])) };
      return [slot, { ...whole, ...named[i], player, health: theirs }];
    });
    this.flow = { key, placed, named, whole, own: new Map(own) };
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

  cover(on: boolean): void {
    this.whole.cover(on);
    styleNode(this.parts, on ? `${PARTS_CSS}visibility:hidden;` : PARTS_CSS);
  }

  /** (What each player has in their part leaves the others' pictures to be seen.) */
  hidesPicture(): boolean {
    return this.whole.hidesPicture();
  }

  view(): UiView {
    return this.whole.view();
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

  /** The first player at this machine (null: nobody plays here). */
  private get first(): number | null {
    return this.o.seats()[0]?.slot ?? null;
  }

  handleEdges(edges: UiEdges): UiEdges {
    if (this.whole.hasFocus()) {
      this.presses = edges.player ?? null;
      const left = this.whole.handleEdges(edges);
      this.presses = null;
      return left;
    }
    const slot = edges.player ?? this.first;
    const own = this.seats.find((s) => s.at.slot === slot)?.layer;
    return own?.hasFocus() === true ? own.handleEdges(edges) : edges;
  }

  /**
   * What a player has hanging in the world is seen in that player's picture; what several of them have over the same
   * place of one picture shows once, as the first of them has it. What is there once hangs in the picture of the first of
   * them who sees its place (the first player's while nobody does). Nothing hangs on a character whose player is away.
   */
  updateAnchors(anywhere: ViewProjector): void {
    // (The pictures were laid out for this frame since the last one of the interface.)
    this.follow();
    const { away } = this.o.placed();
    const project: ViewProjector = (target, out, view) => (target.entityId === undefined || !away.has(target.entityId)) && anywhere(target, out, view);
    const { width, height } = this.o.page();
    this.whole.updateAnchors((target, out) => {
      for (const view of this.views.length > 1 ? this.views : NOTHING) if (project(target, out, view) && out[2]! > 0 && out[3] === 1) return true;
      return project(target, out);
    });
    const marked = new Map<AnchorRoom, Set<string>>();
    for (const { at, layer } of this.seats) {
      const { part, seen, view } = at;
      const placed: UiProjector = (target, out) => {
        if (!project(target, out, view)) return false;
        out[0] = (out[0]! * width - part.left) / part.width;
        out[1] = (out[1]! * height - part.top) / part.height;
        return true;
      };
      if (seen === undefined) {
        layer.updateAnchors(placed);
        continue;
      }
      const there = marked.get(seen) ?? new Set<string>();
      const own: string[] = [];
      const inPart = ([x, y]: readonly [number, number]): readonly [number, number] => [x - part.left, y - part.top];
      layer.updateAnchors(placed, { room: { middle: inPart(seen.middle), outline: seen.outline.map(inPart) }, first: (mark) => (own.push(mark), !there.has(mark)) });
      marked.set(seen, new Set([...there, ...own]));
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
