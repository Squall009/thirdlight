/**
 * The voxel worlds of a game played together.
 *
 * A change a script makes is made on its own machine at once and asked of the
 * server, which makes it too and tells everybody, whoever asked as well: in
 * the end every machine has made the same changes in the same order. A hit
 * (`damage`) takes from what is there, so the server alone makes it, and
 * everybody writes the cells it left.
 *
 * - A machine has only what is near its own players of a world. A change to
 *   what is not loaded waits here until it is, and so does every later change
 *   that touches the same cells.
 * - A machine whose world comes in after somebody changed it (they joined
 *   later, or their level took longer to load) asks for its changes: they come
 *   whole, as the voxel save of the server's world. What is told while that is
 *   made and on its way is made again after it. Until it is in, nobody stands
 *   on the world here and no loading screen lifts.
 *
 * What a save leaves out (`savedFields`: the wetness, unless the world says
 * otherwise) is not among the changes that come whole.
 */
import { isPlainObject } from '@thirdlight/shared';

import { regionCells, type BehaviorVoxelWorld, type RegionCells, type VoxelRegion } from '../voxel-api';
import { heardCells, type ToldHit } from '../voxel-damage';
import type { WorldEdits } from '../voxel-world-edits';
import type { RuntimeVoxels } from '../voxel-worlds';
import { EVENT } from './game';
import { SERVER, type Replica } from './replica';

/** A change on its way: the world and the cells it is about, and its call in this machine's game. */
export interface WorldEdit {
  readonly world: string;
  readonly region: VoxelRegion;
  readonly make: () => unknown;
}

export interface WorldsHost {
  /** The table of the game played together (null: this machine plays alone). */
  table(): Replica | null;
  voxels(): RuntimeVoxels;
  /** The machines somebody plays at (a server). */
  machines(): ReadonlySet<number>;
  /** Whether a machine's line takes more now (undefined: it is not in the game any more). */
  room(machine: number): boolean | undefined;
}

/** Characters of a world's changes told in a step: a megabyte a second, beside everything else a line carries. */
const PIECE_CHARS = 8 * 1024;
/** Changes that wait for their place to be loaded, at most: past it a player's machine asks for all of them anew. */
const WAITING_MAX = 4096;
/** How many of them are looked at in a step. */
const LOOKED_AT = 32;
/** How long nobody stands on a world whose changes do not come (seconds of game time). */
const AWAIT_S = 10;

/** A world as a player's machine follows it. */
interface Followed {
  readonly world: BehaviorVoxelWorld;
  /** Its changes as far as they came, whether that is all of them, and what was told since the server began to gather them (null: none are on their way). */
  text: string;
  whole: boolean;
  since: WorldEdit[] | null;
  /** The step from which it is stood on without them (null: they are in). */
  until: number | null;
}

interface Waiting {
  readonly edit: WorldEdit;
  readonly cells: RegionCells;
  readonly made: ((answer: unknown) => void) | undefined;
}

const touch = (a: RegionCells, b: RegionCells): boolean => a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY && a.minZ <= b.maxZ && b.minZ <= a.maxZ;

export class OnlineWorlds {
  /** Changes whose place is not loaded here, in the order they came, and the one looked at next. */
  private waiting: Waiting[] = [];
  private next = 0;
  /** A player's machine: the worlds it is in. */
  private readonly followed = new Map<string, Followed>();
  /** The server: who asked for a world's changes, the saves being made of them, and what is on its way. */
  private readonly wanted = new Map<string, Set<number>>();
  private readonly saving = new Map<string, { readonly save: number; readonly world: BehaviorVoxelWorld; readonly machines: ReadonlySet<number> }>();
  private sending: { readonly to: number; readonly world: string; readonly text: string; at: number }[] = [];
  private steps = 0;

  constructor(private readonly host: WorldsHost, private readonly hz: number) {}

  /** A run begins with every world as authored. */
  newRun(): void {
    for (const name of this.followed.keys()) this.host.voxels().awaitChanges(name, false);
    this.waiting = [];
    this.followed.clear();
    this.wanted.clear();
    this.saving.clear();
    this.sending = [];
  }

  /** A change another machine told or asked for is made: now, or once its cells are loaded (`made`: what it answered then). */
  edit(edit: WorldEdit, made?: (answer: unknown) => void): void {
    this.followed.get(edit.world)?.since?.push(edit);
    this.put(edit, made);
  }

  /** What a hit made here left, by the answer that names it (a server). */
  hit(world: string, edit: number): readonly ToldHit[] {
    return this.edits(world)?.toldHit(edit) ?? [];
  }

  /** The cells a hit left at the server are written here (false: that is not what they are, or no such world is loaded). */
  write(world: string, told: unknown): boolean {
    const cells = heardCells(told);
    return cells !== null && this.edits(world)?.write(cells).ok === true;
  }

  private edits(world: string): WorldEdits | undefined {
    return this.host.voxels().hosts().find((h) => h.name === world)?.edits;
  }

  private put(edit: WorldEdit, made?: (answer: unknown) => void): void {
    const world = this.host.voxels().api.world(edit.world);
    const cells = regionCells(edit.region);
    // A world that is not in yet gets all its changes when it is.
    if (world === null || cells === null) return;
    if (world.isResident(edit.region) && !this.waiting.some((w) => w.edit.world === edit.world && touch(w.cells, cells))) {
      const answer = edit.make();
      made?.(answer);
      return;
    }
    if (this.waiting.length < WAITING_MAX) return void this.waiting.push({ edit, cells, made });
    if (!this.followed.has(edit.world)) return;
    this.forget(edit.world);
    this.ask(edit.world, world, false);
  }

  /** The game's script put other changes in place of a world's (a server): everybody gets them whole. */
  anew(name: string): void {
    for (const machine of this.host.machines()) this.want(name, machine);
  }

  /** What a machine says of a world: a player's machine asks for its changes; the server begins to gather them, and sends them. */
  heard(value: unknown, from: number): void {
    if (!isPlainObject(value) || typeof value['w'] !== 'string') return;
    const { w: name, s: text, e: end } = value;
    if (this.host.table()?.machine === SERVER) return this.want(name as string, from);
    const f = this.followed.get(name as string);
    if (f === undefined) return;
    if (typeof text !== 'string') Object.assign(f, { text: '', whole: false, since: [] });
    else if (f.since !== null) {
      f.text += text;
      f.whole = end === 1;
    }
  }

  /** A step ended. */
  stepped(): void {
    const table = this.host.table();
    if (table === null) return;
    this.steps += 1;
    if (table.machine === SERVER) this.serve(table);
    else this.follow(table);
    this.look();
  }

  // ---- A player's machine --------------------------------------------------------

  /** The changes of a world are asked for; `isNew`: it just came in, and nobody stands on it without them. */
  private ask(name: string, world: BehaviorVoxelWorld, isNew: boolean): void {
    this.followed.set(name, { world, text: '', whole: false, since: null, until: isNew ? this.steps + AWAIT_S * this.hz : null });
    if (isNew) this.host.voxels().awaitChanges(name, true);
    this.host.table()!.tell(EVENT.world, { w: name }, SERVER);
  }

  private follow(table: Replica): void {
    const voxels = this.host.voxels();
    const names = voxels.api.worlds();
    for (const name of names) {
      const world = voxels.api.world(name)!;
      if (this.followed.get(name)?.world !== world) this.ask(name, world, true);
    }
    if (this.followed.size > names.length) for (const name of this.followed.keys()) if (!names.includes(name)) this.followed.delete(name);
    for (const [name, f] of this.followed) {
      if (f.whole && this.become(name, f)) voxels.awaitChanges(name, false);
      else if (f.until !== null && this.steps > f.until) {
        f.until = null;
        voxels.awaitChanges(name, false);
      }
    }
  }

  /** The world gets the server's changes in place of its own, and then what was told since. False: its files are still being opened. */
  private become(name: string, f: Followed): boolean {
    const got = f.world.restore(f.text, 'save');
    if (!got.ok && got.reason === 'not_resident') return false;
    const since = f.since ?? [];
    Object.assign(f, { text: '', whole: false, since: null, until: null });
    this.forget(name);
    for (const edit of since) this.put(edit);
    return true;
  }

  // ---- The server ------------------------------------------------------------------

  private want(name: string, machine: number): void {
    // What is on its way there is old.
    this.sending = this.sending.filter((s) => s.to !== machine || s.world !== name);
    const machines = this.wanted.get(name);
    if (machines === undefined) this.wanted.set(name, new Set([machine]));
    else machines.add(machine);
  }

  private serve(table: Replica): void {
    const { api } = this.host.voxels();
    if (this.saving.size > 0) {
      for (const a of api.saves) {
        const s = this.saving.get(a.world);
        if (s?.save !== a.save) continue;
        this.saving.delete(a.world);
        for (const to of s.machines) {
          // Asked again since: that one is newer.
          if (this.wanted.get(a.world)?.has(to) === true) continue;
          // The world's files are still being opened: once more.
          if (a.text === null) this.want(a.world, to);
          else this.sending.push({ to, world: a.world, text: a.text, at: 0 });
        }
      }
      for (const [name, s] of this.saving) if (api.world(name) !== s.world) this.saving.delete(name);
    }
    for (const [name, machines] of this.wanted) {
      if (this.saving.has(name)) continue;
      this.wanted.delete(name);
      const world = api.world(name);
      if (world === null) continue;
      this.saving.set(name, { save: world.save(), world, machines });
      for (const to of machines) table.tell(EVENT.world, { w: name }, to);
    }
    if (this.sending.length > 0) this.send(table);
  }

  /** A piece of a world's changes for every machine whose line has room. */
  private send(table: Replica): void {
    const served = new Set<number>();
    this.sending = this.sending.filter((s) => {
      if (served.has(s.to)) return true;
      served.add(s.to);
      const room = this.host.room(s.to);
      if (room !== true) return room === false;
      const piece = s.text.slice(s.at, (s.at += PIECE_CHARS));
      const last = s.at >= s.text.length;
      table.tell(EVENT.world, { w: s.world, s: piece, ...(last ? { e: 1 } : {}) }, s.to);
      return !last;
    });
  }

  // ---- What waits ------------------------------------------------------------------

  /** Nothing waits any more for a world. */
  private forget(name: string): void {
    this.waiting = this.waiting.filter((w) => w.edit.world !== name);
  }

  /** The changes whose cells are loaded by now are made, each after those before it that touch the same. */
  private look(): void {
    const { api } = this.host.voxels();
    for (let n = Math.min(LOOKED_AT, this.waiting.length); n > 0; n -= 1) {
      if (this.next >= this.waiting.length) this.next = 0;
      const w = this.waiting[this.next]!;
      const world = api.world(w.edit.world);
      const waits = world !== null && (!world.isResident(w.edit.region) || this.waiting.some((o, i) => i < this.next && o.edit.world === w.edit.world && touch(o.cells, w.cells)));
      if (waits) {
        this.next += 1;
        continue;
      }
      this.waiting.splice(this.next, 1);
      if (world === null) continue;
      const answer = w.edit.make();
      w.made?.(answer);
    }
  }
}
