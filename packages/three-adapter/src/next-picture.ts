/**
 * A picture drawn another way, made ready while the frames go on as they are.
 *
 * What three builds for a draw it builds for the pass the draw is in (its samples, its outputs) and for the lights it
 * is drawn under, the screen's own among them (its occlusion, its contact shadows, its reflections). A look whose
 * picture effects take another pass or other lights of that kind is another program for everything in view: the picture
 * went black until they were all there, or stood while they were built.
 *
 * Here the frames keep the pass and the lights they have. Everything in view is made for the other ones in the
 * background, a group of draws at a time, and one draw for each program the scene has besides; what came into view
 * meanwhile follows, and all of it again where the scene's lights changed. Once nothing is left to make, the next
 * frame is drawn the other way, whole.
 */
import * as THREE from 'three';

import { SETTLED_PRECOMPILE, type Precompile } from './environment-nodes';
import type { LightingTurns } from './lighting-turns';
import { eachSceneDrawable, groupsOf } from './program-warmer';

/** The longest (ms) the frames go on without anything having been made: a program that never comes is not waited for. */
export const NEXT_PICTURE_STALL_MS = 30_000;
/** Draws that may still be made in the first frame of the other picture: a view that moves always has some that just came into it. */
export const NEXT_PICTURE_LEFT = 24;
/** How often what came meanwhile is made as well before the picture takes over all the same: something new every frame would keep it out for good. */
export const NEXT_PICTURE_ROUNDS = 8;

/** The other way to draw the scene. */
export interface NextWay {
  readonly scene: THREE.Scene;
  readonly camera: THREE.Camera;
  /** `take`, with the screen's lights in the scene as this way has them. */
  lit<T>(take: () => T): T;
  /** Compile `objects` for its pass. */
  compile(objects: readonly THREE.Object3D[]): Precompile;
}

export interface NextPictureHost {
  readonly turns: Pick<LightingTurns, 'underway' | 'ahead' | 'aheadHolds' | 'land' | 'noneAhead'>;
  /** Have each of `groups` compiled while frames present, by itself; `done` for each once it is there or was given up. */
  build(groups: readonly (readonly THREE.Object3D[])[], done: () => void): void;
  /** Draws of programs built ahead before that nothing in the scene shows now. */
  besides(): readonly THREE.Object3D[];
  /** The scene is drawn with other programs from now on. */
  landed(): void;
  /** Draw another frame (a view drawn on demand). */
  drawAgain(): void;
  readonly now?: () => number;
}

interface Job {
  readonly way: NextWay;
  /** What is made for it already. */
  made: WeakSet<THREE.Object3D>;
  /** Groups asked for and not there yet. */
  left: number;
  rounds: number;
  movedAt: number;
}

export class NextPicture {
  private job: Job | null = null;
  /** Whose groups are whose: one of a picture given up on is not compiled. */
  private readonly groups = new WeakMap<readonly THREE.Object3D[], Job>();
  private readonly frustum = new THREE.Frustum();
  private readonly viewProjection = new THREE.Matrix4();
  private readonly now: () => number;
  /** Pictures taken over, and those given up on (diagnostics). */
  readonly counts = { landed: 0, dropped: 0 };

  constructor(private readonly host: NextPictureHost) {
    this.now = host.now ?? (() => performance.now());
  }

  /** Make the picture drawn `way` ready (the one before it, if any, is given up). */
  begin(way: NextWay): void {
    this.cancel();
    this.job = { way, made: new WeakSet(), left: 0, rounds: 0, movedAt: this.now() };
    this.host.drawAgain();
  }

  /** Asked each frame before it is drawn: whether the picture can take over. */
  ready(): boolean {
    const { job, host } = this;
    if (job === null) return false;
    if (this.now() - job.movedAt >= NEXT_PICTURE_STALL_MS) return true;
    // One thing after the other: the draws on the screen turn to the scene's new lights first.
    if (job.left > 0 || host.turns.underway) return false;
    const { way } = job;
    if (job.rounds > 0 && !way.lit(() => host.turns.aheadHolds(way.scene, way.camera))) job.made = new WeakSet();
    const inView = this.inView(way.camera);
    const programs: THREE.Object3D[] = [];
    const draws: THREE.Object3D[] = [];
    eachSceneDrawable(way.scene, way.camera, (o, first) => {
      if (!job.made.has(o) && (first || inView(o))) (first ? programs : draws).push(o);
    });
    for (const o of host.besides()) if (!job.made.has(o) && !programs.includes(o)) programs.push(o);
    if (job.rounds >= NEXT_PICTURE_ROUNDS || (programs.length === 0 && draws.length <= NEXT_PICTURE_LEFT)) return true;
    this.ask(job, [...programs, ...draws]);
    return false;
  }

  /** The frame about to be drawn is this picture's. */
  land(): void {
    this.job = null;
    this.counts.landed += 1;
    this.host.turns.land();
    this.host.landed();
  }

  /** The frames stay as they are. */
  cancel(): void {
    if (this.job === null) return;
    this.job = null;
    this.counts.dropped += 1;
    this.host.turns.noneAhead();
  }

  /** `objects` compiled, where they are a group of a picture made ahead (null: they are not). */
  take(objects: readonly THREE.Object3D[]): Precompile | null {
    const job = this.groups.get(objects);
    if (job === undefined) return null;
    if (job !== this.job) return SETTLED_PRECOMPILE;
    return job.way.lit(() => this.host.turns.ahead(() => job.way.compile(objects)));
  }

  private ask(job: Job, objects: readonly THREE.Object3D[]): void {
    job.rounds += 1;
    job.movedAt = this.now();
    const groups = groupsOf(objects);
    job.left = groups.length;
    for (const g of groups) {
      this.groups.set(g, job);
      for (const o of g) job.made.add(o);
    }
    this.host.build(groups, () => {
      if (job !== this.job) return;
      job.left -= 1;
      job.movedAt = this.now();
      if (job.left === 0) this.host.drawAgain();
    });
    this.host.drawAgain();
  }

  private inView(camera: THREE.Camera): (o: THREE.Object3D) => boolean {
    const { frustum, viewProjection } = this;
    viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(viewProjection, camera.coordinateSystem, (camera as { reversedDepth?: boolean }).reversedDepth === true);
    return (o) => !o.frustumCulled || ((o as THREE.Mesh).geometry !== undefined && frustum.intersectsObject(o));
  }
}
