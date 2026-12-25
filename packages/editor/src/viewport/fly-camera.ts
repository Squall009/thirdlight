/**
 * Flying the Scene view's camera while the right button is held: the pointer
 * turns the view where it stands (a side view it slides along its plane); W,
 * A, S and D move it the way it looks, E and Q up and down, Shift faster; the
 * wheel sets the speed. The point the view orbits goes along ahead of it, so
 * a left drag afterwards turns around what is in front. A right press that
 * neither moved the view nor flew is a click.
 *
 * While the button is held the flight's keys are its own: the tools' W, E
 * and R, or a field that has the keyboard, do not get them.
 *
 * Browser-only (DOM events).
 */
import { CLICK_SLOP_PX } from './tool-input';
import type { ViewPose } from './view-framing';

/** Degrees the view turns for each pixel the pointer moves. */
const TURN_DEG_PER_PX = 0.2;
/** The steepest look up or down (degrees): straight up and down have no heading. */
const PITCH_MAX_DEG = 89;
/** How much faster Shift flies. */
const FAST = 4;
/** What one notch of the wheel multiplies the speed by, and a notch in pixels and in lines (as the browser counts it). */
const SPEED_STEP = 1.25;
const NOTCH = { px: 100, lines: 3 } as const;
/** How long after the release a menu event is still the flight's (ms): on Windows it follows, over whatever the pointer has reached by then. */
const MENU_AFTER_MS = 100;
/** The longest frame that moves the view (seconds): after a stall it goes on from where it was instead of jumping. */
const FRAME_MAX_S = 0.1;

/** The speeds of a flight (metres per second): from inside a dollhouse to across a world of kilometres. */
export const FLY_SPEED = { min: 0.25, max: 500, default: 10 } as const;

type Vec3 = readonly [number, number, number];

/** Along the view, to its right and up: what each key adds. By place on the keyboard, whatever letter is printed there. */
const DIRECTIONS: Readonly<Record<string, Vec3>> = {
  KeyW: [1, 0, 0],
  KeyS: [-1, 0, 0],
  KeyD: [0, 1, 0],
  KeyA: [0, -1, 0],
  KeyE: [0, 0, 1],
  KeyQ: [0, 0, -1],
};

/** The view turned where it stands by a pointer's move (pixels right and down). */
export function turnedView(pose: ViewPose, dx: number, dy: number): ViewPose {
  const [px, py, pz] = pose.position;
  const d = [pose.target[0] - px, pose.target[1] - py, pose.target[2] - pz] as const;
  const length = Math.hypot(...d);
  if (length === 0) return pose;
  const rad = Math.PI / 180;
  const yaw = Math.atan2(d[0], d[2]) - dx * TURN_DEG_PER_PX * rad;
  const steepest = PITCH_MAX_DEG * rad;
  const pitch = Math.min(steepest, Math.max(-steepest, Math.asin(d[1] / length) - dy * TURN_DEG_PER_PX * rad));
  const flat = Math.cos(pitch) * length;
  return { position: pose.position, target: [px + Math.sin(yaw) * flat, py + Math.sin(pitch) * length, pz + Math.cos(yaw) * flat] };
}

/** The view slid under a pointer's move (pixels right and down, `step` metres each): what it shows goes along with the pointer. */
export function slidView(pose: ViewPose, dx: number, dy: number, step: number): ViewPose {
  const { position: p, target: t } = pose;
  const [x, z] = [t[0] - p[0], t[2] - p[2]];
  const flat = Math.hypot(x, z) || 1;
  const by = (from: Vec3): Vec3 => [from[0] + (z / flat) * dx * step, from[1] + dy * step, from[2] - (x / flat) * dx * step];
  return { position: by(p), target: by(t) };
}

/** The view moved `metres` the way the held keys say (opposite keys cancel, two at once are no faster than one). */
export function flownView(pose: ViewPose, held: Iterable<string>, metres: number): ViewPose {
  let [along, right, up] = [0, 0, 0];
  for (const key of held) {
    const d = DIRECTIONS[key];
    if (d === undefined) continue;
    along += d[0];
    right += d[1];
    up += d[2];
  }
  const { position: p, target: t } = pose;
  const look = [t[0] - p[0], t[1] - p[1], t[2] - p[2]] as const;
  const length = Math.hypot(...look) || 1;
  const flat = Math.hypot(look[0], look[2]) || 1;
  const v = [(along * look[0]) / length - (right * look[2]) / flat, (along * look[1]) / length + up, (along * look[2]) / length + (right * look[0]) / flat] as const;
  const speed = Math.hypot(...v);
  if (speed < 1e-9) return pose;
  const by = (from: Vec3): Vec3 => [from[0] + (v[0] / speed) * metres, from[1] + (v[1] / speed) * metres, from[2] + (v[2] / speed) * metres];
  return { position: by(p), target: by(t) };
}

export interface FlyCameraHost {
  readonly canvas: () => HTMLElement;
  /** Whether the right button flies now (the world map drags with it). */
  readonly allowed: () => boolean;
  readonly pose: () => ViewPose;
  readonly setPose: (pose: ViewPose) => void;
  /** Metres a pixel's drag slides a side view, which a turn would spoil (null: the view is none, and turns). */
  readonly slides: () => number | null;
  /** The speed it starts with, and where a change of it is kept. */
  readonly speed: { read(): number; write(metresPerSecond: number): void };
  /** What the view says while it flies (null: the flight ended). */
  readonly say: (text: string | null) => void;
}

/** The page's events and frames a flight listens to. */
export interface FlyCameraPage {
  addEventListener(type: string, listener: (e: never) => void, options?: { capture: boolean }): void;
  removeEventListener(type: string, listener: (e: never) => void, options?: { capture: boolean }): void;
  requestAnimationFrame(run: (now: number) => void): number;
  setTimeout(run: () => void, ms: number): unknown;
}

export class FlyCamera {
  /** Where the pointer was last, and whether the press has moved the view (null: the button is up). */
  private press: { x: number; y: number; flew: boolean } | null = null;
  private readonly held = new Set<string>();
  private fast = false;
  /** A frame that moves the view is asked for. */
  private moving = false;
  /** The time of the last frame that moved it (null: none since it stood). */
  private movedAt: number | null = null;

  constructor(
    private readonly host: FlyCameraHost,
    private readonly page: FlyCameraPage = window as unknown as FlyCameraPage,
  ) {}

  /** The right button goes down; true when the flight has the pointer from here on. */
  pointerDown(e: PointerEvent): boolean {
    if (e.button !== 2 || this.press !== null || !this.host.allowed()) return false;
    this.press = { x: e.clientX, y: e.clientY, flew: false };
    this.fast = e.shiftKey;
    this.host.canvas().setPointerCapture(e.pointerId);
    this.page.addEventListener('keydown', this.onKeyDown, { capture: true });
    this.page.addEventListener('keyup', this.onKeyUp, { capture: true });
    this.page.addEventListener('contextmenu', this.onContextMenu, { capture: true });
    this.page.addEventListener('blur', this.end);
    return true;
  }

  /** The pointer moves; true while the flight has it. */
  pointerMove(e: PointerEvent): boolean {
    const press = this.press;
    if (press === null) return false;
    // With another button held as well, letting the right one go is a move.
    if ((e.buttons & 2) === 0) {
      this.end();
      return true;
    }
    const [dx, dy] = [e.clientX - press.x, e.clientY - press.y];
    if (!press.flew && Math.hypot(dx, dy) <= CLICK_SLOP_PX) return true;
    // The first pixels only tell a drag from a click.
    if (press.flew) {
      const step = this.host.slides();
      this.host.setPose(step === null ? turnedView(this.host.pose(), dx, dy) : slidView(this.host.pose(), dx, dy, step));
    }
    press.x = e.clientX;
    press.y = e.clientY;
    this.flying();
    return true;
  }

  /** The button goes up: 'click' when the press did not move the view, 'flown' when it did, null when it was no flight's. */
  pointerUp(): 'click' | 'flown' | null {
    const press = this.press;
    if (press === null) return null;
    this.end();
    return press.flew ? 'flown' : 'click';
  }

  /** The wheel turns; true when it set the flight's speed. */
  wheel(e: WheelEvent): boolean {
    if (this.press === null) return false;
    const notches = -e.deltaY / (e.deltaMode === 0 ? NOTCH.px : NOTCH.lines);
    const speed = this.host.speed.read() * SPEED_STEP ** Math.min(1, Math.max(-1, notches));
    this.host.speed.write(Math.min(FLY_SPEED.max, Math.max(FLY_SPEED.min, speed)));
    this.flying();
    return true;
  }

  /** The flight is over: the button is up, the page lost the keyboard, or the view goes. */
  end = (): void => {
    if (this.press === null) return;
    this.press = null;
    this.held.clear();
    this.host.say(null);
    this.page.removeEventListener('keydown', this.onKeyDown, { capture: true });
    this.page.removeEventListener('keyup', this.onKeyUp, { capture: true });
    this.page.removeEventListener('blur', this.end);
    this.page.setTimeout(() => {
      if (this.press === null) this.page.removeEventListener('contextmenu', this.onContextMenu, { capture: true });
    }, MENU_AFTER_MS);
  };

  /** The press is a flight, not a click: the view says what its keys do. */
  private flying(): void {
    this.press!.flew = true;
    this.host.say(`W A S D fly, E and Q up and down, Shift faster, wheel: ${Number(this.host.speed.read().toPrecision(2))} m/s`);
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    this.fast = e.shiftKey;
    if (DIRECTIONS[e.code] === undefined || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (this.held.has(e.code)) return;
    this.held.add(e.code);
    this.flying();
    if (!this.moving) this.page.requestAnimationFrame(this.frame);
    this.moving = true;
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.fast = e.shiftKey;
    if (this.held.delete(e.code)) e.stopImmediatePropagation();
  };

  private onContextMenu = (e: Event): void => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  /** Move the view for the time since the last frame, while a key is held. */
  private frame = (now: number): void => {
    if (this.press === null || this.held.size === 0) {
      this.moving = false;
      this.movedAt = null;
      return;
    }
    const seconds = this.movedAt === null ? 0 : Math.min(FRAME_MAX_S, (now - this.movedAt) / 1000);
    this.movedAt = now;
    this.host.setPose(flownView(this.host.pose(), this.held, this.host.speed.read() * (this.fast ? FAST : 1) * seconds));
    this.page.requestAnimationFrame(this.frame);
  };
}
