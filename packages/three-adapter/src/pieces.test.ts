/**
 * Multi-piece GLBs by node name: pieces, LOD groups, `_COL` colliders and the
 * vertex-colour mode.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { LOD_ERROR_SCREEN, LOD_REFERENCE_FOV_DEG } from '@thirdlight/project-model';

import { LOD_CULL_LEVEL_KEY } from './lod-switch';
import { TRIM_DATA_ATTRIBUTE } from './trim-data-attribute';
import {
  applyLodGroups,
  applyVertexColorMode,
  lodDistanceForSize,
  lodSwitchDistance,
  keepOnlyPiece,
  modelPieces,
  pieceBounds,
  stripCollisionNodes,
} from './pieces';

const material = new THREE.MeshStandardMaterial();

function boxMesh(name: string, w: number, h: number, colors = true): THREE.Mesh {
  const g = new THREE.BoxGeometry(w, h, 1).translate(w / 2, h / 2, 0);
  if (colors) g.setAttribute('color', new THREE.Float32BufferAttribute(new Array(g.getAttribute('position').count * 4).fill(1), 4));
  const m = new THREE.Mesh(g, material);
  m.name = name;
  return m;
}

function kit(): THREE.Group {
  const root = new THREE.Group();
  root.add(boxMesh('rock_LOD0', 1, 1), boxMesh('rock_LOD1', 1, 1), boxMesh('rock_LOD2', 1, 1), boxMesh('rock_COL', 1, 1, false));
  root.add(boxMesh('bush_LOD0', 2, 0.5), boxMesh('bush_COL', 2, 0.5, false));
  root.add(boxMesh('flower', 0.5, 1.5));
  root.add(boxMesh('orphan_COL', 1, 1, false));
  return root;
}

describe('modelPieces', () => {
  it('groups top-level nodes by base name; a COL-only group is not a piece', () => {
    const pieces = modelPieces(kit());
    expect(pieces.map((p) => [p.name, p.lods, p.collider?.name ?? null])).toEqual([
      ['rock', 3, 'rock_COL'],
      ['bush', 1, 'bush_COL'],
      ['flower', 1, null],
    ]);
  });

  it('keepOnlyPiece keeps one piece (render and collision nodes); an unknown piece is refused', () => {
    const root = kit();
    expect(keepOnlyPiece(root, 'bush')).toBe(true);
    expect(root.children.map((c) => c.name)).toEqual(['bush_LOD0', 'bush_COL']);
    expect(keepOnlyPiece(kit(), 'tree')).toBe(false);
  });

  it('stripCollisionNodes removes every _COL node', () => {
    const root = kit();
    stripCollisionNodes(root);
    expect(root.children.map((c) => c.name)).toEqual(['rock_LOD0', 'rock_LOD1', 'rock_LOD2', 'bush_LOD0', 'flower']);
  });
});

describe('applyLodGroups', () => {
  it('turns sibling _LOD<n> nodes into one THREE.LOD with growing distances and switches by camera distance', () => {
    const root = kit();
    stripCollisionNodes(root);
    expect(applyLodGroups(root)).toBe(1);
    const lod = root.children.find((c) => (c as THREE.LOD).isLOD === true) as THREE.LOD;
    expect(lod.name).toBe('rock_LOD');
    expect(lod.levels.map((l) => l.object.name)).toEqual(['rock_LOD0', 'rock_LOD1', 'rock_LOD2']);
    const d = lod.levels.map((l) => l.distance);
    expect(d[0]).toBe(0);
    expect(d[1]!).toBeGreaterThan(0);
    expect(d[2]!).toBeGreaterThan(d[1]!);
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
    const at = (z: number): string => {
      camera.position.set(0, 0, z);
      camera.updateMatrixWorld(true);
      root.updateMatrixWorld(true);
      lod.update(camera);
      return lod.levels.find((l) => l.object.visible)!.object.name;
    };
    expect(at(1)).toBe('rock_LOD0');
    expect(at((d[1]! + d[2]!) / 2)).toBe('rock_LOD1');
    expect(at(d[2]! * 2)).toBe('rock_LOD2');
    // Single-level pieces are left alone.
    expect(root.children.some((c) => c.name === 'bush_LOD0')).toBe(true);
  });

  it("takes the model's own screen sizes and cull size: an empty last level past it, coarser levels past it left out", () => {
    const root = kit();
    stripCollisionNodes(root);
    const ref = Math.tan(THREE.MathUtils.degToRad(LOD_REFERENCE_FOV_DEG) / 2);
    applyLodGroups(root, { screenSizes: [0.2, 0.1], cullSize: 0.05 });
    const lod = root.children.find((c) => c.name === 'rock_LOD') as THREE.LOD;
    const r = new THREE.Box3().setFromObject(lod.levels[0]!.object).getBoundingSphere(new THREE.Sphere()).radius;
    expect(lod.levels.map((l) => l.distance)).toEqual([0, r / (ref * 0.2), r / (ref * 0.1), r / (ref * 0.05)].map((d, i) => (i === 0 ? 0 : expect.closeTo(d, 6))));
    expect(lod.levels[3]!.object.userData[LOD_CULL_LEVEL_KEY]).toBe(true);
    expect(lod.levels[3]!.object.children).toHaveLength(0);
    // The default sizes are lodSwitchDistance's; a cull above the second switch drops LOD2.
    const other = kit();
    stripCollisionNodes(other);
    applyLodGroups(other, { cullSize: 0.05 });
    const two = other.children.find((c) => c.name === 'rock_LOD') as THREE.LOD;
    expect(two.levels.map((l) => l.object.name)).toEqual(['rock_LOD0', 'rock_LOD1', 'LOD_cull']);
    expect(two.levels[1]!.distance).toBeCloseTo(lodSwitchDistance(r, 1), 6);
    // Single-level pieces get a LOD for the cull too.
    expect(other.children.find((c) => c.name === 'bush_LOD') as THREE.LOD | undefined).toBeDefined();
    // A mesh outside every LOD group is culled with the model, where its first group is (as an instance set's
    // copies are): the flower is in a LOD of its own, empty past the nearest group's cull distance.
    const groupCulls = (other.children.filter((c) => (c as THREE.LOD).isLOD === true && c.name !== 'flower_cullLOD') as THREE.LOD[]).map((l) => l.levels.at(-1)!.distance);
    const flower = other.children.find((c) => c.name === 'flower_cullLOD') as THREE.LOD;
    expect(flower.levels.map((l) => l.object.name)).toEqual(['flower', 'LOD_cull']);
    expect(flower.levels[1]!.object.userData[LOD_CULL_LEVEL_KEY]).toBe(true);
    expect(flower.levels[1]!.distance).toBeCloseTo(Math.min(...groupCulls), 6);
    // Without a cull size nothing outside the groups changes.
    const plain = kit();
    stripCollisionNodes(plain);
    applyLodGroups(plain, { screenSizes: [0.2, 0.1] });
    expect(plain.children.some((c) => c.name === 'flower')).toBe(true);
  });

  it('a level whose node says how far it lies from the finest takes over where that is too small to see', () => {
    const root = kit();
    stripCollisionNodes(root);
    // As the loader leaves a node's glTF extras.
    root.children.find((c) => c.name === 'rock_LOD1')!.userData['lodError'] = 0.005;
    applyLodGroups(root);
    const lod = root.children.find((c) => c.name === 'rock_LOD') as THREE.LOD;
    const r = new THREE.Box3().setFromObject(lod.levels[0]!.object).getBoundingSphere(new THREE.Sphere()).radius;
    expect(lod.levels.map((l) => l.distance)).toEqual([0, expect.closeTo(lodDistanceForSize(r, LOD_ERROR_SCREEN / 0.005), 6), expect.closeTo(lodSwitchDistance(r, 2), 6)]);
  });

  it('the levels of a piece keep one face: weights said of the finest one\'s are those of whichever is drawn', () => {
    const head = (name: string, targets: Record<string, number>): THREE.Mesh => {
      const m = boxMesh(name, 1, 1);
      m.geometry.morphTargetsRelative = true;
      m.geometry.morphAttributes.position = Object.keys(targets).map(() => m.geometry.getAttribute('position').clone());
      m.updateMorphTargets();
      return Object.assign(m, { morphTargetDictionary: targets });
    };
    const root = new THREE.Group();
    // A node of several primitives is a group of them: skin and lashes, each with weights of its own.
    const level = (n: number, ...meshes: THREE.Mesh[]): THREE.Group => Object.assign(new THREE.Group().add(...meshes), { name: `head_LOD${n}` });
    const names = { smile: 0, blink: 1 };
    const [skin, lashes, eyes] = [head('skin', names), head('lashes', names), head('eyes', { blink: 0 })];
    const near = [skin, lashes, eyes];
    const far = [head('skin1', names), head('lashes1', names), head('tongue', { smile: 0 }), boxMesh('hair', 1, 1)];
    const rock = boxMesh('rock_LOD0', 1, 1);
    root.add(level(0, ...near), level(1, ...far), rock, boxMesh('rock_LOD1', 1, 1));
    applyLodGroups(root);
    expect(far.slice(0, 2).map((m) => near.findIndex((n) => n.morphTargetInfluences === m.morphTargetInfluences))).toEqual([0, 1]);
    skin.morphTargetInfluences![1] = 0.75;
    expect(far[0]!.morphTargetInfluences).toEqual([0, 0.75]);
    // One that has no like among the finest keeps its own, and nothing is made up for those without.
    expect(near.some((n) => n.morphTargetInfluences === far[2]!.morphTargetInfluences)).toBe(false);
    expect([far[3]!.morphTargetInfluences, rock.morphTargetInfluences]).toEqual([undefined, undefined]);
  });

  it('a model without levels is culled below its cull size through one LOD around all of it', () => {
    const root = new THREE.Group();
    root.add(boxMesh('a', 1, 1), boxMesh('b', 1, 1));
    expect(applyLodGroups(root)).toBe(0);
    expect(applyLodGroups(root, { cullSize: 0.01 })).toBe(1);
    expect(root.children).toHaveLength(1);
    const lod = root.children[0] as THREE.LOD;
    expect(lod.levels.map((l) => l.object.children.map((c) => c.name))).toEqual([['a', 'b'], []]);
    expect(lodDistanceForSize(1, 0.01)).toBeCloseTo(1 / (Math.tan(THREE.MathUtils.degToRad(25)) * 0.01), 6);
  });
});

describe('vertex colours', () => {
  it('data (default) turns vertexColors off; tint turns it on', () => {
    const root = kit();
    material.vertexColors = true;
    applyVertexColorMode(root, 'data');
    expect(material.vertexColors).toBe(false);
    applyVertexColorMode(root, 'tint');
    expect(material.vertexColors).toBe(true);
    applyVertexColorMode(root, 'data');
  });

  it('trim moves COLOR_0 authored as trim data (R occlusion, B wetness) into the trim data attribute, once per geometry', () => {
    const mesh = boxMesh('wall', 1, 1, false);
    const n = mesh.geometry.getAttribute('position').count;
    mesh.geometry.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: n }, () => [0.5, 1, 0.25, 1]).flat(), 4));
    const copy = mesh.clone();
    const root = new THREE.Group().add(mesh, copy);
    applyVertexColorMode(root, 'trim');
    const g = mesh.geometry;
    expect(g.getAttribute('color')).toBeUndefined();
    const data = g.getAttribute(TRIM_DATA_ATTRIBUTE);
    expect(data.itemSize).toBe(4);
    expect(data.normalized).toBe(true);
    // R occlusion and A wetness; the old G (grime) and B go.
    expect([...(data.array as Uint8Array).subarray(0, 4)]).toEqual([128, 0, 0, 64]);
    // The copy shares the geometry: moved once.
    expect(copy.geometry).toBe(g);
    applyVertexColorMode(root, 'trim');
    expect(g.getAttribute(TRIM_DATA_ATTRIBUTE)).toBe(data);
  });
});

describe('pieceBounds', () => {
  it('uses LOD0 only and ignores _COL', () => {
    const root = kit();
    root.getObjectByName('rock_LOD1')!.scale.set(5, 5, 5);
    const b = pieceBounds(root, 'rock');
    expect(b.min.toArray()).toEqual([0, 0, -0.5]);
    expect(b.max.toArray()).toEqual([1, 1, 0.5]);
  });
});
