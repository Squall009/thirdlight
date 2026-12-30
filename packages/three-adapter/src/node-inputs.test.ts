/**
 * Draws of materials with nodes, refreshed by what their program reads: three's own programs, observers and node frame
 * (only the GPU absent), a render at a time. Counts of full refreshes, never time.
 */
import * as THREE from 'three';
import { attributeArray, instanceIndex, positionLocal, texture, uniform, uniformArray, vec3 } from 'three/tsl';
import { MeshStandardNodeMaterial, Node, NodeUpdateType, RenderObjectRefreshType } from 'three/webgpu';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { setInputRefresh } from './node-inputs';
import { staticDrawsFrame } from './material-looks';
import { installInputRefresh } from './static-draws';
import { programRenderer, type ProgramRenderer } from './test-programs';

const { FULL } = RenderObjectRefreshType;

const meshOf = (material: THREE.Material): THREE.Mesh => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
const pixel = (): THREE.DataTexture => {
  const t = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  t.needsUpdate = true;
  return t;
};

describe('draws of materials with nodes', () => {
  let draw: ProgramRenderer;
  let sent: object[];
  let geometries: { attributes: { update(a: object): void; has(a: object): boolean; disposeVersion: number } };
  let renderer: object;
  /** `n` renders of a mesh: whether each refreshed it fully. */
  const renders = (mesh: THREE.Mesh, n: number): boolean[] =>
    Array.from({ length: n }, () => {
      staticDrawsFrame(renderer as never);
      return draw.refreshed(mesh) === FULL;
    });
  /** A mesh drawn until nothing is owed. */
  const settled = (material: THREE.Material): THREE.Mesh => {
    const mesh = meshOf(material);
    draw(mesh);
    renders(mesh, 3);
    expect(renders(mesh, 3)).toEqual([false, false, false]);
    return mesh;
  };

  beforeAll(async () => {
    installInputRefresh();
    draw = await programRenderer((r) => {
      renderer = r;
      geometries = (r as unknown as { _geometries: typeof geometries })._geometries;
      sent = [];
      geometries.attributes.update = (a) => void sent.push(a);
    });
  });
  afterAll(() => setInputRefresh(false));

  it('are refreshed fully only at first while nothing they read changes', () => {
    const m = new MeshStandardNodeMaterial();
    m.colorNode = vec3(uniform(0.5), 0, 0);
    settled(m);
  });

  it('are refreshed once when a uniform of any object, or one worked out for the object drawn, takes another value', () => {
    const shade = uniform(0.5);
    const tint = uniform(new THREE.Color(1, 0, 0));
    const lift = uniform(0).onObjectUpdate(({ object }) => (object as THREE.Object3D).userData['lift'] as number);
    const m = new MeshStandardNodeMaterial();
    m.colorNode = tint.mul(shade);
    m.positionNode = positionLocal.add(vec3(0, lift, 0));
    const mesh = meshOf(m);
    mesh.userData['lift'] = 1;
    draw(mesh);
    renders(mesh, 3);
    expect(renders(mesh, 2)).toEqual([false, false]);
    shade.value = 0.7;
    expect(renders(mesh, 2)).toEqual([true, false]);
    tint.value.g = 0.25;
    expect(renders(mesh, 2)).toEqual([true, false]);
    mesh.userData['lift'] = 2;
    expect(renders(mesh, 2)).toEqual([true, false]);
    expect(lift.value).toBe(2);
  });

  it('are refreshed when the object moves or its material changes, as three compares for a plain one, and once more to take their values down', () => {
    const m = new MeshStandardNodeMaterial();
    m.colorNode = vec3(uniform(0.5), 0, 0);
    const mesh = settled(m);
    mesh.position.x = 3;
    mesh.updateMatrixWorld(true);
    expect(renders(mesh, 3)).toEqual([true, true, false]);
    m.roughness = 0.2;
    expect(renders(mesh, 3)).toEqual([true, true, false]);
  });

  it('are refreshed once when a texture they read is another one, has new contents or was disposed', () => {
    const map = texture(pixel());
    const m = new MeshStandardNodeMaterial();
    m.colorNode = map;
    const mesh = settled(m);
    map.value = pixel();
    expect(renders(mesh, 2)).toEqual([true, false]);
    map.value.needsUpdate = true;
    expect(renders(mesh, 2)).toEqual([true, false]);
    map.value.dispose();
    expect(renders(mesh, 2)).toEqual([true, false]);
  });

  it('have a buffer\'s new contents sent without a refresh, and are refreshed when it is another buffer', () => {
    const rows = attributeArray(4, 'vec4');
    const m = new MeshStandardNodeMaterial();
    m.positionNode = positionLocal.add(rows.element(instanceIndex).xyz);
    const mesh = settled(m);
    const buffer = rows.value as THREE.BufferAttribute;
    sent.length = 0;
    buffer.needsUpdate = true;
    expect(renders(mesh, 2)).toEqual([false, false]);
    expect(sent).toEqual([buffer]);
    rows.value = attributeArray(8, 'vec4').value;
    expect(renders(mesh, 2)).toEqual([true, false]);
  });

  it('stand when something is disposed somewhere, and are refreshed when it was a buffer of theirs', () => {
    const rows = attributeArray(4, 'vec4');
    const m = new MeshStandardNodeMaterial();
    m.positionNode = positionLocal.add(rows.element(instanceIndex).xyz);
    const { attributes } = geometries;
    const { has } = attributes;
    let gone: object | null = null;
    attributes.has = (buffer) => buffer !== gone;
    try {
      const mesh = settled(m);
      attributes.disposeVersion += 1;
      expect(renders(mesh, 2)).toEqual([false, false]);
      gone = rows.value;
      attributes.disposeVersion += 1;
      expect(renders(mesh, 1)).toEqual([true]);
    } finally {
      attributes.has = has;
    }
  });

  it('are refreshed in the very render whose own work before the draw changed what they read', () => {
    /** A picture drawn by a pass of its own before the first draw that shows it, as each of the post stack's is. */
    class Picture extends Node {
      work: ((frame: { object: THREE.Object3D }) => void) | null = null;
      constructor(readonly shown: ReturnType<typeof texture>) {
        super('vec4');
        this.updateBeforeType = NodeUpdateType.RENDER;
      }
      override updateBefore(frame: unknown): undefined {
        this.work?.(frame as never);
        this.work = null;
      }
      override setup(): never {
        return this.shown as never;
      }
    }
    const picture = new Picture(texture(pixel()));
    const lift = uniform(0).onObjectUpdate(({ object }) => (object as THREE.Object3D).userData['lift'] as number);
    const m = new MeshStandardNodeMaterial();
    m.colorNode = picture as never;
    m.positionNode = positionLocal.add(vec3(0, lift, 0));
    const mesh = meshOf(m);
    mesh.userData['lift'] = 1;
    draw(mesh);
    renders(mesh, 3);
    expect(renders(mesh, 2)).toEqual([false, false]);
    // At a new size it is made again: the same texture, whose last one on the graphics card is gone.
    picture.work = () => picture.shown.value.dispose();
    expect(renders(mesh, 2)).toEqual([true, false]);
    picture.work = () => void (picture.shown.value = pixel());
    expect(renders(mesh, 2)).toEqual([true, false]);
    // What the pass draws is another object: the values of the draw that waited for it are still its own.
    const other = meshOf(new MeshStandardNodeMaterial());
    other.userData['lift'] = 7;
    picture.work = () => void draw(other);
    expect(renders(mesh, 2)).toEqual([false, false]);
    expect(lift.value).toBe(1);
  });

  it('each keep a record of their own: two meshes of one material with different values settle side by side', () => {
    const lift = uniform(0).onObjectUpdate(({ object }) => (object as THREE.Object3D).userData['lift'] as number);
    const m = new MeshStandardNodeMaterial();
    m.positionNode = positionLocal.add(vec3(0, lift, 0));
    const a = meshOf(m);
    const b = meshOf(m);
    a.userData['lift'] = 1;
    b.userData['lift'] = 2;
    for (const mesh of [a, b]) draw(mesh);
    for (let i = 0; i < 3; i += 1) for (const mesh of [a, b]) renders(mesh, 1);
    for (let i = 0; i < 3; i += 1) for (const mesh of [a, b]) expect(renders(mesh, 1)).toEqual([false]);
  });

  it('that read an array of uniforms keep three\'s full refresh every render', () => {
    const list = uniformArray([new THREE.Vector4(), new THREE.Vector4()], 'vec4');
    const m = new MeshStandardNodeMaterial();
    m.colorNode = (list.element(instanceIndex.mod(2)) as unknown as ReturnType<typeof vec3>).xyz;
    const mesh = meshOf(m);
    draw(mesh);
    expect(renders(mesh, 5)).toEqual([true, true, true, true, true]);
  });
});
