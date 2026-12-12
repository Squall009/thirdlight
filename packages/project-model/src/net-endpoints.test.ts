/**
 * Network endpoints as project data: which addresses an endpoint may have
 * (an export's: wss:// only; Play's: ws:// too for localhost and private
 * addresses; never a user name, a query or a fragment), and the deploy file
 * an export writes and its page reads back (a hand-edited address is the one
 * read; a ws:// one is refused).
 */
import { describe, expect, it } from 'vitest';

import type { ModelErrorV2 } from './errors';
import { canonicalNetEndpoints, isLocalNetHost, netDeployFileText, netPlayerUrlProblem, netUrlProblem, parseNetDeployFile, validateNetEndpoints } from './net-endpoints';

const errorsOf = (v: unknown): ModelErrorV2[] => {
  const errors: ModelErrorV2[] = [];
  validateNetEndpoints(v, '/netEndpoints', errors);
  return errors;
};

describe('network endpoints', () => {
  it('an export address is wss:// without credentials, query or fragment; Play may use ws:// on this machine or a private network', () => {
    expect(netUrlProblem('wss://game.example.com/socket', false)).toBeNull();
    for (const bad of ['ws://game.example.com/', 'https://game.example.com/', 'wss://u:p@game.example.com/', 'wss://game.example.com/?token=1', 'wss://game.example.com/#x', 'wss://game.example.com/a b', '', 'x'.repeat(600)]) {
      expect(netUrlProblem(bad, false)).not.toBeNull();
    }
    expect(netUrlProblem('ws://localhost:9001/', false)).not.toBeNull();
    for (const local of ['ws://localhost:9001/', 'ws://127.0.0.1:9001/', 'ws://10.1.2.3/', 'ws://172.20.0.1/', 'ws://192.168.1.10/', 'ws://[::1]:9001/']) expect(netUrlProblem(local, true)).toBeNull();
    expect(netUrlProblem('ws://172.32.0.1/', true)).not.toBeNull();
    expect(netUrlProblem('ws://8.8.8.8/', true)).not.toBeNull();
    expect(isLocalNetHost('dev.localhost')).toBe(true);
  });

  it('validates the list: unique ids, known fields; canonical in id order, field by field', () => {
    expect(errorsOf([{ id: 'game', url: 'wss://a.example/s', playUrl: 'ws://localhost:9001/s' }, { id: 'chat', url: 'wss://b.example/s' }])).toEqual([]);
    expect(errorsOf([{ id: 'game', url: 'wss://a.example/s' }, { id: 'game', url: 'wss://b.example/s' }]).map((e) => e.code)).toEqual(['id_duplicate']);
    expect(errorsOf([{ id: 'Game', url: 'wss://a.example/s' }])).toHaveLength(1);
    expect(errorsOf([{ id: 'game', url: 'wss://a.example/s', extra: 1 }])).toHaveLength(1);
    expect(errorsOf([{ id: 'game', url: 'ws://localhost/s' }])).toHaveLength(1);
    expect(errorsOf({})).toHaveLength(1);
    const canon = canonicalNetEndpoints([{ url: 'wss://b.example/s', id: 'zeta' }, { playUrl: 'ws://localhost/', id: 'alpha', url: 'wss://a.example/s' }]);
    expect(JSON.stringify(canon)).toBe('[{"id":"alpha","url":"wss://a.example/s","playUrl":"ws://localhost/"},{"id":"zeta","url":"wss://b.example/s"}]');
  });

  it('the deploy file holds the export addresses; a hand-edited address is the one read, a ws:// or malformed entry is refused with a line', () => {
    const text = netDeployFileText([{ id: 'game', url: 'wss://a.example/s', playUrl: 'ws://localhost:9001/' }]);
    expect(JSON.parse(text)).toEqual({ endpoints: { game: 'wss://a.example/s' }, player: [] });
    expect(parseNetDeployFile(text)).toEqual({ endpoints: { game: 'wss://a.example/s' }, player: [], problems: [] });
    const edited = parseNetDeployFile(JSON.stringify({ endpoints: { game: 'wss://moved.example/s', chat: 'ws://localhost/', 'Bad Id': 'wss://x.example/' }, player: [] }));
    expect(edited.endpoints).toEqual({ game: 'wss://moved.example/s' });
    expect(edited.problems).toHaveLength(2);
    expect(parseNetDeployFile('{').problems).toHaveLength(1);
    expect(parseNetDeployFile('{"endpoints": 3}').endpoints).toEqual({});
  });

  it('a player-chosen endpoint: url optional (a default), address only "player", canonical keeps it; a fixed one still needs url', () => {
    expect(errorsOf([{ id: 'lobby', address: 'player' }, { id: 'game', url: 'wss://a.example/s', address: 'player' }, { id: 'lan', playUrl: 'ws://192.168.1.5:9001/', address: 'player' }])).toEqual([]);
    expect(errorsOf([{ id: 'game' }]).map((e) => e.path)).toEqual(['/netEndpoints/0/url']);
    expect(errorsOf([{ id: 'game', url: 'wss://a.example/s', address: 'any' }]).map((e) => `${e.code}:${e.path}`)).toEqual(['field_value:/netEndpoints/0/address']);
    // A default still follows the rules.
    expect(errorsOf([{ id: 'game', url: 'ws://a.example/s', address: 'player' }])).toHaveLength(1);
    const canon = canonicalNetEndpoints([{ id: 'b', address: 'player' }, { address: 'player', url: 'wss://a.example/s', id: 'a' }]);
    expect(JSON.stringify(canon)).toBe('[{"id":"a","url":"wss://a.example/s","address":"player"},{"id":"b","address":"player"}]');
  });

  it('a typed address is checked by rule: wss:// anywhere; ws:// only to localhost or 127.0.0.1 in Play; credentials and queries refused', () => {
    const rules = (url: unknown, inPlay: boolean): string => netPlayerUrlProblem(url, inPlay)?.rule ?? 'ok';
    const cases: [unknown, boolean, string][] = [
      ['wss://game.example.com/socket', false, 'ok'],
      ['wss://game.example.com/socket', true, 'ok'],
      ['wss://203.0.113.7:4443/', false, 'ok'],
      ['wss:game.example.com', false, 'ok'],
      ['ws://game.example.com/', true, 'scheme'],
      ['ws://game.example.com/', false, 'scheme'],
      ['ws://localhost:9001/', true, 'ok'],
      ['ws://127.0.0.1:9001/', true, 'ok'],
      ['ws://localhost:9001/', false, 'scheme'],
      ['ws://192.168.1.10:9001/', true, 'scheme'],
      ['ws://10.0.0.2/', true, 'scheme'],
      ['ws://[::1]:9001/', true, 'scheme'],
      ['ws://dev.localhost/', true, 'scheme'],
      ['https://game.example.com/', false, 'scheme'],
      ['wss://u:p@game.example.com/', false, 'credentials'],
      ['wss://u@game.example.com/', true, 'credentials'],
      ['wss://game.example.com/?t=1', false, 'query'],
      ['wss://game.example.com/#x', true, 'query'],
      ['wss://game.example.com/a b', false, 'form'],
      ["wss://game.example.com/'", false, 'form'],
      ['wss://game.example.com/;x', false, 'form'],
      ['wss://game.example.com\\x', false, 'form'],
      ['', false, 'form'],
      ['x'.repeat(600), false, 'form'],
      [42, true, 'form'],
      ['not a url', false, 'form'],
    ];
    expect(cases.map(([u, p]) => rules(u, p))).toEqual(cases.map((c) => c[2]));
    const count = (rule: string): number => cases.filter((c) => c[2] === rule).length;
    expect([count('ok'), count('scheme'), count('credentials'), count('query'), count('form')]).toEqual([6, 8, 2, 2, 8]);
    // The declared rules share the body: a declared Play address may still be a LAN ws:// one.
    expect(netUrlProblem('ws://192.168.1.10:9001/', true)).toBeNull();
    expect(netUrlProblem('wss://u@game.example.com/', false)).toBe(netPlayerUrlProblem('wss://u@game.example.com/', false)!.text);
  });

  it('the deploy file lists the player-chosen ids (a default only when there is one); a "player" list that is not one is said', () => {
    const text = netDeployFileText([{ id: 'lobby', address: 'player' }, { id: 'game', url: 'wss://a.example/s', address: 'player' }, { id: 'chat', url: 'wss://c.example/s', playUrl: 'ws://localhost/' }]);
    expect(JSON.parse(text)).toEqual({ endpoints: { chat: 'wss://c.example/s', game: 'wss://a.example/s' }, player: ['game', 'lobby'] });
    expect(parseNetDeployFile(text)).toEqual({ endpoints: { chat: 'wss://c.example/s', game: 'wss://a.example/s' }, player: ['game', 'lobby'], problems: [] });
    const bad = parseNetDeployFile(JSON.stringify({ endpoints: {}, player: ['ok', 'Bad Id', 3, 'ok'] }));
    expect(bad.player).toEqual(['ok']);
    expect(bad.problems).toHaveLength(2);
    expect(parseNetDeployFile(JSON.stringify({ endpoints: {} })).problems).toHaveLength(1);
  });
});
