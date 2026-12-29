/**
 * A renderer for the tests of the shadow passes: it walks the scene it is handed as three does (visible meshes in the
 * camera's layers and view), calls the pass's render-object function for each, and records what is drawn into which
 * target. No GPU.
 */
import * as THREE from 'three/webgpu';

import type { TexelRect } from './cached-shadow-shift';

type RenderObjectFn = (object: THREE.Object3D, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, group: unknown) => void;

/** One render: its scene, where its camera stands and how it projects the world, the tile of its target it drew into (the viewport) and the part of it alone it could write (null: all), the objects three's walk met, and the meshes it drew. */
export interface RecordedRender {
  readonly scene: THREE.Scene;
  readonly eye: THREE.Vector3;
  readonly projects: THREE.Matrix4;
  readonly target: THREE.RenderTarget | null;
  readonly tile: readonly number[];
  readonly scissor: readonly number[] | null;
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
      const render: RecordedRender = { scene, eye: new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld), projects: pv.clone(), target, tile: target?.viewport.toArray() ?? [], scissor: target?.scissorTest === true ? target.scissor.toArray() : null, met: 0, drawn: [] };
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

/**
 * Simple CPU orthographic depth rasterizer for world-space AABBs into a top-left-origin
 * normalized forward depth buffer (`1` = clear far, `0` = near).
 */
export function rasterizeBoxes(
  boxes: readonly THREE.Box3[],
  cam: THREE.OrthographicCamera,
  size: number,
  clip: TexelRect = { x: 0, y: 0, width: size, height: size },
  target: Float32Array = new Float32Array(size * size).fill(1),
): Float32Array {
  const half = cam.right;
  const texel = (2 * half) / size;
  const inv = cam.matrixWorldInverse;
  const span = cam.far - cam.near;
  const corner = new THREE.Vector3();

  for (const box of boxes) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    for (const bx of [box.min.x, box.max.x]) {
      for (const by of [box.min.y, box.max.y]) {
        for (const bz of [box.min.z, box.max.z]) {
          corner.set(bx, by, bz).applyMatrix4(inv);
          if (corner.x < minX) minX = corner.x;
          if (corner.x > maxX) maxX = corner.x;
          if (corner.y < minY) minY = corner.y;
          if (corner.y > maxY) maxY = corner.y;
          if (corner.z < minZ) minZ = corner.z;
        }
      }
    }
    const maxD = Math.min(cam.far, -minZ);
    const minD = Math.max(cam.near, -minZ - 0); // front face depth for axis-aligned ray test below
    void maxD;
    void minD;

    const tx0 = Math.max(clip.x, Math.floor((minX + half) / texel));
    const tx1 = Math.min(clip.x + clip.width - 1, Math.floor((maxX + half) / texel));
    const ty0 = Math.max(clip.y, Math.floor((half - maxY) / texel));
    const ty1 = Math.min(clip.y + clip.height - 1, Math.floor((half - minY) / texel));
    if (tx1 < tx0 || ty1 < ty0) continue;

    const ray = new THREE.Ray();
    const hit = new THREE.Vector3();
    cam.getWorldDirection(ray.direction);
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);

    for (let y = ty0; y <= ty1; y += 1) {
      const ly = half - (y + 0.5) * texel;
      for (let x = tx0; x <= tx1; x += 1) {
        const lx = -half + (x + 0.5) * texel;
        ray.origin.copy(cam.position).addScaledVector(right, lx).addScaledVector(up, ly);
        if (!ray.intersectBox(box, hit)) continue;
        const d = hit.distanceTo(ray.origin);
        if (d < cam.near || d >= cam.far) continue;
        const norm = (d - cam.near) / span;
        const idx = y * size + x;
        if (norm < target[idx]!) target[idx] = norm;
      }
    }
  }
  return target;
}
