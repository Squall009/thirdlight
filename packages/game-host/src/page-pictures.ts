/**
 * The pictures of a split screen: one for each player at the machine, each through that player's own camera, together on
 * the page and drawn in one frame.
 *
 * The page's scene adapter draws the first player's, on the game's own canvas. It has the renderer, and everything else
 * on the page asks it. Each further view of the simulation (its player joined) gets an adapter of its own, which reads
 * the same game (picture-feeds.ts), draws with that renderer on a canvas of its own (laid out by picture-stage.ts, or by
 * joining-stage.ts where the pictures are one while the players are together), and goes with its player. A picture that comes in a running game is made while the others go on, and has its part of the screen
 * from its first frame.
 *
 * To the page all of them are one adapter: what it is told every picture hears, and what it is asked (is the scene
 * ready, what did the frame draw, a screenshot) is answered for all.
 *
 * One shot for everybody (players who are together on a screen that joins; a cutscene's camera, a room's fixed one: every
 * player looks through the same) is drawn once, over the whole screen, by the first picture. The others rest: they go
 * along with the game now and then without drawing, so each is all there when the players part again.
 */
import { DEFAULT_VIEW_ID, type ResolvedPlayerScreen } from '@thirdlight/project-model';
import { PROGRAMS_STATES, type GameView, type ProgramsState, type Runtime } from '@thirdlight/runtime';
import { frameArbiter } from '@thirdlight/shared';
import { createFrameCapture, type RendererHandle, type SceneAdapter } from '@thirdlight/three-adapter';

import { inOutline } from './anchor-room';
import type { HostRenderAdapter, PicturePart } from './host-types';
import { JoiningStage } from './joining-stage';
import { askedOf, PictureFeeds } from './picture-feeds';
import { PictureStage, type ScreenSplit, type ScreenStage, type StagePicture } from './picture-stage';

/** How a further picture is drawn beside the first. */
export interface FurtherPicture {
  readonly view: string;
  /** The first picture's renderer (`renderer.shared`) and the scale it is drawn at (`render.follow`). */
  readonly shared: () => RendererHandle | null;
  readonly follow: () => number;
  /** Told after each of its frames (`onFrameDrawn`). */
  readonly drawn: () => void;
}

export interface PagePicturesOptions {
  readonly runtime: Runtime;
  readonly canvas: HTMLCanvasElement;
  readonly screen: ResolvedPlayerScreen;
  /** A picture's scene adapter: on this canvas, of the game as the picture reads it (`further` null: the first player's). */
  readonly make: (canvas: HTMLCanvasElement, runtime: Runtime, further: FurtherPicture | null) => SceneAdapter;
  readonly onProblem?: (code: string, message: string) => void;
}

/** The page's scene adapter, which says too whose part of the page each picture has. */
type PageAdapter = Omit<SceneAdapter, 'projectToScreen'> & Pick<HostRenderAdapter, 'projectToScreen' | 'pictureParts'>;

/** The page's scene adapter: of one picture, or of all of a split screen. */
export function pagePictures(o: PagePicturesOptions): PageAdapter {
  return o.screen.mode !== 'shared' && o.runtime.players !== undefined ? new SplitScreen(o).adapter : o.make(o.canvas, o.runtime, null);
}

interface Picture extends StagePicture {
  readonly view: string;
  readonly adapter: SceneAdapter;
  readonly close: () => void;
  placed: boolean;
  warm: boolean;
  /** Everybody looks at the first picture: this one is not drawn. */
  rests: boolean;
  /** It was drawn once with all there is to see in it: from then on it may rest. */
  made: boolean;
  /** The frames it drew since it last rested, and when it drew its first ever (ms). */
  frames: number;
  drawnAt: number | null;
  level: string | null;
}

/** After so many frames a picture that rested has all in it that comes a frame or two late. */
const WARM_FRAMES = 3;
/** One that rests goes along with the game in one frame of so many. */
const KEPT_EVERY = 8;

/** How long after its first frame a picture may wait for what else there is to see in it (the ground round its player; ms). */
const SETTLE_WAIT_MS = 6000;

type FrameResult = ReturnType<SceneAdapter['renderFrame']>;
type Lighting = ReturnType<NonNullable<SceneAdapter['lightingState']>>;
type Eye = ReturnType<NonNullable<SceneAdapter['underwaterEye']>>;

class SplitScreen {
  /** What the page has: the first picture's adapter, answering for all. */
  readonly adapter: PageAdapter;
  /** The first picture's own answers. */
  private readonly first: SceneAdapter;
  private readonly stage: ScreenStage;
  private readonly feeds: PictureFeeds;
  /** The further pictures, in the order of the views. */
  private pictures: Picture[] = [];
  private seats: readonly GameView[] | null = null;
  /** The first picture was drawn. */
  private begun = false;
  /** This renderer draws one picture only. */
  private refused = false;
  /** The page's frames with further pictures. */
  private frames = 0;
  /** What the page told its adapter that stands: a picture that comes later is told it too. */
  private readonly stands = new Map<string, (a: SceneAdapter) => void>();
  /** The render settings of each layer, all that were set. */
  private readonly settings = new Map<string, object>();
  /** The players' parts of the page, as made for what the stage shows. */
  private listed: { readonly shown: unknown; readonly parts: readonly PicturePart[] } = { shown: null, parts: [] };
  /** How the screen is split where the simulation says it (null: a picture each, unless all of them are the same). */
  private readonly told: (() => ScreenSplit) | null;

  constructor(private readonly o: PagePicturesOptions) {
    const joins = o.screen.mode === 'dynamic';
    this.told = joins ? () => splitOf(o.runtime) : null;
    this.stage = joins ? new JoiningStage(o.canvas, o.screen) : new PictureStage(o.canvas, o.screen);
    this.feeds = new PictureFeeds(o.runtime);
    const a = o.make(o.canvas, this.feeds.open({ aim: () => this.stage.aimOf(o.canvas) }).runtime, null);
    this.first = { ...a };
    this.adapter = Object.assign(a, this.answers());
  }

  /** The pictures seen now but the first player's. */
  private get beside(): readonly Picture[] {
    return this.pictures.filter((p) => p.placed);
  }

  /** Whose part of the page is where, as the frame drew it. */
  private parts(): readonly PicturePart[] | null {
    const { shown } = this.stage;
    if (this.refused) return null;
    if (shown === this.listed.shown) return this.listed.parts;
    const views = [DEFAULT_VIEW_ID, ...this.beside.map((p) => p.view)];
    const all = this.stage.partsFor(views.length);
    this.listed = { shown, parts: views.map((view, i) => ({ view, part: all[i]!, shown: shown[i]?.part ?? null, ...(shown[i]?.cut !== undefined ? { cut: shown[i].cut } : {}) })) };
    return this.listed.parts;
  }

  private answers(): Partial<PageAdapter> {
    const { first, stage } = this;
    const all = <T>(ask: (a: SceneAdapter) => T | undefined): T[] => [first, ...this.beside.filter((p) => !p.rests).map((p) => p.adapter)].map(ask).filter((x) => x !== undefined);
    const captured = (): ReturnType<typeof createFrameCapture> => {
      const sheet = this.o.canvas.ownerDocument.createElement('canvas');
      return createFrameCapture({ canvas: sheet, drawFrame: () => this.drawOn(sheet), skipped: () => !this.begun && first.frameSkipped?.() === true, gpuCheck: () => first.captureCheck?.() ?? null });
    };
    return {
      renderFrame: (force) => this.frame(force === true),
      captureScreenshot: (maxWidth) => (this.beside.length === 0 ? first.captureScreenshot(maxWidth) : captured().captureScreenshot(maxWidth)),
      captureThumbnail: (...of) => (this.beside.length === 0 ? first.captureThumbnail(...of) : captured().captureThumbnail(...of)),
      setRenderSettings: (settings, layer) => {
        const key = `render ${layer ?? ''}`;
        const merged = { ...(this.settings.get(key) ?? {}), ...settings };
        this.settings.set(key, merged);
        this.tell(key, (a) => a.setRenderSettings?.(merged, layer));
      },
      setTextureMemory: (scale) => this.tell('memory', (a) => a.setTextureMemory?.(scale)),
      scenesReady: (ready) => this.tell('ready', (a) => a.scenesReady?.(ready)),
      lightingState: () => together(all((a) => a.lightingState?.())),
      presentedSceneRevision: () => Math.min(...all((a) => a.presentedSceneRevision?.())),
      frameStats: () => {
        const own = first.frameStats!();
        const { frame } = own;
        return frame === undefined ? own : { ...own, frame: summed(all((a) => a.frameStats?.().frame)) };
      },
      lastFrame: () => ({ ...first.lastFrame!(), ...summed(all((a) => a.lastFrame?.())) }),
      underwaterEye: () => hearingBest(all((a) => a.underwaterEye?.() ?? null)),
      prepareScene: (...of) => {
        const made = [first, ...this.pictures.map((p) => p.adapter)].map((a) => a.prepareScene!(...of));
        return { ready: Promise.all(made.map((m) => m.ready)).then(() => undefined), release: () => made.forEach((m) => m.release()) };
      },
      // (Shot for everybody, they all look at the first one's.)
      projectToScreen: (target, out, view) => {
        const at = view === undefined || stage.shown.length < 2 ? 0 : (this.parts()?.findIndex((p) => p.view === view) ?? -1);
        const drawn = at === 0 ? first : this.pictures.find((p) => at > 0 && p.view === view)?.adapter;
        if (drawn === undefined || !drawn.projectToScreen!(target, out)) return false;
        const picture = stage.shown[at];
        const [x, y] = [out[0]!, out[1]!];
        // (One that is as large as the page has its places on it already.)
        const seen = picture?.cut === undefined ? x >= 0 && x <= 1 && y >= 0 && y <= 1 : inOutline(picture.cut.outline, x * stage.width, y * stage.height);
        out[3] = seen && out[2]! > 0 ? 1 : 0;
        if (picture === undefined || picture.cut !== undefined) return true;
        const { part } = picture;
        out[0] = (part.left + x * part.width) / stage.width;
        out[1] = (part.top + y * part.height) / stage.height;
        return true;
      },
      pictureParts: () => this.parts(),
      dispose: () => {
        for (const p of this.pictures) this.end(p);
        this.pictures = [];
        stage.dispose();
        return first.dispose();
      },
    };
  }

  /** Tell every picture, and those that come later. */
  private tell(what: string, to: (a: SceneAdapter) => void): void {
    this.stands.set(what, to);
    to(this.first);
    for (const p of this.pictures) to(p.adapter);
  }

  private frame(force: boolean): FrameResult {
    this.follow();
    const split = this.told?.() ?? { open: this.oneShot() ? 0 : 1, turn: 0 };
    if (this.pictures.length === 0) {
      this.stage.layOut(this.pictures, split);
      return this.drawFirst(force);
    }
    return frameArbiter.pictures(performance.now(), () => {
      const whole = split.open === 0;
      this.frames += 1;
      this.stage.layOut(this.pictures, split);
      let failed: FrameResult | null = null;
      this.pictures.forEach((p, i) => {
        p.rests = whole && p.made;
        if (p.rests) {
          this.rest(p, i);
          return;
        }
        p.adapter.exposeNear?.(this.first.adaptedExposure?.() ?? null, 1 - split.open);
        const r = this.drawBeside(p, force);
        if (!r.ok) failed ??= r;
      });
      if (this.refused) this.follow();
      this.stage.layOut(this.pictures, split);
      // Last, as what is measured of the frame is measured with this one's.
      const r = this.drawFirst(force);
      return r.ok && failed !== null ? failed : r;
    });
  }

  private drawFirst(force: boolean): FrameResult {
    const r = this.first.renderFrame(force);
    if (r.ok && this.first.frameSkipped?.() !== true) this.begun = true;
    return r;
  }

  /** The quality level is the page's, whoever chose it (its device, a player, the game). */
  private levelled(p: Picture): SceneAdapter {
    const level = this.first.qualityLevel?.() ?? null;
    if (level !== p.level) {
      p.level = level;
      p.adapter.setQuality?.(level as never);
    }
    return p.adapter;
  }

  /** Nobody sees the `nth` further picture now (they take turns in going along). */
  private rest(p: Picture, nth: number): void {
    p.frames = 0;
    p.warm = false;
    if ((this.frames + nth) % KEPT_EVERY === 0) this.levelled(p).keepUp?.(this.first.adaptedExposure?.() ?? null);
  }

  private drawBeside(p: Picture, force: boolean): FrameResult {
    const adapter = this.levelled(p);
    const r = adapter.renderFrame(force);
    if (!r.ok && r.error.code === 'render_unsupported') {
      this.refused = true;
      this.o.onProblem?.('split_screen_unavailable', `the players' own pictures cannot be drawn here, so the screen shows the first player's: ${r.error.message}`);
      return { ok: true };
    }
    p.warm = p.frames >= WARM_FRAMES;
    if (p.made || p.frames === 0) return r;
    p.drawnAt ??= performance.now();
    if (settled(adapter.lightingState?.()) || performance.now() - p.drawnAt > SETTLE_WAIT_MS) p.made = p.placed = true;
    return r;
  }

  /** The pictures of the players' views as the simulation has them now. */
  private follow(): void {
    const seats = this.o.runtime.players!.views();
    if (seats === this.seats && !this.refused) return;
    this.seats = seats;
    const views = this.refused ? [] : seats.map((s) => s.id).filter((id) => id !== DEFAULT_VIEW_ID);
    for (const p of this.pictures) if (!views.includes(p.view)) this.end(p);
    this.pictures = views.map((view) => this.pictures.find((p) => p.view === view) ?? this.begin(view));
  }

  private begin(view: string): Picture {
    const canvas = this.stage.add();
    const feed = this.feeds.open({ view, aim: () => this.stage.aimOf(canvas) }, askedOf(() => this.first));
    const adapter = this.o.make(canvas, feed.runtime, {
      view,
      shared: () => this.first.rendererHandle?.() ?? null,
      follow: () => this.first.renderScale?.() ?? 1,
      drawn: () => void (picture.frames += 1),
    });
    // The parts are the players' from the start; one that comes into a game that goes on has its own once it can be seen.
    const picture: Picture = { view, canvas, adapter, close: feed.close, placed: !this.begun, warm: false, rests: false, made: false, frames: 0, drawnAt: null, level: null };
    for (const tell of this.stands.values()) tell(adapter);
    return picture;
  }

  private end(p: Picture): void {
    p.close();
    p.adapter.dispose();
    this.stage.remove(p.canvas);
  }

  /** Whether every player looks through the same camera from the same place now. */
  private oneShot(): boolean {
    const { runtime } = this.o;
    const own = shotOf(runtime, DEFAULT_VIEW_ID);
    return own !== null && this.pictures.every((p) => shotOf(runtime, p.view) === own);
  }

  /** The whole screen as it is now, drawn in one go (a capture reads it back in the same task). */
  private drawOn(sheet: HTMLCanvasElement): FrameResult {
    const r = this.frame(true);
    if (!r.ok) return r;
    const { shown, width, height } = this.stage;
    const { canvas, part, cut } = shown[0]!;
    const k = canvas.width / (cut === undefined ? part.width : width);
    sheet.width = Math.round(width * k);
    sheet.height = Math.round(height * k);
    const g = sheet.getContext('2d');
    if (g !== null) this.stage.paint(g, k);
    return r;
  }
}

/** How far the simulation has the screen split now, and which way the line lies. */
function splitOf(rt: Runtime): ScreenSplit {
  const lens = rt.readCameraView?.([0, 0, 0], [0, 0, 0, 1]) ?? null;
  return { open: lens?.open ?? 0, turn: lens?.turn ?? 0 };
}

/** The shot a view shows, as a key that is the same for the same (null: none, or one with something that is this player's alone in it). */
function shotOf(rt: Runtime, view: string): string | null {
  const v = rt.cameraView?.(view) ?? null;
  if (v === null || v.live === null || v.blend !== null || (v.held?.length ?? 0) > 0 || (v.leftOut?.length ?? 0) > 0) return null;
  const at = [...v.position, ...v.rotation, v.fovY, v.near, v.far, v.letterbox].map((x) => x.toFixed(4));
  return [v.live, ...at, ...[...(rt.hiddenEntities?.(view) ?? [])].sort()].join(' ');
}

/** Whether a picture has all there is to see in it. */
const settled = (l: Lighting | undefined): boolean => l === undefined || ((l.nearSettled ?? true) && l.programs !== 'waiting');

/** The lighting of all the pictures: settled when each of them is. */
function together(of: readonly Lighting[]): Lighting {
  const programs = Math.max(...of.map((l) => PROGRAMS_STATES.indexOf(l.programs ?? 'settled')));
  return { ...of[0]!, settled: of.every((l) => l.settled), nearSettled: of.every((l) => l.nearSettled ?? true), programs: PROGRAMS_STATES[programs] as ProgramsState };
}

/** Whose eye decides how muffled the one sound for everybody is: one out of every fluid, else the one in the clearest. */
function hearingBest(eyes: readonly Eye[]): Eye {
  const under = eyes.filter((e) => e?.inside === true);
  if (under.length < eyes.length) return eyes.find((e) => e?.inside === false) ?? null;
  return under.reduce((a, b) => (b!.muffle < a!.muffle ? b : a));
}

function summed(of: readonly { readonly drawCalls: number; readonly triangles: number }[]): { drawCalls: number; triangles: number } {
  let [drawCalls, triangles] = [0, 0];
  for (const f of of) {
    drawCalls += f.drawCalls;
    triangles += f.triangles;
  }
  return { drawCalls, triangles };
}
