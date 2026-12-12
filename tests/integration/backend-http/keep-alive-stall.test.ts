/**
 * A real backend over loopback HTTP whose event loop is held busy past Node's default keep-alive time (5 s), as a long
 * import or compile on the main thread holds it, and a request sent on the kept socket as the loop turns again. It is
 * answered: the backend's keep-alive time is well above any client's idle hold, so its timer never closes that socket
 * under the unread request. At Node's default the request ended in ECONNRESET.
 */
import { createTestBackend } from '@thirdlight/backend/testing';
import { BACKEND_KEEP_ALIVE_MS, type Backend } from '@thirdlight/backend/services';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ORIGIN = 'http://127.0.0.1:8651';
const TOKEN = 'keep-alive-token';
const PROJECT = 'kept';

let backend: Backend;
let teardown: () => Promise<void>;

beforeAll(async () => {
  const tb = await createTestBackend({ authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8652', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Kept').ok).toBe(true);
}, 60_000);

afterAll(async () => {
  await teardown();
}, 60_000);

const query = (): Promise<Response> =>
  fetch(`http://127.0.0.1:${backend.portAuthoring}/api/v1/projects/${PROJECT}/commands`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ op: 'queryProject', projectId: PROJECT, args: {} }),
  });

/** Holds this thread (its event loop with it) for `ms`. */
const hold = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

describe('a kept connection while the event loop is held', () => {
  it('answers a request a timer sends on it once the loop was held past 5 s', async () => {
    expect(BACKEND_KEEP_ALIVE_MS).toBeGreaterThan(10_000);
    const first = await query();
    expect(first.status).toBe(200);
    // No idle-time hint: a client keeps its own (shorter) hold rather than one a second under the backend's.
    expect(first.headers.get('connection')).toBe('keep-alive');
    expect(first.headers.get('keep-alive')).toBeNull();
    await first.json();
    // A poll's timer comes due while the loop is held (a long import or compile slice); it runs in the same turn as the
    // backend's keep-alive timer, before the client's idle timer has dropped the socket, so its request reuses it.
    const next = new Promise<Response>((ok, fail) => setTimeout(() => void query().then(ok, fail), 4_000));
    hold(7_000);
    const r = await next;
    expect(r.status).toBe(200);
    expect(((await r.json()) as { revision?: unknown }).revision).toBeTypeOf('number');
  }, 60_000);
});
