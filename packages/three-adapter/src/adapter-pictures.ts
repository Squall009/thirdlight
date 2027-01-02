/**
 * The further pictures of an adapter's scene (`SceneAdapter.addPicture`): what a page asks each of them, and where a
 * place is in one.
 */
import * as THREE from 'three';

import type { AdapterParts } from './adapter-parts';
import type { AimedCamera } from './aimed-camera';
import { CanvasFit, type CanvasFitHost, type CanvasLike } from './canvas-fit';
import type { UnderwaterEye } from './fluid-underwater';
import type { RenderGraph } from './render-graph';
import { removeSeat, takesSeats } from './renderer-seats';
import type { PictureRuntime } from './scene-picture';

/** A place in the world: a point, or where an object is, and how far from there. */
export interface PlaceTarget {
  readonly entityId?: string;
  readonly point?: readonly number[];
  readonly offset?: readonly number[];
}

/** One more picture of the scene, on a canvas of its own and through another view of the game. */
export interface FurtherPicture {
  /** Nobody sees it now: from the next frame on it is not drawn (or again). */
  rest(rests: boolean): void;
  /** Frames it was drawn in (none while the programs of its image effects are being made). */
  readonly frames: number;
  /** The renderer draws one picture only: this one never comes. */
  readonly refused: boolean;
  /** Where a place is in this picture, as `SceneAdapter.projectToScreen` says it of the first. */
  projectToScreen(target: PlaceTarget, out: number[]): boolean;
  /** Where its camera is. */
  cameraEye(): readonly number[] | null;
  /** Its eye in the worlds' fluids (`SceneAdapter.underwaterEye`). */
  underwaterEye(): UnderwaterEye | null;
  /** Its exposure is this near the first picture's (0–1): two that become one are as bright as each other. */
  exposeNear(share: number): void;
  /** It is drawn no more, and what was its own goes. */
  remove(): void;
}

const at = new THREE.Vector3();
const ahead = new THREE.Vector3();
const world: number[] = [0, 0, 0];

/** Where a place is in the picture `camera` sees (0–1 from the left and from the top), and whether it lies before it; false: no such place. */
export function placeInPicture(graph: Pick<RenderGraph, 'world'>, camera: AimedCamera, target: PlaceTarget, out: number[]): boolean {
  if (typeof target.entityId === 'string') {
    if (!graph.world.position(target.entityId, world)) return false;
    at.set(world[0]!, world[1]!, world[2]!);
  } else if (target.point !== undefined && target.point.length === 3) at.set(target.point[0]!, target.point[1]!, target.point[2]!);
  else return false;
  if (target.offset !== undefined && target.offset.length === 3) at.set(at.x + target.offset[0]!, at.y + target.offset[1]!, at.z + target.offset[2]!);
  if (!Number.isFinite(at.x) || !Number.isFinite(at.y) || !Number.isFinite(at.z)) return false;
  camera.updateMatrixWorld();
  // In front: the point's depth in camera space is negative (cameras look down −Z).
  const front = ahead.copy(at).applyMatrix4(camera.matrixWorldInverse).z < 0;
  at.project(camera);
  // A place behind the camera projects mirrored through the middle of the view: turned back, it is on the side one
  // turns to for seeing it.
  const side = front ? 1 : -1;
  const { x: ax, y: ay } = camera.aim;
  out[0] = 0.5 + ax + side * (at.x / 2 - ax);
  out[1] = 0.5 - ay - side * (at.y / 2 - ay);
  out[2] = front ? 1 : 0;
  return true;
}

/** Where a camera stands. */
export const eyeOf = (camera: THREE.Camera): readonly number[] => {
  const e = camera.matrixWorld.elements;
  return [e[12]!, e[13]!, e[14]!];
};

/** One more picture of the scene `p` draws, on `canvas`, as `view` has it. */
export function addPicture(p: AdapterParts, fit: CanvasFitHost, canvas: unknown, view: PictureRuntime): FurtherPicture {
  const { pictures, state, graph } = p;
  const own = new CanvasFit(canvas as CanvasLike, fit);
  own.measure();
  const picture = pictures.add(own, () => view);
  const { camera } = picture;
  let gone = false;
  return {
    rest: (rests) => void (picture.rests = rests),
    get frames() {
      return picture.drawn;
    },
    get refused() {
      const r = p.renderer.current();
      return r !== null && p.renderer.handle?.ready() === true && !takesSeats(r);
    },
    projectToScreen: (target, out) => !state.disposed && placeInPicture(graph, camera, target, out),
    cameraEye: () => (state.disposed ? null : eyeOf(camera)),
    underwaterEye: () => p.materials.library?.fluid.underwater.eyeOf(camera) ?? null,
    exposeNear: (share) => p.environment.renderer?.exposeNear(p.environment.renderer.adaptedExposure(), share, camera),
    remove() {
      if (gone) return;
      gone = true;
      pictures.remove(picture);
      const r = p.renderer.current();
      if (r !== null) removeSeat(r, canvas);
      own.letSharpGo();
      own.dispose();
    },
  };
}
