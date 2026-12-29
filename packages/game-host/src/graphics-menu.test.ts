/** The engine's in-game graphics menu over a small stand-in for a page: what it shows of a game's settings, and what each press does. */
import { describe, expect, it } from 'vitest';

import { DEFAULT_QUALITY_LEVELS, GRAPHICS_SETTINGS, graphicsBaseOf, graphicsSetting, validateUiDocuments, type GraphicsNeed } from '@thirdlight/project-model';

import type { UiEdges } from './dom';
import type { GraphicsConfig } from './graphics';
import { graphicsFixture } from './graphics-fixture';
import { GraphicsMenu } from './graphics-menu';
import { graphicsDocuments, graphicsLayout, graphicsReference, rowsHeight } from './graphics-menu-docs';
import { El, elementsOf, fakeDom, lieAt } from './test-dom';
import { createUiLayer } from './ui-layer';

const NONE: UiEdges = { up: false, down: false, left: false, right: false, submit: false, cancel: false, pause: false };

function page(o: { config?: Partial<GraphicsConfig>; view?: { width: number; height: number }; starts?: string } = {}) {
  const container = new El('div');
  const view = { ...(o.view ?? { width: 1280, height: 720 }) };
  const config = { levels: DEFAULT_QUALITY_LEVELS, base: graphicsBaseOf({}), ...o.config };
  const { graphics, told } = graphicsFixture({ ...config, starts: o.starts ?? 'medium' });
  const cost = { now: null as { fps: number; gpuMs: number | null; preparing?: boolean } | null };
  let turns = 0;
  const menu = new GraphicsMenu({
    layer: (hooks) => createUiLayer({ dom: fakeDom as never, container: container as never, documents: graphicsDocuments(config.levels.length), readArtifact: async () => new ArrayBuffer(0), engineAction: () => undefined, viewport: () => view, ...hooks }),
    graphics,
    config,
    cost: () => cost.now,
    view: () => view,
    turned: () => void (turns += 1),
  });
  const shown = (e: El): boolean => e.style['display'] !== 'none' && (e.parent === null || shown(e.parent));
  const all = (id: string): El[] => elementsOf(container, (e) => e.attrs['data-widget'] === id && shown(e));
  /** Put the rows and the tabs where a page has them: the keys find their way by it. */
  const lay = (): void => {
    all('preset').forEach((e, i) => lieAt(e, 24 + i * 105, 80, 99, 40));
    all('tab').forEach((e, i) => lieAt(e, 24 + i * 105, 160, 99, 30));
    all('row').forEach((e, i) => lieAt(e, 24, 200 + i * 42, 420, 38));
    ['reset', 'back'].forEach((id, i) => all(id).forEach((e) => lieAt(e, 24 + i * 214, 620, 206, 40)));
  };
  const frame = (): void => {
    menu.frame();
    lay();
  };
  const texts = (e: El | undefined): string => (e === undefined ? '' : elementsOf(e, (x) => x.textContent !== '' && shown(x)).map((x) => x.textContent).join(' '));
  return {
    menu,
    graphics,
    told,
    cost,
    view,
    turns: () => turns,
    press: (edges: Partial<UiEdges>) => (menu.edges({ ...NONE, ...edges }), frame()),
    click: (id: string, index?: number) => (all(id)[index ?? 0]!.fire('click'), frame()),
    show: () => (menu.show(), frame()),
    frame,
    rows: () => all('row').map(texts),
    tabs: () => all('tab').map(texts),
    presets: () => all('preset').map(texts),
    text: () => texts(container),
    focus: () => menu.observe().menu?.focus,
    disabled: (id: string) => all(id).map((e) => e.attrs['aria-disabled'] === 'true' || e.attrs['disabled'] !== undefined),
  };
}

describe('the graphics menu’s documents', () => {
  it('are documents a project could have, dressed by its theme', () => {
    for (const levels of [1, 3, 8]) {
      const errors: unknown[] = [];
      validateUiDocuments(graphicsDocuments(levels), '/uiDocuments', errors as never);
      expect(errors).toEqual([]);
    }
    const own = { background: '#112233' };
    const [dressed] = graphicsDocuments(3, [{ uiThemeId: 'a', name: 'A', styles: { graphicsPanel: own } }]);
    expect(dressed!.styles!['graphicsPanel']).toEqual(own);
  });

  it('fit in every view: the side panel where it can be read, the low one else', () => {
    const cases: [number, number, string][] = [[1280, 720, 'side'], [3840, 2160, 'side'], [1920, 1080, 'side'], [900, 480, 'low'], [844, 390, 'low'], [390, 844, 'side'], [500, 300, 'low']];
    for (const [width, height, layout] of cases) {
      expect([width, height, graphicsLayout({ width, height })]).toEqual([width, height, layout]);
      const high = layout === 'side' ? 744 : 460;
      const [w, h] = graphicsReference(graphicsLayout({ width, height }), [1280, 720], high, { width, height });
      expect(h).toBeGreaterThanOrEqual(high);
      expect(w).toBeGreaterThanOrEqual(layout === 'side' ? 460 : 780);
    }
    // On a large screen it grows with it.
    expect(graphicsReference('side', [1280, 720], 600, { width: 2560, height: 1440 })).toEqual([1280, 720]);
  });
});

describe('the graphics menu', () => {
  it('shows the presets with the one in use, and the settings of a group with what each is', () => {
    const p = page({ starts: 'medium' });
    expect(p.menu.open).toBe(false);
    p.show();
    expect([p.menu.open, p.turns()]).toEqual([true, 1]);
    expect(p.presets()).toEqual(['Automatic', ...DEFAULT_QUALITY_LEVELS.map((l) => l.name ?? l.id)]);
    expect(p.tabs()).toEqual(['Display', 'Light and shadows', 'Effects', 'World']);
    expect(p.rows().slice(0, 2)).toEqual(['Brightness 100%', `Resolution scale ${Math.round(Number(p.graphics.value('renderScale')) * 100)}%`]);
    expect(p.text()).toContain('Automatic picks Medium.');
    // The first row has the focus, and says what it does.
    expect(p.focus()).toEqual({ widget: 'row', index: 0 });
    expect(p.text()).toContain(graphicsSetting('brightness').help);
  });

  it('changes the setting in hand to either side, and goes round it with a press', () => {
    const p = page();
    p.show();
    p.press({ down: true });
    p.press({ down: true });
    expect(p.focus()).toEqual({ widget: 'row', index: 2 });
    expect(p.told.choices).toEqual({});
    p.press({ left: true });
    expect(p.told.choices).toEqual({ dynamicResolution: false });
    p.press({ left: true });
    expect(p.told.choices).toEqual({ dynamicResolution: false });
    p.press({ submit: true });
    expect(p.told.choices).toEqual({});
    p.press({ submit: true });
    expect(p.told.choices).toEqual({ dynamicResolution: false });
    expect(p.text()).toContain('Automatic picks Medium with 1 change of yours.');
  });

  it('takes the arrows beside a value, which are off where there is nothing further', () => {
    const p = page();
    p.show();
    const scale = (): unknown => p.graphics.value('renderScale');
    const before = Number(scale());
    p.click('more', 1);
    expect(Number(scale())).toBeGreaterThan(before);
    p.click('less', 1);
    expect(scale()).toBe(before);
    for (let i = 0; i < 8; i += 1) p.click('less', 1);
    expect(scale()).toBe(0.5);
    expect([p.disabled('less')[1], p.disabled('more')[1]]).toEqual([true, false]);
  });

  it('turns the page’s window, where the game can have the whole screen, and keeps no choice of it', () => {
    const window = { can: true, full: false, set: (full: boolean) => void (window.full = full), dispose: () => undefined };
    const p = page({ config: { window } });
    p.show();
    expect(p.rows()[0]).toBe('Full screen Off');
    p.press({ submit: true });
    expect([window.full, p.rows()[0], p.told.choices]).toEqual([true, 'Full screen On', {}]);
    // The player's own key turned it back.
    window.full = false;
    p.frame();
    expect(p.rows()[0]).toBe('Full screen Off');
  });

  it('picks presets, and takes everything back', () => {
    const p = page({ starts: 'medium' });
    p.show();
    expect(p.disabled('reset')).toEqual([true]);
    p.click('preset', 3);
    expect(p.told.quality).toBe('high');
    expect(p.text()).toContain('High. Medium is recommended.');
    p.click('more', 1);
    p.click('preset', 2);
    expect(p.told).toMatchObject({ quality: 'medium', choices: {} });
    expect(p.text()).toContain('Medium, as recommended.');
    p.click('preset', 0);
    expect(p.told.quality).toBeNull();
    p.click('preset', 1);
    p.click('less', 1);
    p.click('reset');
    expect(p.told).toMatchObject({ quality: null, choices: {} });
  });

  it('turns to another group by its tab, and the keys lead back to the tab in view', () => {
    const p = page();
    p.show();
    p.press({ up: true });
    expect(p.focus()).toEqual({ widget: 'tab', index: 0 });
    p.press({ right: true });
    p.press({ right: true });
    expect(p.menu.observe().menu?.page).toBe('effects');
    expect(p.rows()[0]).toContain('Bloom');
    p.press({ down: true });
    p.press({ up: true });
    // Straight up from a row lies another tab: the way goes to the page in view all the same.
    expect([p.focus(), p.menu.observe().menu?.page]).toEqual([{ widget: 'tab', index: 2 }, 'effects']);
    p.click('tab', 3);
    expect(p.menu.observe().menu?.page).toBe('world');
  });

  it('leaves out what the game has no use for, and what the project keeps to itself', () => {
    const has = new Set<GraphicsNeed>(['webgpu', 'smooth']);
    const p = page({ config: { needs: () => has, menu: { hidden: ['frameRateCap', 'modelDetail'] } } });
    p.show();
    const seen: string[] = [];
    p.tabs().forEach((_, i) => {
      p.click('tab', i);
      seen.push(...p.rows());
    });
    const expected = GRAPHICS_SETTINGS.filter((s) => s.needs.every((n) => has.has(n)) && s.key !== 'frameRateCap' && s.key !== 'modelDetail').map((s) => s.label);
    expect(seen.map((row) => expected.find((label) => row.startsWith(label)))).toEqual(expected);
    // No effects, and a world without a setting: no page for either.
    expect(p.tabs()).toEqual(['Display', 'Light and shadows']);
  });

  it('keeps the room of the longest group', () => {
    expect(rowsHeight(7)).toBe(7 * 42 - 4);
    expect(rowsHeight(0)).toBe(0);
  });

  it('says what the picture costs once that is known', () => {
    const p = page();
    p.show();
    expect(p.text()).not.toContain('FPS');
    p.cost.now = { fps: 59.6, gpuMs: null };
    p.frame();
    expect(p.text()).toContain('60 FPS');
    p.cost.now = { fps: 59.6, gpuMs: 0 };
    p.frame();
    expect(p.text()).not.toContain('GPU');
    p.cost.now = { fps: 59.6, gpuMs: 7.26 };
    p.frame();
    expect(p.text()).toContain('60 FPS · GPU 7.3 ms');
    // The picture stands still until a change can be drawn: how many frames that makes says nothing.
    p.cost.now = { fps: 2, gpuMs: 7.26, preparing: true };
    p.frame();
    expect(p.text()).toContain('Preparing…');
    expect(p.text()).not.toContain('FPS');
  });

  it('offers no preset where the page’s address names one', () => {
    const p = page({ config: { pinned: true } });
    p.show();
    expect(p.disabled('preset')).toEqual([true, true, true, true]);
    expect(p.text()).toContain('Medium, set by the address of this page.');
  });

  it('closes on Back, on cancel and on the pause button, and only what lies in it takes a click', () => {
    const p = page();
    for (const close of [() => p.click('back'), () => p.press({ cancel: true }), () => p.press({ pause: true }), () => p.press({ pause: true, cancel: true })]) {
      p.show();
      close();
      expect(p.menu.open).toBe(false);
    }
    expect(p.menu.hitTargets()).toEqual([]);
    expect(p.menu.click('pause:resume')).toBeNull();
    expect(p.menu.observe()).toEqual({});
  });

  it('takes the other layout with the view, and stays open', () => {
    const p = page();
    p.show();
    p.view.width = 900;
    p.view.height = 480;
    p.frame();
    p.frame();
    expect([p.menu.open, p.rows().length > 0, p.focus()?.widget]).toEqual([true, true, 'row']);
  });
});
