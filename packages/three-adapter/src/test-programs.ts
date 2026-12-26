import * as THREE from 'three';
import { RenderObjectRefreshType, WebGPURenderer } from 'three/webgpu';

interface NodesLike {
  getForRender(ro: object, between?: () => Promise<void>): object;
  updateBefore(ro: object): void;
  updateForRender(ro: object): void;
  needsRefresh(ro: object): number;
  nodeFrame: { renderId: number };
}
interface RenderObjectLike {
  getNodeBuilderState(): { fragmentShader: string; updateNodes: unknown[] };
  getBindings(): { bindings: { isSampledTexture?: boolean; texture?: THREE.Texture; textureNode?: unknown; update(): boolean }[] }[];
}

/** A mesh's program and what is bound for it, as a frame draws it. */
export interface ProgramRenderer {
  (mesh: THREE.Mesh, material?: THREE.Material): { state: object; textures: string[] };
  /** Have a mesh's draw keyed, nothing built. */
  keyed(mesh: THREE.Mesh): void;
  /** Draw a mesh in a render of its own as three does: what its observer answers, the refresh then done. */
  refreshed(mesh: THREE.Mesh): number;
  /** Build a mesh's program as a precompile does: `between` runs each time the build lets frames by. */
  ahead(mesh: THREE.Mesh, between: () => Promise<void>): Promise<object>;
}

/**
 * Which program an object draws through and what is bound for it: three's own node builder and frame, with only the
 * GPU device absent.
 */
export async function programRenderer(install?: (renderer: WebGPURenderer) => void): Promise<ProgramRenderer> {
  // three asks whether a map's image is one; Node has none.
  (globalThis as { ImageBitmap?: unknown }).ImageBitmap ??= class {};
  const canvas = { width: 1, height: 1, style: {}, getContext: () => null, addEventListener() {}, removeEventListener() {} };
  const r = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
  Object.assign(r.backend, { init: async () => undefined, renderer: r, hasFeature: () => false, hasCompatibility: () => true, device: { limits: { maxUniformBufferBindingSize: 65536 } } });
  await r.init();
  install?.(r);
  const inner = r as unknown as { _objects: { get(...a: unknown[]): RenderObjectLike }; _nodes: NodesLike; _renderContexts: { get(...a: unknown[]): object }; lighting: { getNode(s: THREE.Scene): object } };
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const context = inner._renderContexts.get(null);
  Object.assign(context, { width: 1, height: 1, camera });
  const objectOf = (mesh: THREE.Mesh, material: THREE.Material): RenderObjectLike => inner._objects.get(mesh, material, scene, camera, inner.lighting.getNode(scene), context, null, undefined);
  const drawn = (mesh: THREE.Mesh, material = mesh.material as THREE.Material): { state: object; textures: string[] } => {
    const ro = objectOf(mesh, material);
    const state = inner._nodes.getForRender(ro);
    inner._nodes.updateForRender(ro);
    const bindings = ro.getBindings().flatMap((g) => g.bindings);
    for (const b of bindings) if (b.isSampledTexture === true) b.update();
    return { state, textures: bindings.filter((b) => b.isSampledTexture === true).map((b) => b.texture!.name) };
  };
  const refreshed = (mesh: THREE.Mesh): number => {
    const ro = objectOf(mesh, mesh.material as THREE.Material);
    inner._nodes.nodeFrame.renderId += 1;
    const answer = inner._nodes.needsRefresh(ro);
    if (answer !== RenderObjectRefreshType.NONE) inner._nodes.updateBefore(ro);
    if (answer === RenderObjectRefreshType.FULL) inner._nodes.updateForRender(ro);
    return answer;
  };
  return Object.assign(drawn, { refreshed, keyed: (mesh: THREE.Mesh) => void objectOf(mesh, mesh.material as THREE.Material), ahead: async (mesh: THREE.Mesh, between: () => Promise<void>) => inner._nodes.getForRender(objectOf(mesh, mesh.material as THREE.Material), between) });
}
