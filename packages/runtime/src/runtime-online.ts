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
import { isPlainObject } from '@thirdlight/shared';

import type { ActionFrame } from './actions';
import { yawOf } from './character-moves';
import type { OnlineEntry } from './online/entries';
import { onlineApi } from './online/api';
import { OnlineCalls } from './online/calls';
import { EVENT, type CopyOrigin, type OnlineGame } from './online/game';
import { OnlineGuest } from './online/guest';
import { OnlineInbox } from './online/inbox';
import type { Refusal } from './online/messages';
import { readPlayersNews, readScenesNews } from './online/news';
import { MACHINES_MAX } from './online/numbers';
import { OnlineObjects } from './online/objects';
import { onlineState, type OnlineState } from './online/parts';
import { Replica, SERVER, type ObjectPart, type ReplicaWorld, type SharedPart } from './online/replica';
import { OnlineServed } from './online/served';
import type { OnlineSeat, SessionPort } from './online/session';
import { OnlineWorlds } from './online/worlds';
import type { JoinOptions, OnlineControl, OnlineSetup, OnlineView } from './online/setup';
import type { SceneRequestOf } from './runtime-scenes';
import type { TransformState } from './types';
import type { PrimitiveEventRecord } from './types-behavior';
import type { BehaviorOnline, OnlineGameFound, OnlineHosted, OnlineHostOptions } from './types-online';

const NOBODY: ReadonlySet<string> = new Set();
const NO_MACHINES: ReadonlySet<number> = new Set();
/** s: a server's clock this far from what it told is told anew. */
const CLOCK_OFF_S = 0.05;
/** Further than this in one step it was put somewhere else, and is not drawn on the way there (metres). */
const JUMP_M = 5;

/** A port that carries nothing: a recording says itself what the connections brought. */
const SILENT_PORT: SessionPort = Object.freeze({ bind: () => undefined, open: () => undefined, send: () => undefined, close: () => undefined, buffered: () => 0, now: () => 0 });

export class RuntimeOnline implements OnlineControl {
  /** The objects another machine decides, with what is under them: a new set whenever it changed. */
  away: ReadonlySet<string> = NOBODY;
  /** `ctx.online`. */
  readonly api: BehaviorOnline;
  /** The server this machine started beside its game, and the games it found on the local network. */
  private host_: OnlineHosted | null = null;
  private games: readonly OnlineGameFound[] = [];
  /** What waits for a frame. */
  readonly inbox: OnlineInbox;
  /** Where the calls of scripts are made. */
  readonly calls: OnlineCalls;
  /** The changes of the voxel worlds. */
  private readonly worlds: OnlineWorlds;
  private readonly port: SessionPort;
  private readonly build: string;
  private readonly objects: OnlineObjects;
  private readonly world: ReplicaWorld;
  private readonly served: OnlineServed | null = null;
  private joined: OnlineGuest | null = null;
  private table: Replica | null = null;
  /** The run the table is of (-1: none yet). */
  private run = -1;
  /** The run that was the server's, once this machine is out of it: its own starts at the next step. */
  private left = -1;
  /** Objects whose machine changed since `away` was worked out: whether they are decided here now. */
  private readonly changed = new Map<string, boolean>();
  private connections = 0;
  private joins = 0;
  /** This machine's time in the step (ms). */
  private local = 0;
  /** s: the clock of the server's game less the time at its machine, as it told last. */
  private clock = 0;
  private ended: Refusal | null = null;
  private seen: { readonly key: string; readonly view: OnlineView } | null = null;
  /** What scripts can ask of this machine's game (made when the first call of another machine's comes). */
  private asked: PropertyDescriptorMap | null = null;
  /** What this machine's own game kept under names, while it is in another one's. */
  private kept: ReadonlyMap<string, unknown> | null = null;
  /** What the server says of objects that are not networked, while a script of this machine is at them (by part and object). */
  private readonly waiting = new Map<string, () => void>();
  private resting: { readonly off: ReadonlySet<string>; readonly away: ReadonlySet<string>; readonly set: ReadonlySet<string> } | null = null;

  constructor(
    private readonly setup: OnlineSetup,
    /** The input is a recording's: nothing is really connected. */
    private readonly recorded: boolean,
    private readonly rt: OnlineGame,
  ) {
    this.port = recorded ? SILENT_PORT : setup.port;
    this.inbox = new OnlineInbox(recorded);
    this.port.bind((e) => this.inbox.heard(e));
    this.objects = new OnlineObjects(rt);
    const machines = (): ReadonlySet<number> => this.served?.playing ?? NO_MACHINES;
    this.worlds = new OnlineWorlds({ table: () => this.table, voxels: () => rt.entities.voxels, machines, room: (machine) => this.served?.session.room(machine) }, rt.sim.hz);
    this.calls = new OnlineCalls({ game: rt, objects: this.objects, worlds: this.worlds, table: () => this.table, fields: () => (this.asked ??= rt.fields()), sendAway: (slot) => this.sendAway(slot), machineOf: (slot) => this.served?.machineOf(slot) ?? this.joined?.machineOf(slot), machines });
    rt.dialogue.tellSets((name, value) => this.calls.variableSet(name, value));
    rt.pads.carry = (request) => this.calls.pad(request);
    const state = onlineState(rt);
    // Which scenes are in and who plays come first: everything else is about them.
    const whole = { objects: state.objects.map((p) => this.patient(p)), game: [...this.wholeParts(), ...state.game], maps: [...state.maps, this.calls.map] };
    // The parts travel by their places in these lists: only machines with the same ones understand each other.
    this.build = [setup.build, ...[whole.objects, whole.game, whole.maps].map((parts) => parts.map((p) => p.name).join(','))].join('|');
    this.world = this.buildWorld(whole);
    if (setup.server !== undefined) this.served = new OnlineServed(this.port, this.build, setup.server, rt, this.objects, this.tableFor(SERVER, MACHINES_MAX), (text) => setup.log?.(text));
    if (this.served !== null) rt.dialogue.serve(() => this.calls.audience());
    const hosting = recorded ? undefined : setup.hosting;
    this.api = onlineApi({
      view: () => this.view(),
      options: () => this.served?.rules.options ?? this.joined?.session.welcome?.options ?? setup.options ?? {},
      join: (to) => this.join(to),
      leave: () => this.leave(),
      canHost: setup.hosting !== undefined,
      host: (options) => this.host(options),
      hosted: () => this.host_,
      find: (on) => {
        hosting?.find(on);
        return setup.hosting !== undefined;
      },
      games: () => this.games,
      showTo: (slot) => this.calls.showTo(slot),
    });
  }

  // ---- The host --------------------------------------------------------------

  view(): OnlineView {
    const { served } = this;
    const session = this.joined?.session ?? null;
    const state: OnlineView['state'] = served !== null ? 'server' : session !== null && session.state !== 'over' ? session.state : 'alone';
    const at = state === 'alone' ? null : served !== null ? served.rules : session!.welcome;
    const ping = session === null || session.rtt === null || state === 'alone' ? null : Math.round(session.rtt);
    const said = session?.said ?? null;
    const key = `${state}|${at?.name ?? ''}|${ping}|${this.ended?.code ?? ''}|${this.ended?.message ?? ''}|${said?.number ?? 0}|${this.joins}`;
    if (this.seen?.key !== key) this.seen = { key, view: Object.freeze({ state, server: at === null ? null : Object.freeze({ name: at.name, message: at.message }), ping, ended: this.ended, said, joins: this.joins }) };
    return this.seen!.view;
  }

  join(to: JoinOptions): string | null {
    if (this.served !== null) return 'a server cannot join another one';
    return this.inbox.ask({ op: 'join', address: to.address, ...(to.names !== undefined ? { names: to.names } : {}) }, to.password);
  }

  /** Leave the server; the one this machine started goes with its player. */
  leave(): void {
    this.inbox.ask({ op: 'leave' });
    if (!this.recorded && this.host_ !== null) this.setup.hosting?.stop();
  }

  /** Start a server beside this game: it joins once that is open. */
  private host(options: OnlineHostOptions): boolean {
    if (this.setup.hosting === undefined || this.table !== null || this.host_?.state === 'starting' || this.host_?.state === 'open') return false;
    if (!this.recorded) this.setup.hosting.host(options);
    return true;
  }

  hosted(how: OnlineHosted | null, to?: JoinOptions): void {
    this.inbox.ask({ op: 'hosted', hosted: how, ...(to !== undefined ? { address: to.address, ...(to.names !== undefined ? { names: to.names } : {}) } : {}) }, to?.password);
  }

  found(games: readonly OnlineGameFound[]): void {
    this.inbox.ask({ op: 'games', games });
  }

  kick(slot: number, reason = '', ban = false): boolean {
    return this.served?.session.kick(slot, reason, ban) === true;
  }

  close(message: string): void {
    this.served?.session.close(message);
  }

  say(text: string): void {
    this.served?.session.say(text);
  }

  seats(): readonly OnlineSeat[] {
    return this.served?.session.seats ?? [];
  }

  get idle(): boolean {
    return this.served?.session.empty === true && !this.inbox.waiting;
  }

  dispose(): void {
    this.close('');
    this.joined?.session.leave();
    this.port.dispose?.();
  }

  /** s: how far the clock of the server's game, as it is shown here, is ahead of the steps run here: what goes by it alone (the waves) is the same for everybody. */
  get clockAhead(): number {
    const shown = this.joined === null ? null : (this.table?.shown(SERVER) ?? null);
    return shown === null ? 0 : shown / 1000 + this.clock - this.rt.sim.simTime;
  }

  /** The server's: said anew only when its game fell behind (it had too much to do). */
  private tellClock(): number {
    const now = this.rt.sim.simTime - this.local / 1000;
    if (Math.abs(now - this.clock) > CLOCK_OFF_S) this.clock = now;
    return this.clock;
  }

  /** The steps go on although the game is paused here: others play in it, or it is on its way into a server's game or out of it. */
  get goesOn(): boolean {
    return this.table !== null || this.joined !== null || this.inbox.joins || this.left === this.rt.runNumber();
  }

  /** The local time a step's frame carries for the session (undefined: it needs none, or the recording has it). */
  stamp(): number | undefined {
    return this.recorded || (this.served === null && this.joined === null && this.inbox.waitingEntries === 0) ? undefined : this.port.now();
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
    if (this.served !== null) this.served.assign();
    else this.joined!.follow();
    this.settle(true);
  }

  /** The step's frame was sampled: the session hears what it brought, and shows what is due. The frame the step runs on has what the players at other machines press in it, on a server. */
  receive(action: ActionFrame): ActionFrame {
    if (action.online !== undefined) for (const e of action.online) this.heed(e, action.netTime ?? this.local);
    const session = this.served?.session ?? this.joined?.session;
    if (session === undefined) return action;
    this.local = action.netTime ?? this.local;
    session.receive(action.session, this.local, 1000 / this.rt.sim.hz);
    for (const heard of this.waiting.values()) heard();
    this.table?.pose();
    this.settle(false);
    if (this.joined?.session.state === 'over') this.joined = null;
    return this.served?.inputs.into(action) ?? action;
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
    this.objects.stepped();
    this.joined?.stepped();
    this.worlds.stepped();
    (this.served?.session ?? this.joined?.session)?.send();
  }

  private heed(entry: OnlineEntry, local: number): void {
    if (this.served !== null) return;
    if (entry.op === 'games') {
      this.games = entry.games;
      return;
    }
    if (entry.op === 'hosted') this.host_ = entry.hosted;
    // Its own server is joined as soon as it is open.
    const e = entry.op !== 'hosted' ? entry : entry.address !== undefined ? ({ ...entry, op: 'join', address: entry.address } as const) : null;
    if (e === null) return;
    this.joined?.session.leave();
    this.joined = null;
    if (e.op === 'leave') return;
    const names = ('names' in e ? e.names : undefined) ?? this.rt.players.roster.local.map((p) => p.name);
    this.ended = null;
    this.joins += 1;
    this.local = local;
    const who = { address: e.address, id: this.setup.playerId ?? 'player', names: names.length > 0 ? names : [''], password: this.inbox.password() };
    this.joined = new OnlineGuest(this.port, this.build, who, local, () => (this.connections += 1), this.rt, this.objects, { begin: (machine, serial) => this.tableFor(machine, serial), elsewhere: (id) => this.away.has(id), out: (why) => this.out(why) });
  }

  // ---- The table of the objects ----------------------------------------------------

  private tableFor(machine: number, serial: number): Replica {
    if (machine !== SERVER && this.kept === null) {
      this.kept = new Map(this.rt.saveStore);
      this.rt.saveStore.clear();
    }
    this.table = new Replica(this.world, machine);
    this.run = -1;
    this.objects.forget();
    this.rt.entities.spawnRequests.numberFrom(serial, MACHINES_MAX);
    return this.table;
  }

  /** A run begins with nothing told of it: everything in the game is as authored on every machine. */
  private newRun(table: Replica, run: number): void {
    const again = this.run >= 0;
    this.run = run;
    table.clear();
    this.changed.clear();
    this.waiting.clear();
    this.calls.newRun();
    this.worlds.newRun();
    this.away = NOBODY;
    this.objects.begin();
    this.joined?.newRun();
    this.enroll(table);
    if (again) this.served?.restarted();
    this.rt.awayChanged();
  }

  private enroll(table: Replica): void {
    const { joined, objects } = this;
    objects.enroll(table, (scene) => (joined !== null ? joined.timeOf(scene) : (objects.times.get(scene) ?? 0) + 1));
  }

  /** The game is this machine's own again, from its start on. */
  private out(why: Refusal): void {
    this.ended = why.code === 'closed' && why.message === '' ? null : why;
    if (this.table === null) return;
    this.table = null;
    this.worlds.newRun();
    this.objects.forget();
    this.changed.clear();
    this.waiting.clear();
    this.away = NOBODY;
    const { players, entities, chars, saveStore } = this.rt;
    saveStore.clear();
    for (const [k, v] of this.kept ?? []) saveStore.set(k, v);
    this.kept = null;
    for (const id of chars.controllers.ids) chars.controllers.setDriven(id, true);
    entities.spawnRequests.numberFrom(entities.spawnRequests.serial + MACHINES_MAX, 1);
    players.deliver([...players.view().map((p) => ({ op: 'leave' as const, slot: p.slot })), ...this.rt.startRoster]);
    this.rt.awayChanged();
    this.left = this.rt.runNumber();
    this.rt.restart();
  }

  /** A scene came in: everything its document has. */
  sceneArrived(sceneId: string, document: readonly EntityV3[]): void {
    if (this.table !== null) this.objects.sceneArrived(sceneId, document);
  }

  /** A spawned copy came in. */
  copyArrived(objects: readonly EntityV3[], from: CopyOrigin): void {
    if (this.table !== null) this.objects.copyArrived(this.table, objects, from);
  }

  /** Objects stay without the player they were with, and begin anew. */
  putBack(ids: ReadonlySet<string>): void {
    if (this.table !== null) this.objects.putBack(this.table, ids);
  }

  /** Objects left the game. */
  gone(ids: ReadonlySet<string>): void {
    if (this.table === null) return;
    this.objects.gone(this.table, ids);
    this.table.remove(ids);
    this.joined?.objectsWent();
    if (this.away.size > 0 && [...ids].some((id) => this.away.has(id))) this.away = new Set([...this.away].filter((id) => !ids.has(id)));
  }

  // ---- What the table reaches of the game --------------------------------------------

  private buildWorld(state: OnlineState): ReplicaWorld {
    const { rt, objects } = this;
    return {
      parts: state.objects,
      shared: state.game,
      maps: state.maps,
      transform: (id) => rt.sim.curr.get(id),
      authored: (id) => rt.sim.entities.get(id)?.transform,
      free: (id) => !rt.sockets.rides(id) && !rt.views.isHeld(id),
      standsOn: (id) => this.standsOn(id),
      leansOn: (id) => (this.rt.sim.parentOf(id) === null ? this.rt.chars.controllers.leansOn(id) : null),
      foot: (id) => -(this.rt.chars.controllers.bodyOf(id)?.bottom ?? 0),
      worldPose: (id, position, rotation) => rt.sim.worldTransformOf(id, position, rotation),
      unshared: (ref) => objects.unshared(ref),
      copyObjects: (copy) => objects.copyObjects(copy),
      bring: (copy) => objects.bring(copy),
      take: (rootId) => rt.entities.removeSpawned(rootId),
      decided: (ids, here) => {
        for (const id of ids) this.changed.set(id, here);
      },
      happened: (kind, value, from) => this.happened(kind, value, from),
    };
  }

  /** A part of an object as the server tells it, where this machine's scripts change it too: theirs stands while they are at it. */
  private patient(part: ObjectPart): ObjectPart {
    return {
      ...part,
      apply: (id, value, late) => {
        const key = `${part.name}:${id}`;
        this.waiting.delete(key);
        if (!this.calls.busy(id, part.name)) return part.apply(id, value, late);
        this.waiting.set(key, () => {
          if (this.calls.busy(id, part.name)) return;
          this.waiting.delete(key);
          if (part.has(id)) part.apply(id, value, late);
        });
      },
    };
  }

  private wholeParts(): SharedPart[] {
    return [
      { name: 'clock', mark: () => this.tellClock(), write: (w) => w.f64(this.clock), read: (r) => r.f64(), apply: (v) => void (this.clock = v as number) },
      { name: 'scenes', mark: () => JSON.stringify(this.served?.scenesNow()), write: (w) => w.json(this.served?.scenesNow()), read: (r) => readScenesNews(r.json()), apply: (v) => this.joined?.heardScenes(v as ReturnType<typeof readScenesNews>) },
      { name: 'players', mark: () => this.rt.players.view(), write: (w) => w.json(this.served?.playersNow()), read: (r) => readPlayersNews(r.json()), apply: (v) => this.joined?.heardPlayers(v as ReturnType<typeof readPlayersNews>) },
    ];
  }

  private standsOn(id: string): string | null {
    const { sim, chars } = this.rt;
    if (!chars.controllers.has(id) || sim.parentOf(id) !== null) return null;
    return chars.controllers.heldEntityId(id) ?? chars.controllers.groundEntityId(id);
  }

  private happened(kind: number, value: unknown, from: number): void {
    if (kind === EVENT.ask) this.served?.asked(value);
    else if (kind === EVENT.place) this.joined?.heardPlace(value);
    else if (kind === EVENT.call) this.calls.heard(value, from);
    else if (kind === EVENT.note) this.note(value);
    else if (kind === EVENT.world) this.worlds.heard(value, from);
    else if (kind === EVENT.spawn && this.served !== null) this.calls.spawnAsked(value, from);
    else this.served?.heard(kind, value, from);
  }

  /** Something happened to an object on the machine that decides it: this one's scripts see it too. */
  private note(value: unknown): void {
    if (!isPlainObject(value) || typeof value['type'] !== 'string' || typeof value['entity'] !== 'string') return;
    this.rt.blocks()?.primitives.tell({ ...value, stepIndex: this.rt.sim.stepIndex } as unknown as PrimitiveEventRecord);
  }

  /** A script sends a player away: the server any of them, a player's machine its own. */
  private sendAway(slot: number): boolean {
    if (this.served !== null) return this.kick(slot);
    if (!this.rt.players.view().some((p) => p.local && p.slot === slot)) return false;
    this.leave();
    return true;
  }

  // ---- Who decides ------------------------------------------------------------------------

  /**
   * What this machine decides changed. An object it does not decide any more
   * stands still at once; one it decides from now on wakes at a step's start
   * (`start`), when whoever left with it is out of the game too and whoever
   * plays it here has it: no script on it runs a step without its player.
   */
  private settle(start: boolean): void {
    if (this.changed.size === 0) return;
    const { controllers, placement } = this.rt.chars;
    const { curr, entities } = this.rt.sim;
    const away = new Set(this.away);
    let news = false;
    for (const [id, decided] of this.changed) {
      const taken = decided && entities.has(id) && this.joined?.isBeingTaken(id) === true;
      if (taken ? away.has(id) : decided && !start) continue;
      const here = decided && !taken;
      if (!taken) this.changed.delete(id);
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

  /** The switched-off objects (`off`) with those another machine decides: no script of theirs runs here (the same set while neither changes). */
  idleWith(off: ReadonlySet<string>): ReadonlySet<string> {
    if (this.away.size === 0) return off;
    if (off.size === 0) return this.away;
    if (this.resting === null || this.resting.off !== off || this.resting.away !== this.away) this.resting = { off, away: this.away, set: new Set([...off, ...this.away]) };
    return this.resting.set;
  }

  /** Whether this is a player's machine in a server's game. */
  get guest(): boolean {
    return this.table !== null && this.joined !== null;
  }

  /** The scenes are the server's to change: it is told what a player asks for; its own scripts and triggers do the rest. False: they are this machine's. */
  scenesElsewhere(request: SceneRequestOf): boolean {
    if (!this.guest) return false;
    if (request.from === 'player') this.table!.tell(EVENT.ask, request.op, SERVER);
    return true;
  }

  /** The scenes a player's machine starts a run with: of its own start scenes, those its server has (null: all of them, this machine's run is its own). */
  startScenes(): ReadonlySet<string> | null {
    return this.guest ? this.joined!.startScenes() : null;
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
    this.served?.place(id, position, yaw);
    return true;
  }

  thrownElsewhere(id: string, velocity: readonly [number, number, number]): void {
    this.calls.thrown(id, velocity);
  }

  // ---- What the blocks tell ------------------------------------------------------------------

  signaled(signal: string, from: string): void {
    this.calls.signaled(signal, from);
  }

  noted(e: PrimitiveEventRecord): void {
    this.calls.noted(e);
  }

  hitElsewhere(id: string, amount: number, source: string): boolean {
    return this.calls.hitElsewhere(id, amount, source);
  }

  /** A script found players at other machines using an action. */
  readElsewhere(slots: readonly number[]): void {
    this.calls.read(slots);
  }

  /** `player.ui` or `player.camera` of a player wherever they play (`raw`: as it is in this machine's game). */
  ownOf<T extends object>(api: 'ui' | 'camera', slot: number, raw: T): T {
    return this.calls.ownOf(api, slot, raw);
  }

  /** A timeline keys a part of an object. */
  keyed(id: string, part: string): void {
    this.calls.keyed(id, part);
  }
}
