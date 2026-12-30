import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { hearGeometry, hearWrites, type GeometryReader } from './geometry-news';

const reader = (): { r: GeometryReader; ref: WeakRef<GeometryReader>; told: () => boolean } => {
  const r: GeometryReader = { told: false, lists: null };
  return {
    r,
    ref: new WeakRef<GeometryReader>(r),
    told: () => {
      const was = r.told;
      r.told = false;
      return was;
    },
  };
};

describe('geometries that say when they changed', () => {
  it('are heard when a buffer they hold is written, and the write is still marked', () => {
    const a = new THREE.BufferAttribute(new Float32Array(9), 3);
    const { r, ref, told } = reader();
    hearWrites(a, r, ref);
    expect(told()).toBe(false);
    a.needsUpdate = true;
    expect(told()).toBe(true);
    expect(a.version).toBe(1);
    new THREE.BufferAttribute(new Float32Array(9), 3).needsUpdate = true;
    expect(told()).toBe(false);
  });

  it('are heard through the attributes of interleaved data', () => {
    const data = new THREE.InstancedInterleavedBuffer(new Float32Array(16), 16);
    const column = new THREE.InterleavedBufferAttribute(data, 4, 0);
    const { r, ref, told } = reader();
    hearWrites(data, r, ref);
    column.needsUpdate = true;
    expect(told()).toBe(true);
    expect(data.version).toBe(1);
  });

  it('are heard when they are given or lose an attribute or an index', () => {
    const g = new THREE.BufferGeometry();
    const { r, told } = reader();
    hearGeometry(g, r);
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    expect(told()).toBe(true);
    g.setIndex([0, 1, 2]);
    expect(told()).toBe(true);
    expect(g.index!.count).toBe(3);
    g.deleteAttribute('position');
    expect(told()).toBe(true);
    expect(g.getAttribute('position')).toBeUndefined();
    new THREE.BufferGeometry().setIndex([0]);
    expect(told()).toBe(false);
  });

  it('are all told of a buffer many of them hold, each once', () => {
    const a = new THREE.BufferAttribute(new Float32Array(9), 3);
    const readers = Array.from({ length: 100 }, reader);
    for (const { r, ref } of [...readers, ...readers]) hearWrites(a, r, ref);
    expect((a as unknown as { tlReaders: unknown[] }).tlReaders).toHaveLength(100);
    a.needsUpdate = true;
    expect(readers.every(({ told }) => told())).toBe(true);
  });
});
