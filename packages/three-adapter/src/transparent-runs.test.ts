/**
 * See-through things drawn in runs, against three's own order of the same things: each is drawn once, from a copy that
 * lies where it lies, and after everything three draws before it that covers a part of its place on the screen.
 */
import * as THREE from 'three';
import { DECAL_LAYERS_ALL } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { markBatchable } from './batching';
import { DECALS_REACH_KEY, objectDecalLayers } from './projected-decals';
import { REST_PICTURES, TransparentRuns } from './transparent-runs';
import { DRAWN_WITHIN_KEY } from './vertex-reach';

/** The same numbers each time (a linear congruential generator). */
function numbers(seed: number): () => number {
  let s = seed;
  return () => (s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff;
}

const glass = (side: THREE.Side = THREE.FrontSide): THREE.MeshStandardMaterial => new THREE.MeshStandardMaterial({ transparent: true, side });

/** A see-through part of a placed model at `at`. */
function pane(at: readonly [number, number, number], material: THREE.Material, geometry: THREE.BufferGeometry = new THREE.BoxGeometry(1, 1, 0.1)): THREE.Mesh {
  const m = new THREE.Mesh(geometry, material);
  m.position.set(...at);
  markBatchable(m);
  m.updateMatrixWorld();
  return m;
}

function eye(reversed = false): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(70, 1.6, 0.1, 500);
  (camera as unknown as { _reversedDepth: boolean })._reversedDepth = reversed;
  camera.updateProjectionMatrix();
  camera.position.set(0, 1.7, 0);
  camera.updateMatrixWorld();
  return camera;
}

/** Three's order of `list` for `camera` (its transparent sort: render order, the farthest first, the older object first). */
function threesOrder(list: readonly THREE.Object3D[], camera: THREE.PerspectiveCamera): THREE.Mesh[] {
  const seen = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const far = new Map(list.map((o) => {
    const g = (o as THREE.Mesh).geometry;
    if (g.boundingSphere === null) g.computeBoundingSphere();
    const { x, y, z } = g.boundingSphere!.center;
    const clip = new THREE.Vector4(x, y, z, 1).applyMatrix4(o.matrixWorld).applyMatrix4(seen).z;
    return [o, camera.reversedDepth ? -clip : clip] as const;
  }));
  return ([...list] as THREE.Mesh[]).sort((a, b) => a.renderOrder - b.renderOrder || far.get(b)! - far.get(a)! || a.id - b.id);
}

/** The corners of the triangles a draw makes, in world space, each triangle's on the way round that shows its front (a run: one pane's after another's). */
function drawnTriangles(m: THREE.Mesh): number[] {
  const g = m.geometry;
  const { index } = g;
  const position = g.getAttribute('position');
  const v = new THREE.Vector3();
  const corner = (i: number): number => (index === null ? i : index.getX(i));
  // (Three turns the front of a mirrored mesh.)
  const round = m.matrixWorld.determinant() < 0 ? [0, 2, 1] : [0, 1, 2];
  const out: number[] = [];
  const end = Math.min(index?.count ?? position.count, g.drawRange.start + g.drawRange.count);
  for (let i = g.drawRange.start; i < end; i += 3) for (const k of round) out.push(...v.fromBufferAttribute(position, corner(i + k)).applyMatrix4(m.matrixWorld).toArray());
  return out;
}

/** What `list` draws in three's order: each mesh of `things` by its triangles, once for each side drawn by itself. */
function drawn(list: readonly THREE.Object3D[], things: readonly THREE.Mesh[], camera: THREE.PerspectiveCamera): THREE.Mesh[] {
  const where = things.map((m) => [m, drawnTriangles(m)] as const);
  return threesOrder(list, camera).flatMap((m) => {
    const all = drawnTriangles(m);
    const parts: THREE.Mesh[] = [];
    for (let at = 0; at < all.length; ) {
      const [part, own] = where.find(([, own]) => at + own.length <= all.length && own.every((n, i) => Math.abs(n - all[at + i]!) < 1e-3))!;
      parts.push(part);
      at += own.length;
    }
    const { side, forceSinglePass } = m.material as THREE.Material;
    return side === THREE.DoubleSide && !forceSinglePass ? [...parts, ...parts] : parts;
  });
}

/** The part of the screen `m` covers (all of it where a corner is behind the eye). */
function area(m: THREE.Mesh, camera: THREE.PerspectiveCamera): THREE.Box2 {
  const all = new THREE.Box2(new THREE.Vector2(-Infinity, -Infinity), new THREE.Vector2(Infinity, Infinity));
  if (m.name === 'anywhere') return all;
  const seen = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(m.matrixWorld);
  const box = new THREE.Box2();
  const p = m.geometry.getAttribute('position');
  for (let i = 0; i < p.count; i += 1) {
    const v = new THREE.Vector4(p.getX(i), p.getY(i), p.getZ(i), 1).applyMatrix4(seen);
    if (v.w <= 0) return all;
    box.expandByPoint(new THREE.Vector2(v.x / v.w, v.y / v.w));
  }
  return box;
}

/** `list` as `runs` arranges it for `camera` once everything has rested. */
function arranged(runs: TransparentRuns, things: readonly THREE.Object3D[], camera: THREE.Camera, whole: readonly THREE.Object3D[] = [], pictures = REST_PICTURES + 5): THREE.Object3D[] {
  let list: THREE.Object3D[] = [];
  for (let i = 0; i < pictures; i += 1) runs.arrange((list = [...things]), whole, camera);
  return list;
}

const names = (list: readonly THREE.Mesh[]): string => list.map((m) => m.name).join(' ');

/** Panes called by their letters, each two metres from the next one of the row and one metre nearer to the eye. */
function row(what: string, of: Record<string, () => THREE.Mesh>): THREE.Mesh[] {
  return [...what].map((c, i) => {
    const m = of[c.toLowerCase()]!();
    m.name = `${c}${i}`;
    m.position.x += i * 2 - what.length;
    m.position.z += i - 20;
    m.updateMatrixWorld();
    return m;
  });
}

describe('see-through things drawn in runs', () => {
  it.each([[1, false], [2, false], [3, true], [4, false], [5, true], [6, false]])('draw each once, and each over what three draws it over (scene %i, reversed depth %s)', (seed, reversed) => {
    const next = numbers(seed);
    const kinds = [glass(), glass(), glass(THREE.DoubleSide)];
    const shapes = [new THREE.BoxGeometry(1, 2, 0.1), new THREE.PlaneGeometry(1.5, 1), new THREE.CylinderGeometry(0.3, 0.3, 1, 5), new THREE.TetrahedronGeometry(1)];
    const things: THREE.Mesh[] = [];
    for (let i = 0; i < 90; i += 1) {
      const m = pane([next() * 60 - 30, next() * 6, next() * -80 + 5], kinds[Math.floor(next() * 3)]!, shapes[Math.floor(next() * 4)]!);
      m.rotation.set(0, Math.floor(next() * 4) * Math.PI / 2, 0);
      m.scale.set(0.5 + next() * 2, 0.5 + next() * 2, next() < 0.2 ? -1 : 1);
      // One in nine is no pane: nobody marked it, and it draws itself.
      if (i % 9 === 0) m.userData = {};
      // Some stand at the very same distance.
      if (i % 7 === 0 && i > 0) m.position.z = things[i - 1]!.position.z;
      things.push(m);
    }
    const dome = new THREE.Mesh(new THREE.SphereGeometry(200, 6, 4), new THREE.MeshBasicMaterial({ transparent: true, side: THREE.BackSide }));
    dome.renderOrder = -5;
    things.push(dome);
    for (const m of things) m.updateMatrixWorld();
    const camera = eye(reversed);
    const runs = new TransparentRuns();
    const list = arranged(runs, things, camera);
    const plain = drawn(things, things, camera);
    const now = drawn(list, things, camera);
    expect([...now].sort((a, b) => a.id - b.id)).toEqual([...plain].sort((a, b) => a.id - b.id));
    expect(now[0]).toBe(dome);
    const place = (of: readonly THREE.Mesh[], m: THREE.Mesh): [number, number] => [of.indexOf(m), of.lastIndexOf(m)];
    const areas = new Map(things.map((m) => [m, area(m, camera)]));
    let over = 0;
    for (const a of things) {
      for (const b of things) {
        if (place(plain, a)[1] >= place(plain, b)[0] || !areas.get(a)!.intersectsBox(areas.get(b)!)) continue;
        over += 1;
        expect(place(now, a)[1]).toBeLessThan(place(now, b)[0]);
      }
    }
    expect(over).toBeGreaterThan(50);
    expect(list.length).toBeLessThan(things.length * 0.75);
    const { runs: made, drawn: inRuns } = runs.counts();
    expect(things.length - inRuns + made).toBe(list.length);
    runs.dispose();
  });

  it('join the run of their kind whatever stands between, as long as that is beside them on the screen', () => {
    const [a, b] = [glass(), glass()];
    const of = { a: () => pane([0, 1, 0], a), b: () => pane([0, 1, 0], b), w: () => pane([0, 1, 0], b, new THREE.BoxGeometry(40, 1, 0.1)) };
    const camera = eye();
    const beside = row('ABABA', of);
    const runs = new TransparentRuns();
    expect(names(drawn(arranged(runs, beside, camera), beside, camera))).toBe('A0 A2 A4 B1 B3');
    expect(runs.counts()).toEqual({ panes: 5, runs: 2, drawn: 5 });
    // One across all of the screen lies behind the nearer ones, and over the farther ones.
    const across = row('AAWAA', of);
    expect(names(drawn(arranged(runs, across, camera), across, camera))).toBe('A0 A1 W2 A3 A4');
  });

  it('keep the turns of what may cover any of the screen: copies the graphics card culls, vertices a material moves, things in what is drawn whole', () => {
    const material = glass();
    const camera = eye();
    const copies = (): THREE.Mesh => new THREE.InstancedMesh(new THREE.BoxGeometry(), glass(), 1);
    const waving = (): THREE.Mesh => {
      const m = glass();
      (m as unknown as { positionNode: unknown }).positionNode = {};
      return pane([0, 1, 0], m);
    };
    for (const x of [copies, waving]) {
      const things = row('AXA', { a: () => pane([0, 1, 0], material), x });
      expect(arranged(new TransparentRuns(), things, camera).length).toBe(3);
    }
    const [first, last] = row('AA', { a: () => pane([0, 1, 0], material) }) as [THREE.Mesh, THREE.Mesh];
    const group = new THREE.Group();
    group.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    group.children[0]!.position.set(5, 0, -19.5);
    group.updateMatrixWorld();
    expect(arranged(new TransparentRuns(), [first, last], camera, [group]).length).toBe(1);
    (group.children[0] as THREE.Mesh).material = glass();
    expect(new Set(arranged(new TransparentRuns(), [first, last], camera, [group]))).toEqual(new Set([first, last]));
  });

  it('go by the box a draw says it keeps within, where its geometry does not say it', () => {
    const material = glass();
    const camera = eye();
    const puff = (box: THREE.Box3) => (): THREE.Mesh => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial({ transparent: true }));
      m.frustumCulled = false;
      m.userData[DRAWN_WITHIN_KEY] = box;
      return m;
    };
    const away = row('AXA', { a: () => pane([0, 1, 0], material), x: puff(new THREE.Box3(new THREE.Vector3(8, 0, -20), new THREE.Vector3(9, 1, -19))) });
    expect(arranged(new TransparentRuns(), away, camera).length).toBe(2);
    const between = row('AXA', { a: () => pane([0, 1, 0], material), x: puff(new THREE.Box3(new THREE.Vector3(-3, 0, -20), new THREE.Vector3(3, 2, -19))) });
    expect(arranged(new TransparentRuns(), between, camera).length).toBe(3);
  });

  it('draw themselves while they move, a subject may stand behind them or they are given another material, and are copied anew once they rest', () => {
    const material = glass();
    const things = row('AAAA', { a: () => pane([0, 1, 0], material) });
    const [door, , before, other] = things as [THREE.Mesh, THREE.Mesh, THREE.Mesh, THREE.Mesh];
    const camera = eye();
    const runs = new TransparentRuns();
    expect(arranged(runs, things, camera).length).toBe(1);
    door.position.y = 3;
    door.updateMatrixWorld();
    expect(arranged(runs, things, camera, [], REST_PICTURES)).toContain(door);
    const rested = arranged(runs, things, camera, [], 1);
    expect(rested.length).toBe(1);
    expect(names(drawn(rested, things, camera))).toBe(names(things));
    let why: 'whole' | 'marks' = 'whole';
    runs.heed({ any: () => true, of: (o) => (o === before ? why : null), stamp: () => null, changedSince: () => null });
    expect(arranged(runs, things, camera, [], 1)).toContain(before);
    // What a decal marks is drawn with the others still, all of them with the decals.
    why = 'marks';
    const [withDecals, ...none] = arranged(runs, things, camera, [], 1);
    expect(none).toEqual([]);
    expect(withDecals!.userData[DECALS_REACH_KEY]).toBe(true);
    expect(rested[0]!.userData[DECALS_REACH_KEY]).toBeUndefined();
    expect([objectDecalLayers(withDecals!), objectDecalLayers(rested[0]!)]).toEqual([DECAL_LAYERS_ALL, 0]);
    other.material = glass();
    expect(arranged(runs, things, camera, [], 1)).toContain(other);
    // What decides it is on the mesh: who changes that says so.
    before.receiveShadow = true;
    runs.regrouped(before);
    expect(arranged(runs, things, camera, [], 1)).toContain(before);
    expect(runs.counts().drawn).toBe(2);
  });

  it('write the list of a run where it changed, and nothing while its panes and their order stay', () => {
    const material = glass();
    const things = row('AAAA', { a: () => pane([0, 1, 0], material) });
    const camera = eye();
    const runs = new TransparentRuns();
    const run = arranged(runs, things, camera)[0] as THREE.Mesh;
    const index = run.geometry.index!;
    const { version } = index;
    index.clearUpdateRanges();
    expect(arranged(runs, things, camera, [], 3)).toEqual([run]);
    expect([index.version, index.updateRanges.length]).toEqual([version, 0]);
    // The third is not seen: the fourth comes up to the second's end, and only there is anything written.
    const three = things.filter((_, i) => i !== 2);
    expect(arranged(runs, three, camera, [], 1)).toEqual([run]);
    expect(names(drawn([run], things, camera))).toBe('A0 A1 A3');
    expect(index.updateRanges).toEqual([{ start: 72, count: 36 }]);
    // From behind they are drawn the other way round.
    camera.position.set(0, 1.7, -60);
    camera.rotation.y = Math.PI;
    camera.updateMatrixWorld();
    expect(names(drawn(arranged(runs, things, camera, [], 1), things, camera))).toBe('A3 A2 A1 A0');
  });

  it('find room as they come, a share a picture, and give it back with their material or when they go', () => {
    const [material, second] = [glass(), glass()];
    const things = row('A'.repeat(230), { a: () => pane([0, 1, 0], material) });
    const camera = eye();
    const runs = new TransparentRuns();
    const few = things.slice(0, 40);
    expect(arranged(runs, few, camera).length).toBe(1);
    const old = (arranged(runs, few, camera, [], 1)[0] as THREE.Mesh).geometry;
    let gone = 0;
    old.addEventListener('dispose', () => void (gone += 1));
    expect(arranged(runs, things, camera, [], REST_PICTURES + 1).length).toBeGreaterThan(1);
    expect(gone).toBe(1);
    const all = arranged(runs, things, camera, [], 3);
    expect(all.length).toBe(1);
    expect(names(drawn(all, things, camera))).toBe(names(things));
    const last = (all[0] as THREE.Mesh).geometry;
    last.addEventListener('dispose', () => void (gone += 1));
    for (const m of things) runs.dropped(m);
    expect(gone).toBe(2);
    expect(runs.counts().panes).toBe(0);
    const pair = row('AA', { a: () => pane([0, 1, 0], second) });
    const run = arranged(runs, pair, camera)[0] as THREE.Mesh;
    run.geometry.addEventListener('dispose', () => void (gone += 1));
    second.dispose();
    return Promise.resolve().then(() => {
      expect(gone).toBe(3);
      const anew = arranged(runs, pair, camera, [], 1);
      expect(anew.length).toBe(1);
      expect((anew[0] as THREE.Mesh).geometry).not.toBe(run.geometry);
      expect(names(drawn(anew, pair, camera))).toBe('A0 A1');
    });
  });
});
