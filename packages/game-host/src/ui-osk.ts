/**
 * The engine's on-screen keyboard for a pad, over a UI `input` field. A pad has no keys, so a field used from a
 * gamepad opens a grid of keys in the field's document: the D-pad or the left stick moves over it, the menu confirm
 * types the key, cancel deletes (on an empty field it closes without submitting), the left face button shifts, the
 * top one types a space and Start is done (the field's own submit). The hints show the buttons as the pad the player
 * used last draws them.
 *
 * The DOM field holds the text, written as typing writes it (its value, then an `input` event), never into the view
 * model: a password stays masked in its field and reaches the scripts only by the field's submit (its length in a
 * frame); its change events carry the length alone. The keys are not widgets: no key is in the UI's elements or observation and
 * moving over them sends no focus event.
 */
import type { HostDom, HostDomNode, UiEdges } from './dom';

/** The DOM surface the keyboard writes. */
interface OskNode extends HostDomNode {
  value?: string;
  dispatchEvent?(event: unknown): boolean;
}

/**
 * Write a field's text as typing writes it: its value, then its `input` event. The one path for the pad keyboard and
 * the text an input exercise types.
 */
export function writeFieldText(field: OskNode, value: string): void {
  field.value = value;
  const g = globalThis as { InputEvent?: new (t: string, o: object) => unknown; Event?: new (t: string, o: object) => unknown };
  const Ev = g.InputEvent ?? g.Event;
  if (Ev !== undefined && typeof field.dispatchEvent === 'function') field.dispatchEvent(new Ev('input', { bubbles: true }));
}

/** The character rows, plain and shifted (each the same length). */
const ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl-', 'zxcvbnm,._'] as const;
const SHIFTED = ['!@#$%^&*()', 'QWERTYUIOP', 'ASDFGHJKL:', 'ZXCVBNM;/?'] as const;
const COLUMNS = 10;

type Special = 'shift' | 'space' | 'back' | 'done';
/** The bottom row: each special key over a span of columns. */
const SPECIALS: readonly { readonly key: Special; readonly from: number; readonly to: number; readonly label: string }[] = [
  { key: 'shift', from: 0, to: 1, label: 'Shift' },
  { key: 'space', from: 2, to: 6, label: 'Space' },
  { key: 'back', from: 7, to: 8, label: 'Delete' },
  { key: 'done', from: 9, to: 9, label: 'Done' },
];
const ROW_COUNT = ROWS.length + 1;

/** The standard-mapping buttons the hints name, with what they do here. */
const HINTS: readonly { readonly button: number; readonly label: string }[] = [
  { button: 0, label: 'Type' },
  { button: 1, label: 'Delete' },
  { button: 2, label: 'Shift' },
  { button: 3, label: 'Space' },
  { button: 9, label: 'Done' },
];

export interface PadKeyboardDeps {
  readonly dom: HostDom;
  /** Where the keyboard is drawn (the field's document). */
  readonly parent: HostDomNode;
  /** The field typed into. */
  readonly field: OskNode;
  /** The field's most characters. */
  readonly maxLength: number;
  /** Extra classes of the panel and of each key (the theme's `keyboard` and `keyboardKey` styles). */
  readonly panelClasses: readonly string[];
  readonly keyClasses: readonly string[];
  /** A pad button's glyph for the device used last (null: none). */
  readonly glyph: (button: number) => { readonly label: string; readonly url: string } | null;
  /** Done: the field's submit (the layer then closes the keyboard). */
  readonly submit: () => void;
  /** Close without submitting. */
  readonly close: () => void;
  /** The text was written (beside the field's `input` event, which a page without events does not raise). */
  readonly wrote?: () => void;
}

const setClass = (el: HostDomNode, list: readonly string[]): void => el.setAttribute?.('class', list.filter((c) => c !== '').join(' '));

/** The key a cell of the grid holds: a character column, or a special key of the bottom row. */
function cellKey(row: number, col: number): number | Special {
  if (row < ROWS.length) return col;
  return SPECIALS.find((s) => col >= s.from && col <= s.to)!.key;
}

export class PadKeyboard {
  private readonly panel: OskNode;
  private readonly keyEls: OskNode[][] = [];
  private readonly hintsEl: OskNode;
  private hintsKey = '';
  private row = 1;
  private col = 0;
  private shift = false;

  constructor(private readonly deps: PadKeyboardDeps) {
    const dom = deps.dom;
    this.panel = dom.createElement('div') as OskNode;
    setClass(this.panel, ['tl-ui-osk', ...deps.panelClasses]);
    this.panel.setAttribute?.('aria-hidden', 'true');
    for (let r = 0; r < ROW_COUNT; r += 1) {
      const rowEl = dom.createElement('div');
      setClass(rowEl, ['tl-ui-osk__row']);
      const els: OskNode[] = [];
      const count = r < ROWS.length ? COLUMNS : SPECIALS.length;
      for (let c = 0; c < count; c += 1) {
        const key = dom.createElement('div') as OskNode;
        const special = r < ROWS.length ? null : SPECIALS[c]!;
        setClass(key, ['tl-ui-osk__key', special !== null ? `is-${special.key}` : '', ...deps.keyClasses]);
        // An element style (the page's CSP allows these, not style attributes).
        if (special !== null) (key as { style?: { setProperty?(k: string, v: string): void } }).style?.setProperty?.('flex-grow', String(special.to - special.from + 1));
        rowEl.appendChild(key);
        els.push(key);
      }
      this.keyEls.push(els);
      this.panel.appendChild(rowEl);
    }
    this.hintsEl = dom.createElement('div') as OskNode;
    setClass(this.hintsEl, ['tl-ui-osk__hints']);
    this.panel.appendChild(this.hintsEl);
    deps.parent.appendChild(this.panel);
    this.draw();
  }

  /** One frame's menu edges: all of them are the keyboard's while it is open. */
  handle(e: UiEdges): void {
    if (e.up) this.move(-1, 0);
    else if (e.down) this.move(1, 0);
    else if (e.left) this.move(0, -1);
    else if (e.right) this.move(0, 1);
    if (e.submit) this.press(cellKey(this.row, this.col));
    if (e.west === true) this.press('shift');
    if (e.north === true) this.press('space');
    if (e.cancel) this.press('back');
    if (e.pause) {
      this.deps.submit();
      return;
    }
    this.draw();
  }

  /** The hints follow the device used last (called every frame while open). */
  frame(): void {
    const glyphs = HINTS.map((h) => this.deps.glyph(h.button));
    const key = glyphs.map((g) => `${g?.label ?? ''}|${g?.url ?? ''}`).join(',');
    if (key === this.hintsKey) return;
    this.hintsKey = key;
    this.hintsEl.textContent = '';
    HINTS.forEach((h, i) => {
      const g = glyphs[i];
      const hint = this.deps.dom.createElement('span');
      setClass(hint, ['tl-ui-osk__hint']);
      if (g !== null && g !== undefined) {
        const img = this.deps.dom.createElement('img');
        setClass(img, ['tl-ui-glyph']);
        img.setAttribute?.('src', g.url);
        img.setAttribute?.('alt', g.label);
        hint.appendChild(img);
      }
      const label = this.deps.dom.createElement('span');
      label.textContent = h.label;
      hint.appendChild(label);
      this.hintsEl.appendChild(hint);
    });
  }

  dispose(): void {
    this.panel.remove();
  }

  private move(dr: number, dc: number): void {
    if (dr !== 0) {
      this.row = (this.row + dr + ROW_COUNT) % ROW_COUNT;
      return;
    }
    // Along a row a wide key is one step: move until the key changes.
    const here = cellKey(this.row, this.col);
    let c = this.col;
    for (let n = 0; n < COLUMNS; n += 1) {
      c = (c + dc + COLUMNS) % COLUMNS;
      if (cellKey(this.row, c) !== here) break;
    }
    // On the bottom row the column lands on the key's first column (moving up keeps it).
    const k = cellKey(this.row, c);
    this.col = typeof k === 'number' ? c : SPECIALS.find((s) => s.key === k)!.from;
  }

  private press(key: number | Special): void {
    if (typeof key === 'number') this.type((this.shift ? SHIFTED : ROWS)[this.row]![key]!);
    else if (key === 'shift') this.shift = !this.shift;
    else if (key === 'space') this.type(' ');
    else if (key === 'done') this.deps.submit();
    else {
      const v = String(this.deps.field.value ?? '');
      // Cancel on an empty field closes the keyboard; nothing is submitted.
      if (v.length === 0) this.deps.close();
      else this.write(v.slice(0, -1));
    }
  }

  private type(ch: string): void {
    const v = String(this.deps.field.value ?? '');
    if (v.length >= this.deps.maxLength) return;
    this.write(v + ch);
  }

  private write(value: string): void {
    writeFieldText(this.deps.field, value);
    this.deps.wrote?.();
  }

  private draw(): void {
    const rows = this.shift ? SHIFTED : ROWS;
    const at = cellKey(this.row, this.col);
    this.keyEls.forEach((els, r) => {
      els.forEach((el, c) => {
        const special = r < ROWS.length ? null : SPECIALS[c]!;
        el.textContent = special !== null ? special.label : rows[r]![c]!;
        const focused = r === this.row && (special !== null ? special.key === at : c === at);
        const shiftOn = special?.key === 'shift' && this.shift;
        setClass(el, ['tl-ui-osk__key', special !== null ? `is-${special.key}` : '', focused ? 'is-focused' : '', shiftOn ? 'is-on' : '', ...this.deps.keyClasses]);
      });
    });
  }
}
