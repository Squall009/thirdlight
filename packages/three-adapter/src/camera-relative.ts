/**
 * Draws a node material's vertices relative to the camera with a model-view
 * computed on the GPU in split high/low 32-bit pairs (effective 48-bit
 * translation precision), so objects far from the world origin (a voxel world
 * kilometres out) draw without 32-bit jitter and without a per-draw CPU matrix
 * product or per-draw uniform refresh.
 *
 * three's node materials make the view-space position on the GPU from the
 * camera's view matrix and the object's world matrix, each rounded to 32
 * bits first: at 8 km a 32-bit step is about 1 mm, and the two large
 * translations cancel only after that rounding, so vertices wobble by a few
 * millimetres as the camera moves. Here the camera's world translation is
 * split into `camPosHi = f32(C)` and `camPosLo = C - f32(C)` once per render
 * pass alongside the view rotation and `camViewOffset = V_rot * C + V_trans`,
 * while each object stores only its static residual `objectOriginLo = T - f32(T)`.
 * Subtracting high parts and low parts separately keeps sub-micrometre
 * precision far from the origin (including across power-of-two boundaries)
 * while letting static objects skip per-frame uniform refreshes.
 *
 * It is given per material through its context (the renderer's `highPrecision`
 * would change every program of the scene). Instancing still applies first, to
 * the local position, so instanced meshes take it too. World-space reads in
 * the material (`positionWorld`) stay 32-bit; their error is sub-millimetre
 * and does not follow the camera.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import type { N } from './effects-tsl';
import { readsPlaceOnly } from './place-nodes';

const TSL: N = TSLTyped;
const { Fn, context, mat4, modelWorldMatrix, renderGroup, uniform, vec4 } = TSL;

const camPosHi = uniform(new THREE.Vector3()).setGroup(renderGroup);
const camPosLo = uniform(new THREE.Vector3()).setGroup(renderGroup);
const camViewRot = uniform(new THREE.Matrix3()).setGroup(renderGroup);
const camViewOffset = uniform(new THREE.Vector3()).setGroup(renderGroup);

let lastRenderId: number | undefined;
let lastCamera: THREE.Camera | null = null;

function syncCamera(frame: { camera?: THREE.Camera | null; renderId?: number }): undefined {
  const camera = frame.camera ?? null;
  if (camera === null) return undefined;
  if (frame.renderId !== undefined && frame.renderId === lastRenderId && camera === lastCamera) return undefined;
  lastRenderId = frame.renderId;
  lastCamera = camera;
  const cw = camera.matrixWorld.elements;
  const cv = camera.matrixWorldInverse.elements;
  const cx = cw[12]!;
  const cy = cw[13]!;
  const cz = cw[14]!;
  const hx = Math.fround(cx);
  const hy = Math.fround(cy);
  const hz = Math.fround(cz);
  (camPosHi.value as THREE.Vector3).set(hx, hy, hz);
  (camPosLo.value as THREE.Vector3).set(cx - hx, cy - hy, cz - hz);
  // Matrix3.set takes row-major arguments while Matrix4.elements is column-major.
  (camViewRot.value as THREE.Matrix3).set(
    cv[0]!, cv[4]!, cv[8]!,
    cv[1]!, cv[5]!, cv[9]!,
    cv[2]!, cv[6]!, cv[10]!,
  );
  (camViewOffset.value as THREE.Vector3).set(
    cv[0]! * cx + cv[4]! * cy + cv[8]! * cz + cv[12]!,
    cv[1]! * cx + cv[5]! * cy + cv[9]! * cz + cv[13]!,
    cv[2]! * cx + cv[6]! * cy + cv[10]! * cz + cv[14]!,
  );
  return undefined;
}

camPosHi.onRenderUpdate(syncCamera);
camPosLo.onRenderUpdate(syncCamera);
camViewRot.onRenderUpdate(syncCamera);
camViewOffset.onRenderUpdate(syncCamera);

const objectOriginLo: N = readsPlaceOnly(
  uniform(new THREE.Vector3()).onObjectUpdate(({ object }: { object: THREE.Object3D | null }, self: { value: THREE.Vector3 }) => {
    if (object === null) return undefined;
    const e = object.matrixWorld.elements;
    const x = e[12]!;
    const y = e[13]!;
    const z = e[14]!;
    (self.value as THREE.Vector3).set(x - Math.fround(x), y - Math.fround(y), z - Math.fround(z));
    return undefined;
  }),
);

/**
 * The drawn object's model-view matrix, computed on the GPU with split high/low
 * translations relative to the camera of the pass being drawn. Usable in both
 * vertex context and fragment expressions (no `.toVar()`).
 */
export const cameraRelativeModelView = Fn(() => {
  const m = modelWorldMatrix;
  const rel = m.element(3).xyz.sub(camPosHi).add(objectOriginLo.sub(camPosLo));
  return mat4(
    vec4(camViewRot.mul(m.element(0).xyz), 0),
    vec4(camViewRot.mul(m.element(1).xyz), 0),
    vec4(camViewRot.mul(m.element(2).xyz), 0),
    vec4(camViewRot.mul(rel).add(camViewOffset), 1),
  );
})();

/** Evaluates {@link cameraRelativeModelView} using the exact `f32` arithmetic the GPU runs (16 column-major elements). */
export function evalCameraRelativeModelView32(camera: THREE.Camera, object: THREE.Object3D): number[] {
  const f = Math.fround;
  syncCamera({ camera });
  const r = (camViewRot.value as THREE.Matrix3).elements.map(f);
  const cHi = camPosHi.value as THREE.Vector3;
  const cLo = camPosLo.value as THREE.Vector3;
  const off = camViewOffset.value as THREE.Vector3;
  const m = object.matrixWorld.elements;
  const tx = m[12]!;
  const ty = m[13]!;
  const tz = m[14]!;
  const oLoX = f(tx - f(tx));
  const oLoY = f(ty - f(ty));
  const oLoZ = f(tz - f(tz));
  const mulRot = (x: number, y: number, z: number): [number, number, number] => [
    f(f(f(r[0]! * x) + f(r[3]! * y)) + f(r[6]! * z)),
    f(f(f(r[1]! * x) + f(r[4]! * y)) + f(r[7]! * z)),
    f(f(f(r[2]! * x) + f(r[5]! * y)) + f(r[8]! * z)),
  ];
  const c0 = mulRot(f(m[0]!), f(m[1]!), f(m[2]!));
  const c1 = mulRot(f(m[4]!), f(m[5]!), f(m[6]!));
  const c2 = mulRot(f(m[8]!), f(m[9]!), f(m[10]!));
  const relX = f(f(f(tx) - f(cHi.x)) + f(oLoX - f(cLo.x)));
  const relY = f(f(f(ty) - f(cHi.y)) + f(oLoY - f(cLo.y)));
  const relZ = f(f(f(tz) - f(cHi.z)) + f(oLoZ - f(cLo.z)));
  const rt = mulRot(relX, relY, relZ);
  return [
    c0[0], c0[1], c0[2], 0,
    c1[0], c1[1], c1[2], 0,
    c2[0], c2[1], c2[2], 0,
    f(rt[0] + f(off.x)), f(rt[1] + f(off.y)), f(rt[2] + f(off.z)), 1,
  ];
}

/** One node for every such material: three keys a program by its nodes' ids, so a context each would build each material a program. */
export const cameraRelativeContext: N = context({ modelViewMatrix: cameraRelativeModelView });

/** Makes `material` place its vertices with {@link cameraRelativeModelView}; returns it. */
export function cameraRelative<M extends THREE.NodeMaterial>(material: M): M {
  material.contextNode = cameraRelativeContext;
  return material;
}
