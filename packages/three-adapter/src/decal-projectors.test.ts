/**
 * The decal host's changes in place: a moved decal, scripts' spawns, the
 * transient budget (oldest fade first), lifetimes, removal, a run's clear,
 * spawns stuck to an object, and the overlap budget's problem. The table and
 * index are read back from the host's data; no GPU.
 */
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DECAL_CELL_BUDGET, DECAL_TRANSIENT_BUDGET, DECAL_TRANSIENT_FADE_SECONDS } from '@thirdlight/project-model';
import { frameTurns, RESTLESS_FRAMES } from '@thirdlight/shared';

import { DECAL_ROW_TEXELS, decalRowsAt, type DecalIndex } from './decal-index';
import { createDecalProjectors, type DecalRequestLike } from './decal-projectors';
import { createMaterialLibrary } from './material-library';
import { INSTANCE_SET_KEY } from './instancing';
import { DECAL_LAYERS_KEY, DECALS_REACH_KEY, DRAWS_SURFACES_KEY, ProjectedDecals, projectedDecalsOf, registerProjectedDecals } from './projected-decals';
import { VOXEL_CHUNK_KEY } from './voxel-chunk-view';
import { settle, testTexture } from './test-wgsl';

/** A renderer that draws nothing (the view's pages need a GPU: the table and index are what these read). */
const renderer = { getRenderTarget: () => null, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0, setRenderTarget: () => undefined, render: () => undefined } as unknown as Parameters<ReturnType<typeof createDecalProjectors>['beforeFrame']>[0];

async function host(extra: { onProblem?: (code: string, message: string) => void; onChange?: () => void } = {}) {
  const tex = testTexture();
  const library = createMaterialLibrary({ loadTexture: async () => tex });
  library.setMaterials([{ materialId: 'stain', name: 'stain', shader: 'decal', params: { color: '#804020' }, textures: { map: 'tex' } }]);
  const scene = new THREE.Scene();
  let clock = 0;
  const held = new Map<string, string>();
  const h = createDecalProjectors({ scene, materialOf: (k, id) => library.projectedDecal!(k, id), holdPages: (k, id) => (id === null ? held.delete(k) : held.set(k, id)), now: () => clock, ...extra });
  // The material's image first (an albedo on its way marks nothing yet).
  library.projectedDecal!('probe', 'stain');
  await settle();
  return { h, scene, held, tick: (seconds: number) => (clock += seconds * 1000) };
}

const spawnAt = (handle: number, x: number, more: Partial<DecalRequestLike> = {}): DecalRequestLike => ({ op: 'spawn', handle, entityId: null, decal: { size: [0.4, 0.4, 0.4], material: 'stain' }, position: [x, 0, 0], rotation: [0, 0, 0, 1], lifetime: 0, ...more });

/**
 * A renderer whose draws go through the decal hook as a real one's do (three's `renderObject`, every pass): what
 * a draw wore is kept, nothing reaches a GPU.
 */
function drawingRenderer(): { draw(object: THREE.Mesh, scene: THREE.Scene): THREE.Material; readonly worn: THREE.Material[] } {
  const worn: THREE.Material[] = [];
  const r = { renderObject: (_o: THREE.Object3D, _s: THREE.Scene, _c: THREE.Camera, _g: THREE.BufferGeometry, material: THREE.Material) => void worn.push(material) };
  registerProjectedDecals(r as never);
  const camera = new THREE.PerspectiveCamera();
  return {
    worn,
    draw(object, scene) {
      r.renderObject(object, scene, camera, object.geometry, object.material as THREE.Material);
      return worn[worn.length - 1]!;
    },
  };
}

/** How many decals the scene's index lists at a world point (read from the data texture the shader reads), and whether a small object there is reached. */
function listedAt(scene: THREE.Scene, x: number): number {
  const d = projectedDecalsOf(scene);
  if (d === null) return 0;
  const data = d.data.array as Float32Array;
  const view: DecalIndex = { origin: [d.origin.x, d.origin.y, d.origin.z], invCell: [d.invCell.x, d.invCell.y, d.invCell.z], mask: d.origin.w, probes: d.invCell.w, data: data.subarray(d.layout.x * 4), height: 0, cells: 0, entries: 0, dropped: 0, droppedDecals: 0 };
  const listed = decalRowsAt(view, { x, y: 0, z: 0 }).length;
  const probe = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.05));
  probe.position.set(x, 0, 0);
  probe.updateMatrixWorld();
  // The CPU's reach test agrees with the index.
  expect(d.hits(probe)).toBe(listed > 0);
  return listed;
}

describe('the decal host changing in place', () => {
  it('a decal written in place asks for one more frame (WebGL 2 draws the frame of the write without it); a still frame asks for none', async () => {
    let asked = 0;
    const { h, scene } = await host({ onChange: () => void (asked += 1) });
    const a = new THREE.Object3D();
    scene.add(a);
    h.set('d1', a, { size: [1, 1, 1], material: 'stain' });
    h.beforeFrame(renderer);
    const b = new THREE.Object3D();
    b.position.set(2, 0, 0);
    scene.add(b);
    h.set('d2', b, { size: [1, 1, 1], material: 'stain' });
    asked = 0;
    h.beforeFrame(renderer);
    expect(h.observe()).toMatchObject({ drawn: 2, builds: 1, updates: 1 });
    expect(asked).toBe(1);
    h.beforeFrame(renderer);
    expect(asked).toBe(1);
    h.dispose();
  });

  it('a moved decal is written again where it is, without a whole build', async () => {
    const { h, scene } = await host();
    const node = new THREE.Object3D();
    scene.add(node);
    h.set('d1', node, { size: [1, 1, 1], material: 'stain' });
    h.beforeFrame(renderer);
    expect(h.observe()).toMatchObject({ drawn: 1, builds: 1, updates: 0 });
    expect(listedAt(scene, 0)).toBe(1);
    for (let k = 1; k <= 10; k++) {
      node.position.set(k * 3, 0, 0);
      h.beforeFrame(renderer);
    }
    const o = h.observe();
    expect(o.builds).toBe(1);
    expect(o.updates).toBe(10);
    expect(listedAt(scene, 0)).toBe(0);
    expect(listedAt(scene, 30)).toBe(1);
    h.dispose();
  });

  describe('in turns of three frames', () => {
    beforeEach(() => {
      frameTurns.fixed = 3;
    });
    afterEach(() => {
      frameTurns.fixed = null;
    });
    const objectAt = (scene: THREE.Scene, x: number): THREE.Object3D => {
      const node = new THREE.Object3D();
      node.position.set(x, 0, 0);
      scene.add(node);
      return node;
    };
    type Host = ReturnType<typeof createDecalProjectors>;
    const frame = (h: Host, ...more: [DecalRequestLike[]?, ((id: string) => THREE.Object3D | null)?]): void => {
      frameTurns.begin(h, 0);
      h.beforeFrame(renderer, ...more);
    };
    /** Frames until all of it is at rest, and `more`, so that the next has another turn. */
    const rest = (h: Host, more: number, ...with_: [DecalRequestLike[]?, ((id: string) => THREE.Object3D | null)?]): void => {
      for (let i = 0; i <= RESTLESS_FRAMES + more; i += 1) frame(h, ...with_);
    };
    /** The frames until `seen`. */
    const late = (h: Host, seen: () => boolean): number => {
      let frames = 0;
      while (!seen()) {
        if ((frames += 1) > 9) throw new Error('never seen');
        frame(h);
      }
      return frames;
    };

    it('those at rest are looked at one after the other: one is where its object says that it moved at once, else within a turn and then in every frame', async () => {
      const { h, scene } = await host();
      const nodes = [0, 1, 2, 3].map((i) => objectAt(scene, i * 3));
      let looks = 0;
      for (const [i, node] of nodes.entries()) {
        h.set(`d${i}`, node, { size: [1, 1, 1], material: 'stain' });
        const update = node.updateWorldMatrix;
        node.updateWorldMatrix = (...a) => ((looks += 1), update.apply(node, a));
      }
      const looksIn = (): number => {
        looks = 0;
        frame(h);
        return looks;
      };
      // New ones may still be put in their place.
      expect(looksIn()).toBe(4);
      rest(h, 0);
      expect([looksIn(), looksIn(), looksIn()].sort()).toEqual([1, 1, 2]);
      expect(h.observe().updates).toBe(0);
      for (let turn = 0; turn < 3; turn += 1) {
        rest(h, turn);
        nodes[1]!.position.x = 100 + 5 * turn;
        h.moved('d1');
        frame(h);
        expect(listedAt(scene, 100 + 5 * turn)).toBe(1);
      }
      rest(h, 0);
      nodes[2]!.position.x = 41;
      expect(late(h, () => listedAt(scene, 41) === 1)).toBeLessThanOrEqual(3);
      for (let i = 0; i < 5; i += 1) {
        nodes[2]!.position.x += 3;
        frame(h);
        expect(listedAt(scene, nodes[2]!.position.x)).toBe(1);
      }
      h.dispose();
    });

    it('one that sticks to an object is where that is in every frame', async () => {
      const { h, scene } = await host();
      const door = objectAt(scene, 0);
      const objectOf = (id: string): THREE.Object3D | null => (id === 'door' ? door : null);
      frame(h, [spawnAt(1, 1, { entityId: 'door' })], objectOf);
      rest(h, 0, [], objectOf);
      for (let i = 1; i <= 3; i += 1) {
        for (let k = 0; k <= RESTLESS_FRAMES + i; k += 1) frame(h, [], objectOf);
        door.position.x = i * 10;
        frame(h, [], objectOf);
        expect(listedAt(scene, i * 10 + 1)).toBe(1);
      }
      h.dispose();
    });

    it('an image that comes is seen within a turn, whoever wears it, and a material nobody wears any more is let go of', async () => {
      const comes = new Map<string, () => void>();
      const library = createMaterialLibrary({ loadTexture: (id) => new Promise((done) => comes.set(id, () => done(testTexture()))) });
      const wearing = (image: string): void => library.setMaterials(['a', 'b', 'c'].map((id) => ({ materialId: id, name: id, shader: 'decal', params: {}, textures: { map: `${image} ${id}` } })));
      wearing('first');
      const scene = new THREE.Scene();
      const h = createDecalProjectors({ scene, materialOf: (k, id) => library.projectedDecal!(k, id) });
      const drawnOnceItComes = async (image: string, drawn: number): Promise<void> => {
        rest(h, 0);
        expect(h.observe().drawn).toBe(drawn - 1);
        comes.get(image)!();
        await settle();
        expect(late(h, () => h.observe().drawn === drawn)).toBeLessThanOrEqual(3);
      };
      h.set('one', objectAt(scene, 0), { size: [1, 1, 1], material: 'a' });
      await drawnOnceItComes('first a', 1);
      h.set('two', objectAt(scene, 5), { size: [1, 1, 1], material: 'b' });
      await drawnOnceItComes('first b', 2);
      frame(h, [{ ...spawnAt(1, 10), decal: { size: [0.4, 0.4, 0.4], material: 'c' } }]);
      await drawnOnceItComes('first c', 3);
      // (Its images leave the pages: they are laid out anew.)
      const { builds } = h.observe();
      frame(h, [{ ...spawnAt(0, 0), op: 'clear' }]);
      expect(h.observe()).toMatchObject({ drawn: 2, builds: builds + 1 });
      h.remove('two');
      wearing('second');
      h.refresh();
      await drawnOnceItComes('second a', 1);
      h.dispose();
    });
  });

  it('another renderer (the graphics device was lost) draws the view\'s pages again, once', async () => {
    const { h } = await host();
    const drawnOn = (): { r: typeof renderer; draws: () => number } => {
      let draws = 0;
      return { r: { ...renderer, render: () => void (draws += 1) } as unknown as typeof renderer, draws: () => draws };
    };
    const [first, second] = [drawnOn(), drawnOn()];
    h.beforeFrame(first.r, [spawnAt(1, 0)]);
    h.beforeFrame(first.r);
    expect(first.draws()).toBe(1);
    h.beforeFrame(second.r);
    h.beforeFrame(second.r);
    expect(second.draws()).toBe(1);
    expect(h.observe()).toMatchObject({ drawn: 1, unplaced: 0 });
    h.dispose();
  });

  it('spawns go in without a build; past the transient budget the oldest fade out first; a clear takes the rest', async () => {
    const { h, scene, held, tick } = await host();
    h.beforeFrame(renderer, [spawnAt(1, 0)]);
    expect(h.observe()).toMatchObject({ spawned: 1, drawn: 1 });
    expect(held.get('projected:#1')).toBe('stain');
    const builds = h.observe().builds;
    // A burst past the budget: the oldest start fading, the newest stay.
    const burst = Array.from({ length: DECAL_TRANSIENT_BUDGET + 4 }, (_, i) => spawnAt(i + 2, 2 + (i % 50) * 0.5, { position: [2 + (i % 50) * 0.5, Math.floor(i / 50), 0] }));
    for (let i = 0; i < burst.length; i += 32) h.beforeFrame(renderer, burst.slice(i, i + 32));
    let o = h.observe();
    expect(o.spawned).toBe(DECAL_TRANSIENT_BUDGET + 5);
    expect(o.fading).toBe(5);
    // A table with room for them: a build or two as it grows, never one a spawn.
    expect(o.builds - builds).toBeLessThanOrEqual(3);
    // Half-way: fading, still drawn; then past the fade (frames of 0.1 s).
    for (let t = 0; t < DECAL_TRANSIENT_FADE_SECONDS / 2; t += 0.1) {
      tick(0.1);
      h.beforeFrame(renderer);
    }
    expect(h.observe().fading).toBe(5);
    for (let t = 0; t < DECAL_TRANSIENT_FADE_SECONDS; t += 0.1) {
      tick(0.1);
      h.beforeFrame(renderer);
    }
    o = h.observe();
    expect(o.spawned).toBe(DECAL_TRANSIENT_BUDGET);
    expect(o.fading).toBe(0);
    // The first spawned (handle 1) was the oldest: gone, its pages let go.
    expect(held.has('projected:#1')).toBe(false);
    expect(listedAt(scene, 0)).toBe(0);
    h.beforeFrame(renderer, [{ ...spawnAt(0, 0), op: 'clear' }]);
    expect(h.observe()).toMatchObject({ spawned: 0, drawn: 0 });
    expect(held.size).toBe(0);
    expect(projectedDecalsOf(scene)).toBeNull();
    h.dispose();
  });

  it('more decals are written into the buffer there is, which what draws them is bound to', async () => {
    const { h, scene } = await host();
    h.beforeFrame(renderer, [spawnAt(1, 0)]);
    const { data } = projectedDecalsOf(scene)!;
    const first = data.updateRanges.map((u) => u.count);
    for (let k = 0; k < 4; k += 1) h.beforeFrame(renderer, Array.from({ length: 30 }, (_, i) => spawnAt(2 + k * 30 + i, k * 30 + i * 3)));
    expect(h.observe().drawn).toBe(121);
    expect(projectedDecalsOf(scene)!.data).toBe(data);
    // Only the lines in use are sent, not the room left for more.
    expect(data.updateRanges).toHaveLength(1);
    expect(data.updateRanges[0]!.count).toBeGreaterThan(first[0]!);
    expect(data.updateRanges[0]!.count).toBeLessThan(data.array.length);
    h.dispose();
  });

  it('a level\'s decals keep their buffer when they are laid out in many more cells than at first', async () => {
    const { h, scene } = await host();
    // On one spot, some of them twice as large: a few cells hold them all.
    const nodes = Array.from({ length: 340 }, (_, i) => {
      const node = new THREE.Object3D();
      const side = i % 5 < 2 ? 2 : 1;
      scene.add(node);
      h.set(`d${i}`, node, { size: [side, side, side], material: 'stain' });
      return node;
    });
    h.beforeFrame(renderer);
    const { data } = projectedDecalsOf(scene)!;
    const sent = data.updateRanges[0]!.count;
    // Each by itself.
    nodes.forEach((node, i) => node.position.set((i % 20) * 5.5, Math.floor(i / 20) * 5.5, 0.5));
    h.beforeFrame(renderer);
    expect(h.observe()).toMatchObject({ drawn: 340, builds: 2 });
    expect(projectedDecalsOf(scene)!.data).toBe(data);
    expect(data.updateRanges[0]!.count).toBeGreaterThan(4 * sent);
    h.dispose();
  });

  it('a lifetime fades a spawn out at its end; a removal fades it now; a pause stops the clock', async () => {
    const { h, tick } = await host();
    h.beforeFrame(renderer, [spawnAt(1, 0, { lifetime: 3 }), spawnAt(2, 2)]);
    tick(1.5);
    h.beforeFrame(renderer);
    expect(h.observe()).toMatchObject({ spawned: 2, fading: 0 });
    tick(10);
    h.beforeFrame(renderer, [], undefined, true);
    expect(h.observe()).toMatchObject({ spawned: 2, fading: 0 });
    // Frames step at most a quarter second: the end comes over a few frames.
    for (let k = 0; k < 12; k++) {
      tick(0.25);
      h.beforeFrame(renderer);
    }
    expect(h.observe()).toMatchObject({ spawned: 1, fading: 0 });
    h.beforeFrame(renderer, [{ ...spawnAt(2, 0), op: 'remove' }]);
    expect(h.observe().fading).toBe(1);
    for (let k = 0; k < 6; k++) {
      tick(0.25);
      h.beforeFrame(renderer);
    }
    expect(h.observe().spawned).toBe(0);
    h.dispose();
  });

  it('a spawn stuck to an object moves with it and goes with it', async () => {
    const { h, scene } = await host();
    const door = new THREE.Object3D();
    scene.add(door);
    const objects = new Map<string, THREE.Object3D>([['door', door]]);
    const objectOf = (id: string): THREE.Object3D | null => objects.get(id) ?? null;
    h.beforeFrame(renderer, [spawnAt(1, 0, { entityId: 'door', position: [1, 0, 0] })], objectOf);
    expect(listedAt(scene, 1)).toBe(1);
    door.position.set(10, 0, 0);
    h.beforeFrame(renderer, [], objectOf);
    expect(listedAt(scene, 1)).toBe(0);
    expect(listedAt(scene, 11)).toBe(1);
    // On an object that is not loaded: nothing.
    h.beforeFrame(renderer, [spawnAt(2, 0, { entityId: 'gone' })], objectOf);
    expect(h.observe().spawned).toBe(1);
    // The object leaves: its spawns go too.
    h.remove('door');
    h.beforeFrame(renderer, [], objectOf);
    expect(h.observe().spawned).toBe(0);
    h.dispose();
  });

  it('reports the overlap budget once, when a cell first drops a decal', async () => {
    const problems: string[] = [];
    const { h } = await host({ onProblem: (code) => problems.push(code) });
    h.beforeFrame(renderer, Array.from({ length: DECAL_CELL_BUDGET }, (_, i) => spawnAt(i + 1, 0)));
    expect(problems).toEqual([]);
    h.beforeFrame(renderer, [spawnAt(100, 0), spawnAt(101, 0)]);
    expect(h.observe().dropped).toBeGreaterThan(0);
    h.beforeFrame(renderer, [spawnAt(102, 0)]);
    expect(problems).toEqual(['decal_overlap']);
    h.dispose();
  });
});

describe('the channels a projected decal sets', () => {
  it('only those it has an image or a value for: no tint without a colour, no ORM from an emissive mask alone', async () => {
    const tex = testTexture();
    const library = createMaterialLibrary({ loadTexture: async () => tex });
    library.setMaterials([
      { materialId: 'crack', name: 'crack', shader: 'decal', params: {}, textures: { normalMap: 'tex' } },
      { materialId: 'wet', name: 'wet', shader: 'decal', params: { roughness: 0.1 }, textures: {} },
      { materialId: 'rune', name: 'rune', shader: 'decal', params: { emissive: '#40c0ff', emissiveIntensity: 3 }, textures: { emissiveMap: 'tex' } },
      { materialId: 'grime', name: 'grime', shader: 'decal', params: {}, textures: { ormMap: 'tex' } },
      { materialId: 'paint', name: 'paint', shader: 'decal', params: { color: '#c02020' }, textures: {} },
      { materialId: 'stain', name: 'stain', shader: 'decal', params: {}, textures: { map: 'tex' } },
    ]);
    const scene = new THREE.Scene();
    const h = createDecalProjectors({ scene, materialOf: (k, id) => library.projectedDecal!(k, id) });
    const ids = ['crack', 'wet', 'rune', 'grime', 'paint', 'stain'];
    for (const id of ids) library.projectedDecal!(`probe:${id}`, id);
    await settle();
    ids.forEach((id, k) => {
      const node = new THREE.Object3D();
      node.position.set(k * 10, 0, 0);
      scene.add(node);
      h.set(id, node, { size: [1, 1, 1], material: id });
    });
    h.beforeFrame(renderer);
    expect(h.observe().drawn).toBe(ids.length);
    const data = projectedDecalsOf(scene)!.data.array as Float32Array;
    // Albedo, normal, roughness, metalness, occlusion, emission (a row's texels 5 and 6).
    const opacity = (k: number): number[] => [...data.subarray(k * DECAL_ROW_TEXELS * 4 + 20, k * DECAL_ROW_TEXELS * 4 + 26)].map((v) => (v > 0 ? 1 : 0));
    expect(opacity(0)).toEqual([0, 1, 0, 0, 0, 0]);
    expect(opacity(1)).toEqual([0, 0, 1, 0, 0, 0]);
    expect(opacity(2)).toEqual([0, 0, 0, 0, 0, 1]);
    expect(opacity(3)).toEqual([0, 0, 1, 1, 1, 0]);
    expect(opacity(4)).toEqual([1, 0, 0, 0, 0, 0]);
    expect(opacity(5)).toEqual([1, 0, 0, 0, 0, 0]);
    h.dispose();
  });
});

describe('the normal fade at its largest angle', () => {
  it('marks every facing, back faces too, as the clipper keeps them', async () => {
    const { h, scene } = await host();
    const node = new THREE.Object3D();
    scene.add(node);
    h.set('all', node, { size: [1, 1, 1], material: 'stain', normalFade: 180 });
    h.beforeFrame(renderer);
    const data = projectedDecalsOf(scene)!.data.array as Float32Array;
    // The shader's smoothstep(fade, full, facing) is 1 for any facing in −1…1.
    expect(data[27]!).toBeLessThan(-1);
    h.dispose();
  });
});

describe('the objects a changed decal can reach', () => {
  it('are all that a decal of their layers may mark with ?decals=all, and none that take no decals', () => {
    vi.stubGlobal('location', { search: '?decals=all' });
    try {
      const decals = new ProjectedDecals();
      const far = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
      far.position.set(1e3, 0, 0);
      far.updateMatrixWorld();
      expect(decals.hits(far)).toBe(false);
      decals.setBoxes([{ min: [-1, -1, -1], max: [1, 1, 1], layerMask: 1 }]);
      expect(decals.hits(far)).toBe(true);
      decals.setBoxes([{ min: [-1, -1, -1], max: [1, 1, 1], layerMask: 0 }]);
      expect(decals.hits(far)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('are found again only near it: a kept test is brought up to date through the decals that changed', () => {
    const decals = new ProjectedDecals();
    decals.setBoxes([{ min: [-1, -1, -1], max: [1, 1, 1], layerMask: 255 }]);
    const a = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    a.updateMatrixWorld();
    const b = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    b.position.set(10, 0, 0);
    b.updateMatrixWorld();
    expect(decals.hits(a)).toBe(true);
    expect(decals.hits(b)).toBe(false);
    // The decal moves from a to b: a loses it, b gains it.
    decals.setBox(0, { min: [9, -1, -1], max: [11, 1, 1], layerMask: 255 });
    expect(decals.hits(a)).toBe(false);
    expect(decals.hits(b)).toBe(true);
    // A second decal comes at a: a gains it, b keeps the first.
    decals.setBox(1, { min: [-1, -1, -1], max: [1, 1, 1], layerMask: 255 });
    expect(decals.hits(a)).toBe(true);
    expect(decals.hits(b)).toBe(true);
    // One that draws others as one is marked as they are, wherever its own bounds lie, by the decals of its layers.
    const others = new THREE.Mesh(new THREE.BufferGeometry());
    others.userData[DECALS_REACH_KEY] = true;
    expect(decals.hits(others)).toBe(true);
    others.userData[DECAL_LAYERS_KEY] = 0;
    expect(decals.hits(others)).toBe(false);
    // One that draws what lies elsewhere takes none, not even those it stands in.
    a.userData[DECALS_REACH_KEY] = false;
    expect(decals.hits(a)).toBe(false);
    delete a.userData[DECALS_REACH_KEY];
    expect(decals.hits(a)).toBe(true);
    // Both go.
    decals.setBox(0, undefined);
    decals.setBox(1, undefined);
    expect(decals.hits(a)).toBe(false);
    expect(decals.hits(b)).toBe(false);
    expect(decals.count).toBe(0);
  });
});

describe('what each decal marks (diagnostics reach)', () => {
  it('counts the receivers a decal reaches by kind and names why one marks nothing', async () => {
    const { h, scene } = await host();
    const lit = new THREE.MeshStandardMaterial();
    const add = (x: number, y: number, size: number, mark?: (m: THREE.Mesh) => void): THREE.Mesh => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(size, 0.2, size), lit);
      m.position.set(x, y, 0);
      mark?.(m);
      scene.add(m);
      return m;
    };
    // A voxel floor chunk and an instance-set tile, a box standing on each (TOP's scene); a character with no layers.
    add(0, -0.1, 8, (m) => (m.userData[VOXEL_CHUNK_KEY] = '0,0,0'));
    add(20, -0.1, 2, (m) => (m.userData[INSTANCE_SET_KEY] = true));
    const boxA = add(0, 0.5, 1);
    const boxB = add(20, 0.5, 1);
    add(40, 0, 1, (m) => (m.userData[DECAL_LAYERS_KEY] = 0));
    add(60, 0, 1, (m) => (m.userData[DECAL_LAYERS_KEY] = 1));
    // One draw of all the world's ground, whose chunks are counted themselves.
    add(50, 0, 200, (m) => Object.assign(m.userData, { [DRAWS_SURFACES_KEY]: true, [DECAL_LAYERS_KEY]: 0 }));
    const objects = new Map<string, THREE.Object3D>([['a', boxA], ['b', boxB]]);
    const ring = { size: [1.7, 1.7, 1.7], material: 'stain' };
    h.beforeFrame(
      renderer,
      [
        spawnAt(1, 0, { entityId: 'a', position: [0, -0.5, 0], decal: ring }),
        spawnAt(2, 0, { entityId: 'b', position: [0, -0.5, 0], decal: ring }),
        spawnAt(3, 100),
        spawnAt(4, 40),
        spawnAt(5, 60, { decal: { size: [1, 1, 1], material: 'stain', layers: 2 } }),
        spawnAt(6, 0, { position: [0, 0, 0], decal: { size: [1, 1, 1], material: 'stain', opacity: { albedo: 0 } } }),
      ],
      (id) => objects.get(id) ?? null,
    );
    // A frame draws the two boxes the rings stick to (the floor and the tile out of view), then the host reads it.
    const gpu = drawingRenderer();
    gpu.draw(boxA, scene);
    gpu.draw(boxB, scene);
    h.beforeFrame(renderer, [], (id) => objects.get(id) ?? null);
    const o = h.observe();
    expect(o.drawn).toBe(6);
    expect(o.receiverDraws).toBe(2);
    const byId = new Map(o.reach.map((r) => [r.id, r]));
    expect(byId.get('#1')).toMatchObject({ handle: 1, on: 'a', receivers: { voxel: 1, instances: 0, meshes: 1 }, receiverDraws: 1, reason: null });
    expect(byId.get('#2')).toMatchObject({ handle: 2, on: 'b', receivers: { voxel: 0, instances: 1, meshes: 1 }, receiverDraws: 1, reason: null });
    expect(byId.get('#3')).toMatchObject({ receivers: { voxel: 0, instances: 0, meshes: 0 }, reason: 'no_receiver_in_box' });
    expect(byId.get('#4')!.reason).toBe('receiver_not_in_layers');
    expect(byId.get('#5')!.reason).toBe('receiver_not_in_layers');
    // Its draw of boxA wore the variant (every decal near it rides on the same program), yet it has nothing to mark with.
    expect(byId.get('#6')).toMatchObject({ receivers: { voxel: 1, meshes: 1 }, receiverDraws: 1, reason: 'page_layer_empty' });
    expect(o.marking).toBe(2);
    expect(o.markingNothing).toBe(4);
    // Those marking nothing are listed first.
    expect(o.reach.slice(0, 4).every((r) => r.reason !== null)).toBe(true);
    // A hidden receiver is not drawn: it marks nothing then.
    boxB.parent!.children.filter((c) => c.userData[INSTANCE_SET_KEY] === true).forEach((c) => (c.visible = false));
    boxB.visible = false;
    expect(h.observe().reach.find((r) => r.id === '#2')!.reason).toBe('no_receiver_in_box');
    h.dispose();
  });

  it('a decal with receivers but no decal draw over them is counted_not_drawn; a drawn one shows its draws', async () => {
    const { h, scene } = await host();
    const lit = new THREE.MeshStandardMaterial();
    const box = (x: number): THREE.Mesh => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), lit);
      m.position.set(x, 0, 0);
      scene.add(m);
      return m;
    };
    const near = box(0);
    const far = box(10);
    h.beforeFrame(renderer, [spawnAt(1, 0), spawnAt(2, 10)]);
    const gpu = drawingRenderer();
    // Two passes over the near box wear the decals; the far box draws only in an override pass (as a shadow's), which keeps its own material.
    expect(gpu.draw(near, scene)).not.toBe(lit);
    gpu.draw(near, scene);
    scene.overrideMaterial = new THREE.MeshBasicMaterial();
    expect(gpu.draw(far, scene)).toBe(lit);
    scene.overrideMaterial = null;
    h.beforeFrame(renderer);
    const o = h.observe();
    expect(o.receiverDraws).toBe(2);
    const byId = new Map(o.reach.map((r) => [r.id, r]));
    expect(byId.get('#1')).toMatchObject({ receivers: { meshes: 1 }, receiverDraws: 2, reason: null });
    expect(byId.get('#2')).toMatchObject({ receivers: { meshes: 1 }, receiverDraws: 0, reason: 'counted_not_drawn' });
    expect(o).toMatchObject({ marking: 1, markingNothing: 1 });
    // A frame that draws the scene but neither receiver (both out of view): both reach their box, neither is proven.
    gpu.draw(box(30), scene);
    h.beforeFrame(renderer);
    expect(h.observe().reach.map((r) => [r.id, r.receiverDraws, r.reason])).toEqual([
      ['#1', 0, 'counted_not_drawn'],
      ['#2', 0, 'counted_not_drawn'],
    ]);
    h.dispose();
  });

  it('a frame that draws nothing of the scene (a capture re-presenting the last scene pass) keeps the last drawn frame\'s marks', async () => {
    const { h, scene } = await host();
    const lit = new THREE.MeshStandardMaterial();
    const ground = new THREE.Mesh(new THREE.BoxGeometry(4, 0.2, 4), lit);
    ground.position.set(0, -0.1, 0);
    scene.add(ground);
    h.beforeFrame(renderer, [spawnAt(1, 0)]);
    const gpu = drawingRenderer();
    gpu.draw(ground, scene);
    // An override pass only (a shadow map refreshed) is no draw of the scene either.
    scene.overrideMaterial = new THREE.MeshBasicMaterial();
    gpu.draw(ground, scene);
    scene.overrideMaterial = null;
    h.beforeFrame(renderer);
    expect(h.observe()).toMatchObject({ receiverDraws: 1, reach: [{ id: '#1', receiverDraws: 1, reason: null }] });
    // A screenshot's forced frame in the same three frame as the last: the post pass node renders the scene once
    // per three frame, so the capture's frame calls no renderObject; its picture is the last scene pass, mark included.
    h.beforeFrame(renderer);
    expect(h.observe()).toMatchObject({ receiverDraws: 1, reach: [{ id: '#1', receiverDraws: 1, reason: null }] });
    // The next frame that draws the scene counts again.
    gpu.draw(ground, scene);
    gpu.draw(ground, scene);
    h.beforeFrame(renderer);
    expect(h.observe()).toMatchObject({ receiverDraws: 2, reach: [{ id: '#1', receiverDraws: 2, reason: null }] });
    h.dispose();
  });

  it('a decal whose image has not arrived is named, not counted as drawn', async () => {
    const library = createMaterialLibrary({ loadTexture: () => new Promise<never>(() => undefined) });
    library.setMaterials([{ materialId: 'late', name: 'late', shader: 'decal', params: {}, textures: { map: 'tex' } }]);
    const scene = new THREE.Scene();
    const h = createDecalProjectors({ scene, materialOf: (k, id) => library.projectedDecal!(k, id) });
    h.set('d', new THREE.Object3D(), { size: [1, 1, 1], material: 'late' });
    h.beforeFrame(renderer);
    expect(h.observe()).toMatchObject({ decals: 1, drawn: 0, marking: 0, markingNothing: 1, reach: [{ id: 'd', reason: 'image_not_arrived' }] });
    h.dispose();
  });
});
