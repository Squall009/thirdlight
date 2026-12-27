/**
 * What the engine's own screens for playing online do (`online-menu-docs`
 * lays them out): joining a server by its address or out of the games on the
 * local network, hosting one, who plays, leaving, and the lines over the game
 * that say what happens in a session.
 *
 * They are drawn by a layer of their own and speak to the running game only
 * through its online part: what is typed and pressed in them never reaches
 * the simulation, so a recording of the game knows nothing of them.
 */
import { gameOptionProblem, gameOptionValues, ONLINE_LIMITS, type GameOption, type GameOptionValue } from '@thirdlight/project-model';
import { ONLINE_ALONE, type OnlineControl, type OnlineGameFound, type OnlineView, type UiEventRecord } from '@thirdlight/runtime';
import { isPlainObject } from '@thirdlight/shared';

import type { UiEdges } from './dom';
import type { PageHosting } from './online-hosting';
import { GAMES_SHOWN, ONLINE_CORNER_ID, ONLINE_NOTICES_ID, onlineDocumentId, OPTIONS_SHOWN, type OnlinePage } from './online-menu-docs';
import type { Knock } from './online-port';
import { SAVE_MAX_BYTES, writeStored, type SaveStorage } from './storage';
import type { UiHitTarget } from './ui-hit';
import type { UiLayer, UiLayerDeps } from './ui-layer';

/** What the screens have to know of the game. */
export interface OnlineMenuGame {
  readonly name: string;
  readonly maxPlayers: number;
  readonly port: number;
  /** A game hosted here can go on from the last one. */
  readonly keepsSaves: boolean;
  readonly options: readonly GameOption[];
}

export type OnlineMenuLayer = Pick<UiLayer, 'showScreen' | 'setHud' | 'frame' | 'handleEdges' | 'hitTargets' | 'click' | 'dispose'>;
export type OnlineMenuHooks = Pick<UiLayerDeps, 'queueEvent' | 'flowValues'>;

/** Somebody in the game. */
export interface OnlinePlayer {
  readonly id: string;
  readonly name: string;
  readonly local: boolean;
}

export interface OnlineMenuDeps {
  /** Makes what draws the screens; they hear and show through the hooks. */
  readonly layer: (hooks: OnlineMenuHooks) => OnlineMenuLayer;
  readonly game: OnlineMenuGame;
  /** The running game's online part (null: the game is gone). */
  readonly online: () => Pick<OnlineControl, 'view' | 'join' | 'leave'> | null;
  /** Everybody in the game now (the same list until something about them changed). */
  readonly players: () => readonly OnlinePlayer[];
  /** The names of those at this machine, who has been there longest first. */
  readonly namesHere: () => readonly string[];
  /** Hosting and looking for games (null: this machine can do neither). */
  readonly hosting: Pick<PageHosting, 'hosted' | 'games' | 'host' | 'stop' | 'look'> | null;
  /** Why a text is no address (null: it is one). */
  readonly addressProblem: (address: string) => string | null;
  /** Ask whether a server answers there, before the game leaves its own. */
  readonly knock: (address: string) => Knock;
  /** Where what the player typed is kept, passwords never (null: nowhere). */
  readonly storage: SaveStorage | null;
  readonly key: string;
  /** Milliseconds that only go up. */
  readonly now: () => number;
  /** A screen opened or closed. */
  readonly turned: () => void;
  /** The game is a server's now: its own title or pause screen goes. */
  readonly entered: () => void;
  /** The game is this machine's own again, from its start. */
  readonly over: () => void;
}

/** What the player chose, from one time to the next. */
interface Kept {
  name: string;
  address: string;
  hostName: string;
  maxPlayers: number;
  port: string;
  continue: boolean;
  options: Record<string, GameOptionValue>;
}

/** How long a line over the game stays (ms): the shortest, and how much longer for each letter. */
const NOTICE_MS = 3000;
const NOTICE_LETTER_MS = 60;
const NOTICES_MAX = 5;
/** The steps of a number that is no whole one, over its range. */
const NUMBER_STEPS = 20;

/** What its targets' keys begin with, beside those of the project's documents. */
const KEY = 'online:';
const NOTHING: UiEdges = Object.freeze({ up: false, down: false, left: false, right: false, submit: false, cancel: false, pause: false });
const textOf = (v: unknown, most: number): string => (typeof v === 'string' ? v.slice(0, most) : '');

/** What one press of − or + changes a number by. */
function stepOf(o: GameOption): number {
  if (o.whole === true) return 1;
  if (o.min === undefined || o.max === undefined || o.max <= o.min) return 1;
  const raw = (o.max - o.min) / NUMBER_STEPS;
  const ten = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((n) => n * ten).find((n) => n >= raw * 0.999)!;
}

export class OnlineMenu {
  private readonly layer: OnlineMenuLayer;
  /** The screen that is open (null: none). */
  private page: OnlinePage | null = null;
  private note = '';
  private readonly kept: Kept;
  private hostPassword = '';
  /** Number and text options as typed: what they are is looked at when the game is to start. */
  private readonly typed = new Map<string, string>();
  private about = '';
  /** The first game and the first option shown. */
  private gamesFrom = 0;
  private optionsFrom = 0;
  /** What is being done, while the player waits for it. */
  private doing = '';
  private target = '';
  private knocking: Knock | null = null;
  /** How many times the game had set out to join before this screen asked it to (null: it did not ask). */
  private waits: number | null = null;
  /** What is waited for, or played, is a game this machine hosts. */
  private hosts = false;
  /** Why the session ends, when it is this screen that ends it. */
  private because = '';
  /** The last view looked at; the game here became the server's; and it is played. */
  private view: OnlineView = ONLINE_ALONE;
  private taken = false;
  private inside = false;
  /** Who was there (null: not looked at yet). */
  private there: readonly OnlinePlayer[] | null = null;
  private notices: { readonly text: string; readonly until: number }[] = [];
  private corner = false;
  private picked = false;
  private hud = '';

  constructor(private readonly deps: OnlineMenuDeps) {
    this.kept = this.readKept();
    this.layer = deps.layer({ queueEvent: (e) => this.event(e), flowValues: () => ({ online: this.values() }) });
  }

  /** A screen is open: the keys are its, and a game that is only this machine's stands still. */
  get open(): boolean {
    return this.page !== null;
  }

  /** The game is a server's now. */
  get playing(): boolean {
    return this.inside;
  }

  /** What a button that opens it says. */
  get label(): string {
    return this.inside ? 'Players' : 'Play online';
  }

  /** Open it: who plays, in a session, else joining and hosting; `address`: with this one filled in. */
  show(address?: string): void {
    if (address !== undefined) this.kept.address = address;
    this.go(this.inside ? 'session' : 'main');
  }

  /** A line over the game for a while. */
  tell(text: string): void {
    if (text.trim() === '') return;
    this.notices = [...this.notices, { text, until: this.deps.now() + NOTICE_MS + text.length * NOTICE_LETTER_MS }].slice(-NOTICES_MAX);
  }

  /** The frame's menu edges, before the project's own documents see them: what is left of them. */
  first(edges: UiEdges): UiEdges {
    if (this.page !== null) {
      const rest = this.layer.handleEdges(edges);
      if (rest.pause && !edges.cancel) this.back();
      return NOTHING;
    }
    if (!this.picked) return edges;
    if (edges.submit) this.show();
    else if (edges.up || edges.left || edges.cancel) this.picked = false;
    else return edges.pause ? edges : NOTHING;
    return NOTHING;
  }

  /** What the project's documents left: a direction that led nowhere there goes to the button in the corner. */
  last(edges: UiEdges): UiEdges {
    if (!this.corner || this.page !== null || this.picked || !(edges.down || edges.right)) return edges;
    this.picked = true;
    return { ...edges, down: false, right: false };
  }

  /** One frame of the page. `corner`: the game shows a menu of its own that has no way here. */
  frame(corner: boolean): void {
    this.follow();
    if (this.corner !== corner) this.picked = false;
    this.corner = corner;
    const now = this.deps.now();
    if (this.notices.some((n) => n.until <= now)) this.notices = this.notices.filter((n) => n.until > now);
    const hud = this.page !== null ? '' : [...(this.lines().length > 0 ? [ONLINE_NOTICES_ID] : []), ...(corner ? [ONLINE_CORNER_ID] : [])].join(' ');
    if (hud !== this.hud) {
      this.hud = hud;
      this.layer.setHud(hud === '' ? [] : hud.split(' '));
    }
    if (this.page !== null || hud !== '') this.layer.frame();
  }

  /** Where a pointer's press goes to it, topmost first. */
  hitTargets(): readonly UiHitTarget[] {
    return this.page === null && this.hud === '' ? [] : this.layer.hitTargets().map((t) => ({ ...t, key: `${KEY}${t.key}` }));
  }

  /** A click on one of its targets (null: the key is none of its). */
  click(key: string): boolean | null {
    return key.startsWith(KEY) ? this.layer.click(key.slice(KEY.length)) : null;
  }

  dispose(): void {
    this.knocking?.stop();
    this.knocking = null;
    this.deps.hosting?.look('screen', false);
    this.layer.dispose();
  }

  // ---- What it shows ---------------------------------------------------------------

  /** `$flow.online`. */
  private values(): Record<string, unknown> {
    const { kept, deps, page } = this;
    const { hosting } = deps;
    const base = { note: this.note, canHost: hosting !== null, corner: this.label, picked: this.picked, notices: this.lines(), address: this.target !== '' ? this.target : kept.address, doing: this.doing };
    if (page === 'main') {
      const games = this.gamesFound();
      return {
        ...base,
        name: kept.name,
        address: kept.address,
        looking: hosting !== null && games.length === 0,
        moreGames: games.length > GAMES_SHOWN,
        games: this.gamesShown().map((g) => ({ name: g.name, players: `${g.players}/${g.maxPlayers}`, fits: g.fits, about: !g.fits ? 'another version of the game' : g.players >= g.maxPlayers ? 'full' : g.locked ? 'password' : '' })),
      };
    }
    if (page === 'host') {
      return {
        ...base,
        hostName: kept.hostName,
        hostPassword: this.hostPassword,
        maxPlayers: String(kept.maxPlayers),
        port: kept.port,
        keepsSaves: deps.game.keepsSaves,
        continue: kept.continue ? 'Yes' : 'No',
        options: this.optionsShown().map((o) => ({ label: o.label ?? o.id, text: this.optionText(o), picks: o.type === 'switch' || o.type === 'choice', counts: o.type === 'number', types: o.type === 'text' })),
        about: this.about,
        moreOptions: deps.game.options.length > OPTIONS_SHOWN,
      };
    }
    if (page === 'session') {
      const all = deps.players();
      const { ping, server } = this.view;
      return {
        ...base,
        server: server?.name ?? '',
        message: server?.message ?? '',
        line: [`${all.length} playing`, ...(ping !== null ? [`${ping} ms to the server and back`] : [])].join(', '),
        playing: all.map((p) => (p.local ? `${p.name} (you)` : p.name)),
        addresses: this.hosts ? (hosting?.hosted?.addresses ?? []).join(' or ') : '',
        leave: this.hosts ? 'Stop the game' : 'Leave the game',
      };
    }
    return base;
  }

  private lines(): string[] {
    return [...(this.view.state === 'lost' ? ['The connection is lost. Trying again…'] : []), ...this.notices.map((n) => n.text)];
  }

  /** Those of this version of the game first: the others cannot be joined. */
  private gamesFound(): readonly OnlineGameFound[] {
    const games = this.deps.hosting?.games ?? [];
    return [...games.filter((g) => g.fits), ...games.filter((g) => !g.fits)];
  }

  private gamesShown(): readonly OnlineGameFound[] {
    const games = this.gamesFound();
    if (this.gamesFrom >= games.length) this.gamesFrom = 0;
    return games.slice(this.gamesFrom, this.gamesFrom + GAMES_SHOWN);
  }

  private optionsShown(): readonly GameOption[] {
    return this.deps.game.options.slice(this.optionsFrom, this.optionsFrom + OPTIONS_SHOWN);
  }

  private optionText(o: GameOption): string {
    const v = this.kept.options[o.id];
    return this.typed.get(o.id) ?? (typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v));
  }

  // ---- Its pages ---------------------------------------------------------------------

  private go(page: OnlinePage | null, note = ''): void {
    const was = this.page;
    this.page = page;
    this.note = note;
    this.picked = false;
    this.deps.hosting?.look('screen', page === 'main');
    this.layer.showScreen(page === null ? null : onlineDocumentId(page));
    if ((was === null) !== (page === null)) this.deps.turned();
  }

  private back(): void {
    const { page, hosts } = this;
    if (page === 'joining') this.stopTrying();
    this.go(page === 'joining' && hosts ? 'host' : page === 'main' || page === 'session' ? null : 'main');
  }

  /** Nobody waits any more for what was being done. */
  private stopTrying(): void {
    this.knocking?.stop();
    this.knocking = null;
    this.waits = null;
    this.part();
  }

  /** Out of the session, and its server with it when that is this machine's. */
  private part(): void {
    this.deps.online()?.leave();
    if (this.hosts) this.deps.hosting?.stop();
    this.hosts = false;
  }

  private event(e: UiEventRecord): void {
    const { kept } = this;
    const typed = textOf(e.value, ONLINE_LIMITS.text);
    switch (e.name) {
      case 'back':
        return this.back();
      case 'open':
        return this.show();
      case 'name':
      case 'address':
      case 'hostName':
      case 'port':
        kept[e.name] = typed;
        return;
      case 'hostPassword':
        this.hostPassword = typed;
        return;
      case 'join':
        if (e.kind === 'submit') kept.address = typed;
        return this.join(kept.address);
      case 'game': {
        const g = this.gamesShown()[e.index ?? -1];
        if (g !== undefined) this.join(g.address, g.locked);
        return;
      }
      case 'moreGames':
        this.gamesFrom += GAMES_SHOWN;
        return;
      case 'password':
        return this.reach(this.target, typed);
      case 'host':
        if (kept.hostName === '') kept.hostName = kept.name !== '' ? `${kept.name}'s game` : this.deps.game.name;
        return this.go('host');
      case 'start':
        return this.start();
      case 'leave':
        return this.leave();
      default:
        this.hostEvent(e, typed);
    }
  }

  /** The buttons and fields of the hosting screen. */
  private hostEvent(e: UiEventRecord, typed: string): void {
    const { kept } = this;
    const { game } = this.deps;
    const o = e.index !== undefined ? this.optionsShown()[e.index] : undefined;
    if (e.name === 'playersLess') kept.maxPlayers = Math.max(Math.min(2, game.maxPlayers), kept.maxPlayers - 1);
    else if (e.name === 'playersMore') kept.maxPlayers = Math.min(game.maxPlayers, kept.maxPlayers + 1);
    else if (e.name === 'continue') kept.continue = !kept.continue;
    else if (e.name === 'moreOptions') {
      this.optionsFrom = this.optionsFrom + OPTIONS_SHOWN >= game.options.length ? 0 : this.optionsFrom + OPTIONS_SHOWN;
      this.about = '';
    } else if (o === undefined) return;
    else if (e.name === 'optionAbout') this.about = o.help ?? '';
    else if (e.name === 'option') this.typed.set(o.id, typed);
    else if (e.name === 'optionNext') this.pick(o);
    else if (e.name === 'optionLess' || e.name === 'optionMore') this.count(o, e.name === 'optionMore' ? 1 : -1);
  }

  /** The next thing an option can be. */
  private pick(o: GameOption): void {
    const now = this.kept.options[o.id];
    const choices = o.choices ?? [];
    this.kept.options[o.id] = o.type === 'switch' ? now !== true : choices[(choices.indexOf(String(now)) + 1) % choices.length]!;
  }

  private count(o: GameOption, way: 1 | -1): void {
    const by = stepOf(o);
    const now = this.numberTyped(o);
    const from = Number.isFinite(now) ? now : Number(o.default);
    // (Rounded: 0.1 + 0.2 is shown as 0.3.)
    const next = Math.round((from + way * by) * 1e6) / 1e6;
    this.kept.options[o.id] = Math.min(o.max ?? next, Math.max(o.min ?? next, next));
    this.typed.delete(o.id);
  }

  private numberTyped(o: GameOption): number {
    const text = this.typed.get(o.id)?.trim();
    return text === undefined ? Number(this.kept.options[o.id]) : text === '' ? Number.NaN : Number(text.replace(',', '.'));
  }

  // ---- Joining -------------------------------------------------------------------------

  private join(address: string, locked = false): void {
    const problem = this.deps.addressProblem(address);
    if (problem !== null) {
      this.note = problem;
      return;
    }
    this.hosts = false;
    this.target = address.trim();
    this.keep();
    if (locked) this.go('password');
    else this.reach(this.target, '');
  }

  /** Go there: a server that does not answer is found out about before the game leaves its own. */
  private reach(address: string, password: string): void {
    this.doing = `Joining ${address}…`;
    this.go('joining');
    const knock = this.deps.knock(address);
    this.knocking = knock;
    void knock.answer.then((why) => {
      if (this.knocking !== knock) return;
      this.knocking = null;
      if (why !== null) return this.go('main', why);
      const online = this.deps.online();
      this.waits = online?.view().joins ?? 0;
      const problem = online === null ? 'The game has ended.' : online.join({ address, password, names: this.playerNames() });
      if (problem === null) return;
      this.waits = null;
      this.go('main', problem);
    });
  }

  /** What the players at this machine are called: the first as typed, the others as in the game. */
  private playerNames(): string[] {
    return [this.kept.name.trim(), ...this.deps.namesHere().slice(1)];
  }

  // ---- Hosting -------------------------------------------------------------------------

  private start(): void {
    const { kept } = this;
    const { game, hosting } = this.deps;
    if (hosting === null) return;
    const { port: ports } = ONLINE_LIMITS;
    const port = Number(kept.port);
    if (!Number.isInteger(port) || port < ports.min || port > ports.max) {
      this.note = `Port: it is a whole number from ${ports.min} to ${ports.max}`;
      return;
    }
    for (const [i, o] of game.options.entries()) {
      const v = o.type === 'number' ? this.numberTyped(o) : (this.typed.get(o.id) ?? kept.options[o.id]!);
      const problem = gameOptionProblem(o, v);
      if (problem !== null) {
        this.note = `${o.label ?? o.id}: ${problem}`;
        this.optionsFrom = i - (i % OPTIONS_SHOWN);
        return;
      }
      kept.options[o.id] = v;
      this.typed.delete(o.id);
    }
    this.keep();
    this.hosts = true;
    this.doing = 'Starting the game…';
    this.waits = this.deps.online()?.view().joins ?? 0;
    this.go('joining');
    // The project's port gives way to a free one when it is taken; one the player chose does not.
    hosting.host({ name: kept.hostName.trim(), password: this.hostPassword, maxPlayers: kept.maxPlayers, ...(port !== game.port ? { port } : {}), ...(game.keepsSaves ? { continue: kept.continue } : {}), options: { ...kept.options } }, this.playerNames());
  }

  // ---- The session -----------------------------------------------------------------------

  private leave(): void {
    this.part();
    this.go(null);
  }

  /** What became of the game since the last frame. */
  private follow(): void {
    const { deps } = this;
    const hosted = deps.hosting?.hosted ?? null;
    if (this.hosts && this.waits !== null && hosted?.state === 'failed') {
      this.waits = null;
      this.hosts = false;
      this.go('host', hosted.message);
    }
    const view = deps.online()?.view() ?? ONLINE_ALONE;
    const was = this.view;
    this.view = view;
    if (view.said !== null && view.said.number !== (was.said?.number ?? 0)) this.tell(view.said.text);
    const { state } = view;
    this.taken ||= state === 'loading' || state === 'in' || state === 'lost';
    if (state === 'alone') {
      if (this.taken || (this.waits !== null && view.joins > this.waits)) this.ended(view);
    } else if (!this.inside && state === 'in') this.enter(view);
    // The server beside this game is gone: there is nothing to come back to.
    else if (this.inside && this.hosts && hosted?.state !== 'open') {
      this.because = 'The server of your game has ended.';
      this.part();
    }
    if (this.inside) this.whoCame();
  }

  /** The game is a server's, and the player is in it. */
  private enter(view: OnlineView): void {
    const { hosting } = this.deps;
    this.inside = true;
    this.waits = null;
    this.there = null;
    this.because = '';
    this.hosts = hosting?.hosted?.state === 'open';
    this.go(null);
    this.deps.entered();
    this.tell(view.server?.message ?? '');
    if (!this.hosts) return;
    const at = hosting!.hosted!.addresses;
    this.tell(at.length > 0 ? `Others can join now: ${at.join(' or ')}` : 'This machine is on no network: nobody else can join.');
  }

  /** The session is over, or did not begin. */
  private ended(view: OnlineView): void {
    const { taken, inside, hosts } = this;
    const message = this.because !== '' ? this.because : (view.ended?.message ?? '');
    this.taken = this.inside = this.hosts = false;
    this.waits = null;
    this.because = '';
    if (hosts) this.deps.hosting?.stop();
    if (taken) this.deps.over();
    if (view.ended?.code === 'password') this.go('password', message);
    else if (message !== '') this.go(hosts && !inside ? 'host' : 'main', message);
    else if (this.page === 'session') this.go(null);
    else if (this.page === 'joining') this.go('main');
  }

  /** Tell who came and who left. */
  private whoCame(): void {
    const now = this.deps.players();
    const was = this.there;
    this.there = now;
    if (was === null || was === now) return;
    const missing = (from: readonly OnlinePlayer[], p: OnlinePlayer): boolean => !p.local && !from.some((x) => x.id === p.id);
    for (const p of now) if (missing(was, p)) this.tell(`${p.name} joined`);
    for (const p of was) if (missing(now, p)) this.tell(`${p.name} left`);
  }

  // ---- What is kept ---------------------------------------------------------------------

  private readKept(): Kept {
    const { game, storage, key } = this.deps;
    let raw: Record<string, unknown> = {};
    try {
      const text = storage?.get(key) ?? null;
      const read: unknown = text !== null && text.length <= SAVE_MAX_BYTES ? JSON.parse(text) : null;
      if (isPlainObject(read)) raw = read;
    } catch {
      // A damaged record: as if there were none.
    }
    const players = raw['maxPlayers'];
    const port = raw['port'];
    return {
      name: textOf(raw['name'], ONLINE_LIMITS.text),
      address: textOf(raw['address'], ONLINE_LIMITS.text),
      hostName: textOf(raw['hostName'], ONLINE_LIMITS.text),
      maxPlayers: typeof players === 'number' && Number.isInteger(players) && players >= 2 && players <= game.maxPlayers ? players : game.maxPlayers,
      port: typeof port === 'string' && port !== '' ? port.slice(0, 5) : String(game.port),
      continue: raw['continue'] !== false,
      options: gameOptionValues(game.options, isPlainObject(raw['options']) ? raw['options'] : {}),
    };
  }

  private keep(): void {
    const { storage, key } = this.deps;
    if (storage !== null) writeStored(storage, key, JSON.stringify(this.kept));
  }
}
