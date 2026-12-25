/** The static models as the surface cache holds them: looked at a few a frame, and what changed told once all were. */
import { buildDistanceBrickSet, encodeDistanceBricks } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { StaticModels, type ModelChanges, type SurfaceHostModel } from './surface-models';

type V3 = [number, number, number];

/** A model file of boxes side by side, one for each piece. */
function file(...pieces: string[]): Uint8Array {
  return encodeDistanceBricks({
    sets: pieces.map((piece, i) => {
      const positions = Array.from({ length: 8 }, (_, k) => [i * 2 + (k & 1), (k >> 1) & 1, k >> 2] as V3);
      const quads = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
      return buildDistanceBrickSet(piece, [{ positions, triangles: quads.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]] as V3[]), uv1: null }])!;
    }),
  });
}

const at = (x: number, z = 0): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, z, 1];
const NEVER = (): boolean => false;
const ALWAYS = (): boolean => true;

/** Models over files that are read when told to be. */
function scene(files: Record<string, Uint8Array | null>): { models: SurfaceHostModel[]; statics: StaticModels; asked: string[]; arrive: (id: string) => Promise<void>; fail: (id: string) => Promise<void>; arrivals: () => number; through: () => ModelChanges } {
  const models: SurfaceHostModel[] = [];
  const asked: string[] = [];
  const waiting = new Map<string, { ok: (b: Uint8Array) => void; no: (e: Error) => void }>();
  let arrivals = 0;
  // One record for all, as the page's walk over its objects gives them.
  const one = { id: '', assetId: '', version: 0, piece: null as string | null, world: [] as ArrayLike<number>, layers: undefined as number | undefined };
  function* each(): Iterable<SurfaceHostModel> {
    for (const m of [...models]) yield Object.assign(one, { layers: undefined }, m);
  }
  const statics = new StaticModels(
    {
      models: each,
      bricks: (assetId) => {
        asked.push(assetId);
        return files[assetId] === null ? null : new Promise((ok, no) => waiting.set(assetId, { ok, no }));
      },
    },
    () => (arrivals += 1),
  );
  const settle = async (id: string, how: (w: { ok: (b: Uint8Array) => void; no: (e: Error) => void }) => void): Promise<void> => {
    how(waiting.get(id)!);
    await Promise.resolve();
    await Promise.resolve();
  };
  return {
    models,
    statics,
    asked,
    arrive: (id) => settle(id, (w) => w.ok(files[id]!)),
    fail: (id) => settle(id, (w) => w.no(new Error('not there'))),
    arrivals: () => arrivals,
    through: () => {
      for (;;) {
        const found = statics.step(ALWAYS);
        if (found !== null) return found;
      }
    },
  };
}
const placed = (id: string, x: number, over: Partial<SurfaceHostModel> = {}): SurfaceHostModel => ({ id, assetId: 'crate', version: 1, piece: null, world: at(x), ...over });

describe('the static models of the light', () => {
  it('looks at some of them a frame, and tells what changed once it has seen them all', async () => {
    const s = scene({ crate: file('') });
    for (let i = 0; i < 500; i += 1) s.models.push(placed(`m${i}`, i * 3));
    s.through();
    await s.arrive('crate');
    // No time at all: it goes on through them all the same, and says nothing before the end.
    const looks: (ModelChanges | null)[] = [];
    do looks.push(s.statics.step(NEVER));
    while (looks.at(-1) === null && looks.length < 1000);
    // Those whose tiles are made count for many that stand as they stood.
    expect(looks.length).toBeGreaterThan(60);
    expect(looks.at(-1)!.came.size).toBe(500);
    expect(s.statics.looking).toBe(false);
    // All stand still: fewer, longer looks, and nothing to tell.
    let still = 0;
    for (;;) {
      still += 1;
      const found = s.statics.step(NEVER);
      if (found === null) {
        expect([s.statics.looking, s.statics.found]).toEqual([true, 0]);
        continue;
      }
      expect([found.went.length, found.came.size, found.layers.size]).toEqual([0, 0, 0]);
      break;
    }
    expect(still).toBeLessThan(10);
    expect(still).toBeGreaterThan(5);
    // With time, one look sees all.
    expect(s.statics.step(ALWAYS)).not.toBeNull();
  });

  it('a model that moved, left, came or is another now: its old tiles went, its new ones came', async () => {
    const s = scene({ crate: file(''), shelf: file('a', 'b') });
    s.models.push(placed('stays', 0), placed('moves', 3), placed('leaves', 6), placed('swaps', 9));
    expect(s.through().came.size).toBe(0);
    await s.arrive('crate');
    const first = s.through();
    expect([...first.came.keys()].sort()).toEqual(['leaves/', 'moves/', 'stays/', 'swaps/']);
    expect(first.went).toEqual([]);
    const tileOf = new Map(first.came);
    s.models.splice(1, 3, placed('moves', 3.5), placed('swaps', 9, { assetId: 'shelf' }), placed('comes', 12));
    // The shelf's file is not here yet: its tiles come with it.
    const second = s.through();
    expect(second.went.map((t) => t.key).sort()).toEqual(['leaves/', 'moves/', 'swaps/']);
    for (const t of second.went) expect(t).toBe(tileOf.get(t.key));
    expect([...second.came.keys()].sort()).toEqual(['comes/', 'moves/']);
    expect(second.came.get('moves/')!.version).not.toBe(tileOf.get('moves/')!.version);
    expect(second.came.get('moves/')!.min[0]).toBeCloseTo(tileOf.get('moves/')!.min[0]! + 0.5, 5);
    await s.arrive('shelf');
    expect([...s.through().came.keys()].sort()).toEqual(['swaps/a', 'swaps/b']);
    // One piece of it placed alone.
    s.models[2] = placed('swaps', 9, { assetId: 'shelf', piece: 'b' });
    const third = s.through();
    expect(third.went.map((t) => t.key).sort()).toEqual(['swaps/a', 'swaps/b']);
    expect([...third.came.keys()]).toEqual(['swaps/b']);
    // A move under a millimetre is none.
    s.models[0] = placed('stays', 0.0002);
    const none = s.through();
    expect([none.went.length, none.came.size]).toEqual([0, 0]);
  });

  it('light layers: told with the tiles that came, and alone where only they changed', async () => {
    const s = scene({ crate: file('') });
    s.models.push(placed('a', 0, { layers: 2 }), placed('b', 3));
    s.through();
    await s.arrive('crate');
    expect([...s.through().layers]).toEqual([['a/', 2], ['b/', undefined]]);
    s.models[1] = placed('b', 3, { layers: 4 });
    const found = s.through();
    expect([...found.layers]).toEqual([['b/', 4]]);
    expect([found.went.length, found.came.size]).toEqual([0, 0]);
  });

  it('a file is read once for all its models; one that is missing or broken gives none', async () => {
    const s = scene({ crate: file(''), none: null, broken: new Uint8Array([1, 2, 3, 4]), lost: file('') });
    for (const assetId of ['crate', 'crate', 'none', 'broken', 'lost']) s.models.push(placed(`${assetId}${s.models.length}`, s.models.length * 3, { assetId }));
    s.through();
    expect(s.asked).toEqual(['crate', 'none', 'broken', 'lost']);
    expect(s.statics.reading).toBe(3);
    await s.arrive('crate');
    await s.arrive('broken');
    await s.fail('lost');
    expect([s.statics.reading, s.arrivals()]).toEqual([0, 2]);
    expect([...s.through().came.keys()]).toEqual(['crate0/', 'crate1/']);
    s.through();
    expect(s.asked).toHaveLength(4);
  });

  it('a look given up begins again at the first model, and forgets nothing it had found', async () => {
    const s = scene({ crate: file('') });
    for (let i = 0; i < 40; i += 1) s.models.push(placed(`m${i}`, i * 3));
    s.through();
    await s.arrive('crate');
    expect(s.statics.step(NEVER)).toBeNull();
    const found = s.statics.found;
    expect(found).toBeGreaterThan(0);
    expect(found).toBeLessThan(40);
    s.statics.drop();
    expect(s.statics.looking).toBe(false);
    // One of those already found leaves again before anyone heard of it.
    s.models.shift();
    const all = s.through();
    expect(all.came.size).toBe(39);
    expect(all.went).toEqual([]);
  });
});
