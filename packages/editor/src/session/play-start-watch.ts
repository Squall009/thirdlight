/**
 * What the editor shows while a Play start is answered: the stage the backend is preparing, read from its progress
 * route every `PLAY_START_WATCH_MS` while the start request is open (a start can take long: imports made again, a
 * build made ahead to wait for), and the stage a refused or timed-out start was in.
 */
import type { PlayStartProgress } from '@thirdlight/protocol';

/** How often the progress is read while a start is open. */
export const PLAY_START_WATCH_MS = 500;

/** The stage shown on the Play button (null: no start under way). */
export interface PlayStarting {
  readonly stage: string;
  readonly what: string;
  readonly seconds: number;
}

/** The progress as the toolbar shows it. */
export function playStartingOf(p: PlayStartProgress): PlayStarting | null {
  return p.starting ? { stage: p.stage, what: p.what, seconds: Math.floor(p.elapsedMs / 1000) } : null;
}

/** What the Play button shows from the press until the backend first says where the start is. */
export const PLAY_START_PRESSED: PlayStarting = Object.freeze({ stage: 'session', what: 'asking the backend to start', seconds: 0 });

/**
 * One Play start at a time: `starting` is told the pressed state at once (the button is disabled from the press, not
 * from the first progress read half a second later) and null when the start ends; a press while one is open sends
 * nothing and answers null. `open` is the caller's flag, kept across its renders.
 */
export async function startPlayOnce<R>(open: { current: boolean }, starting: (s: PlayStarting | null) => void, start: () => Promise<R>): Promise<R | null> {
  if (open.current) return null;
  open.current = true;
  starting(PLAY_START_PRESSED);
  try {
    return await start();
  } finally {
    open.current = false;
    starting(null);
  }
}

/** A refused start's notice, naming the stage it was in when the backend last said (a proxy's timeout says nothing more). */
export function playRefusedNotice(message: string, last: PlayStarting | null): string {
  return last === null ? `Play refused: ${message}` : `Play refused while ${last.what} (${last.seconds} s in): ${message}`;
}

/**
 * Reads the progress until `stop` is called, telling `seen` each answer that says a start is under way. A failed
 * read is skipped (the start's own answer says what went wrong).
 */
export function watchPlayStart(read: () => Promise<PlayStartProgress>, seen: (s: PlayStarting) => void, every = PLAY_START_WATCH_MS): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const tick = (): void => {
    void read().then(
      (p) => {
        if (stopped) return;
        const s = playStartingOf(p);
        if (s !== null) seen(s);
        timer = setTimeout(tick, every);
      },
      () => {
        if (!stopped) timer = setTimeout(tick, every);
      },
    );
  };
  timer = setTimeout(tick, every);
  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
  };
}
