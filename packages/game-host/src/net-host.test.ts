/**
 * `NetHost`, the port that holds `ctx.net`'s links, over a transport that
 * records what it is asked (the real socket is the integration suite's):
 * every failure is an event — an endpoint without an address, a thread
 * without a transport, a send the link has no room for, a received message
 * over the limit — and the play's end closes every link.
 */
import { describe, expect, it } from 'vitest';
import { NET_MESSAGE_MAX_BYTES, NET_REASON_MAX_LENGTH, type NetEventRecord } from '@thirdlight/runtime';

import { NetHost, recordedTransport, type NetHostConfig, type NetLinkEvents, type NetTransport } from './net-host';

function fakeTransport(sendResult: 'sent' | 'full' | 'closed' = 'sent') {
  const links: { url: string; events: NetLinkEvents; sent: Uint8Array[]; closed: (number | undefined)[] }[] = [];
  const transport: NetTransport = {
    connect(url, events) {
      const l = { url, events, sent: [] as Uint8Array[], closed: [] as (number | undefined)[] };
      links.push(l);
      return { send: (d) => (l.sent.push(d), sendResult), buffered: () => 0, close: (code) => void l.closed.push(code) };
    },
  };
  return { transport, links };
}

function hostWith(transport: NetTransport | null) {
  let t = 0;
  const host = new NetHost({ addresses: { game: 'wss://game.example/s', chat: 'wss://chat.example/s' } }, transport, () => (t += 1));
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

  describe('a player-chosen endpoint', () => {
    const LONG = `p${'x'.repeat(31)}`;
    const config = (inPlay: boolean): NetHostConfig => ({ addresses: { game: 'wss://game.example/s', lobby: 'wss://lobby.example/s' }, player: ['lobby', 'typed', LONG], inPlay });
    const start = (inPlay: boolean, transport: NetTransport | null = fakeTransport().transport) => {
      let t = 0;
      const host = new NetHost(config(inPlay), transport, () => (t += 1));
      const events: NetEventRecord[] = [];
      host.bind((e) => events.push(e));
      return { host, events };
    };

    it('declares the player ids beside the addressed ones; a typed address reaches the socket parsed, the default when none is typed', () => {
      const { transport, links } = fakeTransport();
      const { host, events } = start(false, transport);
      expect(host.endpoints).toEqual(['game', 'lobby']);
      expect(host.playerEndpoints).toEqual([LONG, 'lobby', 'typed'].sort());
      host.request({ op: 'open', conn: 1, endpoint: 'typed', url: 'wss://Host.Example:443/a/../b' });
      host.request({ op: 'open', conn: 2, endpoint: 'lobby' });
      host.request({ op: 'open', conn: 3, endpoint: 'lobby', url: 'wss:example.com' });
      expect(links.map((l) => l.url)).toEqual(['wss://host.example/b', 'wss://lobby.example/s', 'wss://example.com/']);
      expect(events).toEqual([]);
    });

    it('refuses by rule, as an error and a close 1006, never at the socket: a typed address on a fixed endpoint, none at all, a failed check', () => {
      const { transport, links } = fakeTransport();
      const play = start(true, transport);
      const exp = start(false, transport);
      const cases: [ReturnType<typeof start>, string, string | undefined, string][] = [
        [play, 'game', 'wss://other.example/s', 'fixed'],
        [play, 'typed', undefined, 'none'],
        [play, 'typed', 'ws://192.168.1.20:9001/', 'scheme'],
        [play, 'typed', 'ws://game.example/', 'scheme'],
        [exp, 'typed', 'ws://localhost:9001/', 'scheme'],
        [play, 'typed', 'wss://u:p@game.example/', 'credentials'],
        [play, 'typed', 'wss://game.example/?k=1', 'query'],
        [play, 'typed', 'wss://game.example/a b', 'form'],
      ];
      let conn = 0;
      for (const [h, endpoint, url, rule] of cases) {
        const before = h.events.length;
        h.host.request({ op: 'open', conn: ++conn, endpoint, ...(url !== undefined ? { url } : {}) });
        const got = h.events.slice(before);
        expect(got.map((e) => e.k), rule).toEqual(['error', 'close']);
        expect(got[0]!.reason!.startsWith(`address refused (${rule}): `), got[0]!.reason).toBe(true);
        expect(got[1]).toMatchObject({ code: 1006 });
      }
      expect(links).toHaveLength(0);
      // Play allows a typed ws:// to this machine only.
      play.host.request({ op: 'open', conn: ++conn, endpoint: 'typed', url: 'ws://127.0.0.1:9001/x' });
      play.host.request({ op: 'open', conn: ++conn, endpoint: 'typed', url: 'ws://localhost:9001/x' });
      expect(links.map((l) => l.url)).toEqual(['ws://127.0.0.1:9001/x', 'ws://localhost:9001/x']);
    });

    it('every refusal reason fits a close reason unclipped, with the longest endpoint id', () => {
      const urls = [undefined, 'x'.repeat(600), 'wss://a.example/ x', 'not a url', 'https://a.example/', 'ws://8.8.8.8/', 'wss://u:p@a.example/', 'wss://a.example/#f'];
      const reasons: string[] = [];
      for (const inPlay of [true, false]) {
        const h = start(inPlay);
        let conn = 0;
        for (const url of urls) h.host.request({ op: 'open', conn: ++conn, endpoint: LONG, ...(url !== undefined ? { url } : {}) });
        h.host.request({ op: 'open', conn: ++conn, endpoint: 'game', url: 'wss://a.example/' });
        reasons.push(...h.events.filter((e) => e.k === 'error').map((e) => e.reason!));
      }
      expect(reasons).toHaveLength(2 * (urls.length + 1));
      for (const r of reasons) {
        expect(r.startsWith('address refused ('), r).toBe(true);
        expect(r.length, r).toBeLessThanOrEqual(NET_REASON_MAX_LENGTH);
      }
    });

    it('under a replay\'s recorded transport a refusal adds no event (the recording carries it) and opens no link', () => {
      const rec = recordedTransport();
      const { host, events } = start(true, rec);
      host.request({ op: 'open', conn: 1, endpoint: 'typed', url: 'ws://game.example/' });
      host.request({ op: 'open', conn: 2, endpoint: 'typed' });
      expect(events).toEqual([]);
      expect(rec.counts.links).toBe(0);
      host.request({ op: 'open', conn: 3, endpoint: 'typed', url: 'wss://game.example/' });
      expect(rec.counts.links).toBe(1);
    });
  });
});
