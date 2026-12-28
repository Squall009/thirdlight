/** The engine's own menus over small stand-ins for a game: how it is paused, where its players find the graphics settings, and who a press is for. */
import { describe, expect, it } from 'vitest';

import type { GraphicsMenuConfig } from '@thirdlight/project-model';
import type { ModeView } from '@thirdlight/runtime';

import type { InputActionLike } from './bindings';
import type { UiEdges } from './dom';
import { graphicsFixture } from './graphics-fixture';
import { HostMenus, pauseIsTaken } from './host-menus';
import { El, elementsOf, fakeDom, lieAt } from './test-dom';

const NONE: UiEdges = { up: false, down: false, left: false, right: false, submit: false, cancel: false, pause: false };
/** What Escape is to the engine's menus: both. */
const ESC: Partial<UiEdges> = { pause: true, cancel: true };

const action = (map: string, name: string, ...bindings: object[]): InputActionLike => ({ map, name, type: 'button', bindings }) as never;
const key = (code: string): object => ({ kind: 'key', code });
const pad = (button: number): object => ({ kind: 'gamepadButton', button });

interface Of {
  readonly menu?: GraphicsMenuConfig;
  readonly actions?: readonly InputActionLike[];
  /** The mode a game with modes is in. */
  readonly mode?: ModeView;
  readonly shell?: boolean;
  /** A document of the project's has the focus. */
  readonly document?: boolean;
  readonly bare?: boolean;
}

function game(o: Of = {}) {
  const container = new El('div');
  const { graphics } = graphicsFixture();
  const did: string[] = [];
  const now = { stopped: false, covered: false, screen: null as string | null, maps: 0 };
  const runtime = { setPaused: (on: boolean) => void (now.stopped = on), ...(o.mode !== undefined ? { modeView: () => o.mode } : {}) };
  const layer = {
    cover: (on: boolean) => void (now.covered = on),
    showScreen: (id: string | null) => void (now.screen = id),
    hasFocus: () => o.document === true,
    handleEdges: (e: UiEdges) => (did.push('document'), { ...e, submit: false }),
  };
  const shell = { screen: 'none', handleEdges: (e: UiEdges) => void (Object.values(e).includes(true) && did.push('shell')), engine: () => undefined, start: () => undefined };
  const config = { levels: graphics.levels, base: {} as never, ...(o.menu !== undefined ? { menu: o.menu } : {}) };
  const menus = new HostMenus({
    config: { container: container as never, ...(o.bare === true ? {} : { graphics: config }), inputConfig: { actions: o.actions ?? [] } as never },
    runtime: () => runtime as never,
    graphics,
    layer: () => layer as never,
    shell: () => (o.shell === true ? (shell as never) : null),
    maps: () => ({ apply: () => void (now.maps += 1) }) as never,
    cost: () => null,
  });
  menus.mount(fakeDom as never, { readArtifact: async () => new ArrayBuffer(0), viewport: () => ({ width: 1280, height: 720 }) } as never);
  let dropped = false;
  const press = (edges: Partial<UiEdges> = {}): void =>
    menus.frame((drop) => {
      dropped = drop;
      return drop ? NONE : { ...NONE, ...edges };
    }, o.mode ?? null);
  const shown = (e: El): boolean => e.style['display'] !== 'none' && !(e.style['cssText'] ?? '').includes('display:none') && (e.parent === null || shown(e.parent));
  const buttons = (): El[] => elementsOf(container, (e) => e.attrs['data-tl-pause-item'] !== undefined && shown(e));
  return {
    menus,
    graphics,
    now,
    did: () => did.splice(0),
    press,
    dropped: () => (press(), dropped),
    seen: () => menus.observe(runtime as never),
    /** The engine's pause panel as it is drawn (null: it is not). */
    panel: () => elementsOf(container, (e) => e.attrs['data-tl-pause-panel'] !== undefined && shown(e))[0] ?? null,
    buttons: () => buttons().map((e) => e.textContent),
    /** Put the panel's buttons where a page has them. */
    lay: () => buttons().forEach((e, i) => lieAt(e, 500, 300 + i * 50, 280, 42)),
    container,
  };
}

describe('the engine’s menus: the pause of a game without one of its own', () => {
  it('leads to the graphics settings, and stands still for them', () => {
    const g = game();
    expect(g.seen()).toMatchObject({ paused: false, graphics: { preset: 'medium', automatic: true } });
    g.press(ESC);
    expect([g.now.stopped, g.buttons()]).toEqual([true, ['Resume', 'Graphics']]);
    expect(g.seen()).toMatchObject({ paused: true, pausePanel: { focus: 'resume' } });
    g.press({ down: true });
    g.press({ submit: true });
    // The settings lie over the picture alone, with the first of them in hand.
    expect([g.menus.held, g.now.stopped, g.now.covered, g.panel()]).toEqual([true, true, true, null]);
    expect(g.seen().graphics.menu).toEqual({ page: 'display', focus: { widget: 'row', index: 0 } });
    g.press({ left: true });
    expect(g.seen().graphics).toMatchObject({ chosen: { renderScale: expect.any(Number) } });
    g.press(ESC);
    expect([g.menus.held, g.now.stopped, g.now.covered, g.buttons()]).toEqual([false, true, false, ['Resume', 'Graphics']]);
    expect(g.seen().graphics.menu).toBeUndefined();
    g.press(ESC);
    expect([g.now.stopped, g.panel()]).toEqual([false, null]);
  });

  it('is not there where the project says so, or has the button for something of its own', () => {
    for (const o of [{ menu: { inPauseMenu: false } }, { actions: [action('player', 'inventory', key('Escape')), action('ui', 'pause', key('Escape'))] }, { bare: true }] satisfies Of[]) {
      const g = game(o);
      expect(g.dropped()).toBe(true);
      g.press(ESC);
      expect([g.now.stopped, g.panel(), g.seen().paused]).toEqual([false, null, undefined]);
    }
  });

  it('knows an action of the game’s on its keys, and on the pad’s Start', () => {
    const pause = action('ui', 'pause', key('Escape'), pad(9));
    expect(pauseIsTaken(undefined)).toBe(false);
    expect(pauseIsTaken({ actions: [pause, action('player', 'jump', key('Space'), pad(0))] } as never)).toBe(false);
    expect(pauseIsTaken({ actions: [pause, action('player', 'leave', key('Escape'))] } as never)).toBe(true);
    expect(pauseIsTaken({ actions: [action('player', 'map', pad(9))] } as never)).toBe(true);
    expect(pauseIsTaken({ actions: [action('ui', 'pause', key('KeyP')), action('player', 'leave', key('Escape'))] } as never)).toBe(false);
  });
});

describe('the engine’s menus: a game with a pause of its own', () => {
  it('pauses where its mode allows it, and shows what the mode names', () => {
    const cut = game({ mode: { current: 'cutscene', pause: false } as never });
    cut.press(ESC);
    expect(cut.now.stopped).toBe(false);
    const own = game({ mode: { current: 'play', pause: true, pauseScreen: 'my-pause' } as never });
    own.press(ESC);
    expect([own.now.stopped, own.now.screen, own.panel()]).toEqual([true, 'my-pause', null]);
    own.press(ESC);
    expect([own.now.stopped, own.now.screen]).toEqual([false, null]);
    const plain = game({ mode: { current: 'play', pause: true } as never, menu: { inPauseMenu: false } });
    plain.press(ESC);
    // The engine's panel, without the settings the project keeps out of it.
    expect(plain.buttons()).toEqual(['Resume']);
  });

  it('opens the settings from a button of the project’s, and gives a press to nobody else meanwhile', () => {
    const g = game({ shell: true, document: true, menu: { inPauseMenu: false } });
    g.press({ down: true });
    expect(g.did()).toEqual(['document', 'shell']);
    g.menus.open('graphics');
    expect([g.now.stopped, g.now.covered, g.menus.held]).toEqual([true, true, true]);
    g.press({ down: true });
    g.press({ submit: true });
    expect(g.did()).toEqual([]);
    expect(g.seen().graphics.menu?.focus).toMatchObject({ widget: 'row' });
    g.press(ESC);
    // The press that closed it is not the shell's too.
    expect([g.did(), g.now.stopped, g.now.covered]).toEqual([[], false, false]);
  });

  it('stays paused by its shell when the settings close', () => {
    const g = game({ shell: true });
    g.menus.setPaused(true);
    g.menus.open('graphics');
    g.press(ESC);
    expect([g.now.stopped, g.seen().paused]).toEqual([true, true]);
  });
});

describe('the engine’s menus: a pointer that comes through the host', () => {
  it('finds what is on top, and presses it', () => {
    const g = game();
    const view = { width: 1280, height: 720 };
    expect(g.menus.hitTargets(view)).toEqual([]);
    g.press(ESC);
    g.lay();
    expect(g.menus.hitTargets(view).map((t) => t.key)).toEqual(['pause:resume', 'pause:graphics', 'pause:backdrop']);
    expect(g.menus.click('pause:graphics')).toBe(true);
    expect(g.menus.held).toBe(true);
    expect(g.menus.click('elsewhere')).toBeNull();
  });

  it('takes its things off the page with it', () => {
    const g = game();
    g.press(ESC);
    g.menus.dispose();
    expect(g.container.children).toEqual([]);
  });
});
