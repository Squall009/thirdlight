/**
 * What the engine's in-game graphics menu does (`graphics-menu-docs` lays it out): the presets, and every setting of
 * the game over them, a group at a time.
 *
 * It is drawn by a layer of its own over the running picture, so that a player sees at once what a setting does, and
 * changes nothing itself: the page's one record of the player's choices does (`graphics`). What is pressed in it never
 * reaches the simulation, so a recording of the game knows nothing of it.
 *
 * Left and right change the setting in hand; a press goes to its next choice.
 */
import { GRAPHICS_GROUPS, GRAPHICS_SETTINGS, graphicsStep, graphicsText, sameGraphicsValue, type GraphicsGroup, type GraphicsSetting, type GraphicsSettingKey, type GraphicsValue } from '@thirdlight/project-model';
import type { UiEventRecord } from '@thirdlight/runtime';

import type { UiEdges } from './dom';
import type { Graphics, GraphicsConfig, GraphicsObservation } from './graphics';
import { graphicsDocumentId, graphicsLayout, rowsHeight, type GraphicsLayout } from './graphics-menu-docs';
import type { UiHitTarget } from './ui-hit';
import type { UiLayer, UiLayerDeps } from './ui-layer';

export type GraphicsMenuLayer = Pick<UiLayer, 'showScreen' | 'frame' | 'handleEdges' | 'hitTargets' | 'click' | 'observe' | 'applyOutput' | 'dispose'>;
export type GraphicsMenuHooks = Pick<UiLayerDeps, 'queueEvent' | 'flowValues'>;

export interface GraphicsMenuDeps {
  /** Makes what draws the menu; it hears and shows through the hooks. */
  readonly layer: (hooks: GraphicsMenuHooks) => GraphicsMenuLayer;
  readonly graphics: Graphics;
  readonly config: Pick<GraphicsConfig, 'menu' | 'needs' | 'pinned' | 'window'>;
  /**
   * What the picture costs now (null: not measured yet; the graphics card's time only where it can be told), or that it
   * is still the one from before a change that is being made ready.
   */
  readonly cost: () => { readonly fps: number; readonly gpuMs: number | null; readonly preparing?: boolean } | null;
  /** The size of the view it lies over. */
  readonly view: () => { readonly width: number; readonly height: number };
  /** It opened or closed. */
  readonly turned: () => void;
}

/** What its targets' keys begin with, beside those of the project's documents. */
const KEY = 'graphics:';
const ABOUT = 'Changes show in the picture at once and are kept for the next time.';

/** Where a value stands among a setting's choices: 0 the cheapest, 1 the dearest. */
function shareOf(setting: GraphicsSetting, value: GraphicsValue): number {
  const { choices, key } = setting;
  const at = choices.findIndex((c) => sameGraphicsValue(c.value, value));
  if (at >= 0) return at / (choices.length - 1);
  // Between two choices: half way from one to the other.
  const next = choices.findIndex((c) => sameGraphicsValue(c.value, graphicsStep(key, value, 1)));
  return next < 0 ? 1 : Math.max(0, next - 0.5) / (choices.length - 1);
}

export class GraphicsMenu {
  private readonly layer: GraphicsMenuLayer;
  private shown: GraphicsLayout | null = null;
  private page: GraphicsGroup = GRAPHICS_GROUPS[0]!.id;
  /** The settings the game has a use for, as last read, and what they were read of. */
  private read: { readonly of: unknown; readonly settings: readonly GraphicsSetting[] } | null = null;

  constructor(private readonly deps: GraphicsMenuDeps) {
    this.layer = deps.layer({ queueEvent: (e) => this.event(e), flowValues: () => ({ menu: this.values() }) });
  }

  get open(): boolean {
    return this.shown !== null;
  }

  show(): void {
    if (this.open) return;
    if (!this.pages.some((p) => p.id === this.page)) this.page = this.pages[0]?.id ?? this.page;
    this.draw();
    this.deps.turned();
  }

  close(): void {
    if (!this.open) return;
    this.shown = null;
    this.layer.showScreen(null);
    this.deps.turned();
  }

  /** The frame's menu edges while it is open: they are all its own. */
  edges(edges: UiEdges): void {
    const was = this.focus;
    const row = was?.widget === 'row' ? this.rows[was.index ?? -1] : undefined;
    if (row !== undefined && (edges.left || edges.right)) return this.deps.graphics.step(row.key, edges.right ? 1 : -1);
    const rest = this.layer.handleEdges(edges);
    if (rest.pause && !edges.cancel) return this.close();
    const now = this.focus;
    if (now?.widget !== 'tab') return;
    const here = this.pages.findIndex((p) => p.id === this.page);
    if (was?.widget === 'tab') this.turn(now.index);
    // From elsewhere the way leads to the page in view, whichever tab was nearest.
    else if (now.index !== here) this.pick('tab', here);
  }

  /** One frame of the page. */
  frame(): void {
    if (!this.open) return;
    this.draw();
    this.layer.frame();
  }

  /** Where a pointer's press goes to it, topmost first. */
  hitTargets(): readonly UiHitTarget[] {
    return this.open ? this.layer.hitTargets().map((t) => ({ ...t, key: `${KEY}${t.key}` })) : [];
  }

  /** A click on one of its targets (null: the key is none of its). */
  click(key: string): boolean | null {
    return key.startsWith(KEY) ? this.layer.click(key.slice(KEY.length)) : null;
  }

  observe(): Pick<GraphicsObservation, 'menu'> {
    const { focus } = this;
    return this.open ? { menu: { page: this.page, focus: focus === null ? null : { widget: focus.widget, ...(focus.index !== undefined ? { index: focus.index } : {}) } } } : {};
  }

  dispose(): void {
    this.shown = null;
    this.layer.dispose();
  }

  // ---- What it shows ---------------------------------------------------------------

  /** Its screen, in the layout the view has room for. */
  private draw(): void {
    const layout = graphicsLayout(this.deps.view());
    if (layout === this.shown) return;
    this.shown = layout;
    // Its values first: a document with nothing in its lists yet would give the focus to what is below them.
    this.layer.frame();
    this.layer.showScreen(graphicsDocumentId(layout));
  }

  private get focus(): { readonly widget: string; readonly index?: number } | null {
    return this.layer.observe().focus;
  }

  private pick(widget: string, index: number | undefined): void {
    if (this.shown !== null) this.layer.applyOutput({ set: [], commands: [{ op: 'focus', doc: graphicsDocumentId(this.shown), widget, ...(index !== undefined ? { index } : {}) }] });
  }

  /** The settings that change something in this game, the project leaves to its players, by the order of the table. */
  private get settings(): readonly GraphicsSetting[] {
    const { needs, menu, window } = this.deps.config;
    const has = needs?.();
    if (this.read === null || this.read.of !== has) {
      const settings = GRAPHICS_SETTINGS.filter((s) => menu?.hidden?.includes(s.key) !== true && s.needs.every((n) => (n === 'window' && window?.can !== true ? false : has === undefined || has.has(n))));
      this.read = { of: has, settings };
    }
    return this.read.settings;
  }

  private get pages(): readonly { readonly id: GraphicsGroup; readonly label: string }[] {
    return GRAPHICS_GROUPS.filter((g) => this.settings.some((s) => s.group === g.id));
  }

  private get rows(): readonly GraphicsSetting[] {
    return this.settings.filter((s) => s.group === this.page);
  }

  /** `$flow.menu`. */
  private values(): Record<string, unknown> {
    const { graphics, config } = this.deps;
    const { changed, automatic, level, levels } = graphics;
    const presets = [{ id: '', name: 'Automatic', on: automatic }, ...levels.map((l) => ({ id: l.id, name: l.name ?? l.id, on: !automatic && l.id === level.id }))];
    return {
      line: this.costLine(),
      presets: presets.map(({ on, ...p }) => ({ ...p, mark: on ? 1 : 0, free: config.pinned !== true })),
      about: this.about(changed),
      tabs: this.pages.map((p) => ({ id: p.id, name: p.label, mark: p.id === this.page ? 1 : 0 })),
      rows: this.rows.map((s) => this.row(s, changed)),
      rowsHigh: rowsHeight(Math.max(...this.pages.map((p) => this.settings.filter((s) => s.group === p.id).length), 0)),
      help: this.help(),
      touched: graphics.touched,
    };
  }

  private row(s: GraphicsSetting, changed: readonly GraphicsSettingKey[]): Record<string, unknown> {
    const { key, label } = s;
    const value = this.deps.graphics.value(key);
    const steps = (way: 1 | -1): boolean => graphicsStep(key, value, way) !== value;
    return { key, label, text: graphicsText(key, value), changed: changed.includes(key), share: shareOf(s, value), less: steps(-1), more: steps(1) };
  }

  private help(): string {
    const { focus } = this;
    return (focus?.widget === 'row' ? this.rows[focus.index ?? -1]?.help : undefined) ?? ABOUT;
  }

  private costLine(): string {
    const { fps, gpuMs, preparing } = this.deps.cost() ?? { fps: 0, gpuMs: null };
    if (preparing === true) return 'Preparing…';
    if (Math.round(fps) < 1) return '';
    // (A renderer that draws in software times its graphics card at nothing.)
    return `${Math.round(fps)} FPS${gpuMs === null || gpuMs < 0.05 ? '' : ` · GPU ${gpuMs.toFixed(1)} ms`}`;
  }

  /** What the picked preset is, beside the one that is recommended: the project's, or what this machine can draw. */
  private about(changed: readonly GraphicsSettingKey[]): string {
    const { graphics, config } = this.deps;
    const name = graphics.level.name ?? graphics.level.id;
    const advised = graphics.starting.name ?? graphics.starting.id;
    if (config.pinned === true) return `${name}, set by the address of this page.`;
    const mine = changed.length === 0 ? '' : ` with ${changed.length} ${changed.length === 1 ? 'change' : 'changes'} of yours`;
    if (graphics.automatic) return `Automatic picks ${name}${mine}.`;
    return name === advised && mine === '' ? `${name}, as recommended.` : `${name}${mine}. ${advised} is recommended.`;
  }

  // ---- What is pressed in it ---------------------------------------------------------

  private turn(index: number | undefined): void {
    this.page = this.pages[index ?? -1]?.id ?? this.page;
  }

  private event(e: UiEventRecord): void {
    const { graphics } = this.deps;
    const at = e.index;
    const row = this.rows[at ?? -1];
    switch (e.name) {
      case 'preset':
        // The first is no preset of the game's: the machine's.
        graphics.pick(at === undefined || at === 0 ? null : (graphics.levels[at - 1]?.id ?? null));
        return;
      case 'tab':
        return this.turn(at);
      case 'next':
        if (row !== undefined) graphics.step(row.key, 1, true);
        return;
      case 'less':
      case 'more':
        if (row !== undefined) graphics.step(row.key, e.name === 'more' ? 1 : -1);
        return this.pick('row', at);
      case 'reset':
        graphics.reset();
        return;
      case 'back':
        return this.close();
      default:
    }
  }
}
