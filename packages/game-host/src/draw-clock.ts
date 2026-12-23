/**
 * Which moment of the game the page draws, frame by frame, with the simulation in a worker.
 *
 * Both sides follow the display's frame time (the animation frame's own timestamp), never the time a callback
 * happened to run: a callback comes up to a refresh late behind other work, the picture still goes out on the
 * refresh, and a view moved by the callback's time steps too far in one frame and too short in the next though no
 * frame was missed.
 *
 * A tick's answer is drawn a frame after the tick was sent. That lag is held even: each answer stands on the clock
 * at its tick's own time plus the usual lag, so an answer that comes a frame late, or a frame that does, is drawn
 * where the clock is and not where the answer arrived.
 */

/** The share of a new lag the usual one takes on (one hitch moves the view by well under a millisecond). */
const FOLLOW = 1 / 16;
/** A lag counts as at most this many of the usual one (a stall says nothing about the display). */
const LAG_MAX = 2;

export class DrawClock {
  private last = 0;
  /** The usual time from a tick to the draw of its answer (seconds; 0: none seen yet). */
  private lag = 0;

  /** The clock at an animation frame's timestamp (seconds): it never runs backwards (a hidden page's clock was ahead of the first frame's). */
  at(frameSeconds: number): number {
    this.last = Math.max(this.last, frameSeconds);
    return this.last;
  }

  /** Where on the clock the answer to the tick sent at `tickAt`, applied at `now`, stands. */
  stand(tickAt: number, now: number): number {
    const lag = now - tickAt;
    this.lag = this.lag === 0 ? lag : this.lag + (Math.min(lag, this.lag * LAG_MAX) - this.lag) * FOLLOW;
    return tickAt + this.lag;
  }
}
