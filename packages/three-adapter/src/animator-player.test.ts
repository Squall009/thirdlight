/**
 * The animator player masks override layers by bone and plays
 * clips of an animation-only asset on the model's bones (matched by name).
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { createAnimatorPlayer } from './animator-player';

/** hips → spine → arm, each bone at x = 0. */
function rig(): { root: THREE.Object3D; hips: THREE.Bone; spine: THREE.Bone; arm: THREE.Bone } {
  const root = new THREE.Group();
  const hips = new THREE.Bone();
  hips.name = 'hips';
  const spine = new THREE.Bone();
  spine.name = 'spine';
  const arm = new THREE.Bone();
  arm.name = 'arm';
  root.add(hips);
  hips.add(spine);
  spine.add(arm);
  return { root, hips, spine, arm };
}

/** A clip holding every bone at x = `x` (constant over 1 s). */
function holdClip(name: string, x: number, bones: readonly string[] = ['hips', 'spine', 'arm']): THREE.AnimationClip {
  return new THREE.AnimationClip(
    name,
    1,
    bones.map((b) => new THREE.VectorKeyframeTrack(`${b}.position`, [0, 1], [x, 0, 0, x, 0, 0])),
  );
}

const A = 'asset-rig';
const at = (clip: string, weight = 1, assetId = A) => ({ assetId, clip, time: 0.5, weight });

describe('animator player', () => {
  it('plays a pose without layers as before: the whole clip on every bone', () => {
    const r = rig();
    const p = createAnimatorPlayer(r.root, [holdClip('run', 1), holdClip('attack', 5)], A);
    p.apply({ clips: [at('run')] });
    expect([r.hips.position.x, r.spine.position.x, r.arm.position.x]).toEqual([1, 1, 1]);
    p.apply({ clips: [at('run', 0.5), at('attack', 0.5)] });
    expect(r.hips.position.x).toBeCloseTo(3, 5);
    p.dispose();
  });

  it('an override layer drives only the bones of its mask; the rest keep the base pose', () => {
    const r = rig();
    const p = createAnimatorPlayer(r.root, [holdClip('run', 1), holdClip('attack', 5)], A);
    p.apply({ clips: [at('run')], layers: [{ mask: ['spine', 'arm'], weight: 1, clips: [at('attack')] }] });
    expect(r.hips.position.x).toBeCloseTo(1, 5);
    expect(r.spine.position.x).toBeCloseTo(5, 5);
    expect(r.arm.position.x).toBeCloseTo(5, 5);
    // Half the layer weight: the masked bones are halfway between.
    p.apply({ clips: [at('run')], layers: [{ mask: ['spine', 'arm'], weight: 0.5, clips: [at('attack')] }] });
    expect(r.hips.position.x).toBeCloseTo(1, 5);
    expect(r.spine.position.x).toBeCloseTo(3, 5);
    // An empty layer state (no clips): the base shows through everywhere.
    p.apply({ clips: [at('run')], layers: [{ mask: ['spine', 'arm'], weight: 1, clips: [] }] });
    expect([r.hips.position.x, r.spine.position.x, r.arm.position.x].map((x) => Math.round(x * 1e5) / 1e5)).toEqual([1, 1, 1]);
    // An empty mask covers every bone.
    p.apply({ clips: [at('run')], layers: [{ mask: [], weight: 1, clips: [at('attack')] }] });
    expect(r.hips.position.x).toBeCloseTo(5, 5);
    // Back to no layers.
    p.apply({ clips: [at('run')] });
    expect([r.hips.position.x, r.spine.position.x, r.arm.position.x].map((x) => Math.round(x * 1e5) / 1e5)).toEqual([1, 1, 1]);
    p.dispose();
  });

  it('later layers override earlier ones on the bones they share', () => {
    const r = rig();
    const p = createAnimatorPlayer(r.root, [holdClip('run', 1), holdClip('attack', 5), holdClip('wave', 9)], A);
    p.apply({
      clips: [at('run')],
      layers: [
        { mask: ['spine', 'arm'], weight: 1, clips: [at('attack')] },
        { mask: ['arm'], weight: 1, clips: [at('wave')] },
      ],
    });
    expect([r.hips.position.x, r.spine.position.x, r.arm.position.x].map((x) => Math.round(x * 1e5) / 1e5)).toEqual([1, 5, 9]);
    p.dispose();
  });

  it('plays clips of an animation-only asset on the model bones by name, once they are available', () => {
    const r = rig();
    let loaded = false;
    const p = createAnimatorPlayer(r.root, [holdClip('run', 1)], A, {
      clipsOf: (assetId) => (assetId === 'asset-anims' && loaded ? [holdClip('attack', 7, ['spine', 'arm'])] : null),
    });
    const pose = { clips: [at('run')], layers: [{ mask: ['spine', 'arm'], weight: 1, clips: [at('attack', 1, 'asset-anims')] }] };
    p.apply(pose);
    // Not loaded yet: the base pose everywhere.
    expect(r.spine.position.x).toBeCloseTo(1, 5);
    loaded = true;
    p.apply(pose);
    expect(r.hips.position.x).toBeCloseTo(1, 5);
    expect(r.spine.position.x).toBeCloseTo(7, 5);
    // A base-layer clip of the other asset (no layers).
    p.apply({ clips: [at('attack', 1, 'asset-anims')] });
    expect(r.arm.position.x).toBeCloseTo(7, 5);
    // An asset the player is not given clips for is skipped.
    p.apply({ clips: [at('run'), at('other', 1, 'asset-else')] });
    expect(r.hips.position.x).toBeCloseTo(1, 5);
    p.dispose();
  });

  it('plays one clip at several times at once, of its own model and of another asset', () => {
    const r = rig();
    const slide = (name: string): THREE.AnimationClip => new THREE.AnimationClip(name, 4, [new THREE.VectorKeyframeTrack('hips.position', [0, 4], [0, 0, 0, 4, 0, 0])]);
    const foreign = [slide('walk')];
    const p = createAnimatorPlayer(r.root, [slide('run')], A, { clipsOf: () => foreign });
    const parts = (clip: string, assetId: string) => [{ assetId, clip, time: 1, weight: 0.25, part: 1 }, { assetId, clip, time: 3, weight: 0.75, part: 2 }];
    for (const [clip, assetId] of [['run', A], ['walk', 'asset-moves']] as const) {
      p.apply({ clips: parts(clip, assetId) });
      expect(r.hips.position.x).toBeCloseTo(2.5, 5);
      // One that is over stops counting.
      p.apply({ clips: [{ assetId, clip, time: 3, weight: 1, part: 2 }] });
      expect(r.hips.position.x).toBeCloseTo(3, 5);
    }
    p.dispose();
  });

  it('puts bones in their place after the clips, also ones no clip moves, and gives them back', () => {
    const r = rig();
    const p = createAnimatorPlayer(r.root, [holdClip('run', 1, ['hips'])], A);
    const turn = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
    p.apply({ clips: [at('run')], placed: [{ node: 'hips', translation: [7, 1, 0], rotation: turn }, { node: 'arm', rotation: turn }, { node: 'nothing', rotation: turn }] });
    expect(r.hips.position.toArray()).toEqual([7, 1, 0]);
    expect(r.hips.quaternion.y).toBeCloseTo(Math.SQRT1_2, 6);
    expect(r.arm.quaternion.y).toBeCloseTo(Math.SQRT1_2, 6);
    expect(r.arm.position.toArray()).toEqual([0, 0, 0]);
    p.apply({ clips: [at('run')] });
    expect(r.hips.position.toArray()).toEqual([1, 0, 0]);
    expect(r.hips.quaternion.y).toBe(0);
    expect(r.arm.quaternion.y).toBe(0);
    p.dispose();
  });

  it('caches foreign clip lookups by array reference, preserves look-at turns without drift, and refreshes on clip array replacement', () => {
    const r = rig();
    let foreignList = [holdClip('strike', 4, ['spine', 'arm']), holdClip('guard', 2, ['arm'])];
    let calls = 0;
    const p = createAnimatorPlayer(r.root, [holdClip('run', 1)], A, {
      clipsOf: (assetId) => {
        if (assetId !== 'asset-anims') return null;
        calls += 1;
        return foreignList;
      },
    });
    const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    const layeredPose = {
      clips: [at('run')],
      layers: [{ mask: ['spine', 'arm'], weight: 1, clips: [at('strike', 1, 'asset-anims')] }],
      look: { bones: [{ node: 'spine', rotation: [turn.x, turn.y, turn.z, turn.w] }] },
    };
    for (let i = 0; i < 10; i += 1) p.apply(layeredPose);
    expect(r.hips.position.x).toBeCloseTo(1, 5);
    expect(r.spine.position.x).toBeCloseTo(4, 5);
    expect(r.spine.quaternion.y).toBeCloseTo(turn.y, 5);
    expect(r.spine.quaternion.w).toBeCloseTo(turn.w, 5);
    expect(calls).toBeGreaterThan(0);

    // Replacing the returned array reference invalidates the clip-name cache (e.g. reimport).
    foreignList = [holdClip('strike', 9, ['spine', 'arm'])];
    p.apply({ clips: [at('strike', 1, 'asset-anims')] });
    expect(r.spine.position.x).toBeCloseTo(9, 5);
    expect(r.spine.quaternion.y).toBeCloseTo(0, 5);
    expect(r.spine.quaternion.w).toBeCloseTo(1, 5);
    p.dispose();
  });
});
