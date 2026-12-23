/**
 * No live frame builds the program of something it draws for the first time.
 *
 * The page hands what a scene will draw to the warmer as it makes it (`program-warmer.ts`), but a draw can still come
 * to its first frame without a program: props the batcher or the merger just put together, a level of detail a prop
 * alone switches to, water a turn brings in. Building it there is 3-25 ms of main thread in a frame that has a few to
 * spare. Such a draw is left out of the frame instead, its program built in the background, and drawn once it is
 * there: a few frames late, never at the cost of one.
 *
 * What stands in for others (a batch, a merged cell) names them ({@link STAND_INS_KEY}), and they are drawn in its
 * place meanwhile, those that have programs: they were on the screen a frame ago and must not blink.
 *
 * Only a live colour pass leaves anything out: a capture, a probe or a cached map draws once and must hold everything,
 * and a precompile is what builds the program. An object drawn before is never left out: given another material, it is drawn
 * with the one it had until the new one's program is there; where its own material changed, the draw builds as it did.
 */
import type * as THREE from 'three';

import { buildPacerOf } from './build-pacer';
import { perfMark } from './perf-marks';
import { drawnLive, drawProgram, type DrawArgs } from './node-builds';

/** How long (ms) an object is left out before its program is hurried: built a step a frame, whether the frame has room or not. */
export const FIRST_DRAW_HURRY_MS = 2_000;
/** How long (ms) it is left out at all; past it the draw builds the program itself. */
export const FIRST_DRAW_WAIT_MS = 10_000;
/**
 * The least time (ms) between two programs built by their draws. What was asked for together runs out of time together:
 * a frame that built all of it would stand for as long as every one of them takes.
 */
export const LATE_BUILD_GAP_MS = 250;

/** How often a program is asked for: a draw that changed while it was built has another by the time that is there. */
const FIRST_DRAW_ASKS = 3;

/** The mark of a draw that built its program in a frame after all, though it waited (`asked`: its time ran out). */
const LATE_FIRST_DRAW_MARK = 'tl:first-draw-late';

/** `mesh.userData[STAND_INS_KEY]`: the meshes a draw is drawn for (a function: asked while it waits for its program). */
export const STAND_INS_KEY = '__tlStandIns';

const BACK_SIDE = 1 satisfies typeof THREE.BackSide;
const FRONT_SIDE = 0 satisfies typeof THREE.FrontSide;
const DOUBLE_SIDE = 2 satisfies typeof THREE.DoubleSide;

/** Build the program `object` is drawn with, in the background; `done` once it is built or given up on (`true`), or once `object` went first (`false`). */
export type FirstDrawRequest = (object: THREE.Object3D, done: (tried: boolean) => void) => void;

/** One scene's draws still to be drawn for the first time. */
export class FirstDraws {
  /** The material a live frame last drew each with: asked every draw, so nothing else is looked up for them. */
  private readonly drawn = new WeakMap<THREE.Object3D, THREE.Material>();
  /** As `drawn`, of an object with several materials: drawn a group at a time, each with its own program. */
  private readonly drawnGroups = new WeakMap<THREE.Object3D, WeakSet<THREE.Material>>();
  /** Programs asked for, by three's key: since when their draws wait, how often asked, and whether one is being built. */
  private readonly waits = new Map<unknown, { readonly since: number; asks: number; building: boolean }>();
  /** When a draw last built its program itself. */
  private lateAt = Number.NEGATIVE_INFINITY;
  /** Drawing what a draw left out stands for. */
  private standing = false;
  /** Draws left out so far, and programs asked for (diagnostics). */
  readonly counts = { leftOut: 0, asked: 0, late: 0, asBefore: 0 };

  constructor(
    private readonly request: FirstDrawRequest,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /**
   * What a live frame draws this with: `material`, or while that has no program the one it was drawn with before
   * (null: it never was, and is left out for now).
   */
  drawnWith(renderer: object, draw: DrawArgs, material: THREE.Material): THREE.Material | null {
    const { object } = draw;
    const before = this.drawn.get(object);
    if (before === material || !this.waitsFor(renderer, draw, material)) return material;
    if (before === undefined || this.standing || this.missing(renderer, draw, before) !== undefined) return null;
    this.counts.asBefore += 1;
    return before;
  }

  private waitsFor(renderer: object, draw: DrawArgs, material: THREE.Material): boolean {
    const { object } = draw;
    // A stand-in without its program is no help: left out, and none is built for it.
    if (this.standing) return this.missing(renderer, draw, material) !== undefined;
    if (this.drawnGroups.get(object)?.has(material) === true) return false;
    if (!drawnLive(renderer, draw.scene, draw.camera)) return false;
    // Of what has no parent only a draw that names what it stands for is a scene's draw (the background is not).
    if (object.parent === null && object.userData[STAND_INS_KEY] === undefined) return false;
    const missing = this.missing(renderer, draw, material);
    if (missing === undefined) {
      this.noteDrawn(object, material);
      return false;
    }
    const now = this.now();
    let wait = this.waits.get(missing);
    const waited = wait === undefined ? 0 : now - wait.since;
    if (wait !== undefined && (wait.building ? waited >= FIRST_DRAW_WAIT_MS : wait.asks >= FIRST_DRAW_ASKS) && now - this.lateAt >= LATE_BUILD_GAP_MS) {
      // Built under another key, or never: built by the draw, as without this.
      this.waits.delete(missing);
      this.lateAt = now;
      if (wait.building) this.counts.late += 1;
      perfMark(LATE_FIRST_DRAW_MARK, { object: object.name, material: material.name, asked: wait.building });
      this.noteDrawn(object, material);
      return false;
    }
    if (wait?.building === true && waited >= FIRST_DRAW_HURRY_MS) buildPacerOf(renderer).hurry();
    if (wait === undefined || (!wait.building && wait.asks < FIRST_DRAW_ASKS)) {
      // One from long ago says nothing: its program was there and has been let go since.
      if (wait === undefined || waited >= FIRST_DRAW_WAIT_MS) this.waits.set(missing, (wait = { since: now, asks: 0, building: false }));
      const asked = wait;
      asked.building = true;
      asked.asks += 1;
      this.counts.asked += 1;
      this.request(object, (tried) => {
        asked.building = false;
        if (!tried) this.waits.delete(missing);
      });
    }
    this.counts.leftOut += 1;
    return true;
  }

  /** `object` is drawn from now on as nobody saw it before: left out again until it has its program. */
  forget(object: THREE.Object3D): void {
    this.drawn.delete(object);
    this.drawnGroups.delete(object);
  }

  private noteDrawn(object: THREE.Object3D, material: THREE.Material): void {
    if (!Array.isArray((object as THREE.Mesh).material)) return void this.drawn.set(object, material);
    let of = this.drawnGroups.get(object);
    if (of === undefined) this.drawnGroups.set(object, (of = new WeakSet()));
    of.add(material);
  }

  /** `draw` for each mesh `object` stands for (none when it names none): those without a program are left out. */
  drawStandIns(object: THREE.Object3D, draw: (m: THREE.Mesh, material: THREE.Material) => void): void {
    const of = object.userData[STAND_INS_KEY] as (() => Iterable<THREE.Mesh>) | undefined;
    if (of === undefined || this.standing) return;
    this.standing = true;
    try {
      for (const m of of()) if (!Array.isArray(m.material)) draw(m, m.material);
    } finally {
      this.standing = false;
    }
  }

  /** The key of a program this draw needs and that is not there (undefined: none, or nothing can be told). */
  private missing(renderer: object, draw: DrawArgs, material: THREE.Material): unknown {
    const lacks = (d: DrawArgs): unknown => {
      const p = drawProgram(renderer, d, material);
      if (p === null || p.built) {
        // Built while others waited for it: its pipeline may still be on the way, waited for to the end.
        const wait = p === null ? undefined : this.waits.get(p.key);
        return wait !== undefined && wait.building && this.now() - wait.since < FIRST_DRAW_WAIT_MS ? p!.key : undefined;
      }
      return p.key;
    };
    // Its back faces, then its front ones: two programs, as three draws it.
    if (!(material.transparent && material.side === DOUBLE_SIDE && !material.forceSinglePass)) return lacks(draw);
    try {
      material.side = BACK_SIDE;
      const back = lacks({ ...draw, passId: 'backSide' });
      material.side = FRONT_SIDE;
      return back ?? lacks(draw);
    } finally {
      material.side = DOUBLE_SIDE;
    }
  }
}

const byScene = new WeakMap<object, FirstDraws>();

/** Have what `scene` draws for the first time wait for its program (without: built by the draw). */
export function attachFirstDraws(scene: THREE.Object3D, draws: FirstDraws): void {
  byScene.set(scene, draws);
}

/**
 * `object`'s own material has other nodes now and what it showed so far is not worth keeping on the screen (an effect
 * whose texture came): it waits for its program as if it were new, where a draw with a changed material builds it.
 */
export function drawnAnew(object: THREE.Object3D): void {
  let root = object;
  while (root.parent !== null) root = root.parent;
  byScene.get(root)?.forget(object);
}

type RenderObjectFn = (object: THREE.Object3D, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, group: unknown, lightsNode: unknown, clippingContext?: unknown, passId?: unknown) => void;

/**
 * Teach a renderer to leave a draw out until its program is there (see the module's header). Installed before every
 * other step of a draw, so it is asked last: about the material the draw really wears.
 */
export function registerFirstDraws(renderer: { renderObject: RenderObjectFn }): void {
  const base = renderer.renderObject;
  renderer.renderObject = function renderObjectOnceBuilt(this: unknown, object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId) {
    const first = scene.overrideMaterial === null ? byScene.get(scene) : undefined;
    const wears = first === undefined ? material : first.drawnWith(this as object, { object, scene, camera, lightsNode, clippingContext, passId }, material);
    if (wears === null) {
      first!.drawStandIns(object, (m, own) => (this as { renderObject: RenderObjectFn }).renderObject(m, scene, camera, m.geometry, own, null, lightsNode, clippingContext, passId));
      return;
    }
    base.call(this, object, scene, camera, geometry, wears, group, lightsNode, clippingContext, passId);
  };
}
