/**
 * The engine's own menus over a running game and the pause that goes with them: the pause panel of a game without a
 * pause screen of its own, the screens for playing online and the graphics menu. And, a frame at a time, who a press
 * of a menu button is for: one of these, a document of the project's, the game shell, or the pause.
 *
 * A game with a shell pauses by its rules, one with game modes where the mode allows it. A game with neither has the
 * engine's pause panel all the same, so that its players find the graphics settings, unless its project says no or
 * has an action of its own on the same button.
 */
import type { ModeView, Runtime } from '@thirdlight/runtime';

import type { InputActionLike, InputConfigLike } from './bindings';
import type { HostDom, UiEdges } from './dom';
import type { EngineLayerParts } from './engine-layer';
import type { Graphics, GraphicsObservation } from './graphics';
import type { GraphicsMenu, GraphicsMenuDeps } from './graphics-menu';
import { createHostGraphics } from './host-graphics';
import type { HostMaps } from './host-maps';
import { createHostOnline, opensOnline } from './host-online';
import type { GameHostConfig } from './host-types';
import type { HostUi } from './host-ui';
import type { OnlineMenu } from './online-menu';
import { createPausePanel, type PausePanel, type PauseScreenButton } from './pause-panel';
import type { ShellController } from './shell';
import type { UiHitTarget } from './ui-hit';

/** What the pause panel's targets' keys begin with. */
const PANEL = 'pause:';

/** The keys and pad buttons an action is on. */
const controlsOf = (action: InputActionLike): string[] =>
  (action.bindings as readonly { readonly kind: string; readonly code?: string; readonly button?: number }[]).flatMap((b) => (b.kind === 'key' ? [`key ${b.code}`] : b.kind === 'gamepadButton' ? [`pad ${b.button}`] : []));

/** Whether an action of the game's own is on a key or button that opens the pause (the pad's Start does whatever is bound to it). */
export function pauseIsTaken(input: InputConfigLike | undefined): boolean {
  const actions = input?.actions ?? [];
  const pause = new Set(['pad 9', ...actions.filter((a) => a.map === 'ui' && a.name === 'pause').flatMap(controlsOf)]);
  return actions.some((a) => a.map !== 'ui' && controlsOf(a).some((c) => pause.has(c)));
}

export interface HostMenusDeps {
  readonly config: Pick<GameHostConfig, 'container' | 'graphics' | 'inputConfig' | 'online' | 'ui'>;
  readonly runtime: () => Runtime | null;
  readonly graphics: Graphics;
  /** The project's UI (null: none). */
  readonly layer: () => HostUi['layer'];
  readonly shell: () => ShellController | null;
  readonly maps: () => HostMaps;
  readonly cost: GraphicsMenuDeps['cost'];
}

export class HostMenus {
  private paused = false;
  /** The game has neither a shell nor modes, and the engine's pause panel. */
  private plain = false;
  /** A button of the project's opens the online screens: the engine adds none. */
  private onlineButton = false;
  private dom: HostDom | null = null;
  private panel: PausePanel | null = null;
  private online: OnlineMenu | null = null;
  private settings: GraphicsMenu | null = null;

  constructor(private readonly o: HostMenusDeps) {}

  /** The game is there: what of the menus it has. */
  mount(dom: HostDom, drawn: EngineLayerParts['drawn']): void {
    const { config, runtime, graphics, shell, cost } = this.o;
    const { container } = config;
    this.dom = dom;
    this.onlineButton = opensOnline(config.ui?.documents ?? []);
    const turned = (): void => this.apply();
    if (config.graphics !== undefined) {
      this.settings = createHostGraphics({ dom, container, drawn, config: config.graphics, graphics, cost, turned });
      this.plain = shell() === null && runtime()?.modeView?.() == null && this.offered && !pauseIsTaken(config.inputConfig);
    }
    this.online = createHostOnline(config.online, {
      dom,
      container,
      drawn,
      runtime,
      turned,
      // A game that is a server's now has none of its own menus open, and one that is over starts with its own.
      entered: () => {
        const ctl = shell();
        if (ctl !== null) ctl.engine({ do: 'engine', action: 'resume' });
        else this.setScenePause(false);
        this.apply();
      },
      over: () => {
        const ctl = shell();
        if (ctl !== null) ctl.start();
        else this.setScenePause(false);
        this.apply();
      },
    });
    if (this.online !== null) this.apply();
  }

  /** The project leaves the graphics settings in the engine's pause panel. */
  private get offered(): boolean {
    return this.settings !== null && this.o.config.graphics?.menu?.inPauseMenu !== false;
  }

  // ---- The pause -------------------------------------------------------------------------

  /** The game stands still for a menu of its own. */
  get isPaused(): boolean {
    return this.paused;
  }

  /** Others play on, whatever is open here. */
  get goesOn(): boolean {
    return this.online?.playing === true;
  }

  /** What is pressed now is not for the game: one that goes on under a menu would take it. */
  get held(): boolean {
    return this.online?.open === true || this.settings?.open === true || (this.paused && this.goesOn);
  }

  /** The shell's pause. */
  setPaused(on: boolean): void {
    this.paused = on;
    this.apply();
  }

  /** The game stands still while a menu is open: one of its own, or one of these. */
  private apply(): void {
    const { online, settings, panel } = this;
    const over = online?.open === true || settings?.open === true;
    this.o.runtime()?.setPaused?.(this.paused || over);
    this.o.maps().apply();
    panel?.cover(over);
    // What the graphics settings do is seen in the picture: nothing of the project's is before it meanwhile.
    this.o.layer()?.cover(settings?.open === true);
  }

  /** The engine's pause of a game without a shell. */
  setScenePause(on: boolean): void {
    const rt = this.o.runtime();
    if (rt === null || on === this.paused) return;
    const mv = rt.modeView?.() ?? null;
    if (on && !(mv === null ? this.plain : mv.pause)) return;
    this.setPaused(on);
    const layer = this.o.layer();
    if (!on) {
      layer?.showScreen(null);
      this.panel?.hide();
    } else if (mv?.pauseScreen !== undefined && layer !== null) layer.showScreen(mv.pauseScreen);
    else this.pausePanel(() => this.setScenePause(false))?.show();
  }

  /** The engine's pause panel over this game, made when it is first asked for (null: no page to draw it on). */
  pausePanel(resume: () => void): PausePanel | null {
    if (this.dom === null) return null;
    const { online, settings } = this;
    const screens: PauseScreenButton[] = [];
    if (online !== null) screens.push({ id: 'online', label: () => online.label, open: () => online.show() });
    if (settings !== null && this.offered) screens.push({ id: 'graphics', label: () => 'Graphics', open: () => settings.show() });
    return (this.panel ??= createPausePanel(this.dom, this.o.config.container, { resume, screens, goesOn: () => this.goesOn }));
  }

  /** Open one of the engine's screens, from a button of the project's. */
  open(which: 'online' | 'graphics'): void {
    const screen = which === 'online' ? this.online : this.settings;
    if (screen !== null) screen.show();
    else console.warn(which === 'online' ? '[game-host] the online action has nothing to open here: the game is not played online, or not from this page' : '[game-host] the graphics action has nothing to open here: this page has no graphics settings');
  }

  // ---- A frame ---------------------------------------------------------------------------

  /**
   * Hand out the frame's menu presses and draw the menus. `sample` reads them (`drop`: nobody is there to take one, and
   * a press belongs to what had the focus when it went down); `modes`: the game's current mode.
   */
  frame(sample: (drop: boolean) => UiEdges, modes: ModeView | null): void {
    const { online, settings, panel } = this;
    const shell = this.o.shell();
    const layer = this.o.layer();
    const focused = layer !== null && layer.hasFocus();
    const pressed = sample(shell === null && modes === null && !focused && online === null && !this.plain && settings?.open !== true);
    if (settings?.open === true) settings.edges(pressed);
    else {
      // The online screens take them before the project's documents; a direction that led nowhere there leads to their button.
      const edges = online?.first(pressed) ?? pressed;
      const left = focused ? layer.handleEdges(edges) : edges;
      const rest = online?.last(left) ?? left;
      // The shell, or the engine's pause, takes what the document left (pause, cancel, the pause panel's navigation).
      if (shell !== null) shell.handleEdges(rest);
      else if (rest.pause && (modes !== null || this.plain)) this.setScenePause(!this.paused);
      else if (panel?.shown === true) panel.handleEdges(rest);
      // A game with no menu of its own has this one.
      else if (rest.pause) online?.show();
    }
    const own = shell !== null ? shell.screen === 'title' || shell.screen === 'pause' : this.paused;
    online?.frame(own && !this.onlineButton && panel?.shown !== true && settings?.open !== true);
    settings?.frame();
  }

  // ---- What an observer and a relayed pointer see --------------------------------------------

  /** The game modes, the engine's pause and its panel, and the graphics settings. */
  observe(rt: Runtime): { mode?: ModeView; paused?: boolean; pausePanel?: { focus: PausePanel['focus'] }; graphics: GraphicsObservation } {
    const mode = rt.modeView?.() ?? null;
    return {
      ...(mode !== null ? { mode } : {}),
      ...(mode !== null || this.plain || this.o.shell() !== null ? { paused: this.paused } : {}),
      ...(this.panel?.shown === true ? { pausePanel: { focus: this.panel.focus } } : {}),
      graphics: { ...this.o.graphics.observe(), ...this.settings?.observe() },
    };
  }

  /** Where a pointer's press goes to one of the menus, topmost first. */
  hitTargets(view: { readonly width: number; readonly height: number }): readonly UiHitTarget[] {
    const panel = this.panel?.shown === true ? this.panel.hitTargets(view).map((t) => ({ key: `${PANEL}${t.key}`, rect: t.rect })) : [];
    return [...(this.settings?.hitTargets() ?? []), ...(this.online?.hitTargets() ?? []), ...panel];
  }

  /** A click on one of their targets (null: the key is none of theirs). */
  click(key: string): boolean | null {
    if (key.startsWith(PANEL)) return this.panel?.click(key.slice(PANEL.length)) ?? false;
    return this.settings?.click(key) ?? this.online?.click(key) ?? null;
  }

  dispose(): void {
    this.online?.dispose();
    this.settings?.dispose();
    this.panel?.dispose();
    [this.online, this.settings, this.panel, this.dom] = [null, null, null, null];
  }
}
