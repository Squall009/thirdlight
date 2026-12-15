/**
 * The voxel material pool's Problems reach Play's Problems log: a page's
 * looks wired as the Play host's world draws wire them (a pool too small for
 * the near textures, a file that does not read) say `voxel_pool_full` and
 * `voxel_map_refused`; each line is what the preview's bridge accepts as a
 * `tl.play.problem`, and the editor's relay of it over the real WebSocket
 * lands in the backend's Problems log, read back over HTTP.
 */
import { describe, expect, it } from 'vitest';

import { validateBridgePreviewToEditor } from '@thirdlight/protocol';
import type { QualityLevelConfig } from '@thirdlight/project-model';
import { api, establish, mkSessionId, startBackend, upgrade } from '../packages/backend/src/test-helpers';
import { FakeEditor } from '../packages/backend/src/test-editor';
import type { VoxelLookRecord } from '../packages/three-adapter/src/voxel-material-looks';
import { WorldLooks } from '../packages/three-adapter/src/voxel-world-looks';

describe("the voxel material pool's Problems in Play", () => {
  it('a full pool and a refused file reach the Problems log of the running play', async () => {
    const tb = await startBackend({ timeouts: { presentTimeoutSeconds: 60, inactivityTtlSeconds: 300 } });
    try {
      const sid = mkSessionId();
      const est = await establish(tb, sid);
      const socket = await upgrade(tb, sid, est.wsToken);
      await socket.waitFor((m) => (m as { type?: string }).type === 'attached');
      const editor = new FakeEditor(socket);
      const r = await api(`${tb.authUrl}/api/v1/projects/demo-0001/play`, { body: {}, token: tb.authToken });
      const playSessionId = (r.json as { playSessionId: string }).playSessionId;
      await editor.waitUntil(() => tb.backend._test.plays.get(playSessionId)?.state === 'presented');

      // The page: four near materials, a device of two array layers (two slots), every file unreadable.
      const sent: { code: string; message: string }[] = [];
      const onProblem = (code: string, message: string): void => {
        // The preview's bridge posts it (validated on both sides), the editor relays it to the backend.
        const msg = { v: 2, type: 'tl.play.problem', playSessionId, code, message };
        expect(validateBridgePreviewToEditor(msg)).toEqual({ ok: true });
        sent.push({ code, message });
        socket.send({ type: 'play.problem', playSessionId, code, message });
      };
      const level = { id: 'low', lighting: 'low' } as unknown as QualityLevelConfig;
      const bad = new Uint8Array([1, 2, 3, 4]);
      const looks = new WorldLooks({
        opts: { mapFile: () => Promise.resolve({ parts: [{ offset: 0, byteLength: 4, levels: [0] }], read: () => Promise.resolve(bad) }), residency: { level: () => level } },
        surfaces: () => [],
        renderer: () => null,
        maxLayers: () => 2,
        uses: () => ({ eye: [0, 0, 0], uses: [1, 2, 3, 4].map((m) => ({ x: m * 4, y: 0, z: 0, radius: 2, materials: [m] })) }),
        meansGiven: () => undefined,
        // As the Play host's world draws hand it on: the page's onProblem.
        problem: (code, message) => onProblem(code, message),
        applied: () => undefined,
      });
      looks.load([1, 2, 3, 4].map((i) => ({ materialId: `m${i}`, shader: 'standard', params: {}, voxel: { id: i, use: 'construction', surfaces: { wall: { albedo: `t${i}` } } } })) as unknown as VoxelLookRecord[]);
      for (let i = 0; i < 10; i++) {
        looks.frame(i * 33);
        await new Promise((res) => setTimeout(res, 1));
      }
      expect(sent.map((p) => p.code)).toContain('voxel_pool_full');
      expect(sent.map((p) => p.code)).toContain('voxel_map_refused');

      const read = async (): Promise<{ source: string; code: string; message: string }[]> =>
        ((await api(`${tb.authUrl}/api/v1/projects/demo-0001/problems`, { method: 'GET', token: tb.authToken })).json as { problems: { source: string; code: string; message: string }[] }).problems;
      let list = await read();
      for (let i = 0; i < 200 && !(list.some((p) => p.code === 'voxel_pool_full') && list.some((p) => p.code === 'voxel_map_refused')); i++) {
        await new Promise((res) => setTimeout(res, 10));
        list = await read();
      }
      const full = list.find((p) => p.source === 'play' && p.code === 'voxel_pool_full');
      expect(full?.message).toMatch(/the voxel material pool is full: 2 near textures past its 2 quarter slots/);
      const refused = list.filter((p) => p.source === 'play' && p.code === 'voxel_map_refused');
      // The log keeps one line a kind and play: the first refusal named, its texture and why.
      expect(refused).toHaveLength(1);
      expect(refused[0]!.message).toMatch(/^voxel albedo texture "t\d" draws its mean colour: its file does not read or transcode$/);
      editor.close();
    } finally {
      await tb.teardown();
    }
  }, 60_000);
});
