import { describe, expect, it } from 'vitest';

import { findFeet, findHands } from './body-bones';

/** A body of nested names: `[name, ...children]`. */
type Tree = readonly [string, ...Tree[]] | readonly [string];
const rig = (tree: Tree): { name: string; parent: number }[] => {
  const out: { name: string; parent: number }[] = [];
  const visit = (t: Tree, parent: number): void => {
    const at = out.push({ name: t[0], parent }) - 1;
    for (const child of t.slice(1) as Tree[]) visit(child, at);
  };
  visit(tree, -1);
  return out;
};

describe("a rig's feet by their names", () => {
  it('reads the names the common tools give', () => {
    const legs = (hips: string, ...names: [string, string, string, string][]): { name: string; parent: number }[] => rig([hips, ...names.map(([thigh, shin, foot, toe]): Tree => [thigh, [shin, [foot, [toe]]]])]);
    expect(findFeet(legs('mixamorigHips', ['mixamorigLeftUpLeg', 'mixamorigLeftLeg', 'mixamorigLeftFoot', 'mixamorigLeftToeBase'], ['mixamorigRightUpLeg', 'mixamorigRightLeg', 'mixamorigRightFoot', 'mixamorigRightToeBase']))).toEqual(['mixamorigLeftFoot', 'mixamorigRightFoot']);
    expect(findFeet(legs('hips', ['upperleg_L', 'lowerleg_L', 'foot_L', 'toe_L'], ['upperleg_R', 'lowerleg_R', 'foot_R', 'toe_R']))).toEqual(['foot_L', 'foot_R']);
    expect(findFeet(legs('Bip001', ['Bip001_R_Thigh', 'Bip001_R_Calf', 'Bip001_R_Foot', 'Bip001_R_Toe0'], ['Bip001_L_Thigh', 'Bip001_L_Calf', 'Bip001_L_Foot', 'Bip001_L_Toe0']))).toEqual(['Bip001_L_Foot', 'Bip001_R_Foot']);
    expect(findFeet(legs('DEF-spine', ['DEF-thighL', 'DEF-shinL', 'DEF-footL', 'DEF-toeL'], ['DEF-thighR', 'DEF-shinR', 'DEF-footR', 'DEF-toeR']))).toEqual(['DEF-footL', 'DEF-footR']);
    expect(findFeet(legs('pelvis', ['thigh_l', 'calf_l', 'foot_l', 'ball_l'], ['thigh_r', 'calf_r', 'foot_r', 'ball_r']))).toEqual(['foot_l', 'foot_r']);
    expect(findFeet(legs('Hips', ['LeftHip', 'LeftKnee', 'LeftAnkle', 'LeftToe'], ['RightHip', 'RightKnee', 'RightAnkle', 'RightToe']))).toEqual(['LeftAnkle', 'RightAnkle']);
  });

  it('passes over controls, feet without legs, and rigs without feet', () => {
    const nodes = rig(['rig', ['foot_ik_L'], ['foot_ik_R'], ['foot_L_extra'], ['hips', ['thigh_L', ['shin_L', ['foot_L', ['foot_L_end']]]], ['thigh_R', ['shin_R', ['foot_R']]]]]);
    expect(findFeet(nodes)).toEqual(['foot_L', 'foot_R']);
    expect(findFeet(rig(['rig', ['foot_L'], ['foot_R']]))).toBeNull();
    expect(findFeet(rig(['door', ['hinge', ['handle']]]))).toBeNull();
    expect(findFeet([])).toBeNull();
  });
});

describe("a rig's hands by their names", () => {
  const arms = (chest: string, ...names: [string, string, string, string][]): { name: string; parent: number }[] => rig([chest, ...names.map(([upper, lower, hand, finger]): Tree => [upper, [lower, [hand, [finger]]]])]);

  it('reads the names the common tools give, and no finger, weapon or control', () => {
    expect(findHands(arms('mixamorigSpine2', ['mixamorigLeftArm', 'mixamorigLeftForeArm', 'mixamorigLeftHand', 'mixamorigLeftHandIndex1'], ['mixamorigRightArm', 'mixamorigRightForeArm', 'mixamorigRightHand', 'mixamorigRightHandIndex1']))).toEqual(['mixamorigLeftHand', 'mixamorigRightHand']);
    expect(findHands(arms('chest', ['upperarm_R', 'forearm_R', 'hand_R', 'hand_R_grip'], ['upperarm_L', 'forearm_L', 'hand_L', 'hand_L_grip']))).toEqual(['hand_L', 'hand_R']);
    expect(findHands(arms('Chest', ['LeftShoulder', 'LeftElbow', 'LeftWrist', 'LeftThumb'], ['RightShoulder', 'RightElbow', 'RightWrist', 'RightThumb']))).toEqual(['LeftWrist', 'RightWrist']);
    expect(findHands(rig(['rig', ['hand_ik_L'], ['hand_ik_R'], ['hips', ['thigh_L', ['shin_L', ['foot_L']]]]]))).toBeNull();
  });
});
