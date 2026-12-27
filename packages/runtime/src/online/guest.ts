/**
 * A player's machine in a server's game: its scenes, its players and the run
 * it is in are those the server tells, and it says when it has them.
 */
import type { RosterEntry } from '@thirdlight/project-model';

import { READY_WAIT } from '../scene-control';
import { EVENT, type OnlineGame } from './game';
import { InputsTold } from './inputs';
import type { OnlinePlayer, Refusal, Welcome } from './messages';
import { readScenesNews, type PlayerNews, type ScenesNews } from './news';
import type { OnlineObjects } from './objects';
import { SERVER, type Replica } from './replica';
import { PlayerSession, type JoinRequest, type SessionPort } from './session';

/** How often a scene the server has is asked for before this machine gives up, and the steps between the tries (seconds of game time each). */
const SCENE_TRIES = 5;
const SCENE_TRY_S = 1;

/** A player as this machine last asked for them. */
interface Seated {
  readonly id: string;
  readonly name: string;
  readonly local: boolean;
  readonly drives: string | null;
}

/** What the guest's side has done for it. */
export interface GuestHost {
  /** Another machine's game begins: the table its objects go into. */
  begin(machine: number, serial: number): Replica;
  /** Whether another machine decides an object. */
  elsewhere(id: string): boolean;
  /** Out of the game for good. */
  out(why: Refusal): void;
}

export class OnlineGuest {
  readonly session: PlayerSession;
  private table: Replica | null = null;
  private scenes: ScenesNews | null = null;
  private players: readonly PlayerNews[] | null = null;
  /** The seats of the players at this machine. */
  private own: readonly OnlinePlayer[] = [];
  private seated = new Map<number, Seated>();
  /** The list of players whose characters are all found. */
  private settled: readonly PlayerNews[] | null = null;
  /** The spawn point the server had last. */
  private spawnHeard = '';
  /** What the server was last told of the scenes here. */
  private saidReady = '';
  private readonly tries = new Map<number, { n: number; next: number }>();
  private readonly inputs = new InputsTold();
  /** Where the server put this machine's characters (by their numbers), until its scenes are in. */
  private places: { readonly ref: number; readonly position: readonly [number, number, number]; readonly yaw: number }[] = [];

  constructor(port: SessionPort, build: string, who: JoinRequest, local: number, nextConnection: () => number, private readonly game: OnlineGame, private readonly objects: OnlineObjects, private readonly host: GuestHost) {
    this.session = new PlayerSession(port, { build, hz: game.sim.hz, enter: (w) => this.enter(w), again: (scenes) => this.again(scenes), out: (why) => host.out(why) }, who, local, nextConnection);
  }

  private enter(w: Welcome): Replica {
    const table = this.host.begin(w.machine, w.serial);
    this.table = table;
    this.scenes = readScenesNews(w.scenes);
    this.players = w.players.map((p) => ({ ...p, ref: 0 }));
    this.own = w.players.filter((p) => p.machine === w.machine);
    this.spawnHeard = '';
    this.settled = null;
    this.seated = new Map(this.game.players.view().map((p) => [p.slot, { id: p.id, name: p.name, local: p.local, drives: null }]));
    // The players here take the seats the server has for them before the run starts over.
    this.followPlayers(table);
    this.game.restart();
    return table;
  }

  private again(scenes: unknown): void {
    this.scenes = readScenesNews(scenes);
    this.spawnHeard = '';
    this.game.restart();
  }

  /** A run begins here. */
  newRun(): void {
    this.saidReady = '';
    this.places = [];
    this.tries.clear();
    this.settled = null;
    this.inputs.clear();
  }

  /** A step ended: what the players here did in it is the server's to know. */
  stepped(): void {
    const { table, session, game } = this;
    if (table === null || session.state !== 'in') return;
    const { frames } = game.players;
    for (const { slot, local } of game.players.view()) {
      if (!local) continue;
      this.inputs.step(slot, frames.of(slot));
      const news = session.due ? this.inputs.take(slot) : null;
      if (news !== null) table.tell(EVENT.input, news, SERVER);
    }
    for (const click of InputsTold.clicks(game.ui.events())) table.tell(EVENT.click, click, SERVER);
    const first = game.players.here()[0] ?? 1;
    for (const { player: _, conversation: _number, ...e } of game.dialogue.api.events()) table.tell(EVENT.talk, [first, e], SERVER);
  }

  /** The machine a player is at (undefined: nobody has that number). */
  machineOf(slot: number): number | undefined {
    return this.players?.find((p) => p.slot === slot)?.machine;
  }

  heardScenes(news: ScenesNews): void {
    this.scenes = news;
  }

  heardPlayers(news: readonly PlayerNews[]): void {
    this.players = news;
  }

  /** The server put a character of this machine's somewhere (what was told, checked). */
  heardPlace(value: unknown): void {
    const v = value as { o?: unknown; p?: unknown; y?: unknown } | null;
    const ok = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
    if (ok(v?.o) && Array.isArray(v.p) && v.p.length === 3 && v.p.every(ok) && ok(v.y)) this.places.push({ ref: v.o, position: v.p as [number, number, number], yaw: v.y });
  }

  /** The scenes the server has (null: this game has one fixed scene). */
  startScenes(): ReadonlySet<string> | null {
    const { scenes } = this;
    return scenes === null || this.game.scenes.rows === null ? null : new Set(scenes.in.map((s) => this.objects.numbers.id(s.s)).filter((id) => id !== undefined));
  }

  /** Which of the server's times a scene is in. */
  timeOf(scene: number): number {
    return this.scenes?.in.find((s) => s.s === scene)?.n ?? 1;
  }

  /** The start of a step: the players and the scenes become the server's; once everything is in, it is told. */
  follow(): void {
    const { table, session } = this;
    if (table === null) return;
    this.followPlayers(table);
    if (!this.followScenes(table)) return;
    // Everything is in: where the server put this machine's characters (one whose player does not have it yet, once they do).
    for (const p of this.places.splice(0)) {
      const id = table.idOf(p.ref);
      if (id !== null && this.isBeingTaken(id)) this.places.push(p);
      else if (id !== null && !this.host.elsewhere(id)) this.game.chars.placement.of(id)?.requestRespawn([...p.position], p.yaw);
    }
    const here = this.scenes!.in.filter((s) => this.objects.isIn(s.s)).map((s): [number, number] => [s.s, this.objects.times.get(s.s) ?? s.n]);
    const said = JSON.stringify(here);
    if (said === this.saidReady || (session.state !== 'loading' && session.state !== 'in')) return;
    this.saidReady = said;
    session.ready(here);
  }

  /** The players are those the server has; each drives here what they drive there. */
  private followPlayers(table: Replica): void {
    const news = this.players;
    if (news === null || news === this.settled) return;
    // The players here have their seats before the server's game has them in it.
    const told = [...news, ...this.own.filter((o) => !news.some((p) => p.slot === o.slot)).map((o) => ({ ...o, ref: 0 }))];
    const out: RosterEntry[] = [];
    const now = new Map<number, Seated>();
    let found = true;
    for (const [slot, s] of this.seated) if (told.find((p) => p.slot === slot)?.id !== s.id) out.push({ op: 'leave', slot });
    for (const p of told) {
      const before = this.seated.get(p.slot);
      const s = before?.id === p.id ? before : undefined;
      const local = p.machine === table.machine;
      if (s === undefined || s.name !== p.name || s.local !== local) out.push({ op: 'join', slot: p.slot, id: p.id, name: p.name, local, character: 'given' });
      // An object that is not here yet: it is looked for again at the next step.
      const drives = p.ref === 0 ? null : table.idOf(p.ref);
      if (p.ref !== 0 && (drives === null || !this.game.sim.entities.has(drives))) found = false;
      if (drives !== (s?.drives ?? null)) out.push({ op: 'drive', slot: p.slot, entityId: drives });
      now.set(p.slot, { id: p.id, name: p.name, local, drives });
    }
    this.seated = now;
    if (found) this.settled = news;
    if (out.length > 0) this.game.players.deliver(out);
  }

  /** Whether an object is, or is under, what the server has a player at this machine drive who does not drive it here yet. */
  isBeingTaken(id: string): boolean {
    const { table, game } = this;
    const taken = (this.players ?? []).filter((p) => p.machine === table?.machine && p.ref !== 0).flatMap((p) => {
      const drives = table?.idOf(p.ref) ?? null;
      return drives === null || game.players.roster.get(p.slot)?.drives === drives ? [] : [drives];
    });
    if (taken.length === 0) return false;
    for (let at: string | null = id; at !== null; at = game.sim.parentOf(at) ?? null) if (taken.includes(at)) return true;
    return false;
  }

  /** What the players drive may have left the game: it is looked for again. */
  objectsWent(): void {
    this.settled = null;
  }

  /**
   * The scenes are those the server has: what is missing is loaded (the old
   * ones stay until it is in), what came in there again is made anew, and a
   * scene only its kept objects are left of is passed through for them. True:
   * everything is in.
   */
  private followScenes(table: Replica): boolean {
    const { scenes, sim } = this.game;
    const { objects } = this;
    const news = this.scenes!;
    if (scenes.rows === null) return true;
    const wanted = new Set(news.in.map((s) => s.s));
    // The scenes of kept objects that are not here yet.
    const through = new Set<number>();
    for (const ref of news.kept) {
      const scene = objects.numbers.sceneOf(ref);
      if (objects.keptId(table, ref) === null && scene >= 0 && !objects.isIn(scene)) through.add(scene);
    }
    const extra = [...scenes.documents()].map(([id]) => id).filter((id) => !wanted.has(objects.numbers.of(id)));
    let all = true;
    let takesOut = false;
    for (const s of [...news.in, ...[...through].filter((n) => !wanted.has(n)).map((n) => ({ s: n, n: 1, at: undefined, t: undefined }))]) {
      const sceneId = objects.numbers.id(s.s);
      if (sceneId === undefined) continue;
      if (scenes.isLoaded(sceneId)) {
        if (objects.times.get(s.s) === s.n || through.has(s.s)) continue;
        all = false;
        scenes.enqueue({ op: 'reload', sceneId });
        continue;
      }
      all = false;
      if (scenes.isLoading(sceneId)) continue;
      const tried = this.tries.get(s.s) ?? { n: 0, next: 0 };
      if (sim.simTime < tried.next) continue;
      if (tried.n >= SCENE_TRIES) {
        this.session.giveUp('A level of this game could not be loaded.');
        return false;
      }
      this.tries.set(s.s, { n: tried.n + 1, next: sim.simTime + SCENE_TRY_S });
      // What the server does not have goes as the first of its scenes comes in.
      const unload = through.has(s.s) || takesOut ? [] : extra;
      takesOut ||= !through.has(s.s);
      scenes.enqueue({ op: 'load', sceneId, ...(s.at !== undefined ? { at: s.at } : {}), transition: s.t !== undefined ? { unload, fade: s.t.f, color: s.t.c, waitReady: true } : { ...READY_WAIT, unload } });
    }
    if (!all) return false;
    this.tries.clear();
    this.settleScenes(table, news, extra);
    return true;
  }

  /** Every scene the server has is in: what it does not have goes, and what is told beside them holds here too. */
  private settleScenes(table: Replica, news: ScenesNews, extra: readonly string[]): void {
    const { scenes, chars, environment, entities, kept } = this.game;
    const { objects } = this;
    // The objects the server kept of a scene that goes stay here too.
    for (const ref of extra.length > 0 ? news.kept : []) {
      const id = objects.keptId(table, ref);
      if (id !== null && !kept.has(id)) entities.setKept(id, true);
    }
    for (const sceneId of extra) if (scenes.opProblem('unload', sceneId) === null) scenes.enqueue({ op: 'unload', sceneId });
    if (news.spawn !== this.spawnHeard) {
      this.spawnHeard = news.spawn;
      chars.activeSpawn = news.spawn === '' ? null : news.spawn;
    }
    if (news.listed !== scenes.listedIndex()) scenes.follow(news.listed);
    const active = objects.numbers.id(news.active);
    if (active !== undefined && environment.activeScene() !== active && scenes.isLoaded(active)) environment.activate(active);
  }
}
