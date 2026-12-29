/**
 * Draws whose copies a culler on the GPU takes, drawn for the first time in a running frame. They are left out until
 * their program is there (`first-draws.ts`), and that program reads the copies through the culler's list: the draw's
 * arguments count what the list holds, so one that read its own columns would draw as many of the first copies it
 * holds, whichever were listed. The draws, the culler and the node builds are the real ones; only the device is absent.
 */
import * as THREE from 'three';
import { positionLocal } from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { createAttributeInstancedMesh, culledCopyVec4, CULLED_COPIES_KEY } from './attribute-instancing';
import { firstDrawStage } from './first-draw-fixture';
import { attachFirstDraws, FirstDraws } from './first-draws';
import { InstanceOcclusion } from './occlusion-instances';
import { wgslRenderer } from './test-wgsl';
import { declareVertexReach } from './vertex-reach';
import { FAR_NODE_FLOATS, FarNodeCopies } from './voxel-far-cull';
import { PieceDraw } from './voxel-piece-draw';

const COPIES = 256;
/** Enough triangles that its copies are worth culling one by one. */
const box = (): THREE.BufferGeometry => new THREE.BoxGeometry(1, 1, 1, 6, 6, 6);

/** One mesh of each kind of draw the culler takes copy by copy, and whether a frame lists it among the scene's drawables (a world's own draws lie below one). */
const KINDS: Readonly<Record<string, () => { mesh: THREE.Mesh; listed: boolean }>> = {
  'a kind of kit piece': () => {
    const draw = new PieceDraw(box(), new THREE.MeshBasicMaterial(), COPIES, { viewCount: () => null });
    draw.mesh.onBeforeRender = (_r, scene) => void draw.meet(scene);
    return { mesh: draw.mesh, listed: false };
  },
  'a group of copies': () => ({ mesh: createAttributeInstancedMesh(box(), new THREE.MeshBasicMaterial(), COPIES).mesh, listed: true }),
  'a group of far nodes': () => {
    const geometry = new THREE.InstancedBufferGeometry().copy(box() as THREE.InstancedBufferGeometry);
    const buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(COPIES * FAR_NODE_FLOATS), FAR_NODE_FLOATS);
    geometry.setAttribute('node', new THREE.InterleavedBufferAttribute(buffer, 4, 0));
    const material = new MeshBasicNodeMaterial();
    material.positionNode = positionLocal.add(culledCopyVec4('node', 0).xyz);
    declareVertexReach(material, () => 0);
    const mesh = new THREE.Mesh(geometry, material);
    const nodes = new FarNodeCopies(mesh, buffer, new Float32Array(COPIES * 6), COPIES);
    mesh.onBeforeRender = (_r, scene) => nodes.beforeDraw(scene, false);
    return { mesh, listed: false };
  },
};

describe.each(Object.entries(KINDS))('%s first drawn in a running frame', (_name, make) => {
  /** The mesh in a scene that has no culler yet; it `comes` as a frame begins. */
  async function stage() {
    const s = await firstDrawStage();
    const asked: ((tried: boolean) => void)[] = [];
    attachFirstDraws(s.scene, new FirstDraws((_object, done) => void asked.push(done), () => 1000));
    const { mesh, listed } = make();
    s.scene.add(new THREE.Group().add(mesh));
    const comes = (): void => {
      const culler = new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true });
      culler.attach(s.scene);
      culler.update(listed ? [mesh] : [], null);
    };
    /** Whether the frame drew it, and whether its program reads the culler's list. */
    const frame = (): boolean | null => (s.draw(mesh).drawn.length === 0 ? null : s.vertexPrograms()[0]!.includes('var<storage'));
    const built = (): void => {
      s.precompile(mesh);
      for (const done of asked.splice(0)) done(true);
    };
    return { mesh, comes, frame, built };
  }

  it('has its copies read by the list of a culler that is there', async () => {
    const { mesh, comes, frame, built } = await stage();
    comes();
    expect(frame()).toBeNull();
    // It was taken when its program was asked for: the one that is built is the one it is drawn with.
    expect(mesh.userData[CULLED_COPIES_KEY]).toBeDefined();
    built();
    expect(frame()).toBe(true);
  });

  it('waits for that program again when the culler comes before it was drawn', async () => {
    const { comes, frame, built } = await stage();
    expect(frame()).toBeNull();
    built();
    comes();
    expect(frame()).toBeNull();
    built();
    expect(frame()).toBe(true);
  });

  it('reads its own columns where there is none', async () => {
    const { frame, built } = await stage();
    expect(frame()).toBeNull();
    built();
    expect(frame()).toBe(false);
  });
});
