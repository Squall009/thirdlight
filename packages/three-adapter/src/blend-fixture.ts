/**
 * Blended draws as WebGPU blends them: the blend state three makes for a material (its pipeline's own factors),
 * worked out on numbers, and a material with each of the blends the engine draws with.
 */
import * as THREE from 'three/webgpu';

import { applyBlend } from './effects-draw';
import { installDecalDraw } from './mesh-decals';

type Factor = string;
type Blend = { color: { srcFactor: Factor; dstFactor: Factor; operation: string }; alpha: { srcFactor: Factor; dstFactor: Factor; operation: string } };

/** A WebGPU blend factor's value for one channel (`a`: the channel is alpha). */
function factor(f: Factor, src: number[], dst: number[], ch: number): number {
  const sa = src[3]!;
  const da = dst[3]!;
  switch (f) {
    case 'zero':
      return 0;
    case 'one':
      return 1;
    case 'src':
      return src[ch]!;
    case 'one-minus-src':
      return 1 - src[ch]!;
    case 'src-alpha':
      return sa;
    case 'one-minus-src-alpha':
      return 1 - sa;
    case 'dst':
      return dst[ch]!;
    case 'one-minus-dst':
      return 1 - dst[ch]!;
    case 'dst-alpha':
      return da;
    case 'one-minus-dst-alpha':
      return 1 - da;
    default:
      throw new Error(`factor ${f} not modelled`);
  }
}

/** Three's WebGPU pipeline helper (made with its backend, no device needed for the blend state). */
const utils = (new THREE.WebGPUBackend() as unknown as { pipelineUtils: { _getBlending(m: THREE.Material): Blend } }).pipelineUtils;

/** What `src` drawn with `m` leaves of `dst` (operation add, as three's modes use). */
export function blendOver(m: THREE.Material, src: number[], dst: number[]): number[] {
  const b = utils._getBlending(m);
  return [0, 1, 2, 3].map((ch) => {
    const s = ch === 3 ? b.alpha : b.color;
    if (s.operation !== 'add') throw new Error(`operation ${s.operation} not modelled`);
    return src[ch]! * factor(s.srcFactor, src, dst, ch) + dst[ch]! * factor(s.dstFactor, src, dst, ch);
  });
}

/** A material with each of the engine's blends: three's modes, the effect outputs' and the mesh decals'. */
export function blendedMaterials(): [string, THREE.Material][] {
  const out: [string, THREE.Material][] = [];
  for (const [name, mode, premultiplied] of [
    ['normal', THREE.NormalBlending, false],
    ['normal premultiplied', THREE.NormalBlending, true],
    ['additive', THREE.AdditiveBlending, false],
    ['additive premultiplied', THREE.AdditiveBlending, true],
    ['subtractive premultiplied', THREE.SubtractiveBlending, true],
    ['multiply premultiplied', THREE.MultiplyBlending, true],
  ] as const) {
    const m = new THREE.MeshBasicNodeMaterial();
    m.transparent = true;
    m.blending = mode;
    m.premultipliedAlpha = premultiplied;
    out.push([name, m]);
  }
  for (const b of ['alpha', 'additive', 'premultiplied', 'multiply']) {
    const m = new THREE.MeshBasicNodeMaterial();
    applyBlend(m, b);
    out.push([`effect ${b}`, m]);
  }
  for (const b of ['blend', 'multiply', 'add'] as const) {
    const m = new THREE.MeshStandardNodeMaterial();
    installDecalDraw(m, { blend: b, sortOrder: 0 });
    out.push([`decal ${b}`, m]);
  }
  return out;
}
