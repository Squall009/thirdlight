/**
 * A picture a pass of its own draws, and what the programs that sample it do to that pass: three's own node builder
 * builds them (no GPU), and a recorder stands for the pass's draw.
 */
import * as THREE from 'three';
import { uv, vec4 } from 'three/tsl';
import { MeshBasicNodeMaterial, type NodeMaterial, type QuadMesh } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { drawnTexture } from './drawn-texture';
import { fragmentWgslOf, wgslRenderer } from './test-wgsl';

function sampled() {
  const renderer = wgslRenderer();
  const drawn: { node: unknown; version: number; share: number }[] = [];
  const colour = vec4(1, 0, 0, 1);
  const picture = drawnTexture(colour, { resolutionScale: 0.5, count: 1 });
  renderer.setSize(64, 32, false);
  (renderer as unknown as { render(quad: QuadMesh): void }).render = (quad) => {
    const material = quad.material as NodeMaterial;
    drawn.push({ node: material.fragmentNode, version: material.version, share: renderer.getRenderTarget()!.width / 64 });
  };
  /** Build a program that samples it. */
  const build = (read = picture): string => {
    const material = new MeshBasicNodeMaterial();
    material.colorNode = read;
    return fragmentWgslOf(renderer, new THREE.Scene(), new THREE.Mesh(new THREE.PlaneGeometry(), material));
  };
  const frame = (): void => picture.updateBefore({ renderer });
  return { picture, colour, drawn, build, frame };
}

describe('a texture a pass of its own draws', () => {
  it('is drawn from its node, at its share of the screen, and sampled by the programs that read it', () => {
    const { colour, drawn, build, frame, picture } = sampled();
    expect(build()).toContain('textureSample');
    expect(build(picture.sample(uv().mul(2)))).toContain('textureSample');
    frame();
    expect(drawn).toEqual([{ node: colour, version: drawn[0]!.version, share: 0.5 }]);
  });

  it("has its pass's program built once: one more that samples it is no reason to build it again", () => {
    const { drawn, build, frame, picture } = sampled();
    build();
    frame();
    build();
    build(picture.sample(uv().mul(2)));
    frame();
    expect(drawn[1]!.version).toBe(drawn[0]!.version);
  });
});
