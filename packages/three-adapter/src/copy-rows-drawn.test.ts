/**
 * What a stored copies' row draws, read back from its indirect arguments and the buffers it is drawn from: the
 * programs that write them run here. A row's geometry stands in a shared pool as well, which its merged group draws
 * it from; its own mesh draws it from its own buffers (a frame without the depth pyramid's two passes, another
 * camera, a group whose program is still being built). Either way it must be its own model, and all of it.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import type { CopyMergedPass } from './copy-merged-draws';
import type { CopyRow, CopyRowsSource, CopyRowsTable } from './copy-rows';
import { LodTuning } from './lod-switch';
import { ARGS_PASS, ARGS_POOLED } from './occlusion-dispatches';
import { InstanceOcclusion, type CopyCamera } from './occlusion-instances';
import { computeWgsl, runCompute, wgslRenderer } from './test-wgsl';
import { kernelsOf } from './two-pass-fixture';
import { CullView } from './view-cull';

/** Copies a set holds; those in view of the first set, one fewer of every next one, and those only other cameras draw. */
const COPIES = 9;
const IN_VIEW = 8;
const OUT_OF_VIEW = 1;

/** A set of copies of one mesh. */
function setOf(mesh: THREE.Mesh): CopyRowsSource {
  return {
    count: COPIES,
    groups: [{ distances: [0], culls: false }],
    meshes: [{ mesh, group: 0, level: 0, near: false, staticAll: true }],
    copiesVersion: 1,
    writeCopies: (target, at) => {
      for (let i = 0; i < COPIES; i += 1) target.set([i * 2, 0, -10, 0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0], (at + i) * 16);
      return null;
    },
    world: new THREE.Matrix4(),
    modelReach: 1,
    modelCentre: [0, 0, 0],
    density: null,
    nearReach: null,
    blockLevels: () => null,
    tuning: new LodTuning(),
    vertexReach: () => 0,
    shown: () => true,
    released: () => undefined,
  };
}

/** Models no two of which are alike: with an index and without, whole and by a part of it, and one that takes no place in a pool. */
function models(): THREE.Mesh[] {
  const solid = new THREE.MeshStandardMaterial();
  const part = new THREE.TorusGeometry(0.5, 0.2, 5, 7);
  part.setDrawRange(12, 30);
  const loose = new THREE.TetrahedronGeometry(0.7);
  const loosePart = new THREE.OctahedronGeometry(0.6);
  loosePart.setDrawRange(3, 9);
  const geometries = [new THREE.BoxGeometry(), new THREE.SphereGeometry(0.5, 8, 6), part, loose, loosePart, new THREE.ConeGeometry(0.4, 1, 9)];
  return [
    ...geometries.map((g) => new THREE.Mesh(g, solid)),
    new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 1, 6), new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.5 })),
  ];
}

/** A draw's corners in order, by five words of indirect arguments over `g`'s buffers. */
function corners(g: THREE.BufferGeometry, [count, , first, base]: Iterable<number>): number[][] {
  const pos = g.getAttribute('position');
  return Array.from({ length: count! }, (_, i) => {
    const v = g.index !== null ? g.index.getX(first! + i) + base! : first! + i;
    return [pos.getX(v), pos.getY(v), pos.getZ(v)];
  });
}

/** The same of a mesh drawn alone. */
function cornersOf(m: THREE.Mesh): number[][] {
  const g = m.geometry;
  const { start, count } = g.drawRange;
  const all = g.index?.count ?? g.getAttribute('position').count;
  return corners(g, [Math.min(count, all - start), 1, start, 0]);
}

type Drawn = THREE.BufferGeometry & { indirect: { array: Uint32Array } | null; indirectOffset: number | number[] };
/** The five words of each draw `g` stands for. */
const argsOf = (g: Drawn): Uint32Array[] => [g.indirectOffset].flat().map((at) => g.indirect!.array.subarray(at / 4, at / 4 + 5));
const firstInstanceOf = (r: CopyRow, a: Uint32Array): number => (r.indexed ? a[4]! : a[3]!);

/** A frame over every model's set, as far as the pick that writes the arguments: `merged`, rows may be drawn together; `late`, the models only the second pass draws. */
function frame(merged: boolean, late = 0) {
  const renderer = wgslRenderer();
  const asked: unknown[] = [];
  Object.assign(renderer, { compute: (n: unknown) => void asked.push(...[n].flat()) });
  Object.assign((renderer as unknown as { backend: object }).backend, { device: { features: { has: (name: string) => name === 'indirect-first-instance' } } });
  const meshes = models();
  const passes = { drawing: 0 as 0 | 1 | 2, firstPass: (o: THREE.Object3D) => meshes.indexOf(o as THREE.Mesh) >= late };
  const occ = new InstanceOcclusion(renderer, passes, undefined, undefined, undefined, merged);
  const sources = meshes.map(setOf);
  for (const s of sources) expect(occ.adoptCopies(s)).toBe(true);
  const camera = new THREE.PerspectiveCamera();
  camera.updateMatrixWorld(true);
  const view = new CullView();
  view.set(camera);
  occ.update([], camera, undefined, view);
  const rows = sources.map((s, i) => occ.copySets.rowOf(s, meshes[i]!)!);
  // The pick's own answer: how many of each list's copies the view sees, and how many it does not.
  const table = (occ as unknown as { copyRows: CopyRowsTable }).copyRows;
  rows.forEach((r, i) => (table.countsBuffer.array as Uint32Array).set([IN_VIEW - i, OUT_OF_VIEW], r.output.index * 2));
  const { kernels } = (table as unknown as { passes: { kernels: { rows: unknown } } }).passes;
  expect(asked.at(-1)).toBe(kernels.rows);
  runCompute(kernels.rows);
  /** The dispatch before the first pass. */
  const runFirst = (): void => {
    passes.drawing = 1;
    occ.runEarly();
    runCompute(asked.at(-1));
  };
  /** What the dispatch after the pyramid leaves (it does not run here): the first pass's arguments a pass further on, and here none in their place. */
  const runSecond = (): void => {
    passes.drawing = 2;
    Object.assign(occ, { ranLate: true });
    for (const r of rows) {
      const { args, offset } = occ.secondArgs(r.row);
      for (const at of [offset / 4, offset / 4 + ARGS_POOLED]) (args.array as Uint32Array).copyWithin(at, at - ARGS_PASS, at).fill(0, at - ARGS_PASS, at);
    }
  };
  return { occ, meshes, rows, runFirst, runSecond };
}

describe('a row of stored copies draws its own model', () => {
  it.each([['by its own mesh, though its geometry stands in a pool too', true], ['with rows never drawn together', false]])('%s: in the view, by another camera and in a static shadow map', (_, merged) => {
    const { occ, meshes, rows, runFirst, runSecond } = frame(merged);
    expect(rows.map((r) => r.poolLease !== null)).toEqual(meshes.map((m) => merged && !(m.material as THREE.Material).transparent));
    const check = (camera: CopyCamera, copies: (i: number) => number): void => {
      rows.forEach((r, i) => {
        const g = new THREE.InstancedBufferGeometry() as THREE.InstancedBufferGeometry & Drawn;
        occ.drawCopies(r, g, camera, { mode: 0, list: 0, row: null });
        const [a] = argsOf(g);
        expect(corners(meshes[i]!.geometry, a!), `${camera} ${i}`).toEqual(cornersOf(meshes[i]!));
        expect([a![1], firstInstanceOf(r, a!)]).toEqual([copies(i), merged ? r.rangeStart : 0]);
      });
    };
    // One pass, no pyramid: what the pick wrote.
    check('view', (i) => IN_VIEW - i);
    check('other', (i) => IN_VIEW - i + OUT_OF_VIEW);
    check('static', () => COPIES);
    // The two passes of a frame with one: what the dispatches before and after it write over that (cleared, to see it written).
    for (const r of rows) {
      const { args, offset } = occ.secondArgs(r.row);
      (args.array as Uint32Array).fill(0, offset / 4 - ARGS_PASS, offset / 4);
    }
    for (const run of [runFirst, runSecond]) {
      run();
      check('view', (i) => IN_VIEW - i);
      check('other', (i) => IN_VIEW - i + OUT_OF_VIEW);
    }
    occ.dispose();
  });

  it.each(['as the pick left it', 'as the dispatches of its two passes left it'])('drawn together with others, from the pool they share, in every pass that draws it: %s', (left) => {
    const LATE = 2;
    const { occ, meshes, rows, runFirst, runSecond } = frame(true, LATE);
    const check = (pass: CopyMergedPass, copies: (i: number) => number, drawn: (i: number) => boolean = () => true): void => {
      const pooled = rows.filter((r, i) => r.poolLease !== null && drawn(i));
      occ.mergedDraws.beginPass(pass);
      const seen = new Set<CopyRow>();
      for (const r of pooled) {
        const group = occ.mergedDraws.takeForPass(r.mesh, pass);
        if (group === 'suppress') continue;
        if (group === 'none') throw new Error('a pooled row is in no group');
        const args = argsOf(group.geometry as unknown as Drawn);
        expect(args).toHaveLength(group.memberList.length);
        group.memberList.forEach((member, k) => {
          const i = rows.indexOf(member);
          seen.add(member);
          expect(corners(group.geometry, args[k]!), `${pass} ${i}`).toEqual(cornersOf(meshes[i]!));
          expect([args[k]![1], firstInstanceOf(member, args[k]!)]).toEqual([copies(i), member.rangeStart]);
        });
      }
      expect(seen, pass).toEqual(new Set(pooled));
    };
    const inView = (i: number): number => IN_VIEW - i;
    const late = (i: number): boolean => i < LATE;
    const two = left !== 'as the pick left it';
    if (two) runSecond();
    check('second', inView, late);
    if (two) runFirst();
    else check('static', () => COPIES);
    check('first', inView, (i) => !late(i));
    check('other', (i) => IN_VIEW - i + OUT_OF_VIEW);
    occ.dispose();
  });

  it('the dispatch after the pyramid writes the second pass\'s arguments as the one before it does the first\'s', () => {
    const occ = new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true });
    const pyramid = { storage: () => new THREE.BufferAttribute(new Float32Array(16), 1), generation: 0 };
    /** The program's last loop, over the rows that share a list: its variables numbered as they come. */
    const writes = (wgsl: string): string => {
      const names = new Map<string, string>();
      return wgsl.slice(wgsl.lastIndexOf('for ( var j')).replace(/\bnode(?:Var|Const|Uniform)\d+\b/g, (n) => names.get(n) ?? (names.set(n, `n${names.size}`), names.get(n)!));
    };
    const early = writes(computeWgsl(kernelsOf(occ)('early', null, false, false, true).node));
    const late = writes(computeWgsl(kernelsOf(occ)('late', pyramid, false, false, true).node));
    expect(early.match(/ = /g)!.length).toBeGreaterThan(10);
    expect(late).toBe(early.replace('+ 0u', `+ ${ARGS_PASS}u`));
    occ.dispose();
  });
});
