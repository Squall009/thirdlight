/**
 * A texture as a picture a browser decodes, over HTTP against the real
 * backend: an image file as it is, a KTX2 as a PNG texel for texel, and
 * nothing for what is not an image.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { encodeRgbaPng } from './image-thumbnail';
import { api, mkRequestId, startBackend, type TestBackend } from './test-helpers';
import { decodeTextureRgba, encodeKtx2 } from './texture-encode';

const PID = 'demo-0001';
/** Wider than a tile's thumbnail: a picture is never made smaller. */
const [W, H] = [320, 8];
const rgba = new Uint8Array(W * H * 4);
for (let i = 0; i < W * H; i += 1) rgba.set([(i % W) >> 1, Math.floor(i / W) * 30, 90, 255], i * 4);

describe('a texture as a picture', () => {
  let tb: TestBackend;
  const ids = new Map<string, string>();
  const png = encodeRgbaPng(rgba, W, H);
  const picture = (assetId: string, version = 1): Promise<Response> =>
    fetch(`${tb.authUrl}/api/v1/projects/${PID}/content/assets/${assetId}/versions/${version}/picture`, { headers: { authorization: `Bearer ${tb.adminToken}` } });

  beforeAll(async () => {
    tb = await startBackend({ engineRoot: resolve(import.meta.dirname, '..', '..', '..') });
    const folder = join(tb.root, 'data', 'projects', PID, 'assets', 'pictures');
    mkdirSync(folder, { recursive: true });
    const ktx2 = await encodeKtx2(png, 'data');
    if (!ktx2.ok) throw new Error(ktx2.message);
    writeFileSync(join(folder, 'drawn.png'), png);
    writeFileSync(join(folder, 'packed.ktx2'), ktx2.ktx2);
    writeFileSync(join(folder, 'said.wav'), Buffer.concat([Buffer.from('RIFF\x2c\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x08\0\0\0', 'latin1'), Buffer.alloc(8)]));
    const read = tb.backend._test.service.readCapturedV3(PID);
    if (!read.ok) throw new Error(read.error.code);
    const body = { op: 'importAssets', projectId: PID, expectedRevision: read.read.revision, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'texture-picture-test' }, args: { folder: 'assets/pictures' } };
    const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body, token: tb.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
    const listed = tb.backend._test.service.query({ op: 'queryAssets', projectId: PID, args: { limit: 50, offset: 0 } }) as unknown as { assets: { assetId: string; displayName: string }[] };
    for (const a of listed.assets) ids.set(a.displayName, a.assetId);
  }, 120_000);
  afterAll(async () => {
    await tb?.teardown();
  });

  it('is the file itself when that is an image a browser reads', async () => {
    const r = await picture(ids.get('drawn')!);
    expect([r.status, r.headers.get('content-type')]).toEqual([200, 'image/png']);
    expect(Buffer.from(await r.arrayBuffer()).equals(Buffer.from(png))).toBe(true);
  });

  it('is a PNG of a KTX2 file, as large as it, with the colours the game draws', async () => {
    const r = await picture(ids.get('packed')!);
    expect([r.status, r.headers.get('content-type')]).toEqual([200, 'image/png']);
    const shown = await decodeTextureRgba(new Uint8Array(await r.arrayBuffer()), W * H);
    if (!shown.ok) throw new Error(shown.message);
    expect([shown.width, shown.height]).toEqual([W, H]);
    let most = 0;
    for (let i = 0; i < rgba.length; i += 1) most = Math.max(most, Math.abs(shown.data[i]! - rgba[i]!));
    // What the compression made of them, and no more.
    expect(most).toBeLessThan(12);
  });

  it('is refused for what is no image, for one that is not there and without a token', async () => {
    const codes = [await picture(ids.get('said')!), await picture('asset-none'), await picture(ids.get('drawn')!, 9), await fetch(`${tb.authUrl}/api/v1/projects/${PID}/content/assets/${ids.get('drawn')!}/versions/1/picture`)];
    expect(codes.map((r) => r.ok)).toEqual([false, false, false, false]);
    expect(((await codes[0]!.json()) as { error: { message: string } }).error.message).toContain('is not an image');
    expect(codes[3]!.status).toBe(401);
  });
});
