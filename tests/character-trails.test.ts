/**
 * What a character leaves behind in the temporal upscale: the ground it has just walked away from starts over, and the
 * pixels along the outline of one that only breathes, which the jitter shows and hides by turns, keep what they hold.
 * The shares are worked out as the GPU does (`support/tsl-cpu.ts`), frame by frame for one pixel.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { describe, expect, it } from 'vitest';

import type { N } from '../packages/three-adapter/src/effects-tsl';
import { isCharacter, motionVectorOutput } from '../packages/three-adapter/src/motion-vectors';
import { alphaToLeave, carriedShare, shareLeft } from '../packages/three-adapter/src/post-taau';
import { SKIN_DRAW_KEY } from '../packages/three-adapter/src/skin-draw';
import { evaluate } from './support/tsl-cpu';

const TSL: N = TSLTyped;
const num = (n: N): number => evaluate(n, (v) => v) as number;
const flag = (on: boolean): N => TSL.float(on ? 1 : 0).greaterThan(0);

describe('where a character is drawn', () => {
  it('says so, drawn by itself or in a batch, and nothing else does', () => {
    const material = new THREE.MeshStandardNodeMaterial();
    const geometry = new THREE.BoxGeometry();
    const people = new THREE.InstancedMesh(geometry, material, 2);
    people.userData[SKIN_DRAW_KEY] = {};
    const drawn = [new THREE.SkinnedMesh(geometry, material), people, new THREE.Mesh(geometry, material), new THREE.InstancedMesh(geometry, material, 2)];
    const says = drawn.map((object) => {
      const [, mark] = motionVectorOutput().setup({ material, object }).nodes as N[];
      return num(TSL.select(isCharacter(mark), TSL.float(1), TSL.float(0))) === 1;
    });
    expect(says).toEqual([true, true, false, false]);
  });
});

describe('what it has walked away from', () => {
  /** Frames of one pixel, each what is drawn there and whether that moves over the screen: the least share of the new frame it takes. */
  type Frame = readonly ['character' | 'ground', 'moves' | 'stands'];
  const shares = (frames: readonly Frame[]): number[] => {
    let alpha = 0;
    return frames.map(([what, how]) => {
      const [character, stirs] = [flag(what === 'character'), flag(how === 'moves')];
      const moves = character.and(stirs);
      const left = num(shareLeft(carriedShare(TSL.float(alpha), stirs), character, moves));
      alpha = num(alphaToLeave(TSL.float(left), moves, character, stirs));
      return left;
    });
  };
  const still: Frame = ['ground', 'stands'];

  it('starts over at once, and is the mean of the frames since', () => {
    const after = shares([still, ['character', 'moves'], ['character', 'moves'], ...Array.from({ length: 60 }, () => still)]);
    expect(after.slice(0, 3)).toEqual([0, 0, 0]);
    after.slice(3, 41).forEach((s, i) => expect(s).toBeCloseTo(1 / (i + 1), 9));
    expect(after.at(-1)).toBe(0);
  });

  it('starts over behind one that keeps its place on the screen while the ground goes by', () => {
    const after = shares([['character', 'stands'], ['character', 'stands'], ['ground', 'moves'], ['ground', 'moves']]);
    expect(after).toEqual([0, 0, 1, 1 / 2]);
  });

  it('keeps what it holds along the outline of one that stands, and so does the character itself', () => {
    const breathes: Frame = ['character', 'stands'];
    expect(shares([breathes, still, breathes, still, still])).toEqual([0, 0, 0, 0, 0]);
    // One that comes to a stand, and one that sets off.
    expect(shares([['character', 'moves'], breathes, breathes, ['character', 'moves']])).toEqual([0, 0, 0, 0]);
  });
});
