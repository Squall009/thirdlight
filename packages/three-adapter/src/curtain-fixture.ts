/** A curtain as a model's joints, strips side by side hanging from a rail: what the tests of cloth that gives way walk through. */
import * as THREE from 'three';

import type { TouchBody } from './spring-touch';

export interface CurtainShape {
  readonly strips?: number;
  readonly joints?: number;
  /** Along x; its middle at 0. */
  readonly width?: number;
  readonly rail?: number;
  readonly length?: number;
  /** Whether its strips are one sheet (a ring) or hang each alone. */
  readonly sheet?: boolean;
  readonly touch?: boolean;
  /** Settings of every chain. */
  readonly chain?: Readonly<Record<string, unknown>>;
}

export interface Curtain {
  readonly scene: THREE.Group;
  readonly root: THREE.Group;
  readonly strips: readonly (readonly THREE.Bone[])[];
  readonly joint: number;
  readonly sheet: boolean;
}

export function curtain({ strips = 10, joints = 4, width = 1.2, rail = 2.1, length = 2, sheet = true, touch = true, chain = {} }: CurtainShape = {}): Curtain {
  const scene = new THREE.Group();
  const root = new THREE.Group();
  scene.add(root);
  const joint = length / joints;
  const made = Array.from({ length: strips }, (_, s) => {
    let parent: THREE.Object3D = root;
    return Array.from({ length: joints }, (_, k) => {
      const b = new THREE.Bone();
      b.name = `strip_${s}_${k}`;
      if (k === 0) b.position.set((width * s) / Math.max(1, strips - 1) - width / 2, rail, 0);
      else b.position.set(0, -joint, 0);
      parent.add(b);
      parent = b;
      return b;
    });
  });
  root.userData['thirdlight'] = {
    springs: {
      version: 1,
      touch,
      chains: made.map((own) => ({ kind: 'cloth', joints: own.map((b) => b.name), end: [0, -joint, 0], from: 'rest', stiffness: [0.8, 0.4], damping: 2, gravity: 4, air: 1.5, radius: 0.02, limit: 80, ...chain })),
      rings: sheet ? [{ chains: made.map((_, i) => i), closed: false }] : [],
    },
  };
  return { scene, root, strips: made, joint, sheet };
}

/** The joints' places in the world, strip by strip from the rail to the hem. */
export function strandsOf(c: Curtain): THREE.Vector3[][] {
  c.scene.updateMatrixWorld(true);
  return c.strips.map((own) => [...own.map((b) => new THREE.Vector3().setFromMatrixPosition(b.matrixWorld)), new THREE.Vector3(0, -c.joint, 0).applyMatrix4(own[own.length - 1]!.matrixWorld)]);
}

/** Somebody at (x, z), who stood at (fromX, fromZ) a frame ago. */
export function somebody(x: number, z: number, fromX = x, fromZ = z, radius = 0.3, height = 1.8, id = 'somebody'): TouchBody {
  return { id, from: new THREE.Vector3(fromX, 0, fromZ), to: new THREE.Vector3(x, 0, z), radius, height };
}

/** A crate of this size with its middle over (x, z), which was over (fromX, fromZ) a frame ago, turned by `turn`: its edges are a little round. */
export function crate(x: number, z: number, fromX: number, fromZ: number, [width, height, depth]: readonly [number, number, number], turn = 0): TouchBody {
  const radius = 0.05;
  return { ...somebody(x, z, fromX, fromZ, radius, height, 'crate'), flat: { side: width / 2 - radius, along: depth / 2 - radius, was: turn, now: turn } };
}

/** How deep the drawn cloth lies in a body (m), whose corners are taken as sharp as those of a crate. */
export function deepestIn(c: Curtain, { to, radius, height, flat }: TouchBody): number {
  const { side, along, now } = flat ?? { side: 0, along: 0, now: 0 };
  return deepest(c, (p) => {
    const dx = p.x - to.x, dz = p.z - to.z;
    if (p.y < to.y) return 0;
    if (flat === undefined) return radius - Math.hypot(dx, Math.max(0, p.y - (to.y + height - radius)), dz);
    const u = Math.abs(dx * Math.cos(now) - dz * Math.sin(now)), v = Math.abs(dx * Math.sin(now) + dz * Math.cos(now));
    return Math.min(side + radius - u, along + radius - v, to.y + height - p.y);
  });
}

/** The most that `depth` says of a place of the drawn cloth: along the strips, and in a sheet on the flat pieces between them. */
function deepest(c: Curtain, depth: (p: THREE.Vector3) => number): number {
  const strands = strandsOf(c);
  const at = new THREE.Vector3(), beside = new THREE.Vector3();
  let deep = 0;
  strands.forEach((own, s) => {
    for (let k = 0; k + 1 < own.length; k += 1) {
      for (let a = 0; a <= 1; a += 0.25) {
        deep = Math.max(deep, depth(at.lerpVectors(own[k]!, own[k + 1]!, a)));
        const next = strands[s + 1];
        if (!c.sheet || next === undefined) continue;
        beside.lerpVectors(next[k]!, next[k + 1]!, a);
        const p = at.clone();
        for (const m of [0.25, 0.5, 0.75]) deep = Math.max(deep, depth(at.lerpVectors(p, beside, m)));
      }
    }
  });
  return deep;
}
