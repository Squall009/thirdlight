/**
 * Whether what will be in the picture comes in unseen: something of the page lies over all of the picture (a loading
 * screen, the view faded out), and a scene is on its way, or is there and nobody saw it yet.
 *
 * No frame is missed then, and what is made for the scene is what is waited for. So it is put in its place, all of it,
 * its lights and its look are taken as they are, and its programs are made once, for that, with the page to themselves
 * (`adapter-frame.ts`, `precompile-gate.ts`, `lighting-turns.ts`); what the page's systems do besides has the time it
 * takes (`FrameArbiter.cover`). A picture that was seen, behind a menu that covers it, is kept as ever: it is back the
 * moment the menu goes.
 */
import { frameArbiter } from '@thirdlight/shared';

export class UnseenScene {
  private covered = false;
  private seen = false;
  private ready = true;

  get on(): boolean {
    return this.covered && !(this.seen && this.ready);
  }

  /** Whether something lies over all of the picture now. */
  cover(on: boolean): void {
    this.covered = on;
    this.tell();
  }

  /** Whether the host's scenes are there and ready, or one is on its way. */
  setReady(ready: boolean): void {
    this.ready = ready;
    this.tell();
  }

  /** A scene came into the picture. */
  came(): void {
    this.seen = false;
    this.tell();
  }

  /** A frame was presented. */
  presented(): void {
    if (this.covered || this.seen) return;
    this.seen = true;
    this.tell();
  }

  private tell(): void {
    frameArbiter.cover(this.on);
  }
}
