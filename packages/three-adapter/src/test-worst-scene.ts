/**
 * Test-only: the renderer and scene under which a program binds the most textures (WGSL built with no GPU), shared by
 * the texture-unit tests of lit mesh programs and of voxel programs. NOT part of the public surface — imported only by
 * .test.ts files.
 */
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import { WebGPURenderer } from 'three/webgpu';

import { ClusterGpu } from './cluster-gpu';
import { ClusteredLights, registerClusteredLights } from './cluster-lights';
import { ClusterTextures } from './cluster-pack';
import { ScreenSpaceOcclusion, registerScreenSpaceOcclusion } from './post-ao';
import { ContactShadowsLight, registerContactShadows, withContactShadows } from './post-contact-shadows';
import { ReflectionsLight, registerReflections } from './post-reflections';
import { ProbeLighting, registerProbeLighting } from './probe-lighting';
import { installProjectedDecalSteps } from './projected-decals';
import { wgslRenderer } from './test-wgsl';
import { volumeReadFlag, VOLUME_LEVELS } from './voxel-light-volume-layout';
import { registerVoxelLightVolume, VoxelVolumeLight } from './voxel-light-volume-read';
import { registerSunField, SunField, SunFieldLight, sunShadowed } from './voxel-sun-field';

/** A build-only renderer that knows every light-side feature which adds a texture to a lit program. */
export function worstRenderer(): WebGPURenderer {
  const r = wgslRenderer();
  r.shadowMap.enabled = true;
  registerProbeLighting(r as never);
  registerClusteredLights();
  registerScreenSpaceOcclusion();
  registerContactShadows();
  registerReflections();
  registerSunField();
  registerVoxelLightVolume();
  installProjectedDecalSteps();
  // Skinning sizes its bone matrices by the device's uniform buffer limit (WebGPU's guaranteed one here).
  (r as unknown as { backend: { device: unknown } }).backend.device = { limits: { maxUniformBufferBindingSize: 65536 } };
  // A shadow asks the device what it can do (no device: the plain answer, as `hasFeature`).
  (r as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false;
  return r;
}

/**
 * The scene with every light-side feature that adds a texture to a lit program: the sun's shadow with contact shadows,
 * ambient occlusion and reflections with their histories, the probes, the local lights' clusters (layered, area lights,
 * shadows, cookies) and the environment map. `voxel`: the voxel world's lights too (the sun field marching past the
 * shadow map, the light volume).
 */
export function worstScene(o: { readonly voxel?: boolean } = {}): THREE.Scene {
  const scene = new THREE.Scene();
  const sun = new THREE.DirectionalLight('#ffffff', 2);
  sun.castShadow = true;
  const shadow = withContactShadows(TSL.shadow(sun as never, sun.shadow as never));
  (sun.shadow as { shadowNode?: unknown }).shadowNode = o.voxel === true ? sunShadowed(shadow).node : shadow;
  scene.add(sun, sun.target, new THREE.AmbientLight('#ffffff', 0.2));
  // With all three drawn, the occlusion's history carries the contact shadows and is the reflections' history's
  // first layer (as the environment keeps them).
  const reflections = new ReflectionsLight();
  const ao = new ScreenSpaceOcclusion(reflections);
  scene.add(ao, new ContactShadowsLight(ao), reflections, new ProbeLighting());
  // The local lights' loop, layered (its layer and room test reads no texture, but the worst case is the widest build).
  const clustered = new ClusteredLights(new ClusterGpu(new ClusterTextures()));
  clustered.layered = true;
  clustered.areas = true;
  clustered.uncached = true;
  clustered.shadows = true;
  // Spot cookies: the cookie atlas is the light tables' texture (the area lights' unit).
  clustered.cookies = true;
  scene.add(clustered);
  scene.environment = new THREE.CubeTexture();
  if (o.voxel === true) {
    scene.add(new SunFieldLight(new SunField(32, 0.5, () => [])));
    const tex = (): THREE.Texture => new THREE.DataTexture(new Uint32Array(4), 2, 2, THREE.RedIntegerFormat, THREE.UnsignedIntType);
    scene.add(new VoxelVolumeLight({ pool: tex(), indexTex: tex(), originNodes: Array.from({ length: VOLUME_LEVELS }, () => TSL.uniform(new THREE.Vector3())) }, volumeReadFlag(null)));
  }
  return scene;
}
