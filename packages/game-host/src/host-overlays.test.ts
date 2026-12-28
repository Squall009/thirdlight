/** The letterbox bars and the fade the host lays over the pictures, on a stand-in page. */
import type { Runtime } from '@thirdlight/runtime';
import { describe, expect, it } from 'vitest';

import { HostOverlays } from './host-overlays';
import type { HostRenderAdapter, PicturePart } from './host-types';
import { El, elementsOf, fakeDom } from './test-dom';

function overlays() {
  const container = new El('div');
  /** What the adapter was told before each frame: whether anything of its picture can be seen. */
  const covered: boolean[] = [];
  const now = { screenHides: false, lenses: {} as Record<string, number>, screen: null as { letterbox: number; opacity: number; fade: string } | null, pictures: null as readonly PicturePart[] | null };
  const runtime = {
    readCameraView: (_p: number[], _r: number[], view = 'main') => ({ fovY: 60, near: 0.1, far: 100, letterbox: now.lenses[view] ?? 0 }),
    timelineView: () => (now.screen === null ? null : { screen: now.screen }),
  } as unknown as Runtime;
  const over = new HostOverlays({ dom: () => fakeDom as never, container: container as never, adapter: () => ({ pictureParts: () => now.pictures, pictureCovered: (on: boolean) => void covered.push(on) }) as unknown as HostRenderAdapter, screenHides: () => now.screenHides });
  /** Where the bars that show are, a pair for each picture. */
  const bars = (): string[][] => {
    over.frame(runtime);
    const css = (edge: string): string[] => elementsOf(container, (e) => e.attrs['data-tl-letterbox'] === edge).map((e) => e.style['cssText']!);
    const bottoms = css('bottom');
    return css('top')
      .map((top, i) => [top, bottoms[i]!])
      .filter(([top]) => !top!.includes('display:none'))
      .map((pair) => pair.map((c) => c.replace('position:fixed;', '').replace(';background:#000;pointer-events:none;z-index:4;', '')));
  };
  return { over, container, now, bars, runtime, covered };
}

const LEFT = { left: 0, top: 0, width: 640, height: 720 };
const RIGHT = { left: 644, top: 0, width: 640, height: 720 };

describe('what the host lays over the pictures', () => {
  it('one picture has the camera\'s bars or a timeline\'s, the larger ones, in shares of the page', () => {
    const { now, bars, container, over } = overlays();
    expect([bars(), container.children]).toEqual([[], []]);
    now.lenses['main'] = 0.12;
    expect(bars()).toEqual([['left:0;right:0;top:0;height:12%', 'left:0;right:0;bottom:0;height:12%']]);
    now.screen = { letterbox: 0.2, opacity: 0, fade: '#000000' };
    expect(bars()[0]![0]).toBe('left:0;right:0;top:0;height:20%');
    [now.lenses['main'], now.screen] = [0, null];
    expect(bars()).toEqual([]);
    over.dispose();
    expect(container.children).toEqual([]);
  });

  it('each picture of a split screen has those of its own camera; a timeline\'s are over the whole page', () => {
    const { now, bars } = overlays();
    now.lenses = { main: 0, 'player-2': 0.1 };
    now.pictures = [{ view: 'main', part: LEFT, shown: LEFT }, { view: 'player-2', part: RIGHT, shown: RIGHT }];
    expect(bars()).toEqual([['left:644px;width:640px;top:0px;height:72px', 'left:644px;width:640px;top:648px;height:72px']]);
    now.lenses['main'] = 0.25;
    now.screen = { letterbox: 0.05, opacity: 0, fade: '#000000' };
    expect(bars().map(([top]) => top)).toEqual(['left:0px;width:640px;top:0px;height:180px', 'left:644px;width:640px;top:0px;height:72px', 'left:0;right:0;top:0;height:5%']);
    // One shot for everybody has one pair again.
    now.pictures = [{ view: 'main', part: LEFT, shown: { left: 0, top: 0, width: 1284, height: 720 } }, { view: 'player-2', part: RIGHT, shown: null }];
    expect(bars().map(([top]) => top)).toEqual(['left:0;right:0;top:0;height:25%']);
    // Of a picture a slanted line cuts, as much as is seen of it.
    const window = { left: 0, top: 0, width: 1284, height: 720 };
    now.screen = null;
    now.pictures = [
      { view: 'main', part: LEFT, shown: window, cut: { outline: [[1284, 0], [1284, 720], [0, 720]], window } },
      { view: 'player-2', part: RIGHT, shown: window, cut: { outline: [[0, 0], [1284, 0], [0, 720]], window } },
    ];
    expect(bars()[1]).toEqual([
      'left:0px;width:1284px;top:0px;height:72px;clip-path:polygon(0px 0px,1284px 0px,0px 720px)',
      'left:0px;width:1284px;top:648px;height:72px;clip-path:polygon(0px -648px,1284px -648px,0px 72px)',
    ]);
  });

  it('a timeline\'s fade lies over all of it', () => {
    const { over, now, container, runtime } = overlays();
    now.screen = { letterbox: 0, opacity: 0.5, fade: '#102030' };
    over.frame(runtime);
    const fade = container.children.find((e) => e.attrs['data-tl-fade'] !== undefined)!;
    expect([fade.attrs['data-tl-fade'], fade.style['cssText']]).toEqual(['0.5', 'position:fixed;inset:0;background:#102030;opacity:0.5;pointer-events:none;z-index:5;']);
    now.screen = null;
    over.frame(runtime);
    expect(fade.style['cssText']).toContain('display:none');
    over.dispose();
    expect(container.children).toEqual([]);
  });

  it('tells the adapter before each frame whether anything of its picture can be seen', () => {
    const { over, now, runtime, covered } = overlays();
    const fades = [null, 0.98, 1, 1, 0.5].map((opacity) => (opacity === null ? null : { letterbox: 0, opacity, fade: '#000000' }));
    for (now.screen of fades) over.frame(runtime);
    expect(covered).toEqual([false, false, true, true, false]);
    // A screen of the project's that hides it does as much as a fade.
    for (now.screenHides of [true, false]) over.frame(runtime);
    expect(covered.slice(5)).toEqual([true, false]);
  });
});
