/**
 * The UI layer's text input fields: how a field is set up and wired (Enter submits, Escape cancels and lets go, the
 * keys it passes on, its text changing), the text a submit carries, when a field takes its bound value, a script's
 * text, the text an input exercise types, and the pad keyboard open over one field. The layer keeps the widget
 * records and the focus; this module keeps what only a field does.
 */
import { UI_INPUT_MAX_CHARS } from '@thirdlight/project-model';
import type { UiWidget } from '@thirdlight/runtime';
import type { UiEdges } from './dom';
import { PadKeyboard, writeFieldText, type PadKeyboardDeps } from './ui-osk';
import { uiValueText } from './ui-text';
import { toggleClass, type UiNode } from './ui-node';

/** A field's most characters (its `maxLength`, else the engine's). */
export const inputMaxLength = (w: UiWidget): number => w.maxLength ?? UI_INPUT_MAX_CHARS;

/** What the layer keeps of one field between frames. */
export interface InputFieldState {
  /** The bound value the field last took (absent: none yet; the first refresh always fills). */
  lastBound?: string;
  /** The text changed since its last change event went out. */
  dirty: boolean;
}

/** What a field's events tell the layer. */
export interface InputFieldHooks {
  /** Enter: the field's submit. */
  submit(): void;
  /** Escape: the field's cancel (the field then lets the focus go). */
  cancel(): void;
  /** A key of the field's `keys` went down (its `KeyboardEvent.code`). */
  key(code: string): void;
  /** The text changed (its `input` event). */
  changed(): void;
  /** The field took the page's focus. */
  focused(): void;
  /** The field's blur; `to` is where the page's focus went (null: nowhere). */
  blurred(to: unknown): void;
}

/** Set a new field's attributes and listen to its keys and focus (`on`: the layer's listener, removed with the record). */
export function wireInputField(el: UiNode, w: UiWidget, on: (type: string, fn: (e?: unknown) => void) => void, hooks: InputFieldHooks): void {
  // A password is masked as typed and never fills the field from the view model.
  el.setAttribute?.('type', w.password === true ? 'password' : 'text');
  if (w.password === true) el.setAttribute?.('autocomplete', 'current-password');
  if (w.placeholder !== undefined) el.setAttribute?.('placeholder', w.placeholder);
  el.setAttribute?.('maxlength', String(inputMaxLength(w)));
  on('keydown', (e) => {
    const ev = (e ?? {}) as { key?: string; code?: string; preventDefault?: () => void };
    if (ev.key === 'Enter') {
      ev.preventDefault?.();
      hooks.submit();
      el.blur?.();
    } else if (ev.key === 'Escape') {
      hooks.cancel();
      el.blur?.();
    } else if (ev.code !== undefined && w.keys?.includes(ev.code) === true) {
      // A listed key is the script's: the page does not act on it (Tab stays in the field).
      ev.preventDefault?.();
      hooks.key(ev.code);
    }
  });
  on('input', () => hooks.changed());
  on('focus', () => hooks.focused());
  on('blur', (e) => hooks.blurred((e as { relatedTarget?: unknown } | undefined)?.relatedTarget ?? null));
}

/** The text a submit carries (the field's value, cut to its most characters). */
export function inputSubmitText(el: UiNode, w: UiWidget): string {
  return String(el.value ?? '').slice(0, inputMaxLength(w));
}

/** After a submit: a password is given once, so the field forgets it. */
export function afterInputSubmit(el: UiNode, w: UiWidget): void {
  if (w.password === true) el.value = '';
}

/**
 * Fill a field from its bound value (`resolve` reads it): on its first refresh always, after that only when the bound
 * value moved from the one the field last took and the player is not typing in it (`editing`). A field the player
 * typed in keeps its text until the bound value itself changes; a password and an unbound field are never filled.
 */
export function refillInput(el: UiNode, w: UiWidget, state: InputFieldState, editing: boolean, resolve: (v: unknown) => unknown): void {
  if (w.password === true || w.value === undefined) return;
  const v = uiValueText(resolve(w.value));
  if (state.lastBound !== undefined && (editing || v === state.lastBound)) return;
  state.lastBound = v;
  if (el.value !== v) el.value = v;
}

/**
 * A script's text for a field (`ctx.ui.setText`), cut to its most characters, written while it is typed in too (the
 * caret to the end). A password takes only `''`: false, nothing written, for any other text.
 */
export function setInputText(el: UiNode, w: UiWidget, text: string): boolean {
  if (w.password === true && text !== '') return false;
  const t = text.slice(0, inputMaxLength(w));
  if (el.value !== t) el.value = t;
  (el as { setSelectionRange?: (a: number, b: number) => void }).setSelectionRange?.(t.length, t.length);
  return true;
}

/** Type `text` at the end of a field, cut to its most characters, through the pad keyboard's write path. */
export function typeIntoInput(el: UiNode, w: UiWidget, text: string): void {
  writeFieldText(el, (String(el.value ?? '') + text).slice(0, inputMaxLength(w)));
}

/** What opening the keyboard needs besides the field (`submit` is the field's; the keyboard closes after it; `cancel` when it closes without done). */
export type FieldKeyboardOptions = Omit<PadKeyboardDeps, 'field' | 'maxLength' | 'close'> & { readonly cancel: () => void };

/**
 * The pad keyboard over at most one field. `T` is the layer's record of the field (the keyboard reports it back);
 * `holdPad` tells the host the pad is the keyboard's while it is open.
 */
export class FieldKeyboard<T extends { readonly el: UiNode; readonly w: UiWidget }> {
  private open_: { readonly target: T; readonly kb: PadKeyboard } | null = null;

  constructor(private readonly holdPad: ((on: boolean) => void) | undefined) {}

  /** The field the keyboard types into (null: closed). */
  get target(): T | null {
    return this.open_?.target ?? null;
  }

  open(target: T, options: FieldKeyboardOptions): void {
    this.close();
    const { cancel, ...deps } = options;
    const kb = new PadKeyboard({
      ...deps,
      field: target.el,
      maxLength: inputMaxLength(target.w),
      submit: () => {
        options.submit();
        this.close();
      },
      // Closed on an empty field without done: the field's cancel.
      close: () => {
        cancel();
        this.close();
      },
    });
    this.open_ = { target, kb };
    toggleClass(target.el, 'is-editing', true);
    kb.frame();
    this.holdPad?.(true);
  }

  close(): void {
    const o = this.open_;
    if (o === null) return;
    this.open_ = null;
    o.kb.dispose();
    toggleClass(o.target.el, 'is-editing', false);
    this.holdPad?.(false);
  }

  /** Each frame: closed when its field is gone (`live` false), else redrawn. */
  frame(live: (target: T) => boolean): void {
    if (this.open_ !== null && !live(this.open_.target)) this.close();
    this.open_?.kb.frame();
  }

  /** The UI edges while it may be open: true when the keyboard took them all (closed first when its field is gone). */
  handle(edges: UiEdges, live: (target: T) => boolean): boolean {
    if (this.open_ !== null && !live(this.open_.target)) this.close();
    if (this.open_ === null) return false;
    this.open_.kb.handle(edges);
    return true;
  }
}
