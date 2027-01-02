/**
 * Whoever moves an object says so, for those who keep a record of it.
 *
 * Where an object is, is sixteen numbers, and a full level has thousands of objects that never move: comparing them all
 * at every picture costs more than all that is done for those that did. They are written in one place, the render
 * graph's, which tells with {@link stirred}.
 */
import type * as THREE from 'three';

/** What somebody keeps of an object, who is told whenever that is placed. */
export interface MoveHearer {
  moved(): void;
}

/** Those who hear that objects were moved: each of `o` by itself ({@link MoveHearer}), or all of all of them. */
interface HearsMoved {
  moved(o: THREE.Object3D): void;
  hears?(o: THREE.Object3D, into: MoveHearer[]): void;
}

/** What `of` keeps of `o`, for whoever places it time and again, goes into `into`. */
export function hearersOf(of: HearsMoved, o: THREE.Object3D, into: MoveHearer[]): void {
  if (of.hears !== undefined) of.hears(o, into);
  else into.push({ moved: () => of.moved(o) });
}

/** Whoever keeps a record of objects. */
export interface ObjectReader {
  /** `o` is not what it was, or not where. */
  stirred(o: THREE.Object3D): void;
  /** The view draws others of the copies of `o`, or in another order: how many is for its hook to say. It is what it was, and where, but for the middle of its bounds. */
  recounted(o: THREE.Object3D): void;
  /** A copy of `o` that moves left the bounds of all of them, which are others now. It is sent where it lies, and nothing else of `o` is another. */
  shifted(o: THREE.Object3D): void;
}

/**
 * `object.userData[TELLS_KEY]`: a draw of many copies that says {@link recounted} of itself whenever what the view draws of
 * it changes (how many copies, which, in what order), and {@link stirred} when its copies are others or elsewhere, but for
 * a few of them that move and are sent by themselves (it says {@link shifted} once one leaves its bounds). Until it does,
 * its hook (`onBeforeRender`) gives the view's pass the same count and what its columns hold is on the card: neither need
 * be asked.
 */
export const TELLS_KEY = '__tlTells';

interface NewsCarrier extends THREE.Object3D {
  _tlNewsReader?: ObjectReader;
  _tlNewsTold?: boolean;
}

/** `reader` hears of `o` from now on (null: nobody does). False: somebody else does. */
export function hearObject(o: THREE.Object3D, reader: ObjectReader | null): boolean {
  const c = o as NewsCarrier;
  if (reader === null) {
    c._tlNewsReader = undefined;
    return true;
  }
  const other = c._tlNewsReader;
  if (other !== undefined && other !== reader) return false;
  c._tlNewsReader = reader;
  return true;
}

/** Whoever places `o` says so each time ({@link stirred}) from now on, or does not any more. */
export function tellsMoves(o: THREE.Object3D, on: boolean): void {
  (o as NewsCarrier)._tlNewsTold = on;
}

export function movesAreTold(o: THREE.Object3D): boolean {
  return (o as NewsCarrier)._tlNewsTold === true;
}

/** `o` was placed elsewhere, or something it is drawn with has ended. */
export function stirred(o: THREE.Object3D): void {
  (o as NewsCarrier)._tlNewsReader?.stirred(o);
}

/** The view draws others of the copies of `o` from now on, or in another order. */
export function recounted(o: THREE.Object3D): void {
  (o as NewsCarrier)._tlNewsReader?.recounted(o);
}

/** A copy of `o` that moves left the bounds of all of them. */
export function shifted(o: THREE.Object3D): void {
  (o as NewsCarrier)._tlNewsReader?.shifted(o);
}
