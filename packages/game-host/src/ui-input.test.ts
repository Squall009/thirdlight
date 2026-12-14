/**
 * The UI layer's text inputs as forms, on a small fake DOM: change events (one a field a frame with the latest
 * text, sent before the field's submit, cancel or blur; a refused one sent again), Escape's cancel, the keys a field
 * passes on (one a code a frame), a password's change and cancel by length only, the bound value refilling a field
 * only when it moves (a typed text is not wiped; a value set while the field has the UI focus shows), a script's
 * text while the field is typed in, a button submitting named inputs, typed text, and the pad keyboard's cancel.
 */
import { describe, expect, it } from 'vitest';

import type { UiDocument, UiEventRecord } from '@thirdlight/runtime';
import { createUiLayer } from './ui-layer';

type Handler = (e?: unknown) => void;
class FieldEl {
  children: FieldEl[] = [];
  attrs: Record<string, string> = {};
  style: Record<string, string> = {};
  textContent = '';
  value = '';
  parent: FieldEl | null = null;
  listeners = new Map<string, Handler[]>();
  constructor(readonly tag: string) {}
  appendChild(c: FieldEl): void {
    c.parent?.children.splice(c.parent.children.indexOf(c), 1);
    c.parent = this;
    this.children.push(c);
  }
  insertBefore(c: FieldEl): void {
    this.appendChild(c);
  }
  remove(): void {
    if (this.parent !== null) this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  setAttribute(k: string, v: string): void {
    this.attrs[k] = v;
  }
  getAttribute(k: string): string | null {
    return this.attrs[k] ?? null;
  }
  removeAttribute(k: string): void {
    delete this.attrs[k];
  }
  addEventListener(t: string, h: Handler): void {
    this.listeners.set(t, [...(this.listeners.get(t) ?? []), h]);
  }
  removeEventListener(t: string, h: Handler): void {
    this.listeners.set(t, (this.listeners.get(t) ?? []).filter((x) => x !== h));
  }
  fire(t: string, extra: Record<string, unknown> = {}): { prevented: boolean } {
    const out = { prevented: false };
    for (const h of this.listeners.get(t) ?? []) h({ preventDefault: () => void (out.prevented = true), ...extra });
    return out;
  }
  /** The player types: the value, then its input event. */
  type(text: string): void {
    this.value = text;
    this.fire('input');
  }
  key(key: string, code = key): { prevented: boolean } {
    return this.fire('keydown', { key, code });
  }
  all(): FieldEl[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
}
const fakeDom = { createElement: (t: string) => new FieldEl(t) };
const widget = (root: FieldEl, id: string, index?: number): FieldEl => root.all().filter((e) => e.attrs['data-widget'] === id && (index === undefined || e.attrs['data-index'] === String(index)))[0]!;
const NONE = { up: false, down: false, left: false, right: false, submit: false, cancel: false, pause: false };

const FORM: UiDocument = {
  uiDocumentId: 'login',
  name: 'Login',
  modal: true,
  root: {
    type: 'stack',
    children: [
      { id: 'user', type: 'input', value: { bind: 'login.user' }, onSubmit: { do: 'event', name: 'account' }, onChange: { do: 'event', name: 'user' }, onCancel: { do: 'event', name: 'back' }, keys: ['ArrowUp', 'Tab'] },
      { id: 'pass', type: 'input', password: true, onSubmit: { do: 'event', name: 'login' }, onChange: { do: 'event', name: 'pw' }, onCancel: { do: 'event', name: 'pwBack' } },
      { id: 'go', type: 'button', text: 'Log in', onClick: [{ do: 'submit', input: 'user' }, { do: 'submit', input: 'pass' }] },
      {
        id: 'rows',
        type: 'list',
        items: { bind: 'rows' },
        template: { type: 'stack', children: [{ id: 'qty', type: 'input', maxLength: 3, onSubmit: { do: 'event', name: 'qty' } }, { id: 'buy', type: 'button', text: 'Buy', onClick: { do: 'submit', input: 'qty' } }] },
      },
    ],
  },
};

function setup(o: { refuse?: () => boolean; pad?: boolean } = {}) {
  const container = new FieldEl('div');
  const events: UiEventRecord[] = [];
  const problems: string[] = [];
  const l = createUiLayer({
    dom: fakeDom as never,
    container: container as never,
    documents: [FORM],
    readArtifact: async () => new ArrayBuffer(0),
    queueEvent: (e) => {
      if (o.refuse?.() === true) return false;
      events.push(e);
      return true;
    },
    problem: (code, message) => problems.push(`${code}: ${message}`),
    engineAction: () => undefined,
    viewport: () => ({ width: 1000, height: 500 }),
    ...(o.pad === true ? { padInUse: () => true, holdPad: () => undefined } : {}),
  });
  l.applyOutput({ set: [['login', { user: 'ann' }], ['rows', [1, 2]]], commands: [], shown: [{ doc: 'login', layer: 0, modal: true }] });
  l.frame();
  return { l, container, events, problems, user: widget(container, 'user'), pass: widget(container, 'pass') };
}
const strip = (e: UiEventRecord): string => `${e.kind}:${e.widget}:${e.name}:${e.value === undefined ? '' : String(e.value)}${e.length !== undefined ? `#${e.length}` : ''}${e.secret === true ? ':secret' : ''}${e.index !== undefined ? `@${e.index}` : ''}`;

describe('a text input as a form field', () => {
  it('sends one change a frame with the latest text, and the pending change before its submit, cancel or blur', () => {
    const t = setup();
    t.user.type('p');
    t.user.type('pi');
    expect(t.events).toEqual([]);
    t.l.frame();
    t.l.frame();
    expect(t.events.map(strip)).toEqual(['change:user:user:pi']);
    t.user.type('pil');
    t.user.key('Enter');
    t.user.type('pilo');
    t.user.key('Escape');
    t.user.type('pilot');
    t.user.fire('blur', { relatedTarget: null });
    t.l.frame();
    expect(t.events.map(strip).slice(1)).toEqual(['change:user:user:pil', 'submit:user:account:pil', 'change:user:user:pilo', 'cancel:user:back:pilo', 'change:user:user:pilot']);
  });

  it('a refused change stays to be sent at the next frame', () => {
    let refuse = true;
    const t = setup({ refuse: () => refuse });
    t.user.type('abc');
    t.l.frame();
    expect(t.events).toEqual([]);
    refuse = false;
    t.l.frame();
    t.l.frame();
    expect(t.events.map(strip)).toEqual(['change:user:user:abc']);
  });

  it('a password\'s change and cancel carry its length only; its text reaches a submit once, as a secret', () => {
    const t = setup();
    t.pass.type('hunter2');
    t.l.frame();
    t.pass.key('Escape');
    t.pass.key('Enter');
    expect(t.events.map(strip)).toEqual(['change:pass:pw:#7', 'cancel:pass:pwBack:#7', 'submit:pass:login:hunter2:secret']);
    expect(JSON.stringify(t.events.slice(0, 2)).includes('hunter2')).toBe(false);
    expect(t.pass.value).toBe('');
  });

  it('passes on its listed keys (not acted on by the page), at most one a code a frame; other keys are the field\'s', () => {
    const t = setup();
    expect(t.user.key('ArrowUp').prevented).toBe(true);
    t.user.key('ArrowUp');
    t.user.key('Tab');
    expect(t.user.key('ArrowDown').prevented).toBe(false);
    expect(t.user.key('a', 'KeyA').prevented).toBe(false);
    t.l.frame();
    t.user.key('ArrowUp');
    expect(t.events.map(strip)).toEqual(['key:user::ArrowUp', 'key:user::Tab', 'key:user::ArrowUp']);
    // The password lists none.
    t.pass.key('ArrowUp');
    expect(t.events.length).toBe(3);
  });

  it('keeps a typed text when the focus goes elsewhere; takes the bound value only when it moves, and not while typed in', () => {
    const t = setup();
    expect(t.user.value).toBe('ann');
    // Typed without the field holding the page's focus (the UI focus on the button): the next refresh keeps it.
    t.l.applyOutput({ set: [], commands: [{ op: 'focus', doc: 'login', widget: 'go' }] });
    t.user.type('pilot');
    t.l.applyOutput({ set: [['other', 1]], commands: [] });
    t.l.frame();
    expect(t.user.value).toBe('pilot');
    // While the player types in it, a moved bound value waits; when the typing ends it fills the field.
    t.user.fire('focus');
    t.l.applyOutput({ set: [['login', { user: 'bob' }]], commands: [] });
    t.l.frame();
    expect(t.user.value).toBe('pilot');
    t.user.fire('blur', { relatedTarget: null });
    t.l.frame();
    expect(t.user.value).toBe('bob');
  });

  it('a bound value set while the field has the UI focus (not typed in) shows at once, focus moved off and back in between', () => {
    const t = setup();
    t.l.applyOutput({ set: [], commands: [{ op: 'focus', doc: 'login', widget: 'user' }] });
    t.l.frame();
    expect(t.l.observe().focus?.widget).toBe('user');
    // Several steps' output at once: off to the button, a stand-in, the new line, back to the field.
    t.l.applyOutput({ set: [['login', { user: '/g ' }]], commands: [{ op: 'focus', doc: 'login', widget: 'go' }, { op: 'focus', doc: 'login', widget: 'user' }] });
    t.l.frame();
    expect(t.user.value).toBe('/g ');
  });

  it('a script\'s text shows at once while the field is typed in, after the typed change; a password takes only a clear', () => {
    const t = setup();
    t.user.fire('focus');
    t.user.type('hello');
    t.l.applyOutput({ set: [], commands: [{ op: 'text', doc: 'login', widget: 'user', text: '/w ' }] });
    expect(t.user.value).toBe('/w ');
    t.l.frame();
    expect(t.events.map(strip)).toEqual(['change:user:user:hello']);
    // Its bound value has not moved: the script's text stays.
    t.user.fire('blur', { relatedTarget: null });
    t.l.applyOutput({ set: [['other', 2]], commands: [] });
    t.l.frame();
    expect(t.user.value).toBe('/w ');
    t.pass.value = 'secret1';
    t.l.applyOutput({ set: [], commands: [{ op: 'text', doc: 'login', widget: 'pass', text: 'x' }, { op: 'text', doc: 'login', widget: 'pass', text: 'y' }] });
    expect(t.pass.value).toBe('secret1');
    expect(t.problems.length).toBe(1);
    expect(t.problems[0]!.startsWith('ui_password_text')).toBe(true);
    t.l.applyOutput({ set: [], commands: [{ op: 'text', doc: 'login', widget: 'pass', text: '' }] });
    expect(t.pass.value).toBe('');
  });

  it('a button submits named inputs in order (the password once, secret), its own list item\'s first', () => {
    const t = setup();
    t.user.value = 'pilot';
    t.pass.value = 'hunter2';
    t.l.applyOutput({ set: [], commands: [{ op: 'focus', doc: 'login', widget: 'go' }] });
    t.l.handleEdges({ ...NONE, submit: true });
    expect(t.events.filter((e) => e.kind === 'submit').map(strip)).toEqual(['submit:user:account:pilot', 'submit:pass:login:hunter2:secret']);
    expect(t.pass.value).toBe('');
    widget(t.container, 'qty', 0).value = '3';
    widget(t.container, 'qty', 1).value = '5';
    t.l.applyOutput({ set: [], commands: [{ op: 'focus', doc: 'login', widget: 'buy', index: 1 }] });
    t.l.handleEdges({ ...NONE, submit: true });
    expect(t.events.filter((e) => e.kind === 'submit').map(strip).slice(2)).toEqual(['submit:qty:qty:5@1']);
  });

  it('types text into the focused input (to its most characters) as typing does; none focused types nothing', () => {
    const t = setup();
    t.l.applyOutput({ set: [], commands: [{ op: 'focus', doc: 'login', widget: 'go' }] });
    expect(t.l.typeText('x')).toBe(false);
    t.l.applyOutput({ set: [], commands: [{ op: 'focus', doc: 'login', widget: 'qty', index: 0 }] });
    expect(t.l.typeText('12345')).toBe(true);
    expect(widget(t.container, 'qty', 0).value).toBe('123');
    t.l.applyOutput({ set: [], commands: [{ op: 'focus', doc: 'login', widget: 'user' }] });
    expect(t.l.typeText('!')).toBe(true);
    t.l.frame();
    expect(t.user.value).toBe('ann!');
    expect(t.events.filter((e) => e.kind === 'change').map(strip)).toEqual(['change:user:user:ann!']);
  });

  it('the pad keyboard\'s typing sends changes; closed without done it is the field\'s cancel', () => {
    const t = setup({ pad: true });
    t.l.applyOutput({ set: [], commands: [{ op: 'focus', doc: 'login', widget: 'pass' }] });
    t.l.handleEdges({ ...NONE, submit: true }); // opens the keyboard
    t.l.handleEdges({ ...NONE, submit: true }); // types q
    t.l.frame();
    t.l.handleEdges({ ...NONE, cancel: true }); // deletes it
    t.l.handleEdges({ ...NONE, cancel: true }); // closes: cancel
    t.l.frame();
    expect(t.events.filter((e) => e.kind !== 'focus').map(strip)).toEqual(['change:pass:pw:#1', 'change:pass:pw:#0', 'cancel:pass:pwBack:#0']);
    expect(t.l.observe().keyboard).toBeUndefined();
  });
});
