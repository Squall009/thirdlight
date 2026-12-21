import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';

interface NodesLike {
  getForRender(ro: object): object;
  updateForRender(ro: object): void;
}
interface RenderObjectLike {
  getNodeBuilderState(): { fragmentShader: string; updateNodes: unknown[] };
  getBindings(): { bindings: { isSampledTexture?: boolean; texture?: THREE.Texture; textureNode?: unknown; update(): boolean }[] }[];
}

/**
 * Which program an object draws through and what is bound for it: three's own node builder and frame, with only the
 * GPU device absent.
 */
export async function programRenderer(): Promise<(mesh: THREE.Mesh, material?: THREE.Material) => { state: object; textures: string[] }> {
  // three asks whether a map's image is one; Node has none.
  (globalThis as { ImageBitmap?: unknown }).ImageBitmap ??= class {};
  const canvas = { width: 1, height: 1, style: {}, getContext: () => null, addEventListener() {}, removeEventListener() {} };
  const r = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
  Object.assign(r.backend, { init: async () => undefined, renderer: r, hasFeature: () => false, hasCompatibility: () => true, device: { limits: { maxUniformBufferBindingSize: 65536 } } });
  await r.init();
  const inner = r as unknown as { _objects: { get(...a: unknown[]): RenderObjectLike }; _nodes: NodesLike; _renderContexts: { get(...a: unknown[]): object }; lighting: { getNode(s: THREE.Scene): object } };
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const context = inner._renderContexts.get(null);
  Object.assign(context, { width: 1, height: 1, camera });
  return (mesh, material = mesh.material as THREE.Material) => {
    const ro = inner._objects.get(mesh, material, scene, camera, inner.lighting.getNode(scene), context, null, undefined);
    const state = inner._nodes.getForRender(ro);
    inner._nodes.updateForRender(ro);
    const bindings = ro.getBindings().flatMap((g) => g.bindings);
    for (const b of bindings) if (b.isSampledTexture === true) b.update();
    return { state, textures: bindings.filter((b) => b.isSampledTexture === true).map((b) => b.texture!.name) };
  };
}
