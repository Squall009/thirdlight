/**
 * Shift planning and depth comparison for the key light's cached static shadow map.
 *
 * When the static map steps across the light without turning or moving past its
 * depth window pad, the overlapping texels are copied from the previous static
 * target by the underlay quad and only the newly uncovered strip(s) are drawn:
 * one strip for a one-axis step, two non-overlapping strips for a two-axis step.
 *
 * All coordinates follow WebGPU's top-left texel origin (`x` right, `y` down),
 * matching `ShadowUnderlay` and `renderTarget.scissor` on `WebGPUBackend`.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { readbackOwner } from './frame-parts';
import { drawIntoOwnTarget, type OwnTargetRenderer } from './own-target-draw';
import { casterMeetsRegion, castsForMany, castsWithin, type CasterRegionTest } from './shadow-casters';

const TSL: N = TSLTyped;
const { ivec2, screenCoordinate, textureLoad, vec4 } = TSL;

/** Page query flag controlling static shadow map shifts (`off`, `check`, or default on). */
export const STATIC_SHIFT_URL_PARAM = 'staticShift';

/** Depth difference along the light (metres) above which a texel counts as off during checks. */
export const SHADOW_SHIFT_TOLERANCE_M = 0.01;

/** Static map shift mode (`check` is bench-only and not exposed on the desktop shell flag list). */
export type StaticShiftMode = 'on' | 'off' | 'check';

/** Parse {@link STATIC_SHIFT_URL_PARAM} from a page query string (defaults to `'on'`). */
export function staticShiftFromUrl(search: string): StaticShiftMode {
  const v = new URLSearchParams(search).get(STATIC_SHIFT_URL_PARAM);
  return v === 'off' || v === 'check' ? v : 'on';
}

/** Integer texel rectangle in top-left origin (`x` right, `y` down). */
export interface TexelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Axis-aligned bounds in the static shadow camera's view space (camera looks along `-Z`). */
export interface LightBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/** Snapshot of the placement and projection a static shadow target was last drawn with. */
export interface StaticPlacementSnapshot {
  valid: boolean;
  size: number;
  halfExtent: number;
  near: number;
  far: number;
  readonly centre: THREE.Vector3;
  readonly position: THREE.Vector3;
  readonly direction: THREE.Vector3;
  readonly viewMatrixInverse: THREE.Matrix4;
  readonly viewProjection: THREE.Matrix4;
}

/** Create an empty placement snapshot to fill on the first static draw. */
export function createStaticPlacementSnapshot(): StaticPlacementSnapshot {
  return {
    valid: false,
    size: 0,
    halfExtent: 0,
    near: 0,
    far: 0,
    centre: new THREE.Vector3(),
    position: new THREE.Vector3(),
    direction: new THREE.Vector3(),
    viewMatrixInverse: new THREE.Matrix4(),
    viewProjection: new THREE.Matrix4(),
  };
}

/** Copy the current static shadow camera placement into `out`. */
export function captureStaticPlacement(
  out: StaticPlacementSnapshot,
  centre: THREE.Vector3,
  position: THREE.Vector3,
  direction: THREE.Vector3,
  size: number,
  camera: THREE.OrthographicCamera,
): void {
  out.valid = true;
  out.size = size;
  out.halfExtent = camera.right;
  out.near = camera.near;
  out.far = camera.far;
  out.centre.copy(centre);
  out.position.copy(position);
  out.direction.copy(direction);
  out.viewMatrixInverse.copy(camera.matrixWorldInverse);
  out.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
}

/** Inputs to {@link planStaticShift}. */
export interface StaticShiftInput {
  readonly size: number;
  readonly halfExtent: number;
  readonly near: number;
  readonly far: number;
  readonly depthPad: number;
  readonly prev: StaticPlacementSnapshot;
  readonly nextCentre: THREE.Vector3;
  readonly nextPosition: THREE.Vector3;
  readonly nextViewMatrixInverse: THREE.Matrix4;
}

/** Reason a step falls back to a whole static shadow drawing. */
export type StaticShiftRejection = 'invalid' | 'size' | 'zero' | 'oversize' | 'depth';

/** Complete geometry and reach tests for one static shadow map shift. */
export interface StaticShiftPlan {
  readonly size: number;
  readonly texel: number;
  readonly dx: number;
  readonly dy: number;
  readonly depthDeltaM: number;
  readonly depthScale: number;
  readonly depthShift: number;
  readonly overlap: { readonly src: TexelRect; readonly dst: TexelRect };
  readonly strips: readonly TexelRect[];
  readonly stripBoxes: readonly LightBox[];
  readonly overlapBox: LightBox;
  readonly viewMatrixInverse: THREE.Matrix4;
  sphereMeetsStrip(sphere: THREE.Sphere, stripIndex: number): boolean;
  boxMeetsStrip(box: THREE.Box3, stripIndex: number): boolean;
  changeWhollyInStrips(sphere: THREE.Sphere, box: THREE.Box3 | null): boolean;
}

/** Result of evaluating whether a static shadow step can shift. */
export type StaticShiftResult =
  | { readonly eligible: true; readonly plan: StaticShiftPlan }
  | { readonly eligible: false; readonly reason: StaticShiftRejection };

const _proj = new THREE.Vector3();
const _center = new THREE.Vector3();
const _half = new THREE.Vector3();
const _viewInverse = new THREE.Matrix4();

/** The light-space box a rectangle of the map covers, grown by `pad` metres across the light. */
export function lightBoxOfStrip(rect: TexelRect, halfExtent: number, texel: number, minZ: number, maxZ: number, pad: number): LightBox {
  return {
    minX: -halfExtent + rect.x * texel - pad,
    maxX: -halfExtent + (rect.x + rect.width) * texel + pad,
    minY: halfExtent - (rect.y + rect.height) * texel - pad,
    maxY: halfExtent - rect.y * texel + pad,
    minZ,
    maxZ,
  };
}

/** Whether bounds in light space meet `b`. */
export function overlapsLightBox(minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number, b: LightBox): boolean {
  return maxX >= b.minX && minX <= b.maxX && maxY >= b.minY && minY <= b.maxY && maxZ >= b.minZ && minZ <= b.maxZ;
}

/** A world box's bounds in the light space of `viewInv`. */
export function boxToLightBounds(box: THREE.Box3, viewInv: THREE.Matrix4): LightBox {
  box.getCenter(_center);
  box.getSize(_half);
  _half.multiplyScalar(0.5);
  _center.applyMatrix4(viewInv);
  const e = viewInv.elements;
  const hx = Math.abs(e[0]!) * _half.x + Math.abs(e[4]!) * _half.y + Math.abs(e[8]!) * _half.z;
  const hy = Math.abs(e[1]!) * _half.x + Math.abs(e[5]!) * _half.y + Math.abs(e[9]!) * _half.z;
  const hz = Math.abs(e[2]!) * _half.x + Math.abs(e[6]!) * _half.y + Math.abs(e[10]!) * _half.z;
  return {
    minX: _center.x - hx,
    maxX: _center.x + hx,
    minY: _center.y - hy,
    maxY: _center.y + hy,
    minZ: _center.z - hz,
    maxZ: _center.z + hz,
  };
}

/** A world sphere's bounds in the light space of `viewInv`. */
export function sphereToLightBounds(sphere: THREE.Sphere, viewInv: THREE.Matrix4): LightBox {
  _center.copy(sphere.center).applyMatrix4(viewInv);
  const r = sphere.radius;
  return {
    minX: _center.x - r,
    maxX: _center.x + r,
    minY: _center.y - r,
    maxY: _center.y + r,
    minZ: _center.z - r,
    maxZ: _center.z + r,
  };
}

/**
 * Plan a shift between two orthographic static shadow placements sharing a light direction.
 * Returns the exact non-overlapping uncovered strip(s), the overlap src/dst mapping, depth
 * remapping terms, and light-space reach predicates grown by one texel.
 */
export function planStaticShift(input: StaticShiftInput): StaticShiftResult {
  const { size, halfExtent, near, far, depthPad, prev, nextCentre, nextPosition, nextViewMatrixInverse } = input;
  if (!prev.valid || size <= 0 || halfExtent <= 0 || far <= near || prev.far <= prev.near) {
    return { eligible: false, reason: 'invalid' };
  }
  if (prev.size !== size || Math.abs(prev.halfExtent - halfExtent) > 1e-6) {
    return { eligible: false, reason: 'size' };
  }
  if (!Number.isFinite(nextCentre.x + nextCentre.y + nextCentre.z + nextPosition.x + nextPosition.y + nextPosition.z)) {
    return { eligible: false, reason: 'invalid' };
  }

  _proj.copy(nextCentre).applyMatrix4(prev.viewProjection);
  const half = size / 2;
  const dx = Math.round(((_proj.x + 1) / 2) * size - half) || 0;
  const dy = Math.round(((1 - _proj.y) / 2) * size - half) || 0;
  if (dx === 0 && dy === 0) return { eligible: false, reason: 'zero' };
  if (Math.abs(dx) >= size || Math.abs(dy) >= size) return { eligible: false, reason: 'oversize' };

  const dir = prev.direction;
  const depthDeltaM = prev.position.dot(dir) - nextPosition.dot(dir);
  if (Math.abs(depthDeltaM) > depthPad) return { eligible: false, reason: 'depth' };

  const prevSpan = prev.far - prev.near;
  const nextSpan = far - near;
  const depthScale = prevSpan / nextSpan;
  const depthShift = (prev.near - near + depthDeltaM) / nextSpan;

  const ow = size - Math.abs(dx);
  const oh = size - Math.abs(dy);
  const dst: TexelRect = { x: Math.max(0, -dx), y: Math.max(0, -dy), width: ow, height: oh };
  const src: TexelRect = { x: Math.max(0, dx), y: Math.max(0, dy), width: ow, height: oh };

  // Full-width horizontal strip first, then remaining-height vertical strip: zero overlap, zero gap.
  const strips: TexelRect[] = [];
  if (dy !== 0) {
    strips.push({ x: 0, y: dy > 0 ? size - dy : 0, width: size, height: Math.abs(dy) });
  }
  if (dx !== 0) {
    strips.push({ x: dx > 0 ? size - dx : 0, y: dst.y, width: Math.abs(dx), height: dst.height });
  }

  const texel = (2 * halfExtent) / size;
  const minZ = -far;
  const maxZ = -near;
  const stripBoxes = strips.map((s) => lightBoxOfStrip(s, halfExtent, texel, minZ, maxZ, texel));
  const overlapBox = lightBoxOfStrip(dst, halfExtent, texel, minZ, maxZ, texel);
  const viewInv = _viewInverse.clone().copy(nextViewMatrixInverse);

  const plan: StaticShiftPlan = {
    size,
    texel,
    dx,
    dy,
    depthDeltaM,
    depthScale,
    depthShift,
    overlap: { src, dst },
    strips,
    stripBoxes,
    overlapBox,
    viewMatrixInverse: viewInv,
    sphereMeetsStrip(sphere, stripIndex) {
      const box = stripBoxes[stripIndex];
      if (box === undefined) return false;
      const b = sphereToLightBounds(sphere, viewInv);
      return overlapsLightBox(b.minX, b.maxX, b.minY, b.maxY, b.minZ, b.maxZ, box);
    },
    boxMeetsStrip(box, stripIndex) {
      const target = stripBoxes[stripIndex];
      if (target === undefined) return false;
      const b = boxToLightBounds(box, viewInv);
      return overlapsLightBox(b.minX, b.maxX, b.minY, b.maxY, b.minZ, b.maxZ, target);
    },
    changeWhollyInStrips(sphere, box) {
      const b = box !== null ? boxToLightBounds(box, viewInv) : sphereToLightBounds(sphere, viewInv);
      if (b.minX < -halfExtent || b.maxX > halfExtent || b.minY < -halfExtent || b.maxY > halfExtent) return false;
      if (b.maxZ < minZ || b.minZ > maxZ) return false;
      return b.maxX <= overlapBox.minX || b.minX >= overlapBox.maxX || b.maxY <= overlapBox.minY || b.minY >= overlapBox.maxY;
    },
  };

  return { eligible: true, plan };
}

/** Complete geometry and reach tests for slicing a whole static shadow redraw into horizontal bands. */
export interface StaticWholeSlicePlan {
  readonly size: number;
  readonly slices: readonly TexelRect[];
  sphereMeetsSlice(sphere: THREE.Sphere, sliceIndex: number): boolean;
  boxMeetsSlice(box: THREE.Box3, sliceIndex: number): boolean;
}

/** Partition a whole static shadow redraw into `count` non-overlapping horizontal scissor bands. */
export function planWholeSlices(
  size: number,
  halfExtent: number,
  near: number,
  far: number,
  viewMatrixInverse: THREE.Matrix4,
  count: number,
): StaticWholeSlicePlan {
  const n = Math.max(1, Math.min(Math.floor(count), Math.max(1, size)));
  const texel = (2 * halfExtent) / size;
  const minZ = -far - texel;
  const maxZ = -near + texel;
  const slices: TexelRect[] = [];
  const boxes: LightBox[] = [];
  for (let i = 0; i < n; i += 1) {
    const y0 = Math.floor((i * size) / n);
    const y1 = Math.floor(((i + 1) * size) / n);
    const rect: TexelRect = { x: 0, y: y0, width: size, height: y1 - y0 };
    slices.push(rect);
    boxes.push(lightBoxOfStrip(rect, halfExtent, texel, minZ, maxZ, texel));
  }
  const viewInv = viewMatrixInverse.clone();
  return {
    size,
    slices,
    sphereMeetsSlice(sphere, sliceIndex) {
      const target = boxes[sliceIndex];
      if (target === undefined) return false;
      const b = sphereToLightBounds(sphere, viewInv);
      return overlapsLightBox(b.minX, b.maxX, b.minY, b.maxY, b.minZ, b.maxZ, target);
    },
    boxMeetsSlice(box, sliceIndex) {
      const target = boxes[sliceIndex];
      if (target === undefined) return false;
      const b = boxToLightBounds(box, viewInv);
      return overlapsLightBox(b.minX, b.maxX, b.minY, b.maxY, b.minZ, b.maxZ, target);
    },
  };
}

/**
 * World-space bounding box of `object` into `out`, or `null` when unavailable
 * (callers conservatively keep objects without known bounds in reach).
 */
export function worldBoxOf(object: THREE.Object3D, out: THREE.Box3): THREE.Box3 | null {
  if (!object.frustumCulled) return null;
  const m = object as THREE.Mesh & { isInstancedMesh?: boolean; boundingBox?: THREE.Box3 | null };
  let local: THREE.Box3 | null = null;
  if (m.isInstancedMesh === true) {
    local = m.boundingBox ?? null;
  } else if (m.geometry !== undefined) {
    // InstancedBufferGeometry bounds only the prototype geometry, not its instanced placements.
    if ((m.geometry as { isInstancedBufferGeometry?: boolean }).isInstancedBufferGeometry === true) return null;
    if (m.geometry.boundingBox === null && m.geometry.getAttribute('position') !== undefined) {
      m.geometry.computeBoundingBox();
    }
    local = m.geometry.boundingBox;
  }
  if (local === null || local.isEmpty()) return null;
  out.copy(local).applyMatrix4(object.matrixWorld);
  if (!Number.isFinite(out.min.x + out.min.y + out.min.z + out.max.x + out.max.y + out.max.z)) return null;
  return out;
}

/**
 * Whether what `o` casts can lie in a region, told by the tightest bounds known of it (none known: it can): those of
 * its parts, else the sphere it lies in and its own box. The sphere is asked first, which is a fraction of the work:
 * most of a city lies nowhere near the part of a map that is drawn. `sphere` and `box` test the region; the scratch
 * bounds are the caller's. `once`: `sphere` is a function of this one question (`CasterBoundsTest`).
 */
export function casterReaches(o: THREE.Object3D, sphere: CasterRegionTest, box: (b: THREE.Box3) => boolean, scratch: THREE.Sphere, scratchBox: THREE.Box3, once = false): boolean {
  const parts = casterMeetsRegion(o, sphere, scratch, once ? null : undefined);
  if (parts !== null) return parts;
  const within = castsWithin(o, scratch);
  if (within !== null) {
    if (!sphere(within)) return false;
    if (castsForMany(o)) return true;
  }
  const bounds = worldBoxOf(o, scratchBox);
  return bounds === null || box(bounds);
}

/** Approximate GPU bytes for a static shadow render target's depth attachment. */
export function targetDepthBytes(target: THREE.RenderTarget | null): number {
  if (target === null) return 0;
  const depth = target.depthTexture;
  if (depth === null) return 0;
  const bytesPerTexel = depth.type === THREE.UnsignedShortType ? 2 : 4;
  return target.width * target.height * bytesPerTexel;
}

/**
 * Compare two normalized depth maps (`size × size`) along the light.
 * Returns total texels differing by more than `toleranceM` and the longest
 * contiguous run of differing texels in any row or column.
 */
export function diffShadowDepths(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  size: number,
  depthSpanM: number,
  toleranceM: number = SHADOW_SHIFT_TOLERANCE_M,
): { texelsOff: number; runOff: number } {
  const total = size * size;
  if (size <= 0 || depthSpanM <= 0 || a.length < total || b.length < total) {
    return { texelsOff: 0, runOff: 0 };
  }
  let texelsOff = 0;
  let runOff = 0;
  const colRun = new Int32Array(size);

  for (let y = 0; y < size; y += 1) {
    let rowRun = 0;
    const row = y * size;
    for (let x = 0; x < size; x += 1) {
      const i = row + x;
      const off = Math.abs((a[i] ?? 0) - (b[i] ?? 0)) * depthSpanM > toleranceM;
      if (off) {
        texelsOff += 1;
        rowRun += 1;
        const c = colRun[x]! + 1;
        colRun[x] = c;
        if (rowRun > runOff) runOff = rowRun;
        if (c > runOff) runOff = c;
      } else {
        rowRun = 0;
        colRun[x] = 0;
      }
    }
  }
  return { texelsOff, runOff };
}

/** Unpad rows from a float render-target readback into a tightly packed single-channel array. */
export function unpadShadowFloatRows(raw: ArrayLike<number>, size: number, channels: number): Float32Array {
  const out = new Float32Array(size * size);
  if (size <= 0 || channels <= 0) return out;
  const rowLen = size * channels;
  const stride = size > 1 && raw.length > size * rowLen ? (raw.length - rowLen) / (size - 1) : rowLen;
  for (let y = 0; y < size; y += 1) {
    const srcRow = Math.round(y * stride);
    const dstRow = y * size;
    for (let x = 0; x < size; x += 1) {
      out[dstRow + x] = raw[srcRow + x * channels] ?? 0;
    }
  }
  return out;
}

interface DepthReadbackRenderer extends OwnTargetRenderer {
  readRenderTargetPixelsAsync?(t: THREE.RenderTarget, x: number, y: number, w: number, h: number): Promise<ArrayBufferView>;
}

/**
 * Bench-only readback verifier comparing a shifted static depth target against a whole draw.
 * Copies depth texels into RGBA float targets via a `QuadMesh` before reading back so WebGPU
 * depth formats that disallow direct buffer copies are read safely.
 */
export class StaticShiftChecker {
  private shiftTarget: THREE.RenderTarget | null = null;
  private wholeTarget: THREE.RenderTarget | null = null;
  private quad: THREE.QuadMesh | null = null;
  private source: N | null = null;
  private placeholder: THREE.DepthTexture | null = null;
  private busy = false;
  private disposed = false;
  private hasResult = false;
  texelsOff = 0;
  runOff = 0;

  /** Present counts once at least one comparison has completed. */
  counts(): { shiftTexelsOff?: number; shiftRunOff?: number } {
    return this.hasResult ? { shiftTexelsOff: this.texelsOff, shiftRunOff: this.runOff } : {};
  }

  /** Whether a new comparison can begin without overlapping an in-flight readback. */
  get ready(): boolean {
    return !this.busy && !this.disposed;
  }

  /** Copy `depth` into the shifted staging target. Returns false if unavailable. */
  captureShifted(renderer: unknown, depth: THREE.DepthTexture | null, size: number): boolean {
    const r = renderer as DepthReadbackRenderer;
    if (!this.ready || depth === null || typeof r.readRenderTargetPixelsAsync !== 'function') return false;
    try {
      this.ensure(size);
      this.source!.value = depth;
      drawIntoOwnTarget(r, this.shiftTarget!, () => this.quad!.render(renderer as THREE.Renderer));
      this.source!.value = this.placeholder;
      return true;
    } catch {
      return false;
    }
  }

  /** Copy `depth` into the whole staging target and compare both asynchronously. */
  compareWhole(renderer: unknown, depth: THREE.DepthTexture | null, size: number, depthSpanM: number): void {
    const r = renderer as DepthReadbackRenderer;
    if (this.busy || this.disposed || depth === null || this.shiftTarget === null || this.wholeTarget === null) return;
    if (typeof r.readRenderTargetPixelsAsync !== 'function') return;
    try {
      this.source!.value = depth;
      drawIntoOwnTarget(r, this.wholeTarget, () => this.quad!.render(renderer as THREE.Renderer));
      this.source!.value = this.placeholder;
    } catch {
      return;
    }
    this.busy = true;
    const read = r.readRenderTargetPixelsAsync.bind(r);
    Promise.all([
      readbackOwner('other', () => read(this.shiftTarget!, 0, 0, size, size)),
      readbackOwner('other', () => read(this.wholeTarget!, 0, 0, size, size)),
    ]).then(
      ([aView, bView]) => {
        this.busy = false;
        if (this.disposed) return;
        const a = aView instanceof Float32Array ? aView : new Float32Array(aView.buffer, aView.byteOffset, Math.floor(aView.byteLength / 4));
        const b = bView instanceof Float32Array ? bView : new Float32Array(bView.buffer, bView.byteOffset, Math.floor(bView.byteLength / 4));
        const channels = a.length >= size * size * 4 ? 4 : 1;
        const diff = diffShadowDepths(
          unpadShadowFloatRows(a, size, channels),
          unpadShadowFloatRows(b, size, channels),
          size,
          depthSpanM,
          SHADOW_SHIFT_TOLERANCE_M,
        );
        this.hasResult = true;
        if (diff.texelsOff > this.texelsOff) this.texelsOff = diff.texelsOff;
        if (diff.runOff > this.runOff) this.runOff = diff.runOff;
      },
      () => {
        this.busy = false;
      },
    );
  }

  private ensure(size: number): void {
    const makeTarget = (): THREE.RenderTarget =>
      new THREE.RenderTarget(size, size, {
        type: THREE.FloatType,
        format: THREE.RGBAFormat,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: false,
      });
    if (this.shiftTarget === null) {
      this.shiftTarget = makeTarget();
      this.wholeTarget = makeTarget();
    } else if (this.shiftTarget.width !== size || this.shiftTarget.height !== size) {
      this.shiftTarget.setSize(size, size);
      this.wholeTarget!.setSize(size, size);
    }
    if (this.quad === null) {
      this.placeholder = new THREE.DepthTexture(1, 1);
      this.placeholder.compareFunction = null;
      this.placeholder.minFilter = THREE.NearestFilter;
      this.placeholder.magFilter = THREE.NearestFilter;
      const coord = ivec2(screenCoordinate.xy.floor());
      this.source = textureLoad(this.placeholder, coord);
      const material = new THREE.NodeMaterial();
      material.name = 'static shadow shift check';
      material.outputNode = vec4(this.source, 0, 0, 1);
      material.depthTest = false;
      material.depthWrite = false;
      this.quad = new THREE.QuadMesh(material);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.shiftTarget?.dispose();
    this.wholeTarget?.dispose();
    this.shiftTarget = null;
    this.wholeTarget = null;
    this.placeholder?.dispose();
    this.placeholder = null;
    (this.quad?.material as THREE.Material | undefined)?.dispose();
    this.quad = null;
    this.source = null;
  }
}
