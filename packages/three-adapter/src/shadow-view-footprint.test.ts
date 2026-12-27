import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { mulberry32 } from '@thirdlight/shared';

import { AimedCamera } from './aimed-camera';
import { deriveShadowCamera } from './lighting';
import { FOOTPRINT_MAX_CORNERS, FOOTPRINT_PAD_M, lookupAsideM, looksUpAside, shadowViewFromUrl, ViewFootprint } from './shadow-view-footprint';

/** A key light's shadow camera as the light realization plans it, shining along `dir` on `centre`. */
function mapCamera(dir: THREE.Vector3, centre: THREE.Vector3, extent: number): THREE.OrthographicCamera {
  const plan = deriveShadowCamera({ minX: -extent, maxX: extent, minY: -extent, maxY: extent }, [dir.x, dir.y, dir.z]);
  const c = new THREE.OrthographicCamera(plan.camera.left, plan.camera.right, plan.camera.top, plan.camera.bottom, plan.camera.near, plan.camera.far);
  c.position.copy(centre).addScaledVector(dir, -20);
  c.lookAt(centre);
  c.updateMatrixWorld(true);
  return c;
}

/** Whether (x, y) lies inside the footprint's polygon (counter-clockwise corners). */
function inside(f: ViewFootprint, x: number, y: number): boolean {
  for (let i = 0; i < f.count; i += 1) {
    const j = (i + 1) % f.count;
    const ax = f.corners[i * 2]!;
    const ay = f.corners[i * 2 + 1]!;
    if ((f.corners[j * 2]! - ax) * (y - ay) - (f.corners[j * 2 + 1]! - ay) * (x - ax) < -1e-7) return false;
  }
  return f.count >= 3;
}

function viewAt(p: THREE.Vector3, yaw: number, pitch: number, fov = 60, aspect = 16 / 9): THREE.PerspectiveCamera {
  const v = new THREE.PerspectiveCamera(fov, aspect, 0.1, 1500);
  v.position.copy(p);
  v.rotation.set(pitch, yaw, 0, 'YXZ');
  v.updateMatrixWorld(true);
  return v;
}

describe('what a view reads of the key light\'s map', () => {
  it('holds the look-up of every point the view draws inside the map, whatever the sun, the pose and the lens', () => {
    const rnd = mulberry32(7);
    const f = new ViewFootprint();
    const p = new THREE.Vector3();
    const l = new THREE.Vector3();
    let read = 0;
    for (let k = 0; k < 300; k += 1) {
      const elevation = THREE.MathUtils.degToRad(4 + rnd() * 86);
      const azimuth = rnd() * Math.PI * 2;
      const dir = new THREE.Vector3(Math.cos(elevation) * Math.sin(azimuth), -Math.sin(elevation), Math.cos(elevation) * Math.cos(azimuth)).normalize();
      // Kilometres from the origin, as an open world's town is.
      const ground = new THREE.Vector3(3000 * rnd(), 40 * rnd(), 3000 * rnd());
      const map = mapCamera(dir, ground, 8 + rnd() * 54);
      const view = viewAt(new THREE.Vector3(ground.x, ground.y + rnd() * 30, ground.z), rnd() * Math.PI * 2, (rnd() - 0.5) * 3, 20 + rnd() * 80, 0.5 + rnd() * 2);
      expect(f.place(view, map, FOOTPRINT_PAD_M)).toBe(true);
      expect(f.count).toBeLessThanOrEqual(FOOTPRINT_MAX_CORNERS);
      for (let i = 0; i < 200; i += 1) {
        // A place the view draws: a point of the screen, some way ahead (most of them near, where the map lies).
        p.set(rnd() * 2 - 1, rnd() * 2 - 1, 0.5).unproject(view).sub(view.position).normalize().multiplyScalar(0.1 + rnd() ** 3 * 200).add(view.position);
        l.copy(p).applyMatrix4(map.matrixWorldInverse);
        if (l.x < map.left || l.x > map.right || l.y < map.bottom || l.y > map.top || -l.z < map.near || -l.z > map.far) continue;
        read += 1;
        expect(inside(f, l.x, l.y)).toBe(true);
        // Moved by up to the pad (the normal's bias, a relief's recess): still inside, or off the map.
        const mx = Math.min(map.right, Math.max(map.left, l.x + (rnd() * 2 - 1) * FOOTPRINT_PAD_M));
        const my = Math.min(map.top, Math.max(map.bottom, l.y + (rnd() * 2 - 1) * FOOTPRINT_PAD_M));
        expect(inside(f, mx, my)).toBe(true);
      }
    }
    // The poses do read the map (the sampling is not vacuous).
    expect(read).toBeGreaterThan(10_000);
  });

  it('is a part of the map in a street view, and the same share whichever way the eye and the sun turn together', () => {
    const f = new ViewFootprint();
    const shares: number[] = [];
    for (let k = 0; k < 8; k += 1) {
      const turn = (k / 8) * Math.PI * 2;
      const dir = new THREE.Vector3(Math.sin(turn + 1), -1.1, Math.cos(turn + 1)).normalize();
      const map = mapCamera(dir, new THREE.Vector3(1160, 3, 1240), 48);
      expect(f.place(viewAt(new THREE.Vector3(1160, 6, 1240), turn, -0.15), map, FOOTPRINT_PAD_M)).toBe(true);
      shares.push(f.share);
    }
    for (const s of shares) expect(s).toBeCloseTo(shares[0]!, 6);
    expect(shares[0]).toBeGreaterThan(0.1);
    expect(shares[0]).toBeLessThan(0.6);
  });

  it('is nothing where the view does not reach the map, and an orthographic view\'s own box where it does', () => {
    const f = new ViewFootprint();
    const map = mapCamera(new THREE.Vector3(0, -1, 0), new THREE.Vector3(), 24);
    // High over the map, looking up.
    expect(f.place(viewAt(new THREE.Vector3(0, 200, 0), 0, Math.PI / 2), map, 1)).toBe(true);
    expect([f.count, f.share]).toEqual([0, 0]);
    expect(f.meetsSphere(new THREE.Sphere(new THREE.Vector3(), 5))).toBe(false);
    const top = new THREE.OrthographicCamera(-5, 5, 4, -4, 0.1, 500);
    top.position.set(3, 100, 2);
    top.lookAt(3, 0, 2);
    top.updateMatrixWorld(true);
    expect(f.place(top, map, 1)).toBe(true);
    // 10 × 8 m and the pad on every side, of the map's 52 m square.
    expect(f.share * 52 * 52).toBeCloseTo(12 * 10, 3);
  });

  it('of a picture that is seen in part is what that part reads', () => {
    const f = new ViewFootprint();
    const map = mapCamera(new THREE.Vector3(0.4, -1.1, 0.2).normalize(), new THREE.Vector3(1160, 3, 1240), 48);
    const view = new AimedCamera(60, 16 / 9, 0.1, 1500);
    view.position.set(1160, 6, 1240);
    view.rotation.set(-0.15, 0.5, 0, 'YXZ');
    view.updateMatrixWorld(true);
    f.place(view, map, FOOTPRINT_PAD_M);
    const whole = f.share;
    // Right of a slanted line.
    view.seen.set([[0.4, 0], [1, 0], [1, 1], [0.6, 1]], view.aspect);
    expect(f.isFor(view)).toBe(false);
    f.place(view, map, FOOTPRINT_PAD_M);
    expect(f.isFor(view)).toBe(true);
    expect(f.share).toBeLessThan(whole * 0.75);
    const rnd = mulberry32(11);
    const p = new THREE.Vector3();
    let read = 0;
    for (let i = 0; i < 2000; i += 1) {
      const y = rnd();
      const x = 0.4 + 0.2 * y + rnd() * (0.6 - 0.2 * y);
      p.set(x * 2 - 1, 1 - y * 2, 0.5).unproject(view).sub(view.position).normalize().multiplyScalar(0.1 + rnd() * 60).add(view.position).applyMatrix4(map.matrixWorldInverse);
      if (p.x < map.left || p.x > map.right || p.y < map.bottom || p.y > map.top || -p.z < map.near || -p.z > map.far) continue;
      read += 1;
      expect(inside(f, p.x, p.y)).toBe(true);
    }
    expect(read).toBeGreaterThan(300);
  });

  it('leaves out a caster only where its shadow cannot reach what the view reads', () => {
    const rnd = mulberry32(3);
    const f = new ViewFootprint();
    const dir = new THREE.Vector3(0.5, -0.8, 0.3).normalize();
    const map = mapCamera(dir, new THREE.Vector3(100, 0, 50), 48);
    const view = viewAt(new THREE.Vector3(100, 2, 50), 0.7, -0.1);
    f.place(view, map, FOOTPRINT_PAD_M);
    const s = new THREE.Sphere();
    const l = new THREE.Vector3();
    let kept = 0;
    let left = 0;
    for (let i = 0; i < 4000; i += 1) {
      s.center.set(100 + (rnd() - 0.5) * 90, rnd() * 15, 50 + (rnd() - 0.5) * 90);
      s.radius = rnd() * 3;
      l.copy(s.center).applyMatrix4(map.matrixWorldInverse);
      let touches = false;
      // Any point of the sphere's disc on the map that the polygon holds.
      for (let k = 0; k < 24 && !touches; k += 1) touches = inside(f, l.x + Math.cos(k) * s.radius * (k / 23), l.y + Math.sin(k) * s.radius * (k / 23));
      if (f.meetsSphere(s)) kept += 1;
      else {
        left += 1;
        expect(touches).toBe(false);
      }
    }
    expect(kept).toBeGreaterThan(400);
    expect(left).toBeGreaterThan(400);
  });

  it('knows the view it was placed for: not after a turn, a move or another lens, but through its sub-pixel jitter', () => {
    const f = new ViewFootprint();
    const map = mapCamera(new THREE.Vector3(0.3, -1, 0.2), new THREE.Vector3(), 24);
    const view = viewAt(new THREE.Vector3(1, 2, 3), 0.4, -0.2);
    expect(f.isFor(view)).toBe(false);
    f.place(view, map, 1);
    expect(f.isFor(view)).toBe(true);
    view.setViewOffset(320, 180, 0.5, -0.5, 320, 180);
    expect(f.isFor(view)).toBe(true);
    view.clearViewOffset();
    for (const change of [() => view.rotateY(0.01), () => (view.position.x += 0.01), () => ((view.fov += 1), view.updateProjectionMatrix())]) {
      change();
      view.updateMatrixWorld(true);
      expect(f.isFor(view)).toBe(false);
      f.place(view, map, 1);
      expect(f.isFor(view)).toBe(true);
    }
  });

  it('is told how far aside of its place anything looks its shadow up', () => {
    // The files run before in this worker may have left sprites that do: these look farther.
    const before = lookupAsideM();
    const [near, far] = [{ shadowLookupM: before + 0.5 }, { shadowLookupM: before + 4 }];
    const ends = [near, far].map(looksUpAside);
    expect(lookupAsideM()).toBe(before + 4);
    ends[1]!();
    expect(lookupAsideM()).toBe(before + 0.5);
    ends[0]!();
    expect(lookupAsideM()).toBe(before);
  });

  it('answers "not known" for a camera of several views or one with no finite matrix, and the page flag turns it off', () => {
    const f = new ViewFootprint();
    const map = mapCamera(new THREE.Vector3(0, -1, 0), new THREE.Vector3(), 24);
    expect(f.place(new THREE.ArrayCamera([new THREE.PerspectiveCamera()]), map, 1)).toBe(false);
    const broken = new THREE.PerspectiveCamera();
    broken.projectionMatrix.elements[0] = Number.NaN;
    expect(f.place(broken, map, 1)).toBe(false);
    expect([shadowViewFromUrl(''), shadowViewFromUrl('?shadowView=off'), shadowViewFromUrl('?shadowView=on')]).toEqual([true, false, true]);
  });
});
