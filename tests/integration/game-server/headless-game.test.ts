/**
 * A game's build run from its folder with no page (what a dedicated server
 * runs): its scripts, its physics, the scenes it loads as it goes, the names
 * scripts load by, and its saves, all through the real build.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { testTempBase } from '@thirdlight/backend/testing';
import { memoryProjectSaveBackend } from '@thirdlight/game-host';
import { openGameFolder, runGame } from '@thirdlight/game-server';
import { afterEach, describe, expect, it } from 'vitest';

import { writeGameFolder } from '../../support/game-folder';

type Any = any;
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const DT = 1 / 120;

const dirs: string[] = [];
const folder = (): string => {
  const d = mkdtempSync(join(testTempBase(), 'tl-game-folder-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const script = (step: string) => ({ text: `export default { instantiate() { return {}; }, step(state, ctx) { if (ctx.phase !== 'intent') return; ${step} } };\n` });
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

describe('a build run from its folder with no page', () => {
  it('steps its scripts and its physics, and loads the scene a script asks for', async () => {
    const dir = folder();
    await writeGameFolder(dir, {
      scenes: [
        {
          sceneId: 'scene-main',
          start: true,
          entities: [
            { id: 'floor', components: { transform: T([0, -0.5, 0]), collider: { shape: { type: 'box', hx: 10, hy: 0.5, hz: 10 } } } },
            { id: 'crate', components: { transform: T([0, 3, 0]), collider: { shape: { type: 'box', hx: 0.5, hy: 0.5, hz: 0.5 } }, physicsBody: {} } },
            { id: 'director', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'director', values: {} } } },
          ],
        },
        { sceneId: 'scene-two', entities: [{ id: 'lamp', components: { transform: T([4, 1, 0]) } }] },
      ],
      scripts: { director: script(`if (ctx.stepIndex === 5) ctx.scenes.load('scene-two'); `) },
    });
    const problems: string[] = [];
    const game = await runGame(await openGameFolder(dir), { onProblem: (code, message) => void problems.push(`${code}: ${message}`) });
    try {
      let now = 1;
      for (let i = 0; i < 240; i += 1) {
        now += DT;
        expect(game.frame(now)).toBe(true);
        if (i % 20 === 0) await settle();
      }
      const at = (id: string): number[] => {
        const p = [0, 0, 0];
        expect(game.runtime.readInterpolated!(id, p, [0, 0, 0, 1], [1, 1, 1]), id).toBe(true);
        return p;
      };
      expect(problems).toEqual([]);
      // The crate fell on the floor, and the scene the script asked for is there.
      expect(at('crate')[1]).toBeCloseTo(0.5, 1);
      expect(at('lamp')[0]).toBeCloseTo(4, 5);
      expect(game.runtime.sceneSet!().status['scene-two']).toBe('loaded');
      const d = game.runtime.getDiagnostics() as Any;
      expect(d.diagnostics.errors.filter((e: Any) => e.code !== 'behavior_log')).toEqual([]);
    } finally {
      await game.dispose();
    }
  });

  it('keeps its saves where the server keeps them, and hands them back', async () => {
    const dir = folder();
    await writeGameFolder(dir, {
      entities: [{ id: 'director', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'director', values: {} } } }],
      content: { saveSchema: { version: 1, slots: 2, sections: ['storage'] } },
      scripts: { director: script(`if (ctx.stepIndex === 3) { ctx.saves.write({ gold: 7 }); ctx.saves.save(1, { title: 'first' }); }`) },
    });
    const backend = memoryProjectSaveBackend();
    const opened = await openGameFolder(dir);
    const game = await runGame(opened, { saves: { backend, namespace: 'server' } });
    let now = 1;
    for (let i = 0; i < 20; i += 1) game.frame((now += DT));
    await game.dispose();
    const [meta, body] = await backend.read(['server:slot:1:meta', 'server:slot:1:body']);
    expect(JSON.parse(meta!)).toMatchObject({ slot: 1, title: 'first' });
    expect(JSON.parse(body!).doc).toEqual({ gold: 7 });
  });

  it('refuses a folder that holds no build, or one whose files were changed', async () => {
    const dir = folder();
    await expect(openGameFolder(dir)).rejects.toThrow(/no exported game/);
    await writeGameFolder(dir, { entities: [] });
    const { appendFileSync } = await import('node:fs');
    appendFileSync(join(dir, 'scene.json'), ' ');
    await expect(openGameFolder(dir)).rejects.toThrow(/scene\.json/);
  });
});
