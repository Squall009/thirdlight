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

  it('of two pictures of a game (a split screen) the one that needs the most decides, until it is drawn no more', async () => {
    const enc = await encodeKtx2(png(1024), 'color');
    if (!enc.ok) throw new Error('the test texture did not encode');
    let clock = 0;
    const streamer = createTextureStreamer({ budgetBytes: 1 << 30, now: () => clock, decode, intervalMs: 100 });
    const map = await streamer.open('t', wholeKtx2Source(new Uint8Array(enc.ktx2))!);
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 2000);
    /** One picture's own scene, its camera `far` from the same wall. */
    const picture = (far: number): THREE.Mesh => {
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ map }));
      mesh.position.z = -far;
      new THREE.Scene().add(mesh);
      return mesh;
    };
    const [away, near] = [picture(400), picture(1)];
    const frame = (...of: THREE.Mesh[]): number => {
      clock += 16;
      for (const m of of) streamer.update(m.parent!, [{ camera, lines: 720 }]);
      return streamer.observe().textures[0]!.wanted;
    };
    const tail = streamer.observe().textures[0]!.tail;
    expect(frame(away)).toBe(tail);
    // Both are measured, whichever is drawn first in a frame.
    for (let i = 0; i < 20; i += 1) expect(frame(...(i % 2 === 0 ? [away, near] : [near, away]))).toBe(0);
    near.position.z = -400;
    for (let i = 0; i < 10; i += 1) frame(away, near);
    expect(frame(away, near)).toBe(tail);
    near.position.z = -1;
    for (let i = 0; i < 10; i += 1) frame(away, near);
    // Its player left.
    expect(frame(away)).toBe(0);
    for (let i = 0; i < 200; i += 1) frame(away);
    expect(frame(away)).toBe(tail);
    streamer.dispose();
  });
});
