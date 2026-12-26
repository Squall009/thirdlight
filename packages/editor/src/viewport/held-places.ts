/**
 * What is held in a camera's view (`viewAttach`) in the Scene view: drawn
 * where its camera has it when Play starts, so its place in the picture is set
 * by eye, with the gizmo, and stored as the component's own. The object's
 * transform, which the game does not use for it, stays as it is.
 *
 * The camera is where its rig puts it (`camera-previews.ts`), and what the
 * component says of a place is the runtime's rule (`held-view.ts`). The Scene
 * view shows it with its own lens: a field of view of the object's own is seen
 * in the game.
 *
 * Pure (three.js maths).
 */
import type { ViewAttachComponent } from '@thirdlight/project-model';
import { authoredPlaceOf, heldPlaceOf, type CameraPose } from '@thirdlight/runtime';
import * as THREE from 'three';

import type { ProjectedEntity } from '../session/projection';
import type { GizmoTransform } from './selection-gizmo';

/** A transform that is only read. */
type Placed = { readonly [K in keyof GizmoTransform]: readonly number[] };

export interface HeldPlacesHost {
  readonly entity: (id: string) => ProjectedEntity | undefined;
  /** An object's own transform as it is drawn now. */
  readonly localOf: (id: string) => Placed | null;
}

interface Held {
  readonly camera: string;
  readonly authored: ViewAttachComponent;
  /** From the camera's axes to its parent's. */
  readonly toParent: THREE.Matrix4;
  /** Its own transform where the camera has it. */
  readonly local: GizmoTransform;
}

const matrixOf = ({ position: p, rotation: q, scale: s }: Placed): THREE.Matrix4 =>
  new THREE.Matrix4().compose(new THREE.Vector3(p[0], p[1], p[2]), new THREE.Quaternion(q[0], q[1], q[2], q[3]), new THREE.Vector3(s[0], s[1], s[2]));

function transformOf(m: THREE.Matrix4): GizmoTransform {
  const [position, rotation, scale] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
  m.decompose(position, rotation, scale);
  return { position: position.toArray(), rotation: rotation.toArray(), scale: scale.toArray() };
}

/** What a drag may leave behind by its arithmetic alone. */
const SAME = 1e-5;
const same = (a: readonly number[], b: readonly number[]): boolean => a.every((v, i) => Math.abs(v - b[i]!) < SAME);
/** A number to a tenth of a millimetre (a turn or a size: finer than the eye can tell). */
const tidy = (v: number, digits: number): number => Math.round(v * 10 ** digits) / 10 ** digits + 0;

export class HeldPlaces {
  private readonly objects = new Map<string, Held>();

  constructor(private readonly host: HeldPlacesHost) {}

  /**
   * The held objects among `entities`, by where their cameras are (`poses`);
   * `live` is the camera that holds what names none. Answers which of the
   * objects held so far are not any more.
   */
  sync(entities: readonly ProjectedEntity[], poses: ReadonlyMap<string, CameraPose>, live: () => string | null): string[] {
    const gone = new Set(this.objects.keys());
    let first: string | null | undefined;
    for (const e of entities) {
      const authored = e.components['viewAttach'] as ViewAttachComponent | undefined;
      if (authored === undefined) continue;
      const camera = authored.camera ?? (first === undefined ? (first = live()) : first);
      const pose = camera === null ? undefined : poses.get(camera);
      if (camera === null || pose === undefined) continue;
      gone.delete(e.id);
      const view = matrixOf({ position: pose.position, rotation: pose.rotation, scale: [1, 1, 1] });
      const toParent = this.parentWorld(e).invert().multiply(view);
      const p = heldPlaceOf(authored);
      const place = matrixOf({ position: p.slice(0, 3), rotation: p.slice(3, 7), scale: p.slice(7, 10) });
      this.objects.set(e.id, { camera, authored, toParent, local: transformOf(place.premultiply(toParent)) });
    }
    for (const id of gone) this.objects.delete(id);
    return [...gone];
  }

  has(id: string): boolean {
    return this.objects.has(id);
  }

  ids(): string[] {
    return [...this.objects.keys()];
  }

  /** The camera an object is held in (null: it is not held). */
  cameraOf(id: string): string | null {
    return this.objects.get(id)?.camera ?? null;
  }

  /** Its own transform where the camera has it (null: it is not held). */
  localOf(id: string): GizmoTransform | null {
    return this.objects.get(id)?.local ?? null;
  }

  /** Its component once a drag has left it at `t`, its own transform as drawn: what the drag left alone stays as authored (null: it is not held). */
  edit(id: string, t: Placed): ViewAttachComponent | null {
    const o = this.objects.get(id);
    if (o === undefined) return null;
    const m = transformOf(matrixOf(t).premultiply(o.toParent.clone().invert()));
    const now = authoredPlaceOf([...m.position, ...m.rotation, ...m.scale]);
    const was = authoredPlaceOf(heldPlaceOf(o.authored));
    // A turn and its negative are the same: the one with the positive last number is kept.
    const sign = now.rotation[3] < 0 ? -1 : 1;
    const [x, y, z, w] = now.rotation;
    const turned = Math.abs(x * was.rotation[0] + y * was.rotation[1] + z * was.rotation[2] + w * was.rotation[3]) < 1 - SAME ** 2;
    return {
      ...o.authored,
      ...(same(now.position, was.position) ? {} : { position: [tidy(now.position[0], 4), tidy(now.position[1], 4), tidy(now.position[2], 4)] }),
      ...(turned ? { rotation: [tidy(x * sign, 6), tidy(y * sign, 6), tidy(z * sign, 6), tidy(w * sign, 6)] } : {}),
      ...(same(now.scale, was.scale) ? {} : { scale: [tidy(now.scale[0], 4), tidy(now.scale[1], 4), tidy(now.scale[2], 4)] }),
    };
  }

  /** Where its parent is drawn in the world (no parent: the world itself). */
  private parentWorld(e: ProjectedEntity): THREE.Matrix4 {
    const m = new THREE.Matrix4();
    for (let id = e.parentId; id !== null; id = this.host.entity(id)?.parentId ?? null) {
      const t = this.host.localOf(id);
      if (t !== null) m.premultiply(matrixOf(t));
    }
    return m;
  }
}
