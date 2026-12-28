/** What the meshes of a scene ask of their streamed textures, a share of the scene a frame. */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { TextureNeeds, type AskedTexture } from './texture-needs';

const LEVELS = 11;
const TAIL = 5;

type Streamed = THREE.Texture & { stream: AskedTexture };

/** A streamed texture of 1,024 texels an edge, as the streamer has it. */
function streamed(): Streamed {
  const stream: AskedTexture = { layout: { width: 1024, height: 1024 }, levels: { length: LEVELS }, asked: TAIL, askedWeight: -1, lastSeen: 0 };
  return Object.assign(new THREE.Texture(), { isStreamedTexture: true, stream });
}

/** `count` planes of a metre, each with a texture of its own, `z` metres ahead of a camera at the origin. */
function wall(count: number, z: (i: number) => number) {
  const scene = new THREE.Scene();
  const geometry = new THREE.PlaneGeometry(1, 1);
  const textures: Streamed[] = [];
  const meshes: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>[] = [];
  for (let i = 0; i < count; i += 1) {
    const map = streamed();
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map }));
    mesh.position.z = -z(i);
    scene.add(mesh);
    textures.push(map);
    meshes.push(mesh);
  }
  scene.updateMatrixWorld();
  const views = [{ camera: new THREE.PerspectiveCamera(60, 1, 0.1, 5000), lines: 720 }];
  return { scene, textures, meshes, views, asked: () => textures.map((t) => t.stream.asked) };
}

const again = (textures: readonly Streamed[]): void => {
  for (const t of textures) Object.assign(t.stream, { asked: TAIL, askedWeight: -1 });
};

describe('what meshes ask of their textures', () => {
  it('a share of the scene is looked at in a frame, and what was asked for holds from then on', () => {
    const w = wall(10, () => 1);
    const needs = new TextureNeeds();
    needs.begin(w.scene);
    expect(needs.going).toBe(true);
    expect(needs.look(w.views, 0.3, 1)).toBe(false);
    expect(w.asked()).toEqual([0, 0, 0, TAIL, TAIL, TAIL, TAIL, TAIL, TAIL, TAIL]);
    expect(needs.look(w.views, 0.3, 2)).toBe(false);
    expect(needs.look(w.views, 0.3, 3)).toBe(false);
    expect(w.textures.map((t) => t.stream.lastSeen)).toEqual([1, 1, 1, 2, 2, 2, 3, 3, 3, 0]);
    expect(needs.look(w.views, 0.3, 4)).toBe(true);
    expect(w.asked()).toEqual(new Array(10).fill(0));
    expect(needs.going).toBe(false);
  });

  it('each mesh is measured where it and the views are when its turn comes; what came later is looked at in the next round', () => {
    const w = wall(2, () => 1000);
    const needs = new TextureNeeds();
    needs.begin(w.scene);
    needs.look(w.views, 0.5, 1);
    w.meshes.forEach((m) => (m.position.z = -1));
    const late = new THREE.Mesh(w.meshes[0]!.geometry, new THREE.MeshStandardMaterial({ map: streamed() }));
    late.position.z = -1;
    w.scene.add(late);
    w.scene.updateMatrixWorld();
    expect(needs.look(w.views, 0.5, 2)).toBe(true);
    expect(w.asked()).toEqual([TAIL, 0]);
    const lateMap = (late.material as THREE.MeshStandardMaterial).map as Streamed;
    expect(lateMap.stream.asked).toBe(TAIL);
    needs.begin(w.scene);
    expect(needs.look(w.views, 1, 3)).toBe(true);
    expect(lateMap.stream.asked).toBe(0);
  });

  it('a texture put in another\'s place on a material is the one asked for in the next round, version or not', () => {
    const w = wall(1, () => 1);
    const needs = new TextureNeeds();
    const round = (): void => {
      again(w.textures);
      needs.begin(w.scene);
      needs.look(w.views, 1, 1);
    };
    round();
    expect(w.asked()).toEqual([0]);
    const other = streamed();
    w.meshes[0]!.material.map = other;
    round();
    expect(w.asked()).toEqual([TAIL]);
    expect(other.stream.asked).toBe(0);
    // One that joins the others on another property comes with the program's new version.
    const rough = streamed();
    w.meshes[0]!.material.roughnessMap = rough;
    w.meshes[0]!.material.needsUpdate = true;
    round();
    expect(rough.stream.asked).toBe(0);
  });

  it('meshes of several materials ask for each; what is hidden, a batch\'s own mesh and a texture let go ask for nothing', () => {
    const w = wall(4, () => 1);
    const extra = streamed();
    (w.meshes[0] as unknown as THREE.Mesh).material = [w.meshes[0]!.material, new THREE.MeshStandardMaterial({ map: extra })];
    w.meshes[1]!.visible = false;
    w.meshes[2]!.userData['tlBatch'] = true;
    const needs = new TextureNeeds();
    needs.begin(w.scene);
    needs.look(w.views, 0.5, 1);
    const gone = w.textures[3]!.stream;
    (w.textures[3] as { stream: AskedTexture | null }).stream = null;
    expect(needs.look(w.views, 1, 2)).toBe(true);
    expect([w.textures[0]!.stream.asked, extra.stream.asked, w.textures[1]!.stream.asked, w.textures[2]!.stream.asked, gone.asked]).toEqual([0, 0, TAIL, TAIL, TAIL]);
  });
});
