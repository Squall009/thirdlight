/**
 * The networked objects of an online game on one machine, and what is told
 * about them: the server and every player's machine hold one of these over
 * their own simulation.
 *
 * **Who decides.** Each networked object has one machine that decides it (0:
 * the server). That machine looks at the object's state (`capture`) and tells
 * what changed; every other machine keeps the newest it was told and shows it
 * (`step`, `pose`).
 *
 * **What is sent.** News is counted: every look at the objects here and
 * every message heard is one tick. A piece of state remembers the tick it last
 * changed in, and a machine is sent what changed after the last news it was
 * sent. Nothing is acknowledged (the connection delivers in order) and nothing
 * piles up for a slow one: it gets the newest state later. A machine that
 * just came is one that was sent nothing yet. What only happened once (a
 * sound, a message) waits in a list until everybody was sent it.
 *
 * **When it shows.** News is told as of the deciding machine's time, one
 * section per machine: the server passes a player's news on with that
 * player's own times. A machine's news shows a little later than it was
 * (`Playback`), movement between two known places and everything else in the
 * step its time is reached, so a shot and the arm that fired it stay together.
 *
 * Objects travel as numbers: an authored one by its place in its scene, a
 * copy by its spawn number. News of an object that is not here (its scene is
 * still loading) is skipped; the scene is told of in full once it is in.
 *
 * **What nobody decides.** An object that is not networked is every machine's
 * own. What a script did to one on the server has to be so everywhere: that
 * part of it is told from then on (`touch`), and nothing else about it
 * changes. Most such changes the scripts of the other machines make too, so
 * the server tells the first at once and what follows now and then.
 */
import { quatMultiply } from '@thirdlight/shared';

import { rotate3 } from '../geometry3';
import { SnapshotBuffer, type CarrierFrame, type NetMotionTuning } from '../net-motion';
import type { TransformState } from '../types';
import { Playback } from './clock';
import { MACHINES_MAX, makerOf, serialOfRef } from './numbers';
import { packTurn, toSteps, unpackTurn, WIRE_STEPS_PER_METRE, WireError, WireReader, WireWriter } from './wire';

/** The server's number among the machines of a game. */
export const SERVER = 0;
/** Told to everybody (an event's address). */
export const EVERYBODY = 255;
/** One piece of news stays under this many bytes where it can: a big state goes out in several. */
const SECTION_BYTES = 48 * 1024;
/** A part of an object that is not networked that changes all the time is told of this often (ms). */
const SOFT_EVERY_MS = 1000;
/** Things that happened and wait for a slow machine; past it that machine is too far behind to keep. */
export const EVENTS_WAITING_MAX = 8192;
/** How a networked object moves between what is told of it. */
const MOTION: Pick<NetMotionTuning, 'snap' | 'extrapolateMs'> = Object.freeze({ snap: 5, extrapolateMs: 150 });

const enum Rec { end = 0, pose = 1, part = 2, owner = 3, copy = 4, gone = 5, shared = 6, event = 7, entry = 8 }
const enum Pose { place = 1, turn = 2, size = 4 }

/** A part of an object's state beside where it is (its health, its animator). */
export interface ObjectPart {
  readonly name: string;
  /** Whether the object has this part (asked when it comes into the game). */
  has(id: string): boolean;
  /** The part is as its object came into the game: every machine has it so without being told. */
  plain(id: string): boolean;
  /** Something that is different (`!==`) whenever the part may have changed. */
  mark(id: string): unknown;
  write(id: string, w: WireWriter): void;
  /** What `write` wrote on another machine, checked (`WireError`: it is nonsense). */
  read(r: WireReader): unknown;
  /** The part becomes what it is on the machine that decides it; `late`: how long ago it came to be so (ms). */
  apply(id: string, value: unknown, late: number): void;
}

/** A part of the whole game's state (its counters, its scenes); the server decides them all. */
export interface SharedPart {
  readonly name: string;
  mark(): unknown;
  write(w: WireWriter): void;
  read(r: WireReader): unknown;
  apply(value: unknown, late: number): void;
}

/** Named values of the whole game (its counters): each is told by itself. The server decides them all. */
export interface SharedMap {
  readonly name: string;
  /** The values now: one that changed is another one (`!==`). */
  values(): ReadonlyMap<string, unknown>;
  /** A value became this (undefined: there is none any more). */
  apply(key: string, value: unknown, late: number): void;
}

/** A copy of a prefab another machine made. */
export interface CopyNews {
  readonly prefabId: string;
  /** The spawn number of its first object; the others' follow it. */
  readonly serial: number;
  readonly position: readonly number[];
  readonly rotation: readonly number[];
  readonly scale: readonly number[];
  /** What else it was spawned with (plain data). */
  readonly extra: unknown;
}

/** An object as it comes into the table. */
export interface NewObject {
  readonly id: string;
  readonly ref: number;
  /** The scene it was authored in (-1: it is a copy's). */
  readonly scene: number;
  /** The networked object it is part of: itself, or one of the objects before it in the list. */
  readonly root: string;
}

/** What the table reaches of the game. */
export interface ReplicaWorld {
  readonly parts: readonly ObjectPart[];
  readonly shared: readonly SharedPart[];
  readonly maps: readonly SharedMap[];
  /** The object that is not networked and has this number (null: it is not in the game here; one of a copy may still come with it). */
  unshared(ref: number): NewObject | null;
  /** An object's transform in its parent this step (written in place), or undefined: it is not in the game. */
  transform(id: string): TransformState | undefined;
  /** The one it came into the game with, the same on every machine. */
  authored(id: string): TransformState | undefined;
  /** Whether where it is is its own to say (false: something every machine works out by itself carries it). */
  free(id: string): boolean;
  /** The object it stands on, when that one moves (null: none, or it cannot tell). */
  standsOn(id: string): string | null;
  /** The one it pushes along (null: none). */
  leansOn(id: string): string | null;
  /** How high its position is over its foot (m). */
  foot(id: string): number;
  /** An object's place in the world (false: it is not in the game). */
  worldPose(id: string, position: number[], rotation: number[]): boolean;
  /** The objects a copy of a prefab is made of, or null: this game has no such prefab. */
  copyObjects(copy: CopyNews): readonly NewObject[] | null;
  /** Make the copy another machine made. */
  bring(copy: CopyNews): void;
  /** A copy leaves the game. */
  take(rootId: string): void;
  /** These objects are decided here from now on, or no longer are. */
  decided(ids: readonly string[], here: boolean): void;
  /** Something that happened on another machine. */
  happened(kind: number, value: unknown, from: number, late: number): void;
}

interface PartState {
  mark: unknown;
  bytes: Uint8Array | null;
  /** The news it last changed in (0: it is as authored), and when that was (ms, by the clock of the machine that decides it). */
  tick: number;
  at: number;
  /** What it became before its object was in the game here (it does once the object is). */
  held?: unknown;
  /** Only who comes later is told: every machine that was here made the change itself. */
  quiet?: boolean;
}

/** What a machine was sent: the newest news of each machine. */
export type Told = Map<number, number>;

interface Row {
  readonly id: string;
  readonly ref: number;
  readonly scene: number;
  readonly root: Row;
  /** A root's: the machine that decides it, and the news it was given to it in. */
  owner: number;
  ownerTick: number;
  /** A root's, on a player's machine: whose it is as of the newest news, and the time that was told of. */
  nextOwner: number;
  ownerStamp: number;
  /** A root's: the row and what is under it. */
  readonly under: Row[];
  /** Where it is, in the wire's steps, and in whose frame (`frameOf`; 0: the world's). */
  on: number;
  readonly place: [number, number, number];
  turn: number;
  readonly size: [number, number, number];
  placeTick: number;
  turnTick: number;
  sizeTick: number;
  readonly parts: (PartState | null)[];
  buffer: SnapshotBuffer | null;
  /** The copy this is the first object of, and all of its rows. */
  readonly copy: CopyNews | null;
  readonly copyRows: readonly Row[];
  readonly bornTick: number;
  /** Its machine said it is gone: it goes when that time is reached. */
  leaving: boolean;
  /** The size it was told to have before it was in the game here. */
  heldSize: readonly number[] | null;
  /** Not networked: only what was touched of it is told (`place`: where it is, too; `quiet`: that only to who comes later), and by the server alone. */
  readonly soft: { place: boolean; quiet: boolean } | null;
  /** When it was last looked at and told of (ms). */
  toldAt: number;
  /** A copy's: the machine that made it. */
  readonly maker: number;
  /** In the game here (a copy told of comes in when its time is reached). */
  present: boolean;
  /** Posed in this step already. */
  posed: number;
}

const NO_ROWS: readonly Row[] = Object.freeze([]);
const UPRIGHT = Object.freeze([0, 0, 0, 1] as const);

/** The number of an object's frame (`placeOnly`: of where it is, however it lies). */
const frameOf = (ref: number, placeOnly: boolean): number => 2 * (ref + 1) + (placeOnly ? 1 : 0);

interface LoggedEvent {
  readonly tick: number;
  readonly to: number;
  readonly kind: number;
  readonly bytes: Uint8Array;
}

/** News to apply at its time, in the order it was told. */
type Due =
  | { readonly k: 'part'; readonly ref: number; readonly part: number; readonly value: unknown; readonly age: number }
  | { readonly k: 'size'; readonly ref: number; readonly size: readonly [number, number, number] }
  | { readonly k: 'owner'; readonly ref: number; readonly owner: number }
  | { readonly k: 'copy'; readonly ref: number }
  | { readonly k: 'gone'; readonly ref: number }
  | { readonly k: 'shared'; readonly part: number; readonly value: unknown }
  | { readonly k: 'entry'; readonly map: number; readonly key: string; readonly value: unknown }
  | { readonly k: 'event'; readonly kind: number; readonly value: unknown };

interface Moment {
  readonly stamp: number;
  readonly due: Due[];
}

/** What one machine told (or, for this one, what it has to tell). */
interface Origin {
  readonly machine: number;
  /** Its newest news, and the time that news tells of. */
  tick: number;
  stamp: number;
  events: LoggedEvent[];
  /** Copies that left (told to those who were sent the copy). */
  gone: { readonly ref: number; readonly born: number; readonly tick: number }[];
  playback: Playback;
  moments: Moment[];
  /** The objects that moved in its last news and in the news being read. */
  moved: Set<Row>;
  moving: Set<Row>;
}

const gridQ: number[] = [0, 0, 0, 1];
/** The mark of a value that is gone. */
const GONE = Symbol('gone');
/** A name in a map of the whole game's values is at most this long. */
const KEY_MAX = 512;
const freshPart = (): PartState => ({ mark: undefined, bytes: null, tick: 0, at: 0 });

export class Replica {
  private readonly rows = new Map<number, Row>();
  private readonly byId = new Map<string, Row>();
  private readonly origins = new Map<number, Origin>();
  private readonly shared: PartState[];
  private readonly maps: Map<string, PartState>[];
  private readonly out = new WireWriter(4096);
  private readonly scratch = new WireWriter(1024);
  /** Sections already written of the news as it stands (many machines are sent the same). */
  private readonly written = new Map<string, Uint8Array[]>();
  private writtenAt = 0;
  /** The news that comes next, and the time it tells of. */
  private tick = 1;
  private stamp = 0;
  /** Steps shown so far. */
  private steps = 0;
  /** The highest spawn number each machine made a copy with. */
  private readonly serials = new Map<number, number>();
  /** An object's place while it is worked out. */

  constructor(private readonly world: ReplicaWorld, readonly machine: number) {
    this.shared = world.shared.map(freshPart);
    this.maps = world.maps.map(() => new Map());
  }

  // ---- The table ---------------------------------------------------------

  /** Objects came into the game here: a scene's, or a copy's (`copy`, made and decided by `owner`; `soft`: every machine's own, only made and taken away for everybody). */
  add(objects: readonly NewObject[], owner: number, copy: CopyNews | null = null, soft = false): void {
    const known = objects.length > 0 ? this.rows.get(objects[0]!.ref) : undefined;
    // A copy told of by another machine has its rows since it was told of; now it is in the game.
    if (known !== undefined && known.copy !== null) return this.arrived(objects);
    this.enter(objects, owner, copy, soft, true);
  }

  private enter(objects: readonly NewObject[], maker: number, copy: CopyNews | null, soft: boolean, present: boolean): void {
    const owner = soft ? SERVER : maker;
    const mine: string[] = [];
    const theirs: string[] = [];
    const copyRows: Row[] = [];
    for (let i = 0; i < (soft ? 1 : objects.length); i += 1) {
      const o = objects[i]!;
      if (this.rows.has(o.ref)) throw new Error(`networked object ${o.ref} ("${o.id}") is in the table already`);
      const root = o.root === o.id || soft ? null : this.byId.get(o.root) ?? null;
      const row: Row = {
        id: o.id, ref: o.ref, scene: o.scene, root: null as unknown as Row, owner, ownerTick: 0, nextOwner: owner, ownerStamp: -1, under: [],
        on: 0, place: [0, 0, 0], turn: 0, size: [0, 0, 0], placeTick: 0, turnTick: 0, sizeTick: 0,
        parts: this.world.parts.map((p) => (!soft && present && p.has(o.id) ? { ...freshPart(), mark: p.plain(o.id) ? p.mark(o.id) : undefined } : null)),
        buffer: null, copy: i === 0 ? copy : null, copyRows: i === 0 && copy !== null ? copyRows : NO_ROWS, bornTick: copy === null ? 0 : present ? this.tick : this.heardTick, leaving: false, heldSize: null, soft: soft ? { place: false, quiet: true } : null, toldAt: -SOFT_EVERY_MS, maker, present, posed: 0,
      };
      (row as { root: Row }).root = root ?? row;
      row.root.under.push(row);
      copyRows.push(row);
      this.rows.set(row.ref, row);
      this.byId.set(row.id, row);
      if (copy !== null) this.numbered(serialOfRef(o.ref));
      if (present) this.settle(row);
      if (!soft) (row.root.owner === this.machine ? mine : theirs).push(row.id);
    }
    if (present) this.tellWorld(mine, theirs);
  }

  /** A spawn number is taken: whoever counts from it goes past it. */
  private numbered(serial: number): void {
    const maker = serial % MACHINES_MAX;
    this.serials.set(maker, Math.max(this.serials.get(maker) ?? 0, serial));
  }

  /** A row starts from where its object came into the game: what every machine sees without being told. */
  private settle(row: Row): void {
    const t = this.world.authored(row.id);
    if (t === undefined) return;
    for (let i = 0; i < 3; i += 1) row.place[i] = toSteps(t.position[i]!);
    row.turn = packTurn(t.rotation);
    for (let i = 0; i < 3; i += 1) row.size[i] = toSteps(t.scale[i]!);
  }

  /** The objects of a copy told of are in the game now. */
  private arrived(objects: readonly NewObject[]): void {
    const mine: string[] = [];
    const theirs: string[] = [];
    for (const o of objects) {
      const row = this.rows.get(o.ref);
      if (row === undefined) continue;
      row.present = true;
      if (row.soft === null) (row.root.owner === this.machine ? mine : theirs).push(row.id);
    }
    this.tellWorld(mine, theirs);
    for (const o of objects) {
      const row = this.rows.get(o.ref);
      if (row === undefined || row.soft !== null) continue;
      const t = this.world.transform(row.id);
      if (t !== undefined && row.heldSize !== null) for (let i = 0; i < 3; i += 1) t.scale[i] = row.heldSize[i]! / WIRE_STEPS_PER_METRE;
      row.heldSize = null;
      this.world.parts.forEach((p, i) => {
        const s = row.parts[i];
        if (!p.has(row.id)) {
          row.parts[i] = null;
          return;
        }
        // It was told of before the object was here.
        if (s?.held !== undefined) p.apply(row.id, s.held, this.origin(row.root.owner).stamp - s.at);
        row.parts[i] = { ...(s ?? freshPart()), mark: p.mark(row.id), held: undefined };
      });
    }
  }

  /** Whether an object is in the table, networked or not. */
  knows(id: string): boolean {
    return this.byId.has(id);
  }

  /**
   * What a script did to an object that is not networked is told from now on: a part of it (by its name), or where it is
   * (`place`); `quiet`: only to who comes later, the others did it too. The server's to do: what a player's machine
   * does to one, it asks the server for.
   */
  touch(o: NewObject, part: string, quiet = false): void {
    if (this.machine !== SERVER) return;
    const row = this.rows.get(o.ref) ?? this.soften(o);
    if (row.soft === null) return;
    if (part === 'place') {
      row.soft.place = true;
      if (!quiet) row.soft.quiet = false;
    }
    const i = this.world.parts.findIndex((p) => p.name === part);
    if (i < 0 || !this.world.parts[i]!.has(o.id)) return;
    const s = (row.parts[i] ??= { ...freshPart(), quiet });
    if (!quiet) s.quiet = false;
  }

  private soften(o: NewObject): Row {
    this.enter([{ ...o, root: o.id }], SERVER, null, true, this.world.transform(o.id) !== undefined);
    return this.rows.get(o.ref)!;
  }

  /** Objects left the game here. */
  remove(ids: Iterable<string>): void {
    for (const id of ids) {
      const row = this.byId.get(id);
      if (row === undefined) continue;
      this.byId.delete(id);
      this.rows.delete(row.ref);
      const { under } = row.root;
      under.splice(under.indexOf(row), 1);
      // A copy decided here goes for everybody; one gone from the server is gone, whoever decided it.
      if (row.copy !== null && !row.leaving && (this.machine === SERVER || row.owner === this.machine)) this.origin(this.machine).gone.push({ ref: row.ref, born: row.bornTick, tick: this.tick });
      for (const o of this.origins.values()) {
        o.moved.delete(row);
        o.moving.delete(row);
      }
    }
  }

  /** The first spawn number a machine may use: past every copy one with its number ever made. */
  serialAfter(machine: number): number {
    return (this.serials.get(machine) ?? machine) + MACHINES_MAX;
  }

  /** A new run of the game: nothing is known of anybody. */
  clear(): void {
    this.rows.clear();
    this.byId.clear();
    this.origins.clear();
    this.written.clear();
    this.writtenAt = 0;
    for (const s of this.shared) {
      Object.assign(s, freshPart());
    }
    for (const m of this.maps) m.clear();
  }

  /** Whether an object is networked. */
  has(id: string): boolean {
    return this.byId.get(id)?.soft === null;
  }

  /** The time of another machine that is shown now (ms, by its clock; null: nothing of it came yet). */
  shown(machine: number): number | null {
    return this.origins.get(machine)?.playback.now ?? null;
  }

  /** The machine that decides an object (null: every machine by itself). */
  ownerOf(id: string): number | null {
    const row = this.byId.get(id);
    return row === undefined || row.soft !== null ? null : row.root.owner;
  }

  /** The number an object travels as (0: it is not networked). */
  refOf(id: string): number {
    const row = this.byId.get(id);
    return row === undefined || row.soft !== null ? 0 : row.ref + 1;
  }

  /** The object that travels as a number (null: not here). */
  idOf(ref: number): string | null {
    return this.rows.get(ref - 1)?.id ?? null;
  }

  /** The networked objects a machine decides (their roots). */
  ownedBy(machine: number): string[] {
    const out: string[] = [];
    for (const row of this.rows.values()) if (row.root === row && row.owner === machine && row.soft === null) out.push(row.id);
    return out;
  }

  /** The server gives an object (with what is under it) to a machine, or takes it back (`SERVER`). */
  give(id: string, machine: number): boolean {
    const row = this.byId.get(id)?.root;
    if (row === undefined || row.soft !== null || this.machine !== SERVER) return false;
    if (row.owner === machine) return true;
    // It goes with everything that is known of it now, also what nobody was told yet.
    if (row.owner === this.machine) for (const r of row.under) this.look(r);
    row.ownerTick = this.tick;
    this.handOver(row, machine);
    return true;
  }

  /** A player's machine is gone: what it told comes true now, and the server decides its objects from here on. */
  leave(machine: number): void {
    const o = this.origin(machine);
    const { moments } = o;
    o.moments = [];
    for (const m of moments) for (const d of m.due) this.happen(d, machine, 0, m.stamp);
    for (const id of this.ownedBy(machine)) this.give(id, SERVER);
    o.playback = new Playback();
    o.moved.clear();
    o.moving.clear();
  }

  private handOver(row: Row, machine: number): void {
    const before = row.owner === this.machine;
    // How long ago each part came to be as it is stays the same by the other machine's clock.
    const shift = this.origin(machine).stamp - this.origin(row.owner).stamp;
    for (const r of row.under) for (const s of r.parts) if (s !== null) s.at += shift;
    row.owner = machine;
    row.nextOwner = machine;
    const here = machine === this.machine;
    // From one other machine to the next nothing changes here. (Its own from the start: it was handed it with a place.)
    if (!before && !here) return;
    const ids: string[] = [];
    for (const r of row.under) {
      // Decided here it goes on from the last place told of; decided elsewhere it stays until it is told of.
      if (here && r.buffer !== null && r.present && this.world.free(r.id)) {
        const t = this.world.transform(r.id);
        if (t !== undefined) r.buffer.pose(null, MOTION, t, (on) => this.carrier(on, r));
      }
      r.buffer = null;
      if (r.present) ids.push(r.id);
    }
    if (ids.length > 0 && before !== here) this.world.decided(ids, here);
  }

  private tellWorld(mine: readonly string[], theirs: readonly string[]): void {
    if (mine.length > 0) this.world.decided(mine, true);
    if (theirs.length > 0) this.world.decided(theirs, false);
  }

  private origin(machine: number): Origin {
    let o = this.origins.get(machine);
    if (o === undefined) this.origins.set(machine, (o = { machine, tick: 0, stamp: 0, events: [], gone: [], playback: new Playback(), moments: [], moved: new Set(), moving: new Set() }));
    return o;
  }

  // ---- What is decided here ------------------------------------------------

  /** Look at everything decided here, as of the time `stamp`: what changed since the last look is news. */
  capture(stamp: number): void {
    this.stamp = stamp;
    for (const row of this.rows.values()) if (row.root.owner === this.machine) this.look(row);
    if (this.machine === SERVER) {
      this.world.shared.forEach((p, i) => {
        const s = this.shared[i]!;
        const mark = p.mark();
        if (mark === s.mark) return;
        s.mark = mark;
        this.scratch.clear();
        p.write(this.scratch);
        this.changed(s);
      });
      this.world.maps.forEach((m, i) => this.lookAtMap(m, this.maps[i]!));
    }
    const own = this.origin(this.machine);
    own.tick = this.tick;
    own.stamp = Math.max(own.stamp, stamp);
    this.tick += 1;
  }

  private lookAtMap(map: SharedMap, known: Map<string, PartState>): void {
    const values = map.values();
    for (const [key, value] of values) {
      const s = known.get(key) ?? freshPart();
      if (s.mark === value || key.length > KEY_MAX) continue;
      // Who comes later hears them in the order they changed.
      known.delete(key);
      known.set(key, s);
      s.mark = value;
      this.scratch.clear();
      this.scratch.json(value);
      this.changed(s);
    }
    for (const [key, s] of known) {
      if (s.mark === GONE || values.has(key)) continue;
      Object.assign(s, { mark: GONE, bytes: null, tick: this.tick, at: this.stamp });
    }
  }

  private look(row: Row): void {
    if (!row.present) return;
    if (row.soft !== null) {
      if (this.stamp - row.toldAt < SOFT_EVERY_MS) return;
      const tick = this.tick;
      const news = (): boolean => row.placeTick === tick || row.turnTick === tick || row.sizeTick === tick || row.parts.some((s) => s?.tick === tick);
      this.lookAtParts(row);
      if (row.soft.place) this.lookAtPose(row);
      if (news()) row.toldAt = this.stamp;
      return;
    }
    this.lookAtPose(row);
    this.lookAtParts(row);
  }

  private lookAtParts(row: Row): void {
    const { parts } = this.world;
    for (let i = 0; i < parts.length; i += 1) {
      const s = row.parts[i];
      if (s === null || s === undefined) continue;
      const mark = parts[i]!.mark(row.id);
      if (mark === s.mark) continue;
      s.mark = mark;
      this.scratch.clear();
      parts[i]!.write(row.id, this.scratch);
      this.changed(s);
    }
  }

  /** What `scratch` holds is a part's state now. */
  private changed(s: PartState): void {
    const bytes = this.scratch.take();
    if (s.bytes !== null && sameBytes(s.bytes, bytes)) return;
    s.bytes = bytes;
    s.tick = this.tick;
    s.at = this.stamp;
  }

  private lookAtPose(row: Row): void {
    const t = this.world.transform(row.id);
    if (t === undefined || !this.world.free(row.id)) return;
    let position: ArrayLike<number> = t.position;
    let rotation: ArrayLike<number> = t.rotation;
    // On something that moves, or behind something it pushes, its place is told in that object's frame: both stay
    // together on every machine.
    let on = 0;
    if (row.root === row) {
      const ahead = this.world.leansOn(row.id);
      const by = ahead ?? this.world.standsOn(row.id);
      const carrier = by === null ? undefined : this.byId.get(by);
      const frame = carrier === undefined || carrier.soft !== null || carrier.root === row ? null : this.frame(row, carrier, ahead !== null);
      if (frame !== null) {
        on = frameOf(carrier!.ref, ahead !== null);
        const [x, y, z] = frame.position;
        position = rotate3(frame.rotation, [t.position[0] - x, t.position[1] - y, t.position[2] - z], true);
        const [tx, ty, tz, tw] = frame.turn;
        rotation = quatMultiply([-tx, -ty, -tz, tw], t.rotation);
      }
    }
    const x = toSteps(position[0]!);
    const y = toSteps(position[1]!);
    const z = toSteps(position[2]!);
    const { place, size } = row;
    if (on !== row.on || x !== place[0] || y !== place[1] || z !== place[2]) {
      row.on = on;
      place[0] = x;
      place[1] = y;
      place[2] = z;
      row.placeTick = this.tick;
    }
    const turn = packTurn(rotation);
    if (turn !== row.turn) {
      row.turn = turn;
      row.turnTick = this.tick;
    }
    for (let i = 0; i < 3; i += 1) {
      const v = toSteps(t.scale[i]!);
      if (v === size[i]) continue;
      size[i] = v;
      row.sizeTick = this.tick;
    }
  }

  /** Something happened here that others are told once (`to`: one machine, or everybody). */
  tell(kind: number, value: unknown, to: number = EVERYBODY): void {
    this.scratch.clear();
    this.scratch.json(value);
    this.origin(this.machine).events.push({ tick: this.tick, to, kind, bytes: this.scratch.take() });
  }

  // ---- Telling -------------------------------------------------------------

  /**
   * What there is to tell a machine that was `told` so much, as sections of a
   * message (each can travel alone); `told` is brought up to date. A player's
   * machine tells of what it decides, the server of everybody but the listener.
   */
  news(to: number, told: Told): Uint8Array[] {
    const out: Uint8Array[] = [];
    if (this.writtenAt !== this.tick) {
      this.written.clear();
      this.writtenAt = this.tick;
    }
    // The server's own news first: it brings the scenes and the copies the others' news is about.
    for (const o of [...this.origins.values()].sort((a, b) => a.machine - b.machine)) {
      if (o.machine === to || (this.machine !== SERVER && o.machine !== this.machine)) continue;
      const sent = told.get(o.machine) ?? 0;
      if (o.tick <= sent) continue;
      told.set(o.machine, o.tick);
      const addressed = sent > 0 && o.events.some((e) => e.tick > sent && e.to !== EVERYBODY);
      const key = `${o.machine}:${sent}:${addressed ? to : ''}`;
      let done = this.written.get(key);
      if (done === undefined) this.written.set(key, (done = this.write(o, sent, to, null)));
      out.push(...done);
    }
    return out;
  }

  /** Everything there is to know of some scenes' objects (a machine has just loaded them). */
  scenes(to: number, scenes: ReadonlySet<number>): Uint8Array[] {
    const out: Uint8Array[] = [];
    for (const o of this.origins.values()) if (o.machine !== to && o.tick > 0) out.push(...this.write(o, 0, to, scenes));
    return out;
  }

  private write(o: Origin, sent: number, to: number, only: ReadonlySet<number> | null): Uint8Array[] {
    const w = this.out;
    const done: Uint8Array[] = [];
    let flagsAt = 0;
    const open = (): void => {
      w.clear();
      w.u8(o.machine);
      flagsAt = w.length;
      w.u8(0);
      w.f64(o.stamp);
    };
    const room = (): void => {
      if (w.length < SECTION_BYTES) return;
      w.u8(Rec.end);
      w.put(flagsAt, 1);
      done.push(w.take());
      open();
    };
    /** News after what was sent, and no newer than the machine's last. */
    const isNew = (tick: number): boolean => tick > sent && tick <= o.tick;
    open();
    if (o.machine === SERVER && only === null) {
      this.shared.forEach((s, i) => {
        if (!isNew(s.tick) || s.bytes === null) return;
        w.u8(Rec.shared);
        w.u8(i);
        w.blob(s.bytes);
        room();
      });
      this.maps.forEach((m, i) => {
        for (const [key, s] of m) {
          // Whoever was told nothing yet never knew of a value that is gone.
          if (!isNew(s.tick) || (s.bytes === null && sent === 0)) continue;
          w.u8(Rec.entry);
          w.u8(i);
          w.text(key);
          w.bool(s.bytes !== null);
          if (s.bytes !== null) w.blob(s.bytes);
          room();
        }
      });
    }
    if (sent > 0) {
      for (const g of o.gone) {
        if (!isNew(g.tick) || g.born > sent) continue;
        w.u8(Rec.gone);
        w.uint(g.ref);
        room();
      }
    }
    for (const row of this.rows.values()) {
      const { root } = row;
      // An object that changed hands is told of by the server too: its new machine starts from there.
      const handed = o.machine === SERVER && isNew(root.ownerTick);
      // A copy that is every machine's own is the server's to tell of once it knows it.
      const teller = row.soft !== null && this.machine !== SERVER ? row.maker : root.owner;
      if (teller !== o.machine && !handed) continue;
      if (row.leaving || (only !== null && !only.has(row.scene))) continue;
      if (row.copy !== null && isNew(row.bornTick)) this.writeCopy(w, row);
      // Whose it is comes before what it is like: a machine only heeds what is told of objects that are not its own.
      if (handed && root === row) {
        w.u8(Rec.owner);
        w.uint(row.ref);
        w.u8(row.owner);
      }
      if (row.soft?.quiet !== true || sent === 0) this.writePose(w, row, isNew);
      const now = this.origin(root.owner).stamp;
      for (let i = 0; i < row.parts.length; i += 1) {
        const s = row.parts[i];
        if (s === null || s === undefined || !isNew(s.tick) || s.bytes === null || (s.quiet === true && sent > 0)) continue;
        w.u8(Rec.part);
        w.uint(row.ref);
        w.u8(i);
        w.uint(Math.max(0, Math.round(now - s.at)));
        w.blob(s.bytes);
      }
      room();
    }
    // Who comes later is not told what happened before; a server is told everything a player's machine has for it.
    if (sent > 0 || this.machine !== SERVER) {
      for (const e of o.events) {
        // The server passes on what a player's machine has for another's.
        if (!isNew(e.tick) || (e.to !== EVERYBODY && e.to !== to && to !== SERVER)) continue;
        w.u8(Rec.event);
        w.u8(e.kind);
        w.u8(e.to);
        w.blob(e.bytes);
        room();
      }
    }
    w.u8(Rec.end);
    done.push(w.take());
    return done;
  }

  private writeCopy(w: WireWriter, row: Row): void {
    const c = row.copy!;
    w.u8(Rec.copy);
    w.uint(row.ref);
    w.u8(row.soft !== null ? row.maker : row.owner);
    w.bool(row.soft !== null);
    w.text(c.prefabId);
    w.uint(c.serial);
    w.place(c.position);
    w.turn(c.rotation);
    w.place(c.scale);
    w.json(c.extra ?? null);
  }

  private writePose(w: WireWriter, row: Row, isNew: (tick: number) => boolean): void {
    const mask = (isNew(row.placeTick) ? Pose.place : 0) | (isNew(row.turnTick) ? Pose.turn : 0) | (isNew(row.sizeTick) ? Pose.size : 0);
    if (mask === 0) return;
    w.u8(Rec.pose);
    w.uint(row.ref);
    w.u8(mask);
    if ((mask & Pose.place) !== 0) {
      w.uint(row.on);
      for (const v of row.place) w.int(v);
    }
    if ((mask & Pose.turn) !== 0) w.u32(row.turn);
    if ((mask & Pose.size) !== 0) for (const v of row.size) w.int(v);
  }

  /** What every one of these machines (by number) was told need not wait any longer. */
  tidy(told: ReadonlyMap<number, Told>): void {
    for (const o of this.origins.values()) {
      if (o.events.length === 0 && o.gone.length === 0) continue;
      let least = o.tick;
      for (const [machine, t] of told) if (machine !== o.machine) least = Math.min(least, t.get(o.machine) ?? 0);
      if (o.events.length > 0 && o.events[0]!.tick <= least) o.events = o.events.filter((e) => e.tick > least);
      if (o.gone.length > 0 && o.gone[0]!.tick <= least) o.gone = o.gone.filter((g) => g.tick > least);
    }
  }

  /** Things that happened and still wait to be told. */
  get waiting(): number {
    let n = 0;
    for (const o of this.origins.values()) n = Math.max(n, o.events.length);
    return n;
  }

  // ---- Being told ------------------------------------------------------------

  /** The tick of what is heard: the server passes it on; a player's machine has nobody to tell it again. */
  private get heardTick(): number {
    return this.machine === SERVER ? this.tick : 0;
  }

  /**
   * Read the sections of a message `from` a machine, at this machine's time
   * `now`. A player's machine is only heard about what it decides, and about
   * itself; the server about everybody. Throws `WireError` on nonsense.
   */
  read(r: WireReader, from: number, now: number): void {
    while (!r.done) {
      const machine = r.u8();
      const more = r.u8() !== 0;
      const stamp = r.f64();
      if (machine >= MACHINES_MAX || machine === this.machine || (this.machine === SERVER && machine !== from)) throw new WireError(`news of machine ${machine} from machine ${from}`);
      const o = this.origin(machine);
      if (stamp < o.stamp) throw new WireError('news from before the last');
      this.readSection(r, o, stamp, now, more);
    }
  }

  private readSection(r: WireReader, o: Origin, stamp: number, now: number, more: boolean): void {
    const before = o.stamp;
    const due: Due[] = [];
    // A machine that was not heard for a while says where things are now, not that they crept there.
    const hold = o.tick > 0 ? before : null;
    for (;;) {
      const rec = r.u8();
      if (rec === Rec.end) break;
      if (rec === Rec.pose) this.readPose(r, o, stamp, hold, due);
      else if (rec === Rec.part) this.readPart(r, o, stamp, due);
      else if (rec === Rec.event) this.readEvent(r, o, due);
      else if (rec === Rec.copy) this.readCopy(r, o, due);
      else if (rec === Rec.gone) {
        const ref = r.uint();
        const row = this.rows.get(ref);
        if (row === undefined || row.copy === null) continue;
        if (this.machine === SERVER) {
          if (row.owner !== o.machine) continue;
          row.leaving = true;
          o.gone.push({ ref, born: row.bornTick, tick: this.tick });
        }
        due.push({ k: 'gone', ref });
      } else if (o.machine !== SERVER) throw new WireError(`a player's machine told ${rec}`);
      else if (rec === Rec.owner) {
        const ref = r.uint();
        const owner = r.count(MACHINES_MAX - 1);
        const row = this.rows.get(ref);
        if (row === undefined) continue;
        row.nextOwner = owner;
        row.ownerStamp = stamp;
        due.push({ k: 'owner', ref, owner });
      } else if (rec === Rec.shared) {
        const part = r.count(this.world.shared.length - 1);
        due.push({ k: 'shared', part, value: this.world.shared[part]!.read(new WireReader(r.blob())) });
      } else if (rec === Rec.entry) {
        const map = r.count(this.world.maps.length - 1);
        const key = r.text(KEY_MAX);
        due.push({ k: 'entry', map, key, value: r.bool() ? new WireReader(r.blob()).json() : undefined });
      } else throw new WireError(`unknown news ${rec}`);
    }
    if (due.length > 0) o.moments.push({ stamp, due });
    if (more) return;
    // What moved in the news before and not in this one stands still: without a word of it, it would be led on.
    for (const row of o.moved) if (!o.moving.has(row)) this.sample(row, stamp);
    o.moved = o.moving;
    o.moving = new Set();
    o.stamp = stamp;
    o.tick = this.tick;
    this.tick += 1;
    o.playback.heard(stamp, now);
  }

  private readPose(r: WireReader, o: Origin, stamp: number, hold: number | null, due: Due[]): void {
    const row = this.told(r.uint(), o, stamp);
    const mask = r.u8();
    // What was at rest until now leaves from there, not from wherever it came to rest long ago.
    if (row !== null && (mask & (Pose.place | Pose.turn)) !== 0 && hold !== null && hold < stamp && !o.moved.has(row) && !o.moving.has(row)) this.sample(row, hold);
    if ((mask & Pose.place) !== 0) {
      const on = r.uint();
      const x = r.int();
      const y = r.int();
      const z = r.int();
      if (row !== null) {
        row.on = on;
        row.place[0] = x;
        row.place[1] = y;
        row.place[2] = z;
        row.placeTick = this.heardTick;
      }
    }
    if ((mask & Pose.turn) !== 0) {
      const turn = r.u32();
      if (row !== null) {
        row.turn = turn;
        row.turnTick = this.heardTick;
      }
    }
    if ((mask & Pose.size) !== 0) {
      const size: [number, number, number] = [r.int(), r.int(), r.int()];
      if (row !== null) {
        for (let i = 0; i < 3; i += 1) row.size[i] = size[i]!;
        row.sizeTick = this.heardTick;
        due.push({ k: 'size', ref: row.ref, size });
      }
    }
    if (row === null || (mask & (Pose.place | Pose.turn)) === 0) return;
    this.sample(row, stamp);
    o.moving.add(row);
  }

  /** The row news is about: null when it is not here, or not the teller's to tell of. */
  private told(ref: number, o: Origin, stamp: number): Row | null {
    let row = this.rows.get(ref);
    if (row === undefined && this.machine !== SERVER && o.machine === SERVER) {
      // The server only tells of its networked objects, and of what they did to others.
      const other = this.world.unshared(ref);
      if (other !== null) row = this.soften(other);
    }
    if (row === undefined) return null;
    const { root } = row;
    if (this.machine === SERVER) return row.soft === null && root.owner === o.machine ? row : null;
    if (row.soft !== null) return o.machine === SERVER ? row : null;
    // Its own object, unless this is what it was handed it with.
    return root.nextOwner === this.machine && root.ownerStamp !== stamp ? null : row;
  }

  /** Where the row is told to be, as of the time `stamp`. */
  private sample(row: Row, stamp: number): void {
    unpackTurn(row.turn, gridQ);
    (row.buffer ??= new SnapshotBuffer()).add(stamp, row.place[0] / WIRE_STEPS_PER_METRE, row.place[1] / WIRE_STEPS_PER_METRE, row.place[2] / WIRE_STEPS_PER_METRE, gridQ, 0, row.on);
  }

  private readPart(r: WireReader, o: Origin, stamp: number, due: Due[]): void {
    const row = this.told(r.uint(), o, stamp);
    const part = r.count(this.world.parts.length - 1);
    const age = r.uint();
    const bytes = r.blob();
    if (row === null) return;
    if (row.soft !== null && row.present && this.world.parts[part]!.has(row.id)) row.parts[part] ??= freshPart();
    if (row.present && row.parts[part] === null) return;
    const value = this.world.parts[part]!.read(new WireReader(bytes));
    const s = (row.parts[part] ??= freshPart());
    s.bytes = bytes.slice();
    s.tick = this.heardTick;
    s.at = stamp - age;
    due.push({ k: 'part', ref: row.ref, part, value, age });
  }

  private readEvent(r: WireReader, o: Origin, due: Due[]): void {
    const kind = r.u8();
    const to = r.u8();
    const bytes = r.blob();
    // The server passes on what is not for it alone.
    if (this.machine === SERVER && to !== SERVER) o.events.push({ tick: this.tick, to, kind, bytes: bytes.slice() });
    if (to !== EVERYBODY && to !== this.machine) return;
    due.push({ k: 'event', kind, value: new WireReader(bytes).json() });
  }

  private readCopy(r: WireReader, o: Origin, due: Due[]): void {
    const ref = r.uint();
    const owner = r.count(MACHINES_MAX - 1);
    const soft = r.bool();
    const position: number[] = [];
    const rotation: number[] = [];
    const scale: number[] = [];
    const prefabId = r.text(256);
    const serial = r.uint();
    r.place(position);
    r.turn(rotation);
    r.place(scale);
    const copy: CopyNews = { prefabId, serial, position, rotation, scale, extra: r.json() };
    if (this.machine === SERVER && (owner !== o.machine || serial % MACHINES_MAX !== o.machine)) throw new WireError(`machine ${o.machine} made a copy in another's name`);
    if (this.rows.has(ref)) return;
    const objects = this.world.copyObjects(copy);
    if (this.machine === SERVER && objects?.some((x) => makerOf(x.ref) !== o.machine) === true) throw new WireError(`machine ${o.machine} made a copy with another's numbers`);
    this.numbered(serial + ((objects?.length ?? 1) - 1) * MACHINES_MAX);
    if (objects === null || objects.length === 0) return;
    if (objects[0]!.ref !== ref || objects.some((x) => this.rows.has(x.ref))) throw new WireError(`the copy ${ref} has numbers that are taken`);
    this.enter(objects, owner, copy, soft, false);
    due.push({ k: 'copy', ref });
  }

  // ---- Showing ---------------------------------------------------------------

  /** One step of `dt` ms, at this machine's time `now`: what the others told comes true as its time is reached. */
  step(dt: number, now: number): void {
    this.steps += 1;
    for (const o of this.origins.values()) {
      if (o.machine === this.machine) continue;
      const shown = o.playback.step(dt, now);
      if (shown === null) continue;
      let n = 0;
      while (n < o.moments.length && o.moments[n]!.stamp <= shown) {
        const m = o.moments[n]!;
        n += 1;
        for (const d of m.due) this.happen(d, o.machine, shown - m.stamp, m.stamp);
      }
      if (n > 0) o.moments.splice(0, n);
    }
  }

  private happen(d: Due, from: number, late: number, stamp: number): void {
    if (d.k === 'event') return this.world.happened(d.kind, d.value, from, late);
    if (d.k === 'shared') return this.world.shared[d.part]!.apply(d.value, late);
    if (d.k === 'entry') return this.world.maps[d.map]!.apply(d.key, d.value, late);
    const row = this.rows.get(d.ref);
    if (row === undefined) return;
    // One that is not networked is in the game as soon as the copy it is part of is.
    if (row.soft !== null && !row.present) (row as { present: boolean }).present = this.world.transform(row.id) !== undefined;
    if (d.k === 'copy') {
      if (!row.present) this.world.bring(row.copy!);
      // Refused (no room for it): it is not here, whatever is told of it.
      if (!row.present) this.forget(row);
      return;
    }
    if (d.k === 'gone') {
      if (row.present) this.world.take(row.id);
      if (this.rows.get(d.ref) === row) this.forget(row);
      return;
    }
    if (d.k === 'owner') return this.handOver(row, d.owner);
    // What this machine decides by now is no longer another's to change, but for what it was handed it with.
    if (row.soft === null && row.root.owner === this.machine && row.root.ownerStamp !== stamp) return;
    if (!row.present) {
      if (d.k === 'part') row.parts[d.part]!.held = d.value;
      else row.heldSize = d.size;
      return;
    }
    if (d.k === 'size') {
      const t = this.world.transform(row.id);
      if (t !== undefined) for (let i = 0; i < 3; i += 1) t.scale[i] = d.size[i]! / WIRE_STEPS_PER_METRE;
      return;
    }
    const s = row.parts[d.part];
    if (s === null || s === undefined) return;
    this.world.parts[d.part]!.apply(row.id, d.value, late + d.age);
    // Should this machine come to decide it, that was no change of its own.
    s.mark = this.world.parts[d.part]!.mark(row.id);
  }

  private forget(row: Row): void {
    this.remove([...row.copyRows].map((x) => x.id));
  }

  /** Put every object that is decided elsewhere where it is shown now. */
  pose(): void {
    for (const row of this.rows.values()) if (row.buffer !== null) this.poseRow(row);
  }

  /** The objects this step posed. */
  eachPosed(visit: (id: string) => void): void {
    for (const row of this.rows.values()) if (row.posed === this.steps) visit(row.id);
  }

  private poseRow(row: Row): void {
    if (row.posed === this.steps || row.buffer === null || !row.present || row.root.owner === this.machine) return;
    const t = this.world.transform(row.id);
    const shown = this.origins.get(row.root.owner)?.playback.now ?? null;
    if (t === undefined || !this.world.free(row.id)) return;
    row.posed = this.steps;
    row.buffer.pose(shown, MOTION, t, (on) => this.carrier(on, row));
  }

  /** What the place of `row` is told on, as that is now (placed first, when it is shown too). */
  private carrier(on: number, row: Row): CarrierFrame | null {
    const by = this.rows.get(Math.floor(on / 2) - 1);
    if (by === undefined) return null;
    this.poseRow(by);
    return this.frame(row, by, on % 2 === 1);
  }

  /**
   * The frame the place of `row` is told in on another object. Behind one it
   * pushes (`placeOnly`): the way from that one's middle, which may roll
   * meanwhile. On one that carries it: the frame of that one, for the place
   * its foot is at. It stands upright over it however the other rocks, and
   * goes along with its turns.
   */
  private frame(row: Row, by: Row, placeOnly: boolean): CarrierFrame | null {
    const at: [number, number, number] = [0, 0, 0];
    const turn: [number, number, number, number] = [0, 0, 0, 1];
    if (!this.world.worldPose(by.id, at, turn)) return null;
    if (placeOnly) return { position: at, rotation: UPRIGHT, turn: UPRIGHT };
    const foot = this.world.foot(row.id);
    const over = rotate3(turn, [0, foot, 0]);
    const l = Math.hypot(turn[1], turn[3]);
    return { position: [at[0] - over[0]!, at[1] + foot - over[1]!, at[2] - over[2]!], rotation: turn, turn: l > 1e-6 ? [0, turn[1] / l, 0, turn[3] / l] : UPRIGHT };
  }

  /** How far behind this machine's time another is shown (ms; null: nothing of it was heard). */
  delayOf(machine: number): number | null {
    const p = this.origins.get(machine)?.playback;
    return p === undefined || p.told === null ? null : p.delay;
  }

  /** Networked objects in the table. */
  get size(): number {
    return this.rows.size;
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) if (a[i] !== b[i]) return false;
  return true;
}
