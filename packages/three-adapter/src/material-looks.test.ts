/**
 * A material's values are looked at once a frame, and one that rests in its turn: seen a frame or two late that it
 * changed, in every frame while it goes on, and at once where a texture went.
 */
import * as THREE from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { frameTurns, RESTLESS_FRAMES } from '@thirdlight/shared';

import { COPIES_KEY, materialLookOf, materialStamp, staticDrawsFrame } from './material-looks';

afterEach(() => {
  frameTurns.fixed = null;
});

describe('the look at a material, in turns of three frames', () => {
  const renderer = {};
  /** Draws a frame: what `m` says of its values in it. */
  const frame = (m: THREE.Material): number => {
    frameTurns.begin(renderer, 0);
    staticDrawsFrame(renderer);
    return materialStamp(materialLookOf(m), renderer, 0);
  };
  const inTurns = <M extends THREE.Material>(m: M): M => {
    frameTurns.fixed = 3;
    materialLookOf(m);
    return m;
  };
  /** The frames until `m` says something else than `was`. */
  const late = (m: THREE.Material, was: number): number => {
    let frames = 1;
    while (frame(m) === was) if ((frames += 1) > 9) throw new Error('never seen');
    return frames;
  };

  it('sees that one at rest changed two frames late at most, and has several at rest looked at in different frames', () => {
    const some = Array.from({ length: 6 }, () => inTurns(new THREE.MeshStandardMaterial()));
    const was = some.map(frame);
    for (const m of some) m.color.setRGB(0.1, 0.2, 0.3);
    const seen = new Map<number, number>();
    for (let f = 1; f <= 3; f += 1) {
      frameTurns.begin(renderer, 0);
      staticDrawsFrame(renderer);
      for (const [i, m] of some.entries()) if (!seen.has(i) && materialStamp(materialLookOf(m), renderer, 0) !== was[i]) seen.set(i, f);
    }
    expect([...seen.values()].sort()).toEqual([1, 1, 2, 2, 3, 3]);
  });

  it('sees one that plays in every frame, until it has stood for a while', () => {
    const m = inTurns(new THREE.MeshStandardMaterial());
    let was = frame(m);
    m.emissiveIntensity = 0;
    late(m, was);
    for (let i = 1; i <= 10; i += 1) {
      was = frame(m);
      m.emissiveIntensity = i;
      expect(frame(m)).not.toBe(was);
    }
    for (let i = 0; i < RESTLESS_FRAMES; i += 1) was = frame(m);
    // (Six in a row: were it still looked at in every frame, each would be seen in the first.)
    const waits = Array.from({ length: 6 }, (_, i) => {
      for (let k = 0; k < RESTLESS_FRAMES + i; k += 1) was = frame(m);
      m.emissiveIntensity += 1;
      return late(m, was);
    });
    expect(Math.max(...waits)).toBeGreaterThan(1);
    expect(Math.max(...waits)).toBeLessThanOrEqual(3);
  });

  it('sees at once that a texture went, and one that was put there for it', () => {
    for (const M of [THREE.MeshStandardMaterial, THREE.MeshPhysicalMaterial]) {
      // (Whichever turn the frame has.)
      for (let turn = 0; turn < 3; turn += 1) {
        const first = new THREE.Texture();
        const m = inTurns(new M({ map: first }));
        let was = frame(m);
        for (let i = 0; i < turn; i += 1) was = frame(m);
        first.dispose();
        expect(frame(m)).not.toBe(was);
        for (let i = 0; i <= RESTLESS_FRAMES + turn; i += 1) was = frame(m);
        const second = new THREE.Texture();
        m.map = second;
        first.dispose();
        expect(frame(m)).not.toBe(was);
      }
    }
  });

  it('is as seldom as before once a texture of something else went', () => {
    const m = inTurns(new THREE.MeshStandardMaterial());
    let reads = 0;
    Object.defineProperty(m, 'roughness', { get: () => ((reads += 1), 1) });
    const looks = (frames: number): number => {
      reads = 0;
      for (let i = 0; i < frames; i += 1) frame(m);
      return reads;
    };
    for (let i = 0; i < RESTLESS_FRAMES; i += 1) frame(m);
    const once = looks(3);
    const other = new THREE.Texture();
    materialLookOf(new THREE.MeshStandardMaterial({ map: other }));
    other.dispose();
    expect(looks(1)).toBe(0);
    expect(looks(9)).toBe(3 * once);
  });

  it('is once after each copy at what is another\'s, whatever turn that would have', () => {
    const copy = inTurns(new THREE.MeshStandardMaterial()) as THREE.MeshStandardMaterial & { [COPIES_KEY]?: number };
    copy[COPIES_KEY] = 0;
    for (let turn = 0; turn < 3; turn += 1) {
      let was = 0;
      for (let i = 0; i <= RESTLESS_FRAMES + turn; i += 1) was = frame(copy);
      copy.roughness = turn / 4;
      copy[COPIES_KEY]! += 1;
      expect(frame(copy)).not.toBe(was);
      // (Nobody writes to it between two copies.)
      was = frame(copy);
      copy.metalness = turn / 4 + 0.1;
      expect([frame(copy), frame(copy), frame(copy)]).toEqual([was, was, was]);
    }
  });

  it('deduplicates shared ORM texture polling per frame and catches offset, needsUpdate, manual matrix, and dispose', () => {
    const tex = new THREE.Texture();
    const m = inTurns(new THREE.MeshStandardMaterial({ aoMap: tex, roughnessMap: tex, metalnessMap: tex }));
    let was = frame(m);
    tex.offset.set(0.25, 0);
    expect(late(m, was)).toBeLessThanOrEqual(3);

    was = frame(m);
    tex.needsUpdate = true;
    expect(frame(m)).not.toBe(was);

    tex.matrixAutoUpdate = false;
    was = frame(m);
    tex.matrix.elements[6] = 0.5;
    expect(frame(m)).not.toBe(was);

    // Still catches mid-frame disposal even if polled earlier in the same frame via another material.
    const other = new THREE.MeshStandardMaterial({ map: tex });
    for (let i = 0; i <= RESTLESS_FRAMES + 3; i += 1) {
      frame(m);
      frame(other);
    }
    was = frame(m);
    frameTurns.begin(renderer, 0);
    staticDrawsFrame(renderer);
    materialStamp(materialLookOf(other), renderer, 0);
    tex.dispose();
    expect(materialStamp(materialLookOf(m), renderer, 0)).not.toBe(was);
  });

  it('skips polling a textured material off its turn when an unrelated texture is disposed', () => {
    const ownTex = new THREE.Texture();
    const m = inTurns(new THREE.MeshStandardMaterial({ map: ownTex }));
    let reads = 0;
    Object.defineProperty(m, 'roughness', { get: () => ((reads += 1), 1) });
    for (let i = 0; i <= RESTLESS_FRAMES + 3; i += 1) frame(m);
    // Advance until m was just polled on its turn, then verify the next two frames skip polling even after an unrelated dispose.
    let guard = 0;
    while (guard < 6) {
      reads = 0;
      frame(m);
      if (reads > 0) break;
      guard += 1;
    }
    expect(reads).toBeGreaterThan(0);
    const other = new THREE.Texture();
    materialLookOf(new THREE.MeshStandardMaterial({ map: other }));
    other.dispose();
    reads = 0;
    frame(m);
    expect(reads).toBe(0);
    // Disposing m's own texture must poll immediately off-turn and bump its stamp.
    const was = materialStamp(materialLookOf(m), renderer, 0);
    ownTex.dispose();
    expect(frame(m)).not.toBe(was);
  });
});
