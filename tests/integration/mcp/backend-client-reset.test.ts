/**
 * The MCP adapter's backend client against a real HTTP server that resets
 * the connection of a request before answering it (an RST, as a backend whose
 * keep-alive timer fired before it read the request sends): a request that
 * may be sent twice (a command, which a request id keeps from being applied
 * twice; a GET) is sent once more and answered; one that may not (a Play
 * start) surfaces the reset; a second reset is never followed by a third send.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BackendClient } from '../../../packages/mcp-adapter/src/backend-client';

let server: Server;
let origin = '';
/** How many of the next requests are reset before an answer. */
let resets = 0;
const seen: Array<{ method: string; url: string; body: string }> = [];

function handle(req: IncomingMessage, res: ServerResponse): void {
  let body = '';
  req.on('data', (c: Buffer) => (body += c.toString()));
  req.on('end', () => {
    seen.push({ method: req.method ?? '', url: req.url ?? '', body });
    if (resets > 0) {
      resets--;
      req.socket.resetAndDestroy();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, answer: seen.length }));
  });
}

beforeAll(async () => {
  server = createServer(handle);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
});

beforeEach(() => {
  seen.length = 0;
  resets = 0;
});

const client = (): BackendClient => new BackendClient({ authoringOrigin: origin, token: 't' });
const envelope = { op: 'queryVoxels', expectedRevision: null, requestId: `req-${'a'.repeat(32)}`, args: { world: 'w' } };

describe('a connection reset before the backend answers', () => {
  it('sends a command once more, the same envelope, and returns its answer', async () => {
    resets = 1;
    const r = await client().command('p', envelope);
    expect(r).toEqual({ status: 200, body: { ok: true, answer: 2 } });
    expect(seen.map((s) => s.method)).toEqual(['POST', 'POST']);
    expect(seen[0]!.body).toBe(seen[1]!.body);
    expect(JSON.parse(seen[1]!.body)).toMatchObject({ requestId: envelope.requestId, projectId: 'p' });
  });

  it('sends a GET once more', async () => {
    resets = 1;
    const r = await client().problems('p');
    expect(r.status).toBe(200);
    expect(seen.map((s) => s.url)).toEqual(['/api/v1/projects/p/problems', '/api/v1/projects/p/problems']);
  });

  it('never sends a Play start twice: the reset is the caller\'s', async () => {
    resets = 1;
    const err: unknown = await client().startPlay('p', {}).then(() => null, (e: unknown) => e);
    expect((err as { cause?: { code?: string } } | null)?.cause?.code).toBe('ECONNRESET');
    expect(seen).toHaveLength(1);
  });

  it('gives up after the second reset (one resend, never more)', async () => {
    resets = 2;
    const err: unknown = await client().command('p', envelope).then(() => null, (e: unknown) => e);
    expect((err as { cause?: { code?: string } } | null)?.cause?.code).toBe('ECONNRESET');
    expect(seen).toHaveLength(2);
  });

  it('sends an answered command once', async () => {
    const r = await client().command('p', envelope);
    expect(r.body).toEqual({ ok: true, answer: 1 });
    expect(seen).toHaveLength(1);
  });
});
