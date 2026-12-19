/**
 * Host quit coordination: refuses quit outside a desktop build (counting
 * refusals), and on a real quit stops and settles the simulation, drains any
 * last save requests, waits for the save service up to `QUIT_SAVE_WAIT_MS`
 * (flushing held saves without a picture), counts timeouts, and closes the
 * window at most once.
 */
import type { Runtime } from '@thirdlight/runtime';

import { QUIT_SAVE_WAIT_MS, type GameControlResult, type PlayState } from './host-types';
import type { ProjectSaveService } from './project-saves';

export const QUIT_CANNOT_MESSAGE = 'this build cannot quit: a browser page or Play';

export interface QuitControllerConfig {
  readonly canQuit: boolean;
  readonly closeWindow?: () => void;
  readonly getRuntime: () => Runtime | null;
  readonly clearRuntime: (rt: Runtime) => void;
  readonly getSaves: () => ProjectSaveService | null;
  readonly onProblem?: (code: string, message: string) => void;
  readonly playState: () => PlayState;
  readonly stepNow: (rt: Runtime) => number;
  readonly isDisposed: () => boolean;
  readonly stopWatchdog: () => void;
}

export interface QuitController {
  readonly canQuit: boolean;
  readonly quitting: boolean;
  request(): GameControlResult;
  refuse(): void;
  stats(): { readonly quitRefused: number; readonly quitSaveTimeouts: number };
}

function defaultCloseWindow(): void {
  const win = (globalThis as { window?: { close?: () => void } }).window;
  if (typeof win?.close === 'function') win.close();
  else if (typeof (globalThis as { close?: () => void }).close === 'function') (globalThis as { close: () => void }).close();
}

export function createQuitController(cfg: QuitControllerConfig): QuitController {
  const closeWindow = cfg.closeWindow ?? defaultCloseWindow;
  let quitRefused = 0;
  let quitSaveTimeouts = 0;
  let quitting = false;
  let windowClosed = false;

  const finish = async (rt: Runtime | null, saves: ProjectSaveService | null): Promise<void> => {
    const drain = (): void => {
      if (rt === null) return;
      saves?.handle(rt.takeSaveRequests?.() ?? []);
      for (const p of rt.takeProblems?.() ?? []) cfg.onProblem?.(p.code, p.message);
    };
    if (rt !== null) {
      try {
        rt.stop();
        drain();
        await rt.settled?.().then(drain, () => undefined);
        rt.dispose();
      } catch {
        // Stop and settle still lead into the save wait and close.
      }
      cfg.clearRuntime(rt);
    }
    if (saves !== null) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = await Promise.race([
        saves.idle({ withoutPicture: true }).then(() => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(true), QUIT_SAVE_WAIT_MS);
        }),
      ]);
      if (timer !== undefined) clearTimeout(timer);
      if (timedOut) {
        quitSaveTimeouts += 1;
        console.warn(`[game-host] quit waited ${QUIT_SAVE_WAIT_MS} ms for pending saves; closing with writes still open`);
      }
    }
    if (!windowClosed) {
      windowClosed = true;
      closeWindow();
    }
  };

  return {
    canQuit: cfg.canQuit,
    get quitting(): boolean {
      return quitting;
    },
    refuse(): void {
      quitRefused += 1;
    },
    request(): GameControlResult {
      if (!cfg.canQuit) {
        quitRefused += 1;
        console.warn(`[game-host] ${QUIT_CANNOT_MESSAGE}`);
        return { ok: false, error: { code: 'cannot_quit', message: QUIT_CANNOT_MESSAGE } };
      }
      const rt = cfg.getRuntime();
      if (quitting || cfg.isDisposed()) {
        return { ok: true, state: cfg.playState(), acceptedAtStep: rt !== null ? cfg.stepNow(rt) : 0 };
      }
      const atStep = rt !== null ? cfg.stepNow(rt) : 0;
      quitting = true;
      cfg.stopWatchdog();
      void finish(rt, cfg.getSaves());
      return { ok: true, state: cfg.playState(), acceptedAtStep: atStep };
    },
    stats: () => ({ quitRefused, quitSaveTimeouts }),
  };
}
