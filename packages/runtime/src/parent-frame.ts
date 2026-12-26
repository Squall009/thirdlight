/**
 * The way between the world and an object's own transform when the object has
 * a parent: for whoever moves an object in the world (physics, a push) and has
 * to write a transform in the parent's frame.
 */
import { composeMat4, invertMat4, mat4, mulMat4, type Mat4 } from '@thirdlight/shared';

import type { TransformState } from './types-simulation';
import { worldTransformOf } from './world-transform';

const local = mat4();
const own = mat4();
const product = mat4();

/** An object's world matrix into `out` (false: it is not loaded; a parent that is not ends the chain). */
function worldMatrixOf(id: string, curr: ReadonlyMap<string, TransformState>, parentOf: (id: string) => string | null | undefined, out: Mat4): boolean {
  const t = curr.get(id);
  if (t === undefined) return false;
  composeMat4(out, t.position, t.rotation, t.scale);
  let up = parentOf(id);
  for (let depth = 0; up !== null && up !== undefined && depth < curr.size; depth += 1) {
    const p = curr.get(up);
    if (p === undefined) break;
    composeMat4(local, p.position, p.rotation, p.scale);
    mulMat4(product, local, out);
    out.set(product);
    up = parentOf(up);
  }
  return true;
}

export class ParentFrame {
  /** The parent's world matrix, the way back, and the parent's rotation in the world. */
  readonly world = mat4();
  readonly inverse = mat4();
  /** Its world matrix before it moved last. */
  readonly before = mat4();
  rotation: readonly [number, number, number, number] = [0, 0, 0, 1];

  private constructor(private readonly parent: string) {}

  /** The frame an object stands in now (null: it has no parent, or one that is not loaded). */
  static of(id: string, curr: ReadonlyMap<string, TransformState>, parentOf: (id: string) => string | null | undefined): ParentFrame | null {
    const parent = parentOf(id);
    if (parent === null || parent === undefined || !curr.has(parent)) return null;
    const f = new ParentFrame(parent);
    f.follow(curr, parentOf);
    return f;
  }

  /** The parent as it stands now; whether it moved. */
  follow(curr: ReadonlyMap<string, TransformState>, parentOf: (id: string) => string | null | undefined): boolean {
    if (!worldMatrixOf(this.parent, curr, parentOf, own) || own.every((x, i) => x === this.world[i])) return false;
    this.before.set(this.world);
    this.world.set(own);
    invertMat4(this.inverse, own);
    this.rotation = worldTransformOf(this.parent, curr, parentOf)?.rotation ?? [0, 0, 0, 1];
    return true;
  }
}

/** Whether an object is `of` or something under it, at any depth. */
export function isUnder(id: string, of: string, parentOf: (id: string) => string | null | undefined): boolean {
  let up: string | null | undefined = id;
  for (let depth = 0; up !== null && up !== undefined && depth < 64; depth += 1) {
    if (up === of) return true;
    up = parentOf(up);
  }
  return false;
}

/** `out` := a point (`w` 1) or a way (`w` 0) taken through a matrix. */
export function through(out: number[], m: ArrayLike<number>, x: number, y: number, z: number, w: 0 | 1): void {
  for (let k = 0; k < 3; k += 1) out[k] = m[k]! * x + m[k + 4]! * y + m[k + 8]! * z + m[k + 12]! * w;
}
