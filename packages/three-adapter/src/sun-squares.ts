/**
 * Which pictures of a frame read the sun's shadow of the same square.
 *
 * The sun's shadow maps cover a square round the place a picture is seen from. Players near each other see the same
 * casters, so they have one square, round the middle between them, and its maps are drawn once for all of them
 * (`picture-groups.ts` says who shares).
 *
 * Another square needs another static map, which is drawn over a few frames: until it is there its pictures go on
 * reading the one they read. The first picture always reads the first square.
 *
 * The middle jumps where a picture comes to a square or leaves it. The square goes there a little each frame
 * ({@link STEP}), as if somebody walked: its static map is a margin wider than what is read, and drawn further where
 * the square goes in time for that alone.
 */
import * as THREE from 'three';

import { JOIN, nextGroupChange, seenPictures, spread, type SeenPicture } from './picture-groups';
import { MOST_VIEWS } from './view-cull';

/** How far a square goes toward another middle in a frame (a share of its half side): about its static map's margin. */
export const STEP = 0.004;

/** A square: the pictures that read it, and what it lies round: the middle between the places they are seen from, or on its way there. */
export interface SunSquare {
  readonly cameras: THREE.Camera[];
  readonly point: THREE.Vector3;
}

/** A square's way to its middle: how far off it still is, and how many pictures it was read by. */
interface Way {
  readonly off: THREE.Vector3;
  count: number;
}

/** A picture of the frame (its group is the square it reads), and whether it waits for the one that comes. */
interface Seen extends SeenPicture {
  goes: boolean;
}

export class SunSquares {
  /** Each square by its number (one that no picture reads has no cameras). The first picture's is the first. */
  readonly squares: readonly SunSquare[] = Array.from({ length: MOST_VIEWS }, () => ({ cameras: [], point: new THREE.Vector3() }));
  /** The number of the square that is made ready for pictures that went off (−1: none): it has their cameras, and the one they read until then has them still. */
  coming = -1;
  /** The frame's pictures, the first picture's first. */
  private seen: Seen[] = [];
  private readonly ways: readonly Way[] = this.squares.map(() => ({ off: new THREE.Vector3(), count: 0 }));
  private readonly box = new THREE.Box3();
  private readonly middle = new THREE.Vector3();

  /** The number of the square that `camera`'s picture reads. */
  of(camera: THREE.Camera): number {
    for (const p of this.seen) if (p.camera === camera) return p.group;
    return 0;
  }

  /**
   * The frame's pictures are seen by `cameras` (the first picture's first) from `points`, on maps that cover `half`
   * metres to each side. `ready`: whether the maps of the square that comes are there (asked while one does; null: the
   * maps are being changed for another sun, and nobody goes to another square meanwhile).
   */
  follow(cameras: readonly THREE.Camera[], points: readonly THREE.Vector3[], half: number, ready: ((square: number) => boolean) | null): void {
    this.seen = seenPictures(this.seen, cameras, (camera) => ({ camera, point: new THREE.Vector3(), group: 0, goes: false }));
    for (let i = 0; i < this.seen.length; i += 1) this.seen[i]!.point.copy(points[i]!);
    if (ready !== null && this.seen.length > 1) this.arrange(half, ready);
    if (!this.seen.some((p) => p.goes)) this.coming = -1;
    for (let n = 0; n < MOST_VIEWS; n += 1) {
      const q = this.squares[n]!;
      q.cameras.length = 0;
      this.box.makeEmpty();
      let first: THREE.Vector3 | null = null;
      let count = 0;
      for (const p of this.seen) {
        if (n === this.coming ? !p.goes : p.group !== n) continue;
        q.cameras.push(p.camera);
        first ??= p.point;
        // One that is off farther than the square reaches is left out: its middle would serve nobody.
        if (p.point.distanceTo(first) > half) continue;
        this.box.expandByPoint(p.point);
        count += 1;
      }
      // (A picture alone has its square round its own place, not a rounding error off it.)
      if (count === 1) this.middle.copy(first!);
      else if (count > 1) this.box.getCenter(this.middle);
      this.go(n, count, half);
    }
  }

  /** Square `n` goes toward the middle of its pictures: at once with whoever walks, a little each frame where it is another's too, or no longer. */
  private go(n: number, count: number, half: number): void {
    const { point } = this.squares[n]!;
    const way = this.ways[n]!;
    if (count > 0) {
      if (way.count > 0 && way.count !== count) way.off.subVectors(point, this.middle);
      const off = way.off.length();
      // (One that would come from farther off than its pictures read is there at once.)
      if (way.count === 0 || off <= STEP * half || off > half) way.off.set(0, 0, 0);
      else way.off.multiplyScalar(1 - (STEP * half) / off);
      point.addVectors(this.middle, way.off);
    }
    way.count = count;
  }

  /** Who reads which square from this frame on: one change at a time, as another square takes some frames to be there. */
  private arrange(half: number, ready: (square: number) => boolean): void {
    const { seen } = this;
    const goer = seen.find((p) => p.goes);
    if (goer !== undefined) {
      const back = spread(seen, goer.group) <= JOIN * half;
      if (!back && !ready(this.coming)) return;
      for (const p of seen) {
        if (!back && p.goes) p.group = this.coming;
        p.goes = false;
      }
      return;
    }
    const change = nextGroupChange(seen, half);
    if (change === null) return;
    for (const p of change.goes) {
      if (change.joins) p.group = change.to;
      else p.goes = true;
    }
    if (!change.joins) this.coming = change.to;
  }
}
