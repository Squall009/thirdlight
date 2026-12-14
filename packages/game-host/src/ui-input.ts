/**
 * The UI layer's text input fields: how a field is set up and wired (Enter submits, Escape lets go), the text a submit
 * carries, when a field takes its bound value, and the pad keyboard open over one field. The layer keeps the widget
 * records and the focus; this module keeps what only a field does.
 */
import type { UiWidget } from '@thirdlight/runtime';
import type { UiEdges } from './dom';
import { PadKeyboard, type PadKeyboardDeps } from './ui-osk';
import { uiValueText } from './ui-text';
import { toggleClass, type UiNode } from './ui-node';

/** A field's most characters (its `maxLength`, else the engine's 256). */
export const inputMaxLength = (w: UiWidget): number => w.maxLength ?? 256;

/** What a field's events tell the layer. */
export interface InputFieldHooks {
  /** Enter: the field's submit. */
  submit(): void;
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
    const key = (e as { key?: string } | undefined)?.key;
    if (key === 'Enter') {
      (e as { preventDefault?: () => void }).preventDefault?.();
      hooks.submit();
      el.blur?.();
    } else if (key === 'Escape') el.blur?.();
  });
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

/** Fill a field from its bound value (`resolve` reads it) unless it is a password, unbound, or the UI focus is on it. */
export function refillInput(el: UiNode, w: UiWidget, focused: boolean, resolve: (v: unknown) => unknown): void {
  if (w.password === true || w.value === undefined || focused) return;
  const v = uiValueText(resolve(w.value));
  if (el.value !== v) el.value = v;
}

/** What opening the keyboard needs besides the field (`submit` is the field's; the keyboard closes after it). */
export type FieldKeyboardOptions = Omit<PadKeyboardDeps, 'field' | 'maxLength' | 'close'>;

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
    const kb = new PadKeyboard({
      ...options,
      field: target.el,
      maxLength: inputMaxLength(target.w),
      submit: () => {
        options.submit();
        this.close();
      },
      close: () => this.close(),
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
