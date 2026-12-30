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
import { INSTANCE_FLOATS } from '@thirdlight/project-model';

import { createAttributeInstancedMesh, culledCopyVec4, CULLED_COPIES_KEY } from './attribute-instancing';
import { buildGpuCopySet, type GpuCopySetHandle } from './copies-gpu';
import { firstDrawStage } from './first-draw-fixture';
import { attachFirstDraws, FirstDraws } from './first-draws';
import { hearObject } from './object-news';
import { InstanceOcclusion } from './occlusion-instances';
import { wgslRenderer } from './test-wgsl';
import { declareVertexReach } from './vertex-reach';
import { ViewCuller } from './view-cull';
import type { ModelInstance } from './visual';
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

describe('sets of a model\'s copies first drawn in a running frame', () => {
  const material = new THREE.MeshStandardMaterial();
  const model = { glbRoot: new THREE.Group().add(new THREE.Mesh(box(), material)) } as unknown as ModelInstance;
  const setAt = (x: number): GpuCopySetHandle => {
    const floats = new Float32Array(2 * INSTANCE_FLOATS);
    for (let c = 0; c < 2; c += 1) floats.set([x + c * 2, 0, 0, 0, 0, 0, 1, 1, 1, 1], c * INSTANCE_FLOATS);
    return buildGpuCopySet(model, floats, 2, `set at ${x}`);
  };

  async function stage() {
    const s = await firstDrawStage();
    const asked: { object: THREE.Object3D; done(tried: boolean): void }[] = [];
    attachFirstDraws(s.scene, new FirstDraws((object, done) => void asked.push({ object, done }), () => 1000));
    const culler = new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true });
    const comes = (x: number): THREE.Mesh => {
      const set = setAt(x);
      s.scene.add(set.group);
      return set.drawMeshes[0]! as THREE.Mesh;
    };
    /** `first` waits for one program, and has it from then on; another of the same model has it from its first frame on. */
    const areBuiltOnce = (first: THREE.Mesh, asks: number): void => {
      expect(s.draw(first)).toEqual({ drawn: [], builds: 0 });
      // The table took it before its program was looked for: the one that is built is the one it is drawn with.
      expect(first.userData[CULLED_COPIES_KEY]).toBeDefined();
      expect(asked.map((a) => a.object)).toEqual(Array.from({ length: asks }, () => first));
      expect(s.precompile(first).builds).toBe(1);
      for (const a of asked) a.done(true);
      expect(s.draw(first)).toEqual({ drawn: [first], builds: 0 });
      expect(s.vertexPrograms()[0]).toContain('var<storage');
      const second = comes(100);
      expect(s.draw(second)).toEqual({ drawn: [second], builds: 0 });
      expect(asked).toHaveLength(asks);
    };
    return { s, asked, culler, comes, areBuiltOnce };
  }

  it('have one program built ahead, as the table draws them, and no frame builds another', async () => {
    const { s, culler, comes, areBuiltOnce } = await stage();
    culler.attach(s.scene);
    areBuiltOnce(comes(0), 1);
    culler.dispose();
  });

  it('also when the table comes after the first was asked for', async () => {
    const { s, culler, comes, areBuiltOnce } = await stage();
    const first = comes(0);
    expect(s.draw(first)).toEqual({ drawn: [], builds: 0 });
    culler.attach(s.scene);
    // Asked for once more, as the table draws it.
    areBuiltOnce(first, 2);
    culler.dispose();
  });
});

describe('a group of copies the culler holds', () => {
  it('says so when it is no longer drawn whole, and when the pools it may read are others', () => {
    const scene = new THREE.Scene();
    const group = (copies: number, z: number): THREE.Mesh => {
      const batch = createAttributeInstancedMesh(box(), new THREE.MeshBasicMaterial(), copies);
      for (let i = 0; i < copies; i += 1) new THREE.Matrix4().makeTranslation(i / copies, 0, z).toArray(batch.array, i * 16);
      batch.count = copies;
      batch.markChanged();
      scene.add(batch.mesh);
      return batch.mesh;
    };
    const mesh = group(COPIES, -20);
    const seen = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    const views = new ViewCuller();
    const culler = new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true });
    culler.attach(scene);
    const draws = [mesh];
    /** What was said of `mesh` in a frame seen by the camera turned by `turned`. */
    const frame = (turned: number): number => {
      let said = 0;
      seen.rotation.y = turned;
      seen.updateMatrixWorld();
      for (const m of draws) views.listed(m);
      views.update(seen);
      hearObject(mesh, { stirred: () => void (said += 1), recounted: () => undefined, shifted: () => undefined });
      culler.update(draws, seen);
      hearObject(mesh, null);
      return said;
    };
    frame(0);
    expect(mesh.geometry.indirect).toBeNull();
    // Listed while they are worth it, whole while none of them is seen.
    expect([frame(0), frame(Math.PI), frame(Math.PI), frame(0), frame(0)]).toEqual([0, 0, 0, 1, 0]);
    expect(frame(Math.PI)).toBe(0);
    // More copies come into view than the pools hold: they are made anew, and what was recorded with them ends.
    const held = culler.diagnostics().poolCopies;
    draws.push(group(2 * held, 20));
    expect(frame(Math.PI)).toBeGreaterThan(0);
    expect(frame(Math.PI)).toBe(0);
    expect(culler.diagnostics().poolCopies).toBeGreaterThan(held);
    culler.dispose();
  });
});
