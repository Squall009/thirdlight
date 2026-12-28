/** The engine's pause panel over a small stand-in for a page: its buttons, what it says, and other screens over it. */
import { describe, expect, it } from 'vitest';

import { createPausePanel } from './pause-panel';

class Node {
  children: Node[] = [];
  attrs: Record<string, string> = {};
  style = { cssText: '' };
  textContent = '';
  readonly on = new Map<string, (e?: unknown) => void>();
  appendChild(c: Node): void {
    this.children.push(c);
  }
  remove(): void {}
  setAttribute(k: string, v: string): void {
    this.attrs[k] = v;
  }
  addEventListener(t: string, h: (e?: unknown) => void): void {
    this.on.set(t, h);
  }
  removeEventListener(t: string): void {
    this.on.delete(t);
  }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 100, top: 50, width: 200, height: 40 };
  }
  get drawn(): boolean {
    return this.style.cssText.includes('display:flex');
  }
}
const VIEW = { width: 1000, height: 500 };

function panel(online?: { playing: boolean }) {
  const container = new Node();
  const did: string[] = [];
  const p = createPausePanel({ createElement: () => new Node() } as never, container as never, {
    resume: () => void did.push('resume'),
    screens: online === undefined ? [] : [{ id: 'online', label: () => 'Play online', open: () => void did.push('online') }, { id: 'graphics', label: () => 'Graphics', open: () => void did.push('graphics') }],
    goesOn: () => online?.playing === true,
  });
  const root = container.children[0]!;
  return { p, did, root, title: root.children[0]!.children[0]!, press: (edges: object) => p.handleEdges({ up: false, down: false, submit: false, cancel: false, ...edges }) };
}

describe('the pause panel', () => {
  it('goes on with the game, or opens another of the engine’s screens', () => {
    const { p, did, press } = panel({ playing: false });
    p.show();
    press({ submit: true });
    press({ down: true });
    press({ submit: true });
    press({ down: true });
    press({ submit: true });
    press({ down: true });
    expect(p.focus).toBe('resume');
    press({ cancel: true });
    expect(p.click('online')).toBe(true);
    expect(did).toEqual(['resume', 'online', 'graphics', 'resume', 'online']);
  });

  it('says that the others play on where they do', () => {
    const online = { playing: false };
    const { p, title } = panel(online);
    p.show();
    expect(title.textContent).toBe('Paused');
    online.playing = true;
    p.show();
    expect(title.textContent).toBe('The game goes on');
  });

  it('is not drawn, and takes no press, while another screen is over it', () => {
    const { p, root } = panel({ playing: false });
    p.show();
    expect(root.drawn).toBe(true);
    expect(p.hitTargets(VIEW).map((t) => t.key)).toEqual(['resume', 'online', 'graphics', 'backdrop']);
    p.cover(true);
    expect(root.drawn).toBe(false);
    expect(p.hitTargets(VIEW)).toEqual([]);
    p.cover(false);
    expect(root.drawn).toBe(true);
    // One that is hidden meanwhile stays so.
    p.cover(true);
    p.hide();
    p.cover(false);
    expect(root.drawn).toBe(false);
  });

  it('leaves the keyboard with the game when it is pressed', () => {
    const { p, root } = panel();
    p.show();
    let kept = false;
    root.on.get('pointerdown')!({ preventDefault: () => (kept = true) });
    expect(kept).toBe(true);
  });
});
