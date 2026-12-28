/**
 * What the host draws over the game's picture and under its UI: the letterbox bars and the full-screen fade.
 *
 * The bars are two black ones over the top and bottom of a view, each the live camera's share of the view's height
 * (interpolated like the camera; blended between cameras). In a split screen each picture has those of its own camera.
 * A timeline's letterbox track is everybody's: over one picture the larger bars win, over several they lie over the
 * whole page.
 *
 * The fade is one element over the pictures and their bars (a title can show over black): a timeline's, or a scene
 * transition's (out while it waits, in again once its swap is on screen).
 *
 * Each is made the first time it is asked for; a game without virtual cameras or timelines never has them.
 */
import type { Runtime, SceneLoadingView } from '@thirdlight/runtime';

import { styleNode, type HostDom, type HostDomNode } from './dom';
import type { HostRenderAdapter, PicturePart } from './host-types';
import type { PagePart, PictureCut } from './picture-stage';

/** The two bars of one picture, or of the whole page. */
interface Bars {
  readonly top: HostDomNode;
  readonly bottom: HostDomNode;
  shown: string;
}

/** A bar's height as a share of its view's (at most half: two of them cover it). */
const share = (v: number | undefined): number => (v === undefined || !Number.isFinite(v) ? 0 : Math.max(0, Math.min(0.5, v)));
const hundredths = (v: number): number => Math.round(v * 100) / 100;

/** A bar at an edge of a part of the page (null: of all of it); `cut`: the outline of what is seen there. */
function barCss(edge: 'top' | 'bottom', part: PagePart | null, amount: number, cut?: PictureCut): string {
  let place = `left:0;right:0;${edge}:0;height:${hundredths(amount * 100)}%`;
  if (part !== null) {
    const height = hundredths(part.height * amount);
    const top = edge === 'top' ? part.top : hundredths(part.top + part.height - height);
    place = `left:${part.left}px;width:${part.width}px;top:${top}px;height:${height}px`;
    if (cut !== undefined && amount > 0) place += `;clip-path:polygon(${cut.outline.map(([x, y]) => `${hundredths(x - part.left)}px ${hundredths(y - top)}px`).join(',')})`;
  }
  return `position:fixed;${place};background:#000;pointer-events:none;z-index:4;${amount > 0 ? '' : 'display:none;'}`;
}

/**
 * The scene loading view, the adapter told whether the scenes are ready from it (no transition waiting, none
 * loading): it counts the programs frames build from then on (`programsAfterReady`).
 */
function toldLoadingView(rt: Runtime, adapter: HostRenderAdapter | null): SceneLoadingView | undefined {
  const view = rt.sceneLoadingView?.();
  adapter?.scenesReady?.(view === undefined || (view.transition === null && view.loading.length === 0));
  return view;
}

const nowMs = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class HostOverlays {
  private readonly bars: Bars[] = [];
  /** The pictures as last asked, and those of them that are seen. */
  private parts: readonly PicturePart[] | null = null;
  private seen: readonly { readonly view: string; readonly shown: PagePart; readonly cut?: PictureCut }[] = [];
  private readonly position: number[] = [0, 0, 0];
  private readonly rotation: number[] = [0, 0, 0, 1];
  /** The fade's element (`data-tl-fade` carries the opacity). */
  private fade: { readonly node: HostDomNode; shown: string } | null = null;
  /** A transition's fade back in — from the first presented frame that drew its swap (wall clock). */
  private fadeIn: { revision: number; seconds: number; color: string; from: number | null } | null = null;
  private lastFadedRevision = -1;

  constructor(
    private readonly o: {
      /** The document they are made in (null: a headless page). */
      readonly dom: () => HostDom | null;
      readonly container: HostDomNode;
      readonly adapter: () => HostRenderAdapter | null;
      /** Whether a screen of the project's lets nothing of the picture be seen (absent: it has none). */
      readonly screenHides?: () => boolean;
    },
  ) {}

  /** Once per host frame, before the pictures are drawn. */
  frame(rt: Runtime): void {
    this.letterbox(rt);
    const faded = this.fadeOver(rt) >= 1;
    this.o.adapter()?.pictureCovered?.(faded || this.o.screenHides?.() === true);
  }

  dispose(): void {
    for (const b of this.bars.splice(0)) {
      b.top.remove();
      b.bottom.remove();
    }
    this.fade?.node.remove();
    this.fade = null;
  }

  // ---- the bars ----------------------------------------------------------------------------

  private letterbox(rt: Runtime): void {
    const parts = this.o.adapter()?.pictureParts?.() ?? null;
    if (parts !== this.parts) {
      this.parts = parts;
      this.seen = (parts ?? []).flatMap(({ view, shown, cut }) => (shown === null ? [] : [{ view, shown, ...(cut !== undefined ? { cut } : {}) }]));
    }
    const everybodys = share(rt.timelineView?.()?.screen.letterbox);
    const { length } = this.seen;
    if (length < 2) this.lay(0, null, Math.max(this.cameras(rt), everybodys));
    else {
      for (let i = 0; i < length; i += 1) this.lay(i, this.seen[i]!.shown, this.cameras(rt, this.seen[i]!.view), this.seen[i]!.cut);
      this.lay(length, null, everybodys);
    }
    for (let i = length < 2 ? 1 : length + 1; i < this.bars.length; i += 1) this.lay(i, null, 0);
  }

  private cameras(rt: Runtime, view?: string): number {
    return share(rt.readCameraView?.(this.position, this.rotation, view)?.letterbox);
  }

  private lay(index: number, part: PagePart | null, amount: number, cut?: PictureCut): void {
    if (this.bars[index] === undefined) {
      const dom = this.o.dom();
      if (amount <= 0 || dom === null) return;
      while (this.bars.length <= index) this.bars.push(this.make(dom));
    }
    const bars = this.bars[index]!;
    const top = barCss('top', part, amount, cut);
    if (bars.shown === top) return;
    bars.shown = top;
    styleNode(bars.top, top);
    styleNode(bars.bottom, barCss('bottom', part, amount, cut));
  }

  private make(dom: HostDom): Bars {
    const [top, bottom] = (['top', 'bottom'] as const).map((edge) => {
      const node = dom.createElement('div');
      node.setAttribute?.('data-tl-letterbox', edge);
      styleNode(node, barCss(edge, null, 0));
      this.o.container.appendChild(node);
      return node;
    });
    return { top: top!, bottom: bottom!, shown: '' };
  }

  // ---- the fade ----------------------------------------------------------------------------

  /** A scene transition's fade (out while it waits; in once the swap is on screen): opacity and colour. */
  private transitionFade(rt: Runtime): { opacity: number; color: string } | null {
    const adapter = this.o.adapter();
    const view = toldLoadingView(rt, adapter);
    if (view === undefined) return null;
    const t = view.transition;
    if (t !== null && t.seconds > 0) {
      this.fadeIn = null;
      return { opacity: t.fade, color: t.color };
    }
    const swap = view.swap;
    if (swap !== null && swap.seconds > 0 && (this.fadeIn === null || this.fadeIn.revision !== swap.revision)) {
      // A swap already faded in (a new run keeps no swap) is not faded again.
      if (this.fadeIn === null && swap.revision <= this.lastFadedRevision) return null;
      this.fadeIn = { revision: swap.revision, seconds: swap.seconds, color: swap.color, from: null };
    }
    const { fadeIn } = this;
    if (fadeIn === null) return null;
    // Opaque until a presented frame drew the swap (the adapter may hold presents while it builds programs).
    const presented = adapter?.presentedSceneRevision?.() ?? fadeIn.revision;
    if (fadeIn.from === null) {
      if (presented < fadeIn.revision) return { opacity: 1, color: fadeIn.color };
      fadeIn.from = nowMs();
    }
    const k = (nowMs() - fadeIn.from) / (fadeIn.seconds * 1000);
    if (k >= 1) {
      this.lastFadedRevision = fadeIn.revision;
      this.fadeIn = null;
      return null;
    }
    return { opacity: 1 - k, color: fadeIn.color };
  }

  /** The fade over the pictures, and how opaque it is. */
  private fadeOver(rt: Runtime): number {
    const screen = rt.timelineView?.()?.screen;
    const timelines = screen === undefined || !Number.isFinite(screen.opacity) ? 0 : Math.max(0, Math.min(1, screen.opacity));
    const transition = this.transitionFade(rt);
    const opacity = Math.max(timelines, transition?.opacity ?? 0);
    if (this.fade === null) {
      const dom = this.o.dom();
      if (opacity <= 0 || dom === null) return 0;
      const node = dom.createElement('div');
      node.setAttribute?.('data-tl-fade', '0');
      this.o.container.appendChild(node);
      this.fade = { node, shown: '' };
    }
    const color = transition !== null && transition.opacity >= timelines ? transition.color : screen !== undefined && /^#[0-9a-f]{6}$/.test(screen.fade) ? screen.fade : '#000000';
    const shown = Math.round(opacity * 1000) / 1000;
    const key = `${color}|${shown}`;
    if (this.fade.shown === key) return shown;
    this.fade.shown = key;
    styleNode(this.fade.node, `position:fixed;inset:0;background:${color};opacity:${shown};pointer-events:none;z-index:5;${opacity > 0 ? '' : 'display:none;'}`);
    this.fade.node.setAttribute?.('data-tl-fade', String(shown));
    return shown;
  }
}
