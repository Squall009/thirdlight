/**
 * What a recording source serves (`recordedServerEvents`): the chosen
 * connection's messages and close, timed from its open — or, for a
 * connection already open when the recording began (a tool's recording
 * after a restart keeps the game's connection), from the recording's first
 * step on the network clock.
 */
import { describe, expect, it } from 'vitest';

import { recordedServerEvents } from './net-sources';

const msg = (t: number, b: number) => ({ c: 1, k: 'message', t, d: Uint8Array.of(b) });

describe('recordedServerEvents', () => {
  it('times the events from the connection\'s open', () => {
    const r = recordedServerEvents([{ stepIndex: 3, netTime: 990, net: [{ c: 1, k: 'open', t: 1000 }] }, { stepIndex: 9, netTime: 1050, net: [msg(1040, 2)] }, { stepIndex: 12, net: [{ c: 1, k: 'close', t: 1100, code: 1000 }] }]);
    expect(r).toEqual({ ok: true, connection: 1, events: [{ at: 40, k: 'message', d: Uint8Array.of(2) }, { at: 100, k: 'close', code: 1000 }] });
  });

  it('a connection open before the recording began counts from the recording\'s first step', () => {
    const r = recordedServerEvents([{ stepIndex: 89, netTime: 5000 }, { stepIndex: 95, netTime: 5050, net: [msg(5030, 7)] }, { stepIndex: 99, netTime: 5090, net: [msg(5080, 8)] }]);
    expect(r).toEqual({ ok: true, connection: 1, events: [{ at: 30, k: 'message', d: Uint8Array.of(7) }, { at: 80, k: 'message', d: Uint8Array.of(8) }] });
  });

  it('refuses a recording with no connection, or without the one named', () => {
    expect(recordedServerEvents([{ stepIndex: 1, netTime: 5 }])).toMatchObject({ ok: false, message: 'the recording holds no network connection' });
    expect(recordedServerEvents([{ stepIndex: 1, netTime: 5, net: [msg(6, 1)] }], 2)).toMatchObject({ ok: false, message: 'connection 2 is not in the recording' });
    expect(recordedServerEvents({})).toMatchObject({ ok: false });
  });
});
