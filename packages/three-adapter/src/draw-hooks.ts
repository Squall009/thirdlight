/**
 * What an object's own code round its draw (`onBeforeRender`, `onAfterRender`) may have done.
 *
 * three runs it before every draw of the object, whatever the draw reads: a hook can write a value a program reads, and
 * nothing tells. Most of the engine's own only choose what part of the object's buffers the pass at hand draws: a range,
 * a count of copies, a list of the graphics card's to take them from. A draw with such a hook can be drawn again as it
 * was once the hook has chosen (`kept-draws.ts`); so those are named here.
 */
import * as THREE from 'three';

type BeforeRender = THREE.Object3D['onBeforeRender'];
type AfterRender = THREE.Object3D['onAfterRender'];

/** three's own, which do nothing. */
export const NO_BEFORE_RENDER: BeforeRender = THREE.Object3D.prototype.onBeforeRender;
export const NO_AFTER_RENDER: AfterRender = THREE.Object3D.prototype.onAfterRender;

const choosing = new WeakSet<BeforeRender | AfterRender>();

/**
 * `hook`, named as one that only chooses what the draw takes of its object: of the geometry's draw range, its count of
 * copies, its indirect arguments, what is written into its copies' columns, and what the refresh rules of the object's
 * programs ask by themselves (`observer-refresh.ts`). Never a material's or a program's value.
 */
export function choosesWhatIsDrawn<T extends BeforeRender | AfterRender>(hook: T): T {
  choosing.add(hook);
  return hook;
}

/** Whether `object`'s code round its draw changes nothing but what the draw takes of it. */
export function drawsAsChosen(object: THREE.Object3D): boolean {
  const { onBeforeRender: before, onAfterRender: after } = object;
  return (before === NO_BEFORE_RENDER || choosing.has(before)) && (after === NO_AFTER_RENDER || choosing.has(after));
}
