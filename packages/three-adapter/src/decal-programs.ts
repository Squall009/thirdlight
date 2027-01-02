/**
 * Decal programs built ahead of the frame that shows them. An object a
 * projected decal comes to reach (a prop whose batch gains a member by one, a
 * character walking over a mark) needs its material's decal variant, a program
 * of its own: 10-17 ms of main thread when the draw builds it, a missed frame
 * each time. A live frame draws such an object with the program it already has
 * instead, without the decal, while the variant's is built in the background;
 * the decal shows a few frames late.
 *
 * Only a live colour pass waits: a capture, a probe or a cached map draws once
 * and must hold the decal, and a precompile is what builds the program. An
 * object with no plain program built either has nothing to be drawn with
 * meanwhile, so it builds the variant's at once (one build, not two).
 *
 * Behind a loading screen both programs are made of everything a decal may
 * come to lie on (`DecalPrograms.ahead`): the first shots of a fight mark a
 * dozen materials at once, and each would be a build in play.
 */
import type * as THREE from 'three';

import { drawnLive, drawProgram, type DrawArgs } from './node-builds';
import { STAND_INS_KEY } from './first-draws';
import type { WarmDraw } from './program-warmer';

/** How long (ms) an object is drawn without its decals while their program is built; past it the draw builds the program itself. */
export const DECAL_PROGRAM_WAIT_MS = 2_000;

/** Build the program `object` draws its decals with, in the background; `done` once it is built or given up on (`true`), or once `object` went first (`false`). */
export type DecalProgramRequest = (object: THREE.Object3D, done: (tried: boolean) => void) => void;

const DOUBLE_SIDE = 2 satisfies typeof THREE.DoubleSide;

/** The decal programs of one scene still to be built. */
export class DecalPrograms {
  /** The variant each object last drew with: asked every draw, so nothing else is looked up once it is there. */
  private readonly drawn = new WeakMap<THREE.Object3D, THREE.Material>();
  /** Programs being built, by three's program key: until when the draws wait for each (0: no longer). */
  private readonly waits = new Map<unknown, number>();

  constructor(
    private readonly request: DecalProgramRequest,
    private readonly now: () => number = () => performance.now(),
    /** Whether nobody sees frames yet (a start, a level behind its loading screen): what is precompiled now has the program for its decals made with its own, reached by one or not. */
    readonly ahead: () => boolean = () => false,
  ) {}

  /** The variant `object` draws its decals with (null: it has drawn none yet). */
  shownWith(object: THREE.Object3D): THREE.Material | null {
    return this.drawn.get(object) ?? null;
  }

  /** Whether this draw goes without its decals for now: `variant` has no program yet and `plain` has. */
  waitsFor(renderer: object, draw: DrawArgs, variant: THREE.Material, plain: THREE.Material): boolean {
    const { object } = draw;
    if (this.drawn.get(object) === variant) return false;
    if (!drawnLive(renderer, draw.scene, draw.camera)) return false;
    // Two draws of two programs each (back, then front): not worth a second answer.
    if (variant.transparent && variant.side === DOUBLE_SIDE && !variant.forceSinglePass) return false;
    const program = drawProgram(renderer, draw, variant);
    if (program === null) return false;
    const until = this.waits.get(program.key);
    // While it is being built its pipeline may still be on the way (three skips such a draw): waited for to the end.
    if ((until === undefined ? program.built : until <= this.now()) || drawProgram(renderer, draw, plain)?.built !== true) {
      if (until !== undefined && until <= this.now()) this.waits.delete(program.key);
      this.drawn.set(object, variant);
      return false;
    }
    if (until === undefined) {
      this.waits.set(program.key, this.now() + DECAL_PROGRAM_WAIT_MS);
      // Kept as over rather than forgotten: a program the build did not make is then built by the draw, not asked for again.
      this.request(object, (tried) => void (tried ? this.waits.set(program.key, 0) : this.waits.delete(program.key)));
    }
    return true;
  }
}

/**
 * The held draw that builds the program `object` is waiting for as it is drawn now: nothing is hidden for it, `done`
 * once (`true`: it is built, or was given up on; `false`: `object` left the scene first, and what else waits for the
 * program has to ask for it itself).
 */
export function awaitedWarmDraw(kind: 'decals' | 'first-draw', object: THREE.Object3D, done: (tried: boolean) => void): WarmDraw {
  let told = false;
  const tell = (tried: boolean): void => {
    if (told) return;
    told = true;
    done(tried);
  };
  return {
    kind,
    background: true,
    wanted: () => true,
    objects: () => [object],
    hold: () => undefined,
    release: () => tell(true),
    alive: () => {
      // A merged draw is never in the scene: it names what it stands for as long as it is one.
      if (object.parent !== null || object.userData[STAND_INS_KEY] !== undefined) return true;
      tell(false);
      return false;
    },
  };
}

const byScene = new WeakMap<object, DecalPrograms>();

/** Have `scene`'s decal programs built ahead (without: each at its first draw). */
export function attachDecalPrograms(scene: THREE.Object3D, programs: DecalPrograms): void {
  byScene.set(scene, programs);
}

/** The decal programs attached to `scene` (undefined: none). */
export function decalProgramsOf(scene: THREE.Object3D): DecalPrograms | undefined {
  return byScene.get(scene);
}
