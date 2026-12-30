import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { takeOut } from './take-out';

describe('taking a child out', () => {
  it('leaves every other child where it was but the last one, which comes in its place, and tells of it as three does', () => {
    const scene = new THREE.Scene();
    const [a, b, c, d] = Array.from({ length: 4 }, () => new THREE.Object3D()) as [THREE.Object3D, THREE.Object3D, THREE.Object3D, THREE.Object3D];
    scene.add(a, b, c, d);
    const told: unknown[] = [];
    scene.addEventListener('childremoved', (e) => told.push((e as unknown as { child: THREE.Object3D }).child));
    b.addEventListener('removed', () => told.push('removed'));
    takeOut(b);
    expect(scene.children).toEqual([a, d, c]);
    expect(b.parent).toBeNull();
    expect(told).toEqual(['removed', b]);
    takeOut(c);
    expect(scene.children).toEqual([a, d]);
    takeOut(c);
    takeOut(a);
    takeOut(d);
    expect(scene.children).toEqual([]);
  });
});
