/**
 * A script dresses a spawned character in a part no scene names, in a real
 * build: a project on disk (over HTTP against a real backend, in Node) with a
 * rig, two parts made for it and a prefab of the rig wearing the first; no
 * scene names either part. The export's real builder writes the v5 build; the
 * page's reader opens it (validating the manifest and every catalog file) and
 * its part table is the one the page hands the runtime (`partRigsOf`, no
 * hand-made table). In the production game host, a script spawns the prefab
 * and sets the second part: the call is accepted, `get` answers it, and the
 * play log and Problems hold nothing about parts.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { testTempBase } from '@thirdlight/backend/testing';
import { openRuntimeContent, partRigsOf } from '@thirdlight/game-host';
import { sha256Hex } from '@thirdlight/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { api, startBackend, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { mustCommand, type CommandRoute } from '../../support/commands';
import { publishModel } from '../../support/publish-model';
import { skinnedFigureGlb } from '../../support/skinned-figures';
import { FakeNode, behaviorModule, startHarness } from '../m22-worker/harness';

type Any = any;
const REPO = resolve(import.meta.dirname, '..', '..', '..');
const PID = 'demo-0001';
const JOINTS = 8;
const NAMES = Array.from({ length: JOINTS }, (_, j) => `joint${j}`);
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

const DIRECTOR = `
let id = null;
export default {
  step(state, ctx) {
    if (ctx.phase !== 'intent') return;
    const s = ctx.stepIndex;
    const mark = (name, ok) => { if (ok) ctx.game.add(name, 1); };
    if (s === 5) {
      id = ctx.spawn('guard', { position: [0, 0, 0] });
      mark('spawned', typeof id === 'string');
    }
    if (s === 10) {
      mark('authored', ctx.parts.get(id, 'body') === 'chest');
      mark('set', ctx.parts.set(id, 'body', 'cape') === true);
      mark('read', ctx.parts.get(id, 'body') === 'cape');
    }
    if (s === 20) mark('held', ctx.parts.get(id, 'body') === 'cape');
  },
};
`;

let tb: TestBackend | null = null;
let exportRoot = '';

describe('a script dresses a character in a part no scene names (a real v5 build)', () => {
  beforeAll(async () => {
    exportRoot = mkdtempSync(join(testTempBase(), 'tl-parts-dress-'));
    tb = await startBackend({ projectId: PID, exportRoot, engineRoot: REPO });
    const t = tb;
    const route: CommandRoute = { projectId: PID, command: async (body) => (await api(`${t.authUrl}/api/v1/projects/${PID}/commands`, { body, token: t.adminToken, origin: null })).json as Record<string, unknown> };
    await publishModel(tb, route, 'rig', skinnedFigureGlb({ seed: 1, jointCount: JOINTS, from: 0, to: 4 }), NAMES);
    await publishModel(tb, route, 'chest', skinnedFigureGlb({ seed: 2, jointCount: JOINTS, from: 4, to: 6, clip: false, materialName: 'chest' }), NAMES);
    await publishModel(tb, route, 'cape', skinnedFigureGlb({ seed: 3, jointCount: JOINTS, from: 6, to: 8, clip: false, materialName: 'cape' }), NAMES);
    for (const assetId of ['chest', 'cape']) await mustCommand(route, 'setAssetOptions', { assetId, partFor: 'rig' });
    // The prefab is made from a character wearing the chest; the character then leaves the scene.
    const hero = String((await mustCommand(route, 'createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Guard', model: { asset: { assetId: 'rig' } }, transform: { position: [0, 0, 0] } }))['createdId']);
    await mustCommand(route, 'setComponent', { entityId: hero, component: 'parts', value: { slots: { body: { asset: 'chest' } } } });
    await mustCommand(route, 'createPrefab', { prefabId: 'guard', displayName: 'Guard', sourceEntityId: hero });
    await mustCommand(route, 'deleteEntity', { entityId: hero });
  }, 120_000);
  afterAll(async () => {
    await tb?.teardown();
    rmSync(exportRoot, { recursive: true, force: true });
  });

  it('ctx.parts.set of the unnamed part on a spawned copy is accepted and read back, with no warning or Problem', async () => {
    const r = await api(`${tb!.authUrl}/api/v1/admin/projects/${PID}/export`, { body: {}, token: tb!.adminToken, origin: null });
    expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
    const outDir = join(exportRoot, String((r.json as { outputDir: string }).outputDir));
    const io = {
      read: async (path: string): Promise<ArrayBuffer> => {
        const b = readFileSync(join(outDir, path));
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
      },
      sha256Hex: async (b: Uint8Array): Promise<string> => sha256Hex(b),
    };
    const doc = JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8')) as Record<string, unknown>;
    expect(doc['manifestVersion']).toBe(5);
    const content = await openRuntimeContent<Any>(doc, io);
    // No scene names either part: the start knows neither from its own entries.
    expect((content.manifest.scenes as Any[]).find((s: Any) => s.start)?.sceneId).toBe('scene-main');
    const partRigs = partRigsOf(content);
    expect(partRigs).toEqual({ cape: 'rig', chest: 'rig' });

    const entities = [{ id: 'director-0001', components: { transform: T([0, -5, 0]), behavior: { behaviorId: 'director', values: {} } } }];
    const h = await startHarness('single', {
      snapshot: {
        snapshotId: `${PID}@r1`,
        projectId: PID,
        revision: 1,
        scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities },
        scenes: [{ sceneId: 'scene-main', start: true, entityIds: entities.map((e) => e.id) }],
        prefabs: content.manifest.prefabs,
        ...(partRigs !== undefined ? { partRigs } : {}),
      },
      settings: { gravity_y: -20, run_speed: 5, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 },
      physics: null,
      behaviors: [behaviorModule('director', DIRECTOR)],
      replay: Array.from({ length: 40 }, (_, s) => ({ stepIndex: s, moveX: 0, jump: 'none' })),
      host: { buildId: 'b', container: new FakeNode() },
    });
    try {
      let now = 10;
      await h.tick(now);
      for (let i = 0; i < 30; i += 1) {
        now += 1 / 120;
        await h.tick(now);
      }
      const o = h.host.observe();
      expect(o.ok).toBe(true);
      expect((o as Any).observation.counters).toMatchObject({ spawned: 1, authored: 1, set: 1, read: 1, held: 1 });
      const errors = (h.rt.getDiagnostics() as Any).diagnostics.errors as Any[];
      expect(errors.filter((e) => e.moduleId === 'thirdlight.runtime:parts' || e.code !== 'behavior_log')).toEqual([]);
      expect(h.rt.takeProblems()).toEqual([]);
    } finally {
      await h.dispose();
    }
  }, 120_000);
});
