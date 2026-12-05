/**
 * A quality level's `voxelLight` (`volume` | `off`: whether its voxel worlds are lit by the light volume or by direct
 * light alone; absent, the tier's) through the real backend over HTTP: `setEnvironment` (the one mutation path the
 * editor's Quality panel and MCP share) stores it on a level, a bad value is refused naming the field, sending the same
 * levels again changes nothing (`no_change`), a level without it keeps the tier's, it is kept by a new backend on the
 * same data root (the project's file on disk), and an export ships it in the game's content.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { QualityLevelConfig } from '@thirdlight/project-model';

import { api, AUTHORING_ORIGIN, exportContentOf, mkRequestId, PREVIEW_ORIGIN, startBackend, type TestBackend } from './test-helpers';
import { createTestBackend, testTempBase } from './testing';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const PID = 'demo-0001';
const LEVELS: QualityLevelConfig[] = [
  { id: 'low', name: 'Low', lighting: 'low', voxelLight: 'volume' },
  { id: 'medium', name: 'Medium', lighting: 'medium', voxelLight: 'off' },
  { id: 'high', name: 'High', lighting: 'high' },
];

describe("a quality level's voxelLight over HTTP", () => {
  let tb: TestBackend;
  let exportRoot: string;
  const revision = (): number => {
    const r = tb.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    return r.read.revision;
  };
  const command = (url: string, op: string, args: Record<string, unknown>, rev: number) =>
    api(`${url}/api/v1/projects/${PID}/commands`, { body: { op, projectId: PID, expectedRevision: rev, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'quality-voxel-light-test' }, args }, token: tb.adminToken, origin: null });
  const levelsOf = async (url: string): Promise<QualityLevelConfig[] | undefined> => {
    const r = await api(`${url}/api/v1/projects/${PID}/commands`, { body: { op: 'queryGameConfig', projectId: PID, args: {} }, token: tb.adminToken, origin: null });
    return (r.json as { environment?: { qualityLevels?: QualityLevelConfig[] } }).environment?.qualityLevels;
  };

  beforeAll(async () => {
    exportRoot = mkdtempSync(join(testTempBase(), 'tl-quality-voxel-light-'));
    tb = await startBackend({ exportRoot, engineRoot: REPO });
  }, 60_000);
  afterAll(async () => {
    await tb?.teardown();
    rmSync(exportRoot, { recursive: true, force: true });
  });

  it('sets it on a level, refuses a bad value, changes nothing sent again, keeps it through a reopen and ships it', async () => {
    const set = await command(tb.authUrl, 'setEnvironment', { environment: { qualityLevels: LEVELS, quality: 'low' } }, revision());
    expect(set.status, JSON.stringify(set.json).slice(0, 400)).toBe(200);
    const stored = await levelsOf(tb.authUrl);
    expect(stored?.map((l) => l.voxelLight)).toEqual(['volume', 'off', undefined]);

    // A bad value is refused, naming the field; the stored levels stand.
    for (const bad of ['on', 'Volume', 1, true, null]) {
      const levels = LEVELS.map((l, i) => (i === 0 ? { ...l, voxelLight: bad } : l));
      const r = await command(tb.authUrl, 'setEnvironment', { environment: { qualityLevels: levels } }, revision());
      expect(r.status, JSON.stringify(bad)).not.toBe(200);
      expect(JSON.stringify(r.json), JSON.stringify(bad)).toContain('voxelLight');
    }
    expect(await levelsOf(tb.authUrl)).toEqual(stored);
    // The same levels again change nothing.
    const before = revision();
    const again = await command(tb.authUrl, 'setEnvironment', { environment: { qualityLevels: LEVELS, quality: 'low' } }, before);
    expect(JSON.stringify(again.json)).toContain('no_change');
    expect(revision()).toBe(before);

    // An export ships the levels with their choice.
    const ex = await api(`${tb.authUrl}/api/v1/admin/projects/${PID}/export`, { body: {}, token: tb.adminToken, origin: null });
    expect(ex.status, JSON.stringify(ex.json).slice(0, 400)).toBe(200);
    const content = exportContentOf(join(exportRoot, String((ex.json as { outputDir: string }).outputDir))) as unknown as { environment?: { qualityLevels?: QualityLevelConfig[] } };
    expect(content.environment?.qualityLevels).toEqual(stored);

    // The project's file on disk holds it; a new backend on the same data root reads it back.
    await tb.backend.close();
    const onDisk = JSON.parse(readFileSync(join(tb.root, 'data', 'projects', PID, 'content.json'), 'utf8')) as { content: { environment?: { qualityLevels?: QualityLevelConfig[] } } };
    expect(onDisk.content.environment?.qualityLevels).toEqual(stored);
    const second = await createTestBackend({ authoringOrigin: AUTHORING_ORIGIN, previewOrigin: PREVIEW_ORIGIN, authoringOrigins: [AUTHORING_ORIGIN], tokens: [{ token: tb.adminToken, scope: 'admin' }], dataRoot: join(tb.root, 'data'), engineRoot: REPO });
    try {
      const url = `http://127.0.0.1:${second.backend.portAuthoring}`;
      expect(await levelsOf(url)).toEqual(stored);
      // Taken out of a level: absent again, the tier's.
      const q = await api(`${url}/api/v1/projects/${PID}/commands`, { body: { op: 'queryProject', projectId: PID }, token: tb.adminToken, origin: null });
      const rev = Number((q.json as { revision: number }).revision);
      const plain = LEVELS.map((l) => ({ id: l.id, name: l.name, lighting: l.lighting }));
      const r = await command(url, 'setEnvironment', { environment: { qualityLevels: plain, quality: 'low' } }, rev);
      expect(r.status, JSON.stringify(r.json).slice(0, 400)).toBe(200);
      const after = await levelsOf(url);
      expect(after?.map((l) => 'voxelLight' in l)).toEqual([false, false, false]);
    } finally {
      await second.teardown();
    }
  }, 180_000);
});
