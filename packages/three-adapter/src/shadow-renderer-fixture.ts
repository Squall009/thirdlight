/**
 * A renderer for the tests of the shadow passes: it walks the scene it is handed as three does (visible meshes in the
 * camera's layers and view), calls the pass's render-object function for each, and records what is drawn into which
 * target. No GPU.
 */
import * as THREE from 'three/webgpu';

type RenderObjectFn = (object: THREE.Object3D, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, group: unknown) => void;

/** One render: its scene, where its camera stands, the tile of its target it drew into (the viewport), the objects three's walk met, and the meshes it drew. */
export interface RecordedRender {
  readonly scene: THREE.Scene;
  readonly eye: THREE.Vector3;
  readonly target: THREE.RenderTarget | null;
  readonly tile: readonly number[];
  met: number;
  readonly drawn: THREE.Object3D[];
}

/** A renderer that frustum-culls each render against the camera it is given and records the objects drawn per target. */
export function recordingRenderer() {
  let target: THREE.RenderTarget | null = null;
  let fn: RenderObjectFn | null = null;
  let mrt: unknown = null;
  const clear = new THREE.Color();
  let clearAlpha = 1;
  let scissor = false;
  const drawn = new Map<THREE.RenderTarget | null, THREE.Object3D[]>();
  const renders: RecordedRender[] = [];
  const frustum = new THREE.Frustum();
  const pv = new THREE.Matrix4();
  const renderer = {
    coordinateSystem: THREE.WebGPUCoordinateSystem,
    reversedDepthBuffer: false,
    shadowMap: { enabled: true, type: THREE.PCFShadowMap },
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
    outputColorSpace: THREE.SRGBColorSpace,
    autoClear: true,
    autoClearColor: true,
    autoClearDepth: true,
    autoClearStencil: true,
    opaque: true,
    transparent: true,
    getRenderTarget: () => target,
    setRenderTarget: (t: THREE.RenderTarget | null) => void (target = t),
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getRenderObjectFunction: () => fn,
    setRenderObjectFunction: (f: RenderObjectFn | null) => void (fn = f),
    getPixelRatio: () => 1,
    setPixelRatio: () => undefined,
    getMRT: () => mrt,
    setMRT: (m: unknown) => void (mrt = m),
    getClearColor: (c: THREE.Color) => c.copy(clear),
    getClearAlpha: () => clearAlpha,
    setClearColor: (c: THREE.ColorRepresentation, a = 1) => {
      clear.set(c);
      clearAlpha = a;
    },
    getScissorTest: () => scissor,
    setScissorTest: (s: boolean) => void (scissor = s),
    render(scene: THREE.Scene, camera: THREE.Camera): void {
      pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(pv, camera.coordinateSystem);
      const render: RecordedRender = { scene, eye: new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld), target, tile: target?.viewport.toArray() ?? [], met: 0, drawn: [] };
      renders.push(render);
      // Three walks the whole scene before it draws any of it.
      const met: THREE.Object3D[] = [];
      scene.traverseVisible((o) => void met.push(o));
      render.met = met.length;
      for (const o of met) {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh !== true || !camera.layers.test(o.layers)) continue;
        if (o.frustumCulled && !frustum.intersectsObject(o)) continue;
        if (fn !== null) fn(o, scene, camera, mesh.geometry, mesh.material as THREE.Material, null);
        else renderer.renderObject(o);
      }
    },
    renderObject(object: THREE.Object3D): void {
      renders.at(-1)?.drawn.push(object);
      let list = drawn.get(target);
      if (list === undefined) drawn.set(target, (list = []));
      list.push(object);
    },
  };
  return { renderer, drawn, renders };
}

/**
 * What a key light's shadow node (`cached-shadow.ts`) is made of, for the tests that look at its maps: the static map of
 * its first square and the dynamic map, as they are when read.
 */
export function shadowInside<T>(node: object): T {
  const n = node as { readonly shared: Record<string, unknown>; readonly first: Record<string, unknown> };
  return new Proxy(n.first, { get: (first, key) => (Object.hasOwn(n.shared, key) ? n.shared[key as string] : first[key as string]) }) as T;
}
