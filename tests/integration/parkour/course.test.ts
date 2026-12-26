/**
 * The climbing starter's yard, made as a user makes the project and played
 * from its start to its end by a script: every station can be done with what
 * a player presses, the same in the page and in the simulation worker, and
 * the character's animator shows each move with a state of its own.
 */
import { resolve } from 'node:path';

import { createTestBackend } from '@thirdlight/backend/testing';
import { physics3DConfigOf } from '@thirdlight/runtime';
import { beforeAll, describe, expect, it } from 'vitest';

import { behaviorModule, play, SETTINGS, transformOf, type Any, type Mode, type Played } from './kit';
import { COURSE_LEGS, COURSE_SCRIPT } from './course';

const TOKEN = 'course-test-token';
const ORIGINS = { authoringOrigin: 'http://127.0.0.1:8501', previewOrigin: 'http://127.0.0.1:8502' };
/** Longer than the way takes (66 s of play): a leg that is not done shows as the one it stopped at. */
const STEPS = 70 * 120;

/** The scene as a game gets it, the script that plays it in place of the template's own (which only writes on the screen). */
let yard: { snapshot: Any; physics: Any };
let player = '';

beforeAll(async () => {
  const { backend, teardown } = await createTestBackend({ tokens: [{ token: TOKEN, scope: 'admin' }], authoringOrigins: [ORIGINS.authoringOrigin], ...ORIGINS, engineRoot: resolve(import.meta.dirname, '..', '..', '..') });
  try {
    const made = await fetch(`http://127.0.0.1:${backend.portAuthoring}/api/v1/admin/projects`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'yard', name: 'Yard', template: 'starter-climb' }),
    });
    expect(made.status, (await made.text()).slice(0, 600)).toBe(201);
    const read = backend._test.service.readCapturedV3('yard');
    if (!read.ok) throw new Error('no project');
    const { scene, content } = read.read as Any;
    const entities = scene.entities.map(({ components: { behavior: _own, ...components }, ...e }: Any) => ({ ...e, components }));
    player = entities.find((e: Any) => e.components.controller !== undefined).id;
    entities.push({ id: 'driver-0001', components: { transform: transformOf([0, 0, 0]), behavior: { behaviorId: 'drive', values: {} } } });
    yard = {
      snapshot: { snapshotId: 'yard@r1', projectId: 'yard', revision: 1, scene: { ...scene, revision: 1, entities }, animators: content.animators },
      physics: physics3DConfigOf(entities, { ...SETTINGS, ...content.settings }),
    };
  } finally {
    await teardown();
  }
}, 120_000);

describe('the climbing starter\'s yard', () => {
  it('can be played from its start to its end, the same in the page and in the worker, each move shown by its own state', async () => {
    const shown: string[] = [];
    const through = (mode: Mode): Promise<Played> =>
      play(mode, yard, () => ({}), STEPS, { behaviors: [behaviorModule('drive', COURSE_SCRIPT)], storage: true }, player, undefined, (rt) => shown.push(rt.animators.poseOf(player).state));
    const [page, worker] = await Promise.all([through('single'), through('worker')]);
    for (const { errors, saved } of [page, worker]) {
      expect(errors).toEqual([]);
      expect(saved['leg']).toBe('the end');
      expect(saved['done']).toEqual(COURSE_LEGS);
    }
    expect(worker.digests).toEqual(page.digests);
    // The state each move ends in. A grab is over before the crossfade into its state is: the hang after it shows the same one.
    const states = new Map<string, Set<string>>();
    page.steps.forEach((s, i) => {
      if (s.move === null || s.move === 'grab' || page.steps[i + 1]?.move === s.move) return;
      states.set(s.move, (states.get(s.move) ?? new Set()).add(shown[i]!));
    });
    expect(Object.fromEntries([...states].map(([move, by]) => [move, [...by]]))).toEqual({
      vault: ['Vault'],
      jumpUp: ['Jump up'],
      hang: ['Hang'],
      corner: ['Hang'],
      climbUp: ['Pull up'],
      wall: ['Wall'],
      leap: ['Leap'],
    });
  }, 120_000);
});
