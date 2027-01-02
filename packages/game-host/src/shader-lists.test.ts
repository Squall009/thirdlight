import { describe, expect, it, vi } from 'vitest';

import { holdReachedTextures, pageShaderLists, pageTextureLevels, type KeptLists } from './shader-lists';

const list = (key: string) => ({ v: 1 as const, texts: { t: 'wgsl' }, layouts: {}, programs: [{ key, name: key, levels: ['high'], of: { layout: 'auto' as const, compute: { module: 't' } } }] });
const file = async (engine: string, of = list('shipped')): Promise<ArrayBuffer> => new Response(new Blob([JSON.stringify({ engine, ...of })]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
const machine = (): KeptLists => {
  const all = new Map<string, unknown>();
  return { get: async (g) => all.get(g), put: async (g, v) => void all.set(g, structuredClone(v)) };
};
const keysOf = (lists: readonly { programs: readonly { key: string }[] }[]): string[] => lists.flatMap((l) => l.programs.map((p) => p.key));

describe('an exported page\'s shader lists', () => {
  it('are the shipped one and what this machine met, over any number of starts, until the build or its engine is another', async () => {
    const kept = machine();
    const start = (build: string, engine: string) => pageShaderLists({ file: () => file(engine), game: 'a', build, kept });
    const first = start('b1', 'e1');
    expect(keysOf(await first.read())).toEqual(['shipped']);
    first.keep(list('met'));
    const second = start('b1', 'e1');
    expect(keysOf(await second.read())).toEqual(['shipped', 'met']);
    second.keep(list('later'));
    expect(keysOf(await start('b1', 'e1').read()).sort()).toEqual(['later', 'met', 'shipped']);
    expect(keysOf(await start('b1', 'e2').read())).toEqual(['shipped']);
    expect(keysOf(await start('b2', 'e1').read())).toEqual(['shipped']);
  });

  it('are written a part at a time, and made one again once there are many', async () => {
    const all = new Map<string, unknown>();
    const kept: KeptLists = { get: async (g) => all.get(g), put: async (g, v) => void all.set(g, structuredClone(v)) };
    const start = () => pageShaderLists({ file: () => file('e'), game: 'a', build: 'b', kept });
    const first = start();
    await first.read();
    for (let i = 0; i < 9; i += 1) first.keep(list(`met${i}`));
    expect(keysOf([(all.get('a|8') as { list: ReturnType<typeof list> }).list])).toEqual(['met8']);
    const met = ['shipped', ...Array.from({ length: 9 }, (_, i) => `met${i}`)].sort();
    const second = start();
    expect(keysOf(await second.read()).sort()).toEqual(met);
    expect(keysOf([(all.get('a') as { list: ReturnType<typeof list> }).list]).sort()).toEqual(met.filter((k) => k !== 'shipped'));
    second.keep(list('later'));
    expect([...new Set(keysOf(await start().read()))].sort()).toEqual([...met, 'later'].sort());
  });

  it('are this machine\'s alone when the export has no file, and none where the browser keeps nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const gone = (kept: KeptLists | null) => pageShaderLists({ file: () => Promise.reject(new Error('404')), game: 'a', build: 'b', kept });
    const kept = machine();
    const first = gone(kept);
    expect(await first.read()).toEqual([]);
    first.keep(list('met'));
    expect(keysOf(await gone(kept).read())).toEqual(['met']);
    expect(await gone(null).read()).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('the levels a game\'s textures reached', () => {
  const file = (levels: object) => async () => new TextEncoder().encode(JSON.stringify({ v: 1, levels })).buffer as ArrayBuffer;
  const none = () => Promise.reject(new Error('404'));

  it('are there at its next start, beside its shaders and apart from another game\'s; what is no level is left out', async () => {
    const kept = machine();
    expect((await pageTextureLevels('a', none, kept).read()).size).toBe(0);
    pageTextureLevels('a', none, kept).keep(new Map([['bark', 0], ['wall', 2]]));
    expect(await pageTextureLevels('a', none, kept).read()).toEqual(new Map([['bark', 0], ['wall', 2]]));
    expect((await pageTextureLevels('b', none, kept).read()).size).toBe(0);
    await kept.put('b|textures', { bark: -1, wall: 'x', sky: 1 });
    expect(await pageTextureLevels('b', none, kept).read()).toEqual(new Map([['sky', 1]]));
  });

  it('are those the game ships at its first start, and the sharper of both later', async () => {
    const kept = machine();
    const shipped = file({ bark: 1, wall: 1, door: 'x' });
    expect(await pageTextureLevels('a', shipped, null).read()).toEqual(new Map([['bark', 1], ['wall', 1]]));
    await kept.put('a|textures', { bark: 0, wall: 3 });
    expect(await pageTextureLevels('a', shipped, kept).read()).toEqual(new Map([['bark', 0], ['wall', 1]]));
  });
});

describe('the textures a game reached, held ahead', () => {
  const page = () => {
    const opened: string[][] = [];
    const waits: (() => void)[] = [];
    let gone = 0;
    return { opened, waits, released: () => gone, adapter: { holdAssets: (_models: readonly string[], textures: readonly string[]) => { opened.push([...textures]); return { ready: new Promise<void>((ok) => void waits.push(ok)), release: () => void (gone += 1) }; } } };
  };
  const levels = (n: number) => ({ read: async () => new Map(Array.from({ length: n }, (_, i) => [`t${i}`, 0])) });
  const turn = () => new Promise((ok) => setTimeout(ok, 0));

  it('are opened a few at a time, all of them, and let go together', async () => {
    const p = page();
    const release = holdReachedTextures(levels(19), p.adapter);
    await turn();
    expect(p.opened.map((o) => o.length)).toEqual([8]);
    for (let i = 0; i < 3; i++) { p.waits[i]?.(); await turn(); }
    expect(p.opened.flat()).toEqual(Array.from({ length: 19 }, (_, i) => `t${i}`));
    release();
    expect(p.released()).toBe(3);
  });

  it('are opened no further once the page goes', async () => {
    const p = page();
    const release = holdReachedTextures(levels(19), p.adapter);
    await turn();
    release();
    p.waits[0]!();
    await turn();
    expect([p.opened.length, p.released()]).toEqual([1, 1]);
  });
});
