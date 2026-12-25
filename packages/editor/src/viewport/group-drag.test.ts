/** How the chosen objects follow the one the gizmo moves. */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { GroupDrag, type Standing } from './group-drag';
import type { GizmoTransform } from './selection-gizmo';

const FACING: [number, number, number, number] = [0, 0, 0, 1];
/** A turn about up, in degrees. */
const about = (deg: number): number[] => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (deg * Math.PI) / 180).toArray();
const placed = (position: number[], rotation: number[] = FACING, scale: number[] = [1, 1, 1]): GizmoTransform => ({ position, rotation, scale });
const frame = (position: number[], deg = 0, scale = 1): THREE.Matrix4 =>
  new THREE.Matrix4().compose(new THREE.Vector3(...position), new THREE.Quaternion(...about(deg)), new THREE.Vector3(scale, scale, scale));
const FREE: Standing['freedom'] = { turn: 'free', scale: 'free' };
const standing = (id: string, local: GizmoTransform, parent: THREE.Matrix4 | null = null, freedom = FREE): Standing => ({ id, local, parent, freedom });
/** An object's place and facing in the world. */
function world(local: GizmoTransform, parent: THREE.Matrix4 | null = null): { at: number[]; ahead: number[] } {
  const m = new THREE.Matrix4().compose(new THREE.Vector3(...local.position), new THREE.Quaternion(...local.rotation), new THREE.Vector3(...local.scale));
  if (parent !== null) m.premultiply(parent);
  const r = (v: THREE.Vector3): number[] => v.toArray().map((x) => Math.round(x * 1e4) / 1e4 + 0);
  return { at: r(new THREE.Vector3().setFromMatrixPosition(m)), ahead: r(new THREE.Vector3(0, 0, 1).transformDirection(m)) };
}

describe('a drag of several objects', () => {
  const lead = standing('lead', placed([1, 0, 0]));

  it('moves each by the same way in the world, whatever its parent', () => {
    const turned = frame([10, 0, 0], 90, 2);
    const drag = new GroupDrag(lead, [standing('free', placed([5, 1, 5], about(30), [2, 2, 2])), standing('held', placed([1, 1, 1]), turned)]);
    const [free, held] = drag.at(placed([1.5, 0, 3]));
    expect(free).toEqual({ id: 'free', transform: placed([5.5, 1, 8], about(30), [2, 2, 2]) });
    const was = world(placed([1, 1, 1]), turned);
    const now = world(held!.transform, turned);
    expect(now.at).toEqual([was.at[0]! + 0.5, was.at[1], was.at[2]! + 3]);
    expect(held!.transform.rotation).toEqual(FACING);
  });

  it('reads the gizmo object\'s own move in its parent\'s frame', () => {
    // The parent is turned a quarter and doubled: 1 along its Z is 2 along the world's X.
    const drag = new GroupDrag(standing('lead', placed([0, 0, 0]), frame([0, 0, 0], 90, 2)), [standing('free', placed([0, 0, 0]))]);
    expect(world(drag.at(placed([0, 0, 1]))[0]!.transform).at).toEqual([2, 0, 0]);
  });

  it('turns the group as one piece about the gizmo\'s object', () => {
    const parent = frame([0, 0, 4], 45);
    const beside = placed([3, 0, 0]);
    const inside = placed([0, 0, 1], about(10));
    const drag = new GroupDrag(lead, [standing('beside', beside), standing('inside', inside, parent)]);
    const [b, i] = drag.at(placed([1, 0, 0], about(90)));
    // 2 m along X from the pivot goes 2 m along -Z, facing X now.
    expect(world(b!.transform)).toEqual({ at: [1, 0, -2], ahead: [1, 0, 0] });
    const turn = (v: number[], pivot = [0, 0, 0]): number[] => new THREE.Vector3(...v).sub(new THREE.Vector3(...pivot)).applyQuaternion(new THREE.Quaternion(...about(90))).add(new THREE.Vector3(...pivot)).toArray();
    const was = world(inside, parent);
    const now = world(i!.transform, parent);
    turn(was.at, [1, 0, 0]).forEach((v, k) => expect(now.at[k]).toBeCloseTo(v, 3));
    turn(was.ahead).forEach((v, k) => expect(now.ahead[k]).toBeCloseTo(v, 3));
  });

  it('scales each by the same factor where it stands, within the limits of a scale', () => {
    const drag = new GroupDrag(standing('lead', placed([0, 0, 0], FACING, [2, 2, 2])), [standing('a', placed([4, 0, 0], FACING, [1, 3, 1])), standing('b', placed([8, 0, 0], FACING, [60, 1, 0.01]))]);
    const [a, b] = drag.at(placed([0, 0, 0], FACING, [4, 2, 1]));
    expect(a!.transform).toEqual(placed([4, 0, 0], FACING, [2, 3, 0.5]));
    expect(b!.transform).toEqual(placed([8, 0, 0], FACING, [100, 1, 0.01]));
  });

  it('leaves every number as it was when nothing moved, and no noise when something did', () => {
    const odd = placed([0.1, 0.2, 1 / 3], about(33), [1.1, 1.1, 1.1]);
    const drag = new GroupDrag(standing('lead', placed([0.1, 0, 0])), [standing('odd', odd)]);
    expect(drag.at(placed([0.1, 0, 0]))[0]!.transform).toEqual(odd);
    expect(drag.at(placed([0.3, 0, 0]))[0]!.transform.position).toEqual([0.3, 0.2, 1 / 3]);
  });

  it('takes an object that may not turn or scale so along as it is', () => {
    const place = placed([3, 0, 0]);
    const turn = (freedom: Standing['freedom'], to: number[]): GizmoTransform => new GroupDrag(lead, [standing('o', place, null, freedom)]).at(placed([1, 0, 0], to))[0]!.transform;
    const tilt = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2).toArray();
    // A spawn keeps its facing, a building only its level: both go where the group's turn takes them.
    expect(turn({ turn: 'none', scale: 'none' }, about(90))).toEqual(placed([1, 0, -2]));
    expect(turn({ turn: 'upright', scale: 'none' }, tilt)).toEqual(placed([1, 2, 0]));
    expect(turn({ turn: 'upright', scale: 'none' }, about(90)).rotation[1]).toBeCloseTo(Math.SQRT1_2, 6);

    const scale = (freedom: Standing['freedom'], to: number[]): number[] => new GroupDrag(lead, [standing('o', place, null, freedom)]).at(placed([1, 0, 0], FACING, to))[0]!.transform.scale;
    expect(scale({ turn: 'free', scale: 'uniform' }, [2, 2, 2])).toEqual([2, 2, 2]);
    expect(scale({ turn: 'free', scale: 'uniform' }, [2, 1, 1])).toEqual([1, 1, 1]);
    expect(scale({ turn: 'none', scale: 'none' }, [2, 2, 2])).toEqual([1, 1, 1]);
  });
});
