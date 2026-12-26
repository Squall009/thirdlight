/** An asset while its settings are changed: what is asked of Studio, and what is shown of the answers, whatever their order. */
import type { StudioMade, StudioOpened, StudioRecipe } from '@thirdlight/protocol';
import { describe, expect, it } from 'vitest';

import type { StudioResult } from './studio-link';
import { StudioTweaks, type TweakHost } from './studio-tweak';

const RECIPE: StudioRecipe = { name: 'crate', kind: 'crate', seed: 1, settings: { width: 1, lid: 1 }, materials: { wood: { colour: null } } };
const opened = (more: Partial<StudioOpened> = {}): StudioOpened => ({ path: 'art/crate.studio.json', recipe: RECIPE, saved: { name: 'crate', version: 2 }, label: 'Crate', pack: false, settings: [], slots: [], presets: [], ...more });
const wide = (width: number) => (r: StudioRecipe): StudioRecipe => ({ ...r, settings: { ...r.settings, width } });
/** Let everything that is ready go on. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

/** A Studio that answers when the test says so. Each request is named after what it is for and the width asked for. */
function studio(open: StudioResult<{ readonly opened: StudioOpened }> = { ok: true, opened: opened() }) {
  const waiting = new Map<string, (fails?: string) => void>();
  const asked: string[] = [];
  let timer: (() => void) | null = null;
  const later = <T>(name: string, value: T): Promise<StudioResult<T>> => {
    asked.push(name);
    return new Promise((go) => waiting.set(name, (fails) => go(fails === undefined ? { ok: true, ...value } : { ok: false, error: { code: 'studio_refused', message: fails } })));
  };
  const host: TweakHost = {
    open: () => Promise.resolve(open),
    shape: (_path, r, scenes) => later(`${scenes === null ? 'laid out' : `shape in ${scenes.join()}`} ${r.settings['width']!}`, { shape: r.settings['width']! > 100 ? null : new Uint8Array([r.settings['width']!]) }),
    make: (_path, r) => later(`make ${r.settings['width']!}`, { made: { files: [{ name: 'crate.glb', sha256: `digest-${r.settings['width']!}`, bytes: 9 }], triangles: { '': 12 }, warnings: [] } satisfies StudioMade }),
    file: (digest) => Promise.resolve(new TextEncoder().encode(digest)),
    scenes: () => ['level'],
    later: (_ms, run) => {
      timer = run;
      return () => void (timer = null);
    },
  };
  const tweaks = new StudioTweaks(host);
  return {
    tweaks,
    asked,
    /** Answer a request (`fails`: with a no). */
    answer: async (name: string, fails?: string): Promise<void> => {
      waiting.get(name)!(fails);
      waiting.delete(name);
      await settle();
    },
    /** The settings have not moved for a while. */
    rest: async (): Promise<void> => {
      const run = timer;
      timer = null;
      run?.();
      await settle();
    },
    /** What is shown by itself and in the scene, and whether the settings' own finished asset is there. */
    shown: () => {
      const t = tweaks.get();
      const text = (m: { stage: string; bytes: Uint8Array } | null | undefined): string | null => (m == null ? null : `${m.stage} ${m.stage === 'rough' ? m.bytes[0]! : new TextDecoder().decode(m.bytes)}`);
      return [text(t?.alone), text(t?.placed), t?.made != null];
    },
  };
}

describe('an asset while its settings are changed', () => {
  it('shows a rough shape at once and the finished asset once the settings rest', async () => {
    const s = studio();
    await s.tweaks.open('art/crate.studio.json', false);
    expect([s.tweaks.get(), s.asked]).toEqual([{ path: 'art/crate.studio.json', opened: opened(), recipe: RECIPE, changed: false, differs: false, alone: null, placed: null, made: null, applying: false, problem: null }, []]);

    s.tweaks.set(wide(2));
    expect([s.asked, s.tweaks.get()!.differs]).toEqual([['shape in level 2'], true]);
    await s.answer('shape in level 2');
    expect(s.shown()).toEqual(['rough 2', 'rough 2', false]);
    await s.rest();
    await s.answer('make 2');
    expect(s.shown()).toEqual(['finished digest-2', 'finished digest-2', true]);
    expect(s.tweaks.get()!.alone!.digest).toBe('digest-2');

    // Other settings: what is shown stays until there is something nearer, and is not said to be them.
    s.tweaks.set(wide(3));
    expect(s.shown()).toEqual(['finished digest-2', 'finished digest-2', false]);
    // Back to how it was: as it is in the project, whatever still comes.
    s.tweaks.set(wide(1));
    expect([s.shown(), s.tweaks.get()!.differs]).toEqual([[null, null, false], false]);
    await s.answer('shape in level 3');
    await s.rest();
    expect([s.shown(), s.asked]).toEqual([[null, null, false], ['shape in level 2', 'make 2', 'shape in level 3']]);
  });

  it('asks for the newest settings only, one request of each sort at a time', async () => {
    const s = studio();
    await s.tweaks.open('art/crate.studio.json', false);
    for (const width of [2, 3, 4, 5]) s.tweaks.set(wide(width));
    expect(s.asked).toEqual(['shape in level 2']);
    await s.answer('shape in level 2');
    // On the way there it is shown; the ones between are never asked for.
    expect([s.shown()[0], s.asked]).toEqual(['rough 2', ['shape in level 2', 'shape in level 5']]);
    await s.rest();
    expect(s.asked.slice(2)).toEqual(['make 5']);
    // The settings move on while the finished one is made: it is not theirs, and theirs is made once they rest.
    s.tweaks.set(wide(6));
    await s.answer('make 5');
    expect([s.shown()[2], s.asked.slice(3)]).toEqual([false, []]);
    await s.answer('shape in level 5');
    await s.rest();
    expect(s.asked.slice(3)).toEqual(['shape in level 6', 'make 6']);
    // They rest again before that one is there: the next is made right after it.
    s.tweaks.set(wide(7));
    await s.rest();
    await s.answer('make 6');
    expect([s.shown()[2], s.asked.slice(5)]).toEqual([false, ['make 7']]);
    await s.answer('make 7');
    // A rough shape that comes after the finished asset does not take its place.
    await s.answer('shape in level 6');
    expect(s.shown()).toEqual(['finished digest-7', 'finished digest-7', true]);
    expect(s.asked.slice(6)).toEqual([]);
  });

  it('shows a pack laid out by itself first, then the pieces the scene has', async () => {
    const s = studio({ ok: true, opened: opened({ pack: true }) });
    await s.tweaks.open('art/crate.studio.json', false);
    s.tweaks.set(wide(2));
    s.tweaks.set(wide(3));
    await s.answer('laid out 2');
    // Moved on: its pieces are not asked for any more.
    expect([s.shown(), s.asked]).toEqual([['rough 2', null, false], ['laid out 2', 'laid out 3']]);
    await s.answer('laid out 3');
    await s.answer('shape in level 3');
    expect(s.shown()).toEqual(['rough 3', 'rough 3', false]);
    // The scene has none of it.
    s.tweaks.set(wide(101));
    await s.answer('laid out 101');
    await s.answer('shape in level 101');
    expect(s.shown()[1]).toBeNull();
  });

  it('is what Studio has saved by now when the project has an older one', async () => {
    const s = studio();
    await s.tweaks.open('art/crate.studio.json', true);
    expect([s.tweaks.get()!.differs, s.tweaks.get()!.changed, s.asked]).toEqual([true, false, ['shape in level 1']]);
    s.tweaks.set(wide(2));
    s.tweaks.set(wide(1));
    expect(s.tweaks.get()!.differs).toBe(true);
  });

  it('says what went wrong, and tries once more when asked to', async () => {
    const s = studio();
    await s.tweaks.open('art/crate.studio.json', false);
    s.tweaks.set(wide(2));
    await s.answer('shape in level 2', 'no shape');
    await s.rest();
    await s.answer('make 2', 'too many triangles');
    expect([s.shown(), s.tweaks.get()!.problem, s.asked.length]).toEqual([[null, null, false], { refused: true, why: 'too many triangles' }, 2]);
    s.tweaks.again();
    expect(s.tweaks.get()!.problem).toBeNull();
    await s.rest();
    await s.answer('make 2');
    expect(s.shown()[2]).toBe(true);

    const away = studio({ ok: false, error: { code: 'studio_unavailable', message: 'nothing is running there' } });
    await away.tweaks.open('art/crate.studio.json', false);
    expect([away.tweaks.get()!.problem, away.tweaks.get()!.opened]).toEqual([{ refused: false, why: 'nothing is running there' }, null]);
    away.tweaks.set(wide(2));
    expect(away.asked).toEqual([]);
  });

  it('changes nothing while it goes into the project, and shows nothing once it is closed', async () => {
    const s = studio();
    let told = 0;
    const stop = s.tweaks.subscribe(() => void (told += 1));
    await s.tweaks.open('art/crate.studio.json', false);
    s.tweaks.set(wide(2));
    s.tweaks.applying(true);
    s.tweaks.set(wide(3));
    expect(s.tweaks.get()!.recipe!.settings['width']).toBe(2);
    s.tweaks.applying(false);
    s.tweaks.close();
    expect(s.tweaks.get()).toBeNull();
    await s.answer('shape in level 2');
    await s.rest();
    expect([s.tweaks.get(), s.asked]).toEqual([null, ['shape in level 2']]);
    const before = told;
    stop();
    // Another one: what was still coming for the first is none of its.
    const first = s.tweaks.open('art/crate.studio.json', false);
    await s.tweaks.open('art/barrel.studio.json', false);
    await first;
    expect([s.tweaks.get()!.path, told]).toEqual(['art/barrel.studio.json', before]);
  });
});
