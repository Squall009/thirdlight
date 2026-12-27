/**
 * The players of a running game (`content.players`): who is in it, which
 * character each drives, and each one's own input.
 *
 * Who is in the game is the roster (`PlayerRoster`). It changes by the
 * roster entries of the step's input (a gamepad joins, a server names
 * everybody) and by scripts (`ctx.players`), always at the start of a step,
 * so the characters come and go with the scenes' and copies' objects and
 * every script of the step sees one state.
 *
 * A player's character is the player controller placed for their number, or
 * a copy of the project's character prefab made for them, or the object they
 * were told to drive. A placed character nobody plays is not in the game
 * (unless the project says it stays): its object is switched off and it is
 * no character of the physics world, so no trigger, bump or sound knows it.
 *
 * Nothing here counts on player 1, or on anybody being at this machine.
 *
 * A project without player settings has one player at its machine, who drives
 * every player controller: every frame here is then the step's own and
 * nothing is switched off, placed or copied.
 */
import { controllerCapsuleOf, controllerPlayerOf, isPlayerSlot, localJoin, MAX_ROSTER_ENTRIES, validateRosterEntry, type EntityV3, type ResolvedPlayers, type RosterEntry, type RosterJoinEntry } from '@thirdlight/project-model';

import { neutralFrame, type ActionFrame } from './actions';
import type { BehaviorInputView } from './behavior';
import { PlayerArrivals } from './player-arrival';
import { mapActions, PlayerFrames } from './player-frames';
import { EVERYBODY, PlayerInputViews } from './player-input-views';
import { awaitsPlayer, ONE_PLAYER, PlayerRoster, type PlayerSeat } from './player-roster';
import type { PlayerControllers } from './player-controllers';
import type { PhysicsPort3D } from './ports';
import type { InputStatusView } from './input-status';
import { PlayerViews } from './player-views';
import type { GameView } from './views';
import type { BehaviorCamera } from './types-behavior-world';
import type { BehaviorPlayer, BehaviorPlayers, BehaviorPlayerUi } from './types-players';
import type { TransformState } from './types';
import { yawOf } from './character-moves';

/** A player as the host reads them (its screens, its devices, its observations). */
export interface PlayerView {
  readonly slot: number;
  readonly id: string;
  readonly name: string;
  readonly local: boolean;
  /** The object they drive now (null: none). */
  readonly entityId: string | null;
}

/** The players as the host reaches them (`Runtime.players`). */
export interface PlayersControl {
  /** Everybody in the game, by slot (the same list until something about them changed). */
  view(): readonly PlayerView[];
  /**
   * The slots of those who play at this machine, who has been there longest first: the first has the keyboard, the
   * mouse and the page's own picture (the same list until somebody comes or goes).
   */
  here(): readonly number[];
  /** The pictures the players at this machine look at, the main one first (one, unless the game gives each their own; the same list until somebody comes or goes). */
  views(): readonly GameView[];
  /** Somebody joins, leaves or drives something from the step after the next sampled one on (why it is refused; null: queued). */
  queue(entry: unknown): string | null;
  /** Somebody sits down at this machine and gets the lowest free number (why they cannot; null: queued). A game whose server names the players asks that server instead. */
  join(name?: string): string | null;
  /** The entries that bring the players back to those the game started with (a test's restart begins every run alike; none in a project without player settings). */
  asAtStart(): readonly RosterEntry[];
  /** Everybody in the game now, as the entries that bring them in (null in a project without player settings). */
  asNow(): readonly RosterJoinEntry[] | null;
  /** Who plays and drives what, as digest text (null in a project without player settings while nobody was told to drive anything). */
  digestText(): string | null;
}

/** What the players reach of the running game. */
export interface PlayersHost {
  readonly controllers: PlayerControllers;
  readonly physics3d: PhysicsPort3D | undefined;
  /** The device a player uses and its labels (null: nobody's, the first local player's). */
  inputStatus(slot: number | null): InputStatusView;
  readonly setCursor: (mode: 'free' | 'locked' | 'auto') => void;
  transform(id: string): TransformState | undefined;
  /** An object's parent (null: none; undefined: it is not in the game). */
  parentOf(id: string): string | null | undefined;
  /** The objects of the game, a new list whenever some came or went. */
  order(): readonly string[];
  document(id: string): EntityV3 | undefined;
  /** The switched-off objects, a new set whenever it changed. */
  inactive(): ReadonlySet<string>;
  /** Switch objects off or on now, with what hangs under them. */
  switchNow(ids: readonly string[], active: boolean): void;
  /** A placed character comes into the game where its object is; false after a fail-stop. */
  enter(entity: EntityV3): boolean;
  /** A placed character leaves the game (its object stays in its scene). */
  exit(id: string): void;
  /** A placed character that left, switched off, is as its scene brought it again; false after a fail-stop. */
  putBack(id: string): boolean;
  /** Put a character somewhere as a respawn does (from rest, in this step), facing a yaw (radians; absent: as it is). */
  place(id: string, position: readonly [number, number, number], yaw?: number): void;
  /** Where a character is about to be put and the yaw it gets there (null: as it is); null: it stays where it is. */
  going(id: string): { readonly position: readonly [number, number, number]; readonly yaw: number | null } | null;
  /** In the boundary a loaded save's places took effect: the controllers it says nothing of. */
  leftBySave(): readonly string[];
  /** What a character stands on is a platform it can drop through. */
  readonly isOneWay: (entityId: string | null) => boolean;
  /** Make a copy of a prefab for a player, now, facing a yaw (radians); its root's id, or null (it was refused, or the run failed). */
  copy(prefabId: string, slot: number, position: readonly [number, number, number], yaw: number): string | null;
  /** Take a copy out of the game, now. */
  remove(rootId: string): void;
  /** These players left the game: what was theirs alone (their view, their UI, their pointer) is not for whoever gets their number. */
  went(slots: ReadonlySet<number>): void;
  /** A failure on the way stopped the game. */
  failed(): boolean;
  /** The ground under a place has its collision (a voxel world's comes after its objects). */
  grounded(place: readonly [number, number, number]): boolean;
  /** Where the active player spawn is (null: none is loaded). */
  spawnPlace(): readonly [number, number, number] | null;
  /** A scene is being loaded: who has no character yet may get one with it. */
  loading(): boolean;
  /** A script found these players of other machines using an action. */
  readElsewhere(slots: readonly number[]): void;
  /** The yaw of the view a player looks through (undefined: none, world axes). */
  viewYaw(slot: number): number | undefined;
  /** The views the players at this machine look through, and `ctx.camera` for one player's. */
  views(): readonly GameView[];
  camera(slot: number): BehaviorCamera;
  /** `ctx.ui` for one player's. */
  ui(slot: number): BehaviorPlayerUi;
  warn(message: string): void;
}

/** Whose an object is: the player's (null: a character nobody plays now; undefined: nobody's), and the character it is or hangs under. */
interface Belongs {
  readonly player: number | null | undefined;
  readonly character: string | undefined;
}
const NOBODYS: Belongs = Object.freeze({ player: undefined, character: undefined });

const NO_PLAYERS: readonly BehaviorPlayer[] = Object.freeze([]);
const RELEASED = Object.freeze({ v: 0 as const, p: 'none' as const });

export class RuntimePlayers implements PlayersControl {
  readonly roster: PlayerRoster;
  /** Each player's own frame of the step. */
  readonly frames = new PlayerFrames();
  /** Entries for the next step's start, in the order they came. */
  private pending: RosterEntry[] = [];
  /** What the host queued for the next sampled frame. */
  private queued: RosterEntry[] = [];
  /** Placed characters whose player is not in the game, by object. */
  private readonly waiting = new Map<string, EntityV3>();
  /** The copy made for each player without a placed character, by slot. */
  private readonly copies = new Map<number, string>();
  /** Who drives each object that somebody drives. */
  private readonly drivers = new Map<string, number>();
  /** One player drives every controller: a project without player settings, unless a script gave them one object to drive. */
  oneForAll = true;
  /** The players whom a script told what to drive in this run (a new run forgets it). */
  private readonly scripted = new Set<number>();
  /** The players as scripts and the host read them, by slot. */
  private readonly seats = new Map<number, { readonly script: BehaviorPlayer; readonly host: PlayerView }>();
  private readonly lists: { script: readonly BehaviorPlayer[]; local: readonly BehaviorPlayer[]; host: readonly PlayerView[] } = { script: NO_PLAYERS, local: NO_PLAYERS, host: Object.freeze([]) };
  private joined: readonly BehaviorPlayer[] = NO_PLAYERS;
  private left: readonly BehaviorPlayer[] = NO_PLAYERS;
  /** What the characters were worked out from: the roster, the objects and the switched-off set. */
  private seen: { list: readonly PlayerSeat[]; order: readonly string[] | null; inactive: ReadonlySet<string> | null } = { list: Object.freeze([]), order: null, inactive: null };
  /** Who has no character and could get one: there was no place to come to yet, or a scene is on its way. */
  private short: readonly number[] = [];
  private readonly arrivals: PlayerArrivals;
  /** The character copies stand by: whose it is, and its object. */
  private lead: { readonly slot: number; readonly id: string } | null = null;
  /** Whose each object asked about is, until the objects or the drivers change. */
  private readonly owners = new Map<string, Belongs>();
  /** The object whose script runs now (null: none). */
  caller: string | null = null;
  /** Told which object's script runs, and null after it (null: a project without player settings, where every script's calls mean the first character). */
  readonly callerIs: ((entityId: string | null) => void) | null;
  private readonly inputs: PlayerInputViews;
  readonly api: BehaviorPlayers;
  /** What the views read of the players (null: a game without player settings, where nobody's view is anybody's own). */
  readonly sight: PlayerViews | null;

  constructor(
    /** The project's player settings (null: a game of one player). */
    private readonly config: ResolvedPlayers | null,
    private readonly first: readonly RosterEntry[],
    /** The input is a recording's: it says itself who came when, so the host adds nobody. */
    private readonly recorded: boolean,
    private readonly host: PlayersHost,
  ) {
    this.roster = new PlayerRoster(config ?? ONE_PLAYER, first);
    this.arrivals = new PlayerArrivals(host);
    this.inputs = new PlayerInputViews(this.roster, this.frames, host);
    this.oneForAll = config === null;
    this.frames.begin(neutralFrame(0), this.roster.firstLocal);
    this.api = this.buildApi();
    this.sight = config === null ? null : new PlayerViews(config, this, host);
    this.callerIs = config === null ? null : (entityId) => void (this.caller = entityId);
    if (config !== null) host.controllers.setOwn(() => (this.caller === null ? undefined : this.belongsTo(this.caller).character));
  }

  /** The start set is in: its characters that wait for their player are switched off (who has none gets one at the first step). */
  begin(entities: readonly EntityV3[]): void {
    this.arriving(entities);
    this.recount();
    this.seen = { ...this.seen, order: null };
  }

  // ---- what the host sends --------------------------------------------------------------

  /** Entries waiting to ride on a frame. */
  get queuedCount(): number {
    return this.queued.length;
  }

  takeQueued(room: number): readonly RosterEntry[] {
    return this.queued.splice(0, room);
  }

  /** The host's entry for the next sampled step (why it is refused; null: queued, or a recording's input leaves it out). */
  queue(raw: unknown): string | null {
    if (this.recorded) return null;
    const checked = validateRosterEntry(raw);
    if (!checked.ok) return `roster entry: ${checked.message}`;
    if (this.queued.length >= MAX_ROSTER_ENTRIES) return `at most ${MAX_ROSTER_ENTRIES} roster entries may wait for the next step`;
    this.queued.push(checked.entry);
    return null;
  }

  join(name?: string): string | null {
    if (this.recorded) return null;
    const { slot, problem } = this.seatFor([...this.pending, ...this.queued]);
    return slot === null ? problem : this.queue(localJoin(slot, name));
  }

  /** The number the next player at this machine gets once these entries took effect (null: why there is none). */
  private seatFor(entries: readonly RosterEntry[]): { readonly slot: number | null; readonly problem: string | null } {
    const ahead = new PlayerRoster(this.roster.limits, [...this.roster.joins(), ...entries]);
    const problem = ahead.localProblem();
    return { slot: problem === null ? ahead.freeSlot() : null, problem };
  }

  /** A sampled frame's entries: they take effect at the start of the next step. */
  deliver(entries: readonly RosterEntry[] | undefined): void {
    if (entries !== undefined) this.pending.push(...entries);
  }

  here(): readonly number[] {
    return this.roster.localSlots;
  }

  /** The players now, by slot (the same list until something about them changed). */
  view(): readonly PlayerView[] {
    return this.lists.host;
  }

  views(): readonly GameView[] {
    return this.host.views();
  }

  asAtStart(): readonly RosterEntry[] {
    if (this.config === null) return [];
    const then = new PlayerRoster(this.roster.limits, this.first);
    // (Who is the first at this machine counts too: with another one everybody sits down again.)
    const alike = then.localSlots.join() === this.roster.localSlots.join();
    const other = (slot: number): boolean => !alike || then.get(slot)?.id !== this.roster.get(slot)?.id;
    return [...this.roster.list.filter((s) => other(s.slot)).map((s) => ({ op: 'leave' as const, slot: s.slot })), ...this.first.filter((e) => other(e.slot))];
  }

  asNow(): readonly RosterJoinEntry[] | null {
    return this.config === null ? null : this.roster.joins();
  }

  digestText(): string | null {
    return this.oneForAll ? null : this.lists.host.map((p) => `${p.slot}:${p.id}:${p.name}:${p.local ? 1 : 0}:${p.entityId ?? ''}`).join('|');
  }

  // ---- the step --------------------------------------------------------------------------

  /** The start of a step, after the scenes' and copies' objects came and went: who joined and left, and everybody's character (false after a fail-stop). */
  boundary(): boolean {
    if (this.joined.length > 0) this.joined = NO_PLAYERS;
    if (this.left.length > 0) this.left = NO_PLAYERS;
    this.arrivals.settle();
    if (this.pending.length > 0) this.comeAndGo();
    else if (this.stale()) this.work();
    return !this.host.failed();
  }

  /** The entries waiting for this step take effect. */
  private comeAndGo(): void {
    const entries = this.pending;
    this.pending = [];
    const before = [...this.seats.values()].map((s) => s.script);
    let came: number[] = [];
    const gone = new Set<number>();
    /** Those of them whose characters are still in the game. */
    const going = new Set<number>();
    for (const e of entries) {
      // Somebody takes a number given back in this very step: who had it goes first, with all that was theirs.
      if (e.op === 'join' && going.has(e.slot)) {
        this.work(came);
        going.clear();
      }
      const was = this.roster.get(e.slot);
      const problem = this.enterEntry(e);
      if (problem !== null) this.host.warn(`${e.op === 'join' ? 'a player did not join' : e.op === 'leave' ? 'a player did not leave' : 'a player does not drive that'}: ${problem}`);
      else if (e.op === 'join' && was === undefined) came.push(e.slot);
      else if (e.op === 'leave') {
        came = came.filter((slot) => slot !== e.slot);
        gone.add(e.slot);
        going.add(e.slot);
      }
    }
    if (gone.size > 0) this.host.went(gone);
    if (this.stale()) this.work(came);
    const now = (slot: number): BehaviorPlayer[] => [this.seats.get(slot)?.script].filter((p) => p !== undefined);
    if (came.length > 0) this.joined = Object.freeze(came.flatMap(now));
    const left = before.filter((p) => gone.has(p.slot));
    if (left.length > 0) this.left = Object.freeze(left);
  }

  /** One roster entry takes effect (why it could not; null: it did). */
  private enterEntry(e: RosterEntry): string | null {
    if (e.op === 'drive' && typeof e.entityId === 'string') {
      const seat = this.roster.get(e.slot);
      // Their own character: nothing they were told is left, so the next level's is theirs too.
      const own = seat !== undefined ? this.ownOf(seat) : [];
      if (own.length === 1 && own[0] === e.entityId) {
        this.roster.forgetDrive(e.slot);
        return null;
      }
    }
    if (e.op === 'leave') this.scripted.delete(e.slot);
    return this.roster.apply(e);
  }

  /** The step's frame, as sampled and masked: from now on everybody reads their own part of it. */
  sampled(frame: ActionFrame): void {
    this.frames.begin(frame, this.roster.firstLocal);
  }

  /** A new run: the players stay, their copies are made again, and who waits is switched off again (the reset switched everything on); false after a fail-stop. */
  restarted(): boolean {
    this.pending = [];
    this.joined = NO_PLAYERS;
    this.left = NO_PLAYERS;
    for (const slot of this.scripted) this.roster.forgetDrive(slot);
    this.scripted.clear();
    this.copies.clear();
    this.arrivals.forget();
    this.lead = null;
    this.work();
    return !this.host.failed();
  }

  // ---- characters coming and going --------------------------------------------------------

  /** Which of the attached objects' player controllers come into the game (the others wait for their player, switched off). */
  arriving(entities: readonly EntityV3[]): readonly EntityV3[] {
    if (this.config === null) return entities;
    const off: string[] = [];
    const out = entities.filter((e) => {
      const controller = (e.components as { controller?: unknown }).controller;
      if (controller === undefined || !awaitsPlayer(e.id, controller, this.config, this.roster)) return true;
      // It may have been played when its scene went out.
      if (this.host.controllers.has(e.id)) this.host.exit(e.id);
      this.waiting.set(e.id, e);
      off.push(e.id);
      return false;
    });
    if (off.length > 0) this.host.switchNow(off, false);
    return out;
  }

  /** Objects left the game. */
  removed(ids: ReadonlySet<string>): void {
    if (this.config === null) return;
    for (const id of ids) this.waiting.delete(id);
    for (const [slot, id] of this.copies) if (ids.has(id)) this.copies.delete(slot);
  }

  /** Something the characters depend on changed since they were worked out. */
  private stale(): boolean {
    const { seen, host } = this;
    if (seen.list !== this.roster.list || seen.order !== host.order() || seen.inactive !== host.inactive()) return true;
    return this.short.length > 0 || (this.config !== null && host.leftBySave().length > 0);
  }

  /** Everybody's character worked out again (`joining`: who came in this step). */
  private work(joining: readonly number[] = []): void {
    const c = this.config;
    if (c !== null) {
      const unsaved = this.host.leftBySave();
      // Whatever switched them on (a new run, a loaded save), who waits is not there.
      this.host.switchNow([...this.waiting.keys()], false);
      const late = this.short.filter((slot) => !joining.includes(slot));
      this.short = [];
      this.changeOver(c, [...late, ...joining]);
      this.followLead();
      this.makeCopies(c, joining);
      const { first } = this.host.controllers;
      // A save made with fewer players: the others come to where it puts the first.
      if (first !== undefined) this.gather(first, unsaved.filter((id) => this.drivers.has(id)));
    }
    this.seen = { list: this.roster.list, order: this.host.order(), inactive: this.host.inactive() };
    this.recount();
  }

  /** Placed characters whose player came are in the game now; those whose player went are not. */
  private changeOver(c: ResolvedPlayers, joining: readonly number[]): void {
    const { host, roster } = this;
    for (const [id, entity] of [...this.waiting]) {
      const controller = (entity.components as { controller?: unknown }).controller;
      if (awaitsPlayer(id, controller, c, roster)) continue;
      const seat = roster.get(controllerPlayerOf(controller));
      // On the way to another scene everybody else is about to be put there: they come once it is in, to where the others are then.
      if (seat !== undefined && host.loading()) {
        this.short = [...this.short, seat.slot];
        continue;
      }
      this.waiting.delete(id);
      const beside = seat !== undefined && joining.includes(seat.slot) ? this.arrivalPlace(c, seat, joining) : null;
      host.switchNow([id], true);
      if (!host.enter(entity)) return;
      if (beside !== null) {
        host.place(id, beside.at, this.anchorYaw(controllerPlayerOf(controller)));
        this.arrivals.came(id, beside.at, beside.nth);
      } else {
        const t = host.transform(id);
        if (t !== undefined) host.place(id, [t.position[0], t.position[1], t.position[2]]);
      }
    }
    for (const id of [...host.controllers.ids]) {
      const entity = host.document(id);
      const slot = this.copySlot(id);
      if (slot !== null) {
        // A copy goes with its player, and when the game has a placed character for them after all.
        if (roster.get(slot) !== undefined && this.placedFor(slot) === null) continue;
        this.copies.delete(slot);
        host.remove(id);
      } else if (entity !== undefined && awaitsPlayer(id, (entity.components as { controller?: unknown }).controller, c, roster)) {
        this.waiting.set(id, entity);
        host.exit(id);
        host.switchNow([id], false);
        // The next one begins with it as with a copy made for them.
        if (!host.putBack(id)) return;
      }
    }
  }

  /** Whether an object is a copy of the character prefab made for a player. */
  isCopy(id: string): boolean {
    return this.copySlot(id) !== null;
  }

  /** Whether a placed character waits for its player. */
  waits(id: string): boolean {
    return this.waiting.has(id);
  }

  /** The player a copy was made for (null: it is no player's copy). */
  private copySlot(id: string): number | null {
    for (const [slot, root] of this.copies) if (root === id) return slot;
    return null;
  }

  /** The loaded character placed for a slot (null: none). */
  private placedFor(slot: number): string | null {
    for (const id of this.host.controllers.ids) {
      if (this.host.transform(id) === undefined || this.copySlot(id) !== null) continue;
      if (controllerPlayerOf((this.host.document(id)?.components as { controller?: unknown } | undefined)?.controller) === slot) return id;
    }
    return null;
  }

  /**
   * A new scene brought the one the copies stand by another character (the
   * old one went with its scene): the copies come along. Their player leaving
   * moves nobody.
   */
  private followLead(): void {
    const { host, roster } = this;
    const led = this.lead;
    const seat = [...roster.local, ...roster.list].find((s) => {
      const id = this.drivenBy(s);
      return id !== null && host.controllers.has(id) && this.copySlot(id) === null;
    });
    // Between two scenes nobody has one: the copies wait for the next.
    if (seat === undefined) return;
    const id = this.drivenBy(seat)!;
    this.lead = { slot: seat.slot, id };
    if (led !== null && led.id !== id && led.slot === seat.slot && host.transform(led.id) === undefined) this.gather(id, [...this.copies.values()]);
  }

  /** Characters come to stand beside another one, each on a side of their own, facing its way. */
  private gather(id: string, others: readonly string[]): void {
    others.forEach((other, i) => {
      const at = other !== id && this.host.transform(other) !== undefined ? this.arrivals.beside(id, i) : null;
      if (at === null) return;
      this.host.place(other, at, this.arrivals.yawAt(id));
      this.arrivals.came(other, at, i);
    });
  }

  /** A copy of the project's character prefab for everybody who has no character of their own. */
  private makeCopies(c: ResolvedPlayers, joining: readonly number[]): void {
    if (c.character === null) return;
    for (const seat of this.roster.list) {
      // Who was handed something to drive (or nothing) needs none until that is gone.
      if (seat.given === true || seat.drives === null || this.toldTo(seat) !== null || this.copies.has(seat.slot) || this.placedFor(seat.slot) !== null) continue;
      const place = this.host.loading() ? null : this.arrivalPlace(c, seat, joining);
      // No player and no spawn to come to yet (a title screen): they get their character when there is.
      if (place === null) {
        if (!this.short.includes(seat.slot)) this.short = [...this.short, seat.slot];
        continue;
      }
      const root = this.host.copy(c.character, seat.slot, place.at, this.anchorYaw(seat.slot) ?? 0);
      if (root === null) continue;
      this.copies.set(seat.slot, root);
      this.arrivals.came(root, place.at, place.nth);
    }
  }

  /** The character a joining player comes to: the first local player's, else the first anybody has (null: nobody has one). */
  private anchorFor(slot: number): string | null {
    const has = (s: PlayerSeat): string | null => (s.slot === slot ? null : this.drivenBy(s));
    for (const list of [this.roster.local, this.roster.list]) for (const s of list) {
      const id = has(s);
      if (id !== null && this.host.controllers.has(id)) return id;
    }
    return null;
  }

  /** The way the one a joining player comes to faces (undefined: nobody is there). */
  private anchorYaw(slot: number): number | undefined {
    const id = this.anchorFor(slot);
    return id === null ? undefined : this.arrivals.yawAt(id);
  }

  /** Where a player's character appears, and which side of the others is theirs (null: there is no place to come to). */
  private arrivalPlace(c: ResolvedPlayers, seat: PlayerSeat, joining: readonly number[]): { readonly at: [number, number, number]; readonly nth: number } | null {
    const spawn = this.host.spawnPlace();
    const like = c.arrive === 'beside' || spawn === null ? this.anchorFor(seat.slot) : null;
    if (like === null) {
      // The first of them at the spawn itself, the others on sides of their own.
      const nth = this.roster.list.findIndex((s) => s.slot === seat.slot) - 1;
      const at: [number, number, number] | null = spawn === null ? null : [spawn[0], spawn[1], spawn[2]];
      return at === null ? null : { at: nth < 0 ? at : this.arrivals.near(null, at, 0, nth), nth };
    }
    // Several who come at once take different sides.
    const nth = Math.max(0, joining.length > 1 ? joining.indexOf(seat.slot) : seat.slot - 2);
    const at = this.arrivals.beside(like, nth);
    return at === null ? null : { at, nth };
  }

  /** Where a further player arrives when everybody goes to one place: beside it, each on a side of their own (the first: at it). */
  spread(id: string, place: readonly [number, number, number]): [number, number, number] {
    const first = this.host.controllers.first;
    const at: [number, number, number] = [place[0], place[1], place[2]];
    if (this.config === null || first === undefined || first === id) return at;
    const nth = Math.max(0, this.host.controllers.ids.filter((x) => x !== first).indexOf(id));
    const t = this.host.transform(id);
    const beside = this.arrivals.near(id, at, t !== undefined ? yawOf(t.rotation) : 0, nth);
    this.arrivals.came(id, beside, nth);
    return beside;
  }

  // ---- who drives what ---------------------------------------------------------------------

  /** The player controllers in the game that are a player's own: those placed for their slot and their copy (without player settings: every one). */
  private ownOf(seat: PlayerSeat): string[] {
    const { host, config } = this;
    if (seat.given === true) return [];
    return host.controllers.ids.filter((id) => host.transform(id) !== undefined && (config === null || controllerPlayerOf((host.document(id)?.components as { controller?: unknown } | undefined)?.controller) === seat.slot));
  }

  /** The object a player was told to drive, while it is in the game (null: none, or it is gone). */
  private toldTo(seat: PlayerSeat): string | null {
    return typeof seat.drives === 'string' && this.host.transform(seat.drives) !== undefined ? seat.drives : null;
  }

  /** The object a player drives now (null: none): what they were told to, else (never told, or it is gone) their own character. */
  private drivenBy(seat: PlayerSeat): string | null {
    const told = this.toldTo(seat);
    if (told !== null || seat.drives === null) return told;
    const own = this.ownOf(seat);
    const inactive = this.host.inactive();
    // A switched-off one only while they have no other (a game that changes between two characters).
    return own.find((id) => !inactive.has(id)) ?? own[0] ?? null;
  }

  /** The players' characters, the drivers and the lists scripts and the host read. */
  private recount(): void {
    const { host, roster, config } = this;
    this.drivers.clear();
    this.owners.clear();
    const told = roster.list.filter((s) => s.drives === null || this.toldTo(s) !== null);
    for (const seat of roster.list) if (!told.includes(seat)) for (const id of this.ownOf(seat)) this.drivers.set(id, seat.slot);
    for (const seat of told) if (typeof seat.drives === 'string') this.drivers.set(seat.drives, seat.slot);
    this.oneForAll = config === null && told.length === 0;
    let changed = this.seats.size !== roster.list.length;
    for (const slot of [...this.seats.keys()]) if (roster.get(slot) === undefined) this.seats.delete(slot);
    for (const seat of roster.list) {
      const entityId = this.drivenBy(seat);
      const was = this.seats.get(seat.slot)?.host;
      if (was !== undefined && was.entityId === entityId && was.id === seat.id && was.name === seat.name && was.local === seat.local) continue;
      changed = true;
      this.seats.set(seat.slot, this.seatViews(seat, entityId));
    }
    if (!changed) return;
    const seats = roster.list.map((s) => this.seats.get(s.slot)!);
    this.lists.script = Object.freeze(seats.map((s) => s.script));
    this.lists.local = Object.freeze(roster.local.map((s) => this.seats.get(s.slot)!.script));
    this.lists.host = Object.freeze(seats.map((s) => s.host));
    if (config === null) return;
    // A call that names no character means the first local player's, else the first anybody has.
    const has = [...roster.local, ...roster.list].map((s) => this.seats.get(s.slot)!.host.entityId);
    host.controllers.setFirst(has.find((id) => id !== null && host.controllers.has(id)) ?? undefined);
  }

  private seatViews(seat: PlayerSeat, entityId: string | null): { readonly script: BehaviorPlayer; readonly host: PlayerView } {
    const { slot, id, name, local } = seat;
    const inputOf = (): BehaviorInputView => this.inputs.of(slot);
    const cameraOf = (): BehaviorCamera => this.host.camera(slot);
    const uiOf = (): BehaviorPlayerUi => this.host.ui(slot);
    return {
      host: Object.freeze({ slot, id, name, local, entityId }),
      script: Object.freeze({
        slot,
        id,
        name,
        local,
        entityId,
        get input(): BehaviorInputView {
          return inputOf();
        },
        get camera(): BehaviorCamera {
          return cameraOf();
        },
        get ui(): BehaviorPlayerUi {
          return uiOf();
        },
      }),
    };
  }

  /** Whose input an object of nobody's reads: the first local player's; where nobody plays (a server), everybody's as one. */
  private get audience(): number | null {
    return this.roster.firstLocal ?? (this.roster.list.length > 0 ? EVERYBODY : null);
  }

  /** The input a script on an object reads: its player's on a player's character (null: the step's own, the first local player's). */
  inputFor(entityId: string): BehaviorInputView | null {
    if (this.oneForAll) return null;
    const { player } = this.belongsTo(entityId);
    const slot = player === undefined ? this.audience : player;
    return slot !== EVERYBODY && this.frames.of(slot) === this.frames.step ? null : this.inputs.of(slot);
  }

  /** Everybody in the game, by slot (a new list whenever somebody came or went). */
  get list(): readonly PlayerSeat[] {
    return this.roster.list;
  }

  /** The player whose character's script runs now (null: a character nobody plays; undefined: any other script, or none). */
  calling(): number | null | undefined {
    return this.caller === null ? undefined : this.belongsTo(this.caller).player;
  }

  /** Whose an object is: itself or what it hangs under, the first that somebody drives or that is a character. */
  belongsTo(entityId: string): Belongs {
    const known = this.owners.get(entityId);
    if (known !== undefined) return known;
    let found: Belongs = NOBODYS;
    for (let id: string | null | undefined = entityId, depth = 0; found === NOBODYS && typeof id === 'string' && depth < 64; id = this.host.parentOf(id), depth += 1) {
      const slot = this.drivers.get(id);
      const character = this.host.controllers.has(id) || this.waiting.has(id) ? id : undefined;
      if (slot !== undefined || character !== undefined) found = { player: slot ?? null, character };
    }
    this.owners.set(entityId, found);
    return found;
  }

  /** The frame a script on an object reads: its player's on a player's character, else the step's own (the first local player's). */
  frameFor(entityId: string): ActionFrame {
    if (this.oneForAll) return this.frames.of(this.roster.firstLocal);
    const { player } = this.belongsTo(entityId);
    const slot = player === undefined ? this.audience : player;
    return slot === EVERYBODY ? this.frames.everybody() : this.frames.of(slot);
  }

  /** The player who drives a controller (null: nobody; undefined: it is not stepped here — it waits for its player, or another machine moves it). */
  driverOf(id: string): number | null | undefined {
    const { controllers } = this.host;
    if (!controllers.has(id) || !controllers.driven(id)) return undefined;
    return this.oneForAll ? this.roster.firstLocal : (this.drivers.get(id) ?? null);
  }

  /** The step's frame with the input of the player who drives a controller, wherever it is moved (nobody's: every action at rest). One function for good, which the step hands on without making any. */
  readonly controllerFrame = (id: string): ActionFrame => this.frames.of(this.driverOf(id) ?? (this.config === null ? null : (this.drivers.get(id) ?? null)));

  /** The same of a controller that is moved here (null: it is not). */
  private readonly steppedFrame = (id: string): ActionFrame | null => {
    const slot = this.driverOf(id);
    return slot === undefined ? null : this.frames.of(slot);
  };

  /** The step's frame without the jumps that dropped a character through a platform (null: none did yet). */
  private released: ActionFrame | null = null;
  private readonly releaseJump = (id: string, jump: string): void => {
    const frame = this.released ?? this.frames.step;
    const slot = this.driverOf(id) ?? null;
    // Their input is under their slot, or the frame's own.
    const at = slot !== null && frame.players?.[slot] !== undefined ? slot : null;
    this.released = mapActions(frame, (actions, of) => (of === at ? Object.freeze({ ...actions, [jump]: RELEASED }) : actions));
  };

  /**
   * A character whose player presses jump with down held on a one-way
   * platform drops through it; the step's frame, with those jumps released.
   */
  dropThrough(steps: number): ActionFrame {
    this.host.controllers.dropThrough(this.steppedFrame, this.releaseJump, this.host.isOneWay, steps);
    if (this.released !== null) {
      this.sampled(this.released);
      this.released = null;
    }
    return this.frames.step;
  }

  /** The yaw of the view a player steers by (undefined: they have none here, so world axes). */
  viewYaw(slot: number | null): number | undefined {
    return slot === null ? undefined : this.host.viewYaw(slot);
  }

  /** Whether any player at this machine pressed an action in this step: what everybody may skip or answer. */
  readonly pressedHere = (action: string): boolean => {
    for (const { slot } of this.roster.local) if (this.frames.of(slot).actions?.[action]?.p === 'pressed') return true;
    return false;
  };

  // ---- ctx.players -----------------------------------------------------------------------------

  private buildApi(): BehaviorPlayers {
    const players = this;
    const bySlot = (slot: unknown): BehaviorPlayer | null => (typeof slot === 'number' ? (players.seats.get(slot)?.script ?? null) : null);
    const inGame = (slot: unknown): slot is number => isPlayerSlot(slot) && players.roster.get(slot) !== undefined && !players.pending.some((e) => e.op === 'leave' && e.slot === slot);
    return Object.freeze({
      get list() { return players.lists.script; },
      get local() { return players.lists.local; },
      get count() { return players.lists.script.length; },
      max: this.roster.limits.max,
      get joined() { return players.joined; },
      get left() { return players.left; },
      get: bySlot,
      of: (entityId: string): BehaviorPlayer | null => bySlot(players.belongsTo(String(entityId)).player),
      nearest: (position: readonly number[]): BehaviorPlayer | null => players.nearest(position),
      join: (options?: { readonly name?: string }): number => players.scriptJoin(options),
      leave: (slot: number): boolean => {
        if (!inGame(slot)) return false;
        players.pending.push({ op: 'leave', slot });
        return true;
      },
      drive: (slot: number, entityId: string | null): boolean => {
        if (!inGame(slot)) return false;
        const checked = validateRosterEntry({ op: 'drive', slot, entityId });
        if (!checked.ok) throw new Error(`ctx.players.drive: ${checked.message}`);
        players.pending.push(checked.entry);
        players.scripted.add(slot);
        return true;
      },
    });
  }

  /** A script's join at this machine: the slot they get at the next step's start (0: refused, the play log says why). */
  private scriptJoin(options: { readonly name?: string } | undefined): number {
    // Who else comes or goes at the same boundary counts.
    const { slot, problem } = this.seatFor(this.pending);
    if (slot === null) {
      this.host.warn(`ctx.players.join: ${problem}`);
      return 0;
    }
    const checked = validateRosterEntry(localJoin(slot, options?.name));
    if (!checked.ok) throw new Error(`ctx.players.join: ${checked.message}`);
    this.pending.push(checked.entry);
    return slot;
  }

  private nearest(position: readonly number[]): BehaviorPlayer | null {
    if (!Array.isArray(position) || position.length < 3 || !position.every((v) => typeof v === 'number' && Number.isFinite(v))) throw new Error('ctx.players.nearest takes a position [x, y, z]');
    let best: BehaviorPlayer | null = null;
    let least = Infinity;
    for (const p of this.lists.script) {
      const t = p.entityId !== null ? this.host.transform(p.entityId) : undefined;
      if (t === undefined) continue;
      const d = (t.position[0] - (position[0] as number)) ** 2 + (t.position[1] - (position[1] as number)) ** 2 + (t.position[2] - (position[2] as number)) ** 2;
      if (d < least) [best, least] = [p, d];
    }
    return best;
  }
}
