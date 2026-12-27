/**
 * The pictures of a split screen: one for each player at the machine, each through that player's own camera, together on
 * the page and drawn in one frame.
 *
 * The page has one scene adapter, and the scene is there once: what there is to see is made, lit and animated for all
 * players together. The first player's picture is the adapter's own, on the game's canvas. Each further view of the
 * simulation (its player joined) is one more picture of that scene (`SceneAdapter.addPicture`) on a canvas of its own,
 * laid out by picture-stage.ts, or by joining-stage.ts where the pictures are one while the players are together. A
 * picture that comes in a running game has its part of the screen once all there is to see in it is there; the others go
 * on until then.
 *
 * One shot for everybody (players who are together on a screen that joins; a cutscene's camera, a room's fixed one: every
 * player looks through the same) is drawn once, over the whole screen, by the first picture. The others rest.
 */
import { DEFAULT_VIEW_ID, type ResolvedPlayerScreen } from '@thirdlight/project-model';
import type { GameView, Runtime } from '@thirdlight/runtime';
import { createFrameCapture, type FurtherPicture, type SceneAdapter } from '@thirdlight/three-adapter';

import { inOutline } from './anchor-room';
import type { HostRenderAdapter, PicturePart } from './host-types';
import { JoiningStage } from './joining-stage';
import { PictureStage, type ScreenSplit, type ScreenStage, type StagePicture } from './picture-stage';
import { firstView, furtherView } from './picture-views';

export interface PagePicturesOptions {
  readonly runtime: Runtime;
  readonly canvas: HTMLCanvasElement;
  readonly screen: ResolvedPlayerScreen;
  /** The page's scene adapter: on this canvas, of the game as the first player's picture reads it. */
  readonly make: (canvas: HTMLCanvasElement, runtime: Runtime) => SceneAdapter;
  readonly onProblem?: (code: string, message: string) => void;
}

/** The page's scene adapter, which says too whose part of the page each picture has. */
type PageAdapter = Omit<SceneAdapter, 'projectToScreen'> & Pick<HostRenderAdapter, 'projectToScreen' | 'pictureParts'>;

/** The page's scene adapter: with one picture, or with those of a split screen. */
export function pagePictures(o: PagePicturesOptions): PageAdapter {
  return o.screen.mode !== 'shared' && o.runtime.players !== undefined ? new SplitScreen(o).adapter : o.make(o.canvas, o.runtime);
}

interface Picture extends StagePicture {
  readonly view: string;
  readonly drawn: FurtherPicture;
  placed: boolean;
  warm: boolean;
  /** Everybody looks at the first picture: this one is not drawn. */
  rests: boolean;
  /** It was drawn with all there is to see in it: from then on it may rest. */
  made: boolean;
  /** The frames it had been drawn in when it last rested, and when it was first drawn (ms). */
  rested: number;
  drawnAt: number | null;
}

/** After so many frames a picture that rested has all in it that comes a frame or two late: the next one is seen. */
const WARM_FRAMES = 2;

/** How long after its first frame a picture may wait for what else there is to see in it (the ground round its player; ms). */
const SETTLE_WAIT_MS = 6000;

type FrameResult = ReturnType<SceneAdapter['renderFrame']>;
type Lighting = ReturnType<NonNullable<SceneAdapter['lightingState']>>;
type Eye = ReturnType<NonNullable<SceneAdapter['underwaterEye']>>;

class SplitScreen {
  /** What the page has: the scene's adapter, answering for all of its pictures. */
  readonly adapter: PageAdapter;
  /** Its own answers: the first picture's. */
  private readonly first: SceneAdapter;
  private readonly stage: ScreenStage;
  /** The further pictures, in the order of the views. */
  private pictures: Picture[] = [];
  private seats: readonly GameView[] | null = null;
  /** The first picture was drawn. */
  private begun = false;
  /** This renderer draws one picture only. */
  private refused = false;
  /** The players' parts of the page, as made for what the stage shows. */
  private listed: { readonly shown: unknown; readonly parts: readonly PicturePart[] } = { shown: null, parts: [] };
  /** How the screen is split where the simulation says it (null: a picture each, unless all of them are the same). */
  private readonly told: (() => ScreenSplit) | null;

  constructor(private readonly o: PagePicturesOptions) {
    const joins = o.screen.mode === 'dynamic';
    this.told = joins ? () => splitOf(o.runtime) : null;
    this.stage = joins ? new JoiningStage(o.canvas, o.screen) : new PictureStage(o.canvas, o.screen);
    const a = o.make(o.canvas, firstView(o.runtime, () => this.stage.aimOf(o.canvas)));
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
    const captured = (): ReturnType<typeof createFrameCapture> => {
      const sheet = this.o.canvas.ownerDocument.createElement('canvas');
      return createFrameCapture({ canvas: sheet, drawFrame: () => this.drawOn(sheet), skipped: () => !this.begun && first.frameSkipped?.() === true, gpuCheck: () => first.captureCheck?.() ?? null });
    };
    return {
      renderFrame: (force) => this.frame(force === true),
      captureScreenshot: (maxWidth) => (this.beside.length === 0 ? first.captureScreenshot(maxWidth) : captured().captureScreenshot(maxWidth)),
      captureThumbnail: (...of) => (this.beside.length === 0 ? first.captureThumbnail(...of) : captured().captureThumbnail(...of)),
      underwaterEye: () => hearingBest([first.underwaterEye?.() ?? null, ...this.beside.filter((p) => !p.rests).map((p) => p.drawn.underwaterEye())]),
      // (Shot for everybody, they all look at the first one's.)
      projectToScreen: (target, out, view) => {
        const at = view === undefined || stage.shown.length < 2 ? 0 : (this.parts()?.findIndex((p) => p.view === view) ?? -1);
        const drawn = at === 0 ? first.projectToScreen : this.pictures.find((p) => at > 0 && p.view === view)?.drawn.projectToScreen;
        if (drawn?.(target, out) !== true) return false;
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

  private frame(force: boolean): FrameResult {
    this.follow();
    const split = this.told?.() ?? { open: this.oneShot() ? 0 : 1, turn: 0 };
    for (const p of this.pictures) {
      p.rests = split.open === 0 && p.made;
      p.drawn.rest(p.rests);
      p.drawn.exposeNear(1 - split.open);
      if (p.rests) p.rested = p.drawn.frames;
      p.warm = p.drawn.frames - p.rested >= WARM_FRAMES;
    }
    // Laid out before all of them are drawn, so each is drawn as large as its part is from this frame on.
    this.stage.layOut(this.pictures, split);
    const r = this.first.renderFrame(force);
    if (r.ok && this.first.frameSkipped?.() !== true) this.begun = true;
    for (const p of this.pictures) this.wait(p);
    return r;
  }

  /** One that was not seen yet: all there is to see in it is there, or has been waited for long enough. */
  private wait(p: Picture): void {
    if (p.drawn.refused && !this.refused) {
      this.refused = true;
      this.o.onProblem?.('split_screen_unavailable', "the players' own pictures cannot be drawn here (several need WebGPU), so the screen shows the first player's");
    }
    if (p.made || p.drawn.frames === 0) return;
    p.drawnAt ??= performance.now();
    if (settled(this.first.lightingState?.()) || performance.now() - p.drawnAt > SETTLE_WAIT_MS) p.made = p.placed = true;
  }

  /** The pictures of the players' views as the simulation has them now. */
  private follow(): void {
    const seats = this.o.runtime.players!.views();
    if (seats === this.seats && !(this.refused && this.pictures.length > 0)) return;
    this.seats = seats;
    const views = this.refused ? [] : seats.map((s) => s.id).filter((id) => id !== DEFAULT_VIEW_ID);
    for (const p of this.pictures) if (!views.includes(p.view)) this.end(p);
    this.pictures = views.map((view) => this.pictures.find((p) => p.view === view) ?? this.begin(view));
  }

  private begin(view: string): Picture {
    const canvas = this.stage.add();
    const drawn = this.first.addPicture!(canvas, furtherView(this.o.runtime, view, () => this.stage.aimOf(canvas)));
    // The parts are the players' from the start; one that comes into a game that goes on has its own once it can be seen.
    return { view, canvas, drawn, placed: !this.begun, warm: false, rests: false, made: false, rested: 0, drawnAt: null };
  }

  private end(p: Picture): void {
    p.drawn.remove();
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

/** Whose eye decides how muffled the one sound for everybody is: one out of every fluid, else the one in the clearest. */
function hearingBest(eyes: readonly Eye[]): Eye {
  const under = eyes.filter((e) => e?.inside === true);
  if (under.length < eyes.length) return eyes.find((e) => e?.inside === false) ?? null;
  return under.reduce((a, b) => (b!.muffle < a!.muffle ? b : a));
}
