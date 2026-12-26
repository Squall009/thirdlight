/**
 * No live frame builds the program of something it draws for the first time, nor sends all its textures.
 *
 * The page hands what a scene will draw to the warmer as it makes it (`program-warmer.ts`), but a draw can still come
 * to its first frame without a program: props the batcher or the merger just put together, a level of detail a prop
 * alone switches to, water a turn brings in. Building it there is 3-25 ms of main thread in a frame that has a few to
 * spare. Such a draw is left out of the frame instead, its program built in the background, and drawn once it is
 * there: a few frames late, never at the cost of one.
 *
 * One whose program is there waits for its textures the same way: they are sent a few a frame (`first-textures.ts`).
 * The device may still be making the pipeline of that program (another object's build asked for it, say), and three
 * leaves such a draw out of the pass: nothing counts as drawn before it was, and what was there is drawn in its place.
 *
 * What stands in for others (a batch, a merged cell) names them ({@link STAND_INS_KEY}), and they are drawn in its
 * place meanwhile, those that have programs: they were on the screen a frame ago and must not blink.
 *
 * Only a live colour pass leaves anything out: a capture, a probe or a cached map draws once and must hold everything,
 * and a precompile is what builds the program. An object drawn before is never left out: given another material, it is drawn
 * with the one it had until the new one's program is there; where its own material changed, the draw builds as it did.
 * The same when the scene's lights change ({@link LightingTurns}): drawn under the ones it was drawn under until the
 * programs for the new ones are there, then turned to them, a few draws a frame (each is made again for them).
 */
import type * as THREE from 'three';

import { buildPacerOf } from './build-pacer';
import { texturesThere } from './first-textures';
import { LeftOutDraws, notingLeftOut } from './left-out-draws';
import type { LightingTurns } from './lighting-turns';
import { variantSource } from './material-variant';
import { perfMark } from './perf-marks';
import { collectsDraws, drawnLive, drawProgram, type DrawArgs } from './node-builds';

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

/**
 * `mesh.userData[STAND_INS_KEY]`: the meshes a draw is drawn for (a function: asked while it waits for its program); a
 * scene's own, those its background is drawn for (three draws that with a mesh of its own, which is in no scene).
 */
export const STAND_INS_KEY = '__tlStandIns';

type StandIns = () => Iterable<THREE.Mesh>;
const standInsOf = (object: THREE.Object3D, scene: THREE.Object3D): StandIns | undefined => (object.userData[STAND_INS_KEY] ?? (object.parent === null ? scene.userData[STAND_INS_KEY] : undefined)) as StandIns | undefined;

const NONE: readonly THREE.Material[] = Object.freeze([]);

const BACK_SIDE = 1 satisfies typeof THREE.BackSide;
const FRONT_SIDE = 0 satisfies typeof THREE.FrontSide;
const DOUBLE_SIDE = 2 satisfies typeof THREE.DoubleSide;

/** The mesh's own material a draw wears a variant of (itself, where it wears none). */
function ownOf(material: THREE.Material): THREE.Material {
  for (let m = material; ; ) {
    const source = variantSource(m);
    if (source === null) return m;
    m = source;
  }
}

/**
 * Take `object`'s draws in a precompile, in the background; `done` once that is through or given up on (`true`), or once
 * `object` went first (`false`). It takes them as they are at that moment, and what they wait for ({@link FirstDraws.awaited}).
 */
export type FirstDrawRequest = (object: THREE.Object3D, done: (tried: boolean) => void) => void;

/** What a draw is drawn with: its material, and the lights (three's node of them) it is drawn under. */
export interface Worn {
  readonly material: THREE.Material;
  readonly lightsNode: unknown;
}

/** What a live frame last drew something with, and the material's version then. */
interface Drawn {
  material: THREE.Material;
  lightsNode: unknown;
  version: number;
}

/** A look a draw was given just now, another than the frame before drew it with. */
interface NewLook {
  /** What it had (null: no live frame drew it yet). */
  readonly had: Readonly<Drawn> | null;
  /** It is the look it had, under the lights as they are now: made anew, on the turn's time. */
  readonly turned: boolean;
}

/** One scene's draws still to be drawn for the first time, or under the lights as they are now. */
export class FirstDraws {
  /** What a live frame last drew each with: asked every draw, so nothing else is looked up for them. */
  private readonly drawn = new WeakMap<THREE.Object3D, Drawn>();
  /** As `drawn`, of an object with several materials: drawn a group at a time, each with its own program (by the mesh's own material of it). */
  private readonly drawnGroups = new WeakMap<THREE.Object3D, WeakMap<THREE.Material, Drawn>>();
  /** Programs asked for, by three's key: since when their draws wait, how often asked, and whether one is being built. */
  private readonly waits = new Map<unknown, { readonly since: number; asks: number; building: boolean }>();
  /** What each object's draws asked a program for, while it is being built. */
  private readonly asked = new Map<THREE.Object3D, Set<THREE.Material>>();
  /** When a draw last built its program itself. */
  private lateAt = Number.NEGATIVE_INFINITY;
  /** Drawing what a draw left out stands for. */
  private standing = false;
  /** The look the draw answered last was given (null: none, it is drawn as it was). */
  private look: NewLook | null = null;
  /** What three leaves out of the draw being tried ({@link comes}). */
  private readonly left = new LeftOutDraws();
  /** Draws left out so far, and programs asked for (diagnostics). */
  readonly counts = { leftOut: 0, asked: 0, late: 0, asBefore: 0 };

  /**
   * @param turns the scene's lights as they change (null: a change of them builds in the frame that first draws under them).
   * @param instead hears of each material something was not drawn with yet, but with what it had before.
   */
  constructor(
    private readonly request: FirstDrawRequest,
    private readonly now: () => number = () => performance.now(),
    private readonly turns: LightingTurns | null = null,
    private readonly instead: (material: THREE.Material) => void = () => undefined,
  ) {}

  /**
   * {@link drawnWith} for what is drawn as the frame before drew it (undefined: anything else). Nearly every draw is:
   * asked first, and nothing is made for the answer.
   */
  asBefore(renderer: object, lightsNode: unknown, object: THREE.Object3D, material: THREE.Material): Worn | undefined {
    const under = this.turns === null ? lightsNode : this.turns.takes(renderer, lightsNode);
    if (under === undefined) return undefined;
    const before = this.recordOf(object, material);
    return before !== undefined && before.material === material && before.lightsNode === under && before.version === material.version ? before : undefined;
  }

  /**
   * What `draw` is drawn with: `material` under the scene's lights as they are now, or while a live frame has no
   * program for that, what it was drawn with before (null: it never was, and is left out for now).
   */
  drawnWith(renderer: object, draw: DrawArgs, material: THREE.Material): Worn | null {
    const { object } = draw;
    const live = drawnLive(renderer, draw.scene, draw.camera);
    const taking = !live && collectsDraws(renderer);
    const lightsNode = this.turns === null ? draw.lightsNode : this.turns.nodeFor(renderer, draw.scene, draw.lightsNode, live || taking);
    const before = this.recordOf(object, material);
    const same = before !== undefined && before.material === material;
    const changed = same && before.version !== material.version;
    if (same && before.lightsNode === lightsNode) {
      if (live) before.version = material.version;
      return before;
    }
    // Drawn before, under lights that are kept for it.
    const kept = same && !changed && this.turns?.usable(before.lightsNode) === true;
    if (!live) {
      // A capture shows what the screen shows; a precompile takes what it will. Lights of the capture's own are its own.
      return kept && !taking && this.turns!.usable(lightsNode) ? before : { material, lightsNode };
    }
    const at = lightsNode === draw.lightsNode ? draw : { ...draw, lightsNode };
    if (kept) return this.turned(renderer, at, material, before);
    if (changed || !this.waitsFor(renderer, at, material)) return this.given(object, material, lightsNode, false);
    return before === undefined ? null : this.asItWas(renderer, at, material, before);
  }

  /** What `draw` is drawn with while it can't be with `material` under its lights: what it had `before` (null: nothing, it is left out). */
  private asItWas(renderer: object, draw: DrawArgs, material: THREE.Material, before: Worn): Worn | null {
    // A stand-in's own last look may be long out of date: only another variant of the material it has now will do.
    if (this.standing && ownOf(before.material) !== ownOf(material)) return null;
    // Where that still has a program: under the lights it was drawn under, else the ones there are now.
    const { lightsNode } = draw;
    const under = this.turns?.usable(before.lightsNode) === true ? before.lightsNode : lightsNode;
    if (this.missing(renderer, under === lightsNode ? draw : { ...draw, lightsNode: under }, before.material) !== undefined) return null;
    if (under !== lightsNode) this.turns!.stays();
    this.counts.asBefore += 1;
    if (before.material !== material) this.instead(material);
    return before.lightsNode === under ? before : { material: before.material, lightsNode: under };
  }

  /** `object` is given another look: what it is drawn with from now on, if that comes ({@link comes}). */
  private given(object: THREE.Object3D, material: THREE.Material, lightsNode: unknown, turned: boolean): Worn {
    const had = this.recordOf(object, material);
    this.look = { had: had === undefined ? null : { ...had }, turned };
    return this.standing ? { material, lightsNode } : this.noteDrawn(object, material, lightsNode);
  }

  /** What is drawn under lights gone turns to the ones there are now, once its program is there and the frame has the time; `before` until then. */
  private turned(renderer: object, draw: DrawArgs, material: THREE.Material, before: Drawn): Worn {
    const turns = this.turns!;
    if (turns.mayTurn() && !this.standing) {
      const t0 = this.now();
      const waits = this.waitsFor(renderer, draw, material);
      turns.spent(this.now() - t0);
      if (!waits) return this.given(draw.object, material, draw.lightsNode, true);
    }
    turns.stays();
    return before;
  }

  /** The look the draw just answered was given (once; null: none, it is drawn as it was). */
  takeLook(): NewLook | null {
    const l = this.look;
    this.look = null;
    return l;
  }

  /** Whether `look` came: `put` draws it, and three leaves it out while the device still makes its pipeline. */
  comes(renderer: object, look: NewLook, put: () => void): boolean {
    const t0 = this.now();
    this.left.clear();
    notingLeftOut(renderer, this.left, put);
    const came = !this.left.any();
    if (look.turned) this.turns!.spent(this.now() - t0, came);
    return came;
  }

  /** What `draw` is drawn with now that `look`, `material` under its lights, did not come (null: nothing, it is left out). The next frame tries it anew. */
  without(renderer: object, draw: DrawArgs, material: THREE.Material, look: NewLook): Worn | null {
    const { had } = look;
    if (had !== null) {
      Object.assign(this.recordOf(draw.object, material)!, had);
      return this.asItWas(renderer, draw, material, had);
    }
    this.counts.leftOut += 1;
    if (Array.isArray((draw.object as THREE.Mesh).material)) this.drawnGroups.get(draw.object)?.delete(ownOf(material));
    else this.drawn.delete(draw.object);
    return null;
  }

  private waitsFor(renderer: object, draw: DrawArgs, material: THREE.Material): boolean {
    const { object } = draw;
    // A stand-in without its program is no help: left out, and none is built for it.
    if (this.standing) return this.missing(renderer, draw, material) !== undefined;
    // What has no parent is no draw of the scene's own, unless it is told what it stands for.
    if (object.parent === null && standInsOf(object, draw.scene) === undefined) return false;
    const missing = this.missing(renderer, draw, material);
    if (missing === undefined) {
      if (texturesThere(renderer, material)) return false;
      this.counts.leftOut += 1;
      return true;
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
      return false;
    }
    if (wait?.building === true && waited >= FIRST_DRAW_HURRY_MS) buildPacerOf(renderer).hurry();
    if (wait === undefined || (!wait.building && wait.asks < FIRST_DRAW_ASKS)) {
      // One from long ago says nothing: its program was there and has been let go since.
      if (wait === undefined || waited >= FIRST_DRAW_WAIT_MS) this.waits.set(missing, (wait = { since: now, asks: 0, building: false }));
      const waiting = wait;
      waiting.building = true;
      waiting.asks += 1;
      this.counts.asked += 1;
      const forObject = this.asked.get(object) ?? new Set<THREE.Material>();
      this.asked.set(object, forObject.add(material));
      this.request(object, (tried) => {
        waiting.building = false;
        if (!tried) this.waits.delete(missing);
        if (forObject.delete(material) && forObject.size === 0) this.asked.delete(object);
      });
    }
    this.counts.leftOut += 1;
    return true;
  }

  /**
   * What a precompile that takes `object` with `worn` builds besides: the variants of the same material its draws wait
   * for. An object wears another for a frame now and then (the one that writes a lit surface's colours into the light's
   * cache), and is taken in between: asked for like that and built as it was then, that program was never there, and the
   * draw built it in a frame after all.
   */
  awaited(object: THREE.Object3D, worn: THREE.Material): readonly THREE.Material[] {
    const all = this.asked.size === 0 ? undefined : this.asked.get(object);
    return all === undefined ? NONE : [...all].filter((m) => m !== worn && ownOf(m) === ownOf(worn));
  }

  /** `object` is drawn from now on as nobody saw it before: left out again until it has its program. */
  forget(object: THREE.Object3D): void {
    this.drawn.delete(object);
    this.drawnGroups.delete(object);
  }

  /** Whether a live frame drew `object` already. */
  drewBefore(object: THREE.Object3D): boolean {
    return this.drawn.has(object) || this.drawnGroups.has(object);
  }

  /** Whether the frames draw `object` by now: a live one did, under lights something may still be drawn under. */
  draws(object: THREE.Object3D): boolean {
    const last = this.drawn.get(object);
    return last === undefined ? this.drawnGroups.has(object) : this.turns === null || this.turns.usable(last.lightsNode);
  }

  /** What a live frame last drew `object` with (of an object with several materials: its group of `material`). */
  private recordOf(object: THREE.Object3D, material: THREE.Material): Drawn | undefined {
    return Array.isArray((object as THREE.Mesh).material) ? this.drawnGroups.get(object)?.get(ownOf(material)) : this.drawn.get(object);
  }

  private noteDrawn(object: THREE.Object3D, material: THREE.Material, lightsNode: unknown): Drawn {
    const had = this.recordOf(object, material);
    if (had !== undefined) {
      had.material = material;
      had.lightsNode = lightsNode;
      had.version = material.version;
      return had;
    }
    const drawn: Drawn = { material, lightsNode, version: material.version };
    if (!Array.isArray((object as THREE.Mesh).material)) this.drawn.set(object, drawn);
    else {
      let of = this.drawnGroups.get(object);
      if (of === undefined) this.drawnGroups.set(object, (of = new WeakMap()));
      of.set(ownOf(material), drawn);
    }
    return drawn;
  }

  /** `draw` for each mesh `object`, a draw of `scene`, stands for (none when it names none): those without a program are left out. */
  drawStandIns(object: THREE.Object3D, scene: THREE.Object3D, draw: (m: THREE.Mesh, material: THREE.Material) => void): void {
    const of = standInsOf(object, scene);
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

/** Whether a live frame of `scene` drew `object` already (true too where nothing of it waits for programs). */
export function drawnBefore(scene: THREE.Object3D, object: THREE.Object3D): boolean {
  return byScene.get(scene)?.drewBefore(object) !== false;
}

/**
 * Whether a live frame of `scene` may leave `object` out: none drew it yet, or only under lights gone since. Asked in a
 * frame after its draw, whether it was left out of that one.
 */
export function mayBeLeftOut(scene: THREE.Object3D, object: THREE.Object3D): boolean {
  return byScene.get(scene)?.draws(object) === false;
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
    if (first === undefined) {
      base.call(this, object, scene, camera, geometry, material, group, lightsNode, clippingContext, passId);
      return;
    }
    let worn: Worn | null | undefined = first.asBefore(this as object, lightsNode, object, material);
    if (worn === undefined) {
      const draw: DrawArgs = { object, scene, camera, lightsNode, clippingContext, passId };
      worn = first.drawnWith(this as object, draw, material);
      const look = first.takeLook();
      if (worn !== null && look !== null) {
        const { material: own, lightsNode: under } = worn;
        if (first.comes(this as object, look, () => base.call(this, object, scene, camera, geometry, own, group, under, clippingContext, passId))) return;
        worn = first.without(this as object, { ...draw, lightsNode: under }, own, look);
      }
      if (worn === null) {
        first.drawStandIns(object, scene, (m, own) => (this as { renderObject: RenderObjectFn }).renderObject(m, scene, camera, m.geometry, own, null, lightsNode, clippingContext, passId));
        return;
      }
    }
    base.call(this, object, scene, camera, geometry, worn.material, group, worn.lightsNode, clippingContext, passId);
    if (collectsDraws(this as object)) for (const m of first.awaited(object, worn.material)) base.call(this, object, scene, camera, geometry, m, group, worn.lightsNode, clippingContext, passId);
  };
}
