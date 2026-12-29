/**
 * The ambient occlusion with its far reads from a small copy of the depth (post-gtao.ts): its program reads that copy
 * for far points and the depth itself for near ones, in as many directions and steps as three's; the copy is a share of
 * the scene's picture at every scale and is freed with it; other cameras and the page's flag draw three's own.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';

import { PictureRooms, type ScenePicture } from './picture-part';
import { AO_FAR_URL_PARAM, aoFarFromUrl, FAR_PX, FAR_STRIDE, OcclusionNode, seesFar } from './post-gtao';
import { fragmentWgslOf, wgslRenderer } from './test-wgsl';

type N = any;

function picture(): ScenePicture {
  const depth = new THREE.DepthTexture(64, 32);
  const normal = new THREE.Texture();
  const nodes: Record<string, N> = { depth: TSL.texture(depth), normal: TSL.texture(normal) };
  return { getTextureNode: (name = 'normal') => nodes[name], getViewZNode: () => TSL.float(0), _cameraNear: TSL.uniform(0.1), _cameraFar: TSL.uniform(100) };
}

function programOf(node: N): string {
  const r = wgslRenderer();
  node.setup({ getSharedContext: () => ({}), renderer: r });
  return fragmentWgslOf(r, new THREE.Scene(), new THREE.QuadMesh(node._material) as never);
}

describe('the ambient occlusion', () => {
  it('reads far points from the small copy and near ones from the depth itself', () => {
    const node = new OcclusionNode(picture(), new THREE.PerspectiveCamera(), null);
    const program = programOf(node);
    expect(program).toContain(`> ${FAR_PX} )`);
    // The two sides of a slice, each with a near and a far read; the gather for the pixel's own depth.
    const loads = [...program.matchAll(/textureLoad\( (\w+)/g)].map((m) => m[1]!);
    const twice = [...new Set(loads)].filter((name) => loads.filter((l) => l === name).length === 2);
    expect(twice).toHaveLength(2);
    expect(program).toContain('textureGather');
    // Three directions of six steps, as three takes for 16 samples.
    expect(program).toMatch(/i < 3;/);
    expect(program).toMatch(/j < 6;/);
    node.dispose();
  });

  it('draws the copy at its share of the scene\'s picture and frees it', () => {
    const node = new OcclusionNode(picture(), new THREE.PerspectiveCamera(), new PictureRooms({ getDrawingBufferSize: (v) => v.set(640, 360) }, 1));
    const drawn = (node as unknown as { farDrawn: N }).farDrawn;
    expect(drawn._resolutionScale ?? drawn.resolutionScale).toBe(1 / FAR_STRIDE);
    node.setSceneScale(0.5);
    expect(drawn._resolutionScale ?? drawn.resolutionScale).toBe(0.5 / FAR_STRIDE);
    expect([node.farTarget.texture.format, node.farTarget.texture.type]).toEqual([THREE.RedFormat, THREE.FloatType]);
    let freed = false;
    node.farTarget.addEventListener('dispose', () => void (freed = true));
    node.dispose();
    expect(freed).toBe(true);
  });

  it('is three\'s own for another kind of camera and where the page says so', () => {
    expect([new THREE.PerspectiveCamera(), new THREE.OrthographicCamera()].map(seesFar)).toEqual([true, false]);
    expect(['', `?${AO_FAR_URL_PARAM}=off`, `?${AO_FAR_URL_PARAM}=on`].map(aoFarFromUrl)).toEqual([true, false, true]);
  });
});
