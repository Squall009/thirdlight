/**
 * An actor's joints from the markers on their skin, as a capture whose
 * skeleton is known gives them: the middle of the two sides of a knee, an
 * ankle, an elbow or a wrist; hips and shoulders by where they are in most
 * people. The names of the joints are those of the other captures.
 *
 * The markers are the usual ones on bony places (LFWT: the left front of the
 * waist, LKNE and LKNI: the outside and the inside of the left knee).
 */
import type { Quat } from '@thirdlight/shared';

import type { BvhMotion } from './bvh.mts';
import type { Markers } from './c3d.mts';
import { add, cross, fromAxes, length, mix, scale, sub, unit, type Vec3 } from './math.mts';

/** Where a hip joint is from the middle of the waist's front, by its width and depth: behind, below, aside (Harrington et al. 2007, a share and metres). */
const HIP = { back: [0.24, 0.0099], down: [0.3, 0.0109], aside: [0.33, 0.0073] } as const;
/** A shoulder joint is this far under the marker on top of it (m). */
const UNDER_SHOULDER = 0.05;

/** The turn whose y is `along`, and whose x is as near to `left` as that allows. */
function frame(along: Vec3, left: Vec3): Quat {
  const y = unit(along);
  const z = unit(cross(left, y));
  return fromAxes(cross(y, z), y, z);
}
/** The turn that is halfway between two (near ones). */
function halfway(a: Quat, b: Quat): Quat {
  const same = a.reduce((s, v, k) => s + v * b[k]!, 0) < 0 ? -1 : 1;
  const sum = a.map((v, k) => v + same * b[k]!) as Quat;
  const n = 1 / Math.hypot(...sum);
  return sum.map((v) => v * n) as Quat;
}

export function skeletonOf(m: Markers): BvhMotion {
  const position = new Map<string, Vec3[]>();
  const rotation = new Map<string, Quat[]>();
  const put = (joint: string, at: Vec3, turn: Quat): void => {
    if (!position.has(joint)) {
      position.set(joint, []);
      rotation.set(joint, []);
    }
    position.get(joint)!.push(at);
    rotation.get(joint)!.push(turn);
  };
  for (let f = 0; f < m.frames; f += 1) {
    const at = (marker: string): Vec3 => m.position.get(marker)![f]!;
    const mid = (a: string, b: string): Vec3 => mix(at(a), at(b), 0.5);

    const [front, back] = [mid('LFWT', 'RFWT'), mid('LBWT', 'RBWT')];
    const [wide, deep] = [length(sub(at('LFWT'), at('RFWT'))), length(sub(front, back))];
    const left = unit(sub(at('LFWT'), at('RFWT')));
    const up = unit(cross(sub(front, back), left));
    const ahead = cross(left, up);
    const share = ([part, more]: readonly [number, number], of: number): number => part * of + more;
    const hip = (side: number): Vec3 => add(add(add(front, scale(ahead, -share(HIP.back, deep))), scale(up, -share(HIP.down, wide))), scale(left, side * share(HIP.aside, wide)));
    const hips = fromAxes(left, up, ahead);
    const [hipL, hipR] = [hip(1), hip(-1)];
    const under = mix(hipL, hipR, 0.5);

    const [throat, breast] = [mid('C7', 'CLAV'), mid('T10', 'STRN')];
    const chest = frame(sub(throat, breast), cross(sub(throat, breast), sub(add(at('CLAV'), at('STRN')), add(at('C7'), at('T10')))));
    const face = sub(mid('LFHD', 'RFHD'), mid('LBHD', 'RBHD'));
    const across = sub(add(at('LFHD'), at('LBHD')), add(at('RFHD'), at('RBHD')));
    const head = frame(cross(face, across), across);
    const nape = mix(at('C7'), at('CLAV'), 0.35);

    put('Hips', under, hips);
    put('Spine', mix(under, breast, 0.35), halfway(hips, chest));
    put('Spine1', breast, chest);
    put('Neck', nape, halfway(chest, head));
    put('Head', mix(nape, mix(mid('LFHD', 'RFHD'), mid('LBHD', 'RBHD'), 0.5), 0.6), head);

    for (const [name, s, side] of [['Left', 'L', 1], ['Right', 'R', -1]] as const) {
      const top = at(`${s}SHO`);
      const shoulder = add(top, scale(unit(sub(throat, breast)), -UNDER_SHOULDER));
      const [elbow, wrist] = [mid(`${s}HUM`, `${s}RAD`), mid(`${s}WRA`, `${s}WRB`)];
      const knuckles = at(`${s}CAR`);
      const collar = mix(at('CLAV'), nape, 0.4);
      put(`${name}Shoulder`, collar, frame(scale(sub(shoulder, collar), 1), sub(at('CLAV'), at('C7'))));
      // The hinge of the elbow, and the two bones of the forearm at the wrist, tell how the arm is twisted.
      put(`${name}Arm`, shoulder, frame(sub(elbow, shoulder), sub(at(`${s}HUM`), at(`${s}RAD`))));
      put(`${name}ForeArm`, elbow, frame(sub(wrist, elbow), sub(at(`${s}WRA`), at(`${s}WRB`))));
      put(`${name}Hand`, wrist, frame(sub(knuckles, wrist), sub(at(`${s}WRA`), at(`${s}WRB`))));
      put(`${name}HandEnd`, knuckles, [0, 0, 0, 1]);

      const [knee, ankle, ball] = [mid(`${s}KNE`, `${s}KNI`), mid(`${s}ANE`, `${s}ANI`), mid(`${s}TAR`, `${s}TARI`)];
      const outward = (outer: string, inner: string): Vec3 => scale(sub(at(`${s}${outer}`), at(`${s}${inner}`)), side);
      put(`${name}UpLeg`, side === 1 ? hipL : hipR, frame(sub(knee, side === 1 ? hipL : hipR), outward('KNE', 'KNI')));
      put(`${name}Leg`, knee, frame(sub(ankle, knee), outward('ANE', 'ANI')));
      put(`${name}Foot`, ankle, frame(sub(ball, at(`${s}HEE`)), outward('TAR', 'TARI')));
      put(`${name}ToeBase`, ball, frame(sub(at(`${s}TOE`), ball), outward('TAR', 'TARI')));
    }
  }
  return { frameTime: m.frameTime, frames: m.frames, position, rotation };
}
