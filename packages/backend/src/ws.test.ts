/**
 * The WS channel:
 * upgrade auth (single-use wsToken), `attached`, heartbeat, frame bounds,
 * the protocol-error tolerance (10/60 s), `mutation.applied` delivery,
 * the caller binding (`session_required`), the duplicate-retry replay, and a
 * close that a client which never answers its close frame cannot hold up.
 */
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { request, type IncomingMessage } from 'node:http';
import { join } from 'node:path';

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import {
  api,
  AUTHORING_ORIGIN,
  connectWs,
  establish,
  mkRequestId,
  mkSessionId,
  sleep,
  startBackend,
  upgrade,
  type TestBackend,
} from './test-helpers';
import { createTestBackend } from './testing';
import { WS_CLOSE_GRACE_MS } from './ws-channel';

describe('WS upgrade + session channel', () => {
  let tb: TestBackend;
  const sid = mkSessionId();
  let est: Awaited<ReturnType<typeof establish>>;

  beforeAll(async () => {
    tb = await startBackend({ timeouts: { silentDropSeconds: 3 } });
    est = await establish(tb, sid);
  });
  afterAll(async () => {
    await tb.teardown();
  });

  it('a valid wsToken upgrades; the server sends `attached` { connId, revision }', async () => {
    const ws = await upgrade(tb, sid, est.wsToken);
    try {
      const attached = (await ws.waitFor((m) => (m as { type?: string }).type === 'attached')) as Record<string, unknown>;
      expect(attached.connId).toBe(est.connId);
      expect(attached.revision).toBe(0);
    } finally {
      ws.close();
    }
  });

  it('a replayed wsToken ⇒ close 1008 `ws_token_replayed`', async () => {
    // The token from `est` was consumed by the previous test's upgrade; a
    // fresh establish issues a new token, then both upgrades race:
    const e2 = await establish(tb, sid); // re-attach ⇒ new connId + token
    const ws = await upgrade(tb, sid, e2.wsToken);
    const first = ws.waitFor((m) => (m as { type?: string }).type === 'attached');
    await first;
    const second = await upgrade(tb, sid, e2.wsToken);
    const close = await second.closed;
    expect(close.code).toBe(1008);
    expect(close.reason).toBe('ws_token_replayed');
    ws.close();
  });

  it('an expired wsToken ⇒ close 1008 `ws_token_invalid`', async () => {
    const tb2 = await startBackend({ timeouts: { wsTokenTtlSeconds: 1 } });
    try {
      const s2 = mkSessionId();
      const e = await establish(tb2, s2);
      // The backend's clock (Date.now) moved past the token's one-second life; the sockets and timers stay real.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() + 1100);
      const ws = await upgrade(tb2, s2, e.wsToken);
      const close = await ws.closed;
      expect(close.code).toBe(1008);
      expect(close.reason).toBe('ws_token_invalid');
    } finally {
      vi.useRealTimers();
      await tb2.teardown();
    }
  });

  it('a wsToken bound to another session ⇒ close 1008 `session_not_found`', async () => {
    // The token is bound to `sid`; presenting it with a *different* query
    // sessionId ⇒ the token's binding does not match the query.
    const e = await establish(tb, sid);
    const other = mkSessionId();
    const ws = await upgrade(tb, other, e.wsToken);
    const close = await ws.closed;
    expect(close.code).toBe(1008);
    expect(close.reason).toBe('session_not_found');
  });

  it('a re-attach closes the still-open old connection (1000 `detached`)', async () => {
    const e1 = await establish(tb, sid);
    const old = await upgrade(tb, sid, e1.wsToken);
    await old.waitFor((m) => (m as { type?: string }).type === 'attached');
    const e2 = await establish(tb, sid); // re-attach over HTTP
    const fresh = await upgrade(tb, sid, e2.wsToken);
    await fresh.waitFor((m) => (m as { type?: string }).type === 'attached');
    const close = await old.closed;
    expect(close.code).toBe(1000);
    expect(close.reason).toBe('detached');
    fresh.close();
  });

  it('an off-list Origin on the upgrade ⇒ close 1008 `bad_origin`', async () => {
    const e = await establish(tb, sid);
    const ws = await upgrade(tb, sid, e.wsToken, 'http://evil.example');
    const close = await ws.closed;
    expect(close.code).toBe(1008);
    expect(close.reason).toBe('bad_origin');
  });

  it('ping ⇒ pong', async () => {
    const e = await establish(tb, sid);
    const ws = await upgrade(tb, sid, e.wsToken);
    try {
      await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
      const pong = ws.waitFor((m) => (m as { type?: string }).type === 'pong');
      ws.send({ type: 'ping' });
      await expect(pong).resolves.toMatchObject({ type: 'pong' });
    } finally {
      ws.close();
    }
  });

  it('a connection silent for the silent-drop window is closed (1000 `heartbeat_timeout`)', async () => {
    const e = await establish(tb, sid);
    const ws = await upgrade(tb, sid, e.wsToken, undefined, false);
    await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
    const close = await ws.closed;
    expect(close.code).toBe(1000);
    expect(close.reason).toBe('heartbeat_timeout');
  }, 15000);

  it('an unknown event type ⇒ `error` `unknown_event`; the connection survives', async () => {
    const e = await establish(tb, sid);
    const ws = await upgrade(tb, sid, e.wsToken);
    try {
      await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
      const err = ws.waitFor((m) => (m as { type?: string }).type === 'error');
      ws.send({ type: 'teleport' });
      await expect(err).resolves.toMatchObject({ type: 'error', code: 'unknown_event' });
      // the connection survives: a ping still gets a pong
      const pong = ws.waitFor((m) => (m as { type?: string }).type === 'pong');
      ws.send({ type: 'ping' });
      await expect(pong).resolves.toMatchObject({ type: 'pong' });
    } finally {
      ws.close();
    }
  });

  it('a malformed frame ⇒ `error` `protocol_error`; the connection survives', async () => {
    const e = await establish(tb, sid);
    const ws = await upgrade(tb, sid, e.wsToken);
    try {
      await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
      const err = ws.waitFor((m) => (m as { type?: string }).type === 'error');
      ws.ws.send('not json');
      await expect(err).resolves.toMatchObject({ type: 'error', code: 'protocol_error' });
    } finally {
      ws.close();
    }
  });

  it('10 protocol errors within 60 s ⇒ close 1008 `protocol_error`', async () => {
    const e = await establish(tb, sid);
    const ws = await upgrade(tb, sid, e.wsToken);
    await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
    for (let i = 0; i < 10; i += 1) {
      ws.ws.send('oops');
    }
    const close = await ws.closed;
    expect(close.code).toBe(1008);
    expect(close.reason).toBe('protocol_error');
  }, 15000);

  it('a frame over 64 KiB (non-screenshot.ack) ⇒ close 1009 `frame_too_big`', async () => {
    const e = await establish(tb, sid);
    const ws = await upgrade(tb, sid, e.wsToken);
    await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
    const big = JSON.stringify({ type: 'ping', pad: 'x'.repeat(64 * 1024) });
    ws.ws.send(big);
    const close = await ws.closed;
    expect(close.code).toBe(1009);
    expect(close.reason).toBe('frame_too_big');
  });

  it('the server log contains no query strings (the wsToken travel rule)', async () => {
    const all = tb.backend._test.startupLog.map((l) => l.message).join('\n');
    expect(all).not.toMatch(/wsToken=/);
    expect(all).not.toMatch(/wst?_[0-9a-f]{8,}/);
    // no token values from this suite may appear
    expect(all).not.toContain(est.wsToken);
  });
});

describe('commands over HTTP + mutation.applied', () => {
  let tb: TestBackend;
  const sid = mkSessionId();
  let ws: Awaited<ReturnType<typeof connectWs>>;
  let est: Awaited<ReturnType<typeof establish>>;

  beforeAll(async () => {
    tb = await startBackend();
    est = await establish(tb, sid);
    ws = await upgrade(tb, sid, est.wsToken);
    await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
  });
  afterAll(async () => {
    ws.close();
    await tb.teardown();
  });

  it('an mcp-origin command applies; the registered browser receives mutation.applied', async () => {
    const requestId = mkRequestId();
    const applied = ws.waitFor((m) => (m as { type?: string }).type === 'mutation.applied');
    const r = await api(`${tb.authUrl}/api/v1/projects/demo-0001/commands`, {
      body: {
        op: 'createEntity',
        projectId: 'demo-0001',
        requestId,
        expectedRevision: 0,
        args: { sceneId: 'scene-main', kind: 'box', parentId: null, name: 'box1' },
        origin: { kind: 'mcp', clientId: 'harness' },
      },
      token: tb.authToken,
      origin: null, // a non-browser caller
    });
    expect(r.status).toBe(200);
    const j = r.json as Record<string, unknown>;
    expect(j.ok).toBe(true);
    expect(j.revision).toBe(1);
    expect(j.duplicated).toBe(false);
    const ev = (await applied) as Record<string, unknown>;
    expect(ev.requestId).toBe(requestId);
    expect(ev.revision).toBe(1);
    expect(ev.origin).toEqual({ kind: 'mcp', clientId: 'harness' });
    expect(typeof ev.change).toBe('object');
  });

  it("another client's refused command reaches the registered browser as a problem naming the op (no_change aside)", async () => {
    const added = ws.waitFor((m) => (m as { type?: string }).type === 'problems.added');
    const r = await api(`${tb.authUrl}/api/v1/projects/demo-0001/commands`, {
      body: { op: 'updateEntity', projectId: 'demo-0001', requestId: mkRequestId(), expectedRevision: 1, args: { entityId: 'cam-main', parentId: 'no-such-entity' }, origin: { kind: 'mcp', clientId: 'harness' } },
      token: tb.authToken,
      origin: null,
    });
    expect((r.json as { ok?: boolean }).ok).toBe(false);
    const ev = (await added) as { problem: { source: string; code: string; message: string } };
    expect(ev.problem.source).toBe('command');
    expect(ev.problem.code).toBe((r.json as { error: { code: string } }).error.code);
    expect(ev.problem.message).toMatch(/^updateEntity: /);
  });

  it("the browser's selection is what the session list reports (what tl_inspect target selection reads)", async () => {
    ws.send({ type: 'selection.changed', entityIds: ['cam-main', 'box-0001'] });
    const listed = async (): Promise<string[] | undefined> => {
      const res = await fetch(`${tb.authUrl}/api/v1/sessions?projectId=demo-0001`, { headers: { authorization: `Bearer ${tb.authToken}` } });
      const body = (await res.json()) as { sessions: Array<{ sessionId: string; connected: boolean; selection?: string[] }> };
      return body.sessions.find((x) => x.sessionId === sid && x.connected)?.selection;
    };
    await expect.poll(listed).toEqual(['cam-main', 'box-0001']);
    ws.send({ type: 'selection.changed', entityIds: [] });
    await expect.poll(listed).toEqual([]);
  });

  it('a browser-origin command with no registered session ⇒ 403 session_required', async () => {
    // Use a second project (no session established for it) with an
    // authoring token scoped to it.
    const tb2 = await startBackend({
      tokens: [{ token: 'p2-auth', scope: 'authoring:proj-b2' }],
      projectId: 'proj-b2',
    });
    try {
      const r = await api(`${tb2.authUrl}/api/v1/projects/proj-b2/commands`, {
        body: {
          op: 'queryProject',
          projectId: 'proj-b2',
          requestId: mkRequestId(),
          origin: { kind: 'browser', clientId: 'stray' },
        },
        token: 'p2-auth',
        origin: null,
      });
      expect(r.status).toBe(403);
      expect((r.json as { error: { code: string } }).error.code).toBe('session_required');
    } finally {
      await tb2.teardown();
    }
  });

  it('a duplicate requestId replays the recorded result (duplicated: true)', async () => {
    const requestId = mkRequestId();
    const first = await api(`${tb.authUrl}/api/v1/projects/demo-0001/commands`, {
      body: {
        op: 'createEntity',
        projectId: 'demo-0001',
        requestId,
        expectedRevision: 1,
        args: { sceneId: 'scene-main', kind: 'box', parentId: null, name: 'box2' },
        origin: { kind: 'mcp', clientId: 'harness' },
      },
      token: tb.authToken,
      origin: null,
    });
    expect(first.status).toBe(200);
    expect((first.json as { revision: number }).revision).toBe(2);
    const second = await api(`${tb.authUrl}/api/v1/projects/demo-0001/commands`, {
      body: {
        op: 'createEntity',
        projectId: 'demo-0001',
        requestId,
        expectedRevision: 1,
        args: { sceneId: 'scene-main', kind: 'box', parentId: null, name: 'box2' },
        origin: { kind: 'mcp', clientId: 'harness' },
      },
      token: tb.authToken,
      origin: null,
    });
    expect(second.status).toBe(200);
    const j = second.json as Record<string, unknown>;
    expect(j.ok).toBe(true);
    expect(j.duplicated).toBe(true);
    expect(j.revision).toBe(2); // the envelope advanced exactly once
    // and no second mutation.applied for this requestId was sent
    const q = await api(`${tb.authUrl}/api/v1/projects/demo-0001/commands`, {
      body: { op: 'queryEntities', projectId: 'demo-0001', args: { limit: 100, offset: 0 } },
      token: tb.authToken,
      origin: null,
    });
    // the starter camera + two lights + box1 + box2
    expect((q.json as { total: number }).total).toBe(5);
  });

  it('a query op passes the pipeline result through unchanged', async () => {
    const r = await api(`${tb.authUrl}/api/v1/projects/demo-0001/commands`, {
      body: { op: 'queryProject', projectId: 'demo-0001' },
      token: tb.authToken,
      origin: null,
    });
    expect(r.status).toBe(200);
    const j = r.json as Record<string, unknown>;
    expect(j.ok).toBe(true);
    expect(j.revision).toBe(2);
    expect(j.manifest).toBeDefined();
    expect(j.workspace).toBeDefined();
  });

  it('a stale expectedRevision ⇒ revision_conflict with currentRevision', async () => {
    const r = await api(`${tb.authUrl}/api/v1/projects/demo-0001/commands`, {
      body: {
        op: 'setTransform',
        projectId: 'demo-0001',
        requestId: mkRequestId(),
        expectedRevision: 0,
        args: { entityId: 'cam-main', transform: { position: [0, 0, 0] } },
        origin: { kind: 'mcp', clientId: 'harness' },
      },
      token: tb.authToken,
      origin: null,
    });
    expect(r.status).toBe(409);
    const j = r.json as { error: Record<string, unknown> };
    expect(j.error.code).toBe('revision_conflict');
    expect(j.error.currentRevision).toBe(2);
  });

  it('an invalid envelope op ⇒ 400 invalid_request (the pre-check)', async () => {
    const r = await api(`${tb.authUrl}/api/v1/projects/demo-0001/commands`, {
      body: { op: 'nukeEverything', projectId: 'demo-0001', requestId: mkRequestId() },
      token: tb.authToken,
      origin: null,
    });
    expect(r.status).toBe(400);
    expect((r.json as { error: { code: string } }).error.code).toBe('invalid_request');
  });

  it('a malformed body (duplicate JSON key) ⇒ 400 invalid_request', async () => {
    const res = await fetch(`${tb.authUrl}/api/v1/projects/demo-0001/commands`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${tb.authToken}`,
        'content-type': 'application/json',
        origin: AUTHORING_ORIGIN,
      },
      body: '{"op":"queryProject","op":"queryProject","projectId":"demo-0001"}',
    });
    expect(res.status).toBe(400);
    const j = (await res.json()) as { error: { code: string } };
    expect(j.error.code).toBe('invalid_request');
  });
});
describe('closing the backend', () => {
  it('a graceful close ends an editor socket with 1001 server_closing, not the 1000 / detached the editor does not reconnect after; the same session re-attaches to the restarted backend at the revision it left', async () => {
    const tb = await startBackend();
    let second: Awaited<ReturnType<typeof createTestBackend>> | null = null;
    try {
      const sid = mkSessionId();
      const est = await establish(tb, sid);
      const ws = await upgrade(tb, sid, est.wsToken);
      await ws.waitFor((m) => (m as { type?: string }).type === 'attached');
      const r = await api(`${tb.authUrl}/api/v1/projects/demo-0001/commands`, {
        body: { op: 'createEntity', projectId: 'demo-0001', requestId: mkRequestId(), expectedRevision: 0, args: { sceneId: 'scene-main', kind: 'box', parentId: null, name: 'box1' }, origin: { kind: 'mcp', clientId: 'harness' } },
        token: tb.authToken,
        origin: null,
      });
      expect((r.json as { revision?: number }).revision).toBe(1);
      await tb.backend.close();
      expect(await ws.closed).toEqual({ code: 1001, reason: 'server_closing' });
      // The restart: a new backend over the same data root and tokens (the editor keeps its session id and token).
      second = await createTestBackend({ dataRoot: join(tb.root, 'data'), authoringOrigin: AUTHORING_ORIGIN, previewOrigin: tb.prevUrl, authoringOrigins: [AUTHORING_ORIGIN], tokens: [{ token: tb.authToken, scope: 'authoring:demo-0001' }] });
      const tb2: TestBackend = { ...tb, backend: second.backend, root: second.root, teardown: second.teardown, authUrl: `http://127.0.0.1:${second.backend.portAuthoring}`, prevUrl: `http://127.0.0.1:${second.backend.portPreview}` };
      const again = await establish(tb2, sid);
      expect(again.revision).toBe(1);
      const ws2 = await upgrade(tb2, sid, again.wsToken);
      expect(await ws2.waitFor((m) => (m as { type?: string }).type === 'attached')).toMatchObject({ revision: 1 });
      ws2.close();
    } finally {
      if (second !== null) await second.teardown();
      rmSync(tb.root, { recursive: true, force: true });
    }
  });

  it('sends an editor socket that never answers the close frame a 1001 server_closing, then drops it, so close() ends', async () => {
    const tb = await startBackend();
    const sid = mkSessionId();
    const est = await establish(tb, sid);
    // A raw upgraded socket that reads its frames but never answers one: like a page too busy (a loaded host) to answer the close.
    const q = new URLSearchParams({ sessionId: sid, wsToken: est.wsToken }).toString();
    type Socket = IncomingMessage['socket'];
    const sock = await new Promise<Socket>((ok, fail) => {
      const req = request({ host: '127.0.0.1', port: tb.backend.portAuthoring, path: `/api/v1/ws?${q}`, headers: { Upgrade: 'websocket', Connection: 'Upgrade', 'Sec-WebSocket-Key': randomBytes(16).toString('base64'), 'Sec-WebSocket-Version': '13', Origin: AUTHORING_ORIGIN } });
      req.once('upgrade', (_res, socket) => ok(socket as Socket));
      req.once('error', fail);
      req.end();
    });
    const received: Buffer[] = [];
    sock.on('data', (d: Buffer) => received.push(d));
    const droppedByServer = new Promise<boolean>((r) => sock.once('close', () => r(true)));
    try {
      // Teardown ends (the test's timeout is the bound on a hang); how long it took is printed, not asserted: it reads the host's load.
      const t0 = Date.now();
      await tb.teardown();
      console.log(`teardown with a socket that never answers its close: ${Date.now() - t0} ms (grace ${WS_CLOSE_GRACE_MS} ms)`);
      // The server, not this test, ended the connection.
      expect(await droppedByServer).toBe(true);
      // Its last frame was the close (opcode 8, unmasked from a server) with code 1001 and the reason.
      const bytes = Buffer.concat(received);
      let at = 0;
      let close: { code: number; reason: string } | null = null;
      while (at + 2 <= bytes.length) {
        const opcode = bytes[at]! & 0x0f;
        let len = bytes[at + 1]! & 0x7f;
        let head = 2;
        if (len === 126) {
          len = bytes.readUInt16BE(at + 2);
          head = 4;
        }
        const body = bytes.subarray(at + head, at + head + len);
        if (opcode === 8) close = { code: body.readUInt16BE(0), reason: body.subarray(2).toString('utf8') };
        at += head + len;
      }
      expect(close).toEqual({ code: 1001, reason: 'server_closing' });
    } finally {
      sock.destroy();
    }
  });
});
