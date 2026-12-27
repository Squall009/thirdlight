/**
 * A page a game plays on, for the tests of the browser binding with gamepads:
 * fake window, document and view, a clock of its own and one host frame at a
 * time (the menus' look, the step's input, then what scripts asked of the
 * gamepads).
 */
import type { ActionFrame, PadOutput, PadRequest } from '@thirdlight/runtime';

import { DEFAULT_INPUT_CONFIG_3D, type InputConfigLike } from './actions';
import { attachBrowserInput } from './browser';

/** One host frame (ms). */
export const FRAME = 16;

/** What a page can listen on, and a test can dispatch to. */
export class FakeTarget {
  visibilityState = 'visible';
  private readonly listeners = new Map<string, Set<(e: Event) => void>>();
  addEventListener(type: string, fn: (e: Event) => void): void {
    this.listeners.set(type, (this.listeners.get(type) ?? new Set()).add(fn));
  }
  removeEventListener(type: string, fn: (e: Event) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type: string, event: Record<string, unknown> = {}): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ type, preventDefault: () => undefined, ...event } as unknown as Event);
  }
}

/** What a script asks of a gamepad (no player: the first one's). */
export type Asked = PadOutput & { readonly player?: number };

export interface GamepadPageOptions {
  /** The browser's list of gamepads. */
  readonly list: () => ArrayLike<Gamepad | null>;
  readonly clock: { now: number };
  readonly config?: InputConfigLike;
  /** What else the page's navigator has. */
  readonly navigator?: object;
}

export function gamepadPage(options: GamepadPageOptions) {
  const { clock } = options;
  const target = new FakeTarget();
  const doc = new FakeTarget();
  const win = Object.assign(new FakeTarget(), { document: doc, isSecureContext: true });
  const input = attachBrowserInput(target as unknown as EventTarget, {
    window: win as unknown as Window,
    document: doc as unknown as Document,
    navigator: (options.navigator ?? null) as Navigator | null,
    getGamepads: options.list,
    inputConfig: options.config ?? DEFAULT_INPUT_CONFIG_3D,
    now: () => clock.now,
  });
  let step = 0;
  return {
    input,
    doc,
    win,
    target,
    /** One host frame; the step's input. */
    frame(asked: readonly Asked[] = [], still = false): ActionFrame {
      clock.now += FRAME;
      input.sampleUi(true);
      const sampled = input.sample(step);
      step += 1;
      input.playPads(asked.map((r): PadRequest => ({ player: null, ...r })), still);
      return sampled;
    },
    /** A key goes down and up. */
    key(code = 'KeyW'): void {
      target.dispatch('keydown', { code, repeat: false });
      target.dispatch('keyup', { code });
    },
    /** Time goes by without a frame (ms). */
    passed(ms: number): void {
      clock.now += ms;
    },
    /** The page is hidden, or shown again. */
    show(visible: boolean): void {
      doc.visibilityState = visible ? 'visible' : 'hidden';
      doc.dispatch('visibilitychange', { target: doc });
    },
  };
}
