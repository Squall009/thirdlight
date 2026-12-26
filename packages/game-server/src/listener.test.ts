/** The port against real sockets: what a stranger may do at it, and what the game hears of them. */
import { request } from 'node:http';

import type { NetEventRecord } from '@thirdlight/runtime';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import { countedAddress, Listener, type ListenerOptions } from './listener';

let open: Listener[] = [];
afterEach(async () => {
  await Promise.all(open.map((l) => l.stop()));
  open = [];
});

async function listening(more: Partial<ListenerOptions> = {}): Promise<{ l: Listener; heard: NetEventRecord[]; lines: string[]; url: string }> {
  const lines: string[] = [];
  const l = new Listener({ port: 0, address: '127.0.0.1', maxPlayers: 2, log: (line) => lines.push(line), ...more });
  open.push(l);
  const heard: NetEventRecord[] = [];
  l.bind((e) => heard.push(e));
  await l.listen();
  return { l, heard, lines, url: `ws://127.0.0.1:${l.port}` };
}

/** The next time something happens, with what it brings. */
const once = (on: { once(event: string, listener: (...args: unknown[]) => void): unknown }, event: string): Promise<unknown[]> => new Promise((resolve) => void on.once(event, (...args) => resolve(args)));
const until = async (is: () => boolean): Promise<void> => {
  while (!is()) await new Promise((r) => setTimeout(r, 2));
};
/** A socket, once it is open, or the status it was turned away with (`from`: whose it is, as a web server in front would say). */
const dial = (url: string, from?: string): Promise<WebSocket | number> =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(url, from === undefined ? {} : { headers: { 'x-forwarded-for': `10.9.9.9, ${from}` } });
    ws.on('open', () => resolve(ws));
    ws.on('unexpected-response', (_req, res) => {
      resolve(res.statusCode ?? 0);
      ws.terminate();
    });
    ws.on('error', reject);
  });

describe('the port players come in by', () => {
  it('carries whole messages both ways and says who comes and goes', async () => {
    const { l, heard, url } = await listening();
    let knocks = 0;
    l.knocked = () => void (knocks += 1);
    const ws = (await dial(`${url}/play`)) as WebSocket;
    const got: number[][] = [];
    ws.on('message', (data: Buffer) => got.push([...data]));
    ws.send(Uint8Array.of(1, 2, 3));
    await until(() => heard.length === 2);
    expect(heard.map((e) => [e.c, e.k, e.d === undefined ? null : [...e.d]])).toEqual([[1, 'open', null], [1, 'message', [1, 2, 3]]]);
    expect([knocks, l.addressOf(1), l.addressOf(2)]).toEqual([1, '', undefined]);
    l.send(1, Uint8Array.of(9));
    await until(() => got.length === 1);
    expect(got).toEqual([[9]]);
    // The game lets go of it: it hears no more of it.
    const closed = once(ws, 'close');
    l.close(1, 1000, 'kicked');
    const [code, reason] = (await closed) as [number, Buffer];
    expect([code, reason.toString()]).toEqual([1000, 'kicked']);
    const other = (await dial(`${url}/`)) as WebSocket;
    other.close();
    await until(() => heard.length === 4);
    expect(heard.slice(2).map((e) => [e.c, e.k])).toEqual([[2, 'open'], [2, 'close']]);
  });

  it('closes a connection that says something else than messages, or too much', async () => {
    const { heard, lines, url } = await listening();
    const text = (await dial(`${url}/play`)) as WebSocket;
    text.send('hello');
    await once(text, 'close');
    const flood = (await dial(`${url}/play`)) as WebSocket;
    flood.on('error', () => undefined);
    for (let i = 0; i < 12; i += 1) flood.send(new Uint8Array(1024 * 1024));
    await once(flood, 'close');
    const big = (await dial(`${url}/play`)) as WebSocket;
    big.on('error', () => undefined);
    big.send(new Uint8Array(1024 * 1024 + 1));
    await once(big, 'close');
    await until(() => heard.filter((e) => e.k === 'close').length === 3);
    // Eight messages of a megabyte at once are let through, no more.
    expect(heard.filter((e) => e.k === 'message').length).toBe(8);
    expect(lines).toEqual(['a connection from this machine was closed: it speaks another language', 'a connection from this machine was closed: it sent too much']);
  });

  it('turns away who it has no room for, who comes to another door and who is banned', async () => {
    const { l, url } = await listening({ maxPlayers: 1 });
    expect(await dial(`${url}/elsewhere`)).toBe(404);
    const all = await Promise.all(Array.from({ length: 33 }, () => dial(`${url}/play`)));
    expect(all.filter((x) => typeof x === 'number')).toEqual([]);
    expect(await dial(`${url}/play`)).toBe(503);
    // Gone from the game is not gone from the machine: the place is free once the socket is closed.
    l.close(1);
    await until(() => (all[0] as WebSocket).readyState === WebSocket.CLOSED);
    expect(typeof (await dial(`${url}/play`))).toBe('object');
  });

  it('bounds what one address may try, and nobody at this machine', async () => {
    const { l, heard, url } = await listening({ maxPlayers: 200 });
    const came = (): number => heard.filter((e) => e.k === 'open').length;
    const [stranger, other] = ['203.0.113.9', '203.0.113.10'];
    // Ten wrong passwords, and the door stays shut for a while: for them alone.
    for (let i = 0; i < 10; i += 1) {
      await dial(`${url}/play`, stranger);
      l.close(came(), 1000, 'password');
    }
    expect(await dial(`${url}/play`, stranger)).toBe(429);
    expect(typeof (await dial(`${url}/play`, other))).toBe('object');
    expect(l.addressOf(came())).toBe(other);
    l.ban(other);
    expect(await dial(`${url}/play`, other)).toBe(403);
    // Whoever comes and goes sixty times a minute is no player.
    const often = await Promise.all(Array.from({ length: 61 }, () => dial(`${url}/play`, '2001:db8::1')));
    expect(often.filter((x) => typeof x === 'number')).toEqual([429]);
    l.ban('');
    for (let i = 0; i < 12; i += 1) {
      await dial(`${url}/play`);
      l.close(came(), 1000, 'password');
    }
    expect(typeof (await dial(`${url}/play`))).toBe('object');
  });

  it('answers plain requests with the web version, or says what it is', async () => {
    const { l } = await listening();
    const plain = await fetch(`http://127.0.0.1:${l.port}/`);
    expect([plain.status, await plain.text()]).toEqual([404, "A game's server. Join it from the game.\n"]);
    const { l: web } = await listening({
      web: async (req, res) => {
        if (req.url === '/broken') throw new Error('gone');
        res.end(`page ${req.url}`);
      },
    });
    expect(await (await fetch(`http://127.0.0.1:${web.port}/index.html`)).text()).toBe('page /index.html');
    await expect(fetch(`http://127.0.0.1:${web.port}/broken`)).rejects.toThrow();
  });

  it('says in plain words why the port cannot be opened', async () => {
    const { l } = await listening();
    const second = new Listener({ port: l.port, address: '127.0.0.1', maxPlayers: 1, log: () => undefined });
    await expect(second.listen()).rejects.toThrow(`port ${l.port} is taken: this server runs already, or another program uses the port. Choose another one in the settings (network, port).`);
    const elsewhere = new Listener({ port: 0, address: '192.0.2.1', maxPlayers: 1, log: () => undefined });
    await expect(elsewhere.listen()).rejects.toThrow('this machine has no address 192.0.2.1 (settings: network, address)');
  });

  it('stops with somebody on the line, and with somebody who does not hang up', async () => {
    const { l, url } = await listening();
    const ws = (await dial(`${url}/play`)) as WebSocket;
    const closed = once(ws, 'close');
    // Somebody who began to say something and never ends.
    const slow = request({ port: l.port, host: '127.0.0.1', method: 'POST', headers: { 'content-length': '10' } });
    slow.on('error', () => undefined);
    slow.flushHeaders();
    await once(slow, 'response');
    const gone = once(slow, 'close');
    l.send(1, Uint8Array.of(7));
    const last = once(ws, 'message');
    await l.stop();
    expect([...((await last)[0] as Buffer)]).toEqual([7]);
    expect((await closed)[0]).toBe(1001);
    await gone;
  });

  it('counts addresses by who has them', () => {
    expect(['127.0.0.1', '::1', '::ffff:127.0.0.1'].map(countedAddress)).toEqual(['', '', '']);
    expect(countedAddress('::ffff:203.0.113.9')).toBe('203.0.113.9');
    // Everybody has a whole network of IPv6 addresses to themselves.
    expect(countedAddress('2001:db8:0:7:1:2:3:4')).toBe(countedAddress('2001:DB8::7:9:9:9:9'));
    expect(countedAddress('2001:db8:0:8::1')).not.toBe(countedAddress('2001:db8:0:7::1'));
    expect(countedAddress('fe80::1%eth0')).toBe('fe80:0:0:0');
  });
});
