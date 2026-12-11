/**
 * A content upload that converts (a KTX2 encode of a large map runs minutes) is not cut by the MCP adapter's
 * per-request bound: against a real HTTP server that answers the inspect only after the bound has passed,
 * tl_content_upload {ktx2} stages its frames and returns the proposal, while an ordinary request held as long is
 * aborted at the bound as before.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BackendClient, CONTENT_CONVERT_WAIT_MS } from '../../../packages/mcp-adapter/src/backend-client';
import { handleToolCall } from '../../../packages/mcp-adapter/src/tools';

/** The client's per-request bound here; the slow answers come at three times it. */
const BOUND_MS = 150;
const SLOW_MS = 3 * BOUND_MS;

let server: Server;
let origin = '';
const seen: string[] = [];

function handle(req: IncomingMessage, res: ServerResponse): void {
  req.resume();
  req.on('end', () => {
    const url = req.url ?? '';
    seen.push(`${req.method} ${url}`);
    const answer = (body: unknown, delay = 0): void => {
      setTimeout(() => {
        if (res.destroyed) return;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      }, delay);
    };
    if (url.endsWith('/content/stages')) return answer({ ok: true, stageId: 'stage-1' });
    if (url.endsWith('/bytes')) return answer({ ok: true });
    if (url.endsWith('/inspect')) return answer({ ok: true, proposal: { kind: 'texture', encoded: 'ktx2' } }, SLOW_MS);
    if (url.endsWith('/problems')) return answer({ ok: true, problems: [] }, SLOW_MS);
    answer({ ok: false, error: { code: 'not_found' } });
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

describe('a content upload that converts', () => {
  it('waits for a KTX2 encode past the per-request bound; an ordinary request held as long is still aborted', async () => {
    expect(CONTENT_CONVERT_WAIT_MS).toBeGreaterThan(SLOW_MS);
    const client = new BackendClient({ authoringOrigin: origin, token: 't', timeoutMs: BOUND_MS });
    // Two frames' worth of bytes (frames are 1 MiB).
    const bytes = Buffer.alloc(1_048_576 + 10, 7);
    const r = await handleToolCall({ client, projectId: 'p', clientId: 'test' }, 'tl_content_upload', { dataBase64: bytes.toString('base64'), ktx2: 'color' });
    expect(r.isError ?? false, JSON.stringify(r.content).slice(0, 300)).toBe(false);
    expect(JSON.stringify(r.content)).toContain('ktx2');
    expect(seen).toEqual(['POST /api/v1/projects/p/content/stages', 'PUT /api/v1/projects/p/content/stages/stage-1/bytes', 'PUT /api/v1/projects/p/content/stages/stage-1/bytes', 'POST /api/v1/projects/p/content/stages/stage-1/inspect']);
    await expect(client.problems('p')).rejects.toThrow(/abort/i);
  });
});
