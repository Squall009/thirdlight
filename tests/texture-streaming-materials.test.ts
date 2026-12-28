/**
 * The page's texture streamer over a real KTX2: which meshes ask for a texture's levels, and that a material's
 * textures are looked up once an update, however many meshes wear it.
 */
import { PNG_SIGNATURE, pngChunk } from '@thirdlight/shared';
import { deflateSync } from 'node:zlib';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { encodeKtx2 } from '../packages/backend/src/texture-encode';
import { readKtx2Layout } from '../packages/project-model/src/ktx2-levels';
import { createTextureStreamer, wholeKtx2Source } from '../packages/three-adapter/src/texture-streaming';

function png(size: number): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.alloc(1 + size * 3, 120);
  row[0] = 0;
  return new Uint8Array(Buffer.concat([PNG_SIGNATURE, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))), pngChunk('IEND', new Uint8Array(0))]));
}

/** What the GPU format holds is not at stake: each level as blank blocks of its size. */
const decode = (bytes: Uint8Array): Promise<THREE.CompressedTexture> => {
  const r = readKtx2Layout(bytes);
  if (!r.ok) throw new Error(r.message);
  const mips = r.layout.levels.map((_, l) => {
    const w = Math.max(1, r.layout.width >> l);
    const h = Math.max(1, (r.layout.height || 1) >> l);
    return { data: new Uint8Array(Math.ceil(w / 4) * Math.ceil(h / 4) * 16), width: w, height: h };
  });
  return Promise.resolve(new THREE.CompressedTexture(mips, r.layout.width, r.layout.height, THREE.RGBA_BPTC_Format));
};

describe('the levels meshes ask for', () => {
  it('a mesh near the camera asks for a large level; its material is read once an update for all its meshes', async () => {
    const enc = await encodeKtx2(png(1024), 'color');
    if (!enc.ok) throw new Error('the test texture did not encode');
    const source = wholeKtx2Source(new Uint8Array(enc.ktx2));
    expect(source).not.toBeNull();
    let clock = 0;
    const streamer = createTextureStreamer({ budgetBytes: 1 << 30, now: () => clock, decode });
    const map = await streamer.open('t', source!);
    let reads = 0;
    const material = new THREE.MeshStandardMaterial();
    Object.defineProperty(material, 'map', { enumerable: true, get: () => (reads++, map) });
    const scene = new THREE.Scene();
    const geometry = new THREE.PlaneGeometry(1, 1);
    for (let i = 0; i < 20; i += 1) {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(0, 0, -400 - i);
      scene.add(mesh);
    }
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);
    streamer.update(scene, [{ camera, lines: 720 }], true);
    expect(reads).toBe(1);
    const far = streamer.observe().textures[0]!;
    expect(far.wanted).toBe(far.tail);
    clock = 1000;
    scene.children[7]!.position.z = -1;
    streamer.update(scene, [{ camera, lines: 720 }], true);
    expect(reads).toBe(2);
    expect(streamer.observe().textures[0]!.wanted).toBe(0);
    // Of several pictures the one that shows it largest: near in the second, not at all in the third.
    scene.children[7]!.position.z = -400;
    const near = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);
    near.position.z = -401;
    const away = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);
    away.rotation.y = Math.PI;
    const wanted = (...cameras: THREE.PerspectiveCamera[]): number => {
      clock += 60_000;
      streamer.update(scene, cameras.map((c) => ({ camera: c, lines: 720 })), true);
      return streamer.observe().textures[0]!.wanted;
    };
    expect([wanted(camera), wanted(camera, near, away), wanted(near), wanted(away, camera)]).toEqual([far.tail, 0, 0, far.tail]);
    streamer.dispose();
  });

  it('the scene is looked through over some frames: a level is asked for in the frame its mesh is looked at, and no longer once all of it was', async () => {
    const enc = await encodeKtx2(png(256), 'color');
    if (!enc.ok) throw new Error('the test texture did not encode');
    let clock = 0;
    const streamer = createTextureStreamer({ budgetBytes: 1 << 30, now: () => clock, intervalMs: 100, decode });
    const map = await streamer.open('t', wholeKtx2Source(new Uint8Array(enc.ktx2))!);
    let looks = 0;
    const scene = new THREE.Scene();
    const material = new THREE.MeshStandardMaterial({ map });
    for (let i = 0; i < 50; i += 1) {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
      mesh.position.set(0, 0, -400);
      const { matrixWorld } = mesh;
      Object.defineProperty(mesh, 'matrixWorld', { get: () => ((looks += 1), matrixWorld) });
      scene.add(mesh);
    }
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);
    const views = [{ camera, lines: 720 }];
    const at = (z: number): void => {
      scene.children[24]!.position.z = z;
      scene.updateMatrixWorld();
    };
    const state = () => streamer.observe().textures[0]!;
    /** What is wanted after each of `n` frames of 20 ms, and the most meshes looked at in one. */
    const frames = (n: number): number[] =>
      Array.from({ length: n }, () => {
        clock += 20;
        looks = 0;
        streamer.update(scene, views);
        return state().wanted;
      });
    // The first look is at all of it.
    streamer.update(scene, views);
    const { tail } = state();
    expect(frames(4)).toEqual([tail, tail, tail, tail]);
    at(-1);
    // A fifth of it a frame: the 25th mesh is in the third.
    expect(frames(5)).toEqual([tail, tail, 0, 0, 0]);
    at(-400);
    expect(frames(5)).toEqual([0, 0, 0, 0, tail]);
    at(-1);
    frames(2);
    const before = looks;
    // A cap set meanwhile is heeded in the next frame, whole.
    streamer.limit(map, 1);
    frames(1);
    expect(state()).toMatchObject({ wanted: 0, top: 1 });
    expect(looks).toBeGreaterThan(before * 2);
    streamer.dispose();
  });
});
