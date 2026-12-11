/**
 * When a page's sound starts. Browsers start an AudioContext only once the page may play sound: a click, tap or key
 * in it, a click in the page that framed it and allowed it `autoplay` (the editor's Play button), or what the browser
 * learnt of the player's use of the site. The page cannot tell which applies, so it asks once at the game's start and
 * again on every activating event until the sound runs; the browser decides each time.
 *
 * A key like Escape, a forwarded (untrusted) event or a gamepad button gives no activation, so one try on the first
 * event was not enough: the sound then stayed off for the whole play. Retrying on every activating event until it
 * holds lets the next real key or click start it.
 */
import type { BehaviorStatsAudio } from '@thirdlight/runtime';

import type { GameAudioOwner, GameAudioStatus } from './audio';

/**
 * The events that can carry the activation browsers ask for before sound plays (a gamepad button carries none).
 * `pointerup` and `touchend` end a tap, which activates where its start did not.
 */
export const AUDIO_ACTIVATING_EVENTS = Object.freeze(['pointerdown', 'pointerup', 'mousedown', 'keydown', 'touchend'] as const);

/** Where the activating events are listened for (the page's window). */
export interface AudioUnlockTarget {
  addEventListener(type: string, listener: (e: { readonly isTrusted?: boolean }) => void, options?: { capture?: boolean; passive?: boolean }): void;
  removeEventListener(type: string, listener: (e: { readonly isTrusted?: boolean }) => void, options?: { capture?: boolean }): void;
}

/** The browser's autoplay policy for audio contexts where it says one (`navigator.getAutoplayPolicy`); absent: unknown. */
export type AutoplayPolicy = 'allowed' | 'allowed-muted' | 'disallowed';

/** What scripts read of the sound (`ctx.stats.audio`): a refusal the next gesture can lift reads as locked. */
export function soundStateOf(st: GameAudioStatus): BehaviorStatsAudio {
  switch (st.state) {
    case 'ready':
      return st.unlocked ? 'unlocked' : 'locked';
    case 'blocked':
      return st.reason === 'no_device' ? 'blocked' : 'locked';
    case 'unsupported':
      return 'unsupported';
    default:
      return 'locked';
  }
}

const running = (st: GameAudioStatus): boolean => st.state === 'ready' && st.unlocked;

/**
 * Start the page's sound as soon as the browser lets it: one try now (skipped when the browser says it would refuse,
 * so a cold page logs no warning), then one on every trusted activating event until it runs. Returns the release
 * (the listeners go; they also go by themselves once the sound runs or the owner is disposed).
 */
export function startAudioUnlock(owner: Pick<GameAudioOwner, 'unlock' | 'status'>, target: AudioUnlockTarget | undefined, policy?: () => AutoplayPolicy | undefined): () => void {
  let done = false;
  const release = (): void => {
    if (done) return;
    done = true;
    for (const type of AUDIO_ACTIVATING_EVENTS) target?.removeEventListener(type, onEvent, { capture: true });
  };
  const settled = (st: GameAudioStatus): void => {
    if (running(st) || st.state === 'disposed') release();
  };
  const attempt = (): void => {
    if (done) return;
    owner.unlock().then(settled, () => undefined);
  };
  function onEvent(e: { readonly isTrusted?: boolean }): void {
    // Only the player's own input counts (a synthetic event carries no activation, and is not trusted to).
    if (e.isTrusted === false) return;
    attempt();
  }
  for (const type of AUDIO_ACTIVATING_EVENTS) target?.addEventListener(type, onEvent, { capture: true, passive: true });
  if (policy?.() !== 'disallowed') attempt();
  return release;
}
