/**
 * `NetHost`, the port that holds `ctx.net`'s links, over a transport that
 * records what it is asked (the real socket is the integration suite's):
 * every failure is an event — an endpoint without an address, a thread
 * without a transport, a send the link has no room for, a received message
 * over the limit — and the play's end closes every link.
 */
import { describe, expect, it } from 'vitest';
import { NET_MESSAGE_MAX_BYTES, type NetEventRecord } from '@thirdlight/runtime';

import { NetHost, type NetLinkEvents, type NetTransport } from './net-host';

function fakeTransport(sendResult: 'sent' | 'full' | 'closed' = 'sent') {
  const links: { url: string; events: NetLinkEvents; sent: Uint8Array[]; closed: (number | undefined)[] }[] = [];
  const transport: NetTransport = {
    connect(url, events) {
      const l = { url, events, sent: [] as Uint8Array[], closed: [] as (number | undefined)[] };
      links.push(l);
      return { send: (d) => (l.sent.push(d), sendResult), close: (code) => void l.closed.push(code) };
    },
  };
  return { transport, links };
}

function hostWith(transport: NetTransport | null) {
  let t = 0;
  const host = new NetHost({ game: 'wss://game.example/s', chat: 'wss://chat.example/s' }, transport, () => (t += 1));
  const events: NetEventRecord[] = [];
  host.bind((e) => events.push(e));
  return { host, events };
}

describe('NetHost', () => {
  it('declares its endpoints, opens each by its address, and reports the link\'s events in arrival order with their times', () => {
    const { transport, links } = fakeTransport();
    const { host, events } = hostWith(transport);
    expect(host.endpoints).toEqual(['chat', 'game']);
    host.request({ op: 'open', conn: 1, endpoint: 'game' });
    host.request({ op: 'open', conn: 2, endpoint: 'chat' });
    expect(links.map((l) => l.url)).toEqual(['wss://game.example/s', 'wss://chat.example/s']);
    links[1]!.events.open();
    links[0]!.events.open();
    links[0]!.events.message(new Uint8Array([1, 2]));
    host.request({ op: 'send', conn: 1, data: new Uint8Array([9]), secret: false });
    expect(links[0]!.sent.map((d) => d.length)).toEqual([1]);
    links[0]!.events.close(4000, 'bye');
    // After its close nothing more is reported for it, and a late send goes nowhere.
    links[0]!.events.message(new Uint8Array([3]));
    host.request({ op: 'send', conn: 1, data: new Uint8Array([9]), secret: false });
    expect(events.map((e) => `${e.c}:${e.k}:${e.t}`)).toEqual(['2:open:1', '1:open:2', '1:message:3', '1:close:4']);
    expect(events[3]).toMatchObject({ code: 4000, reason: 'bye' });
    expect(host.open).toBe(1);
    host.dispose();
    expect(links[1]!.closed).toEqual([1000]);
    expect(host.open).toBe(0);
  });

  it('an endpoint without an address and a thread without a transport are an error and a close, never an exception', () => {
    const { transport } = fakeTransport();
    const a = hostWith(transport);
    a.host.request({ op: 'open', conn: 1, endpoint: 'missing' });
    expect(a.events.map((e) => e.k)).toEqual(['error', 'close']);
    expect(a.events[1]).toMatchObject({ code: 1006 });
    const b = hostWith(null);
    b.host.request({ op: 'open', conn: 1, endpoint: 'game' });
    expect(b.events.map((e) => e.k)).toEqual(['error', 'close']);
  });

  it('a send the link has no room for is reported as an overflow; a received message over the limit is an error and closes the link', () => {
    const { transport, links } = fakeTransport('full');
    const { host, events } = hostWith(transport);
    host.request({ op: 'open', conn: 1, endpoint: 'game' });
    links[0]!.events.open();
    host.request({ op: 'send', conn: 1, data: new Uint8Array(8), secret: false });
    expect(events[1]).toMatchObject({ k: 'error' });
    expect(events[1]!.reason).toMatch(/^overflow/);
    links[0]!.events.message(new Uint8Array(NET_MESSAGE_MAX_BYTES + 1));
    expect(events[2]).toMatchObject({ k: 'error' });
    expect(links[0]!.closed).toEqual([1009]);
  });
});
