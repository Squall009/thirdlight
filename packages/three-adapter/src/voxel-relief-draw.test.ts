/**
 * The carved faces' programs as three builds them (WGSL, no GPU): what the vertex stage reads to carve a point and what
 * it hands on, what the pass that splits the faces reads and writes, and that both stay within what a device binds.
 */
import * as THREE from 'three';
import type { MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { MATERIAL_BITS, SHADER_BORDER_CELLS, SHADER_READ_DEPTH_CELLS, shaderGridSide, VOXEL_SIZE_M, WETNESS_MAX } from '@thirdlight/voxel';

import { decalVariant, installProjectedDecalSteps, ProjectedDecals } from './projected-decals';
import { computeWgsl, litScene, settle, wgslOf, wgslRenderer } from './test-wgsl';
import { voxelStandInLook } from './voxel-chunk-view';
import { VoxelReliefDraw } from './voxel-relief-draw';
import { createVoxelSurface, VOXEL_SURFACE_KEY } from './voxel-surface';

const LAYOUT = { cellMetres: VOXEL_SIZE_M, side: shaderGridSide(32), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS };
installProjectedDecalSteps();

/** Storage buffers a shader stage may bind on any WebGPU device. */
const STORAGE_BUFFERS = 8;

const count = (text: string, what: RegExp): number => (text.match(what) ?? []).length;
const storageBuffers = (stage: string): number => count(stage, /var<storage/g);

function carved() {
  const surface = createVoxelSurface(LAYOUT, { look: voxelStandInLook, blendMetres: 0.25 });
  const scene = litScene();
  const draw = new VoxelReliefDraw(scene, surface, true, 1);
  const program = (mesh: THREE.Mesh): { vertex: string; pixel: string } => {
    const wgsl = wgslOf(wgslRenderer(), scene, mesh);
    const at = wgsl.indexOf('@fragment');
    return { vertex: wgsl.slice(0, at), pixel: wgsl.slice(at) };
  };
  return { surface, scene, draw, program };
}

describe('the carved faces\' programs', () => {
  it('read the heights of a point\'s two materials on its face, at its crease and at its corner, at a level of their own: a vertex has no derivatives', async () => {
    await settle();
    const { draw, program } = carved();
    const { vertex } = program(draw.mesh);
    expect(count(vertex, /\btextureSampleLevel\s*\(/g)).toBe(6);
    expect(count(vertex, /\btextureSample(?:Grad)?\s*\(/g)).toBe(0);
    // three writes a derivative asked for in this stage as a marker, and an error in the page's console.
    expect(vertex).not.toMatch(/dpdx|dpdy|fwidth|dFdx|dFdy/i);
    // The three places' blends: the eight cells round each, and the one below it.
    expect(count(vertex, /\btextureLoad\(\s*\w+,\s*vec3<i32>\(/g)).toBe(27);
    expect(storageBuffers(vertex)).toBeLessThanOrEqual(STORAGE_BUFFERS);
  });

  it('give a pixel what the flat ones\' does, from the same reads, and hand on no more than a flat one drawn with others', async () => {
    await settle();
    const { surface, scene, draw, program } = carved();
    const flat = new THREE.Mesh(new THREE.BoxGeometry(), surface.pooledFor(surface.materialFor({ materials: 2, projection: 'axis' }))!);
    flat.userData[VOXEL_SURFACE_KEY] = surface.objectValues();
    flat.receiveShadow = true;
    scene.add(flat);
    const [a, b] = [program(draw.mesh), program(flat)];
    const reads = (pixel: string): number[] => [/\btextureLoad\s*\(/g, /\btextureSample\s*\(/g, /\btextureSampleGrad\s*\(/g].map((what) => count(pixel, what));
    expect(reads(a.pixel)).toEqual(reads(b.pixel));
    const handed = (vertex: string): number => count(/struct VaryingsStruct \{([^}]*)\}/.exec(vertex)![1]!, /@location/g);
    expect(handed(a.vertex)).toBeLessThanOrEqual(handed(b.vertex));
  });

  it('never carve a pixel\'s vertices over again, whatever its light asks for', async () => {
    await settle();
    const { draw, program } = carved();
    // (No light of the test's looks a shadow up: the glow reads the place one would be looked up at.)
    const material = draw.mesh.material as MeshStandardNodeMaterial;
    material.emissiveNode = material.receivedShadowPositionNode as never;
    const { vertex, pixel } = program(draw.mesh);
    expect(vertex).toMatch(/\breliefVertex\b/);
    expect(pixel).not.toMatch(/\breliefVertex\b/);
    expect(count(pixel, /\btextureSampleLevel\s*\(/g)).toBe(0);
  });

  it('take decals as the flat face over them does: each point looks its marks up where that lies above it, and they fade by the way that looks', async () => {
    await settle();
    const { draw, program } = carved();
    draw.mesh.material = decalVariant(draw.mesh.material as THREE.Material, new ProjectedDecals());
    const { pixel } = program(draw.mesh);
    const value = (name: string): string => new RegExp(`\\b${name} = ([^;]+);`).exec(pixel)![1]!;
    // From the point along the way its face looks, to the plane that is in.
    const up = /^\( v_positionWorld \+ \( (\w+) \* vec3<f32>\( \( bitcast<f32>\( vReliefFace\.w \) - dot\( v_positionWorld, \1 \) \) \) \) \)$/.exec(value('tlDecalPos'));
    expect(up?.[1]).toBe(value('tlDecalFacing'));
    // The size of a pixel on it is taken outside every branch, and nothing of the carving is done again for it.
    expect(count(pixel, /\b(?:dpdx|dpdy)\( tlDecalPos \)/g)).toBe(2);
    expect(count(pixel, /^\ttlDecalDp[xy] = (?:- )?dpd[xy]\( tlDecalPos \);$/gm)).toBe(2);
    expect(pixel).not.toMatch(/\breliefVertex\b/);
  });

  it('are split by a pass that reads a face\'s own depth and what lies beyond its four edges, and binds no more than a stage may', async () => {
    await settle();
    const { draw } = carved();
    const { split, write } = (draw as unknown as { pass: { split: object; write: object } }).pass;
    const wgsl = computeWgsl(split);
    expect(count(wgsl, /\btextureLoad\s*\(/g)).toBe(5);
    expect(storageBuffers(wgsl)).toBeLessThanOrEqual(STORAGE_BUFFERS);
    expect(storageBuffers(computeWgsl(write))).toBe(2);
  });
});
