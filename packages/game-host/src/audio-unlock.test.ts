/**
 * The page's sound starts as soon as the browser lets it: one ask at the game's start, then one on every trusted
 * activating event until it runs. The browser is a fake AudioContext that starts only while "allowed": its resume
 * either stays pending until a later allowed resume (as Chrome does) or rejects (as a stricter browser does).
 */
import { describe, expect, it } from 'vitest';

import { createGameAudioOwner, type AudioContextLike, type AudioNodeLike, type GainNodeLike } from './audio';
import { AUDIO_ACTIVATING_EVENTS, soundStateOf, startAudioUnlock, type AudioUnlockTarget } from './audio-unlock';

class Browser {
  /** Whether a resume now would start the context (the page has the activation it needs). */
  allowed = false;
  /** A disallowed resume rejects (true) or stays pending until an allowed one (false). */
  rejects = false;
  contexts = 0;
  resumes = 0;
  gains = 0;
  private pending: (() => void)[] = [];
  context(): AudioContextLike {
    this.contexts += 1;
    const browser = this;
    const ctx = {
      state: 'suspended' as 'suspended' | 'running' | 'closed',
      destination: { connect: () => undefined } as AudioNodeLike,
      resume(): Promise<void> {
        browser.resumes += 1;
        if (!browser.allowed) {
          if (browser.rejects) return Promise.reject(new Error('NotAllowedError'));
          return new Promise<void>((res) => void browser.pending.push(res));
        }
        ctx.state = 'running';
        // Every resume still waiting settles with the one allowed.
        for (const res of browser.pending.splice(0)) res();
        return Promise.resolve();
      },
      suspend(): Promise<void> {
        ctx.state = 'suspended';
        return Promise.resolve();
      },
      close(): Promise<void> {
        ctx.state = 'closed';
        return Promise.resolve();
      },
      decodeAudioData: () => Promise.reject(new Error('no decode here')),
      createBufferSource: () => {
        throw new Error('no sources here');
      },
      createGain: (): GainNodeLike => {
        browser.gains += 1;
        return { gain: { value: 1 }, connect: () => undefined };
      },
    };
    return ctx as unknown as AudioContextLike;
  }
}

/** The page's window: the listeners it holds, and events fired at them. */
class Page implements AudioUnlockTarget {
  readonly listeners = new Map<string, Set<(e: { readonly isTrusted?: boolean }) => void>>();
  addEventListener(type: string, fn: (e: { readonly isTrusted?: boolean }) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: (e: { readonly isTrusted?: boolean }) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  count(): number {
    let n = 0;
    for (const s of this.listeners.values()) n += s.size;
    return n;
  }
  fire(type: string, isTrusted = true): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ isTrusted });
  }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
};

function setUp(browser: Browser) {
  const owner = createGameAudioOwner({ contextFactory: () => browser.context() });
  const page = new Page();
  return { owner, page };
}

describe('the sound starts at Play where the browser allows it, else on the first activating event it accepts', () => {
  it('starts at the game start when the page may play sound (the Play click delegated to the frame): one ask, no listener left', async () => {
    const browser = new Browser();
    browser.allowed = true;
    const { owner, page } = setUp(browser);
    startAudioUnlock(owner, page);
    expect(page.count()).toBe(AUDIO_ACTIVATING_EVENTS.length);
    await settle();
    expect(soundStateOf(owner.status())).toBe('unlocked');
    expect(browser.resumes).toBe(1);
    expect(page.count()).toBe(0);
  });

  it('keeps asking on every activating event until one holds (a first Escape gives no activation), then stops; the unlock work runs once', async () => {
    const browser = new Browser();
    const { owner, page } = setUp(browser);
    startAudioUnlock(owner, page);
    await settle();
    // Asked at the start: the context made, its resume waiting for an activation.
    expect(browser.contexts).toBe(1);
    expect(browser.resumes).toBe(1);
    expect(soundStateOf(owner.status())).toBe('locked');
    // Escape: no activation, still locked, still listening.
    page.fire('keydown');
    await settle();
    expect(browser.resumes).toBe(2);
    expect(soundStateOf(owner.status())).toBe('locked');
    expect(page.count()).toBe(AUDIO_ACTIVATING_EVENTS.length);
    // A forwarded (untrusted) event is not asked on.
    page.fire('pointerdown', false);
    await settle();
    expect(browser.resumes).toBe(2);
    // A click the browser accepts: the waiting asks settle with it.
    browser.allowed = true;
    const gainsBefore = browser.gains;
    page.fire('pointerdown');
    await settle();
    expect(soundStateOf(owner.status())).toBe('unlocked');
    expect(browser.resumes).toBe(3);
    expect(browser.contexts).toBe(1);
    expect(page.count()).toBe(0);
    // The mixer's buses were made once, by the first ask through (not once per settled ask).
    const made = browser.gains - gainsBefore;
    expect(made).toBeGreaterThan(0);
    await owner.unlock();
    expect(browser.gains - gainsBefore).toBe(made);
    // Later events ask nothing.
    page.fire('keydown');
    await settle();
    expect(browser.resumes).toBe(3);
  });

  it('a browser that refuses outright reads as locked (the next gesture may lift it), and the next accepted event starts the sound', async () => {
    const browser = new Browser();
    browser.rejects = true;
    const { owner, page } = setUp(browser);
    startAudioUnlock(owner, page);
    await settle();
    expect(owner.status()).toMatchObject({ state: 'blocked', reason: 'autoplay_denied' });
    expect(soundStateOf(owner.status())).toBe('locked');
    page.fire('touchend');
    await settle();
    expect(soundStateOf(owner.status())).toBe('locked');
    browser.allowed = true;
    page.fire('touchend');
    await settle();
    expect(soundStateOf(owner.status())).toBe('unlocked');
    expect(page.count()).toBe(0);
  });

  it('asks nothing at the start when the browser says it would refuse (no warning on a cold page); the first event asks', async () => {
    const browser = new Browser();
    const { owner, page } = setUp(browser);
    startAudioUnlock(owner, page, () => 'disallowed');
    await settle();
    expect(browser.contexts).toBe(0);
    browser.allowed = true;
    page.fire('keydown');
    await settle();
    expect(soundStateOf(owner.status())).toBe('unlocked');
  });

  it('lets go of its listeners when released or when the owner is disposed; no device reads as blocked', async () => {
    const browser = new Browser();
    const { owner, page } = setUp(browser);
    const release = startAudioUnlock(owner, page);
    release();
    expect(page.count()).toBe(0);
    const second = setUp(new Browser());
    startAudioUnlock(second.owner, second.page);
    await settle();
    second.owner.dispose();
    second.page.fire('keydown');
    await settle();
    expect(second.page.count()).toBe(0);
    expect(soundStateOf({ state: 'blocked', reason: 'no_device' })).toBe('blocked');
    expect(soundStateOf({ state: 'unsupported', reason: 'no_audio_context' })).toBe('unsupported');
  });
});
