/**
 * Copies the depth pyramid admits after the first pass: drawn by the next frame's first pass (the default), so the
 * second render hands three only what draws after the pyramid; `lateCopies=same` keeps them in the frame's second
 * pass. A real two-pass frame over the culled-instance table's copy-set rows (three's walk stood in for: every visible
 * mesh through the render-object function the pass set), and the table's compute passes as WGSL.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { StorageBufferAttribute } from 'three/webgpu';

import { frameDepth } from './frame-copy';
import { InstanceOcclusion } from './occlusion-instances';
import { computeWgsl, wgslRenderer } from './test-wgsl';
import { kernelsOf, threeStandIn, twoPassScene } from './two-pass-fixture';

describe('late copies', () => {
  it('by default the second render is handed only what draws after the pyramid: the rows are lifted, shown again before its first draw, and its nested shadow map sees every caster', () => {
    const { renderer, occ, frame, s, camera, rows, glass, cutout } = twoPassScene('next');
    occ.update([], camera, undefined, null);
    const t = threeStandIn(renderer, frame);
    frame.draw(t.render, s, camera, { depthTexture: null } as unknown as THREE.RenderTarget);
    // The first pass: the 50 rows (the transparent draw and the cut-out are walked, not drawn).
    expect(t.handed[1]).toBe(52);
    expect(t.drawn[1]).toHaveLength(50);
    // The second: the render-object function called for the two view draws only.
    expect(t.handed[2]).toBe(2);
    expect(new Set(t.drawn[2])).toEqual(new Set([glass, cutout]));
    // The second render's shadow map (a nested render at its first draw) saw all 52 casters: the rows were shown again.
    expect(t.casters).toEqual([52, 52]);
    // And after the frame every row is shown.
    expect(rows.every((m) => m.visible)).toBe(true);
    for (const m of rows) expect(occ.bothPasses(m)).toBe(false);
    frame.dispose();
    occ.dispose();
  });

  it('with lateCopies=same the rows are handed to the second render too (drawn in both passes, as today)', () => {
    const { renderer, occ, frame, s, camera, rows } = twoPassScene('same');
    occ.update([], camera, undefined, null);
    const t = threeStandIn(renderer, frame);
    frame.draw(t.render, s, camera, { depthTexture: null } as unknown as THREE.RenderTarget);
    expect(t.drawn[1]).toHaveLength(50);
    expect(t.handed[2]).toBe(52);
    expect(t.drawn[2]).toHaveLength(52);
    for (const m of rows) expect(t.drawn[2]).toContain(m);
    expect(t.casters).toEqual([52, 52]);
    frame.dispose();
    occ.dispose();
  });

  it('goes by the frame a kept answer is of: the first list leaves out what this view tested hidden in the frame before, the late test keeps its answer beside the other views\' and grows each sphere by the travel', () => {
    const occ = new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true });
    const kernel = kernelsOf(occ);
    const pyramid = { storage: () => new StorageBufferAttribute(new Float32Array(16), 1), generation: 0 };
    const early = computeWgsl(kernel('early', null, false, false, true).node);
    const late = computeWgsl(kernel('late', pyramid, false, false, true, false, false).node);
    // Both lists read a kept word alike: of this frame, the bits put by; of the frame before (the stamps come round), its own; else none.
    const before = /(\w+) = \( (\w+) >> 8u \);\s*if \( \( \1 == object\.(\w+) \) \) \{\s*(\w+) = \( \( \2 >> 4u \) & 15u \);\s*\} else \{\s*if \( \( \1 == \( \( object\.\3 \+ 16777215u \) & 16777215u \) \) \) \{\s*(\w+) = \( \2 & 15u \);\s*\} else \{\s*\5 = 0u;\s*\}\s*\4 = \5;\s*\}\s*(\w+) = \4;/;
    for (const program of [early, late]) {
      const bits = before.exec(program)![6]!;
      // A copy is drawn first unless a bit the pass hides is among them.
      expect(program).toMatch(new RegExp(`\\( ${bits} & object\\.\\w+ \\) == 0u`));
    }
    // The late test keeps the others' answers of this frame or puts the last frame's by, and adds this view's bit where it is hidden (not seen, and wholly on the screen).
    expect(late).toMatch(/if \( \( \w+ == object\.\w+ \) \) \{\s*(\w+) = \( \w+ & \( ~ object\.(\w+) \) \);\s*\} else \{\s*\1 = \( \( object\.\w+ << 8u \) \| \( \w+ << 4u \) \);\s*\}\s*if \( \( \w+ \|\| \w+ \) \) \{\s*(\w+) = 0u;\s*\} else \{\s*\3 = object\.\2;\s*\}\s*\w+\.value\[[^\]]+\] = \( \1 \| \3 \);/);
    // The sphere's radius grows by the travel (a uniform) before its corners are taken.
    expect(late).toMatch(/\]\.w \+ object\.\w+ \)/);
    occ.dispose();
  });

  it('words its programs alike however much was made before them (the browser keeps what a text was compiled to)', () => {
    const occ = new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true });
    const kernel = kernelsOf(occ);
    const pyramid = { storage: () => new StorageBufferAttribute(new Float32Array(16), 1), generation: 0 };
    const lists = (): string[] => [computeWgsl(kernel('early', null, false, false, true).node), computeWgsl(kernel('late', pyramid, false, false, true, false, false).node)];
    expect(lists()).toEqual(lists());
    occ.dispose();
  });
});

describe('the depth read by see-through draws of the second pass', () => {
  it('is copied for the first of them, and again for the first after one that writes depth', () => {
    const { renderer, occ, frame, s, camera, glass, cutout } = twoPassScene('next');
    glass.visible = false;
    const target = new THREE.RenderTarget(8, 8);
    const copied: string[] = [];
    /** A see-through draw that reads the depth (`reads`), or writes some. */
    const add = (name: string, o: { reads?: boolean; depthWrite?: boolean }): void => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: o.depthWrite === true }));
      mesh.name = name;
      if (o.reads === true) mesh.userData['depth'] = frameDepth();
      s.add(mesh);
    };
    add('smoke', { reads: true });
    add('sparks', { reads: true });
    add('net', { depthWrite: true });
    add('mist', { reads: true });
    add('dust', { reads: true });
    occ.update([], camera, undefined, null);
    const t = threeStandIn(renderer, frame);
    const r = renderer as unknown as { renderObject: (...a: unknown[]) => void };
    const drawn = r.renderObject;
    r.renderObject = (...a) => {
      const o = a[0] as THREE.Object3D;
      const renderers = { getRenderTarget: () => target, getCanvasTarget: () => null, copyFramebufferToTexture: () => void copied.push(o.name) };
      (o.userData['depth'] as { updateBefore(f: unknown): void } | undefined)?.updateBefore({ renderer: renderers });
      drawn(...a);
    };
    for (let picture = 0; picture < 2; picture++) {
      copied.length = 0;
      frame.draw(t.render, s, camera, { depthTexture: null } as unknown as THREE.RenderTarget);
      expect(copied).toEqual(['smoke', 'mist']);
    }
    expect(t.drawn[2].filter((o) => o !== cutout).map((o) => o.name).slice(0, 5)).toEqual(['smoke', 'sparks', 'net', 'mist', 'dust']);
    frame.dispose();
    occ.dispose();
  });
});
