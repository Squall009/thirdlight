/**
 * The scene's lights change, and no frame waits for it.
 *
 * Three builds every lit program for the scene's lights, its fog and its sky: a lamp of a new kind, a light that casts
 * where none did, and every program on the screen is another one. The picture used to stand still until all of them
 * were built again. And with all of them there, the frame after it made every draw again, a tenth of a millisecond
 * each: with a few hundred in view, two or three frames' time.
 *
 * Here a change is a turn. What is on the screen goes on being drawn under the lights it is drawn under: their node
 * is kept as it was, its list and its share of the programs' key, and the scene's programs for the lights as they are
 * now are built in the background. Once they are there each object turns to them, as many in a frame as a slice of it
 * takes (`first-draws.ts` asks, draw by draw). What is drawn for the first time meanwhile is drawn under the new
 * lights from the start.
 *
 * What the programs of lights gone read (a sun's shadow maps) is let go only when nothing is drawn with them any more
 * ({@link LightingTurns.retire}); a light let go without that ends the turn at once, and the next picture waits for the
 * programs as before. A light's new values reach the draws of both sides alike. What only the new programs can draw (a
 * lamp of a new kind) is best kept out until the turn is over ({@link LightingTurns.over}), or it would come up object
 * by object.
 */
import type * as THREE from 'three';
import { frameArbiter } from '@thirdlight/shared';

import { isClusteredLights } from './cluster-lights';
import { drawsUnder, type KeptLights } from './node-builds';
import type { PrecompileGate } from './precompile-gate';
import { dedupedSceneDrawables, relitWarmDraw, type ProgramWarmer } from './program-warmer';

/** The longest (ms) draws are kept under lights gone once the programs for the new ones are built: a draw whose program never comes is not waited for. */
export const TURN_LEFT_MS = 10_000;
/** Render objects of lights gone let go in one frame. */
export const TURN_FREED_A_FRAME = 32;
/** A frame's interval while no host set one (ms). */
const FRAME_MS = 1000 / 60;

/** three's lights node. */
interface LightsNode extends KeptLights {
  setLights(lights: readonly THREE.Light[]): unknown;
  getLights(): THREE.Light[];
}

/** What tells that it is let go. */
interface Disposing {
  addEventListener(type: 'dispose', fn: (e: { target: unknown }) => void): void;
  removeEventListener(type: 'dispose', fn: (e: { target: unknown }) => void): void;
}

interface RendererLike {
  readonly info?: { readonly calls?: number };
  readonly lighting?: { getNode(scene: object): LightsNode; createNode(lights?: THREE.Light[]): LightsNode };
  readonly _nodes?: { getCacheKey?(scene: object, lightsNode: object): unknown } | null;
}

/** The scene's lights of one time, as the programs drawn under them were built for. */
interface Age {
  readonly node: LightsNode;
  readonly key: unknown;
  readonly lights: THREE.Light[];
}

export interface LightingTurnsHost {
  /** The scene's programs are other ones from now on: build them in the background, and `built` once they are there. */
  readonly build: (built: () => void) => void;
  /** What programs on the screen read is gone: the next picture waits for the ones that replace them. */
  readonly lost: () => void;
  /** Draw another frame (a view drawn on demand: some of it is still to turn). */
  readonly drawAgain: () => void;
  /** What will be in the picture comes in unseen (`unseen-scene.ts`): nobody misses what a frame lacks. */
  readonly unseen?: () => boolean;
  readonly now?: () => number;
}

/** What lights a scene without textures of its own: its programs read nothing that goes with it. */
function numbersOnly(l: THREE.Light): boolean {
  const o = l as { isPointLight?: boolean; isSpotLight?: boolean; isAmbientLight?: boolean; isHemisphereLight?: boolean; isDirectionalLight?: boolean };
  // A point or spot light's maps are the clusters', and theirs last as long as the renderer (cluster-gpu.ts).
  return o.isPointLight === true || o.isSpotLight === true || o.isAmbientLight === true || o.isHemisphereLight === true || (o.isDirectionalLight === true && !l.castShadow) || isClusteredLights(l);
}

export class LightingTurns {
  private renderer: object | null = null;
  /** The lights as they are now. */
  private age: Age | null = null;
  /** Lights gone that some draws are still made for. */
  private older: Age[] = [];
  /** The lights of a picture made ahead ({@link ahead}): nothing on the screen is drawn under them yet. */
  private next: Age | null = null;
  private taking = false;
  /** A frame was drawn under `age` since it began (or since the last {@link cut}): what is on the screen was drawn so. */
  private shown = false;
  /** The render call looked at last, the node it was handed and the one its draws take. */
  private readonly call = { id: -1, handed: null as unknown, takes: null as unknown };
  /** Turns begun so far; the last one's programs are asked for, and there. */
  private turns = 0;
  private asked = true;
  private builtAt: number | null = null;
  /** Lights went unseen in this frame, with everything drawn under them. */
  private wentUnseen = false;
  /** Something was drawn under older lights in this frame. */
  private olderDrawn = false;
  /** ms this frame has for draws that turn (null: none asked yet), and spent on them. */
  private slice: number | null = null;
  private spentMs = 0;
  /** Frames drawn, and the last one that drew nothing under older lights. */
  private frames = 0;
  private overAt = -1;
  /** What waits to be let go, each since a frame. */
  private retired: { readonly since: number; readonly dispose: () => void }[] = [];
  /** Nodes no draw is made for any more, and their render objects not let go yet. */
  private readonly gone = new WeakSet<object>();
  private freeing: { dispose(): void }[] = [];
  /** Lights whose going ends a turn at once (each listened to while its programs may be on the screen). */
  private readonly watched = new Set<THREE.Light>();
  private readonly now: () => number;
  /** Turns taken, draws that turned, and lights let go with their programs still drawn (diagnostics). */
  readonly counts = { turns: 0, turned: 0, lost: 0 };

  constructor(private readonly host: LightingTurnsHost) {
    this.now = host.now ?? (() => performance.now());
  }

  /**
   * The lights node this render call's draws of `scene` take for `lightsNode`, the one three hands out: the scene's
   * own is answered with the one kept for its lights as they are now. `turning`: a live frame, or a precompile
   * taking the draws of the next ones; any other pass (a capture without the fog) is no change of the scene's lights
   * and keeps three's own where they differ in it.
   */
  nodeFor(renderer: object, scene: object, lightsNode: unknown, turning: boolean): unknown {
    const taken = this.takes(renderer, lightsNode);
    if (taken !== undefined) return taken;
    const r = renderer as RendererLike;
    const id = r.info?.calls;
    const c = this.call;
    if (id === undefined || typeof r._nodes?.getCacheKey !== 'function' || r.lighting?.getNode(scene) !== lightsNode) return lightsNode;
    if (renderer !== this.renderer) {
      if (!turning) return lightsNode;
      this.reset(renderer);
    }
    const own = lightsNode as LightsNode;
    const key = r._nodes.getCacheKey(scene, own);
    if (this.taking) this.takeAhead(r, own, key);
    else if (this.age !== null && key === this.age.key) this.follow(this.age, own.getLights());
    else if (turning) this.turn(r, own, key);
    else return own;
    c.id = id;
    c.handed = lightsNode;
    return (c.takes = (this.taking ? this.next : this.age)!.node);
  }

  /**
   * `take`, whose draws are made for a picture to come (`next-picture.ts`), under the scene's lights as they are while
   * it runs. What is on the screen has nothing to turn to: its lights are another list.
   */
  ahead<T>(take: () => T): T {
    this.taking = true;
    try {
      return take();
    } finally {
      this.taking = false;
    }
  }

  /** Whether the draws made ahead are made for the lights `scene` has now. */
  aheadHolds(scene: THREE.Object3D, camera: THREE.Camera): boolean {
    const r = this.renderer as RendererLike | null;
    if (this.next === null || r === null) return false;
    const lights: THREE.Light[] = [];
    scene.traverseVisible((o) => {
      if ((o as THREE.Light).isLight === true && o.layers.test(camera.layers)) lights.push(o as THREE.Light);
    });
    return r._nodes!.getCacheKey!(scene, r.lighting!.createNode(lights)) === this.next.key;
  }

  /** The next frame is the picture made ahead, all of it: nothing is drawn under the lights before it any more. */
  land(): void {
    for (const a of this.older) this.drop(a);
    this.older = [];
    if (this.age !== null) this.drop(this.age);
    this.age = this.next;
    this.next = null;
    for (const l of this.age?.lights ?? []) this.watch(l);
    this.unwatch();
    this.turns += 1;
    this.asked = true;
    this.builtAt = null;
    this.freeGone();
  }

  /** The picture made ahead is not drawn after all. */
  noneAhead(): void {
    if (this.next === null) return;
    this.drop(this.next);
    this.next = null;
    this.freeGone();
  }

  /** {@link nodeFor} as this render call was answered already (undefined: it was not asked yet). */
  takes(renderer: object, lightsNode: unknown): unknown {
    const c = this.call;
    return (renderer as RendererLike).info?.calls === c.id && lightsNode === c.handed && renderer === this.renderer ? c.takes : undefined;
  }

  /** Whether draws may still be made under `node`: the lights now, or some a turn keeps. */
  usable(node: unknown): boolean {
    return node === this.age?.node || this.older.some((a) => a.node === node);
  }

  /** Whether one more draw may turn to the lights as they are now in this frame: their programs are there, and its slice is not spent. */
  mayTurn(): boolean {
    if (this.builtAt === null) return false;
    this.slice ??= frameArbiter.grant('drawTurn', frameArbiter.intervalMs ?? FRAME_MS);
    return this.spentMs < this.slice;
  }

  /** A draw turned (or was looked at for it) in `ms`. */
  spent(ms: number, turned = false): void {
    this.spentMs += ms;
    if (turned) this.counts.turned += 1;
  }

  /** A live frame draws something under older lights. */
  stays(): void {
    this.olderDrawn = true;
  }

  /** Whether something on the screen is still drawn under lights that left. */
  get underway(): boolean {
    return this.older.length > 0;
  }

  /** The stamp of now, for {@link over}. */
  get stamp(): number {
    return this.frames;
  }

  /**
   * Whether what changed at `stamp` can be shown whole: a frame was drawn since with every draw under the lights as
   * they are, or none is on the screen yet (or none of it is seen) and the next picture has all its programs.
   */
  over(stamp: number): boolean {
    return this.overAt > stamp || ((!this.shown || this.unseen()) && this.older.length === 0);
  }

  private unseen(): boolean {
    return this.host.unseen?.() === true;
  }

  /**
   * Let go of something the programs of lights that are leaving may read, with `dispose`: at once while no frame is
   * drawn, else after the first one that draws nothing with them.
   */
  retire(dispose: () => void): void {
    if (this.age === null || (!this.shown && this.older.length === 0)) dispose();
    else this.retired.push({ since: this.frames, dispose });
  }

  /** The next picture waits for its programs: nothing is drawn under older lights from here on. */
  cut(): void {
    this.shown = false;
    this.dropOlder();
  }

  /** A frame was drawn. */
  frameDrawn(): void {
    this.frames += 1;
    this.shown = this.age !== null;
    if (this.slice !== null) frameArbiter.took('drawTurn', this.spentMs);
    this.slice = null;
    this.spentMs = 0;
    if (this.older.length > 0) {
      const left = this.unseen() || (this.builtAt !== null && this.now() - this.builtAt >= TURN_LEFT_MS);
      if (left || (this.builtAt !== null && !this.olderDrawn)) this.dropOlder();
      else this.host.drawAgain();
    }
    this.olderDrawn = false;
    if (this.older.length === 0) {
      this.overAt = this.frames;
      this.letGo();
    }
    this.ask();
    for (let i = 0; i < TURN_FREED_A_FRAME && this.freeing.length > 0; i += 1) this.freeing.pop()!.dispose();
  }

  /** The adapter goes: what waits to be let go goes now. */
  dispose(): void {
    this.reset(null);
    this.letGo();
  }

  /** `age`'s lights as they are listed now, with the same programs (its node lists the array itself). */
  private follow(age: Age, now: readonly THREE.Light[]): void {
    const had = age.lights;
    let same = now.length === had.length;
    for (let i = 0; same && i < now.length; i += 1) same = now[i] === had[i];
    if (same) return;
    had.length = 0;
    for (const l of now) {
      had.push(l);
      if (age !== this.next) this.watch(l);
    }
  }

  private watch(l: THREE.Light): void {
    if (numbersOnly(l) || this.watched.has(l)) return;
    this.watched.add(l);
    (l as unknown as Disposing).addEventListener('dispose', this.onDispose);
  }

  /** Lights that are not among those now are not listened to any more. */
  private unwatch(): void {
    for (const l of this.watched) {
      if (this.age?.lights.includes(l) === true) continue;
      this.watched.delete(l);
      (l as unknown as Disposing).removeEventListener('dispose', this.onDispose);
    }
  }

  private takeAhead(r: RendererLike, own: LightsNode, key: unknown): void {
    if (this.next?.key !== key) {
      this.noneAhead();
      this.next = this.begin(r, own, key, true);
    } else this.follow(this.next!, own.getLights());
  }

  private begin(r: RendererLike, own: LightsNode, key: unknown, ahead = false): Age {
    const node = r.lighting!.createNode([]);
    node.keptKey = key;
    const age: Age = { node, key, lights: [] };
    node.setLights(age.lights);
    if (ahead) age.lights.push(...own.getLights());
    else this.follow(age, own.getLights());
    return age;
  }

  /** The scene's programs are keyed by `key` from here on. */
  private turn(r: RendererLike, own: LightsNode, key: unknown): void {
    const was = this.age;
    // Back to lights whose programs are still on the screen: what never left them has nothing to turn to.
    const back = this.older.findIndex((a) => a.key === key);
    if (back >= 0) {
      this.age = this.older.splice(back, 1)[0]!;
      this.age.node.past = false;
      this.follow(this.age, own.getLights());
    } else this.age = this.begin(r, own, key);
    if (was === null) return;
    was.node.past = true;
    if (this.shown && !this.unseen()) this.older.push(was);
    else {
      this.drop(was);
      this.wentUnseen ||= this.shown;
    }
    this.shown = false;
    if (this.older.length === 0) return;
    this.turns += 1;
    this.counts.turns += 1;
    this.asked = false;
    this.builtAt = null;
  }

  /** Ask for the programs of a turn begun in this frame (after it, not in the middle of its draws). */
  private ask(): void {
    if (this.wentUnseen) {
      this.wentUnseen = false;
      this.host.lost();
    }
    if (this.asked) return;
    this.asked = true;
    if (this.older.length === 0) return;
    const mine = this.turns;
    this.host.build(() => {
      if (mine !== this.turns) return;
      this.builtAt = this.now();
      this.host.drawAgain();
    });
    this.host.drawAgain();
  }

  private dropOlder(): void {
    if (this.older.length === 0) return;
    for (const a of this.older) this.drop(a);
    this.older = [];
    this.freeGone();
  }

  /** What was made to draw under lights gone goes, a little a frame. */
  private freeGone(): void {
    if (this.renderer !== null) this.freeing = drawsUnder(this.renderer, (n) => typeof n === 'object' && n !== null && this.gone.has(n));
  }

  private drop(a: Age): void {
    this.gone.add(a.node);
    a.node.past = true;
    a.lights.length = 0;
  }

  /** What waited goes: nothing reads it. */
  private letGo(): void {
    this.unwatch();
    if (this.retired.length === 0) return;
    const now = this.retired;
    this.retired = [];
    for (const x of now) {
      if (x.since < this.frames || this.age === null) x.dispose();
      else this.retired.push(x);
    }
  }

  /** A light went with programs on the screen that read it. */
  private readonly onDispose = (e: { target: unknown }): void => {
    const l = e.target as THREE.Light;
    (l as unknown as Disposing).removeEventListener('dispose', this.onDispose);
    this.watched.delete(l);
    if (!this.shown && this.older.length === 0) return;
    this.counts.lost += 1;
    this.cut();
    this.host.lost();
  };

  private reset(renderer: object | null): void {
    this.dropOlder();
    this.noneAhead();
    if (this.age !== null) this.drop(this.age);
    this.age = null;
    this.shown = false;
    this.renderer = renderer;
    this.call.id = -1;
    this.call.handed = this.call.takes = null;
    this.asked = true;
    this.builtAt = null;
    this.freeing = [];
  }
}

/** What a scene's turns are built with: its warmer, the gate that holds the picture, and the view it is drawn from. */
export interface SceneTurnsParts {
  readonly scene: THREE.Scene;
  readonly unseen: () => boolean;
  readonly gate: () => PrecompileGate;
  readonly warmer: () => ProgramWarmer;
  readonly camera: () => THREE.Camera | null;
  readonly drawAgain: () => void;
}

/** The turns of a scene whose programs a warmer builds ahead: everything in view first drawn, and what was built ahead before and is not shown now. */
export function sceneTurns(p: SceneTurnsParts): LightingTurns {
  return new LightingTurns({
    build: (built) => {
      p.gate().turned();
      p.warmer().add(relitWarmDraw(() => [...new Set([...dedupedSceneDrawables(p.scene, p.camera() ?? undefined), ...p.warmer().representatives()])], built));
    },
    lost: () => {
      p.gate().want();
      p.drawAgain();
    },
    drawAgain: p.drawAgain,
    unseen: p.unseen,
  });
}
