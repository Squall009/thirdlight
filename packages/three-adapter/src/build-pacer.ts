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
 * A model that arrives (its file put together, its instances and a character's parts attached) is the same: steps of
 * a few ms each, which a burst of them would otherwise do in one task (`arrivals`). Each kind of work has a step
 * cost of its own.
 */

/** Kept free before the next frame is due (ms). */
const RESERVE_MS = 1.5;
/** A step's cost while none was measured (ms). */
const FIRST_STEP_MS = 3;
/** Frames a build waits for room before it takes a step all the same (a page with no room at all still builds). */
const MOST_FRAMES_WAITED = 6;
/** How long (ms) builds are hurried once asked to be: asked again each frame for as long as they are. */
const HURRY_MS = 100;
/**
 * Frames in a row that were late by themselves before builds stop waiting for room: a page that cannot keep its rate
 * (a world filling in under a loading screen) has no smooth picture to protect, and the builds are what it waits for.
 */
const CROWDED_FRAMES = 6;
/** What a build takes after each frame of such a page (ms), as three's own pauses give it. */
const CROWDED_MS = 8;
/** What pieces built while no frame is drawn take of one task (ms). */
const UNSEEN_MS = 8;
/** Frames builds are given that time before the page is judged anew. */
const CROWDED_GRANTS = 30;
/** A frame begun this many intervals after the one before is late. */
const LATE_SHARE = 1.3;
/** Without a frame for this long (ms) none is being drawn. */
const QUIET_MS = 100;

/** What is fitted between frames: programs built ahead, models that arrive. */
export type PacedWork = 'build' | 'arrival';

export class BuildPacer {
  private waiting: { readonly kind: PacedWork; readonly go: () => void; frames: number }[] = [];
  /** When the time after the last frame ends (0: no frames are drawn). */
  private until = 0;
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
  private hurried = Number.NEGATIVE_INFINITY;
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
    const late = start - this.lastStart > intervalMs * LATE_SHARE;
    this.lastStart = start;
    this.lastFrame = this.now();
    this.until = start + intervalMs - RESERVE_MS;
    // Late by what the page did itself. One late after a build's step says nothing of the page: the count stands.
    if (this.lastFrame > this.until || (late && !this.stepped)) this.crowded += 1;
    else if (!late) this.crowded = 0;
    this.stepped = false;
    if (this.crowded >= CROWDED_FRAMES) {
      this.until = this.lastFrame + CROWDED_MS;
      this.granted += 1;
      // The steps themselves make frames late from here on: look again now and then.
      if (this.granted >= CROWDED_GRANTS) this.crowded = this.granted = 0;
    } else this.granted = 0;
    if (this.waiting.length > 0) this.later(() => this.wake());
  }

  /** Something has been waited for too long: a step is done after every frame for now, with room or without. */
  hurry(): void {
    this.hurried = this.now() + HURRY_MS;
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
    return now + this.stepMs[kind] > this.until;
  }

  /** The work's next turn: at once while no frames are drawn, else after a drawn frame that left room. */
  turn(kind: PacedWork = 'build'): Promise<void> {
    return new Promise((resolve) => {
      if (!this.live) {
        this.stepFrom = this.now();
        resolve();
        return;
      }
      this.waiting.push({ kind, go: resolve, frames: 0 });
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

  private wake(): void {
    if (!this.live) {
      const all = this.waiting;
      this.waiting = [];
      this.stepFrom = this.now();
      for (const w of all) w.go();
      return;
    }
    const first = this.waiting[0];
    if (first === undefined) return;
    first.frames += 1;
    if (this.next()) return;
    if (first.frames < MOST_FRAMES_WAITED && this.now() > this.hurried) return;
    // No room as steps go: a dearer one was measured than most are.
    this.stepMs[first.kind] = Math.max(FIRST_STEP_MS, this.stepMs[first.kind] * 0.5);
    this.give(0);
  }

  /** The first that waits and fits what is left of this frame gets its turn. */
  private next(): boolean {
    const at = this.waiting.findIndex((w) => this.now() + this.stepMs[w.kind] <= this.until);
    if (at < 0) return false;
    this.give(at);
    return true;
  }

  private give(at: number): void {
    const [w] = this.waiting.splice(at, 1);
    this.stepFrom = this.now();
    this.stepped = true;
    w!.go();
    // What the step leaves goes to the next that waits, in a task of its own: input and the frame come first.
    if (this.waiting.length > 0) this.later(() => void (this.live && this.next()));
  }

  /** Frames stopped while something waits for one: it goes on. */
  private watch(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.live) this.wake();
      if (this.waiting.length > 0) this.watch();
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
