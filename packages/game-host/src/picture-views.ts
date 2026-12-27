/**
 * The game as the pictures of a split screen read it: each through a view of its own, and with the middle of that where
 * the stage has it in the picture.
 */
import { DEFAULT_VIEW_ID, type ScreenAim } from '@thirdlight/project-model';
import type { Runtime } from '@thirdlight/runtime';
import type { PictureRuntime } from '@thirdlight/three-adapter';

/** Where the middle of a view lies in its picture (null: in the middle of it). */
type AimOf = () => ScreenAim | null;

const readAimed = (rt: Runtime, aim: AimOf, view?: string): NonNullable<Runtime['readCameraView']> => (p, r) => {
  const lens = rt.readCameraView?.(p, r, view) ?? null;
  const at = aim();
  return lens === null || at === null ? lens : { ...lens, aim: at };
};

/** The game as the first picture reads it, and with it the whole scene. */
export const firstView = (rt: Runtime, aim: AimOf): Runtime & PictureRuntime => answering(rt, { viewId: DEFAULT_VIEW_ID, readCameraView: readAimed(rt, aim) });

/** The view of a further player. */
export const furtherView = (rt: Runtime, view: string, aim: AimOf): PictureRuntime => ({
  viewId: view,
  readCameraView: readAimed(rt, aim, view),
  cameraView: () => rt.cameraView?.(view) ?? null,
  hiddenEntities: () => rt.hiddenEntities!(view),
  setCameraViewport: (w, h) => rt.setCameraViewport?.(w, h, view) ?? false,
});

/** An object that answers as `of` does, but for what `own` answers. */
function answering<T extends object>(of: T, own: Readonly<Record<string, unknown>>): T {
  const bound = new Map<PropertyKey, { readonly of: unknown; readonly call: unknown }>();
  return new Proxy(of, {
    get(target, key) {
      if (typeof key === 'string' && Object.hasOwn(own, key)) return own[key];
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      // A method runs on the object it is of; one made for each is kept, as an adapter asks for it every frame.
      let b = bound.get(key);
      if (b?.of !== value) bound.set(key, (b = { of: value, call: (value as (...args: unknown[]) => unknown).bind(target) }));
      return b.call;
    },
  });
}
