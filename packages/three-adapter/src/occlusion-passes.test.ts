/** A frame's two passes (occlusion-passes.ts): which draws are theirs. */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { threeStandIn, twoPassScene } from './two-pass-fixture';

describe('the two passes of a frame', () => {
  it('leave to three what one of their draws renders from a scene of its own, for the same camera', () => {
    const { renderer, occ, frame, s, camera, rows, cutout } = twoPassScene('next');
    occ.update([], camera, undefined, null);
    const t = threeStandIn(renderer, frame);
    const inner = new THREE.Scene();
    const far = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    inner.add(far);
    // A draw of each pass fills a target it reads first, as the far bricks' does.
    const r = renderer as unknown as { renderObject: (...draw: unknown[]) => void };
    const three = r.renderObject;
    r.renderObject = (...draw) => {
      if (draw[0] === rows[0] || draw[0] === cutout) t.render(inner, camera);
      three(...draw);
    };
    frame.draw(t.render, s, camera, { depthTexture: null } as unknown as THREE.RenderTarget);
    expect([t.drawn[1], t.drawn[2]].map((drawn) => drawn.filter((o) => o === far).length)).toEqual([1, 1]);
    frame.dispose();
    occ.dispose();
  });
});
