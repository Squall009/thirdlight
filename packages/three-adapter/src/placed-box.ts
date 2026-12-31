import type * as THREE from 'three';

/**
 * Takes the box round `box`, placed by `m`, into `out`. For a placement (no perspective) that is the same box three's
 * `Box3.applyMatrix4` finds from the eight corners: along each axis the box's place reaches as far as its three sides do
 * together, so each side is asked for by itself. A box is placed for every mesh of every figure near the view, in every
 * picture. (An empty `box` has no sides: the caller leaves it out.)
 */
export function unionPlacedBox(out: THREE.Box3, box: THREE.Box3, m: THREE.Matrix4): THREE.Box3 {
  const e = m.elements;
  const { min: a, max: b } = box;
  const { min, max } = out;
  let p = e[0]! * a.x;
  let q = e[0]! * b.x;
  let lo = e[12]! + (p < q ? p : q);
  let hi = e[12]! + (p < q ? q : p);
  p = e[4]! * a.y;
  q = e[4]! * b.y;
  lo += p < q ? p : q;
  hi += p < q ? q : p;
  p = e[8]! * a.z;
  q = e[8]! * b.z;
  lo += p < q ? p : q;
  hi += p < q ? q : p;
  if (lo < min.x) min.x = lo;
  if (hi > max.x) max.x = hi;
  p = e[1]! * a.x;
  q = e[1]! * b.x;
  lo = e[13]! + (p < q ? p : q);
  hi = e[13]! + (p < q ? q : p);
  p = e[5]! * a.y;
  q = e[5]! * b.y;
  lo += p < q ? p : q;
  hi += p < q ? q : p;
  p = e[9]! * a.z;
  q = e[9]! * b.z;
  lo += p < q ? p : q;
  hi += p < q ? q : p;
  if (lo < min.y) min.y = lo;
  if (hi > max.y) max.y = hi;
  p = e[2]! * a.x;
  q = e[2]! * b.x;
  lo = e[14]! + (p < q ? p : q);
  hi = e[14]! + (p < q ? q : p);
  p = e[6]! * a.y;
  q = e[6]! * b.y;
  lo += p < q ? p : q;
  hi += p < q ? q : p;
  p = e[10]! * a.z;
  q = e[10]! * b.z;
  lo += p < q ? p : q;
  hi += p < q ? q : p;
  if (lo < min.z) min.z = lo;
  if (hi > max.z) max.z = hi;
  return out;
}
