import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { CULLABLE_COPIES_KEY, type CullableCopies } from './attribute-instancing';
import { ARGS_STRIDE } from './occlusion-dispatches';
import { InstanceOcclusion } from './occlusion-instances';
import { TableRows, WrittenRows, type TableRow } from './table-rows';
import { wgslRenderer } from './test-wgsl';

const row = (): TableRow => ({ row: -1 });

/** One frame of `rows` (each at its place), and the places it emptied. */
function frame(t: TableRows<TableRow>, rows: readonly (readonly [TableRow, number])[]): number[] {
  t.begin();
  for (const [r, at] of rows) t.list(r, at);
  const left: number[] = [];
  t.settle((place) => left.push(place));
  return left;
}

describe('the rows of the culler\'s table', () => {
  it('keeps each row at its place whatever comes and goes before it', () => {
    const t = new TableRows<TableRow>();
    const [a, b, c] = [row(), row(), row()];
    const at = [t.take(), t.take(3), t.take()] as const;
    expect([...at, t.end]).toEqual([0, 1, 4, 5]);
    expect(frame(t, [[a, at[0]], [b, at[1]], [c, at[2]]])).toEqual([]);
    expect([a.row, b.row, c.row]).toEqual([0, 1, 4]);
    // The first is not in this frame: its place is emptied, once, and nobody else moves.
    expect([frame(t, [[b, at[1]], [c, at[2]]]), frame(t, [[b, at[1]], [c, at[2]]])]).toEqual([[0], []]);
    expect([b.row, c.row, t.listed]).toEqual([1, 4, [b, c]]);
    // Back again: where it was.
    expect(frame(t, [[a, at[0]], [b, at[1]], [c, at[2]]])).toEqual([]);
    expect(t.end).toBe(5);
  });

  it('gives a place away again, which is emptied only where the frame that lost it lists nobody there', () => {
    const t = new TableRows<TableRow>();
    const [a, b, c] = [row(), row(), row()];
    frame(t, [[a, t.take()], [b, t.take()]]);
    t.give(0);
    t.give(1);
    t.give(-1);
    expect(t.take()).toBe(0);
    expect(frame(t, [[c, 0]])).toEqual([1]);
    expect(t.end).toBe(1);
  });

  it('sends what was written in whole blocks, near ones as one', () => {
    const values = 12;
    const attr = new THREE.BufferAttribute(new Uint32Array(1000 * values), 1);
    const w = new WrittenRows();
    expect([w.flush(attr, values), attr.updateRanges.length, attr.version]).toEqual([false, 0, 0]);
    // Rows 5 and 130 lie two blocks apart (the block between goes with them), row 999 at the table's end.
    for (const place of [130, 5, 999]) w.mark(place);
    expect(w.flush(attr, values)).toBe(true);
    expect(attr.updateRanges).toEqual([{ start: 0, count: 192 * values }, { start: 960 * values, count: 40 * values }]);
    expect(attr.version).toBe(1);
    expect(w.flush(attr, values)).toBe(false);
  });

  it('has an instanced draw drawn from the same arguments while others leave the view, come back, and go for good', () => {
    const renderer = wgslRenderer();
    (renderer as unknown as { compute: () => void }).compute = () => undefined;
    const occ = new InstanceOcclusion(renderer, { drawing: 1, firstPass: () => true });
    const camera = new THREE.PerspectiveCamera();
    const away = new Set<THREE.Mesh>();
    const draws = (n: number): { mesh: THREE.Mesh; handle: CullableCopies }[] => Array.from({ length: n }, () => {
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), new THREE.MeshStandardMaterial());
      const view = { version: 1, count: 8, drawn: new Float32Array(8 * 16), order: Uint32Array.from({ length: 8 }, (_, i) => i), spheres: new Float32Array(8 * 4) };
      const handle: CullableCopies = { mesh, capacity: 8, indirect: null, viewDraw: () => (away.has(mesh) ? null : view), markCulled: () => undefined };
      mesh.userData[CULLABLE_COPIES_KEY] = handle;
      return { mesh, handle };
    });
    /** Which row of the arguments each is drawn from in a frame of them (null: from none, whole). */
    const drawnFrom = (of: readonly { mesh: THREE.Mesh; handle: CullableCopies }[]): (number | null)[] => {
      occ.update(of.map((d) => d.mesh), camera);
      occ.runEarly();
      return of.map(({ mesh, handle }) => {
        const g = mesh.geometry as THREE.InstancedBufferGeometry & { indirect: unknown; indirectOffset: number };
        handle.indirect!.draw(g, true);
        return g.indirect === null ? null : g.indirectOffset / 4 / ARGS_STRIDE;
      });
    };
    const all = draws(3);
    expect(drawnFrom(all)).toEqual([0, 1, 2]);
    away.add(all[0]!.mesh);
    expect(drawnFrom(all)).toEqual([null, 1, 2]);
    away.clear();
    expect(drawnFrom(all)).toEqual([0, 1, 2]);
    // The first is no longer in the scene: the next one that comes has its place.
    const [, second, third] = all;
    expect(drawnFrom([second!, third!])).toEqual([1, 2]);
    expect(drawnFrom([...draws(1), second!, third!])).toEqual([0, 1, 2]);
    occ.dispose();
  });
});
