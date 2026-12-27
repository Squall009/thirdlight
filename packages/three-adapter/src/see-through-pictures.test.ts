/**
 * See-through in several pictures of one scene: each fades what hides its own subjects from its own camera, a render
 * reads the numbers of the picture it draws, and what the pictures share is done once (the renderer armed, the voxel
 * worlds asked, a subject drawn on its own).
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SEE_THROUGH_DEFAULTS, SEE_THROUGH_SUBJECTS, type SeeThroughSettings } from '@thirdlight/project-model';
import { SEE_THROUGH_MASK_EDGE, VOXEL_SIZE_M, type SeeThroughFocus } from '@thirdlight/voxel';

import { SEE_THROUGH_CELL_BIT, SEE_THROUGH_ROOM_DRAW_KEY, seeThroughFadeAt, SeeThroughView, type SeeThroughDeps } from './see-through';
import type { SeeThroughCellSet } from './see-through-cell-mask';
import type { SeeThroughAbout } from './see-through-picture';
import { programRenderer } from './test-programs';

const ON: SeeThroughSettings = { ...SEE_THROUGH_DEFAULTS, enabled: true, fadeTime: 0 };

function camera(eye: readonly [number, number, number], at: readonly [number, number, number]): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 500);
  c.position.set(...eye);
  c.lookAt(...at);
  c.updateMatrixWorld(true);
  return c;
}

function box(size: readonly [number, number, number], at: readonly [number, number, number]): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshStandardMaterial());
  m.position.set(...at);
  m.updateMatrixWorld(true);
  return m;
}

/** Two players a few metres apart, each seen from the other's far side, and a wall between each and their own camera. */
function yard(more: Partial<SeeThroughDeps> = {}, settings: Partial<SeeThroughSettings> = {}) {
  const bodies: Record<string, THREE.Mesh> = { a: box([0.6, 1.8, 0.6], [0, 0.9, 0]), b: box([0.6, 1.8, 0.6], [0, 0.9, 3]) };
  const targets: (string | null)[] = ['a', 'b'];
  const about = (n: number): SeeThroughAbout => ({ cameraTarget: () => targets[n] ?? null });
  const view = new SeeThroughView({
    matrix: (id, out) => bodies[id] !== undefined && (out.copy(bodies[id].matrixWorld), true),
    drawn: (id) => (bodies[id] === undefined ? [] : [bodies[id]]),
    components: () => ({}),
    ...about(0), further: about, ...more,
  }, { ...ON, ...settings });
  const cameras = [camera([0, 6, 14], [0, 1, 0]), camera([0, 5, -11], [0, 1, 3])] as const;
  const pictures = cameras.map((c, slot) => ({ slot, camera: c }));
  const renderer = { contextNode: { value: {}, needsUpdate: false } };
  return { view, bodies, targets, cameras, pictures, renderer, walls: [box([4, 3, 0.2], [0, 1.5, 9]), box([4, 3, 0.2], [0, 1.5, -6])] as const };
}

/** One cell thinned, where the point `p` lies on a face whose normal is `n`. */
function cellAt(p: readonly number[], n: readonly number[]): SeeThroughCellSet {
  const cell = p.map((v, a) => Math.floor((v - n[a]! * VOXEL_SIZE_M * 0.25) / VOXEL_SIZE_M));
  const origin = cell.map((v) => v - 10) as [number, number, number];
  const e = SEE_THROUGH_MASK_EDGE;
  return { origin, see: Uint32Array.from([10 + e * (10 + e * 10)]), cut: null };
}

describe('see-through in several pictures', () => {
  it('each picture fades what stands between its own camera and its own player', () => {
    const { view, bodies, cameras, pictures, renderer, walls } = yard();
    view.update(renderer, pictures, 0);
    expect(view.fading).toBe(true);
    const bits = (o: THREE.Object3D): number[] => cameras.map((c) => view.bitsFor(o, c));
    expect(bits(walls[0])).toEqual([1, 0]);
    expect(bits(walls[1])).toEqual([0, 1]);
    // The other player is no subject here: a body in the way is seen through like a wall, one's own never.
    expect(bits(bodies['b']!)).toEqual([1, 0]);
    expect(bits(bodies['a']!)).toEqual([0, 1]);
    // Their fades are kept apart as well.
    expect(cameras.map((c) => view.wholeFadesFor(walls[1], c).x)).toEqual([0, 1]);
  });

  it('a render reads the numbers of the picture it draws, through the one program', async () => {
    const { view, pictures, cameras, walls } = yard();
    const programs = await programRenderer((r) => view.update(r, pictures, 0));
    type Update = { updateType: string; value: unknown; array?: unknown; update(frame: unknown): void };
    const nodes = (programs(walls[0]).state as { updateNodes: Update[] }).updateNodes.filter((n) => n.updateType === 'render');
    const packed = nodes.find((n) => n.array !== undefined && (n.array as unknown[]).length === view.packed().length * 4 + view.packedBoxes().length + SEE_THROUGH_SUBJECTS * 2 + 1)!;
    const read = (c: THREE.Camera): number[][] => {
      packed.update({ camera: c });
      return [0, 4].map((at) => [...(packed.value as Float32Array).subarray(at, at + 4)]);
    };
    const own = [0, 1].map((slot) => {
      view.fill(cameras[slot]!);
      const p = view.packed(slot)[0]!;
      return [p.centre, p.shape].map((v) => [...Float32Array.from(v.toArray())]);
    });
    expect(own[0]).not.toEqual(own[1]);
    // In any order, and again.
    expect([read(cameras[0]), read(cameras[1]), read(cameras[0])]).toEqual([own[0], own[1], own[0]]);
  });

  it('asks the voxel worlds once a frame for everybody, and each picture thins the cells chosen for its own', () => {
    const p = [0.1, 2.2, -3] as const;
    const n = [0, 0, -1] as const;
    const asked: (SeeThroughFocus | null)[][] = [];
    const own = cellAt(p, n);
    const { view, cameras, pictures, renderer } = yard({
      rooms: () => ({ focus: (foci) => void asked.push([...foci]), room: () => null, cells: (k) => (k === SEE_THROUGH_SUBJECTS ? own : null) }),
    });
    view.update(renderer, pictures, 0);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.map((f, k) => (f === null ? null : k)).filter((k) => k !== null)).toEqual([0, SEE_THROUGH_SUBJECTS]);
    [0, 1].forEach((slot) => {
      const f = asked[0]![slot * SEE_THROUGH_SUBJECTS]!;
      expect(f.eye).toEqual(cameras[slot]!.position.toArray());
      expect(f.centre[2]).toBeCloseTo([0, 3][slot]!, 6);
    });
    // A chunk of the world round them all: only the picture whose cells they are reads them.
    const chunk = box([32, 12, 32], [0, 4, 0]);
    chunk.userData[SEE_THROUGH_ROOM_DRAW_KEY] = true;
    expect(cameras.map((c) => view.bitsFor(chunk, c))).toEqual([0, SEE_THROUGH_CELL_BIT]);
    const fade = (slot: number, bits: number): number => {
      const c = cameras[slot]!;
      const v = new THREE.Vector3(...p).applyMatrix4(c.matrixWorldInverse);
      return seeThroughFadeAt([v.x, v.y, v.z], view.packed(slot), view.fill(c), bits, { world: p, normal: n, cells: view.packedCells(slot), boxes: view.packedBoxes(slot) });
    };
    expect(fade(1, SEE_THROUGH_CELL_BIT)).toBeGreaterThan(0);
    expect(fade(0, SEE_THROUGH_CELL_BIT)).toBe(0);
  });

  it('arms its renderer once, and draws a subject on its own once however many look at it', () => {
    const regrouped: THREE.Object3D[] = [];
    const { view, bodies, targets, pictures, renderer } = yard({ regroup: (o) => void regrouped.push(o) });
    let armed = 0;
    Object.defineProperty(renderer.contextNode, 'needsUpdate', { set: () => void (armed += 1) });
    const frame = (seen: typeof pictures, now: number): void => {
      view.beforeBatch(seen);
      view.update(renderer, seen, now);
    };
    frame(pictures.slice(0, 1), 0);
    expect(regrouped).toEqual([bodies['a']]);
    frame(pictures, 16);
    expect(regrouped).toEqual([bodies['a'], bodies['b']]);
    // Both look at one of them: the other rejoins its batch.
    targets[1] = 'a';
    frame(pictures, 32);
    frame(pictures, 48);
    expect(view.diagnostics().subjects).toMatchObject([{ id: 'a', slot: 0 }, { id: 'a', picture: 1 }]);
    expect(regrouped).toEqual([bodies['a'], bodies['b'], bodies['b']]);
    expect(armed).toBe(1);
  });

  it('a picture nobody sees lets go of its player; a screen that splits shows theirs from its first frame on', () => {
    const { view, cameras, pictures, renderer, walls } = yard({}, { fadeTime: 1 });
    const fades = (): (readonly [string, number])[] => view.diagnostics().subjects.map((s) => [`${s.picture ?? 0}:${s.id}`, s.fade] as const);
    view.update(renderer, pictures, 0);
    // The game's own picture eases in as ever.
    expect(fades()).toEqual([['0:a', 0], ['1:b', 1]]);
    view.update(renderer, pictures, 100);
    expect(fades()).toEqual([['0:a', 0.1], ['1:b', 1]]);
    view.update(renderer, pictures.slice(0, 1), 200);
    expect(fades()).toEqual([['0:a', 0.2]]);
    // Its camera is any other camera now: the first picture's bits, and no numbers to fade by.
    expect(view.fill(cameras[1])).toBe(0);
    view.update(renderer, pictures, 300);
    expect(view.bitsFor(walls[1], cameras[1])).toBe(1);
    expect(fades()[1]).toEqual(['1:b', 1]);
  });

  it('one picture may see through where the other does not, as each camera says', () => {
    const occlusion = ['pullIn', 'seeThrough'];
    const { view, cameras, pictures, renderer, walls } = yard({ cameraOcclusion: () => occlusion[0]!, further: () => ({ cameraTarget: () => 'b', cameraOcclusion: () => occlusion[1]! }) });
    view.update(renderer, pictures, 0);
    expect(walls.map((w, i) => view.bitsFor(w, cameras[i]!))).toEqual([0, 1]);
    occlusion.reverse();
    view.update(renderer, pictures, 16);
    view.update(renderer, pictures, 32);
    expect(walls.map((w, i) => view.bitsFor(w, cameras[i]!))).toEqual([1, 0]);
    expect(view.beside()).toEqual(['b']);
  });

  it('has every draw bind the cells\' texture again when a further picture made it grow', () => {
    const { view, cameras, pictures, renderer, walls } = yard();
    view.update(renderer, pictures.slice(0, 1), 0);
    const draw = {};
    expect(view.bitsChanged(draw, walls[0], cameras[0])).toBe(true);
    view.update(renderer, pictures.slice(0, 1), 16);
    expect(view.bitsChanged(draw, walls[0], cameras[0])).toBe(false);
    view.update(renderer, pictures, 32);
    expect(view.bitsChanged(draw, walls[0], cameras[0])).toBe(true);
    expect(view.bitsChanged(draw, walls[0], cameras[0])).toBe(false);
  });
});
