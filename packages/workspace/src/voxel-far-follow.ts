/**
 * A world's far cache follows its edits and structure commands after they
 * are answered: the world chunks a command changed (an edit's, or those a
 * structure left and entered) are gathered here and built again in one
 * rebuild once no more came for {@link FAR_FOLLOW_SETTLE_MS}, so a command
 * answers when its voxels and scene are written, and a drag of moves is
 * one rebuild of where it ends.
 *
 * The rebuild reads the world's files as they stood when it began (linked in
 * the world's queue) and runs outside the queue, so commands and compile
 * batches never wait for it. Whatever asks for the far cache (its route, an
 * export) runs what is gathered first ({@link FarFollow.settle}), so nothing
 * reads a cache a command has made stale. A change made while a rebuild is
 * under way is not in it, and that rebuild writes the revision it read: it is
 * gathered for a rebuild that runs once the first lands, on the revision it
 * wrote. The far cache never names a revision with a change it does not hold
 * ({@link FarRun.behind}): an edit gathered here and lost with the process (a
 * restart before the rebuild) leaves the cache at an older revision than the
 * world's, and the next read builds it again, taking every region column
 * whose content key still matches (voxel-far-build.ts): only the changed
 * columns are built and only the bricks they reach baked. A structure moved, made or deleted changes no
 * revision, so a rebuild lost with the process leaves its old place in the
 * far field until the cache is next built (its columns' keys name the
 * structures over them).
 *
 * A layer compile's batches are gathered by another rule ({@link FarFollow.addBatch}): a rebuild costs seconds
 * whatever it holds, so they wait until enough chunk columns are gathered, or long enough, or the compile settled
 * ({@link FarFollow.flush}). The batches come nearest the camera first, so the far batches do too: a world-wide
 * change reaches the far field round the camera before the horizon, a few rebuilds in all.
 *
 * A world the editor has an edit mode open on is held ({@link FarFollow.hold}): every stroke is gathered and none
 * built, and leaving the mode ({@link FarFollow.release}) builds them in one rebuild. A reader that must have the
 * cache as the world is now (a game starting, an export) still gets it: {@link FarFollow.settle} builds a held
 * world's changes too, and the mode goes on gathering.
 */
import { FAR_FOLLOW_BATCH_COLUMNS, FAR_FOLLOW_BATCH_MS, FAR_FOLLOW_HELD_COLUMNS, FAR_FOLLOW_SETTLE_MS, type ChunkCoord } from '@thirdlight/voxel';
import { farBuildStop, stopFarBuild } from './voxel-far-stop';

/** When a layer compile's gathered far changes are built: at `columns` chunk columns gathered, or `ms` after the first. */
export interface FarFollowBatch {
  readonly columns: number;
  readonly ms: number;
}

/** What a rebuild of gathered chunks answered (the far answer of an applied command, or null: no far cache). */
export type FarFollowResult<R> = R | null;

/** A rebuild under way, as the work that runs it sees it. */
export interface FarRun {
  /** Set to end it at its next node (voxel-far-stop.ts). */
  readonly stop: Int32Array;
  /**
   * The world's revision before the first change gathered since this rebuild took its own (undefined: none was). The
   * files it reads may hold that change; its chunks are the next rebuild's, so the cache this one writes is of the
   * revision before it.
   */
  behind(): number | undefined;
}

/** A rebuild landed: its answer, and the world revision it wrote the far cache at (null: it wrote none). */
export interface FarFollowLanded<R> {
  readonly result: FarFollowResult<R>;
  readonly revision: number | null;
}

interface Gathered<R> {
  /**
   * The world revision the far cache had when the first change was gathered; for changes gathered while a rebuild
   * was under way, the revision that rebuild wrote once it lands (until then the one it started from).
   */
  before: number;
  /** The world's revision before the first change gathered. */
  readonly since: number;
  readonly chunks: Map<string, ChunkCoord>;
  /** Chunks whose every gathered change only moved liquid or gas (none of {@link chunks}): only their liquid channel is built. */
  readonly liquid: Map<string, ChunkCoord>;
  /**
   * Chunks whose gas channel is built: every chunk a gathered change moved gas in, of {@link chunks} or not (the gas
   * channel reads only gas cells, so a change with no gas on either side leaves it as it is).
   */
  readonly gas: Map<string, ChunkCoord>;
  /** Commands gathered into it. */
  commands: number;
  /** The chunk columns gathered (what a compile's batches are counted in). */
  readonly columns: Set<string>;
  timer: ReturnType<typeof setTimeout> | null;
  /**
   * The rebuild under way when the first change was gathered: this one runs after it lands. A change made while a
   * rebuild runs is not in it, though the files it read may hold it, so its chunks must be built on what it wrote.
   */
  readonly after: Running<R> | null;
  readonly done: Promise<FarFollowResult<R>>;
  resolve(r: FarFollowResult<R>): void;
}

interface Running<R> {
  readonly g: Gathered<R>;
  readonly landed: Promise<FarFollowLanded<R>>;
  readonly stop: Int32Array;
}

/** Which far side channels alone a change moved (null where it moved more: its nodes and bricks are built too). */
export interface FarChannelsOnly {
  readonly liquid: boolean;
  readonly gas: boolean;
}

/** The chunks a rebuild builds the side channels over: `liquid` beside the rebuild's own chunks (whose liquid is built anyway), `gas` every chunk whose gas moved. */
export interface FarChannelChunks {
  readonly liquid: ChunkCoord[];
  readonly gas: ChunkCoord[];
}

/** A turn at writing a world's far cache ({@link FarFollow.turn}): `ready` once the turns before it ended; `end` lets the next go. */
export interface FarTurn {
  readonly ready: Promise<void>;
  end(): void;
}

/** The chunks a gathering names, each once. */
function waiting<R>(g: Gathered<R>): number {
  return new Set([...g.chunks.keys(), ...g.liquid.keys(), ...g.gas.keys()]).size;
}

export class FarFollow<R> {
  private readonly gathered = new Map<string, Gathered<R>>();
  /** Rebuilds under way, by world. */
  private readonly running = new Map<string, Running<R>>();
  /** By world, the last turn taken at writing its far cache. */
  private readonly turns = new Map<string, Promise<void>>();
  /** The worlds held: what they gather waits for {@link release}. */
  private readonly held = new Set<string>();
  /** The last rebuild's answer and how many commands it held, by world (diagnostics, the far route). */
  readonly last = new Map<string, { readonly result: FarFollowResult<R>; readonly commands: number; readonly chunks: number; readonly at: number }>();

  constructor(
    /** Runs a rebuild of `chunks` (and of the liquid and gas channels alone over `channels`) for world `key` whose far cache had revision `before` when they were gathered. */
    private readonly rebuild: (key: string, before: number, chunks: ChunkCoord[], channels: FarChannelChunks, run: FarRun) => Promise<FarFollowLanded<R>>,
    private readonly settleMs = FAR_FOLLOW_SETTLE_MS,
    private readonly batch: FarFollowBatch = { columns: FAR_FOLLOW_BATCH_COLUMNS, ms: FAR_FOLLOW_BATCH_MS },
    /** Chunk columns a held world gathers at most. */
    private readonly heldColumns = FAR_FOLLOW_HELD_COLUMNS,
  ) {}

  /** The revision the far cache had when the world's gathered (or building) changes began (undefined: none). */
  before(key: string): number | undefined {
    return this.gathered.get(key)?.before ?? this.running.get(key)?.g.before;
  }

  /** Whether a rebuild of the world's gathered changes is under way (changes gathered now are built after it). */
  building(key: string): boolean {
    return this.running.has(key);
  }

  /**
   * Holds a world's rebuilds: what it gathered and what its changes add waits until it is let go of, a reader asks for
   * the cache as it must be now ({@link settle}), or it is more than a session of strokes gathers
   * (`FAR_FOLLOW_HELD_COLUMNS`). A rebuild under way goes on.
   */
  hold(key: string): void {
    this.held.add(key);
    const g = this.gathered.get(key);
    if (g === undefined || g.timer === null) return;
    clearTimeout(g.timer);
    g.timer = null;
  }

  /** Lets go of a held world: what it gathered is built now, in one rebuild. */
  release(key: string): void {
    if (this.held.delete(key)) this.flush(key);
  }

  /** Whether changes of a held world wait for it to be let go of. */
  waits(key: string): boolean {
    return this.held.has(key) && this.gathered.has(key);
  }

  /**
   * Gathers a command's chunks (`before`: the world's revision before it, the far cache's if none are gathered or being built yet; `only`: the side channels
   * the command alone moved there, null: more; `gasMoved`, for a change that moved more: whether it moved gas too);
   * answers how many wait.
   */
  add(key: string, before: number, chunks: Iterable<ChunkCoord>, only: FarChannelsOnly | null = null, gasMoved = true): number {
    const g = this.gather(key, before, chunks, only, gasMoved);
    if (this.held.has(key)) return this.keep(key, g);
    if (g.timer !== null) clearTimeout(g.timer);
    g.timer = setTimeout(() => void this.start(key, g), this.settleMs);
    return waiting(g);
  }

  /**
   * Gathers a layer compile batch's chunks: built once the gathered chunk columns reach the batch's count (at once),
   * or its time after the first was gathered, or at {@link flush}; a command's settle gathered with them stands.
   * Answers how many wait.
   */
  addBatch(key: string, before: number, chunks: Iterable<ChunkCoord>): number {
    const g = this.gather(key, before, chunks, null, true);
    if (this.held.has(key)) return this.keep(key, g);
    if (g.columns.size >= this.batch.columns) void this.start(key, g);
    // A command's settle under way stands (it is sooner); else the batch's time from the first gathered.
    else if (g.timer === null) g.timer = setTimeout(() => void this.start(key, g), this.batch.ms);
    return waiting(g);
  }

  /** What a held world gathers waits, up to the most it may gather. */
  private keep(key: string, g: Gathered<R>): number {
    const n = waiting(g);
    if (g.columns.size >= this.heldColumns) void this.start(key, g);
    return n;
  }

  /** Builds what the world has gathered now, without waiting for it (a compile settled: nothing more joins its last batch); a held world's waits on. */
  flush(key: string): void {
    const g = this.gathered.get(key);
    if (g !== undefined && !this.held.has(key)) void this.start(key, g);
  }

  private gather(key: string, before: number, chunks: Iterable<ChunkCoord>, only: FarChannelsOnly | null, gasMoved: boolean): Gathered<R> {
    let g = this.gathered.get(key);
    if (g === undefined) {
      let resolve!: (r: FarFollowResult<R>) => void;
      const done = new Promise<FarFollowResult<R>>((ok) => (resolve = ok));
      this.gathered.set(key, (g = { before: this.before(key) ?? before, since: before, chunks: new Map(), liquid: new Map(), gas: new Map(), commands: 0, columns: new Set(), timer: null, after: this.running.get(key) ?? null, done, resolve }));
    }
    for (const c of chunks) {
      g.columns.add(`${c.cx},${c.cz}`);
      const k = `${c.cx},${c.cy},${c.cz}`;
      if (only === null) {
        g.chunks.set(k, c);
        g.liquid.delete(k);
        if (gasMoved) g.gas.set(k, c);
      } else {
        if (only.liquid && !g.chunks.has(k)) g.liquid.set(k, c);
        if (only.gas) g.gas.set(k, c);
      }
    }
    g.commands++;
    return g;
  }

  /** Builds what the world has gathered now and resolves once it and any rebuild under way landed (null: nothing waited). */
  async settle(key: string): Promise<FarFollowResult<R>> {
    const g = this.gathered.get(key);
    if (g !== undefined) return this.start(key, g);
    const run = this.running.get(key);
    return run === undefined ? null : (await run.landed).result;
  }

  /**
   * A turn at writing the world's far cache, taken now; `ready` once the turns taken before it ended. A rebuild that
   * follows commands writes outside the world's queue, so whatever else writes the cache (a whole build landing, a
   * fine bake's column, a sea change) takes a turn in the queue and waits for it; turns are taken in the queue, so
   * they go in its order.
   */
  turn(key: string): FarTurn {
    const ready = this.turns.get(key) ?? Promise.resolve();
    let end!: () => void;
    const mine = new Promise<void>((ok) => (end = ok));
    const tail = ready.then(() => mine);
    this.turns.set(key, tail);
    void tail.then(() => {
      if (this.turns.get(key) === tail) this.turns.delete(key);
    });
    return { ready, end };
  }

  /** Runs `fn` in a turn at the world's far cache (called in the world's queue: it waits for a rebuild under way). */
  async write<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
    const turn = this.turn(key);
    try {
      await turn.ready;
      return await fn();
    } finally {
      turn.end();
    }
  }

  /** Whether changes of the world are gathered or being built. */
  pending(key: string): boolean {
    return this.gathered.has(key) || this.running.has(key);
  }

  /** The world closed or was read again: what it gathered is dropped (its far cache is checked against its revision when next read). */
  drop(key: string): void {
    const g = this.gathered.get(key);
    if (g === undefined) return;
    if (g.timer !== null) clearTimeout(g.timer);
    this.gathered.delete(key);
    g.resolve(null);
  }

  /**
   * The world is let go of (its files are written over, or its folder goes): what it gathered is dropped, and what is
   * being built ends. A rebuild of fewer chunk columns than a compile's batch is let finish: it takes a second or so,
   * and the cache stays current for a world that is only renamed. A larger one, up to minutes of a world-wide change,
   * is stopped. Resolves once no rebuild of the world runs.
   */
  async end(key: string): Promise<void> {
    this.drop(key);
    const last = this.running.get(key);
    this.stop(last, this.batch.columns);
    await last?.landed;
  }

  /** The process ends, and the threads with it: nothing gathered starts any more, and a rebuild whose thread goes is one stopped, not one that failed. */
  close(): void {
    for (const key of [...this.gathered.keys()]) this.drop(key);
    for (const run of this.running.values()) this.stop(run, 0);
  }

  /** Stops a rebuild under way and those before it that still run, each of at least `columns` chunk columns. */
  private stop(last: Running<R> | undefined, columns: number): void {
    for (let run = last ?? null; run !== null; run = run.g.after) if (run.g.columns.size >= columns) stopFarBuild(run.stop);
  }

  private start(key: string, g: Gathered<R>): Promise<FarFollowResult<R>> {
    if (this.gathered.get(key) !== g) return g.done;
    if (g.timer !== null) clearTimeout(g.timer);
    g.timer = null;
    this.gathered.delete(key);
    const prev = g.after;
    const stop = farBuildStop();
    const behind = (): number | undefined => {
      // The changes gathered last, then back to those that wait for this rebuild itself.
      let next = this.gathered.get(key) ?? this.running.get(key)?.g;
      while (next !== undefined && next !== g && next.after !== run) next = next.after?.g;
      return next === g ? undefined : next?.since;
    };
    const ready =
      prev === null
        ? Promise.resolve()
        : prev.landed.then((l) => {
            if (l.revision !== null) g.before = l.revision;
          });
    const landed = ready
      .then(() => this.rebuild(key, g.before, [...g.chunks.values()], { liquid: [...g.liquid.values()], gas: [...g.gas.values()] }, { stop, behind }))
      .then(
        (l) => {
          this.last.set(key, { result: l.result, commands: g.commands, chunks: waiting(g), at: Date.now() });
          return l;
        },
        (): FarFollowLanded<R> => ({ result: null, revision: null }),
      );
    const run: Running<R> = { g, landed, stop };
    this.running.set(key, run);
    void landed.then((l) => {
      if (this.running.get(key) === run) this.running.delete(key);
      // Changes gathered meanwhile and not started yet are checked from now on against what this one wrote.
      const next = this.gathered.get(key);
      if (next?.after === run && l.revision !== null) next.before = l.revision;
      g.resolve(l.result);
    });
    return g.done;
  }
}
