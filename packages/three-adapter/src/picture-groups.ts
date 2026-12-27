/**
 * Which pictures of a frame share what is kept round the place they are seen from.
 *
 * Much of what the renderer keeps lies in a square round the eye: the sun's shadow maps, what moving things press into,
 * the ripples on the water, a voxel world's light. Players near each other see the same part of the scene, so one of
 * each round the middle between them serves them all and is made once. A player gives up a little of its reach on the
 * side away from the others for that; before it is more than {@link PART} of the square's half side, the one who went
 * off gets one of their own. The two become one again once they are somewhat nearer than that ({@link JOIN}), so that
 * players at the border do not change back and forth.
 *
 * Pictures that share are a group, by its number; the first picture is always in the first.
 */
import * as THREE from 'three';

import { MOST_VIEWS } from './view-cull';

/** How far from the middle of its square a picture may be seen from (a share of the square's half side) before it gets another, and within how far two squares are one. */
export const PART = 0.25;
export const JOIN = 0.2;

/** A further one that nobody has is kept this many frames: players who part and meet do not have it made anew each time. */
export const KEPT_FRAMES = 600;

/** A picture of the frame: its camera, the place it is seen from as the square measures it, and the group it is in. */
export interface SeenPicture {
  readonly camera: THREE.Camera;
  readonly point: THREE.Vector3;
  group: number;
}

/** Pictures that go to another group: to one that is there already (`joins`), or to one that comes for them. */
export interface GroupChange<P> {
  readonly goes: readonly P[];
  readonly to: number;
  readonly joins: boolean;
}

const box = new THREE.Box3();
const middle = new THREE.Vector3();

/** The frame's pictures, seen by `cameras` (the first picture's first): the same list while they are the same; one that is new is in the first group until it has its own. */
export function seenPictures<P extends SeenPicture>(seen: P[], cameras: readonly THREE.Camera[], make: (camera: THREE.Camera) => P): P[] {
  if (seen.length === cameras.length && seen.every((p, i) => p.camera === cameras[i])) return seen;
  return cameras.map((camera) => seen.find((p) => p.camera === camera) ?? make(camera));
}

/** How far from the middle between them the pictures of groups `a` and `b` are seen from at most (none, or one: 0). */
export function spread(seen: readonly SeenPicture[], a: number, b: number = a): number {
  box.makeEmpty();
  for (const p of seen) if (p.group === a || p.group === b) box.expandByPoint(p.point);
  if (box.isEmpty()) return 0;
  box.getCenter(middle);
  let most = 0;
  for (const p of seen) if (p.group === a || p.group === b) most = Math.max(most, p.point.distanceTo(middle));
  return most;
}

/** What changes next in who shares a square of `half` to each side (null: nothing). */
export function nextGroupChange<P extends SeenPicture>(seen: readonly P[], half: number): GroupChange<P> | null {
  if (seen.length < 2) return null;
  const there = (n: number): boolean => seen.some((p) => p.group === n);
  for (let a = 0; a < MOST_VIEWS; a += 1) {
    for (let b = a + 1; b < MOST_VIEWS; b += 1) {
      if (there(a) && there(b) && spread(seen, a, b) <= JOIN * half) return { goes: seen.filter((p) => p.group === b), to: a, joins: true };
    }
  }
  for (let n = 0; n < MOST_VIEWS; n += 1) {
    if (spread(seen, n) <= PART * half) continue;
    // The one farthest from the first of them goes, and with it whoever is nearer to it.
    const stays = seen.find((p) => p.group === n)!;
    let far = stays;
    for (const p of seen) if (p.group === n && p.point.distanceTo(stays.point) > far.point.distanceTo(stays.point)) far = p;
    const goes = seen.filter((p) => p.group === n && p.point.distanceTo(far.point) < p.point.distanceTo(stays.point));
    let to = 0;
    while (there(to)) to += 1;
    return { goes, to, joins: false };
  }
  return null;
}

/** A group: the cameras of its pictures (none: nobody is in it), the middle between the places they are seen from (world), and the group they were in until this frame where it comes now (−1: it was there). */
export interface PictureGroup {
  readonly cameras: THREE.Camera[];
  readonly middle: THREE.Vector3;
  from: number;
}

/** The groups of the frame's pictures for one kind of square, where another is there at once. */
export class PictureGroups {
  readonly groups: readonly PictureGroup[] = Array.from({ length: MOST_VIEWS }, () => ({ cameras: [], middle: new THREE.Vector3(), from: -1 }));
  private seen: SeenPicture[] = [];
  private readonly eyes = new THREE.Box3();
  private readonly eye = new THREE.Vector3();

  /** The number of the group that `camera`'s picture is in. */
  of(camera: THREE.Camera): number {
    for (const p of this.seen) if (p.camera === camera) return p.group;
    return 0;
  }

  /**
   * The frame's pictures are seen by `cameras` (the first picture's first; world matrices current), and what they share
   * reaches `half` metres to each side. `up`: how many times a metre of height counts (a box half as tall as it is wide:
   * 2; 0: it reaches any height).
   */
  follow(cameras: readonly THREE.Camera[], half: number, up = 0): void {
    this.seen = seenPictures(this.seen, cameras, (camera) => ({ camera, point: new THREE.Vector3(), group: 0 }));
    for (const g of this.groups) g.from = -1;
    for (const p of this.seen) {
      p.point.setFromMatrixPosition(p.camera.matrixWorld);
      p.point.y *= up;
    }
    // (Each change settles a pair of pictures: there are no more to make than there are pairs.)
    for (let k = 0; k < MOST_VIEWS * MOST_VIEWS; k += 1) {
      const change = nextGroupChange(this.seen, half);
      if (change === null) break;
      if (!change.joins) this.groups[change.to]!.from = change.goes[0]!.group;
      for (const p of change.goes) p.group = change.to;
    }
    this.groups.forEach((g, n) => {
      g.cameras.length = 0;
      this.eyes.makeEmpty();
      for (const p of this.seen) {
        if (p.group !== n) continue;
        g.cameras.push(p.camera);
        this.eyes.expandByPoint(this.eye.setFromMatrixPosition(p.camera.matrixWorld));
      }
      // (A picture alone has its square round its own place, not a rounding error off it.)
      if (g.cameras.length === 1) g.middle.copy(this.eye.setFromMatrixPosition(g.cameras[0]!.matrixWorld));
      else if (g.cameras.length > 1) this.eyes.getCenter(g.middle);
    });
  }
}

/**
 * What is kept round the eye, one for each group of pictures near each other. The first is always there; a further one
 * is made when pictures are first too far apart to share, takes over what the one they had until then holds, and is kept
 * for the next time once they are near again.
 */
export class PerGroup<W> {
  readonly groups = new PictureGroups();
  private readonly made: (W | null)[];
  /** For how many frames nobody has had each. */
  private readonly idle: number[] = [];

  constructor(
    readonly first: W,
    private readonly make: () => W,
    /** Lets one go that nobody has had for {@link KEPT_FRAMES} frames (absent: it is kept, for what holds little). */
    private readonly drop?: (one: W) => void,
  ) {
    this.made = [first];
  }

  /** The frame's pictures, as {@link PictureGroups.follow} takes them. `begin`: one that comes for pictures that went off starts from the one they had. */
  follow(cameras: readonly THREE.Camera[], half: number, up: number, begin: (one: W, from: W) => void): void {
    this.groups.follow(cameras, half, up);
    this.groups.groups.forEach((g, n) => {
      if (g.cameras.length === 0) {
        this.rest(n);
        return;
      }
      this.idle[n] = 0;
      if (g.from >= 0) begin((this.made[n] ??= this.make()), this.made[g.from]!);
    });
  }

  private rest(n: number): void {
    const one = this.made[n];
    if (this.drop === undefined || one === null || one === undefined) return;
    this.idle[n] = (this.idle[n] ?? 0) + 1;
    if (this.idle[n]! <= KEPT_FRAMES) return;
    this.made[n] = null;
    this.drop(one);
  }

  /** The one that `camera`'s picture has. */
  of(camera: THREE.Camera): W {
    return this.made[this.groups.of(camera)] ?? this.first;
  }

  /** Each that some picture has, with its group; `rest`: each that nobody has now. */
  each(step: (one: W, group: PictureGroup) => void, rest?: (one: W) => void): void {
    this.made.forEach((one, n) => {
      if (one === null) return;
      const group = this.groups.groups[n]!;
      if (group.cameras.length > 0) step(one, group);
      else rest?.(one);
    });
  }

  /** All that were made, in use or not. */
  get all(): readonly W[] {
    return this.made.filter((one) => one !== null);
  }
}
