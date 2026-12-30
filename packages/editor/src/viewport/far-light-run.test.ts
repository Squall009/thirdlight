import { describe, expect, it } from 'vitest';
import type { FarLightBake } from '@thirdlight/voxel';

import { farLightBehind, farLightSummary, runFarLightBake, voxelWorldsOf, type FarLightInfo, type FarLightRunDeps } from './far-light-run';

const world = (id: string, name: string, sceneId = 'main', active = true): unknown => ({ id, sceneId, active, components: { voxelWorld: { world: name } } });
const bake = (presetId: string, revision = 5): FarLightBake => ({ id: '0000000a', sceneId: 'main', presetId, sun: null, max: 1, createdAt: '2026-12-29T00:00:00Z', revision, millis: 1000, files: [{ name: `a${presetId}`, nodes: 1, bytes: 1048576 }] });
const info = (job: FarLightInfo['job'], bakes: readonly FarLightBake[] = []): FarLightInfo => ({ world: 'city', revision: 5, manifest: { version: 1, worldId: 'w', bakes } as unknown as FarLightInfo['manifest'], job });
const job = (state: 'waiting' | 'baking' | 'done' | 'failed', done = 0, why?: string): FarLightInfo['job'] => ({ state, done, total: 4, millis: 2000, looks: 2, ...(why !== undefined ? { why } : {}) });

/** A scene view and a backend that answer `answers` in turn; what they were asked. */
function host(answers: readonly (FarLightInfo | string)[], entities: readonly unknown[] = [world('a', 'city')]) {
  const asked = { shown: [] as string[], posts: [] as unknown[], baked: [] as string[], lighting: 'editor' };
  let at = 0;
  let shown: unknown = { weights: [['dusk', 1]] };
  const deps = {
    client: {
      projection: { listEntities: () => entities },
      getEnvironment: () => ({ presets: [{ presetId: 'night', name: 'Night' }] }),
      getTags: () => [{ name: 'lamp', bit: 1 }],
      farLight: (_w: string, ask?: unknown) => {
        if (ask !== undefined) asked.posts.push(ask);
        return Promise.resolve(answers[Math.min(at++, answers.length - 1)]!);
      },
    },
    viewport: {
      getLighting: () => asked.lighting,
      setLighting: (m: string) => void (asked.lighting = m),
      previewEnvironmentBlend: (v: { weights: [string, number][] } | null) => {
        const was = shown;
        shown = v;
        asked.shown.push(v === null ? '' : v.weights[0]![0]);
        return was;
      },
      voxelWorlds: { farLightLook: () => Promise.resolve({ sun: null, sky: [], lamps: [], materials: { 1: [asked.shown.length] } }), lightBaked: (w: string) => void asked.baked.push(w) },
    },
    sceneId: 'main',
    onProgress: () => undefined,
  } as unknown as FarLightRunDeps;
  return { deps, asked };
}

describe('"Bake far light"', () => {
  it('shows each look in turn, sends them in one bake, follows it to its end and puts the view back', async () => {
    const h = host([info(job('waiting')), info(job('baking', 2)), info(job('done', 4), [bake(''), bake('night')])]);
    const r = await runFarLightBake(h.deps);
    expect(r).toEqual({ ok: true, message: 'Baked the far light in 2 s: 2 looks, 2.0 MB.' });
    expect(h.asked.shown).toEqual(['', 'night', 'dusk']);
    expect(h.asked.lighting).toBe('editor');
    expect(h.asked.posts).toHaveLength(1);
    expect((h.asked.posts[0] as { looks: { sceneId: string; presetId: string }[] }).looks.map((l) => [l.sceneId, l.presetId])).toEqual([['main', ''], ['main', 'night']]);
    expect(h.asked.baked).toEqual(['city']);
  });

  it('says why it did not bake: no world, a refusal, a failed bake', async () => {
    expect(await runFarLightBake(host([], []).deps)).toEqual({ ok: false, message: 'the scene has no voxel world' });
    expect(await runFarLightBake(host(['being baked already']).deps)).toEqual({ ok: false, message: 'being baked already' });
    expect(await runFarLightBake(host([info(job('failed', 0, 'no room'))]).deps)).toEqual({ ok: false, message: 'no room' });
  });

  it('stopped while the bake runs: the backend is told to stop it', async () => {
    const h = host([info(job('baking', 1)), info({ ...job('baking')!, state: 'stopped' })]);
    const stop = new AbortController();
    const run = runFarLightBake({ ...h.deps, signal: stop.signal, onProgress: (t) => void (t.startsWith('baking') && stop.abort()) });
    expect(await run).toEqual({ ok: false, message: 'stopped' });
    expect(h.asked.posts.at(-1)).toEqual({ cancel: true });
  });

  it('names the scene’s worlds once, the bakes’ size, and what they lack', () => {
    const e = [world('a', 'city'), world('b', 'city'), world('c', 'cave', 'other'), world('d', 'off', 'main', false)] as unknown as Parameters<typeof voxelWorldsOf>[0];
    expect(voxelWorldsOf(e, 'main')).toEqual(['city']);
    expect(farLightSummary([info(null)], 'main')).toBeNull();
    expect(farLightSummary([info(null, [bake('')])], 'main')).toBe('1 look, 1.0 MB');
    const presets = [{ id: 'night', name: 'Night' }];
    expect(farLightBehind([info(null, [bake(''), bake('night')])], 'main', presets)).toBeNull();
    expect(farLightBehind([info(null, [bake('', 4)])], 'main', presets)).toBe('no bake for Night; city edited since');
  });
});
