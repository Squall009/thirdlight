import { describe, expect, it } from 'vitest';
import { DEFAULT_STREAM_RING } from './stream-ring';
import { inViewPart, PART_GROWS_CELLS, PART_STEP_CELLS, ViewParts, type ViewPart } from './view-parts';

const ring = DEFAULT_STREAM_RING;
const WHOLE = ring.unloadRadius + PART_STEP_CELLS;
const view = (name: string, x: number, z: number, of = ring) => ({ view: name, at: { x, y: 40, z }, ring: of });

/** Followed until nothing changes; how many updates changed something. */
function settle(parts: ViewParts, ...views: Parameters<ViewParts['follow']>[0]): number {
  let n = 0;
  while (parts.follow(views)) n++;
  return n;
}

describe('what each view of a split screen draws of the near field', () => {
  it('is nothing to tell of the only view, whose picture draws everything', () => {
    const parts = new ViewParts();
    for (const x of [0, 10, 100, 5000]) expect(parts.follow([view('main', x, -20)])).toBe(false);
    expect([parts.now[0]!.reach, parts.growing]).toEqual([WHOLE, false]);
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
    // The one that stays when the others go still draws its part, and is told it.
    expect(parts.follow([view('main', 100 + PART_STEP_CELLS, -20)])).toBe(true);
    expect(parts.now.length).toBe(1);
  });

  it('is whole for a view that comes, and grows again from one of several that jumps', () => {
    const parts = new ViewParts();
    const main = view('main', 0, 0);
    // (The picture of one that comes is still to be made, and is given what is in its part in pieces.)
    parts.follow([main, view('player-2', 900, 0)]);
    expect([parts.now[1], parts.growing]).toEqual([{ view: 'player-2', at: [900, 0], reach: WHOLE }, false]);
    // A step on, it follows whole as it is; far off it starts from its centre, a ring an update.
    parts.follow([main, view('player-2', 900 + PART_STEP_CELLS, 0)]);
    expect(parts.now[1]).toEqual({ view: 'player-2', at: [900 + PART_STEP_CELLS, 0], reach: WHOLE });
    const far = view('player-2', 0, 3000);
    parts.follow([main, far]);
    expect([parts.now[1], parts.growing]).toEqual([{ view: 'player-2', at: [0, 3000], reach: PART_GROWS_CELLS }, true]);
    expect(settle(parts, main, far)).toBe(Math.ceil(WHOLE / PART_GROWS_CELLS) - 1);
    expect([parts.now[1]!.reach, parts.growing]).toEqual([WHOLE, false]);
  });

  it('grows after a jump of the last view too, but not of one that was always alone', () => {
    const jump = (parts: ViewParts): number => {
      parts.follow([view('main', 5000, 0)]);
      return parts.now[0]!.reach;
    };
    const alone = new ViewParts();
    alone.follow([view('main', 0, 0)]);
    expect(jump(alone)).toBe(WHOLE);
    // The first player left: the first picture is the other's now, who stands far from there.
    const left = new ViewParts();
    left.follow([view('main', 0, 0), view('player-2', 5000, 0)]);
    expect(jump(left)).toBe(PART_GROWS_CELLS);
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
