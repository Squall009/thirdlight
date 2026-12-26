import type { JoinOptions, OnlineGameFound, OnlineHosted } from '@thirdlight/runtime';
import { readDesktopOnlineQuery, type DesktopOnlineState } from '@thirdlight/shared';
import { beforeEach, describe, expect, it } from 'vitest';

import { PageHosting } from './online-hosting';

const NOTHING: DesktopOnlineState = { hosted: null, games: [] };
const STARTING = { state: 'starting', port: 0, message: '', addresses: [] } as const;
const OPEN = { state: 'open', port: 27_751, message: '', addresses: ['192.168.1.4:27751'] } as const;
const game = (name: string): OnlineGameFound => ({ name, address: '192.168.1.9:27750', players: 1, maxPlayers: 4, locked: false, fits: true });

/** The questions the page asked, each answered when the test says so. */
let asked: { readonly what: unknown; readonly answer: (s: DesktopOnlineState) => Promise<void>; readonly fail: () => Promise<void> }[] = [];
let timers: { ms: number; fn: () => void }[] = [];
let heard: unknown[] = [];

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const running = { hosted: (how: OnlineHosted | null, to?: JoinOptions) => void heard.push(to === undefined ? [how?.state ?? null] : [how!.state, to]), found: (games: readonly OnlineGameFound[]) => void heard.push(games.map((g) => g.name)) };
function page(): PageHosting {
  const desktop = (query: string): Promise<DesktopOnlineState> =>
    new Promise((resolve, reject) => {
      asked.push({ what: readDesktopOnlineQuery(query), answer: (s) => (resolve(s), settle()), fail: () => (reject(new Error('gone')), settle()) });
    });
  return new PageHosting(desktop, 'b1', { after: (ms, fn) => void timers.push({ ms, fn }) });
}
const last = (): (typeof asked)[number] => asked.at(-1)!;
/** The waits so far; the last one is over. */
const passes = (): number[] => {
  const waits = timers.map((t) => t.ms);
  timers.splice(0).at(-1)?.fn();
  return waits;
};

beforeEach(() => {
  asked = [];
  timers = [];
  heard = [];
});

describe('hosting from a game\'s page', () => {
  it('starts a server, asks until it is open, and joins it with what was chosen', async () => {
    const h = page();
    h.begin(running);
    expect(last().what).toEqual({ stop: true });
    await last().answer(NOTHING);
    expect(timers).toEqual([]);
    h.host({ name: 'Ann\'s', password: 'x' }, ['Ann']);
    expect(last().what).toEqual({ host: { name: 'Ann\'s', password: 'x' } });
    expect([h.hosted?.state, heard]).toEqual(['starting', [['starting']]]);
    await last().answer({ hosted: STARTING, games: [] });
    expect(passes()).toEqual([300]);
    expect(last().what).toEqual({});
    await last().answer({ hosted: OPEN, games: [] });
    expect(heard.at(-1)).toEqual(['open', { address: '127.0.0.1:27751', password: 'x', names: ['Ann'] }]);
    // It is looked after from there on, and joined only once.
    expect(passes()).toEqual([3000]);
    await last().answer({ hosted: OPEN, games: [] });
    expect(heard).toHaveLength(2);
    h.stop();
    expect(last().what).toEqual({ stop: true });
    await last().answer(NOTHING);
    expect([h.hosted, heard.at(-1), passes()]).toEqual([null, [null], [3000]]);
  });

  it('says why none could be started, and passes over an answer that comes too late', async () => {
    const h = page();
    h.begin(running);
    h.host({});
    await last().answer({ hosted: { ...STARTING, state: 'failed', message: 'the port is taken' }, games: [] });
    expect([h.hosted?.message, heard.at(-1), timers]).toEqual(['the port is taken', ['failed'], []]);
    h.host({});
    await last().fail();
    expect(h.hosted).toMatchObject({ state: 'failed', message: 'The game around this page does not answer: gone' });
    h.host({});
    const slow = last();
    h.stop();
    await last().answer(NOTHING);
    await slow.answer({ hosted: OPEN, games: [] });
    expect([h.hosted, heard.at(-1)]).toEqual([null, [null]]);
  });

  it('looks for games as long as the game or the screen wants to know, and tells the game only what it asked for', async () => {
    const h = page();
    h.begin(running);
    h.look('screen', true);
    expect(last().what).toEqual({ look: 'b1' });
    await last().answer({ hosted: null, games: [game('Bob\'s')] });
    expect([h.games.map((g) => g.name), heard]).toEqual([['Bob\'s'], []]);
    const questions = asked.length;
    h.find(true);
    expect([asked.length, heard]).toEqual([questions, [['Bob\'s']]]);
    h.look('screen', false);
    expect(passes()).toEqual([1000]);
    // A question that is lost is asked again.
    await last().fail();
    expect(passes()).toEqual([1000]);
    await last().answer({ hosted: null, games: [game('Bob\'s'), game('Eve\'s')] });
    expect(heard.at(-1)).toEqual(['Bob\'s', 'Eve\'s']);
    h.find(false);
    expect(last().what).toEqual({ look: '' });
    await last().answer(NOTHING);
    passes();
    expect([h.games, last().what]).toEqual([[], { look: '' }]);
    h.dispose();
  });
});
