import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ProjectedDecals } from './projected-decals';
import { staticDrawsFrame } from './material-looks';
import { geometryLookOf, geometryStamp } from './static-draws';

function looked() {
  const renderer = {};
  const g = new THREE.BoxGeometry();
  const look = geometryLookOf(g);
  const next = (): number => {
    staticDrawsFrame(renderer);
    return geometryStamp(look, renderer, 0);
  };
  next();
  return { g, look, next };
}

describe('what is looked at of a geometry', () => {
  it('stays while nothing happened and is another in the frame after a change', () => {
    const { g, look, next } = looked();
    for (const change of [
      () => void (g.getAttribute('position').needsUpdate = true),
      () => void (g.index!.needsUpdate = true),
      () => g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(48), 2)),
      () => void (g.getAttribute('uv').needsUpdate = true),
      () => g.deleteAttribute('normal'),
      () => g.setIndex([0, 1, 2]),
      () => void (g.index!.needsUpdate = true),
      () => g.setDrawRange(0, 3),
      () => void (g.drawRange.start = 1),
    ]) {
      const was = look.stamp;
      expect(next()).toBe(was);
      change();
      expect(next(), String(change)).not.toBe(was);
    }
  });

  it('tells what was written from what was replaced', () => {
    const { g, look, next } = looked();
    const { buffers, writes } = look;
    g.getAttribute('position').needsUpdate = true;
    next();
    expect([look.buffers === buffers, look.writes === writes]).toEqual([true, false]);
    g.setAttribute('position', g.getAttribute('position').clone());
    next();
    expect(look.buffers).not.toBe(buffers);
  });

  it('is found out in a while where nobody told', () => {
    const { g, look, next } = looked();
    const was = look.stamp;
    (g.getAttribute('position') as THREE.BufferAttribute).version += 1;
    for (let i = 0; i < 128; i += 1) next();
    expect(look.stamp).not.toBe(was);
  });
});

describe('the boxes decals left or came to', () => {
  it('are those since the revision asked for, however often it is asked', () => {
    const decals = new ProjectedDecals();
    const box = (x: number) => ({ min: [x, 0, 0], max: [x + 1, 1, 1], layerMask: 1 });
    decals.setBoxes([box(0)]);
    const from = decals.revision;
    expect(decals.boxesSince(from)).toEqual([]);
    decals.setBox(0, box(5));
    expect(decals.boxesSince(from)).toEqual([box(0), box(5)]);
    expect(decals.boxesSince(from)).toBe(decals.boxesSince(from));
    const later = decals.revision;
    decals.setBox(1, box(9));
    expect(decals.boxesSince(later)).toEqual([box(9)]);
    expect(decals.boxesSince(from)).toHaveLength(3);
    decals.setBoxes([box(0)]);
    expect(decals.boxesSince(later)).toBeNull();
  });
});
