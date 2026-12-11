/**
 * A heightmap in a project whose own folder is a subfolder of its game
 * folder (the default layout), over HTTP against a real backend: the image
 * is written where the documented upload writes (the game folder, by the
 * upload's own write), and the preview read, a new world from it and an
 * import into a world all read it from there; the upload refuses the
 * project's own folder, and an image put there by hand is not read.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { neutralField, pngOf } from './heightmap-fixtures';
import { api, mkRequestId, startBackend, type TestBackend } from './test-helpers';

const PID = 'valley';
const GROUND = 6;

describe('a heightmap read from the game folder', () => {
  let tb: TestBackend;
  let game: string;
  const post = async (body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> => {
    const r = await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body: { projectId: PID, ...body }, token: tb.adminToken, origin: null });
    return { status: r.status, json: r.json as Record<string, unknown> };
  };
  const revision = async (): Promise<number> => (await post({ op: 'queryProject', args: {} })).json['revision'] as number;
  const voxelOp = (op: string, args: Record<string, unknown>) => post({ op, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'heightmap-game-folder' }, args });
  const code = (r: { json: Record<string, unknown> }): string | undefined => (r.json['error'] as { code?: string } | undefined)?.code;

  beforeAll(async () => {
    tb = await startBackend();
    game = join(tb.root, 'games', 'valley');
    mkdirSync(game, { recursive: true });
    const made = await api(`${tb.authUrl}/api/v1/admin/projects`, { body: { projectId: PID, name: 'Valley', folder: game }, token: tb.adminToken, origin: null });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const r = await post({ op: 'setMaterial', expectedRevision: await revision(), requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'heightmap-game-folder' }, args: { material: { materialId: 'turf', name: 'Turf', shader: 'standard', params: {}, textures: {}, voxel: { id: GROUND, use: 'terrain' } } } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }, 60_000);
  afterAll(async () => {
    await tb?.teardown();
  });

  it('reads the image where the upload wrote it, never from the project folder', async () => {
    const service = tb.backend._test.service;
    const projectDir = service.projectDir(PID)!;
    expect(projectDir).not.toBe(game);
    expect(service.gameDir(PID)).toBe(game);
    const png = pngOf(neutralField(12, 8), 16);
    // The upload's write (tl_content_upload {dataBase64, writeTo}): into the game folder; the project's own folder is refused.
    expect(service.writeUploadedFile(PID, 'maps/vale.png', png).ok).toBe(true);
    expect(existsSync(join(game, 'maps', 'vale.png'))).toBe(true);
    const own = service.writeUploadedFile(PID, `${projectDir.slice(game.length + 1)}/maps/vale.png`, png);
    expect(own.ok).toBe(false);

    const q = await post({ op: 'queryVoxels', args: { heightmap: { image: 'maps/vale.png', metresPerPixel: 2, heights: { black: 0, white: 10 } } } });
    expect(q.status, JSON.stringify(q.json).slice(0, 300)).toBe(200);
    expect(q.json['heightmap']).toMatchObject({ format: 'png', width: 12, height: 8 });
    const start = { kind: 'heightmap', image: 'maps/vale.png', metresPerPixel: 2, heights: { black: 0, white: 10 }, material: GROUND };
    const made = await voxelOp('createVoxelWorld', { world: 'vale', start });
    expect(made.status, JSON.stringify(made.json).slice(0, 300)).toBe(200);
    const { kind: _kind, ...spec } = start;
    const imported = await voxelOp('importHeightmap', { world: 'vale', ...spec, origin: [4, 4] });
    expect(imported.status, JSON.stringify(imported.json).slice(0, 300)).toBe(200);

    // An image put by hand into the project's own folder is not where a heightmap is read from.
    mkdirSync(join(projectDir, 'maps'), { recursive: true });
    writeFileSync(join(projectDir, 'maps', 'hidden.png'), png);
    const hidden = await post({ op: 'queryVoxels', args: { heightmap: { image: 'maps/hidden.png' } } });
    expect(code(hidden)).toBe('heightmap_unreadable');
    expect((hidden.json['error'] as { message: string }).message).toMatch(/not in the game folder/);
  });
});
