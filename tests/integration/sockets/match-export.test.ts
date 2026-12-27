/**
 * What a build ships for motion matching, over HTTP against a real backend
 * (in Node), real GLB files made in code: the simulation picks the frames, so
 * a game whose animator matches motion carries its models' skeletons with
 * the clips to pick from, those of a clip file on the skeleton it is for (or
 * its own, when that model is not in the game: they then move another one).
 * The same game with a plain clip in that state carries none.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { testTempBase } from '@thirdlight/backend/testing';
import type { ModelRig } from '@thirdlight/project-model';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { api, exportContentOf, startBackend, type TestBackend } from '../../../packages/backend/src/test-helpers';
import { mustCommand, type CommandRoute } from '../../support/commands';
import { publishModel } from '../../support/publish-model';
import { FIGURE_CLIP_SECONDS, skinnedFigureGlb } from '../../support/skinned-figures';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const PID = 'demo-0001';
const BONES = ['root', 'hips', 'thigh_L', 'foot_L', 'thigh_R', 'foot_R'];
const figure = { jointCount: BONES.length, jointName: (j: number) => BONES[j]! };

let tb: TestBackend;
let route: CommandRoute;
let exportRoot = '';

beforeAll(async () => {
  exportRoot = mkdtempSync(join(testTempBase(), 'tl-match-export-'));
  tb = await startBackend({ projectId: PID, exportRoot, engineRoot: REPO });
  route = { projectId: PID, command: async (body) => (await api(`${tb.authUrl}/api/v1/projects/${PID}/commands`, { body, token: tb.adminToken, origin: null })).json as Record<string, unknown> };
  await publishModel(tb, route, 'body', skinnedFigureGlb({ ...figure, seed: 1, clip: false }), BONES);
  await publishModel(tb, route, 'moves', skinnedFigureGlb({ ...figure, seed: 2, mesh: false, skin: false }), []);
  await mustCommand(route, 'setAssetOptions', { assetId: 'moves', clipsFor: 'body' });
  await moveBy('match', 'moves');
  const hero = String((await mustCommand(route, 'createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Hero', model: { asset: { assetId: 'body' } }, transform: { position: [0, 0, 0] } }))['createdId']);
  await mustCommand(route, 'setComponent', { entityId: hero, component: 'animator', value: { controller: 'walker' } });
}, 60_000);
afterAll(async () => {
  await tb.teardown();
  rmSync(exportRoot, { recursive: true, force: true });
});

/** The animator's one state: it matches a clip file's motion, or plays it. */
async function moveBy(kind: 'match' | 'clip', assetId: string): Promise<void> {
  const clip = { assetId, clip: 'idle', duration: FIGURE_CLIP_SECONDS };
  const motion = kind === 'match' ? { kind, clips: [clip], root: 'root', feet: ['foot_L', 'foot_R'] } : { kind, clip };
  await mustCommand(route, 'setAnimator', { controller: { controllerId: 'walker', name: 'Walker', parameters: [], states: [{ id: 'moving', name: 'Moving', motion, speed: 1, loop: true }], entry: 'moving', transitions: [], events: [] } });
}

async function exportedRigs(): Promise<Record<string, ModelRig> | undefined> {
  const r = await api(`${tb.authUrl}/api/v1/admin/projects/${PID}/export`, { body: {}, token: tb.adminToken, origin: null });
  expect(r.status, JSON.stringify(r.json).slice(0, 600)).toBe(200);
  return (exportContentOf(join(exportRoot, String((r.json as { outputDir: string }).outputDir))) as unknown as { rigs?: Record<string, ModelRig> }).rigs;
}

it('a game whose animator matches motion ships the skeleton it moves with the clip file\'s clips on it', async () => {
  const rigs = await exportedRigs();
  expect(Object.keys(rigs ?? {})).toEqual(['body']);
  const { nodes, clips } = rigs!['body']!;
  expect(nodes.map((n) => n.name)).toEqual(expect.arrayContaining(BONES));
  expect(clips.map((c) => [c.name, c.duration])).toEqual([['idle', FIGURE_CLIP_SECONDS]]);
}, 120_000);

it('the clips of a file made for a model that is not in the game come with the bones of that file', async () => {
  await publishModel(tb, route, 'stranger', skinnedFigureGlb({ ...figure, seed: 3, clip: false }), BONES);
  await publishModel(tb, route, 'steps', skinnedFigureGlb({ ...figure, seed: 4, mesh: false, skin: false }), []);
  await mustCommand(route, 'setAssetOptions', { assetId: 'steps', clipsFor: 'stranger' });
  await moveBy('match', 'steps');
  const rigs = await exportedRigs();
  expect(Object.fromEntries(Object.entries(rigs ?? {}).map(([id, rig]) => [id, rig.clips.map((c) => [c.assetId, c.name])]))).toEqual({ body: [], steps: [['steps', 'idle']] });
}, 120_000);

it('the same game playing the clip as it is ships none', async () => {
  await moveBy('clip', 'moves');
  expect(await exportedRigs()).toBeUndefined();
}, 120_000);
