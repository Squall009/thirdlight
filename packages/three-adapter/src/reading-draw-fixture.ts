/**
 * Test-only: a draw nothing about which changes, as three's renderer hands it to the observer its material's build made
 * (with the engine's refresh rules installed). NOT part of the public surface — imported only by .test.ts files.
 */
import * as THREE from 'three/webgpu';

/** One unchanged Static draw of `material` under `lights`, each call a frame that draws it: the refresh it gets (`THREE.RenderObjectRefreshType`). */
export function unchangedDraw(material: THREE.Material, lights: THREE.Light[] = []): () => number {
  const geometry = new THREE.BoxGeometry();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrixWorld();
  const lightsNode = new THREE.LightsNode().setLights(lights);
  const observer = (material as unknown as { setupObserver(b: object): { needsRefresh(ro: object, f: object): number } }).setupObserver({ material, object: mesh, context: {}, lightsNode });
  const attributes = { disposeVersion: 0, has: () => true };
  const canvas = {};
  const renderer = { getMRT: () => null, getRenderTarget: () => null, getOutputRenderTarget: () => null, getCanvasTarget: () => canvas };
  const renderObject = { object: mesh, material, geometry, lightsNode, bundle: null, scene: new THREE.Scene(), context: { width: 64, height: 64 }, renderer, _geometries: { attributes }, getVertexBuffers: () => [], getIndex: () => null };
  let renderId = 0;
  return () => observer.needsRefresh(renderObject, { renderer, renderId: ++renderId });
}
