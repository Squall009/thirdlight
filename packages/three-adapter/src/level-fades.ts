/**
 * Placed models that change their level of detail dissolve from the old one into the new instead of swapping between
 * two frames, over the time copies do (`COPY_LEVEL_FADE_S`).
 *
 * The new level is drawn whole at once, by its batch and in the shadow maps as ever; what the old one was drawn with
 * is drawn over it by the fader's copies (part-fades.ts), dithered away. A copy stands a little nearer to the eye than
 * its level did ({@link LEVEL_FADE_NEARER}: shrunk towards the eye, so it covers the same pixels), so at first nothing of
 * the new level shows through it. A model that comes back from its cull size, where nothing was drawn, is dithered in.
 *
 * What it costs is one more draw of a part for the fade's time, of a program the part's material has for it: one that is
 * not built yet is asked for in the background, and the level is swapped at once until it is there. At once too: after a
 * cut of the camera, past {@link MOST_LEVEL_FADES}, and what the fader cannot draw.
 */
import type * as THREE from 'three';
import { COPY_LEVEL_FADE_S } from '@thirdlight/project-model';

import type { PartFader } from './render-graph';

/** The page flag for comparisons and measurements: `?modelFade=off` swaps placed models' levels between two frames. */
export const MODEL_FADE_URL_PARAM = 'modelFade';

export function modelFadeFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(MODEL_FADE_URL_PARAM) !== 'off';
}

/** Parts that fade between levels at once, at most. */
export const MOST_LEVEL_FADES = 64;

/** The eye came farther than this in one frame (metres): a cut or a teleport, where nothing dissolves. */
export const LEVEL_FADE_CUT_M = 10;

/** How much nearer to the eye than its level stood a leaving part is drawn: this share of its radius, and at most so many metres. */
export const LEVEL_FADE_NEARER = { share: 0.05, most: 0.25 } as const;

/** What draws the fading parts (part-fades.ts). */
export interface LevelFader extends PartFader {
  /** Whether it can draw `o` faded now: it can at all, and the program is there (else that is asked for). */
  ready(o: THREE.Object3D): boolean;
}

/** A part of a level that comes where nothing was drawn: `arriving` is how much of it is still to come (0: whole). */
export interface ArrivingPart {
  readonly object: THREE.Object3D;
  arriving: number;
}

export class LevelFades<P extends ArrivingPart = ArrivingPart> {
  /** Parts of levels left, by when they were. */
  private readonly leaving = new Map<THREE.Object3D, number>();
  private readonly coming = new Map<P, number>();
  /** The eye the leaving parts are drawn nearer to (null: several pictures, or none yet). */
  private eye: THREE.Vector3 | null = null;
  /** The parts of levels drawn now (kept only for {@link every}). */
  private readonly drawn = new Set<THREE.Object3D>();

  constructor(
    private readonly fader: LevelFader,
    private readonly now: () => number = () => performance.now() / 1000,
    readonly fadeS = COPY_LEVEL_FADE_S,
    /** Ask for the program of every part a level draws, not only of those that leave one (a recording of the game's shaders: every-shader.ts). */
    private readonly every = false,
  ) {}

  /** Parts fading now. */
  get size(): number {
    return this.leaving.size + this.coming.size;
  }

  /** A level's part is drawn now, or no more. */
  shown(o: THREE.Object3D, on: boolean): void {
    if (!this.every) return;
    if (on) this.drawn.add(o);
    else this.drawn.delete(o);
  }

  /** `o`, drawn until now, is of a level left. */
  leave(o: THREE.Object3D): void {
    if (this.size >= MOST_LEVEL_FADES || !this.fader.ready(o)) return;
    this.leaving.set(o, this.now());
    this.fader.show(o, 0, this.eye);
  }

  /** `p` is of a level taken where nothing was drawn: how much of it is still to come is written on it, now and every frame. */
  arrive(p: P): void {
    if (this.size >= MOST_LEVEL_FADES || !this.fader.ready(p.object)) return;
    this.coming.set(p, this.now());
    p.arriving = 1;
  }

  /** `o` is drawn again, or not to be seen at all any more: it does not fade out. */
  back(o: THREE.Object3D): void {
    if (this.leaving.delete(o)) this.fader.hide(o);
  }

  /** The graph lets go of `p`. */
  drop(p: P): void {
    this.back(p.object);
    this.coming.delete(p);
    this.drawn.delete(p.object);
    p.arriving = 0;
  }

  /** Once a frame, after the levels were picked for the eye at `eye`: `changed` hears of each arriving part. Whether any fade goes on. */
  frame(eye: THREE.Vector3 | null, changed: (p: P) => void): boolean {
    this.eye = eye;
    // (Each frame: what a part is lit by, and so its program, is known only once it has been drawn.)
    for (const o of this.drawn) this.fader.ready(o);
    if (this.size === 0) return false;
    const now = this.now();
    const run = (since: number): number => Math.min(1, Math.max(0, (now - since) / this.fadeS));
    for (const [o, since] of this.leaving) {
      const gone = run(since);
      if (gone >= 1) this.back(o);
      else this.fader.show(o, gone, eye);
    }
    for (const [p, since] of this.coming) {
      p.arriving = 1 - run(since);
      if (p.arriving === 0) this.coming.delete(p);
      changed(p);
    }
    return this.size > 0;
  }
}
