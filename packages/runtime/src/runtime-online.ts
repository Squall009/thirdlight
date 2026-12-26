/**
 * The running game's part in an online game: what a session (`online/`)
 * tells and hears is put into this machine's simulation here, and what
 * happens in it is told.
 *
 * Every machine runs the whole game. The server decides what is the same for
 * everybody and each player's machine its own players' characters; what
 * another machine decides stands still here (`away`: its scripts do not run,
 * nothing moves it) and is shown as that machine tells. A player's machine
 * follows the server's scenes and its list of players, and starts its run
 * over when it comes in and when the server's does.
 *
 * What the connections bring rides on the step's frame, and everything here
 * happens at set points of a step (`boundary`, `receive`, `before`, `send`),
 * so a recording of one machine plays the same again.
 *
 * A game that is not in a session has nothing of this running.
 */
import type { EntityV3 } from '@thirdlight/project-model';
import { sharedObjects } from '@thirdlight/project-model';

import type { ActionFrame } from './actions';
import { yawOf } from './character-moves';
import type { EnvironmentDirector } from './environment-director';
import type { KeptObjects } from './kept';
import { takeNetEvents, type NetEventRecord } from './net';
import { MAX_FRAME_ONLINE_ENTRIES, validateOnlineEntry, type OnlineEntry } from './online/entries';
import type { OnlinePlayer, Refusal, Welcome } from './online/messages';
import { copyId, copyRef, MACHINES_MAX, prefabSharing, SceneNumbers, serialOf, type PrefabSharing } from './online/numbers';
import { Replica, SERVER, type CopyNews, type NewObject, type ObjectPart, type ReplicaWorld, type SharedPart } from './online/replica';
import { PlayerSession, ServerSession, type ServerRules, type SessionPort } from './online/session';
import type { JoinOptions, OnlineControl, OnlineSetup, OnlineView } from './online/setup';
import { readPlayersNews, readScenesNews, type PlayerNews, type ScenesNews } from './online/news';
import type { RosterEntry } from './player-input';
import type { RuntimeCharacters } from './runtime-characters';
import type { RuntimeEntities } from './runtime-entities';
import type { RuntimeFaults } from './runtime-faults';
import type { RuntimePlayers } from './runtime-players';
import type { RuntimeScenes, SceneRequestOf } from './runtime-scenes';
import type { RuntimeSim } from './runtime-sim';
import { READY_WAIT } from './scene-control';
import type { SocketSystem } from './sockets';
import { MAX_LIVE_SPAWNED } from './spawn';
import type { TransformState } from './types';
import type { RuntimeViews } from './views';

/** Where a copy that came into the game comes from. */
export interface CopyOrigin {
  /** The object whose script asked for it. */
  readonly origin?: string;
  /** The property values it was spawned with. */
  readonly properties?: Readonly<Record<string, unknown>>;
  /** The player it was made for. */
  readonly slot?: number;
}

/** The parts of the runtime an online game reaches (some are made after it: read when they are needed). */
export interface OnlineParts {
  readonly sim: RuntimeSim;
  readonly faults: RuntimeFaults;
  readonly kept: KeptObjects;
  readonly chars: RuntimeCharacters;
  readonly scenes: RuntimeScenes;
  readonly entities: RuntimeEntities;
  readonly players: RuntimePlayers;
  readonly environment: EnvironmentDirector;
  readonly sockets: SocketSystem;
  readonly views: RuntimeViews;
  /** The objects of a game of one fixed scene, and who is in the game when it starts. */
  readonly startObjects: readonly EntityV3[];
  readonly startRoster: readonly RosterEntry[];
  /** The run's number: another one after every restart. */
  runNumber(): number;
  /** The run starts over at the next step's boundary. */
  restart(): void;
  /** Which objects' scripts run here changed. */
  awayChanged(): void;
}

const NOBODY: ReadonlySet<string> = new Set();
/** Further than this in one step it was put somewhere else, and is not drawn on the way there (metres). */
const JUMP_M = 5;
/** How often a scene the server has is asked for before this machine gives up, and the steps between the tries (seconds of game time each). */
const SCENE_TRIES = 5;
const SCENE_TRY_S = 1;

/** What is told once: a character goes somewhere; what a player asks the server for (another scene, a new run). */
const EVENT = Object.freeze({ place: 1, ask: 2 });

/** A port that carries nothing: a recording says itself what the connections brought. */
const SILENT_PORT: SessionPort = Object.freeze({ bind: () => undefined, open: () => undefined, send: () => undefined, close: () => undefined, buffered: () => 0, now: () => 0 });

type Came = { readonly scene: number; readonly document: readonly EntityV3[] } | { readonly objects: readonly EntityV3[]; readonly from: CopyOrigin };

/** What a copy was spawned with, beside its prefab and its place (short keys: it travels). */
interface CopyExtra {
  /** Its root's own property values, that it stays through scene changes, and the player it was made for. */
  readonly p?: Readonly<Record<string, unknown>>;
  readonly k?: true;
  readonly s?: number;
  /** The spawn numbers of all its objects, where they do not follow each other (a loaded save's). */
  readonly n?: readonly number[];
}

/** A player as this machine last asked for them (a player's machine). */
interface Seated {
  readonly id: string;
  readonly name: string;
  readonly local: boolean;
  readonly drives: string | null;
}

export class RuntimeOnline implements OnlineControl {
  /** The objects another machine decides, with what is under them: a new set whenever it changed. */
  away: ReadonlySet<string> = NOBODY;
  private readonly port: SessionPort;
  private readonly numbers: SceneNumbers;
  private server: ServerSession | null = null;
  private player: PlayerSession | null = null;
  private table: Replica | null = null;
  /** The run the table is of (-1: none yet). */
  private run = -1;
  /** What came into the game since the last boundary. */
  private came: Came[] = [];
  /** Objects whose machine changed since `away` was worked out: whether they are decided here now. */
  private readonly changed = new Map<string, boolean>();
  /** Which time each scene is in (by number): on a server how often it came in, on a player's machine which of the server's times that is. */
  private readonly times = new Map<number, number>();
  /** The numbers of the kept objects, which stay when their scene goes. */
  private readonly keptRefs = new Map<string, number>();
  /** The shared objects a player's machine decides when it plays them (their roots). */
  private readonly playable = new Set<string>();
  /** A server's: the machine of each player who is not at it, and the object each was given. */
  private readonly machines = new Map<number, number>();
  private readonly given = new Map<number, string>();
  private readonly prefabs = new Map<string, PrefabSharing | null>();
  /** The copy being brought in from another machine. */
  private bringing: CopyNews | null = null;
  // ---- A player's machine: what the server said ----
  private scenesNews: ScenesNews | null = null;
  private playersNews: readonly PlayerNews[] | null = null;
  /** The seats of the players at this machine. */
  private own: readonly OnlinePlayer[] = [];
  private seated = new Map<number, Seated>();
  /** The spawn point the server had last. */
  private spawnHeard = '';
  /** What the server was last told of the scenes here. */
  private saidReady = '';
  private readonly tries = new Map<number, { n: number; next: number }>();
  /** Where the server put this machine's characters (by their numbers), until its scenes are in. */
  private places: { readonly ref: number; readonly position: readonly [number, number, number]; readonly yaw: number }[] = [];
  // ---- What waits for a frame ----
  private events: NetEventRecord[] = [];
  private entries: OnlineEntry[] = [];
  private readonly passwords: string[] = [];
  private connections = 0;
  /** This machine's time in the step (ms). */
  private local = 0;
  private ended: Refusal | null = null;
  private seen: { readonly key: string; readonly view: OnlineView } | null = null;
  private readonly world: ReplicaWorld;
  /** The parts of the whole game's state: which scenes are in and who plays come first, everything else is about them. */
  private readonly shared: readonly SharedPart[];

  constructor(
    private readonly setup: OnlineSetup,
    /** The input is a recording's: nothing is really connected. */
    private readonly recorded: boolean,
    private readonly rt: OnlineParts,
    objectParts: readonly ObjectPart[] = [],
    gameParts: readonly SharedPart[] = [],
  ) {
    this.port = recorded ? SILENT_PORT : setup.port;
    this.port.bind((e) => void this.events.push(e));
    this.numbers = new SceneNumbers(rt.scenes.rows?.map((r) => r.sceneId) ?? ['']);
    this.shared = [...this.wholeParts(), ...gameParts];
    this.world = this.buildWorld(objectParts);
    if (setup.server !== undefined) this.serve(setup.server);
  }

  // ---- The host --------------------------------------------------------------

  view(): OnlineView {
    const { server, player } = this;
    const state: OnlineView['state'] = server !== null ? 'server' : player !== null && player.state !== 'over' ? player.state : 'alone';
    const at = state === 'alone' ? null : server !== null ? this.setup.server! : player!.welcome;
    const ping = player === null || player.rtt === null || state === 'alone' ? null : Math.round(player.rtt);
    const key = `${state}|${at?.name ?? ''}|${ping}|${this.ended?.code ?? ''}|${this.ended?.message ?? ''}`;
    if (this.seen?.key !== key) this.seen = { key, view: Object.freeze({ state, server: at === null ? null : Object.freeze({ name: at.name, message: at.message }), ping, ended: this.ended }) };
    return this.seen!.view;
  }

  join(to: JoinOptions): string | null {
    if (this.server !== null) return 'a server cannot join another one';
    return this.queue({ op: 'join', address: to.address, ...(to.names !== undefined ? { names: to.names } : {}) }, to.password ?? '');
  }

  leave(): void {
    this.queue({ op: 'leave' }, '');
  }

  private queue(raw: unknown, password: string): string | null {
    if (this.recorded) return null;
    const checked = validateOnlineEntry(raw);
    if (!checked.ok) return checked.message;
    if (this.entries.length >= MAX_FRAME_ONLINE_ENTRIES) return 'too much was asked for at once';
    this.entries.push(checked.entry);
    if (checked.entry.op === 'join') this.passwords.push(password);
    return null;
  }

  kick(slot: number, reason = '', ban = false): boolean {
    return this.server?.kick(slot, reason, ban) === true;
  }

  close(message: string): void {
    this.server?.close(message);
  }

  dispose(): void {
    this.server?.close('');
    this.player?.leave();
    this.port.dispose?.();
  }

  /** A game that others play in goes on whoever wants a break. */
  get goesOn(): boolean {
    return this.table !== null;
  }

  // ---- What rides on a frame ---------------------------------------------------

  /** Whether anything waits for a frame. */
  get waiting(): boolean {
    return this.events.length > 0 || this.entries.length > 0;
  }

  get waitingEvents(): number {
    return this.events.length;
  }

  get waitingEntries(): number {
    return this.entries.length;
  }

  takeEvents(room: number): NetEventRecord[] {
    return takeNetEvents(this.events, room);
  }

  takeEntries(room: number): OnlineEntry[] {
    return this.entries.splice(0, room);
  }

  /** The local time a step's frame carries for the session (undefined: it needs none, or the recording has it). */
  stamp(): number | undefined {
    return this.recorded || (this.server === null && this.player === null && this.entries.length === 0) ? undefined : this.port.now();
  }

  // ---- The step ------------------------------------------------------------------

  /** The start of a step, once the scenes, the copies, the players and a new run are in: what came is told apart, given to whoever decides it, and a player's machine follows its server. */
  boundary(): void {
    const table = this.table;
    if (table === null) return;
    const run = this.rt.runNumber();
    if (run !== this.run) this.newRun(table, run);
    else this.enroll(table);
    // A character that waited for its player came in as this machine's.
    const { controllers } = this.rt.chars;
    for (const id of controllers.ids) if (this.away.has(id) && controllers.driven(id)) controllers.setDriven(id, false);
    if (this.server !== null) this.assign(table);
    else this.follow(table, this.player!);
    this.settle(true);
  }

  /** The step's frame was sampled: the session hears what it brought, and shows what is due. */
  receive(action: ActionFrame): void {
    if (action.online !== undefined) for (const e of action.online) this.heed(e, action.netTime ?? this.local);
    const session = this.server ?? this.player;
    if (session === null) return;
    this.local = action.netTime ?? this.local;
    session.receive(action.session, this.local, 1000 / this.rt.sim.hz);
    this.table?.pose();
    this.settle(false);
    if (this.player?.state === 'over') this.player = null;
  }

  /** The step's copy of the transforms was made: what another machine moved is drawn on its way from where it was. */
  before(backup: ReadonlyMap<string, TransformState>): void {
    const { committed } = this.rt.sim;
    if (this.table === null || committed === null) return;
    this.table.eachPosed((id) => {
      const was = committed.get(id);
      const now = backup.get(id);
      if (was === undefined || now === undefined) return;
      if ((was.position[0] - now.position[0]) ** 2 + (was.position[1] - now.position[1]) ** 2 + (was.position[2] - now.position[2]) ** 2 > JUMP_M * JUMP_M) return;
      for (let i = 0; i < 3; i += 1) now.position[i] = was.position[i]!;
      for (let i = 0; i < 4; i += 1) now.rotation[i] = was.rotation[i]!;
      for (let i = 0; i < 3; i += 1) now.scale[i] = was.scale[i]!;
    });
  }

  /** The step is done: what changed is told. */
  send(): void {
    (this.server ?? this.player)?.send();
  }

  private heed(e: OnlineEntry, local: number): void {
    if (this.server !== null) return;
    this.player?.leave();
    this.player = null;
    if (e.op === 'leave') return;
    const names = e.names ?? this.rt.players.view().filter((p) => p.local).map((p) => p.name);
    this.ended = null;
    this.local = local;
    this.player = new PlayerSession(this.port, { build: this.setup.build, hz: this.rt.sim.hz, enter: (w) => this.enter(w), again: (scenes) => this.again(scenes), out: (why) => this.out(why) }, { address: e.address, id: this.setup.playerId ?? 'player', names: names.length > 0 ? names : [''], password: this.passwords.shift() ?? '' }, local, () => (this.connections += 1));
  }

  // ---- The table of the objects ----------------------------------------------------

  private tableFor(machine: number, serial: number): Replica {
    this.table = new Replica(this.world, machine);
    this.run = -1;
    this.came = [];
    this.rt.entities.spawnRequests.numberFrom(serial, MACHINES_MAX);
    return this.table;
  }

  /** A run begins with nothing told of it: everything in the game is as authored on every machine. */
  private newRun(table: Replica, run: number): void {
    const again = this.run >= 0;
    this.run = run;
    table.clear();
    this.times.clear();
    this.keptRefs.clear();
    this.playable.clear();
    this.given.clear();
    this.changed.clear();
    this.away = NOBODY;
    this.saidReady = '';
    this.places = [];
    this.tries.clear();
    // The scenes that are in, whenever they came, and the copies made since the run began.
    const copies = this.came.filter((c) => !('scene' in c));
    this.came = this.rt.scenes.rows === null ? [{ scene: 0, document: this.rt.startObjects }] : [...this.rt.scenes.documents()].map(([id, document]) => ({ scene: this.numbers.of(id), document }));
    this.came.push(...copies);
    this.enroll(table);
    if (again) this.server?.restarted();
    this.rt.awayChanged();
  }

  /** A scene came in: everything its document has, in its order. */
  sceneArrived(sceneId: string, document: readonly EntityV3[]): void {
    if (this.table !== null) this.came.push({ scene: this.numbers.of(sceneId), document });
  }

  /** A spawned copy came in. */
  copyArrived(objects: readonly EntityV3[], from: CopyOrigin): void {
    if (this.table === null) return;
    // One another machine made is known already: it is in the game now.
    if (this.bringing !== null) this.table.add(this.copyObjects(this.bringing) ?? [], SERVER, this.bringing);
    else this.came.push({ objects, from });
  }

  /** Objects left the game. */
  gone(ids: ReadonlySet<string>): void {
    if (this.table === null) return;
    this.table.remove(ids);
    for (const id of ids) {
      this.keptRefs.delete(id);
      this.playable.delete(id);
    }
    if (this.away.size > 0 && [...ids].some((id) => this.away.has(id))) this.away = new Set([...this.away].filter((id) => !ids.has(id)));
  }

  private enroll(table: Replica): void {
    if (this.came.length === 0) return;
    const came = this.came;
    this.came = [];
    for (const c of came) {
      if ('scene' in c) this.enrollScene(table, c.scene, c.document);
      else this.enrollCopy(table, c.objects, c.from);
    }
  }

  private enrollScene(table: Replica, scene: number, document: readonly EntityV3[]): void {
    this.times.set(scene, this.server !== null ? (this.times.get(scene) ?? 0) + 1 : (this.scenesNews?.in.find((s) => s.s === scene)?.n ?? 1));
    const shared = sharedObjects(document as unknown as Parameters<typeof sharedObjects>[0]);
    const roots: NewObject[] = [];
    const rest: NewObject[] = [];
    document.forEach((e, place) => {
      const ref = this.numbers.ref(scene, place);
      if (this.rt.kept.has(e.id)) this.keptRefs.set(e.id, ref);
      const s = shared.get(e.id);
      if (s === undefined || table.has(e.id) || !this.rt.sim.entities.has(e.id)) return;
      (s.root === e.id ? roots : rest).push({ id: e.id, ref, scene, root: s.root });
      if (s.root === e.id && s.by === 'player') this.playable.add(e.id);
    });
    table.add([...roots, ...rest], SERVER);
  }

  private sharingOf(prefabId: string): PrefabSharing | null {
    const known = this.prefabs.get(prefabId);
    if (known !== undefined) return known;
    const def = this.rt.entities.prefabs.get(prefabId);
    const sharing = def === undefined ? null : prefabSharing(def);
    this.prefabs.set(prefabId, sharing);
    return sharing;
  }

  private enrollCopy(table: Replica, objects: readonly EntityV3[], from: CopyOrigin): void {
    const root = objects[0]!;
    const prefabId = (root.components as { prefab?: { prefabId?: string } }).prefab?.prefabId;
    if (prefabId === undefined || !this.rt.sim.entities.has(root.id)) return;
    const sharing = this.sharingOf(prefabId);
    if (sharing === null) return;
    const serials = objects.map((e) => serialOf(e.id));
    const inOrder = serials.every((n, i) => n === serials[0]! + i * MACHINES_MAX);
    const t = root.components.transform;
    const extra: CopyExtra = {
      ...(from.properties !== undefined ? { p: from.properties } : {}),
      ...((root as { keepLoaded?: boolean }).keepLoaded === true ? { k: true } : {}),
      ...(from.slot !== undefined ? { s: from.slot } : {}),
      ...(inOrder ? {} : { n: serials }),
    };
    const copy: CopyNews = { prefabId, serial: serials[0]!, position: t.position, rotation: t.rotation, scale: t.scale, extra };
    if (sharing.by === 'player') this.playable.add(root.id);
    table.add(this.copyObjects(copy) ?? [], table.machine, copy);
  }

  /** The objects of a copy that are shared, by the numbers it was told with (null: this game has no such prefab, or the news makes no sense). */
  private copyObjects(copy: CopyNews): NewObject[] | null {
    const def = this.rt.entities.prefabs.get(copy.prefabId);
    const sharing = this.sharingOf(copy.prefabId);
    if (def === undefined || sharing === null) return null;
    const serials = this.copySerials(copy, def.entities.length);
    return sharing.places.map((i) => ({ id: copyId(serials[i]!), ref: copyRef(serials[i]!), scene: -1, root: copyId(serials[0]!) }));
  }

  private copySerials(copy: CopyNews, count: number): number[] {
    const own = (copy.extra as CopyExtra | null)?.n;
    if (Array.isArray(own) && own.length === count && own[0] === copy.serial && own.every((n) => Number.isSafeInteger(n) && n > 0)) return own as number[];
    return Array.from({ length: count }, (_, i) => copy.serial + i * MACHINES_MAX);
  }

  // ---- What the table reaches of the game --------------------------------------------

  private buildWorld(parts: readonly ObjectPart[]): ReplicaWorld {
    const { rt } = this;
    return {
      parts,
      shared: this.shared,
      transform: (id) => rt.sim.curr.get(id),
      authored: (id) => rt.sim.entities.get(id)?.transform,
      free: (id) => !rt.sockets.rides(id) && !rt.views.held.has(id),
      standsOn: (id) => this.standsOn(id),
      worldPose: (id, position, rotation) => rt.sim.worldTransformOf(id, position, rotation),
      copyObjects: (copy) => this.copyObjects(copy),
      bring: (copy) => this.bring(copy),
      take: (rootId) => rt.entities.removeSpawned(rootId),
      decided: (ids, here) => {
        for (const id of ids) this.changed.set(id, here);
      },
      happened: (kind, value) => this.happened(kind, value),
    };
  }

  private wholeParts(): SharedPart[] {
    const json = <T>(name: string, now: () => T, mark: () => unknown, read: (v: unknown) => T, apply: (v: T) => void): SharedPart => ({ name, mark, write: (w) => w.json(now()), read: (r) => read(r.json()), apply: (v) => apply(v as T) });
    return [
      json('scenes', () => this.scenesNow(), () => JSON.stringify(this.scenesNow()), readScenesNews, (v) => void (this.scenesNews = v)),
      json('players', () => this.playersNow(), () => this.rt.players.view(), readPlayersNews, (v) => void (this.playersNews = v)),
    ];
  }

  private standsOn(id: string): string | null {
    const { sim, chars } = this.rt;
    if (!chars.controllers.has(id) || sim.parentOf(id) !== null) return null;
    return chars.controllers.heldEntityId(id) ?? chars.controllers.groundEntityId(id);
  }

  /** A copy another machine made comes into the game. */
  private bring(copy: CopyNews): void {
    const { entities } = this.rt;
    const def = entities.prefabs.get(copy.prefabId);
    if (def === undefined || entities.spawned.size + def.entities.length > MAX_LIVE_SPAWNED) return;
    const extra = (copy.extra ?? {}) as CopyExtra;
    this.bringing = copy;
    try {
      entities.addToldCopy(def, this.copySerials(copy, def.entities.length).map(copyId), {
        position: [copy.position[0]!, copy.position[1]!, copy.position[2]!],
        rotation: [copy.rotation[0]!, copy.rotation[1]!, copy.rotation[2]!, copy.rotation[3]!],
        scale: [copy.scale[0]!, copy.scale[1]!, copy.scale[2]!],
        ...(extra.k === true ? { keepLoaded: true as const } : {}),
        ...(typeof extra.p === 'object' && extra.p !== null ? { properties: extra.p } : {}),
      }, typeof extra.s === 'number' ? extra.s : null);
    } finally {
      this.bringing = null;
    }
    if (this.sharingOf(copy.prefabId)?.by === 'player') this.playable.add(copyId(copy.serial));
  }

  // ---- Who decides ------------------------------------------------------------------------

  /**
   * What this machine decides changed. An object it does not decide any more
   * stands still at once; one it decides from now on wakes at a step's start
   * (`start`), when whoever left with it is out of the game too.
   */
  private settle(start: boolean): void {
    if (this.changed.size === 0) return;
    const { controllers, placement } = this.rt.chars;
    const { curr, entities } = this.rt.sim;
    const away = new Set(this.away);
    let news = false;
    for (const [id, here] of this.changed) {
      if (here && !start) continue;
      this.changed.delete(id);
      if (!entities.has(id) || away.has(id) !== here) continue;
      news = true;
      if (here) away.delete(id);
      else away.add(id);
      if (!controllers.has(id)) continue;
      controllers.setDriven(id, here);
      // It goes on from where it was last seen, from rest.
      const t = here ? curr.get(id) : undefined;
      if (t !== undefined) placement.of(id)?.requestRespawn([t.position[0], t.position[1], t.position[2]], yawOf(t.rotation));
    }
    if (!news) return;
    this.away = away.size === 0 ? NOBODY : away;
    this.rt.awayChanged();
  }

  private idle: { readonly off: ReadonlySet<string>; readonly away: ReadonlySet<string>; readonly set: ReadonlySet<string> } | null = null;

  /** The switched-off objects (`off`) with those another machine decides: no script of theirs runs here (the same set while neither changes). */
  idleWith(off: ReadonlySet<string>): ReadonlySet<string> {
    if (this.away.size === 0) return off;
    if (off.size === 0) return this.away;
    if (this.idle === null || this.idle.off !== off || this.idle.away !== this.away) this.idle = { off, away: this.away, set: new Set([...off, ...this.away]) };
    return this.idle.set;
  }

  /** Whether this is a player's machine in a server's game. */
  get guest(): boolean {
    return this.player !== null && this.table !== null;
  }

  /** The scenes are the server's to change: it is told what a player asks for; its own scripts and triggers do the rest. False: they are this machine's. */
  scenesElsewhere(request: SceneRequestOf): boolean {
    if (!this.guest) return false;
    if (request.from === 'player') this.table!.tell(EVENT.ask, request.op, SERVER);
    return true;
  }

  /** A new run is the server's to start: it is told a player asked for one (`asked`; a script of the game asks there by itself). False: it is this machine's. */
  restartElsewhere(asked: boolean): boolean {
    if (!this.guest) return false;
    if (asked) this.table!.tell(EVENT.ask, { op: 'restart' }, SERVER);
    return true;
  }

  /** A character another machine decides is not put anywhere here: a server says where, a player's machine leaves it to the others. */
  placedElsewhere(id: string, position: readonly [number, number, number], yaw?: number): boolean {
    if (!this.away.has(id)) return false;
    const owner = this.table!.ownerOf(id);
    const t = this.rt.sim.curr.get(id);
    if (this.server !== null && owner !== null && t !== undefined) this.table!.tell(EVENT.place, { o: this.table!.refOf(id), p: [...position], y: yaw ?? yawOf(t.rotation) }, owner);
    return true;
  }

  private happened(kind: number, value: unknown): void {
    if (kind === EVENT.ask && this.server !== null) return this.asked(value);
    if (kind !== EVENT.place || this.player === null) return;
    const v = value as { o?: unknown; p?: unknown; y?: unknown };
    const ok = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
    if (ok(v?.o) && Array.isArray(v.p) && v.p.length === 3 && v.p.every(ok) && ok(v.y)) this.places.push({ ref: v.o, position: v.p as [number, number, number], yaw: v.y });
  }

  /** A player asks for another scene, or for a new run. */
  private asked(value: unknown): void {
    const { scenes } = this.rt;
    const v = value as { op?: unknown; sceneId?: unknown; index?: unknown } | null;
    if (v?.op === 'restart') return this.rt.restart();
    if (v?.op === 'listed') return typeof v.index === 'number' ? scenes.requestListed(v.index) : undefined;
    if (v?.op !== 'load' && v?.op !== 'unload' && v?.op !== 'reload') return;
    if (scenes.opProblem(v.op, v.sceneId) !== null) return;
    scenes.enqueue(v.op === 'load' ? { op: v.op, sceneId: v.sceneId as string, transition: READY_WAIT } : { op: v.op, sceneId: v.sceneId as string });
  }

  // ---- The server ----------------------------------------------------------------------------

  private serve(rules: ServerRules): void {
    const table = this.tableFor(SERVER, MACHINES_MAX);
    this.server = new ServerSession(this.port, {
      build: this.setup.build,
      hz: this.rt.sim.hz,
      scenes: () => this.scenesNow(),
      arrive: (players) => this.arrive(players),
      depart: (players) => this.depart(players),
      log: (text) => this.setup.log?.(text),
    }, rules, table);
  }

  private arrive(players: readonly OnlinePlayer[]): void {
    for (const p of players) this.machines.set(p.slot, p.machine);
    this.rt.players.deliver(players.map((p) => ({ op: 'join', slot: p.slot, id: p.id, name: p.name, local: false })));
  }

  private depart(players: readonly OnlinePlayer[]): void {
    for (const p of players) {
      this.machines.delete(p.slot);
      this.given.delete(p.slot);
    }
    this.rt.players.deliver(players.map((p) => ({ op: 'leave', slot: p.slot })));
  }

  /** Every player's machine decides the character they play, from the moment they have it. */
  private assign(table: Replica): void {
    const { players, chars } = this.rt;
    for (const { slot, entityId } of players.view()) {
      const machine = this.machines.get(slot);
      if (machine === undefined) continue;
      const root = entityId !== null && this.playable.has(entityId) ? entityId : undefined;
      const had = this.given.get(slot);
      // What they played before is the server's again.
      if (had !== undefined && had !== root && table.ownerOf(had) === machine) table.give(had, SERVER);
      if (root === undefined) {
        this.given.delete(slot);
        continue;
      }
      this.given.set(slot, root);
      if (table.ownerOf(root) === machine) continue;
      // Where it was just put is where they get it.
      chars.placement.of(root)?.respawn3DNow();
      table.give(root, machine);
    }
  }

  private playersNow(): PlayerNews[] {
    return this.rt.players.view().map((p) => ({ slot: p.slot, id: p.id, name: p.name, machine: this.machines.get(p.slot) ?? SERVER, ref: p.entityId === null ? 0 : this.table!.refOf(p.entityId) }));
  }

  private scenesNow(): ScenesNews {
    const { scenes, environment, chars, kept } = this.rt;
    const n = (id: string): number => this.numbers.of(id);
    const active = environment.activeScene();
    return {
      in: scenes.rows === null ? [{ s: 0, n: 1 }] : scenes.heading().map((h) => ({
        s: n(h.sceneId),
        n: (this.times.get(n(h.sceneId)) ?? 0) + (h.coming ? 1 : 0),
        ...(h.at !== undefined ? { at: h.at } : {}),
        ...(h.transition !== undefined ? { t: { f: h.transition.fade, c: h.transition.color } } : {}),
      })),
      kept: kept.orphanList().map((e) => this.keptRefs.get(e.id) ?? this.table!.refOf(e.id) - 1).filter((ref) => ref >= 0),
      active: active === null ? -1 : n(active),
      listed: scenes.listedIndex(),
      spawn: chars.activeSpawn ?? '',
    };
  }

  // ---- A player's machine ----------------------------------------------------------------------

  private enter(w: Welcome): Replica {
    const table = this.tableFor(w.machine, w.serial);
    this.scenesNews = readScenesNews(w.scenes);
    this.playersNews = w.players.map((p) => ({ ...p, ref: 0 }));
    this.own = w.players.filter((p) => p.machine === w.machine);
    this.spawnHeard = '';
    this.seated = new Map(this.rt.players.view().map((p) => [p.slot, { id: p.id, name: p.name, local: p.local, drives: null }]));
    // The players here take the seats the server has for them before the run starts over.
    this.followPlayers(table);
    this.rt.restart();
    return table;
  }

  private again(scenes: unknown): void {
    this.scenesNews = readScenesNews(scenes);
    this.spawnHeard = '';
    this.rt.restart();
  }

  /** The game is this machine's own again, from its start on. */
  private out(why: Refusal): void {
    this.ended = why.code === 'closed' && why.message === '' ? null : why;
    if (this.table === null) return;
    this.table = null;
    this.came = [];
    this.changed.clear();
    this.away = NOBODY;
    const { players, entities, chars } = this.rt;
    for (const id of chars.controllers.ids) chars.controllers.setDriven(id, true);
    entities.spawnRequests.numberFrom(entities.spawnRequests.serial + MACHINES_MAX, 1);
    players.deliver([...players.view().map((p) => ({ op: 'leave' as const, slot: p.slot })), ...this.rt.startRoster]);
    this.scenesNews = null;
    this.playersNews = null;
    this.rt.awayChanged();
    this.rt.restart();
  }

  private follow(table: Replica, session: PlayerSession): void {
    this.followPlayers(table);
    if (!this.followScenes(table)) return;
    // Everything is in: where the server put this machine's characters.
    for (const p of this.places.splice(0)) {
      const id = table.idOf(p.ref);
      if (id !== null && !this.away.has(id)) this.rt.chars.placement.of(id)?.requestRespawn([...p.position], p.yaw);
    }
    const here = this.scenesNews!.in.filter((s) => this.isIn(s.s)).map((s): [number, number] => [s.s, this.times.get(s.s) ?? s.n]);
    const said = JSON.stringify(here);
    if (said === this.saidReady || (session.state !== 'loading' && session.state !== 'in')) return;
    this.saidReady = said;
    session.ready(here);
  }

  /** The players are those the server has; each drives here what they drive there. */
  private followPlayers(table: Replica): void {
    if (this.playersNews === null) return;
    // The players here have their seats before the server's game has them in it.
    const told = [...this.playersNews, ...this.own.filter((o) => !this.playersNews!.some((p) => p.slot === o.slot)).map((o) => ({ ...o, ref: 0 }))];
    const out: RosterEntry[] = [];
    const now = new Map<number, Seated>();
    for (const [slot, s] of this.seated) if (told.find((p) => p.slot === slot)?.id !== s.id) out.push({ op: 'leave', slot });
    for (const p of told) {
      const before = this.seated.get(p.slot);
      const s = before?.id === p.id ? before : undefined;
      const local = p.machine === table.machine;
      if (s === undefined || s.name !== p.name || s.local !== local) out.push({ op: 'join', slot: p.slot, id: p.id, name: p.name, local, character: 'given' });
      const drives = p.ref === 0 ? null : table.idOf(p.ref);
      if (drives !== (s?.drives ?? null)) out.push({ op: 'drive', slot: p.slot, entityId: drives });
      now.set(p.slot, { id: p.id, name: p.name, local, drives });
    }
    this.seated = now;
    if (out.length > 0) this.rt.players.deliver(out);
  }

  /** An object that stays when its scene goes, by its number (null: it is not here). */
  private keptId(table: Replica, ref: number): string | null {
    for (const [id, r] of this.keptRefs) if (r === ref) return id;
    return table.idOf(ref + 1);
  }

  /** Whether a scene of the server's is in the game here. */
  private isIn(scene: number): boolean {
    const id = this.numbers.id(scene);
    return this.rt.scenes.rows === null || (id !== undefined && this.rt.scenes.isLoaded(id));
  }

  /**
   * The scenes are those the server has: what is missing is loaded (the old
   * ones stay until it is in), what came in there again is made anew, and a
   * scene only its kept objects are left of is passed through for them. True:
   * everything is in.
   */
  private followScenes(table: Replica): boolean {
    const { scenes, chars, environment, entities, kept, sim } = this.rt;
    const news = this.scenesNews!;
    if (scenes.rows === null) return true;
    const wanted = new Map(news.in.map((s) => [s.s, s]));
    // The scenes of kept objects that are not here yet.
    const through = new Set<number>();
    for (const ref of news.kept) {
      const scene = this.numbers.sceneOf(ref);
      if (this.keptId(table, ref) === null && scene >= 0 && !this.isIn(scene)) through.add(scene);
    }
    const extra = [...scenes.documents()].map(([id]) => id).filter((id) => !wanted.has(this.numbers.of(id)));
    let all = true;
    let takesOut = false;
    for (const s of [...news.in, ...[...through].filter((n) => !wanted.has(n)).map((n) => ({ s: n, n: 1, at: undefined, t: undefined }))]) {
      const sceneId = this.numbers.id(s.s);
      if (sceneId === undefined) continue;
      if (scenes.isLoaded(sceneId)) {
        if (this.times.get(s.s) === s.n || through.has(s.s)) continue;
        all = false;
        scenes.enqueue({ op: 'reload', sceneId });
        continue;
      }
      all = false;
      if (scenes.isLoading(sceneId)) continue;
      const tried = this.tries.get(s.s) ?? { n: 0, next: 0 };
      if (sim.simTime < tried.next) continue;
      if (tried.n >= SCENE_TRIES) {
        this.player!.leave();
        this.ended = { code: 'closed', message: 'A level of this game could not be loaded.' };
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
    // The objects the server kept of a scene that goes stay here too.
    for (const ref of extra.length > 0 ? news.kept : []) {
      const id = this.keptId(table, ref);
      if (id !== null && !kept.has(id)) entities.setKept(id, true);
    }
    for (const sceneId of extra) if (scenes.opProblem('unload', sceneId) === null) scenes.enqueue({ op: 'unload', sceneId });
    if (news.spawn !== this.spawnHeard) {
      this.spawnHeard = news.spawn;
      chars.activeSpawn = news.spawn === '' ? null : news.spawn;
    }
    if (news.listed !== scenes.listedIndex()) scenes.follow(news.listed);
    const active = this.numbers.id(news.active);
    if (active !== undefined && environment.activeScene() !== active && scenes.isLoaded(active)) environment.activate(active);
    return true;
  }
}
