import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { parseSprings, SpringBones, type SpringAmounts } from './spring-bones';

const STILL = { x: 0, z: 0, turbulence: 0 };

/** A body (`hips` 1 m up) with a strip of three joints hanging behind it, and a leg as a capsule in front of the strip. */
function figure(chain: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): { scene: THREE.Group; root: THREE.Group; bones: THREE.Bone[]; springs: SpringBones } {
  const scene = new THREE.Group();
  const root = new THREE.Group();
  scene.add(root);
  const hips = new THREE.Bone();
  hips.name = 'hips';
  hips.position.set(0, 1, 0);
  root.add(hips);
  const bones: THREE.Bone[] = [];
  let parent: THREE.Object3D = hips;
  for (let k = 0; k < 3; k += 1) {
    const b = new THREE.Bone();
    b.name = `strip_${k}`;
    b.position.set(0, k === 0 ? 0 : -0.25, k === 0 ? -0.2 : 0);
    parent.add(b);
    bones.push(b);
    parent = b;
  }
  hips.userData['thirdlight'] = {
    springs: {
      version: 1,
      colliders: [{ bone: 'hips', a: [0, 0, 0], b: [0, -0.9, 0], ra: 0.12 }],
      chains: [{ kind: 'cloth', joints: bones.map((b) => b.name), end: [0, -0.25, 0], from: 'rest', stiffness: [0.8, 0.5], damping: 4, gravity: 0, air: 1.2, radius: 0.01, limit: 70, colliders: [0], ...chain }],
      ...extra,
    },
  };
  const springs = SpringBones.of(root);
  if (springs === null) throw new Error('no springs');
  return { scene, root, bones, springs };
}

/** The end of the strip in the world. */
function tip(f: { scene: THREE.Group; bones: THREE.Bone[] }): THREE.Vector3 {
  f.scene.updateMatrixWorld(true);
  return new THREE.Vector3(0, -0.25, 0).applyMatrix4(f.bones[2]!.matrixWorld);
}

/** Run for `seconds` at `hz`, `move` placing the root before each frame. */
function run(f: ReturnType<typeof figure>, seconds: number, hz: number, move: (t: number) => void = () => {}, amounts: SpringAmounts = {}, air = STILL, from = 0): number {
  const n = Math.round(seconds * hz);
  for (let i = 0; i <= n; i += 1) {
    const t = from + i / hz;
    move(t);
    f.springs.restore();
    f.springs.update(t, amounts, air);
  }
  return from + n / hz;
}

describe('spring joints', () => {
  it('stay as posed when nothing moves', () => {
    const f = figure();
    run(f, 2, 60);
    const p = tip(f);
    expect(p.distanceTo(new THREE.Vector3(0, 0.25, -0.2))).toBeLessThan(1e-3);
  });

  it('trail behind a walk, further behind a run, and come back at rest', () => {
    const lag = (speed: number): number => {
      const f = figure();
      const end = run(f, 3, 60, (t) => f.root.position.set(0, 0, speed * t));
      return f.root.position.z - 0.2 - tip(f).z + end * 0;
    };
    const walk = lag(1.4);
    expect(walk).toBeGreaterThan(0.03);
    expect(lag(5)).toBeGreaterThan(walk * 1.8);
    const f = figure();
    const t = run(f, 2, 60, (s) => f.root.position.set(0, 0, 1.4 * s));
    run(f, 4, 60, () => {}, {}, STILL, t);
    expect(Math.abs(f.root.position.z - 0.2 - tip(f).z)).toBeLessThan(0.01);
  });

  it('are not thrown forward by a steady walk in still air that does not reach them', () => {
    const f = figure({ air: 0, end: [0, -0.1, 0] });
    run(f, 6, 60, (t) => f.root.position.set(0, 0, 5 * t));
    f.scene.updateMatrixWorld(true);
    for (const b of f.bones) expect(b.quaternion.angleTo(new THREE.Quaternion())).toBeLessThan(0.01);
  });

  it('lean with the wind, and less of it reaches them when told', () => {
    const lean = (amounts: SpringAmounts): number => {
      const f = figure();
      run(f, 4, 60, () => {}, amounts, { x: 4, z: 0, turbulence: 0 });
      return tip(f).x;
    };
    expect(lean({})).toBeGreaterThan(0.08);
    expect(lean({ wind: 0 })).toBeCloseTo(0, 5);
    expect(lean({ wind: 0.5 })).toBeLessThan(lean({}));
  });

  it('look much alike at 30, 60 and 144 frames a second', () => {
    const at = (hz: number): THREE.Vector3 => {
      const f = figure();
      run(f, 2, hz, (t) => f.root.position.set(0.3 * Math.sin(t * 3), 0, 1.4 * t));
      return tip(f).sub(f.root.position);
    };
    const sixty = at(60);
    expect(at(30).distanceTo(sixty)).toBeLessThan(0.03);
    expect(at(144).distanceTo(sixty)).toBeLessThan(0.08);
  });

  it('are kept out of the body', () => {
    const f = figure();
    // The wind presses the strip against the body in front of it.
    run(f, 4, 60, () => {}, {}, { x: 0, z: 9, turbulence: 0 });
    f.scene.updateMatrixWorld(true);
    for (const [k, b] of f.bones.entries()) {
      const p = (k + 1 < 3 ? f.bones[k + 1]!.position.clone() : new THREE.Vector3(0, -0.25, 0)).applyMatrix4(b.matrixWorld);
      if (p.y > 0.1) expect(Math.hypot(p.x, p.z)).toBeGreaterThan(0.125);
    }
  });

  it('go round a leg that is already through the cloth when told which way is out', () => {
    // A leg straight back from the hips, level with the strip's start: the strip hangs through below it.
    const leg = { colliders: [{ bone: 'hips', a: [0, 0, 0], b: [0, -0.1, -0.7], ra: 0.06 }] };
    const lift = (chain: Record<string, unknown>): number => {
      const f = figure({ from: 'clip', limit: 30, ...chain }, leg);
      run(f, 2, 60);
      return tip(f).y;
    };
    expect(lift({})).toBeLessThan(0.4);
    expect(lift({ out: [[0, 0, -1]] })).toBeGreaterThan(0.6);
    // Standing, with the leg under the strip, it hangs as it did.
    const f = figure({ from: 'clip', out: [[0, 0, -1]] });
    run(f, 2, 60);
    expect(tip(f).y).toBeCloseTo(0.25, 2);
  });

  it('lie on the ground rather than in it when told which way is out', () => {
    const sunk = (chain: Record<string, unknown>): number => {
      const f = figure(chain);
      f.root.children[0]!.position.y = 0.4;
      run(f, 2, 60);
      return tip(f).y;
    };
    expect(sunk({})).toBeLessThan(-0.3);
    expect(sunk({ out: [[0, 0, -1]] })).toBeGreaterThan(-0.02);
  });

  it('keep their lengths and their largest angle in a violent move', () => {
    const f = figure({ limit: 30 });
    run(f, 2, 60, (t) => {
      f.root.position.set(1.5 * Math.sin(t * 9), 0, 0);
      f.root.rotation.y = 8 * t;
    });
    for (const b of f.bones) {
      expect(b.quaternion.toArray().every(Number.isFinite)).toBe(true);
      expect(2 * Math.acos(Math.min(1, Math.abs(b.quaternion.w)))).toBeLessThan((30.5 * Math.PI) / 180);
    }
  });

  it('are the clips own pose when off, and give it back before the next pose', () => {
    const f = figure({ from: 'clip' });
    const posed = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.3);
    f.bones[0]!.quaternion.copy(posed);
    run(f, 1, 60, (t) => f.root.position.set(0, 0, 3 * t), { cloth: 0 });
    expect(f.bones[0]!.quaternion.angleTo(posed)).toBeLessThan(1e-6);
    f.springs.reset();
    run(f, 1, 60, (t) => f.root.position.set(0, 0, 3 * t));
    expect(f.bones[0]!.quaternion.angleTo(posed)).toBeGreaterThan(0.01);
    f.springs.restore();
    expect(f.bones[0]!.quaternion.angleTo(posed)).toBeLessThan(1e-6);
  });

  it('do not whip when the character is set down elsewhere or was away', () => {
    const f = figure();
    const t = run(f, 1, 60);
    f.root.position.set(40, 0, 0);
    f.springs.restore();
    f.springs.update(t + 1 / 60, {}, STILL);
    expect(tip(f).distanceTo(new THREE.Vector3(40, 0.25, -0.2))).toBeLessThan(1e-3);
    f.root.position.set(41, 0, 0);
    f.springs.restore();
    f.springs.update(t + 5, {}, STILL);
    expect(tip(f).distanceTo(new THREE.Vector3(41, 0.25, -0.2))).toBeLessThan(1e-3);
  });

  it('hold still while the clock stands (a paused game)', () => {
    const f = figure();
    const t = run(f, 1, 60, (s) => f.root.position.set(0, 0, 3 * s));
    const before = tip(f);
    for (let i = 0; i < 30; i += 1) {
      f.springs.restore();
      f.springs.update(t, {}, { x: 9, z: 0, turbulence: 1 });
    }
    expect(tip(f).distanceTo(before)).toBeLessThan(1e-6);
  });

  it('swing only when the view shows them large enough', () => {
    const f = figure();
    const view = { seconds: 0, at: 0, held: 0, eye: new THREE.Vector3(0, 1, 3), tanHalf: 0.5, windAt: null };
    expect(f.springs.frame(view, {})).toBe(true);
    view.eye.set(0, 1, 300);
    for (let i = 1; i < 60; i += 1) {
      view.seconds = i / 60;
      f.springs.restore();
      f.springs.frame(view, {});
    }
    expect(f.springs.frame(view, {})).toBe(false);
  });
});

describe('the springs of a file', () => {
  it('leave out what is not whole and keep the rest', () => {
    const good = { kind: 'hair', joints: ['a'], end: [0, -1, 0], colliders: [1, 0, 9] };
    const set = parseSprings({ version: 1, colliders: [{ bone: 3 }, { bone: 'x', a: [0, 0, 0], ra: 0.1 }], chains: [{ kind: 'sail', joints: ['b'], end: [0, 0, 1] }, good, { ...good, joints: [] }], rings: [{ chains: [0, 1] }] });
    expect(set?.chains.map((c) => c.joints)).toEqual([['a']]);
    expect(set?.chains[0]?.colliders).toEqual([0]);
    expect(set?.rings).toEqual([]);
  });
  it('are none for another version or another shape', () => {
    for (const v of [null, 3, [], {}, { version: 2, chains: [] }, { version: 1, chains: [] }]) expect(parseSprings(v)).toBeNull();
  });
});
