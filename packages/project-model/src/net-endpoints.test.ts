/**
 * Network endpoints as project data: which addresses an endpoint may have
 * (an export's: wss:// only; Play's: ws:// too for localhost and private
 * addresses; never a user name, a query or a fragment), and the deploy file
 * an export writes and its page reads back (a hand-edited address is the one
 * read; a ws:// one is refused).
 */
import { describe, expect, it } from 'vitest';

import type { ModelErrorV2 } from './errors';
import { canonicalNetEndpoints, isLocalNetHost, netDeployFileText, netUrlProblem, parseNetDeployFile, validateNetEndpoints } from './net-endpoints';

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
    expect(JSON.parse(text)).toEqual({ endpoints: { game: 'wss://a.example/s' } });
    expect(parseNetDeployFile(text)).toEqual({ endpoints: { game: 'wss://a.example/s' }, problems: [] });
    const edited = parseNetDeployFile(JSON.stringify({ endpoints: { game: 'wss://moved.example/s', chat: 'ws://localhost/', 'Bad Id': 'wss://x.example/' } }));
    expect(edited.endpoints).toEqual({ game: 'wss://moved.example/s' });
    expect(edited.problems).toHaveLength(2);
    expect(parseNetDeployFile('{').problems).toHaveLength(1);
    expect(parseNetDeployFile('{"endpoints": 3}').endpoints).toEqual({});
  });
});
