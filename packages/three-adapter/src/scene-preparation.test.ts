/** A scene's preparation and its saved lighting: waited for with the rest, and kept for as long as a preparation of the scene is. */
import { describe, expect, it } from 'vitest';

import { createScenePreparations } from './scene-preparation';

/** Preparations whose scenes' light is ready once `came` is called; `held` says whose is kept. */
function preparations(lit = true) {
  const held: string[] = [];
  const waiting: (() => void)[] = [];
  const light = (sceneId: string) => {
    held.push(sceneId);
    return { ready: new Promise<void>((done) => waiting.push(done)), release: () => void held.splice(held.indexOf(sceneId), 1) };
  };
  const p = createScenePreparations({ disposed: () => false, realization: () => null, materialLibrary: null, light: lit ? light : () => null });
  return { p, held, came: () => waiting.splice(0).forEach((done) => done()) };
}
/** Whether a promise is done now. */
const done = async (p: Promise<void>): Promise<boolean> => {
  let is = false;
  void p.then(() => (is = true));
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  return is;
};

describe("a scene's preparation", () => {
  it('waits for its saved lighting, where some is drawn', async () => {
    const { p, came } = preparations();
    const { ready } = p.prepare('zone', []);
    expect(await done(ready)).toBe(false);
    came();
    expect(await done(ready)).toBe(true);
    expect(await done(preparations(false).p.prepare('zone', []).ready)).toBe(true);
  });

  it('keeps the light until the scene is realized or let go, whichever preparation of it was the first', () => {
    const { p, held } = preparations();
    const first = p.prepare('zone', []);
    p.prepare('other', []);
    const second = p.prepare('zone', []);
    expect(held).toEqual(['other', 'zone']);
    // The first was replaced: letting it go again takes nothing from the second.
    first.release();
    expect(held).toEqual(['other', 'zone']);
    second.release();
    second.release();
    expect(held).toEqual(['other']);
    p.realized('other');
    p.realized('other');
    expect(held).toEqual([]);
  });
});
