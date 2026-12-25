/**
 * How the other chosen objects follow the one the gizmo moves. They move and
 * turn with it as one piece, about the place it stands at; scaling gives each
 * the same factor where it stands. An object that may not turn or scale so (a
 * spawn point, a building) goes along as it is. An object keeps its parent,
 * so what the drag does is worked out in the world and written in each
 * parent's frame.
 *
 * Pure (three.js maths).
 */
import * as THREE from 'three';
import type { TransformFreedom } from '@thirdlight/project-model/transform-freedom';
import { clampScale } from '../session/snapping';
import type { GizmoTransform } from './selection-gizmo';

/** An object as it stands when a drag begins: its own transform, and its parent's world matrix (null: at the root). */
export interface Standing {
  readonly id: string;
  readonly local: GizmoTransform;
  readonly parent: THREE.Matrix4 | null;
  /** What it lets its transform do. */
  readonly freedom: TransformFreedom;
}

/** Where a drag has an object. */
export interface DraggedTo {
  readonly id: string;
  readonly transform: GizmoTransform;
}

interface Follower extends Standing {
  /** Its place in the world. */
  readonly at: THREE.Vector3;
  /** Its parent's turn in the world. */
  readonly turned: THREE.Quaternion;
  /** A way in the world as its parent's frame has it. */
  readonly inward: THREE.Matrix3;
}

/** A length or factor without the noise the arithmetic leaves behind its sixth digit. */
const tidy = (v: number): number => Math.round(v * 1e6) / 1e6;
/** `v` moved by `by`: exactly as it was when that is only noise. */
const shifted = (v: number, by: number): number => (Math.abs(by) < 1e-9 ? v : tidy(v + by));
const same = (a: readonly number[], b: readonly number[]): boolean => a.every((v, i) => v === b[i]);
const vector = (v: readonly number[]): THREE.Vector3 => new THREE.Vector3(v[0], v[1], v[2]);
const turnOf = (q: readonly number[]): THREE.Quaternion => new THREE.Quaternion(q[0], q[1], q[2], q[3]);

function follower(s: Standing): Follower {
  const parent = s.parent ?? new THREE.Matrix4();
  const turned = new THREE.Quaternion();
  parent.decompose(new THREE.Vector3(), turned, new THREE.Vector3());
  return { ...s, at: vector(s.local.position).applyMatrix4(parent), turned, inward: new THREE.Matrix3().setFromMatrix4(parent.clone().invert()) };
}

export class GroupDrag {
  private readonly lead: Follower;
  private readonly outward: THREE.Matrix3;
  private readonly others: readonly Follower[];

  /** `lead`: the object the gizmo stands on. */
  constructor(lead: Standing, others: readonly Standing[]) {
    this.lead = follower(lead);
    this.outward = new THREE.Matrix3().setFromMatrix4(lead.parent ?? new THREE.Matrix4());
    this.others = others.map(follower);
  }

  /** Where each of the others is once the gizmo has its object at `now`. */
  at(now: GizmoTransform): DraggedTo[] {
    const { local: was, at: pivot, turned } = this.lead;
    const moved = vector(now.position).sub(vector(was.position)).applyMatrix3(this.outward);
    const turn = same(now.rotation, was.rotation) ? null : turned.clone().multiply(turnOf(now.rotation)).multiply(turnOf(was.rotation).invert()).multiply(turned.clone().invert()).normalize();
    const upright = turn !== null && Math.abs(turn.x) < 1e-6 && Math.abs(turn.z) < 1e-6;
    const factor = same(now.scale, was.scale) ? null : now.scale.map((v, i) => v / (was.scale[i] || 1));
    const even = factor !== null && Math.abs(factor[0]! - factor[1]!) < 1e-6 && Math.abs(factor[1]! - factor[2]!) < 1e-6;
    return this.others.map((o) => {
      const way = moved.clone();
      if (turn !== null) {
        const arm = o.at.clone().sub(pivot);
        way.add(arm.clone().applyQuaternion(turn)).sub(arm);
      }
      way.applyMatrix3(o.inward);
      const { position, rotation, scale } = o.local;
      const turns = o.freedom.turn === 'free' || (o.freedom.turn === 'upright' && upright);
      const scales = o.freedom.scale === 'free' || (o.freedom.scale === 'uniform' && even);
      return {
        id: o.id,
        transform: {
          position: position.map((v, i) => shifted(v, way.getComponent(i))),
          rotation: turn === null || !turns ? [...rotation] : o.turned.clone().invert().multiply(turn).multiply(o.turned).multiply(turnOf(rotation)).normalize().toArray(),
          scale: factor === null || !scales ? [...scale] : scale.map((v, i) => clampScale(tidy(v * factor[i]!))),
        },
      };
    });
  }
}
