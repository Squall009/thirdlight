/**
 * Pattern j's named exception: a shipped script may name the socket
 * constructor only as the engine's transport does (`globalThis.` and the
 * name), at most once; any other use fails the export. The real bundles are
 * checked by the export suites (one each in js/main.js and js/sim-worker.js).
 */
import { describe, expect, it } from 'vitest';

import { SOCKET_TRANSPORT_FORM, socketNameProblem } from './export-content-scan';

describe('the socket transport exception', () => {
  it('passes a script without it or with the transport once, and fails any other use or a second copy', () => {
    expect(socketNameProblem('const a = 1;')).toBeNull();
    expect(socketNameProblem(`const C = ${SOCKET_TRANSPORT_FORM}; new C(u);`)).toBeNull();
    expect(socketNameProblem('new WebSocket(u)')).not.toBeNull();
    expect(socketNameProblem(`const C = ${SOCKET_TRANSPORT_FORM}; new self.WebSocket(u);`)).not.toBeNull();
    expect(socketNameProblem(`${SOCKET_TRANSPORT_FORM};${SOCKET_TRANSPORT_FORM}`)).not.toBeNull();
  });
});
