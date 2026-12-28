/**
 * The page's share of a program built ahead, and of a model that arrives, fitted into what frames leave.
 *
 * Three builds a program ahead in steps, giving the page back after 8 ms of them: more than a frame at 60 Hz has left
 * once its own work is done, so a build "in the background" still cost frames. Here a build's steps run after a drawn
 * frame, while the next one's time is not touched; what does not fit waits for the frame after. While no frame is
 * drawn (the start, a held present, a hidden page) nothing is waited for: the build has the page. What is built in one
 * piece gives it back even then, after a few ms of such pieces (`unseen`): a start asks for hundreds of them in one
 * frame, and the page has its menu to show and its files to take in.
 *
 * Some builds cannot wait for room: a page that cannot keep its rate has none, and what is missing from the picture for
 * want of a program is missed (`hurry`). There a frame gives builds a time of their own, and they go on until it is
 * over, however long their steps are.
 *
 * A model that arrives (its file put together, its instances and a character's parts attached) is the same: steps of
 * a few ms each, which a burst of them would otherwise do in one task (`arrivals`). Each kind of work has a step
 * cost of its own, and a line of its own: a game that begins has dozens of models arrive at once, a mesh and a material
 * at a time, and the one program its picture lacks stood behind all of them. The two take turns, and while a program is
 * missed the builds go first.
 */

/** Kept free before the next frame is due (ms). */
const RESERVE_MS = 1.5;
/** A step's cost while none was measured (ms). */
const FIRST_STEP_MS = 3;
/** Frames a build waits for room before it is given time all the same (a page with no room at all still builds). */
const MOST_FRAMES_WAITED = 6;
/** What builds take at least after a frame whose time is given to them (ms), as three's own pauses give it. */
const GIVEN_MS = 8;
/**
 * And the share of a frame they take where that is more: a machine that needs long for a frame needs long for a
 * program too, which would otherwise be missing for as many frames more.
 */
const GIVEN_SHARE = 0.25;
/** But never more than this (ms): one long frame says little about the next. */
const MOST_GIVEN_MS = 40;
/**
 * Tasks asked for at the end of such a frame, a turn in each: the page's next frame is due by then, and would come
 * before any asked for later. A turn may be short (a material of a file), and the time was given to be used.
 */
const GIVEN_TURNS = 8;
/** How long (ms) something may be missing from the picture before the program it waits for is hurried ({@link BuildPacer.hurry}). */
export const MISSED_MS = 250;
/**
 * Frames in a row that were late by themselves before builds stop waiting for room: a page that cannot keep its rate
 * (a world filling in under a loading screen) has no smooth picture to protect, and the builds are what it waits for.
 */
const CROWDED_FRAMES = 6;
/** What pieces built while no frame is drawn take of one task (ms). */
const UNSEEN_MS = 8;
/** Frames of such a page that are given to builds before it is judged anew. */
const CROWDED_GRANTS = 30;
/** A frame begun this many intervals after the one before is late. */
const LATE_SHARE = 1.3;
/** Without a frame for this long (ms) none is being drawn. */
const QUIET_MS = 100;

/** What is fitted between frames: programs built ahead, models that arrive. */
export type PacedWork = 'build' | 'arrival';

const BUILDS_FIRST: readonly PacedWork[] = Object.freeze(['build', 'arrival']);
const ARRIVALS_FIRST: readonly PacedWork[] = Object.freeze(['arrival', 'build']);

export class BuildPacer {
  /** What waits for a turn, each kind of work in the order it asked. */
  private readonly lines: Record<PacedWork, (() => void)[]> = { build: [], arrival: [] };
  /** Frames each kind has waited since it had a turn. */
  private readonly waited: Record<PacedWork, number> = { build: 0, arrival: 0 };
  /** The kind that had the last turn. */
  private last: PacedWork = 'arrival';
  /** When the time after the last frame ends (0: no frames are drawn). */
  private until = 0;
  /** That time is given to builds, whether the frame left it or not. */
  private given = false;
  /** How much of it (ms), as the frames go now. */
  private givenMs = GIVEN_MS;
  /** It is given for something that is missed ({@link hurry}). */
  private missed = false;
  private lastFrame = Number.NEGATIVE_INFINITY;
  private stepFrom = 0;
  private readonly stepMs: Record<PacedWork, number> = { build: FIRST_STEP_MS, arrival: FIRST_STEP_MS };
  /** Frames in a row that left nothing. */
  private crowded = 0;
  /** Frames after which such a page's builds were given their time, since it was last looked at. */
  private granted = 0;
  private lastStart = 0;
  /** A build did a step since the last frame. */
  private stepped = false;
  /** The frame being drawn is to give builds their time ({@link hurry}). */
  private hurried = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Pieces to do while no frame is drawn, in the order asked; a task is under way while there are any. */
  private readonly pieces: (() => void)[] = [];

  constructor(
    private readonly now: () => number = () => performance.now(),
    /** Run `fn` in a task of its own, after the frame's. */
    private readonly later: (fn: () => void) => void = (fn) => void setTimeout(fn, 0),
  ) {}

  /** Whether frames are being drawn, so that builds wait their turn. */
  get live(): boolean {
    return this.until > 0 && this.now() - this.lastFrame < QUIET_MS;
  }

  /** A frame was drawn, begun at `start`, the next one due `intervalMs` after it. */
  frameDrawn(start: number, intervalMs: number): void {
    const took = start - this.lastStart;
    const late = took > intervalMs * LATE_SHARE;
    this.givenMs = Math.min(Math.max(took * GIVEN_SHARE, GIVEN_MS), MOST_GIVEN_MS);
    this.lastStart = start;
    this.lastFrame = this.now();
    this.until = start + intervalMs - RESERVE_MS;
    // Late by what the page did itself. One late after a build's step says nothing of the page: the count stands.
    if (this.lastFrame > this.until || (late && !this.stepped)) this.crowded += 1;
    else if (!late) this.crowded = 0;
    this.stepped = false;
    const crowded = this.crowded >= CROWDED_FRAMES;
    this.granted = crowded ? this.granted + 1 : 0;
    // The steps themselves make frames late from here on: look again now and then.
    if (this.granted >= CROWDED_GRANTS) this.crowded = this.granted = 0;
    this.missed = this.hurried;
    this.given = crowded || this.missed;
    this.hurried = false;
    if (!this.waits()) return;
    this.later(() => this.wake());
    if (this.given) for (let i = 1; i < GIVEN_TURNS; i += 1) this.later(() => this.goOn());
  }

  /** Something is missed in the frame being drawn: builds are given time after it, with room or without. Asked again each frame for as long as it is. */
  hurry(): void {
    this.hurried = true;
  }

  /** No frame is drawn now (the present is held for a build): what waits goes on. */
  quiet(): void {
    this.until = 0;
    this.wake();
  }

  /** Whether a build that did a step has to wait now ({@link turn}). */
  stepDone(kind: PacedWork = 'build'): boolean {
    if (!this.live) return false;
    const now = this.now();
    // Slow to forget a long step, quick to learn one: a step that does not fit costs a frame, one held back nothing.
    const ms = now - this.stepFrom;
    this.stepMs[kind] = Math.max(ms, this.stepMs[kind] * 0.8 + ms * 0.2);
    this.stepFrom = now;
    return !this.fits(kind, now);
  }

  /** Whether a step begun `now` belongs to this frame's time: it fits what is left, or that was given. */
  private fits(kind: PacedWork, now: number): boolean {
    return now + (this.given ? 0 : this.stepMs[kind]) <= this.until;
  }

  /** The work's next turn: at once while no frames are drawn, else after a drawn frame that left room. */
  turn(kind: PacedWork = 'build'): Promise<void> {
    return new Promise((resolve) => {
      if (!this.live) {
        this.stepFrom = this.now();
        resolve();
        return;
      }
      const line = this.lines[kind];
      if (line.length === 0) this.waited[kind] = 0;
      line.push(resolve);
      this.watch();
    });
  }

  /** `run` in its turn, as one step; false when no frames are drawn: the caller does it now. */
  between(run: () => void): boolean {
    if (!this.live) return false;
    void this.turn('arrival').then(() => {
      try {
        run();
      } finally {
        this.stepDone('arrival');
      }
    });
    return true;
  }

  /** `run` as one piece of what is built while no frame is drawn, in the order asked; settled once it is done. */
  unseen(run: () => void): Promise<void> {
    return new Promise((resolve, reject) => {
      this.pieces.push(() => {
        try {
          resolve(run());
        } catch (e) {
          reject(e as Error);
        }
      });
      if (this.pieces.length === 1) this.later(() => this.takePieces());
    });
  }

  private takePieces(): void {
    const from = this.now();
    // The one being done stays in the list: what it asks for itself waits its turn like any other.
    do {
      this.pieces[0]!();
      this.pieces.shift();
    } while (this.pieces.length > 0 && this.now() - from < UNSEEN_MS);
    if (this.pieces.length > 0) this.later(() => this.takePieces());
  }

  private waits(): boolean {
    return this.lines.build.length > 0 || this.lines.arrival.length > 0;
  }

  /** The kinds of work in the order they are asked now: in turn, builds first while one is missed (but for arrivals that waited long). */
  private order(): readonly PacedWork[] {
    const arrivals = this.missed ? this.waited.arrival >= MOST_FRAMES_WAITED : this.last === 'build';
    return arrivals ? ARRIVALS_FIRST : BUILDS_FIRST;
  }

  private wake(): void {
    if (!this.live) {
      const all = BUILDS_FIRST.flatMap((kind) => this.lines[kind].splice(0));
      this.stepFrom = this.now();
      for (const go of all) go();
      return;
    }
    if (!this.waits()) return;
    for (const kind of BUILDS_FIRST) if (this.lines[kind].length > 0) this.waited[kind] += 1;
    if (!this.given) {
      if (this.next()) return;
      const long = this.order().find((kind) => this.lines[kind].length > 0 && this.waited[kind] >= MOST_FRAMES_WAITED);
      if (long === undefined) return;
      // No room as steps go: a dearer one was measured than most are.
      this.stepMs[long] = Math.max(FIRST_STEP_MS, this.stepMs[long] * 0.5);
      this.given = true;
    }
    // (Counted from here: other tasks may have run since the frame.)
    this.until = Math.max(this.until, this.now() + this.givenMs);
    this.next();
  }

  /** The next that waits and fits what is left of this frame gets its turn. */
  private next(): boolean {
    const now = this.now();
    const kind = this.order().find((k) => this.lines[k].length > 0 && this.fits(k, now));
    if (kind === undefined) return false;
    this.waited[kind] = 0;
    this.last = kind;
    this.stepFrom = now;
    this.stepped = true;
    this.lines[kind].shift()!();
    // What the step leaves goes to the next that waits, in a task of its own: input and the frame come first.
    if (this.waits()) this.later(() => this.goOn());
    return true;
  }

  private goOn(): void {
    if (this.live) this.next();
  }

  /** Frames stopped while something waits for one: it goes on. */
  private watch(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.live) this.wake();
      if (this.waits()) this.watch();
    }, QUIET_MS);
  }
}

const byRenderer = new WeakMap<object, BuildPacer>();

/** The pacer of the programs `renderer` builds ahead. */
export function buildPacerOf(renderer: object): BuildPacer {
  let p = byRenderer.get(renderer);
  if (p === undefined) byRenderer.set(renderer, (p = new BuildPacer()));
  return p;
}
