/** The engine's own online screens over a small stand-in for a page: joining, hosting, a session, and the ways to them. */
import { describe, expect, it } from 'vitest';

import { validateUiDocuments, type GameOption } from '@thirdlight/project-model';
import { ONLINE_ALONE, type OnlineGameFound, type OnlineHostOptions, type OnlineView } from '@thirdlight/runtime';
import type { DesktopOnlineState } from '@thirdlight/shared';

import type { UiEdges } from './dom';
import { OnlineMenu, type OnlinePlayer } from './online-menu';
import { GAMES_SHOWN, onlineDocuments, onlineReference } from './online-menu-docs';
import { createUiLayer } from './ui-layer';

/** What the layer writes on a page, and what a player does to it. */
class Node {
  children: Node[] = [];
  attrs: Record<string, string> = {};
  style: Record<string, string> = {};
  textContent = '';
  value = '';
  parent: Node | null = null;
  readonly on = new Map<string, Set<(e?: unknown) => void>>();
  constructor(readonly tag: string) {}
  appendChild(c: Node): void {
    this.insertBefore(c, null);
  }
  insertBefore(c: Node, before: Node | null): void {
    c.remove();
    c.parent = this;
    this.children.splice(before === null ? this.children.length : this.children.indexOf(before), 0, c);
  }
  remove(): void {
    this.parent?.children.splice(this.parent.children.indexOf(this), 1);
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
  addEventListener(t: string, h: (e?: unknown) => void): void {
    this.on.set(t, (this.on.get(t) ?? new Set()).add(h));
  }
  removeEventListener(t: string, h: (e?: unknown) => void): void {
    this.on.get(t)?.delete(h);
  }
  fire(t: string, e: object = {}): void {
    for (const h of [...(this.on.get(t) ?? [])]) h({ preventDefault: () => undefined, stopPropagation: () => undefined, ...e });
  }
  all(): Node[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
  get shown(): boolean {
    return this.style['display'] !== 'none' && (this.parent === null || this.parent.shown);
  }
}

const OPTIONS: readonly GameOption[] = [
  { id: 'friendly_fire', type: 'switch', default: false, label: 'Friendly fire', help: 'Players hurt each other.' },
  { id: 'rounds', type: 'number', default: 3, min: 1, max: 9, whole: true, label: 'Rounds' },
  { id: 'gravity', type: 'number', default: 1, min: 0, max: 2 },
  { id: 'weather', type: 'choice', default: 'sun', choices: ['sun', 'rain'], label: 'Weather' },
  { id: 'greeting', type: 'text', default: 'Hi' },
];
const NONE: UiEdges = { up: false, down: false, left: false, right: false, submit: false, cancel: false, pause: false };

function page(o: { desktop?: boolean; stored?: Map<string, string>; options?: readonly GameOption[] } = {}) {
  const container = new Node('div');
  const heard: string[] = [];
  let view: OnlineView = ONLINE_ALONE;
  let players: readonly OnlinePlayer[] = [{ id: 'me', name: 'Player 1', local: true }];
  let now = 0;
  let looks = false;
  const hosting = { hosted: null as DesktopOnlineState['hosted'], games: [] as readonly OnlineGameFound[], host: (h: OnlineHostOptions, names?: readonly string[]) => void heard.push(`host ${JSON.stringify(h)} as ${names?.join(',')}`), stop: () => void heard.push('stop hosting'), look: (who: string, on: boolean) => void (on !== looks && heard.push(`${who} ${(looks = on) ? 'looks' : 'looks no more'}`)) };
  const knocks: { address: string; answer: (why: string | null) => Promise<void>; stopped: boolean }[] = [];
  const stored = o.stored ?? new Map<string, string>();
  const menu = new OnlineMenu({
    layer: (hooks) =>
      createUiLayer({ dom: { createElement: (t: string) => new Node(t) } as never, container: container as never, documents: onlineDocuments(), readArtifact: async () => new ArrayBuffer(0), engineAction: () => undefined, viewport: () => ({ width: 1280, height: 720 }), ...hooks }),
    game: { name: 'Marble Run', maxPlayers: 4, port: 27750, keepsSaves: true, options: o.options ?? OPTIONS },
    online: () => ({ view: () => view, join: (to) => (heard.push(`join ${JSON.stringify(to)}`), null), leave: () => void heard.push('leave') }),
    players: () => players,
    namesHere: () => players.filter((p) => p.local).map((p) => p.name),
    hosting: o.desktop === true ? hosting : null,
    addressProblem: (a) => (a.trim() === '' ? 'Type the address of a server.' : null),
    knock: (address) => {
      let resolve: (why: string | null) => void = () => undefined;
      const k = { address, stopped: false, answer: async (why: string | null) => (resolve(why), void (await Promise.resolve())) };
      knocks.push(k);
      return { answer: new Promise((r) => (resolve = r)), stop: () => void (k.stopped = true) };
    },
    storage: { get: (k) => stored.get(k) ?? null, set: (k, v) => void stored.set(k, v), remove: (k) => void stored.delete(k) },
    key: 'game:online',
    now: () => now,
    turned: () => undefined,
    entered: () => void heard.push('entered'),
    over: () => void heard.push('over'),
  });
  let corner = false;
  const frame = (): void => {
    menu.first(NONE);
    menu.frame(corner);
  };
  const widget = (id: string, index?: number): Node => {
    const found = container.all().filter((n) => n.attrs['data-widget'] === id && n.shown && (index === undefined || n.attrs['data-index'] === String(index)));
    if (found.length === 0) throw new Error(`no ${id} is shown`);
    return found.at(-1)!;
  };
  return {
    menu, heard, hosting, knocks, stored, frame, widget,
    text: () => container.all().filter((n) => n.shown && n.tag !== 'style' && n.textContent !== '').map((n) => n.textContent).join('|'),
    click: (id: string, index?: number) => (widget(id, index).fire('click'), frame()),
    type: (id: string, text: string, index?: number) => {
      const field = widget(id, index);
      field.value = text;
      field.fire('input');
      frame();
    },
    /** The game's online part says something new. */
    says: (next: Partial<OnlineView>) => {
      view = { ...view, ...next };
      frame();
    },
    playing: (...names: string[]) => {
      players = names.map((name, i) => ({ id: name, name, local: i === 0 }));
      frame();
    },
    later: (ms: number) => ((now += ms), frame()),
    corner: (on: boolean) => ((corner = on), frame()),
    /** The last join the game was asked for. */
    joined: () => JSON.parse(heard.filter((h) => h.startsWith('join ')).at(-1)!.slice(5)) as unknown,
  };
}

const IN: Partial<OnlineView> = { state: 'in', server: { name: 'Marbles at home', message: 'Be nice.' }, ping: 12 };
const ended = (code: 'closed' | 'password' | 'full', message: string): Partial<OnlineView> => ({ state: 'alone', server: null, ping: null, ended: { code, message } });

describe('the online screens', () => {
  it('are documents a project could have, dressed by its theme', () => {
    const errors: unknown[] = [];
    validateUiDocuments(onlineDocuments(), '/uiDocuments', errors as never);
    expect(errors).toEqual([]);
    const own = { background: '#334455', color: '#ffffff' };
    const dressed = onlineDocuments([{ uiThemeId: 'a', name: 'A', styles: {} }, { uiThemeId: 'b', name: 'B', styles: { onlinePanel: own } }]);
    expect(dressed.map((d) => d.styles!['onlinePanel'])).toEqual(dressed.map(() => own));
    expect(dressed[0]!.styles!['onlineTitle']).toEqual(onlineDocuments()[0]!.styles!['onlineTitle']);
  });

  it('join a server by its address, once it is known to answer', async () => {
    const p = page();
    p.menu.show();
    p.frame();
    expect(p.menu.open).toBe(true);
    expect(p.text()).toContain('A game in a browser can join others.');
    p.click('join');
    expect(p.text()).toContain('Type the address of a server.');
    p.type('name', 'Ann');
    p.type('address', '192.168.1.20');
    p.click('join');
    expect(p.text()).toContain('Joining 192.168.1.20…');
    expect(p.heard).toEqual([]);
    await p.knocks[0]!.answer('No server answers there.');
    p.frame();
    expect(p.text()).toContain('No server answers there.');

    p.click('join');
    p.playing('Player 1');
    await p.knocks[1]!.answer(null);
    expect(p.joined()).toEqual({ address: '192.168.1.20', password: '', names: ['Ann'] });
    p.says({ state: 'connecting', joins: 1 });
    p.says({ state: 'loading' });
    expect(p.menu.open).toBe(true);
    p.says(IN);
    expect(p.menu.open).toBe(false);
    expect(p.menu.playing).toBe(true);
    expect(p.heard.at(-1)).toBe('entered');
    expect(p.text()).toContain('Be nice.');
    p.later(20_000);
    expect(p.text()).not.toContain('Be nice.');
  });

  it('ask for the password a server wants, and again when it was wrong, and keep none', async () => {
    const p = page();
    p.menu.show('play.example.com');
    p.frame();
    p.click('join');
    await p.knocks[0]!.answer(null);
    p.says({ joins: 1, ...ended('password', 'This server asks for a password.') });
    expect(p.text()).toContain('This server asks for a password.');
    p.type('password', 'secret-1');
    p.click('enter');
    await p.knocks[1]!.answer(null);
    expect(p.joined()).toMatchObject({ address: 'play.example.com', password: 'secret-1' });
    p.says({ joins: 2, ...ended('password', 'That is not the password.') });
    expect(p.text()).toContain('That is not the password.');
    p.click('back');
    expect(p.widget('address').value).toBe('play.example.com');
    expect([...p.stored.values()].join()).toContain('play.example.com');
    expect([...p.stored.values()].join()).not.toContain('secret');
  });

  it('stop trying when the player does not want to wait', async () => {
    const p = page();
    p.menu.show('play.example.com');
    p.frame();
    p.click('join');
    p.click('back');
    expect(p.knocks[0]!.stopped).toBe(true);
    await p.knocks[0]!.answer(null);
    expect(p.heard).toEqual(['leave']);
    expect(p.widget('address').value).toBe('play.example.com');
    // Out of a server's game that was loading already: the game is its own again, from the start.
    p.click('join');
    await p.knocks[1]!.answer(null);
    p.says({ state: 'loading', joins: 1 });
    p.click('back');
    p.says({ state: 'alone' });
    expect(p.heard.slice(-2)).toEqual(['leave', 'over']);
    expect(p.menu.open).toBe(true);
  });

  it('find the games on the network, those that fit first', () => {
    const p = page({ desktop: true });
    p.menu.show();
    p.frame();
    expect(p.heard).toEqual(['screen looks']);
    expect(p.text()).toContain('Looking for games…');
    const game = (name: string, more: Partial<OnlineGameFound> = {}): OnlineGameFound => ({ name, address: `192.168.1.7:${name.length}`, players: 1, maxPlayers: 4, locked: false, fits: true, ...more });
    p.hosting.games = [game('Old', { fits: false }), game('Cellar', { locked: true }), game('Attic', { players: 4 }), game('Yard'), game('Roof')];
    p.frame();
    expect(p.text()).toMatch(/Cellar\|password\|1\/4.*Attic\|full\|4\/4.*Yard.*Roof/);
    expect(p.text()).not.toContain('Old');
    expect(p.hosting.games).toHaveLength(GAMES_SHOWN + 1);
    p.click('moreGames');
    expect(p.text()).toContain('Old|another version of the game');
    p.click('moreGames');
    p.click('game', 0);
    // It said that it has a password: that is asked for first.
    expect(p.knocks).toEqual([]);
    p.type('password', 'x');
    p.click('enter');
    expect(p.knocks.map((k) => k.address)).toEqual(['192.168.1.7:6']);
    expect(p.heard).toContain('screen looks no more');
  });

  it('host a game with what the player chose', async () => {
    const p = page({ desktop: true });
    p.menu.show();
    p.frame();
    p.type('name', 'Ann');
    p.click('host');
    expect(p.widget('hostName').value).toBe("Ann's game");
    p.type('hostPassword', 'pea');
    p.click('playersLess');
    p.click('optionNext', 0);
    p.click('optionMore', 1);
    p.click('optionLess', 2);
    p.click('optionNext', 3);
    p.click('continue');
    p.click('moreOptions');
    p.type('optionText', 'Hello', 0);
    p.type('port', '80');
    p.click('start');
    expect(p.text()).toContain('Port: it is a whole number from 1024 to 65535');
    p.type('port', '27750');
    p.click('start');
    const chosen = { name: "Ann's game", password: 'pea', maxPlayers: 3, continue: false, options: { friendly_fire: true, rounds: 4, gravity: 0.9, weather: 'rain', greeting: 'Hello' } };
    expect(p.heard.at(-1)).toBe(`host ${JSON.stringify(chosen)} as Ann`);
    p.hosting.hosted = { state: 'failed', port: 0, message: 'The port is taken.', addresses: [] };
    p.frame();
    expect(p.text()).toContain('The port is taken.');
    p.click('moreOptions');
    // Typed over: what no number is comes back to be put right.
    p.type('option', 'many', 1);
    p.click('start');
    expect(p.text()).toContain('Rounds: it is a whole number from 1 to 9');
    p.type('option', '5', 1);
    p.hosting.hosted = null;
    p.click('start');
    expect(p.heard.at(-1)).toContain('"rounds":5');
    p.hosting.hosted = { state: 'open', port: 27750, message: '', addresses: ['192.168.1.5:27750'] };
    p.says({ joins: 1, state: 'connecting' });
    p.says({ ...IN, server: { name: "Ann's game", message: '' } });
    expect(p.text()).toContain('Others can join now: 192.168.1.5:27750');

    // What was chosen is there the next time, the password is not.
    const again = page({ desktop: true, stored: p.stored });
    again.menu.show();
    again.frame();
    expect(again.widget('name').value).toBe('Ann');
    again.click('host');
    expect(again.widget('hostPassword').value).toBe('');
    expect(again.text()).toContain('Yes');
    again.click('start');
    expect(again.heard.at(-1)).toContain('"password":"","maxPlayers":3,"continue":false,"options":{"friendly_fire":true,"rounds":5,');
  });

  it('show who plays, what goes on, and the way out', () => {
    const p = page({ desktop: true });
    p.playing('Ann');
    p.says({ ...IN, joins: 1 });
    p.playing('Ann', 'Bo');
    expect(p.text()).toContain('Bo joined');
    p.playing('Ann');
    expect(p.text()).toContain('Bo left');
    p.says({ said: { text: 'Lunch at noon', number: 1 } });
    expect(p.text()).toContain('Lunch at noon');
    p.says({ state: 'lost' });
    p.later(60_000);
    expect(p.text()).toBe('The connection is lost. Trying again…');
    p.says({ state: 'in' });
    p.menu.show();
    p.frame();
    expect(p.text()).toContain('Marbles at home|Be nice.|1 playing, 12 ms to the server and back|Ann (you)');
    p.click('leave');
    expect(p.heard.at(-1)).toBe('leave');
    p.says({ state: 'alone', server: null, ping: null });
    expect(p.heard.at(-1)).toBe('over');
    expect(p.menu.open).toBe(false);
  });

  it('say why a session ended by itself', () => {
    const p = page({ desktop: true });
    p.says({ ...IN, joins: 1 });
    p.says(ended('closed', 'The server has stopped.'));
    expect(p.heard).toContain('over');
    expect(p.text()).toContain('The server has stopped.');
    // One this machine hosts ends with its server.
    p.hosting.hosted = { state: 'open', port: 27750, message: '', addresses: [] };
    p.says({ ...IN, joins: 2, ended: null });
    expect(p.text()).toContain('This machine is on no network');
    p.hosting.hosted = null;
    p.frame();
    expect(p.heard.at(-2)).toBe('leave');
    p.says({ state: 'alone', server: null });
    expect(p.text()).toContain('The server of your game has ended.');
  });

  it('grow with a large window and stay readable in a small one', () => {
    const scale = (width: number, height: number, high: number): number => height / onlineReference([720, 720], high, { width, height })[1];
    expect(scale(1920, 1080, 300)).toBeCloseTo(1.5);
    // A phone on its side has room for a short screen as it is.
    expect(scale(844, 390, 300)).toBeCloseTo(1);
    // No room for all of it: as large as it fits, by its height or by a phone's width.
    expect(scale(800, 450, 600)).toBeCloseTo(450 / 624);
    expect(scale(390, 844, 300)).toBeLessThan(1);
    expect(scale(390, 844, 300)).toBeGreaterThan(0.8);
  });

  it('are reached from the corner of a game\'s own menu, by pointer and by keys', () => {
    const p = page();
    expect(p.menu.last({ ...NONE, down: true }).down).toBe(true);
    p.corner(true);
    expect(p.text()).toBe('Play online');
    expect(p.menu.last({ ...NONE, down: true }).down).toBe(false);
    // Picked: the confirm is its, and going back up leaves it.
    expect(p.menu.first({ ...NONE, up: true })).toEqual(NONE);
    expect(p.menu.first({ ...NONE, submit: true }).submit).toBe(true);
    p.menu.last({ ...NONE, right: true });
    expect(p.menu.first({ ...NONE, submit: true })).toEqual(NONE);
    expect(p.menu.open).toBe(true);
    p.frame();
    p.menu.first({ ...NONE, pause: true });
    expect(p.menu.open).toBe(false);
    p.frame();
    p.click('open');
    expect(p.menu.open).toBe(true);
  });
});
