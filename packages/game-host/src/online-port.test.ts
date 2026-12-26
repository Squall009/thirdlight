import { SESSION_NOT_TRIED, type NetEventRecord } from '@thirdlight/runtime';
import { beforeEach, describe, expect, it } from 'vitest';
import type { NetLink, NetLinkEvents, NetTransport } from './net-host';
import { JoinPort, knock } from './online-port';

/** A link the test answers for. */
interface Dialed extends NetLinkEvents {
  readonly url: string;
  closed: boolean;
  room: boolean;
  readonly sent: number[][];
}

let now = 0;
let timers: { at: number; fn: () => void }[] = [];
let dialed: Dialed[] = [];
let heard: NetEventRecord[] = [];

const clock = { now: () => now, after: (ms: number, fn: () => void) => void timers.push({ at: now + ms, fn }) };
const transport: NetTransport = {
  connect(url, events): NetLink {
    if (url.includes('refused')) throw new Error('not here');
    const d: Dialed = { ...events, url, closed: false, room: true, sent: [] };
    dialed.push(d);
    return { send: (bytes) => (d.room ? (d.sent.push([...bytes]), 'sent') : 'full'), buffered: () => d.sent.length, close: () => void (d.closed = true) };
  },
};
const pass = (ms: number): void => {
  now += ms;
  for (const t of timers.filter((x) => x.at <= now)) {
    timers.splice(timers.indexOf(t), 1);
    t.fn();
  }
};
const port = (secureOnly = false, over: NetTransport | null = transport): JoinPort => {
  const p = new JoinPort(over, { port: 27_750, secureOnly }, clock);
  p.bind((e) => heard.push(e));
  return p;
};
const said = (): string[] => heard.map((e) => `${e.c} ${e.k}${e.k === 'close' ? ` ${e.code} ${e.reason}` : ''}${e.d === undefined ? '' : ` ${e.d.join(',')}`}`);

beforeEach(() => {
  now = 0;
  timers = [];
  dialed = [];
  heard = [];
});

describe('the sockets of a machine that joins servers', () => {
  it('is connected by the first way that answers', () => {
    const p = port();
    p.open(1, '192.168.1.20');
    expect(dialed.map((d) => d.url)).toEqual(['ws://192.168.1.20:27750/play']);
    dialed[0]!.open();
    pass(5000);
    expect(dialed).toHaveLength(1);
    p.send(1, Uint8Array.of(7));
    dialed[0]!.message(Uint8Array.of(8, 9));
    dialed[0]!.close(1000, 'full');
    expect(dialed[0]!.sent).toEqual([[7]]);
    expect(said()).toEqual(['1 open', '1 message 8,9', '1 close 1006 full']);
  });

  it('tries the next way at once when one fails, and says when none is left', () => {
    const p = port();
    p.open(1, 'play.example.com');
    dialed[0]!.close(1006, '');
    expect(dialed.map((d) => d.url)).toEqual(['wss://play.example.com:27750/play', 'ws://play.example.com:27750/play']);
    expect(heard).toEqual([]);
    dialed[1]!.close(1006, '');
    expect(said()).toEqual(['1 close 1006 ']);
  });

  it('tries the next way beside one that takes long, and drops the one that comes second', () => {
    const p = port();
    p.open(1, 'play.example.com');
    pass(1500);
    expect(dialed).toHaveLength(2);
    dialed[1]!.open();
    expect(dialed.map((d) => d.closed)).toEqual([true, false]);
    dialed[0]!.open();
    dialed[0]!.message(Uint8Array.of(1));
    dialed[0]!.close(1000, '');
    dialed[1]!.message(Uint8Array.of(2));
    expect(said()).toEqual(['1 open', '1 message 2']);
  });

  it('says to the player what is wrong with an address, without trying it', () => {
    port().open(1, 'my server');
    port(true).open(2, 'ws://192.168.1.20');
    port(false, null).open(3, '192.168.1.20');
    port().open(4, 'ws://refused.example.com');
    expect(dialed).toEqual([]);
    expect(said()).toEqual([
      `1 close ${SESSION_NOT_TRIED} "my server" is no address of a server.`,
      `2 close ${SESSION_NOT_TRIED} A game in the browser can only join servers with a secure address (https:// or wss://).`,
      `3 close ${SESSION_NOT_TRIED} This game can open no connections here.`,
      '4 close 1006 ',
    ]);
  });

  it('gives a connection up that has no room for a message, and reports nothing of one that was closed here', () => {
    const p = port();
    p.open(1, 'wss://play.example.com');
    dialed[0]!.open();
    dialed[0]!.room = false;
    p.send(1, Uint8Array.of(1));
    expect(dialed[0]!.closed).toBe(true);
    p.open(2, 'play.example.com');
    p.close(2);
    expect(dialed[1]!.closed).toBe(true);
    dialed[1]!.open();
    dialed[1]!.close(1006, '');
    pass(5000);
    expect(dialed).toHaveLength(2);
    p.open(3, 'wss://play.example.com');
    p.dispose();
    expect(dialed[2]!.closed).toBe(true);
    expect(said()).toEqual(['1 open', '1 close 1006 ']);
  });
});

describe('asking whether a server is at an address', () => {
  const ask = (address: string): ReturnType<typeof knock> => knock(transport, address, { port: 27_750, secureOnly: false }, clock);

  it('hangs up as soon as one answers', async () => {
    const { answer } = ask('192.168.1.20');
    dialed[0]!.open();
    expect(await answer).toBeNull();
    expect(dialed[0]!.closed).toBe(true);
    pass(20_000);
    expect(dialed).toHaveLength(1);
  });

  it('says why none does: a wrong address, a refusal, or nobody in ten seconds', async () => {
    expect(await ask('my server').answer).toBe('"my server" is no address of a server.');
    const refused = ask('192.168.1.20');
    dialed[0]!.close(1006, '');
    dialed[1]!.close(1006, '');
    expect(await refused.answer).toBe('No server answers there.');
    const silent = ask('192.168.1.21');
    pass(9_000);
    pass(1_000);
    expect(await silent.answer).toBe('No server answers there.');
    expect(dialed.map((d) => d.closed)).toEqual([false, false, true, true]);
  });

  it('is left at once when nobody waits for it', () => {
    const k = ask('wss://play.example.com');
    k.stop();
    expect(dialed[0]!.closed).toBe(true);
    dialed[0]!.open();
    expect(dialed).toHaveLength(1);
  });
});
