/** Servers and players on one network: this machine's own, with real sockets. */
import { createSocket } from 'node:dgram';
import { afterEach, describe, expect, it } from 'vitest';

import { answerLan, lookOnLan, type LanFound, type LanGame } from './lan';

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

const GAME: LanGame = { build: 'b1', name: 'Meadow', players: 1, maxPlayers: 4, locked: false, port: 27_750 };
const until = async (is: () => boolean): Promise<void> => {
  while (!is()) await new Promise((r) => setTimeout(r, 5));
};
/** A port nobody is at. */
const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const s = createSocket('udp4');
    s.bind(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

describe('games on the local network', () => {
  it('are found with who plays at them, each once, and only those of the same game', async () => {
    const port = await freePort();
    let players = 1;
    stops.push(await answerLan(port, 'meadow', () => ({ ...GAME, players })));
    let games: readonly LanFound[] = [];
    stops.push(await lookOnLan(port, 'meadow', (g) => (games = g), { askMs: 50 }));
    let others = 0;
    stops.push(await lookOnLan(port, 'desert', () => (others += 1)));
    await until(() => games.length > 0);
    expect(games).toEqual([{ ...GAME, address: '127.0.0.1:27750' }]);
    // The next answers say who came since.
    players = 2;
    await until(() => games[0]!.players === 2);
    expect(games.length).toBe(1);
    expect(others).toBe(0);
  });

  it('are gone from the list some time after they stop answering', async () => {
    const port = await freePort();
    const stop = await answerLan(port, 'meadow', () => GAME);
    const lists: number[] = [];
    stops.push(await lookOnLan(port, 'meadow', (g) => lists.push(g.length), { askMs: 50, forgetMs: 300 }));
    await until(() => lists.length === 1);
    stop();
    await until(() => lists.length === 2);
    expect(lists).toEqual([1, 0]);
  });

  it('are told apart from what else is sent at them', async () => {
    const port = await freePort();
    stops.push(await answerLan(port, 'meadow', () => ({ ...GAME, name: 'x'.repeat(500) })));
    const stranger = createSocket('udp4');
    stops.push(() => stranger.close());
    const heard: string[] = [];
    stranger.on('message', (d) => heard.push(d.toString()));
    const send = (text: string): Promise<void> => new Promise((resolve) => stranger.send(text, port, '127.0.0.1', () => resolve()));
    for (const text of ['', 'hello', 'thirdlight-lan-1 {', 'thirdlight-lan-1 []', 'thirdlight-lan-1 {"ask":"meadow"}', 'thirdlight-lan-1 {"ask":"meadow","number":-1}', 'thirdlight-lan-1 {"ask":"desert","number":1}', `thirdlight-lan-1 {"ask":"meadow","number":1,"more":"${'x'.repeat(1200)}"}`]) await send(text);
    await send('thirdlight-lan-1 {"ask":"meadow","number":7}');
    await until(() => heard.length > 0);
    expect(heard.length).toBe(1);
    const answer = JSON.parse(heard[0]!.slice('thirdlight-lan-1 '.length)) as { number: number; name: string };
    expect([answer.number, answer.name.length]).toEqual([7, 64]);
    // Whoever asks without end gets so many answers a second and no more.
    for (let i = 0; i < 400; i += 1) await send('thirdlight-lan-1 {"ask":"meadow","number":7}');
    await new Promise((r) => setTimeout(r, 50));
    expect(heard.length).toBeLessThanOrEqual(1 + 3 * 50);
  });

  it('are read as a stranger wrote them', async () => {
    const port = await freePort();
    // A machine that answers everything, truthfully or not.
    const liar = createSocket('udp4');
    stops.push(() => liar.close());
    const told = { game: 'meadow', server: 'a', build: 'b1', name: ' A\n\u0007 game ', players: 1, max: 4, locked: true, port: 5 };
    const answers = [{ ...told, server: 'b', port: 0 }, { ...told, server: 'c', players: -1 }, { ...told, server: 'd', name: 4 }, { ...told, server: 'e'.repeat(40) }, { ...told, server: 'f', number: 1 }, told];
    liar.on('message', (d, from) => {
      const { number } = JSON.parse(d.toString().slice('thirdlight-lan-1 '.length)) as { number: number };
      for (const a of answers) liar.send(`thirdlight-lan-1 ${JSON.stringify({ number, ...a })}`, from.port, from.address);
    });
    await new Promise<void>((resolve) => void liar.bind(port, resolve));
    let games: readonly LanFound[] = [];
    stops.push(await lookOnLan(port, 'meadow', (g) => (games = g)));
    await until(() => games.length > 0);
    expect(games).toEqual([{ build: 'b1', name: 'A game', players: 1, maxPlayers: 4, locked: true, port: 5, address: '127.0.0.1:5' }]);
  });
});
