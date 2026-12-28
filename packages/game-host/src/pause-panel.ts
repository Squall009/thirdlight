/**
 * The engine's pause panel, of a game without a pause screen of its own. A
 * project replaces it with its own UI document (a mode's `pauseScreen`, the
 * shell's pause screen, drawn by the UI layer with whatever engine actions and
 * events the game binds).
 *
 * Plain DOM, text only, keyboard/gamepad navigable through the host's ui
 * edges and clickable; styled through the CSSOM (the Play page's content
 * security policy refuses style attributes and inline style elements). Its
 * buttons: Resume, then the engine's own screens the game has (playing online,
 * the graphics settings). What a restart or a new game is belongs to the game,
 * so no engine screen offers one.
 */
import { styleNode, type HostDom, type HostDomNode } from './dom';

/** A button of the panel. */
export type PauseItem = 'resume' | 'online' | 'graphics';

/** One that opens another of the engine's screens. */
export interface PauseScreenButton {
  readonly id: Exclude<PauseItem, 'resume'>;
  readonly label: () => string;
  readonly open: () => void;
}

export interface PausePanelActions {
  resume(): void;
  /** The buttons after Resume. */
  readonly screens: readonly PauseScreenButton[];
  /** Others play on meanwhile. */
  readonly goesOn: () => boolean;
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
  const items = [{ id: 'resume' as PauseItem, label: () => 'Resume', open: () => actions.resume() }, ...actions.screens].map((item) => {
    const el = dom.createElement('button');
    el.setAttribute?.('data-tl-pause-item', item.id);
    el.setAttribute?.('type', 'button');
    return { ...item, el };
  });
  box.appendChild(title);
  for (const it of items) box.appendChild(it.el);
  root.appendChild(box);
  let shown = false;
  let covered = false;
  let index = 0;
  for (const it of items) it.el.addEventListener?.('click', it.open);
  const paint = (): void => {
    styleNode(root, `position:fixed;inset:0;display:${shown && !covered ? 'flex' : 'none'};align-items:center;justify-content:center;background:#0008;z-index:6;font-family:system-ui,sans-serif`);
    styleNode(box, 'min-width:220px;padding:20px 24px;border-radius:12px;background:#1b2330;color:#f4f1e8;display:flex;flex-direction:column;gap:8px;text-align:center;box-shadow:0 10px 40px #0008');
    styleNode(title, 'font-size:22px;margin-bottom:6px');
    title.textContent = actions.goesOn() ? 'The game goes on' : 'Paused';
    root.setAttribute?.('aria-label', title.textContent);
    items.forEach((it, i) => {
      it.el.textContent = it.label();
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
      if (e.submit) items[index]!.open();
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
      item?.open();
      return item !== undefined || which === 'backdrop';
    },
    dispose(): void {
      for (const it of items) it.el.removeEventListener?.('click', it.open);
      root.removeEventListener?.('pointerdown', keep);
      root.remove();
    },
  };
}
