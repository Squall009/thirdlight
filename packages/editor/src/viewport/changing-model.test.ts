import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { ChangingModel } from './changing-model';
import type { PreviewStage } from './preview-renderer';

/** A stage that stands back from a thing as the real one does: where from, and how far the corners of what it shows reach towards the picture's edge (1: one touches it). */
function stage() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1.5);
  const framed: number[][] = [];
  const frame = (box: THREE.Box3, from: THREE.Vector3, fill: number): void => {
    framed.push(from.clone().normalize().toArray().map((n) => Number(n.toFixed(3))));
    const centre = box.getCenter(new THREE.Vector3());
    const radius = Math.max(0.1, box.getSize(new THREE.Vector3()).length() / 2);
    look(centre, from, (radius / Math.sin((camera.fov * Math.PI) / 360)) * fill);
  };
  const look = (at: THREE.Vector3, from: THREE.Vector3, distance: number): void => {
    camera.position.copy(at).addScaledVector(from.clone().normalize(), distance);
    camera.lookAt(at);
    camera.updateMatrixWorld(true);
  };
  const reach = (): number => {
    const { min, max } = new THREE.Box3().setFromObject(scene);
    const corners = [min.x, max.x].flatMap((x) => [min.y, max.y].flatMap((y) => [min.z, max.z].map((z) => new THREE.Vector3(x, y, z).project(camera))));
    return Math.max(...corners.flatMap((c) => [Math.abs(c.x), Math.abs(c.y)]));
  };
  return { scene, camera, framed, look, reach, as: { scene, camera, frame, setGrid: () => undefined } as unknown as PreviewStage };
}
function block(width: number, height: number, depth: number) {
  let gone = 0;
  return { root: new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), new THREE.MeshBasicMaterial()), dispose: () => void (gone += 1), gone: () => gone };
}
const cube = (size: number) => block(size, size, size);

describe('a model that keeps changing', () => {
  it('stays until the next one is there, and the newest one wins', async () => {
    const s = stage();
    const subject = new ChangingModel();
    subject.attach(s.as);
    const [first, slow, quick] = [cube(1), cube(1.1), cube(1.2)];
    expect(await subject.show(() => Promise.resolve(first))).toEqual([1, 1, 1]);
    let arrive: () => void = () => undefined;
    const late = subject.show(() => new Promise((go) => (arrive = () => go(slow))));
    expect(first.gone()).toBe(0);
    expect(await subject.show(() => Promise.resolve(quick))).toEqual([1.2, 1.2, 1.2].map((n) => expect.closeTo(n, 5)));
    arrive();
    expect([await late, first.gone(), slow.gone(), quick.gone()]).toEqual([null, 1, 1, 0]);
    // One that cannot be shown leaves the last one there.
    expect([await subject.show(() => Promise.resolve('no model')), quick.gone()]).toEqual(['no model', 0]);
    subject.dispose();
    expect([quick.gone(), s.scene.children.length]).toEqual([1, 0]);
    const after = cube(1);
    expect([await subject.show(() => Promise.resolve(after)), after.gone()]).toEqual([null, 1]);
  });

  it('is looked at from where the camera was turned to, which moves only for another size of thing', async () => {
    const s = stage();
    const subject = new ChangingModel();
    subject.attach(s.as);
    await subject.show(() => Promise.resolve(cube(1)));
    await subject.show(() => Promise.resolve(cube(1.1)));
    expect(s.framed.length).toBe(1);
    s.look(new THREE.Vector3(), new THREE.Vector3(0, 0, -1), 5);
    await subject.show(() => Promise.resolve(cube(3)));
    expect(s.framed.slice(1)).toEqual([[0, 0, -1]]);
    // There is room for it to grow until the camera moves again.
    await subject.show(() => Promise.resolve(cube(3.36)));
    expect([s.framed.length, s.reach()]).toEqual([2, expect.closeTo(0.94, 1)]);
    await subject.show(() => Promise.resolve(cube(3.4)));
    expect(s.framed.length).toBe(3);
  });

  it('fills the picture, a flat thing too', async () => {
    for (const thing of [cube(3.3), block(9.4, 0.4, 7), block(0.3, 9.4, 0.3), block(0.03, 0.02, 0.03)]) {
      const s = stage();
      const subject = new ChangingModel();
      subject.attach(s.as);
      await subject.show(() => Promise.resolve(thing));
      expect(s.reach()).toBeGreaterThan(0.6);
      expect(s.reach()).toBeLessThan(1);
    }
  });
});
