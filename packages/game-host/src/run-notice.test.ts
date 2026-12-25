/**
 * The player's notice: what it says when the run ended on an error or the
 * picture is gone, when it goes away again, and its way out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HostDom, HostDomNode } from './dom';
import { createRunNotice, PICTURE_LOST_SHOWN_AFTER_MS, RUN_NOTICE_TICK_MS, type RunNotice } from './run-notice';

class FakeNode implements HostDomNode {
  children: FakeNode[] = [];
  textContent = '';
  style = { cssText: '' };
  attrs: Record<string, string> = {};
  focused = false;
  private parent: FakeNode | null = null;
  private clicks: (() => void)[] = [];
  constructor(readonly tag: string) {}
  appendChild(child: HostDomNode): void {
    const c = child as FakeNode;
    c.parent = this;
    this.children.push(c);
  }
  remove(): void {
    if (this.parent !== null) this.parent.children = this.parent.children.filter((c) => c !== this);
  }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }
  addEventListener(type: string, handler: () => void): void {
    if (type === 'click') this.clicks.push(handler);
  }
  focus(): void {
    this.focused = true;
  }
  click(): void {
    for (const h of this.clicks) h();
  }
  every(): FakeNode[] {
    return [this, ...this.children.flatMap((c) => c.every())];
  }
}

describe('the notice of a game that cannot go on', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const page = (o: { restart?: () => void } = {}) => {
    const container = new FakeNode('div');
    const exitPointerLock = vi.fn();
    const run: { failure: string | null } = { failure: null };
    const notice: RunNotice = createRunNotice({ dom: { createElement: (t: string) => new FakeNode(t), exitPointerLock } as HostDom, container, failure: () => run.failure, now: () => Date.now(), ...o });
    const text = (): string => container.every().map((n) => n.textContent).filter((t) => t !== '').join(' | ');
    const button = (): FakeNode | undefined => container.every().find((n) => n.tag === 'button');
    return { container, exitPointerLock, run, notice, text, button };
  };

  it('says nothing over a game that plays', () => {
    const p = page();
    p.notice.renderer({ state: 'initialising', reason: '' });
    p.notice.renderer({ state: 'ready', reason: '' });
    p.notice.drawn();
    vi.advanceTimersByTime(10 * RUN_NOTICE_TICK_MS);
    expect(p.notice.shown).toBeNull();
    expect(p.container.children).toHaveLength(0);
    p.notice.dispose();
  });

  it('a run that ended on an error: the reason and a button that starts the game anew; the pointer is given back', () => {
    const restart = vi.fn();
    const p = page({ restart });
    p.run.failure = 'behavior_error: the lever has no door';
    vi.advanceTimersByTime(RUN_NOTICE_TICK_MS);
    expect(p.notice.shown).toBe('run_ended');
    expect(p.text()).toContain('The game stopped');
    expect(p.text()).toContain('the lever has no door');
    expect(p.exitPointerLock).toHaveBeenCalledOnce();
    expect(p.button()!.focused).toBe(true);
    p.button()!.click();
    expect(restart).toHaveBeenCalledOnce();
    p.notice.dispose();
    expect(p.container.children).toHaveLength(0);
  });

  it('a page that cannot start it anew says who can', () => {
    const p = page();
    p.run.failure = 'behavior_error: x';
    vi.advanceTimersByTime(RUN_NOTICE_TICK_MS);
    expect(p.button()).toBeUndefined();
    expect(p.text()).toContain('Stop Play and start it again.');
    p.notice.dispose();
  });

  it('a lost picture: told once it is away for a while, until a frame is drawn again (a renderer that is ready draws none yet)', () => {
    const p = page({ restart: () => undefined });
    p.notice.renderer({ state: 'lost', reason: 'device lost' });
    p.notice.renderer({ state: 'initialising', reason: 'probing' });
    vi.advanceTimersByTime(RUN_NOTICE_TICK_MS);
    expect(p.notice.shown).toBeNull();
    vi.advanceTimersByTime(PICTURE_LOST_SHOWN_AFTER_MS);
    expect(p.notice.shown).toBe('picture_lost');
    // It mends itself: no button, and the player keeps the pointer.
    expect(p.button()).toBeUndefined();
    expect(p.exitPointerLock).not.toHaveBeenCalled();
    p.notice.renderer({ state: 'ready', reason: '' });
    vi.advanceTimersByTime(RUN_NOTICE_TICK_MS);
    expect(p.notice.shown).toBe('picture_lost');
    p.notice.drawn();
    vi.advanceTimersByTime(RUN_NOTICE_TICK_MS);
    expect(p.notice.shown).toBeNull();
    expect(p.container.children).toHaveLength(0);
    p.notice.dispose();
  });

  it('a picture that does not come back: the reason and the way out', () => {
    const p = page({ restart: () => undefined });
    p.notice.renderer({ state: 'lost', reason: 'device lost' });
    vi.advanceTimersByTime(PICTURE_LOST_SHOWN_AFTER_MS + RUN_NOTICE_TICK_MS);
    p.notice.renderer({ state: 'failed', reason: 'no WebGPU device came back' });
    vi.advanceTimersByTime(RUN_NOTICE_TICK_MS);
    expect(p.notice.shown).toBe('picture_gone');
    expect(p.text()).toContain('no WebGPU device came back');
    expect(p.button()).toBeDefined();
    // One box at a time.
    expect(p.container.children).toHaveLength(1);
    p.notice.dispose();
  });
});
