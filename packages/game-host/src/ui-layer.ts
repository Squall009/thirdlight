/**
 * The project UI layer of the game host — UI documents drawn as
 * DOM/CSS over the game view, in Play and in exported games alike (the
 * runtime never draws; nothing here imports the editor).
 *
 * What it draws: the documents the simulation shows (`ctx.ui.show`, a
 * frame's show/hide entry), bound to the scripts' view model (the runtime's
 * `UiOutput` diffs, applied once per frame), plus the screen document the
 * host shows (a game shell screen, a mode's pause screen). Widgets: panel, stack,
 * grid, text (rich text in project fonts), image (9-slice), bar (linear or
 * radial), button, list (repeated from a bound array) and a text input;
 * styles and themes compile to a constructed stylesheet (the Play page's CSP
 * refuses inline <style>; CSSOM sheets and element styles are allowed).
 *
 * What it sends back: UI events (clicks with an event action, submits, focus
 * changes, show/hide from a button) go to the runtime's queue
 * (`queueUiEvent`) and ride on the next sampled input frame, so a replay
 * sees them exactly; engine actions (resume, quit to title, save, load, a
 * setting) go to the host (its game shell or the engine pause). Keyboard/gamepad focus navigation uses the
 * input owner's ui edges; the pointer uses DOM events; the focused
 * document's action map becomes the input owner's active map. World-anchored
 * widgets follow an entity or a point through the renderer's camera.
 */
import { type DialogueInputRecord, type ResourceManager } from '@thirdlight/runtime';
import { UI_LIMITS, applyUiOutputToModel, readUiPath, uiImageRectProblem, uiPathSegments, uiViewOf, UI_DEFAULT_VIEW, type UiAction, type UiImageRect, type UiDocument, type UiEventRecord, type UiOutput, type UiShownDocument, type UiStyle, type UiTheme, type UiTween, type UiView, type UiWidget } from '@thirdlight/runtime';
import { anchorPlace, roomOfBox, type AnchorRoom } from './anchor-room';
import type { UiEdges } from './dom';
import type { HostDom, HostDomNode } from './dom';
import { STRAIGHT, UI_BASE_CSS, anchorCalc, boundOffsetAxes, boundSizeAxes, childrenFlow, containerProps, placementProps, rotationOrigin, scaleBox, styleHasSlice, styleRules, tweenKeyframes, type Turned } from './ui-css';
import { orderPick, spatialPick, type NavDirection } from './ui-nav';
import { UiReads, type UiReader } from './ui-reads';
import { parseRichText, uiValueText, type RichToken } from './ui-text';
import { hitUiTargets, type UiHitTarget } from './ui-hit';
import { PointerTravel, wireHover } from './ui-hover';
import { UiDrag, type DragGhost, type DragSpot } from './ui-drag';
import { FieldKeyboard, afterInputSubmit, inputSubmitText, refillInput, setInputText, typeIntoInput, wireInputField, type InputFieldState } from './ui-input';
import { drawIcon, drawImageWidget } from './ui-image';
import { turn, turnedIn } from './ui-mirror';
import { classes, setProp, setProps, toggleClass, type UiNode } from './ui-node';
import { FieldFocus } from './ui-field-focus';
import { liesOverAll, solidBackground } from './ui-over-picture';
import { SliceCanvases, SliceDirtyTracker, pageSliceBackend } from './ui-slice-canvas';
import { UiAssetCache, collectStyleImages, type UiAssetFlush } from './ui-assets';
import { applyScroll, boxOf, cutBox, isScroller, nudgeIntoView, pointerRecs, viewRect, walkClipped, type ClipBox, type ScrollState } from './ui-clip';

/** The DOM surface the layer uses (real elements have it; optional members degrade in a headless page). */

/**
 * Project a world target through the rendered camera: out = [x 0–1 from the left, y 0–1 from the top, 1 in front / 0
 * behind (x and y then lie on the side one turns to for seeing it)].
 */
export type UiProjector = (target: { readonly entityId?: string; readonly point?: readonly number[]; readonly offset?: readonly number[] }, out: number[]) => boolean;

/** Where the world-anchored widgets of a layer may be (absent: all over its view). */
export interface AnchorsWithin {
  /** What is seen of the picture they hang in (px of the layer's view). */
  readonly room?: AnchorRoom;
  /** Whether what is marked here (a widget and its target, as a key) is not marked in this picture already. */
  readonly first?: (mark: string) => boolean;
}

/** A part of the page (CSS px), and the size of the whole. */
export interface UiPart {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly page: { readonly width: number; readonly height: number };
}

export interface UiLayerDeps {
  readonly dom: HostDom;
  readonly container: HostDomNode;
  readonly documents: readonly UiDocument[];
  readonly themes?: readonly UiTheme[];
  readonly assetPaths?: Readonly<Record<string, string>>;
  /** The path of an asset `assetPaths` does not name (a build's catalog read as the game needs it). */
  readonly lookupPath?: (assetId: string) => Promise<string | undefined>;
  readonly readArtifact: (path: string) => Promise<ArrayBuffer>;
  /**
   * The page's resource manager: the layer's images and fonts are held
   * there while it exists (absent: a manager of the layer's own).
   */
  readonly resources?: ResourceManager;
  /** A UI event for the simulation (the runtime's `queueUiEvent`; false: refused, e.g. too many waiting). */
  readonly queueEvent: (event: UiEventRecord) => unknown;
  /** A Problems line of the play (never a password's text). */
  readonly problem?: (code: string, message: string) => void;
  /** A dialogue input for the simulation (the runtime's `queueDialogueInput`). */
  readonly dialogueInput?: (input: DialogueInputRecord) => void;
  /** An engine action (the host's shell or engine pause: resume, quit to title, save, load, a setting, mute). */
  readonly engineAction: (action: Extract<UiAction, { do: 'engine' }>) => void;
  /** Play a widget's sound (an audio asset) on the `ui` bus (absent: silent, as in the editor's preview). */
  readonly playSound?: (assetId: string) => void;
  /** The host values `$flow.*` bindings read (null: none). */
  readonly flowValues?: () => Readonly<Record<string, unknown>> | null;
  /** Make only these input action maps active (null: every map). */
  readonly setActiveMaps?: (maps: readonly string[] | null) => void;
  /**
   * An input action's glyph for the device used last (a label
   * and an image URL — the project's texture or the engine's generic SVG);
   * `glyphKey` changes whenever a glyph may have (device, bindings).
   */
  readonly glyph?: (action: string) => { readonly label: string; readonly icon: string; readonly url: string } | null;
  readonly glyphKey?: () => string;
  /** A gamepad is the device used last: a text input used now opens the pad keyboard (absent: never). */
  readonly padInUse?: () => boolean;
  /** The pad keyboard opened (true) or closed (false): the input holds the typing pad out of the game's frames. */
  readonly holdPad?: (on: boolean) => void;
  /** Give the keyboard back to the game surface (a text field let the page's focus go; absent: left where it is). */
  readonly focusGame?: () => void;
  /** A pad button's glyph (standard mapping) for the pad used last: the pad keyboard's hints. */
  readonly padGlyph?: (button: number) => { readonly label: string; readonly url: string } | null;
  /** The view size in CSS px (default: the window's). */
  readonly viewport?: () => { width: number; height: number };
  /**
   * What a scaled document is drawn to fit, where that is more than its own reference size: told that, how high its
   * first widget is (px of the document; 0 before it is laid out) and the view.
   */
  readonly reference?: (own: readonly [number, number], height: number, view: { readonly width: number; readonly height: number }) => readonly [number, number];
  /**
   * The part of the page a layer has that is not over all of it (a player's part of a split screen). Its documents are
   * laid out in the part; its rectangles and its pointer are still told in fractions of the page.
   */
  readonly part?: () => UiPart;
  /** The value at a path of the view model, for a layer that reads one kept elsewhere (`applyOutput` still says what changed). */
  readonly values?: (path: readonly string[]) => unknown;
  /** The object that an id written into a world anchor means here (absent: the one with that id). */
  readonly standsFor?: (entityId: string) => string;
  /**
   * A save slot's picture for an image widget's `saveSlot`: a stamp that
   * changes when the slot is saved again and the picture (a data URL); null
   * while the slot has none (absent: the game has no saves).
   */
  readonly saveThumbnail?: (slot: number) => { readonly stamp: string; picture(): Promise<string | null> } | null;
  /** Changes whenever a slot's picture may have (a save, a delete). */
  readonly saveThumbnailsKey?: () => string;
  /**
   * Mark every widget element with its place in the document's
   * tree (`data-tl-path`: `r` for the root, then child indices, `t` for a
   * list's template: `r.0.2.t`) — the UI document editor's preview selects
   * widgets by it. Off in Play and exports.
   */
  readonly annotate?: boolean;
}

export interface UiLayerObservation {
  /** The documents the simulation shows, bottom first. */
  readonly shown: readonly string[];
  /** The screen document the host shows (null: none). */
  readonly screen: string | null;
  /** The HUD documents the host shows (the game shell's). */
  readonly hud?: readonly string[];
  readonly focus: { readonly doc: string; readonly widget: string; readonly index?: number } | null;
  /** The input action map made active by the focused document (null: every map). */
  readonly actionMap: string | null;
  /** The pad keyboard is open over this input (never its keys or the field's text). */
  readonly keyboard?: { readonly doc: string; readonly widget: string };
  /** What each player at this machine has in their own part of the screen (`player` null: the screen while nobody plays). */
  readonly players?: readonly ({ readonly player: number | null } & Omit<UiLayerObservation, 'screen' | 'players'>)[];
}

/**
 * One element as tl_game_observe lists it — its document and
 * widget, the list item, the rectangle in fractions of the view ([x, y, w, h],
 * 0,0 top left) and whether a pointer press there goes to the UI (`hit`).
 */
export interface UiElementObservation {
  /** Whose part of the screen it is in, where each player has one of the document (absent: it is over the whole screen). */
  readonly player?: number;
  readonly doc: string;
  readonly widget: string;
  readonly type: string;
  readonly index?: number;
  readonly rect: readonly [number, number, number, number];
  readonly hit?: true;
  readonly disabled?: true;
  readonly focused?: true;
}

export { hitUiTargets, type UiHitTarget } from './ui-hit';

export interface UiLayer {
  /** Apply the simulation's UI diff (view model, shown documents, tween/focus commands). */
  applyOutput(out: UiOutput): void;
  /** Draw this document as the host's screen (null: none). */
  showScreen(docId: string | null): void;
  /** The HUD documents the host shows while the game plays (under the simulation's; never focused). */
  setHud(docIds: readonly string[]): void;
  /** Hide everything it draws (true), as it is, until it is shown again: one of the engine's screens has the view alone. */
  cover(on: boolean): void;
  /** Whether a document shown now lets nothing be seen of the picture behind the layer (a loading screen). */
  hidesPicture(): boolean;
  /** Once per frame: $flow values and the view size. */
  frame(): void;
  /** The view the documents are drawn over (`$flow.view`, what the host reports for `ctx.ui.view()`). */
  view(): UiView;
  /** Keyboard/gamepad edges: the focused document takes what it uses; the rest is returned. */
  handleEdges(edges: UiEdges): UiEdges;
  /** A document with the focus is shown (its edges go to the UI). */
  hasFocus(): boolean;
  /** Place the world-anchored widgets (after the frame is rendered). */
  updateAnchors(project: UiProjector, within?: AnchorsWithin): void;
  observe(): UiLayerObservation;
  /** The shown widgets with an id or that take the pointer, with their rectangles (at most `max`, document order, bottom document first). */
  elements(max?: number): UiElementObservation[];
  /** Where a pointer press goes to the UI, topmost first (cached for the frame). */
  hitTargets(): readonly UiHitTarget[];
  /** A click on the target with this key (a button runs its click, an input takes the focus); false when it is gone. */
  click(key: string): boolean;
  /** A relayed pointer's press, move or release that went to the UI (fractions of the view): it drags and drops. */
  pointer(phase: 'down' | 'move' | 'up', x: number, y: number): void;
  /**
   * Type `text` into the focused text input (the pad keyboard's field, else the field holding the page's focus, else
   * the focused document's focused input), as typing writes it; false when no input is focused (nothing typed).
   */
  typeText(text: string): boolean;
  /** `@font-face` rules for the project fonts loaded now, their bytes as data URLs (a screenshot draws the UI outside the page). */
  fontRules(): Promise<string>;
  /** Fetch and decode UI textures ahead of use without triggering style refreshes. */
  preloadImages(assetIds: readonly string[]): void;
  dispose(): void;
}

/** The field the pad keyboard types into, with its record and document. */
interface KeyboardField {
  readonly el: UiNode;
  readonly w: UiWidget;
  readonly v: DocView;
  readonly rec: Rec;
}

/** A list item's value and index (shared by the item's widgets; kept items take new values in place). */
interface Scope {
  item?: unknown;
  index?: number;
}

interface Rec extends UiReader {
  readonly w: UiWidget;
  readonly el: UiNode;
  readonly scope: Scope;
  readonly kids: Rec[];
  /** A list's item roots (kept while their index, or their `itemKey`, stays in the bound array). */
  items?: Rec[];
  itemsHost?: UiNode;
  /** A list item root's key (`itemKey`; `#n` for an item without a usable one). */
  itemKey?: string;
  visible: boolean;
  enabled: boolean;
  textKey?: string;
  tokens?: RichToken[];
  /** The content binding's text the tokens were parsed from. */
  contentText?: string;
  textEl?: UiNode;
  textSpans?: UiNode[];
  barFill?: UiNode;
  barKey?: string;
  /** The size axes bound to the view model ([width, height]) and the last applied values. */
  sizeAxes?: [boolean, boolean];
  sizeKey?: string;
  /** The offset axes bound to the view model ([x, y]) and the last applied offset, opacity and rotation. */
  offsetAxes?: [boolean, boolean];
  offsetKey?: string;
  /** Placed from the other side (`ui-mirror`). */
  turned?: Turned;
  opacityKey?: string;
  rotationKey?: string;
  imageKey?: string;
  /** An image widget's box drawing its texture's region (`rect`). */
  regionEl?: UiNode;
  /** The element may draw a 9-sliced image (its styles or its own `slice`): drawn at device size each frame. */
  sliced?: true;
  /** A text input's bound value it last took and its unsent change. */
  field?: InputFieldState;
  /** The record it is built in (absent: the document's root). */
  parent?: Rec;
  /** A clipped stack or list's scroll. */
  scroller?: ScrollState;
  anchorEntity?: string | null;
  indicator?: Rec;
  anchorState?: string;
  listeners?: { type: string; fn: (e?: unknown) => void }[];
}

const hasOwn = Object.prototype.hasOwnProperty;

function listen(rec: Rec, type: string, fn: (e?: unknown) => void): void {
  (rec.el.addEventListener as ((t: string, h: (e?: unknown) => void) => void) | undefined)?.call(rec.el, type, fn);
  (rec.listeners ??= []).push({ type, fn });
}
function unlistenTree(rec: Rec): void {
  for (const l of rec.listeners ?? []) (rec.el.removeEventListener as ((t: string, h: (e?: unknown) => void) => void) | undefined)?.call(rec.el, l.type, l.fn);
  rec.listeners = [];
  for (const k of rec.kids) unlistenTree(k);
  for (const k of rec.items ?? []) unlistenTree(k);
}
function isBinding(v: unknown): v is { bind: string } {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && typeof (v as { bind?: unknown }).bind === 'string';
}
const actionsOf = (a: UiAction | UiAction[] | undefined): UiAction[] => (a === undefined ? [] : Array.isArray(a) ? a : [a]);
/** A binding's path without its negation. */
const modelPathOf = (raw: string): string => (raw.startsWith('!') ? raw.slice(1) : raw);
const focusableByDefault = (w: UiWidget): boolean => w.type === 'button' || w.type === 'input';

/** One shown document. */
class DocView {
  readonly root: UiNode;
  readonly content: UiNode;
  private readonly backdrop: UiNode | null;
  private sheet: { replaceSync(t: string): void } | null = null;
  private styleEl: UiNode | null = null;
  private readonly classOf = new Map<string, string>();
  private readonly ownCss = new Map<UiWidget, string>();
  /** Each widget's tree path (only with `annotate`). */
  private readonly pathOf = new Map<UiWidget, string>();
  private serial = 0;
  top: Rec | null = null;
  focus: Rec | null = null;
  leaving = false;
  scale = { s: 1, ox: 0, oy: 0, key: '' };
  private turned: Turned = STRAIGHT;
  /** A widget may draw a 9-sliced image (the frame's slice pass walks the document). */
  private hasSlices = false;
  /** A clipped stack or list scrolls (the frame's scroll pass walks the document). */
  private hasScrollers = false;
  /** Texture asset ids referenced by this document's compiled stylesheets. */
  readonly styleImages: ReadonlySet<string>;
  private lastCss = '';
  private readonly sliceTracker = new SliceDirtyTracker<Rec>();

  constructor(
    private readonly layer: LayerImpl,
    readonly doc: UiDocument,
    readonly theme: UiTheme | undefined,
    readonly source: 'sim' | 'screen' | 'hud',
    readonly modal: boolean,
  ) {
    const dom = layer.dom;
    this.root = dom.createElement('div') as UiNode;
    classes(this.root, ['tl-ui', modal ? 'is-modal' : '']);
    this.root.setAttribute?.('data-tl-ui-doc', doc.uiDocumentId);
    this.root.setAttribute?.('data-tl-ui-source', source);
    this.backdrop = modal ? (dom.createElement('div') as UiNode) : null;
    if (this.backdrop !== null) {
      classes(this.backdrop, ['tl-ui__backdrop']);
      this.root.appendChild(this.backdrop);
      // A press on the backdrop keeps the keyboard focus on the game surface (the input
      // owner listens there), as a press on a widget does.
      (this.backdrop.addEventListener as ((t: string, h: (e?: unknown) => void) => void) | undefined)?.call(this.backdrop, 'pointerdown', (e?: unknown) => (e as { preventDefault?: () => void } | undefined)?.preventDefault?.());
    }
    this.content = dom.createElement('div') as UiNode;
    classes(this.content, ['tl-ui__root']);
    this.root.appendChild(this.content);
    this.styleImages = collectStyleImages(doc, theme);
    this.installStyles();
    this.top = this.build(doc.root, this.content, {}, false);
  }

  /** Nothing behind the document is seen. */
  hidesPicture(): boolean {
    const { top } = this;
    return top !== null && !this.leaving && top.visible && solidBackground(top.w, (n) => this.styleNamed(n)) && liesOverAll(this.layer.root, [top.el, this.content, this.root]);
  }

  /** Focus is wanted: a modal, a document that asks for it, a host screen. */
  get wantsFocus(): boolean {
    return this.source === 'screen' || (this.source === 'sim' && (this.doc.focus ?? this.modal));
  }

  // --- styles ---------------------------------------------------------------

  private styleClass(name: string): string {
    let c = this.classOf.get(name);
    if (c === undefined) {
      c = `tl-s-${this.layer.nextId()}`;
      this.classOf.set(name, c);
    }
    return c;
  }

  private styleNamed(name: string): UiStyle | undefined {
    const own = this.doc.styles;
    if (own !== undefined && hasOwn.call(own, name)) return own[name];
    const th = this.theme?.styles;
    return th !== undefined && hasOwn.call(th, name) ? th[name] : undefined;
  }

  cssText(): string {
    const assets = this.layer.assets.cssAssets;
    const rules: string[] = [];
    const names = new Set<string>([...Object.keys(this.theme?.styles ?? {}), ...Object.keys(this.doc.styles ?? {})]);
    for (const n of names) {
      const s = this.styleNamed(n);
      if (s !== undefined) rules.push(styleRules(this.styleClass(n), s, assets));
    }
    for (const [w, cls] of this.ownCss) if (w.css !== undefined) rules.push(styleRules(cls, w.css, assets));
    return rules.filter((r) => r !== '').join('\n');
  }

  private installStyles(): void {
    // Assign classes for the styles and widgets' own css first (build reads them).
    for (const n of [...Object.keys(this.theme?.styles ?? {}), ...Object.keys(this.doc.styles ?? {})]) this.styleClass(n);
    const visit = (w: UiWidget): void => {
      if (w.css !== undefined) this.ownCss.set(w, `tl-c-${this.layer.nextId()}`);
      for (const c of w.children ?? []) visit(c);
      if (w.template !== undefined) visit(w.template);
    };
    visit(this.doc.root);
    if (this.layer.annotate) {
      const mark = (w: UiWidget, p: string): void => {
        this.pathOf.set(w, p);
        (w.children ?? []).forEach((c, i) => mark(c, `${p}.${i}`));
        if (w.template !== undefined) mark(w.template, `${p}.t`);
      };
      mark(this.doc.root, 'r');
    }
    const css = this.cssText();
    this.lastCss = css;
    const Sheet = (globalThis as { CSSStyleSheet?: new () => { replaceSync(t: string): void } }).CSSStyleSheet;
    const docLike = this.layer.dom as unknown as { adoptedStyleSheets?: unknown[] };
    if (Array.isArray(docLike.adoptedStyleSheets) && Sheet !== undefined) {
      try {
        const sheet = new Sheet();
        sheet.replaceSync(css);
        docLike.adoptedStyleSheets = [...docLike.adoptedStyleSheets, sheet];
        this.sheet = sheet;
        return;
      } catch {
        this.sheet = null;
      }
    }
    this.styleEl = this.layer.dom.createElement('style') as UiNode;
    this.styleEl.textContent = css;
    this.root.appendChild(this.styleEl);
  }

  /** Recompile the stylesheet (an image's bytes arrived). */
  refreshStyles(): void {
    const css = this.cssText();
    if (css === this.lastCss) return;
    this.lastCss = css;
    if (this.sheet !== null) this.sheet.replaceSync(css);
    else if (this.styleEl !== null) this.styleEl.textContent = css;
    this.sliceTracker.markAll();
  }

  /** A widget's sound for `kind`: its own (or its own style's), its named styles' (the last first), the document's. */
  soundOf(rec: Rec, kind: 'click' | 'hover' | 'focus'): string | undefined {
    const w = rec.w;
    const own = w.sounds?.[kind] ?? w.css?.sounds?.[kind];
    if (own !== undefined) return own;
    const names = w.style === undefined ? [] : Array.isArray(w.style) ? w.style : [w.style];
    for (let i = names.length - 1; i >= 0; i -= 1) {
      const s = this.styleNamed(names[i]!)?.sounds?.[kind];
      if (s !== undefined) return s;
    }
    return this.doc.sounds?.[kind];
  }

  // --- building -------------------------------------------------------------

  private build(w: UiWidget, parent: UiNode, scope: Scope, parentFlows: boolean, up?: Rec): Rec {
    const dom = this.layer.dom;
    const tag = w.type === 'button' ? 'button' : w.type === 'input' ? 'input' : 'div';
    const el = dom.createElement(tag) as UiNode;
    const rec: Rec = { w, el, scope, kids: [], visible: true, enabled: true, ...(up !== undefined ? { parent: up } : {}) };
    const styleNames = w.style === undefined ? [] : Array.isArray(w.style) ? w.style : [w.style];
    const anchored = w.worldAnchor !== undefined;
    classes(el, ['tl-ui-w', `tl-ui-${w.type}`, anchored ? 'tl-ui-anchored' : '', ...styleNames.map((n) => this.styleClass(n)), this.ownCss.get(w) ?? '', w.type === 'text' && w.wrap === false ? 'is-nowrap' : '', w.clip === true ? 'tl-ui-clip' : '', w.draggable === true || w.dropTarget === true ? 'tl-ui-drag' : '']);
    if (isScroller(w)) this.hasScrollers = true;
    if ((w.type === 'image' && w.slice !== undefined) || styleHasSlice(w.css) || styleNames.some((n) => styleHasSlice(this.styleNamed(n)))) {
      rec.sliced = true;
      this.hasSlices = true;
      this.sliceTracker.add(rec);
    }
    if (w.id !== undefined) el.setAttribute?.('data-widget', w.id);
    const treePath = this.pathOf.get(w);
    if (treePath !== undefined) el.setAttribute?.('data-tl-path', treePath);
    if (scope.index !== undefined) el.setAttribute?.('data-index', String(scope.index));
    if (tag === 'button') el.setAttribute?.('type', 'button');
    if (anchored) {
      setProps(el, [['position', 'absolute'], ['left', '0px'], ['top', '0px'], ...(typeof w.size?.[0] === 'number' ? [['width', `${w.size[0]}px`] as const] : []), ...(typeof w.size?.[1] === 'number' ? [['height', `${w.size[1]}px`] as const] : [])]);
      const pivot = w.pivot ?? [0.5, 0.5];
      setProp(el, 'transform', `translate(${-pivot[0] * 100}%, ${-pivot[1] * 100}%)`);
      rec.anchorEntity = null;
    } else setProps(el, placementProps(w, parentFlows));
    const sizeAxes = boundSizeAxes(w, parentFlows);
    if (sizeAxes[0] || sizeAxes[1]) rec.sizeAxes = sizeAxes;
    const offsetAxes = boundOffsetAxes(w, parentFlows);
    if (offsetAxes[0] || offsetAxes[1]) rec.offsetAxes = offsetAxes;
    if (w.rotation !== undefined) setProp(el, 'transform-origin', rotationOrigin(w, parentFlows));
    setProps(el, containerProps(w));
    // A world-anchored widget is placed in the document's own box (not its parent's), whatever its parent lays out.
    (anchored ? this.content : parent).appendChild(el);
    if (w.type === 'text' || (w.type === 'button' && w.text !== undefined)) {
      rec.tokens = w.type === 'text' && w.content !== undefined ? [] : parseRichText(w.text ?? '');
      rec.textEl = w.type === 'text' ? el : (dom.createElement('span') as UiNode);
      if (rec.textEl !== el) {
        classes(rec.textEl, ['tl-ui-text']);
        el.appendChild(rec.textEl);
      }
    }
    if (w.type === 'bar') {
      const fill = dom.createElement('div') as UiNode;
      const fillStyles = w.fillStyle !== undefined ? [this.styleClass(w.fillStyle)] : [];
      classes(fill, ['tl-ui-bar__fill', ...fillStyles]);
      if (w.fillColor !== undefined && w.shape !== 'radial') setProp(fill, 'background-color', w.fillColor);
      el.appendChild(fill);
      rec.barFill = fill;
    }
    if (w.type === 'input') {
      rec.field = { dirty: false };
      wireInputField(el, w, (type, fn) => listen(rec, type, fn), {
        submit: () => this.submitInput(rec),
        cancel: () => this.cancelInput(rec),
        key: (code) => this.fieldKey(rec, code),
        changed: () => this.fieldChanged(rec),
        focused: () => this.layer.fields.focused(el, () => !this.leaving && rec.visible && this.alive(rec)),
        blurred: (to) => {
          // The change goes out before the blur; a bound value that moved while it was typed in fills it now.
          this.flushChange(rec);
          this.layer.fields.blurred(el, to);
          this.layer.refillSoon();
        },
      });
    }
    if (w.type === 'button' || w.type === 'input' || w.focusable === true) this.wirePointer(rec);
    if (w.draggable === true) listen(rec, 'pointerdown', (e) => this.layer.drag.pressPage(e));
    for (const c of w.children ?? []) rec.kids.push(this.build(c, el, scope, childrenFlow(w), rec));
    if (w.type === 'list') {
      rec.items = [];
      rec.itemsHost = el;
    }
    if (w.worldAnchor?.indicator !== undefined) {
      const find = (r: Rec): Rec | undefined => (r.w.id === w.worldAnchor!.indicator ? r : r.kids.map(find).find((x) => x !== undefined));
      const ind = rec.kids.map(find).find((x) => x !== undefined);
      if (ind !== undefined) {
        rec.indicator = ind;
        toggleClass(ind.el, 'tl-ui-indicator', true);
      }
    }
    return rec;
  }

  /** The inputs submitting now (a submit action naming its own input does nothing more). */
  private readonly submitting = new Set<Rec>();

  /** An input's submit (Enter, the pad keyboard's done, a submit action): its onSubmit with the field's text. */
  submitInput(rec: Rec): void {
    if (this.submitting.has(rec)) return;
    this.submitting.add(rec);
    try {
      const w = rec.w;
      this.flushChange(rec);
      this.layer.sound(this, rec, 'click');
      this.layer.runActions(this, rec, actionsOf(w.onSubmit), 'submit', inputSubmitText(rec.el, w), w.password === true);
      afterInputSubmit(rec.el, w);
    } finally {
      this.submitting.delete(rec);
    }
  }

  /** An input's cancel (Escape, the pad keyboard closed without done): its onCancel with the field's text. */
  cancelInput(rec: Rec): void {
    const w = rec.w;
    this.flushChange(rec);
    this.layer.runActions(this, rec, actionsOf(w.onCancel), 'cancel', inputSubmitText(rec.el, w), w.password === true);
  }

  /** A script's text for an input (`ctx.ui.setText`): a typed change not yet sent goes out first. */
  setInputText(rec: Rec, text: string): void {
    this.flushChange(rec);
    if (setInputText(rec.el, rec.w, text) || this.refusedPasswordText.has(rec.w.id ?? '')) return;
    this.refusedPasswordText.add(rec.w.id ?? '');
    this.layer.deps.problem?.('ui_password_text', `ctx.ui.setText on the password input "${rec.w.id ?? ''}" of "${this.doc.uiDocumentId}": a password takes only '' (clearing it); the text was not set`);
  }

  /** Inputs whose text changed since their last change event. */
  private readonly changedFields = new Set<Rec>();
  /** The keys passed on this frame (`widget|index|code`). */
  private readonly keysThisFrame = new Set<string>();
  /** The password inputs a script's text was refused for (one Problems line each). */
  private readonly refusedPasswordText = new Set<string>();

  fieldChanged(rec: Rec): void {
    if (rec.field === undefined) return;
    rec.field.dirty = true;
    this.changedFields.add(rec);
  }

  /** Send an input's change event if its text changed since the last (a refused one stays to be sent again). */
  private flushChange(rec: Rec): void {
    const f = rec.field;
    if (f === undefined || !f.dirty || this.leaving || !this.alive(rec)) {
      this.changedFields.delete(rec);
      return;
    }
    const actions = actionsOf(rec.w.onChange);
    if (actions.length > 0 && !this.layer.runActions(this, rec, actions, 'change', inputSubmitText(rec.el, rec.w), rec.w.password === true)) return;
    f.dirty = false;
    this.changedFields.delete(rec);
  }

  /** A key an input passes on (`keys`): a key event, at most one for the code a frame (refused: dropped). */
  private fieldKey(rec: Rec, code: string): void {
    const index = rec.scope.index;
    const key = `${rec.w.id ?? ''}|${index ?? ''}|${code}`;
    if (this.keysThisFrame.has(key)) return;
    this.keysThisFrame.add(key);
    this.layer.deps.queueEvent({ kind: 'key', doc: this.doc.uiDocumentId, widget: rec.w.id ?? '', name: '', value: code, ...(index !== undefined ? { index } : {}) });
  }

  /** Each frame: at most one change event a field, with its latest text; the keys may pass again. */
  endFrame(): void {
    for (const rec of [...this.changedFields]) this.flushChange(rec);
    this.keysThisFrame.clear();
  }

  /** The class of a style of the document or its theme (null: it has none of that name). */
  namedClass(name: string): string | null {
    return this.styleNamed(name) !== undefined ? this.styleClass(name) : null;
  }

  private wirePointer(rec: Rec): void {
    const el = rec.el;
    const onto = (): void => {
      if (this.leaving) return;
      toggleClass(el, 'is-hover', true);
      this.sliceTracker.mark(rec);
      if (rec.enabled) this.layer.sound(this, rec, 'hover');
      if (this.wantsFocus && rec.enabled) this.layer.setFocus(this, rec, true);
    };
    const off = (): void => {
      toggleClass(el, 'is-hover', false);
      toggleClass(el, 'is-pressed', false);
      this.sliceTracker.mark(rec);
    };
    wireHover((type, fn) => listen(rec, type, fn), this.layer.travel, onto, off);
    listen(rec, 'pointerdown', (e) => {
      // Keep the keyboard focus on the game surface (the input owner listens there); an input takes it.
      if (rec.w.type !== 'input') (e as { preventDefault?: () => void } | undefined)?.preventDefault?.();
      if (rec.enabled) {
        toggleClass(el, 'is-pressed', true);
        this.sliceTracker.mark(rec);
      }
    });
    listen(rec, 'pointerup', () => {
      toggleClass(el, 'is-pressed', false);
      this.sliceTracker.mark(rec);
    });
    if (rec.w.type === 'button') {
      listen(rec, 'click', () => {
        if (this.leaving || !rec.enabled || !rec.visible || this.layer.drag.swallowsClick()) return;
        this.layer.activate(this, rec);
      });
    }
    if (rec.w.type === 'input') {
      listen(rec, 'focus', () => {
        if (this.wantsFocus) this.layer.setFocus(this, rec, true);
      });
    }
  }

  // --- values ---------------------------------------------------------------

  resolve(v: unknown, scope: Scope): unknown {
    if (!isBinding(v)) return v;
    return this.layer.resolvePath(v.bind, scope);
  }

  /** Apply the view model to every widget (only what changed touches the DOM). */
  /** Bring the widgets up to date: `all` of them, or those that read a value set since the last time. */
  refresh(all = true): void {
    this.lostInList = null;
    if (this.top !== null) this.refreshRec(this.top, all);
    this.layer.reader = null;
    if (this.focus !== null && (!this.focus.visible || !this.focus.enabled || !this.alive(this.focus))) this.focus = null;
    // The focused item left its list: the focus goes to the item now at its place (or the last), not the document's first widget.
    if (this.focus === null && this.lostInList !== null && this.wantsFocus) this.refocusList(this.lostInList);
    if (this.focus === null && this.wantsFocus) this.layer.initialFocus(this);
  }

  /** Where the focus was when its list item went (set by `syncList` during a refresh). */
  private lostInList: { list: Rec; index: number; id: string | undefined } | null = null;

  private refocusList(lost: { list: Rec; index: number; id: string | undefined }): void {
    const items = lost.list.items ?? [];
    if (items.length === 0) return;
    const focusables = this.focusables();
    for (let i = Math.min(lost.index, items.length - 1); i >= 0; i -= 1) {
      const scope = items[i]!.scope;
      const inItem = focusables.filter((r) => r.scope === scope);
      const pick = inItem.find((r) => r.w.id === lost.id) ?? inItem[0];
      if (pick !== undefined) {
        this.layer.setFocus(this, pick, true);
        return;
      }
    }
  }

  alive(rec: Rec): boolean {
    let found = false;
    this.walk((r) => {
      if (r === rec) found = true;
    });
    return found;
  }

  private refreshRec(rec: Rec, all: boolean): void {
    const reads = this.layer.reads;
    if (!all && !reads.touches(rec)) return;
    this.layer.reader = rec;
    const w = rec.w;
    const s = rec.scope;
    if (w.visible !== undefined) {
      const visible = isBinding(w.visible) ? truthy(this.resolve(w.visible, s)) : w.visible === true;
      if (visible !== rec.visible) {
        rec.visible = visible;
        // Shown again it lays its children out as before.
        setProp(rec.el, 'display', visible ? (containerProps(w).find(([k]) => k === 'display')?.[1] ?? null) : 'none');
        if (visible) this.sliceTracker.mark(rec);
      }
    }
    if (w.enabled !== undefined) {
      const enabled = isBinding(w.enabled) ? truthy(this.resolve(w.enabled, s)) : w.enabled === true;
      if (enabled !== rec.enabled) {
        rec.enabled = enabled;
        toggleClass(rec.el, 'is-disabled', !enabled);
        if (enabled) rec.el.removeAttribute?.('disabled');
        else rec.el.setAttribute?.('disabled', '');
        this.sliceTracker.mark(rec);
      }
    }
    if (rec.sizeAxes !== undefined) this.renderSize(rec);
    if (rec.offsetAxes !== undefined || w.opacity !== undefined || w.rotation !== undefined) this.renderMotion(rec);
    if (rec.tokens !== undefined && rec.textEl !== undefined) this.renderText(rec);
    if (w.type === 'image') this.renderImage(rec);
    if (w.type === 'bar') this.renderBar(rec);
    if (w.type === 'input' && rec.field !== undefined) refillInput(rec.el, w, rec.field, this.layer.editing(rec), (v) => this.resolve(v, s));
    if (w.worldAnchor?.entity !== undefined) {
      const named = w.worldAnchor.entity;
      const e = typeof named === 'string' ? (this.layer.deps.standsFor?.(named) ?? named) : this.resolve(named, s);
      rec.anchorEntity = typeof e === 'string' && e !== '' ? e : null;
    }
    // The items read their own values off the bound array: a new array is read again by all of them.
    const listed = w.type === 'list' && (all || (w.items !== undefined && reads.isStale(modelPathOf(w.items.bind))));
    if (listed) this.syncList(rec);
    for (const k of rec.kids) this.refreshRec(k, all);
    for (const k of rec.items ?? []) this.refreshRec(k, listed);
  }

  private renderText(rec: Rec): void {
    // A content binding is rich text from the view model (braces are text); a reveal shows the first N visible characters.
    const w = rec.w;
    let contentText: string | null = null;
    if (w.type === 'text' && w.content !== undefined) {
      contentText = uiValueText(this.resolve(w.content, rec.scope));
      if (rec.contentText !== contentText) {
        rec.contentText = contentText;
        rec.tokens = parseRichText(contentText, { values: false });
      }
    }
    let reveal: number | null = null;
    if (w.type === 'text' && w.reveal !== undefined) {
      const r = this.resolve(w.reveal, rec.scope);
      reveal = typeof r === 'number' && Number.isFinite(r) ? Math.max(0, Math.floor(r)) : null;
    }
    const tokens = rec.tokens!;
    const glyphs = tokens.map((t) => (t.t === 'glyph' ? (this.layer.deps.glyph?.(t.action) ?? null) : null));
    const values = tokens.map((t, i) => (t.t === 'value' ? uiValueText(this.layer.resolvePath(t.path, rec.scope)) : t.t === 'icon' ? (this.layer.iconUrl(this, t.name) ?? '') : t.t === 'glyph' ? `${glyphs[i]?.label ?? ''}|${glyphs[i]?.url ?? ''}` : ''));
    const key = `${contentText ?? ''}\u0001${reveal ?? ''}\u0001${values.join('\u0000')}`;
    if (rec.textKey === key) return;
    rec.textKey = key;
    const host = rec.textEl!;
    for (const old of rec.textSpans ?? []) old.remove();
    rec.textSpans = [];
    const dom = this.layer.dom;
    if (reveal !== null) host.setAttribute?.('data-reveal', String(reveal));
    // Characters still to show under a reveal (null: all); hidden ones keep their place (the text does not reflow as it types).
    let left = reveal;
    const hide = (span: UiNode): void => setProp(span, 'visibility', 'hidden');
    tokens.forEach((t, i) => {
      const span = dom.createElement('span') as UiNode;
      if ((t.t === 'text' || t.t === 'value') && left !== null) {
        const chars = Array.from(t.t === 'text' ? t.text : values[i]!);
        if (left >= chars.length) {
          span.textContent = chars.join('');
          left -= chars.length;
        } else {
          span.textContent = chars.slice(0, left).join('');
          const rest = dom.createElement('span') as UiNode;
          rest.textContent = chars.slice(left).join('');
          hide(rest);
          span.appendChild(rest);
          left = 0;
        }
      } else if (t.t === 'text') span.textContent = t.text;
      else if (t.t === 'value') span.textContent = values[i]!;
      else if (t.t === 'glyph' || t.t === 'icon') {
        // An icon or a glyph counts as one character of a reveal.
        if (left !== null) {
          if (left <= 0) hide(span);
          else left -= 1;
        }
      }
      if (t.t === 'glyph') {
        // The glyph image, its label for readers (and as text when there is no binding image).
        const g = glyphs[i];
        classes(span, ['tl-ui-glyph']);
        span.setAttribute?.('data-action', t.action);
        span.setAttribute?.('data-glyph', g?.label ?? '');
        span.setAttribute?.('data-glyph-icon', g?.icon ?? '');
        span.setAttribute?.('role', 'img');
        span.setAttribute?.('aria-label', g?.label ?? t.action);
        if (g === null || g === undefined) span.textContent = '?';
        else {
          setProp(span, 'display', 'inline-block');
          setProp(span, 'height', '1.3em');
          setProp(span, 'min-width', '1.3em');
          setProp(span, 'vertical-align', 'middle');
          setProp(span, 'background', `center / contain no-repeat url("${g.url.replace(/"/g, '%22')}")`);
        }
      } else if (t.t === 'icon') {
        classes(span, ['tl-ui-icon']);
        span.setAttribute?.('data-icon', t.name);
        this.layer.styleIcon(this, span, t.name);
      }
      if (t.style.bold === true) setProp(span, 'font-weight', '700');
      if (t.style.italic === true) setProp(span, 'font-style', 'italic');
      if (t.style.color !== undefined) setProp(span, 'color', t.style.color);
      if (t.style.size !== undefined) setProp(span, 'font-size', `${t.style.size}px`);
      host.appendChild(span);
      rec.textSpans!.push(span);
    });
  }

  private renderImage(rec: Rec): void {
    const w = rec.w;
    // A texture asset, or a save slot's picture.
    const slot = w.saveSlot !== undefined ? this.resolve(w.saveSlot, rec.scope) : undefined;
    const id = w.saveSlot !== undefined ? `save-slot:${String(slot)}` : this.resolve(w.image, rec.scope);
    const usage = w.rect !== undefined ? 'rect' : 'widget';
    let url = w.saveSlot !== undefined ? (typeof slot === 'number' && Number.isInteger(slot) ? this.layer.assets.saveThumbnailUrl(slot) : null) : typeof id === 'string' ? this.layer.assets.imageUrl(id, usage) : null;
    // A region of the texture: a bound value that is no rect draws nothing, and so does any region until the image's size is known.
    const rect = w.rect === undefined ? undefined : this.resolve(w.rect, rec.scope);
    const natural = typeof id === 'string' ? this.layer.assets.imageSize(id) : undefined;
    if (rect !== undefined && (uiImageRectProblem(rect) !== null || natural === undefined || natural.w <= 0 || natural.h <= 0)) url = null;
    const key = `${String(id)}|${url ?? ''}|${rect === undefined ? '' : JSON.stringify(rect)}`;
    if (rec.imageKey === key) return;
    rec.imageKey = key;
    const region = rect !== undefined && url !== null ? { rect: rect as UiImageRect, natural: natural! } : null;
    rec.regionEl = drawImageWidget(rec.el, w, { url, region }, rec.regionEl, () => this.layer.dom.createElement('div') as UiNode);
    this.sliceTracker.mark(rec);
  }

  /** A bound size axis (a number of px from the view model; anything else sizes it to the content). */
  private renderSize(rec: Rec): void {
    const axes = rec.sizeAxes!;
    const size = rec.w.size!;
    const px = (i: 0 | 1): string | null => {
      if (!axes[i]) return null;
      const v = this.resolve(size[i], rec.scope);
      return typeof v === 'number' && Number.isFinite(v) ? `${Math.max(0, Math.min(16_384, v))}px` : null;
    };
    const w = px(0);
    const h = px(1);
    const key = `${w}|${h}`;
    if (rec.sizeKey === key) return;
    rec.sizeKey = key;
    if (axes[0]) setProp(rec.el, 'width', w);
    if (axes[1]) setProp(rec.el, 'height', h);
    this.sliceTracker.mark(rec);
  }

  /** A bound offset, the opacity and the rotation (only a changed value touches the element). */
  private renderMotion(rec: Rec): void {
    const w = rec.w;
    const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const axes = rec.offsetAxes;
    if (axes !== undefined) {
      const at = (i: 0 | 1): number => Math.max(-UI_LIMITS.px, Math.min(UI_LIMITS.px, num(this.resolve(w.offset![i], rec.scope)) ?? 0));
      const x = axes[0] ? at(0) : 0;
      const y = axes[1] ? at(1) : 0;
      const key = `${x}|${y}`;
      if (rec.offsetKey !== key) {
        rec.offsetKey = key;
        const anchor = w.anchor ?? [0, 0];
        if (axes[0]) setProp(rec.el, rec.turned?.[0] === true ? 'right' : 'left', anchorCalc(anchor[0], x));
        if (axes[1]) setProp(rec.el, rec.turned?.[1] === true ? 'bottom' : 'top', anchorCalc(anchor[1], y));
      }
    }
    if (w.opacity !== undefined) {
      // A filter multiplies with the style's opacity, its states and a fade tween (each sets `opacity`).
      const o = num(this.resolve(w.opacity, rec.scope));
      const v = o === null ? 1 : Math.max(0, Math.min(1, o));
      const key = String(v);
      if (rec.opacityKey !== key) {
        rec.opacityKey = key;
        setProp(rec.el, 'filter', v >= 1 ? null : `opacity(${v})`);
      }
    }
    if (w.rotation !== undefined) {
      // The individual `rotate` property composes with the layout transform and the tweens' scale/translate.
      const r = num(this.resolve(w.rotation, rec.scope));
      const deg = r === null ? 0 : Math.max(-UI_LIMITS.degrees, Math.min(UI_LIMITS.degrees, r));
      const key = String(deg);
      if (rec.rotationKey !== key) {
        rec.rotationKey = key;
        setProp(rec.el, 'rotate', deg === 0 ? null : `${Math.round(deg * 1000) / 1000}deg`);
      }
    }
  }

  private renderBar(rec: Rec): void {
    const w = rec.w;
    const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
    const value = num(this.resolve(w.value, rec.scope), 0);
    const min = num(this.resolve(w.min, rec.scope), 0);
    const max = num(this.resolve(w.max, rec.scope), 1);
    const t = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
    const pct = Math.round(t * 10_000) / 100;
    // The start angle may read the view model.
    const a = num(this.resolve(w.startAngle, rec.scope), 0);
    const angle = Math.round(Math.max(-360, Math.min(360, a)) * 100) / 100;
    const key = `${pct}|${angle}`;
    if (rec.barKey === key) return;
    rec.barKey = key;
    const fill = rec.barFill!;
    rec.el.setAttribute?.('data-value', String(Math.round(t * 1000) / 1000));
    if (w.shape === 'radial') {
      const color = w.fillColor ?? '#ffffff';
      const ccw = w.direction === 'left';
      setProps(fill, [['background', `conic-gradient(from ${angle}deg, ${color} ${pct}%, transparent 0)`], ['border-radius', '50%'], ['transform', ccw ? 'scaleX(-1)' : 'none']]);
      return;
    }
    switch (w.direction ?? 'right') {
      case 'right':
        setProps(fill, [['left', '0px'], ['right', 'auto'], ['width', `${pct}%`], ['height', '100%']]);
        break;
      case 'left':
        setProps(fill, [['left', 'auto'], ['right', '0px'], ['width', `${pct}%`], ['height', '100%']]);
        break;
      case 'up':
        setProps(fill, [['top', 'auto'], ['bottom', '0px'], ['height', `${pct}%`], ['width', '100%']]);
        break;
      case 'down':
        setProps(fill, [['top', '0px'], ['bottom', 'auto'], ['height', `${pct}%`], ['width', '100%']]);
        break;
    }
  }

  /**
   * A list's items follow the bound array. An item keeps its widgets (and
   * the focus) while it stays: by its index, or by its `itemKey` wherever it
   * moves; only its values are read again. Items gone are removed, new ones
   * built, and kept ones put in the array's order.
   */
  private syncList(rec: Rec): void {
    const w = rec.w;
    const arr = w.items !== undefined ? this.layer.resolvePath(w.items.bind, rec.scope) : undefined;
    const list = Array.isArray(arr) ? arr.slice(0, LIST_MAX) : [];
    const before = rec.items!;
    const keyPath = w.itemKey !== undefined ? uiPathSegments(w.itemKey) : null;
    // Each item's key: its itemKey value (text or number; a repeated one counts once), else its place.
    const seen = new Set<string>();
    const keys = list.map((item, i) => {
      const k = keyPath === null ? undefined : readUiPath(item, keyPath);
      const key = typeof k === 'string' ? `s:${k}` : typeof k === 'number' && Number.isFinite(k) ? `n:${k}` : `#${i}`;
      const unique = seen.has(key) ? `#${i}` : key;
      seen.add(unique);
      return unique;
    });
    const kept = new Map<string, Rec>();
    for (const r of before) kept.set(r.itemKey ?? '', r);
    const next: Rec[] = [];
    for (let i = 0; i < list.length; i += 1) {
      const key = keys[i]!;
      const r = kept.get(key);
      if (r !== undefined) {
        kept.delete(key);
        this.rescope(r, list[i], i);
        next.push(r);
      } else {
        const built = this.build(w.template!, rec.itemsHost!, { item: list[i], index: i }, true, rec);
        built.itemKey = key;
        next.push(built);
      }
    }
    for (const r of kept.values()) {
      const index = r.scope.index ?? 0;
      if (this.focus !== null && this.holds(r, this.focus)) this.lostInList = { list: rec, index, id: this.focus.w.id };
      this.removeRec(r);
    }
    rec.items = next;
    // Document order: each item's element at its place among the list's (a world-anchored item is placed in the document box).
    const host = rec.itemsHost as unknown as { children?: ArrayLike<unknown>; insertBefore?(n: unknown, r: unknown): void };
    if (typeof host.insertBefore === 'function' && host.children !== undefined) {
      let at = 0;
      for (const r of next) {
        if (r.w.worldAnchor !== undefined) continue;
        if (host.children[at] !== r.el) host.insertBefore(r.el, host.children[at] ?? null);
        at += 1;
      }
    }
  }

  /** A kept list item takes its new value and index (its widgets share the scope; `data-index` follows). */
  private rescope(r: Rec, item: unknown, index: number): void {
    r.scope.item = item;
    if (r.scope.index === index) return;
    r.scope.index = index;
    const mark = (x: Rec): void => {
      if (x.scope === r.scope) x.el.setAttribute?.('data-index', String(index));
      x.kids.forEach(mark);
    };
    mark(r);
  }

  /** `inner` is `outer` or inside it. */
  private holds(outer: Rec, inner: Rec): boolean {
    if (outer === inner) return true;
    return outer.kids.some((k) => this.holds(k, inner)) || (outer.items ?? []).some((k) => this.holds(k, inner));
  }

  private removeRec(rec: Rec): void {
    if (this.focus !== null) {
      let inside = false;
      const check = (r: Rec): void => {
        if (r === this.focus) inside = true;
        r.kids.forEach(check);
        (r.items ?? []).forEach(check);
      };
      check(rec);
      if (inside) this.focus = null;
    }
    unlistenTree(rec);
    const drop = (r: Rec): void => {
      this.sliceTracker.remove(r);
      if (r.w.worldAnchor !== undefined) r.el.remove();
      r.kids.forEach(drop);
      (r.items ?? []).forEach(drop);
    };
    drop(rec);
    rec.el.remove();
  }

  markSlice(rec: Rec): void {
    this.sliceTracker.mark(rec);
  }

  markSliceEl(el: UiNode): void {
    this.sliceTracker.markEl(el);
  }

  /** Draw dirty sliced images at their device size (`dpr`: the page's device pixel ratio). */
  drawSlices(canvases: SliceCanvases, dpr: number): void {
    if (!this.hasSlices) return;
    this.sliceTracker.flush(canvases, this.scale.s, dpr);
  }

  /** Each frame: the clipped stacks and lists scroll to their bound values (unless focus moved a child into view). */
  scrollFrame(): void {
    if (!this.hasScrollers) return;
    this.walk((r) => {
      if (r.visible && isScroller(r.w)) applyScroll(r, this.resolve(r.w.scroll, r.scope));
    });
  }

  /** Focus moved to `rec` by keys, a pad or a script: the scrolling boxes it is in show it. */
  reveal(rec: Rec): void {
    if (!this.hasScrollers) return;
    const chain: Rec[] = [];
    for (let p = rec.parent; p !== undefined; p = p.parent) chain.push(p);
    nudgeIntoView(chain, rec.el, this.scale.s);
  }

  /** Every widget record in document order. */
  walk(fn: (r: Rec) => void): void {
    const go = (r: Rec): void => {
      fn(r);
      r.kids.forEach(go);
      (r.items ?? []).forEach(go);
    };
    if (this.top !== null) go(this.top);
  }

  /** The focusable, visible, enabled widgets in document order. */
  focusables(): Rec[] {
    const out: Rec[] = [];
    const go = (r: Rec, shown: boolean): void => {
      const vis = shown && r.visible;
      if (vis && r.enabled && (r.w.focusable ?? focusableByDefault(r.w))) out.push(r);
      r.kids.forEach((k) => go(k, vis));
      (r.items ?? []).forEach((k) => go(k, vis));
    };
    if (this.top !== null) go(this.top, true);
    return out;
  }

  findById(id: string, index?: number): Rec | null {
    let found: Rec | null = null;
    this.walk((r) => {
      if (found === null && r.w.id === id && (index === undefined || r.scope.index === index)) found = r;
    });
    return found;
  }

  /** The document's view box (scale mode: a reference size fitted to, covering or expanded to the view). */
  layout(vw: number, vh: number): void {
    if (this.doc.mirror === true) this.hang();
    const sc = this.doc.scale;
    const { reference } = this.layer.deps;
    const high = reference === undefined ? 0 : ((this.top?.kids[0]?.el as { offsetHeight?: number } | undefined)?.offsetHeight ?? 0);
    const key = `${vw}x${vh}x${high}`;
    if (this.scale.key === key) return;
    if (sc === undefined) {
      this.scale = { s: 1, ox: 0, oy: 0, key };
      return;
    }
    const box = scaleBox(sc.mode, reference?.(sc.reference, high, { width: vw, height: vh }) ?? sc.reference, vw, vh);
    this.scale = { s: box.s, ox: box.ox, oy: box.oy, key };
    setProps(this.content, [['width', `${box.width}px`], ['height', `${box.height}px`], ['transform', `translate(${box.ox}px, ${box.oy}px) scale(${box.s})`]]);
  }

  /** From the edges of the screen that its part is at. */
  private hang(): void {
    const { box, page } = this.layer.place();
    const to = turnedIn(box, page);
    if (this.top === null || (to[0] === this.turned[0] && to[1] === this.turned[1])) return;
    this.turned = to;
    turn(this.top, to, (rec) => this.renderMotion(rec));
  }

  play(tween: string, widget?: string): { finished?: Promise<unknown> } | null {
    const t: UiTween | undefined = this.doc.tweens?.[tween];
    if (t === undefined) return null;
    const target = widget !== undefined && widget !== '' ? this.findById(widget)?.el : this.content;
    if (target === undefined || typeof target.animate !== 'function') return null;
    const { keyframes, options } = tweenKeyframes(t);
    try {
      return target.animate(keyframes, options);
    } catch {
      return null;
    }
  }

  dispose(): void {
    if (this.top !== null) this.removeRec(this.top);
    this.top = null;
    this.sliceTracker.dispose();
    this.root.remove();
    const docLike = this.layer.dom as unknown as { adoptedStyleSheets?: unknown[] };
    if (this.sheet !== null && Array.isArray(docLike.adoptedStyleSheets)) docLike.adoptedStyleSheets = docLike.adoptedStyleSheets.filter((x) => x !== this.sheet);
    this.sheet = null;
  }
}

/** The items of one list drawn (the model's bound; the rest are not drawn). */
const LIST_MAX = UI_LIMITS.listItems;
const truthy = (v: unknown): boolean => v !== null && v !== undefined && v !== false && v !== 0 && v !== '';

class LayerImpl implements UiLayer {
  readonly dom: HostDom;
  readonly root: UiNode;
  private readonly docs: ReadonlyMap<string, UiDocument>;
  private readonly themes: ReadonlyMap<string, UiTheme>;
  private model: Record<string, unknown> = {};
  private sim: DocView[] = [];
  private screen: DocView | null = null;
  private screenId: string | null = null;
  /** The HUD documents the host shows (the game shell's), under the simulation's. */
  private hud: DocView[] = [];
  private hudKey = '';
  /** Names this layer's style classes and fonts: a stylesheet holds for the whole page, where each player's part has a layer of its own. */
  private readonly serial = nextLayer();
  private idSerial = 0;
  /** Every widget is brought up to date at the next refresh (what changed is no value of the view model alone). */
  private dirty = true;
  /** Which widgets read which values of the view model, and the values set since the last refresh. */
  readonly reads = new UiReads();
  /** The widget being refreshed (its reads are noted); null: none. */
  reader: UiReader | null = null;
  private flowKey = '';
  private flowOf: { readonly values: unknown; readonly view: UiView | null } = { values: null, view: null };
  /** The glyph key last seen (a change redraws texts with glyphs). */
  private glyphKeyNow = '';
  private flow: Readonly<Record<string, unknown>> | null = null;
  private activeMap: string | null | undefined = undefined;
  private disposed = false;
  readonly assets: UiAssetCache;
  readonly annotate: boolean;
  /** The text field holding the page's focus (the keyboard goes back to the game when it lets go). */
  readonly fields: FieldFocus;
  readonly travel: PointerTravel;
  private readonly stopSliceReady: (() => void) | null;

  constructor(readonly deps: UiLayerDeps) {
    this.dom = deps.dom;
    this.fields = new FieldFocus(deps.dom, deps.focusGame);
    this.travel = new PointerTravel(deps.dom);
    this.annotate = deps.annotate === true;
    this.docs = new Map(deps.documents.map((d) => [d.uiDocumentId, d] as const));
    this.themes = new Map((deps.themes ?? []).map((t) => [t.uiThemeId, t] as const));
    this.root = deps.dom.createElement('div') as UiNode;
    classes(this.root, ['tl-ui-layer']);
    this.root.setAttribute?.('data-tl-ui', '');
    setProps(this.root, [['position', deps.part === undefined ? 'fixed' : 'absolute'], ['inset', '0px'], ['pointer-events', 'none'], ['z-index', '6']]);
    // The shared base rules.
    const Sheet = (globalThis as { CSSStyleSheet?: new () => { replaceSync(t: string): void } }).CSSStyleSheet;
    const docLike = deps.dom as unknown as { adoptedStyleSheets?: unknown[] };
    let adopted = false;
    if (Array.isArray(docLike.adoptedStyleSheets) && Sheet !== undefined) {
      try {
        const sheet = new Sheet();
        sheet.replaceSync(UI_BASE_CSS);
        docLike.adoptedStyleSheets = [...docLike.adoptedStyleSheets, sheet];
        this.page.baseSheet = sheet;
        adopted = true;
      } catch {
        adopted = false;
      }
    }
    if (!adopted) {
      const st = deps.dom.createElement('style') as UiNode;
      st.textContent = UI_BASE_CSS;
      this.root.appendChild(st);
    }
    deps.container.appendChild(this.root);
    this.assets = new UiAssetCache(
      {
        dom: deps.dom,
        ...(deps.assetPaths !== undefined ? { assetPaths: deps.assetPaths } : {}),
        ...(deps.lookupPath !== undefined ? { lookupPath: deps.lookupPath } : {}),
        readArtifact: deps.readArtifact,
        ...(deps.resources !== undefined ? { resources: deps.resources } : {}),
        ...(deps.saveThumbnail !== undefined ? { saveThumbnail: deps.saveThumbnail } : {}),
        ...(deps.saveThumbnailsKey !== undefined ? { saveThumbnailsKey: deps.saveThumbnailsKey } : {}),
        onFontsChanged: (ids) => this.root.setAttribute?.('data-fonts', ids),
        onAssetsChanged: (batch) => this.assetsChanged(batch),
      },
      `ui${this.serial}`,
    );
    this.stopSliceReady =
      this.page.slices?.addReadyListener((els) => {
        for (const v of this.views()) for (const el of els) v.markSliceEl(el);
      }) ?? null;
  }

  /**
   * What the layer adds to the page beside its elements: the shared base stylesheet, and the sliced images drawn at
   * device size for every document (null: the page cannot draw them; CSS does).
   */
  private readonly page: { baseSheet: unknown; readonly slices: SliceCanvases | null } = (() => {
    const backend = pageSliceBackend();
    return { baseSheet: null, slices: backend === null ? null : new SliceCanvases(backend) };
  })();

  /** What ends a class name that nothing else in the page has. */
  nextId(): string {
    this.idSerial += 1;
    return `${this.serial}-${this.idSerial}`;
  }

  // --- assets ---------------------------------------------------------------

  preloadImages(assetIds: readonly string[]): void {
    this.assets.preloadImages(assetIds);
  }

  private assetsChanged(batch: UiAssetFlush): void {
    const hasWidget = batch.widgetAssets.size > 0 || batch.slotsChanged;
    const hasStyle = batch.styleAssets.size > 0;
    for (const v of this.views()) {
      if (hasStyle) {
        let touches = false;
        for (const id of batch.styleAssets) {
          if (v.styleImages.has(id)) {
            touches = true;
            break;
          }
        }
        if (touches) v.refreshStyles();
      }
      if (hasWidget) {
        v.walk((r) => {
          if (r.w.type === 'image') r.imageKey = undefined;
          if (r.tokens !== undefined) r.textKey = undefined;
        });
      }
    }
    this.dirty = true;
  }

  private iconOf(view: DocView, name: string): { asset: string; rect?: Readonly<UiImageRect> } | undefined {
    const own = view.doc.icons;
    if (own !== undefined && hasOwn.call(own, name)) return own[name];
    const th = view.theme?.icons;
    return th !== undefined && hasOwn.call(th, name) ? th[name] : undefined;
  }

  iconUrl(view: DocView, name: string): string | null {
    const icon = this.iconOf(view, name);
    return icon === undefined ? null : this.assets.imageUrl(icon.asset, icon.rect !== undefined ? 'rect' : 'widget');
  }

  styleIcon(view: DocView, span: UiNode, name: string): void {
    const icon = this.iconOf(view, name);
    if (icon === undefined) return;
    const url = this.assets.imageUrl(icon.asset, icon.rect !== undefined ? 'rect' : 'widget');
    if (url === null) return;
    drawIcon(span, url, icon.rect, this.assets.imageSize(icon.asset));
  }

  // --- values ---------------------------------------------------------------

  resolvePath(raw: string, scope: Scope): unknown {
    const negate = raw.startsWith('!');
    const path = modelPathOf(raw);
    const [head, ...rest] = path.split('.');
    let v: unknown;
    if (head === '$index') v = rest.length === 0 ? scope.index : undefined;
    else if (head === '$item') v = rest.length === 0 ? scope.item : readUiPath(scope.item, rest);
    else if (head === '$flow') v = this.flow === null ? undefined : rest.length === 0 ? this.flow : readUiPath(this.flow, rest);
    else {
      if (this.reader !== null) this.reads.note(path, this.reader);
      const segs = uiPathSegments(path);
      v = segs === null ? undefined : this.deps.values !== undefined ? this.deps.values(segs) : readUiPath(this.model, segs);
    }
    return negate ? !truthy(v) : v;
  }

  // --- documents --------------------------------------------------------------

  private views(): DocView[] {
    return this.screen !== null ? [...this.hud, ...this.sim, this.screen] : [...this.hud, ...this.sim];
  }

  private makeView(docId: string, source: 'sim' | 'screen' | 'hud', modal: boolean): DocView | null {
    const doc = this.docs.get(docId);
    if (doc === undefined) return null;
    if (doc.preloadImages !== undefined && doc.preloadImages.length > 0) this.assets.preloadImages(doc.preloadImages);
    const theme = doc.theme !== undefined ? this.themes.get(doc.theme) : undefined;
    const v = new DocView(this, doc, theme, source, modal);
    this.root.appendChild(v.root);
    const vp = this.viewport();
    v.layout(vp.width, vp.height);
    v.refresh();
    if (doc.showTween !== undefined) v.play(doc.showTween);
    return v;
  }

  private retire(v: DocView): void {
    if (v.leaving) return;
    v.leaving = true;
    v.root.setAttribute?.('data-leaving', 'true');
    setProp(v.root, 'pointer-events', 'none');
    const t = v.doc.hideTween !== undefined ? v.play(v.doc.hideTween) : null;
    const done = (): void => v.dispose();
    if (t?.finished !== undefined) t.finished.then(done, done);
    else done();
  }

  applyOutput(out: UiOutput): void {
    if (this.disposed) return;
    if (out.set.length > 0 || out.reset === true) {
      if (this.deps.values === undefined) this.model = applyUiOutputToModel(this.model, out);
      if (out.reset === true) this.dirty = true;
      else for (const e of out.set) this.reads.set(e[0]);
    }
    if (out.shown !== undefined) this.syncShown(out.shown);
    for (const c of out.commands) {
      if (c.op === 'preloadImages') {
        this.assets.preloadImages(c.assets);
        continue;
      }
      const v = this.sim.find((x) => x.doc.uiDocumentId === c.doc) ?? this.hud.find((x) => x.doc.uiDocumentId === c.doc) ?? (this.screen?.doc.uiDocumentId === c.doc ? this.screen : undefined);
      if (v === undefined) continue;
      if (c.op === 'play') v.play(c.tween, c.widget);
      else {
        this.refreshStale();
        const r = v.findById(c.widget, c.index);
        if (r === null) continue;
        if (c.op === 'focus') this.setFocus(v, r, true, true);
        else if (r.w.type === 'input') v.setInputText(r, c.text);
      }
    }
    this.updateMaps();
  }

  private syncShown(shown: readonly UiShownDocument[]): void {
    const next: DocView[] = [];
    for (const s of shown) {
      const have = this.sim.find((v) => v.doc.uiDocumentId === s.doc && v.modal === s.modal && !v.leaving);
      if (have !== undefined) next.push(have);
      else {
        const made = this.makeView(s.doc, 'sim', s.modal);
        if (made !== null) next.push(made);
      }
    }
    for (const v of this.sim) if (!next.includes(v)) this.retire(v);
    this.sim = next;
    this.restack();
  }

  private restack(): void {
    this.hud.forEach((v, i) => setProp(v.root, 'z-index', String(i + 1)));
    this.sim.forEach((v, i) => setProp(v.root, 'z-index', String(this.hud.length + i + 1)));
    if (this.screen !== null) setProp(this.screen.root, 'z-index', String(this.hud.length + this.sim.length + 100));
  }

  setHud(docIds: readonly string[]): void {
    const key = docIds.join(',');
    if (this.disposed || key === this.hudKey) return;
    this.hudKey = key;
    const next: DocView[] = [];
    for (const id of docIds) {
      const have = this.hud.find((v) => v.doc.uiDocumentId === id && !v.leaving);
      if (have !== undefined) next.push(have);
      else {
        const made = this.makeView(id, 'hud', false);
        if (made !== null) next.push(made);
      }
    }
    for (const v of this.hud) if (!next.includes(v)) this.retire(v);
    this.hud = next;
    this.restack();
  }

  showScreen(docId: string | null): void {
    if (this.disposed || docId === this.screenId) return;
    this.screenId = docId;
    if (this.screen !== null) this.retire(this.screen);
    this.screen = docId === null ? null : this.makeView(docId, 'screen', true);
    this.restack();
    this.updateMaps();
  }

  private viewport(): { readonly width: number; readonly height: number } {
    if (this.deps.part !== undefined) return this.deps.part();
    if (this.deps.viewport !== undefined) return this.deps.viewport();
    const g = globalThis as { innerWidth?: number; innerHeight?: number };
    return { width: g.innerWidth ?? 1280, height: g.innerHeight ?? 720 };
  }

  /** Where the layer lies on the page (`box` null: all over it), and the page's size. */
  place(): { readonly box: ClipBox | null; readonly page: { readonly width: number; readonly height: number } } {
    const p = this.deps.part?.();
    return p === undefined ? { box: null, page: this.viewport() } : { box: [p.left, p.top, p.left + p.width, p.top + p.height], page: p.page };
  }

  view(): UiView {
    return pageUiView(this.viewport());
  }

  cover(on: boolean): void {
    setProp(this.root, 'visibility', on ? 'hidden' : null);
  }

  hidesPicture(): boolean {
    return !this.disposed && this.views().some((v) => v.hidesPicture());
  }

  frame(): void {
    if (this.disposed) return;
    this.targetsCache = null;
    // `$flow.view`: the view the documents are drawn over, with the host's values.
    const flow = { values: this.deps.flowValues?.() ?? null, view: this.view() };
    // Glyphs follow the device used last and the bindings.
    const gk = this.deps.glyphKey?.() ?? '';
    if (gk !== this.glyphKeyNow) {
      this.glyphKeyNow = gk;
      this.dirty = true;
    }
    // A slot saved or deleted: the image widgets showing slot pictures read theirs again.
    this.assets.checkSlotThumbnails();
    this.assets.flushPending();
    this.readFlow(flow.values, flow.view);
    const vp = this.viewport();
    for (const v of this.views()) v.layout(vp.width, vp.height);
    this.refreshStale();
    this.osk.frame(this.keyboardLive);
    this.fields.frame();
    const slices = this.page.slices;
    if (slices !== null) for (const v of this.views()) v.drawSlices(slices, flow.view.pixelRatio);
    for (const v of this.views()) if (!v.leaving) v.scrollFrame();
    this.drag.frame();
    for (const v of this.views()) v.endFrame();
  }

  /** The host values of this frame (the same object as at the last one: nothing in them changed). */
  private readFlow(values: Readonly<Record<string, unknown>> | null, view: UiView): void {
    const same = values !== null && values === this.flowOf.values && (['width', 'height', 'pixelRatio'] as const).every((k) => view[k] === this.flowOf.view?.[k]);
    if (same) return;
    this.flowOf = { values, view };
    const flow = { ...values, view };
    const key = JSON.stringify(flow);
    if (key === this.flowKey) return;
    this.flowKey = key;
    this.flow = flow;
    this.dirty = true;
  }

  // --- text inputs ------------------------------------------------------------

  /** The player is typing in this input: the page's focus is on it, or the pad keyboard is open over it. */
  editing(rec: Rec): boolean {
    return this.fields.editing(rec.el) || this.osk.target?.rec === rec;
  }

  /** Refresh the bindings at the next frame (a field's typing ended: a bound value that moved meanwhile fills it). */
  refillSoon(): void {
    this.dirty = true;
  }

  typeText(text: string): boolean {
    if (this.disposed) return false;
    const target = this.typingTarget();
    if (target === null) return false;
    typeIntoInput(target.rec.el, target.rec.w, text);
    target.v.fieldChanged(target.rec);
    return true;
  }

  /** The input typing goes to: the pad keyboard's field, the field holding the page's focus, the focused input. */
  private typingTarget(): { v: DocView; rec: Rec } | null {
    const osk = this.osk.target;
    if (osk !== null && this.keyboardLive(osk)) return { v: osk.v, rec: osk.rec };
    const usable = (v: DocView, r: Rec): boolean => !v.leaving && r.w.type === 'input' && r.visible && r.enabled && v.alive(r);
    const el = this.fields.current;
    if (el !== null) {
      for (const v of this.views()) {
        let hit: Rec | null = null;
        v.walk((r) => {
          if (hit === null && r.el === el) hit = r;
        });
        if (hit !== null && usable(v, hit)) return { v, rec: hit };
      }
    }
    const v = this.focusView();
    const f = v?.focus ?? null;
    return v !== null && f !== null && usable(v, f) ? { v, rec: f } : null;
  }

  private refreshStale(): void {
    const all = this.dirty;
    if (!all && !this.reads.stale) return;
    this.dirty = false;
    for (const v of this.views()) if (!v.leaving) v.refresh(all);
    this.reads.settled();
    this.updateMaps();
  }

  // --- focus and actions ----------------------------------------------------

  /** The document the keyboard/gamepad drives: the top one that wants focus. */
  private focusView(): DocView | null {
    if (this.screen !== null && !this.screen.leaving) return this.screen;
    for (let i = this.sim.length - 1; i >= 0; i -= 1) {
      const v = this.sim[i]!;
      if (!v.leaving && v.wantsFocus) return v;
    }
    return null;
  }

  hasFocus(): boolean {
    return this.focusView() !== null;
  }

  initialFocus(v: DocView): void {
    const list = v.focusables();
    if (list.length === 0) return;
    const wanted = v.doc.initialFocus !== undefined ? list.find((r) => r.w.id === v.doc.initialFocus) : undefined;
    this.setFocus(v, wanted ?? list[0]!, false);
  }

  /** Play a widget's sound (see `DocView.soundOf`). */
  sound(v: DocView, rec: Rec, kind: 'click' | 'hover' | 'focus'): void {
    const id = v.soundOf(rec, kind);
    if (id !== undefined) this.deps.playSound?.(id);
  }

  /**
   * Move a document's focus. `emit`: scripts hear it (a focus event) and its
   * onFocus runs; `sound`: the focus sound plays (a move by the keyboard, a
   * gamepad or a script — the pointer plays the hover sound instead).
   */
  setFocus(v: DocView, rec: Rec, emit: boolean, sound = false): void {
    if (v.focus === rec) return;
    // Moved by the keyboard, a pad or a script (not the pointer's hover): a field typing elsewhere lets the focus go.
    if (sound) this.fields.moved(rec.el);
    if (sound) this.sound(v, rec, 'focus');
    if (v.focus !== null) {
      toggleClass(v.focus.el, 'is-focused', false);
      v.markSlice(v.focus);
    }
    v.focus = rec;
    toggleClass(rec.el, 'is-focused', true);
    v.markSlice(rec);
    v.root.setAttribute?.('data-focus', rec.w.id ?? '');
    // Not under the pointer (keys, a pad, a script, the first focus): a scrolled box shows it.
    if (sound || !emit) v.reveal(rec);
    if (!emit) return;
    if (v.source === 'sim' && rec.w.id !== undefined) {
      this.deps.queueEvent({ kind: 'focus', doc: v.doc.uiDocumentId, widget: rec.w.id, name: '', ...(rec.scope.index !== undefined ? { index: rec.scope.index } : {}) });
    }
    this.runActions(v, rec, actionsOf(rec.w.onFocus), 'custom');
  }

  activate(v: DocView, rec: Rec): void {
    // Every use clicks, whatever the action does (an event, an engine action, a dialogue input).
    this.sound(v, rec, 'click');
    if (rec.w.type === 'input') {
      // From a pad the engine's keyboard types into the field (unless the field leaves pad typing to the game).
      if (rec.w.keyboard !== 'off' && this.deps.padInUse?.() === true) this.openKeyboard(v, rec);
      else rec.el.focus?.();
      return;
    }
    this.runActions(v, rec, actionsOf(rec.w.onClick), 'click');
  }

  /**
   * `secret`: `text` is a password's: an event action that carries the text itself sends a submit as a secret, a
   * change or cancel with the text's length only. False when the simulation refused an event.
   */
  runActions(v: DocView, rec: Rec | null, actions: readonly UiAction[], kind: 'click' | 'submit' | 'custom' | 'change' | 'cancel', text?: string, secret = false): boolean {
    const doc = v.doc.uiDocumentId;
    const widget = rec?.w.id ?? '';
    const index = rec?.scope.index;
    let ok = true;
    for (const a of actions) {
      switch (a.do) {
        case 'event': {
          const raw = a.value !== undefined ? v.resolve(a.value, rec?.scope ?? {}) : text;
          const value = raw === undefined || raw === null || typeof raw === 'number' || typeof raw === 'boolean' ? raw : typeof raw === 'string' ? raw.slice(0, 256) : uiValueText(raw).slice(0, 256);
          const hidden = secret && a.value === undefined && typeof value === 'string';
          const carried = hidden && kind !== 'submit' ? { length: (value as string).length } : value !== undefined ? { value: typeof value === 'number' && !Number.isFinite(value) ? null : value } : {};
          if (this.deps.queueEvent({ kind, doc, widget, name: a.name, ...carried, ...(index !== undefined ? { index } : {}), ...(hidden && kind === 'submit' ? { secret: true as const } : {}) }) === false) ok = false;
          break;
        }
        case 'submit': {
          // The named input of the same list item first, else of the document.
          const target = (index !== undefined ? v.findById(a.input, index) : null) ?? v.findById(a.input);
          if (target !== null && target.w.type === 'input') v.submitInput(target);
          break;
        }
        case 'engine':
          this.deps.engineAction(a);
          break;
        case 'show':
        case 'hide':
        case 'toggle':
          this.deps.queueEvent({ kind: a.do, doc: a.doc, widget, name: '' });
          break;
        case 'play':
          v.play(a.tween, a.widget);
          break;
        case 'dialogue': {
          // A dialogue input (choose: the action's value, else the list item's index).
          const idx = a.input === 'choose' ? (a.value ?? index) : undefined;
          if (a.input === 'choose' && idx === undefined) break;
          this.deps.dialogueInput?.({ kind: a.input, ...(idx !== undefined ? { index: idx } : {}) });
          break;
        }
        case 'mode':
          // A game mode switch rides on the next input frame (applied before that step's scripts).
          this.deps.queueEvent({ kind: 'mode', doc, widget, name: '', value: a.mode });
          break;
      }
    }
    return ok;
  }

  /** The pad keyboard open over an input. */
  private readonly osk = new FieldKeyboard<KeyboardField>((on) => {
    // Closed: a bound value that moved while it typed fills the field.
    if (!on) this.dirty = true;
    this.deps.holdPad?.(on);
  });

  private openKeyboard(v: DocView, rec: Rec): void {
    const cls = (name: string): string[] => {
      const c = v.namedClass(name);
      return c === null ? [] : [c];
    };
    this.osk.open({ el: rec.el, w: rec.w, v, rec }, {
      dom: this.dom,
      parent: v.root,
      panelClasses: cls('keyboard'),
      keyClasses: cls('keyboardKey'),
      glyph: (button) => this.deps.padGlyph?.(button) ?? null,
      submit: () => v.submitInput(rec),
      cancel: () => v.cancelInput(rec),
      wrote: () => v.fieldChanged(rec),
    });
  }

  /** The keyboard's field is still there to type into (its document shown and focused, the field usable). */
  private readonly keyboardLive = (o: KeyboardField): boolean => !o.v.leaving && this.focusView() === o.v && o.rec.visible && o.rec.enabled && o.v.alive(o.rec);

  handleEdges(edges: UiEdges): UiEdges {
    // Every edge is the keyboard's while it is open (Start is its done, not a pause).
    if (this.osk.handle(edges, this.keyboardLive)) {
      return { up: false, down: false, left: false, right: false, submit: false, cancel: false, pause: false };
    }
    const v = this.focusView();
    if (v === null) return edges;
    this.refreshStale();
    const out = { ...edges };
    const dir: NavDirection | null = edges.up ? 'up' : edges.down ? 'down' : edges.left ? 'left' : edges.right ? 'right' : null;
    // A direction that leads nowhere in it is left (to the engine's button in a corner of the view).
    if (dir !== null && this.move(v, dir)) out.up = out.down = out.left = out.right = false;
    // A document with nothing to focus leaves the confirm to the shell (a title without a button starts on it).
    if (edges.submit && v.focusables().length > 0) {
      out.submit = false;
      if (v.focus !== null && v.focus.enabled && v.focus.visible) this.activate(v, v.focus);
    }
    if (edges.cancel && v.doc.onCancel !== undefined) {
      out.cancel = false;
      this.runActions(v, null, actionsOf(v.doc.onCancel), 'custom');
    }
    return out;
  }

  /** Move the focus; false when nothing lies that way. */
  private move(v: DocView, dir: NavDirection): boolean {
    const list = v.focusables();
    if (list.length === 0) return false;
    const cur = v.focus !== null ? list.indexOf(v.focus) : -1;
    if (cur < 0) {
      this.setFocus(v, list[0]!, true, true);
      return true;
    }
    const explicit = v.focus!.w.nav?.[dir];
    if (explicit !== undefined) {
      const target = v.findById(explicit, v.focus!.scope.index) ?? v.findById(explicit);
      if (target !== null && list.includes(target)) this.setFocus(v, target, true, true);
      return true;
    }
    const rects = list.map((r) => {
      const b = r.el.getBoundingClientRect?.();
      return b !== undefined && (b.width > 0 || b.height > 0) ? b : null;
    });
    const here = rects[cur];
    const pick = here !== null && here !== undefined ? spatialPick(here, rects, dir, cur) : orderPick(list.length, cur, dir);
    if (pick >= 0) this.setFocus(v, list[pick]!, true, true);
    return pick >= 0;
  }

  /** The focused document's action map becomes the input's active map. */
  private updateMaps(): void {
    const v = this.focusView();
    const map = v?.doc.actionMap ?? null;
    if (map === this.activeMap) return;
    this.activeMap = map;
    this.deps.setActiveMaps?.(map === null ? null : [map]);
  }

  // --- world anchors ----------------------------------------------------------

  updateAnchors(project: UiProjector, { room, first }: AnchorsWithin = {}): void {
    if (this.disposed) return;
    const vp = this.viewport();
    const seen = room ?? roomOfBox(0, 0, vp.width, vp.height);
    for (const v of this.views()) {
      if (v.leaving) continue;
      v.walk((r) => {
        const a = r.w.worldAnchor;
        if (a === undefined || !r.visible) return;
        const target = a.point !== undefined ? { point: a.point, ...(a.offset !== undefined ? { offset: a.offset } : {}) } : r.anchorEntity !== null && r.anchorEntity !== undefined ? { entityId: r.anchorEntity, ...(a.offset !== undefined ? { offset: a.offset } : {}) } : null;
        let state = 'offscreen';
        if (target !== null && first?.(`${v.doc.uiDocumentId} ${r.w.id ?? ''} ${JSON.stringify(target)}`) !== false && project(target, PROJECTED)) {
          state = anchorPlace(seen, PROJECTED[0]! * vp.width, PROJECTED[1]! * vp.height, PROJECTED[2]! > 0, a.clamp === true ? (a.margin ?? 24) : null, PLACED);
          if (state !== 'offscreen') {
            const sc = v.scale;
            setProp(r.el, 'left', `${Math.round(((PLACED[0]! - sc.ox) / sc.s) * 10) / 10}px`);
            setProp(r.el, 'top', `${Math.round(((PLACED[1]! - sc.oy) / sc.s) * 10) / 10}px`);
            if (state === 'clamped') setProp(r.el, '--tl-angle', `${Math.round(PLACED[2]! * 1000) / 1000}rad`);
          }
        }
        if (state !== r.anchorState) {
          r.anchorState = state;
          toggleClass(r.el, 'is-offscreen', state === 'offscreen');
          toggleClass(r.el, 'is-clamped', state === 'clamped');
          r.el.setAttribute?.('data-anchor', state);
        }
      });
    }
  }

  // --- Element rectangles, the pointer hit test, clicks ---------------

  private targetsCache: readonly UiHitTarget[] | null = null;

  /** The widgets of a view that take the pointer (visible), in document order, with their clipped boxes. */
  private readonly pointerRecs = (v: DocView, boxes = false) => pointerRecs(v.top, takesPointer, boxes);

  /** Drag and drop by the pointer, found by the hit list (see ui-drag.ts). */
  readonly drag: UiDrag = new UiDrag({
    sourceAt: (x, y) => dragSpot(this.views(), this.hitTargets(), x, y, 'draggable'),
    targetAt: (x, y) => dragSpot(this.views(), this.hitTargets(), x, y, 'dropTarget'),
    ghost: (spot, x, y) => dragGhost(spot, x, y, this.place().box ?? [0, 0]),
    queue: (e) => this.deps.queueEvent(e),
    viewport: () => this.place().page,
    listenPage: (type, fn) => {
      const page = this.dom as unknown as { addEventListener?(t: string, f: (e: unknown) => void): void; removeEventListener?(t: string, f: (e: unknown) => void): void };
      page.addEventListener?.(type, fn);
      return () => page.removeEventListener?.(type, fn);
    },
  });

  pointer(phase: 'down' | 'move' | 'up', x: number, y: number): void {
    if (this.disposed) return;
    if (phase === 'down') this.drag.press(x, y);
    else if (phase === 'move') this.drag.move(x, y);
    else this.drag.release(x, y);
  }

  elements(max = 64): UiElementObservation[] {
    if (this.disposed) return [];
    this.refreshStale();
    const { box: part, page } = this.place();
    const out: UiElementObservation[] = [];
    for (const v of this.views()) {
      if (v.leaving) continue;
      // A clipped box cuts what it holds: a widget scrolled out of it is not listed.
      walkClipped(v.top, (r, clip, outside) => {
        if (out.length >= max || outside) return;
        const hit = r.w.type === 'button' || r.w.type === 'input';
        if (r.w.id !== undefined || hit) {
          const box = cutBox(cutBox(boxOf(r.el), clip), part);
          if (box !== null) {
            const rect = viewRect(box, page);
            out.push({
              doc: v.doc.uiDocumentId,
              widget: r.w.id ?? '',
              type: r.w.type,
              ...(r.scope.index !== undefined ? { index: r.scope.index } : {}),
              rect,
              ...(hit ? { hit: true as const } : {}),
              ...(!r.enabled ? { disabled: true as const } : {}),
              ...(v.focus === r ? { focused: true as const } : {}),
            });
          }
        }
      });
    }
    return out;
  }

  hitTargets(): readonly UiHitTarget[] {
    if (this.targetsCache !== null) return this.targetsCache;
    if (this.disposed) return [];
    this.refreshStale();
    const { box: part, page } = this.place();
    const out: UiHitTarget[] = [];
    const views = this.views();
    // Topmost first: the screen, then the simulation's documents from the last shown, then the HUD.
    for (let i = views.length - 1; i >= 0; i -= 1) {
      const v = views[i]!;
      if (v.leaving) continue;
      const recs = this.pointerRecs(v, true);
      for (let k = recs.length - 1; k >= 0; k -= 1) {
        const box = cutBox(recs[k]!.box, part);
        if (box !== null) out.push({ key: `${v.source}:${v.doc.uiDocumentId}#${recs[k]!.n}`, rect: viewRect(box, page) });
      }
      // A modal document's backdrop takes every press below it.
      if (v.modal) out.push({ key: `${v.source}:${v.doc.uiDocumentId}#backdrop`, rect: part === null ? [0, 0, 1, 1] : viewRect(part, page) });
    }
    this.targetsCache = out;
    return out;
  }

  click(key: string): boolean {
    if (this.disposed) return false;
    const hash = key.lastIndexOf('#');
    const colon = key.indexOf(':');
    if (hash < 0 || colon < 0) return false;
    const source = key.slice(0, colon);
    const docId = key.slice(colon + 1, hash);
    const v = this.views().find((x) => !x.leaving && x.source === source && x.doc.uiDocumentId === docId);
    if (v === undefined) return false;
    const which = key.slice(hash + 1);
    if (which === 'backdrop') return true;
    const n = Number(which);
    const hit = this.pointerRecs(v).find((r) => r.n === n);
    if (hit === undefined) return false;
    const rec = hit.rec;
    // A drag's end is no click, and a widget that only drags or takes drops has none.
    if (!rec.enabled || !rec.visible || this.drag.swallowsClick() || (rec.w.type !== 'button' && rec.w.type !== 'input')) return true;
    if (rec.w.type === 'input') {
      if (v.wantsFocus) this.setFocus(v, rec, true);
      rec.el.focus?.();
      return true;
    }
    // As a pointer click: the hover takes the focus in a focused document, then the button's click runs.
    if (v.wantsFocus) this.setFocus(v, rec, true);
    this.activate(v, rec);
    return true;
  }

  async fontRules(): Promise<string> {
    return this.assets.fontRules();
  }

  observe(): UiLayerObservation {
    const v = this.focusView();
    const f = v?.focus ?? null;
    return {
      shown: this.sim.filter((x) => !x.leaving).map((x) => x.doc.uiDocumentId),
      screen: this.screenId,
      ...(this.hud.length > 0 ? { hud: this.hud.filter((x) => !x.leaving).map((x) => x.doc.uiDocumentId) } : {}),
      focus: v !== null && f !== null ? { doc: v.doc.uiDocumentId, widget: f.w.id ?? '', ...(f.scope.index !== undefined ? { index: f.scope.index } : {}) } : null,
      actionMap: this.activeMap ?? null,
      ...(this.osk.target !== null ? { keyboard: { doc: this.osk.target.v.doc.uiDocumentId, widget: this.osk.target.w.id ?? '' } } : {}),
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.osk.close();
    this.drag.end();
    this.travel.dispose();
    this.disposed = true;
    for (const v of this.views()) v.dispose();
    this.stopSliceReady?.();
    this.page.slices?.dispose();
    this.sim = [];
    this.hud = [];
    this.screen = null;
    this.root.remove();
    const docLike = this.dom as unknown as { adoptedStyleSheets?: unknown[] };
    if (this.page.baseSheet !== null && Array.isArray(docLike.adoptedStyleSheets)) docLike.adoptedStyleSheets = docLike.adoptedStyleSheets.filter((x) => x !== this.page.baseSheet);
    // The images and font faces are let go (freed once no one else holds them).
    this.assets.dispose();
    if (this.activeMap !== null && this.activeMap !== undefined) this.deps.setActiveMaps?.(null);
  }
}

/** Where a world target was projected (read at once after each projection). */
const PROJECTED: number[] = [0, 0, 0];
const PLACED: number[] = [0, 0, 0];

/** The widgets that take the pointer: buttons, inputs, and what drags or is dropped on. */
const takesPointer = (r: Rec): boolean => r.w.type === 'button' || r.w.type === 'input' || r.w.draggable === true || r.w.dropTarget === true;

/** The widget with `flag` at (x, y) (fractions of the view): the topmost hit, or the nearest of its parents with it. */
function dragSpot(views: readonly DocView[], targets: readonly UiHitTarget[], x: number, y: number, flag: 'draggable' | 'dropTarget'): DragSpot | null {
  const key = hitUiTargets(targets, x, y)?.key ?? '#';
  const hash = key.lastIndexOf('#');
  const v = views.find((d) => !d.leaving && `${d.source}:${d.doc.uiDocumentId}` === key.slice(0, hash));
  let r: Rec | undefined = v === undefined ? undefined : pointerRecs(v.top, takesPointer, false).find((p) => String(p.n) === key.slice(hash + 1))?.rec;
  while (r !== undefined && r.w[flag] !== true) r = r.parent;
  if (v === undefined || r === undefined || r.w.id === undefined) return null;
  const rec = r;
  return { view: v, doc: v.doc.uiDocumentId, widget: rec.w.id!, ...(rec.scope.index !== undefined ? { index: rec.scope.index } : {}), rec, usable: () => !v.leaving && rec.visible && rec.enabled && v.alive(rec) };
}

/** A copy of the dragged widget in its document's box, taking no pointer, held where it was grabbed (`[left, top]`: the layer's place on the page). */
function dragGhost(spot: DragSpot, x: number, y: number, [left, top]: readonly number[]): DragGhost | null {
  const v = spot.view as DocView;
  const el = (spot.rec as Rec).el as UiNode & { cloneNode?(deep: boolean): UiNode };
  const b = el.getBoundingClientRect?.();
  const ghost = el.cloneNode?.(true);
  if (ghost === undefined || b === undefined) return null;
  ghost.removeAttribute?.('data-widget');
  toggleClass(ghost, 'tl-ui-ghost', true);
  const sc = v.scale;
  // Its own placement goes: it sits over the document where the pointer holds it.
  setProps(ghost, [['position', 'absolute'], ['pointer-events', 'none'], ['width', `${b.width / sc.s}px`], ['height', `${b.height / sc.s}px`]]);
  v.content.appendChild(ghost);
  const at = (n: number): string => `${Math.round(n * 10) / 10}px`;
  return {
    move: (px, py) => setProps(ghost, [['left', at((px - left! - (x - b.left) - sc.ox) / sc.s)], ['top', at((py - top! - (y - b.top) - sc.oy) / sc.s)]]),
    remove: () => ghost.remove(),
  };
}

/** Names each layer's holder apart (a Play page and an editor preview may each have one). */
let layerSerial = 0;
function nextLayer(): number {
  layerSerial += 1;
  return layerSerial;
}

/** A view of `viewport` CSS px (default: the window's) at the page's device pixel ratio. */
export function pageUiView(viewport?: { width: number; height: number }): UiView {
  const g = globalThis as { innerWidth?: number; innerHeight?: number; devicePixelRatio?: number };
  const width = viewport?.width ?? g.innerWidth ?? UI_DEFAULT_VIEW.width;
  const height = viewport?.height ?? g.innerHeight ?? UI_DEFAULT_VIEW.height;
  const ratio = typeof g.devicePixelRatio === 'number' && g.devicePixelRatio > 0 ? g.devicePixelRatio : 1;
  return uiViewOf(Math.max(1, width), Math.max(1, height), Math.max(0.25, Math.min(16, ratio))) ?? UI_DEFAULT_VIEW;
}

/** Create the project UI layer (see the module comment). */
export function createUiLayer(deps: UiLayerDeps): UiLayer {
  return new LayerImpl(deps);
}
