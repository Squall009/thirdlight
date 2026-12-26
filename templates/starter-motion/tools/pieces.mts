/**
 * What the character templates' setups are made of: the tiled floor's
 * picture, plain materials, solid boxes and other objects, how somebody
 * moves whose clips are recorded, whom those are from, and the sky, as the
 * commands a pack runs.
 */
import { createHash } from 'node:crypto';

import * as ktx2 from 'ktx2-encoder';

import { NEW_PROJECT_ENVIRONMENT, readModelRig, type AnimatorClipRef } from '@thirdlight/project-model';
import { readGlb } from '@thirdlight/shared';

import { CREDIT, type Source } from './captures.mts';

export type Vec3 = readonly [number, number, number];
export type Command = { op: string; args: Record<string, unknown>; ref?: string };

const SCENE = 'scene-main';

export interface PackAsset { assetId: string; kind: 'texture' | 'model' | 'audio'; displayName: string; file: string; sha256: string; bytes: number }

export const packAsset = (assetId: string, kind: PackAsset['kind'], displayName: string, file: string, bytes: Uint8Array): PackAsset => ({ assetId, kind, displayName, file, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.byteLength });

/** A square colour picture (RGBA) as a texture file with its smaller sizes. */
export const textureOf = (side: number, data: Uint8Array): Promise<Uint8Array> =>
  ktx2.encodeToKTX2(new Uint8Array(0), { imageDecoder: async () => ({ width: side, height: side, data }), isUASTC: false, generateMipmap: true, isKTX2File: true, isNormalMap: false, isPerceptual: true, isSetKTX2SRGBTransferFunc: true, qualityLevel: 255, enableDebug: false });

/** The floor: two by two tiles of a metre, one pair darker, thin joints between them. */
export async function floorTiles(): Promise<Uint8Array> {
  const side = 512;
  const joint = 3;
  const data = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const half = side / 2;
      const inJoint = x % half < joint || y % half < joint;
      const dark = (x < half) !== (y < half);
      data.set(inJoint ? [118, 124, 132, 255] : dark ? [172, 178, 186, 255] : [203, 207, 212, 255], (y * side + x) * 4);
    }
  }
  return await textureOf(side, data);
}

/** A model file's clips by name, as animator states name them. */
export function clipsOf(assetId: string, bytes: Uint8Array): Map<string, AnimatorClipRef> {
  const read = readModelRig(bytes, assetId);
  if (!read.ok) throw new Error(read.message);
  return new Map(read.rig.clips.map((c) => [c.name, { assetId, clip: c.name, duration: c.duration }]));
}

/** The bones a layer plays on over legs that go on, of a character's file: the back and what hangs on it. */
export function upperBody(bytes: Uint8Array): string[] {
  const glb = readGlb(bytes);
  if (typeof glb === 'string') throw new Error(glb);
  const nodes = glb.json['nodes'] as { name: string }[];
  return ((glb.json['skins'] as { joints: number[] }[])[0]!).joints.map((j) => nodes[j]!.name).filter((name) => /^(spine|chest|neck|head|shoulder|upperarm|lowerarm|hand)/.test(name));
}

export const plain = (materialId: string, name: string, color: string, more: Record<string, unknown> = {}, textures: Record<string, string> = {}): Command => ({ op: 'setMaterial', args: { material: { materialId, name, shader: 'standard', params: { color, roughness: 0.85, ...more }, textures } } });

/** What a box has besides its size and material. */
export interface BoxMore {
  readonly components?: Record<string, unknown>;
  /** What later commands name it by (`$ref:…`), and what it hangs under: its place counts from that one's middle. */
  readonly ref?: string;
  readonly parent?: string;
  /** Only to look at: nothing stands on it or runs into it. */
  readonly look?: true;
}

/** Turned by `yaw` degrees to the left from facing +Z. */
export const turned = (yaw: number): readonly [number, number, number, number] => [0, Math.sin((yaw * Math.PI) / 360), 0, Math.cos((yaw * Math.PI) / 360)];

/** A box standing on `at` (the middle of its underside). One that no component moves stands still for good. */
export const box = (name: string, at: Vec3, size: Vec3, material: string, more: BoxMore = {}): Command => ({
  op: 'createEntity',
  args: {
    sceneId: SCENE, kind: 'box', name, ...(more.parent !== undefined ? { parentId: `$ref:${more.parent}` } : {}), ...('mover' in (more.components ?? {}) || 'physicsBody' in (more.components ?? {}) || more.parent !== undefined ? {} : { static: true }), box: { size },
    transform: { position: [at[0], at[1] + size[1] / 2, at[2]] },
    components: { materials: { '*': material }, ...(more.look === true ? {} : { collider: { shape: { type: 'box', hx: size[0] / 2, hy: size[1] / 2, hz: size[2] / 2 } } }), ...more.components },
  },
  ...(more.ref !== undefined ? { ref: more.ref } : {}),
});

export const object = (name: string, at: Vec3, components: Record<string, unknown>, more: Record<string, unknown> = {}): Command => {
  const { ref, ...rest } = more as { ref?: string };
  return { op: 'createEntity', args: { sceneId: SCENE, kind: 'group', name, transform: { position: at }, components, ...rest }, ...(ref !== undefined ? { ref } : {}) };
};

/** A controller that walks and runs as fast as the recorded people, jumps as high, and speeds up, slows down and turns as people do (m/s, m/s², degrees a second). */
export const AS_RECORDED = { walkSpeed: 1.65, runSpeed: 3.6, jumpSpeed: 6, acceleration: 8, deceleration: 10, turnSpeed: 360 } as const;

/** Who the recorded motion is from, small in a corner of the screen, a line for each group of sources: the licences ask a game to say so. */
export const credits = (...lines: readonly (readonly Source[])[]): Record<string, unknown> => ({
  type: 'stack', anchor: [1, 1], offset: [-12, -10], gap: 2, css: { background: '#12181f8c', padding: [4, 8, 4, 8], radius: 4 },
  children: lines.map((from) => ({ type: 'text', wrap: false, text: from.map((s) => CREDIT[s]).join('. '), css: { fontSize: 11, align: 'right', color: '#ffffffd9' } })),
});

/** The sky of a new project, a light haze and smooth edges. */
export const LOOK: Command = {
  op: 'setEnvironment',
  args: { sceneId: SCENE, environment: { sky: { ...NEW_PROJECT_ENVIRONMENT.sky }, fog: { mode: 'exp2', color: '#b9cbe0', density: 0.004 }, post: { antialias: 'smaa' } } },
};
