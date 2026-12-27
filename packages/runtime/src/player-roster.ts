/**
 * Who is in the game: the players by slot (`PlayerRoster`), as the roster
 * entries of the step's input and of scripts change it. Pure state with no
 * engine part in it, so the page keeps the same list for its devices and
 * screens as the simulation does for its characters.
 *
 * A slot is a number from 1 that is the same on every machine of the game.
 * Nothing counts on slot 1 being there: on a client the player at the
 * machine may be the third, and a dedicated server has nobody at it.
 *
 * The first player at a machine is whoever has been there longest, whatever
 * their number: the keyboard, the mouse and the page's own picture are
 * theirs, and nobody who comes later (and may get a lower number) takes them.
 */
import { controllerPlayerOf, localJoin, type ResolvedPlayers, type RosterEntry, type RosterJoinEntry } from '@thirdlight/project-model';

/** A player in the game. */
export interface PlayerSeat {
  readonly slot: number;
  /** A short text that stays one person's across reconnects. */
  readonly id: string;
  /** The name shown for them ('' for none). */
  readonly name: string;
  /** They play on this machine: their view is drawn here and their devices are read here. */
  readonly local: boolean;
  /** The game gives them no character of their own: they have what they are handed (`drives`), and nothing until then. */
  readonly given?: true;
  /**
   * The object they were told to drive (null: none). Absent: their own
   * character, the one placed for their slot or a copy of the project's
   * character prefab.
   */
  readonly drives?: string | null;
}

/** The two numbers a roster keeps to: the players in one game, and those on one machine. */
export interface RosterLimits {
  readonly max: number;
  readonly local: number;
}

/** A project without player settings has one player, on its own machine. */
export const ONE_PLAYER: RosterLimits = Object.freeze({ max: 1, local: 1 });

/** Who is there when a game starts with no server to say so: the players at this machine (one without player settings). */
export function startingPlayers(players: ResolvedPlayers | null): readonly RosterEntry[] {
  return Object.freeze(Array.from({ length: players?.start ?? 1 }, (_, i) => localJoin(i + 1)));
}

const NOBODY: readonly PlayerSeat[] = Object.freeze([]);
const NO_SLOTS: readonly number[] = Object.freeze([]);

export class PlayerRoster {
  /** In the order they came: a seat that changes keeps its place in it. */
  private readonly bySlot = new Map<number, PlayerSeat>();
  private all: readonly PlayerSeat[] = NOBODY;
  private here: readonly PlayerSeat[] = NOBODY;
  private slots: readonly number[] = NO_SLOTS;

  constructor(
    readonly limits: RosterLimits,
    first: readonly RosterEntry[] = [],
  ) {
    for (const e of first) this.apply(e);
  }

  /** Everybody in the game, by slot (the same list until somebody comes, goes or drives something else). */
  get list(): readonly PlayerSeat[] {
    return this.all;
  }

  /** Those who play on this machine, who has been there longest first. */
  get local(): readonly PlayerSeat[] {
    return this.here;
  }

  /** Their slots, in that order (the same list until somebody comes or goes). */
  get localSlots(): readonly number[] {
    return this.slots;
  }

  /** The slot whose input a frame's own fields hold: the first local player's (null: nobody plays here). */
  get firstLocal(): number | null {
    return this.here[0]?.slot ?? null;
  }

  get(slot: number): PlayerSeat | undefined {
    return this.bySlot.get(slot);
  }

  /** Everybody, as the entries that bring them in, in the order they came. */
  joins(): readonly RosterJoinEntry[] {
    return [...this.bySlot.values()].map((s) => ({ op: 'join' as const, slot: s.slot, id: s.id, name: s.name, local: s.local, ...(s.given === true ? { character: 'given' as const } : {}) }));
  }

  /** The lowest slot nobody has (null: the game is full). */
  freeSlot(): number | null {
    for (let slot = 1; slot <= this.limits.max; slot += 1) if (!this.bySlot.has(slot)) return slot;
    return null;
  }

  /** Why another player cannot join at this machine now (null: they can). */
  localProblem(): string | null {
    if (this.here.length >= this.limits.local) return `at most ${this.limits.local} ${this.limits.local === 1 ? 'player plays' : 'players play'} on one machine in this game`;
    return this.freeSlot() === null ? `the game is full (${this.limits.max} players)` : null;
  }

  /**
   * One entry takes effect; why it could not (null: it did). A join on a slot
   * the same person has is a reconnect: their name and where they play are
   * taken over, and what they drive stays theirs.
   */
  apply(e: RosterEntry): string | null {
    const seat = this.bySlot.get(e.slot);
    if (e.op === 'leave') {
      if (seat === undefined) return `player ${e.slot} is not in the game`;
      this.bySlot.delete(e.slot);
    } else if (e.op === 'drive') {
      if (seat === undefined) return `player ${e.slot} is not in the game`;
      this.bySlot.set(e.slot, Object.freeze({ ...seat, drives: e.entityId }));
    } else {
      if (e.slot > this.limits.max) return `slot ${e.slot} is over the ${this.limits.max} of this game's player settings`;
      if (seat !== undefined && seat.id !== e.id) return `slot ${e.slot} is taken by another player`;
      if (e.local && seat?.local !== true && this.here.length >= this.limits.local) return this.localProblem();
      this.bySlot.set(e.slot, Object.freeze({ slot: e.slot, id: e.id, name: e.name, local: e.local, ...(e.character === 'given' ? { given: true as const } : {}), ...(seat?.drives !== undefined ? { drives: seat.drives } : {}) }));
    }
    this.relist();
    return null;
  }

  /** What a player was told to drive is forgotten: they play their own character again. */
  forgetDrive(slot: number): void {
    const seat = this.bySlot.get(slot);
    if (seat?.drives === undefined) return;
    const { drives: _drives, ...own } = seat;
    this.bySlot.set(slot, Object.freeze(own));
    this.relist();
  }

  private relist(): void {
    const came = [...this.bySlot.values()];
    this.here = Object.freeze(came.filter((s) => s.local));
    if (this.slots.join() !== this.here.map((s) => s.slot).join()) this.slots = Object.freeze(this.here.map((s) => s.slot));
    this.all = Object.freeze(came.sort((a, b) => a.slot - b.slot));
  }
}

/** The player controllers of a start set: those in the game when it starts, and those waiting for their player. */
export function controllersAtStart(entities: readonly { readonly id: string; readonly components?: unknown }[], players: ResolvedPlayers | null, first: readonly RosterEntry[]): { readonly inGame: string[]; readonly waiting: string[] } {
  const roster = new PlayerRoster(players ?? ONE_PLAYER, first);
  const inGame: string[] = [];
  const waiting: string[] = [];
  for (const e of entities) {
    const controller = (e.components as { controller?: unknown } | undefined)?.controller;
    if (controller === undefined) continue;
    (awaitsPlayer(e.id, controller, players, roster) ? waiting : inGame).push(e.id);
  }
  return { inGame, waiting };
}

/** Whether a placed character waits outside the game for its player. */
export function awaitsPlayer(id: string, controller: unknown, players: ResolvedPlayers | null, roster: PlayerRoster): boolean {
  if (players === null || players.unplayed === 'stay' || roster.get(controllerPlayerOf(controller)) !== undefined) return false;
  return !roster.list.some((s) => s.drives === id);
}
