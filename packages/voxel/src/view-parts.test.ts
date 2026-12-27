import { describe, expect, it } from 'vitest';
import { DEFAULT_STREAM_RING } from './stream-ring';
import { inViewPart, PART_STEP_CELLS, ViewParts, type ViewPart } from './view-parts';

const ring = DEFAULT_STREAM_RING;
const WHOLE = ring.unloadRadius + PART_STEP_CELLS;
const view = (name: string, x: number, z: number, of = ring) => ({ view: name, at: { x, y: 40, z }, ring: of });

describe('what each view of a split screen shows of the near field', () => {
  it('is nothing to tell of the only view, whose picture shows everything', () => {
    const parts = new ViewParts();
    for (const x of [0, 10, 100, 5000]) expect(parts.follow([view('main', x, -20)])).toBe(false);
    expect(parts.now[0]!.reach).toBe(WHOLE);
  });

  it('is all that is loaded round each of several, and stays until that has gone a step', () => {
    const parts = new ViewParts();
    const second = view('player-2', 900, 0);
    parts.follow([view('main', 100.5, -20)]);
    expect(parts.follow([view('main', 100.5, -20), second])).toBe(true);
    expect(parts.now).toEqual([{ view: 'main', at: [100, -20], reach: WHOLE }, { view: 'player-2', at: [900, 0], reach: WHOLE }]);
    // Whatever is loaded round the view is in its part, wherever within a step of the centre it stands.
    const held = parts.now;
    expect(parts.follow([view('main', 100 + PART_STEP_CELLS - 1, -20), second])).toBe(false);
    expect(parts.now).toBe(held);
    expect(inViewPart(held[0]!, 100 + PART_STEP_CELLS - 1 + ring.unloadRadius, -20, 32)).toBe(true);
    expect(parts.follow([view('main', 100 + PART_STEP_CELLS, -20), second])).toBe(true);
    expect(parts.now[0]).toEqual({ view: 'main', at: [100 + PART_STEP_CELLS, -20], reach: WHOLE });
    // The one that stays when the others go still shows its part, and is told it.
    expect(parts.follow([view('main', 100 + PART_STEP_CELLS, -20)])).toBe(true);
    expect(parts.now.length).toBe(1);
  });

  it('is whole at once for a view that comes, and for one that jumps', () => {
    const parts = new ViewParts();
    const main = view('main', 0, 0);
    parts.follow([main, view('player-2', 900, 0)]);
    expect(parts.now[1]).toEqual({ view: 'player-2', at: [900, 0], reach: WHOLE });
    expect(parts.follow([main, view('player-2', 0, 3000)])).toBe(true);
    expect(parts.now[1]).toEqual({ view: 'player-2', at: [0, 3000], reach: WHOLE });
    expect(parts.follow([main, view('player-2', 0, 3000)])).toBe(false);
  });

  it('keeps each view\'s own as others come, go and move, and follows a ring that narrows', () => {
    const parts = new ViewParts();
    parts.follow([view('main', 0, 0)]);
    const [main] = parts.now;
    parts.follow([view('main', 0, 0), view('player-2', 40, 0), view('player-3', 5000, 0)]);
    expect(parts.now.map((p) => [p.view, p.reach])).toEqual([['main', WHOLE], ['player-2', WHOLE], ['player-3', WHOLE]]);
    expect(parts.now[0]).toBe(main);
    const third = parts.now[2];
    parts.follow([view('main', 0, 0), view('player-3', 5000, 0)]);
    expect([parts.now[0], parts.now[1]]).toEqual([main, third]);
    const narrow = { ...ring, loadRadius: 128, unloadRadius: 160 };
    parts.follow([view('main', 0, 0, narrow), view('player-3', 5000, 0)]);
    expect(parts.now.map((p) => p.reach)).toEqual([160 + PART_STEP_CELLS, WHOLE]);
  });

  it('takes a square of ground by its nearest point, everything where there is no part', () => {
    const part: ViewPart = { view: 'main', at: [0, 0], reach: 100 };
    const cases: [number, number, number, boolean][] = [[-16, -16, 32, true], [100, 0, 32, true], [101, 0, 32, false], [-132, 0, 32, true], [-133, 0, 32, false], [64, 96, 32, false], [64, 64, 128, true], [-300, -300, 256, true]];
    for (const [x, z, side, there] of cases) expect([x, z, inViewPart(part, x, z, side)]).toEqual([x, z, there]);
    expect(inViewPart(null, 1e6, 1e6, 1)).toBe(true);
  });
});
