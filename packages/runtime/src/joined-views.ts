/**
 * A screen that is one picture while its players are together and splits into one each while they are apart
 * (`content.players.screen.mode` `dynamic`).
 *
 * The one picture has a camera brain of its own. What follows a player's character in that player's view follows here
 * the middle of all of theirs, and backs away, as far as the project lets it, to keep everybody in the picture. When
 * that is not enough, when something stands between the players, or when one of them looks through another camera, the
 * screen splits; it joins again once everybody is well within the one picture. The players' own views go on all the
 * while: each is shown on its way from the one picture to its own (`CameraBrain.leanTo`), and the page draws each in its
 * part of the screen, which it opens by `open`.
 *
 * Whose input turns the camera follows from what is seen: the one picture is turned by everybody and each own view
 * stands as it does; pictures that are each player's own are turned by them, and the one picture's camera stands as the
 * middle of theirs until it is needed.
 *
 * All of it is simulation state, decided for a screen of a fixed shape, so a replay on another screen splits at the same
 * steps. On a page too narrow to show as much to either side the one picture is drawn through a wider lens, as far as
 * its players need it (`CameraBrain.across`).
 */
import { aimShare, dynamicParts, type ResolvedPlayerScreen } from '@thirdlight/project-model';

import type { ActionFrame } from './actions';
import { CameraBrain, type BaseLens, type CameraWorld, type CamState, type ViewOwner } from './camera-brain';
import { clampNum, easeInOut, rotateVec, type Q4, type V3 } from './camera-rig';

/** The players stay within this share of the way from the middle of the picture to its edge. */
const WITHIN = 0.6;
/** A split screen joins when the camera would need no more than this share of what it may back away: at the same distance it would open and close as they step to and fro. */
const JOINS_AT = 0.8;
/** So much further apart than the picture holds, nobody walked there: they were put there, and the screen is split at once. */
const TORN = 1.5;
/** How quickly the camera backs away and comes closer (s). */
const AWAY_TIME = 0.2;
/** How quickly its lens opens and closes on a narrow page (s): hardly behind somebody who runs, and no jump for who is put somewhere. */
const LENS_TIME = 0.08;
/** How long somebody may be behind something in the one picture, or outside of it where a wall keeps the camera near, before the screen splits (s). */
const UNSEEN_TIME = 0.3;
/** How much somebody further away counts as somebody higher up, which is where the ground's distance is in a picture. */
const FAR_IS_UP = 0.5;
/** The line's fastest turn (rad/s). */
const LINE_TURN = 2 * Math.PI;
/** The shape of the screen the decisions are for. */
const SCREEN_ASPECT = 16 / 9;
/** On a narrower page they stay within this share of the way from the middle to the side: as far out as they get on one of 4:3, which so needs no wider lens. */
const WITHIN_NARROW = 0.8;

/** A player's view as the one picture reads it. */
export interface JoinedView {
  readonly brain: CameraBrain;
  readonly owner: ViewOwner;
  /** How far its picture is the player's own (0: the one everybody shares). */
  own: number;
}

/** The rigs that stand off from what they follow, and can so back away. */
const STANDS_OFF: ReadonlySet<string> = new Set(['follow', 'orbitPoint', 'topDown', 'track']);
const pullsIn = (s: Readonly<CamState>): boolean => s.data.rig === 'follow' && s.occlusion === 'pullIn';
/** Vectors worked in and never kept. */
const at = [0, 0, 0];
const turned = [0, 0, 0, 1];
const seen: V3 = [0, 0, 0];

export class JoinedViews {
  /** The camera of the one picture. */
  readonly brain: CameraBrain;
  /** How far the screen is split (0: one picture), and the way from the first player's part to the second's: at the last step and the one before. */
  private readonly open = { now: 0, was: 0 };
  private readonly turn = { now: 0, was: 0 };
  /** The split's way so far (it moves evenly, `open` eases it), and whether the players are apart. */
  private split = 0;
  private apart = false;
  private fresh = true;
  /** How long somebody has been out of sight, and whether nothing sees the middle of the players. */
  private unseen = 0;
  private blind = false;
  /** How far away the camera should stand to hold everybody, and how much further off that is than it can (both in its own distance). */
  private wanted = 1;
  private lacking = 0;
  /** How much its picture should show to either side for that (`CameraBrain.across`). */
  private across = 0;
  /** The players' objects a camera of the one picture follows, by the name it follows them under. */
  private readonly groups = new Map<string, readonly string[]>();
  private views: readonly JoinedView[] = [];
  private readonly world: CameraWorld;
  private readonly owner: ViewOwner;
  private readonly dt: number;

  constructor(
    private readonly screen: ResolvedPlayerScreen,
    hz: number,
    lens: BaseLens,
    seeThrough: boolean,
    private readonly host: CameraWorld,
  ) {
    this.dt = 1 / hz;
    // (What it could warn of, the players' own views warn of.)
    this.brain = new CameraBrain(hz, lens, undefined, seeThrough);
    this.owner = {
      follows: (target) => this.groupOf(target),
      // The cameras on a player's character are the first one's here, whose view has the main place.
      shows: (cameraId) => this.views[0]?.owner.shows(cameraId) ?? true,
      // Somebody more, or gone: the middle is another one.
      settles: screen.joinTime,
    };
    const { castSphere, sphereOverlaps } = host;
    this.world = {
      ...host,
      worldOf: (id, position, rotation) => this.middleOf(id, position, rotation),
      // From the middle of a wall there is no way out: the camera stays as far as it stood until the screen is split.
      ...(castSphere !== undefined ? { castSphere: (origin, direction, radius, most, ignore, pullIn) => (this.blind ? { distance: this.brain.onAir?.pull.dist ?? most } : castSphere(origin, direction, radius, most, ignore, pullIn)) } : {}),
      ...(sphereOverlaps !== undefined ? { sphereOverlaps: (center, radius, ignore, pullIn) => !this.blind && sphereOverlaps(center, radius, ignore, pullIn) } : {}),
    };
  }

  /** A new run: as the first one began. */
  reset(): void {
    this.brain.reset();
    this.groups.clear();
    this.fresh = true;
    this.apart = false;
    this.unseen = 0;
    this.blind = false;
    Object.assign(this.turn, { now: 0, was: 0 });
  }

  /** The one picture is what everybody sees (nobody's own is on the way in yet). */
  get together(): boolean {
    return this.views.length > 1 && this.views.every((v) => v.own === 0);
  }

  /** How the screen is split between the last two steps (`alpha` 0–1). */
  readInterpolated(alpha: number): { readonly open: number; readonly turn: number } {
    const { open, turn } = this;
    return { open: open.was + (open.now - open.was) * alpha, turn: turn.was + (turn.now - turn.was) * alpha };
  }

  /**
   * One step, after every player's own view made its own: `views`, the main one first, and what they all press
   * (`action`). What the views show from here on is what their players see.
   */
  step(base: { position: readonly number[]; rotation: readonly number[] }, views: readonly JoinedView[], action: ActionFrame | null): void {
    this.views = views;
    const { brain } = this;
    const unseen = this.fresh || views.every((v) => v.own === 1);
    if (unseen) brain.standAs(this.alike(), views[0]?.brain.live() ?? null);
    this.blind = this.isBlind();
    brain.step(base, unseen ? null : action, this.world, this.owner);

    // A cut for everybody is one for the screen too: another shot is decided for as it stands.
    const anew = this.fresh || views.every((v) => v.brain.cutBy === 'shot');
    if (anew) this.blind = this.isBlind();
    const spread = views.length < 2 ? 0 : this.spread();
    const hidden = this.isHidden(anew);
    this.apart = views.length > 1 && (spread > (this.apart && !anew ? JOINS_AT : 1) || hidden);
    const cut = this.move(spread, anew);
    const share = (time: number): number => (unseen || anew ? 1 : 1 - Math.exp(-this.dt / time));
    brain.away += (this.wanted - brain.away) * share(AWAY_TIME);
    brain.across += (this.across - brain.across) * share(LENS_TIME);
    this.turnLine(cut || this.open.was === 0);
    this.show(cut);
    this.fresh = false;
  }

  /** The object that stands for a camera's target here: the players' own ones together, or the one they all look at. */
  private groupOf(target: string): string {
    const ids = [...new Set(this.views.map((v) => v.owner.follows(target)))];
    if (ids.length < 2) return ids[0] ?? target;
    const name = ids.join(' + ');
    if (!this.groups.has(name)) this.groups.set(name, ids);
    return name;
  }

  /** Where an object is; for a group, the middle of the room its objects take up (false: none of them is there). */
  private middleOf(id: string, position: number[], rotation: number[]): boolean {
    const ids = this.groups.get(id);
    if (ids === undefined) return this.host.worldOf(id, position, rotation);
    const least = [Infinity, Infinity, Infinity];
    const most = [-Infinity, -Infinity, -Infinity];
    let any = false;
    for (const one of ids) {
      if (!this.host.worldOf(one, position, rotation)) continue;
      any = true;
      for (let k = 0; k < 3; k += 1) {
        least[k] = Math.min(least[k]!, position[k]!);
        most[k] = Math.max(most[k]!, position[k]!);
      }
    }
    if (any) for (let k = 0; k < 3; k += 1) position[k] = (least[k]! + most[k]!) / 2;
    return any;
  }

  /** The players' own live cameras that are the one picture's in their views (the same one, or each their own of it). */
  private alike(): Readonly<CamState>[] {
    const live = this.brain.onAir ?? this.views[0]?.brain.onAir ?? null;
    if (live === null) return [];
    return this.views.flatMap(({ brain, owner }) => (brain.onAir !== null && brain.onAir.id === owner.follows(live.id) ? [brain.onAir] : []));
  }

  /**
   * How far the players are apart, as a share of what the one picture can hold (over 1: too far; infinite: they look at
   * different things; 0: the shot is the same wherever they are). Says how far the camera should stand away (`wanted`).
   */
  private spread(): number {
    this.wanted = 1;
    this.lacking = 0;
    this.across = 0;
    const live = this.brain.onAir;
    for (const { brain, owner } of this.views) {
      const own = brain.onAir;
      if ((own?.id ?? null) !== (live === null ? null : owner.follows(live.id))) return Infinity;
      if (live !== null && own!.follows !== (live.target === null ? null : owner.follows(live.target))) return Infinity;
    }
    if (live === null) return 0;
    // Nobody looks through two pairs of eyes.
    if (live.first !== null) return Infinity;
    const ids = this.followed(live);
    if (ids === null) return 0;
    const { pose, targetOffset: off } = live;
    const pivot = live.pivot ?? this.pivotOf(live)!;
    const stands = Math.hypot(pose.position[0] - pivot[0], pose.position[1] - pivot[1], pose.position[2] - pivot[2]);
    const backs = STANDS_OFF.has(live.data.rig);
    const own = Math.max(1e-3, pullsIn(live) ? live.distance : backs ? stands / this.brain.away : stands);
    const up = Math.tan((pose.fovY * Math.PI) / 360) * (1 - 2 * pose.letterbox);
    const side = (SCREEN_ASPECT * WITHIN) / WITHIN_NARROW;
    let need = 0;
    for (const id of ids) {
      if (!this.host.worldOf(id, at, turned)) continue;
      const v = this.inPicture(at[0]! + off[0] - pivot[0], at[1]! + off[1] - pivot[1], at[2]! + off[2] - pivot[2]);
      need = Math.max(need, Math.hypot(v[0] / (up * SCREEN_ASPECT), v[1] / up, v[2]) / (own * WITHIN));
      const deep = Math.max(1e-3, stands - v[2]);
      this.across = Math.max(this.across, Math.min(up * side, Math.abs(v[0]) / deep / WITHIN_NARROW));
    }
    const most = backs ? this.screen.backAway : 1;
    this.wanted = clampNum(need, 1, most);
    // (Where a wall keeps the camera from standing so far off, the picture holds less.)
    if (pullsIn(live)) this.lacking = need - (most * stands) / (own * this.brain.away);
    return need / most;
  }

  /** The objects the live camera follows the middle of (null: it follows none, or one that everybody follows, or stands where it was put to turn). */
  private followed(live: Readonly<CamState>): readonly string[] | null {
    if (live.follows === null || (live.data.rig === 'orbitPoint' && live.point !== null)) return null;
    return this.groups.get(live.follows) ?? null;
  }

  /** The point the live camera looks at (null: it follows nothing). */
  private pivotOf(live: Readonly<CamState>): V3 | null {
    if (live.follows === null || !this.middleOf(live.follows, at, turned)) return null;
    const off = live.targetOffset;
    return [at[0]! + off[0], at[1]! + off[1], at[2]! + off[2]];
  }

  /** A way through the world as the one picture shows it: to the right, up and toward the viewer. */
  private inPicture(x: number, y: number, z: number): V3 {
    const r = this.brain.onAir!.pose.rotation;
    const back: Q4 = [-r[0], -r[1], -r[2], r[3]];
    return rotateVec(back, x, y, z, seen);
  }

  /** Something stands between one of the players and a point. */
  private behind(live: Readonly<CamState>, ids: readonly string[], point: readonly number[]): boolean {
    const off = live.targetOffset;
    return ids.some((id) => {
      if (!this.host.worldOf(id, at, turned)) return false;
      const from: V3 = [at[0]! + off[0], at[1]! + off[1], at[2]! + off[2]];
      const way: V3 = [point[0]! - from[0], point[1]! - from[1], point[2]! - from[2]];
      const far = Math.hypot(...way);
      return far > 1e-3 && (this.host.raycast?.(from, [way[0] / far, way[1] / far, way[2] / far], far, id, true) ?? null) !== null;
    });
  }

  /** Whether a camera that walls keep in front of them cannot stand off from the middle of the players: it is in one, or behind one. */
  private isBlind(): boolean {
    const live = this.brain.onAir;
    const ids = live === null || !pullsIn(live) ? null : this.followed(live);
    const middle = ids === null ? null : this.pivotOf(live!);
    if (ids === null || middle === null) return false;
    return this.host.sphereOverlaps?.(middle, live!.data.collisionRadius ?? 0, null, true) === true || this.behind(live!, ids, middle);
  }

  /**
   * Whether walls have kept somebody out of the one picture for too long (once split: until everybody has been in sight
   * as long). A shot that just began (`anew`) is as it is found, and in one that no wall holds near nobody is out of sight.
   */
  private isHidden(anew: boolean): boolean {
    const live = this.brain.onAir;
    const ids = live === null || !pullsIn(live) ? null : this.followed(live);
    const hidden = ids !== null && (this.blind || this.lacking > 0 || this.behind(live!, ids, live!.pose.position));
    if (anew || ids === null) this.unseen = hidden ? UNSEEN_TIME : 0;
    else this.unseen = clampNum(this.unseen + (hidden ? this.dt : -this.dt), 0, UNSEEN_TIME);
    return this.apart ? this.unseen > 0 : this.unseen >= UNSEEN_TIME;
  }

  /** The screen and every picture one step further on their way (true: there at once; `anew`: another shot for everybody). */
  private move(spread: number, anew: boolean): boolean {
    const { views, screen, apart } = this;
    const step = screen.joinTime > 0 ? this.dt / screen.joinTime : 1;
    const toward = (from: number, to: number): number => clampNum(to, from - step, from + step);
    const cut = anew || (apart && Number.isFinite(spread) && spread > TORN);
    this.split = cut ? Number(apart) : toward(this.split, Number(apart));
    // Who is alone at the screen sees their own view on the whole of it.
    const own = Number(apart || views.length < 2);
    for (const v of views) v.own = cut || v.brain.cutBy === 'shot' ? own : toward(v.own, own);
    this.open.was = cut ? easeInOut(this.split) : this.open.now;
    this.open.now = easeInOut(this.split);
    return cut;
  }

  /** With two players the line lies across the way from one to the other, as the one picture's camera sees it (`unseen`: nobody sees it turn). */
  private turnLine(unseen: boolean): void {
    const { turn, screen, views } = this;
    turn.was = turn.now;
    if (views.length !== 2) return;
    const live = this.brain.onAir;
    let to = screen.two === 'stacked' ? -Math.PI / 2 : 0;
    // How much of the same way the two look: the less, the less the way between them says about either's picture.
    let alike = 1;
    if (screen.lineTurns && live !== null && live.first === null) {
      const way = this.between(live);
      if (way === null) return;
      to = way;
      const [a, b] = views.map((v) => rotateVec(v.brain.pose.rotation, 0, 0, -1)) as [V3, V3];
      alike = Math.hypot(a[0] + b[0], a[1] + b[1], a[2] + b[2]) / 2;
    }
    const left = Math.atan2(Math.sin(to - turn.now), Math.cos(to - turn.now));
    const most = unseen ? Infinity : LINE_TURN * alike * alike * this.dt;
    const step = clampNum(left, -most, most);
    turn.now = to - left + step;
    // (No further apart than the step, whichever way round: they are drawn between.)
    turn.was = unseen ? turn.now : turn.now - step;
  }

  /** The way from the first player to the second on the screen (null: they stand in one place, or one is not there). */
  private between(live: Readonly<CamState>): number | null {
    const [a, b] = this.views.map(({ brain, owner }) => brain.follows ?? (live.target === null ? null : owner.follows(live.target)));
    if (a == null || b == null || !this.host.worldOf(a, at, turned)) return null;
    const from: V3 = [at[0]!, at[1]!, at[2]!];
    if (!this.host.worldOf(b, at, turned)) return null;
    const [x, y, z] = this.inPicture(at[0]! - from[0], at[1]! - from[1], at[2]! - from[2]);
    const up = y - z * FAR_IS_UP;
    return Math.hypot(x, up) > 0.1 ? Math.atan2(up, x) : null;
  }

  /** What every view shows from here on. */
  private show(cut: boolean): void {
    const { views, screen, brain } = this;
    const parts = dynamicParts(screen, views.length, this.turn.now, SCREEN_ASPECT, 1);
    views.forEach((v, i) => {
      if (i > 0 && this.split === 0) {
        // One picture: whoever's, it is the main one.
        v.brain.leanTo(views[0]!.brain, 0, 1, cut);
        return;
      }
      v.brain.leanTo(brain, easeInOut(v.own), aimShare(parts[i]!.aim, this.open.now).wide, cut);
    });
    if (this.together && brain.onAir !== null) for (const v of views) v.brain.standAs([brain.onAir]);
  }
}
