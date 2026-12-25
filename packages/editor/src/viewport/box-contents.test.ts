/** Which drawn shapes lie wholly inside a box on the screen. */
import { SPRITE_ROW_KEY } from '@thirdlight/three-adapter';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { boxContents, ScreenRegion } from './box-contents';
import { boxBetween } from './screen-box';

/** A 90° square view 200 px wide at (10, 20) on the page, looking along -Z: at 10 m, 1 m is 10 px. */
const RECT = { left: 10, top: 20, width: 200, height: 200 };
function region(left: number, top: number, right: number, bottom: number): ScreenRegion {
  const camera = new THREE.PerspectiveCamera(90, 1, 0.1, 100);
  return new ScreenRegion(camera, RECT, { left: 10 + left, top: 20 + top, right: 10 + right, bottom: 20 + bottom });
}
const at = (mesh: THREE.Mesh, x: number, y: number, z: number): THREE.Mesh => {
  mesh.position.set(x, y, z);
  return mesh;
};
const flat = (w: number, h: number): THREE.Mesh => new THREE.Mesh(new THREE.PlaneGeometry(w, h));

describe('a box on the screen', () => {
  it('is the same whichever corner it was dragged from', () => {
    expect(boxBetween({ x: 30, y: 5 }, { x: 10, y: 45 })).toEqual({ left: 10, top: 5, right: 30, bottom: 45 });
  });

  it('holds what is wholly inside its sides, and not what one side cuts', () => {
    // 2 m × 2 m at (5, 5, -10): pixels 140 to 160 across, 40 to 60 down.
    const plate = at(flat(2, 2), 5, 5, -10);
    expect(region(139, 39, 161, 61).holdsMesh(plate)).toBe(true);
    for (const r of [region(142, 39, 161, 61), region(139, 42, 161, 61), region(139, 39, 158, 61), region(139, 39, 161, 58)]) expect(r.holdsMesh(plate)).toBe(false);
    // Mirrored below the middle: up on the screen is up in the world.
    expect(region(139, 39, 161, 61).holdsMesh(at(flat(2, 2), 5, -5, -10))).toBe(false);
  });

  it('holds nothing behind the camera or past where it draws', () => {
    const all = region(0, 0, 200, 200);
    expect(all.holdsMesh(at(flat(1, 1), 0, 0, -50))).toBe(true);
    expect(all.holdsMesh(at(flat(1, 1), 0, 0, 5))).toBe(false);
    expect(all.holdsMesh(at(flat(1, 1), 0, 0, -101))).toBe(false);
    expect(all.holdsPoint(new THREE.Vector3(0, 0, -5))).toBe(true);
    expect(all.holdsPoint(new THREE.Vector3(0, 0, 5))).toBe(false);
  });

  it('goes by the shape itself where its box sticks out past it', () => {
    // A ball 2 m across reaches 10 px from its middle, its box's near corners more.
    const ball = at(new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16)), 0, 0, -10);
    expect(region(89.5, 89.5, 110.5, 110.5).holdsMesh(ball)).toBe(true);
    expect(region(92, 89, 111, 111).holdsMesh(ball)).toBe(false);
  });

  it('follows a turned and scaled object, and counts only the points a shape draws', () => {
    const plate = at(flat(2, 2), 0, 0, -10);
    plate.scale.set(3, 1, 1);
    plate.rotation.z = Math.PI / 2;
    expect(region(89, 69, 111, 131).holdsMesh(plate)).toBe(true);
    expect(region(69, 89, 131, 111).holdsMesh(plate)).toBe(false);
    // Shared points an index leaves out draw nothing.
    const shared = new THREE.BufferGeometry();
    shared.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0, 9, 9, 0], 3));
    shared.setIndex([0, 1, 2]);
    expect(region(99, 89, 111, 101).holdsMesh(at(new THREE.Mesh(shared), 0, 0, -10))).toBe(true);
  });

  it('holds a set of copies when every copy is inside, and an empty shape never', () => {
    const copies = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), undefined, 2);
    copies.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-3, 0, -10));
    copies.setMatrixAt(1, new THREE.Matrix4().makeTranslation(3, 0, -10));
    expect(region(64, 94, 136, 106).holdsMesh(copies)).toBe(true);
    expect(region(64, 94, 120, 106).holdsMesh(copies)).toBe(false);
    expect(region(0, 0, 200, 200).holdsMesh(new THREE.Mesh(new THREE.BufferGeometry()))).toBe(false);
  });

  it('holds a sprite by its box: its corners are put in place as it is drawn, not in its shape', () => {
    // A picture 6 m wide round its pivot, on the quad of 1 m every picture is drawn on.
    const quad = new THREE.PlaneGeometry(1, 1);
    quad.boundingBox = new THREE.Box3(new THREE.Vector3(-3, 0, 0), new THREE.Vector3(3, 2, 0));
    const sprite = at(new THREE.Mesh(quad), 0, 0, -10);
    sprite.userData[SPRITE_ROW_KEY] = 0;
    expect(region(69, 79, 131, 101).holdsMesh(sprite)).toBe(true);
    expect(region(90, 79, 131, 106).holdsMesh(sprite)).toBe(false);
  });

  it('holds a box in the world by its corners', () => {
    const box = new THREE.Box3(new THREE.Vector3(-1, -1, -12), new THREE.Vector3(1, 1, -10));
    expect(region(89, 89, 111, 111).holdsBox(box)).toBe(true);
    expect(region(91, 89, 111, 111).holdsBox(box)).toBe(false);
  });

  it('says for each object whether all it draws is inside, and for each icon where it stands', () => {
    const left = at(flat(1, 1), -3, 0, -10);
    const right = at(flat(1, 1), 3, 0, -10);
    const batch = at(flat(50, 50), 0, 0, -10);
    batch.userData['tlBatch'] = true;
    const cells = new THREE.Box3(new THREE.Vector3(2, -1, -11), new THREE.Vector3(4, 1, -10));
    const held = boxContents(region(100, 80, 150, 120), {
      drawn: new Map([['pair', [left, right]], ['one', [right, batch]]]),
      cells: [['house', cells]],
      icons: [['lamp', new THREE.Matrix4().makeTranslation(3, 0, -10)], ['sun', new THREE.Matrix4().makeTranslation(-3, 0, -10)]],
    });
    expect(Object.fromEntries(held.drawn)).toEqual({ pair: false, one: true, house: true });
    expect(Object.fromEntries(held.icons)).toEqual({ lamp: true, sun: false });
  });
});
