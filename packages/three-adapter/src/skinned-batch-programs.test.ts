import * as THREE from 'three';
import { mrt, output } from 'three/tsl';
import { MeshStandardNodeMaterial, NodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { morphTableOf } from './batch-morphs';
import { BATCH_KEY, BATCHED_LAYER, createAutoBatcher } from './batching';
import { installMotionVectors, motionVectorOutput } from './motion-vectors';
import { noteGroupBind, SKIN_POOL_KEY, SkinPalettes } from './skin-palettes';
import { programRenderer } from './test-programs';

/** What a part's morph targets are like: how many, and whether they turn its normals. */
interface Face {
  readonly targets: number;
  readonly normals: boolean;
}

/** One part of a character of `bones` bones, on `pool` as its character is. */
function part(bones: number, material: THREE.Material, pool: SkinPalettes, face?: Face, size = 1): THREE.SkinnedMesh {
  const geometry = new THREE.BoxGeometry(1, 1, 1, size, size, size);
  const n = geometry.getAttribute('position').count;
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(n * 4), 4));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(Float32Array.from({ length: n * 4 }, (_, i) => (i % 4 === 0 ? 1 : 0)), 4));
  if (face !== undefined) {
    const targets = (): THREE.BufferAttribute[] => Array.from({ length: face.targets }, (_, t) => new THREE.BufferAttribute(new Float32Array(n * 3).fill(t / 100), 3));
    geometry.morphTargetsRelative = true;
    geometry.morphAttributes.position = targets();
    if (face.normals) geometry.morphAttributes.normal = targets();
  }
  const mesh = new THREE.SkinnedMesh(geometry, material);
  const chain = Array.from({ length: bones }, () => new THREE.Bone());
  mesh.add(...chain);
  mesh.bind(new THREE.Skeleton(chain));
  noteGroupBind(mesh);
  pool.attach(mesh.skeleton, face !== undefined ? [mesh.morphTargetInfluences!] : []);
  mesh.userData[BATCH_KEY] = true;
  mesh.userData[SKIN_POOL_KEY] = pool;
  return mesh;
}

/** The draws the batcher makes of `parts`, one each. */
function drawnTogether(parts: readonly THREE.SkinnedMesh[]): THREE.Mesh[] {
  const scene = new THREE.Scene();
  const batcher = createAutoBatcher(scene);
  for (const p of parts) {
    scene.add(p);
    batcher.listed(p);
  }
  batcher.update(new THREE.PerspectiveCamera());
  return parts.map((p) => batcher.drawOf(p) as THREE.Mesh);
}

describe('characters\' parts worn once', () => {
  it('draw from the palette pool through one program, however many bones their rigs have', async () => {
    const pool = new SkinPalettes();
    const material = new MeshStandardNodeMaterial();
    const parts = [part(3, material, pool), part(5, material, pool), part(40, material, pool)];
    const draws = drawnTogether(parts);
    expect(new Set(draws).size).toBe(3);
    for (const p of parts) expect(p.layers.isEnabled(BATCHED_LAYER)).toBe(true);
    const programOf = await programRenderer();
    // Drawn by themselves, each rig has its own.
    expect(new Set(parts.map((p) => programOf(p).state)).size).toBe(3);
    expect(new Set(draws.map((d) => programOf(d).state)).size).toBe(1);
  });

  it('a part past the pool\'s limit still draws by itself', () => {
    const scene = new THREE.Scene();
    // Room for four matrices a half.
    const pool = new SkinPalettes({ maxStorageBufferBindingSize: 4 * 2 * 64, maxBufferSize: 4 * 2 * 64 });
    const material = new MeshStandardNodeMaterial();
    const parts = [part(3, material, pool), part(5, material, pool)];
    const batcher = createAutoBatcher(scene);
    for (const p of parts) {
      scene.add(p);
      batcher.listed(p);
    }
    batcher.update(new THREE.PerspectiveCamera());
    expect(parts.map((p) => p.layers.isEnabled(BATCHED_LAYER))).toEqual([true, false]);
  });
});

describe('characters with morph targets', () => {
  const material = new MeshStandardNodeMaterial();
  const vertexOf = (state: object): string => (state as { vertexShader: string }).vertexShader;
  const count = (text: string, re: RegExp): number => (text.match(re) ?? []).length;

  it('draw through one program, whatever their shapes and however many targets they have, each reading its own', async () => {
    const pool = new SkinPalettes();
    const heads = [part(3, material, pool, { targets: 2, normals: true }), part(9, material, pool, { targets: 52, normals: false }, 6)];
    const plain = part(3, material, pool);
    const draws = drawnTogether([...heads, plain]);
    heads.forEach((h, i) => void (morphTableOf(h.geometry)!.texture.name = `head ${i}`));
    const programOf = await programRenderer();
    const [a, b, body] = draws.map((d) => programOf(d)) as [ReturnType<typeof programOf>, ReturnType<typeof programOf>, ReturnType<typeof programOf>];
    expect(a.state).toBe(b.state);
    expect([a, b].map((p) => p.textures.filter((name) => /head/.test(name)))).toEqual([['head 0'], ['head 1']]);
    // A body without any keeps the program it had: nothing in it reads a target.
    expect(body.state).not.toBe(a.state);
    expect(vertexOf(body.state)).not.toMatch(/textureLoad|for \(/);
    // The bones carry the vertex the targets moved, and its normal; the pool is the one buffer both read.
    const text = vertexOf(a.state);
    expect(count(text, /for \( var/g)).toBe(1);
    const [moved, carried] = [text.indexOf('textureLoad'), text.search(/positionLocal = .*skinWeight/)];
    expect(moved).toBeGreaterThan(0);
    expect(carried).toBeGreaterThan(moved);
    expect(count(text, /var<storage/g)).toBe(count(vertexOf(body.state), /var<storage/g));
  });

  it('cast and move by them as they are drawn: the shadow\'s program moves the vertex, the motion\'s where it was last frame too', async () => {
    installMotionVectors();
    const pool = new SkinPalettes();
    const [draw] = drawnTogether([part(3, material, pool, { targets: 5, normals: true })]) as [THREE.Mesh];
    // The shadow map's own material, over the batch's geometry.
    const shadow = vertexOf((await programRenderer())(draw, new NodeMaterial()).state);
    expect(count(shadow, /for \( var/g)).toBe(1);
    const moving = vertexOf((await programRenderer((r) => void r.setMRT(mrt({ output, velocity: motionVectorOutput() } as never))))(draw).state);
    expect(count(moving, /for \( var/g)).toBe(2);
    // The weights of the half the pool wrote last frame, then this one's; both before the bones of either.
    const heads = [...moving.matchAll(/(\w+) = \( \( \( (\(? ?1u - )?.*nodeConst\d+ \) \* 4u \);\n\s*\w+ = u32\( \w+\.value\[ \1 \]\.x \);/g)].map((m) => m[2] !== undefined);
    expect(heads).toEqual([true, false]);
    expect(moving.search(/positionPrevious = .*skinWeight/)).toBeGreaterThan(moving.indexOf('textureLoad'));
  });

  it('drawn alone, a mesh was last where its targets put it, not where its file has it', async () => {
    installMotionVectors();
    const alone = part(3, material, new SkinPalettes(), { targets: 5, normals: true });
    const withMotion = vertexOf((await programRenderer((r) => void r.setMRT(mrt({ output, velocity: motionVectorOutput() } as never))))(alone).state);
    const plain = vertexOf((await programRenderer())(alone).state);
    // One loop over the targets, as without motion, and what it makes is the last place the bones of then carry.
    for (const text of [withMotion, plain]) expect(count(text, /for \( var/g)).toBe(1);
    const steps = ['textureLoad', 'positionPrevious = positionLocal;', 'positionPrevious = ( object.'].map((step) => withMotion.lastIndexOf(step));
    expect(steps.every((at) => at > 0)).toBe(true);
    expect(steps).toEqual([...steps].sort((x, y) => x - y));
    // three's setup is left as it was: the geometry still has its targets.
    expect(alone.geometry.morphAttributes.position).toHaveLength(5);
  });

  it('are asked for themselves by whoever goes along the scene\'s list of batches; things of one shape are found in it', () => {
    const scene = new THREE.Scene();
    const parked = new Map<THREE.Object3D, [on: boolean, sideBySide: boolean | undefined]>();
    const batcher = createAutoBatcher(scene, { park: (o, on, sideBySide) => parked.set(o, [on, sideBySide]) });
    const box = new THREE.BoxGeometry();
    const wood = new THREE.MeshStandardMaterial();
    const things = [0, 1, 2, 3].map((x) => {
      const m = new THREE.Mesh(box, wood);
      m.position.x = 3 * x;
      m.userData[BATCH_KEY] = true;
      return m;
    });
    const figure = part(3, new MeshStandardNodeMaterial(), new SkinPalettes());
    for (const o of [...things, figure]) {
      scene.add(o);
      o.updateMatrixWorld();
      batcher.listed(o);
    }
    batcher.update(new THREE.PerspectiveCamera());
    expect([...parked.entries()].filter(([, [on]]) => on).map(([o]) => o)).toEqual(expect.arrayContaining([...things, figure]));
    for (const o of things) expect(parked.get(o)).toEqual([true, true]);
    expect(parked.get(figure)).toEqual([true, false]);
  });
});
