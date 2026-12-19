/**
 * `ctx.app`: whether this build can quit itself and the one-shot request to do
 * so. `canQuit` is a start argument from the host (true only on the desktop
 * shell's origin outside Play); it is never simulation state.
 */
import type { AppQuitResult, BehaviorApp } from './types-behavior-world';

/** Frozen `ctx.app` for runs where quitting is not supported. */
export const NO_QUIT_APP: BehaviorApp = Object.freeze({
  canQuit: false,
  quit: (): AppQuitResult => ({ ok: false, code: 'cannot_quit' }),
});

/** Owns `ctx.app` and the runtime's quit latch (at most one request per run). */
export class AppControl {
  readonly api: BehaviorApp;
  private requested = false;
  private pending = false;

  constructor(readonly canQuit: boolean) {
    this.api = canQuit
      ? Object.freeze({
          canQuit: true,
          quit: (): AppQuitResult => {
            if (!this.requested) {
              this.requested = true;
              this.pending = true;
            }
            return { ok: true };
          },
        })
      : NO_QUIT_APP;
  }

  /** True once a quit request has been recorded (no later step runs). */
  get quitRequested(): boolean {
    return this.requested;
  }

  /** Drain the pending quit request (true once, then false). */
  takeQuitRequest(): boolean {
    if (!this.pending) return false;
    this.pending = false;
    return true;
  }
}
