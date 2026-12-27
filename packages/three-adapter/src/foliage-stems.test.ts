/**
 * Every way a plant is drawn reads where its stems stand: the draw's geometry gets them when it first wears foliage, and
 * the program places a stem's foot as it places the copy's vertices, within what WebGPU lets a vertex stage bind.
 * Without them a plant is pressed vertex by vertex, and its flowers are torn apart.
 */
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import { StorageBufferAttribute } from 'three/webgpu';
import { beforeAll, describe, expect, it } from 'vitest';
import { INSTANCE_FLOATS, type ScatterRule } from '@thirdlight/project-model';

import { createAttributeInstancedMesh, installAttributeInstancing } from './attribute-instancing';
import { buildGpuCopySet } from './copies-gpu';
import { COPY_DRAW_STRIDE } from './copy-draw-table';
import { COPY_ROW_KEY, COPY_ROWS_ATTRIBUTE, installCopyRows, rowsPlacement, type CopyRowDraw } from './copy-rows-draw';
import { COVER_DRAW_KEY, coverPointsPlacement, installCoverPlacement } from './cover-gpu';
import { planCover } from './cover-placement';
import { createMaterialLibrary } from './material-library';
import { PLANT_STEM_ATTRIBUTE } from './plant-stems';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';
import type { ModelInstance } from './visual';
import { EyeNodes } from './view-eyes';

function blade(): THREE.Mesh {
  const g = new THREE.PlaneGeometry(0.04, 0.8);
  g.translate(0, 0.4, 0);
  const at = g.getAttribute('position');
  g.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: at.count }, (_, i) => [at.getY(i) / 0.8, 0, 0, 1]).flat(), 4));
  return new THREE.Mesh(g, new THREE.MeshStandardMaterial());
}

/** The vertex stage of a plant's draw `mesh` under `top`, wearing foliage, on a device of WebGPU's default limits. */
function vertexStage(mesh: THREE.Mesh, top: THREE.Object3D = mesh): string {
  const lib = createMaterialLibrary({ loadTexture: async () => null });
  lib.setMaterials([{ materialId: 'grass', name: 'grass', shader: 'foliage', params: {}, textures: {} }]);
  lib.apply(top, { '*': 'grass' });
  const scene = litScene();
  scene.add(top);
  const renderer = wgslRenderer();
  (renderer as unknown as { backend: { device: unknown } }).backend.device = { limits: { maxUniformBufferBindingSize: 65536 } };
  const wgsl = wgslOf(renderer, scene, mesh);
  lib.dispose();
  return wgsl.slice(wgsl.indexOf('@vertex'), wgsl.indexOf('@fragment'));
}

/** What the program puts the stem's foot through first: `object` (the draw's own matrix) for a mesh that is no copy. */
const placedBy = (wgsl: string): string | undefined => /(\w+)[^()]* \* vec4<f32>\( tlStem\.xyz, 1\.0 \)/.exec(wgsl)?.[1];
const inputs = (wgsl: string): number => (wgsl.slice(0, wgsl.indexOf('->')).match(/@location\(/g) ?? []).length;

describe('a plant\'s draw knows where its stems stand', () => {
  beforeAll(() => {
    installAttributeInstancing();
    installCoverPlacement();
    installCopyRows();
  });

  it('a mesh of its own, and copies through instance-matrix columns', () => {
    expect(placedBy(vertexStage(blade()))).toBe('object');
    const one = blade();
    const wgsl = vertexStage(createAttributeInstancedMesh(one.geometry as THREE.BufferGeometry, one.material as THREE.Material, 2).mesh);
    expect(wgsl).toMatch(/mat4x4<f32>\( tlInstanceMatrix0, tlInstanceMatrix1, tlInstanceMatrix2, tlInstanceMatrix3 \) \* vec4<f32>\( tlStem\.xyz, 1\.0 \)/);
  });

  it('an instanced mesh: its matrices bound once beside three\'s own, as a uniform buffer or as vertex columns', () => {
    const few = vertexStage(new THREE.InstancedMesh(blade().geometry, blade().material, 2));
    expect(new Set([...few.matchAll(/(\w+)\.value\[ instanceIndex \]/g)].map((m) => m[1])).size).toBe(1);
    expect(few).toMatch(/\.value\[ instanceIndex \] \* vec4<f32>\( tlStem\.xyz, 1\.0 \)/);
    const many = vertexStage(new THREE.InstancedMesh(blade().geometry, blade().material, 5000));
    expect(many).toMatch(/vec4<f32>\( tlStem\.xyz, 1\.0 \)/);
    expect(placedBy(many)).not.toBe('object');
    // Position, normal, weights and stem, and four columns for three and four for the foliage: WebGPU takes 16.
    expect(inputs(many)).toBe(4 + 4 + 4);
  });

  it('stored copies, copies of the shared draw table, and ground cover', () => {
    const root = new THREE.Group();
    root.add(blade());
    const f = new Float32Array(2 * INSTANCE_FLOATS);
    for (let i = 0; i < 2; i += 1) f.set([i * 3, 0, 0, 0, 0, 0, 1, 1, 1, 1], i * INSTANCE_FLOATS);
    const set = buildGpuCopySet({ glbRoot: root } as unknown as ModelInstance, f, 2, 's');
    const stored = vertexStage(set.meshes[0]!, set.group);
    // Its place in the file first, then the copy's own size, turn and place.
    expect(stored).toMatch(/vec4<f32>\( tlStem\.xyz, 1\.0 \) \)\.xyz \* nodeVar\d+\.xyz/);
    expect(set.meshes[0]!.geometry.hasAttribute(PLANT_STEM_ATTRIBUTE)).toBe(true);
    set.dispose();

    const own = blade().geometry;
    const geo = new THREE.InstancedBufferGeometry();
    for (const [k, v] of Object.entries(own.attributes)) geo.setAttribute(k, v);
    geo.setIndex(own.index);
    geo.setAttribute(COPY_ROWS_ATTRIBUTE, own.getAttribute('position'));
    const one = new StorageBufferAttribute(new Uint32Array(COPY_DRAW_STRIDE), 1);
    const four = new StorageBufferAttribute(new Float32Array(4), 4);
    const row: CopyRowDraw = {
      binding: { mode: 0, list: 0, row: null }, local: new THREE.Matrix4(), bend: 1, mergedPath: 'first-instance',
      pools: () => ({ matrices: four, slots: one, lists: one, visible: one, counts: one, draws: one, rangeToRow: one }),
    };
    const rows = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
    rows.userData[COVER_DRAW_KEY] = rowsPlacement;
    rows.userData[COPY_ROW_KEY] = row;
    expect(vertexStage(rows)).toMatch(/vec4<f32>\( tlStem\.xyz, 1\.0 \) \)\.xyz \* nodeVar\d+/);

    const rule: ScatterRule = { id: 'grass', asset: { assetId: 'tuft' }, density: 2, cover: true, coverDistance: 40 };
    const plan = planCover(rule, 40, { distances: [0], culls: false, radius: 0.3 }, 16);
    const texture = (h: number): THREE.DataTexture => new THREE.DataTexture(new Float32Array(1024 * 4 * h), 1024, h, THREE.RGBAFormat, THREE.FloatType);
    const cover = blade();
    cover.userData[COVER_DRAW_KEY] = coverPointsPlacement({ ring: plan.rings[0]!, plan, rule, blocks: texture(1), points: texture(16), chunk: [16, 16], eyes: new EyeNodes(true), local: new THREE.Matrix4() });
    (cover as unknown as { count: number }).count = 512;
    expect(vertexStage(cover)).toMatch(/vec4<f32>\( tlStem\.xyz, 1\.0 \) \)\.xyz \* vec3<f32>\(/);
  });
});
