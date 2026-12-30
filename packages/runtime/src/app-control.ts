/**
 * `ctx.app`: whether this build can quit itself and the one-shot request to do
 * so, and the request to compile the game's shaders. `canQuit` is a start
 * argument from the host (true only on the desktop shell's origin outside
 * Play); it is never simulation state.
 */
import type { AppQuitResult, BehaviorApp } from './types-behavior-world';


/** What scripts asked of the page through `ctx.app`: to quit (once a run), to compile the game's shaders. */
export interface AppRequest {
  readonly quit: boolean;
  readonly shaders: boolean;
}

/** Owns `ctx.app` and the runtime's quit latch (at most one request per run). */
export class AppControl {
  readonly api: BehaviorApp;
  private requested = false;
  private pending = false;
  private shaders = false;

  constructor(readonly canQuit: boolean) {
    this.api = Object.freeze({
      canQuit,
      quit: (): AppQuitResult => {
        if (!canQuit) return { ok: false, code: 'cannot_quit' };
        if (!this.requested) {
          this.requested = true;
          this.pending = true;
        }
        return { ok: true };
      },
      compileShaders: (): void => {
        this.shaders = true;
      },
    });
  }

  /** True once a quit request has been recorded (no later step runs). */
  get quitRequested(): boolean {
    return this.requested;
  }

  /** What scripts asked of the page since the last call (null: nothing). */
  takeRequest(): AppRequest | null {
    if (!this.pending && !this.shaders) return null;
    const asked = { quit: this.pending, shaders: this.shaders };
    this.pending = false;
    this.shaders = false;
    return asked;
  }
}

/** `ctx.app` where a run was given none: it cannot quit, and nothing takes its requests. */
export const NO_QUIT_APP: BehaviorApp = new AppControl(false).api;
