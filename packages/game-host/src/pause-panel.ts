/**
 * The engine's pause panel (a game with game modes, or a game
 * shell without a pause screen of its own). Shown while the game
 * is paused in a mode whose `pauseScreen` is not set; a project replaces it
 * with its own UI document (the mode's `pauseScreen`, drawn by the UI layer
 * with whatever engine actions and events the game binds).
 *
 * Plain DOM, text only, keyboard/gamepad navigable through the host's ui
 * edges and clickable; styled through the CSSOM (the Play page's content
 * security policy refuses style attributes and inline style elements). Its
 * buttons: Resume and, in a game that is played online, the engine's screens
 * for that. What a restart or a new game is belongs to the game, so no engine
 * screen offers one.
 */
import { styleNode, type HostDom, type HostDomNode } from './dom';

/** A button of the panel. */
export type PauseItem = 'resume' | 'online';

export interface PausePanelActions {
  resume(): void;
  /** The button that opens the online screens, and whether others play on meanwhile (absent: the game is not played online). */
  readonly online?: { readonly label: () => string; readonly open: () => void; readonly playing: () => boolean };
}

export interface PausePanel {
  show(): void;
  hide(): void;
  readonly shown: boolean;
  /** Another of the engine's screens is over it (true): it is not drawn meanwhile, and is there again after. */
  cover(on: boolean): void;
  /** The frame's ui edges while shown: up/down move, submit presses, cancel resumes. */
  handleEdges(edges: { up: boolean; down: boolean; submit: boolean; cancel: boolean }): void;
  /** The focused button (observations). */
  readonly focus: PauseItem;
  /** Where a pointer press goes to the panel while shown (its buttons, then the whole view it covers), topmost first; fractions of the view. */
  hitTargets(viewport: { width: number; height: number }): { key: string; rect: [number, number, number, number] }[];
  /** A click on one of its targets (a button; 'backdrop' does nothing). */
  click(which: string): boolean;
  dispose(): void;
}

export function createPausePanel(dom: HostDom, container: HostDomNode, actions: PausePanelActions): PausePanel {
  const root = dom.createElement('div');
  root.setAttribute?.('data-tl-pause-panel', '');
  root.setAttribute?.('role', 'dialog');
  const box = dom.createElement('div');
  const title = dom.createElement('div');
  const { online } = actions;
  const items = (online !== undefined ? (['resume', 'online'] as const) : (['resume'] as const)).map((id: PauseItem) => {
    const el = dom.createElement('button');
    el.setAttribute?.('data-tl-pause-item', id);
    el.setAttribute?.('type', 'button');
    return { id, el };
  });
  box.appendChild(title);
  for (const it of items) box.appendChild(it.el);
  root.appendChild(box);
  let shown = false;
  let covered = false;
  let index = 0;
  const run = (id: PauseItem): void => (id === 'online' ? online!.open() : actions.resume());
  const handlers = items.map((it) => {
    const h = (): void => run(it.id);
    it.el.addEventListener?.('click', h);
    return h;
  });
  const paint = (): void => {
    styleNode(root, `position:fixed;inset:0;display:${shown && !covered ? 'flex' : 'none'};align-items:center;justify-content:center;background:#0008;z-index:6;font-family:system-ui,sans-serif`);
    styleNode(box, 'min-width:220px;padding:20px 24px;border-radius:12px;background:#1b2330;color:#f4f1e8;display:flex;flex-direction:column;gap:8px;text-align:center;box-shadow:0 10px 40px #0008');
    styleNode(title, 'font-size:22px;margin-bottom:6px');
    title.textContent = online?.playing() === true ? 'The game goes on' : 'Paused';
    root.setAttribute?.('aria-label', title.textContent);
    items.forEach((it, i) => {
      it.el.textContent = it.id === 'online' ? online!.label() : 'Resume';
      styleNode(it.el, `font:inherit;font-size:16px;padding:8px 14px;border-radius:8px;cursor:pointer;color:inherit;background:${i === index ? '#ffffff26' : '#ffffff10'};border:2px solid ${i === index ? '#f4f1e8' : 'transparent'}`);
      it.el.setAttribute?.('aria-selected', i === index ? 'true' : 'false');
    });
  };
  paint();
  // A press on the panel leaves the keyboard with the game (the input owner listens on its surface): a button that took
  // it would keep it when the panel goes.
  const keep = (e?: unknown): void => (e as { preventDefault?: () => void } | undefined)?.preventDefault?.();
  root.addEventListener?.('pointerdown', keep);
  container.appendChild(root);
  return {
    show(): void {
      shown = true;
      index = 0;
      paint();
    },
    hide(): void {
      shown = false;
      paint();
    },
    get shown(): boolean {
      return shown;
    },
    cover(on: boolean): void {
      if (on === covered) return;
      covered = on;
      paint();
    },
    get focus(): PauseItem {
      return items[index]!.id;
    },
    handleEdges(e): void {
      if (!shown) return;
      if (e.up || e.down) {
        index = (index + (e.down ? 1 : items.length - 1)) % items.length;
        paint();
      }
      if (e.submit) run(items[index]!.id);
      else if (e.cancel) actions.resume();
    },
    hitTargets(vp): { key: string; rect: [number, number, number, number] }[] {
      if (!shown || covered) return [];
      const q = (n: number): number => Math.round(n * 1e4) / 1e4;
      const out: { key: string; rect: [number, number, number, number] }[] = [];
      for (const it of items) {
        const b = (it.el as HostDomNode & { getBoundingClientRect?: () => { left: number; top: number; width: number; height: number } }).getBoundingClientRect?.();
        if (b !== undefined && b.width > 0 && b.height > 0) out.push({ key: it.id, rect: [q(b.left / vp.width), q(b.top / vp.height), q(b.width / vp.width), q(b.height / vp.height)] });
      }
      out.push({ key: 'backdrop', rect: [0, 0, 1, 1] });
      return out;
    },
    click(which: string): boolean {
      if (!shown) return false;
      const item = items.find((it) => it.id === which);
      if (item !== undefined) run(item.id);
      return item !== undefined || which === 'backdrop';
    },
    dispose(): void {
      items.forEach((it, i) => it.el.removeEventListener?.('click', handlers[i]!));
      root.removeEventListener?.('pointerdown', keep);
      root.remove();
    },
  };
}
